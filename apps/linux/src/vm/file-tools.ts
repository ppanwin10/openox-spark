import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateRaw, inflateRaw } from "node:zlib";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { OxError, type FunctionCall } from "@openox/agent/linux";
import type { VMContext, VMFactory } from "./context";
import { holdDownloads, holdExternalLaunches, offlineLaunch } from "./offline-browser";
import { profilePath } from "./web/attach";
import { fileToolsEnabled, renderOfflineEnabled } from "../config";

const sizeLimit = 200 * 1024 * 1024, entryLimit = 2_000, pageLimit = 20;
const reserved = new Set(["skills", "repositories", "app"]);
const ext = (path: string) => extname(path).slice(1).toLowerCase();
const stemOf = (path: string) => basename(path, extname(path));
const textDoc = new Set(["docx", "doc", "odt", "rtf"]), sheet = new Set(["xlsx", "xls", "ods"]), slides = new Set(["pptx", "ppt", "odp"]);
const markup = new Set(["md", "markdown", "txt", "html", "htm"]), tables = new Set(["csv", "tsv", "json"]);
const escape = (text: string) => text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);
// zlib on its thread pool, so packing or unpacking a large archive doesn't stall the Host.
const deflate = promisify(deflateRaw), inflate = promisify(inflateRaw) as (data: Uint8Array, options: { maxOutputLength: number }) => Promise<Buffer>;
const hiddenPart = (path: string) => path.split("/").some(part => part.startsWith(".") || part === "Icon\r");
// LibreOffice's HTML import loads remote images; drop remote URLs so a converted file can't send data anywhere.
const offline = (html: string) => html.replace(/\b(src|href|srcset|background|poster|data)\s*=\s*(["']?)\s*(?:https?:|\/\/|ftp:)[^"'\s>]*\2/gi, "").replace(/url\(\s*(["']?)\s*(?:https?:|\/\/)[^)]*\)/gi, "none").replace(/@import[^;]+;/gi, "");
const page = (body: string, title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${escape(title)}</title><style>
body{font:15px/1.5 -apple-system,"Segoe UI",Helvetica,Arial,"PingFang SC","Noto Sans CJK SC",sans-serif;color:#1d1d1f;margin:40px auto;max-width:760px;padding:0 24px}
h1{font-size:26px;margin:0 0 16px}h2{font-size:20px;margin:24px 0 8px}h3{font-size:16px}table{border-collapse:collapse;margin:12px 0}th,td{border:1px solid #d0d0d0;padding:6px 10px;text-align:left}
th{background:#f3f3f3}td.n{text-align:right}code,pre{font-family:ui-monospace,Menlo,monospace;font-size:13px}pre{background:#f6f6f6;padding:12px;border-radius:6px;overflow:auto}img,svg{max-width:100%}
</style></head><body>${body}</body></html>`;

function fail(call: FunctionCall, message: string, recovery = "Check the file and the supported conversions, then try once more."): never {
  throw new OxError("invalid_argument", `${call.name}: ${message}`, recovery);
}

async function run(tool: string, args: string[], signal: AbortSignal, timeout = 180_000, env: Record<string, string> = {}) {
  const child = Bun.spawn([tool, ...args], { stdout: "pipe", stderr: "ignore", stdin: "ignore", detached: true, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env } });
  let timedOut = false;
  const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} };
  const timer = setTimeout(() => { timedOut = true; kill(); }, timeout);
  signal.addEventListener("abort", kill, { once: true });
  try { const output = await new Response(child.stdout).text(); return { code: await child.exited, output, timedOut }; }
  finally { clearTimeout(timer); signal.removeEventListener("abort", kill); kill(); }
}
/** A helper tool's result, or the reason it failed: stopped, timed out or a non-zero exit (damaged or protected input). */
function checked(call: FunctionCall, result: { code: number; output: string; timedOut: boolean }, what: string) {
  if (call.signal.aborted) throw new OxError("cancelled", `${call.name}: stopped`, "Stop. Do not retry unless the user asks.");
  if (result.timedOut) throw new OxError("timeout", `${call.name}: ${what} took too long`, "Try a smaller file or fewer pages.");
  if (result.code !== 0) throw new OxError("operation_failed", `${call.name}: ${what} failed; the file may be damaged or protected`, "Don't retry the same file unchanged.");
  return result;
}

// LibreOffice runs with the Host's own profile (never the user's), one conversion at a time because a profile can't be shared.
let officeQueue: Promise<unknown> = Promise.resolve(), officeProfile = "";
async function office(call: FunctionCall, scratch: string, input: string, target: string, infilter?: string) {
  const next = officeQueue.then(() => officeOnce(call, scratch, input, target, infilter));
  officeQueue = next.catch(() => {});
  return next;
}
async function officeOnce(call: FunctionCall, scratch: string, input: string, target: string, infilter?: string) {
  const tool = Bun.which("soffice") ?? Bun.which("libreoffice");
  if (!tool) throw new OxError("not_supported", `${call.name}: converting Office files needs LibreOffice (soffice) on this Host`, "Tell the user this conversion needs LibreOffice on the Host; offer CSV, Markdown or HTML instead.");
  const out = join(scratch, `out-${crypto.randomUUID()}`);
  await mkdir(out, { recursive: true, mode: 0o700 });
  await run(tool, ["--headless", "--norestore", "--nolockcheck", "--nodefault", `-env:UserInstallation=${pathToFileURL(officeProfile || join(scratch, "lo-profile")).href}`,
    ...infilter ? [`--infilter=${infilter}`] : [], "--convert-to", target, "--outdir", out, input], call.signal, 180_000, { HOME: scratch }).then(result => checked(call, result, "LibreOffice"));
  const files = (await readdir(out)).sort().map(name => join(out, name));
  if (!files.length) throw new OxError("operation_failed", `${call.name}: LibreOffice could not convert ${basename(input)}`, "The file may be damaged or protected; don't retry it unchanged.");
  return files;
}

/** Offline Chromium: renders HTML with scripts but no network, then prints or screenshots it. With OPENOX_RENDER_OFFLINE (decision 0116) the browser also holds every connection it opens by itself and the programs a page could start, as the capture browser does. */
export async function render(html: string, kind: "pdf" | "png" | "jpg", svg = false) {
  const held = renderOfflineEnabled();
  const browser = await chromium.launch({ channel: "chromium", headless: true, chromiumSandbox: false, ...held ? offlineLaunch() : {} });
  let downloads: ReturnType<typeof holdDownloads> | undefined;
  try {
    if (held) await holdExternalLaunches(browser);
    const context = await browser.newContext({ viewport: { width: svg ? 1000 : 1200, height: 800 }, deviceScaleFactor: kind === "pdf" ? 1 : 2, javaScriptEnabled: true, serviceWorkers: "block", offline: true, ...held ? { acceptDownloads: false } : {} });
    if (held) downloads = holdDownloads(context);
    await context.route("**/*", route => /^(data|blob|about):/.test(route.request().url()) ? route.continue() : route.abort());
    const tab = await context.newPage();
    await tab.setContent(html, { waitUntil: "load", timeout: 30_000 });
    await tab.waitForTimeout(300);
    if (kind === "pdf") return new Uint8Array(await tab.pdf({ format: "Letter", printBackground: true, margin: { top: "0.6in", bottom: "0.6in", left: "0.6in", right: "0.6in" } }));
    if (svg) {
      const target = tab.locator("svg").first();
      if (await target.count()) return new Uint8Array(await target.screenshot({ type: kind === "jpg" ? "jpeg" : "png", omitBackground: false }));
    }
    return new Uint8Array(await tab.screenshot({ type: kind === "jpg" ? "jpeg" : "png", fullPage: true }));
  } finally { await downloads?.settle(); await browser.close(); }
}

function parseDelimited(text: string, delimiter: string) {
  const rows: string[][] = []; let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) { if (char === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (char === '"') quoted = false; else field += char; continue; }
    if (char === '"' && !field) quoted = true;
    else if (char === delimiter) { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") { if (char === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(cells => cells.some(cell => cell.trim()));
}
function jsonRows(call: FunctionCall, text: string) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { fail(call, "the JSON file isn't valid JSON"); }
  const list = Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value).find(Array.isArray) : undefined;
  if (!Array.isArray(list) || !list.length || !list.every(item => item && typeof item === "object" && !Array.isArray(item))) fail(call, "the JSON needs an array of objects to make a table");
  const keys = [...new Set(list.flatMap(item => Object.keys(item as object)))];
  return [keys, ...list.map(item => keys.map(key => { const cell = (item as Record<string, unknown>)[key]; return cell === null || cell === undefined ? "" : typeof cell === "object" ? JSON.stringify(cell) : String(cell); }))];
}
const csvText = (rows: string[][]) => rows.map(row => row.map(cell => /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(",")).join("\n") + "\n";
const tableHTML = (rows: string[][], title: string) => page(`<h1>${escape(title)}</h1><table><thead><tr>${rows[0]!.map(cell => `<th>${escape(cell)}</th>`).join("")}</tr></thead><tbody>${rows.slice(1)
  .map(row => `<tr>${row.map(cell => `<td${/^-?[\d,.]+%?$/.test(cell.trim()) ? ' class="n"' : ""}>${escape(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`, title);

/** Markdown outline → flat OpenDocument presentation: each "# " heading starts a slide; following lines are its text. */
export function outlineSlides(markdown: string, title: string) {
  const slides: { title: string; lines: { text: string; bullet: boolean }[] }[] = [];
  for (const raw of markdown.replaceAll("\r\n", "\n").split("\n")) {
    const line = raw.trimEnd(), heading = /^#{1,2}\s+(.*)$/.exec(line);
    if (heading) { slides.push({ title: heading[1]!.replace(/[*_`]/g, ""), lines: [] }); continue; }
    if (!line.trim() || /^-{3,}$/.test(line.trim())) continue;
    if (!slides.length) slides.push({ title, lines: [] });
    const bullet = /^\s*(?:[-*+]|\d+[.)])\s+/.test(line);
    slides.at(-1)!.lines.push({ text: line.replace(/^\s*(?:[-*+]|\d+[.)]|#{3,6})\s+/, "").replace(/\*\*|__|`/g, ""), bullet });
  }
  // Clean slides: transparent frames, dark text, a centred title slide, then title + bullets; frames are title/outline placeholders for PowerPoint.
  const frame = (cls: "title" | "subtitle" | "outline", style: string, x: string, y: string, width: string, height: string, body: string) =>
    `<draw:frame presentation:style-name="${style}" presentation:class="${cls}" svg:x="${x}" svg:y="${y}" svg:width="${width}" svg:height="${height}"><draw:text-box>${body}</draw:text-box></draw:frame>`;
  const para = (style: string, text: string) => `<text:p text:style-name="${style}">${escape(text)}</text:p>`;
  const pages = slides.map((slide, index) => {
    const cover = index === 0 && slide.lines.length <= 2 && slide.lines.every(line => !line.bullet);
    const body = cover ? slide.lines.map(line => para("PS", line.text)).join("")
      : slide.lines.map(line => line.bullet ? `<text:list text:style-name="L"><text:list-item>${para("PB", line.text)}</text:list-item></text:list>` : para("PT", line.text)).join("");
    return `<draw:page draw:name="Slide ${index + 1}" draw:master-page-name="Default" draw:style-name="DP">`
      + (cover ? frame("title", "GT", "2cm", "4.6cm", "24cm", "3.4cm", para("PC", slide.title)) + (body ? frame("subtitle", "GB", "2cm", "8.2cm", "24cm", "3cm", body) : "")
        : frame("title", "GT", "1.6cm", "0.9cm", "24.8cm", "2.4cm", para("PH", slide.title)) + (body ? frame("outline", "GB", "1.6cm", "3.6cm", "24.8cm", "11cm", body) : ""))
      + "</draw:page>";
  }).join("");
  const text = (name: string, size: string, extra = "", paragraph = "") => `<style:style style:name="${name}" style:family="paragraph"><style:paragraph-properties ${paragraph}/><style:text-properties fo:font-family="Helvetica Neue" style:font-family-generic="swiss" fo:font-size="${size}" ${extra}/></style:style>`;
  return `<?xml version="1.0" encoding="UTF-8"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation">
<office:automatic-styles>
<style:page-layout style:name="PM"><style:page-layout-properties fo:margin-top="0cm" fo:margin-bottom="0cm" fo:margin-left="0cm" fo:margin-right="0cm" fo:page-width="28cm" fo:page-height="15.75cm" style:print-orientation="landscape"/></style:page-layout>
<style:style style:name="DP" style:family="drawing-page"><style:drawing-page-properties draw:fill="solid" draw:fill-color="#ffffff" presentation:background-visible="true"/></style:style>
<style:style style:name="GT" style:family="presentation"><style:graphic-properties draw:stroke="none" draw:fill="none" draw:textarea-vertical-align="bottom" fo:padding="0cm"/></style:style>
<style:style style:name="GB" style:family="presentation"><style:graphic-properties draw:stroke="none" draw:fill="none" draw:textarea-vertical-align="top" fo:padding="0cm"/></style:style>
${text("PC", "40pt", 'fo:font-weight="bold" fo:color="#1d1d1f"', 'fo:text-align="center"')}${text("PS", "22pt", 'fo:color="#5f6368"', 'fo:text-align="center" fo:margin-top="0.2cm"')}
${text("PH", "30pt", 'fo:font-weight="bold" fo:color="#1d1d1f"', 'fo:text-align="start"')}${text("PB", "22pt", 'fo:color="#202124"', 'fo:text-align="start" fo:margin-bottom="0.4cm"')}${text("PT", "22pt", 'fo:color="#202124"', 'fo:text-align="start" fo:margin-bottom="0.4cm"')}
<text:list-style style:name="L"><text:list-level-style-bullet text:level="1" text:bullet-char="•" text:bullet-relative-size="100%"><style:list-level-properties text:space-before="0.2cm" text:min-label-width="0.8cm"/><style:text-properties fo:font-family="Helvetica Neue" style:font-family-generic="swiss" fo:color="#1893ff" fo:font-size="22pt"/></text:list-level-style-bullet></text:list-style>
</office:automatic-styles>
<office:master-styles><style:master-page style:name="Default" style:page-layout-name="PM" draw:style-name="DP"/></office:master-styles><office:body><office:presentation>${pages}</office:presentation></office:body></office:document>`;
}

async function zipArchive(entries: { name: string; data: Uint8Array }[]) {
  const parts: Uint8Array[] = [], central: Uint8Array[] = []; let offset = 0;
  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name), packed = await deflate(entry.data), crc = crc32(entry.data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(entry.data.length, 22); local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46); head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(20, 6); head.writeUInt16LE(0x0800, 8); head.writeUInt16LE(8, 10);
    head.writeUInt32LE(crc, 16); head.writeUInt32LE(packed.length, 20); head.writeUInt32LE(entry.data.length, 24); head.writeUInt16LE(name.length, 28); head.writeUInt32LE(offset, 42);
    parts.push(local, name, packed); central.push(head, name); offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}
async function unzipArchive(call: FunctionCall, bytes: Uint8Array) {
  try { return await readArchive(call, bytes); }
  catch (error) { if (error instanceof RangeError) fail(call, "the zip is damaged"); throw error; }
}
async function readArchive(call: FunctionCall, bytes: Uint8Array) {
  const data = Buffer.from(bytes), entries: { name: string; data: Uint8Array }[] = [];
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) fail(call, "this isn't a zip file");
  let at = data.readUInt32LE(end + 16), total = 0;
  for (let n = data.readUInt16LE(end + 10); n > 0; n--) {
    if (data.readUInt32LE(at) !== 0x02014b50) fail(call, "the zip's directory is damaged");
    const method = data.readUInt16LE(at + 10), packed = data.readUInt32LE(at + 20), size = data.readUInt32LE(at + 24), nameLength = data.readUInt16LE(at + 28);
    const extra = data.readUInt16LE(at + 30), comment = data.readUInt16LE(at + 32), local = data.readUInt32LE(at + 42), flags = data.readUInt16LE(at + 8), crc = data.readUInt32LE(at + 16);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString(flags & 0x800 ? "utf8" : "latin1");
    at += 46 + nameLength + extra + comment;
    if (name.endsWith("/") || name.startsWith("__MACOSX/") || hiddenPart(name.replaceAll("\\", "/"))) continue;
    if (name.startsWith("/") || name.split(/[\\/]/).some(part => part === ".." || part === "")) continue;
    if (data.readUInt16LE(local + 6) & 1) fail(call, "the zip is password-protected", "Ask the user for an unprotected copy.");
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28), raw = data.subarray(start, start + packed);
    if (start + packed > data.length) fail(call, `${name} runs past the end of the zip`);
    // The header's size is the archive's claim: cap the inflate there and check the real size and CRC, so a crafted entry can't expand without bound.
    if (entries.length >= entryLimit || total + size > sizeLimit) throw new OxError("resource_limit", `${call.name}: the zip has more than ${entryLimit} files or 200 MB`, "Ask the user for a smaller archive.");
    if (method !== 0 && method !== 8) fail(call, `${name} uses an unsupported compression method`);
    const content = method === 8 ? new Uint8Array(await inflate(raw, { maxOutputLength: Math.max(1, size) }).catch(() => fail(call, `${name} is damaged or larger than it claims`))) : new Uint8Array(raw);
    if (content.length !== size || crc32(content) !== crc) fail(call, `${name} is damaged`);
    total += content.length;
    entries.push({ name: name.replaceAll("\\", "/"), data: content });
  }
  return entries;
}

export const fileToolsModule: VMFactory = (context: VMContext) => {
  if (!fileToolsEnabled()) return {};
  officeProfile = join(context.paths.state, "libreoffice-profile");
  const exists = (call: FunctionCall, path: string) => call.profile.statFile(path).then(() => true, () => false);
  const destination = async (call: FunctionCall, requested: unknown, extensions: string[]) => {
    const path = profilePath(String(requested ?? "").trim(), call.conversationId);
    if (!path || reserved.has(path.split("/")[0]!) || path === "MEMORY.md" || /\/(conversation\.json|turns\.jsonl)$/.test(path)) throw new OxError("permission_denied", `${call.name}: files can't be saved there`, "Save in this chat's folder or a shared folder such as reports/.");
    if (extensions.length && !extensions.includes(ext(path))) fail(call, `to must end in .${extensions.join(" or .")}`);
    if (!call.args.overwrite && await exists(call, path)) throw new OxError("already_exists", `${call.name}: ${path} already exists`, "Choose another name, or pass overwrite: true only if the user wants it replaced.");
    return path;
  };
  const source = async (call: FunctionCall, requested: unknown) => {
    const path = profilePath(String(requested ?? "").trim(), call.conversationId);
    const { entry, file } = await call.profile.openFile(path);
    if (entry.size > sizeLimit) throw new OxError("resource_limit", `${call.name}: ${path} is larger than 200 MB`, "Ask the user for a smaller file.");
    return { path: entry.path, data: new Uint8Array(await file.arrayBuffer()) };
  };
  const scratchDir = async () => { const dir = join(context.paths.scratch, `files-${crypto.randomUUID()}`); await mkdir(dir, { recursive: true, mode: 0o700 }); return dir; };
  const save = async (call: FunctionCall, path: string, data: Uint8Array | string) => { await call.profile.writeFile(path, data); return path; };

  async function convert(call: FunctionCall) {
    const input = await source(call, call.args.from), from = ext(input.path), toPath = String(call.args.to ?? ""), to = ext(toPath);
    if (from === to) fail(call, "from and to have the same format", "Use ox.fs.copy to copy a file.");
    const title = stemOf(input.path), text = () => new TextDecoder().decode(input.data);
    const scratch = await scratchDir();
    try {
      const local = join(scratch, `${title.replace(/[^\p{L}\p{N}._-]+/gu, "-") || "file"}.${from}`);
      const viaOffice = async (bytes: Uint8Array | string, extension: string, target: string, infilter?: string) => {
        const file = join(scratch, `source.${extension}`); await writeFile(file, bytes, { mode: 0o600 });
        return office(call, scratch, file, target, infilter);
      };
      const one = async (files: string[]) => [await save(call, await destination(call, toPath, [to]), new Uint8Array(await readFile(files[0]!)))];
      const html = () => from === "md" || from === "markdown" ? page(Bun.markdown.html(text()), title) : from === "txt" ? page(`<pre style="white-space:pre-wrap;font-family:inherit">${escape(text())}</pre>`, title) : text();
      const rows = () => from === "json" ? jsonRows(call, text()) : parseDelimited(text().replace(/^\uFEFF/, ""), from === "tsv" ? "\t" : ",");
      let files: string[];
      if (["pdf", "png", "jpg", "jpeg"].includes(to) && (markup.has(from) || from === "svg" || (tables.has(from) && to === "pdf"))) {
        const body = from === "svg" ? `<!doctype html><html><body style="margin:0;background:#fff">${text()}</body></html>` : tables.has(from) ? tableHTML(rows(), title) : html();
        files = [await save(call, await destination(call, toPath, [to]), await render(body, to === "pdf" ? "pdf" : to === "png" ? "png" : "jpg", from === "svg"))];
      } else if (from === "pdf" && (to === "png" || to === "txt")) {
        await writeFile(local, input.data, { mode: 0o600 });
        if (to === "txt") {
          const tool = Bun.which("pdftotext"); if (!tool) throw new OxError("not_supported", `${call.name}: needs pdftotext on this Host`, "Read the PDF with ox.fs.read instead.");
          const result = checked(call, await run(tool, ["-layout", local, "-"], call.signal), "pdftotext");
          files = [await save(call, await destination(call, toPath, ["txt"]), result.output)];
        } else {
          const tool = Bun.which("pdftoppm"); if (!tool) throw new OxError("not_supported", `${call.name}: needs pdftoppm (poppler) on this Host`, "Tell the user this conversion isn't available.");
          checked(call, await run(tool, ["-r", "150", "-png", "-f", "1", "-l", String(pageLimit), local, join(scratch, "page")], call.signal), "pdftoppm");
          const pages = (await readdir(scratch)).filter(name => /^page-\d+\.png$/.test(name)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
          if (!pages.length) throw new OxError("operation_failed", `${call.name}: the PDF could not be rendered`, "The file may be damaged; don't retry it unchanged.");
          const base = toPath.replace(/\.png$/i, "");
          files = [];
          for (const [index, name] of pages.entries()) files.push(await save(call, await destination(call, pages.length === 1 ? toPath : `${base}-${index + 1}.png`, ["png"]), new Uint8Array(await readFile(join(scratch, name)))));
        }
      } else if ((textDoc.has(from) || sheet.has(from) || slides.has(from)) && to === "png") {
        await writeFile(local, input.data, { mode: 0o600 });
        const pdf = await office(call, scratch, local, "pdf"), tool = Bun.which("pdftoppm");
        if (!tool) throw new OxError("not_supported", `${call.name}: needs pdftoppm (poppler) on this Host`, "Convert to .pdf instead.");
        checked(call, await run(tool, ["-r", "150", "-png", "-f", "1", "-l", String(pageLimit), pdf[0]!, join(scratch, "page")], call.signal), "pdftoppm");
        const pages = (await readdir(scratch)).filter(name => /^page-\d+\.png$/.test(name)).sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
        const base = toPath.replace(/\.png$/i, "");
        files = [];
        for (const [index, name] of pages.entries()) files.push(await save(call, await destination(call, pages.length === 1 ? toPath : `${base}-${index + 1}.png`, ["png"]), new Uint8Array(await readFile(join(scratch, name)))));
      } else if (sheet.has(from) && to === "csv") {
        await writeFile(local, input.data, { mode: 0o600 });
        const outputs = await office(call, scratch, local, "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1");
        const base = toPath.replace(/\.csv$/i, "");
        files = [];
        for (const file of outputs) {
          const name = new RegExp(`^${title.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(.+)\\.csv$`, "u").exec(basename(file))?.[1];
          files.push(await save(call, await destination(call, outputs.length === 1 ? toPath : `${base}-${name ?? basename(file, ".csv")}.csv`, ["csv"]), new Uint8Array(await readFile(file))));
        }
      } else if ((textDoc.has(from) && ["docx", "odt", "rtf", "pdf", "html", "txt", "doc"].includes(to)) || (sheet.has(from) && ["xlsx", "ods", "pdf", "html", "xls"].includes(to)) || (slides.has(from) && ["pptx", "odp", "pdf", "ppt"].includes(to))) {
        await writeFile(local, input.data, { mode: 0o600 });
        files = await one(await office(call, scratch, local, to === "txt" ? "txt:Text (encoded):UTF8" : to));
      } else if (tables.has(from) && ["xlsx", "ods", "csv", "html"].includes(to)) {
        const table = rows();
        if (to === "csv") files = [await save(call, await destination(call, toPath, ["csv"]), csvText(table))];
        else if (to === "html") files = [await save(call, await destination(call, toPath, ["html"]), tableHTML(table, title))];
        else files = await one(await viaOffice(csvText(table), "csv", to, "Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false"));
      } else if (markup.has(from) && ["docx", "odt", "rtf", "doc", "html"].includes(to)) {
        if (to === "html") files = [await save(call, await destination(call, toPath, ["html"]), html())];
        else files = await one(await viaOffice(offline(html()), "html", to === "docx" ? "docx:MS Word 2007 XML" : to, "HTML (StarWriter)"));
      } else if ((from === "md" || from === "markdown" || from === "txt") && ["pptx", "odp"].includes(to)) {
        files = await one(await viaOffice(outlineSlides(text(), title), "fodp", to === "pptx" ? "pptx:Impress MS PowerPoint 2007 XML" : to));
      } else fail(call, `converting .${from} to .${to} isn't supported`, "Use a supported pair from ox.fs.convert's description, for example write CSV or Markdown first, then convert it.");
      context.logs.info("files", `convert from=${from} to=${to} files=${files.length}`);
      return { path: files[0]!, files };
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }

  async function collect(call: FunctionCall, path: string, prefix: string, entries: { name: string; data: Uint8Array }[], total: { bytes: number }) {
    const info = await call.profile.statFile(path);
    if (info.kind === "directory") {
      for (const child of await call.profile.listFiles(path)) await collect(call, child.path, `${prefix}${info.name}/`, entries, total);
      return;
    }
    if (/\/(conversation\.json|turns\.jsonl)$/.test(info.path)) return;
    const { data } = await source(call, `/${info.path}`);
    total.bytes += data.length;
    if (entries.length >= entryLimit || total.bytes > sizeLimit) throw new OxError("resource_limit", `${call.name}: more than ${entryLimit} files or 200 MB`, "Zip fewer or smaller files.");
    entries.push({ name: `${prefix}${info.name}`, data });
  }

  return {
    handlers: {
      "ox.fs.convert": async call => call.untimed(() => convert(call)),
      "ox.fs.zip": async call => call.untimed(async () => {
        const to = await destination(call, call.args.to, ["zip"]), entries: { name: string; data: Uint8Array }[] = [], total = { bytes: 0 };
        for (const item of call.args.paths as string[]) await collect(call, profilePath(item, call.conversationId), "", entries, total);
        const names = new Set<string>();
        for (const entry of entries) { let name = entry.name, n = 2; while (names.has(name)) name = entry.name.replace(/(\.[^./]+)?$/, ` (${n++})$1`); names.add(entry.name = name); }
        const archive = await zipArchive(entries);
        await save(call, to, archive);
        context.logs.info("files", `zip entries=${entries.length} bytes=${archive.length}`);
        return { path: to, entries: entries.length, bytes: archive.length };
      }),
      "ox.fs.unzip": async call => call.untimed(async () => {
        const archive = await source(call, call.args.from), folder = profilePath(String(call.args.to ?? "").trim(), call.conversationId);
        if (!folder || reserved.has(folder.split("/")[0]!) || /\/(conversation\.json|turns\.jsonl)$/.test(folder)) throw new OxError("permission_denied", `${call.name}: files can't be extracted there`, "Extract into this chat's folder or a shared folder.");
        if (await exists(call, folder) && (await call.profile.listFiles(folder)).length) throw new OxError("already_exists", `${call.name}: ${folder} isn't empty`, "Choose a new folder name.");
        const files: string[] = [];
        for (const entry of await unzipArchive(call, archive.data)) files.push(await save(call, `${folder}/${entry.name}`, entry.data));
        context.logs.info("files", `unzip entries=${files.length}`);
        return { path: folder, files };
      }),
    },
  };
};

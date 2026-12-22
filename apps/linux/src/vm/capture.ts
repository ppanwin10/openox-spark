import { constants } from "node:fs";
import { chromium } from "playwright-core";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { OxError } from "@openox/agent/linux";
import { pictureLimit } from "./capture-marks";
import { holdDownloads, holdExternalLaunches, offlineLaunch } from "./offline-browser";

/**
 * Decision 0113 §5 (OPENOX_CODE_CAPTURE): a page of a shared folder run in the Host's own headless Chromium, offline, and photographed. No `file:` address is used and no server is
 * started: the page is loaded from a made-up origin, every request to it is answered here from the page's own folder, and every other request is refused.
 */
const ORIGIN = "http://capture.invalid";
const limit = { stepMs: 5_000, waitMs: 2_000, requests: 200, file: 2 * 1024 * 1024, picture: pictureLimit, fullPage: 6_000, text: 4_000, notes: 12, note: 200, waiting: 2 };
/** The time a capture may take in all; tests shorten it. */
const totalMs = () => Number(process.env.OPENOX_CAPTURE_MS) > 0 ? Number(process.env.OPENOX_CAPTURE_MS) : 30_000;
const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".map": "application/json" };
// Everything the page may do is its own; the same-origin rule is repeated in the page's headers in case a request ever escaped the routing.
const policy = "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'none'; form-action 'none'; base-uri 'self'";

export type CaptureStep = { fill: string; text: string } | { click: string } | { waitForText: string } | { wait: number };
export type CaptureResult = { png: Uint8Array; width: number; height: number; text: string; notes: string[]; steps: { kind: string; ok: boolean; note?: string }[]; problems: number };

const short = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, limit.note);

/**
 * The bytes of a regular file, read from the file that was checked: it has one name, it is not larger than `most`, it is opened without following a link, it is the same file the first look showed
 * (a name swapped for a link in between is not read), and afterwards its path still leads to it with no link on the way. Anything else is nothing.
 */
export async function readSafely(path: string, most: number, ownerOnly = false): Promise<Buffer | undefined> {
  const before = await lstat(path).catch(() => undefined);
  if (!before?.isFile() || before.nlink > 1 || before.size > most) return undefined;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > 1 || info.size > most || info.ino !== before.ino || info.dev !== before.dev) return undefined;
    if (ownerOnly && (info.mode & 0o077 || info.uid !== process.getuid?.())) return undefined;
    const bytes = Buffer.alloc(info.size);
    let filled = 0;
    while (filled < info.size) {
      const { bytesRead } = await handle.read(bytes, filled, info.size - filled, filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    if (filled !== info.size) return undefined;
    const after = await lstat(path).catch(() => undefined);
    if (!after || after.ino !== info.ino || after.dev !== info.dev || await realpath(path).catch(() => "") !== path) return undefined;
    if (ownerOnly && (after.size !== info.size || after.ctimeMs !== info.ctimeMs || after.mtimeMs !== info.mtimeMs)) return undefined;
    return bytes;
  } catch { return undefined; } finally { await handle.close().catch(() => {}); }
}

/** The page the agent named: an .html or .htm file inside the shared folder, by a path with no way out, and no link on the way. */
export async function pageFile(folder: string, requested: unknown) {
  const text = String(requested ?? "").trim();
  if (!text || text.includes("\0") || text.includes("\\") || text.startsWith("/")) throw new OxError("invalid_argument", "path must be an .html file inside the shared folder, written without a leading slash.");
  const parts = text.split("/").filter(part => part && part !== ".");
  if (!parts.length || parts.some(part => part === ".." || part.startsWith("."))) throw new OxError("invalid_argument", "path must stay inside the shared folder, without \"..\" or hidden files.");
  if (![".html", ".htm"].includes(extname(parts.at(-1)!).toLowerCase())) throw new OxError("invalid_argument", "Only an .html or .htm page can be captured.");
  let current = folder;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info) throw new OxError("not_found", `There is no ${parts.slice(0, index + 1).join("/")} in the shared folder.`);
    if (info.isSymbolicLink()) throw new OxError("permission_denied", "Symbolic links in shared folders are not followed.");
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) throw new OxError("invalid_argument", `${parts.slice(0, index + 1).join("/")} is not ${index < parts.length - 1 ? "a folder" : "a file"}.`);
    if (index === parts.length - 1 && info.nlink > 1) throw new OxError("invalid_argument", `${parts.join("/")} has more than one name (a hard link), so it is not captured.`);
  }
  const real = await realpath(current).catch(() => undefined);
  // A page the Host may not open has no real path to look at.
  if (real === undefined) throw new OxError("permission_denied", `${parts.join("/")} can't be read by the Host.`);
  // A folder that ignores case (the usual one on a Mac) finds the page under any spelling: only its own spelling is the page, and the other is said to be missing.
  if (real !== current && real.toLowerCase() === current.toLowerCase()) throw new OxError("not_found", `There is no ${parts.join("/")} in the shared folder (check the capital letters).`);
  if (real !== current) throw new OxError("permission_denied", "That page is not inside the shared folder.");
  return { file: current, root: dirname(current), name: parts.at(-1)!, relative: parts.join("/") };
}

/** What the page asked for, answered from its own folder: a file below it, not hidden, not a link, no larger than 2 MB. */
async function answer(root: string, url: URL) {
  let parts: string[];
  try { parts = decodeURIComponent(url.pathname).split("/").filter(Boolean); } catch { return undefined; }
  if (parts.some(part => part === "." || part === ".." || part.startsWith(".") || part.includes("\0") || part.includes("\\"))) return undefined;
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info || info.isSymbolicLink()) return undefined;
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) return undefined;
  }
  if (!parts.length) return undefined;
  const body = await readSafely(current, limit.file);
  return body && { body: new Uint8Array(body), type: types[extname(current).toLowerCase()] ?? "application/octet-stream" };
}

// One capture at a time on this Host, and a short line behind it.
let tail: Promise<unknown> = Promise.resolve(), waiting = 0, running = 0, launched = 0;
/** How many browsers a capture has open right now, and how many it has started in all (a test shows none is left behind, and none is started for a request that was stopped). */
export const browsersOpen = () => running;
export const browsersStarted = () => launched;
export async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  if (waiting >= limit.waiting) throw new OxError("busy", "Another picture is being taken; wait for it and try once more.", "Try again in a moment; do not take several at once.");
  waiting += 1;
  const next = tail.catch(() => {}).then(work);
  tail = next.catch(() => {}).finally(() => { waiting -= 1; });
  return next;
}

export async function capturePage(options: { root: string; page: string; width: number; height: number; fullPage: boolean; steps: CaptureStep[]; signal: AbortSignal }): Promise<CaptureResult> {
  // A request that was stopped while this waited its turn takes no picture.
  options.signal.throwIfAborted();
  const { root, width, height } = options, notes: string[] = [], took: CaptureResult["steps"] = [];
  const note = (text: string) => { if (notes.length < limit.notes && !notes.includes(short(text))) notes.push(short(text)); };
  const started = Date.now(), deadline = started + totalMs();
  // Nothing the page does reaches the network: a request the page makes is answered or refused here, and every connection the browser opens itself (a navigation, a window, a frame, a form, a preconnect, WebRTC) is held
  // by the rules in offline-browser.ts, which the Host's other page-running browser (ox.fs.convert's, decision 0116) takes too.
  const browser = await chromium.launch({ channel: "chromium", headless: true, ...offlineLaunch() }).catch(() => {
    throw new OxError("unavailable", "This computer's browser can't be started, so no picture could be taken.", "Tell the user the picture could not be taken; do not draw one instead.");
  });
  running += 1;
  launched += 1;
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void browser.close().catch(() => {}); }, totalMs());
  const stop = () => { void browser.close().catch(() => {}); };
  options.signal.addEventListener("abort", stop, { once: true });
  // Stopped while the browser was starting: the listener above would not hear it.
  if (options.signal.aborted) stop();
  let downloads: ReturnType<typeof holdDownloads> | undefined;
  try {
    await holdExternalLaunches(browser);
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, javaScriptEnabled: true, serviceWorkers: "block", offline: true, acceptDownloads: false });
    downloads = holdDownloads(context, () => note("a download was cancelled"));
    let served = 0;
    await context.route("**/*", async route => {
      // A handler that throws would be an unhandled rejection, which ends the Host: whatever goes wrong here, the request is refused.
      try {
        const address = route.request().url();
        // Inline data, blobs the page makes and about:blank are the page's own; any other address that is not the page's folder is refused (and noted when the browser reports it failed).
        if (/^(data|blob|about):/.test(address)) return await route.continue();
        let url: URL | undefined;
        try { url = new URL(address); } catch { /* an address that does not parse is refused below */ }
        if (!url || url.origin !== ORIGIN) return await route.abort("blockedbyclient");
        if (++served > limit.requests) { note(`refused: more than ${limit.requests} files`); return await route.abort("blockedbyclient"); }
        const found = await answer(root, url);
        if (!found) return await route.fulfill({ status: 404, contentType: "text/plain; charset=utf-8", body: "Not found", headers: { "cache-control": "no-store" } });
        return await route.fulfill({ status: 200, contentType: found.type, body: Buffer.from(found.body), headers: { "cache-control": "no-store", "content-security-policy": policy } });
      } catch { await route.abort("failed").catch(() => {}); }
    });
    const tab = await context.newPage();
    context.on("page", other => { if (other !== tab) { note("a new window was closed"); void other.close().catch(() => {}); } });
    tab.on("dialog", dialog => { note(`a ${dialog.type()} was dismissed`); void dialog.dismiss().catch(() => {}); });
    tab.on("requestfailed", request => { if (!request.url().startsWith(`${ORIGIN}/`)) note(`refused: ${request.url()} (${request.failure()?.errorText ?? "blocked"})`); });
    tab.on("response", response => { if (response.status() === 404 && response.url().startsWith(`${ORIGIN}/`)) note(`not found: ${new URL(response.url()).pathname}`); });
    // A load that failed is noted above, with its reason, and a missing file just before; the browser's own line about it adds nothing.
    tab.on("console", message => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) note(`the page logged: ${message.text()}`); });
    tab.on("pageerror", error => note(`the page failed: ${error.message}`));
    const main = await tab.goto(`${ORIGIN}/${options.page.split("/").map(encodeURIComponent).join("/")}`, { waitUntil: "load", timeout: Math.max(1, deadline - Date.now()) });
    // The page itself did not load (too large, a link, a file with two names, gone since it was looked at): what is photographed would be an error page, which is no picture of the work.
    if (main?.status() !== 200) throw new OxError("operation_failed", "The page could not be loaded (it may be larger than 2 MB, a link, a file with more than one name, or gone), so no picture was taken.", "Tell the user the page could not be loaded; do not draw a picture instead.");
    await tab.waitForTimeout(300);
    for (const step of options.steps) {
      const kind = "fill" in step ? "fill" : "click" in step ? "click" : "waitForText" in step ? "waitForText" : "wait";
      try {
        const timeout = Math.max(1, Math.min(limit.stepMs, deadline - Date.now()));
        if ("fill" in step) await tab.locator(step.fill).first().fill(step.text, { timeout });
        else if ("click" in step) await tab.locator(step.click).first().click({ timeout });
        else if ("waitForText" in step) await tab.getByText(step.waitForText).first().waitFor({ state: "visible", timeout });
        else await tab.waitForTimeout(Math.min(step.wait, limit.waitMs));
        took.push({ kind, ok: true });
      } catch (error) {
        if (timedOut || options.signal.aborted) throw error;
        took.push({ kind, ok: false, note: short(String((error as Error)?.message ?? error).split("\n")[0]!) });
      }
      // A real click gives the browser's free launch of another program back (the one the Host spent before the page ran), whether the click worked or not: spent again, so a script's navigation later is still refused.
      if (kind === "click") await holdExternalLaunches(browser);
    }
    const text = (await tab.evaluate(() => document.body?.innerText ?? "")).slice(0, limit.text);
    const full = options.fullPage ? await tab.evaluate(() => document.documentElement.scrollHeight) : 0;
    const pictureHeight = options.fullPage ? Math.min(Math.max(full, height), limit.fullPage) : height;
    const png = new Uint8Array(options.fullPage ? await tab.screenshot({ type: "png", fullPage: true, clip: { x: 0, y: 0, width, height: pictureHeight } }) : await tab.screenshot({ type: "png" }));
    if (png.length > limit.picture) throw new OxError("resource_limit", "The picture is larger than 5 MB.", "Ask for a smaller size, or leave out fullPage.");
    // What went wrong while it was taken: a step that did not work, a file the page could not load, an error it logged. The card says how many, so a picture that was taken with trouble is not shown as a clean one.
    const problems = took.filter(step => !step.ok).length + notes.filter(line => /^(refused|not found|the page (logged|failed))/.test(line)).length;
    return { png, width, height: pictureHeight, text, notes, steps: took, problems };
  } catch (error) {
    if (error instanceof OxError) throw error;
    if (options.signal.aborted) throw new OxError("cancelled", "The picture was stopped.", "Stop. Do not retry unless the user asks.");
    if (timedOut || (error as Error)?.name === "TimeoutError") throw new OxError("timed_out", `The page did not finish within ${Math.round(totalMs() / 1000)} seconds, so no picture was taken.`, "Look for a loop or a request that never ends in the page; do not draw a picture instead.");
    throw new OxError("operation_failed", `The picture could not be taken: ${short(String((error as Error)?.message ?? error).split("\n")[0]!)}`, "Tell the user what failed; do not draw a picture instead.");
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", stop);
    // Every download of every window is cancelled and waited for before the browser closes (decision 0116: a browser closed mid-download leaves a file in the person's Downloads folder).
    await downloads?.settle();
    await browser.close().catch(() => {});
    running -= 1;
  }
}

/** The short hash the repository nearest the page was at, read from its files (no process is run, so no hook can): none when there is no repository or it can't be read. The files are the repository's own, which an agent can write. */
export async function headOf(share: string, from: string): Promise<string | undefined> {
  for (let directory = from; ; directory = dirname(directory)) {
    const git = join(directory, ".git"), info = await lstat(git).catch(() => undefined);
    if (info?.isDirectory()) return readHead(git);
    if (info || directory === share || directory === dirname(directory)) return undefined;
  }
}
const readText = async (path: string, most: number) => (await readSafely(path, most))?.toString("utf8") ?? "";
async function readHead(git: string) {
  const hex = /^[0-9a-f]{40}$/;
  const head = (await readText(join(git, "HEAD"), 4_096)).trim();
  if (hex.test(head)) return head.slice(0, 7);
  const ref = /^ref: (refs\/[A-Za-z0-9._/-]+)$/.exec(head)?.[1];
  if (!ref || ref.split("/").includes("..")) return undefined;
  const loose = (await readText(join(git, ref), 4_096)).trim();
  if (hex.test(loose)) return loose.slice(0, 7);
  const packed = (await readText(join(git, "packed-refs"), 1_048_576)).split("\n").find(line => line.endsWith(` ${ref}`))?.slice(0, 40);
  return packed && hex.test(packed) ? packed.slice(0, 7) : undefined;
}

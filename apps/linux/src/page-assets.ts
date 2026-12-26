import { isUtf8 } from "node:buffer";
import { extname, posix } from "node:path";
import { decodeImage, FileError, type LinuxProfile } from "@openox/agent/linux";
import { HTTPError } from "./http";

const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".css": "text/css", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".m4a": "audio/mp4", ".ogg": "audio/ogg" };
const eachLimit = 8 * 1024 * 1024, totalLimit = 16 * 1024 * 1024, lookupLimit = 200;
const incomplete = () => new HTTPError(422, "A page image or file is missing or could not be decoded. Check the page files and try again.", "page_asset_incomplete");
const excess = () => new HTTPError(413, "The linked page exceeds its local file budget.");
const changed = () => new HTTPError(409, "The page files changed. Reopen the Space.");
type Files = Awaited<ReturnType<LinuxProfile["spacePageAssets"]>>;
type Kind = "image" | "media" | "style";
type Inline = (value: string, kind: Kind, folder: string) => Promise<string | undefined>;

async function embeddedImage(url: string, signal?: AbortSignal) {
  const comma = url.indexOf(","), header = url.slice(5, comma).toLowerCase();
  if (comma < 0 || !header.startsWith("image/")) throw incomplete();
  const payload = url.slice(comma + 1).split("#", 1)[0]!;
  let bytes: Buffer;
  try {
    const data = payload.includes("%") ? decodeURIComponent(payload) : payload;
    bytes = header.endsWith(";base64") ? Buffer.from(Uint8Array.fromBase64(data)) : Buffer.from(data);
  } catch (cause) { throw Object.assign(incomplete(), { cause }); }
  await checkedImage(header.split(";", 1)[0]!, bytes, signal);
}

async function checkedImage(type: string, bytes: Buffer, signal?: AbortSignal, local?: { inline: Inline; folder: string }) {
  signal?.throwIfAborted();
  if (type !== "image/svg+xml") {
    if (!["image/png", "image/gif", "image/jpeg", "image/webp"].includes(type)) throw incomplete();
    try { await decodeImage(bytes, type.slice(6)); }
    catch (cause) { throw Object.assign(incomplete(), { cause }); }
    return bytes;
  }
  if (!isUtf8(bytes) || bytes.includes("<!ENTITY")) throw incomplete();
  let root: Bun.XML.Node;
  try { root = Bun.XML.parse(bytes, { compact: false }); }
  catch (cause) { throw Object.assign(incomplete(), { cause }); }
  if (root.name !== "svg" || root.attributes.xmlns !== "http://www.w3.org/2000/svg") throw incomplete();
  let rewritten = false;
  const nodes = [root];
  while (nodes.length) {
    const node = nodes.pop()!;
    for (const child of node.children) if (typeof child !== "string" && "name" in child) nodes.push(child);
    if (!/^(?:[^:]+:)?(?:image|feImage)$/.test(node.name)) continue;
    const key = "href" in node.attributes ? "href" : "xlink:href", value = node.attributes[key]?.trim();
    if (!value) throw incomplete();
    if (value.startsWith("#")) continue;
    if (/^data:/i.test(value)) await embeddedImage(value, signal);
    else {
      const data = local && await local.inline(value, "image", local.folder);
      if (!data) throw incomplete();
      node.attributes[key] = data;
      rewritten = true;
    }
  }
  return rewritten ? Buffer.from(Bun.XML.stringify(root)) : bytes;
}

function target(value: string, folder: string, strict: boolean) {
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.startsWith("#")) return;
  let path: string;
  try { path = decodeURI(value.split(/[?#]/, 1)[0]!); }
  catch (cause) { if (strict) throw Object.assign(incomplete(), { cause }); return; }
  if (strict && (path.startsWith("/") || /[\\\x00-\x1f\x7f]|%2f|%5c/i.test(path) || path.split("/").some(part => part.startsWith(".") && part !== "."))) return;
  const resolved = posix.normalize(path.startsWith("/") ? path.slice(1) : posix.join(folder === "." ? "" : folder, path));
  const type = types[extname(resolved).toLowerCase()];
  return type && !resolved.startsWith("..") ? { resolved, type } : undefined;
}

export function pageAssets(profile: LinuxProfile, signal?: AbortSignal, files?: Files) {
  const found = new Map<string, { data: string; size: number } | undefined>();
  let used = 0;
  const inline: Inline = async (value, kind, folder) => {
    if (files) {
      signal?.throwIfAborted();
      if (/^data:/i.test(value)) {
        if (kind === "image" || /^data:image\//i.test(value)) await embeddedImage(value, signal);
        return;
      }
    }
    const location = target(value, folder, !!files);
    if (!location) { if (files) throw incomplete(); return; }
    const { resolved, type } = location;
    if (files && (kind === "image" && !type.startsWith("image/") || (kind === "style") !== (type === "text/css"))) throw incomplete();
    if (found.has(resolved)) {
      const item = found.get(resolved);
      if (!item) { if (files) throw incomplete(); return; }
      if (used + item.size > totalLimit) { if (files) throw excess(); return; }
      used += item.size;
      return item.data;
    }
    if (signal?.aborted || found.size >= lookupLimit || used >= totalLimit) { if (files) throw excess(); return; }
    found.set(resolved, undefined);
    const start = used;
    let bytes: Buffer;
    if (files) {
      const file = files(resolved);
      if (!file || !file.size) throw incomplete();
      if (file.size > eachLimit || used + file.size > totalLimit) throw excess();
      used += file.size;
      try { bytes = await file.read(); }
      catch (cause) {
        signal?.throwIfAborted();
        if (cause instanceof FileError && cause.code === "invalid") throw changed();
        throw Object.assign(incomplete(), { cause });
      }
      if (type.startsWith("image/")) bytes = await checkedImage(type, bytes, signal, { inline, folder: posix.dirname(resolved) });
      if (bytes.length > eachLimit) throw excess();
    } else {
      try {
        const resource = await profile.openFile(resolved);
        if (resource.entry.size > eachLimit || used + resource.entry.size > totalLimit) return;
        bytes = Buffer.from(await resource.file.arrayBuffer());
        used += resource.entry.size;
      } catch { return; }
    }
    const data = `data:${type};base64,${bytes.toString("base64")}`;
    found.set(resolved, { data, size: used - start });
    return data;
  };
  const verify = (current: Files) => {
    for (const path of found.keys()) {
      const before = files?.(path), after = current(path);
      if (!before || !after || after.id !== before.id || after.stamp !== before.stamp || after.sha256 !== before.sha256) throw changed();
    }
  };
  return { inline, verify };
}

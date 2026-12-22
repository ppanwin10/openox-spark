import { isUtf8 } from "node:buffer";
import { extname, posix } from "node:path";
import type { LinuxProfile, Space } from "@openox/agent/linux";
import { keptPagesEnabled, largeLinkedPageEnabled, nativeAppsEnabled, phoneHostEnabled, safeSpaceEnabled } from "./config";
import { HTTPError } from "./http";
import { sha256 } from "./vm/services/support";

type Element = { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void; removeAttribute(name: string): void; remove(): void };
export type Unavailable = "missing" | "unsupported" | "failed" | "kept";

export const pagePolicy = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data: blob:; media-src data: blob:; "
  + "script-src 'unsafe-inline'; style-src 'unsafe-inline' data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src blob:; "
  + "base-uri 'none'; form-action 'none'";
export const framePolicy = `${pagePolicy}; frame-ancestors 'self'`;
const opens = `<script>(function(){var open=window.open.bind(window);window.open=function(){return null;};`
  + `document.addEventListener("click",function(event){var link=event.target&&event.target.closest?event.target.closest("a[href], area[href]"):null;`
  + `if(!link)return;var raw=(link.getAttribute("href")||"").trim();if(raw.charAt(0)==="#")return;event.preventDefault();`
  + `if(event.isTrusted&&/^(https?:|mailto:|tel:)/i.test(raw))open(raw,"_blank","noopener");},true);`;
const framed = `if(parent===window)return;var warned=false;addEventListener("error",function(event){if(!warned&&event instanceof ErrorEvent&&document.readyState!=="complete"){`
  + `warned=true;parent.postMessage({type:"ox-page",startupError:true},"*");}});`
  + `var known=-1,report=function(){var body=document.body;if(!body)return;var rect=body.getBoundingClientRect();`
  + `var height=Math.ceil(rect.top+scrollY+Math.max(rect.height,body.scrollHeight)+(parseFloat(getComputedStyle(body).marginBottom)||0));`
  + `if(height!==known){known=height;parent.postMessage({type:"ox-page",height:height},"*");}},observer=new ResizeObserver(report);`
  + `document.addEventListener("DOMContentLoaded",function(){observer.observe(document.documentElement);observer.observe(document.body);report();});addEventListener("load",report);`
  + `addEventListener("message",function(event){var data=event.data;if(event.source===parent&&data&&data.type==="ox-page"&&typeof data.ping==="number")parent.postMessage({type:"ox-page",pong:data.ping},"*");});`
  + `addEventListener("keydown",function(event){if(event.key==="Escape"&&!event.defaultPrevented)parent.postMessage({type:"ox-page",key:"Escape"},"*");});})();</script>`;
const guard = opens + framed;
/** At top level, with the apps' `oxKept` handler there (their viewer, 2d-2), a failed start and Escape go to it; in a frame, as before. */
const keptGuard = opens + `var kept=parent===window&&window.webkit&&webkit.messageHandlers&&webkit.messageHandlers.oxKept;if(kept){var told=false,`
  + `tell=function(message){try{Promise.resolve(kept.postMessage(message)).catch(function(){});}catch(error){}};`
  + `addEventListener("error",function(event){if(!told&&event instanceof ErrorEvent&&document.readyState!=="complete"){told=true;tell({type:"ox-page",startupError:true});}});`
  + `addEventListener("keydown",function(event){if(event.key==="Escape"&&!event.defaultPrevented)tell({type:"ox-page",key:"Escape"});});return;}` + framed;
const bridge = (contracts: Record<string, unknown>, source?: string, kept = false) => `<script>(()=>{const host=parent;`
  + (kept ? `const kept=host===window?window.webkit?.messageHandlers?.oxKept:undefined;if(host===window&&!kept)return;` : `if(host===window)return;`)
  + `const C=${JSON.stringify(contracts).replace(/</g, "\\u003c")},waiting=new Map(),doc=crypto.getRandomValues(new Uint32Array(2)).join("-");let next=0;`
  + `addEventListener("message",event=>{const data=event.data;if(event.source!==host||!data||data.type!=="ox-result"||data.doc!==doc||!waiting.has(data.id))return;`
  + `const entry=waiting.get(data.id);waiting.delete(data.id);if(data.ok){entry.resolve(data.value);return;}const failure=data.error||{};`
  + `const error=new Error(String(failure.message||"Service operation failed"));error.code=String(failure.code||"failed");error.recovery=String(failure.recovery||"");entry.reject(error);});`
  + `const serialize=value=>{if(value===null||typeof value!=="object"||Array.isArray(value))throw new TypeError("Expected one options object");`
  + `const json=JSON.stringify(value,(_,item)=>{if(["function","symbol","bigint"].includes(typeof item))throw new TypeError("Arguments must be JSON values");`
  + `if(typeof item==="number"&&!Number.isFinite(item))throw new TypeError("Arguments must contain finite numbers");return item;});`
  + `if(new TextEncoder().encode(json).length>1048576)throw new RangeError("Canvas request exceeds 1 MiB");return JSON.parse(json);};`
  + (kept ? `const answered=reply=>{if(reply&&reply.ok)return reply.value;const failure=reply&&reply.error||{};const error=new Error(String(failure.message||"Service operation failed"));`
    + `error.code=String(failure.code||"failed");error.recovery=String(failure.recovery||"");throw error;};` : "")
  + `const ox=Object.create(null);for(const name of Object.keys(C)){const path=name.slice(3).split(".");let target=ox;`
  + `for(const part of path.slice(0,-1))target=target[part]??=Object.create(null);`
  + `const call=async options=>{const args=serialize(options);`
  + (kept ? `if(kept)return answered(await Promise.resolve(kept.postMessage({function:name,arguments:args})).catch(failure=>({ok:false,error:{message:String(failure?.message??failure)}})));` : "")
  + `return new Promise((resolve,reject)=>{const id=++next;waiting.set(id,{resolve,reject});`
  + `host.postMessage({type:"ox-call",doc,id,function:name,arguments:args,source:${JSON.stringify(source ?? null)}},"*");});};`
  + `Object.defineProperty(call,"help",{value:()=>JSON.stringify(C[name])+"\\n\\nCanvas resolves services automatically; conversation attachment instructions do not apply."});`
  + `target[path.at(-1)]=Object.freeze(call);}`
  + `const freeze=value=>{for(const child of Object.values(value))if(child&&typeof child==="object")freeze(child);return Object.freeze(value);};`
  + `Object.defineProperty(window,"ox",{value:freeze(ox),writable:false,configurable:false});})();</script>`;
export const unavailablePage = (reason: Unavailable) => `<!doctype html><html><head><meta charset="utf-8">`
  + `<script>if(parent!==window)parent.postMessage({type:"ox-page",unavailable:"${reason}"},"*");</script></head><body></body></html>`;
/** Decision 0107 (2d-1): what any /kept/ address answers when it isn't a page a device's worker holds: no page, and its frame says it's unavailable. */
export const keptPage = unavailablePage("kept");
/** Decision 0107 (0105, step 2, 2d-1): the version of a page's bridge as a device keeps it (its guard and bridge with their top-level mode, without an opening,
 * and the policy it runs under), made at the Host's start and said with each frame's page and in the settings: a page kept with another is read again. */
export const bridgeVersion = (contracts: Record<string, unknown>) =>
  new Bun.CryptoHasher("sha256").update(`${keptGuard}${bridge(contracts, undefined, true)}${framePolicy}`).digest("hex");
const types: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".css": "text/css", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".m4a": "audio/mp4", ".ogg": "audio/ogg" };
const pageLimit = 32 * 1024 * 1024, eachLimit = 8 * 1024 * 1024, totalLimit = 16 * 1024 * 1024, lookupLimit = 200;
const linkedLimit = 47 * 1024 * 1024;
export const linkedFrameLimit = 48 * 1024 * 1024;
const documentPage = (body: string, kept: boolean, calls = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${kept ? keptGuard : guard}${calls}</head><body>${body}</body></html>`;
const pageRewriter = () => new HTMLRewriter()
  .on("img[srcset], source[srcset]", { element(element: Element) { if (!/^\s*(data|blob):/i.test(element.getAttribute("srcset") ?? "")) element.removeAttribute("srcset"); } })
  .on("meta[http-equiv]", { element(element: Element) { if (/^\s*refresh\s*$/i.test(element.getAttribute("http-equiv") ?? "")) element.remove(); } });

export async function portableSpace(profile: LinuxProfile, space?: Space) {
  const pin = process.env.OPENOX_PORTABLE_SPACE;
  if (!pin || !keptPagesEnabled() || !nativeAppsEnabled() || !safeSpaceEnabled() || phoneHostEnabled()) return false;
  const eligible = (item: Space) => !item.missing && !!item.entryPath && !item.dataGrants?.length && !item.connections?.length &&
    pin === `${sha256(item.id)}.${sha256(item.fileId)}`;
  if (space && !eligible(space)) return false;
  const spaces = await profile.library.listSpaces();
  const current = space ? spaces.find(item => item.id === space.id) : spaces.find(eligible);
  return !!current && eligible(current) && (!space || current.entryPath === space.entryPath && current.revision === space.revision) &&
    spaces.filter(item => item.entryPath === current.entryPath).length === 1;
}

export async function prepareLinkedPage(profile: LinuxProfile, space: Space, path: string, signal: AbortSignal, version?: string | null) {
  if (!largeLinkedPageEnabled() || space.entryPath !== path || !/\.html?$/i.test(path) || !await portableSpace(profile, space))
    throw new HTTPError(404, "Not found");
  const changed = () => new HTTPError(409, "The Space changed. Reopen it.");
  const { file, space: original } = await profile.spaceEntryFile(space.id);
  if (file.path !== path || original.fileId !== space.fileId || original.modified !== space.modified || original.revision !== space.revision ||
    version && version !== String(file.mtime) && version !== `${file.size}:${file.mtime}`) throw changed();
  if (file.size > linkedLimit) throw new HTTPError(413, "The linked page is too large.");
  signal.throwIfAborted();
  const opened = await profile.openFile(path);
  if (opened.entry.path !== path || opened.entry.size !== file.size) throw changed();
  const bytes = new Uint8Array(await opened.file.slice(0, file.size + 1).arrayBuffer());
  if (bytes.length !== file.size || sha256(bytes) !== file.sha256) throw changed();
  if (!bytes.length || !isUtf8(bytes)) throw new HTTPError(415, "The linked page must be UTF-8 HTML.");
  signal.throwIfAborted();
  const body = documentPage(await pageRewriter().transform(new Response(bytes)).text(), true);
  if (Buffer.byteLength(body) > linkedFrameLimit) throw new HTTPError(413, "The linked page is too large.");
  const current = await profile.spaceEntryFile(space.id);
  if (!largeLinkedPageEnabled() || current.space.fileId !== space.fileId || current.space.revision !== space.revision ||
    current.file.path !== path || current.file.id !== file.id || current.file.stamp !== file.stamp ||
    current.file.sha256 !== file.sha256 || !await portableSpace(profile, current.space)) throw changed();
  signal.throwIfAborted();
  return body;
}

/** `kept` (decision 0107, 2d-1): the page's guard and bridge have their top-level mode, for the apps' viewer of a kept page. */
export async function preparePage(profile: LinuxProfile, path: string, signal?: AbortSignal, contracts?: Record<string, unknown>,
  opening?: (path: string, sha256: string) => Promise<string | undefined>, kept = false): Promise<string | undefined> {
  if (![".html", ".htm"].includes(extname(path).toLowerCase())) throw new HTTPError(415, "Only HTML pages open this way");
  const { entry, file } = await profile.openFile(path);
  if (entry.size > pageLimit) return undefined;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isUtf8(bytes)) return undefined;
  const folder = posix.dirname(entry.path);
  const found = new Map<string, { data: string; size: number } | undefined>();
  let used = 0;
  const inline = async (value: string) => {
    if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith("//") || value.startsWith("#")) return undefined;
    let target: string;
    try { target = decodeURI(value.split(/[?#]/)[0]!); } catch { return undefined; }
    const resolved = posix.normalize(target.startsWith("/") ? target.slice(1) : posix.join(folder === "." ? "" : folder, target));
    const type = types[extname(resolved).toLowerCase()];
    if (!type || !resolved || resolved === "." || resolved.startsWith("..")) return undefined;
    if (!found.has(resolved)) {
      if (signal?.aborted || found.size >= lookupLimit || used >= totalLimit) return undefined;
      let item: { data: string; size: number } | undefined;
      try {
        const resource = await profile.openFile(resolved);
        if (resource.entry.size <= eachLimit && used + resource.entry.size <= totalLimit)
          item = { data: `data:${type};base64,${Buffer.from(await resource.file.arrayBuffer()).toString("base64")}`, size: resource.entry.size };
      } catch {}
      found.set(resolved, item);
    }
    const item = found.get(resolved);
    if (!item || used + item.size > totalLimit) return undefined;
    used += item.size;
    return item.data;
  };
  const rewrite = (attribute: string) => ({ async element(element: Element) {
    const value = element.getAttribute(attribute);
    const data = value === null ? undefined : await inline(value.trim());
    if (data) element.setAttribute(attribute, data);
  } });
  const body = await pageRewriter()
    .on("img[src], video[src], audio[src], source[src]", rewrite("src"))
    .on("video[poster]", rewrite("poster"))
    .on("link[href]", { async element(element: Element) { if (/(^|\s)stylesheet(\s|$)/i.test(element.getAttribute("rel") ?? "")) await rewrite("href").element(element); } })
    .transform(new Response(bytes)).text();
  const source = opening ? await opening(entry.path, new Bun.CryptoHasher("sha256").update(bytes).digest("hex")) : undefined;
  return documentPage(body, kept, contracts ? bridge(contracts, source, kept) : "");
}

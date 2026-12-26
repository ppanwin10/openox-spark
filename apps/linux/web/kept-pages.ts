/** Decision 0107 (0105, step 2, 2d-1): a Space's page kept on this device, shown without the Host. In a browser that keeps everything it runs in place: the page
 * hands it to its worker under a one-time address and frames that address (offline-copy.ts keeps it, file-viewer.ts frames it); its line says where it's from.
 * Where it can't run (an app from before its own viewer, a worker gone), and in a preview, the Space shows a tile. Decision 0107 (2d-2): in the apps the tile
 * has Open, which shows the page in the app's own viewer. */
import type { Space } from "@openox/agent/linux";
import { api, getContentEpoch, nativeShell, portableFormat } from "./client";
import { clock } from "./connection-ui";
import { h, icon } from "./dom";
import { spacedLatin, t, type StringKey } from "./i18n";
import { keptAnswer, keptPageTile, keptSpacePage, onCopyWiped, type KeptPage, type KeptPageData } from "./offline-copy";

let machine = (): "mac" | "computer" => "mac", showsNow = () => true;
/** The Host's computer as the person knows it (a Mac, or another computer). */
export function keptMachine(get: () => "mac" | "computer") { machine = get; }
/** Whether a kept page shows now: not while the page waits a moment for the Host as it opens from the copy. */
export function keptWhen(now: () => boolean) { showsNow = now; }
export const keptNow = () => showsNow();
/** This device as a line names it: the apps by their platform, a browser as a device. */
const device = () => {
  const platform = nativeShell()?.platform;
  return platform === "macos" ? "Mac" : platform === "ios" ? /iPad/.test(navigator.userAgent) ? "iPad" : "iPhone" : t("connDeviceDevice");
};
const say = (key: StringKey, values: Record<string, string> = {}) =>
  spacedLatin(t(key, { machine: t(machine() === "mac" ? "connMachineMac" : "connMachineComputer"), device: device(), ...values }));
/** What a kept page is told of a call that needs the Host. */
export const keptNeedsHost = () => say("keptNeedsHost");

/** A kept page's call answered without the Host, in the shape its bridge answers it. */
export type KeptResult = { ok: true; value: unknown } | { ok: false; error: { code: string; message: string; recovery: string } };
/** Decision 0107 (2d-3): with kept writes, what waits with this device's changes (offline-edits.ts) takes a kept page's saves and the reads of what it saved
 * (`call`; undefined: answered from the copy as before), says how many of a Space's changes wait for the Host and the questions the Host asks about them,
 * and hears that the app's viewer closed. */
type KeptWrites = { on(): boolean; call(space: string, name: string, args: unknown): Promise<KeptResult | undefined>; waiting(space: string): number;
  asks(space: string): HTMLElement | null; closed(): void };
let writes: KeptWrites | undefined;
export function keptWrites(hooks: KeptWrites) { writes = hooks; }
/** A kept page's call without the Host: its save, and a read of what it saved, as what waits takes them (2d-3); otherwise a readable slot as last read, or
 * the page's own answer to the same arguments of `ox.space.source.read`; anything else needs the Host. With kept writes, kept pages' calls are answered one
 * at a time, in the order they came (a read after a save sees it). */
let ordered: Promise<unknown> = Promise.resolve();
export function keptCall(path: string, space: string, name: string, args: unknown): Promise<KeptResult> {
  if (!writes?.on()) return answerKept(path, space, name, args);
  const answered = ordered.then(() => answerKept(path, space, name, args));
  ordered = answered.catch(() => {});
  return answered;
}
async function answerKept(path: string, space: string, name: string, args: unknown): Promise<KeptResult> {
  const own = await writes?.call(space, name, args).catch(() => undefined);
  if (own) return own;
  const kept = await keptAnswer(path, space, name, args).catch(() => undefined);
  return kept ? { ok: true, value: kept.value } : { ok: false, error: { code: "needs_host", message: keptNeedsHost(), recovery: "" } };
}
/** Decision 0107 (2d-3): the Host's questions about a Space's changes that waited here, above its page (null without kept writes). */
export const keptAsks = (space: string) => writes?.asks(space) ?? null;

/** A policy that sandboxes the page without its origin, as the worker checks it too: only such a page's frame is made without the sandbox attribute. */
const sandboxes = (policy: string) => policy.split(";").map(part => part.trim().toLowerCase()).some(part => part === "sandbox" || part.startsWith("sandbox "))
  && !/allow-same-origin/i.test(policy);
/** The kept page handed to the worker under a one-time address (each frame its own; the worker holds one copy of a page for all of them): the address's token
 * once the worker says it holds it, or null when no worker here holds kept pages (the apps until their own viewer, a browser whose worker is gone), its policy
 * isn't one it would answer under, or there's no room for it now. */
export async function holdKeptPage(body: string, policy: string): Promise<string | null> {
  if (nativeShell() || !("serviceWorker" in navigator) || !sandboxes(policy)) return null;
  const worker = (await navigator.serviceWorker.getRegistration("/").catch(() => undefined))?.active;
  if (!worker || new URL(worker.scriptURL).searchParams.get("kept") !== "1") return null;
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const held = await new Promise<boolean>(resolve => {
    const channel = new MessageChannel(), timer = setTimeout(() => resolve(false), 5_000);
    channel.port1.onmessage = event => { clearTimeout(timer); resolve((event.data as { held?: unknown } | null)?.held === true); };
    worker.postMessage({ type: "kept-page", token, body, policy }, [channel.port2]);
  });
  return held ? token : null;
}

/** Decision 0107 (2d-2; iPhone build 24, Mac build 27): the app's own viewer of a kept Space page; null in a browser, or an app from before it. */
const appViewer = () => nativeShell()?.keptViewer ?? null;
export const keptInApp = () => appViewer() !== null;
/** Whether the app's viewer may show a kept page: kept with the bridge the Host last named (its calls work at the top of the viewer), under a policy that
 * sandboxes it without its origin (as the app checks too). */
export const keptRunsInApp = (kept: { current: boolean; policy: string }) => kept.current && sandboxes(kept.policy);
/** The page goes to the app in parts of 4 MB at most, none ending inside a character. */
const partLength = 4 * 1024 * 1024;
function pageParts(body: string) {
  const parts: string[] = [];
  for (let start = 0; start < body.length || !parts.length;) {
    let end = Math.min(body.length, start + partLength);
    const last = body.charCodeAt(end - 1);
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) end--;
    parts.push(body.slice(start, end));
    start = end;
  }
  return parts;
}
/** The kept page the app's viewer shows now (it shows one at a time: the id the page gave it, its path, Space and when it was kept, and the line it was last
 * told), and its hand-over, from the first part until the viewer closes (an Open tapped again meanwhile waits for the same answer). */
let inApp: { id: string; path: string; space: string; at: number; line: string; readOnly: boolean } | null = null, handing: Promise<string> | null = null;

export const portableViewer = () => nativeShell()?.platform === "ios" && appViewer()?.portable === true;

export async function openPortable(space: Space & { portableVersion?: number }, saved: boolean, signal: AbortSignal) {
  const epoch = getContentEpoch(), path = space.entryPath;
  const refused = () => new Error(t("pageUnavailable"));
  if (!portableViewer() || !path || epoch === undefined || handing) throw refused();
  const tile = saved ? await keptPageTile(path) : null;
  if (saved && (!tile || tile.space !== space.id || !keptRunsInApp(tile) || tile.linked && tile.linked !== space.fileId)) throw refused();
  const format = portableFormat(space.portableVersion === 3 && (!saved || tile?.linked === space.fileId));
  if (!format) throw refused();
  const { version, limit } = format;
  const page = saved ? await keptSpacePage(path, limit) : await api<Pick<KeptPage, "body" | "policy"> & { id: string; fileId: string }>(
    `/api/spaces/${encodeURIComponent(space.id)}/portable`, { signal, live: true, cache: "no-store",
      ...version ? { headers: { "x-openox-portable-version": String(version) } } : {} });
  if (!page || typeof page.body !== "string" || !page.body || typeof page.policy !== "string" || !sandboxes(page.policy)) throw refused();
  if (page.body.length > limit || page.body.length > limit / 3 && new Blob([page.body]).size > limit) throw refused();
  if ("bridge" in page) {
    if (!saved || page.space !== space.id || tile?.space !== space.id || tile.policy !== page.policy || tile.linked !== page.linked ||
      tile.at !== page.at) throw refused();
  } else if (saved || page.id !== space.id || page.fileId !== space.fileId) throw refused();
  const at = "at" in page ? page.at : Date.now();
  const line = saved ? say("keptTileTime", { time: clock(at) }) : t("spReadOnly");
  const current = () => !signal.aborted && epoch === getContentEpoch() && !document.hidden && location.hash === `#/spaces/${encodeURIComponent(space.id)}`;
  if (!current() || handing) throw refused();
  handing = handOver(path, { ...page, space: space.id, at }, { reads: [], sources: [] }, space.name, false, { line, current, version })
    .finally(() => { handing = null; });
  return handing;
}
/** Shows a kept page in the app's viewer: the page as kept, in parts, then the policy kept with it, what the viewer answers its calls with, whether the Host is
 * back, and its words. Nothing of it stays with the app. Answered as the viewer closes: "live" (Show live), "done", or "closed" (the copy gone, another page
 * opened); refused by the app, it rejects. */
export function openInApp(path: string, page: KeptPage, data: KeptPageData, name: string, back: boolean) {
  handing ??= handOver(path, page, data, name, back).finally(() => { handing = null; });
  return handing;
}
async function handOver(path: string, page: Omit<KeptPage, "bridge">, data: KeptPageData, name: string, back: boolean,
  portable?: { line: string; current(): boolean; version?: 2 | 3 }) {
  const viewer = appViewer();
  if (!viewer) throw new Error("This app has no viewer for kept pages.");
  const id = crypto.randomUUID(), parts = pageParts(page.body), line = portable?.line ?? lineFor(page.at, page.space);
  // Decision 0107 (2d-3): what the page saved here while the Host is away, as its reads would show it.
  const reads = writes?.on() ? await Promise.all(data.reads.map(async read => {
    const saved = await writes!.call(page.space, "ox.space.data.read", { slot: read.slot }).catch(() => undefined);
    return saved?.ok ? { slot: read.slot, value: saved.value } : read;
  })) : data.reads;
  if (portable && !portable.current()) throw new Error(t("pageUnavailable"));
  for (const [index, text] of parts.entries()) {
    await viewer.part(id, index, parts.length, text, portable?.version);
    if (portable && !portable.current()) {
      await viewer.discard?.(id);
      throw new Error(t("pageUnavailable"));
    }
  }
  inApp = { id, path, space: page.space, at: page.at, line, readOnly: !!portable || !!page.linked };
  try {
    return await viewer.open(id, { name, policy: page.policy, back, reads, sources: data.sources,
      ...portable ? { portable: true } : {},
      ...portable?.version ? { portableVersion: portable.version } : {},
      ...document.documentElement.hasAttribute("data-safe-space") ? { safeSpace: true } : {},
      text: { done: t("done"), showLive: t("keptShowLive"), line, back: say("keptBack"), needsHost: keptNeedsHost(), startupError: t("spaceStartupError"),
        ...portable || page.linked ? { assetError: t("spAssetsFailed") } : {} } });
  } finally {
    if (inApp?.id === id) inApp = null;
    writes?.closed();
  }
}
/** The Host back, or away again, while the app's viewer shows a kept page: it's told, so its line offers Show live, or doesn't. */
export function keptBackInApp(on: boolean) { if (inApp) void appViewer()?.back(on).catch(() => {}); }
onCopyWiped(() => { if (inApp) void appViewer()?.close().catch(() => {}); });
/** Decision 0107 (2d-3): while the app's viewer shows a kept page, nothing waiting goes to the Host (its questions would be under the viewer); and the page's
 * data reads and saves come from the app (`openoxKeptCall`, the viewer's id with the call), answered here from the copy and what waits, one at a time. */
export const keptViewerOpen = (space?: string) => inApp !== null && (space === undefined || inApp.space === space);
async function keptAppCall(call: unknown): Promise<KeptResult | null> {
  const { viewer, function: name, arguments: args } = (call && typeof call === "object" ? call : {}) as { viewer?: unknown; function?: unknown; arguments?: unknown };
  const shown = inApp;
  if (!writes?.on() || !shown || shown.readOnly || viewer !== shown.id || typeof name !== "string" || name !== "ox.space.data.read" && name !== "ox.space.data.write") return null;
  return await keptCall(shown.path, shown.space, name, args).catch(() => null);
}
Object.defineProperty(window, "openoxKeptCall", { value: (call: unknown) => keptAppCall(call), writable: false, configurable: false });
/** A Space's tile in the apps: its mark, its name, when its page was kept here, and Open. */
export function appTile(name: string, at: number, mark: Blob | null, open: () => void) {
  const tile = keptTile(name, say("keptTileTime", { time: clock(at) }), false, mark);
  tile.append(h("button", { type: "button", className: "button primary small kept-open", "data-testid": "kept-open", onclick: open }, t("open")));
  return tile;
}

/** What the line above a kept page says while the Host is away: kept here, when it was read, and that changes need the Host; decision 0107 (2d-3): or how
 * many of its Space's changes wait for the Host. */
function lineFor(at: number, space: string | undefined) {
  const waiting = space === undefined ? 0 : writes?.waiting(space) ?? 0;
  return waiting ? say(waiting === 1 ? "keptWaitOne" : "keptWaitMany", { count: String(waiting) }) : say("keptLine", { time: clock(at) });
}
/** The lines shown, each drawn again as what waits changes (let go once it has left the page). */
const lines = new Set<{ element: HTMLElement; draw(): void; seen: boolean }>();
/** Decision 0107 (2d-3): what waits changed: the lines say so, and the app's viewer is told its own. */
export function keptWritesChanged() {
  for (const line of lines) { if (line.element.isConnected) { line.seen = true; line.draw(); } else if (line.seen) lines.delete(line); }
  const shown = inApp;
  if (!shown || shown.readOnly) return;
  const line = lineFor(shown.at, shown.space);
  if (line === shown.line) return;
  shown.line = line;
  void appViewer()?.line?.(shown.id, line).catch(() => {});
}
/** The line above a kept page: kept here, when it was read, and that changes need the Host (or how many of its Space's wait); once it's back, that it is,
 * with Show live. */
export function keptLine(at: number, showLive: () => void, space?: string) {
  const words = h("span", { className: "kept-line-words" });
  const live = h("button", { type: "button", className: "button secondary small", "data-testid": "kept-show-live", hidden: true, onclick: showLive }, t("keptShowLive"));
  const element = h("div", { className: "kept-line", role: "status", "data-testid": "kept-line" }, icon("clock", 15), words, live);
  let shownBack = false;
  const draw = () => {
    words.textContent = shownBack ? say("keptBack") : lineFor(at, space);
    live.hidden = !shownBack;
    element.toggleAttribute("data-back", shownBack);
  };
  const back = (on: boolean) => { shownBack = on; draw(); };
  back(false);
  if (space !== undefined) lines.add({ element, draw, seen: false });
  return { element, back };
}

/** A Space's tile where its page would be: its mark (kept with its page; a globe without one), its name, and a line. `waiting`: the line says when it will be
 * available, as the connection changes. */
export function keptTile(name: string, line: string, waiting: boolean, mark: Blob | null = null) {
  const art = h("span", { className: "kept-tile-mark", "aria-hidden": "true" }, icon("globe", 28));
  if (mark) showMark(art, mark);
  return h("div", { className: "kept-tile", "data-testid": "kept-tile", ...waiting ? { "data-needs-host": line } : {} },
    art, h("strong", { className: "kept-tile-name" }, name), h("span", { className: "kept-tile-line", ...waiting ? { "data-needs-host-words": "" } : {} }, line));
}
/** The mark as kept, drawn from memory (its address let go once it's drawn), or the globe when it can't be drawn. */
function showMark(holder: HTMLElement, mark: Blob) {
  const address = URL.createObjectURL(mark), image = h("img", { className: "kept-tile-art", alt: "", decoding: "async", draggable: "false", src: address });
  image.addEventListener("load", () => URL.revokeObjectURL(address), { once: true });
  image.addEventListener("error", () => { URL.revokeObjectURL(address); image.replaceWith(icon("globe", 28)); }, { once: true });
  holder.replaceChildren(image);
}

/** A Space's preview without the Host: its tile, nothing running; with its mark and when its page was kept here, or else when it will be available. */
export function previewTile(space: Pick<Space, "name" | "entryPath">, waiting: string) {
  const tile = keptTile(space.name, waiting, true);
  if (space.entryPath) void keptPageTile(space.entryPath).then(kept => {
    const words = tile.querySelector<HTMLElement>(".kept-tile-line"), art = tile.querySelector<HTMLElement>(".kept-tile-mark");
    if (!kept || !words) return;
    tile.removeAttribute("data-needs-host");
    words.removeAttribute("data-needs-host-words");
    words.textContent = say("keptTileTime", { time: clock(kept.at) });
    if (kept.mark && art) showMark(art, kept.mark);
  }, () => {});
  return tile;
}

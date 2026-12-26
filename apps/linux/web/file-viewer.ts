import { api, APIError, ask, download, failed, formDialog, getContentEpoch, sheet, toast } from "./client";
import { highlight } from "./code";
import { h, icon, type IconName } from "./dom";
import { fileSize, hostText, spacedLatin, t } from "./i18n";
import { polished } from "./overlay-kit";
import { markdown, type Resolve } from "./markdown";
import { copiedFile, copyFile, fullCopyOffered, keepAnswer, keptPageData, keptPagesOffered, keptPageTile, keptSpacePage, keptSpaceRead, offlineStart, onCopyWiped,
  pageShown } from "./offline-copy";
import { appTile, holdKeptPage, keptAsks, keptBackInApp, keptCall, keptInApp, keptLine, keptNow, keptRunsInApp, keptTile, openInApp } from "./kept-pages";
import { approvalCard, formCard, pageHandoffCard, type Field, type PageCard } from "./prompts";
import { closeViewerIn, openViewer, viewerOpenIn } from "./viewer";
import { zoomable } from "./mermaid";
import { highlightSearch } from "./search";
import type { SearchFileTarget } from "../src/search-contract";

export type FileKind = "image" | "video" | "audio" | "page" | "markdown" | "code" | "other";
type Entry = { name: string; size: number; modified: number };
type PageEvents = { height?: (value: number) => void; startupError?: () => void; assetError?: () => void; unavailable: () => void; left: () => void; escape?: () => void; questions?: Questions; layer?: () => HTMLElement | undefined };
type CallRequest = { doc?: unknown; id?: unknown; function?: unknown; arguments?: unknown; source?: unknown };
type CallResult = { ok: true; value: unknown; page?: PageCard } | { ok: false; error: unknown; status?: number };
type PageInteraction = { id: string; title: string; body: string; options: string[] }
  & ({ kind: "approval"; detail?: string } | { kind: "page"; page: string; done: string; login?: boolean; saveLogin?: boolean } | { kind: "form"; fields: Field[]; submit?: string });
type PageReply = string | { values: Record<string, string> } | null;
type CallOutcome = CallResult | { interaction: PageInteraction };
type FrameEvents = PageEvents & { pong: (value: number) => void; call: (request: CallRequest) => void };
type PageSession = { id: string; used: boolean; epoch: number; contentEpoch: number | undefined; waiting: number; tail: Promise<unknown> };

export const fileURL = (path: string, download = false) => `/api/files/content?path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
export const pageURL = (path: string) => `/api/files/page?path=${encodeURIComponent(path)}`;
const frameURL = (path: string, version: string) => `/api/files/frame?path=${encodeURIComponent(path)}${version ? `&v=${encodeURIComponent(version)}` : ""}`;

/** Decision 0107 (0105, step 2, 2c): the files opened here are kept with a full copy (offline-copy.ts) and show from it while the Host can't be reached. The page
 * knows it can't (or it's the offline start), and says of what isn't kept what the other pages say. */
const hostAway = () => fullCopyOffered() && (document.documentElement.hasAttribute("data-host-away") || offlineStart());
let needsHostLine = () => spacedLatin(t("connNeedsHost", { machine: t(document.documentElement.dataset.hostAway === "mac" ? "connMachineMac" : "connMachineComputer") }));
let needsHostSign = (): "warning" | "reload" => "warning";
export const needsHost = () => needsHostLine();
/** Decision 0107 (2d-1): for a Space's preview, whether the Host is away now, what waits for it says, and its going and coming back. */
export const hostAwayNow = () => hostAway();
export const hostLine = () => needsHost();
export function watchHostAway(watcher: (away: boolean) => void) { awayWatchers.add(watcher); return () => { awayWatchers.delete(watcher); }; }
/** What the other pages say of what waits for the Host (app.ts: when it's back, or in a moment while it's updating), and the sign of a toast saying it. */
export function sayNeedsHost(line: () => string, sign: () => "warning" | "reload") { needsHostLine = line; needsHostSign = sign; }
/** Decision 0107 (2d-1): what waits for the Host tries its kept page again as the connection changes (once the page knows the Host is away, not just updating);
 * and a kept page shown goes as the copy does (Clear, signing out). */
const keptRetries = new Set<() => void>(), keptDrops = new Set<() => void>();
onCopyWiped(() => { for (const drop of [...keptDrops]) drop(); });
/** What says it waits for the Host says it as the connection changes (in a moment while updating, then when it's back), app.ts asking at each change. */
export function refreshNeedsHost() {
  const line = needsHost();
  for (const element of document.querySelectorAll<HTMLElement>("[data-needs-host]")) {
    if (element.dataset.needsHost === line) continue;
    element.dataset.needsHost = line;
    const words = element.querySelector<HTMLElement>("[data-needs-host-words]") ?? (element.querySelector("svg") ? null : element);
    if (words) words.textContent = line;
    for (const name of ["aria-label", "title"]) if (element.hasAttribute(name)) element.setAttribute(name, line);
  }
  for (const retry of keptRetries) retry();
}
/** The path a file's own address names (an image's, a player's, a link's; its version and download aside), or null for any other address. */
function addressed(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url, location.href);
    return parsed.origin === location.origin && parsed.pathname === "/api/files/content" ? parsed.searchParams.get("path") || null : null;
  } catch { return null; }
}
/** What shows from the copy: one address for each file, let go once nothing on the page shows it. */
const shownFromCopy = new Map<string, string>();
let sweeping: ReturnType<typeof setInterval> | undefined;
function copyAddress(path: string, blob: Blob) {
  let address = shownFromCopy.get(path);
  if (!address) { address = URL.createObjectURL(blob); shownFromCopy.set(path, address); }
  sweeping ??= setInterval(() => {
    const used = new Set([...document.querySelectorAll("img, video, audio, source")].map(element => element.getAttribute("src")));
    for (const [kept, unused] of shownFromCopy) if (!used.has(unused)) { URL.revokeObjectURL(unused); shownFromCopy.delete(kept); }
    if (!shownFromCopy.size) { clearInterval(sweeping); sweeping = undefined; }
  }, 30_000);
  return address;
}
type Media = HTMLImageElement | HTMLMediaElement | HTMLSourceElement;
/** Images and players that failed before the page knew the Host was away (put right once it knows), images shown as tiles meanwhile (put back once it's
 * back), and what else follows it going and coming back (an open viewer, a Space's frame). */
const failedEarly = new Set<Media>(), tiles = new Map<HTMLElement, HTMLImageElement>(), awayWatchers = new Set<(away: boolean) => void>();
// Decision 0107 (2d-2): the app's viewer showing a kept page hears of the Host's coming and going.
awayWatchers.add(away => keptBackInApp(!away));
/** A file's image or player, from the copy where it's kept; an image that isn't is a quiet tile of its size that says when it will be. */
async function showKept(element: Media, path: string) {
  const blob = await copiedFile(path);
  if (!hostAway() || addressed(element.getAttribute("src")) !== path) return;
  if (blob) {
    element.setAttribute("src", copyAddress(path, blob));
    if (element instanceof HTMLSourceElement && element.parentElement instanceof HTMLMediaElement) element.parentElement.load();
  } else if (element instanceof HTMLImageElement && element.isConnected) {
    const line = needsHost(), width = Number(element.getAttribute("width")) || 0, height = Number(element.getAttribute("height")) || 0;
    const fitted = !!element.closest(".file-thumb, .library-file-thumb"), small = fitted || width > 0 && width <= 96;
    const tile = h("span", { className: `image-needs-host${small ? " small" : ""}`, role: "img", "aria-label": line, title: line, "data-testid": "image-needs-host", "data-needs-host": line,
      style: !fitted && width && height ? `width: ${width}px; height: ${height}px` : null }, small ? icon("image", 18) : line);
    element.replaceWith(tile);
    tiles.set(tile, element);
  }
}
document.addEventListener("error", event => {
  const element = event.target;
  if (!(element instanceof HTMLImageElement || element instanceof HTMLMediaElement || element instanceof HTMLSourceElement)) return;
  const path = addressed(element.getAttribute("src"));
  if (!path) return;
  if (!hostAway()) {
    if (failedEarly.size > 200) for (const early of failedEarly) if (!early.isConnected) failedEarly.delete(early);
    failedEarly.add(element);
    return;
  }
  // Without the Host the copy answers for it, not the element's own fallback.
  event.stopPropagation();
  void showKept(element, path);
}, true);
let wasAway = false;
new MutationObserver(() => {
  const away = hostAway();
  if (away === wasAway) return;
  wasAway = away;
  if (away) for (const element of failedEarly) { const path = addressed(element.getAttribute("src")); if (path && element.isConnected) void showKept(element, path); }
  failedEarly.clear();
  if (!away) for (const [tile, image] of tiles) { tiles.delete(tile); if (!tile.isConnected) continue; tile.replaceWith(image); image.setAttribute("src", image.getAttribute("src") ?? ""); }
  for (const watcher of awayWatchers) watcher(away);
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-host-away"] });
// A file's image shown, or its video or audio played, from the Host: kept with a full copy (read again: it loaded straight from the Host).
document.addEventListener("load", event => { if (event.target instanceof HTMLImageElement) { const path = addressed(event.target.getAttribute("src")); if (path) copyFile(path); } }, true);
document.addEventListener("play", event => {
  if (event.target instanceof HTMLMediaElement) { const path = addressed(event.target.currentSrc || event.target.getAttribute("src")); if (path) copyFile(path); }
}, true);
// A file downloaded: kept from the Host, or saved from the copy without it.
document.addEventListener("click", event => {
  if (event.defaultPrevented || event.button !== 0) return;
  const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null, path = addressed(link?.getAttribute("href"));
  if (!link || !path || !link.hasAttribute("download") && !new URL(link.href).searchParams.has("download")) return;
  if (!hostAway()) { copyFile(path); return; }
  event.preventDefault();
  void saveKept(path, link.getAttribute("download") || (path.split("/").at(-1) ?? path));
});
async function saveKept(path: string, name: string) {
  const blob = await copiedFile(path);
  if (!blob) { toast(needsHost(), "info", undefined, { icon: needsHostSign() }); return; }
  const address = URL.createObjectURL(blob), link = h("a", { href: address, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), 30_000);
}
/** A file saved to this device (Files' Download): from the Host, and kept with a full copy; without it, from the copy. */
export function saveFile(path: string) {
  if (hostAway()) { void saveKept(path, path.split("/").at(-1) ?? path); return; }
  copyFile(path);
  location.href = fileURL(path, true);
}
const images = /\.(png|jpe?g|gif|webp|svg)$/i, videos = /\.(mp4|webm|mov)$/i, audios = /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i, pages = /\.html?$/i;
const languages: Record<string, string> = { json: "json", py: "python", sh: "bash", bash: "bash", zsh: "bash", swift: "swift", js: "javascript", mjs: "javascript",
  cjs: "javascript", ts: "javascript", tsx: "javascript", jsx: "javascript" };
const plain = new Set(["txt", "csv", "log", "xml", "yaml", "yml", "toml", "ini", "css", "sql", "go", "rs", "java", "c", "h", "cpp", "rb", "env", "tsv"]);
const textLimit = 1024 * 1024;
const pageHeight = 720, answerWait = 3_000, callLimit = 16, callSlots = 2;
const shown = new Set<HTMLIFrameElement>();
const handlers = new WeakMap<HTMLIFrameElement, FrameEvents>();
const sessions = new WeakMap<HTMLIFrameElement, PageSession>();
const askers = new WeakMap<HTMLIFrameElement, Questions>();
const sessionID = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");

window.addEventListener("message", event => {
  if (!event.source) return;
  for (const frame of shown) {
    const events = handlers.get(frame);
    if (!events || frame.contentWindow !== event.source) continue;
    const data = event.data as { type?: unknown; height?: unknown; startupError?: unknown; unavailable?: unknown; key?: unknown; pong?: unknown } | null;
    if (data?.type === "ox-call") { events.call(data as CallRequest); return; }
    if (data?.type !== "ox-page") return;
    if (typeof data.height === "number" && Number.isFinite(data.height)) events.height?.(Math.min(pageHeight, Math.max(0, Math.ceil(data.height))));
    else if (data.unavailable === "assets" && events.assetError) events.assetError();
    else if (data.startupError === true) events.startupError?.();
    else if (typeof data.unavailable === "string") events.unavailable();
    else if (typeof data.pong === "number") events.pong(data.pong);
    else if (data.key === "Escape") events.escape?.();
    return;
  }
});

let callsActive = 0;
const callQueue: (() => void)[] = [];
const acquire = () => callsActive < callSlots ? (callsActive += 1, Promise.resolve()) : new Promise<void>(resolve => callQueue.push(resolve));
function release() {
  const next = callQueue.shift();
  if (next) next(); else callsActive -= 1;
}

function formValues(fields: Field[], values: Record<string, unknown>) {
  const kept: Record<string, string> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (typeof value !== "string" || !value.trim()) {
      if (field.optional) continue;
      throw new Error(`Enter ${field.label}`);
    }
    if (value.length > 16_384) throw new Error(`${field.label} is too long`);
    kept[field.name] = value;
  }
  return kept;
}

class Questions {
  readonly element = h("div", { className: "canvas-questions", "data-testid": "page-questions" });
  private readonly layer: () => HTMLElement | undefined;
  private waiting?: (reply: PageReply) => void;
  private current?: string;
  private viewer?: { close(): void };
  constructor(layer: () => HTMLElement | undefined = () => undefined) { this.layer = layer; }
  ask(interaction: PageInteraction) {
    this.clear();
    return new Promise<PageReply>(resolve => {
      this.waiting = resolve;
      this.current = interaction.id;
      const context = { conversationId: null, pending: true, answered: () => {}, isOpen: () => false,
        openPage: (id: string, handoff?: Parameters<typeof openViewer>[1]) => { this.viewer = openViewer(id, handoff, this.layer()); },
        send: async (body: Record<string, unknown>) => {
          if (body.promptId !== interaction.id || this.current !== interaction.id) return;
          const values = body.values && typeof body.values === "object" ? formValues(interaction.kind === "form" ? interaction.fields : [], body.values as Record<string, unknown>) : undefined;
          this.settle(typeof body.answer === "string" ? body.answer : values ? { values } : null);
        } };
      const kind = { type: "prompt", promptKind: interaction.kind, prompt: interaction.body, options: interaction.options, promptId: interaction.id, title: interaction.title };
      this.element.replaceChildren(interaction.kind === "approval" ? approvalCard({ ...kind, detail: interaction.detail }, context)
        : interaction.kind === "page" ? pageHandoffCard({ ...kind, page: interaction.page, done: interaction.done, login: interaction.login }, context)
        : formCard({ ...kind, fields: interaction.fields, submit: interaction.submit }, context));
    });
  }
  clear() { this.settle(null); }
  private settle(reply: PageReply) {
    const waiting = this.waiting, viewer = this.viewer;
    this.waiting = undefined;
    this.current = undefined;
    this.viewer = undefined;
    this.element.replaceChildren();
    viewer?.close();
    waiting?.(reply);
  }
}

async function streamed(url: string, body: unknown, contentEpoch: number | undefined): Promise<CallOutcome> {
  const response = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json",
    ...(contentEpoch === undefined ? {} : { "x-openox-content-epoch": String(contentEpoch) }) }, body: JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) {
    let message: string | undefined;
    try { message = (JSON.parse(text) as { error?: string }).error; } catch { message = undefined; }
    return { ok: false, error: { code: response.status === 429 ? "rate_limited" : "failed", message: message ?? `${t("error")} (${response.status})`, recovery: "" }, status: response.status };
  }
  return JSON.parse(text.trim().split("\n").at(-1) ?? "") as CallOutcome;
}
const closeSession = (id: string, contentEpoch: number | undefined) => void fetch("/api/canvas/close", { method: "POST", credentials: "same-origin", keepalive: true, headers: { "content-type": "application/json",
  ...(contentEpoch === undefined ? {} : { "x-openox-content-epoch": String(contentEpoch) }) },
  body: JSON.stringify({ session: id }) }).catch(() => {});

function pageFrame(path: string, version: string, title: string, events: PageEvents, lazy = false, linked?: string) {
  const src = frameURL(path, version) + (linked ? `&linked=${encodeURIComponent(linked)}&epoch=${getContentEpoch()}` : "");
  const frame = h("iframe", { className: "canvas-frame", sandbox: "allow-scripts allow-popups allow-popups-to-escape-sandbox", referrerpolicy: "no-referrer",
    loading: lazy ? "lazy" : null, title, src, "data-testid": "canvas-frame" });
  let loads = 0, answered = 0;
  frame.addEventListener("load", () => {
    const ping = ++loads;
    frame.contentWindow?.postMessage({ type: "ox-page", ping }, "*");
    setTimeout(() => { if (answered < ping && shown.has(frame)) (ping === 1 ? events.unavailable : events.left)(); }, answerWait);
  });
  const session: PageSession = { id: sessionID(), used: false, epoch: 0, contentEpoch: getContentEpoch(), waiting: 0, tail: Promise.resolve() };
  sessions.set(frame, session);
  const call: FrameEvents["call"] = request => {
    if (linked) return;
    const { doc, id, function: name } = request;
    if (typeof id !== "number" || typeof name !== "string" || typeof doc !== "string") return;
    const reply = (result: CallResult) => frame.contentWindow?.postMessage({ type: "ox-result", doc, id, ...result }, "*");
    if (session.waiting >= callLimit) {
      reply({ ok: false, error: { code: "rate_limited", message: "HTML service call limit reached; wait before retrying", recovery: "Wait for earlier calls to finish." } });
      return;
    }
    const epoch = session.epoch;
    const closed: CallResult = { ok: false, error: { code: "cancelled", message: "The page closed before the call finished", recovery: "" } };
    session.waiting += 1;
    const run = session.tail.then(async (): Promise<CallResult> => {
      await acquire();
      let holding = true;
      const sent = session.id;
      try {
        if (epoch !== session.epoch) return closed;
        session.used = true;
        let outcome = await streamed("/api/canvas/call", { session: sent, path, function: name, arguments: request.arguments ?? {},
          ...(typeof request.source === "string" ? { source: request.source } : {}) }, session.contentEpoch);
        while ("interaction" in outcome) {
          const { interaction } = outcome;
          release();
          holding = false;
          if (epoch !== session.epoch) return closed;
          const reply = events.questions ? await events.questions.ask(interaction) : null;
          await acquire();
          holding = true;
          if (epoch !== session.epoch) return closed;
          outcome = await streamed("/api/canvas/answer", { session: sent, interaction: interaction.id,
            ...(reply === null ? { cancel: true } : typeof reply === "string" ? { answer: reply } : { values: reply.values }) }, session.contentEpoch);
          if ("status" in outcome && outcome.status === 400 && reply !== null) outcome = await streamed("/api/canvas/answer", { session: sent, interaction: interaction.id, cancel: true }, session.contentEpoch);
        }
        if (outcome.ok && outcome.page && epoch === session.epoch) openViewer(outcome.page.id, undefined, events.layer?.(), false);
        // Decision 0107 (2d-1): a Space page's own answer to a public source, kept for it without the Host.
        if (outcome.ok && name === "ox.space.source.read") keepAnswer(path, request.arguments, outcome.value);
        return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, error: outcome.error };
      } catch (error) {
        if (session.id === sent) { session.id = sessionID(); session.used = false; closeSession(sent, session.contentEpoch); }
        return { ok: false, error: { code: "unavailable", message: error instanceof Error ? error.message : String(error), recovery: "Try again." } };
      } finally { if (holding) release(); }
    });
    session.tail = run;
    void run.then(result => { session.waiting -= 1; if (epoch === session.epoch) reply(result); });
  };
  handlers.set(frame, { ...events, pong: value => { answered = Math.max(answered, value); }, call });
  if (events.questions) askers.set(frame, events.questions);
  shown.add(frame);
  return frame;
}
function retire(frame: HTMLIFrameElement | undefined) {
  if (!frame) return;
  shown.delete(frame);
  const session = sessions.get(frame);
  if (!session) return;
  session.epoch += 1;
  askers.get(frame)?.clear();
  if (!session.used) return;
  const closed = session.id;
  session.used = false;
  session.id = sessionID();
  closeSession(closed, session.contentEpoch);
}
const dropFrame = (frame: HTMLIFrameElement | undefined) => { if (!frame) return; retire(frame); frame.remove(); };
const placeholder = (message: string, loading: boolean) => h("div", { className: "canvas-placeholder", "data-testid": "canvas-placeholder" },
  loading ? h("span", { className: "spinner", "aria-hidden": "true" }) : icon("globe", 28), h("span", {}, message));

/** Decision 0107 (0105, step 2, 2d-1): a Space's page as kept here, run without the Host: `frame`, with when it and its data were last read; `tile` (its Space's
 * name and the mark kept with it), when it's kept but can't run here; null when it isn't kept. Decision 0107 (2d-2): `app`, in an app with its own viewer, which
 * `open` shows the page in (answered as the viewer closes). */
type AppKept = { name: string; at: number; mark: Blob | null; open(back: boolean): Promise<string> };
type Kept = { frame: HTMLIFrameElement; at: number; space: string; spaceName: () => Promise<string> } | { tile: string; mark: Blob | null } | { app: AppKept };
/** The kept page goes to the worker under a one-time /kept/ address, and its frame is made there (with no sandbox attribute: the policy kept with it sandboxes
 * the page, with an opaque origin) only once the worker holds it; nothing here holds its text after that. Its calls are answered from the copy: a readable
 * slot as last read, a source's answer as last given (decision 0107, 2d-3: with kept writes, one at a time, and a save waits with this device's changes,
 * which reads show); anything else needs the Host. Its height, a failed start and Escape work as in its frame from the Host. */
async function keptPageFrame(path: string, title: string, events: PageEvents): Promise<Kept | null> {
  if (keptInApp()) {
    const tile = await keptPageTile(path);
    if (!tile) return null;
    const name = (await keptSpaceRead(tile.space).catch(() => undefined))?.name || title;
    if (!keptRunsInApp(tile)) return { tile: name, mark: tile.mark };
    return { app: { name, at: tile.at, mark: tile.mark, open: async back => {
      const page = await keptSpacePage(path);
      if (!page) throw new Error("The page isn't kept here any more.");
      return openInApp(path, page, page.linked ? { reads: [], sources: [] } : await keptPageData(path, page.space), name, back);
    } } };
  }
  const found = await keptSpacePage(path);
  if (!found) return null;
  const { space, at, linked } = found, token = await holdKeptPage(found.body, found.policy);
  const spaceName = async () => (await keptSpaceRead(space).catch(() => undefined))?.name || title;
  if (!token) return { tile: await spaceName(), mark: (await keptPageTile(path))?.mark ?? null };
  const frame = h("iframe", { className: "canvas-frame", referrerpolicy: "no-referrer", title, src: `/kept/frame/${token}`, "data-testid": "canvas-frame", "data-kept": "" });
  let loads = 0, answered = 0;
  frame.addEventListener("load", () => {
    const ping = ++loads;
    frame.contentWindow?.postMessage({ type: "ox-page", ping }, "*");
    setTimeout(() => { if (answered < ping && shown.has(frame)) (ping === 1 ? events.unavailable : events.left)(); }, answerWait);
  });
  const call: FrameEvents["call"] = request => {
    if (linked) return;
    const { doc, id, function: name } = request;
    if (typeof id !== "number" || typeof name !== "string" || typeof doc !== "string") return;
    void keptCall(path, space, name, request.arguments).then(kept => { if (shown.has(frame)) frame.contentWindow?.postMessage({ type: "ox-result", doc, id, ...kept }, "*"); });
  };
  handlers.set(frame, { ...events, pong: value => { answered = Math.max(answered, value); }, call });
  shown.add(frame);
  return { frame, at, space, spaceName };
}

const cards = new Set<Embed>();
let checkQueued = false;
let changeTimer: ReturnType<typeof setTimeout> | undefined;
async function checkCards() {
  const folders = new Map<string, Embed[]>();
  for (const card of cards) folders.set(card.folder, [...(folders.get(card.folder) ?? []), card]);
  await Promise.all([...folders].map(async ([folder, list]) => {
    // Decision 0107 (2c): the Host's list, or none: one kept may be older than the file (a file the agent wrote names no change).
    const entries = await api<{ entries: Entry[] }>(`/api/files?path=${encodeURIComponent(folder)}`, { live: fullCopyOffered() }).then(result => result.entries, () => null);
    for (const card of list) if (card.isConnected) card.update(entries);
  }));
}
function checkSoon() {
  if (checkQueued) return;
  checkQueued = true;
  setTimeout(() => { checkQueued = false; void checkCards(); }, 0);
}
window.addEventListener("ox-files", () => { clearTimeout(changeTimer); changeTimer = setTimeout(() => void checkCards(), 400); });

abstract class Embed extends HTMLElement {
  protected version: string | null = null;
  protected gone = false;
  get path() { return this.dataset.path ?? ""; }
  get folder() { return this.path.split("/").slice(0, -1).join("/"); }
  protected get name() { return this.path.split("/").at(-1) ?? this.path; }
  protected abstract show(): void;
  protected abstract load(version: string): void;
  protected release() {}

  connectedCallback() {
    cards.add(this);
    if (this.version === null) { this.show(); checkSoon(); }
  }
  disconnectedCallback() { cards.delete(this); }
  update(entries: Entry[] | null) {
    const entry = entries?.find(item => item.name === this.name);
    // Decision 0107 (2c): without the Host the list is the copy's, which may be older than the file: not named there isn't deleted.
    if (entries && !entry && hostAway()) { if (this.version === null) this.load(""); return; }
    if (entries && !entry) { this.markDeleted(); return; }
    if (!entry && this.version !== null) return;
    const version = entry ? `${entry.size}:${entry.modified}` : "";
    if (version !== this.version || this.gone) this.load(version);
  }
  private markDeleted() {
    if (this.gone) return;
    this.release();
    this.gone = true;
    this.version = null;
    this.replaceChildren(h("span", { className: "embed-removed", "data-testid": "embed-removed" }, icon(fileIcon(this.path), 18), h("del", {}, this.name),
      h("span", { className: "visually-hidden" }, t("deletedFile"))));
  }
}

class CanvasCard extends Embed {
  static get observedAttributes() { return ["data-title"]; }
  private surface: HTMLDivElement | undefined;
  private frame: HTMLIFrameElement | undefined;
  private warning?: HTMLParagraphElement;
  private readonly questions = new Questions();
  private readonly events: PageEvents = {
    questions: this.questions,
    startupError: () => { if (this.warning) this.warning.hidden = false; },
    assetError: () => this.fail(t("spAssetsFailed")),
    height: value => {
      if (!this.surface) return;
      this.surface.classList.remove("loading");
      this.surface.style.height = `${value}px`;
      this.surface.querySelector(".canvas-placeholder")?.remove();
    },
    unavailable: () => this.failed(t("pageUnavailable")),
    left: () => this.failed(t("pageLeft")),
  };
  /** Decision 0107 (2c): a page isn't kept with the copy (that's 2d): without the Host its frame says when it can be shown, and shows it once it's back. */
  private awaitingHost = false;
  /** Decision 0107 (2d-1): a Space's page kept here, shown without the Host: its line above it (Show live once the Host is back) and its Space's name; the
   * attempt now looking for it (a later one, or the page loading again, supersedes it); and whether it was looked for this time away. */
  private kept?: ReturnType<typeof keptLine>;
  private keptName?: () => Promise<string>;
  private keptRun = 0;
  private keptTried = false;
  private readonly keptEvents: PageEvents = { ...this.events, unavailable: () => this.keptUnavailable(), left: () => this.keptUnavailable() };
  /** A frame that fails while the Host is away waits for it (or shows what's kept), and loads again once it's back. */
  private failed(reason: string) {
    if (hostAway()) this.fromCopy(); else this.fail(reason);
  }
  /** Says when it can be shown (kept current as the connection changes), and loads once the Host is back. */
  private waitForHost() {
    this.awaitingHost = true;
    const line = needsHost();
    this.fail(line);
    const shown = this.surface?.querySelector<HTMLElement>(".canvas-placeholder");
    if (shown) { shown.dataset.needsHost = line; shown.lastElementChild?.setAttribute("data-needs-host-words", ""); }
  }
  /** Without the Host: a page kept here runs from the copy, in place, with its line; one kept that can't run here is its Space's tile; else it waits. Not
   * while the page waits a moment for the Host as it opens from the copy (it's tried again once the Host is known to be away). */
  private fromCopy() {
    this.waitForHost();
    if (!keptPagesOffered() || !keptNow()) return;
    this.keptTried = true;
    const run = ++this.keptRun;
    void keptPageFrame(this.path, this.dataset.title || this.name, this.keptEvents).then(kept => {
      if (run !== this.keptRun || this.gone || !hostAway() || !this.surface) { if (kept && "frame" in kept) dropFrame(kept.frame); return; }
      if (!kept) return;
      if ("tile" in kept) { this.showTile(kept.tile, kept.mark); return; }
      if ("app" in kept) { this.showInApp(kept.app); return; }
      this.awaitingHost = false;
      this.frame = kept.frame;
      this.keptName = kept.spaceName;
      this.kept = keptLine(kept.at, () => this.showLive(), kept.space);
      this.surface.className = "canvas-surface loading";
      this.surface.style.height = "";
      this.surface.replaceChildren(kept.frame, placeholder(t("loadingHTML"), true));
      this.surface.before(this.kept.element);
    }, () => {});
  }
  /** The kept page couldn't run (the worker answered its fixed page, or it didn't answer): its Space's tile. */
  private keptUnavailable() {
    const name = this.keptName, run = ++this.keptRun;
    this.dropKept();
    if (!hostAway()) { this.load(this.version ?? ""); return; }
    void Promise.all([name ? name() : Promise.resolve(this.dataset.title || this.name), keptPageTile(this.path).then(kept => kept?.mark ?? null, () => null)])
      .then(([value, mark]) => { if (run === this.keptRun && hostAway() && !this.gone) this.showTile(value, mark); });
  }
  private showTile(name: string, mark: Blob | null) {
    if (!this.surface) return;
    this.release();
    this.awaitingHost = true;
    this.surface.className = "canvas-surface failed kept";
    this.surface.style.height = "";
    this.surface.replaceChildren(keptTile(name, needsHost(), true, mark));
  }
  /** Decision 0107 (2d-2): in an app with its own viewer, the Space's tile has Open, which shows the kept page there; the live page loads here once the Host is
   * back (Show live closes the viewer on it). Refused by the app, the tile says when it will be available. */
  private showInApp(app: AppKept) {
    if (!this.surface) return;
    this.release();
    this.awaitingHost = !this.dataset.space;
    this.surface.className = "canvas-surface failed kept";
    this.surface.style.height = "";
    const run = this.keptRun;
    this.surface.replaceChildren(appTile(app.name, app.at, app.mark, () => {
      void app.open(!hostAway()).then(reason => {
        if (reason === "live" && this.awaitingHost && !hostAway() && !this.gone) { this.awaitingHost = false; this.load(this.version ?? ""); }
      }, () => { if (run === this.keptRun && this.isConnected && hostAway() && !this.gone) this.showTile(app.name, app.mark); });
    }));
  }
  /** Show live: the page from the Host, in place of what was kept. */
  private showLive() {
    this.dropKept();
    this.load(this.version ?? "");
  }
  private dropKept() {
    this.kept?.element.remove();
    this.kept = undefined;
    this.keptName = undefined;
  }
  private readonly awayChanged = (away: boolean) => {
    if (this.gone) return;
    // The Host back while a kept page shows: never swapped by itself (the page's own state would be lost); the line offers Show live.
    if (this.kept) { this.kept.back(!away); return; }
    if (!away) this.keptTried = false;
    if (away && this.surface?.classList.contains("failed")) this.fromCopy();
    if (!away && this.awaitingHost) { this.awaitingHost = false; this.load(this.version ?? ""); }
  };
  private readonly retryKept = () => {
    if (this.awaitingHost && !this.keptTried && !this.gone && this.isConnected && hostAway() && keptPagesOffered() && keptNow()) this.fromCopy();
  };
  /** The copy wiped while its kept page shows: the page goes, and the Space waits for the Host (or loads with it). */
  private readonly keptWiped = () => {
    if (!this.kept || this.gone) return;
    this.keptRun++;
    this.keptTried = true;
    this.dropKept();
    if (hostAway()) this.waitForHost(); else this.load(this.version ?? "");
  };

  connectedCallback() {
    if (this.frame) shown.add(this.frame);
    awayWatchers.add(this.awayChanged);
    keptRetries.add(this.retryKept);
    keptDrops.add(this.keptWiped);
    super.connectedCallback();
  }
  attributeChangedCallback() {
    if (this.frame) this.frame.title = this.dataset.title || this.name;
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    awayWatchers.delete(this.awayChanged);
    keptRetries.delete(this.retryKept);
    keptDrops.delete(this.keptWiped);
    retire(this.frame);
  }
  protected show() {
    if (this.surface && !this.gone) return;
    this.gone = false;
    this.surface = h("div", { className: "canvas-surface loading", "data-testid": "canvas-surface" }, placeholder(t("loadingHTML"), true));
    if (this.hasAttribute("data-space-entry")) this.warning = h("p", { className: "form-error", role: "alert", hidden: true }, t("spaceStartupError"));
    // Decision 0107 (2d-3): in its Space, the Host's questions about the page's changes that waited on this device.
    const asks = this.dataset.space ? keptAsks(this.dataset.space) : null;
    this.replaceChildren(...(this.warning ? [this.warning] : []), ...(asks ? [asks] : []), this.surface, this.questions.element,
      h("button", { type: "button", className: "canvas-name", "data-testid": "canvas-name", onclick: () => openFile(this.path) }, this.name));
  }
  protected load(version: string) {
    this.show();
    const surface = this.surface!;
    if (this.dataset.space && !hostAway() && surface.querySelector(".kept-open")) return;
    if (this.warning) this.warning.hidden = true;
    // Decision 0107 (2d-1): a kept page shown as the Host came back stays until Show live.
    if (this.kept && !hostAway()) { this.version = version; this.kept.back(true); return; }
    this.keptRun++;
    retire(this.frame);
    this.dropKept();
    this.version = version;
    if (hostAway()) { this.fromCopy(); return; }
    this.keptTried = false;
    this.frame = pageFrame(this.path, version, this.dataset.title || this.name, this.events, true, this.hasAttribute("data-linked") ? this.dataset.space : undefined);
    surface.className = "canvas-surface loading";
    surface.style.height = "";
    surface.replaceChildren(this.frame, placeholder(t("loadingHTML"), true));
    // Decision 0107 (2d-1): shown with the Host, a Space's page is kept here where a full copy keeps Space pages.
    pageShown(this.path);
  }
  protected release() {
    dropFrame(this.frame);
    this.frame = undefined;
    this.dropKept();
  }
  private fail(message: string) {
    if (!this.surface) return;
    if (this.warning) this.warning.hidden = true;
    this.release();
    this.surface.className = "canvas-surface failed";
    this.surface.style.height = "";
    this.surface.replaceChildren(placeholder(message, false));
  }
}

type CardFormat = "markdown" | "text" | "table" | "icon" | "name";
function cardFormat(path: string): CardFormat {
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  if (/\.(csv|tsv)$/i.test(path)) return "table";
  if (/\.(pdf|xlsx|xls|ods|numbers)$/i.test(path)) return "icon";
  const ext = extension(path);
  return ext in languages || plain.has(ext) ? "text" : "name";
}
function tableRows(source: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let index = 0; index < source.length && rows.length < 5; index++) {
    const character = source[index]!;
    if (character === "\"") {
      if (quoted && source[index + 1] === "\"") { cell += "\""; index += 1; } else quoted = !quoted;
    } else if (!quoted && character === separator) { row.push(cell); cell = ""; }
    else if (!quoted && character === "\n") { row.push(cell); rows.push(row.slice(0, 3)); row = []; cell = ""; }
    else if (character !== "\r") cell += character;
  }
  if (rows.length < 5 && (cell || row.length)) { row.push(cell); rows.push(row.slice(0, 3)); }
  const columns = Math.max(1, ...rows.map(item => item.length));
  return rows.map(item => [...item, ...Array<string>(columns - item.length).fill("")]);
}
function cardPreview(format: CardFormat, source: string, path: string): Node {
  if (format === "markdown") {
    const rendered = h("div", { className: "markdown" }, markdown(source, () => undefined, ""));
    for (const button of rendered.querySelectorAll("button")) button.remove();
    for (const block of rendered.querySelectorAll("[data-mermaid]")) block.removeAttribute("data-mermaid");
    return rendered;
  }
  if (format === "table") {
    return h("table", {}, h("tbody", {}, tableRows(source, /\.tsv$/i.test(path) ? "\t" : ",").map((row, index) => h("tr", {}, row.map(cell => h(index ? "td" : "th", {}, cell))))));
  }
  return h("pre", {}, source.split("\n").slice(0, 8).join("\n"));
}

class FileCard extends Embed {
  private link: HTMLAnchorElement | HTMLButtonElement | undefined;
  private preview: HTMLElement | undefined;
  private request = 0;

  protected show() {
    if (this.link && !this.gone) return;
    this.gone = false;
    const format = cardFormat(this.path);
    this.preview = format === "name" ? undefined : h("span", { className: `file-embed-preview file-embed-${format === "icon" ? "icon" : "loading"}`, "aria-hidden": "true", inert: true,
      "data-testid": "file-embed-preview" }, format === "icon" ? icon(fileIcon(this.path), 32) : h("span", { className: "spinner" }));
    this.link = this.classList.contains("chat-download") ? h("button", { type: "button", className: "chat-downloaded-file",
      title: this.name, "data-testid": "chat-downloaded-file", onclick: () => openFile(this.path) }, this.preview ?? null,
      h("span", { className: "download-file-footer" }, h("span", { className: "download-file-glyph", "aria-hidden": "true" }, icon("file", 30)),
        h("span", { className: "download-file-copy" }, h("strong", {}, this.name), h("small", {}, "TXT"))))
      : h("a", { href: fileURL(this.path), className: "file-embed", title: this.dataset.title || this.name, "data-testid": "file-embed" },
      this.preview ?? null, h("span", { className: "file-embed-name" }, this.name));
    this.replaceChildren(this.link);
  }
  protected load(version: string) {
    this.show();
    this.version = version;
    const format = cardFormat(this.path), preview = this.preview;
    if (!preview || format === "icon" || format === "name") return;
    const request = ++this.request;
    void fetch(fileURL(this.path), { credentials: "same-origin", headers: { range: "bytes=0-8191" } })
      .then(response => response.ok ? response.arrayBuffer() : Promise.reject(new Error(response.statusText)))
      .then(buffer => {
        if (request !== this.request) return;
        preview.className = `file-embed-preview file-embed-${format}`;
        preview.replaceChildren(cardPreview(format, new TextDecoder().decode(buffer).slice(0, 2000), this.path));
      })
      .catch(() => {
        if (request !== this.request) return;
        preview.className = "file-embed-preview file-embed-icon";
        preview.replaceChildren(icon(fileIcon(this.path), 32));
      });
  }
  protected release() { this.request += 1; }
}
if (!customElements.get("ox-canvas")) customElements.define("ox-canvas", CanvasCard);
if (!customElements.get("ox-file-card")) customElements.define("ox-file-card", FileCard);

export function fileIcon(path: string): IconName {
  if (images.test(path)) return "image";
  if (videos.test(path)) return "play";
  if (audios.test(path)) return "speaker";
  return pages.test(path) ? "globe" : "file";
}

/** `space`: a Space's own page, in its Space (its id). */
export function fileEmbed(path: string, title: string, space: string | false = false, linked = false) {
  const page = pages.test(path);
  const card = document.createElement(page ? "ox-canvas" : "ox-file-card");
  card.className = page ? "canvas-card" : "file-embed-card";
  card.dataset.live = `${page ? "canvas" : "file"}:${path}`;
  card.dataset.path = path;
  if (space !== false) { card.dataset.spaceEntry = ""; card.dataset.space = space; }
  if (linked) card.dataset.linked = "";
  if (title) card.dataset.title = title;
  return card;
}

const extension = (path: string) => /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
export function fileKind(path: string): FileKind {
  if (images.test(path)) return "image";
  if (videos.test(path)) return "video";
  if (audios.test(path)) return "audio";
  if (pages.test(path)) return "page";
  if (/\.(md|markdown)$/i.test(path)) return "markdown";
  const ext = extension(path);
  return ext in languages || plain.has(ext) ? "code" : "other";
}

function normalize(path: string) {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return ""; parts.pop(); } else parts.push(part);
  }
  return parts.join("/");
}

function resolverFor(folder: string): Resolve {
  return target => {
    if (/^(https?:|mailto:)/i.test(target)) return { href: target, file: false, image: false };
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//") || target.startsWith("#")) return undefined;
    let clean = target.split(/[?#]/)[0]!;
    try { clean = decodeURI(clean); } catch {}
    const path = normalize(clean.startsWith("/") ? clean : `${folder}/${clean}`);
    if (!path) return undefined;
    return { href: fileURL(path), file: true, image: images.test(path), media: audios.test(path) ? "audio" : videos.test(path) ? "video" : undefined,
      embed: (title: string) => fileEmbed(path, title) };
  };
}

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function text(path: string, signal?: AbortSignal) {
  const response = await fetch(fileURL(path), { credentials: "same-origin", signal });
  if (!response.ok) throw new APIError(response.status, ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? response.statusText);
  return response.text();
}

export function openFile(path: string) {
  const muse = document.documentElement.hasAttribute("data-muse"), epoch = getContentEpoch(), controller = new AbortController();
  const kind = fileKind(path);
  const name = path.split("/").at(-1) ?? path;
  const folder = path.split("/").slice(0, -1).join("/");
  let editing: { previous: string; baseline: string; crlf: boolean; editor: HTMLTextAreaElement } | null = null;
  let signature = "";
  let page: HTMLIFrameElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0, saving = false, quietFailure = false, copied = false;
  /** Decision 0107 (2d-1): a Space's page kept here, run in the viewer without the Host, and its line. */
  let keptShown: ReturnType<typeof keptLine> | undefined;
  const questions = new Questions(() => view.dialog);
  const dirty = () => !!editing && editing.editor.value !== editing.baseline;
  const active = (request = generation) => !muse || view.open() && request === generation && epoch === getContentEpoch();
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => void refresh().catch(unavailable), 400); };
  // Decision 0107 (2c): a file that failed before the page knew the Host was away shows from the copy once it knows; one waiting for the Host, once it's back.
  // Decision 0107 (2d-1): a kept page isn't swapped by itself: its line offers Show live; the copy wiped, it goes.
  const awayChanged = (away: boolean) => {
    if (keptShown) { keptShown.back(!away); return; }
    const playing = [...body.querySelectorAll("video, audio")].some(media => !(media as HTMLMediaElement).paused);
    const waiting = away ? quietFailure && !!body.querySelector('[data-testid="file-unavailable"]')
      : !!body.querySelector('[data-testid="file-needs-host"], [data-testid="kept-tile"]') || copied && !playing;
    if (view.open() && waiting) void load();
  };
  const keptWiped = () => { if (keptShown && view.open()) void load(); };
  const view = sheet({ testID: "file-viewer", className: "file-viewer", label: name,
    onClose: () => { generation++; controller.abort(); clearTimeout(timer); window.removeEventListener("ox-files", changed); window.removeEventListener("ox-search-changed", changed);
      awayWatchers.delete(awayChanged); keptDrops.delete(keptWiped); closeViewerIn(view.dialog); dropFrame(page); page = undefined; },
    canClose: async () => {
      if (muse && saving) return false;
      if (viewerOpenIn(view.dialog)) { closeViewerIn(view.dialog); return false; }
      return !dirty() || await ask({ title: t("discardChanges"), message: muse ? `${path}\n\n${t("discardChangesBody")}` : t("discardChangesBody"), confirm: t("discard"), destructive: true }) === "confirm";
    } });
  const body = h("div", { className: "file-body", "data-testid": "file-body" });
  const actions = h("div", { className: "file-actions" });
  const close = h("button", { type: "button", className: "icon-button outlined", "aria-label": t("close"), title: t("close"), "data-testid": "file-close", onclick: () => void view.attempt() }, icon("close", 20));
  view.dialog.append(body, h("div", { className: "file-bar" },
    close,
    h("span", { className: "file-title", title: path, "data-testid": "file-title" }, name), actions));
  const downloadLink = () => h("a", { href: fileURL(path, true), download: name, className: "icon-button outlined", "aria-label": t("download"), title: t("download"),
    "data-testid": "file-download" }, icon("download", 20));
  const newTabLink = () => h("a", { href: `/#/file/${path.split("/").map(encodeURIComponent).join("/")}`, target: "_blank", rel: "noopener noreferrer", className: "icon-button outlined", "aria-label": t("openInNewTab"),
    title: t("openInNewTab"), "data-testid": "file-new-tab", "data-new-tab": "true" }, icon("external", 20));
  // Decision 0107 (2c): the Host's list, or its failure (then the copy shows the file, once the page knows the Host is away), never one kept, which may be older.
  const entry = async () => (await api<{ entries: Entry[] }>(`/api/files?path=${encodeURIComponent(folder)}`,
    { ...muse ? { signal: controller.signal } : {}, live: fullCopyOffered() })).entries.find(item => item.name === name);
  const unavailable = (error: unknown) => {
    if (!active()) return;
    // Decision 0107 (2c): the Host away, what the copy keeps shows instead, or when it will be; a file the Host said is missing or refused stays so.
    const known = error instanceof APIError && (error.status === 404 || error.status === 403);
    if (hostAway() && !known) { void load(); return; }
    quietFailure = !known;
    const denied = error instanceof APIError && (error.status === 403 || error.code === "permission_denied"
      || /^(EACCES|EPERM):/.test(error.message) || error.message === "Symbolic links in Profile storage are not followed");
    dropFrame(page);
    page = undefined;
    actions.replaceChildren();
    body.replaceChildren(h("div", { className: "file-card", "data-testid": "file-unavailable", ...(muse ? { role: "alert" } : {}) }, icon("warning", 32), h("strong", {}, t("fileUnavailable")),
      h("p", {}, muse ? error instanceof APIError && error.status === 404 ? t("fileMissing") : denied ? t("fileReadDenied") : t("museReadFailed")
        : hostText(error instanceof Error ? error.message : String(error))),
      muse ? h("button", { type: "button", className: "button secondary", "data-testid": "file-retry", onclick: () => void load() }, t("museRetry")) : null));
  };
  const card = (found: Entry | undefined, note = "", open = true) => {
    dropFrame(page);
    page = undefined;
    actions.replaceChildren(downloadLink());
    body.replaceChildren(h("div", { className: "file-card", "data-testid": "file-card" }, icon("file", 40), h("strong", {}, name),
      found ? h("p", {}, polished() ? fileSize(found.size) : size(found.size)) : null, note ? h("p", {}, note) : null,
      h("div", { className: "file-card-actions" },
        open && h("a", { href: kind === "page" ? pageURL(path) : fileURL(path), target: "_blank", rel: "noopener noreferrer", className: "button secondary", "data-testid": "file-open",
          "data-new-tab": "true" }, t("open")),
        h("a", { href: fileURL(path, true), download: name, className: "button primary", "data-testid": "file-card-download" }, t("download")))));
  };
  const showMarkdown = (source: string, editable = true) => {
    editing = null;
    const edit = editable ? h("button", { type: "button", className: "button secondary file-edit", "data-testid": "file-edit", onclick: () => startEditing(source) }, t("edit")) : null;
    actions.replaceChildren(...edit ? [edit] : [], downloadLink());
    body.replaceChildren(h("div", { className: "file-document" }, h("div", { className: "markdown", "data-testid": "file-markdown" }, markdown(source, resolverFor(folder), t("copyCode")))));
  };
  const showImage = (src: string, failure: () => void) => {
    const image = h("img", { src, alt: name, draggable: "false", "data-testid": "file-image" });
    const stage = h("div", { className: "diagram-stage file-stage", tabindex: "0", role: "group", "aria-label": name, "data-testid": "file-stage" }, image);
    actions.replaceChildren(downloadLink());
    body.replaceChildren(stage);
    image.addEventListener("load", () => zoomable(stage, image, image.naturalWidth || 1200, image.naturalHeight || 900), { once: true });
    image.addEventListener("error", failure, { once: true });
  };
  const showMedia = (src: string) => {
    actions.replaceChildren(downloadLink());
    body.replaceChildren(h("div", { className: "file-media" }, h(kind === "video" ? "video" : "audio", { controls: true, preload: "metadata", src, "aria-label": name, "data-testid": `file-${kind}`,
      ...(kind === "video" ? { playsinline: true } : {}) })));
  };
  const showCode = (source: string) => {
    actions.replaceChildren(downloadLink());
    body.replaceChildren(h("div", { className: "file-document" },
      h("pre", { className: "file-code", "data-testid": "file-code" }, h("code", {}, ...highlight(source, languages[extension(path)] ?? "")))));
  };
  /** Decision 0107 (2c): without the Host, a file kept here shows from the copy (read-only); one that isn't says when it will. */
  const needed = () => {
    actions.replaceChildren();
    const line = needsHost();
    body.replaceChildren(h("div", { className: "file-card", role: "status", "data-testid": "file-needs-host", "data-needs-host": line }, icon(fileIcon(path), 32),
      h("strong", { "data-needs-host-words": "" }, line)));
  };
  const fromCopy = async (request: number) => {
    dropFrame(page);
    page = undefined;
    // Decision 0107 (2d-1): a Space's page kept here runs from the copy, with its line; one kept that can't run here is its Space's tile.
    if (kind === "page" && keptPagesOffered() && keptNow()) {
      const unkept = () => { if (!active(request) || !keptShown) return; keptShown = undefined; dropFrame(page); page = undefined; needed(); };
      const kept = await keptPageFrame(path, name, { unavailable: unkept, left: unkept, escape: () => void view.attempt(), layer: () => view.dialog });
      if (!active(request) || !hostAway()) { if (kept && "frame" in kept) dropFrame(kept.frame); if (active(request)) void load(); return; }
      if (kept && "frame" in kept) {
        page = kept.frame;
        keptShown = keptLine(kept.at, () => { keptShown = undefined; void load(); }, kept.space);
        actions.replaceChildren();
        body.replaceChildren(h("div", { className: "file-page kept" }, keptShown.element, kept.frame));
        return;
      }
      // Decision 0107 (2d-2): in an app with its own viewer, Open shows it there; refused, the tile says when it will be available.
      if (kept && "app" in kept) {
        const app = kept.app, waiting = () => keptTile(app.name, needsHost(), true, app.mark);
        actions.replaceChildren();
        body.replaceChildren(appTile(app.name, app.at, app.mark, () => {
          void app.open(!hostAway()).then(reason => { if (reason === "live" && active(request) && !hostAway() && body.querySelector('[data-testid="kept-tile"]')) void load(); },
            () => { if (active(request) && hostAway()) body.replaceChildren(waiting()); });
        }));
        return;
      }
      if (kept) {
        actions.replaceChildren();
        body.replaceChildren(keptTile(kept.tile, needsHost(), true, kept.mark));
        return;
      }
    }
    const blob = kind === "page" ? null : await copiedFile(path);
    const source = blob && (kind === "markdown" || kind === "code") && blob.size <= textLimit ? await blob.text().catch(() => null) : null;
    if (!active(request)) return;
    copied = !!blob;
    if (!blob) needed();
    else if (kind === "image") showImage(copyAddress(path, blob), () => { if (active(request)) needed(); });
    else if (kind === "video" || kind === "audio") showMedia(copyAddress(path, blob));
    else if (source !== null && kind === "markdown") showMarkdown(source, false);
    else if (source !== null) showCode(source);
    else card({ name, size: blob.size, modified: 0 }, "", false);
  };
  const startEditing = (source: string) => {
    const editor: HTMLTextAreaElement = h("textarea", { className: "file-editor", "aria-label": name, spellcheck: "false", "data-testid": "file-editor" });
    editor.value = source;
    editing = { previous: source, baseline: editor.value, crlf: source.includes("\r\n"), editor };
    const save: HTMLButtonElement = h("button", { type: "button", className: "button primary file-save", "data-testid": "file-save", onclick: async () => {
      if (saving || !editing) return;
      if (!dirty()) { showMarkdown(editing.previous); void refresh().catch(unavailable); return; }
      saving = true;
      save.disabled = true;
      if (muse) { editor.readOnly = true; close.disabled = true; save.textContent = t("fileSaving"); view.dialog.setAttribute("aria-busy", "true"); }
      const saved = editing.crlf ? editor.value.replace(/\r?\n/g, "\r\n") : editor.value;
      try {
        await api("/api/files/text", { method: "PUT", json: { path, text: saved, previous: editing.previous } });
        const entryNow = await entry().catch(() => undefined);
        if (!active()) return;
        signature = entryNow ? `${entryNow.size}:${entryNow.modified}` : signature;
        showMarkdown(saved);
      } catch (error) {
        if (!active()) return;
        await formDialog({ title: t("saveFailed"), message: hostText(error instanceof Error ? error.message : String(error)), confirm: t("ok"), cancel: false, testID: "file-save-failed" });
      }

      finally {
        saving = false; save.disabled = false;
        if (muse) {
          editor.readOnly = false; close.disabled = false; save.textContent = t("save"); view.dialog.removeAttribute("aria-busy");
          if (save.isConnected && active() && (document.activeElement === document.body || document.activeElement === view.dialog)) save.focus({ preventScroll: true });
        }
      }
    } }, t("save"));
    actions.replaceChildren(save);
    body.replaceChildren(h("div", { className: "file-document editing" }, editor));
    editor.focus();
  };
  const load = async () => {
    const request = ++generation;
    quietFailure = false;
    copied = false;
    keptShown = undefined;
    if (muse) {
      actions.replaceChildren();
      body.replaceChildren(h("div", { className: "file-card", role: "status", "data-testid": "file-loading" },
        h("span", { className: "spinner", "aria-hidden": "true" }), h("p", {}, t("stateLoading"))));
    }
    if (hostAway()) { await fromCopy(request).catch(() => { if (active(request)) needed(); }); return; }
    try {
      const found = muse ? await entry() : await entry().catch(() => undefined);
      if (!active(request)) return;
      if (muse && !found) throw new APIError(404, t("fileMissing"));
      const current = found ? `${found.size}:${found.modified}` : "";
      // Decision 0107 (2c): what's opened here is kept with a full copy (an image once it shows, as any image shown).
      if (kind === "image") {
        signature = current;
        showImage(`${fileURL(path)}&v=${encodeURIComponent(current)}`, () => { if (active(request)) unavailable(new Error(t("fileUnavailable"))); });
        return;
      }
      if (kind === "video" || kind === "audio") {
        signature = current;
        showMedia(fileURL(path));
        copyFile(path);
        return;
      }
      if (kind === "page") {
        signature = current;
        dropFrame(page);
        const loading = muse ? placeholder(t("loadingHTML"), true) : null;
        loading?.setAttribute("role", "status");
        page = pageFrame(path, current, name, { unavailable: () => found ? card(found, t("pageUnavailable")) : unavailable(new Error(t("fileUnavailable"))),
          left: () => card(found, t("pageLeft"), false), escape: () => void view.attempt(), questions, layer: () => view.dialog,
          ...(loading ? { height: () => loading.remove() } : {}) });
        actions.replaceChildren(newTabLink(), downloadLink());
        body.replaceChildren(h("div", { className: "file-page" }, page, loading, questions.element));
        // Decision 0107 (2d-1): shown with the Host, a Space's page is kept here where a full copy keeps Space pages.
        pageShown(path);
        return;
      }
      if (kind === "other" || (found && found.size > textLimit)) { signature = current; card(found, kind === "other" ? "" : t("fileTooLarge")); return; }
      const source = await text(path, muse ? controller.signal : undefined);
      if (!view.open() || editing || !active(request)) return;
      signature = current;
      if (kind === "markdown") showMarkdown(source); else showCode(source);
      copyFile(path);
    } catch (error) { if (active(request)) unavailable(error); }
  };
  const refresh = async () => {
    if (!view.open() || editing || !muse && kind === "other" || keptShown) return;
    const request = generation;
    const found = muse ? await entry() : await entry().catch(() => undefined);
    if (!active(request)) return;
    if (muse && !found) { unavailable(new APIError(404, t("fileMissing"))); return; }
    if (found && `${found.size}:${found.modified}` !== signature) await load().catch(unavailable);
  };
  window.addEventListener("ox-files", changed);
  if (muse) window.addEventListener("ox-search-changed", changed);
  awayWatchers.add(awayChanged);
  keptDrops.add(keptWiped);
  void load().catch(unavailable);
}

export function openSearchFile(initial: SearchFileTarget, query: string, reference: string, release: () => void, searchAgain: () => void) {
  const epoch = getContentEpoch(), controller = new AbortController();
  let generation = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const body = h("div", { className: "file-body", "data-testid": "search-file-body" });
  const view = sheet({ testID: "search-file-viewer", className: "file-viewer muse-search-file-viewer", label: initial.path, onClose: () => {
    generation++; controller.abort(); clearTimeout(timer); window.removeEventListener("ox-files", changed); window.removeEventListener("ox-search-changed", changed);
    CSS.highlights?.delete("muse-search-hit"); release();
  } });
  const show = (target: SearchFileTarget) => {
    const text = target.text;
    const source = h("pre", { className: "file-code search-file-text", "data-testid": "search-file-text" }, text ?? "");
    body.replaceChildren(h("div", { className: "file-document" }, h("p", { className: "muted" }, t("searchFileSource")),
      text === null ? h("p", { "data-testid": "search-file-unsupported" }, t("searchFileUnsupported")) : source));
    if (text !== null && target.range) {
      highlightSearch(source, query);
      requestAnimationFrame(() => {
        if (!view.open() || epoch !== getContentEpoch()) return;
        const range = document.createRange(), node = source.firstChild, scroller = source.closest<HTMLElement>(".file-document");
        if (node && scroller) {
          range.setStart(node, target.range!.start); range.setEnd(node, target.range!.end);
          const top = range.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
          scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 3);
        }
        source.focus({ preventScroll: true });
      });
    }
  };
  const refresh = async () => {
    const current = ++generation;
    body.replaceChildren(h("p", { className: "muse-search-note", role: "status" }, t("searchLoading")));
    try {
      const result = await api<{ epoch: number; target: SearchFileTarget }>(`/api/search/targets/${reference}`, { signal: controller.signal });
      if (!view.open() || current !== generation || epoch !== getContentEpoch()) return;
      if (result.epoch !== epoch || result.target.kind !== "file" || result.target.fileId !== initial.fileId) throw new Error(t("searchChanged"));
      show(result.target);
    } catch (error) {
      if (!view.open() || current !== generation || controller.signal.aborted) return;
      CSS.highlights?.delete("muse-search-hit");
      const stale = error instanceof APIError && (error.status === 409 || error.status === 404);
      body.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "search-file-error" },
        error instanceof APIError && error.status === 409 ? t("searchChanged") : error instanceof APIError && error.status === 404 ? t("searchExpired")
          : error instanceof TypeError && error.message === "Failed to fetch" ? t("museReadFailed") : hostText(error instanceof Error ? error.message : String(error))),
        h("button", { type: "button", className: "button secondary", "data-testid": "search-file-retry",
          onclick: () => { if (stale) { view.close(); searchAgain(); } else void refresh(); } }, t(stale ? "searchAgain" : "museRetry")));
    }
  };
  const changed = () => { clearTimeout(timer); timer = setTimeout(() => void refresh(), 80); };
  view.dialog.append(body, h("div", { className: "file-bar" },
    h("button", { type: "button", className: "icon-button outlined", "aria-label": t("close"), "data-testid": "search-file-close", onclick: () => view.close() }, icon("close", 20)),
    h("span", { className: "file-title", title: initial.path, "data-testid": "search-file-title" }, initial.path.split("/").at(-1)!),
    h("button", { type: "button", className: "icon-button outlined", "aria-label": t("download"), title: t("download"), "data-testid": "search-file-download",
      onclick: () => void download(initial.downloadURL, initial.path.split("/").at(-1)!, { signal: controller.signal }).catch(failed) }, icon("download", 20))));
  window.addEventListener("ox-files", changed);
  window.addEventListener("ox-search-changed", changed);
  show(initial);
}

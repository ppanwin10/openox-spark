import { h, icon, loader, type IconName } from "./dom";
import { hostText, region, t } from "./i18n";
import { awayLine, explain, fixLabel, runFix } from "./explain";
import { appShellOn, haptic, kitSheet, moveMenuFocus, phoneKit, polished, refocus, retireSheet, typingField, type SheetGroup, type SheetRow } from "./overlay-kit";
import { HostAwayError, isNetworkError, NotCopiedError, type ProbeKind } from "./connection";
import { bodyBytes } from "../src/http";

let unauthorized = () => {};
export function onUnauthorized(handler: () => void) { unauthorized = handler; }
let contentEpoch: number | undefined;
export function setContentEpoch(value: number | undefined) { contentEpoch = Number.isSafeInteger(value) && value! >= 0 ? value : undefined; }
export function getContentEpoch() { return contentEpoch; }

export class APIError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code; }
}

/** Decision 0083 (part 2b): This iPhone put away (its backup or its archive) is read-only; its core refuses changes, and the page doesn't ask for them. */
export type ReadOnly = { kind: "backup" | "archive"; until?: string };
let readOnlyNow: ReadOnly | null = null;
export const readOnly = () => readOnlyNow;
export function setReadOnly(value: ReadOnly | null) {
  readOnlyNow = value;
  if (value) document.documentElement.dataset.readOnly = value.kind; else delete document.documentElement.dataset.readOnly;
}
/** A change asked for while read-only: refused here, as the core would refuse it. */
export class ReadOnlyError extends APIError {
  constructor() { super(403, "This iPhone's OpenOx is put away, so it can't be changed. Use it again to make changes.", "read_only"); this.name = "ReadOnlyError"; }
}
/** What a read-only This iPhone still takes from the page: Export. */
const readOnlyTakes = (path: string, method: string) => method === "POST" && path === "/api/data-controls/exports";

/** Decision 0064: the app shell's connection model. While the Host is away a change fails at once (C10), and an error that is the connection's own stays quiet:
 * the one status at the top stands for it (C4). `quiet` says whether it took the error over. */
let hostAway = () => false;
let quietError: (error: unknown, unverified?: string) => boolean = () => false;
export function watchConnection(away: () => boolean, quiet: (error: unknown, unverified?: string) => boolean) { hostAway = away; quietError = quiet; }

export let pendingPagePaint: Promise<void> | undefined;
export function pausePageReads() {
  pendingPagePaint ??= new Promise<void>(resolve => requestAnimationFrame(() => {
    pendingPagePaint = undefined;
    resolve();
  }));
}

/** The method of a request `api` couldn't complete, for an error it threw: a read that failed stays quiet, a change says so (decision 0064). */
const failedMethods = new WeakMap<object, string>();
export const failedMethod = (error: unknown) => typeof error === "object" && error ? failedMethods.get(error) : undefined;

/** Decision 0064 (C10): in the app shell, what a page last read stays readable while the Host can't be reached. The pages' own data only (not sign-in,
 * notices or receipts, which must be read fresh), in memory, for this page's life; a read that fails for the connection's sake gets the last answer. */
const pageReads = /^\/api\/(?:goals|feed|ideas|library|spaces|files|todos|schedules|watches|review|identity|skills|services|repositories|connectors|approvals\/allowed)(?:[/?]|$)/;
const lastReads = new Map<string, unknown>();
export function retireWorkspaceViews() {
  lastReads.clear();
  closeOpenMenu();
  feedbackRegion?.replaceChildren();
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.dispatchEvent(new Event("openox-signed-out"));
  for (const closing of document.querySelectorAll("dialog[data-closing]")) closing.remove();
}
function remember(path: string, body: unknown) {
  lastReads.delete(path);
  lastReads.set(path, body);
  if (lastReads.size > 80) lastReads.delete(lastReads.keys().next().value!);
}
const recalled = <T>(path: string) => structuredClone(lastReads.get(path)) as T;

/** Decision 0081: this device's copy of what it read from the Host (offline-copy.ts). Reads are kept; an offline start answers from it, and while the Host
 * is away a page's data or a chat read before (as with the reads above) is answered from it too, but never sign-in or settings. */
type CopyHooks = { /** `background`: the copy's own read (filling, or reading an old one again), not the page's. */
  record(path: string, body: unknown, at?: { log: string; seq: number }, background?: boolean): void; forget(path: string): void; replay(path: string): Promise<unknown>; offline(): boolean; kept(path: string): boolean;
  /** Decision 0105: the page opens from the copy until the Host answers. */ previewing(): boolean;
  /** Decision 0107: the copy keeps everything a person can open (in the apps). */ full(): boolean;
  /** Decision 0105 (2b-3a): the change number the page has heard, which a read begun now is at least as current as. */ number(): { log: string; seq: number } | undefined };
let copy: CopyHooks | undefined;
export function useCopy(hooks: CopyHooks) { copy = hooks; }
const copyReads = /^\/api\/conversations(?:\/main|\/\d+)?$/;
/** Decision 0107: with a full copy, the Settings sections it keeps, a chat's run card and Activity's updates are answered from it too while the Host is away. */
const fullReads = /^\/api\/(?:settings\/(?:models|usage)|run-limit|voice-input|media\/voices|conversations\/\d+\/commands|notifications)(?:\?|$)/;

/** Decision 0082: the page is This iPhone's, served by the app on its own scheme. */
export const onPhone = () => location.protocol === "openox-local:";
/** WebKit drops a Blob, File or FormData request body sent to an app's own scheme, so on This iPhone it goes as bytes (FormData with its multipart type). */
async function phoneBody(body: BodyInit | null | undefined, headers: Record<string, string>) {
  if (!onPhone()) return body;
  if (body instanceof FormData) { const encoded = new Response(body); headers["content-type"] = encoded.headers.get("content-type") ?? "multipart/form-data"; return await encoded.arrayBuffer(); }
  if (body instanceof Blob) { if (body.type && !headers["content-type"]) headers["content-type"] = body.type; return await body.arrayBuffer(); }
  return body;
}

/** Decision 0105, step 2 (2a): reads the Host didn't answer (a network error, or any answer but OK or 404: a proxy's 502 while it restarts, a content
 * operation's 409), including those answered from what this page or device kept instead, and which they were. The page's change-log number doesn't move
 * past one, and a page coming back reads each again. A `probe` (the session's check while the stream is down) isn't counted. */
let missed = 0;
const missedPaths: string[] = [];
function miss(path: string) {
  missed++;
  missedPaths.push(path);
  if (missedPaths.length > 200) missedPaths.shift();
}
export const missedReads = () => missed;
/** The reads missed since the count was `count` (`["*"]` when more were missed than are remembered). */
export function missedSince(count: number) {
  const since = missed - count;
  return since > missedPaths.length ? ["*"] : missedPaths.slice(missedPaths.length - since);
}

/** Decision 0105: with the Host's fast opening, chat views are asked for without the messages list the page never reads. */
let lighterViews = false, sessionFromCopy = false;
export const setLighterViews = (on: boolean) => { lighterViews = on; };
const chatViewPath = /^\/api\/conversations\/\d+$/;

/** Decision 0105 (step 3, 3a): a change made without the Host waits as an operation (offline-edits.ts): `capture` keeps one, answering what the page is
 * told, or nothing when it can't wait; `shown` applies those waiting to what a read answers (3d: `live`, the Host's own answer, not one kept here given
 * instead); `clock` hears the Host's time with each of its answers. */
type EditHooks = { capture(path: string, method: string, body: unknown): Promise<unknown>; shown(path: string, body: unknown, live: boolean): unknown; clock(host: number): void;
  /** 3b: a change to what waits there goes there too (undefined: it doesn't). */ queued(path: string, method: string, body: unknown): Promise<unknown> };
let edits: EditHooks | undefined;
export function useEdits(hooks: EditHooks) { edits = hooks; }
/** Decision 0105 (step 3, 3d): what the Host itself answered reads with (not what this page or device kept, given instead). */
const answered = new WeakSet<object>();
/** What this page or this device kept of a read, without asking the Host (decision 0105, 3a: a change made without it is compared with what was shown). */
export async function keptRead<T>(path: string): Promise<T | undefined> {
  if (lastReads.has(path)) return recalled<T>(path);
  const kept = await copy?.replay(path);
  return kept === undefined ? undefined : structuredClone(kept) as T;
}

type APIInit = RequestInit & { json?: unknown; probe?: boolean; /** Decision 0105 (2b-3a): the Host's answer or its failure, never one kept here instead (the copy
  reading itself again). */ live?: boolean; /** Decision 0105 (step 3, 3a): without the Host, this change may wait as an operation (to-dos and goals). */ waits?: boolean };
let pendingWrites = 0;
export const writingToHost = () => pendingWrites > 0;
export async function api<T>(path: string, init: APIInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  if (method === "GET" || nativeShell()?.nativeMain !== true && nativeShell()?.hostSwitch !== true) return request<T>(path, init, method);
  pendingWrites++;
  try { return await request<T>(path, init, method); }
  finally { pendingWrites--; }
}
async function request<T>(path: string, init: APIInit, method: string): Promise<T> {
  const queued = method !== "GET" && edits ? await edits.queued(path, method, init.json) : undefined;
  if (queued !== undefined) return queued as T;
  let body: T;
  try { body = await reach<T>(path, init); }
  catch (error) {
    if (!(error instanceof HostAwayError) || !init.waits || !edits) throw error;
    const kept = await edits.capture(path, method, init.json).catch(() => undefined);
    if (kept === undefined) throw error;
    return kept as T;
  }
  return method === "GET" && edits ? edits.shown(path, body, typeof body === "object" && body !== null && answered.has(body)) as T : body;
}
async function reach<T>(path: string, init: APIInit): Promise<T> {
  const { json, probe, live, waits: _waits, ...rest } = init, method = (init.method ?? "GET").toUpperCase();
  if (copy?.offline()) {
    // An offline start: what was read before comes from the copy. A change needs the Host; a read this device never made fails like one the Host didn't answer.
    if (method !== "GET") throw new HostAwayError();
    const kept = await copy.replay(path);
    if (kept === undefined) {
      // A page that shows an error's own words says what the pages say while the Host is away.
      const error = new NotCopiedError();
      error.message = awayLine(error) ?? error.message;
      failedMethods.set(error, method);
      throw error;
    }
    return structuredClone(kept) as T;
  }
  if (method !== "GET" && method !== "HEAD" && readOnlyNow && !readOnlyTakes(path.split("?")[0]!, method)) {
    const error = new ReadOnlyError();
    failedMethods.set(error, method);
    throw error;
  }
  if (method !== "GET" && method !== "HEAD" && hostAway()) throw new HostAwayError();
  // Decision 0105: while the page opens from this device's copy, what the copy holds is shown at once; anything else is read from the Host as usual. Only
  // the start's own session read comes from it: any later one (the stream failing, as it does for a device removed on the Host) asks the Host.
  if (method === "GET" && copy?.previewing() && !(path === "/api/session" && sessionFromCopy)) {
    const kept = await copy.replay(path);
    if (kept !== undefined) { if (path === "/api/session") sessionFromCopy = true; return structuredClone(kept) as T; }
  }
  const keep = method === "GET" && appShellOn() && pageReads.test(path) && !/^\/api\/spaces\/[^/]+\/portable$/.test(path);
  const copied = method === "GET" && (pageReads.test(path) || copyReads.test(path) || copy?.full() === true && fullReads.test(path)) && copy?.kept(path) === true;
  const headers: Record<string, string> = { ...(contentEpoch === undefined ? {} : { "x-openox-content-epoch": String(contentEpoch) }),
    ...(document.documentElement.hasAttribute("data-proactive") && init.method === "POST" && /^\/api\/conversations\/\d+\/(?:messages|reruns?)$/.test(path)
      ? { "x-openox-time-zone": Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
    ...(lighterViews && method === "GET" && chatViewPath.test(path) ? { "x-openox-view": "page" } : {}),
    ...(json === undefined ? {} : { "content-type": "application/json" }), ...rest.headers as Record<string, string> | undefined };
  const sent = json === undefined ? await phoneBody(rest.body, headers) : JSON.stringify(json);
  if (method === "GET" && pendingPagePaint) await pendingPagePaint;
  const at = method === "GET" ? copy?.number() : undefined;
  let unanswered: unknown;
  const response = await fetch(path, { ...rest, credentials: "same-origin", headers, body: sent }).catch((error: unknown) => {
    if (method === "GET" && !probe) miss(path);
    if (!live && (keep && lastReads.has(path) || copied) && isNetworkError(error)) { unanswered = error; return null; }
    if (typeof error === "object" && error) failedMethods.set(error, method);
    throw error;
  });
  if (!response) {
    if (keep && lastReads.has(path)) return recalled<T>(path);
    const kept = await copy!.replay(path);
    if (kept !== undefined) return structuredClone(kept) as T;
    // No longer in the copy (another tab's write let it go): it fails as the Host didn't answer.
    if (typeof unanswered === "object" && unanswered) failedMethods.set(unanswered, method);
    throw unanswered;
  }
  noteBuild(response.headers.get("x-openox-web"));
  const date = response.headers.get("date");
  if (date) edits?.clock(Date.parse(date));
  if (method === "GET" && !response.ok && response.status !== 404 && !probe) miss(path);
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
  if (response.status === 401) { lastReads.clear(); unauthorized(); }
  // A proxy in front of a Host that isn't running (Tailscale Serve) answers 502–504.
  if (!live && !response.ok && [502, 503, 504].includes(response.status)) {
    if (keep && lastReads.has(path)) return recalled<T>(path);
    const kept = copied ? await copy!.replay(path) : undefined;
    if (kept !== undefined) return structuredClone(kept) as T;
  }
  // A chat the Host no longer has, or one deleted here, goes from this device's copy.
  if (/^\/api\/conversations\/\d+$/.test(path) && (method === "GET" && response.status === 404 || method === "DELETE" && response.ok)) copy?.forget(path);
  if (!response.ok) {
    const error = new APIError(response.status, body.error ?? `${t("error")} (${response.status})`, typeof body.code === "string" ? body.code : undefined);
    failedMethods.set(error, method);
    throw error;
  }
  if (keep) remember(path, body);
  if (method === "GET") { copy?.record(path, body, at, live === true); if (typeof body === "object" && body !== null) answered.add(body); }
  return body as T;
}

/** Decision 0060: the web build this page runs, as the Host named it when it served the page; an API answer naming another means the Host was updated. */
const loadedBuild = document.querySelector<HTMLMetaElement>('meta[name="openox-web"]')?.content;
let newerBuild: string | undefined;
function noteBuild(build: string | null) {
  if (!loadedBuild || !build || build === loadedBuild || build === newerBuild) return;
  newerBuild = build;
  document.dispatchEvent(new Event("openox-update"));
}
/** The Host's newer web build, if it was updated since this page loaded. */
export const hostUpdate = () => newerBuild;
export const buildNamed = () => !!loadedBuild;
/** Decision 0105 (1c): the web build this page runs (with OPENOX_CLIENT_REFRESH), which the app matches against its saved page's. */
export const pageBuild = () => loadedBuild ?? "";
export const noteHostBuild = (response: Response) => noteBuild(response.headers.get("x-openox-web"));

export async function uploadFile<T>(path: string, file: Blob, progress: (fraction: number) => void): Promise<T> {
  if (readOnlyNow) throw new ReadOnlyError();
  // Decision 0082: on This iPhone, the file goes as bytes (see phoneBody).
  const body = onPhone() ? await file.arrayBuffer() : file;
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", path);
    if (contentEpoch !== undefined) request.setRequestHeader("x-openox-content-epoch", String(contentEpoch));
    request.upload.addEventListener("progress", event => { if (event.lengthComputable && event.total) progress(event.loaded / event.total); });
    request.addEventListener("load", () => {
      const body = (() => { try { return JSON.parse(request.responseText) as { error?: string; code?: string }; } catch { return {}; } })();
      if (request.status === 401) unauthorized();
      if (request.status < 200 || request.status > 299) reject(new APIError(request.status, body.error ?? `${t("error")} (${request.status})`, typeof body.code === "string" ? body.code : undefined));
      else resolve(body as T);
    });
    request.addEventListener("loadend", () => reject(new TypeError("Failed to fetch")));
    if (body !== file && file.type) request.setRequestHeader("content-type", file.type);
    request.send(body);
  });
}

/** The iPhone app uploads a file it picked from disk, as `uploadFile` does a page's file; progress comes as `openox-native-upload` events. */
export async function nativeUpload<T>(id: string, path: string, progress: (fraction: number) => void, retain = false): Promise<T> {
  if (readOnlyNow) throw new ReadOnlyError();
  const native = nativeShell();
  if (!native?.upload) throw new TypeError("Failed to fetch");
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ id?: string; sent?: number; total?: number }>).detail;
    if (detail?.id === id && detail.total) progress((detail.sent ?? 0) / detail.total);
  };
  addEventListener("openox-native-upload", listener);
  try {
    const upload = retain ? native.uploadKept : native.upload;
    if (!upload) throw new Error(t("deviceUploadWait"));
    const result = await upload.call(native, id, path, contentEpoch === undefined ? {} : { "x-openox-content-epoch": String(contentEpoch) });
    if (!result?.status) throw new Error(result?.error || "Failed to fetch");
    const body = (() => { try { return JSON.parse(result.body || "{}") as { error?: string; code?: string }; } catch { return {}; } })();
    if (result.status === 401) unauthorized();
    if (result.status < 200 || result.status > 299) throw new APIError(result.status, body.error ?? `${t("error")} (${result.status})`, typeof body.code === "string" ? body.code : undefined);
    return body as T;
  } finally { removeEventListener("openox-native-upload", listener); }
}

/** What a note said is no longer so: it goes at once. */
export function clearToast(message: string) {
  for (const element of document.querySelectorAll<HTMLElement>(".toast")) if (element.dataset.message === message) { clearTimeout(lingering.get(element)); element.remove(); }
}
function dismissToast(element: HTMLElement) {
  element.classList.add("leaving");
  setTimeout(() => element.remove(), 300);
}

let feedbackRegion: HTMLElement | undefined, errorRegion: HTMLElement | undefined;
/** Decision 0305: on a page of the app shell, what failed is said under the agent's avatar and leaves by itself; the bottom of the screen has only short confirmations. */
const errorsAbove = () => document.documentElement.hasAttribute("data-app-shell") && document.documentElement.hasAttribute("data-safe-space");
/** Where a failure is said: in the open dialog, or above the page. What was said already moves along. */
function placeErrors(region: HTMLElement) {
  if (!errorsAbove() || region.parentElement !== document.body) {
    if (errorRegion?.childElementCount) region.append(...errorRegion.children);
    errorRegion?.remove();
    return region;
  }
  const above = errorRegion ??= h("div", { className: "toasts notes-above", role: "status", "aria-live": "polite" });
  const said = region.querySelectorAll(":scope > .toast.error");
  if (said.length) above.append(...said);
  if (!above.isConnected) document.body.append(above);
  const lowest = Math.max(0, ...[...document.querySelectorAll<HTMLElement>(".app-header .app-avatar, .app-header .app-name-pill, .shell.app-shell > .main > .workspace-header:not(.conversation-header), .proactive-alerts:not(:empty)")]
    .map(node => node.getBoundingClientRect()).filter(box => box.height > 0 && box.top < innerHeight / 3).map(box => box.bottom));
  if (lowest) above.style.setProperty("--notes-top", `${Math.round(lowest) + 8}px`); else above.style.removeProperty("--notes-top");
  // Beside a side rail, a list of chats or the agent's panel, it stands in the middle of the page's own column.
  const column = document.querySelector(".app-header")?.getBoundingClientRect(), wide = !!column?.width && column.left >= 0 && column.right <= innerWidth;
  above.style.setProperty("--notes-left", `${wide ? Math.round(column.left) : 0}px`);
  above.style.setProperty("--notes-right", `${wide ? Math.round(innerWidth - column.right) : 0}px`);
  return above;
}
const feedbackObserver = new MutationObserver(() => {
  if ((feedbackRegion?.childElementCount || errorRegion?.childElementCount) && document.documentElement.hasAttribute("data-muse")) placeToasts();
});

export function placeToasts() {
  const muse = document.documentElement.hasAttribute("data-muse");
  const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
  const viewer = muse ? document.querySelector<HTMLElement>('[data-testid="page-viewer"] > .viewer-sheet') : null;
  const host = viewer && (!dialog || dialog.contains(viewer)) ? viewer : dialog ?? document.body;
  const region = (muse ? feedbackRegion : undefined) ?? document.querySelector<HTMLElement>(".toasts") ?? h("div", { className: "toasts", role: "status", "aria-live": "polite" });
  feedbackRegion = muse ? region : undefined;
  if (region.matches(":popover-open")) region.hidePopover();
  if (muse) region.removeAttribute("popover");
  else region.setAttribute("popover", "manual");
  if (region.parentElement !== host) host.append(region);
  if (!muse && region.childElementCount) region.showPopover();
  // Decision 0061 (T1): in the app shell, toasts on the page float just above the message box and tab bar (whichever is higher).
  if (host === document.body && document.documentElement.hasAttribute("data-app-shell")) {
    // Decision 0062: with a phone's sidebar open they sit on its bottom bar instead, short and centred in the sidebar, as Muse's "Side chat archived" does.
    const bar = document.querySelector<HTMLElement>('.shell.app-shell[data-drawer="open"] > .app-sidebar .app-sidebar-bar')?.getBoundingClientRect();
    const side = document.querySelector<HTMLElement>('.shell.app-shell[data-drawer="open"] > .app-sidebar')?.getBoundingClientRect();
    const over = !!bar?.height && !!side?.width && !matchMedia("(min-width: 900px)").matches;
    region.toggleAttribute("data-over-sidebar", over);
    if (over) {
      region.style.setProperty("--kit-toast-left", `${Math.round(side!.left)}px`);
      region.style.setProperty("--kit-toast-width", `${Math.round(side!.width)}px`);
      region.style.setProperty("--kit-toast-bottom", `${Math.round(innerHeight - bar!.top - bar!.height / 2)}px`);
    } else {
      const tops = [...document.querySelectorAll<HTMLElement>(".app-tabbar, .composer-wrap > .composer")].map(element => element.getBoundingClientRect())
        .filter(rect => rect.height > 0 && rect.top < innerHeight).map(rect => rect.top);
      if (tops.length) region.style.setProperty("--kit-toast-bottom", `${Math.max(8, Math.round(innerHeight - Math.min(...tops) + 8))}px`);
      else region.style.removeProperty("--kit-toast-bottom");
    }
  }
  feedbackObserver.disconnect();
  if (muse) {
    feedbackObserver.observe(document.body, { childList: true });
    for (const dialog of document.querySelectorAll("dialog")) feedbackObserver.observe(dialog, { childList: true, attributes: true, attributeFilter: ["open"] });
  }
  if (muse) placeErrors(region);
  return region;
}

export function toast(message: string, kind: "info" | "error" = "info", detail?: string, extra?: { body?: string; region?: HTMLElement; action?: { label: string; run(): void };
  /** How long an info toast stays, when it has an action to reach (decision 0064). */
  linger?: number;
  /** Decision 0083 (part 2b): an info toast that isn't a success (a lock for a read-only copy). Decision 0064 (C8, C9): one saying what waits for the Host has
   * the connection pill's sign (its warning while the Host is away, its Updating sign while the page updates). */
  icon?: "lock" | "warning" | "reload" }) {
  const muse = document.documentElement.hasAttribute("data-muse"), shared = extra?.region ? undefined : placeToasts();
  const region = extra?.region ?? (muse && kind === "error" ? placeErrors(shared!) : shared!);
  if (!muse && !region.matches(":popover-open")) region.showPopover();
  const visible = [...region.querySelectorAll<HTMLElement>(`.toast.${kind}:not(.leaving)`)];
  const identity = detail ? `${message}\n${detail}` : message;
  const repeated = visible.find(element => element.dataset.message === identity);
  const leaves = kind === "error" && !extra?.region && errorsAbove(), reading = extra?.action ? 12_000 : 8_000;
  if (repeated) { if (kind === "error") { region.append(repeated); if (leaves) leaveUnread(repeated, reading); } else linger(repeated, extra?.linger); return; }
  if (muse && kind === "error") closeOpenMenu();
  if (kind === "error") visible.slice(0, Math.max(0, visible.length - 2)).forEach(dismissToast);
  const content = detail || extra?.body || extra?.action ? h("div", { className: "toast-copy" }, h(extra?.body ? "strong" : "span", {}, message),
    extra?.body ? h("span", { className: "toast-body" }, extra.body) : null,
    detail ? h("details", { className: "toast-details" }, h("summary", { "data-testid": "toast-details-toggle" }, t("technicalDetails")),
      h("p", { "data-testid": "toast-technical-detail" }, detail)) : null,
    extra?.action ? h("button", { type: "button", className: "button secondary small toast-action", "data-testid": "toast-action",
      onclick: () => { dismissToast(element); extra.action!.run(); } }, extra.action.label) : null) : h("span", {}, message);
  const sign = extra?.icon ?? (kind === "error" ? "warning" : "check");
  const element: HTMLElement = h("div", { className: `toast ${kind}`, "data-testid": `toast-${kind}`, "data-message": identity, "data-icon": sign }, icon(sign, 16), content);
  if (kind === "error") element.append(h("button", { type: "button", className: "toast-close", "aria-label": t("dismiss"), title: t("dismiss"), "data-testid": "toast-dismiss",
    onclick: () => dismissToast(element) }, icon("close", 14)));
  region.append(element);
  if (kind === "info") linger(element, extra?.linger); else if (leaves) leaveUnread(element, reading);
}

const lingering = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
export function clearInfoToasts(message?: string) {
  for (const element of feedbackRegion?.querySelectorAll<HTMLElement>(".toast.info") ?? []) {
    if (message !== undefined && element.dataset.message !== message) continue;
    clearTimeout(lingering.get(element)); element.remove();
  }
}
function linger(element: HTMLElement, ms = 1_800) {
  clearTimeout(lingering.get(element));
  lingering.set(element, setTimeout(() => dismissToast(element), ms));
}
/** Decision 0305: it leaves by itself, but not while it's being read. */
function leaveUnread(element: HTMLElement, ms: number) {
  clearTimeout(lingering.get(element));
  lingering.set(element, setTimeout(() => {
    if (document.hidden || element.matches(":hover, :focus-within") || element.querySelector("details[open]")) leaveUnread(element, 2_000); else dismissToast(element);
  }, ms));
}
type ScopedReload = { region: HTMLElement; run(): void };
export const failed = (error: unknown, unverified?: string, reload?: ScopedReload) => {
  if (quietError(error, unverified)) return;
  report(error, unverified, reload);
};
function report(error: unknown, unverified?: string, reload?: ScopedReload) {
  const message = error instanceof Error ? error.message : String(error);
  if (unverified && document.documentElement.hasAttribute("data-muse") && (!(error instanceof APIError) || error.status === 408 || error.status >= 500)) toast(unverified, "error", hostText(message));
  else if (document.documentElement.hasAttribute("data-rich-pages")) {
    // Rich pages: a plain title and line, the original under Technical details, and the fix when there is one.
    const explained = explain(error), fix = explained.fix && explained.fix !== "retry" ? explained.fix : undefined;
    const action = fix ? { label: fixLabel(fix), run: fix === "reload" && reload ? reload.run : () => runFix(fix) } : undefined;
    toast(explained.title, "error", explained.detail || undefined, { body: explained.body, action, region: reload?.region });
  }
  else if (document.documentElement.hasAttribute("data-muse") && /^EACCES: permission denied(?:,|$)/.test(message)) toast(t("hostFileAccessDenied"), "error", message);
  else if (document.documentElement.hasAttribute("data-muse") && message === "Failed to fetch") toast(t("requestResultUnavailable"), "error");
  else if (document.documentElement.hasAttribute("data-muse") && message === "Files are limited to 32 MiB") toast(t("attachmentLimit"), "error");
  else toast(hostText(message), "error");
}

export type VoiceReview = { scope: { connection: string; device: string; epoch: number }; revision: string };

export async function voiceSample(voice: string, review: VoiceReview, signal: AbortSignal) {
  const epoch = review.scope.epoch, unavailable = () => new Error(t("voicePreviewFailed"));
  const current = () => epoch === contentEpoch && !copy?.offline() && !copy?.previewing() && !readOnlyNow && !hostAway();
  if (!current()) throw new HostAwayError();
  const response = await fetch("/api/media/voices/preview", {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    headers: { "x-openox-content-epoch": String(epoch), "content-type": "application/json" },
    body: JSON.stringify({ voice, review }),
  });
  if (response.status === 401) unauthorized();
  if (response.status !== 200 || response.headers.get("x-openox-voice") !== `${voice}:${review.revision}` ||
    response.headers.get("content-type")?.split(";")[0] !== "audio/wav") {
    await response.body?.cancel();
    throw unavailable();
  }
  const bytes = await bodyBytes(response, 32 * 1024 * 1024, t("voicePreviewFailed"));
  if (!current() || bytes.length < 44 || String.fromCharCode(...bytes.subarray(0, 4), ...bytes.subarray(8, 12)) !== "RIFFWAVE") throw unavailable();
  return new Blob([bytes], { type: "audio/wav" });
}

export async function feedPicture(post: string, slot: string, ref: string, signal: AbortSignal) {
  const epoch = contentEpoch, proof = `${ref}.${slot}`, limit = 8 * 1024 * 1024;
  if (epoch === undefined || copy?.offline() || copy?.previewing() || readOnlyNow) throw new HostAwayError();
  const response = await fetch(`/api/feed/items/${encodeURIComponent(post)}/pictures/${encodeURIComponent(slot)}`, {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
    headers: { "x-openox-content-epoch": String(epoch), "x-openox-feed-picture": proof },
  });
  if (response.status === 401) unauthorized();
  if (response.status !== 200 || response.headers.get("x-openox-feed-picture") !== proof ||
    !/^image\/(png|jpeg)$/.test(response.headers.get("content-type") ?? "") || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new APIError(response.status, t("feedPictureUnavailable"));
  }
  const picture = await response.blob();
  if (epoch !== contentEpoch || !picture.size || picture.size > limit) throw new Error(t("feedPictureUnavailable"));
  return picture;
}

export function downloadLink(url: string, name: string) {
  const link = h("a", { href: url, download: name, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
}

export async function download(path: string, fallback: string, init: RequestInit & { json?: unknown } = {}) {
  const { json, ...rest } = init;
  const response = await fetch(path, { ...rest, credentials: "same-origin",
    headers: { ...(contentEpoch === undefined ? {} : { "x-openox-content-epoch": String(contentEpoch) }),
      ...(json === undefined ? {} : { "content-type": "application/json" }), ...rest.headers },
    body: json === undefined ? rest.body : JSON.stringify(json) });
  if (response.status === 401) unauthorized();
  if (!response.ok) throw new APIError(response.status, ((await response.json().catch(() => ({}))) as { error?: string }).error ?? `${t("error")} (${response.status})`);
  const header = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(header)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/.exec(header)?.[1] ?? fallback;
  const blob = await response.blob();
  init.signal?.throwIfAborted();
  const url = URL.createObjectURL(blob);
  downloadLink(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function returnFocus(opener: Element | null) {
  if (!(opener instanceof HTMLElement)) return;
  if (opener.isConnected) {
    if (document.documentElement.hasAttribute("data-muse")) opener.focus({ preventScroll: true });
    return;
  }
  const control = opener.dataset.testid;
  if (!control) return;
  const target = `[data-testid="${CSS.escape(control)}"]`;
  const file = opener.closest(".file-row")?.querySelector("a")?.getAttribute("href");
  const scope = (["schedule", "skill", "message-actions", "connection-id", "machine", "provider"] as const).flatMap(key => {
    const value = opener.closest<HTMLElement>(`[data-${key}]`)?.getAttribute(`data-${key}`);
    return value == null ? [] : [`[data-${key}="${CSS.escape(value)}"]`];
  })[0] ?? (file ? `.file-row:has(a[href="${CSS.escape(file)}"])` : undefined);
  let replacement = document.querySelector<HTMLElement>(scope ? `${scope}${target}, ${scope} ${target}` : target);
  if (!replacement && scope && opener.closest("[data-machine], [data-provider]")) {
    replacement = document.querySelector<HTMLElement>(`${scope} button, ${scope} select`) ?? document.querySelector<HTMLElement>('[data-testid="machine-pair"]');
  }
  replacement?.focus({ preventScroll: true });
}

export function closeOnBackdrop(dialog: HTMLDialogElement, close: () => void) {
  const outside = (event: MouseEvent) => {
    const rect = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
  };
  let armed = false;
  dialog.addEventListener("pointerdown", event => { armed = outside(event); });
  dialog.addEventListener("click", event => { if (armed && outside(event)) close(); armed = false; });
}

/** Decision 0305: the iPhone app says that someone tapped beside the clock, which the page isn't told. The sheet on top takes it as a tap outside; with none open nothing is touched. */
addEventListener("openox-clock", () => {
  const at = { bubbles: true, clientX: innerWidth / 2, clientY: 1 }, top = document.elementFromPoint(at.clientX, at.clientY);
  if (top instanceof HTMLDialogElement) for (const type of ["pointerdown", "click"]) top.dispatchEvent(new PointerEvent(type, at));
});

export function deferRefreshWhileDialogOpen(refresh: () => void, signal?: AbortSignal) {
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (!dialog) return false;
  dialog.addEventListener("close", refresh, { once: true, signal });
  return true;
}

export function ask(options: { title: string; message?: string; /** More than a line of text (Combine's Undo lists what goes and what stays). */ body?: Node;
  input?: { value: string; label: string; type?: string }; confirm?: string; cancel?: string; destructive?: boolean;
  actions?: { label: string; value: string; destructive?: boolean; primary?: boolean }[]; /** With `actions`: no Cancel (Esc and outside still close it). */ noCancel?: boolean;
  testID?: string; opener?: HTMLElement }) {
  return new Promise<string | null>(resolve => {
    const field = options.input ? h("input", { className: "field", value: options.input.value, "aria-label": options.input.label, type: options.input.type ?? "text",
      autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "dialog-input" }) : undefined;
    const dialog = h("dialog", { className: "dialog", "data-testid": options.testID ?? "dialog", "data-kit": "dialog",
      ...(document.documentElement.hasAttribute("data-muse") || options.testID ? { "aria-label": options.title } : {}) });
    let settled = false;
    const opener = document.activeElement;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true; dialog.close(); placeToasts(); dialog.remove();
      if (options.opener?.isConnected) options.opener.focus({ preventScroll: true }); else returnFocus(opener);
      resolve(value);
    };
    const actions = options.actions?.map(action => h("button", { type: "button", className: `button ${action.destructive ? "danger" : action.primary ? "primary" : "secondary"} wide`,
      "data-testid": `dialog-action-${action.value}`, onclick: () => finish(action.value) }, action.label)) ?? [];
    const form = h("form", { method: "dialog", onsubmit: (event: Event) => { event.preventDefault(); finish(field ? field.value : "confirm"); } },
      h("h2", {}, options.title),
      options.message ? h("p", { className: "muted" }, options.message) : null,
      options.body ?? null,
      field ? h("label", { className: "stack" }, h("span", { className: "label" }, options.input!.label), field) : null,
      actions.length ? h("div", { className: "dialog-actions vertical" }, ...actions,
        options.noCancel ? null : h("button", { type: "button", className: "button secondary wide", "data-testid": "dialog-cancel", onclick: () => finish(null) }, t("cancel")))
        : h("div", { className: "dialog-actions" },
          h("button", { type: "button", className: "button secondary", "data-testid": "dialog-cancel", onclick: () => finish(null) }, options.cancel ?? t("cancel")),
          h("button", { type: "submit", className: `button ${options.destructive ? "danger" : "primary"}`, "data-testid": "dialog-confirm" }, options.confirm ?? t("save"))));
    dialog.append(form);
    dialog.addEventListener("openox-signed-out", () => finish(null));
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    closeOnBackdrop(dialog, () => finish(null));
    document.body.append(dialog);
    dialog.showModal();
    placeToasts();
    field?.focus();
    field?.select();
  });
}

export function sheet(options: { testID: string; className?: string; label?: string; onClose?(): void; canClose?(): boolean | Promise<boolean>;
  /** Decision 0061: a short sheet that doesn't scroll, dragged down from anywhere on it. */
  whole?: boolean;
  /** Decision 0062: the field to give the focus back to, when the sheet opens from another one that already lowered the keyboard (Model under "+"). */
  field?: HTMLElement | null }) {
  const dialog = h("dialog", { className: `dialog sheet${options.className ? ` ${options.className}` : ""}`, "data-testid": options.testID,
    ...(options.label ? { "aria-label": options.label } : {}), ...(options.whole ? { "data-kit-whole": "" } : {}) });
  // Decision 0061 (K7): the field being typed in, if any, gets the focus back when the sheet closes, so the keyboard comes back.
  const opener = (options.field !== undefined ? options.field : phoneKit() ? typingField() : null) ?? document.activeElement;
  let closed = false;
  // Decision 0061: on a phone in the app shell it slides away (S4), and closing gives the opener its focus back, the message box's keyboard included (K7).
  const retire = () => { if (closed) return; closed = true; retireSheet(dialog, () => dialog.remove(), placeToasts); };
  const close = () => { if (closed) return; retire(); returnFocus(opener); options.onClose?.(); };
  let asking = false;
  const attempt = async () => {
    if (closed || asking) return;
    asking = true;
    try { if (!options.canClose || await options.canClose()) close(); } finally { asking = false; }
  };
  dialog.addEventListener("openox-signed-out", close);
  dialog.addEventListener("cancel", event => { if (!event.cancelable) return; event.preventDefault(); void attempt(); });
  dialog.addEventListener("close", () => {
    if (closed) return;
    if (!options.canClose) { close(); return; }
    dialog.showModal();
    void attempt();
  });
  closeOnBackdrop(dialog, () => void attempt());
  kitSheet(dialog, () => void attempt());
  // K6: on a phone the keyboard goes down first, so the dialog doesn't hand the field its focus back by itself as it closes: a choice that opens a picker keeps
  // the keyboard down until the picker is done; closing without a choice gives the focus back (K7, above).
  if (phoneKit()) typingField()?.blur();
  document.body.append(dialog);
  dialog.showModal();
  placeToasts();
  return { dialog, close, retire, attempt, open: () => !closed };
}

/** Decision 0061 (S7, M4): a sheet of choices, on a phone a bottom sheet: an optional note, then groups of rows; the current choice is ticked and rows that can't be
 * chosen now are greyed out. A choice closes it and runs; one that goes on with typing gives the message box its focus back (K8). */
export function actionSheet(options: { testID: string; title: string; note?: string; groups: SheetGroup[]; field?: HTMLElement | null }) {
  const typing = options.field !== undefined ? options.field : typingField();
  const view = sheet({ testID: options.testID, className: "kit-action-sheet", label: options.title, ...options.field !== undefined ? { field: options.field } : {} });
  const choose = (row: SheetRow) => {
    if (row.disabled) return;
    haptic("selection");
    view.retire();
    row.run();
    if (row.keepsTyping) refocus(typing);
  };
  view.dialog.append(h("h2", { className: "kit-sheet-title", "data-kit-drag": "" }, options.title),
    ...options.note ? [h("p", { className: "kit-sheet-note", "data-testid": `${options.testID}-note` }, options.note)] : [],
    ...options.groups.map(group => h("div", { className: "kit-group", role: "group", ...(group.label ? { "aria-label": group.label } : {}) },
      group.label ? h("p", { className: "kit-group-label", "aria-hidden": "true" }, group.label) : null,
      ...group.rows.map(row => h("button", { type: "button", className: `kit-row${row.destructive ? " danger" : ""}`, disabled: !!row.disabled,
        "aria-pressed": row.checked === undefined ? null : String(row.checked), "data-testid": row.testID, onclick: () => choose(row) },
        row.icon ?? null, h("span", { className: "kit-row-label" }, row.label), row.detail ? h("span", { className: "kit-row-detail" }, row.detail) : null,
        row.checked ? icon("check", 18) : null)))));
  return view;
}

export interface FormField { name: string; label: string; kind?: "text" | "password" | "url" | "textarea" | "switch"; value?: string; checked?: boolean; maxLength?: number;
  placeholder?: string; help?: string; rows?: number; testID?: string;
  /** Decision 0070: a password field with Show and Hide. */
  reveal?: boolean }

/** Decision 0070: Show and Hide for a password field, so what was typed can be checked before it's sent; `reset()` hides it again. */
export function revealButton(input: HTMLInputElement, testID: string) {
  const show = (shown: boolean) => {
    input.type = shown ? "text" : "password";
    button.setAttribute("aria-pressed", String(shown));
    button.textContent = t(shown ? "passwordHide" : "passwordShow");
  };
  const button = h("button", { type: "button", className: "reveal-button", "data-testid": testID, "aria-pressed": "false", onclick: () => show(input.type === "password") },
    t("passwordShow")) as HTMLButtonElement;
  // Its taps don't take the focus (and the keyboard) from the field.
  button.addEventListener("pointerdown", event => event.preventDefault());
  return Object.assign(button, { reset: () => show(false) });
}

export function formDialog(options: { title: string; message?: string; content?: Node; fields?: FormField[]; confirm?: string | (() => string); destructive?: boolean;
  cancel?: boolean; /** The cancel button's word, when it isn't Cancel. */ cancelLabel?: string; testID?: string; protectDraft?: boolean; startAtTop?: boolean; restoreFocus?(): boolean;
  submit?(values: Record<string, string | boolean>): Promise<void> }) {
  return new Promise<boolean>(resolve => {
    const muse = document.documentElement.hasAttribute("data-muse"), guarded = options.protectDraft || muse;
    if (muse) clearInfoToasts();
    const dialog = h("dialog", { className: "dialog form-dialog", "data-testid": options.testID ?? "form-dialog", "data-kit": "dialog",
      ...(muse ? { "aria-label": options.title } : {}) });
    const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "dialog-error" });
    const inputs = new Map<string, HTMLInputElement | HTMLTextAreaElement>();
    const fields = (options.fields ?? []).map(field => {
      if (field.kind === "switch") {
        const input = h("input", { type: "checkbox", className: "switch", checked: !!field.checked, role: "switch", "data-testid": field.testID ?? `field-${field.name}` });
        inputs.set(field.name, input);
        return h("label", { className: "switch-row" }, h("span", { className: "switch-text" }, h("span", {}, field.label),
          field.help ? h("span", { className: "muted small" }, field.help) : null), input);
      }
      const common = { className: "field", placeholder: field.placeholder ?? "", "aria-label": field.label, autocapitalize: "off", spellcheck: "false", "data-testid": field.testID ?? `field-${field.name}`, ...(field.maxLength ? { maxLength: field.maxLength } : {}) };
      const input = field.kind === "textarea" ? h("textarea", { ...common, rows: field.rows ?? 6 })
        : h("input", { ...common, type: field.kind === "password" ? "password" : field.kind === "url" ? "url" : "text", autocomplete: "off", ...(field.kind === "url" ? { inputmode: "url" } : {}) });
      input.value = field.value ?? "";
      inputs.set(field.name, input);
      const control = field.reveal && input instanceof HTMLInputElement ? h("span", { className: "reveal-field" }, input, revealButton(input, `${field.testID ?? `field-${field.name}`}-reveal`)) : input;
      return h("label", { className: "stack" }, h("span", { className: "label" }, field.label), control, field.help ? h("span", { className: "muted small" }, field.help) : null);
    });
    type DraftControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const controls: DraftControl[] = [...inputs.values(), ...(guarded && options.content instanceof Element
      ? options.content.querySelectorAll<DraftControl>("input,textarea,select") : [])];
    const valueOf = (input: DraftControl) => input instanceof HTMLInputElement && input.type === "checkbox" ? input.checked : input.value;
    const read = () => Object.fromEntries([...inputs].map(([name, input]) => [name, valueOf(input)]));
    const baseline = new Map(controls.map(input => [input, valueOf(input)]));
    const disabled = new Map<DraftControl, boolean>();
    const dirty = () => controls.some(input => valueOf(input) !== baseline.get(input));
    let settled = false, pending = false, asking = false;
    const beforeUnload = (event: BeforeUnloadEvent) => { if (pending || dirty()) { event.preventDefault(); event.returnValue = ""; } };
    if (options.protectDraft) window.addEventListener("beforeunload", beforeUnload);
    const opener = document.activeElement;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true; window.removeEventListener("beforeunload", beforeUnload);
      dialog.close(); placeToasts(); dialog.remove();
      if (!options.restoreFocus || options.restoreFocus()) returnFocus(opener);
      resolve(value);
    };
    const attempt = async () => {
      if (settled || asking || guarded && pending) return;
      asking = true;
      try {
        if (!options.protectDraft || !dirty() || await ask({ title: t("discardChanges"), message: t("formCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") finish(false);
      } finally { asking = false; }
    };
    const confirmText = () => typeof options.confirm === "function" ? options.confirm() : options.confirm ?? t("save");
    const confirm = h("button", { type: "submit", className: `button ${options.destructive ? "danger" : "primary"}`, "data-testid": "dialog-confirm" }, confirmText());
    const cancel = options.cancel === false ? null : h("button", { type: "button", className: "button secondary", "data-testid": "dialog-cancel", onclick: () => void attempt() },
      options.cancelLabel ?? t("cancel"));
    const progress = muse ? h("p", { className: "dialog-progress", role: "status", hidden: true, "data-testid": "dialog-progress" }, loader(16), t("dialogSubmitting")) : null;
    const saving = (value: boolean) => {
      pending = value; confirm.disabled = value;
      confirm.textContent = confirmText();
      if (muse) {
        dialog.setAttribute("aria-busy", String(value));
        if (progress) progress.hidden = !value;
      }
      if (guarded) {
        for (const input of controls) {
          if (value) disabled.set(input, input.disabled);
          input.disabled = value || disabled.get(input) === true;
        }
        if (!value) disabled.clear();
        if (cancel) cancel.disabled = value;
      }
      if (muse && value) dialog.scrollTop = dialog.scrollHeight;
    };
    const form = h("form", { method: "dialog", onsubmit: async (event: Event) => {
      event.preventDefault();
      if (guarded && pending) return;
      if (!options.submit) { finish(true); return; }
      const values = read();
      saving(true);
      error.hidden = true;
      try { await options.submit(values); finish(true); }
      catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        error.textContent = muse && message === "Failed to fetch" ? t("requestResultUnavailable") : hostText(message); error.hidden = false; saving(false);
        if (options.protectDraft || muse) dialog.scrollTop = dialog.scrollHeight;
      }
    } }, h("h2", {}, options.title), options.message ? h("p", { className: "muted" }, options.message) : null, options.content ?? null, ...fields, error, progress,
      h("div", { className: "dialog-actions" }, cancel, confirm));
    dialog.append(form);
    dialog.addEventListener("openox-signed-out", () => finish(false));
    dialog.addEventListener("cancel", event => { event.preventDefault(); void attempt(); });
    closeOnBackdrop(dialog, () => void attempt());
    document.body.append(dialog);
    dialog.showModal();
    placeToasts();
    const first = controls.find(input => !input.disabled && !(input instanceof HTMLInputElement && input.type === "checkbox"));
    // A long dialog otherwise opens scrolled to the focused button, below its title. WebKit can scroll to focus after layout, so check again next frame.
    (first ?? (muse && options.destructive ? cancel ?? confirm : confirm)).focus(options.startAtTop ? { preventScroll: true } : undefined);
    if (options.startAtTop) { dialog.scrollTop = 0; requestAnimationFrame(() => { dialog.scrollTop = 0; }); }
  });
}

export interface MenuItem { label: string; hint?: string; icon?: IconName; shortcut?: string; separatorBefore?: boolean; destructive?: boolean; testID?: string; checked?: boolean; run(): void }
let closeOpenMenu = () => {};
export function closeMenu() { closeOpenMenu(); }

export function menu(anchor: HTMLElement, items: MenuItem[], options: { className?: string; focus?: boolean; aboveCenter?: boolean; above?: HTMLElement | null } = {}) {
  closeOpenMenu();
  const focus = options.focus ?? true;
  const muse = document.documentElement.hasAttribute("data-muse");
  // Decision 0061 (M2, K6–K8): on a phone a menu is never under the keyboard. The keyboard goes down as it opens, and comes back when it closes without a choice, or
  // after a choice that opened nothing else.
  const typing = phoneKit() ? typingField() : null;
  typing?.blur();
  const element = h("div", { className: `menu${options.className ? ` ${options.className}` : ""}`, role: "menu", "data-testid": "menu", "data-kit": "menu" }, ...items.flatMap(item => [
    item.separatorBefore ? h("hr", { role: "separator" }) : null,
    h("button", { type: "button", role: item.checked === undefined ? "menuitem" : "menuitemcheckbox", "aria-checked": item.checked === undefined ? null : String(item.checked),
    className: `menu-item${item.destructive ? " danger" : ""}${item.checked === undefined ? "" : " checkable"}`, "data-testid": item.testID ?? null,
    onclick: () => {
      const hash = location.hash;
      close(); if (muse && focus && !typing) returnFocus(anchor); item.run();
      const active = document.activeElement;
      if (typing && location.hash === hash && !document.querySelector("dialog[open]") && (!active || active === document.body || active === anchor)) refocus(typing);
    } }, item.icon ? icon(item.icon, 18) : null,
    h("span", {}, item.label, item.hint ? h("small", {}, item.hint) : null), item.shortcut ? h("kbd", {}, item.shortcut) : null, item.checked ? icon("check", 16) : null)]));
  if (!focus) element.addEventListener("mousedown", event => event.preventDefault());
  // M3: on a phone a tap outside only closes the menu (it isn't passed on), and the keyboard comes back if it was up.
  const outside = (event: PointerEvent) => {
    if (element.contains(event.target as Node) || anchor.contains(event.target as Node)) return;
    if (typing || phoneKit()) {
      event.preventDefault(); event.stopPropagation();
      // Only this tap's click: a drag has none, so the next touch (or a second) ends the swallow and its own click goes through.
      document.addEventListener("click", swallow, { capture: true, once: true });
      const done = () => { document.removeEventListener("click", swallow, true); document.removeEventListener("pointerdown", done, true); };
      setTimeout(() => document.addEventListener("pointerdown", done, { capture: true, once: true }), 0);
      setTimeout(done, 1_000);
    }
    close();
    if (typing) refocus(typing);
  };
  const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const keys = (event: KeyboardEvent) => {
    const inside = element.contains(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close();
      if (typing) refocus(typing); else if (focus || inside) { if (muse) returnFocus(anchor); else anchor.focus(); }
      return;
    }
    if (muse && event.key === "Tab") { close(); if (inside) returnFocus(anchor); return; }
    if (polished() && (focus || inside)) { moveMenuFocus(event, element); return; }
    if (muse && inside && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      const buttons = [...element.querySelectorAll("button")];
      (event.key === "Home" ? buttons[0] : buttons.at(-1))?.focus();
      return;
    }
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || (!focus && !inside)) return;
    event.preventDefault();
    const buttons = [...element.querySelectorAll("button")], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
  };
  function close() {
    // The field being typed in gets the focus back instead (K7, K8).
    const restore = muse && !typing && element.contains(document.activeElement);
    element.remove();
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", keys, true);
    window.removeEventListener("resize", resized);
    closeOpenMenu = () => {};
    if (restore) returnFocus(anchor);
  }
  (anchor.closest("dialog[open]") ?? document.body).append(element);
  const place = () => {
    const feedback = muse ? document.querySelector<HTMLElement>(".toasts:not(:empty, .notes-above)") : null;
    // M2: within the visible area (a phone's keyboard may still be going down).
    const visible = phoneKit() && window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : innerHeight;
    const rect = anchor.getBoundingClientRect();
    const top = options.above?.getBoundingClientRect().top ?? rect.top;
    const above = options.aboveCenter && top >= 80;
    const bottom = Math.min(visible, feedback?.getBoundingClientRect().top ?? visible, above ? top : visible) - 8;
    if (muse) element.style.maxHeight = above ? `max(60px, ${bottom - 8}px - var(--safe-top))` : `${Math.max(0, bottom - 8)}px`;
    const width = element.offsetWidth, height = element.offsetHeight;
    const below = rect.bottom + 6 + height <= bottom;
    const left = options.aboveCenter ? rect.left + (rect.width - width) / 2 : rect.right - width;
    element.style.left = `${Math.round(Math.min(Math.max(8, left), innerWidth - width - 8))}px`;
    element.style.top = `${Math.round(below ? rect.bottom + 6 : Math.max(8, muse ? Math.min(rect.top - 6, bottom) - height : rect.top - height - 6))}px`;
    element.dataset.side = below ? "bottom" : "top";
  };
  place();
  // The message box goes down with the keyboard, and a menu above it with the box.
  if (typing && options.above) {
    const until = performance.now() + 900;
    const follow = () => { if (!element.isConnected || !anchor.isConnected) return; place(); if (performance.now() < until) requestAnimationFrame(follow); };
    requestAnimationFrame(follow);
  }
  anchor.setAttribute("aria-expanded", "true");
  if (muse) anchor.setAttribute("aria-haspopup", "menu");
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", keys, true);
  // A turn or a new window size closes it; on a phone the keyboard going down (a height change) doesn't.
  const startWidth = innerWidth;
  const resized = () => { if (!phoneKit() || innerWidth !== startWidth) close(); };
  window.addEventListener("resize", resized);
  closeOpenMenu = close;
  if (focus) (element.querySelector("button") as HTMLButtonElement | null)?.focus({ preventScroll: true });
  return close;
}

export function relativeTime(milliseconds: number | null) {
  if (!milliseconds) return "";
  const date = new Date(milliseconds);
  const now = new Date();
  if (now.getTime() - milliseconds < 60_000) return t("justNow");
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(region(), { hour: "numeric", minute: "2-digit" });
  if (now.getTime() - milliseconds < 6 * 86_400_000) return date.toLocaleDateString(region(), { weekday: "short" });
  return date.toLocaleDateString(region(), { month: "short", day: "numeric", ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Decision 0042: a browser signed in as the Host machine's own entry can ask the Host to open its console. */
export const hostConsole = { available: false };
/** Decision 0058: a page that doesn't send a secret in the clear: HTTPS, or OpenOx on this computer itself (an SSH tunnel to it counts too). */
export const privateConnection = () => location.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export async function openHostConsole() {
  try { await api("/api/local-console", { method: "POST" }); toast(t("hostConsoleOpening")); }
  catch (error) { toast(hostText(error instanceof Error ? error.message : String(error)), "error"); }
}

// Decision 0055: fullControl is in apps from build 6; older apps ignore full-screen control.
// Decision 0056: haptic and edgeToEdge are in apps from build 7.
/** A file the iPhone app's picker copied into its own storage, to upload from disk. */
export type NativeFile = { id: string; name: string; size: number; type: string };
export type NativeSpeech = (request: { action: "status"; language: string; mode?: "mixed" } | { action: "start"; language: string; id: string; mode?: "mixed" }
  | { action: "audio"; id: string; audio: string } | { action: "finish" | "cancel"; id: string }
  | { action: "languages" } | { action: "choose"; language: string } | { action: "listen"; id: string } | { action: "settings"; pane: "microphone" | "speech" }) => Promise<string>;
export type NativeShell = { platform: "ios" | "macos"; version: string; showHosts(): void; fullControl?(on: boolean): void;
  previewWorkspace?(): void;
  /** Decision 0313: this page stands inside the Mac app's own window for something that window doesn't draw itself. What it does draw goes back to it (`open`), and so does
   * the person once what the page was opened for has closed (`done`). */
  part?: { has(path: string): boolean; open(path: string): void; ready(): void; done(): void };
  workspaceLanguage?: boolean;
  outboxChanged?(): void;
  nativeMain?: boolean;
  hostSwitch?: boolean;
  signOutReady?(): Promise<boolean>;
  savedChat?: boolean;
  speech?: NativeSpeech;
  /** Decision 0301 (iPhone build 35, Mac build 69): the app recognizes every language of Apple's, follows the keyboard, asks for the permission itself and opens the system's settings. Its
   * answers to "languages", "listen", "audio" and "finish" are JSON. */
  speechAll?: boolean;
  haptic?(kind: "selection" | "light" | "medium" | "success" | "warning" | "error"): void; edgeToEdge?(on: boolean): void;
  /** Decision 0063 (the Mac app): whether the app itself may zoom (a trackpad pinch, smart zoom, View › Zoom). */
  appZoom?(on: boolean): void;
  workspaceTheme?(theme: "light" | "dark" | "system"): void;
  desktopLayout?(on: boolean): void;
  /** Round 5 (build 9): the system's pickers (null: not on this device), then an upload from disk to the Host, or the file let go. */
  pick?(kind: "camera" | "photos" | "videos" | "files"): Promise<NativeFile[] | null>;
  upload?(id: string, path: string, headers: Record<string, string>): Promise<{ status: number; body?: string; error?: string }>;
  uploadKept?: NativeShell["upload"];
  discard?(id: string): Promise<unknown>;
  /** Decision 0064 (build 11): why the app can't reach the Host it shows, as its own check finds it. */
  probe?(): Promise<{ kind: ProbeKind } | null>;
  /** Decision 0081 (build 12): the app checks the Host now and opens the live workspace if it answers; and whether this Host has a copy on the device. */
  retry?(): void; offlineCopy?(exists: boolean): void;
  /** Decision 0105 (1c; iPhone build 22, Mac build 26): the app opened its saved page at once (`opening`). The page tells it whether its Host has fast
   * opening on, that it can't open from its copy (the app opens the Host as before), and asks for the live page in its place (a newer Host build: a reload
   * would open the saved page again). */
  opening?: boolean; fastOpen?(on: boolean, build: string): void; openingFailed?(): void; openLive?(build?: string): void;
  /** Decision 0294 (iPhone build 31, Mac build 65): the app fetches the Host's page while this one stays in use: the build of the page on the device then, "" when the
   * Host has none for a device to keep, or null when it can't be had now. `openLive(this page's build)` opens the one on the device in this page's place. */
  update?(): Promise<string | null>;
  /** Decision 0105 (2b-3b, iPhone build 23): whether the page fills its copy now (Wi-Fi or a wired connection, or charging; not in Low Data Mode), and why. */
  network?(): Promise<{ fill: boolean; network: string; expensive: boolean; constrained: boolean; charging: boolean; lowPower: boolean } | null>;
  /** Decision 0081 (build 12): a pick kept for a waiting message across restarts (true, or why not), and what's kept. */
  keep?(id: string): Promise<true | string>; kept?(): Promise<(NativeFile & { at?: number })[]>;
  /** Decision 0082: on This iPhone, Add a Host (scan), the "Set up a computer" guide, the model sheet, and Delete everything (after the page's confirm). */
  connectComputer?(): void; setUpComputer?(): void; chooseModel?(): void; deleteEverything?(): void;
  /** Decision 0083 (part 2): on This iPhone, the computers it's paired with, and joining one of them (the app shows the choice). Decision 0105 (step 4,
   * 4a-2; iPhone build 24 with OX_COMBINE_DIFFERENCE): `last`, when This iPhone last combined into it (ms), if it has. */
  combineTargets?(): Promise<{ id: string; name: string; last?: number | null }[]>; combine?(id: string): Promise<boolean>;
  /** Decision 0083 (part 3a): in the iPhone app with This iPhone, on a computer's page, Leave it (the app asks first, with Also remove). */
  leave?(): void;
  /** Decision 0085 (iPhone build 21, OX_PHONE_FALLBACK): the away chat. A computer's page reports its connection and gets what the app does with it; the
   * away chat's own page has Wait and Back. */
  away?: NativeAway;
  /** Decision 0107 (2d-2; iPhone build 24, Mac build 27): the app's own viewer of a Space page kept here. */
  keptViewer?: NativeKeptViewer };
/** Decision 0107 (2d-2): what the app's viewer of a kept Space page is given with the page: its Space's name, the policy kept with it, whether the Host is back,
 * what it answers the page's calls with (the slots its page reads, as last read; the page's own source answers, by their arguments) and its words. */
export type KeptViewerOpening = { name: string; policy: string; back: boolean; safeSpace?: true; portable?: true; portableVersion?: 2 | 3; reads: { slot: string; value: unknown }[];
  sources: { arguments: Record<string, unknown>; value: unknown }[]; text: { done: string; showLive: string; line: string; back: string; needsHost: string; startupError: string; assetError?: string } };
/** Decision 0107 (2d-2): the page goes in parts (`index` 0 to `count` - 1), then `open`, answered as the viewer closes: "done", "live" (Show live), or "closed"
 * (the copy gone, or another page opened); refused, it rejects. `back` says the Host is back (the line then offers Show live) or away again; `close` closes it.
 * Decision 0107 (2d-3; iPhone build 25, Mac build 28): `line`, the line it shows now (how many of its Space's changes wait for the Host); and the viewer's
 * page's data reads and saves come to the page that opened it (`window.openoxKeptCall`). */
export type NativeKeptViewer = { portable?: true; portableVersion?: 2; portableVersions?: readonly number[]; discard?(id: string): Promise<unknown>;
  part(id: string, index: number, count: number, text: string, portableVersion?: 2 | 3): Promise<unknown>; open(id: string, opening: KeptViewerOpening): Promise<string>;
  back(on: boolean): Promise<unknown>; close(): Promise<unknown>; line?(id: string, text: string): Promise<unknown> };
/** Decision 0085: what a computer's page tells the app: its connection, whether the computer is a Mac, and the agent's name (for the away chat). */
export type AwayReport = { phase: string; cause: string | null; machine: "mac" | "computer"; agent: string };
/** Decision 0085: the app's answer: the computer's name, the switch, a model on this iPhone, whether messages go to the away chat now, Wait pressed during
 * this time away, the Connection card's offer answered, and an away chat waiting. */
export type AwayState = { computer: string; on: boolean; model: boolean; active: boolean; waiting: boolean; offered: boolean; chat: boolean };
export type NativeAway = { report(report: AwayReport): Promise<AwayState>; set(on: boolean): Promise<AwayState>;
  chat(text: string): Promise<{ ok: boolean; stopped?: boolean; error?: string }>; open(): Promise<AwayState>; wait(): Promise<AwayState>; resume(): Promise<AwayState>;
  dismissOffer(): Promise<AwayState>; chooseModel(): Promise<AwayState>; back(): Promise<AwayState> };
/** Decision 0046: the native OpenOx app's bridge; null in a browser. */
export const nativeShell = () => (window as Window & { openoxNative?: NativeShell }).openoxNative ?? null;
export function portableFormat(linked: boolean) {
  const client = nativeShell(), viewer = client?.keptViewer;
  if (client?.platform !== "ios" || viewer?.portable !== true || viewer.portableVersion !== undefined && viewer.portableVersion !== 2) return null;
  const version = linked && viewer.portableVersions?.includes(3) ? 3 as const : viewer.portableVersion;
  return { version, limit: (version === 3 ? 48 : version === 2 ? 16 : 4) * 1024 * 1024 };
}

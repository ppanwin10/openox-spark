import { explain, needsModelChange, readFailure, richDescribe, runFix } from "./explain";
import type { WorkspaceDiscoveryItem as DiscoveryItem, DiscoveryKind, GenerationView } from "@openox/agent/linux";
import { api, APIError, ask, clearInfoToasts, closeMenu, deferRefreshWhileDialogOpen, failed, feedPicture, formDialog, getContentEpoch, menu, readOnly, relativeTime, returnFocus, sheet, toast } from "./client";
import { copyPreview, offlineStart } from "./offline-copy";
import { isNetworkError } from "./connection";
import type { PageHost } from "./capabilities";
import type { ModelChoice } from "./settings";
import { h, icon, itemIcon, pagePreview } from "./dom";
import { fileURL } from "./file-viewer";
import { zoomable } from "./mermaid";
import { hostText, region, t, type StringKey } from "./i18n";
import { markdown } from "./markdown";
import { appShellOn } from "./overlay-kit";

type Prompt = { text: string; revision: number };
type Review = { scope: { device: string; connection: string; epoch: number }; model: ModelChoice | null; previous: string | null };
type Listing = { available: boolean; items: DiscoveryItem[]; prompt: Prompt | { revision: number }; total: number; nextCursor: string | null;
  generation: (GenerationView & { modelIssue?: string; modelChanged?: boolean }) | null; generationReview?: Review };
type Attempt = { key: string; body: { expectedRevision: number; replaceUnknown?: boolean; review?: Review };
  text?: string; recovery?: "check" | "failed" | "missing" };
export interface DiscoveryHost {
  feedPictures: boolean;
  modelConnections: boolean;
  discuss(item?: DiscoveryItem): void;
  openGeneration(id: number): void;
  draftChat?(text: string): void;
  generationModel(review: Review): string | undefined;
}
type RichItem = DiscoveryItem & { images?: string[]; pictureRef?: string | null; actionKind?: "do" | "discuss"; why?: string; category?: string; reaction?: string };
const reactions = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
/** Rich pages (decision 0041): Muse-style Feed posts and Ideas rows. */
const richPages = () => document.documentElement.hasAttribute("data-rich-pages");
const categoryKeys: Record<string, StringKey> = { "Shopping": "ideaCatShopping", "Productivity": "ideaCatProductivity", "Financial Management": "ideaCatFinance",
  "Health & Fitness": "ideaCatHealth", "Relationships": "ideaCatRelationships", "Travel": "ideaCatTravel", "Home": "ideaCatHome", "Learning": "ideaCatLearning", "Entertainment": "ideaCatEntertainment" };
const categoryLabel = (name: string) => categoryKeys[name] ? t(categoryKeys[name]) : name;
const ideaOrder = ["Shopping", "Productivity", "Financial Management", "Health & Fitness", "Relationships", "Travel", "Home", "Learning", "Entertainment"];
function imageViewer(label: string) {
  const stage = h("div", { className: "diagram-stage feed-image-stage", tabindex: "0", role: "group", "aria-label": label, "data-testid": "feed-image-stage" });
  const viewer = h("dialog", { className: "dialog feed-image-viewer feed-image-full", "aria-label": label, "data-testid": "feed-image-viewer" }, stage,
    h("button", { type: "button", className: "icon-button feed-image-close", "aria-label": t("close"), title: t("close"), "data-testid": "feed-image-close",
      onclick: () => viewer.close() }, icon("close")));
  viewer.addEventListener("close", () => viewer.remove());
  document.body.append(viewer);
  return { viewer, stage };
}
function viewImage(url: string, label: string) {
  // Decision 0062 (Z2): in the app shell the page doesn't zoom, so a photo opens full screen and zooms like a file (two fingers, or a double tap).
  if (document.documentElement.hasAttribute("data-app-shell")) {
    const image = h("img", { src: url, alt: label, referrerpolicy: "no-referrer", draggable: "false" });
    const { viewer, stage } = imageViewer(label);
    stage.append(image);
    image.addEventListener("load", () => zoomable(stage, image, image.naturalWidth || 1200, image.naturalHeight || 900), { once: true });
    viewer.showModal();
    return;
  }
  const dialog = h("dialog", { className: "dialog feed-image-viewer", "aria-label": label, "data-testid": "feed-image-viewer", onclick: () => dialog.close() },
    h("img", { src: url, alt: label, referrerpolicy: "no-referrer" }));
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog); dialog.showModal();
}

function showPicture(opener: HTMLButtonElement, label: string, item: RichItem, slot: string, ref: string, lifetime: AbortSignal) {
  if (!opener.isConnected || lifetime.aborted) return;
  const { viewer, stage } = imageViewer(label), closed = new AbortController(), epoch = getContentEpoch();
  viewer.classList.add("checked-picture");
  const current = () => viewer.open && opener.isConnected && !lifetime.aborted && epoch === getContentEpoch();
  let address: string | undefined;
  const load = async () => {
    if (!current()) { viewer.close(); return; }
    stage.replaceChildren(h("span", { className: "spinner", role: "status", "aria-label": t("personalLoading") }));
    stage.focus({ preventScroll: true });
    try {
      const data = await feedPicture(item.id, slot, ref, AbortSignal.any([closed.signal, lifetime, AbortSignal.timeout(15_000)]));
      if (!current()) { viewer.close(); return; }
      address = URL.createObjectURL(data);
      const image = h("img", { src: address, alt: label, draggable: "false" });
      await image.decode();
      if (!current()) { viewer.close(); return; }
      stage.replaceChildren(image);
      zoomable(stage, image, image.naturalWidth, image.naturalHeight);
      const thumb = h("canvas", { width: 208, height: 208, "aria-hidden": "true" });
      const edge = Math.min(image.naturalWidth, image.naturalHeight), ctx = thumb.getContext("2d");
      if (ctx) {
        ctx.drawImage(image, (image.naturalWidth - edge) / 2, (image.naturalHeight - edge) / 2, edge, edge, 0, 0, 208, 208);
        if (slot === "file") opener.firstElementChild?.replaceWith(thumb);
        else opener.replaceChildren(thumb);
      }
    } catch (error) {
      if (address) { URL.revokeObjectURL(address); address = undefined; }
      if (!current()) { viewer.close(); return; }
      const retry = h("button", { type: "button", className: "button secondary", "data-testid": "feed-picture-retry", onclick: () => void load() }, t("museRetry"));
      const changed = error instanceof APIError && [403, 404, 409, 413, 415].includes(error.status);
      stage.replaceChildren(h("div", { className: "feed-picture-problem" }, h("p", { role: "alert" },
        t(changed ? "feedPictureUnavailable" : "feedPictureFailed")), changed ? null : retry));
      if (!changed) retry.focus({ preventScroll: true });
    }
  };
  viewer.addEventListener("close", () => {
    closed.abort();
    if (address) URL.revokeObjectURL(address);
    if (!lifetime.aborted && opener.isConnected) opener.focus({ preventScroll: true });
  }, { once: true });
  lifetime.addEventListener("abort", () => viewer.close(), { once: true, signal: closed.signal });
  viewer.showModal();
  void load();
}

function pictureButtons(item: RichItem, disabled: boolean, lifetime: AbortSignal) {
  if (item.hidden || item.provenance !== "modelProvided") return null;
  const ref = item.pictureRef;
  const missing = () => h("p", { className: "muted small", "data-testid": "feed-picture-missing" }, t("feedPictureUnavailable"));
  if (!ref || !/^[a-f0-9]{64}$/.test(ref)) return item.imagePath || item.imageMissing || item.images?.length ? missing() : null;
  const button = (slot: string, title: string, source: string) => {
    const label = `${t("feedViewImage")}: ${title} · ${source} · ${item.name}`;
    const control: HTMLButtonElement = h("button", { type: "button", className: slot === "file" ? "feed-picture feed-picture-file" : "feed-picture", title: label, "aria-label": label,
      disabled, "data-testid": `feed-picture-${item.id}-${slot}`, onclick: () => showPicture(control, label, item, slot, ref, lifetime) },
      icon("image", 21), h("span", {}, slot === "file" ? source : title), h("small", {}, slot === "file" ? title : source));
    return control;
  };
  const buttons: HTMLButtonElement[] = [];
  for (const [index, url] of (item.images ?? []).slice(0, 3).entries()) {
    const target = URL.parse(url);
    if (target && /^https?:$/.test(target.protocol) && !target.username && !target.password) {
      buttons.push(button(String(index), t("feedImageNumber", { number: index + 1 }), target.hostname));
    }
  }
  const file = item.imagePath && !item.imageMissing ? button("file", t("feedSavedImage"), item.imagePath.split("/").pop()!) : null;
  return h("div", { className: "feed-pictures" }, buttons.length ? h("div", { className: "feed-post-images" }, ...buttons) : null,
    file, item.imageMissing || !file && !buttons.length ? missing() : null);
}
let generation = 0, timer: ReturnType<typeof setTimeout> | undefined;
let active: { kind: DiscoveryKind; context: PageHost; lifetime: AbortController; refresh(): void; busy(): boolean } | undefined;
const hidden = new Set<DiscoveryKind>();
const attempts = new Map<DiscoveryKind, Attempt>();
export const pendingFeedGeneration = () => !!attempts.get("feed")?.body.review;
export function forgetFeedGeneration() { attempts.delete("feed"); }
const legacyDescribe = (error: unknown) => error instanceof TypeError && error.message === "Failed to fetch" ? t("requestResultUnavailable") : hostText(error instanceof Error ? error.message : String(error));
const describe = (error: unknown) => richDescribe(error, legacyDescribe);
export function closeDiscoveryView() {
  if (document.querySelector(".discovery-actions-menu")) closeMenu();
  generation++; clearTimeout(timer); active?.lifetime.abort(); active = undefined;
}
export function refreshDiscovery() {
  const view = active; clearTimeout(timer);
  if (view?.context.main.isConnected && !view.busy()) timer = setTimeout(() => {
    if (active !== view || !view.context.main.isConnected || view.busy()) return;
    if (!deferRefreshWhileDialogOpen(refreshDiscovery, view.lifetime.signal)) view.refresh();
  }, 100);
}

function validPrompt(value: Listing["prompt"] | undefined): value is Prompt {
  return !!value && typeof value === "object" && "text" in value && typeof value.text === "string" && !!value.text.trim()
    && Number.isSafeInteger(value.revision) && value.revision >= 1;
}

async function editPrompt(prompt: Prompt, saved: (prompt: Prompt) => void) {
  const checked = richPages(), owner = active, route = location.hash, epoch = getContentEpoch();
  let source = prompt, saving = false;
  const field = h("textarea", { className: "field", rows: 7, maxlength: 2_000, required: true, "aria-label": t("feedPrompt"), "data-testid": "feed-prompt-input" });
  field.value = source.text;
  let baseline = field.value;
  let mode: "edit" | "check" | "reload" = "edit";
  const dirty = () => field.value !== baseline;
  const valid = () => dirty() && !!field.value.trim() && field.value.length <= field.maxLength;
  const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty() || saving) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", beforeUnload);
  const title = t(checked ? "feedInstructions" : "feedEditPrompt");
  const view = sheet({ testID: "feed-prompt-editor", className: "todo-editor-sheet feed-prompt-editor", label: title,
    onClose: () => { window.removeEventListener("beforeunload", beforeUnload); refreshDiscovery(); },
    canClose: async () => !saving && (!dirty() || await ask({ title: t("discardChanges"), message: t("formCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const progressLabel = h("span");
  const progress = h("p", { className: "dialog-progress muse-editor-progress", role: "status", hidden: true, "data-testid": "feed-prompt-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const error = h("p", { className: "form-error", hidden: true, role: "alert", "data-testid": "feed-prompt-error" });
  const save = h("button", { type: "submit", className: "button primary", "data-testid": "feed-prompt-save" }, t("save"));
  const here = () => view.open() && view.dialog.isConnected && active === owner && location.hash === route && getContentEpoch() === epoch;
  const verified = (value: Prompt) => validPrompt(value) && value.revision === source.revision + 1 && value.text === field.value;
  const finish = (value: Prompt) => {
    saved(value);
    baseline = field.value; view.close(); toast(t("saved"));
  };
  const problem = (message: string, next = mode) => {
    mode = next;
    error.textContent = message; error.hidden = false;
  };
  const refresh = () => {
    if (!checked) return;
    field.readOnly = mode !== "edit";
    check.hidden = mode !== "check";
    reload.hidden = mode !== "reload";
    save.hidden = mode !== "edit";
    save.disabled = saving || mode !== "edit" || !valid();
  };
  const lock = (value: boolean, loading = false) => {
    saving = value; view.dialog.setAttribute("aria-busy", String(value)); progress.hidden = !value; progressLabel.textContent = t(loading ? "personalLoading" : "personalSaving");
    view.dialog.querySelectorAll<HTMLButtonElement | HTMLTextAreaElement>("button,textarea").forEach(control => { control.disabled = value; });
    refresh();
    if (checked && !value && here()) {
      if (!error.hidden) error.scrollIntoView({ block: "nearest" });
      if (mode === "check") check.focus();
      else if (mode === "reload") reload.focus();
      else field.focus();
    }
  };
  async function latest(): Promise<Prompt> {
    if (!here() || offlineStart() || copyPreview()) throw new Error(t("feedCheckFailed"));
    const result = await api<Listing>("/api/feed?limit=1&includeHidden=false", { live: true, cache: "no-store", signal: AbortSignal.timeout(12_000) });
    const current = result?.prompt;
    if (!here() || result?.available !== true || !validPrompt(current) || current.revision < source.revision) throw new Error(t("feedCheckFailed"));
    return current;
  }
  const check = h("button", { type: "button", className: "button primary", hidden: true, "data-testid": "feed-prompt-check", onclick: async () => {
    if (saving || mode !== "check") return;
    lock(true, true);
    try {
      const current = await latest();
      if (verified(current)) finish(current);
      else if (current.revision === source.revision && current.text === source.text) problem(t("feedPromptUnchanged"), "edit");
      else problem(t("feedPromptConflict"), "reload");
    } catch { problem(t("feedCheckFailed")); }
    finally { lock(false); }
  } }, t("ppVerify"));
  const reload = h("button", { type: "button", className: checked ? "button primary" : "button secondary", hidden: true, "data-testid": "feed-prompt-reload", onclick: async () => {
    if (saving || dirty() && await ask({ title: t("feedReloadTitle"), message: t("feedReloadPrompt"), confirm: t("todoReload") }) !== "confirm") return;
    lock(true, true);
    try {
      const current = checked ? await latest() : (await api<Listing>("/api/feed")).prompt;
      if (!("text" in current) || typeof current.text !== "string") throw new Error(t("personalDataInvalid"));
      source = { text: current.text, revision: current.revision };
      saved(source);
      field.value = source.text; baseline = field.value; mode = "edit"; error.hidden = true; reload.hidden = true;
    } catch (failure) { problem(checked ? t("feedCheckFailed") : describe(failure)); }
    finally { lock(false); }
  } }, t("todoReload"));
  const guidance = h("p", { className: "muted small" }, t(checked ? "feedInstructionsScope" : "feedPromptScope"));
  const form = h("form", { className: "todo-editor-form", onsubmit: async (event: Event) => {
    event.preventDefault(); if (saving || checked && (mode !== "edit" || !valid())) return;
    if (checked && !here()) { problem(t("feedCheckFailed")); return; }
    const text = field.value; clearInfoToasts(); lock(true); error.hidden = true; reload.hidden = true;
    try {
      const result = await api<Prompt>("/api/feed/prompt", { method: "PATCH", json: { expectedRevision: source.revision, text } });
      if (checked && (!here() || !verified(result))) problem(t("feedPromptUnknown"), "check");
      else finish(result);
    } catch (failure) {
      if (checked && failure instanceof APIError && failure.status === 409) problem(t("feedPromptConflict"), "reload");
      else if (checked && (isNetworkError(failure) || failure instanceof APIError && (failure.status === 408 || failure.status >= 500))) {
        problem(t("feedPromptUnknown"), "check");
      } else {
        problem(failure instanceof TypeError ? t("feedPromptUnknown") : describe(failure));
        reload.hidden = !(failure instanceof TypeError || failure instanceof APIError && (failure.status === 409 || failure.status >= 500));
      }
    } finally { lock(false); }
  } }, h("div", { className: "sheet-body" }, checked ? [guidance, error, field] : [field, guidance]), progress, checked ? null : [error, reload],
    h("div", { className: "personal-form-actions" }, h("button", { type: "button", className: "button secondary", "data-testid": "feed-prompt-cancel",
      onclick: () => void view.attempt() }, t("cancel")), checked ? [check, reload] : null, save));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, title),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "feed-prompt-close", onclick: () => void view.attempt() }, icon("close"))), form);
  if (checked) {
    field.addEventListener("input", () => {
      error.hidden = true;
      if (dirty() && !valid()) problem(t("feedPromptRequired"));
      refresh();
    });
    refresh();
  }
  field.focus();
}

const statusNames: Record<GenerationView["status"], StringKey> = { preparing: "discoveryPreparing", running: "discoveryRunning", completed: "discoveryCompleted",
  noUpdate: "discoveryNoUpdate", incomplete: "discoveryIncomplete", failed: "discoveryFailed", cancelled: "discoveryCancelled",
  unknown: "discoveryUnknown", unavailable: "discoveryGenerationUnavailable" };
function validRun(run: GenerationView, attempt?: Attempt, kind: DiscoveryKind = "feed") {
  return run?.kind === kind && typeof run.id === "string" && /^[0-9a-f-]{36}$/.test(run.id) && Object.hasOwn(statusNames, run.status) &&
    (run.awaitingDecision === undefined || run.awaitingDecision === true && run.status === "running") &&
    (run.conversationId === null ? ["preparing", "failed", "unknown", "unavailable"].includes(run.status)
      : Number.isSafeInteger(run.conversationId) && run.conversationId >= 0) &&
    (run.status !== "completed" || !!run.publishedAt && Number.isSafeInteger(run.publicationCount) && (run.publicationCount ?? 0) > 0) &&
    (run.status !== "noUpdate" || !!run.publishedAt && run.publicationCount === 0) &&
    (!attempt || run.id === attempt.key && run.promptRevision === attempt.body.expectedRevision && run.prompt === attempt.text);
}
export function renderDiscovery(context: PageHost, kind: DiscoveryKind, id: string | null, host: DiscoveryHost) {
  closeDiscoveryView();
  const version = generation, here = () => version === generation && context.main.isConnected;
  let state: Listing | undefined, saving = false, dispatching = false, loading = false, issue = false, stale = false, request = 0;
  const page = h("div", { className: "muse-discovery-page", "data-testid": `discovery-page-${kind}` });
  const content = h("div", { className: "muse-discovery-content" });
  const status = h("div", { className: "discovery-status", "aria-live": "polite" });
  const dispatchProgress = h("p", { className: "dialog-progress discovery-status", role: "status", hidden: true, "data-testid": "discovery-dispatch-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), h("span", {}, t("discoveryDispatchPending")));
  const targetStatus = h("div", { className: "discovery-status", role: "status" });
  const list = h("div", { className: "discovery-list" }), continuation = h("div", { className: "discovery-continuation" });
  const title = h("header", { className: "muse-goals-title discovery-heading" }, h("h1", { "data-testid": "discovery-title" }, t(kind === "feed" ? "museFeed" : "museIdeas")));
  const prefix = kind === "feed" ? "/api/feed" : "/api/ideas";
  const ideaPages = new WeakMap<DiscoveryItem, { path: string; epoch: number | undefined }>();
  const toolbar = h("div", { className: "discovery-toolbar" });
  content.append(title, toolbar, dispatchProgress, status, targetStatus, list, continuation);
  page.append(h("button", { type: "button", className: "icon-button discovery-context-icon", "aria-label": t("discoveryOpenSide"),
    "data-testid": "discovery-context-open", onclick: () => host.discuss() }, icon("sidebar", 20)), content);
  context.main.replaceChildren(page);
  const lifetime = new AbortController();
  active = { kind, context, lifetime, refresh: () => void load(), busy: () => saving || issue };
  const error = (failure: unknown) => {
    issue = true;
    const openMenu = document.querySelector(".discovery-actions-menu"), focusRetry = openMenu?.contains(document.activeElement);
    if (openMenu) closeMenu();
    const retry = h("button", { type: "button", className: "button secondary", "data-testid": "discovery-retry", onclick: () => void load() }, t("museRetry"));
    status.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "discovery-read-error" },
      stale ? `${t("consoleStale")} ${describe(failure)}` : state ? describe(failure) : readFailure(failure, describe)), retry);
    if (focusRetry) retry.focus({ preventScroll: true });
  };
  const readProblem = (failure: unknown) => {
    if (failure instanceof APIError && [401, 403, 404].includes(failure.status)) state = undefined;
    stale = !!state;
    // Decision 0064: in the app shell a lost connection stays one, so the page says it'll be there when the Host is back.
    error(!appShellOn() && failure instanceof Error && (failure.message === "Failed to fetch" || failure.message === "Load failed") ? new Error(t("museReadFailed")) : failure);
  };
  const openGeneration = async (original: GenerationView) => {
    if (original.conversationId === null || !here() || loading || saving || stale) return;
    if (!richPages()) { host.openGeneration(original.conversationId); return; }
    const route = location.hash, epoch = getContentEpoch(), current = ++request;
    const reviewing = () => here() && current === request && location.hash === route;
    const live = () => richPages() && !offlineStart() && !copyPreview() && !readOnly() && getContentEpoch() === epoch;
    loading = true;
    clearTimeout(timer);
    draw();
    try {
      if (!live() || !validRun(original, undefined, kind)) throw new Error(t("museReadFailed"));
      const result = await api<GenerationView>(`${prefix}/generations/${original.id}`, { live: true, cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (!reviewing()) return;
      if (!live() || state?.generation?.id !== original.id || !validRun(result, undefined, kind) ||
          result.id !== original.id || result.conversationId !== original.conversationId || result.awaitingDecision !== original.awaitingDecision ||
          result.promptRevision !== original.promptRevision || result.prompt !== original.prompt) throw new Error(t("errChangedBody"));
      host.openGeneration(original.conversationId);
    } catch (failure) {
      if (reviewing()) readProblem(failure);
    } finally {
      if (here() && current === request) { loading = false; draw(); }
    }
  };
  const openIdea = async (item: DiscoveryItem, destination: "main" | "discussion") => {
    if (!here() || saving || stale || loading) return;
    const source = ideaPages.get(item), route = location.hash, current = ++request;
    const reviewing = () => here() && current === request && location.hash === route;
    loading = true; draw();
    try {
      if (!source || source.epoch !== getContentEpoch() || !richPages() || offlineStart() || copyPreview()) throw new Error(t("museReadFailed"));
      const result = await api<Listing>(source.path, { live: true, cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (!reviewing()) return;
      if (result?.available === false) { state = undefined; throw new Error(t("pageUnavailable")); }
      const matches = result?.available === true && Array.isArray(result.items) ? result.items.filter(row => row.id === item.id) : [];
      const fresh = matches[0];
      if (!richPages() || source.epoch !== getContentEpoch() || offlineStart() || copyPreview() || !state?.items.includes(item) ||
          !fresh || matches.length !== 1 || fresh.kind !== "ideas" || fresh.hidden !== false || fresh.revision !== item.revision ||
          fresh.provenance !== item.provenance || fresh.name !== item.name || fresh.action !== item.action || fresh.body !== item.body) {
        throw new Error(t("errChangedBody"));
      }
      if (destination === "main") host.draftChat?.(t("ideaMoreLikeDraft", { title: fresh.name }));
      else host.discuss(fresh);
    } catch (failure) {
      if (reviewing()) readProblem(failure);
    } finally {
      if (here() && current === request) { loading = false; draw(); }
    }
  };
  const mutate = async (work: () => Promise<unknown>) => {
    if (saving || stale) return;
    const focused = document.activeElement;
    clearInfoToasts(); saving = true; draw();
    try { await work(); if (here()) await load(); }
    catch (failure) {
      const message = t("discoveryItemUnknown", { page: t(kind === "feed" ? "museFeed" : "museIdeas") });
      if (here()) error(!(failure instanceof APIError) || failure.status === 408 || failure.status >= 500 ? new Error(`${message}\n${describe(failure)}`) : failure);
      else failed(failure, message);
    }
    finally { saving = false; if (here()) { draw(); if (document.activeElement === document.body) returnFocus(focused); } }
  };
  const checkedAttempt = () => {
    const attempt = attempts.get(kind);
    return attempt?.body.review ? attempt : undefined;
  };
  const allowed = (review: Review) => richPages() && !offlineStart() && !copyPreview() && host.generationModel(review) !== undefined;
  const finishAttempt = (attempt: Attempt) => {
    saving = false; dispatching = false;
    if (here()) draw();
    else if (attempt.body.review && active?.kind === kind && !active.busy()) active.refresh();
  };
  const checkGeneration = async (attempt: Attempt) => {
    const review = attempt.body.review;
    if (!here() || !review || checkedAttempt() !== attempt || loading || saving) return;
    saving = true; draw();
    try {
      if (!allowed(review)) throw new Error(t("museReadFailed"));
      const run = await api<GenerationView>(`${prefix}/generations/${attempt.key}`, { live: true, cache: "no-store", signal: AbortSignal.timeout(12_000) });
      if (!allowed(review) || !validRun(run, attempt)) throw new Error(t("personalDataInvalid"));
      if (checkedAttempt() === attempt) attempts.delete(kind);
      if (here()) await load();
    } catch (failure) {
      if (checkedAttempt() === attempt) attempt.recovery = failure instanceof APIError && failure.status === 404 ? "missing" : "failed";
    } finally { finishAttempt(attempt); }
  };
  const generate = async (replaceUnknown = false, again = false, retry?: Attempt) => {
    if (kind !== "feed" || !state || saving || stale || loading || !here()) return;
    if (checkedAttempt() && (retry !== checkedAttempt() || retry?.recovery !== "missing")) return;
    const source = state, review = retry?.body.review ?? state.generationReview;
    if (review && (!review.model || !allowed(review) || state.generation?.status === "unavailable")) {
      readProblem(new Error(t("errChangedBody"))); draw(); return;
    }
    clearInfoToasts();
    const previous = attempts.get(kind), current = state.generation;
    const restart = !retry && (replaceUnknown || current?.status === "unknown" || !!previous && (previous.body.expectedRevision !== state.prompt.revision
      || !issue && !loading && !!current && !["preparing", "running"].includes(current.status)));
    // "Try again" on a failed update is itself the confirmation.
    if (restart && !again && await ask({ title: t("discoveryStartAgain"), message: t(review && current?.conversationId === null ? "feedRunAgain" : "discoveryAgainBody"),
      confirm: t("discoveryGenerate") }) !== "confirm") return;
    if (!here() || saving || stale || loading || state !== source || review && !allowed(review)) return;
    if (restart) attempts.delete(kind);
    const attempt: Attempt = attempts.get(kind) ?? { key: crypto.randomUUID(), text: "text" in state.prompt ? state.prompt.text : undefined,
      body: { expectedRevision: state.prompt.revision, ...(restart ? { replaceUnknown: true } : {}), review } };
    attempt.recovery = undefined;
    attempts.set(kind, attempt); saving = true; dispatching = true; draw();
    try {
      const result = await api<{ generation: GenerationView }>(`${prefix}/generate`, { method: "POST", headers: { "idempotency-key": attempt.key }, json: attempt.body });
      if (review && (!allowed(review) || !validRun(result.generation, attempt))) throw new Error(t("personalDataInvalid"));
      if (attempts.get(kind) === attempt) attempts.delete(kind);
      if (!here()) return;
      issue = false; status.replaceChildren(); state.generation = result.generation;
      if (result.generation.conversationId !== null && !richPages()) host.openGeneration(result.generation.conversationId);
      else if (here()) await load();
    } catch (failure) {
      if (review && attempts.get(kind) === attempt) {
        if (!(failure instanceof APIError) || failure.status === 408 || failure.status >= 500) {
          attempt.recovery = "check";
          if (!here() && active?.kind !== kind) failed(failure, t("discoveryDispatchAwayUnknown", { page: t("museFeed") }));
          return;
        }
        attempts.delete(kind);
        if (here()) { readProblem(failure); return; }
      }
      if (here()) error(failure instanceof TypeError ? new Error(t("discoveryDispatchUnknown")) : failure);
      else failed(failure, t("discoveryDispatchAwayUnknown", { page: t(kind === "feed" ? "museFeed" : "museIdeas") }));
    } finally { finishAttempt(attempt); }
  };
  const menuButton = h("button", { type: "button", className: "icon-button muse-goals-menu", "aria-label": t("moreOptions"), "data-testid": "discovery-menu",
    onclick: () => {
      const last = state?.generation;
      const running = state?.generation && ["preparing", "running"].includes(state.generation.status);
      menu(menuButton, [
      ...(state && !stale ? [{ label: t(hidden.has(kind) ? "discoveryHideDismissed" : "discoveryShowDismissed"), icon: "eye" as const, testID: "discovery-show-hidden",
        run: () => { if (hidden.has(kind)) hidden.delete(kind); else hidden.add(kind); void load(); } }] : []),
      ...(kind === "feed" && state && !state.generationReview && !stale && !saving && !loading && !running ? [{ label: t("discoveryGenerate"), icon: "spark" as const, testID: "discovery-generate-more", run: () => void generate() }] : []),
      ...(!stale && last && last.conversationId !== null ? [{
        label: t("discoveryOpenGeneration"), icon: "chat" as const, testID: "discovery-open-last",
        run: () => void openGeneration(last),
      }] : []),
      { label: t("pageReload"), icon: "reload", testID: "discovery-refresh", run: () => void load() },
    ], { className: "discovery-actions-menu" }); } }, icon("more"));
  title.append(menuButton);
  const draw = () => {
    if (document.querySelector(".feed-reactions, .discovery-row-menu")) closeMenu();
    page.setAttribute("aria-busy", String(saving || loading));
    const retry = status.querySelector<HTMLButtonElement>('[data-testid="discovery-retry"]');
    if (retry) { retry.disabled = loading; retry.textContent = t(loading ? "personalLoading" : "museRetry"); }
    if (!state) {
      for (const region of [toolbar, list, targetStatus, continuation]) region.replaceChildren();
      return;
    }
    const review = state.generationReview, pending = checkedAttempt();
    const locked = saving || stale || loading && kind === "ideas" && richPages();
    dispatchProgress.hidden = !dispatching && (!pending || !!pending.recovery);
    const focused = page.contains(document.activeElement) ? document.activeElement : null;
    const scroll = page.scrollTop, current = state.generation, running = current && ["preparing", "running"].includes(current.status);
    if (kind === "feed" && "text" in state.prompt) {
      const prompt = state.prompt;
      toolbar.replaceChildren(h("section", { className: "feed-prompt-card", "data-testid": "feed-prompt" }, h("h2", {}, t("feedYourPrompt")),
        h("p", { "data-testid": "feed-prompt-text" }, prompt.text),
        review ? h("small", { className: "feed-generation-model", "data-testid": "feed-generation-model" }, host.generationModel(review) ?? t("museReadFailed")) : null,
        h("div", { className: "feed-prompt-actions" },
          h("button", { type: "button", className: "button secondary", "data-testid": "feed-prompt-edit", disabled: locked || !!pending,
            onclick: () => void editPrompt(prompt, result => { if (state && here()) { request++; state.prompt = result; draw(); } }).catch(failed) }, icon("pencil", 16), t("edit")),
          review && !review.model && !pending && !running
          ? h("button", { type: "button", className: "button primary", "data-testid": "feed-choose-model", onclick: () => runFix("models") }, t("discoveryChooseModel"))
          : h("button", { type: "button", className: "button primary", "data-testid": "feed-generate", disabled: locked || loading || !!running || !!pending ||
              !!review && (!allowed(review) || current?.status === "unavailable"),
            onclick: () => void generate() }, ...(richPages() && running && !current?.awaitingDecision ? [h("span", { className: "spinner", "aria-hidden": "true" }), t("discoveryGenerating")] : [t("discoveryGenerate")])))));
    } else toolbar.replaceChildren(h("p", { className: "ideas-intro" }, t(richPages() ? "ideasIntroMuse" : "ideasIntro")));
    const hide = (item: DiscoveryItem) => mutate(() => api(`${prefix}/items/${item.id}`, { method: "PATCH", json: { expectedRevision: item.revision, hidden: !item.hidden } }));
    const richOptions = (item: RichItem, entries: Parameters<typeof menu>[1]) => {
      const options: HTMLButtonElement = h("button", { type: "button", className: "icon-button discovery-item-more", hidden: stale, disabled: locked, "aria-label": `${t("moreOptions")}: ${item.name}`,
        "data-testid": `discovery-item-menu-${item.id}`, onclick: (event: Event) => { event.stopPropagation(); menu(options, entries, { className: "discovery-actions-menu discovery-row-menu" }); } }, icon("more", 18));
      return options;
    };
    const pictures = (item: RichItem) => pictureButtons(item, locked || loading || offlineStart() || copyPreview() || !!readOnly(), lifetime.signal);
    const post = (item: RichItem) => {
      const body = h("div", { className: "markdown feed-post-body" }, markdown(item.body, target => /^https?:\/\//i.test(target) ? { href: target, file: false, image: false } : undefined, t("copyCode")));
      for (const link of body.querySelectorAll<HTMLAnchorElement>("a[href]")) { link.target = "_blank"; link.rel = "noopener noreferrer"; link.referrerPolicy = "no-referrer"; }
      const options = richOptions(item, [
        ...(!item.hidden && item.why ? [{ label: t("feedWhy"), icon: "spark" as const, testID: "feed-why", run: () => void formDialog({ title: t("feedWhyTitle"), message: item.why, confirm: t("ok"), cancel: false, testID: "feed-why-dialog" }) }] : []),
        { label: t(item.hidden ? "discoveryRestore" : "delete"), icon: item.hidden ? "reload" : "trash", testID: item.hidden ? "discovery-restore" : "feed-delete", run: async () => {
          if (!item.hidden && await ask({ title: t("feedDeleteTitle"), message: t("feedDeleteBody"), confirm: t("delete"), destructive: true, testID: "feed-delete-confirm" }) !== "confirm") return;
          void hide(item);
        } },
      ]);
      const react = (emoji: string | null) => void mutate(() => api(`${prefix}/items/${item.id}`, { method: "PATCH", json: { expectedRevision: item.revision, reaction: emoji } }));
      const reactButton: HTMLButtonElement = h("button", { type: "button", className: "icon-button", "aria-label": t("feedReact"), title: t("feedReact"), disabled: locked,
        "aria-haspopup": "menu", "aria-expanded": "false",
        onclick: () => menu(reactButton, reactions.map(emoji => ({ label: emoji, checked: item.reaction === emoji,
          run: () => react(item.reaction === emoji ? null : emoji) })),
          { className: "muse-reaction-picker feed-reactions discovery-actions-menu", aboveCenter: true }) }, icon("smile", 18));
      const tools = h("div", { className: "feed-post-tools", hidden: stale }, reactButton,
        h("button", { type: "button", className: "icon-button", "aria-label": t("feedReply"), title: t("feedReply"), onclick: () => host.discuss(item) }, icon("reply", 18)));
      // Touch screens have no hover: a tap on the post shows React and Reply.
      return h("article", { className: `feed-post${item.hidden ? " hidden-item" : ""}`, "data-testid": `feed-post-${item.id}`,
        onclick: (event: Event) => { if (matchMedia("(hover: none), (pointer: coarse)").matches && !(event.target as Element).closest("a, button")) (event.currentTarget as HTMLElement).classList.toggle("show-tools"); } },
        h("span", { className: "feed-post-icon", "aria-hidden": "true" }, item.icon),
        h("div", { className: "feed-post-main" },
          h("header", { className: "feed-post-heading" }, h("h2", {}, item.name), h("small", {}, relativeTime(Date.parse(item.createdAt ?? item.updatedAt))), options),
          body,
          host.feedPictures || item.pictureRef !== undefined ? pictures(item) : item.images?.length ? h("div", { className: "feed-post-images" }, ...item.images.map(url => h("button", { type: "button", className: "feed-post-image", "aria-label": t("feedViewImage"),
            onclick: () => viewImage(`/api/product-image?u=${encodeURIComponent(url)}`, item.name) }, h("img", { src: `/api/product-image?u=${encodeURIComponent(url)}`, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })))) : null,
          h("div", { className: "feed-post-actions", hidden: stale || item.hidden },
            h("button", { type: "button", className: `icon-button discovery-love${item.loved ? " loved" : ""}`, "aria-pressed": String(item.loved), "aria-label": t("discoveryLove"),
              "data-testid": `feed-love-${item.id}`, disabled: locked, onclick: () => void mutate(() => api(`${prefix}/items/${item.id}`, { method: "PATCH", json: { expectedRevision: item.revision, loved: !item.loved } })) }, icon("heart", 20)),
            item.reaction ? h("button", { type: "button", className: "feed-post-reaction", "aria-label": t("feedReactionRemove"), disabled: locked, onclick: () => react(null) }, item.reaction) : null,
            h("button", { type: "button", className: "feed-post-act", "data-testid": `feed-act-${item.id}`, disabled: stale, onclick: () => host.discuss(item) },
              icon(item.actionKind === "do" ? "spark" : "chat", 18), t(item.actionKind === "do" ? "feedLetsDo" : "discoveryDiscuss")), tools)));
    };
    const ideaRow = (item: RichItem) => {
      const options = richOptions(item, item.hidden ? [
        { label: t("discoveryRestore"), icon: "reload", testID: "discovery-restore", run: () => void hide(item) },
      ] : [
        { label: t("feedLetsDo"), icon: "spark", testID: "idea-do", run: () => void openIdea(item, "discussion") },
        { label: t("ideaMoreLike"), icon: "plus", testID: "idea-more", run: () => void openIdea(item, "main") },
        { label: t("ideaNotInterested"), icon: "close", testID: "idea-hide", run: () => void hide(item) },
      ]);
      return h("div", { className: `idea-row${item.hidden ? " hidden-item" : ""}`, "data-testid": `idea-row-${item.id}` },
        h("button", { type: "button", className: "idea-row-open", disabled: locked || item.hidden, onclick: () => void openIdea(item, "discussion") },
          h("span", { className: "idea-row-icon", "aria-hidden": "true" }, item.icon), h("span", { className: "idea-row-text" }, h("h3", {}, item.name), h("span", {}, item.body))), options);
    };
    if (richPages() && kind === "ideas") {
      const items = [...state.items as RichItem[]].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      const fresh = items.slice(0, 4), rest = items.slice(4), groups = new Map<string, RichItem[]>();
      for (const item of rest) { const key = item.category ?? t("ideaMore"); groups.set(key, [...groups.get(key) ?? [], item]); }
      const ordered = [...groups.keys()].sort((a, b) => (ideaOrder.indexOf(a) + 1 || 99) - (ideaOrder.indexOf(b) + 1 || 99));
      list.replaceChildren(...(fresh.length ? [h("section", { className: "ideas-group" }, ...fresh.map(ideaRow))] : []),
        ...ordered.map(name => h("section", { className: "ideas-group" }, h("h2", {}, categoryLabel(name)), ...groups.get(name)!.map(ideaRow))));
    } else
    // Rich pages: a reaction or love updates updatedAt; Feed keeps the order (and time) posts arrived in.
    list.replaceChildren(...(richPages() && kind === "feed" ? [...state.items].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)) : state.items).map(item => {
      if (richPages() && kind === "feed" && (item as RichItem).actionKind) return post(item as RichItem);
      const local = item.provenance !== "modelProvided";
      const body = h("div", { className: "markdown discovery-item-body" }, local ? h("p", {}, item.body) : markdown(item.body,
        target => /^https?:\/\//i.test(target) ? { href: target, file: false, image: false } : undefined, t("copyCode")));
      const linked = new Set([...body.querySelectorAll<HTMLAnchorElement>("a[href]")].map(link => link.href));
      const sources = item.sources.filter(source => !linked.has(source.url));
      for (const link of body.querySelectorAll<HTMLAnchorElement>("a[href]")) if (item.sources.some(source => source.url === link.href)) link.title = t("discoverySourceNote");
      const options = h("button", { type: "button", className: "icon-button", hidden: stale, disabled: locked, "aria-label": `${t("moreOptions")}: ${item.name}`, "data-testid": `discovery-item-menu-${item.id}`,
        onclick: () => menu(options, [{ label: t(item.hidden ? "discoveryRestore" : "discoveryHide"), icon: item.hidden ? "reload" : "close",
          testID: item.hidden ? "discovery-restore" : "discovery-hide", run: () => mutate(() => api(`${prefix}/items/${item.id}`, { method: "PATCH",
            json: { expectedRevision: item.revision, hidden: !item.hidden } })) },
          { label: t(hidden.has(kind) ? "discoveryHideDismissed" : "discoveryShowDismissed"), icon: "eye", testID: "discovery-show-hidden",
            run: () => { if (hidden.has(kind)) hidden.delete(kind); else hidden.add(kind); void load(); } },
        ], { className: "discovery-actions-menu" }) }, icon("more", 18));
      return h("article", { className: `discovery-item${item.hidden ? " hidden-item" : ""}`, "data-testid": `discovery-item-${item.id}` },
        h("span", { className: "discovery-item-icon", "aria-hidden": "true" }, itemIcon(item.icon, kind === "feed" ? "feedPages" : "bulb", 24)),
        h("header", { className: "discovery-item-heading" }, h("h2", {}, item.name), h("small", {}, relativeTime(Date.parse(item.updatedAt))), options),
        local ? h("a", { className: "muted small", "data-testid": "discovery-origin",
          href: item.provenance === "connectorUpdate" ? "#/settings/services" :
            `#/${item.provenance === "publicWatch" ? "automations" : item.provenance === "chatQuote" || item.provenance === "chatSuggestion" ? "c" : "goals"}/${encodeURIComponent(item.originId)}` },
          t(item.provenance === "trackedGoal" ? "quietGoalStep" : item.provenance === "goalFinding" ? "quietFinding" : item.provenance === "publicWatch" ? "quietWatch" : item.provenance === "connectorUpdate" ? "quietConnector" : "quietChat",
            { time: new Date(item.observedAt).toLocaleString(region(), { dateStyle: "short", timeStyle: "short" }) })) : null, body,
        sources.length ? h("div", { className: "discovery-sources" }, ...sources.map(source => h("a", { href: source.url, target: "_blank",
          rel: "noopener noreferrer", referrerpolicy: "no-referrer", title: local ? source.url : t("discoverySourceNote") }, source.name))) : null,
        kind === "feed" && (host.feedPictures || "pictureRef" in item) ? pictures(item) :
          item.imagePath ? h("img", { src: fileURL(item.imagePath), alt: item.name, loading: "lazy", className: "discovery-image" }) : item.imageMissing ? h("p", { className: "muted small" }, t("discoveryImageMissing")) : null,
        h("div", { className: "discovery-item-actions", hidden: stale },
          kind === "feed" ? h("button", { type: "button", className: `icon-button discovery-love${item.loved ? " loved" : ""}`, "aria-pressed": String(item.loved),
            "aria-label": t("discoveryLove"), "data-testid": `feed-love-${item.id}`, disabled: locked, onclick: () => void mutate(() => api(`${prefix}/items/${item.id}`,
              { method: "PATCH", json: { expectedRevision: item.revision, loved: !item.loved } })) }, icon("heart", 20)) : null,
          h("button", { type: "button", className: "discovery-discuss", "data-testid": `discovery-discuss-${item.id}`, disabled: stale, onclick: () => host.discuss(item) },
            icon("chat", 18), t(kind === "feed" ? "discoveryDiscuss" : "ideasAct"))),
        item.hidden ? h("small", { className: "muted" }, t("discoveryDismissed")) : null);
    }));
    if (!state.items.length && !stale) list.append(h("div", { className: "discovery-empty", "data-testid": "discovery-empty" },
      h("p", { className: "muted" }, t(kind === "feed" ? review ? "feedNoPosts" : richPages() ? "feedEmptyMuse" : "feedEmpty" : richPages() ? "ideasEmptyMuse" : "ideasEmpty"))));
    targetStatus.replaceChildren(...(!stale && id && !state.items.some(item => item.id === id) ? [
      h("p", { className: "muted", "data-testid": "discovery-source-unavailable" }, t(state.nextCursor ? "discoverySourceNotLoaded" : "discoverySourceUnavailable")),
      h("a", { href: `#/${kind}`, className: "personal-back", "data-testid": "discovery-source-back" }, icon("back", 16), t(kind === "feed" ? "museFeed" : "museIdeas")),
    ] : []));
    if (richPages() && running && !pending && !issue && !saving && !loading) {
      clearTimeout(timer); timer = setTimeout(() => { if (here() && !saving) void load(); }, 3_000);
    }
    if (pending?.recovery && !stale) {
      const missing = pending.recovery === "missing", failed = pending.recovery === "failed";
      status.replaceChildren(h("div", { className: "discovery-generation", "data-testid": "feed-generation-recovery" },
        h("p", { "data-testid": failed ? "feed-check-failed" : null }, t(missing ? "feedRunMissing" : failed ? "feedRunCheckFailed" : "feedRunUnconfirmed")),
        h("button", { type: "button", className: "button secondary", "data-testid": "feed-check-generation", disabled: saving || loading,
          onclick: () => void checkGeneration(pending) }, t("feedCheckRun")),
        missing ? h("button", { type: "button", className: "button primary", "data-testid": "feed-retry-generation", disabled: saving || loading,
          onclick: () => void generate(false, false, pending) }, t("feedRetryRun")) : null,
        missing ? h("button", { type: "button", className: "button secondary", disabled: saving || loading,
          onclick: () => { if (checkedAttempt() === pending) { attempts.delete(kind); void load(); } } }, t("cancel")) : null));
    } else if (richPages() && current && current.status === "failed") {
      // Clear errors: what happened in plain words, Try again and Choose model; the internal reason only under Technical details.
      const explained = explain(new Error(current.error ?? ""), { modelIssue: host.modelConnections ? current.modelIssue ?? null : undefined });
      const changed = host.modelConnections && current.modelChanged === true;
      const change = needsModelChange(current.modelIssue);
      const failure = h("div", { className: `discovery-failure${current.modelIssue ? " model-recovery" : ""}`, role: changed ? "status" : "alert", "data-testid": "discovery-generation-failed" },
        h("p", { className: "request-title" }, changed ? t("errDefaultChanged") : explained.cause === "generic" ? t("discoveryFailedTitle") : explained.title),
        h("p", { className: "request-note" }, changed ? t("errNotRepeated") : explained.cause === "generic" ? t("discoveryFailedBody") :
          explained.cause === "modelContext" ? t("errUpdateContext") : explained.body),
        current.modelIssue ? h("p", { className: "request-note" }, t("errUpdateDefault")) : null,
        current.error ? h("details", { className: "toast-details" }, h("summary", { "data-testid": "discovery-failure-details-toggle" }, t("technicalDetails")),
          h("pre", { className: "request-detail" }, current.error)) : null,
        changed ? null : h("div", { className: "discovery-failure-actions" },
          !change && kind === "feed" && (!review || review.model) ? h("button", { type: "button", className: "button primary small", "data-testid": "discovery-failure-retry", disabled: saving || stale || !!pending,
            onclick: () => void generate(false, true) }, t("museRetry")) : null,
          h("button", { type: "button", className: `button ${change ? "primary" : "secondary"} small`, "data-testid": "discovery-failure-models", onclick: () => runFix("models") },
            t(change ? "errOpenModels" : "discoveryChooseModel"))));
      if (!status.querySelector('[data-testid="discovery-read-error"]')) status.replaceChildren(failure);
    }
    else if (current && (review || current.status !== "completed" && !(richPages() && current.status === "noUpdate"))) {
      const stateLabel = h("div", { className: `discovery-generation ${current.status}`, "data-testid": "discovery-generation-status" },
        kind === "feed" && richPages() && running && !current.awaitingDecision ? null : h("span", {}, t(current.awaitingDecision ? "feedRunDecision" :
          review && current.status === "unknown" && current.conversationId === null ? "feedNoRunChat" : statusNames[current.status])),
        current.error ? h("p", { className: "form-error" }, hostText(current.error)) : null,
        current.conversationId !== null ? h("button", { type: "button", className: current.awaitingDecision ? "button primary" : "button secondary",
          "data-testid": "discovery-generation-open", disabled: loading || saving || stale, onclick: () => void openGeneration(current) },
          t(current.awaitingDecision ? "feedReviewRun" : "discoveryOpenGeneration")) : null,
        current.status === "running" ? h("button", { type: "button", className: "button secondary", "data-testid": "discovery-stop", disabled: saving || loading || stale || offlineStart() || copyPreview() || !!readOnly(),
          onclick: () => void mutate(() => api(`${prefix}/generations/${current.id}/stop`, { method: "POST" })) }, t("stop")) : null,
        review && current.status === "unavailable" ? h("button", { type: "button", className: "button secondary", disabled: saving || loading,
          onclick: () => void load() }, t("pageReload")) : null,
        kind === "feed" && current.status === "unknown" ? h("button", { type: "button", className: "button secondary", "data-testid": "discovery-start-again", disabled: saving,
          onclick: () => void generate(true) }, t("discoveryStartAgain")) : null);
      if (!status.querySelector('[data-testid="discovery-read-error"]')) status.replaceChildren(stateLabel);
    } else if (!status.querySelector('[data-testid="discovery-read-error"]')) status.replaceChildren();
    continuation.replaceChildren(...(state.nextCursor ? [h("button", { type: "button", className: "button secondary", "data-testid": "discovery-load-more", disabled: locked || loading,
      onclick: () => void load(true) }, loading ? t("personalLoading") : t("libraryLoadMore", { count: state.items.length, total: state.total }))] : []));
    page.scrollTop = scroll;
    if (id) list.querySelector(`[data-testid="discovery-item-${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
    if (document.activeElement === document.body) returnFocus(focused);
  };
  const load = async (append = false) => {
    if (loading && (issue || append) || append && !state?.nextCursor) return;
    const fromRetry = document.activeElement?.matches('[data-testid="discovery-retry"]');
    loading = true;
    const current = ++request, params = new URLSearchParams({ limit: "60", includeHidden: String(hidden.has(kind)) });
    if (append && state?.nextCursor) params.set("cursor", state.nextCursor);
    const preview = !state && !issue ? pagePreview(kind, t("previewLoading")) : undefined;
    if (!state && !issue) status.replaceChildren(preview?.element ?? h("div", { className: "page-loading", role: "status" }, h("span", { className: "spinner" })));
    draw();
    try {
      const source = { path: `${prefix}?${params}`, epoch: getContentEpoch() };
      const result = await api<Listing>(source.path, state?.generationReview || checkedAttempt() ? { live: true, cache: "no-store" } : {});
      if (preview) await preview.finish();
      if (!here() || current !== request) return;
      if (result.available === false) { state = undefined; throw new Error(t("pageUnavailable")); }
      if (result.available !== true || !Array.isArray(result.items) || kind === "feed" &&
        (richPages() ? !validPrompt(result.prompt) : !("text" in result.prompt) || typeof result.prompt.text !== "string")) throw new Error(t("personalDataInvalid"));
      const review = result.generationReview;
      if (richPages() && result.generation?.status === "running" && !validRun(result.generation, undefined, kind)) throw new Error(t("personalDataInvalid"));
      if (review && (kind !== "feed" || !review.scope || host.generationModel(review) === undefined || review.previous !== (result.generation?.id ?? null)
        || result.generation && !validRun(result.generation))) throw new Error(t("personalDataInvalid"));
      const pending = checkedAttempt()?.body.review;
      if (pending && (!review || host.generationModel(pending) === undefined)) attempts.delete(kind);
      if (kind === "ideas" && richPages()) for (const item of result.items) ideaPages.set(item, source);
      if (append && state) result.items = [...state.items, ...result.items];
      state = result; issue = false; stale = false; status.replaceChildren();
    } catch (failure) {
      if (here() && current === request) readProblem(failure);
    }
    finally {
      if (here() && current === request) {
        loading = false; draw();
        if (fromRetry && document.activeElement === document.body) (status.querySelector<HTMLButtonElement>('[data-testid="discovery-retry"]') ?? menuButton).focus({ preventScroll: true });
      }
    }
  };
  void load();
}

import { readFailure, richDescribe } from "./explain";
import type { LibraryCategory, LibraryItem, Space } from "@openox/agent/linux";
import { api, APIError, ask, clearInfoToasts, deferRefreshWhileDialogOpen, failed, formDialog, getContentEpoch, menu, relativeTime, returnFocus, sheet, toast, type MenuItem } from "./client";
import { keepFocus, type PageHost } from "./capabilities";
import { h, icon, pagePreview, type IconName } from "./dom";
import { polished } from "./overlay-kit";
import { fileEmbed, fileIcon, fileURL, hostAwayNow, hostLine, openFile, watchHostAway } from "./file-viewer";
import { hostText, t, type StringKey } from "./i18n";
import { keptPagesOffered, keptPageTile, offlineShell, onCopyWiped, pageShown } from "./offline-copy";
import { appTile, keptRunsInApp, keptTile, openPortable, portableViewer, previewTile } from "./kept-pages";
import { manageSpace } from "./space-settings";
import { spaceIcon } from "./space-icon";
import { fileRemovalInput, fileRemovalLimits, largeFileRemovalLimits, sameRemovalScope, type FileRemovalLimits, type FileRemovalReceipt, type FileRemovalRequest, type FileRemovalScope, type FileRemovalTarget } from "../../../packages/agent/src/profile/file-removal";

export type LibrarySection = "spaces" | LibraryCategory;
type FileRow = LibraryItem & { removal?: FileRemovalTarget };
type Row = Space | FileRow;
type RemovalCapability = FileRemovalScope & { available: true; limits: FileRemovalLimits };
type Listing = { available: boolean; total: number; nextCursor: string | null; items?: LibraryItem[]; spaces?: Space[]; iconPreview?: string };
const sections: { id: LibrarySection; label: StringKey; glyph: IconName }[] = [
  { id: "spaces", label: "librarySpaces", glyph: "globe" }, { id: "documents", label: "libraryDocuments", glyph: "file" },
  { id: "images", label: "libraryImages", glyph: "image" }, { id: "videos", label: "libraryVideos", glyph: "play" },
  { id: "podcasts", label: "libraryPodcasts", glyph: "speaker" }, { id: "system", label: "librarySystem", glyph: "folder" },
];
export const isLibrarySection = (value: string): value is LibrarySection => sections.some(section => section.id === value);
const queries = new Map<LibrarySection, string>(), sorts = new Map<LibrarySection, "name" | "modified">();
let generation = 0, searchTimer: ReturnType<typeof setTimeout> | undefined, refreshTimer: ReturnType<typeof setTimeout> | undefined;
type LibraryView = { context: PageHost; lifetime: AbortController; refresh(): void; busy(): boolean;
  filter?: (section: LibrarySection, field: HTMLInputElement) => void;
  portable?: { id: string; fileId: string; opening?: AbortController; failure?: { saved: boolean; reason: "spAssetsFailed" | "spOpenFailed" } } };
let active: LibraryView | undefined;
export const portableSpaceActive = (id: string) => active?.portable?.id === id;
onCopyWiped(() => active?.portable?.opening?.abort());
const legacyDescribe = (error: unknown) => error instanceof TypeError && error.message === "Failed to fetch" ? t("requestResultUnavailable") : hostText(error instanceof Error ? error.message : String(error));
const describe = (error: unknown) => richDescribe(error, legacyDescribe);
const spaceRow = (row: Row): row is Space => "fileId" in row;
/** Rich pages (decision 0041): Muse's space cards show a live, script-free preview of the page and "Space · day". */
const richPages = () => document.documentElement.hasAttribute("data-rich-pages");
const recentDays = 7, dayMs = 86_400_000;
const spaceWhen = (modified: number | null) => {
  if (!modified || Date.now() - modified > recentDays * dayMs) return t("libraryNoRecent");
  return new Date(modified).toDateString() === new Date().toDateString() ? t("libraryToday") : new Date(modified).toLocaleDateString(undefined, { weekday: "short" });
};
const previewScale = new ResizeObserver(entries => { for (const entry of entries) (entry.target as HTMLElement).style.setProperty("--preview-scale", String(entry.contentRect.width / 800)); });
function spacePreview(row: Space, iconOnly: boolean) {
  const thumb = h("div", { className: "library-space-thumb", "aria-hidden": "true" });
  // Decision 0107 (0105, step 2, 2d-1): without the Host a preview runs nothing: its Space's tile, with when its page was kept here.
  if (keptPagesOffered() && hostAwayNow()) thumb.append(previewTile(row, hostLine()));
  else if (!iconOnly && row.entryPath && !row.missing) thumb.append(h("iframe", { className: "library-space-frame", sandbox: "", tabindex: "-1", loading: "lazy", referrerpolicy: "no-referrer", title: "",
    src: `/api/files/frame?path=${encodeURIComponent(row.entryPath)}${row.modified ? `&v=${row.modified}` : ""}` }));
  else thumb.append(row.missing ? icon("warning", 36) : spaceIcon(row, 56, 36));
  previewScale.observe(thumb);
  return thumb;
}
const removalTarget = (value: unknown): value is FileRemovalTarget => {
  const file = value as FileRemovalTarget | null;
  return !!file && typeof file === "object" && Object.keys(file).length === 5 && typeof file.id === "string" && file.id.startsWith("file-") && file.id.length <= 512
    && typeof file.path === "string" && file.path.length > 0 && file.path.length <= 4_096 && Number.isSafeInteger(file.size) && file.size >= 0
    && typeof file.sha256 === "string" && /^[a-f0-9]{64}$/.test(file.sha256) && typeof file.revision === "string" && file.revision.length > 0 && file.revision.length <= 256;
};
async function removalCapability() {
  let value: RemovalCapability;
  try { value = await api<RemovalCapability>("/api/files/removals"); }
  catch (error) { if (error instanceof APIError && error.status === 404) return undefined; throw error; }
  return value?.available === true && value.version === 1 && Object.keys(value).length === 7
    && typeof value.hostId === "string" && value.hostId.length > 0 && value.hostId.length <= 160
    && typeof value.profileId === "string" && typeof value.callerId === "string" && value.profileId.length === 36 && (value.callerId === "local-host" || value.callerId.length === 36)
    && Number.isSafeInteger(value.epoch) && value.epoch === getContentEpoch() && !!crypto.subtle
    // The Host's own bounds: the standard ones, or (round 5, the app shell) ones that fit files up to 1 GiB.
    && value.limits && [fileRemovalLimits, largeFileRemovalLimits].some(known => Object.keys(value.limits).length === Object.keys(known).length
      && Object.entries(known).every(([key, limit]) => value.limits[key as keyof FileRemovalLimits] === limit)) ? value : undefined;
}
const checkedRows = (rows: Row[], capability: RemovalCapability | undefined) => !!capability && rows.length <= capability.limits.files
  && rows.every(row => !spaceRow(row) && removalTarget(row.removal) && row.removal.path === row.path && row.removal.size === row.size && row.removal.sha256 === row.sha256)
  && rows.reduce((sum, row) => sum + (!spaceRow(row) ? row.size ?? 0 : 0), 0) <= capability.limits.selectedBytes;
const removalConfirmed = (count: number) => t(count === 1 ? "libraryDeleteCheckedConfirmedOne" : "libraryDeleteCheckedConfirmed", { count });
async function removeOriginalFiles(rows: FileRow[], capability: RemovalCapability, here: () => boolean) {
  const input: FileRemovalRequest = { version: 1, hostId: capability.hostId, profileId: capability.profileId, callerId: capability.callerId,
    epoch: capability.epoch, requestId: crypto.randomUUID(), confirmed: true, files: rows.map(row => ({ ...row.removal! })) };
  const route = location.hash, current = () => here() && location.hash === route && getContentEpoch() === input.epoch;
  if (!checkedRows(rows, capability) || new TextEncoder().encode(JSON.stringify(input)).length > capability.limits.requestBytes) throw new Error(t("libraryFileDeleteUnavailable"));
  const fingerprint = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fileRemovalInput(input))))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  if (!current()) return false;
  const matches = (value: unknown): value is FileRemovalReceipt => {
    const receipt = value as FileRemovalReceipt | null;
    return !!receipt && Object.keys(receipt).length === 9 && sameRemovalScope(receipt, input) && receipt.requestId === input.requestId && receipt.fingerprint === fingerprint
      && ["committed", "conflict"].includes(receipt.status) && Array.isArray(receipt.files) && receipt.files.length === input.files.length && receipt.files.every(removalTarget)
      && fileRemovalInput({ ...input, files: receipt.files }) === fileRemovalInput(input);
  };
  let phase: "ready" | "unknown" | "refused" | "committed" = "ready", checking = false;
  const committed = () => phase === "committed";
  const status = h("p", { className: "muted", role: "status", hidden: true, "data-testid": "library-file-remove-proof" });
  const confirm = () => inspect.closest("form")?.querySelector<HTMLButtonElement>('[data-testid="dialog-confirm"]');
  const inspect = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "library-file-remove-inspect", onclick: async () => {
    if (checking || phase !== "unknown" || !current()) return;
    checking = true; inspect.disabled = true; status.hidden = false; status.textContent = t("personalLoading");
    try {
      const receipt = await api<unknown>(`/api/files/removals/${input.requestId}?${new URLSearchParams({
        profileId: input.profileId, epoch: String(input.epoch), fingerprint,
      })}`);
      if (!current()) return;
      if (!matches(receipt)) throw new Error(t("personalDataInvalid"));
      phase = receipt.status === "committed" ? "committed" : "refused";
      status.textContent = phase === "committed" ? removalConfirmed(rows.length) : t("libraryDeleteCheckedConflict");
      inspect.hidden = true;
      const error = inspect.closest("form")?.querySelector<HTMLElement>('[data-testid="dialog-error"]');
      if (error) error.hidden = true;
      const button = confirm();
      if (button && phase === "committed") { button.hidden = false; button.textContent = t("done"); button.focus(); }
    } catch (error) {
      if (current()) status.textContent = t(error instanceof APIError && error.status === 404 ? "libraryDeleteCheckedMissing" : "libraryDeleteCheckedUnknown");
    } finally { checking = false; inspect.disabled = false; }
  } }, t("mrCheckResult"));
  const completed = await formDialog({ title: t("libraryRemoveSelected"), message: t("libraryDeleteCheckedBody"), confirm: t("remove"), destructive: true,
    testID: "library-file-remove-dialog", protectDraft: true,
    content: h("div", {}, h("ul", { className: "space-removal-scope", "data-testid": "library-removal-scope" },
      ...rows.map(row => h("li", {}, h("strong", {}, row.name), h("p", { className: "muted small" }, row.path)))), status, inspect),
    submit: async () => {
      if (!current()) throw new Error(t("libraryDeleteCheckedConflict"));
      if (phase === "committed") return;
      if (phase !== "ready" || checking) throw new Error(t("libraryDeleteCheckedUnknown"));
      phase = "unknown";
      try {
        const result = await api<{ receipt?: unknown }>("/api/files/removals", { method: "POST", json: input });
        if (!matches(result.receipt) || result.receipt.status !== "committed") throw new Error(t("personalDataInvalid"));
        phase = "committed";
      } catch (error) {
        phase = error instanceof APIError && error.status >= 400 && error.status < 500 && error.status !== 408 ? "refused" : "unknown";
        const button = confirm(); if (button) button.hidden = true;
        inspect.hidden = phase !== "unknown";
        throw new Error(t(phase === "refused" ? "libraryDeleteCheckedConflict" : "libraryDeleteCheckedUnknown"));
      }
    } });
  if (completed && committed() && current()) {
    return true;
  }
  return false;
}
const title = (section: LibrarySection) => t(sections.find(item => item.id === section)!.label);
export const libraryHash = (section: LibrarySection = "spaces") => `#/library/${section}`;
export const spaceHash = (id: string) => `#/spaces/${encodeURIComponent(id)}`;
let cameFrom = "";
addEventListener("hashchange", event => { cameFrom = new URL((event as HashChangeEvent).oldURL).hash; });
function spaceWorkbenchLink(current: string, next: string) {
  const [chat, from] = location.hash.split("?");
  return chat && /^#\/create-space\/c\/\d+$/.test(chat) && from === `from=${encodeURIComponent(current)}`
    ? `${chat}?from=${encodeURIComponent(next)}` : next;
}
export function closeLibraryView() { generation++; clearTimeout(searchTimer); clearTimeout(refreshTimer); active?.lifetime.abort(); active = undefined; }
export function refreshLibrary() {
  const view = active;
  clearTimeout(refreshTimer);
  if (view?.context.main.isConnected && !view.busy()) refreshTimer = setTimeout(() => {
    if (active !== view || !view.context.main.isConnected || view.busy()) return;
    if (!deferRefreshWhileDialogOpen(refreshLibrary, view.lifetime.signal)) view.refresh();
  }, 100);
}
function librarySearch(section: LibrarySection, testID: string) {
  const search = h("input", { type: "search", name: "q", autocomplete: "off", placeholder: t("museSearch"), "aria-label": t("librarySearch"), maxlength: 200,
    value: queries.get(section) ?? "", "data-testid": testID, oninput: () => {
      if (!search.isConnected) return;
      if (active?.filter) { active.filter(section, search); return; }
      queries.set(section, search.value); clearTimeout(searchTimer); searchTimer = setTimeout(refreshLibrary, 150);
    } });
  return search;
}
export function renderLibrarySidebar(element: HTMLElement, section: LibrarySection, open: () => void) {
  element.setAttribute("aria-label", t("museLibrary"));
  element.setAttribute("data-testid", "library-sidebar");
  const search = librarySearch(section, "library-search");
  const links = (start: number, end: number) => sections.slice(start, end).map(item => h("a", {
    href: libraryHash(item.id), className: `library-category${item.id === section ? " selected" : ""}`,
    "aria-current": item.id === section ? "page" : null, "data-testid": `library-category-${item.id}`, onclick: open,
  }, icon(item.glyph, 18), h("span", {}, t(item.label))));
  element.replaceChildren(h("div", { className: "library-search" }, h("label", {}, icon("search", 18), search)),
    h("nav", { className: "library-categories" }, h("div", { className: "library-group" }, h("h2", {}, t("files")), ...links(0, 2)),
      h("div", { className: "library-group media" }, h("h2", {}, t("libraryMedia")), ...links(2, 5)),
      h("div", { className: "library-system" }, ...links(5, 6))));
}

async function editSpace(source?: Space) {
  clearInfoToasts();
  let current = source, saving = false;
  const key = crypto.randomUUID();
  const epoch = getContentEpoch(), route = location.hash;
  let local: { file: File; url: string; path: string; phase: "ready" | "sent" | "collision"; sha256?: string } | undefined;
  const releaseLocal = () => { if (local) URL.revokeObjectURL(local.url); local = undefined; };
  const name = h("input", { className: "field", maxlength: 200, required: true, "aria-label": t("spaceName"), "data-testid": "space-name" });
  const description = h("textarea", { className: "field", maxlength: 2_000, rows: 4, "aria-label": t("spaceDescription"), "data-testid": "space-description" });
  const entry = h("input", { className: "field", maxlength: 4_096, required: !source, "aria-label": t("spaceEntry"), "data-testid": "space-entry",
    placeholder: "artifacts/my-space.html", autocapitalize: "off", spellcheck: "false" });
  const artwork = h("select", { className: "field", "aria-label": t("spaceIcon"), "data-testid": "space-icon-path" });
  const preview = h("span", { className: "space-icon-sample", "aria-hidden": "true" });
  const paths = new Map<string, string | undefined>(), missing = "/";
  const drawPreview = () => {
    const path = artwork.value;
    if (!path || path === missing) { preview.replaceChildren(icon("globe", 24)); return; }
    if (current && path === current.iconPath) { preview.replaceChildren(spaceIcon(current, 32)); return; }
    const image = h("img", { className: "space-artwork", width: 32, height: 32, alt: "", src: local?.path === path ? local.url : fileURL(path) });
    image.addEventListener("error", () => image.replaceWith(icon("warning", 24)), { once: true }); preview.replaceChildren(image);
  };
  const choices = (selected: string) => {
    if (selected && selected !== missing && selected !== local?.path && !paths.has(selected)) paths.set(selected, current?.iconPath === selected ? current.iconRevision : undefined);
    artwork.replaceChildren(h("option", { value: "" }, t("spaceIconDefault")),
      ...(current?.iconPath === null ? [h("option", { value: missing }, t("spaceIconMissing"))] : []),
      ...(local ? [h("option", { value: local.path }, local.file.name)] : []),
      ...[...paths.keys()].filter(path => path !== local?.path).map(path => h("option", { value: path }, path)));
    artwork.value = selected; drawPreview();
  };
  artwork.addEventListener("change", () => {
    if (local && artwork.value !== local.path) { const selected = artwork.value; releaseLocal(); choices(selected); }
    else drawPreview();
  });
  const values = () => ({ name: name.value, description: description.value, entryPath: entry.value, iconPath: artwork.value });
  const populate = (item?: Space) => {
    name.value = item?.name ?? ""; description.value = item?.description ?? ""; entry.value = item?.entryPath ?? "";
    choices(item?.iconPath === null ? missing : item?.iconPath ?? "");
  };
  populate(current);
  let baseline = values();
  const edits = (draft: typeof baseline) => ({
    ...(draft.name.trim() !== baseline.name.trim() ? { name: draft.name } : {}),
    ...(draft.description !== baseline.description ? { description: draft.description } : {}),
    ...(draft.entryPath !== baseline.entryPath ? { entryPath: draft.entryPath } : {}),
    ...(draft.iconPath !== baseline.iconPath && draft.iconPath !== missing ? { iconPath: draft.iconPath || null } : {}),
  });
  const changed = () => Object.keys(edits(values())).length > 0;
  type Attempt = { before: Space; patch: ReturnType<typeof edits>; iconHash?: string };
  let pending: Attempt | undefined;
  const beforeUnload = (event: BeforeUnloadEvent) => { if (saving || changed()) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", beforeUnload);
  const view = sheet({ testID: "space-editor", className: "todo-editor-sheet space-editor-sheet", label: t(source ? "spaceEdit" : "spaceRegister"),
    onClose: () => { releaseLocal(); window.removeEventListener("beforeunload", beforeUnload); refreshLibrary(); },
    canClose: async () => !saving && (!changed()
      || await ask({ title: t("discardChanges"), message: t("formCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "space-editor-error" });
  const here = () => view.open() && view.dialog.isConnected && getContentEpoch() === epoch && location.hash === route;
  const upload = h("input", { type: "file", hidden: true, accept: ".png,.jpg,.jpeg,.webp,.gif,.svg", onchange: () => {
    const file = upload.files?.[0]; upload.value = "";
    if (!file || saving || !view.open()) return;
    if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(file.name) || !file.size || file.size > 2 * 1024 * 1024) {
      error.textContent = t("museAvatarLimit"); error.hidden = false; return;
    }
    releaseLocal();
    const suffix = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    local = { file, url: URL.createObjectURL(file), path: `artifacts/space-art-${crypto.randomUUID()}${suffix}`, phase: "ready" };
    choices(local.path); error.hidden = true;
  } });
  const pick = h("button", { type: "button", className: "button secondary", onclick: () => upload.click(),
    "data-testid": "space-icon-pick" }, icon("image", 16), t("spaceIconPick"));
  const progressLabel = h("span");
  const progress = h("p", { className: "dialog-progress muse-editor-progress", role: "status", hidden: true, "data-testid": "space-editor-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const lock = (busy: boolean, loading = false) => {
    saving = busy; view.dialog.setAttribute("aria-busy", String(busy)); progress.hidden = !busy; progressLabel.textContent = t(loading ? "personalLoading" : "personalSaving");
    view.dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(":is(.sheet-head,form) :is(input,textarea,select,button)").forEach(control => {
      control.disabled = busy || !!pending && (!!control.closest(".space-editor-body") || control.type === "submit");
    });
    if (!busy && pending && here()) (verify.hidden ? reload : verify).focus();
  };
  let cursor: string | null = null, fetchingIcons = false;
  const iconIssue = h("p", { className: "form-error", hidden: true, role: "status" });
  const more = h("button", { type: "button", className: "button secondary", hidden: true, onclick: () => void loadIcons() }, t("museAvatarMore"));
  async function loadIcons() {
    if (fetchingIcons) return;
    fetchingIcons = true; more.hidden = true; iconIssue.hidden = true;
    try {
      const params = new URLSearchParams({ category: "images", sort: "name", limit: "60", ...(cursor ? { cursor } : {}) });
      const response = await api<Listing>(`/api/library?${params}`, { signal: AbortSignal.timeout(10_000) });
      if (response.available !== true || !Array.isArray(response.items) || response.nextCursor !== null && typeof response.nextCursor !== "string") throw new Error(t("personalDataInvalid"));
      for (const image of response.items) if (!image.missing && image.path && /\.(png|jpe?g|webp|gif|svg)$/i.test(image.path)
        && image.size !== null && image.size > 0 && image.size <= 2 * 1024 * 1024) paths.set(image.path, image.sha256 ?? undefined);
      choices(artwork.value); cursor = response.nextCursor; more.hidden = cursor === null; more.textContent = t("museAvatarMore");
    } catch (failure) {
      if (failure instanceof APIError && failure.status === 409) { cursor = null; paths.clear(); }
      iconIssue.textContent = describe(failure); iconIssue.hidden = false; more.hidden = false; more.textContent = t("museRetry");
    } finally { fetchingIcons = false; }
  }
  const reload = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "space-editor-reload", onclick: async () => {
    if (!current || saving || changed() && await ask({ title: t("spaceReloadTitle"), message: t("spaceReloadBody"), confirm: t("todoReload") }) !== "confirm") return;
    lock(true, true);
    try {
      const latest = await readOriginal(current.id); if (!here()) return;
      current = latest; pending = undefined; releaseLocal(); populate(current); baseline = values(); error.hidden = true; verify.hidden = true; reload.hidden = true;
    }
    catch (failure) { error.textContent = describe(failure); error.hidden = false; }
    finally { lock(false); }
  } }, t("todoReload"));
  function original(value: Space | null | undefined, id: string) {
    return !!value && value.id === id && Number.isSafeInteger(value.revision) && value.revision > 0 && typeof value.name === "string"
      && typeof value.description === "string" && typeof value.fileId === "string" && !!value.fileId && typeof value.missing === "boolean"
      && typeof value.pinned === "boolean" && typeof value.createdAt === "string" && typeof value.updatedAt === "string"
      && (value.missing ? value.entryPath === null : typeof value.entryPath === "string" && !!value.entryPath)
      && (value.iconPath == null ? value.iconRevision === undefined : typeof value.iconPath === "string"
        && typeof value.iconRevision === "string" && /^[0-9a-f]{64}$/.test(value.iconRevision));
  }
  async function readOriginal(id: string) {
    if (!here()) throw new Error(t("spaceIconScopeChanged"));
    const value = await api<Space>(`/api/spaces/${id}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!original(value, id)) throw new Error(t("personalDataInvalid"));
    return value;
  }
  function matches(value: Space, { before, patch, iconHash }: Attempt, readBack: boolean) {
    if (!original(value, before.id) || value.createdAt !== before.createdAt || value.revision !== before.revision + 1 || value.name !== (patch.name ?? before.name).trim()
      || value.description !== (patch.description ?? before.description) || value.placement !== before.placement || value.order !== before.order
      || value.pinned !== before.pinned || JSON.stringify(value.visibility) !== JSON.stringify(before.visibility)) return false;
    if (patch.entryPath !== undefined) {
      // No pre-write file identity was selected for a typed entry path, so a later read cannot prove a rebind.
      if (readBack || value.missing || value.entryPath !== patch.entryPath.replace(/^\//, "") || value.dataGrants?.length || value.connections?.length) return false;
    } else if (value.fileId !== before.fileId || value.entryPath !== before.entryPath || value.missing !== before.missing
      || JSON.stringify(value.dataGrants) !== JSON.stringify(before.dataGrants) || JSON.stringify(value.connections) !== JSON.stringify(before.connections)) return false;
    if (patch.iconPath === undefined) return value.iconPath === before.iconPath && value.iconRevision === before.iconRevision;
    if (patch.iconPath === null) return value.iconPath === undefined && value.iconRevision === undefined;
    return value.iconPath === patch.iconPath && typeof value.iconRevision === "string"
      && (!readBack || value.iconRevision === iconHash);
  }
  async function checkResult() {
    const attempt = pending; if (!attempt || !here()) return;
    try {
      const result = await readOriginal(attempt.before.id);
      if (!here() || pending !== attempt) return;
      if (matches(result, attempt, true)) { pending = undefined; view.close(); toast(t("museVerifiedSave")); return; }
      if (result.revision === attempt.before.revision && result.createdAt === attempt.before.createdAt
        && result.name === attempt.before.name && result.description === attempt.before.description && result.fileId === attempt.before.fileId
        && result.entryPath === attempt.before.entryPath && result.iconPath === attempt.before.iconPath && result.iconRevision === attempt.before.iconRevision) {
        pending = undefined; error.textContent = t("spaceEditNotApplied"); reload.hidden = true;
      } else {
        error.textContent = t("spaceEditDiverged"); reload.hidden = false;
      }
      error.hidden = false; verify.hidden = true;
    } catch (failure) {
      if (!here() || pending !== attempt) return;
      error.textContent = failure instanceof TypeError ? t("spaceEditCheckUnavailable") : `${t("spaceEditCheckUnavailable")} ${describe(failure)}`;
      error.hidden = false; verify.hidden = false; reload.hidden = true;
    }
  }
  const verify = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "space-check-save", onclick: async () => {
    if (saving || !pending) return; lock(true, true);
    try { await checkResult(); } finally { lock(false); }
  } }, t("spaceEditCheckStatus"));
  const label = (text: string, field: Node) => h("label", { className: "stack" }, h("span", { className: "label" }, text), field);
  const form = h("form", { className: "todo-editor-form", onsubmit: async (event: Event) => {
    event.preventDefault(); if (saving || pending) return;
    const draft = values(), patch = edits(draft);
    if (current && !Object.keys(patch).length) { view.close(); return; }
    clearInfoToasts(); lock(true); error.hidden = true; reload.hidden = true;
    try {
      if (!here()) throw new Error(t("spaceIconScopeChanged"));
      const image = local;
      let expectedIconSha256: string | undefined;
      if (image && draft.iconPath === image.path) {
        if (!crypto.subtle) throw new Error(t("spaceIconSecure"));
        if (image.phase === "collision") throw new Error(t("spaceIconPathTaken"));
        const checkScope = () => {
          if (!view.open() || !view.dialog.isConnected || getContentEpoch() !== epoch || location.hash !== route) throw new Error(t("spaceIconScopeChanged"));
        };
        checkScope();
        image.sha256 ??= Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await image.file.arrayBuffer())), b => b.toString(16).padStart(2, "0")).join("");
        checkScope();
        if (image.phase === "ready") {
          progressLabel.textContent = t("uploading");
          image.phase = "sent";
          try {
            const receipt = await api<{path: string; size: number}>(fileURL(image.path), { method: "PUT", body: image.file, signal: AbortSignal.timeout(15_000) });
            if (receipt.path !== image.path || receipt.size !== image.file.size) throw new Error(t("spaceIconUploadUnknown"));
          } catch (failure) {
            if (!(failure instanceof APIError) || failure.status === 408 || failure.status >= 500) throw new Error(t("spaceIconUploadUnknown"));
            if (failure.status === 409) { image.phase = "collision"; throw new Error(t("spaceIconPathTaken")); }
            image.phase = "ready"; throw failure;
          }
          progressLabel.textContent = t("personalSaving");
        }
        checkScope();
        // An explicit later Save checks the very same path and bytes in the binding transaction; it never repeats the upload.
        expectedIconSha256 = image.sha256;
      }
      if (current) {
        const attempt: Attempt = { before: current, patch, iconHash: expectedIconSha256 ?? (patch.iconPath ? paths.get(patch.iconPath) : undefined) };
        try {
          const result = await api<Space>(`/api/spaces/${current.id}`, { method: "PATCH", signal: AbortSignal.timeout(15_000),
            json: { expectedRevision: current.revision, ...patch, expectedIconSha256 } });
          if (!matches(result, attempt, false)) throw new Error(t("personalDataInvalid"));
        } catch (failure) {
          if (failure instanceof APIError && failure.status !== 408 && failure.status < 500) throw failure;
          if (!here()) return;
          pending = attempt; progressLabel.textContent = t("personalLoading"); await checkResult(); return;
        }
      } else {
        await api("/api/spaces", { method: "POST", headers: { "idempotency-key": key },
          json: { ...draft, iconPath: draft.iconPath || undefined, expectedIconSha256 } });
      }
      if (!here()) return;
      baseline = values(); view.close(); toast(t("saved"));
    } catch (failure) {
      error.textContent = failure instanceof TypeError ? t(current ? "spaceEditUnknown" : "spaceCreateUnknown") : describe(failure);
      error.hidden = false; reload.hidden = !current || !(failure instanceof TypeError || failure instanceof APIError && (failure.status === 409 || failure.status === 408 || failure.status >= 500));
    } finally { lock(false); }
  } }, h("div", { className: "sheet-body space-editor-body" }, label(t("spaceName"), name), label(t("spaceDescription"), description),
    h("div", { className: "stack space-artwork-field" }, label(t("spaceIcon"), h("span", { className: "space-icon-choice" }, preview, artwork)),
      upload, pick, h("span", { className: "muted small" }, t("spaceIconLocalHint"))), iconIssue, more,
    label(t("spaceEntry"), entry), h("p", { className: "muted small" }, t("spaceRegistrationScope"))), progress, error, reload,
    h("div", { className: "personal-form-actions" }, verify, h("button", { type: "button", className: "button secondary", "data-testid": "space-editor-cancel",
      onclick: () => void view.attempt() }, t("cancel")), h("button", { type: "submit", className: "button primary", "data-testid": "space-save" }, t("save"))));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t(source ? "spaceEdit" : "spaceRegister")),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "space-editor-close", onclick: () => void view.attempt() }, icon("close"))), form);
  name.focus(); void loadIcons();
}
type Mutation = (work: () => Promise<unknown>, saved?: () => void) => Promise<void>;
async function removeSpaces(spaces: Space[], removed?: () => void, progress?: (id: string) => void) {
  const owner = active, version = generation, route = location.hash;
  const here = () => owner === active && version === generation && !!owner?.context.main.isConnected && route === location.hash;
  const { schedules } = await api<{ schedules: { id: string; name: string; space?: { id: string } }[] }>("/api/schedules");
  if (!here()) return;
  const ids = new Set(spaces.map(space => space.id)), dependencies = schedules.filter(schedule => schedule.space && ids.has(schedule.space.id));
  const remaining = new Map(spaces.map(space => [space.id, space])), paused = new Set<string>();
  let uncertain = false, inspecting = false;
  const range = h("ul", {}, ...spaces.map(space => h("li", {}, space.name)));
  const inspected = h("p", { className: "muted", role: "status", hidden: true, "data-testid": "space-remove-inspected" });
  const inspect = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "space-remove-inspect", onclick: async () => {
    if (inspecting || !here()) return;
    inspecting = true; inspect.disabled = true; inspected.hidden = false; inspected.textContent = t("personalLoading");
    try {
      for (const [id, source] of remaining) {
        try {
          const current = await api<Space>(`/api/spaces/${id}`);
          if (current.revision !== source.revision) throw new Error(t("spaceRemoveChanged"));
        } catch (failure) {
          if (!(failure instanceof APIError && failure.status === 404)) throw failure;
          remaining.delete(id); progress?.(id);
        }
      }
      const current = await api<{ schedules: { id: string; state: string }[] }>("/api/schedules");
      for (const task of dependencies) if (!current.schedules.some(row => row.id === task.id && row.state !== "paused")) paused.add(task.id);
      uncertain = false; inspected.textContent = t("spaceRemoveInspected", { count: remaining.size });
      range.replaceChildren(...[...remaining.values()].map(space => h("li", {}, space.name)));
      const error = inspect.closest("form")?.querySelector<HTMLElement>('[data-testid="dialog-error"]');
      if (error) error.hidden = true;
      const confirm = inspect.closest("form")?.querySelector<HTMLButtonElement>('[data-testid="dialog-confirm"]');
      if (confirm) { confirm.hidden = false; confirm.textContent = t(remaining.size ? "remove" : "done"); }
      inspect.hidden = true;
    } catch (failure) { inspected.textContent = describe(failure); }
    finally { inspecting = false; inspect.disabled = false; }
  } }, t("mrCheckResult"));
  await formDialog({ title: t("spaceRemove"), message: t("spaceRemoveBody"), confirm: t("remove"), destructive: true,
    testID: "space-remove-dialog", protectDraft: true,
    content: h("div", { className: "space-removal-scope", "data-testid": "space-removal-scope" },
      range,
      ...(dependencies.length ? [h("p", { className: "muted" }, t("spBoundUpdates", { count: dependencies.length })),
        h("ul", {}, ...dependencies.map(task => h("li", {}, task.name)))] : []), inspected, inspect),
    fields: dependencies.length ? [{ name: "stop", label: t("spStopUpdates"), kind: "switch", checked: false, testID: "space-remove-stop-updates" }] : [],
    submit: async values => {
      if (uncertain || inspecting) throw new Error(t("spaceRemoveUnknown"));
      try {
        if (values.stop === true) for (const task of dependencies) if (!paused.has(task.id)) {
          await api(`/api/schedules/${task.id}`, { method: "PUT", json: { enabled: false } }); paused.add(task.id);
        }
        for (const space of remaining.values()) {
          await api(`/api/spaces/${space.id}`, { method: "DELETE", json: { expectedRevision: space.revision } });
          remaining.delete(space.id); progress?.(space.id);
        }
      } catch (failure) {
        range.replaceChildren(...[...remaining.values()].map(space => h("li", {}, space.name)));
        uncertain = !(failure instanceof APIError) || failure.status === 408 || failure.status >= 500;
        if (uncertain) {
          inspect.hidden = false;
          const confirm = inspect.closest("form")?.querySelector<HTMLButtonElement>('[data-testid="dialog-confirm"]');
          if (confirm) confirm.hidden = true;
        }
        throw new Error(uncertain ? t("spaceRemoveUnknown") : t("spaceRemovePartial", { count: spaces.length - remaining.size, reason: describe(failure) }));
      }
      if (here()) { removed?.(); refreshLibrary(); }
    } });
}
function spaceActions(space: Space, mutate: Mutation, removed?: () => void): MenuItem[] {
  return [
    { label: t(space.pinned ? "spaceUnpin" : "spacePin"), icon: "sidebar", testID: "space-menu-pin", run: () =>
      mutate(() => api(`/api/spaces/${space.id}`, { method: "PATCH", json: { expectedRevision: space.revision, pinned: !space.pinned } })) },
    { label: t("spaceEdit"), icon: "pencil", testID: "space-menu-edit", run: () => void editSpace(space).catch(failed) },
    { label: t("spaceRemove"), icon: "trash", destructive: true, testID: "space-menu-remove", run: () => void mutate(() => removeSpaces([space], removed)) },
  ];
}

export function renderLibrary(context: PageHost, section: LibrarySection, create: () => void, navigation?: Node) {
  closeLibraryView();
  const version = generation, here = () => version === generation && context.main.isConnected;
  let rows: Row[] = [], cursor: string | null = null, total = 0, selecting = false, saving = false, loading = false, loaded = false, issue = false, request = 0;
  const selected = new Set<string>();
  let capability: RemovalCapability | undefined;
  let iconPreview: string | undefined;
  const page = h("div", { className: "muse-library-page", "data-testid": "library-page" });
  const switcher = richPages() ? h("button", { type: "button", className: "library-phone-title", "aria-haspopup": "menu", "aria-label": `${title(section)}. ${t("libraryChooseSection")}`,
    "data-testid": "library-phone-title", onclick: () => menu(switcher!, sections.map(item => ({ label: t(item.label), icon: item.glyph, checked: item.id === section,
      testID: `library-section-${item.id}`, run: () => { location.hash = libraryHash(item.id); } }))) }, h("span", {}, title(section)), icon("chevron", 20)) : null;
  const phoneActions = h("div", { className: "library-phone-actions" });
  const heading = h("header", { className: "library-heading" }, navigation ?? null, h("h1", { "data-testid": "library-title" }, title(section)), switcher);
  const controls = h("div", { className: "library-controls" }), list = h("div", { className: "library-item-list", "data-testid": "library-item-list" });
  const status = h("div", { className: "library-status", "aria-live": "polite" }), continuation = h("div", { className: "library-continuation" });
  const unavailable = h("p", { className: "muted small", id: "library-file-delete-unavailable", role: "status",
    "data-testid": "library-file-delete-unavailable" }, t("libraryFileDeleteUnavailable"));
  const recent = h("section", { className: "library-recent", "data-testid": "library-recent", hidden: true });
  page.append(heading, ...(section === "spaces" ? [recent, h("h2", { className: "library-subheading" }, t("libraryAllSpaces"))]
    : section === "system" ? [] : [unavailable]), status, list, continuation);
  context.main.replaceChildren(page);
  active = { context, lifetime: new AbortController(), refresh: () => void load(), busy: () => saving || issue };
  const column = () => page.closest(".shell[data-list-column][data-collapsed=false]");
  const sidebarSearch = () => page.closest(".shell")?.querySelector<HTMLInputElement>('[data-testid="library-search"]');
  const search = polished() && richPages() ? librarySearch(section, "library-inline-search") : null;
  let showSearch: (() => void) | undefined;
  if (search) {
    const cancel = () => {
      if (saving || issue || !here()) return;
      if (search.value) { search.value = ""; change(section, search); }
      bar.hidden = true;
      heading.querySelectorAll<HTMLButtonElement>(".library-options, .library-phone-options").forEach(button => {
        if (button.getClientRects().length) button.focus();
      });
    };
    const bar = h("div", { className: "library-search library-inline-filter", hidden: !search.value },
      h("label", {}, icon("search", 18), search),
      h("button", { type: "button", className: "button secondary", "data-testid": "library-filter-cancel", onclick: cancel }, t("cancel")));
    heading.after(bar);
    search.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); event.stopPropagation(); cancel(); }
    });
    showSearch = () => {
      if (!here() || saving || issue) return;
      if (column()) { sidebarSearch()?.focus(); return; }
      bar.hidden = false;
      search.focus();
    };
    const change = (category: LibrarySection, field: HTMLInputElement) => {
      if (!here() || section !== category) return;
      if (saving || issue) { field.value = queries.get(section) ?? ""; return; }
      queries.set(section, field.value);
      const other = field === search ? sidebarSearch() : search;
      if (other) other.value = field.value;
      bar.hidden = field !== search && !field.value;
      clearTimeout(searchTimer); clearTimeout(refreshTimer);
      request++; loading = true; rows = []; cursor = null;
      draw();
      searchTimer = setTimeout(refreshLibrary, 150);
    };
    active.filter = change;
  }
  // Decision 0107 (2d-1): Space previews follow the Host going and coming back (a tile without it).
  if (section === "spaces") active.lifetime.signal.addEventListener("abort", watchHostAway(() => { if (here() && loaded && keptPagesOffered()) draw(); }), { once: true });
  const failure = (error: unknown, action = false) => { issue = true; status.replaceChildren(
    h("p", { className: "form-error", role: "alert", "data-testid": action ? "library-action-error" : "library-read-error" }, action ? describe(error) : readFailure(error, describe)),
    h("button", { type: "button", className: "button secondary", "data-testid": "library-retry", onclick: () => void load() }, t("museRetry"))); draw();
    if (!document.querySelector("dialog[open]") && (document.activeElement === document.body || page.contains(document.activeElement))) {
      status.querySelector<HTMLButtonElement>('[data-testid="library-retry"]')?.focus();
    }
  };
  const mutate: Mutation = async (work, saved) => {
    if (saving || issue) return;
    const focused = document.activeElement;
    clearInfoToasts(); saving = true; draw();
    status.replaceChildren(h("p", { className: "dialog-progress", role: "status", "data-testid": "library-action-progress" },
      h("span", { className: "spinner", "aria-hidden": "true" }), t("dialogSubmitting")));
    try { await work(); if (here()) { if (saved) saved(); else await load(); } }
    catch (error) {
      const failureReason = error instanceof TypeError || error instanceof APIError && (error.status === 408 || error.status >= 500) ? new Error(t("libraryActionUnknown")) : error;
      if (here()) failure(failureReason, true); else failed(failureReason);
    }
    finally {
      saving = false;
      if (here()) {
        draw();
        if (document.activeElement === document.body && !document.querySelector("dialog[open]")) {
          if (issue) status.querySelector<HTMLButtonElement>('[data-testid="library-retry"]')?.focus(); else returnFocus(focused);
        }
      }
    }
  };
  const removeSelected = async () => {
    const targets = rows.filter(row => selected.has(row.id));
    if (!targets.length || saving || issue) return;
    if (section === "spaces") {
      await mutate(() => removeSpaces(targets.filter(spaceRow), undefined, id => selected.delete(id)));
      return;
    }
    if (targets.some(row => !spaceRow(row) && !!row.path)) {
      if (!capability || !checkedRows(targets, capability)) { failed(new Error(t("libraryFileDeleteUnavailable"))); return; }
      const scope = capability;
      let removed = false;
      await mutate(async () => {
        removed = await removeOriginalFiles(targets.filter((row): row is FileRow => !spaceRow(row)), scope, here);
        if (removed) for (const row of targets) selected.delete(row.id);
      });
      if (removed && here() && getContentEpoch() === scope.epoch) status.replaceChildren(h("p", { className: "muted", role: "status",
        "data-testid": "library-file-remove-confirmed" }, removalConfirmed(targets.length)));
      return;
    }
    if (!await formDialog({ title: t("libraryRemoveSelected"), message: t("libraryDeleteBody"), testID: "dialog",
      content: h("ul", { className: "space-removal-scope", "data-testid": "library-removal-scope" },
        ...targets.map(row => h("li", {}, h("strong", {}, row.name), !spaceRow(row) && row.path ? h("p", { className: "muted small" }, row.path) : null))),
      confirm: t("remove"), destructive: true })) return;
    let done = 0;
    await mutate(async () => {
      try {
        for (const row of targets) {
          if (spaceRow(row)) await api(`/api/spaces/${row.id}`, { method: "DELETE", json: { expectedRevision: row.revision } });
          else if (row.path) throw new Error(t("libraryFileDeleteUnavailable"));
          else await api(`/api/library/podcasts/${encodeURIComponent(row.id)}`, { method: "PUT", json: { expectedRevision: row.tagRevision, podcast: false } });
          selected.delete(row.id); done++;
        }
      } catch (error) { throw new Error(t(error instanceof TypeError ? "libraryDeleteUnknown" : "libraryDeletePartial", { count: done, reason: describe(error) })); }
    });
  };
  function drawControls() {
    const restoreFocus = keepFocus(controls);
    const targets = rows.filter(row => selected.has(row.id));
    const fileDeletionUnavailable = targets.some(row => !spaceRow(row) && !!row.path) && !checkedRows(targets, capability);
    unavailable.hidden = !!capability && !fileDeletionUnavailable;
    const select = h("button", { type: "button", className: "button secondary", disabled: saving || issue || section === "system", "aria-pressed": String(selecting),
      "data-testid": "library-select", onclick: () => { selecting = !selecting; selected.clear(); draw(); } }, t(selecting ? "done" : "librarySelect"));
    const sortItems = (): MenuItem[] => [
      ...showSearch && !column() ? [{ label: t("museSearch"), icon: "search" as const, testID: "library-find", run: showSearch }] : [],
      { label: t("librarySortModified"), icon: "clock", testID: "library-sort-modified", run: () => { sorts.set(section, "modified"); void load(); } },
      { label: t("librarySortName"), icon: "file", testID: "library-sort-name", run: () => { sorts.set(section, "name"); void load(); } },
      { label: t("spaceRegister"), icon: "globe", testID: "library-register-existing", run: () => void editSpace().catch(failed) },
      { label: t("pageReload"), icon: "reload", testID: "library-refresh", run: () => void load() },
    ];
    const options = h("button", { type: "button", className: "icon-button library-options", disabled: saving || issue, "aria-label": t("librarySort"), "data-testid": "library-menu",
      onclick: () => menu(options, sortItems()) }, icon("sort", 20));
    if (richPages()) {
      // Phones show Muse's header instead: a section switcher title, a ⋯ menu (Select, sorting) and a round + (CSS picks the layout by width)
      const phoneOptions = h("button", { type: "button", className: "icon-button library-phone-options", disabled: saving || issue, "aria-label": t("libraryOptions"), title: t("libraryOptions"),
        "data-testid": "library-phone-options", onclick: () => menu(phoneOptions, [
          ...section === "system" ? [] : [{ label: t("librarySelect"), icon: "checkSquare" as const, testID: "library-phone-select", run: () => { selecting = true; selected.clear(); draw(); } }],
          ...sortItems().map((item, index) => index === 0 && section !== "system" ? { ...item, separatorBefore: true } : item),
        ]) }, icon("more", 20));
      const phoneCreate = h("button", { type: "button", className: "library-phone-create", disabled: saving || issue, "aria-label": t("museSpace"), title: t("museSpace"),
        "data-testid": "library-phone-create", onclick: create }, icon("plus", 22));
      phoneActions.replaceChildren(phoneOptions, phoneCreate);
    }
    controls.replaceChildren(select, options, selecting
      ? h("button", { type: "button", className: "button secondary", disabled: saving || issue || !targets.length || fileDeletionUnavailable,
        "aria-describedby": fileDeletionUnavailable ? "library-file-delete-unavailable" : null,
        "data-testid": "library-remove-selected", onclick: () => void removeSelected() },
        t("librarySelection", { count: selected.size }), icon("trash", 16))
      : h("button", { type: "button", className: "button primary", disabled: saving || issue, "data-testid": "library-create-space", onclick: create }, icon("plus", 18), t("museSpace")));
    controls.toggleAttribute("data-selecting", selecting);
    if (!heading.contains(controls)) heading.append(controls);
    if (richPages() && !heading.contains(phoneActions)) heading.append(phoneActions);
    restoreFocus();
  }
  function draw() {
    const restoreFocus = keepFocus(page);
    page.setAttribute("aria-busy", String(saving || loading));
    drawControls();
    list.classList.toggle("spaces", section === "spaces");
    const checkbox = (row: Row) => selecting ? h("label", { className: "library-selection" },
      h("input", { type: "checkbox", checked: selected.has(row.id), disabled: saving || issue, "aria-label": t("librarySelectItem", { name: row.name }), "data-testid": `library-select-${row.id}`,
        onchange: (event: Event) => { if ((event.target as HTMLInputElement).checked) selected.add(row.id); else selected.delete(row.id); drawControls(); } })) : null;
    const card = (row: Row) => {
      if (spaceRow(row)) {
        const iconOnly = row.id === iconPreview && !row.missing && !hostAwayNow();
        const options = h("button", { type: "button", className: "icon-button", disabled: saving || issue, "aria-label": `${t("moreOptions")}: ${row.name}`, "data-testid": `library-space-menu-${row.id}`,
          onclick: () => menu(options, spaceActions(row, mutate)) }, icon("more", 18));
        if (richPages()) return h("article", { className: `library-space-card rich${row.missing ? " missing" : ""}` }, checkbox(row),
          h("button", { type: "button", className: "library-space-open", disabled: saving, "data-testid": `library-space-${row.id}`,
            onclick: () => { location.hash = spaceWorkbenchLink(libraryHash(), spaceHash(row.id)); } }, spacePreview(row, iconOnly),
            h("div", { className: "library-space-meta" }, iconOnly ? null : h("span", { className: "library-space-icon" }, row.missing ? icon("warning", 24) : spaceIcon(row, 36, 24)),
              h("span", {}, h("strong", {}, row.name), h("small", {}, row.missing ? t("spaceMissing") : `${t("librarySpaceKind")} · ${spaceWhen(row.modified)}`)))), options);
        return h("article", { className: `library-space-card${row.missing ? " missing" : ""}` }, checkbox(row),
          h("button", { type: "button", className: "library-space-open", disabled: saving, "data-testid": `library-space-${row.id}`,
            onclick: () => { location.hash = spaceWorkbenchLink(libraryHash(), spaceHash(row.id)); } },
            h("div", { className: "library-space-preview", "aria-hidden": "true" }, row.missing ? icon("warning", 36) : spaceIcon(row, 56, 36)),
            h("strong", {}, row.name), h("span", {}, row.missing ? t("spaceMissing") : row.description || t("spaceArtifact"))), options);
      }
      const thumb = h("span", { className: "library-file-thumb", "aria-hidden": "true" });
      if (row.category === "images" && row.path && row.size !== null && row.size <= 2 * 1024 * 1024) {
        const image = h("img", { src: fileURL(row.path), alt: "", loading: "lazy", decoding: "async" });
        image.addEventListener("error", () => { thumb.replaceChildren(icon("image", 24)); }, { once: true }); thumb.append(image);
      } else thumb.append(icon(row.missing ? "warning" : fileIcon(row.path ?? row.name), 24));
      const options = h("button", { type: "button", className: "icon-button", disabled: saving || issue, "aria-label": `${t("moreOptions")}: ${row.name}`, "data-testid": `library-item-menu-${row.id}`,
        onclick: () => menu(options, [
          ...(row.path ? [{ label: t("open"), icon: "file" as const, run: () => openFile(row.path!) }] : []),
          ...(section !== "system" && /\.(mp3|wav|m4a|aac|ogg|opus|flac)$/i.test(row.name) ? [{ label: t(row.category === "podcasts" ? "libraryUntagPodcast" : "libraryTagPodcast"),
            icon: "speaker" as const, testID: "library-tag-podcast", run: () => mutate(() => api(`/api/library/podcasts/${encodeURIComponent(row.id)}`,
              { method: "PUT", json: { expectedRevision: row.tagRevision, podcast: row.category !== "podcasts" } })) }] : []),
        ]) }, icon("more", 18));
      return h("div", { className: "library-file-row" }, checkbox(row),
        h("button", { type: "button", className: "library-file-open", disabled: saving || row.missing, "data-testid": `library-item-open-${row.id}`,
          onclick: () => { if (row.path) openFile(row.path); } }, thumb, h("span", { className: "library-file-name" }, h("strong", {}, row.name),
          h("small", {}, row.missing ? t("spaceMissing") : [row.path, row.modified ? relativeTime(row.modified) : ""].filter(Boolean).join(" - ")))), options);
    };
    list.replaceChildren(...rows.map(card));
    const recentRows = section === "spaces" && richPages() && !selecting && !(queries.get(section) ?? "").trim()
      ? rows.filter((row): row is Space => spaceRow(row) && !!row.modified && Date.now() - row.modified <= recentDays * dayMs).sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0)).slice(0, 3) : [];
    recent.hidden = !recentRows.length;
    recent.replaceChildren(...(recentRows.length ? [h("h2", { className: "library-subheading" }, t("libraryRecent")), h("div", { className: "library-item-list spaces" }, ...recentRows.map(card))] : []));
    if (!rows.length && !loading && !issue) list.append(h("p", { className: "muted library-empty", "data-testid": (queries.get(section) ?? "").trim() ? "library-no-matches" : "library-empty" },
      t((queries.get(section) ?? "").trim() ? "libraryNoMatches" : section === "spaces" ? "libraryEmptySpaces" : "libraryEmptyFiles")));
    continuation.replaceChildren(...(cursor ? [h("button", { type: "button", className: "button secondary", disabled: loading || saving || issue, "data-testid": "library-more",
      onclick: () => void load(true) }, t("libraryLoadMore", { count: rows.length, total }))] : []));
    restoreFocus();
  }
  async function load(append = false) {
    if (append && (loading || !cursor)) return;
    if (search) clearTimeout(searchTimer);
    const current = ++request;
    loading = true; issue = false;
    page.setAttribute("aria-busy", "true");
    if (section === "spaces" && !loaded) {
      controls.replaceChildren(...["select", "sort", "create"].map(kind => h("span", { className: `library-loading-control ${kind}`, "aria-hidden": "true" })));
      controls.toggleAttribute("data-selecting", selecting);
    if (!heading.contains(controls)) heading.append(controls);
    if (richPages() && !heading.contains(phoneActions)) heading.append(phoneActions);
    }
    continuation.querySelector<HTMLButtonElement>("button")?.setAttribute("disabled", "");
    const params = new URLSearchParams({ q: queries.get(section) ?? "", sort: sorts.get(section) ?? "modified", limit: "60" });
    if (section !== "spaces") params.set("category", section);
    if (append && cursor) params.set("cursor", cursor);
    const preview = !loaded && section === "spaces" ? pagePreview("library", t("previewLoading")) : undefined;
    status.replaceChildren(preview ? h("div", { "data-testid": "library-loading" }, preview.element)
      : h("p", { className: "dialog-progress", role: "status", "data-testid": "library-loading" },
      h("span", { className: "spinner", "aria-hidden": "true" }), t("personalLoading")));
    try {
      const [state, removal] = await Promise.all([
        api<Listing>(`${section === "spaces" ? "/api/spaces" : "/api/library"}?${params}`),
        section === "spaces" || section === "system" ? undefined : removalCapability(),
      ]);
      if (preview) await preview.finish();
      if (!here() || current !== request) return;
      const received = section === "spaces" ? state.spaces : state.items;
      if (state.available !== true || !Array.isArray(received) || !Number.isSafeInteger(state.total) || state.total < 0
        || state.nextCursor !== null && typeof state.nextCursor !== "string") throw new Error(t("personalDataInvalid"));
      if (!append || state.iconPreview !== undefined) iconPreview = state.iconPreview;
      rows = append ? [...rows, ...received] : received; total = state.total; cursor = state.nextCursor; capability = removal;
      const ids = new Set(rows.map(row => row.id)); for (const id of selected) if (!ids.has(id)) selected.delete(id);
      status.replaceChildren(); loaded = true; loading = false; draw();
    } catch (error) { if (here() && current === request) failure(error); }
    finally { if (current === request) { loading = false; if (here()) page.setAttribute("aria-busy", String(saving)); } }
  }
  drawControls(); void load();
}

function fitSpace(page: HTMLElement, canvas: HTMLElement, signal: AbortSignal) {
  const shell = page.closest(".app-shell");
  if (!shell || !document.documentElement.hasAttribute("data-safe-space")) return;
  const root = document.documentElement;
  let aware: HTMLIFrameElement | undefined;
  const measure = () => {
    if (!page.isConnected || signal.aborted) return;
    const bounds = page.parentElement!.getBoundingClientRect();
    const style = getComputedStyle(root);
    let top = parseFloat(style.getPropertyValue("--safe-top")) || 0, bottom = parseFloat(style.getPropertyValue("--safe-bottom")) || 0;
    const upper = [...shell.querySelectorAll(".app-menu-button, .app-avatar, .space-bar"), document.querySelector(".connection-pill:not(.in-label)")];
    for (const element of upper) {
      const rect = element?.getBoundingClientRect();
      if (rect?.height && rect.right > bounds.left && rect.left < bounds.right) {
        const origin = page.contains(element) ? page.getBoundingClientRect().top : bounds.top;
        top = Math.max(top, rect.bottom - origin + 8);
      }
    }
    const bar = shell.querySelector(".app-tabbar")?.getBoundingClientRect();
    if (bar?.height) bottom = Math.max(bottom, bounds.bottom - bar.top + 8);
    page.style.setProperty("--space-top", `${Math.ceil(top)}px`);
    page.style.setProperty("--space-bottom", `${Math.ceil(bottom)}px`);
    const fills = !!aware && canvas.contains(aware) && !canvas.querySelector(".kept-line, .space-asks:not([hidden]), .canvas-questions:not(:empty)");
    canvas.toggleAttribute("data-insets", fills);
    if (aware && canvas.contains(aware)) {
      const rect = aware.getBoundingClientRect();
      aware.contentWindow?.postMessage({ type: "ox-viewport", top: Math.max(0, Math.ceil(top + bounds.top - rect.top)),
        bottom: Math.max(0, Math.ceil(bottom + rect.bottom - bounds.bottom)) }, "*");
    }
  };
  window.addEventListener("message", event => {
    if (event.data?.type !== "ox-page" || event.data.viewport !== "insets") return;
    const frame = canvas.querySelector<HTMLIFrameElement>("iframe.canvas-frame");
    if (!frame || frame.contentWindow !== event.source) return;
    aware = frame;
    measure();
  }, { signal });
  const changes = new MutationObserver(measure), sizes = new ResizeObserver(measure);
  changes.observe(root, { attributes: true, attributeFilter: ["data-conn-pill", "data-no-tabbar", "data-desktop-shell", "data-keyboard"] });
  changes.observe(canvas, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  for (const element of [page, ...shell.querySelectorAll(".app-header, .app-tabbar, .app-avatar")]) sizes.observe(element, { box: "border-box" });
  window.visualViewport?.addEventListener("resize", measure, { signal });
  signal.addEventListener("abort", () => { changes.disconnect(); sizes.disconnect(); }, { once: true });
  measure();
}

/** `extra`: the app shell's own items (Edit in chat and placement moves, decision 0056) at the top of the Space's ⋯ menu. */
export function renderSpace(context: PageHost, id: string, discuss?: () => void, extra?: (space: Space) => MenuItem[]) {
  closeLibraryView();
  const version = generation, here = () => version === generation && context.main.isConnected;
  let saving = false, issue = false, request = 0, path: string | null | undefined;
  const page = h("div", { className: `muse-space-page${richPages() ? " rich" : ""}`, "data-testid": "space-page" });
  const heading = h("header", { className: "library-heading" }), status = h("div", { className: "library-status", "aria-live": "polite" });
  const canvas = h("div", { className: "muse-space-canvas", "data-testid": "space-canvas" });
  page.append(heading, status, canvas); context.main.replaceChildren(page);
  const lifetime = new AbortController();
  const view: LibraryView = { context, lifetime, refresh: () => void load(), busy: () => saving || issue };
  active = view;
  fitSpace(page, canvas, lifetime.signal);
  lifetime.signal.addEventListener("abort", watchHostAway(away => {
    if (view.portable || !away && canvas.querySelector(".kept-open")) refreshLibrary();
  }), { once: true });
  const tileAction = () => canvas.querySelector<HTMLButtonElement>(".kept-tile > button");
  function updateOpening() {
    const open = tileAction(), pending = !!view.portable?.opening, failure = view.portable?.failure;
    if (!open) return;
    open.hidden = pending;
    canvas.querySelector(".portable-error")?.remove();
    canvas.querySelector(".portable-opening")?.remove();
    open.textContent = t("open");
    if (pending) {
      open.after(h("span", { className: "dialog-progress portable-opening", role: "status" },
        h("span", { className: "spinner", "aria-hidden": "true" }), t("spOpening")));
    } else if (failure && open.classList.contains("kept-open") === failure.saved) {
      open.before(h("span", { className: "portable-error", role: "alert", "data-testid": "space-error" }, t(failure.reason)));
      open.textContent = t("museRetry");
    }
  }
  async function present(space: Space, saved: boolean) {
    const binding = view.portable;
    if (!binding || binding.opening || !here() || binding.fileId !== space.fileId || path !== space.entryPath) return;
    binding.failure = undefined;
    binding.opening = new AbortController();
    updateOpening();
    const signal = AbortSignal.any([lifetime.signal, binding.opening.signal]);
    let fromCopy = saved;
    try {
      const reason = await openPortable(space, fromCopy, signal);
      if (reason === "live" && here() && !signal.aborted && !hostAwayNow()) {
        fromCopy = false;
        await openPortable(space, fromCopy, signal);
      }
    } catch (error) {
      if (!here() || signal.aborted) return;
      const incomplete = error instanceof APIError && error.code === "page_asset_incomplete";
      const refused = error === "refused" || error instanceof Error && !(error instanceof APIError) && error.message === "refused";
      if (refused || incomplete) binding.failure = { saved: fromCopy, reason: incomplete ? "spAssetsFailed" : "spOpenFailed" };
      else showFailure(error);
    } finally {
      binding.opening = undefined;
      if (here() && view.portable === binding) updateOpening();
    }
  }
  const mutate: Mutation = async (work, saved) => {
    if (saving || issue) return;
    const focused = document.activeElement;
    clearInfoToasts(); saving = true; page.setAttribute("aria-busy", "true");
    heading.querySelectorAll<HTMLButtonElement>("button").forEach(control => { control.disabled = true; });
    status.replaceChildren(h("p", { className: "dialog-progress", role: "status" }, h("span", { className: "spinner", "aria-hidden": "true" }), t("dialogSubmitting")));
    try { await work(); if (here()) { if (saved) saved(); else await load(); } }
    catch (error) {
      const failureReason = error instanceof TypeError || error instanceof APIError && (error.status === 408 || error.status >= 500) ? new Error(t("libraryActionUnknown")) : error;
      if (here()) showFailure(failureReason); else failed(failureReason);
    }
    finally {
      saving = false;
      if (here()) {
        page.setAttribute("aria-busy", "false");
        heading.querySelectorAll<HTMLButtonElement>("button").forEach(control => { control.disabled = issue || !!canvas.querySelector('[data-testid="space-missing"]') && control.dataset.testid !== "space-menu"; });
        if (document.activeElement === document.body && !document.querySelector("dialog[open]")) returnFocus(focused);
      }
    }
  };
  const showFailure = (error: unknown) => { issue = true; status.replaceChildren(
    h("p", { className: "form-error", role: "alert", "data-testid": "space-error" }, describe(error)),
    h("button", { type: "button", className: "button secondary", "data-testid": "space-retry", onclick: () => void load() }, t("museRetry")));
    heading.querySelectorAll<HTMLButtonElement>("button").forEach(control => { control.disabled = true; });
  };
  async function load() {
    const current = ++request;
    issue = false; page.setAttribute("aria-busy", "true");
    status.replaceChildren(h("p", { className: "dialog-progress", role: "status", "data-testid": "space-loading" },
      h("span", { className: "spinner", "aria-hidden": "true" }), t("personalLoading")));
    try {
      const space = await api<Space & { portable?: boolean; portableVersion?: number }>(`/api/spaces/${id}`);
      if (!here() || current !== request) return;
      const previous = view.portable;
      const eligible = space.portable === true && space.id === id && !!space.entryPath && !space.missing && !space.dataGrants?.length && !space.connections?.length;
      const linked = eligible && space.portableVersion === 3;
      const portable = eligible && portableViewer() && location.hash === spaceHash(id);
      if (previous && (!portable || previous.fileId !== space.fileId || path !== space.entryPath)) {
        previous.opening?.abort();
        view.portable = undefined;
      }
      if (portable) view.portable ??= { id, fileId: space.fileId };
      const options = h("button", { type: "button", className: "icon-button library-options", "aria-label": t("moreOptions"), "data-testid": "space-menu",
        onclick: () => menu(options, spaceActions(space, mutate, () => { location.hash = libraryHash(); })) }, icon("more"));
      const restoreFocus = keepFocus(heading);
      const manage = () => manageSpace(space.id, () => void load());
      const reload = () => {
        if (portable) void present(space, hostAwayNow());
        else if (space.entryPath) canvas.replaceChildren(fileEmbed(space.entryPath, space.name, space.id, linked));
      };
      if (richPages()) {
        // Muse's space bar: side chat, name, a menu and close; the page fills the rest.
        const more: HTMLButtonElement = h("button", { type: "button", className: "icon-button", "aria-label": t("moreOptions"), "data-testid": "space-menu",
          onclick: () => menu(more, [
            ...(extra?.(space) ?? []),
            ...(space.missing ? [] : [{ label: t("spManage"), icon: "gear" as const, testID: "space-manage", run: manage, separatorBefore: !!extra }, { label: t("pageReload"), icon: "reload" as const, testID: "space-refresh", run: reload }]),
            // The app shell's Move and Hide place the Space, so its older Pin/Unpin is left out.
            ...spaceActions(space, mutate, () => { location.hash = libraryHash(); }).filter(item => !extra || item.testID !== "space-menu-pin")]) }, icon("more"));
        heading.className = "space-bar";
        heading.replaceChildren(...(discuss ? [h("button", { type: "button", className: "icon-button", "aria-label": t("discoveryOpenSide"), "data-testid": "space-discuss", onclick: discuss }, icon("sidebar", 20))] : []),
          h("h1", { "data-testid": "space-title" }, space.name), more,
          h("a", { href: libraryHash(), className: "icon-button", "aria-label": t("close"), "data-testid": "space-close", onclick: (event: Event) => {
            // Close dismisses the Space: step back to the list it came from, or replace this entry, so Back doesn't reopen it.
            event.preventDefault();
            if (cameFrom === libraryHash() && !offlineShell()) history.back(); else location.replace(libraryHash());
          } }, icon("close")));
      } else heading.replaceChildren(h("a", { href: libraryHash(), className: "icon-button", "aria-label": t("librarySpaces"), "data-testid": "space-back",
        onclick: (event: Event) => { (event.currentTarget as HTMLAnchorElement).href = spaceWorkbenchLink(spaceHash(id), libraryHash()); } }, icon("back")),
        h("h1", { "data-testid": "space-title" }, space.name), h("div", { className: "library-controls" },
          h("button", { type: "button", className: "button secondary", disabled: space.missing, "data-testid": "space-manage", onclick: () => manageSpace(space.id, () => {
            const restore = heading.contains(document.activeElement);
            heading.querySelectorAll<HTMLButtonElement>("button").forEach(button => { button.disabled = true; });
            void load().then(() => {
              if (!restore || !here() || document.activeElement !== document.body || document.querySelector("dialog[open]")) return;
              const control = heading.querySelector<HTMLButtonElement>('[data-testid="space-manage"]');
              (control && !control.disabled ? control : status.querySelector<HTMLButtonElement>('[data-testid="space-retry"]'))?.focus({ preventScroll: true });
            });
          }) }, t("spManage")),
          h("button", { type: "button", className: "icon-button library-options", "aria-label": t("pageReload"), disabled: space.missing, "data-testid": "space-refresh",
            onclick: reload }, icon("reload")), options));
      status.replaceChildren();
      restoreFocus();
      if (portable && space.entryPath) {
        const first = path === undefined, saved = hostAwayNow();
        path = space.entryPath;
        page.dataset.path = path;
        if (saved) {
          const tile = await keptPageTile(path);
          if (!here() || current !== request || !hostAwayNow()) return;
          canvas.replaceChildren(tile?.space === id && keptRunsInApp(tile)
            ? appTile(space.name, tile.at, tile.mark, () => void present(space, true))
            : keptTile(space.name, hostLine(), true));
        } else {
          pageShown(path);
          const tile = keptTile(space.name, t("spReadOnly"), false);
          tile.querySelector(".kept-tile-mark")?.replaceChildren(spaceIcon(space, 48, 28));
          tile.append(h("button", { type: "button", className: "button primary", "data-testid": "portable-open",
            onclick: () => void present(space, false) }, t("open")));
          canvas.replaceChildren(tile);
        }
        if (first && !saved && !document.hidden) void present(space, false);
        else updateOpening();
      } else if (previous || path !== space.entryPath || !hostAwayNow() &&
        (canvas.querySelector(".kept-open") || linked !== !!canvas.firstElementChild?.hasAttribute("data-linked"))) {
        path = space.entryPath; page.dataset.path = path ?? "";
        canvas.replaceChildren(path ? fileEmbed(path, space.name, space.id, linked) : h("div", { className: "space-missing", "data-testid": "space-missing" },
          icon("warning", 32), h("h2", {}, t("spaceMissing")), h("p", {}, t("spaceMissingBody")),
          h("button", { type: "button", className: "button secondary", "data-testid": "space-rebind", onclick: () => void editSpace(space).catch(failed) }, t("spaceEdit"))));
      } else if (path && canvas.firstElementChild instanceof HTMLElement && canvas.firstElementChild.dataset.title !== space.name) {
        canvas.firstElementChild.dataset.title = space.name;
      }
    } catch (error) {
      if (here() && current === request) {
        view.portable?.opening?.abort();
        showFailure(error);
      }
    }
    finally { if (here() && current === request) page.setAttribute("aria-busy", String(saving)); }
  }
  void load();
}

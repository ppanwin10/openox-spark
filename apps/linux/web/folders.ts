import { api, APIError, ask, failed, menu, sheet, toast } from "./client";
import { h, icon } from "./dom";
import { locale, spacedLatin, t } from "./i18n";
import type { BrowserReview } from "./browser-settings";

type Folder = { id: string; name: string; display: string; access: "readOnly" | "readWrite"; commands?: boolean };
type Browse = { path: string; parent: string | null; shareable: boolean; folders: { name: string; path: string }[]; review?: BrowserReview; target?: string };
type List = { folders: Folder[]; commands?: boolean; /** Decision 0298: commands that only look, and everyday work there, run without asking. */ quietCommands?: boolean; review?: BrowserReview };
type Options = { live(): boolean; refresh(): void; deviceNames(): Promise<string[]>; current?(scope: BrowserReview["scope"]): boolean };
const listPath = "/api/folders?review=1";
const direct = { live: true, redirect: "error", cache: "no-store" } as const;
const validPath = (path: string) => typeof path === "string" && path.startsWith("~/") && !/^~\/library(\/|$)/i.test(path) &&
  path.slice(2).split("/").every(part => part && part.trim() === part && !part.startsWith(".") && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]/u.test(part));

function validList(list: List, options: Options) {
  return !!list?.review?.scope && options.current?.(list.review.scope) && /^[a-f0-9]{64}$/.test(list.review.revision) &&
    typeof list.commands === "boolean" && Array.isArray(list.folders) && list.folders.length <= 20 &&
    list.folders.every(row => !!row?.id && validPath(row.display) && row.display.split("/").at(-1) === row.name &&
      (row.access === "readOnly" || row.access === "readWrite") && row.commands === (list.commands && row.access === "readWrite")) &&
    new Set(list.folders.map(row => row.id)).size === list.folders.length && new Set(list.folders.map(row => row.display)).size === list.folders.length;
}

function reviewedFolders(page: HTMLElement, list: List, review: BrowserReview, options: Options) {
  const active = () => options.live() && page.isConnected && options.current?.(review.scope);
  const read = async (path: string, signal?: AbortSignal) => {
    if (!active() || path !== "~" && !validPath(path)) throw new Error(t("folderReadFailed"));
    const result = await api<Browse>("/api/folders/browse?review=1&path=" + encodeURIComponent(path), { ...direct,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000) });
    if (!active() || result.review?.revision !== review.revision || !options.current?.(result.review.scope) ||
        result.path !== path || result.parent !== (path === "~" ? null : path.slice(0, path.lastIndexOf("/"))) ||
        !Array.isArray(result.folders) || !result.folders.every(row => validPath(row.path) && !row.name.includes("/") && row.path === `${path}/${row.name}`) ||
        typeof result.shareable !== "boolean" || result.shareable && (path === "~" || !result.target || !/^[a-f0-9]{64}$/.test(result.target)))
      throw new Error(t("folderReadFailed"));
    return result;
  };
  const hold = () => {
    page.setAttribute("data-folder-hold", "");
    page.inert = true;
  };
  const refresh = () => {
    page.inert = false;
    page.removeAttribute("data-folder-hold");
    if (options.live() && page.isConnected) options.refresh();
  };
  const problem = (sent: boolean) => {
    if (!page.isConnected) return;
    page.inert = false;
    const check = h("button", { type: "button", className: "button secondary", "data-testid": "folder-check", onclick: refresh }, t("feedCheckRun"));
    page.replaceChildren(h("div", { className: "folder-read-error" }, h("p", { role: "alert" }, t(sent ? "pfDefaultSaveUnknown" : "foldersUnavailable")), check));
    check.focus();
  };
  const change = async (access: Folder["access"] | "stop", folder?: Folder, selected?: Browse) => {
    if (access === folder?.access) return false;
    hold();
    let sent = false;
    try {
      if (!active()) throw new Error(t("foldersUnavailable"));
      const display = folder?.display ?? selected?.path;
      if (!display) throw new Error(t("folderReadFailed"));
      const removing = access === "stop";
      const place = removing ? undefined : selected ?? await read(display);
      if (!active() || !removing && !place?.target) throw new Error(t("folderReadFailed"));
      const title = t(removing ? "folderStop" : access === "readOnly" ? "folderReadOnly" : "folderReadWrite");
      const hint = t(removing ? "folderStopAccess" : access === "readWrite" && list.commands ? "folderEditCommands" : "folderScope");
      const confirm = t(removing ? "folderStop" : folder ? "save" : "folderShareThis");
      if (await ask({ title, message: `${display}\n\n${hint}`, confirm, destructive: removing, testID: "folder-confirm" }) !== "confirm") {
        if (!selected) refresh();
        return false;
      }
      if (!active()) throw new Error(t("foldersUnavailable"));
      const fields = folder ? { id: folder.id } : { path: display };
      sent = true;
      const saved = await api<List>(listPath, { ...direct, method: "PATCH", signal: AbortSignal.timeout(15_000),
        json: { review, confirm: true, ...fields, access, target: place?.target } });
      if (!active() || !validList(saved, options) || saved.review?.revision === review.revision) throw new Error(t("pfDefaultSaveUnknown"));
      const current = await api<List>(listPath, { ...direct, signal: AbortSignal.timeout(12_000) });
      const found = current.folders?.find(row => row.display === display);
      if (!active() || !validList(current, options) || current.review?.revision !== saved.review?.revision ||
          (removing ? !!found : found?.access !== access || folder && found.id !== folder.id)) throw new Error(t("pfDefaultSaveUnknown"));
      toast(t("saved"));
      refresh();
    } catch { problem(sent); }
    return true;
  };
  return { read, change, hold, refresh, shared: (path: string) => list.folders.some(folder => folder.display === path) };
}

/** Rich pages, folder access gate: Settings → Folders, the folders on this computer the agent may read (and, if allowed, save into). With the coding gate (decision 0096) it also says where it may run commands,
 * and that every device paired with this computer may ask for that (the plan's "who may ask": one Profile, so no device is left out of the sentence). */
export async function foldersSettings(options: Options) {
  const list = options.current ? await api<List>(listPath, { ...direct, signal: AbortSignal.timeout(12_000) }) : await api<List>("/api/folders");
  if (options.current && !validList(list, options)) throw new Error(t("foldersUnavailable"));
  const { folders, commands } = list;
  const names = commands ? await options.deviceNames().catch(() => options.current ? null : []) : [];
  if (!options.live()) return null;
  const page = h("div", { className: "skills-settings folders-settings", "data-testid": "folders-settings", "data-checked-folders": !!options.current });
  const checked = options.current && list.review ? reviewedFolders(page, list, list.review, options) : undefined;
  const setAccess = (folder: Folder, access: Folder["access"]) => checked ? checked.change(access, folder)
    : api("/api/folders", { method: "POST", json: { path: folder.display, access } }).then(() => { toast(t("saved")); options.refresh(); }, failed);
  const row = (folder: Folder) => {
    const more = h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${folder.name}`, title: t("moreOptions"), "data-testid": "folder-menu",
      onclick: () => menu(more, [
        { label: t("folderReadOnly"), checked: folder.access === "readOnly", testID: "folder-read-only", run: () => void setAccess(folder, "readOnly") },
        { label: t("folderReadWrite"), checked: folder.access === "readWrite", testID: "folder-read-write", run: () => void setAccess(folder, "readWrite") },
        { label: t("folderStop"), icon: "trash", destructive: true, separatorBefore: true, testID: "folder-stop", run: async () => {
          if (checked) return checked.change("stop", folder);
          if (await ask({ title: t("folderStopTitle", { name: folder.name }), message: t("folderStopBody"), confirm: t("folderStop"), destructive: true }) !== "confirm") return;
          await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: "DELETE" }).then(options.refresh, failed);
        } }]) });
    return h("div", { className: "permission-row folder-row", "data-testid": "folder-row", "data-folder": folder.id },
      icon("folder", 18), h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, folder.name),
        h("small", {}, `${folder.display} · ${t(folder.access === "readOnly" ? "folderReadOnly" : "folderReadWrite")}${folder.commands ? ` · ${t("folderCommands")}` : ""}`)), more);
  };
  page.append(
    h("div", { className: "skills-head" },
      ...commands ? [h("div", { className: "intro-group" }, h("p", { className: "settings-intro" }, t(checked ? "folderScope" : "foldersBody")), h("p", { className: "settings-intro", "data-testid": "folders-commands-note" }, t(checked ? "folderCommandsScope" : list.quietCommands ? "foldersCommandsQuietBody" : "foldersCommandsBody")),
        names === null ? h("p", { role: "alert" }, t("folderDevicesUnavailable")) : names.length ? h("p", { className: "settings-intro", "data-testid": "folders-commands-devices" }, spacedLatin(t("foldersCommandsDevices", { names: new Intl.ListFormat(locale === "zh-Hans" ? "zh-CN" : "en-GB", { type: "conjunction" }).format(names) }))) : null)]
        : [h("p", { className: "settings-intro" }, t(checked ? "folderScope" : "foldersBody"))],
      h("div", { className: "setting-actions" }, h("button", { type: "button", className: "button primary small", "data-testid": "folder-add", onclick: () => pickFolder(options.refresh, !!commands, checked, list.quietCommands) }, icon("plus", 16), h("span", {}, t("folderAdd"))))),
    h("section", { className: "permission-page permission-section skills-section", "data-testid": "folders-section" }, h("h3", {}, t("foldersShared")),
      h("div", { className: "permission-card" }, ...folders.length ? folders.map(row) : [h("div", { className: "permission-row" }, h("small", { "data-testid": "folders-empty" }, t("foldersEmpty")))])));
  return page;
}

function pickFolder(refresh: () => void, commands = false, checked?: ReturnType<typeof reviewedFolders>, quiet = false) {
  let access: Folder["access"] = "readOnly", current: Browse | undefined, saving = false, version = 0;
  const lifetime = new AbortController();
  checked?.hold();
  const view = sheet({ testID: "folder-picker", className: "folder-picker", label: t("folderAdd"),
    canClose: () => !saving, onClose: () => { lifetime.abort(); if (!saving) checked?.refresh(); } });
  view.dialog.toggleAttribute("data-checked-folders", !!checked);
  const list = h("div", { className: "permission-card folder-list", "data-testid": "folder-list" });
  const where = h("strong", { className: "folder-where", "data-testid": "folder-where", "aria-live": "polite" });
  const hint = h("p", { className: "muted small", hidden: true }, t("folderChooseChild"));
  const up = h("button", { type: "button", className: "icon-button", "aria-label": t("back"), title: t("back"), "data-testid": "folder-up" }, icon("back", 18)) as HTMLButtonElement;
  const choice = (value: Folder["access"], label: string) => h("label", { className: "folder-access" },
    h("input", { type: "radio", name: "folder-access", value, checked: value === access, "data-testid": `folder-access-${value}`, onchange: () => { access = value; } }), h("span", {}, label));
  const share = h("button", { type: "button", className: "button primary", disabled: true, "data-testid": "folder-share", onclick: async () => {
    if (!current || saving || !view.open()) return;
    const { path } = current;
    saving = true;
    share.disabled = true;
    body.inert = true;
    try {
      if (checked) {
        if (await checked.change(access, undefined, current)) view.close();
        return;
      }
      await api("/api/folders", { method: "POST", json: { path, access } }); toast(t("folderShared", { name: path })); view.close(); refresh();
    }
    catch (error) { failed(error); }
    finally { saving = false; body.inert = false; share.disabled = false; }
  } }, t("folderShareThis")) as HTMLButtonElement;
  const open = async (path: string) => {
    if (saving || !view.open()) return;
    current = undefined;
    if (checked) {
      access = "readOnly";
      for (const radio of body.querySelectorAll<HTMLInputElement>('input[name="folder-access"]')) radio.checked = radio.value === access;
    }
    const read = ++version;
    share.disabled = hint.hidden = true;
    up.disabled = path === "~";
    up.onclick = () => { if (path !== "~") void open(path.slice(0, path.lastIndexOf("/"))); };
    where.textContent = t("personalLoading");
    list.replaceChildren();
    try {
      const result = checked ? await checked.read(path, lifetime.signal) :
        await api<Browse>(`/api/folders/browse?path=${encodeURIComponent(path)}`, { signal: lifetime.signal, live: true });
      if (!view.open() || read !== version) return;
      if (result.path !== path || !Array.isArray(result.folders)) throw new Error(t("personalDataInvalid"));
      where.textContent = path === "~" ? t("folderHome") : path;
      up.disabled = !result.parent;
      up.onclick = () => { if (result.parent) void open(result.parent); };
      list.replaceChildren(...result.folders.length ? result.folders.map(folder => h("button", { type: "button", className: "permission-row folder-entry", "data-testid": "folder-entry", "data-name": folder.name,
        onclick: () => void open(folder.path) }, icon("folder", 18), h("span", { className: "permission-row-title" }, folder.name), icon("chevron", 14)))
        : [h("div", { className: "permission-row" }, h("small", {}, t("folderNoSubfolders")))]);
      const shared = checked?.shared(path);
      if (result.shareable === true && path !== "~" && !shared) { current = result; share.disabled = false; }
      else { hint.textContent = t(shared ? "folderAlreadyShared" : "folderChooseChild"); hint.hidden = false; }
    } catch (error) {
      if (!view.open() || read !== version) return;
      where.textContent = path === "~" ? t("folderHome") : path;
      const retry = h("button", { type: "button", className: "button secondary", "data-testid": "folder-retry", onclick: () => void open(path) }, t("museRetry"));
      list.replaceChildren(h("div", { className: "folder-read-error" },
        h("p", { role: "alert", className: "form-error" }, t(error instanceof APIError && error.status === 403 ? "filesFolderDenied" : "folderReadFailed")), retry));
      retry.focus();
    }
  };
  const body = h("div", { className: "sheet-body folder-picker-body" }, h("div", { className: "folder-path" }, up, where), list, hint,
    h("div", { className: "folder-access-group", role: "radiogroup", "aria-label": t("folderAccess") }, choice("readOnly", t("folderReadOnlyHint")), choice("readWrite", t(commands ? checked ? "folderEditOption" : quiet ? "folderReadWriteCommandsQuietHint" : "folderReadWriteCommandsHint" : "folderReadWriteHint"))),
    h("div", { className: "folder-actions" }, share));
  view.dialog.replaceChildren(
    h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("folderAdd")),
      h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), onclick: () => void view.attempt() }, icon("close", 20)))), body);
  void open("~");
}

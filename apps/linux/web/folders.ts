import { api, ask, failed, menu, sheet, toast } from "./client";
import { h, icon } from "./dom";
import { locale, spacedLatin, t } from "./i18n";

type Folder = { id: string; name: string; display: string; access: "readOnly" | "readWrite"; mount: string; commands?: boolean };
type Browse = { path: string; parent: string | null; folders: { name: string; path: string }[] };

/** Rich pages, folder access gate: Settings → Folders, the folders on this computer the agent may read (and, if allowed, save into). With the coding gate (decision 0096) it also says where it may run commands,
 * and that every device paired with this computer may ask for that (the plan's "who may ask": one Profile, so no device is left out of the sentence). */
export async function foldersSettings(options: { live(): boolean; refresh(): void; deviceNames(): Promise<string[]> }) {
  const { folders, commands } = await api<{ folders: Folder[]; commands?: boolean }>("/api/folders");
  const names = commands ? await options.deviceNames().catch(() => []) : [];
  if (!options.live()) return null;
  const setAccess = (folder: Folder, access: Folder["access"]) => api("/api/folders", { method: "POST", json: { path: folder.display, access } }).then(() => { toast(t("saved")); options.refresh(); }, failed);
  const row = (folder: Folder) => {
    const more = h("button", { type: "button", className: "icon-button", "aria-label": `${t("moreOptions")}: ${folder.name}`, title: t("moreOptions"), "data-testid": "folder-menu",
      onclick: () => menu(more, [
        { label: t("folderReadOnly"), checked: folder.access === "readOnly", testID: "folder-read-only", run: () => void setAccess(folder, "readOnly") },
        { label: t("folderReadWrite"), checked: folder.access === "readWrite", testID: "folder-read-write", run: () => void setAccess(folder, "readWrite") },
        { label: t("folderStop"), icon: "trash", destructive: true, separatorBefore: true, testID: "folder-stop", run: async () => {
          if (await ask({ title: t("folderStopTitle", { name: folder.name }), message: t("folderStopBody"), confirm: t("folderStop"), destructive: true }) !== "confirm") return;
          await api(`/api/folders/${encodeURIComponent(folder.id)}`, { method: "DELETE" }).then(options.refresh, failed);
        } }]) });
    return h("div", { className: "permission-row folder-row", "data-testid": "folder-row", "data-folder": folder.id },
      icon("folder", 18), h("span", { className: "permission-row-text" }, h("span", { className: "permission-row-title" }, folder.name),
        h("small", {}, `${folder.display} · ${t(folder.access === "readOnly" ? "folderReadOnly" : "folderReadWrite")}${folder.commands ? ` · ${t("folderCommands")}` : ""}`)), more);
  };
  return h("div", { className: "skills-settings folders-settings", "data-testid": "folders-settings" },
    h("div", { className: "skills-head" },
      ...commands ? [h("div", { className: "intro-group" }, h("p", { className: "settings-intro" }, t("foldersBody")), h("p", { className: "settings-intro", "data-testid": "folders-commands-note" }, t("foldersCommandsBody")),
        names.length ? h("p", { className: "settings-intro", "data-testid": "folders-commands-devices" }, spacedLatin(t("foldersCommandsDevices", { names: new Intl.ListFormat(locale === "zh-Hans" ? "zh-CN" : "en-GB", { type: "conjunction" }).format(names) }))) : null)]
        : [h("p", { className: "settings-intro" }, t("foldersBody"))],
      h("div", { className: "setting-actions" }, h("button", { type: "button", className: "button primary small", "data-testid": "folder-add", onclick: () => pickFolder(options.refresh, !!commands) }, icon("plus", 16), h("span", {}, t("folderAdd"))))),
    h("section", { className: "permission-page permission-section skills-section", "data-testid": "folders-section" }, h("h3", {}, t("foldersShared")),
      h("div", { className: "permission-card" }, ...folders.length ? folders.map(row) : [h("div", { className: "permission-row" }, h("small", { "data-testid": "folders-empty" }, t("foldersEmpty")))])));
}

function pickFolder(refresh: () => void, commands = false) {
  let access: Folder["access"] = "readOnly", current = "~";
  const view = sheet({ testID: "folder-picker", className: "folder-picker", label: t("folderAdd") });
  const list = h("div", { className: "permission-card folder-list", "data-testid": "folder-list" });
  const where = h("strong", { className: "folder-where", "data-testid": "folder-where" });
  const up = h("button", { type: "button", className: "icon-button", "aria-label": t("back"), title: t("back"), "data-testid": "folder-up" }, icon("back", 18)) as HTMLButtonElement;
  const choice = (value: Folder["access"], label: string) => h("label", { className: "folder-access" },
    h("input", { type: "radio", name: "folder-access", value, checked: value === access, "data-testid": `folder-access-${value}`, onchange: () => { access = value; } }), h("span", {}, label));
  const share = h("button", { type: "button", className: "button primary", "data-testid": "folder-share", onclick: async () => {
    share.disabled = true;
    try { await api("/api/folders", { method: "POST", json: { path: current, access } }); toast(t("folderShared", { name: current })); view.close(); refresh(); }
    catch (error) { failed(error); } finally { share.disabled = false; }
  } }, t("folderShareThis")) as HTMLButtonElement;
  const open = async (path: string) => {
    try {
      const result = await api<Browse>(`/api/folders/browse?path=${encodeURIComponent(path)}`);
      current = result.path; where.textContent = result.path === "~" ? t("folderHome") : result.path; up.disabled = !result.parent; up.onclick = () => { if (result.parent) void open(result.parent); };
      list.replaceChildren(...result.folders.length ? result.folders.map(folder => h("button", { type: "button", className: "permission-row folder-entry", "data-testid": "folder-entry", "data-name": folder.name,
        onclick: () => void open(folder.path) }, icon("folder", 18), h("span", { className: "permission-row-title" }, folder.name), icon("chevron", 14)))
        : [h("div", { className: "permission-row" }, h("small", {}, t("folderNoSubfolders")))]);
    } catch (error) { failed(error); }
  };
  view.dialog.replaceChildren(
    h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("folderAdd")),
      h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), onclick: () => view.close() }, icon("close", 20)))),
    h("div", { className: "sheet-body folder-picker-body" }, h("div", { className: "folder-path" }, up, where), list,
      h("div", { className: "folder-access-group", role: "radiogroup", "aria-label": t("folderAccess") }, choice("readOnly", t("folderReadOnlyHint")), choice("readWrite", t(commands ? "folderReadWriteCommandsHint" : "folderReadWriteHint"))),
      h("div", { className: "folder-actions" }, share)));
  void open(current);
}

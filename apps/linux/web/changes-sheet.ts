import { api, sheet } from "./client";
import { h, icon } from "./dom";
import { t } from "./i18n";

/** Decision 0108: what the agent changed in the shared git folders this chat's commands ran in: the files git lists, and one file's diff, read from the Host when the sheet opens and again while a command works. Nothing is kept. */
export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
export interface ChangeFile { path: string; status: ChangeStatus; added?: number; deleted?: number; binary?: true; from?: string }
export interface FolderChanges { id: string; folder: string; git: boolean; files: ChangeFile[]; more: number; partial?: true; error?: "timedOut" | "failed" }
export interface ChangesView { now: number; folders: FolderChanges[] }
interface Diff { path: string; binary: boolean; cut: boolean; text: string }

/** How many files the folders say changed (the ones listed and the ones left out), for the card's button. */
export const changedFiles = (view: ChangesView | null) => view ? view.folders.reduce((total, folder) => total + folder.files.length + folder.more, 0) : 0;

const refreshMs = 2_000;
const words: Record<ChangeStatus, "changeModified" | "changeAdded" | "changeDeleted" | "changeRenamed" | "changeUntracked" | "changeConflict"> = {
  modified: "changeModified", added: "changeAdded", deleted: "changeDeleted", renamed: "changeRenamed", untracked: "changeUntracked", conflict: "changeConflict" };
type Kind = "meta" | "hunk" | "add" | "del" | "ctx";
/** A unified diff as lines with what each is: the lines before the first hunk are the file's header, and in a hunk a + or a - is an addition or a removal whatever follows it. */
function kinds(text: string) {
  let inHunk = false;
  return text.split("\n").map((line, index, all): { line: string; kind: Kind } | undefined => {
    if (index === all.length - 1 && line === "") return undefined;
    if (line.startsWith("@@")) { inHunk = true; return { line, kind: "hunk" }; }
    if (!inHunk || line.startsWith("\\")) return { line, kind: "meta" };
    return { line, kind: line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx" };
  }).filter((item): item is { line: string; kind: Kind } => !!item);
}

export interface ChangesSheet { close(): void;
  /** Read again now: the card says that its commands changed state (one may have started and ended between two of the sheet's own readings, and the last files a command writes come at its end). */
  refresh(): void }
/** A path as the folders it is in and its name; the slash that ends a repository inside the folder stays with the name. */
function split(path: string) {
  const bare = path.endsWith("/") ? path.slice(0, -1) : path, slash = bare.lastIndexOf("/");
  return { dir: bare.slice(0, slash + 1), name: path.slice(slash + 1) };
}
/** `running` says whether a command still works (the list is read again every two seconds while it does); `onClose` is told when the sheet has gone. */
export function openChangesSheet(options: { chat: number; running(): boolean; onClose?(): void }): ChangesSheet {
  type Shown = { folder: string; file: ChangeFile };
  let view: ChangesView | null = null, failed = false, loading = false, again = false, closed = false, open: Shown | undefined, diff: Diff | undefined, diffFailed = false, listScroll = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  const panel = sheet({ testID: "changes-sheet", className: "product-panel changes-sheet", label: t("changesTitle"), onClose: () => { closed = true; clearInterval(timer); options.onClose?.(); } });
  const title = h("h2", { className: "product-panel-heading", "data-testid": "changes-title" }, t("changesTitle"));
  const back = h("button", { type: "button", className: "button secondary small changes-back", hidden: true, "data-testid": "changes-back", onclick: () => leave(true) }, icon("back", 16), t("changeBack")) as HTMLButtonElement;
  const copy = h("button", { type: "button", className: "icon-button changes-copy", hidden: true, "aria-label": t("changeCopy"), title: t("changeCopy"), "data-testid": "changes-copy" }, icon("copy", 18)) as HTMLButtonElement;
  const close = h("button", { type: "button", className: "icon-button", "aria-label": t("changesClose"), "data-testid": "changes-close", onclick: () => panel.close() }, icon("close", 18)) as HTMLButtonElement;
  const list = h("div", { className: "changes-list", "data-testid": "changes-list" });
  const pre = h("pre", { className: "change-diff", tabindex: "0", "data-testid": "change-diff" });
  const note = h("p", { className: "change-diff-note", "data-testid": "change-diff-note" });
  const retry = h("button", { type: "button", className: "button secondary small", hidden: true, "data-testid": "change-diff-retry", onclick: () => { if (open) { diff = undefined; back.focus(); void showDiff(open); } } }, t("changesRetry")) as HTMLButtonElement;
  const reader = h("div", { className: "changes-reader", hidden: true }, pre, note, retry);
  const body = h("div", { className: "product-panel-body changes-body", "data-testid": "changes-body" }, list, reader);
  panel.dialog.replaceChildren(h("div", { className: "product-panel-head" }, back, title, copy, close), body);

  copy.onclick = () => {
    void navigator.clipboard?.writeText(diff?.text ?? "").then(() => {
      copy.replaceChildren(icon("check", 18)); copy.setAttribute("aria-label", t("copied")); copy.dataset.copied = "true";
      setTimeout(() => { copy.replaceChildren(icon("copy", 18)); copy.setAttribute("aria-label", t("changeCopy")); delete copy.dataset.copied; }, 1_500);
    }, () => {});
  };

  const rowFor = (folder: string, path: string) => [...list.querySelectorAll<HTMLElement>(".change-row")].find(row => row.dataset.folder === folder && row.dataset.path === path);
  function countText(file: ChangeFile) { return file.binary || file.added === undefined ? undefined : `+${file.added} −${file.deleted ?? 0}`; }
  function rowOf(folder: FolderChanges, file: ChangeFile) {
    const word = t(words[file.status]);
    const label = file.binary || file.added === undefined ? t("changeRowNameNoCounts", { path: file.path, word }) : t("changeRowName", { path: file.path, word, added: file.added, deleted: file.deleted ?? 0 });
    const { dir, name } = split(file.path);
    const counts = countText(file);
    const row = h("button", { type: "button", className: "change-row", "data-testid": "change-row", "data-status": file.status, "data-folder": folder.id, "data-path": file.path, "aria-label": label, onclick: () => enter(folder.id, file) },
      h("span", { className: "change-status", "data-testid": "change-status" }, word),
      h("span", { className: "change-where" },
        h("span", { className: "change-path", "data-testid": "change-path" }, h("span", { className: "change-dir", "data-testid": "change-dir" }, dir), h("span", { className: "change-name", "data-testid": "change-name" }, name)),
        file.from ? h("span", { className: "change-from", "data-testid": "change-from" }, t("changeRenamedFrom", { from: file.from })) : ""),
      counts ? h("span", { className: "change-counts", "data-testid": "change-counts" }, h("span", { className: "change-added" }, `+${file.added}`), " ", h("span", { className: "change-deleted" }, `−${file.deleted ?? 0}`)) : "");
    return row;
  }
  function drawList() {
    // A person moving through the list by keyboard keeps their place when it is drawn again, and one who pressed Try again finds the focus on what came of it.
    const held = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset : undefined;
    const placed = held?.path !== undefined && held.folder !== undefined ? { folder: held.folder, path: held.path } : undefined;
    const retried = held?.testid === "changes-retry";
    const parts: Node[] = [];
    if (failed && !view) parts.push(h("div", { className: "changes-note", "data-testid": "changes-error" }, h("p", {}, t("changesError")), h("button", { type: "button", className: "button secondary small", "data-testid": "changes-retry", onclick: () => void load() }, t("changesRetry"))));
    for (const folder of view?.folders ?? []) {
      const section = h("section", { className: "changes-folder", "data-testid": "changes-folder" });
      section.append(h("p", { className: "changes-where", "data-testid": "changes-where" }, t("changesWhere", { folder: folder.folder })));
      if (folder.error) section.append(h("div", { className: "changes-note", "data-testid": "changes-error" }, h("p", {}, t("changesError")), h("button", { type: "button", className: "button secondary small", "data-testid": "changes-retry", onclick: () => void load() }, t("changesRetry"))));
      else if (!folder.git) section.append(h("p", { className: "changes-note", "data-testid": "changes-not-repo" }, t("changesNotRepo")));
      else if (!folder.files.length) section.append(h("p", { className: "changes-note", "data-testid": "changes-empty" }, t("changesEmpty")));
      else {
        for (const file of folder.files) section.append(rowOf(folder, file));
        if (folder.partial) section.append(h("p", { className: "changes-more", "data-testid": "changes-more" }, t("changesMoreUnknown")));
        else if (folder.more) section.append(h("p", { className: "changes-more", "data-testid": "changes-more" }, folder.more === 1 ? t("changesMoreOne") : t("changesMore", { n: folder.more })));
      }
      parts.push(section);
    }
    if (view && !view.folders.length) parts.push(h("p", { className: "changes-note", "data-testid": "changes-empty" }, t("changesEmpty")));
    list.replaceChildren(...parts);
    if (placed && !list.hidden) rowFor(placed.folder, placed.path)?.focus({ preventScroll: true });
    else if (retried && !list.hidden) (list.querySelector<HTMLElement>("[data-testid=changes-retry]") ?? list.querySelector<HTMLElement>(".change-row") ?? close).focus({ preventScroll: true });
  }
  function drawDiff() {
    if (!open) return;
    title.textContent = split(open.file.path).name;
    title.title = open.file.path;
    // The list already says a file is binary, so its note shows at once, before the diff arrives.
    const binary = diff ? diff.binary : !!open.file.binary;
    pre.replaceChildren(...(diff && !binary ? kinds(diff.text).map(({ line, kind }) => h("span", { className: "change-line", "data-kind": kind }, line)) : []));
    pre.hidden = !diff || binary || !diff.text;
    // A diff that could not be read says so, and one that is empty (a repository inside the folder, say) says that there is nothing to preview.
    note.textContent = diffFailed ? t("changeDiffError") : binary ? t("changeBinary") : diff?.cut ? t("changeCut") : diff && !diff.text ? t("changeNoPreview") : "";
    note.hidden = !note.textContent;
    // A button that is focused goes with the failure (the person pressed it, or a refresh read the diff by itself): the focus goes to Back, and not to the page behind.
    if (!diffFailed && document.activeElement === retry) back.focus({ preventScroll: true });
    retry.hidden = !diffFailed;
    copy.hidden = !diff || binary || !diff.text;
  }

  const diffURL = (shown: Shown) => `/api/conversations/${options.chat}/changes/diff?folder=${encodeURIComponent(shown.folder)}&path=${encodeURIComponent(shown.file.path)}`;
  async function load() {
    if (closed) return;
    // One read at a time; a change that comes while it runs is read right after.
    if (loading) { again = true; return; }
    loading = true;
    try {
      view = await api<ChangesView>(`/api/conversations/${options.chat}/changes`);
      failed = false;
      const shown = open;
      if (shown) {
        const folder = view.folders.find(item => item.id === shown.folder), file = folder?.files.find(item => item.path === shown.file.path);
        if (file) {
          shown.file = file;
          // A reading that fails leaves what is on screen; one that arrives after the person has gone back or opened another file is not theirs.
          const next = await api<Diff>(diffURL(shown)).catch(() => undefined);
          if (next && open === shown) { diff = next; diffFailed = false; }
        } else if (open === shown) leave(false);
      }
    } catch { failed = true; }
    finally { loading = false; }
    if (closed) return;
    drawList(); drawDiff();
    if (again) { again = false; void load(); }
  }
  /** The diff of the file on screen: what arrives after the person has gone elsewhere is not theirs, and a failure is shown as one. */
  async function showDiff(shown: Shown) {
    diffFailed = false;
    drawDiff();
    const next = await api<Diff>(diffURL(shown)).catch(() => undefined);
    if (closed || open !== shown) return;
    diff = next; diffFailed = !next;
    drawDiff();
  }
  function enter(folder: string, file: ChangeFile) {
    listScroll = body.scrollTop;
    const shown = open = { folder, file };
    diff = undefined;
    list.hidden = true; reader.hidden = false; back.hidden = false;
    body.scrollTop = 0;
    back.focus();
    return showDiff(shown);
  }
  /** Back to the list where it was; `refocus` puts the focus on the row that was open (Back is going, and with it the focus). */
  function leave(refocus: boolean) {
    const was = open;
    open = undefined; diff = undefined; diffFailed = false;
    list.hidden = false; reader.hidden = true; back.hidden = true; copy.hidden = true;
    title.textContent = t("changesTitle"); title.title = "";
    body.scrollTop = listScroll;
    const row = refocus && was ? rowFor(was.folder, was.file.path) : undefined;
    (row ?? close).focus({ preventScroll: true });
  }

  close.focus();
  // While a command works the files it changes keep coming: the list is read again every two seconds; the Host's own reuse of an answer is shorter.
  timer = setInterval(() => { if (options.running()) void load(); }, refreshMs);
  void load();
  return { close: () => panel.close(), refresh: () => void load() };
}

import { api, sheet } from "./client";
import { h, icon } from "./dom";
import { t } from "./i18n";
import { drafts, draftsEvent, setDraft } from "./review-drafts";

/** Decision 0108: what the agent changed in the shared git folders this chat's commands ran in: the files git lists, and one file's diff, read from the Host when the sheet opens and again while a command works. Nothing is kept. */
export type ChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";
export interface ChangeFile { path: string; status: ChangeStatus; added?: number; deleted?: number; binary?: true; from?: string }
/** Decision 0111: what the request committed since its first command ran in the repository. */
export interface CommittedChanges { commits: { hash: string; subject: string }[]; moreCommits: number; files: ChangeFile[]; more: number; partial?: true; error?: "timedOut" | "failed" }
export interface FolderChanges { id: string; folder: string; /** Decision 0111: where the repository is inside the share (absent for the share's own folder). */ inside?: string; git: boolean;
  /** Decision 0111: the checked-out branch; null when HEAD is detached. */ branch?: string | null; files: ChangeFile[]; more: number; partial?: true; error?: "timedOut" | "failed"; committed?: CommittedChanges }
export interface ChangesView { now: number; folders: FolderChanges[];
  /** Decision 0113: a review card's reading says whether the repository is on a branch that has more than this request's commits. */
  canBranch?: boolean }
interface Diff { path: string; binary: boolean; cut: boolean; text: string }

/** How many files the repositories say changed (the ones listed and the ones left out; a file that is in both groups counts once), for the card's button. */
export const changedFiles = (view: ChangesView | null) => view ? view.folders.reduce((total, folder) => {
  const paths = new Set([...folder.files, ...folder.committed?.files ?? []].map(file => file.path));
  return total + paths.size + folder.more + (folder.committed?.more ?? 0);
}, 0) : 0;

const refreshMs = 2_000;
const words: Record<ChangeStatus, "changeModified" | "changeAdded" | "changeDeleted" | "changeRenamed" | "changeUntracked" | "changeConflict"> = {
  modified: "changeModified", added: "changeAdded", deleted: "changeDeleted", renamed: "changeRenamed", untracked: "changeUntracked", conflict: "changeConflict" };
type Kind = "meta" | "hunk" | "add" | "del" | "ctx";
/** A unified diff as lines with what each is: the lines before the first hunk are the file's header (`head`), and in a hunk a + or a - is an addition or a removal whatever follows it. */
function kinds(text: string) {
  let inHunk = false;
  return text.split("\n").map((line, index, all): { line: string; kind: Kind; head: boolean } | undefined => {
    if (index === all.length - 1 && line === "") return undefined;
    if (line.startsWith("@@")) { inHunk = true; return { line, kind: "hunk", head: false }; }
    if (!inHunk || line.startsWith("\\")) return { line, kind: "meta", head: !inHunk };
    return { line, kind: line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "ctx", head: false };
  }).filter((item): item is { line: string; kind: Kind; head: boolean } => !!item);
}

export interface ChangesSheet { close(): void;
  /** Read again now: the card says that its commands changed state (one may have started and ended between two of the sheet's own readings, and the last files a command writes come at its end). */
  refresh(): void }
/** A path as the folders it is in and its name; the slash that ends a repository inside the folder stays with the name. */
function split(path: string) {
  const bare = path.endsWith("/") ? path.slice(0, -1) : path, slash = bare.lastIndexOf("/");
  return { dir: bare.slice(0, slash + 1), name: path.slice(slash + 1) };
}
/** `running` says whether a command still works (the list is read again every two seconds while it does); `onClose` is told when the sheet has gone.
 * Decision 0113: with `review` the sheet shows what a review card kept (its own routes, a switch to the whole branch, git's header lines left out), and while the card still asks (`comments`) each file can have a comment. */
export function openChangesSheet(options: { chat: number; running(): boolean; onClose?(): void; review?: { entry: number; comments: boolean } }): ChangesSheet {
  type Scope = "committed" | "uncommitted";
  type Shown = { folder: string; inside: string; scope: Scope; file: ChangeFile };
  let view: ChangesView | null = null, failed = false, loading = false, again = false, closed = false, open: Shown | undefined, diff: Diff | undefined, diffFailed = false, listScroll = 0;
  let range: "request" | "branch" = "request", editing = false, branchable = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const review = options.review, commentsOn = review?.comments === true;
  /** Decision 0113: the path a comment on a file is kept under and sent with: from the shared folder, as the agent knows it, and with the share's name first when the review spans more than one share (two of them can each have a README.md). */
  const commentPath = (id: string, inside: string | undefined, path: string) => {
    const shares = new Set(view?.folders.map(item => item.id));
    const name = shares.size > 1 ? view?.folders.find(item => item.id === id)?.folder : undefined;
    return [name, inside, path].filter(Boolean).join("/");
  };

  const panel = sheet({ testID: "changes-sheet", className: "product-panel changes-sheet", label: t("changesTitle"), onClose: () => { closed = true; clearInterval(timer); options.onClose?.(); } });
  const title = h("h2", { className: "product-panel-heading", "data-testid": "changes-title" }, t("changesTitle"));
  const back = h("button", { type: "button", className: "button secondary small changes-back", hidden: true, "data-testid": "changes-back", onclick: () => leave(true) }, icon("back", 16), t("changeBack")) as HTMLButtonElement;
  const copy = h("button", { type: "button", className: "icon-button changes-copy", hidden: true, "aria-label": t("changeCopy"), title: t("changeCopy"), "data-testid": "changes-copy" }, icon("copy", 18)) as HTMLButtonElement;
  const close = h("button", { type: "button", className: "icon-button", "aria-label": t("changesClose"), "data-testid": "changes-close", onclick: () => panel.close() }, icon("close", 18)) as HTMLButtonElement;
  const list = h("div", { className: "changes-list", "data-testid": "changes-list" });
  const pre = h("pre", { className: "change-diff", tabindex: "0", "data-testid": "change-diff" });
  const note = h("p", { className: "change-diff-note", "data-testid": "change-diff-note" });
  const retry = h("button", { type: "button", className: "button secondary small", hidden: true, "data-testid": "change-diff-retry", onclick: () => { if (open) { diff = undefined; back.focus(); void showDiff(open); } } }, t("changesRetry")) as HTMLButtonElement;
  const commentBox = h("div", { className: "review-file", hidden: true, "data-testid": "review-file" });
  const reader = h("div", { className: "changes-reader", hidden: true }, commentBox, pre, note, retry);
  const body = h("div", { className: "product-panel-body changes-body", "data-testid": "changes-body" }, list, reader);
  panel.dialog.replaceChildren(h("div", { className: "product-panel-head" }, back, title, copy, close), body);

  copy.onclick = () => {
    void navigator.clipboard?.writeText(diff?.text ?? "").then(() => {
      copy.replaceChildren(icon("check", 18)); copy.setAttribute("aria-label", t("copied")); copy.dataset.copied = "true";
      setTimeout(() => { copy.replaceChildren(icon("copy", 18)); copy.setAttribute("aria-label", t("changeCopy")); delete copy.dataset.copied; }, 1_500);
    }, () => {});
  };

  const rowFor = (folder: string, inside: string, scope: Scope, path: string) => [...list.querySelectorAll<HTMLElement>(".change-row")]
    .find(row => row.dataset.folder === folder && (row.dataset.inside ?? "") === inside && row.dataset.scope === scope && row.dataset.path === path);
  function countText(file: ChangeFile) { return file.binary || file.added === undefined ? undefined : `+${file.added} −${file.deleted ?? 0}`; }
  /** Decision 0113: the files the person has written a comment on, read when the list is drawn. */
  let commented = new Set<string>();
  const noted = (folder: FolderChanges, path: string) => commentsOn && commented.has(commentPath(folder.id, folder.inside, path));
  function rowOf(folder: FolderChanges, file: ChangeFile, scope: Scope = "uncommitted") {
    const word = t(words[file.status]), has = noted(folder, file.path);
    const named = file.binary || file.added === undefined ? t("changeRowNameNoCounts", { path: file.path, word }) : t("changeRowName", { path: file.path, word, added: file.added, deleted: file.deleted ?? 0 });
    const label = has ? `${named} · ${t("reviewFileMark")}` : named;
    const { dir, name } = split(file.path);
    const counts = countText(file);
    const row = h("button", { type: "button", className: "change-row", "data-testid": "change-row", "data-status": file.status, "data-folder": folder.id, ...folder.inside ? { "data-inside": folder.inside } : {}, "data-scope": scope, "data-path": file.path, ...has ? { "data-comment": "true" } : {}, "aria-label": label, onclick: () => enter(folder, file, scope) },
      h("span", { className: "change-status", "data-testid": "change-status" }, word),
      h("span", { className: "change-where" },
        h("span", { className: "change-path", "data-testid": "change-path" }, h("span", { className: "change-dir", "data-testid": "change-dir" }, dir), h("span", { className: "change-name", "data-testid": "change-name" }, name)),
        file.from ? h("span", { className: "change-from", "data-testid": "change-from" }, t("changeRenamedFrom", { from: file.from })) : ""),
      has ? h("span", { className: "change-comment", "data-testid": "change-comment" }, t("reviewFileMark")) : "",
      counts ? h("span", { className: "change-counts", "data-testid": "change-counts" }, h("span", { className: "change-added" }, `+${file.added}`), " ", h("span", { className: "change-deleted" }, `−${file.deleted ?? 0}`)) : "");
    return row;
  }
  /** Decision 0111: what the request committed in a repository: how many commits, each commit's subject and short hash, and the files that differ between where the request began and HEAD. */
  function committedGroup(folder: FolderChanges, group: CommittedChanges): Node[] {
    const total = group.commits.length + group.moreCommits;
    const nodes: Node[] = [h("p", { className: "changes-group", "data-testid": "changes-committed-title" }, !total ? t("changesCommittedNone") : total === 1 ? t("changesCommittedOne") : t("changesCommitted", { n: total }))];
    if (group.error) nodes.push(h("div", { className: "changes-note", "data-testid": "changes-committed-error" }, h("p", {}, t("changesError")),
      h("button", { type: "button", className: "button secondary small", "data-testid": "changes-committed-retry", onclick: () => void load() }, t("changesRetry"))));
    for (const commit of group.commits) nodes.push(h("div", { className: "change-commit", "data-testid": "change-commit" },
      h("span", { className: "change-commit-subject", "data-testid": "change-commit-subject" }, commit.subject), h("span", { className: "change-commit-hash", "data-testid": "change-commit-hash" }, commit.hash)));
    if (group.moreCommits) nodes.push(h("p", { className: "changes-more", "data-testid": "changes-more-commits" }, group.moreCommits === 1 ? t("changesMoreCommitsOne") : t("changesMoreCommits", { n: group.moreCommits })));
    for (const file of group.files) nodes.push(rowOf(folder, file, "committed"));
    if (group.partial) nodes.push(h("p", { className: "changes-more", "data-testid": "changes-committed-more" }, t("changesMoreUnknown")));
    else if (group.more) nodes.push(h("p", { className: "changes-more", "data-testid": "changes-committed-more" }, group.more === 1 ? t("changesMoreOne") : t("changesMore", { n: group.more })));
    return nodes;
  }
  function drawList() {
    commented = new Set(commentsOn ? drafts(options.chat, review!.entry).map(item => item.path) : []);
    // A person moving through the list by keyboard keeps their place when it is drawn again, and one who pressed Try again finds the focus on what came of it.
    const held = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset : undefined;
    const placed = held?.path !== undefined && held.folder !== undefined ? { folder: held.folder, inside: held.inside ?? "", scope: held.scope === "committed" ? "committed" as const : "uncommitted" as const, path: held.path } : undefined;
    const retried = held?.testid === "changes-retry" || held?.testid === "changes-committed-retry" ? held.testid : undefined;
    const ranged = held?.testid?.startsWith("review-range-") ? held.testid : undefined;
    const parts: Node[] = [];
    // Decision 0113: a review card's sheet can show the whole branch instead of the request, where the repository is on a branch with more than the request's commits.
    if (review && branchable) parts.push(h("div", { className: "review-range", role: "group", "aria-label": t("reviewRangeLabel"), "data-testid": "review-range" },
      ...(["request", "branch"] as const).map(kind => h("button", { type: "button", className: "review-range-option", "aria-pressed": String(range === kind), "data-testid": `review-range-${kind}`, onclick: () => setRange(kind) },
        t(kind === "request" ? "reviewRangeRequest" : "reviewRangeBranch")))));
    if (commentsOn && view?.folders.some(folder => folder.git)) parts.push(h("p", { className: "review-hint", "data-testid": "review-hint" }, t("reviewSheetHint")));
    if (failed && !view) parts.push(h("div", { className: "changes-note", "data-testid": "changes-error" }, h("p", {}, t("changesError")), h("button", { type: "button", className: "button secondary small", "data-testid": "changes-retry", onclick: () => void load() }, t("changesRetry"))));
    for (const folder of view?.folders ?? []) {
      const section = h("section", { className: "changes-folder", "data-testid": "changes-folder" });
      // Decision 0111: a Host that reads the repository the commands ran in says which one, on which branch and what was committed; one that does not says what it always did.
      const named = folder.inside !== undefined || folder.branch !== undefined || !!folder.committed;
      if (!named) section.append(h("p", { className: "changes-where", "data-testid": "changes-where" }, t("changesWhere", { folder: folder.folder })));
      else {
        section.append(h("p", { className: "changes-repo", "data-testid": "changes-repo" }, folder.inside ? `${folder.folder}/${folder.inside}` : folder.folder));
        if (folder.branch !== undefined) section.append(h("p", { className: "changes-branch", "data-testid": "changes-branch" }, folder.branch === null ? t("changesDetached") : t("changesBranch", { branch: folder.branch })));
        if (folder.committed) section.append(...committedGroup(folder, folder.committed));
        if (folder.git) section.append(h("p", { className: "changes-group", "data-testid": "changes-uncommitted-title" }, t("changesUncommitted")));
      }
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
    if (placed && !list.hidden) rowFor(placed.folder, placed.inside, placed.scope, placed.path)?.focus({ preventScroll: true });
    else if (ranged && !list.hidden) list.querySelector<HTMLElement>(`[data-testid=${ranged}]`)?.focus({ preventScroll: true });
    else if (retried && !list.hidden) (list.querySelector<HTMLElement>(`[data-testid=${retried}]`) ?? list.querySelector<HTMLElement>(".change-row") ?? close).focus({ preventScroll: true });
  }
  function drawDiff() {
    if (!open) return;
    title.textContent = split(open.file.path).name;
    title.title = open.file.path;
    // The list already says a file is binary, so its note shows at once, before the diff arrives.
    const binary = diff ? diff.binary : !!open.file.binary;
    const lines = diff && !binary ? kinds(diff.text) : [];
    // Decision 0113: a review card's diff leaves git's header out (the file's name and what became of it are in the sheet already) and says in one line how many places changed.
    const places = lines.filter(item => item.kind === "hunk").length;
    pre.replaceChildren(...review && places ? [h("span", { className: "change-line", "data-kind": "summary", "data-testid": "review-diff-summary" }, t(places === 1 ? "reviewDiffOne" : "reviewDiffMany", { path: open.file.path, n: places }))] : [],
      ...lines.filter(item => !review || !item.head).map(({ line, kind }) => h("span", { className: "change-line", "data-kind": kind }, line)));
    pre.hidden = !diff || binary || !diff.text;
    // A diff that could not be read says so, and one that is empty (a repository inside the folder, say) says that there is nothing to preview.
    note.textContent = diffFailed ? t("changeDiffError") : binary ? t("changeBinary") : diff?.cut ? t("changeCut") : diff && !diff.text ? t("changeNoPreview") : "";
    note.hidden = !note.textContent;
    // A button that is focused goes with the failure (the person pressed it, or a refresh read the diff by itself): the focus goes to Back, and not to the page behind.
    if (!diffFailed && document.activeElement === retry) back.focus({ preventScroll: true });
    retry.hidden = !diffFailed;
    copy.hidden = !diff || binary || !diff.text;
    drawComment();
  }
  /** Decision 0113: the person's comment on the file that is open: none yet (a link), being written, or kept (with Edit and Remove). It is drawn again only when what it shows has changed. */
  function drawComment() {
    const shown = open;
    commentBox.hidden = !commentsOn || !shown;
    if (!commentsOn || !shown) return;
    const entry = review!.entry, path = commentPath(shown.folder, shown.inside || undefined, shown.file.path);
    const kept = drafts(options.chat, entry).find(item => item.path === path)?.text;
    const mode = editing ? "edit" : kept ? "kept" : "none", key = [path, mode, editing ? "" : kept ?? ""].join("\u0000");
    if (commentBox.dataset.key === key) return;
    commentBox.dataset.key = key; commentBox.dataset.mode = mode;
    const keep = (text: string) => { setDraft(options.chat, entry, path, text); editing = false; drawComment(); drawList(); };
    if (mode === "none") {
      commentBox.replaceChildren(h("button", { type: "button", className: "link-button", "data-testid": "review-file-add", onclick: () => { editing = true; drawComment(); } }, t("reviewFileComment")));
    } else if (mode === "kept") {
      commentBox.replaceChildren(h("p", { className: "review-file-text", "data-testid": "review-file-text" }, kept!),
        h("div", { className: "review-file-buttons" },
          h("button", { type: "button", className: "link-button", "data-testid": "review-file-edit", onclick: () => { editing = true; drawComment(); } }, t("reviewFileCommentEdit")),
          h("button", { type: "button", className: "link-button", "data-testid": "review-file-remove", onclick: () => keep("") }, t("reviewFileCommentRemove"))));
    } else {
      const area = h("textarea", { className: "field review-file-input", rows: "4", maxlength: "2000", placeholder: t("reviewFileCommentPlaceholder"), "aria-label": t("reviewFileCommentPlaceholder"), "data-testid": "review-file-input" }) as HTMLTextAreaElement;
      area.value = drafts(options.chat, entry).find(item => item.path === path)?.text ?? "";
      commentBox.replaceChildren(area, h("p", { className: "review-file-note", "data-testid": "review-file-note" }, t("reviewFileCommentKept")),
        h("div", { className: "review-file-buttons" },
          h("button", { type: "button", className: "button small primary", "data-testid": "review-file-save", onclick: () => keep(area.value) }, t("reviewFileCommentSave")),
          h("button", { type: "button", className: "button small ghost", "data-testid": "review-file-cancel", onclick: () => { editing = false; drawComment(); } }, t("reviewCancel"))));
      area.focus();
    }
  }
  /** Decision 0113: the sheet shows the request's commits or the whole branch's; a file that is open goes back to the list, as the other range may not have it. */
  function setRange(next: "request" | "branch") {
    if (next === range) return;
    range = next;
    if (open) leave(false);
    drawList();
    void load();
  }

  const root = `/api/conversations/${options.chat}/${review ? `review/${review.entry}/` : ""}changes`;
  const listURL = () => review ? `${root}?range=${range}` : root;
  const diffURL = (shown: Shown) => `${root}/diff?folder=${encodeURIComponent(shown.folder)}${shown.inside ? `&inside=${encodeURIComponent(shown.inside)}` : ""}${shown.scope === "committed" ? "&scope=committed" : ""}${review ? `&range=${range}` : ""}&path=${encodeURIComponent(shown.file.path)}`;
  async function load() {
    if (closed) return;
    // One read at a time; a change that comes while it runs is read right after.
    if (loading) { again = true; return; }
    loading = true;
    const asked = range;
    try {
      const read = await api<ChangesView>(listURL());
      // The range was switched while this was read: it is read again for the one chosen now.
      if (asked !== range) again = true;
      else {
        view = read; failed = false;
        if (read.canBranch) branchable = true;
        const shown = open;
        if (shown) {
          const folder = read.folders.find(item => item.id === shown.folder && (item.inside ?? "") === shown.inside), file = (shown.scope === "committed" ? folder?.committed?.files : folder?.files)?.find(item => item.path === shown.file.path);
          if (file) {
            shown.file = file;
            // A reading that fails leaves what is on screen; one that arrives after the person has gone back or opened another file is not theirs.
            const next = await api<Diff>(diffURL(shown)).catch(() => undefined);
            if (next && open === shown) { diff = next; diffFailed = false; }
          } else if (open === shown) leave(false);
        }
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
  function enter(folder: FolderChanges, file: ChangeFile, scope: Scope) {
    listScroll = body.scrollTop;
    const shown = open = { folder: folder.id, inside: folder.inside ?? "", scope, file };
    diff = undefined; editing = false;
    list.hidden = true; reader.hidden = false; back.hidden = false;
    body.scrollTop = 0;
    back.focus();
    return showDiff(shown);
  }
  /** Back to the list where it was; `refocus` puts the focus on the row that was open (Back is going, and with it the focus). */
  function leave(refocus: boolean) {
    const was = open;
    open = undefined; diff = undefined; diffFailed = false; editing = false;
    list.hidden = false; reader.hidden = true; back.hidden = true; copy.hidden = true; commentBox.hidden = true;
    title.textContent = t("changesTitle"); title.title = "";
    body.scrollTop = listScroll;
    const row = refocus && was ? rowFor(was.folder, was.inside, was.scope, was.file.path) : undefined;
    (row ?? close).focus({ preventScroll: true });
  }

  close.focus();
  // While a command works the files it changes keep coming: the list is read again every two seconds; the Host's own reuse of an answer is shorter.
  timer = setInterval(() => { if (options.running()) void load(); }, refreshMs);
  void load();
  return { close: () => panel.close(), refresh: () => void load() };
}

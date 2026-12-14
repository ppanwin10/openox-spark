// Decision 0113 (OPENOX_REVIEW_CARD): the card a finished coding request leaves in its chat: what changed and what ran, as the Host read it, and the person's three answers
// (Approve once, Request changes with comments, Skip), the way into the changes, and a link to stop being asked. A quiet card is one line with the way into the changes.
// Decision 0115 (OPENOX_REVIEW_KEEP): an approved card offers Keep on main, which says what will move in a panel on the card and moves main when the person taps it again.
import { api, APIError, toast } from "./client";
import { h, icon } from "./dom";
import { locale, t, type StringKey } from "./i18n";
import { clearDrafts, drafts, draftsEvent } from "./review-drafts";
import { seenRow, type ReviewSeenItem } from "./review-pictures";

export interface ReviewAnswerItem { verdict: "approved" | "changes" | "skipped"; at: number; comment?: string; comments?: number }
export interface ReviewCardItem {
  entry: number; request: string; at: number; outcome: "completed" | "stopped" | "failed";
  repos: { id: string; folder: string; inside?: string; branch?: string | null }[];
  commits: number; files: number; added: number; deleted: number; uncommitted: number;
  ran: { total: number; failed: number; last?: { purpose: string; state: string; exitCode?: number | null } };
  /** Decision 0113 §5: the pictures the Host took of the page during the request, oldest first. */
  seen?: ReviewSeenItem[];
  /** Decision 0115: when the work was kept on main, and which branch it moved (main or master). */
  kept?: { at: number; main: string };
  quiet?: true; answer: ReviewAnswerItem | null;
}
export interface ReviewHost {
  chat: number;
  /** The Changes sheet on what this card's request did. */
  open(card: ReviewCardItem): void;
  /** The card was answered: read the chat again (the answered card then replaces this one). */
  changed(): Promise<void>;
  /** The card grew (its box for words opened): bring `element` above the floating message box, which covers the bottom of the chat on a phone. */
  reveal(element: HTMLElement): void;
  /** The way into the commands the Run bar holds, when this card is the one of their request: the card's Ran line opens them. */
  commands?(card: ReviewCardItem): (() => void) | undefined;
  /** Decision 0115: the Host offers Keep on main (its gate is on). */
  keep?(): boolean;
}

/** Decision 0115: what Keep would do now (the Host reads it when the card is tapped), or why it cannot. */
type KeepReady = { state: "ready"; main: string; branch: string; from: string; to: string; commits: { hash: string; subject: string }[]; moreCommits: number; files: number; added: number; deleted: number };
type KeepPlan = KeepReady | { state: "blocked"; reason: string };
/** The Host's reasons, in the page's own words. */
const keepWhy: Record<string, StringKey> = { several: "reviewKeepWhySeveral", no_branch: "reviewKeepWhyNoBranch", on_main: "reviewKeepWhyOnMain", nothing: "reviewKeepWhyNothing", not_repo: "reviewKeepWhyNotRepo",
  no_main: "reviewKeepWhyNoMain", branch_gone: "reviewKeepWhyBranchGone", already: "reviewKeepWhyAlready", main_moved: "reviewKeepWhyMainMoved", checked_out: "reviewKeepWhyCheckedOut",
  unreadable: "reviewKeepWhyUnreadable", failed: "reviewKeepWhyFailed", unsure: "reviewKeepWhyUnsure" };

const clock = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
const count = (n: number, one: "reviewCommitsOne" | "reviewFilesOne" | "reviewLeftOne" | "reviewRanOne", many: "reviewCommits" | "reviewFiles" | "reviewLeft" | "reviewRan") => n === 1 ? t(one) : t(many, { n });
/** The project as the person knows it: the folder the repository is in (the project the agent started), or the share's own name. */
export const reviewName = (card: ReviewCardItem) => card.repos[0]?.inside?.split("/").at(-1) ?? card.repos[0]?.folder ?? "";
/** What makes the card draw again: its answer, or a change in what it says. */
export const reviewCardKey = (card: ReviewCardItem) => JSON.stringify([card.entry, card.outcome, card.quiet ?? false, card.answer, card.kept ?? null, card.commits, card.files, card.added, card.deleted, card.uncommitted, card.ran, card.seen ?? null]);

const ranLines = new WeakMap<Element, () => void>();
/** The Ran line of each review card in `scope` is drawn again where it stands when the commands the page holds are no longer, or now are, its request's: the card itself, which the person may be writing in, is not drawn again. */
export function refreshReviewCards(scope: ParentNode) {
  for (const root of scope.querySelectorAll(".review-card")) ranLines.get(root)?.();
}

const stateWord = (state: string, code?: number | null) => state === "failed" ? t("reviewStateFailed", { code: code ?? "?" }) : state === "stopped" ? t("reviewStateStopped") : state === "timedOut" ? t("reviewStateTimedOut") : t("reviewStateDone");

export function reviewCardItem(card: ReviewCardItem, host: ReviewHost): HTMLElement {
  const name = reviewName(card), quiet = card.quiet === true, answer = card.answer;
  // A card that is answered, or that asks nothing, no longer says it is ready to review.
  const title = card.outcome === "completed" ? t(quiet || answer ? "reviewTitleKept" : "reviewTitleDone", { name }) : t(card.outcome === "stopped" ? "reviewTitleStopped" : "reviewTitleFailed", { name });
  const branch = card.repos[0]?.branch;
  const lines: HTMLElement[] = [];
  if (card.commits) lines.push(h("p", { className: "review-card-line", "data-testid": "review-card-numbers" },
    [count(card.commits, "reviewCommitsOne", "reviewCommits"), count(card.files, "reviewFilesOne", "reviewFiles"), t("reviewLines", { added: card.added, deleted: card.deleted })].join(" · ")));
  if (card.uncommitted) lines.push(h("p", { className: "review-card-line review-card-left", "data-testid": "review-card-left" }, count(card.uncommitted, "reviewLeftOne", "reviewLeft")));
  // The Ran line is a button while the page holds this card's request's commands and text otherwise; it is drawn again in place when that changes (`refreshReviewCards`), never the whole card, which the person may be writing in.
  let ranLine: HTMLElement | undefined;
  const drawRan = () => {
    // Decision 0113: a failure on the way is not said like one the request ended on (0112 section 3): when the last command worked, the count says that it came along the way.
    const failed = card.ran.failed ? t(card.ran.last?.state === "done" ? "reviewFailedAlong" : "reviewFailed", { n: card.ran.failed }) : t("reviewAllWorked");
    const ran = `${count(card.ran.total, "reviewRanOne", "reviewRan")} · ${failed}`;
    return host.commands?.(card)
      ? h("button", { type: "button", className: "review-card-line review-card-ran-open", "data-testid": "review-card-ran", onclick: () => host.commands?.(card)?.() }, ran, icon("chevron", 14))
      : h("p", { className: "review-card-line", "data-testid": "review-card-ran" }, ran);
  };
  if (!quiet && card.ran.total) {
    lines.push(ranLine = drawRan());
    if (card.ran.last) lines.push(h("p", { className: "review-card-line review-card-last", "data-testid": "review-card-last", "data-state": card.ran.last.state },
      t("reviewLast", { purpose: card.ran.last.purpose, state: stateWord(card.ran.last.state, card.ran.last.exitCode) })));
  }
  // Decision 0113 §5: what the Host saw of the page, after what ran and before the way into the changes.
  if (!quiet && card.seen?.length) lines.push(seenRow(host.chat, card.entry, card.seen));
  const open = h("button", { type: "button", className: "review-card-open", "data-testid": "review-card-open", onclick: () => host.open(card) }, t("reviewOpen"), icon("chevron", 14)) as HTMLButtonElement;
  const root = h("section", { className: "review-card", role: "group", "aria-label": title, "data-testid": "review-card", "data-state": quiet ? "quiet" : answer?.verdict ?? "asking", "data-outcome": card.outcome },
    h("div", { className: "review-card-head" },
      h("span", { className: "review-card-icon", "aria-hidden": "true" }, icon(answer?.verdict === "approved" ? "check" : "code", 18)),
      h("div", { className: "review-card-text" },
        h("h3", { className: "review-card-title", "data-testid": "review-card-title" }, title),
        !quiet && branch !== undefined ? h("p", { className: "review-card-branch", "data-testid": "review-card-branch" }, branch === null ? t("changesDetached") : t("reviewBranch", { branch })) : ""),
      ), ...lines, open);

  if (ranLine) {
    let drawn = ranLine;
    ranLines.set(root, () => {
      const next = drawRan();
      if (next.tagName === drawn.tagName) return;
      drawn.replaceWith(next);
      drawn = next;
    });
  }
  if (quiet) return root;
  if (answer) {
    root.append(h("p", { className: "review-card-answer", "data-testid": "review-card-answer" },
      t(answer.verdict === "approved" ? "reviewApproved" : answer.verdict === "changes" ? "reviewChangesAsked" : "reviewSkipped", { time: clock(answer.at) })));
    if (answer.comment) root.append(h("p", { className: "review-card-said", "data-testid": "review-card-said" }, answer.comment));
    if (answer.comments) root.append(h("p", { className: "review-card-line", "data-testid": "review-card-filed" }, answer.comments === 1 ? t("reviewSentOne") : t("reviewSent", { n: answer.comments })));
    // Decision 0115: kept, or the way to keep it: only an approved card of finished work in one repository, on a branch of its own that committed something.
    if (card.kept) root.append(h("p", { className: "review-card-kept", "data-testid": "review-card-kept" }, t("reviewKept", { main: card.kept.main, time: clock(card.kept.at) })));
    else if (host.keep?.() && answer.verdict === "approved" && card.outcome === "completed" && card.repos.length === 1 && card.commits > 0 && typeof branch === "string" && branch !== "main" && branch !== "master") root.append(keepRow(card, host));
    return root;
  }

  let box = false, intent: "note" | "changes" = "note", busy = false, actions: HTMLElement;
  const area = h("textarea", { className: "field review-card-comment", rows: "3", maxlength: "4000", hidden: true, "data-testid": "review-card-comment", "aria-label": t("reviewCommentApprove") }) as HTMLTextAreaElement;
  const note = h("p", { className: "review-card-note", hidden: true, "data-testid": "review-card-comment-note" }, t("reviewCommentNote"));
  const ready = h("p", { className: "review-card-line", hidden: true, "data-testid": "review-card-ready" });
  const approve = h("button", { type: "button", className: "button small primary", "data-testid": "review-card-approve", onclick: () => void send("approved") }, t("reviewApprove")) as HTMLButtonElement;
  const request = h("button", { type: "button", className: "button small secondary", "data-testid": "review-card-changes", onclick: () => asking() }, t("reviewRequest")) as HTMLButtonElement;
  const skip = h("button", { type: "button", className: "button small ghost", "data-testid": "review-card-skip", onclick: () => void send("skipped") }, t("reviewSkip")) as HTMLButtonElement;
  const cancel = h("button", { type: "button", className: "button small ghost", hidden: true, "data-testid": "review-card-cancel", onclick: () => { box = false; intent = "note"; area.value = ""; draw(); } }, t("reviewCancel")) as HTMLButtonElement;
  const toggle = h("button", { type: "button", className: "link-button", "data-testid": "review-card-comment-toggle", onclick: () => { box = true; intent = "note"; draw(); openBox(); } }, t("reviewAddComment")) as HTMLButtonElement;
  const stop = h("button", { type: "button", className: "link-button", "data-testid": "review-card-stop-asking", onclick: () => void stopAsking() }, t("reviewStopAsking")) as HTMLButtonElement;

  const filed = () => drafts(host.chat, card.entry);
  /** The box for words opens below what the card showed: put the cursor in it and bring it, with the buttons under it, above the message box. */
  function openBox() {
    area.focus({ preventScroll: true });
    requestAnimationFrame(() => { if (root.isConnected) host.reveal(actions); });
  }
  function draw() {
    const changes = box && intent === "changes", items = filed().length;
    area.hidden = !box; note.hidden = !box;
    area.placeholder = changes ? t("reviewCommentChanges") : t("reviewCommentApprove");
    area.setAttribute("aria-label", area.placeholder);
    approve.hidden = changes; skip.hidden = changes; cancel.hidden = !changes; toggle.hidden = box;
    request.textContent = changes ? t("reviewSend") : t("reviewRequest");
    request.className = `button small ${changes ? "primary" : "secondary"}`;
    ready.hidden = !items;
    ready.textContent = items === 1 ? t("reviewReadyOne") : t("reviewReady", { n: items });
    for (const control of [approve, request, skip, cancel, toggle, stop, area]) control.disabled = busy;
  }
  /** Request changes: the first press opens the box for what should change; a press with something written (or comments on files) sends it. */
  function asking() {
    const nothing = !area.value.trim() && !filed().length;
    if (!box || nothing) { box = true; intent = "changes"; draw(); openBox(); return; }
    intent = "changes";
    void send("changes");
  }
  async function send(verdict: "approved" | "changes" | "skipped") {
    if (busy) return;
    const comment = area.value.trim(), files = verdict === "changes" ? filed() : [];
    busy = true; draw();
    try {
      await api(`/api/conversations/${host.chat}/review/${card.entry}`, { method: "POST", json: { verdict, ...comment && verdict !== "skipped" ? { comment } : {}, ...files.length ? { comments: files } : {} } });
      if (verdict === "changes") clearDrafts(host.chat, card.entry);
    } catch (error) {
      busy = false; draw();
      const status = error instanceof APIError ? error.status : 0, said = (error as Error).message;
      // Answered already, from another device: nothing is wrong, and the page reads the chat to show it.
      if (status === 409 && /answered/i.test(said)) { toast(t("reviewAlreadyAnswered")); await answered(); return; }
      toast(status === 409 && /working/i.test(said) ? t("reviewBusy") : t("reviewFailedToSend"), "error");
      return;
    }
    await answered();
  }
  /** The answer is recorded (here or from another device): the page reads the chat again, which replaces this card with its answered one. If it could not read, the card is free again rather than left switched off: a second press is told that it was answered. */
  async function answered() {
    await host.changed();
    if (root.isConnected) { busy = false; draw(); }
  }
  /** "Don't ask me to review": the question is turned off for the next requests (the Coding setting becomes Allow, which leaves a quiet card), and this card, which the person has just declined, is skipped; if that cannot be done it stays as it was, with its buttons. */
  async function stopAsking() {
    busy = true; draw();
    try {
      await api("/api/permissions", { method: "PUT", json: { scope: "action", id: "ox.code.review", policy: "allow" } });
    } catch {
      busy = false; draw();
      toast(t("reviewFailedToSend"), "error");
      return;
    }
    await api(`/api/conversations/${host.chat}/review/${card.entry}`, { method: "POST", json: { verdict: "skipped" } }).catch(() => {});
    toast(t("reviewStopped"));
    await answered();
  }
  const redraw = (event: Event) => {
    if (!root.isConnected) { window.removeEventListener(draftsEvent, redraw); return; }
    const detail = (event as CustomEvent<{ chat: number; entry: number }>).detail;
    if (detail.chat === host.chat && detail.entry === card.entry) draw();
  };
  window.addEventListener(draftsEvent, redraw);
  draw();
  actions = h("div", { className: "review-card-actions", "data-testid": "review-card-actions" }, area, note, ready,
    h("div", { className: "review-card-buttons" }, approve, request, skip, cancel), h("div", { className: "review-card-links" }, toggle, stop));
  root.append(actions);
  return root;
}

/** Decision 0115: "Keep on main" on an approved card. A tap reads from the Host what would move and shows it in a panel on the card (the commits, the numbers, where main goes from and to, and that nothing in the folder changes); a second tap moves main.
 * Where main stood when the panel was read goes back with that tap, so a main that moved meanwhile is not moved over: the panel is shown again as it is now. */
function keepRow(card: ReviewCardItem, host: ReviewHost): HTMLElement {
  const path = `/api/conversations/${host.chat}/review/${card.entry}/keep`;
  let busy = false;
  const panel = h("div", { className: "review-card-keep-panel", hidden: true, role: "group", "aria-live": "polite", "data-testid": "review-card-keep-panel" });
  const button = h("button", { type: "button", className: "button small secondary", "data-testid": "review-card-keep", onclick: () => void look() }, t("reviewKeep")) as HTMLButtonElement;
  const row = h("div", { className: "review-card-keep", "data-testid": "review-card-keep-row" }, button, panel);
  const lock = () => { for (const control of row.querySelectorAll("button")) control.disabled = busy; };
  const show = (...children: (HTMLElement | string)[]) => {
    panel.replaceChildren(...children);
    panel.hidden = false; button.hidden = true;
    requestAnimationFrame(() => { if (row.isConnected) host.reveal(panel); });
  };
  const close = () => { panel.hidden = true; panel.replaceChildren(); button.hidden = false; };
  /** Why not, in the page's words, with the one button that closes the panel. */
  const because = (key: StringKey) => show(h("p", { className: "review-card-keep-why", "data-testid": "review-card-keep-why" }, t(key)),
    h("div", { className: "review-card-buttons" }, h("button", { type: "button", className: "button small secondary", "data-testid": "review-card-keep-close", onclick: close }, t("reviewKeepClose"))));
  function plan(value: KeepPlan) {
    if (value.state === "blocked") { because(keepWhy[value.reason] ?? "reviewKeepFailed"); return; }
    const total = value.commits.length + value.moreCommits, earlier = total - card.commits, more = total - Math.min(value.commits.length, 5);
    show(
      h("p", { className: "review-card-keep-title", "data-testid": "review-card-keep-title" }, t("reviewKeepAsk", { main: value.main, branch: value.branch })),
      h("p", { className: "review-card-line", "data-testid": "review-card-keep-numbers" },
        [count(total, "reviewCommitsOne", "reviewCommits"), count(value.files, "reviewFilesOne", "reviewFiles"), t("reviewLines", { added: value.added, deleted: value.deleted })].join(" · ")),
      h("ul", { className: "review-card-keep-commits", "data-testid": "review-card-keep-commits" },
        ...value.commits.slice(0, 5).map(item => h("li", { "data-testid": "review-card-keep-commit" }, item.subject)),
        more > 0 ? h("li", { className: "review-card-keep-more", "data-testid": "review-card-keep-more" }, more === 1 ? t("changesMoreCommitsOne") : t("changesMoreCommits", { n: more })) : ""),
      h("p", { className: "review-card-line", "data-testid": "review-card-keep-moves" }, t("reviewKeepMoves", { main: value.main, from: value.from.slice(0, 7), to: value.to.slice(0, 7) })),
      earlier > 0 ? h("p", { className: "review-card-line", "data-testid": "review-card-keep-earlier" }, earlier === 1 ? t("reviewKeepEarlierOne") : t("reviewKeepEarlier", { n: earlier })) : "",
      card.uncommitted ? h("p", { className: "review-card-line", "data-testid": "review-card-keep-left" }, t("reviewKeepLeft")) : "",
      h("p", { className: "review-card-note", "data-testid": "review-card-keep-stays" }, t("reviewKeepStays", { branch: value.branch })),
      h("div", { className: "review-card-buttons" },
        h("button", { type: "button", className: "button small primary", "data-testid": "review-card-keep-confirm", onclick: event => void move(value, event.currentTarget as HTMLElement) }, t("reviewKeep")),
        h("button", { type: "button", className: "button small ghost", "data-testid": "review-card-keep-cancel", onclick: close }, t("reviewCancel"))));
  }
  /** What the Host said no to: kept already (from another device) reads the chat again, a reason it knows is said as the reason, and anything else (a lost answer too) is a plain failure that does not claim nothing was changed; the chat is read again, so that a card that was kept shows it. */
  async function refused(error: unknown) {
    const code = error instanceof APIError ? error.code : undefined, reason = code?.startsWith("keep_") ? code.slice("keep_".length) : undefined;
    if (reason === "kept") { toast(t("reviewKeepKept")); await host.changed(); return; }
    if (reason && keepWhy[reason]) { because(keepWhy[reason]!); if (reason === "unsure") await host.changed(); return; }
    toast(t("reviewKeepFailed"), "error");
    await host.changed();
  }
  /** The Host takes about two seconds to read what would move and about as long to move it: the button says which it is doing while it waits, and is back in its own words afterwards. */
  async function look() {
    if (busy) return;
    busy = true; lock(); button.textContent = t("reviewKeepLooking");
    try { plan(await api<KeepPlan>(path)); } catch (error) { await refused(error); } finally { busy = false; button.textContent = t("reviewKeep"); if (row.isConnected) lock(); }
  }
  async function move(value: KeepReady, control: HTMLElement) {
    if (busy) return;
    busy = true; lock(); control.textContent = t("reviewKeepMoving");
    let again = false;
    try {
      await api(path, { method: "POST", json: { from: value.from } });
      await host.changed();
    } catch (error) {
      // main moved while the person looked: nothing was moved, and the panel is shown again with where it stands now.
      if (error instanceof APIError && error.code === "keep_changed") { toast(t("reviewKeepChanged", { main: value.main }), "error"); again = true; } else await refused(error);
    } finally { busy = false; control.textContent = t("reviewKeep"); if (row.isConnected) lock(); }
    if (again) await look();
  }
  return row;
}

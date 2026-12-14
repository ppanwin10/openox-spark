import { api, sheet } from "./client";
import { changedFiles, openChangesSheet, type ChangesSheet, type ChangesView } from "./changes-sheet";
import { h, icon } from "./dom";
import { t } from "./i18n";

/** Decision 0103: a bar below the chat's header for the commands the agent runs (what is running, how it ended) and a sheet with each one's command line and what it printed, from the Host's memory. */
type State = "waiting" | "queued" | "running" | "done" | "failed" | "stopped" | "timedOut";
interface Command {
  id: string; purpose: string; folder: string; inside?: string; command: string; state: State;
  askedAt: number; startedAt?: number; lastOutputAt?: number; endedAt?: number; exitCode?: number | null; signal?: string; durationMs?: number; output: string; cut: boolean;
}
interface View { commands: Command[]; running: boolean; endedAt: number | null; now: number; /** Decision 0113: how many commands the request ran; the Host holds only the last twenty of them. An older Host does not say. */ total?: number;
  /** Decision 0118: the shared folders whose commands are approved for this chat (the share's id and name); only a Host with the gate on says. */
  approved?: { folder: string; name: string; given: number; lapses: number }[] }
export interface RunCard { /** The chat it draws for: a chat that is made by its first message gets a new card once it has its number. */ readonly id: number;
  /** `review` is when the chat's newest review card was made, when the card is on (decision 0113): the bar steps aside for the card of its own request. */
  update(view: { busy: boolean } | null, review?: number | null): void; changed(chat: number): void;
  /** Decision 0113: whether a review card made at `at` is the one of the request whose commands the bar holds (it was made once that request had ended). */
  owns(at: number): boolean;
  /** Decision 0113: the Commands sheet, from the Ran line of the review card made at `at`: the Host is asked again first, because it drops a chat's commands (a restart, five newer chats) without a word, and a line that outlived them opens nothing. */
  openCommands(at: number): void; dispose(): void }

/** Five minutes without a word from a running command is a fact worth showing; whether it is stuck is the person's to judge. */
const quietMs = 5 * 60_000, keepMs = 2 * 60_000, sheetRefreshMs = 2_000;
const active = (state: State) => state === "running" || state === "queued";

/** Whole minutes from the first, then hours and minutes, as the status line says them. */
function minutes(ms: number) {
  const total = Math.floor(ms / 60_000);
  if (!(total >= 1)) return "";
  const hours = Math.floor(total / 60), rest = total % 60;
  return hours ? t(rest ? "elapsedHoursMinutes" : "elapsedHours", { h: hours, m: rest }) : t("elapsedMinutes", { n: total });
}
/** In the sheet a command's time is shown to the second while it is short. */
const duration = (ms: number) => ms < 60_000 ? t("runSeconds", { n: Math.max(0, Math.floor(ms / 1_000)) }) : minutes(ms);

export function mountRunCard(main: HTMLElement, header: HTMLElement, id: number, actions: { stop(): void; /** Decision 0108: the Changes sheet is on. */ changes?: boolean; /** Decision 0113: which review card owns the commands changed, so that its Ran line is drawn again. */ held?(): void;
  /** Decision 0113: the review card is on, so the bar says how many commands the request ran and the sheet says that it lists the last of them. */ review?(): boolean }): RunCard {
  let data: View | null = null, busy = false, disposed = false, unavailable = false, skew = 0, loading = false, again = false;
  // Decision 0113: when the chat's newest review card was made, and the end of the request the bar last held, to tell when a card is the request's own.
  let reviewAt: number | null = null, heldEnd: number | null | undefined;
  const owns = (at: number) => !!data && data.endedAt !== null && at >= data.endedAt;
  // Decision 0113: how many commands the request ran, as the Host says it (it holds only the last twenty); with the review card off, or from a Host that does not say, what the Host holds.
  const ranCount = () => !data ? 0 : actions.review?.() ? Math.max(data.total ?? 0, data.commands.length) : data.commands.length;
  // Decision 0108: how many files the commands' folders say changed, read when the commands' states change, and the sheet that lists them.
  let files = 0, signature = "", changesUnavailable = false, changesSheet: ChangesSheet | undefined, sheetChanges: HTMLButtonElement | undefined;
  let tick: ReturnType<typeof setInterval> | undefined, panel: ReturnType<typeof sheet> | undefined, panelTimer: ReturnType<typeof setInterval> | undefined;
  const now = () => Date.now() + skew;

  const title = h("strong", { className: "run-card-title", "data-testid": "run-card-title" });
  const chip = h("span", { className: "run-card-chip", "data-testid": "run-card-chip" });
  const purpose = h("span", { className: "run-card-purpose", "data-testid": "run-card-purpose" });
  const changesButton = h("button", { type: "button", className: "run-card-changes", hidden: true, "data-testid": "run-card-changes", onclick: () => openChanges() }) as HTMLButtonElement;
  const open = h("button", { type: "button", className: "button secondary small", "data-testid": "run-card-open", onclick: () => openSheet() }, t("runCardOpen")) as HTMLButtonElement;
  const stop = h("button", { type: "button", className: "button small run-card-stop", hidden: true, "data-testid": "run-card-stop", onclick: () => actions.stop() }, t("runCardStop")) as HTMLButtonElement;
  const root = h("section", { className: "run-card", role: "status", hidden: true, "data-testid": "run-card" },
    h("span", { className: "run-card-icon", "aria-hidden": "true" }, icon("code", 18)),
    h("div", { className: "run-card-text" }, h("div", { className: "run-card-head" }, title, chip), purpose, changesButton),
    h("div", { className: "run-card-actions" }, stop, open));
  header.after(root);

  /** The state in words, with nothing of the time. */
  function word(command: Command) {
    switch (command.state) {
      case "waiting": return t("runCardWaiting");
      case "queued": return t("runCardQueued");
      case "running": return t("runCardRunning");
      case "done": return t("runCardDone");
      case "failed": return typeof command.exitCode === "number" ? t("runCardFailedCode", { code: command.exitCode }) : t("runCardFailed");
      case "stopped": return t("runCardStopped");
      default: return t("runCardTimedOut");
    }
  }
  /** How long a running command has printed nothing, once it is five minutes; otherwise nothing. */
  function quietFor(command: Command) {
    if (command.state !== "running") return "";
    const quiet = now() - (command.lastOutputAt ?? command.startedAt ?? now());
    return quiet >= quietMs ? minutes(quiet) : "";
  }
  /** The card's one phrase: the state, with how long it has run (or how long it has been quiet) and how many commands there are. */
  function stateText(command: Command, count: number) {
    let text = word(command);
    if (command.state === "running") {
      const quiet = quietFor(command), worked = minutes(now() - (command.startedAt ?? now()));
      text = quiet ? t("runCardQuiet", { time: quiet }) : worked ? t("runCardRunningFor", { time: worked }) : text;
    }
    return count > 1 ? `${text} · ${t("runCardMore", { n: count })}` : text;
  }

  /** Decision 0112 section 3: how a command that failed or timed out is said while the request goes on, with its exit code and without the count. */
  function lastWord(command: Command) {
    if (command.state === "timedOut") return t("runCardLastTimedOut");
    return typeof command.exitCode === "number" ? t("runCardLastFailedCode", { code: command.exitCode }) : t("runCardLastFailed");
  }

  /** The card is there while a command waits, queues or runs; while the request that ran them still works (the Host says it has not ended); and for two minutes after it ended. A later request in the chat does not bring it back. */
  function shown() {
    if (!data || !data.commands.length || unavailable) return false;
    // Decision 0113: the card of this request is on the page and says what the bar says; the bar would only cover its heading.
    if (reviewAt !== null && owns(reviewAt)) return false;
    if (data.commands.some(command => command.state === "waiting" || active(command.state))) return true;
    if (data.endedAt === null) return busy;
    return now() - data.endedAt < keepMs;
  }

  function draw() {
    const visible = shown();
    root.hidden = !visible;
    main.toggleAttribute("data-run-card", visible);
    if (!visible || !data) return;
    const latest = data.commands.at(-1)!;
    // Decision 0112 section 3: a command that failed or timed out while the request still works on is not the end of the job. It is said quietly, and red is for a request that ended on it.
    const continuing = (latest.state === "failed" || latest.state === "timedOut") && data.endedAt === null && busy;
    root.style.setProperty("--run-card-top", `${header.offsetHeight}px`);
    root.dataset.state = continuing ? "continuing" : latest.state;
    root.toggleAttribute("data-quiet", !!quietFor(latest));
    const heading = t("runCardTitle", { folder: latest.folder });
    if (title.textContent !== heading) title.textContent = heading;
    const text = continuing ? lastWord(latest) : stateText(latest, ranCount());
    if (chip.textContent !== text) chip.textContent = text;
    if (purpose.textContent !== latest.purpose) purpose.textContent = latest.purpose;
    purpose.hidden = !latest.purpose;
    stop.hidden = !active(latest.state);
    drawChanges();
  }

  /** The button that says how many files changed (on the card and in the Commands sheet's header), only when the folders have something to show. */
  function drawChanges() {
    const text = files === 1 ? t("runChangesButtonOne") : t("runChangesButton", { n: files });
    if (changesButton.textContent !== text) changesButton.replaceChildren(text, icon("chevron", 14));
    changesButton.hidden = files <= 0;
    if (sheetChanges) sheetChanges.hidden = files <= 0;
  }
  /** The files the folders say changed, read when the commands' states change (not on each line they print). */
  async function loadChanges() {
    try {
      const next = await api<ChangesView>(`/api/conversations/${id}/changes`);
      if (disposed) return;
      files = changedFiles(next);
    } catch (error) {
      // Refused here (the relay): not asked for again. Anything else may pass, and is read again at the next change.
      if ((error as { status?: number }).status === 403) changesUnavailable = true;
    }
    if (!disposed) drawChanges();
  }
  function openChanges() {
    if (changesSheet || disposed) return;
    // Opened from the Commands sheet, it takes that one's place.
    panel?.close();
    changesSheet = openChangesSheet({ chat: id, running: () => !!data?.running, onClose: () => { changesSheet = undefined; } });
  }

  function schedule() {
    const wanted = !disposed && !unavailable && !!data && data.commands.length > 0;
    // A chat that was left takes its card with it; the timer must not outlive it.
    if (wanted && !tick) tick = setInterval(() => { if (!root.isConnected) { handle.dispose(); return; } draw(); drawSheet(); }, 1_000);
    else if (!wanted && tick) { clearInterval(tick); tick = undefined; }
  }

  async function load() {
    if (disposed || unavailable) return;
    // One read at a time; a change that arrives while it runs is read right after.
    if (loading) { again = true; return; }
    loading = true;
    try {
      const next = await api<View>(`/api/conversations/${id}/commands`);
      if (disposed) return;
      skew = next.now - Date.now();
      data = next;
      // Decision 0113: a card's Ran line opens the commands only while they are its request's own, which changes when a request ends.
      if (heldEnd !== next.endedAt) { heldEnd = next.endedAt; actions.held?.(); }
      // Decision 0108: the files are read again when a command is asked for, starts or ends, not for each line it prints.
      const states = next.commands.map(command => `${command.id}:${command.state}`).join(",");
      if (actions.changes && !changesUnavailable && next.commands.length && states !== signature) { signature = states; void loadChanges(); changesSheet?.refresh(); }
    } catch (error) {
      // Refused here (the relay): the card is not drawn, and is not asked for again. A chat that is not found may only not be made yet.
      if ((error as { status?: number }).status === 403) unavailable = true;
    } finally { loading = false; }
    if (disposed) return;
    draw(); drawSheet(); schedule();
    if (again) { again = false; void load(); }
  }

  /** The sheet: each command, newest last, with its line and its output; blocks are kept between draws so that a scrolled output and a selection stay as they are. */
  const blocks = new Map<string, { block: HTMLElement; where: HTMLElement; line: HTMLElement; state: HTMLElement; output: HTMLElement; cut: HTMLElement; copy: HTMLButtonElement; purpose: HTMLElement; text: string }>();
  let list: HTMLElement | undefined, note: HTMLElement | undefined, approvals: HTMLElement | undefined;

  function block(command: Command) {
    let found = blocks.get(command.id);
    if (found) return found;
    const purposeLine = h("h3", { className: "run-command-purpose", "data-testid": "run-command-purpose" });
    const where = h("p", { className: "run-command-where", "data-testid": "run-command-where" });
    const line = h("pre", { className: "run-command-line", "data-testid": "run-command-line" });
    const state = h("p", { className: "run-command-state", "data-testid": "run-command-state" });
    const output = h("pre", { className: "run-command-output", tabindex: "0", "data-testid": "run-command-output", "aria-label": t("runSheetOutput") });
    const cut = h("p", { className: "run-command-cut", "data-testid": "run-command-cut" }, t("runSheetCut"));
    const copy = h("button", { type: "button", className: "icon-button run-command-copy", "aria-label": t("runSheetCopy"), title: t("runSheetCopy"), "data-testid": "run-command-copy" }, icon("copy", 16)) as HTMLButtonElement;
    copy.onclick = () => {
      void navigator.clipboard?.writeText(blocks.get(command.id)?.text ?? "").then(() => {
        copy.replaceChildren(icon("check", 16)); copy.setAttribute("aria-label", t("copied")); copy.dataset.copied = "true";
        setTimeout(() => { copy.replaceChildren(icon("copy", 16)); copy.setAttribute("aria-label", t("runSheetCopy")); delete copy.dataset.copied; }, 1_500);
      }, () => {});
    };
    const element = h("article", { className: "run-command", "data-testid": "run-command" }, purposeLine, where, line, state, h("div", { className: "run-command-out" }, output, copy), cut);
    found = { block: element, where, line, state, output, cut, copy, purpose: purposeLine, text: "" };
    blocks.set(command.id, found);
    return found;
  }

  /** Decision 0118: "Ask again": the approval for this chat ends for that shared folder, and the sheet reads what is still approved. */
  async function askAgain(folder: string) {
    try { await api(`/api/conversations/${id}/commands/approval?folder=${encodeURIComponent(folder)}`, { method: "DELETE" }); } catch { /* the next read says what is still approved */ }
    if (!disposed) void load();
  }

  function drawSheet() {
    if (!panel || !list || !data) return;
    // Decision 0118: the folders whose commands are approved for this chat, one line each with the button that ends it; redrawn only when the words change, so that a button in use stays where it is.
    if (approvals) {
      const shown = data.approved ?? [], words = shown.map(item => `${item.folder}\n${t("runSheetApproved", { folder: item.name })}`).join("\n\n");
      if (approvals.dataset.shown !== words) {
        approvals.dataset.shown = words;
        approvals.replaceChildren(...shown.map(item => h("p", { className: "run-sheet-approval", "data-testid": "run-approval" },
          h("span", { "data-testid": "run-approval-text" }, t("runSheetApproved", { folder: item.name })),
          h("button", { type: "button", className: "button secondary small", "aria-label": t("runSheetAskAgainFor", { folder: item.name }), "data-testid": "run-approval-end", onclick: () => void askAgain(item.folder) }, t("runSheetAskAgain")))));
      }
      approvals.hidden = !shown.length;
    }
    // Decision 0113: the sheet says what it lists when the request ran more commands than the Host holds.
    if (note) {
      const total = ranCount(), more = total > data.commands.length;
      note.hidden = !more;
      const words = more ? t("runSheetLast", { shown: data.commands.length, total }) : "";
      if (note.textContent !== words) note.textContent = words;
    }
    const at = now();
    const ids = new Set(data.commands.map(command => command.id));
    for (const [key, held] of blocks) if (!ids.has(key)) { held.block.remove(); blocks.delete(key); }
    let previous: HTMLElement | null = null;
    for (const command of data.commands) {
      const held = block(command);
      held.block.dataset.state = command.state;
      if (held.purpose.textContent !== command.purpose) held.purpose.textContent = command.purpose;
      held.purpose.hidden = !command.purpose;
      const where = command.inside ? t("runSheetWhere", { folder: command.folder, inside: command.inside }) : command.folder;
      if (held.where.textContent !== where) held.where.textContent = where;
      if (held.line.textContent !== command.command) held.line.textContent = command.command;
      const took = command.state === "running" ? duration(at - (command.startedAt ?? at)) : command.durationMs !== undefined ? duration(command.durationMs) : "";
      const quiet = quietFor(command);
      const state = [word(command), took, quiet ? t("runCardQuiet", { time: quiet }) : ""].filter(Boolean).join(" · ");
      if (held.state.textContent !== state) held.state.textContent = state;
      const shownOutput = command.output || (command.state === "running" || command.state === "waiting" || command.state === "queued" ? "" : t("runSheetEmpty"));
      held.output.dataset.empty = command.output ? "false" : "true";
      if (held.text !== command.output) {
        // The end of the output is followed unless the person has scrolled up to read it.
        const out = held.output, atEnd = out.scrollHeight - out.clientHeight - out.scrollTop <= 24 || held.text === "";
        out.textContent = shownOutput;
        held.text = command.output;
        if (atEnd) out.scrollTop = out.scrollHeight;
      } else if (held.output.textContent !== shownOutput) held.output.textContent = shownOutput;
      held.cut.hidden = !command.cut;
      held.copy.hidden = !command.output;
      const after: Element | null = previous ? previous.nextElementSibling : list.firstElementChild;
      if (held.block !== after) list.insertBefore(held.block, after);
      previous = held.block;
    }
  }

  function openSheet() {
    if (panel || disposed) return;
    const opened = sheet({ testID: "run-sheet", className: "product-panel run-sheet", label: t("runSheetTitle"), onClose: () => { sheetChanges = undefined; clearInterval(panelTimer); panelTimer = undefined; panel = undefined; list = undefined; note = undefined; approvals = undefined; blocks.clear(); } });
    panel = opened;
    list = h("div", { className: "run-sheet-list", "data-testid": "run-sheet-list" });
    note = h("p", { className: "run-sheet-note", hidden: true, "data-testid": "run-sheet-note" });
    approvals = h("div", { className: "run-sheet-approvals", hidden: true, "data-testid": "run-approvals" });
    const close = h("button", { type: "button", className: "icon-button", "aria-label": t("runSheetClose"), "data-testid": "run-sheet-close", onclick: () => opened.close() }, icon("close", 18));
    opened.dialog.replaceChildren(
      h("div", { className: "product-panel-head" }, h("h2", { className: "product-panel-heading" }, t("runSheetTitle")), sheetChanges = h("button", { type: "button", className: "button secondary small", hidden: files <= 0, "data-testid": "run-sheet-changes", onclick: () => openChanges() }, t("changesTitle")) as HTMLButtonElement, close),
      h("div", { className: "product-panel-body run-sheet-body" }, approvals, note, list));
    drawSheet();
    close.focus();
    // While a command works its output is read again every two seconds; the Host's changes arrive sooner.
    panelTimer = setInterval(() => { if (data?.running) void load(); }, sheetRefreshMs);
    void load();
  }

  const handle: RunCard = {
    id,
    update(next, review = null) {
      const was = busy, had = reviewAt;
      busy = !!next?.busy;
      reviewAt = review;
      if (was !== busy) { draw(); void load(); } else if (had !== reviewAt) draw();
    },
    owns,
    openCommands(at) {
      void api<View>(`/api/conversations/${id}/commands`).then(next => next.endedAt !== null && at >= next.endedAt, () => false).then(held => {
        if (disposed) return;
        // Not theirs any more: the page reads them again, which draws the line as text.
        if (held) openSheet(); else void load();
      });
    },
    changed(chat) { if (chat === id) void load(); },
    dispose() {
      disposed = true;
      changesSheet?.close(); changesSheet = undefined;
      clearInterval(tick); tick = undefined;
      clearInterval(panelTimer); panelTimer = undefined;
      panel?.close(); panel = undefined;
      root.remove();
      main.removeAttribute("data-run-card");
    },
  };
  schedule();
  void load();
  return handle;
}

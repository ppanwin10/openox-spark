import { contentRevision, type DesktopCheck, type TerminalCheck } from "@openox/agent/linux";
import { terminalProgressEnabled } from "../config";
import type { TaskRun, TaskView } from "./task-authorization";
import { asksForChoice, asksHere } from "./terminal-screen";
import { holdsWords, isTabName, notedText, type Missing, type Sight, type Unseen, type Where, type Theirs } from "./looks";

/** Decision 0057, follow-through: what a quiet check or the final step of a follow-through found, shared by the schedules and computer-use modules. */
export type Blocker = "locked" | "bridge" | "screen" | "accessibility" | "off";
/** Decisions 0295 and 0296: why something stopped, said in the reader's language: it needs an approval, the computer stayed in use, someone came to it after the text was typed,
 * a follow-up the person counts on couldn't go on, a repeating task failed three times in a row, or it can never do its job. */
export type FailedReason = "approval" | "stayedInUse" | "typed" | "unsure" | "partway" | "own" | "repeated" | "ended";
type Worded = { summary: string; summaryZh: string };
export type FollowNotice = { kind: "blocked"; reason: Blocker | "inUse" } | { kind: "expired"; reason?: "unseen" }
  /** Decision 0300: it has happened, which is said whatever becomes of the last step. `finished`: what was seen, with nothing left to do. */
  | { kind: "finished"; summary: string } | { kind: "blocked"; reason: Blocker | "busy" | "inUse" } & Worded | { kind: "failed"; reason: "undone"; message: string } & Worded | { kind: "interrupted"; reason: "undone" } & Worded
  /** Decision 0300: nobody has seen for a while whether it has happened. Said in both languages here, so that every device shows the same. */
  | { kind: "unseen"; reason: Unseen; summary: string; summaryZh: string; seenAt?: number; button?: string; buttonZh?: string } | { kind: "failed"; message: string; reason?: FailedReason } | { kind: "interrupted"; reason?: "own" } | { kind: "stopped" } | { kind: "stopped" } & Worded
  | { kind: "terminal"; reason: "decision" | "uncertain" | "unchanged" | "changed" } | { kind: "terminal"; reason: "changed" } & Worded
  | { kind: "desktop"; reason: "decision" | "uncertain" | "missed" | "changed" }
  /** Decision 0058: OpenOx unlocked the Mac with the saved password, or the saved password didn't work and was forgotten. */
  | { kind: "unlocked"; quiet?: 1 } | { kind: "unlockFailed" }
  /** Decision 0306: someone touched the Mac while OpenOx had it unlocked, or it didn't lock again. */
  | { kind: "touched" | "stillOpen" } & Worded;
/** Decision 0073: the final step the person's own message asked for. It runs without the "Run a command" card: in this app, right after exactly this
 * text, this key once. */
export type AskedStep = { app: string; text: string; key: string };
export const terminalCondition = (condition: string | null) => terminalProgressEnabled() && /\bTerminal\b|终端/iu.test(condition ?? "");
export const askedInTerminal = (step?: AskedStep) => !!step && /^(?:Terminal|com\.apple\.Terminal|终端)$/iu.test(step.app);
export const terminalLine = (text: string) => text.length > 0 && text.length <= 4_000 && text === text.trim() &&
  !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(text);
export type TerminalView = { range: "visible" | "visible-tail"; title: string; target: string; binding?: string; sample: string;
  /** What it ended with, for comparing two reads of it. */ ending: string; decision: boolean; at: number; current(): boolean };
export type TerminalWatch = { bound?: boolean; unlockedByHost?: boolean; view?: TerminalView; confirmed?: TerminalView;
  /** Decision 0300: `named`: the words that tell this terminal from the others. Its title says what runs in it as well, so it changes, and it isn't written alike behind the person's work and in front. */
  expected?: Pick<TerminalView, "target" | "ending"> & { named?: string }; sent?: boolean; uncertainInput?: boolean;
  scope?: { target: string; unlock: boolean; active(): boolean } };
/** A window behind others is read with more of its text than the one in front, so two reads of the same screen only end alike; its borders and spacing left out. */
const endingOf = (text: string) => text.replace(/[\s─━═┄┈╭╮╰╯┌┐└┘│┃|-]+/gu, "").slice(-4_000);
export function sameEnding(one: string, two: string) {
  const [short, long] = one.length < two.length ? [one, two] : [two, one];
  return short === long || short.length >= 24 && long.endsWith(short);
}
export const sameTerminal = (view: TerminalView, expected: NonNullable<TerminalWatch["expected"]>) => !!expected.named && holdsWords(view.title, expected.named) || view.target === expected.target;
export function terminalView(pid: number, title: string, value: string, range: TerminalView["range"], current: () => boolean, binding?: string): TerminalView | undefined {
  if (!/[\p{L}\p{N}]/u.test(value)) return;
  const target = contentRevision(JSON.stringify(binding ? [pid, title, binding] : [pid, title]));
  return { range, title, target, binding, sample: contentRevision(target + value), ending: endingOf(value), decision: asksHere(value.trimEnd().split("\n").slice(-24)), at: Date.now(), current };
}

export function terminalStatus(watch: TerminalWatch, reply: string): TerminalCheck["status"] {
  const verdict = reply.trim().toUpperCase().replace(/[.。]$/u, "");
  if (!watch.view) return "uncertain";
  if (watch.view.decision || verdict === "DECISION") return "decision";
  if (watch.confirmed === watch.view && verdict === "READY") return "ready";
  return verdict === "WORKING" && !watch.confirmed ? "working" : "uncertain";
}

export type DesktopTarget = { bundleID: string; pid: number; window: string };
export type DesktopView = { target: DesktopTarget; sample: string; decision: boolean; at: number; current(): boolean };
export type DesktopWatch = { target: DesktopTarget; active(): boolean; view?: DesktopView; confirmed?: DesktopView;
  unlockedByHost?: boolean; expected?: string; changed?: boolean; input?: "pending" | "accepted" };

export function desktopView(app: { name: string; bundleID: string; pid: number }, title: string,
  elements: { role: string; label: string; value?: string; enabled?: false }[], current: () => boolean): DesktopView | undefined {
  const read = elements.some(item => {
    if (!/^(AXStaticText|AXTextArea|AXCell|AXRow)$/.test(item.role)) return false;
    const text = (item.role === "AXTextArea" ? item.value ?? "" : item.label).trim();
    return text !== title.trim() && text !== app.name.trim() && /[\p{L}\p{N}]/u.test(text);
  });
  if (!read) return;
  const target = { bundleID: app.bundleID, pid: app.pid, window: contentRevision(title) };
  const content = elements.map(item => [item.role, item.label, item.value, item.enabled]);
  const decision = elements.some(item => asksForChoice(item.label) || asksForChoice(item.value ?? "") ||
    item.role === "AXButton" && item.enabled !== false && /^(?:(?:approve|allow|deny|reject)\b|批准|允许|拒绝|同意)/iu.test(item.label.trim()));
  return { target, decision, sample: contentRevision(JSON.stringify(content)), at: Date.now(), current };
}

export function desktopStatus(watch: DesktopWatch, reply: string): DesktopCheck["status"] {
  if (!watch.view) return "missed";
  const verdict = reply.trim().toUpperCase().replace(/[.。]$/u, "");
  if (watch.view.decision || verdict === "DECISION") return "decision";
  if (watch.confirmed === watch.view && verdict === "READY") return "ready";
  return verdict === "WORKING" && !watch.confirmed ? "observed" : "uncertain";
}
/** `retry`: the Mac was busy with another chat, so try again at the next check; `stopped`: the person pressed Stop at the Mac. `token`: the final step's
 * claim on its follow-through. `typed`: what the final step has typed in the asked-for app (unset until it types there), `into` the input it named for that;
 * `askedDone`: the asked-for step
 * was used, or something else was done in that app, which may have changed what's on its line, so the rest of this step asks as usual. */
/** Decision 0300: `aimed`: a look whose end says met, not met or unknown; `where`: the one place it is for, `titled` once it was found by its title.
 * Decision 0296: `own`: the agent's own follow-up. `looked`: this look read that place (or, where none is named, something), so what it reports isn't a guess. `ending`: how it said the follow-up ends.
 * `inUse`: it needed the computer while someone was using it, or gave it back as they came: how long until it may be tried again. `sent`: the step asked for was done.
 * `onItsWay`: a step the Mac hasn't answered yet, so it may or may not have happened. `consented`: the person answered its card, so they are there and it needn't wait for them to leave.
 * `unlockAsked`: it showed the card to unlock the Mac. `stepRefused`: what was refused while they used the computer was a step, not a look. `acted`: how far a last step nobody named word for word has come.
 * `sources`: where a look has read something that isn't public: "here" (this computer, its files, chats and connectors) or the site a browser page was on. */
type Run = { schedule: string; /** The task's name. */ name?: string; chat: number; phase: "check" | "final"; aimed?: true; where?: Where; titled?: boolean; bundleID?: string; own?: true; looked?: boolean; /** What Ox read there itself once it had come forward. */ sight?: Sight; /** All it has typed stands on the line of the terminal in front. */ onLine?: boolean; /** The Mac was opened to read a window, and hasn't been shut since. */ peeked?: true; ending?: { tell: boolean; found: string }; inUse?: number; /** It let a request of the person's go first. */ theirs?: Theirs; /** Decision 0308: since when it waits in the middle of its work for its turn at the computer. */ aside?: number; /** What became of the words it had typed and not sent as it let go of the computer, until it has heard of it: taken out again, or not certain. */ words?: "out" | "unsure"; /** Until this, its words are being taken out. */ clearing?: Promise<void>; /** It has called something that does more than look, other than at the computer. */ did?: true; /** Exactly what it was to send had just gone out for the person's own request. */ already?: boolean; sent?: true; onItsWay?: "typing" | "sending" | "acting"; consented?: true; unlockAsked?: true; stepRefused?: true; acted?: "typed" | "partway"; sources?: Set<string>; blocked?: Blocker; computer?: boolean; /** Decision 0309: the Mac was locked, and opened for it. */ opened?: true; retry?: boolean; stopped?: boolean;
  token?: string; asked?: AskedStep; typed?: string; into?: string; askedDone?: boolean; terminal?: TerminalWatch; desktop?: DesktopWatch; task?: TaskRun };
type Named = { name: string; bundleID?: string | null };
// Spaces at either end of a terminal line don't change the command.
const spaces = (text: string) => text.replace(/^ +| +$/g, "");
/** Whether two asked-for steps may be the same step: the same text (as the exemption compares it) and key. The app isn't compared, since the exemption
 * takes its name or bundle ID; counting more waits as the same is the safe side. */
export const sameAskedStep = (one: AskedStep, other: AskedStep) => spaces(one.text) === spaces(other.text) && one.key === other.key;
const askedApp = (asked: AskedStep, app: Named) => [app.name, app.bundleID ?? ""].some(name => !!name && name.toLowerCase() === asked.app.trim().toLowerCase());
type Language = "en" | "zh-Hans";

const registries = new Map<string, FollowThroughRuns>();

/** The runs a follow-through has going, by conversation: a check in its own temporary chat, or the final step in the user's chat. */
export class FollowThroughRuns {
  static for(state: string) {
    let found = registries.get(state);
    if (!found) registries.set(state, found = new FollowThroughRuns());
    return found;
  }
  private readonly runs = new Map<number, Run>();
  candidate?: { conversation: number; request: string; id: string; view: DesktopView };
  terminalCandidate?: { conversation: number; request: string; view: TerminalView };
  taskCandidate?: { conversation: number; request: string; id: string; view: TaskView };
  clearCandidate(conversation: number) {
    if (this.candidate?.conversation === conversation) this.candidate = undefined;
    if (this.terminalCandidate?.conversation === conversation) this.terminalCandidate = undefined;
    if (this.taskCandidate?.conversation === conversation) this.taskCandidate = undefined;
  }
  /** Decision 0300: reads the one place in an app behind the person's work; the computer-use module does. */
  read?: (where: Where & { app: string }, run?: Pick<Run, "terminal">) => Promise<Sight | Missing>;
  /** The same where its windows may take a moment to be there. `goesOn`: whether it is worth trying again. */
  readSoon?: (where: Where & { app: string }, run?: Pick<Run, "terminal">, goesOn?: () => boolean) => Promise<Sight | Missing>;
  /** Decision 0309: opens a locked Mac for a look of this name, of that chat. What comes back locks it again: at once, or after a moment where the look goes on in front. undefined: it couldn't be opened. */
  open?: (chat: number, name: string) => Promise<((goesOn?: boolean) => void) | undefined>;
  /** The app a look is aimed at may have another name in the language of the computer. */
  opened(conversation: number, name: string, app: { bundleID: string } | null) {
    const run = this.runs.get(conversation);
    if (run?.where?.app && app && name.toLowerCase() === run.where.app.toLowerCase()) run.bundleID = app.bundleID;
  }
  /** A window or tab was read in this look: it counts only if it is the one the look is aimed at. */
  saw(conversation: number, app: { name: string; bundleID: string } | null, title: string | undefined, elements: Iterable<{ role: string; label: string; value?: string }>) {
    const run = this.runs.get(conversation), where = run?.where;
    if (!run || !app) return;
    if (!where || where.other) { run.looked = true; return; }
    if (!where.app || app.bundleID !== run.bundleID && ![app.name, app.bundleID].some(name => name.toLowerCase() === where.app!.toLowerCase())) return;
    if (!where.named || holdsWords(title ?? "", where.named) || !run.titled && [...elements].some(item => !isTabName(item) && holdsWords(`${item.label} ${item.value ?? ""}`, where.named!))) run.looked = true;
  }
  begin(conversation: number, run: Run) { this.runs.set(conversation, run); return run; }
  /** Decision 0307: an edited message puts another chat in the place of the one a run is for. */
  moved(from: number, to: number) { for (const run of this.runs.values()) if (run.chat === from) run.chat = to; }
  end(conversation: number, run: Run) { if (this.runs.get(conversation) === run) this.runs.delete(conversation); }
  get(conversation: number) { return this.runs.get(conversation); }
  /** A quiet check: it may look at the Mac but not act, and it can't set up more work. */
  check(conversation: number) { return this.runs.get(conversation)?.phase === "check"; }
  /** The latest thing in the way; an action that then succeeds clears it (see `acted`). */
  blocked(conversation: number, reason: Blocker) {
    const run = this.runs.get(conversation);
    if (run) run.blocked = reason;
  }
  /** Decision 0296: background work had to leave the computer to the person; how long until it may be tried again. */
  inUse(conversation: number, wait: number, look = false, theirs = false) {
    const run = this.runs.get(conversation);
    if (!run) return;
    run.inUse = wait;
    run.theirs = theirs ? "works" : undefined;
    if (!look) run.stepRefused = true;
  }
  usedComputer(conversation: number) {
    const run = this.runs.get(conversation);
    if (run) run.computer = true;
  }
  retry(conversation: number) {
    const run = this.runs.get(conversation);
    if (run) run.retry = true;
  }
  stopped(conversation: number) {
    const run = this.runs.get(conversation);
    if (run) run.stopped = true;
  }
  /** An app opened or an action went through: the step went ahead, so nothing earlier in this run holds it back. */
  acted(conversation: number) {
    const run = this.runs.get(conversation);
    if (run) { run.retry = false; run.blocked = undefined; }
  }
  /** Decision 0073: saves that a follow-through's asked-for step was used by the final step holding `token`, so a later final step (after a resume or
   * Keep waiting) asks as usual; it fails if that step no longer holds the follow-through (paused, deleted or begun again). Set by the schedules module. */
  spent?: (schedule: string, token: string | undefined) => Promise<void>;
  /** Decision 0073: text typed in the final step's asked-for app adds to what it has typed there, into the same input (`into`: the element it named,
   * if any); typing that names another input ends the exemption. */
  typed(conversation: number, app: Named, text: string, into?: string) {
    const run = this.runs.get(conversation);
    if (run?.phase !== "final" || !run.asked || !askedApp(run.asked, app)) return;
    if (run.typed === undefined) Object.assign(run, { typed: text, into });
    else if (into !== undefined && into !== run.into) run.askedDone = true;
    else run.typed += text;
  }
  /** Decision 0308: what it had typed couldn't be taken out, or didn't stand there any more. */
  unsureOfWords(conversation: number) { const run = this.runs.get(conversation); if (run) run.words = "unsure"; }
  /** Decision 0308: what it had typed has been taken out again, so nothing of its step is done. */
  tookBack(conversation: number) {
    const run = this.runs.get(conversation);
    if (run) { run.typed = run.into = undefined; if (run.acted === "typed") run.acted = undefined; run.askedDone = run.sent === true; run.words = "out"; }
  }
  /** Decision 0308: whether what it was to send had gone out already. Once it has sent it itself, that no longer matters. */
  wentAlready(conversation: number, already: boolean) { const run = this.runs.get(conversation); if (run) run.already = already; }
  /** What it has yet to hear of that; from now on it has. */
  tellsOfWords(conversation: number) { const run = this.runs.get(conversation), words = run?.words; if (run) run.words = undefined; return words; }
  /** Whether this key sends the text they asked for, right after exactly that was typed there: whatever let it through. */
  askedFor(conversation: number, app: Named, key: string) {
    const run = this.runs.get(conversation);
    return run?.phase === "final" && !!run.asked && key === run.asked.key && askedApp(run.asked, app) && run.typed !== undefined && !!spaces(run.typed) && spaces(run.typed) === spaces(run.asked.text);
  }
  /** Anything else done in that app (a click, a scroll, another key) may change what's on its line, so the rest of this step asks. */
  otherAction(conversation: number, app: Named) {
    const run = this.runs.get(conversation);
    if (run?.phase === "final" && run.asked && askedApp(run.asked, app)) run.askedDone = true;
  }
  /** Whether this key press is the step the person asked for: in that app, that key, right after typing exactly that text and nothing else there;
   * once. The use is saved before the key is sent; if that fails, it asks. */
  async askedStep(conversation: number, app: Named, key: string) {
    const run = this.runs.get(conversation);
    if (run?.phase !== "final" || !run.asked || run.askedDone || !askedApp(run.asked, app) || key !== run.asked.key || !this.spent) return false;
    if (run.typed === undefined || spaces(run.typed) !== spaces(run.asked.text) || !spaces(run.asked.text)) return false;
    run.askedDone = true;
    try { await this.spent(run.schedule, run.token); } catch { return false; }
    return true;
  }
  /** Decision 0308: gives that use back, where the key was held back before it went out. Set by the schedules module as well. */
  unspent?: (schedule: string, token: string | undefined, asked: AskedStep) => Promise<void>;
  async heldBack(conversation: number, asked: boolean) {
    const run = this.runs.get(conversation);
    if (!run) return;
    run.onItsWay = undefined;
    if (asked && run.asked) try { await this.unspent?.(run.schedule, run.token, run.asked); } catch {}
  }
  /** The Mac answered this run after all: an earlier busy Mac, or a blocker this call checked (the lock, the bridge, the switch, and the
   * permission it needs), no longer holds the follow-through back. */
  available(conversation: number, need: "screen" | "accessibility") {
    const run = this.runs.get(conversation);
    if (!run) return;
    run.retry = false;
    if (run.blocked && (["locked", "bridge", "off"].includes(run.blocked) || run.blocked === need)) run.blocked = undefined;
  }
}

/** The computer-use error codes that mean the Mac can't be used until something changes on it. */
export const blockerOf = (error: string): Blocker | undefined =>
  error === "locked" ? "locked" : error === "no_screen" ? "screen" : error === "no_accessibility" ? "accessibility" : undefined;

/** What a notification about a follow-through says; the chat shows the same in the reader's language. */
export function noticeBody(notice: FollowNotice, host: string, language: Language) {
  const zh = language === "zh-Hans";
  if ("summaryZh" in notice) return notedText(notice, language);
  switch (notice.kind) {
    case "desktop":
      switch (notice.reason) {
        case "missed": return zh ? "没能核实应用的最新内容。我没有执行下一步。" : "I couldn’t verify a fresh view of the app. I didn’t take the next step.";
        case "uncertain": return zh ? "我看到了应用，但还无法确认任务进度。" : "I saw the app but couldn’t confirm the task’s progress.";
        case "decision": return zh ? "应用可能在等你选择。我没有代答。" : "The app may be waiting for your choice. I haven’t answered.";
        case "changed": return zh ? "无法核实原来的任务或操作结果，已暂停。请核对后再恢复。" : "I paused because I couldn’t verify the original task or the result. Check before resuming.";
      }
      break;
    case "terminal":
      switch (notice.reason) {
        case "decision": return zh ? "终端可能在等你选择。我没代答，会继续查看。"
          : "Terminal may be waiting for your choice. I haven’t answered. I’ll keep checking.";
        case "uncertain": return zh ? "暂时无法确认终端里的进度。我会自动再查。"
          : "I can’t confirm progress in Terminal yet. I’ll check again automatically.";
        case "unchanged": return zh ? "连续三次看到的终端内容都一样，还不能确定任务是否卡住了。我会继续查看。"
          : "Terminal showed the same text three times. I can’t tell if the task has stalled. I’ll keep checking.";
        case "changed": return zh ? "我无法确认原来的终端或操作结果，已暂停。请先核对，再恢复任务。"
          : "I paused because I couldn’t verify the original Terminal or the result. Check before resuming.";
      }
      break;
    case "blocked":
      switch (notice.reason) {
        case "locked": return zh ? `${host} 已锁屏，我暂时没法继续。解锁后我会自己接着做，不用再告诉我。`
          : `${host} is locked, so I can't carry on yet. I'll continue by myself once it's unlocked, so there's no need to tell me.`;
        case "bridge": return zh ? `${host} 上的 OpenOx 没有运行，我暂时没法继续。等它重新打开，我会自己接着做。`
          : `OpenOx isn't running on ${host}, so I can't carry on yet. I'll continue by myself once it's open again.`;
        case "screen": return zh ? `要继续，${host} 上的 OpenOx 需要“屏幕录制”权限。在“系统设置 › 隐私与安全性”中打开后，我会自己接着做。`
          : `To carry on, OpenOx needs Screen Recording on ${host}. Turn it on in System Settings › Privacy & Security, and I'll continue by myself.`;
        case "accessibility": return zh ? `要继续，${host} 上的 OpenOx 需要“辅助功能”权限。在“系统设置 › 隐私与安全性”中打开后，我会自己接着做。`
          : `To carry on, OpenOx needs Accessibility on ${host}. Turn it on in System Settings › Privacy & Security, and I'll continue by myself.`;
        case "inUse": return zh ? `已经等到了。等 ${host} 没人用的时候，我再做最后一步。` : `It happened. I'll do the last step once nobody is using ${host}.`;
        case "off": return zh ? `${host} 上的“让 OpenOx 使用这台 Mac”已关闭。在“设置 › 主机与连接”中打开后，我会自己接着做。`
          : `"Let OpenOx use this Mac" is off on ${host}. Turn it on in Settings › Host and connections, and I'll continue by myself.`;
      }
      break;
    case "finished": return notice.summary || (zh ? "已完成。" : "Done.");
    case "expired": if (notice.reason === "unseen") return zh ? "到截止时间我还是看不到，不知道有没有等到。我已经停止等待。" : "I couldn't see it before the deadline, so I don't know whether it happened. I've stopped waiting.";
      return zh ? "到截止时间还没等到，我已经停止等待。" : "It didn't happen before the deadline, so I've stopped waiting.";
    case "failed": switch (notice.reason) {
      case "approval": return zh ? "下一步需要你批准，而我不能在后台问你。告诉我继续，我就在这里问你。" : "The next step needs your approval, which I can't ask for in the background. Tell me to go on and I'll ask you here.";
      case "stayedInUse": return zh ? "电脑一直有人在用，最后一步我没有做。还需要的话告诉我。" : "The computer stayed in use, so I didn't do the last step. Tell me if you still want it.";
      case "typed": return zh ? "我输入文字后有人用了电脑，所以没有发送。发送前请先看一眼。" : "Someone used the computer after I typed the text, so I didn't send it. Check it before you send it.";
      case "partway": return zh ? "最后一步做到一半有人用了电脑，我就停下了，可能只做了一部分。请看一眼。" : "Someone used the computer in the middle of the last step, so I stopped. Part of it may be done. Please check.";
      case "unsure": return zh ? "我按下回车时有人用了电脑，不确定有没有发出去。请看一眼。" : "Someone used the computer as I pressed Return, so I'm not sure it was sent. Please check.";
      case "own": return zh ? `这件事我没能继续跟进：${notice.message}` : `I couldn't keep following this: ${notice.message}`;
      case "repeated": return zh ? `连续三次没跑成，我先把它暂停了：${notice.message}` : `It failed three times in a row, so I've paused it: ${notice.message}`;
      case "ended": return zh ? `这个任务没法继续，已经结束：${notice.message}` : `This task can't go on, so it has ended: ${notice.message}`;
      default: return zh ? `有一次检查没能完成，我先停止等待：${notice.message}` : `A check couldn't finish, so I've stopped waiting: ${notice.message}`;
    }
    case "interrupted": if (notice.reason === "own") return zh ? "做到一半时 OpenOx 重启了，我不确定有没有完成。请看一眼，还需要的话告诉我。"
      : "OpenOx restarted while I was doing this, so I'm not sure it finished. Check it, and tell me if you still want it.";
      return zh ? "做这一步时 OpenOx 重启了，所以我先暂停了。请确认这一步有没有完成，再从卡片里恢复。"
      : "OpenOx restarted while I was doing this, so I've paused it. Check whether it happened, then resume it from its card.";
    case "stopped": return zh ? `已在 ${host} 上停止。在你从卡片里恢复之前，我不会再为这件事使用它。`
      : `Stopped at ${host}. I won't use it for this again until you resume it from its card.`;
    case "unlocked": return zh ? `已用保存的密码解锁 ${host}，以便继续。完成后会重新锁定。` : `Unlocked ${host} with your saved password to carry on. It locks again when I'm done.`;
    case "unlockFailed": return zh ? `保存的密码没能解锁 ${host}，我已停止使用它。下次需要时会再问你。`
      : `Your saved password didn't unlock ${host}, so I've stopped using it. I'll ask you again next time.`;
  }
}

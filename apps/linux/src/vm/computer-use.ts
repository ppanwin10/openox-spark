import { contentRevision, OxError, windowImageAction, type FunctionCall, type PromptAnswer, type PromptRequest, type TransientImage } from "@openox/agent/linux";
import { localDeviceID } from "../auth";
import { holdsWords, isMissing, isTabName, windowText } from "./looks";
import { awayMs, awayRetryMs, clearStatusEnabled, computerOrderEnabled, tidyStepsEnabled, unlockRecordEnabled, wholeFrontEnabled, computerOutlineOnly, computerPageEnabled, computerTakeOverEnabled, computerTrustEnabled, computerUseEnabled, fastComputerUseEnabled, macUnlockEnabled, lockWaitMs } from "../config";
import { isDesktopKey, servingRetryMs, type AgentTask, type ChatLabel, type CommandResult, type Computer } from "../computer";
import { computerEventsEnabled, computerFastFieldsEnabled, computerFieldProgressEnabled, computerHealthEnabled, computerPlansEnabled, createJSON, remoteAccessScreenEnabled, talkGuideEnabled, taskGrantsEnabled, terminalProgressEnabled, visibleTerminalEnabled, watchPreflightEnabled, windowViewEnabled, windowViewRequested } from "../config";
import { existsSync } from "node:fs";
import { realpath, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { alwaysApproveAnswer, approvalAnswer, Approvals, putThere, recordApproval } from "./approvals";
import { commitLabel, secretField } from "./browser/session";
import { Brought, passing, standing } from "./brought";
import type { ComputerRun, VMFactory } from "./context";
import { desktopProgressEnabled, messageGrantsEnabled } from "../config";
import { blockerOf, desktopView, FollowThroughRuns, noticeBody, sameEnding, sameTerminal, terminalView, type Blocker, type FollowNotice } from "./follow-through";
import { gitRuns, remotesOf } from "./git-remotes";
import { alsoRuns, calledIn, effectOf, leftBy, partsIn, runsProjectCode, staysHere, type Reading } from "./shell-line";
import { fromBang, fromHistory, onlyAnswers, risky, weighty } from "./terminal-lines";
import { shellAt, shells } from "./terminal-place";
import { isMail } from "./mail-programs";
import { endings, bare, OwnWords, type Judged, type Moment } from "./own-words";
import { agentPrograms, boxIn, holds, isMessage, programIn, programName, sendKeys, sendsIn, saysProgram, showsAnother, titleEnd, type Program } from "./terminal-programs";
import { afterPrompt, afterShell, asksHere, atPrompt, heldLine, isTerminalName, joinsDraft, questionOf, shellLine } from "./terminal-screen";
import { acceptsImages } from "./web/attach";

type App = { name: string; bundleID: string; pid: number };
type Named = { name: string; bundleID?: string };
type Front = { app: App | null; window: { title: string } | null };
type Point = { x: number; y: number };
type Element = Point & { id: string; role: string; label: string; value?: string; terminalText?: string; secure?: true; enabled?: false; width: number; height: number };
type PlanControl = Element & { controlID: string; focused: boolean; selected?: boolean; visible: boolean };
type PlanEvidence = { run: ComputerRun; bridge: number; person: number; route: string; windowID: string; controls: PlanControl[] };
type PlanInput = { computer: Computer; task: AgentTask; result?: undefined; windowID: string; controlID: string; stepID: string; prepare(): Promise<void> };
type Observation = Front & { id: string; conversation: number; elements: Map<string, Element>; /** The Mac app stopped before the end of it. */ stopped?: true; screenshot?: string; windowImage?: TransientImage; evidence?: PlanEvidence };
type Interrupted = { stopped: true } | { paused: true };
type Category = "delete" | "terminal" | "settings" | "install" | "trash";
type Verdict = "allow" | "ask" | "block" | "outside" | "unknown";

const limits = { elements: 150, label: 200, value: 1_000, terminal: 4_000, /** Letters in a message box; a text that is longer is a document. */ message: 4_000, outline: 36_000, screenshot: 5_000_000,
  /** Decision 0300: a window read behind the person's work, from its start and its end, and a terminal's text with what has scrolled away. */ behind: 300, earlier: 20_000,
  /** Decision 0311: the window in front. The Mac app gives its parts from the start, so it is asked for more than are kept. */ front: 300, asked: 500, whole: 48_000 };
const quiet = 1_500;
/** What fits, from the first on; `extra`: what each part takes besides its own JSON. */
function fromStart(elements: Element[], most: number, room: number, extra = 1) {
  let size = 0;
  const end = elements.slice(0, most).findIndex(item => (size += Buffer.byteLength(JSON.stringify(item)) + extra) > room);
  return elements.slice(0, end < 0 ? most : end);
}
/** Decision 0311: of a window that is too long its start, and twice as much of its end: there a chat or a page has its newest, and the box to write in. Only its start where the Mac app has stopped before the end. */
function bothEnds(elements: Element[], stopped: boolean) {
  const all = fromStart(elements, limits.front, limits.whole);
  if (all.length === elements.length || stopped) return all;
  return [...fromStart(elements, limits.front / 3, limits.whole / 3), ...fromStart(elements.toReversed(), limits.front * 2 / 3, limits.whole * 2 / 3).reverse()];
}
/** The last rows of a text, in so many bytes of JSON. */
function endOf(text: string, most: number) {
  const rows = text.split("\n");
  let size = 0, at = rows.length;
  while (at && (size += Buffer.byteLength(JSON.stringify(rows[at - 1]))) <= most) at--;
  return at < rows.length ? rows.slice(at).join("\n") : text.slice(-Math.floor(most / 6));
}
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
const fraction = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(Math.max(value, 0), 1) * 1_000) / 1_000 : 0;
const appOf = (value: unknown): App | null => isObject(value) && typeof value.name === "string" && typeof value.bundleID === "string" && Number.isInteger(value.pid)
  ? { name: text(value.name, limits.label), bundleID: text(value.bundleID, limits.label), pid: value.pid as number } : null;
const windowOf = (value: unknown) => isObject(value) && typeof value.title === "string" ? { title: text(value.title, 300) } : null;
const displayOf = (value: unknown) => isObject(value) && typeof value.width === "number" && typeof value.height === "number" && value.width > 0 && value.height > 0
  && Number.isFinite(value.width) && Number.isFinite(value.height) ? { width: Math.round(value.width), height: Math.round(value.height) } : null;
/** Decision 0071: the control that has focus after a step, its value only when it isn't secure. */
const terminalTextOf = (app: App | null, raw: Record<string, unknown>) => {
  if (!visibleTerminalEnabled() || app?.bundleID !== "com.apple.Terminal" || raw.role !== "AXTextArea") return;
  return (raw.terminalText === "visible" || raw.terminalText === "visible-tail") && typeof raw.value === "string" && raw.value && !raw.secure
    ? raw.terminalText : "unavailable";
};
const focusedOf = (value: unknown, app: App | null) => {
  if (!isObject(value)) return null;
  const secure = value.secure === true || secretField.test(text(value.label, limits.label));
  const terminalText = terminalTextOf(app, value);
  return { role: text(value.role, limits.label), label: text(value.label, limits.label),
    ...!secure && terminalText ? { terminalText } : {},
    ...!secure && terminalText !== "unavailable" && typeof value.value === "string" ? { value: text(value.value, 200) } : {}, ...secure ? { secure: true as const } : {} };
};
/** Decision 0071: why the look after a done step failed. The step itself was done, so this never says that nothing was. */
const lookFailure = (error: unknown) => {
  const reason = (error instanceof Error ? error.message : "").replace(/\s*Nothing was (?:done|sent|captured)\./g, "").trim();
  return `The step was done, but the look after it failed${reason ? `: ${reason}` : "."}`.slice(0, 300);
};
/** A letter key is the same key in either case ("L" is the L key; Shift is said with Shift+). */
const keyOf = (key: string) => key.replace(/(^|\+)([A-Z])$/, (_, plus: string, letter: string) => plus + letter.toLowerCase());
const jpeg = (value: unknown): value is string => typeof value === "string" && value.length <= limits.screenshot && /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(value);
const secret = (element: Element) => element.secure === true || secretField.test(element.label);
const character = (key: string) => /^(?:Shift\+)?(?:[^+]|Space)$/.test(key);
const typesInto = (action: string, key: string) => action === "type" || action === "press" && (character(key) || key === "ControlOrMeta+v");
const sameApp = (one: App | null, other: App | null) => !!one && !!other && one.pid === other.pid && one.bundleID === other.bundleID;
const unknownFront = (): Front => ({ app: null, window: null });
const uniqueControl = (controls: PlanControl[], label: string, role?: string) => {
  const matches = controls.filter(item => item.label === label && (role ? item.role === role : item.role === "AXTextField" || item.role === "AXTextArea"));
  return matches.length === 1 ? matches[0] : undefined;
};
const screenPage = () => computerPageEnabled() ? "the Computer page" : "the Desktop page";

const installers = new Set(["com.apple.installer", "com.apple.DiskImageMounter"]);
const packageFile = /\.(?:m?pkg|dmg)$/i;
const deleteLabel = /\b(?:move to (?:the )?(?:trash|bin)|empty (?:the )?(?:trash|bin)|delete|erase)\b|移到废纸篓|清倒废纸篓|删除|抹掉/i;
const trashLabel = /^(?:trash|bin|废纸篓)$/i;
const lineEditingKeys = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "Backspace"]);
const controlCharacter = /[\x00-\x08\x0a-\x1f\x7f\x85\u2028\u2029]/;
const pasteLabel = /^paste\b|^粘贴/i;
const unknownPlace = "Click at a place where OpenOx can't tell what stands there, as the window is too long.", unknownPlaceZh = "点一下窗口里的一处。窗口太长，OpenOx 看不出那里是什么。";
const reasons: Record<Category, string> = { delete: "Delete files", terminal: "Run a command", settings: "Change system settings", install: "Install software", trash: "Delete files" };
/** Decision 0093: each critical kind of step is a permission, with its fallback (the Permissions page lists them in this order). */
export const computerPermissions: { id: `ox.computer.${Category}`; label: string; fallback: "allow" | "ask" }[] = [
  { id: "ox.computer.terminal", label: "Run or stop something in a terminal", fallback: "ask" },
  { id: "ox.computer.settings", label: "Change a system setting", fallback: "ask" },
  { id: "ox.computer.delete", label: "Delete files for good", fallback: "ask" },
  { id: "ox.computer.install", label: "Install software", fallback: "ask" },
  { id: "ox.computer.trash", label: "Move files to the Trash", fallback: "allow" },
];
/** Decision 0297: a final step that only sends words to someone. Money, orders, deleting, publishing and the like ask each time; what stands in quotes is the message itself. */
const sendsWords = /\b(?:send|reply|message|answer|tell)\b|发(?![布表现生起票货动明展红])|回复|告诉|转告/i;
/** Decision 0303: the same in other words: queued for someone, handed or passed on. */
const passesOn = /\b(?:queue|hand|pass)\b|排(?:给|进)|交给|转给|传给|递给|转达|传达/i;
const morethanWords = /[$€£¥￥₹]|\b(?:pay|payment|buy|purchase|order|book|booking|reserve|checkout|subscribe|donate|tip|cash|money|gift|envelope|transfer|wire|refund|delete|erase|remove|post|publish|tweet|submit|sign|apply|accept|agree|confirm|install|trade|sell|withdraw|bid|invite|share|upload|file|photo|location|password|passcode|code)\b|付款|支付|购买|买单|下单|订购|预订|预约|订阅|转账|红包|打赏|捐款|退款|删除|清空|移除|发布|发表|提交|签署|同意|接受|确认|安装|上传|分享|文件|照片|定位|密码|验证码/i;
/** An amount of money that names no sign of it. */
const amounts = /\b(?:usd|eur|gbp|jpy|cny|rmb|cad|aud|chf|hkd|krw|inr|sgd|twd|mxn|brl|btc|eth|usdt|usdc|dollars?|bucks?|euros?|pounds?|yen|yuan|cents?)\b|\d\s*(?:元|块|角|美元|美金|欧元|英镑|日元|港币|人民币)/i;
/** A browser is any site, so a longer answer there would cover them all. */
const browsers = /^(?:com\.apple\.Safari|com\.google\.Chrome|org\.chromium|org\.mozilla|com\.microsoft\.edgemac|company\.thebrowser|com\.brave|com\.operasoftware|com\.vivaldi|com\.duckduckgo|com\.kagi|com\.openai\.atlas|ai\.perplexity|net\.imput|app\.zen-browser|org\.torproject|net\.waterfox|io\.gitlab\.librewolf|com\.sigmaos|ru\.yandex\.desktop|com\.naver\.Whale)/i;
const onlySends = (step: string, ...labels: string[]) => { const plain = step.replace(/"[^"]*"|“[^”]*”|「[^」]*」/g, " "); return (sendsWords.test(plain) || messageGrantsEnabled() && passesOn.test(plain)) && ![plain, ...labels].some(text => morethanWords.test(text) || amounts.test(text)); };
const grantNote = (grant: string, app: string) => grant === "ox.computer.terminal" ? "Always approve covers commands in a terminal. Deleting, acting as administrator and sending things out still ask. You can change it in Permissions."
  : `Always approve covers only messages sent in ${app}. You can change it in Permissions.`;
/** Decision 0303: whom a message goes to, with the permission that would let the assistant write there. */
type To = { action: string; app: string; place?: string };
/** What the assistant typed into the box of an agent's program (decision 0303): all of it since the box was last sent or cleared. `fresh`: nothing stood there before. */
type Typed = Moment & { pid: number; at: number; pieces: string[]; fresh: boolean };
type AgentBox = { program: Program; text: string; fresh: boolean; expects: { box: string; end: string }; /** The words are typed with their own Return, so they don't stand there before. */ typing?: true };
/** What the Mac app has to find there right before the key or the click: the box of an agent's program under its window's title, or what the assistant has typed. */
type Expects = { box: string; end: string } | { drafts: string[]; boxes?: string };
/** The button for sending, as it is called in other languages than English. */
const sendLabel = /^(?:发送|傳送|寄出|送信|보내기|senden|envoyer|enviar|invia|verzenden|skicka|wyślij|отправить|gönder)(?:$|[\s(（,，])/i;
/** What has the keyboard and is no box: Return presses it, or goes on in it. */
const noBox = /^AX(?:Button|Link|List|Outline|Table|Row|Cell|Grid|Menu\w*|PopUpButton|CheckBox|Radio\w+|Image|Tab\w*|Slider|DisclosureTriangle|Toolbar)$/;
/** Why a card for a message offers no longer answer. */
const holdsMore = "The message box may also hold something that OpenOx didn't put there.", holdsMoreZh = "输入框里可能还有不是 OpenOx 放进去的内容。";
const cannotRead = "OpenOx can't read the message box of this app, so it asks each time.", cannotReadZh = "OpenOx 读不到这个 app 的输入框，所以每次都会问。";
/** Decision 0303: the last two lines of a card with an answer that allows more: what it allows and where to take it back, which stands beside that answer, and what goes on asking. */
const allowsMore = (what: string, still: string, zh: { what: string; still: string }) => {
  const more = `From now on, ${what} are allowed in every chat. To take it back, choose “Take back” in the chat, or tap the avatar and open Approvals.`;
  return { lines: [more, still], translated: { [more]: `以后${zh.what}都允许，所有对话都算。想收回，点聊天里的“收回”，或点头像打开“审批”。`, [still]: zh.still } };
};
/** The card for a message, in the Host's words. */
const messageWords = ({ app, place }: To) => {
  const name = place ? `${app} in ${place}` : app, zh = place ? `${place} 里的 ${app}` : app, title = `Send a message to ${name}`;
  const more = allowsMore(`messages to ${name}`, "Paying, deleting, passwords and system settings ask every time.", { what: `给 ${zh} 发消息`, still: "付款、删除、密码和系统设置每次都会问。" });
  return { title, more: more.lines, translated: { "zh-Hans": { [holdsMore]: holdsMoreZh, [cannotRead]: cannotReadZh, [title]: `发消息给 ${zh}`, ...more.translated } } };
};
const commandsMore = allowsMore("commands in a terminal", "Deleting, installing, changing settings, acting as administrator and sending things out ask every time.",
  { what: "在终端里运行命令", still: "删除、安装、改设置、用管理员身份运行和向外发送每次都会问。" });
/** Decision 0298: a line that stands at a shell's prompt, and what it would do there. On a card, `words` say it in one sentence with what follows from it, the command itself is folded, and approving
 * covers the same (`covers`) for the rest of the request. */
type ShellStep = { text: string; reading: Reading; tty: string; /** Not there before it. */ makes: { paths: string[]; simulators: string[] } };
type Plain = { words: { does: string; then: string; zh: { does: string; then: string } }; command: string; covers?: string };
const coversMore = "Approving it covers more of the same in this request.", coversMoreZh = "批准后，这次请求里同样的操作不再问。";
const coversSame = "Allowing it covers more of the same in this request.", coversSameZh = "允许后，这次请求里同样的操作不再问。";
const coversJudged = "Always approve covers commands in a terminal. Deleting, installing, changing settings, acting as administrator and sending things out still ask. You can change it in Permissions.",
  coversJudgedZh = "选“始终批准”后，在终端里运行命令不再询问；删除、安装、改设置、用管理员身份运行和向外发送仍会问你。可以在“权限”里更改。";
const onlyLooked = { does: "Run a command that only looks.", then: "It changes nothing.", zh: { does: "运行一条只查看的命令。", then: "不会改动任何东西。" } };
const everyday = { does: "Run a command that works on files here.", then: "It deletes nothing, and nothing leaves this computer.", zh: { does: "运行一条处理本机文件的命令。", then: "不会删除内容，也不会向外发送。" } };
const permissionOf = (kind: Category) => computerPermissions.find(item => item.id === `ox.computer.${kind}`)!;
const trustReasons: Record<Category, string> = { delete: "Delete files for good", terminal: "Run a command", settings: "Change a system setting", install: "Install software",
  trash: "Move files to the Trash" };
const keySymbols: Record<string, string> = { ControlOrMeta: "⌘", Control: "⌃", Alt: "⌥", Shift: "⇧", Enter: "↩", Backspace: "⌫", Delete: "⌦", Tab: "⇥", Escape: "⎋",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Home: "↖", End: "↘", PageUp: "⇞", PageDown: "⇟" };
const keyName = (key: string) => key.split("+").map(part => keySymbols[part] ?? (part.length === 1 ? part.toUpperCase() : part)).join("");
const isTerminal = (app: Named | null) => !!app && [app.bundleID, app.name].some(isTerminalName);
const isSettings = (app: Named | null) => !!app && (app.bundleID === "com.apple.systempreferences" || /^system (?:settings|preferences)$/i.test(app.name));
const isInstaller = (app: Named | null) => !!app && (installers.has(app.bundleID ?? "") || packageFile.test(app.name) || /\binstall(?:er)?\b/i.test(app.name));

// Decision 0093: what runs or stops something in a terminal, whatever order a key's modifiers come in.
const combo = (key: string) => { const parts = key.split("+"); return { base: parts.at(-1)!, mods: new Set(parts.slice(0, -1)) }; };
const only = (key: string, base: string, ...mods: string[]) => { const found = combo(key); return found.base === base && found.mods.size === mods.length && mods.every(mod => found.mods.has(mod)); };
/** The control character a key sends to a terminal (⌃, with any Shift or Option, without ⌘), as its lowercase key; undefined for any other key. */
const controlOf = (key: string) => { const { base, mods } = combo(key); return mods.has("Control") && !mods.has("ControlOrMeta") ? base.toLowerCase() : undefined; };
// Return runs the line, and so do ⌃M and ⌃J (the same bytes) and ⌃O (which then brings up the next line from the history).
const runKey = (key: string) => combo(key).base === "Enter" || ["m", "j", "o"].includes(controlOf(key) ?? "");
// ⌃[ is Escape; ⌘. is Terminal's Break, as ⌃C.
const stopKey = (key: string) => combo(key).base === "Escape" || ["c", "d", "z", "\\", "["].includes(controlOf(key) ?? "") || only(key, ".", "ControlOrMeta");
/** A mail program's own keys for sending. */
const mailSends = (app: App, key: string) => { const { base, mods } = combo(key); return isMail(app.bundleID) && mods.has("ControlOrMeta") && (base === "Enter" || mods.has("Shift") && (base.toLowerCase() === "d" || /superhuman/i.test(app.bundleID) && base.toLowerCase() === "z")); };
const closeKey = (key: string) => only(key, "w", "ControlOrMeta") || only(key, "w", "ControlOrMeta", "Shift") || only(key, "w", "ControlOrMeta", "Alt");
const quitKey = (key: string) => only(key, "q", "ControlOrMeta");
// Pasted text can run: lines pasted into a shell without bracketed paste, or into a program reading its input, run as they arrive.
const pasteKey = (key: string) => { const { base, mods } = combo(key); return mods.has("ControlOrMeta") && base.toLowerCase() === "v"; };
// What the other ⌃ keys do at a prompt: edit the line, move through the history, search, redraw. Any other goes to what's running there.
const editingControls = new Set(["a", "b", "e", "f", "g", "h", "i", "k", "l", "n", "p", "q", "r", "s", "t", "u", "v", "w", "y", "_", "-", "/", "2", "@", "space", "tab",
  "arrowleft", "arrowright", "arrowup", "arrowdown"]);
const stopLabel = /^(?:terminate|kill|quit|close|end)\b|^(?:终止|结束|退出|关闭)/i;
// Terminal's own New Command and New Remote Connection run what's in them.
const runLabel = /^(?:run|connect|运行|连接)$/i;
const lineBreaks = /[\x00-\x08\x0a-\x1f\x7f\x85\u2028\u2029]/;
const moveToTrash = /\bmove to (?:the )?(?:trash|bin)\b|移到废纸篓/i;
// Decision 0093: in Finder, what deletes for good: its buttons, and the question it asks when an item can't go to the Trash (a network volume).
const permanentLabel = /^(?:delete(?: immediately)?|erase|empty(?: (?:the )?(?:trash|bin))?|删除|立即删除|抹掉|清倒(?:废纸篓)?)(?:…|\.\.\.)?$/i;
const permanentText = /deleted immediately|can.t undo|permanently|立即删除|无法撤销|永久/i;
const confirmKeys = new Set(["Enter", "Space", "ControlOrMeta+d", "ControlOrMeta+Backspace", "ControlOrMeta+Delete"]);
// Decision 0093: in System Settings, what only looks around.
const settingsBrowse = new Set(["AXRow", "AXCell", "AXOutline", "AXList", "AXTable", "AXGroup", "AXScrollArea", "AXStaticText", "AXLink", "AXTab", "AXTabGroup",
  "AXDisclosureTriangle", "AXImage", "AXHeading"]);
const settingsFields = new Set(["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]);
// Controls an arrow key changes (a slider, a stepper, a choice among buttons).
const textFields = new Set(["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]);
/** Keys that only change what is being written, where the keyboard is in a box. */
const edits = /^(?:ControlOrMeta\+a|Control\+u|Backspace|Delete|(?:Shift|Alt|Option)\+Enter)$/;
const valueControls = new Set(["AXSlider", "AXIncrementor", "AXStepper", "AXRadioButton", "AXRadioGroup", "AXComboBox", "AXPopUpButton", "AXMenuButton", "AXValueIndicator",
  "AXColorWell", "AXDateField", "AXTimeField"]);
const settingsKeys = new Set(["Tab", "Shift+Tab", "Escape", "ControlOrMeta+f", "ControlOrMeta+[", "ControlOrMeta+]", "ControlOrMeta+w", "ControlOrMeta+q", "ControlOrMeta+h",
  "ControlOrMeta+m"]);
const navigationButton = /(?:…|\.\.\.)$|^(?:back|cancel|close|done|返回|取消|关闭|完成)$/i;
const searching = (element: Element | undefined) => !!element && (element.role === "AXSearchField" || /^(?:search|搜索)$/i.test(element.label.trim()));

type TerminalStep = "run" | "stop" | "close" | "quit" | "paste" | "key";
/** Decision 0093: what of a step in a terminal runs or stops something there; nothing else in a terminal asks. `program`: the agent's program in front, as last seen, in which other keys than Return may send too (decision 0303). */
function terminalStep(action: string, key: string, typed: string, subject: Element | undefined, program?: Program): TerminalStep | undefined {
  const sends = (pressed: string) => !!program && sendsIn(program, pressed);
  if (action === "press") {
    // ⌃I is the same byte as Tab.
    if (runKey(key) || messageGrantsEnabled() && controlOf(key) === "q" || sends(controlOf(key) === "i" ? "Tab" : key)) return "run";
    if (stopKey(key)) return "stop";
    if (closeKey(key)) return "close";
    if (quitKey(key)) return "quit";
    if (pasteKey(key)) return "paste";
    const control = controlOf(key);
    return control !== undefined && !editingControls.has(control) ? "key" : undefined;
  }
  if (action === "type") return lineBreaks.test(typed) || typed.includes("\t") && sends("Tab") ? "run" : undefined;
  if (!["click", "double_click"].includes(action)) return undefined;
  const label = subject?.label.trim() ?? "";
  return stopLabel.test(label) ? "stop" : runLabel.test(label) ? "run" : pasteLabel.test(label) ? "paste" : undefined;
}

/** Those, where a tab sends as Return does. */
const moreControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x85\u2028\u2029]/;
// Decision 0093: control characters other than Return's (CR, LF), and tabs: they move the cursor, edit the line or complete it in ways the Host can't see.
const otherControls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\x85\u2028\u2029\t]/;
// Decision 0093: words that make a command wait for more when they come first (compound commands, zsh's loops), and words that may come before them.
const compoundStarts = new Set(["if", "then", "else", "elif", "fi", "case", "esac", "for", "while", "until", "select", "do", "done", "function", "coproc", "foreach", "end",
  "repeat", "[[", "]]", "{", "}"]);
const commandPrefixes = new Set(["time", "-p", "!", "nocorrect", "noglob"]);
/** Decision 0093: a command the Host is sure the shell finishes when Return is pressed: on each line, outside quotes, none of | & ; ( ) { } < > # or a backtick,
 * no $[, no trailing backslash, closed quotes, no compound command first, no history expansion (! but as a word or before =, or a line starting ^), and in
 * double quotes no substitution ($( ${ $[ or a backtick). Anything else (a pipeline, a redirect, a loop) may leave the shell waiting, so the line isn't known
 * after it. An alias or function that opens a compound command can't be seen. */
function simple(text: string) {
  for (const line of text.split(/\r\n|[\r\n]/)) {
    if (line.trimStart().startsWith("^")) return false;
    const words = line.trim().split(/\s+/);
    let first = 0;
    while (commandPrefixes.has(words[first] ?? "")) first++;
    if (compoundStarts.has(words[first] ?? "")) return false;
    let quote: string | undefined, ansi = false;
    for (let index = 0; index < line.length; index++) {
      const char = line[index]!;
      const next = line[index + 1] ?? "";
      if (quote) {
        if (char === quote) quote = undefined;
        else if (quote === "\"" && (char === "`" || char === "!" || char === "$" && "([{".includes(next))) return false;
        else if (char === "\\" && (quote === "\"" || ansi)) index++;
      } else if (char === "\\") {
        if (index === line.length - 1) return false;
        index++;
      } else if (char === "'" || char === "\"") { quote = char; ansi = char === "'" && line[index - 1] === "$"; }
      else if ("|&;(){}<>#`".includes(char) || char === "$" && next === "[") return false;
      else if (char === "!" && !(/^\s?$/.test(line[index - 1] ?? "") && /^[\s=]?$/.test(next))) return false;
    }
    if (quote !== undefined) return false;
  }
  return true;
}
/** `unseen`: something the Host can't see was put on this line (a completion, an earlier command, a paste) or changed it. */
type Line = { known: boolean; text: string; unseen?: true };
const unknownLine: Line = { known: false, text: "" }, unseenLine: Line = { ...unknownLine, unseen: true };
/** The line once the cursor may be anywhere on it, or on another: what stood there is still there. */
const elsewhere = (line: Line) => line.text || line.unseen ? unseenLine : unknownLine;
/** Decision 0093: a terminal's command line after a step that went through, as far as the Host can tell. Known only from a fresh line (a new tab or window,
 * ⌃C, or Return on a known, finished command), by typing at its end: whatever moves the cursor, edits or completes makes it unknown. */
function nextLine(before: Line, action: string, key: string, typed: string): Line {
  if (action === "scroll") return before;
  if (action === "type") {
    let end = typed.length - 1;
    while (end >= 0 && !lineBreaks.test(typed[end]!) && typed[end] !== "\t") end--;
    if (end < 0) return { ...before, text: before.text + typed };
    const rest = typed.slice(end + 1);
    if (typed[end] !== "\r" && typed[end] !== "\n") return { ...unseenLine, text: rest };
    const ran = before.text + typed.slice(0, end);
    return { known: before.known && !otherControls.test(ran) && simple(ran), text: rest };
  }
  if (action !== "press") return elsewhere(before);
  const control = controlOf(key);
  // A line that ends in a backslash goes on with the next one.
  if (combo(key).base === "Enter" || control === "m" || control === "j") return before.known && simple(before.text) ? { known: true, text: "" } : before.text.endsWith("\\") ? unseenLine : unknownLine;
  if (control === "c" || only(key, "t", "ControlOrMeta") || only(key, "n", "ControlOrMeta")) return { known: true, text: "" };
  // ⌃U empties the line only when the cursor is at its end, as it is while the Host knows the line.
  if (control === "u") return before.known ? { known: true, text: "" } : before.unseen ? unseenLine : unknownLine;
  if (key === "Backspace") return { ...before, text: before.text.slice(0, -1) };
  if (key === "Space") return { ...before, text: `${before.text} ` };
  if (/^[^+]$/.test(key)) return { ...before, text: before.text + key };
  if (/^Shift\+[a-z]$/i.test(key)) return { ...before, text: before.text + key.slice(-1).toUpperCase() };
  return ["ControlOrMeta+c", "ControlOrMeta+k"].includes(key) ? before : key === "Escape" ? { ...before, known: false } : unseenLine;
}

/** Decision 0093: whether a step in System Settings changes a setting; looking around doesn't. A key goes to the control that really has focus. */
function settingsChange(action: string, key: string, subject: Element | undefined) {
  const search = searching(subject), field = !!subject && settingsFields.has(subject.role), browse = !!subject && settingsBrowse.has(subject.role);
  switch (action) {
    case "scroll": case "right_click": return false;
    case "type": return !search;
    case "drag": return true;
    case "press": {
      if (settingsKeys.has(key) || search) return false;
      // Not knowing what has focus, any other key may change something.
      const { base, mods } = combo(key);
      if (!subject || [...mods].some(mod => mod !== "Shift")) return true;
      if (/^(?:Arrow|Page|Home$|End$)/.test(base)) return valueControls.has(subject.role);
      // Return presses the sheet's default button even from a list; Backspace or Delete removes a list's item.
      if (["Enter", "Backspace", "Delete"].includes(base)) return true;
      return !browse;
    }
    default:
      if (!subject) return true;
      if (browse || field) return false;
      return subject.role === "AXButton" ? !navigationButton.test(subject.label.trim()) : true;
  }
}

/** Decision 0093: the kind of a step with OPENOX_COMPUTER_TRUST: only what's critical has one. `alert`: Finder may be asking whether to delete for good. */
function trustCategory(action: string, key: string, typed: string, subject: Element | undefined, app: App | null, drop: Element | undefined, alert = false, program?: Program): Category | undefined {
  const parts = key.split("+"), base = parts.at(-1)!;
  const opens = action === "double_click" || action === "press" && ["Enter", "ControlOrMeta+o", "ControlOrMeta+ArrowDown"].includes(key);
  if (isInstaller(app) || opens && packageFile.test(subject?.label ?? "")) return "install";
  if (isSettings(app)) return settingsChange(action, key, subject) ? "settings" : undefined;
  if (isTerminal(app)) return terminalStep(action, key, typed, subject, program) ? "terminal" : undefined;
  if (action === "drag" && trashLabel.test(drop?.label ?? "")) return "trash";
  if (app?.bundleID !== "com.apple.finder") return undefined;
  const label = subject?.label.trim() ?? "";
  if (action === "press" && confirmKeys.has(key) && (alert || permanentLabel.test(label))) return "delete";
  const chosen = ["click", "double_click"].includes(action) || action === "press" && ["Enter", "Space"].includes(key);
  if (chosen && (deleteLabel.test(label) || permanentLabel.test(label))) return moveToTrash.test(label) ? "trash" : "delete";
  return action === "press" && parts.includes("ControlOrMeta") && ["Backspace", "Delete"].includes(base) ? parts.includes("Shift") || parts.includes("Alt") ? "delete" : "trash" : undefined;
}

/** Decision 0093: a card's two lines with OPENOX_COMPUTER_TRUST: what the step does, then the step. A command shows only what the Host knows is on its line:
 * all of it, or (not knowing what was there before) what the agent typed at its end. */
function trustLines(kind: Category, action: string, key: string, typed: string, subject: Element | undefined, app: Named | null, line: Line,
  trash: boolean, program?: Program): [string, string] {
  const step = stepLine(action, subject, key, typed, trash);
  if (kind !== "terminal") return [trustReasons[kind], step];
  switch (terminalStep(action, key, typed, subject, program)) {
    case "run": {
      if (action !== "type" && action !== "press") return ["Run a command", step];
      // Everything up to the typed text's last line break runs (each line a command, shown with ↵); what follows stays on the line.
      let end = typed.length - 1;
      while (end >= 0 && !lineBreaks.test(typed[end]!)) end--;
      const sent = action === "type" ? typed.slice(0, Math.max(end, 0)) : "", runs = `${line.text}${sent}`.trim();
      // The whole command, only when the Host knows all of it and it's short enough to read; otherwise the end it knows, under words that say so.
      const returns = action !== "type" || typed[end] === "\r" || typed[end] === "\n";
      if (line.known && returns && !otherControls.test(sent) && runs.length <= 1_000) {
        return runs ? ["Run a command", visible(runs)] : [action === "press" ? `Press ${keyName(key)}` : step, "It answers what's running here."];
      }
      return ["Run what's on the command line", runs ? `…${visible(runs.slice(-300))}` : step];
    }
    case "paste": return ["Paste into the command line", step];
    case "key": return [`Press ${keyName(key)}`, "It goes to what's running here."];
    case "close": return ["Close a window or tab", step];
    case "quit": return [`Quit ${app?.name ?? "the app"}`, step];
    default: return ["Stop what's running", step];
  }
}

function category(action: string, key: string, typed: string, subject: Element | undefined, app: App | null, drop: Element | undefined): Category | undefined {
  const parts = key.split("+"), base = parts.at(-1)!;
  const opens = action === "double_click" || action === "press" && ["Enter", "ControlOrMeta+o", "ControlOrMeta+ArrowDown"].includes(key);
  if (isInstaller(app) || opens && packageFile.test(subject?.label ?? "")) return "install";
  if (isSettings(app)) return "settings";
  if (isTerminal(app) && (action === "press" ? !character(key) && !lineEditingKeys.has(key) : action === "type" ? controlCharacter.test(typed)
    : ["click", "double_click"].includes(action) && pasteLabel.test(subject?.label ?? ""))) return "terminal";
  if (action === "drag" && trashLabel.test(drop?.label ?? "")) return "delete";
  if (app?.bundleID !== "com.apple.finder") return undefined;
  const chosen = ["click", "double_click"].includes(action) || action === "press" && ["Enter", "Space"].includes(key);
  return chosen && deleteLabel.test(subject?.label ?? "") || action === "press" && parts.includes("ControlOrMeta") && ["Backspace", "Delete"].includes(base) ? "delete" : undefined;
}

/** Decision 0093: what a card shows of typed text, so it reads as it runs: invisible format characters (direction overrides, zero widths) as their codes, tabs as ⇥. */
const plainly = (text: string) => text.replace(/\t/g, "⇥").replace(/\p{Cf}/gu, char => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
const visible = (text: string) => text.replace(/\r\n|[\r\n\x85\u2028\u2029]/g, "↵").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, control => control === "\x7f" ? "␡" : String.fromCharCode(0x2400 + control.charCodeAt(0)));

function stepLine(action: string, subject: Element | undefined, key: string, typed: string, trash = false) {
  const label = subject?.label;
  if (action === "drag" && trash) return label ? `Drag "${label}" to the Trash` : "Drag to the Trash";
  switch (action) {
    case "click": return label ? `Click "${label}"` : "Click a point on the screen";
    case "double_click": return label ? `Double-click "${label}"` : "Double-click a point on the screen";
    case "right_click": return label ? `Right-click "${label}"` : "Right-click a point on the screen";
    case "type": return `Type "${visible(typed).slice(0, 200)}"`;
    case "press": return label && key === "Enter" ? `Press Enter on "${label}"` : `Press ${keyName(key)}`;
    case "scroll": return "Scroll";
    default: return "Drag";
  }
}

function elementOf(raw: unknown, app: App | null, terminal = limits.terminal): Element | undefined {
  if (!isObject(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > 128) return undefined;
  const label = text(raw.label, limits.label), secure = raw.secure === true || secretField.test(label);
  const terminalText = !secure && terminalTextOf(app, raw);
  const value = !secure && terminalText !== "unavailable" && ["string", "number", "boolean"].includes(typeof raw.value)
    // What a terminal shows last is what counts.
    ? terminalText ? String(raw.value).slice(-terminal) : String(raw.value).slice(0, limits.value) : "";
  return { id: raw.id, role: text(raw.role, 40), label, ...(value ? { value } : {}), ...terminalText ? { terminalText } : {}, ...(raw.secure === true ? { secure: true as const } : {}),
    ...(raw.enabled === false ? { enabled: false as const } : {}), x: fraction(raw.x), y: fraction(raw.y), width: fraction(raw.width), height: fraction(raw.height) };
}

/** Decision 0049, computer use: the agent sees and acts in the Host Mac's apps through the OpenOx Mac app's bridge, with the Browser rules (0045). */
export const computerUseModule: VMFactory = context => {
  if (!computerUseEnabled()) return {};
  const host = context.hostID, approvals = Approvals.for(context.paths.state), brought = new Brought(context.paths.data), announced = new WeakSet<AgentTask>(), follows = FollowThroughRuns.for(context.paths.state);
  const attempted = new WeakSet<ComputerRun>(), unresolved = new WeakSet<ComputerRun>();
  const eligible = (id: number, readOnly = false) => {
    const run = context.computerRun?.(id);
    return run && (computerPlansEnabled() || readOnly && talkGuideEnabled()) && !context.relayOrigin?.(id) && !run.correction() && run.epoch === context.contentEpoch?.()
      && context.computer?.()?.planEpoch !== undefined ? run : undefined;
  };
  let owner: AgentTask | undefined, latest: Observation | undefined, front = unknownFront(), focused: Element | undefined, cardAnswered = false;
  const log = (call: FunctionCall, op: string, app: Named | null, detail = "") =>
    context.logs.info("computer", `${op} conversation=${call.conversationId} app=${JSON.stringify(app?.name ?? "")} bundle=${app?.bundleID || "none"}${detail}`);
  const problem = (error: string, op: "observe" | "open_app" | "act", message?: string) => {
    switch (error) {
      case "no_screen": return new OxError("unavailable", `Allow Screen Recording for OpenOx on ${host} so the assistant can see the screen. Nothing was captured.`,
        "Tell the user to turn on Screen Recording for OpenOx in System Settings › Privacy & Security, then ask again.");
      case "no_accessibility": return new OxError("unavailable", `Allow Accessibility for OpenOx on ${host} so the assistant can use its apps. Nothing was sent.`,
        "Tell the user to turn on Accessibility for OpenOx in System Settings › Privacy & Security, then ask again.");
      case "locked": return new OxError("unavailable", `The Mac is locked, so the assistant can't use ${host} right now. Nothing was done.`,
        macUnlockEnabled() ? "Say in one sentence that it's locked. If the user wants OpenOx to unlock it, call ox.computer.unlock." : "Tell the user to unlock the Mac, then ask again.");
      case "element_gone": return new OxError("invalid_state", "That element is no longer on the screen.", "Call ox.computer.observe again and use an element ID from its result.");
      case "window_changed": return new OxError("invalid_state", "The approved window changed, is covered or is no longer available. No image was shared.",
        "Stop. Do not try another window or request another picture unless the user asks.");
      case "not_found": return new OxError("not_found", message || "That wasn't found on the screen.", "Observe the screen, or ask the user which app to use.");
      case "bridge": return message ? new OxError("unavailable", `${message}${op === "act" ? " The step may or may not have happened." : ""}`, "Observe the screen before trying again.")
        : new OxError("unavailable", `OpenOx isn't running on ${host}.`, "Tell the user to open OpenOx on that Mac. Don't use the browser or another computer instead.");
      default: return new OxError("operation_failed", `The computer couldn't ${op === "observe" ? "see the screen" : op === "open_app" ? "open the app" : "finish the step"}${message ? `: ${message}` : "."}`,
        "Observe the screen before trying again.");
    }
  };
  const forget = (conversation: number) => {
    follows.clearCandidate(conversation);
    if (owner?.conversation !== conversation) return;
    latest = undefined;
    front = unknownFront();
    focused = undefined;
  };
  const session = (task: AgentTask) => {
    if (owner === task) return;
    owner = task;
    latest = undefined;
    front = unknownFront();
    focused = undefined;
    cardAnswered = false;
    // Stopping at the Mac is a No to all that this chat has typed and not sent, whatever the assistant is doing by then.
    task.stopped.addEventListener("abort", () => letGo({ chat: task.conversation }), { once: true });
  };
  /** Decision 0057: a follow-through's quiet check may look (observe, open an app) but not act; its final step runs in the chat like the user's own turn. */
  const allowed = async (call: FunctionCall, op: "observe" | "open_app" | "act") => {
    // Decision 0084: work that came through the relay never reaches the computer, though computer use is on, unless the person has turned the screen gate on for the relay.
    if (context.relayOrigin?.(call.conversationId) && !remoteAccessScreenEnabled()) {
      throw new OxError("unavailable", "The computer can't be used from this connection. Nothing was done.",
        "Tell the user the computer isn't available from outside their home network, and that they can ask again at home or at the computer.");
    }
    const follow = follows.get(call.conversationId);
    if (follow) follows.usedComputer(call.conversationId);
    follows.clearCandidate(call.conversationId);
    if (follow?.task) {
      follow.task.check();
      if (op === "observe") follow.task.view = undefined;
      if (op === "open_app" || op === "act" && call.args.action !== "scroll") follow.task.skip("outside");
      return;
    }
    if (follow?.terminal?.scope && (!follow.terminal.scope.active() || context.relayOrigin?.(call.conversationId) ||
        op === "open_app" && !["Terminal", "com.apple.Terminal"].includes(String(call.args.app)) ||
        op === "observe" && (call.name !== "ox.computer.observe" || call.args.screenshot !== false || call.args.app !== undefined) ||
        op !== "act" && follow.typed !== undefined && !follow.terminal.sent))
      throw new OxError("permission_denied", "Only the approved Terminal window and step are available.");
    if (follow?.desktop) {
      const watch = follow.desktop;
      if (op !== "act") watch.view = undefined;
      if (!watch.active() || context.relayOrigin?.(call.conversationId) ||
        op === "open_app" && call.args.app !== watch.target.bundleID ||
        op === "observe" && (call.name !== "ox.computer.observe" || call.args.screenshot !== false || call.args.app !== undefined)) {
        throw new OxError("permission_denied", "This check only supports the original app and an outline without a picture.");
      }
    }
    if (follow?.terminal && op !== "act") follow.terminal.view = undefined;
    if (follow?.phase === "check") {
      if (op === "act") throw new OxError("permission_denied", "A follow-through check only looks, so nothing was sent. The final step runs in the chat once the condition is met.",
        "Finish this check with one line on what you saw.");
      return;
    }
    if (approvals.scheduled(call) || context.goalTask?.(call.conversationId) || await approvals.discoveryRun?.(call.conversationId)) {
      throw new OxError("permission_denied", "The assistant uses this computer only in chats the user starts.", "Tell the user to ask for this in a chat.");
    }
  };
  /** The chat that the computer is used for: of work in a hidden one, that is the one it belongs to. */
  const labelFor = async (call: FunctionCall): Promise<ChatLabel> => {
    const home = call.chat === call.conversationId ? follows.get(call.conversationId)?.chat ?? call.chat : call.chat, summary = await call.profile.summary(home);
    return { chat: summary.mainChat ? "Main chat" : summary.title, mainChat: summary.mainChat === true, home };
  };
  const failure = (call: FunctionCall, error: string, op: "observe" | "open_app" | "act", message?: string) => {
    const blocker = blockerOf(error);
    if (blocker) follows.blocked(call.conversationId, blocker);
    return problem(error, op, message);
  };
  const ready = (computer: Computer, need: "screen" | "accessibility", call?: FunctionCall) => {
    const state = computer.desktop, op = need === "screen" ? "observe" : "act";
    const blocker: Blocker | undefined = !state.bridge ? "bridge" : state.locked ? "locked" : need === "screen" ? state.screen ? undefined : "screen" : state.accessibility ? undefined : "accessibility";
    if (blocker && call) follows.blocked(call.conversationId, blocker);
    if (!state.bridge) throw problem("bridge", op);
    if (state.locked) throw problem("locked", op);
    if (need === "screen" ? !state.screen : !state.accessibility) throw problem(need === "screen" ? "no_screen" : "no_accessibility", op);
  };
  /** Decision 0296: background work never asks for the computer: it lets go, and tries again once nobody is using it. */
  const leave = (call: FunctionCall, wait: number, message: string, soon = false): never => {
    // A check only looks, whichever way it tried.
    // Decision 0310: nor is a window that couldn't be read behind the lock only a look at the screen: there is no other way to it.
    const run = follows.get(call.conversationId), peeks = typeof call.args.app === "string" && call.name === "ox.computer.observe", look = call.name === "ox.computer.observe" && !peeks || run?.phase === "check", last = run?.phase === "final" && !run.asked, behind = peeks ? "" : "An app's window can still be read with ox.computer.observe and app.";
    follows.inUse(call.conversationId, soon ? wait : Math.max(wait, awayRetryMs()), look, soon);
    forget(call.conversationId);
    throw new OxError("unavailable", message, last && run.own ? `${behind} The step isn't tried again: say what happened and what is left, so that the user can tell you to go on.`.trim()
      : last && look ? `${behind} If something is left to do at the computer, call ox.computer.open_app for it now, though it will be refused: Ox then does it once nobody is using it. Otherwise only say what happened.`
      : `End now without another step at the computer; Ox tries again once nobody is using it. ${behind}`.trim());
  };
  const background = (id: number) => { const run = follows.get(id); return !!run && !run.task && (run.own === true || run.phase === "check" || !run.consented && context.computer?.()?.readsInBackground === true); };
  /** Decision 0296: background work takes each step at the computer only while nobody has used it for a few minutes. An older Mac app can't say, so the agent's own follow-ups then only read. */
  const whenAway = async (call: FunctionCall, computer: Computer) => {
    const run = follows.get(call.conversationId);
    if (!run || !background(call.conversationId) || !computer.desktop.bridge) return;
    if (computer.serving) {
      const typed = computer.agentConversation === call.conversationId && unsent(call.conversationId) !== undefined;
      // One that has typed something may send it first, if that comes at once.
      if (!typed || call.name !== "ox.computer.act" || call.args.action === "type") {
        if (typed) await call.untimed(() => takeOut(call, computer, call.conversationId));
        await standAside(call, computer);
      }
    }
    // Decision 0309: nor while a device of the person's shows the lock screen.
    const idle = computer.lockWatched ? 0 : await computer.idle();
    if (idle === undefined ? !run.own : idle >= awayMs()) return;
    log(call, "left", null, ` idle=${idle === undefined ? "unknown" : Math.round(idle / 1_000)}`);
    leave(call, awayMs() - (idle ?? 0), `Someone is using ${host}, so nothing was done there.`);
  };
  /** What runs beside the chats, also when the person has let its step go on, or it has a window of its own. */
  const besideThem = (id: number) => { const run = follows.get(id); return !!run && run.chat !== id; };
  /** Whether a request of the person's has the computer, or is being worked on and may need it. */
  const theirTurn = (call: FunctionCall, computer: Computer) => computer.serving || computer.heldFrom(call.conversationId) !== undefined && !besideThem(computer.agentConversation!);
  /** An empty box would look to it as if its message had gone out, so it hears what became of its words. */
  const inBetween = (words?: "out" | "unsure") => new OxError("conflict", `${host} was needed for something else in between, so nothing was done just now.${words === "out" ? " The text you had typed was taken out again. It wasn't sent." : words ? " It isn't certain what became of the text you had typed: it may still stand there, or have gone out." : ""}`,
    `Another app may be in front. Open the one you were using, look, and go on from where you were.${words === "unsure" ? " Don't type the text again before you know which it is." : ""}`);
  /** Waits in line, as long as it takes, which isn't working time. Whether it had to. */
  const inLine = async (call: FunctionCall, waits: () => boolean, most = Infinity) => {
    const run = follows.get(call.conversationId), aside = (since: number | undefined) => { if (run) run.aside = since; context.emit({ type: "schedules" }); };
    if (!waits()) return false;
    aside(Date.now());
    try { await call.untimed(async () => { for (let waited = 0; waited < most && !call.signal.aborted && waits(); waited += 250) await Bun.sleep(250); }); } finally { aside(undefined); }
    return true;
  };
  /** Whether it waits in line: a last step that has something to do. A look only takes a moment and is taken again soon, and one that only has news to tell does so without another look. */
  const waitsInLine = (run: ReturnType<typeof follows.get>) => run?.phase === "final" && !(run.own && !run.asked);
  /** Decision 0308: what the person has asked for comes first at the computer. A last step waits for that in the middle of its work, and goes on from there. `cut`: this one was on its way already. */
  const standAside = async (call: FunctionCall, computer: Computer, cut = false) => {
    const run = follows.get(call.conversationId);
    log(call, "left", null, ` for=request${waitsInLine(run) ? " waits=true" : ""}`);
    if (waitsInLine(run)) {
      computer.makeRoom(call.conversationId);
      forget(call.conversationId);
      await inLine(call, () => theirTurn(call, computer));
      if (!theirTurn(call, computer)) {
        const acts = call.name === "ox.computer.act";
        if (!acts && !cut) return;
        if (acts && cut) throw new OxError("conflict", `${host} was needed for a request of the user's while this was on its way, so it isn't certain whether it was done.`, "Open the app and look whether it was, before you do anything again.");
        throw inBetween(follows.tellsOfWords(call.conversationId));
      }
    }
    leave(call, servingRetryMs, `The user's own request comes first at ${host}, so nothing was done there.`, true);
  };
  /** What has been typed in the terminals that can't be read, by the app. */
  const onLines = new Map<number, Typed | undefined>();
  /** The line in a terminal where a chat has typed something that hasn't gone out yet. */
  const lineOf = (chat: number) => [inBox, ...onLines.values()].find(typed => typed?.chat === chat && typed.pieces.some(piece => piece.trim()));
  /** Where a chat has typed something that hasn't gone out yet, however long ago: a line in a terminal, or the box of an app. */
  const unsent = (chat: number) => lineOf(chat)?.pid ?? ownWords.unsent(chat);
  type Left = "out" | "other" | "stays" | "unseen";
  const emptyBox = async (call: FunctionCall, computer: Computer, app: App, holder: number): Promise<Left> => {
    const field = await keyboardIn(call, computer, app), words = field && ownWords.judge(app.pid, { chat: holder, turn: {}, epoch: computer.personEpoch }, [{ ...field.item, letters: field.letters }], true, true);
    if (typeof words !== "object") return "other";
    for (const key of ["ControlOrMeta+a", "Backspace"]) if (!(await computer.command("act", { action: "press", key, pid: app.pid, expects: words })).ok) return "other";
    return (await keyboardIn(call, computer, app))?.letters === 0 ? "out" : "stays";
  };
  /** ⌃U takes out what stands before the cursor, which is all that has been typed there. */
  const emptyLine = async (call: FunctionCall, computer: Computer, app: App, typed: Typed): Promise<Left> => {
    const pressed = async (expects?: AgentBox["expects"]) => (await computer.command("act", { action: "press", key: "Control+u", pid: app.pid, ...expects ? { expects } : {} })).ok;
    const texts = endings(typed.pieces), fresh = typed.fresh && typed.epoch === computer.personEpoch, seen = await frontTerminal(call, computer, app);
    // Whoever has used the computer since may have left a line of their own there.
    if (!seen) return typed.epoch === computer.personEpoch && await pressed() ? "unseen" : "other";
    const box = boxIn(seen.foot), end = titleEnd(seen.title), line = box ? undefined : shellLine(seen.text)?.text;
    if (box ? !end || !texts.some((text, index) => holds(box, text, fresh && !index)) : line === undefined || !texts.some(text => bare(text) === bare(line))) return "other";
    if (!await pressed(box ? { box: box.block, end: end! } : undefined)) return "other";
    // It may not be drawn yet. An empty box can have a hint of the program's in it.
    for (const wait of [50, 250, 500]) {
      await Bun.sleep(wait);
      const now = await frontTerminal(call, computer, app), left = now && (box ? boxIn(now.foot)?.text : shellLine(now.text)?.text);
      if (left !== undefined && !(bare(left) && texts.some(text => bare(text).startsWith(bare(left))))) return "out";
    }
    return "stays";
  };
  /** The words of a chat that couldn't be taken out for another one and may still stand there, by the app. */
  const leftThere = new Map<number, { chat: number; words: string }>();
  /** Decision 0308: what a chat has typed and not sent is taken out again, if nothing else stands there. The Mac app compares once more at each key. */
  const takeOut = async (call: FunctionCall, computer: Computer, holder: number) => {
    const app = front.app, at = unsent(holder), stays = () => { leftThere.set(at!, { chat: holder, words: ownWords.words(holder, at!) ?? "" }); follows.unsureOfWords(holder); };
    if (at === undefined) return;
    if (at !== app?.pid) return stays();
    const typed = lineOf(holder), left = typed ? await emptyLine(call, computer, app, typed) : await emptyBox(call, computer, app, holder);
    log(call, "room", app, ` words=${left}`);
    // A Return that was still on its way has been answered by now, and its words count as sent.
    if (unsent(holder) === undefined) return;
    // If they stand there all the same, the step counts as begun, and the person hears of it.
    if (left === "other" || left === "stays") return stays();
    if (typed) { commandLines.delete(app.pid); onLines.delete(app.pid); }
    letGo({ chat: holder });
    follows.tookBack(holder);
  };
  /** Decision 0308: while the words of a chat are being taken out, nothing of it reaches the computer: a Return would go into an empty box. */
  const cleared = async (call: FunctionCall) => { const going = follows.get(call.conversationId)?.clearing; if (going) await call.untimed(() => going); return !!going; };
  /** Whether the chat that has the computer lets go of it for this one: work beside a chat for the person's request, and, while it only waits on its card, for other such work too. */
  const givesRoom = (call: FunctionCall, computer: Computer, holder: number) => computerOrderEnabled() && besideThem(holder) && (!besideThem(call.conversationId) || computer.free);
  /** What runs beside the chats lets go of the computer. What is on its way is finished first, and a message it has typed goes out or is taken out again. */
  const makeRoom = async (call: FunctionCall, computer: Computer) => {
    const holder = computer.heldFrom(call.conversationId);
    if (holder === undefined || !givesRoom(call, computer, holder)) return;
    let waited = 0;
    for (; waited < 2_000 && computer.agentConversation === holder && (computer.acting || !computer.asks && unsent(holder) !== undefined); waited += 50) await Bun.sleep(50);
    // One that has ended meanwhile leaves its text, which is what it was to do.
    const run = follows.get(holder);
    if (!run || computer.agentConversation !== holder) return;
    let over = () => {};
    run.clearing = new Promise(resolve => { over = resolve; });
    try {
      // What had just got past that is on its way by now.
      for (; waited < 2_300 && computer.acting; waited += 50) await Bun.sleep(50);
      if (computer.agentConversation !== holder) return;
      await call.untimed(() => takeOut(call, computer, holder));
      log(call, "room", null, ` from=${holder}`);
      computer.makeRoom(holder);
    } finally { run.clearing = undefined; over(); }
  };
  /** Decision 0308: what has gone out of a message box lately, by whom of the two, so that the other doesn't send the same words to the same place. */
  const went: { app: string; place: string; words: string; at: number; beside: boolean }[] = [], toldOfIt = new Set<string>(), sameWordsMs = 180_000;
  const placeOf = () => (front.window?.title ?? "").replace(/^\(\d+\)\s*/, "");
  /** Holds back words that the other of the two has just sent to a window with this title, or to this program in a terminal. Neither says which conversation is open there, so the assistant looks; and the person may want them sent again. */
  const notTwice = async (call: FunctionCall, computer: Computer, app: App, words: string, program?: Program) => {
    const beside = besideThem(call.conversationId), place = program ?? placeOf(), other = went.findLast(item => item.app === app.bundleID && item.place === place && item.beside !== beside && item.words === bare(words) && Date.now() - item.at < sameWordsMs), told = `${call.conversationId} ${other?.at}`;
    if (!other || toldOfIt.has(told)) return;
    toldOfIt.add(told);
    if (toldOfIt.size > 200) toldOfIt.delete(toldOfIt.values().next().value!);
    if (beside) follows.wentAlready(call.conversationId, true);
    log(call, "commit", app, " twice=true");
    const ago = Math.max(1, Math.round((Date.now() - other.at) / 1_000));
    throw new OxError("conflict", `Exactly this went to ${program ? `${programName(program)} in ` : ""}${app.name} already ${ago} s ago, sent ${beside ? "for the user's own request" : "by your work in the background"}. Nothing was sent now, and the text still stands in the box.`,
      `Look whether it was this conversation: then these words stand in it above the box. If they do, take them out of the box${program ? " with Control+u" : ""} and ${beside ? "count it as done, and end with what the user still needs to know" : "say that it has been sent, unless the user wants it sent again"}. If they don't, do this step once more.`);
  };
  /** Decision 0308: what a yes was for that came while the computer was needed for something else: these words in that place (a window, a program in a terminal, or a folder at a shell's prompt), and, for a step that does more than send them, what the
   * card said and what else the window showed. `at`: when it was asked for. */
  type Yes = { app: string; place?: string; typed: string; step: string; shown: string; at: number };
  const letGoOn = new Map<number, Yes>();
  /** When OpenOx has done something in an app that may open another conversation there. */
  const moved = new Map<string, number>();
  /** Whether the conversation that was open in that app may be another one by now. No title says so, and the words are typed anew wherever that is. */
  const mayBeAnother = async (computer: Computer, { app, at }: Yes) => (moved.get(app) ?? 0) >= at || await computer.usedSince(app, at);
  /** `cut`: this step was on its way already. */
  const halted = async (call: FunctionCall, task: AgentTask, cut = true): Promise<Interrupted> => {
    if (task.stopped.reason === "agent") await standAside(call, context.computer!()!, cut);
    if (task.stopped.reason === "person") leave(call, awayMs(), `Someone came back to ${host}, so OpenOx let go of it at once.`);
    const off = task.stopped.reason === "off";
    if (off) follows.blocked(call.conversationId, "off"); else follows.stopped(call.conversationId);
    if (!announced.has(task)) {
      announced.add(task);
      await call.update({ message: off ? `Computer use was turned off on ${host}.` : `Stopped at ${host}.` });
      context.computer?.()?.recordAgent(task.conversation, front.app, "stopped");
    }
    log(call, "stopped", front.app, ` by=${off ? "off" : "mac"}`);
    return { stopped: true };
  };
  /** `handBack` (decision 0092): the answer that gives the computer back; the Host gives it for the person who hands back elsewhere. */
  const ask = async (call: FunctionCall, task: AgentTask, request: PromptRequest, action?: string, handBack?: string) => {
    task.asking++;
    // Decision 0306: it is about the window as it is now, and goes by itself after a minute.
    task.brief = action === windowImageAction;
    const before = call.profile.pendingPrompt(call.conversationId)?.id;
    const reply = action ? approvalAnswer(call, action, "once", request) : call.untimed(() => call.ask(request));
    const prompt = call.profile.pendingPrompt(call.conversationId)?.id;
    if (handBack && prompt && prompt !== before) task.waitingCard = { id: prompt, answer: handBack };
    // Decision 0308: a card of what runs beside the chat stays when that lets go of the computer for the person's request.
    const withdraw = () => { if (prompt && prompt !== before && task.stopped.reason !== "agent") call.profile.cancelPrompt(call.conversationId, prompt); };
    const deadline = action === windowImageAction ? setTimeout(withdraw, 60_000) : undefined;
    if (task.stopped.aborted) withdraw();
    else task.stopped.addEventListener("abort", withdraw, { once: true });
    try {
      const answer = await reply, run = follows.get(call.conversationId);
      // The person is there and said yes, so a last step of theirs goes on from here as any request they make.
      if (run && !run.own && answer.kind === "answer" && answer.text !== "Deny") run.consented = true;
      return answer;
    } finally {
      clearTimeout(deadline);
      if (handBack) task.waitingCard = undefined;
      task.asking--;
      task.brief = false;
      task.usedAt = Date.now();
      task.quietUntil = Date.now() + quiet;
      task.stopped.removeEventListener("abort", withdraw);
      cardAnswered = true;
    }
  };
  const pause = async (call: FunctionCall, computer: Computer, task: AgentTask): Promise<Interrupted | undefined> => {
    let paused = false;
    const app = front.app;
    for (;;) {
      const controllers = computer.controllers;
      if (task.stopped.aborted) return halted(call, task);
      if (task.state.kind !== "paused" && !controllers.length) {
        // Decision 0092: handed back before its card came, it still says paused, so the agent looks at the screen again first.
        const handed = task.handedBack === true;
        task.handedBack = false;
        if (handed && !paused) { forget(call.conversationId); log(call, "paused", app, " by=hand-back"); }
        if (paused || handed) computer.recordAgent(call.conversationId, app, "paused");
        return paused || handed ? { paused: true } : undefined;
      }
      // Nobody sees a quiet check, so it doesn't wait on a card: it ends, and the next check tries again.
      if (follows.check(call.conversationId) || follows.get(call.conversationId)?.terminal?.scope) { log(call, "paused", app, " by=check"); return { paused: true }; }
      paused = true;
      // Decision 0092: who paused it is kept (the device that took control, after it has let go), so the card says what happened.
      const before = computerTakeOverEnabled() && task.state.kind === "paused" ? task.state : undefined;
      const by = controllers.length ? "control" : before?.by ?? "local", device = controllers[0] ?? (by === "control" ? before?.device : undefined);
      const shut = by === "local" && task.state.kind === "paused" && task.state.locked === true;
      if (shut) task.told = true;
      task.state = { kind: "paused", by, ...device ? { device } : {}, ...shut ? { locked: true as const } : {} };
      // Decision 0092: the card names the agent and hands back; answered anywhere (the card, full-screen control, the Computer page), the agent goes on.
      const agent = computerTakeOverEnabled() ? await context.profile().identity.get().then(identity => identity.name || "OpenOx", () => "OpenOx") : "";
      const handBack = `Hand back to ${agent}`;
      const answer = await ask(call, task, agent ? { kind: "page", title: shut ? "OpenOx locked the computer" : "You're using the computer", page: "desktop", done: handBack,
        body: by === "control" && device ? `${agent} paused while you control ${host} from ${device}. Hand it back when you're done; it looks at the screen again first.`
          : shut ? `Someone touched the mouse or keyboard of ${host}. ${agent} is waiting; hand it back when you're done.`
          : `Someone is using the mouse or keyboard on ${host}. ${agent} is waiting; hand it back when you're done.` }
        : { kind: "page", title: shut ? "OpenOx locked the computer" : "Paused while you use the Mac", page: "desktop", done: "Continue",
          body: controllers.length ? `${controllers[0]} is in control of ${host}. End control on ${screenPage()}, then choose Continue.`
            : shut ? `Someone touched the mouse or keyboard of ${host}. When you're done, choose Continue and OpenOx looks at the screen again before its next step.`
            : `Someone is using the mouse or keyboard on ${host}. When you're done, choose Continue and OpenOx looks at the screen again before its next step.` }, undefined, agent ? handBack : undefined);
      log(call, "paused", app, ` by=${by} answer=${JSON.stringify(answer.kind === "answer" ? answer.text : "cancelled")}`);
      if (task.stopped.aborted) return halted(call, task);
      if (answer.kind !== "answer") {
        letGo({ chat: call.conversationId });
        throw new OxError("cancelled", "The user stopped this computer task. Nothing more was sent.", "Stop. Don't use the computer again unless the user asks.");
      }
      // Decision 0092: handing back ends control on any device still holding it (it goes back to watching), so the agent can go on.
      if (agent) computer.endControl();
      if (agent && call.handedOff !== undefined) task.resuming = Date.now();
      task.state = { kind: "working" };
      forget(call.conversationId);
    }
  };
  /** One line in the chat and a notification, by the Host (decision 0058). */
  const tell = async (chat: number, notice: FollowNotice) => {
    void context.chatNotice?.(chat, { ...notice, name: host, host, at: Date.now() })?.catch(() => {});
    const summary = await context.profile().summary(chat).catch(() => undefined);
    context.notify({ tag: `conversation-${chat}`, url: `/#/c/${chat}`, urgency: "normal", title: () => summary?.mainChat ? "Main chat" : summary?.title ?? host,
      body: language => noticeBody(notice, host, language) });
  };
  /** Decision 0306: said in the chat, with a notification, when someone touched the Mac while OpenOx had it unlocked and no card says so, or when it doesn't lock. */
  const warn = (chat: number, what: "touched" | "stillOpen") => void tell(chat, what === "touched"
    ? { kind: what, summary: `Someone touched the mouse or keyboard of ${host} while OpenOx had it unlocked. OpenOx locked it at once.`, summaryZh: `OpenOx 解锁 ${host} 期间有人碰了鼠标或键盘，已经马上锁上。` }
    : { kind: what, summary: `OpenOx couldn’t lock ${host} after using it. Please check on it.`, summaryZh: `OpenOx 用完 ${host} 后没能锁上，请去看一下。` });
  /** A chat hears "Unlocked" once for a follow-through, though each of its checks unlocks the Mac and it locks again in between, and once for a request (decision 0306). */
  const toldUnlocked = new Set<string>();
  const unlocked = async (call: FunctionCall, chat: number) => {
    const about = follows.get(call.conversationId)?.schedule ?? approvals.requestOf(call);
    const run = follows.get(call.conversationId);
    // Decision 0309: of work beside the chats it is in the record.
    if (run && (run.own || unlockRecordEnabled())) return;
    if (about) {
      if (toldUnlocked.has(about)) return;
      toldUnlocked.add(about);
      if (toldUnlocked.size > 200) toldUnlocked.delete(toldUnlocked.values().next().value!);
    }
    await tell(chat, { kind: "unlocked", ...follows.check(call.conversationId) && clearStatusEnabled() ? { quiet: 1 as const } : {} });
  };
  /** Decision 0309: what the record says it was unlocked for. */
  const openedFor = async (call: FunctionCall, asked = false) => {
    const run = follows.get(call.conversationId);
    if (run?.name) return { for: run.phase === "check" ? "look" as const : "step" as const, name: run.name };
    const { mainChat, temporary } = await call.profile.summary(call.conversationId), what = asked ? "asked" as const : "request" as const;
    return { for: what, name: "", ...temporary ? { temporary: true as const } : { chat: call.conversationId }, ...mainChat ? { mainChat: true as const } : {} };
  };
  /** The saved password no longer opens the Mac. */
  const rejected = async (computer: Computer) => { await computer.forgetPassword(); for (let tries = 0; tries < 30 && computer.desktop.unlockSaved; tries++) await Bun.sleep(50); };
  follows.open = async (chat, name) => {
    const computer = context.computer!()!, shut = computer.claim();
    let open = false;
    try {
      await computer.settled();
      computer.warn ??= warn;
      const outcome = await computer.unlock(chat, false, { for: "look", name });
      context.logs.info("computer", `unlock result=${outcome} for=look`);
      if (outcome === "rejected") { await rejected(computer); await tell(chat, { kind: "unlockFailed" }); }
      open = outcome === "unlocked" || outcome === "already";
    } finally { if (!open) shut(); }
    return open ? goesOn => shut(goesOn ? lockWaitMs() : 0) : undefined;
  };
  /** Unlocks it with the saved password. `open` keeps it so for this one: others may have waited for the same unlock, and shut it as they are done. */
  const unlockSaved = async (call: FunctionCall, computer: Computer, chat: number, asked: boolean) => {
    const outcome = await computer.unlock(chat, asked, await openedFor(call, asked)), open = outcome === "unlocked" || outcome === "already" ? computer.claim() : undefined, follow = follows.get(call.conversationId);
    log(call, "unlock", null, ` result=${outcome}`);
    if (outcome === "unlocked") {
      if (follow?.terminal) follow.terminal.unlockedByHost = true;
      if (follow?.desktop) follow.desktop.unlockedByHost = true;
      if (!asked) await unlocked(call, chat).catch(error => { open?.(); throw error; });
    }
    return { outcome, open };
  };
  /** Decision 0058: the Mac is locked. With a saved password the Mac app unlocks it. Decision 0059: otherwise, in a chat the user can see,
   * the unlock card waits until it's unlocked (never in a quiet check). `asked`: the user asked for it (ox.computer.unlock), so the model says so. What comes back keeps it open until this one has it. */
  const unlockFor = async (call: FunctionCall, computer: Computer, asked = false): Promise<ReturnType<Computer["claim"]> | undefined> => {
    const follow = follows.get(call.conversationId), chat = () => follow?.chat ?? call.conversationId, quiet = follow?.phase === "check" || !!follow?.terminal?.scope;
    let note = "", missed = false;
    if (follow?.task || follow?.terminal?.scope?.unlock === false || follow && !computer.unlocksAlone) return;
    computer.warn ??= warn;
    if (computer.desktop.unlockSaved) {
      const { outcome, open } = await unlockSaved(call, computer, chat(), asked);
      if (open || outcome === "controlled") return open;
      if (outcome === "rejected") {
        await rejected(computer);
        if (quiet) { await tell(chat(), { kind: "unlockFailed" }); return; }
        note = `Your saved password didn't unlock ${host}, so OpenOx stopped using it.\n`;
      } else if (quiet) return;
      else { note = `OpenOx couldn't unlock ${host} with your saved password this time.\n`; missed = true; }
    } else if (quiet) return;
    return await waitUnlocked(call, computer, note, missed, asked);
  };
  /** Decision 0059: the card to unlock the Mac: from this device, by saving the password, or at the Mac. However the Mac gets unlocked,
   * the Host answers the card "Unlocked" and the step goes on; a password saved meanwhile (from the card or Settings) unlocks it once. Stop ends the step.
   * `missed`: the saved password didn't unlock it this time, so only unlocking ends the wait. `asked`: the user asked for it, so the model says it. */
  const waitUnlocked = async (call: FunctionCall, computer: Computer, note: string, missed: boolean, asked: boolean): Promise<ReturnType<Computer["claim"]>> => {
    const follow = follows.get(call.conversationId), chat = () => follow?.chat ?? call.conversationId;
    // A Mac app that went away isn't an unlocked Mac: only the Mac reporting it's unlocked ends the wait.
    const open = () => computer.desktop.bridge && !computer.desktop.locked;
    let triedSaved = missed;
    while (!open()) {
      const body = `${note}${triedSaved ? `Unlock ${host} from here or at the Mac, and OpenOx carries on.`
        : `${host} is locked. Unlock it from here or at the Mac, and OpenOx carries on. Or save your Mac password so OpenOx can unlock it itself; it stays in the Mac's Keychain, and the assistant never sees it.`}`;
      const before = call.profile.pendingPrompt(call.conversationId)?.id;
      const reply = call.untimed(() => call.ask({ kind: "page", title: `Unlock ${host}`, body, page: "unlock", done: "Unlocked" }));
      reply.catch(() => {});
      const shown = call.profile.pendingPrompt(call.conversationId)?.id, card = shown !== before ? shown : undefined;
      log(call, "unlock", null, " card=shown");
      if (follow) follow.unlockAsked = true;
      let answer: PromptAnswer | undefined;
      while (!answer) {
        let stop = () => {}, hold: ReturnType<Computer["claim"]> | undefined;
        const changed = new Promise<"changed">(resolve => {
          const check = () => { const state = computer.desktop; if (state.bridge && (!state.locked || state.unlockSaved && !triedSaved)) resolve("changed"); };
          stop = computer.watchDesktop(check);
          check();
        });
        const next = await Promise.race([reply, changed]).finally(() => stop());
        if (next !== "changed") { answer = next; break; }
        if (computer.desktop.bridge && computer.desktop.locked && computer.desktop.unlockSaved && !triedSaved) {
          triedSaved = true;
          hold = (await unlockSaved(call, computer, chat(), asked)).open;
        }
        // A lock on its way (a device took control as it typed) comes first.
        await computer.settled();
        if (open()) {
          if (card) { try { call.profile.respond(call.conversationId, card, "Unlocked"); } catch {} }
          await reply.catch(() => {});
          log(call, "unlock", null, " card=unlocked");
          return hold ?? computer.claim();
        }
        hold?.();
      }
      if (open()) {
        // Someone who says so on the card lets the step go on. Someone who only unlocked the Mac may be there to use it, so then it waits as before.
        if (follow && !follow.own) follow.consented = true;
        return computer.claim();
      }
      if (answer.kind === "cancelled") {
        log(call, "unlock", null, " card=stopped");
        throw new OxError("cancelled", `${host} is still locked: the user stopped unlocking it. Nothing was done.`,
          "Don't use the computer again for this request unless the user asks. If they want OpenOx to unlock it, call ox.computer.unlock.");
      }
      // "Unlocked" from a client while the Mac is still locked: the card asks again.
    }
    return computer.claim();
  };
  /** Decision 0306: the Mac was locked while the person was asked. For what they let go on it is unlocked again; the caller then compares what is there with what they were asked about. */
  const reopen = async (call: FunctionCall, computer: Computer) => {
    await computer.settled();
    const state = computer.desktop;
    if (!macUnlockEnabled() || !state.bridge || !state.locked || !state.accessibility || !state.unlockSaved || computer.controllers.length || approvals.liveSpeech(call)) return false;
    (await unlockFor(call, computer))?.();
    await computer.settled();
    return !computer.desktop.locked;
  };
  const begin = async (call: FunctionCall, need: "screen" | "accessibility", op: "observe" | "open_app" | "act"): Promise<{ computer: Computer; task: AgentTask; result?: undefined } | { result: Interrupted }> => {
    await allowed(call, op);
    const computer = context.computer?.(), stopped = computer?.stoppedTask(call.conversationId);
    if (computer) { computer.background ??= background; computer.beside ??= besideThem; }
    // From now on it is at work there, and has the Mac open as long as that takes.
    const reading = follows.get(call.conversationId);
    if (reading && !(call.name === "ox.computer.observe" && typeof call.args.app === "string")) reading.peeked = undefined;
    if (stopped) return { result: await halted(call, stopped) };
    const switchedOn: (computer: Computer | null | undefined) => asserts computer is Computer = computer => {
      if (computer?.agentEnabled) return;
      follows.blocked(call.conversationId, computer ? "off" : "bridge");
      throw new OxError("unavailable", `Computer use is off on ${host}. Nothing was sent.`,
        "Tell the user to turn on \"Let OpenOx use this Mac\" in Settings › Host and connections on that Mac.");
    };
    switchedOn(computer);
    await cleared(call);
    await whenAway(call, computer);
    // Decision 0058: unlock only when the lock is all that's in the way, and not while a device is in control: it may not know the password.
    // The first time this asks the user, so nothing is claimed while it waits; it waits for a lock already on its way first.
    const lockOnly = () => {
      const state = computer.desktop;
      return macUnlockEnabled() && state.bridge && state.locked && (need === "screen" ? state.screen : state.accessibility);
    };
    await computer.settled();
    // Decision 0306: whoever touched it got the lock screen, so it stays locked until it is handed back.
    const held = computer.agentTask;
    if (held?.conversation === call.conversationId && held.state.kind === "paused" && held.state.locked) {
      session(held);
      const result = await pause(call, computer, held);
      if (result) return { result };
    }
    const occupied = () => {
      follows.retry(call.conversationId);
      return new OxError("unavailable", `OpenOx is using ${host} in another chat right now. Nothing was done.`, "Tell the user to try again when that chat is done.");
    };
    // Decision 0308: a last step waits in line, for their request and for other work beside the chats that is at it. A look doesn't, as the next ones wait for it; one that has a window of its own waits for a moment, and only while the computer is held.
    const run = follows.get(call.conversationId), others = () => { const holder = computer.heldFrom(call.conversationId); return holder !== undefined && !givesRoom(call, computer, holder); };
    if (computerOrderEnabled() && run && besideThem(call.conversationId) && computer.agentConversation !== call.conversationId && (waitsInLine(run) || run.task)
      && await inLine(call, () => others() || !run.task && computer.serving, run.task ? 60_000 : undefined)) await whenAway(call, computer);
    // It may have been switched off while this one waited.
    switchedOn(computer);
    const words = follows.tellsOfWords(call.conversationId);
    if (words) { forget(call.conversationId); throw inBetween(words); }
    // Decision 0306: that chat's card may wait for long, with the Mac locked meanwhile. It isn't unlocked for a step that can't use it.
    const taken = lockOnly() ? computer.heldFrom(call.conversationId) : undefined;
    if (taken !== undefined && (follows.check(call.conversationId) || !follows.check(taken)) && !givesRoom(call, computer, taken)) throw occupied();
    let release: Awaited<ReturnType<typeof unlockFor>>, task: AgentTask | null, controlled = false;
    try {
      while (lockOnly() && !computer.controllers.length && call.name !== "ox.computer.fill" && !approvals.liveSpeech(call)) {
        release = await unlockFor(call, computer);
        // A request of theirs that has come meanwhile may take long. The Mac isn't kept open for that, and is opened again when it is this one's turn.
        const waits = !!release && background(call.conversationId) && computer.serving;
        if (waits) { release!(lockWaitMs()); release = undefined; }
        // Whoever unlocked it may be there to use it.
        await whenAway(call, computer);
        if (!waits) break;
        switchedOn(computer);
        await computer.settled();
      }
      await makeRoom(call, computer);
      // Claimed before looking at the lock again, so OpenOx doesn't lock the Mac again between this look and the task starting.
      release ??= computer.claim();
      await computer.settled();
      // Still locked while a device is in control: the step pauses, as for any device in control, and the next step unlocks once control has ended.
      controlled = lockOnly() && computer.controllers.length > 0;
      if (!controlled) ready(computer, need, call);
      const follow = follows.get(call.conversationId), label = await labelFor(call);
      task = computer.beginAgent(call.conversationId, label, follow?.chat);
      // A quiet follow-through check has the Mac (one resumed as the password was saved, say): it's short and nobody sees it, so a step the user
      // can see waits for it, up to 30 seconds, instead of failing. The same check, by its conversation: it stops being a check before its chat is removed.
      const holder = computer.agentConversation;
      if (!task && holder !== undefined && !follows.check(call.conversationId) && follows.check(holder)) task = await call.untimed(async () => {
        let next: AgentTask | null = null;
        for (let waited = 0; !next && waited < 30_000 && computer.agentConversation === holder && !call.signal.aborted; waited += 250) {
          await Bun.sleep(250);
          next = computer.beginAgent(call.conversationId, label, follow?.chat);
        }
        return next;
      });
    } finally { release?.(); }
    if (!task) throw occupied();
    session(task);
    // What the person has asked for, or a last step, may change what a look finds there.
    if (!follows.check(call.conversationId)) computer.workedAt = Date.now();
    // What the Mac was opened for may be over, and this one uses it as it stands open.
    if (computer.openByOx) computer.usedFor(await openedFor(call));
    if (!controlled) follows.available(call.conversationId, need);
    const result = await pause(call, computer, task);
    if (result) return { result };
    // Control ended before the pause looked: still locked, so this step says so and the next one unlocks.
    if (controlled) ready(computer, need, call);
    return { computer, task };
  };
  const send = (call: FunctionCall, computer: Computer, task: AgentTask, op: string, args: Record<string, unknown>) =>
    call.untimed(() => new Promise<CommandResult | "stopped">((resolve, reject) => {
      // Decision 0306: someone has touched the Mac, and it is being locked, which takes a moment. Nothing more goes there; the step waits for them.
      if (task.state.kind === "paused" && task.state.locked) return reject(new OxError("invalid_state", `Someone touched ${host}, so OpenOx locked it. Nothing was sent.`, "Observe the screen before doing anything else."));
      const cancel = new AbortController();
      const job = follows.get(call.conversationId)?.task;
      job?.check();
      const abort = () => {
        reject(new OxError("cancelled", "The run stopped before the computer answered.", "Observe the screen before doing anything else; the step may have happened."));
        cancel.abort();
      };
      const stop = () => { resolve("stopped"); cancel.abort(); };
      if (call.signal.aborted) return abort();
      if (task.stopped.aborted) return stop();
      call.signal.addEventListener("abort", abort, { once: true });
      job?.controller.signal.addEventListener("abort", abort, { once: true });
      task.stopped.addEventListener("abort", stop, { once: true });
      void computer.command(op, args, undefined, cancel.signal).then(resolve)
        .finally(() => {
          call.signal.removeEventListener("abort", abort);
          job?.controller.signal.removeEventListener("abort", abort);
          task.stopped.removeEventListener("abort", stop);
        });
    }));
  const queues = new Map<number, Promise<void>>(), holders = new Map<number, FunctionCall>();
  const oneAtATime = (handler: (call: FunctionCall) => Promise<unknown>) => async (call: FunctionCall) => {
    // Decision 0076: a step whose card waits for the person on its own still has the Mac: another step is refused at once instead of waiting behind it.
    const waiting = holders.get(call.conversationId)?.handedOff;
    if (waiting !== undefined) throw new OxError("conflict", `The Mac is waiting for the person on "${waiting}". Nothing was sent.`,
      "Tell them to finish it or close the card first; their answer comes back to you as a new turn.");
    const conversation = call.conversationId, previous = queues.get(conversation) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>(resolve => { release = resolve; });
    queues.set(conversation, mine);
    try {
      await call.untimed(() => new Promise<void>((resolve, reject) => {
        const abort = () => reject(new OxError("cancelled", "The run stopped before this computer step began. Nothing was sent.", "Observe the screen before doing anything else."));
        if (call.signal.aborted) return abort();
        call.signal.addEventListener("abort", abort, { once: true });
        void previous.then(() => { call.signal.removeEventListener("abort", abort); resolve(); });
      }));
      holders.set(conversation, call);
      const run = context.computerRun?.(conversation);
      if (latest?.conversation === conversation) delete latest.windowImage;
      if (latest?.conversation === conversation && call.name !== "ox.computer.plan") delete latest.evidence;
      if (run && unresolved.has(run) && call.name !== "ox.computer.observe" && call.name !== "ox.computer.plan")
        throw new OxError("invalid_state", "A prior input may have happened. Stop and check with the person. Do not repeat it.");
      return await handler(call);
    } finally {
      if (holders.get(conversation) === call) holders.delete(conversation);
      void previous.then(() => {
        release();
        if (queues.get(conversation) === mine) queues.delete(conversation);
      });
    }
  };
  /** Decision 0093: the person's choice for an app on the Permissions page, when they made one. */
  const chosen = (app: Named | null): Verdict | undefined => {
    if (!computerTrustEnabled() || !app?.bundleID) return undefined;
    const found = approvals.resolution(`ox.computer.app:${app.bundleID}`, "allow");
    return found.scope === "action" ? found.policy : undefined;
  };
  const strictness: Record<Verdict, number> = { allow: 0, ask: 1, block: 2, outside: 2, unknown: 2 };
  /** The Mac's own app rules (set only at the Mac); a choice on the Permissions page (any paired device) may only make them stricter (decision 0093). */
  const verdict = (computer: Computer, app: Named | null): Verdict => {
    const policy = computer.appPolicy, rule = app?.bundleID ? policy.rules[app.bundleID] : undefined;
    const mac: Verdict = rule ?? (policy.mode === "allowlist" ? app?.bundleID ? "outside" : "unknown" : "allow"), picked = chosen(app);
    return picked && strictness[picked] >= strictness[mac] ? picked : mac;
  };
  /** Decision 0093: what's on each terminal's command line as far as the Host knows (per process: its windows and tabs, and every chat, share it). `known`:
   * all of it; otherwise only the end the agent typed. It's forgotten when the person uses the computer, and after a few minutes without the agent there. */
  type CommandLine = Line & { epoch: number; at: number };
  const commandLines = new Map<number, CommandLine>();
  const lineFor = (computer: Computer, app: App): Line => {
    const found = commandLines.get(app.pid);
    if (found?.epoch !== computer.personEpoch) return unknownLine;
    return Date.now() - found.at < 180_000 ? found : elsewhere(found);
  };
  const remember = (computer: Computer, app: App, action: string, key: string, typed: string, targeted: boolean) => {
    const line = lineFor(computer, app), next = nextLine(targeted ? elsewhere(line) : line, action, key, typed);
    // The newest last, at most 50 kept; past 1,000 characters only the end is kept, so the start isn't known.
    commandLines.delete(app.pid);
    commandLines.set(app.pid, { ...next.text.length > 1_000 ? { ...unseenLine, text: next.text.slice(-1_000) } : next, epoch: computer.personEpoch, at: Date.now() });
    if (commandLines.size > 50) commandLines.delete(commandLines.keys().next().value!);
  };
  /** Decision 0093: the control that really has focus, as the Mac app said after the agent's last step there (a key goes to it, whatever the step names). */
  let real: { pid: number; epoch: number; task: AgentTask; at: number; element: Element } | undefined;
  /** The one key a card has just approved as the answer to what a program asks. */
  let answered: { task: AgentTask; pid: number; text: string; question: string; until: number } | undefined;
  /** Decision 0093: Finder moved something to the Trash since the agent last looked; on a volume without one, it asks whether to delete it for good. */
  let binned = false;
  /** Decision 0093: how a permission decided (its scope), for the history. */
  const scopeOf = (kind: Category) => approvals.resolution(`ox.computer.${kind}`, permissionOf(kind).fallback).scope;
  /** Decision 0093: a step whose permission is set to Block: refused, saying where to change it. */
  const refuse = async (call: FunctionCall, kind: Category, app: Named | null): Promise<never> => {
    await recordApproval(call, `ox.computer.${kind}`, "blockedByPolicy", scopeOf(kind));
    log(call, "refused", app, ` permission=ox.computer.${kind}`);
    throw new OxError("permission_denied", `${permissionOf(kind).label} is set to Block on ${host}, so nothing was done.`,
      "Tell the user. They can change it in Settings › Permissions › Computer.");
  };
  /** Decision 0303: the person has set messages there to Deny. */
  const refuseMessage = async (call: FunctionCall, action: string, title: string, app: Named): Promise<never> => {
    await recordApproval(call, "ox.computer.act", "blockedByPolicy", "action", undefined, undefined, title);
    log(call, "refused", app, ` permission=${action}`);
    throw new OxError("permission_denied", `${title} is set to Deny, so nothing was sent.`, "Tell the user in one sentence. They set that themselves in Settings › Permissions › Computer, and can change it there.");
  };
  const enforce = async (call: FunctionCall, computer: Computer, apps: (Named | null)[]) => {
    let asking: Named | undefined;
    for (const app of apps) {
      const found = verdict(computer, app);
      if (found === "ask") asking ??= app!;
      else if (found !== "allow") {
        await recordApproval(call, "ox.computer.app", "blockedByPolicy", "action");
        log(call, "refused", app, ` policy=${found}`);
        const recovery = "Tell the user. They choose which apps the assistant may use at the Mac.";
        // Decision 0093: blocked on the Permissions page, it says so and where to change it.
        if (found === "block" && chosen(app) === "block") throw new OxError("permission_denied", `${app!.name} is set to Block on ${host}, so nothing was done.`,
          "Tell the user. They can change it in Settings › Permissions › Computer.");
        throw found === "block" ? new OxError("permission_denied", `${app!.name} is blocked on ${host}, so the assistant can't use it. Nothing was done.`, recovery)
          : found === "outside" ? new OxError("permission_denied", `${app!.name} isn't on ${host}'s list of apps the assistant may use. Nothing was done.`, recovery)
          : new OxError("permission_denied", `${host} lets the assistant use only some apps, and it can't tell which app is in front. Nothing was done.`, "Call ox.computer.observe first.");
      }
    }
    return asking;
  };
  /** `words`: what the assistant had typed there, and what has been taken out again since (decision 0308). */
  const handOver = async (call: FunctionCall, computer: Computer, task: AgentTask, app: App | null, reason: "secure" | "commit", what: string | undefined, words?: string) => {
    const where = app?.name ?? "the app in front", desktop = computer.enabled ? ` or from ${screenPage()}` : "";
    const body = reason === "secure" ? `Fill in ${what ? `"${what}"` : "this field"} yourself on ${host}${desktop}, then choose Done. The assistant never types passwords, codes or card details.`
      : `${what}: do this step yourself on ${host}${desktop}, then choose Done.${words ? `\nWhat had been typed there was taken out again. It was: “${plainly(visible(words.replace(/\s*[\r\n]+\s*/g, " ")))}”` : ""}`;
    const answer = await ask(call, task, { kind: "page", title: `Your turn in ${where}`, body, page: "desktop", done: "Done" });
    log(call, "handoff", app, ` reason=${reason} answer=${JSON.stringify(answer.kind === "answer" ? answer.text : "cancelled")}`);
    // Decision 0308: they have done it, though the computer has gone to their own request meanwhile.
    const elsewhere = task.stopped.reason === "agent";
    if (task.stopped.aborted && !elsewhere) return halted(call, task);
    if (answer.kind !== "answer") throw new OxError("cancelled", `The user cancelled this step. Nothing was sent to ${where}.`, "Stop. Do not repeat it unless the user asks.");
    const result = { handedOff: true as const, ...elsewhere ? { app, window: null } : front };
    forget(call.conversationId);
    computer.recordAgent(call.conversationId, app, "handoff");
    return result;
  };
  const confirm = async (call: FunctionCall, task: AgentTask, app: Named | null, lines: string[], action: string, reason: string | undefined, handable: boolean, grant?: string, plain?: Plain, to?: To, whole?: string) => {
    const where = app?.name ?? "the app in front", covers = plain?.covers, message = to && messageWords(to), label = message?.title, one = messageGrantsEnabled(), same = one ? coversSame : coversMore;
    const more = !grant ? covers ? [same] : [] : message ? message.more : one ? commandsMore.lines : [plain ? coversJudged : grantNote(grant, where)];
    const answer = await ask(call, task, { kind: "approval", title: message?.title ?? `Confirm in ${where}`, body: [...lines, ...more].join("\n"),
      ...message ? { translated: message.translated, ...whole ? { detail: whole } : {} } : one && !plain && (grant || lines.includes(holdsMore)) ? { translated: { "zh-Hans": { ...commandsMore.translated, [holdsMore]: holdsMoreZh } } }
        : lines.includes(unknownPlace) ? { translated: { "zh-Hans": { [unknownPlace]: unknownPlaceZh } } } : {},
      ...grant && one ? { covers: message ? { ...to! } : { action: grant, app: where } } : {},
      ...plain ? { detail: plain.command, translated: { "zh-Hans": { [plain.words.does]: plain.words.zh.does, [plain.words.then]: plain.words.zh.then, [coversMore]: coversMoreZh, [coversSame]: coversSameZh, [coversJudged]: coversJudgedZh, ...commandsMore.translated } } } : {},
      // Where nothing longer can be offered, the person may do it themselves.
      options: [covers ? "Approve" : "Approve once", ...grant ? [...one ? [] : ["Approve for this task"], alwaysApproveAnswer] : [], ...handable && !(grant && one) ? ["I'll do it myself"] : [], "Deny"] }, action);
    log(call, reason ? "ask" : "commit", app, `${reason ? ` reason=${reason}` : ""} answer=${JSON.stringify(answer.kind === "answer" ? answer.text : "cancelled")}`);
    // Decision 0308: their answer counts though the computer has gone to their own request meanwhile.
    if (task.stopped.aborted && task.stopped.reason !== "agent") { await recordApproval(call, action, "cancelled", "once", undefined, undefined, label); return halted(call, task); }
    if (answer.kind !== "answer") {
      await recordApproval(call, action, "cancelled", "once", undefined, undefined, label);
      throw new OxError("cancelled", `The step was cancelled. Nothing was sent to ${where}.`, "Stop. Do not repeat it unless the user asks.");
    }
    if (grant && answer.text === "Approve for this task" || covers && answer.text === "Approve") {
      approvals.allowForTask(call, covers ?? grant!);
      await recordApproval(call, action, "approved", "task");
      return "approved" as const;
    }
    if (grant && answer.text === alwaysApproveAnswer) {
      if (one) await approvals.allowFromCard(grant); else await approvals.set(grant, "allow");
      await recordApproval(call, action, "alwaysApproved", "action", undefined, undefined, label);
      if (one) context.emit({ type: "approvalHistory" });
      return "approved" as const;
    }
    await recordApproval(call, action, answer.text === "Approve once" ? "approved" : "denied", "once", undefined, undefined, label);
    if (answer.text === "Approve once") return "approved" as const;
    await cleared(call);
    if (handable && answer.text === "I'll do it myself") return "handover" as const;
    const gone = follows.get(call.conversationId)?.words === "out";
    throw new OxError("permission_denied", `The user declined this step. Nothing was sent to ${where}.`, `Stop this step. Do not retry it unless the user asks.${gone ? " What you typed has been taken out of the message box already." : message ? " What you typed still stands in the message box: take it out, unless something of the person's is there too." : ""}`);
  };
  const at = (point: Point, conversation: number) => latest?.conversation !== conversation ? undefined : [...latest.elements.values()]
    .filter(item => point.x >= item.x && point.x <= item.x + item.width && point.y >= item.y && point.y <= item.y + item.height)
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];
  const reviewRun = (call: FunctionCall) => {
    const id = call.conversationId, run = context.windowRun?.(id);
    return run && windowViewEnabled() && !context.relayOrigin?.(id) && !follows.get(id) && !context.contentBlocked?.() &&
      run.epoch === context.contentEpoch?.() && !run.correction() && approvals.personalScope(call) &&
      approvals.requestOf(call) === run.request && context.profile() === call.profile ? run : undefined;
  };
  const shareWindow = async (call: FunctionCall, computer: Computer, task: AgentTask, view: Observation,
    run: ComputerRun, bridge: number, person: number, token: string) => {
    const { app, window } = view;
    if (!app?.name || app.pid <= 0 || !app.bundleID || app.bundleID === "com.openox.agent" || isSettings(app) || isInstaller(app) ||
      !window?.title.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(app.name + app.bundleID + window.title) ||
      secretField.test(window.title) || [...view.elements.values()].some(secret)) return;
    const policy = verdict(computer, app);
    if (policy !== "allow" && policy !== "ask") {
      await enforce(call, computer, [app]);
      return;
    }
    const route = await run.route(), until = performance.now() + 60_000;
    const current = () => performance.now() < until && !task.stopped.aborted && task.state.kind === "working" && !task.handedBack &&
      !task.asking && computer.agentTask === task && owner === task && computer.planEpoch === bridge && computer.personEpoch === person &&
      reviewRun(call) === run && verdict(computer, app) === policy && approvals.policy(windowImageAction, "ask") !== "block";
    const verify = async () => {
      await approvals.guard(call);
      if (!current() || !await context.ownerActive?.(run.owner) || await run.route() !== route || !await acceptsImages(call, context) || !current())
        throw new OxError("permission_denied", "The window request is no longer current. No image was shared.", "Stop. Do not retry without the person.");
    };
    await verify();
    const answer = await ask(call, task, { kind: "approval", action: windowImageAction, grants: true, title: "Share one window?",
      body: `${app.name} (${app.bundleID}) · ${window.title}\nSend one image of this window to the selected model. Deny if it shows sensitive information.`,
      options: ["Approve once", "Deny"] }, windowImageAction);
    cardAnswered = false;
    const approved = answer.kind === "answer" && answer.text === "Approve once" && answer.approvedBy === run.owner && !task.stopped.aborted;
    await recordApproval(call, windowImageAction, approved ? "approved" : answer.kind === "cancelled" ? "cancelled" : "denied", "once");
    if (task.stopped.aborted) return "stopped" as const;
    if (!approved) throw new OxError("permission_denied", "Window sharing was declined or cancelled. No image was shared.", "Stop. Do not retry unless the person asks.");
    const returning = run.owner === localDeviceID && computer.personEpoch !== person;
    if (returning) person = computer.personEpoch;
    await verify();
    const reply = await send(call, computer, task, "window_image", { windowToken: token, pid: app.pid, ...returning ? { returnFromCard: true } : {} });
    if (reply === "stopped") return "stopped" as const;
    if (!reply.ok) throw failure(call, reply.error, "observe");
    const data = reply.data;
    if (!isObject(data) || data.windowToken !== token || !sameApp(appOf(data.app), app) || windowOf(data.window)?.title !== window.title ||
      returning && data.returned !== true || !jpeg(data.screenshot))
      throw new OxError("invalid_state", "The Mac did not confirm the same window. No image was shared.", "Do not use the earlier view.");
    await verify();
    view.windowImage = { marker: view.id, data: data.screenshot, mimeType: "image/jpeg", verify };
  };
  /** Looks at the screen for a chat's task: the outline, and a screenshot when wanted and the model takes images; it becomes the chat's latest look.
   * `after` a done step, what stops the look doesn't hold a follow-through back (its step mustn't run again). */
  const look = async (call: FunctionCall, computer: Computer, task: AgentTask, wanted: boolean, after = false) => {
    // A look after a step goes without the picture when Screen Recording is off (a plain observe has checked it already).
    const outlineOnly = computerOutlineOnly() || windowViewRequested();
    const images = wanted && !outlineOnly && (!after || computer.desktop.screen) && await acceptsImages(call, context);
    const bridge = computer.planEpoch, person = computer.personEpoch;
    const request = !after && call.name === "ox.computer.observe" && call.args.screenshot === true && bridge !== undefined ? reviewRun(call) : undefined;
    const review = request && await acceptsImages(call, context) ? request : undefined;
    const run = !review ? eligible(call.conversationId, true) : undefined;
    const named = call.name === "ox.computer.fill";
    const frame = !named && run && computer.guideFrame();
    const follow = follows.get(call.conversationId);
    const progress = !after && call.name === "ox.computer.observe" && terminalProgressEnabled() && (!follow || !!follow.terminal || !!follow.aimed);
    const terminal = progress ? follow?.terminal : undefined;
    const watchTerminal = progress && watchPreflightEnabled() && !wanted && !call.page &&
      (!!terminal?.scope || !follow && approvals.byPerson(call) && !approvals.liveSpeech(call) && !context.relayOrigin?.(call.conversationId));
    const job = follow?.task;
    const watchWindow = taskGrantsEnabled() && computerTrustEnabled() && computerOutlineOnly() && !wanted && !after && !call.page &&
      call.name === "ox.computer.observe" && (!!job || !follow && approvals.byPerson(call) && !approvals.liveSpeech(call) && !context.relayOrigin?.(call.conversationId));
    const result = await send(call, computer, task, "observe", { screenshot: images, maxWidth: 1280, maxHeight: 800, maxElements: wholeFrontEnabled() ? limits.asked : limits.elements,
      ...visibleTerminalEnabled() ? { visibleTerminal: true } : {},
      ...progress ? { terminalProgress: true } : {},
      ...watchWindow ? { watchWindow: true } : {},
      ...job?.grant.window ? { watchIdentity: job.grant.window.identity, pid: job.grant.window.pid } : {},
      ...watchTerminal ? { watchTerminal: true } : {},
      ...review ? { checkedPlan: 1, reviewWindow: true } : {},
      ...run && outlineOnly ? { checkedPlan: 1, ...frame || named ? { checkVisibility: true } : {} } : {} });
    if (result === "stopped") return "stopped" as const;
    if (!result.ok) {
      log(call, "observe", front.app, ` error=${result.error}`);
      if (job) return job.skip("window");
      throw after ? problem(result.error, "observe", result.message) : failure(call, result.error, "observe", result.message);
    }
    const data = isObject(result.data) ? result.data : {};
    const observation: Observation = { id: `observation-${crypto.randomUUID()}`, conversation: call.conversationId, app: appOf(data.app), window: windowOf(data.window), elements: new Map() };
    if (!sameApp(observation.app, front.app)) focused = undefined;
    front = { app: observation.app, window: observation.window };
    if (!["allow", "ask"].includes(verdict(computer, observation.app))) {
      latest = undefined;
      await enforce(call, computer, [observation.app]);
    }
    const parts = new Map<string, Element>();
    for (const raw of Array.isArray(data.elements) ? data.elements : []) {
      const element = elementOf(raw, observation.app);
      if (element && !parts.has(element.id)) parts.set(element.id, element);
    }
    const wholeFront = wholeFrontEnabled(), kept = wholeFront ? bothEnds([...parts.values()], data.truncated === true) : fromStart([...parts.values()], limits.elements, limits.outline, 80);
    const truncated = data.truncated === true || kept.length < parts.size;
    // What the assistant isn't shown is known here all the same, so that a click there is judged by what stands there.
    for (const element of wholeFront ? parts.values() : kept) observation.elements.set(element.id, element);
    if (wholeFront && data.truncated === true) observation.stopped = true;
    const screenshot = images && jpeg(data.screenshot) ? data.screenshot : undefined;
    if (watchWindow || job) {
      const { app, window, id } = observation, at = Date.now(), binding = data.taskWindow;
      const elements = [...observation.elements.values()];
      const current = () => taskGrantsEnabled() && latest?.id === id && computer.agentTask === task && !task.stopped.aborted &&
        task.state.kind !== "paused" && computer.personEpoch === person && computer.planEpoch === bridge && !computer.controllers.length &&
        computer.agentEnabled && computer.desktop.bridge && !computer.desktop.locked && computer.desktop.screen && computer.desktop.accessibility &&
        verdict(computer, app) === "allow" && Date.now() - at < 60_000;
      let view;
      if (watchWindow && app?.name && app.pid > 0 && /^[A-Za-z0-9.-]{1,200}$/.test(app.bundleID) && app.bundleID !== "com.openox.agent" &&
          !isInstaller(app) && !isSettings(app) && window?.title.trim() && window.title.length < 300 && !secretField.test(window.title) &&
          !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(app.name + window.title) && verdict(computer, app) === "allow" &&
          !truncated && data.truncated === false && Array.isArray(data.elements) && data.elements.length === elements.length && !elements.some(secret) &&
          typeof binding === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(binding)) {
        const visible = elements.filter(item => item.width > 0 && item.height > 0 && item.x < 1 && item.y < 1);
        const areas = visible.filter(item => item.terminalText === "visible" || item.terminalText === "visible-tail");
        const evidence = desktopView(app, window.title, visible, current);
        if (evidence && (!isTerminal(app) || app.bundleID === "com.apple.Terminal" && areas.length === 1 && areas[0]?.value?.trim())) {
          const identity = contentRevision(binding);
          view = { window: { app: app.name, bundleID: app.bundleID, title: window.title, pid: app.pid, identity, canScroll: data.canScroll === true },
            binding, sample: evidence.sample, decision: evidence.decision || visible.some(e => secretField.test(e.value ?? "") || /密码|验证码|口令|银行卡号/u.test(e.value ?? "")), current };
        }
      }
      if (job) {
        job.check();
        const approved = job.grant.window;
        if (!view || !approved || view.window.identity !== approved.identity || view.window.bundleID !== approved.bundleID ||
            view.window.pid !== approved.pid || view.window.title !== approved.title || computer.personEpoch !== person || computer.planEpoch !== bridge) {
          forget(call.conversationId);
          return job.skip("window");
        }
        if (view.decision) { forget(call.conversationId); job.skip("risk"); }
        job.view = view;
      } else {
        const request = approvals.requestOf(call);
        if (view && request) follows.taskCandidate = { conversation: call.conversationId, request, id, view };
      }
    }
    const desktop = follow?.desktop;
    if (desktop || desktopProgressEnabled() && !follow && !after && !call.page && call.name === "ox.computer.observe" &&
      call.args.screenshot === false && approvals.byPerson(call) && !context.relayOrigin?.(call.conversationId)) {
      const { app, window, id } = observation, at = Date.now();
      const elements = [...observation.elements.values()];
      const current = () => desktopProgressEnabled() && latest?.id === id && computer.agentTask === task && !task.stopped.aborted &&
        task.state.kind !== "paused" && computer.personEpoch === person && computer.planEpoch === bridge && !computer.controllers.length &&
        computer.agentEnabled && computer.desktop.bridge && !computer.desktop.locked && computer.desktop.screen && computer.desktop.accessibility &&
        verdict(computer, app) === "allow" && Date.now() - at < 60_000;
      const usable = app && app.pid > 0 && /^[A-Za-z0-9.-]+$/.test(app.bundleID) && app.bundleID !== "com.openox.agent" &&
        !isTerminal(app) && !isSettings(app) && !isInstaller(app) && verdict(computer, app) === "allow" &&
        window?.title.trim() && window.title.length < 300 && !truncated && data.truncated === false &&
        Array.isArray(data.elements) && data.elements.length === elements.length && !elements.some(secret);
      const view = usable && app && window ? desktopView(app, window.title,
        elements.filter(item => item.width > 0 && item.height > 0 && item.x < 1 && item.y < 1), current) : undefined;
      if (desktop) {
        if (!view || !desktop.active() || view.target.bundleID !== desktop.target.bundleID || view.target.pid !== desktop.target.pid ||
          view.target.window !== desktop.target.window || computer.personEpoch !== person || computer.planEpoch !== bridge) {
          forget(call.conversationId);
          if (follow?.phase === "final") desktop.changed = true;
          throw new OxError("invalid_state", "The original desktop view is unavailable. No content was shared.", "Report uncertainty. Do not act.");
        }
        desktop.view = view;
        if (desktop.expected && !desktop.input && (view.decision || view.sample !== desktop.expected)) desktop.changed = true;
      } else {
        const request = approvals.requestOf(call);
        if (view && request) follows.candidate = { conversation: call.conversationId, request, id, view };
      }
    }
    if (review) {
      latest = undefined;
      if (bridge !== undefined && !truncated && data.truncated === false && Array.isArray(data.elements) && data.elements.length === observation.elements.size &&
        typeof data.windowToken === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(data.windowToken)) {
        const state = await shareWindow(call, computer, task, observation, review, bridge, person, data.windowToken).catch(error => {
          forget(call.conversationId);
          throw error;
        });
        if (state === "stopped") return state;
      }
    }
    if (run && bridge !== undefined && !truncated && data.truncated === false && typeof data.windowID === "string" && data.windowID &&
      Array.isArray(data.elements) && data.elements.length === observation.elements.size && data.elements.length <= limits.elements) {
      const controls: PlanControl[] = [];
      for (const raw of data.elements) {
        if (!isObject(raw) || typeof raw.id !== "string") continue;
        const item = observation.elements.get(raw.id);
        if (!item || item.terminalText || !["AXTextField", "AXTextArea", "AXRow"].includes(item.role)) continue;
        controls.push({ ...item, controlID: typeof raw.controlID === "string" ? raw.controlID : "", focused: raw.focused === true,
          visible: raw.visible === true && typeof raw.x === "number" && typeof raw.y === "number" && typeof raw.width === "number" && typeof raw.height === "number"
            && raw.x >= 0 && raw.y >= 0 && raw.width > 0 && raw.height > 0 && raw.x + raw.width <= 1 && raw.y + raw.height <= 1,
          ...typeof raw.selected === "boolean" ? { selected: raw.selected } : {},
          ...raw.enabled !== true || raw.label !== item.label ? { enabled: false as const } : {},
          ...!secret(item) && raw.value === "" ? { value: "" } : {} });
      }
      observation.evidence = { run, bridge, person, route: await run.route(), windowID: data.windowID, controls };
      const display = displayOf(data.display), main = computer.desktop.displays.find(item => item.main);
      if (frame && main && display?.width === main.width && display.height === main.height && observation.window && observation.app && verdict(computer, observation.app) === "allow") {
        const { route } = observation.evidence, id = call.conversationId;
        computer.offerGuide(task, frame, async label => {
          if (!await context.ownerActive?.(run.owner) || await run.route() !== route || eligible(id, true) !== run ||
            computer.personEpoch !== person || computer.planEpoch !== bridge || latest?.id !== observation.id || !latest.evidence ||
            verdict(computer, observation.app) !== "allow" || [...observation.elements.values()].filter(item => item.label === label).length !== 1) return;
          const item = controls.find(control => control.label === label);
          if (!item?.visible || !item.controlID || item.enabled === false || secret(item) || item.width <= 0 || item.height <= 0) return;
          return { x: item.x, y: item.y, width: item.width, height: item.height };
        });
      }
    }
    latest = { ...observation, ...(screenshot ? { screenshot } : {}) };
    answered = undefined;
    if ((terminal || watchTerminal) && observation.app?.bundleID === "com.apple.Terminal" && observation.window && data.truncated === false && !truncated &&
      Array.isArray(data.elements) && data.elements.length === observation.elements.size) {
      const elements = [...observation.elements.values()];
      const areas = elements.filter(item => item.terminalText && item.terminalText !== "unavailable");
      const area = areas[0];
      const binding = watchTerminal && typeof data.terminalTarget === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(data.terminalTarget) &&
        observation.window.title.trim() && observation.window.title.length < 300 && !secretField.test(observation.window.title) && !elements.some(secret)
        ? data.terminalTarget : undefined;
      if ((!watchTerminal || binding) && areas.length === 1 && area?.value?.trim() && (area.terminalText === "visible" || area.terminalText === "visible-tail")) {
        const at = Date.now();
        const view = terminalView(observation.app.pid, observation.window.title, area.value, area.terminalText, () =>
          latest?.id === observation.id && computer.agentTask === task && !task.stopped.aborted && task.state.kind !== "paused" &&
          computer.personEpoch === person && computer.planEpoch === bridge && !computer.controllers.length && computer.agentEnabled &&
          computer.desktop.bridge && !computer.desktop.locked && computer.desktop.screen && computer.desktop.accessibility && Date.now() - at < 60_000 &&
          (!binding || watchPreflightEnabled() && verdict(computer, observation.app) === "allow"), binding);
        if (view && binding && (secretField.test(area.value) || /密码|验证码|动态口令|支付口令|银行卡号/u.test(area.value))) {
          view.decision = true;
          delete area.value;
        }
        if (terminal) terminal.view = view;
        else {
          const request = approvals.requestOf(call);
          if (view?.current() && request) follows.terminalCandidate = { conversation: call.conversationId, request, view };
        }
      }
    }
    if (terminal?.scope && (!terminal.scope.active() || !terminal.view?.current() || terminal.view.target !== terminal.scope.target)) {
      terminal.uncertainInput = true;
      forget(call.conversationId);
      throw new OxError("invalid_state", "The approved Terminal window or tab changed. No content was shared.");
    }
    binned = false;
    log(call, "observe", observation.app, ` elements=${kept.length}${truncated ? " truncated" : ""}${observation.windowImage ? " window-image" : screenshot ? " screenshot" : ""}`);
    computer.recordAgent(call.conversationId, observation.app, "observe");
    computer.usedOpen(observation.app, observation.window?.title);
    follows.saw(call.conversationId, observation.app, observation.window?.title, kept);
    return { observation: observation.id, app: observation.app, window: observation.window, display: displayOf(data.display), elements: kept, truncated, ...wholeFront && truncated ? { missing: data.truncated === true ? "end" : "middle" } : {},
      screenshot: observation.windowImage ? "attached: approved front window only, not display coordinates" : screenshot ? "attached" : !wanted ? "not requested"
        : review ? "not available: the Mac could not verify an unprotected foreground window" : request ? "not available: this chat's model doesn't accept images"
        : outlineOnly ? "not available: outline only" : images ? "not available from the Mac"
        : !computer.desktop.screen ? "not available: Screen Recording is off for OpenOx" : "not available: this chat's model doesn't accept images" };
  };
  const asksAgain = new WeakMap<AgentTask, string>();
  /** What an approval is about: what is typed in the front window of an app and which window that is, in a terminal the line or the question there; and with `all`, for a step
   * that does more than send those words, everything else the window shows. A terminal's other text changes by itself. Undefined where this Mac can't say. `answer`: it may answer a question the Host can't read. */
  const typedIn = async (call: FunctionCall, computer: Computer, app: App, all: boolean, answer: boolean): Promise<{ title?: string; typed: string; shown: string; unread?: true; words?: boolean } | undefined> => {
    if (!computer.readsInBackground) return undefined;
    const result = await call.untimed(() => computer.command("look", { app: app.bundleID, maxElements: 500, ...visibleTerminalEnabled() ? { visibleTerminal: true } : {} }, undefined, call.signal));
    if (!result.ok || !isObject(result.data) || !Array.isArray(result.data.elements)) return undefined;
    const items = result.data.elements.flatMap(raw => { const item = elementOf(raw, app); return item && !secret(item) ? [item] : []; });
    if (isTerminal(app)) {
      const held = items.flatMap(item => { const rows = item.terminalText && item.value ? item.value.trimEnd().split("\n").slice(-14) : []; return !rows.length ? [] : [asksHere(rows) ? questionOf(rows) : heldLine(item.value!)]; });
      // Nothing to compare, so an answer is asked for once more after someone was there, or the Mac was locked meanwhile.
      return { title: "", typed: JSON.stringify(held), shown: "", ...answer && !held.length ? { unread: true as const } : {} };
    }
    const fields = items.filter(item => textFields.has(item.role)), rest = items.filter(item => !textFields.has(item.role));
    return { title: windowOf(result.data.window)?.title.replace(/^\(\d+\)\s*/, ""), typed: JSON.stringify(fields.map(item => item.value ?? "")), words: fields.some(item => item.value?.trim()), shown: all ? rest.map(item => `${item.role} ${item.label} ${item.value ?? ""}`).join("\n") : "" };
  };
  /** What Terminal's front window shows at this moment, for the Host's own checks before Return; undefined where this Mac can't say. */
  const shownNow = async (call: FunctionCall, computer: Computer, app: App) => (await frontTerminal(call, computer, app))?.text;
  const frontTerminal = async (call: FunctionCall, computer: Computer, app: App) => {
    if (app.bundleID !== "com.apple.Terminal" || !computer.readsInBackground || !visibleTerminalEnabled()) return undefined;
    // While a program writes, its text may change just as it is read, so a look that fails is taken again.
    for (const wait of [0, 150, 300]) {
      if (wait) await Bun.sleep(wait);
      const result = await call.untimed(() => computer.command("look", { app: app.bundleID, maxElements: 60, visibleTerminal: true }, undefined, call.signal));
      const data = result.ok && isObject(result.data) ? result.data : {}, areas = (Array.isArray(data.elements) ? data.elements : []).map(raw => elementOf(raw, app)).filter(item => item?.terminalText && item.terminalText !== "unavailable");
      // Of a full screen the text comes without its rules; what stands at its foot comes as it is.
      const whole = (Array.isArray(data.elements) ? data.elements : []).find(raw => isObject(raw) && raw.id === areas[0]?.id), foot = isObject(whole) && typeof whole.foot === "string" ? whole.foot.slice(-limits.terminal) : undefined;
      if (areas.length === 1 && areas[0]!.value !== undefined) return { text: areas[0]!.value, foot: foot ?? areas[0]!.value, title: windowOf(data.window)?.title ?? "" };
      if (areas.length > 1 || call.signal.aborted) return undefined;
    }
    return undefined;
  };
  /** Decision 0310: the windows and tabs that a chat's assistant has opened in Terminal itself, as the Mac app tells them from the others. `before`: the one that was in front then; `text`: what it showed when it opened. */
  type OwnWindow = { pid: number; chat: number; epoch: number; at: number; before?: string; id?: string; text?: string };
  let ownWindows: OwnWindow[] = [];
  const windowInFront = async (call: FunctionCall, computer: Computer, app: App) => {
    const result = await call.untimed(() => computer.command("observe", { screenshot: false, maxElements: limits.elements, visibleTerminal: true, terminalProgress: true, watchTerminal: true }, undefined, call.signal)), data = result.ok && isObject(result.data) ? result.data : {};
    return appOf(data.app)?.pid === app.pid && typeof data.terminalTarget === "string" && data.terminalTarget ? data.terminalTarget : undefined;
  };
  /** Only Apple's own Terminal can be read, and its windows told apart. */
  const tellsApart = (app: App) => app.bundleID === "com.apple.Terminal" && visibleTerminalEnabled();
  /** The Mac app names a window only while its text is still, and a new one takes a moment to come: it is asked again for a while. */
  const windowSoon = async (call: FunctionCall, computer: Computer, app: App, wait: number, before?: string) => {
    if (!tellsApart(app)) return undefined;
    for (const end = Date.now() + wait; ;) {
      const id = await windowInFront(call, computer, app);
      if (id && id !== before || Date.now() >= end || call.signal.aborted) return id;
      await call.untimed(() => Bun.sleep(200));
    }
  };
  /** One prompt of whatever kind with nothing after it, below a greeting of at most so many rows. */
  const untouched = (text: string | undefined, greeting = Infinity) => {
    const rows = (text ?? "").split("\n").map(row => row.trim()).filter(row => row && !/^Last login: /.test(row)), last = rows.at(-1);
    // Some prompts end in the folder, some in a frame or in a sign of a font of their own.
    return !!last && rows.length <= greeting + 1 && (afterShell(last)?.trim() === "" || /[$#%>❯➜»›λ\u2500-\u257f\p{Co}]$/u.test(last)) && rows.filter(row => row.startsWith(last)).length === 1 && !rows.some(row => afterShell(row)?.trim());
  };
  const recognise = async (call: FunctionCall, computer: Computer, app: App, own: OwnWindow, wait: number) => {
    for (const end = Date.now() + wait; ;) {
      const id = await windowSoon(call, computer, app, Math.max(0, end - Date.now()), own.before);
      if (!id || id === own.before) return;
      const text = (await shownNow(call, computer, app))?.trim();
      // Where nobody can say what was in front before, only a fresh one counts, and only if no other has come in front while its text was read.
      if (own.before || untouched(text, 1)) { if (await windowInFront(call, computer, app) === id) Object.assign(own, { id, ...untouched(text) ? { text } : {} }); return; }
      // A shell's greeting comes first, and its prompt a while later.
      if (Date.now() >= end || call.signal.aborted) return;
      await call.untimed(() => Bun.sleep(200));
    }
  };
  const noteOwn = async (call: FunctionCall, computer: Computer, app: App, before: string | undefined) => {
    const own: OwnWindow = { pid: app.pid, chat: call.conversationId, epoch: computer.personEpoch, at: Date.now(), ...before ? { before } : {} };
    ownWindows = [...ownWindows.slice(-19), own];
    await recognise(call, computer, app, own, 3_000);
  };
  /** Whether Terminal has none now, so that it will come with one. One of theirs on another desktop isn't seen right after the Mac was unlocked, and never without Screen Recording. */
  const noWindowThere = async (call: FunctionCall, computer: Computer) => {
    for (const wait of [0, 500, 500]) {
      if (wait) await call.untimed(() => Bun.sleep(wait));
      const there = await call.untimed(() => computer.command("look", { app: "com.apple.Terminal", maxElements: 1, visibleTerminal: true }, 5_000, call.signal));
      if (there.ok || there.error !== "no_window" || !computer.desktop.screen) return !there.ok && there.error === "not_running";
    }
    return true;
  };
  /** The one in front, if it is one of those and nobody has used Terminal since. The Mac app says so by itself only while the computer is in use here, so it is asked. */
  const ownInFront = async (call: FunctionCall, computer: Computer, app: App, wait = 600) => {
    const mine = ownWindows.filter(own => own.pid === app.pid && own.chat === call.conversationId && own.epoch === computer.personEpoch);
    if (!mine.length) return undefined;
    const id = await windowSoon(call, computer, app, wait), unnamed = mine.at(-1)!;
    let own = mine.find(item => item.id && item.id === id);
    if (!own && !unnamed.id) { await recognise(call, computer, app, unnamed, wait); if (unnamed.id) own = unnamed; }
    return own && !await computer.usedSince(app.bundleID, own.at) ? own : undefined;
  };
  /** Nothing is lost with it where there is only an empty prompt in it, or what it showed when it opened. */
  const closesOwn = async (call: FunctionCall, computer: Computer, app: App) => {
    const own = await ownInFront(call, computer, app), text = own && (await shownNow(call, computer, app))?.trim();
    return own && text !== undefined && (shellLine(text)?.text.trim() === "" || text === own.text || untouched(text, 1)) ? own : undefined;
  };
  /** One that couldn't be named yet isn't looked for any more once another may be in front. */
  const forgetUnnamed = (app: App) => { ownWindows = ownWindows.filter(own => own.pid !== app.pid || own.id); };
  /** Decision 0303: what the assistant has typed into the box of an agent's program and not sent yet. */
  let inBox: Typed | undefined;
  /** The person has just said yes to words with line breaks, in this turn: that is for the key that sends them as well. Any other step in a terminal ends it. */
  let oneYes: AgentTask | undefined;
  /** What one chat has typed isn't another one's to send. Once the turn is over, or someone else has used the computer in it, what stands above the part of the box that shows isn't known (`fresh`): between turns the Mac app doesn't watch for that. */
  const typedHere = (app: App, now: Moment) => inBox?.pid === app.pid && inBox.chat === now.chat && Date.now() - inBox.at < 600_000 ? { ...inBox, fresh: inBox.fresh && inBox.turn === now.turn && inBox.epoch === now.epoch } : undefined;
  /** The person has said no to what stands in this app's box, or has stopped this chat, so it isn't the assistant's to send any more. */
  const letGo = (where: { pid: number } | { chat: number }) => { oneYes = undefined; ownWords.forget(where); if ("pid" in where ? inBox?.pid === where.pid : inBox?.chat === where.chat) inBox = undefined; };
  /** Which of these words the program in front has in its box, and nothing else; `fresh` is about the first. What was typed may not be drawn yet. */
  const stillIn = async (call: FunctionCall, computer: Computer, app: App, texts: string[], fresh: boolean, program?: Program) => {
    for (const wait of [0, 250, 500]) {
      if (wait) await Bun.sleep(wait);
      const seen = await frontTerminal(call, computer, app), found = seen && programIn(seen.title), box = seen && boxIn(seen.foot), end = seen && titleEnd(seen.title);
      if (program && found !== program || !box || !end) return undefined;
      const which = texts.findIndex((text, index) => holds(box, text, fresh && !index));
      if (which >= 0) return { program: found, text: texts[which]!, fresh: fresh && !which, expects: { box: box.block, end } };
    }
    return undefined;
  };
  /** An agent's program in Terminal's front tab, for a step that sends what stands in its box. `box`: that is exactly what the assistant has typed, so it is a message and runs nothing. `own`: it is the assistant's own (`text`), but no message, such as
   * a command of the program's or a bare yes. Otherwise nobody can vouch for it; `more`: something of the person's may stand there. Where the title names no program, as in tmux or over ssh, a box at the foot tells that there is one. */
  const inAgent = async (call: FunctionCall, computer: Computer, task: AgentTask, app: App, action: string, key: string, text: string): Promise<{ program?: Program; own: boolean; text?: string; box?: AgentBox; more?: boolean } | undefined> => {
    const person = computer.personEpoch, typed = typedHere(app, { chat: call.conversationId, turn: task, epoch: person });
    const found = action === "press" && typed ? await stillIn(call, computer, app, endings(typed.pieces), typed.fresh) : undefined;
    // Unless someone has used the computer since the screen was read, so that what stands there now isn't known.
    if (found && computer.personEpoch === person) {
      const { program } = found, message = program && isMessage(found.text) && sendsIn(program, key) && (await shells.programs(app.pid).catch(() => [])).some(item => item.program === program);
      return { ...program ? { program } : {}, own: true, text: found.text, ...message ? { box: { ...found, program } } : {} };
    }
    const seen = await frontTerminal(call, computer, app), title = seen?.title ?? front.window?.title ?? "", program = programIn(title), box = seen && boxIn(seen.foot);
    // Where neither the screen nor the title tells what runs there, it may be one.
    if (!program && !box) return !seen && computer.readsInBackground && visibleTerminalEnabled() && (!title || showsAnother(title)) ? { own: false, more: true } : undefined;
    // What is typed with its own Return joins what stands there.
    const held = action !== "type" || !box || computer.personEpoch !== person ? undefined : !box.text.trim() ? "" : typed && endings(typed.pieces).find((piece, index) => holds(box, piece, typed.fresh && !index)), end = seen && titleEnd(seen.title);
    if (held === undefined) return { ...program ? { program } : {}, own: false, more: !seen || !!box?.text.trim() };
    // Each part goes by itself, so each has to be a message.
    const all = `${held}${text}`, message = program && end && !(sendsIn(program, "Tab") ? moreControls : otherControls).test(all) && all.split(/[\r\n\t]+/).every(part => !part.trim() || isMessage(part))
      && (await shells.programs(app.pid).catch(() => [])).some(item => item.program === program);
    return { ...program ? { program } : {}, own: true, text: all, ...message ? { box: { program, text: all, fresh: true, expects: { box: box!.block, end }, typing: true } } : {} };
  };
  /** Whether that box still stands as it was when the person was asked: with the words that are to go, or as it was before they are typed. */
  const asItWas = async (call: FunctionCall, computer: Computer, app: App, box: AgentBox): Promise<{ expects: AgentBox["expects"] } | undefined> => {
    if (!box.typing) return stillIn(call, computer, app, [box.text], box.fresh, box.program);
    const seen = await frontTerminal(call, computer, app);
    return seen && boxIn(seen.foot)?.block === box.expects.box && titleEnd(seen.title) === box.expects.end ? box : undefined;
  };
  /** The program in which Tab may send what stands there. Where one shows another session's screen, that can't be told, unless a shell waits at its foot; where the title doesn't say what runs, any in that terminal counts. */
  const tabbed = async (call: FunctionCall, computer: Computer, app: App): Promise<Program | undefined> => {
    const seen = await frontTerminal(call, computer, app), title = seen?.title ?? front.window?.title ?? "";
    if (showsAnother(title)) return (shellLine(seen?.text ?? "")?.rows ?? 9) <= 2 ? undefined : "codex";
    return saysProgram(title) ? programIn(title) : (await shells.programs(app.pid).catch(() => [])).find(item => sendsIn(item.program, "Tab"))?.program;
  };
  /** What has the keyboard in this app at this moment, and how many letters it holds; undefined where the Mac app can't say. */
  const keyboardIn = async (call: FunctionCall, computer: Computer, app: App) => {
    if (!computer.checksDrafts) return undefined;
    const result = await call.untimed(() => computer.command("look", { app: app.bundleID, fields: "focus" }, undefined, call.signal)), raw = result.ok && isObject(result.data) && Array.isArray(result.data.elements) ? result.data.elements[0] : undefined, item = elementOf(raw, app);
    return item && { item, letters: isObject(raw) && typeof raw.letters === "number" ? raw.letters : 0 };
  };
  /** Decision 0303: what the assistant has typed into other apps, and whether a step sends that and nothing else. */
  const ownWords = new OwnWords();
  const judgeWords = async (call: FunctionCall, computer: Computer, task: AgentTask, app: App, action: string, key: string, at: { element: string } | Point | undefined): Promise<Judged | undefined> => {
    if (!["press", "click"].includes(action)) return undefined;
    if (!computer.checksDrafts) return "unreadable";
    // Return sends what has the focus. A shortcut, such as a mail app's, may send the whole window.
    const press = action === "press", one = press && key === "Enter", person = computer.personEpoch, result = await call.untimed(() => computer.command("look", { app: app.bundleID, ...one ? { fields: "focus" } : press ? { fields: "window" } : { fields: "beside", ...at } }, undefined, call.signal));
    const data = result.ok && isObject(result.data) ? result.data : {}, fields = (Array.isArray(data.elements) ? data.elements : []).flatMap(raw => { const item = elementOf(raw, app);
      return item && !secret(item) && textFields.has(item.role) ? [{ ...item, ...isObject(raw) && typeof raw.letters === "number" ? { letters: raw.letters } : {} }] : []; });
    const judged = ownWords.judge(app.pid, { chat: call.conversationId, turn: task, epoch: person }, fields, one);
    // Someone is using the computer right now, or what was to be clicked is gone, so it can't be said.
    if (computer.personEpoch !== person || !result.ok && result.error === "element_gone") return undefined;
    // With the keyboard on a button, or on a list, there is no box to speak of.
    if (one && !fields.length && Array.isArray(data.elements) && data.elements.some(raw => isObject(raw) && noBox.test(String(raw.role)))) return undefined;
    // A file or a picture beside the words goes with them. Without a number, it couldn't be told.
    if (typeof judged === "object" && data.attached !== 0) return typeof data.attached === "number" ? "other" : "unreadable";
    if (one || typeof judged !== "object") return judged;
    // Where not all of it could be read, a box may be missing.
    return data.truncated === false && typeof data.boxes === "string" ? { ...judged, boxes: data.boxes } : "unreadable";
  };
  /** Follows what the assistant types there. `empty`: the box was seen to be empty before, which was at that moment (`now`). */
  const noteBox = (app: App, now: Moment, action: string, text: string, targeted: boolean, empty: boolean) => {
    const before = empty ? undefined : typedHere(app, now);
    inBox = action === "type" && !targeted ? { ...now, pid: app.pid, at: Date.now(), pieces: [...before?.pieces ?? [], text], fresh: before ? before.fresh : empty } : undefined;
  };
  /** Decision 0298: the line that Return, or the text itself, would run, where it certainly stands at a shell's prompt with nothing else on it that the Host can't see. */
  const atShell = async (call: FunctionCall, computer: Computer, app: App, action: string, key: string, typed: string, line: Line): Promise<ShellStep | undefined> => {
    const types = action === "type", sent = types ? typed.trimEnd() : line.text.trim();
    const person = computer.personEpoch;
    if (!sent || line.unseen || (types ? line.text || !/[\r\n]$/.test(typed) || otherControls.test(typed) : action !== "press" || key !== "Enter")) return undefined;
    const held = shellLine(await shownNow(call, computer, app) ?? ""), bare = (value: string) => value.replace(/\s+/g, "");
    if (!held) return undefined;
    // What was there before it, such as a draft someone left, runs with it. Over more rows the screen doesn't say where the spaces are.
    const text = types ? bare(held.text) ? undefined : sent : bare(held.text) === bare(sent) ? sent : held.rows === 1 && held.text.trimEnd().endsWith(sent) ? held.text.trim() : undefined;
    if (!text) return undefined;
    const at = await shellAt(app.pid, held.prompt);
    // Someone has used the computer since the screen was read, so what stands there now isn't known.
    if (computer.personEpoch !== person) return undefined;
    const { paths, simulators } = leftBy(text, at?.folder);
    return { text, tty: at?.tty ?? "", makes: { paths: paths.filter(path => !existsSync(path)), simulators }, reading: effectOf(text, { ...at ? { folder: at.folder } : {}, there: standing, remotes: remotesOf, gitRuns }) };
  };
  /** Decision 0299: only when something is wrong with the computer, once in a request. */
  const state = async (call: FunctionCall) => { const health = await context.health?.()?.begin(call.conversationId, approvals.requestOf(call)); return health ? { health } : {}; };
  /** Decision 0299: what a line of the agent's started in a terminal is watched for as long as it runs there. `there`: the programs that were in it before. */
  const newest = new Map<string, number>();
  const watchLine = async (call: FunctionCall, computer: Computer, { text, tty, makes }: ShellStep, since: number, there: ReadonlySet<number>) => {
    const health = context.health?.(), person = computer.personEpoch;
    if (!health) return;
    if (tty) newest.set(tty, since);
    const before = health.read(true);
    before.catch(() => {});
    await Bun.sleep(3_000);
    // What it leaves in a temporary folder can go later; `note` takes nothing else, nor a link, nor what is older than the line.
    for (const path of makes.paths) await realpath(dirname(path)).then(folder => health.made.note({ path: join(folder, basename(path)), what: "Made in a terminal", since })).catch(() => {});
    for (const name of makes.simulators) await health.made.noteSimulator(name, since);
    const groups = new Set<number>(), end = (signal: NodeJS.Signals) => { for (const group of groups) try { process.kill(-group, signal); } catch {} };
    const more = partsIn(text);
    let ours = true;
    const pids = async () => {
      if (!tty) return [];
      let { running, ended } = await shells.started(tty, there);
      // Between two parts of a line, too, nothing runs for a moment.
      if (ended || !running.length) { await Bun.sleep(300); ({ running, ended } = await shells.started(tty, there)); }
      // Each part of a line is a program of its own. What starts there once the line has ended, or after someone used the computer, isn't this line's.
      ours &&= computer.personEpoch === person && newest.get(tty) === since;
      if (ours) for (const { group } of running) groups.add(group);
      ours &&= !ended && more;
      return running.filter(({ group }) => groups.has(group)).map(({ pid }) => pid);
    };
    if ((await pids()).length) health.watch({ chat: call.conversationId, name: plainly(visible(calledIn(text))), before, pids,
      stop: async () => {
        for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) { end(signal); for (const late = Date.now() + (Number(process.env.OX_TEST_HEALTH_STOP_MS) || 5_000); Date.now() < late; await Bun.sleep(200)) if (!(await pids()).length) return true; }
        return !(await pids()).length;
      } });
  };
  /** Decision 0300: Terminal's tabs can be read one by one, also on a locked Mac. */
  const readsTabs = (computer: Computer, app: string) => computer.readsPlaces && computer.terminalTabs === "allowed" && /^(?:Terminal|com\.apple\.Terminal|终端)$/iu.test(app.trim());
  /** What keeps an app from being read behind the person's work before it is tried. macOS shows no app's windows while it's locked. */
  const inTheWay = (computer: Computer | null | undefined, app: string): Blocker | "old" | undefined => {
    if (!computer) return "bridge";
    computer.background ??= background;
    if (!computer.agentEnabled) return "off";
    const state = computer.desktop;
    return !state.bridge ? "bridge" : !computer.readsInBackground ? "old" : readsTabs(computer, app) ? undefined : state.locked ? "locked" : state.accessibility ? undefined : "accessibility";
  };
  type Read = { app: App | null; window: { title: string } | null; windows: string[]; elements: Omit<Element, "id">[]; truncated: boolean };
  /** Decision 0296: an app's window read in the background. Nothing is opened, brought forward, clicked or unlocked, and OpenOx's notice doesn't show, so the person can go on working. `place`: the only one that fits (decision 0300). `long`: as much of it as a look sees. */
  const readBehind = async (computer: Computer, what: { app: string; window?: string; named?: string; place?: true; earlier?: boolean }, signal?: AbortSignal, long: boolean = what.place === true): Promise<Read | { error: string; message?: string }> => {
    const most = long ? limits.behind : limits.elements;
    // An app at work behind others may take long to answer, and nobody waits for a look.
    const result = await computer.command("look", { ...what, whole: true, maxElements: most, ...visibleTerminalEnabled() ? { visibleTerminal: true } : {} }, 25_000, signal);
    if (!result.ok) return { error: result.error, message: result.message };
    const data = isObject(result.data) ? result.data : {}, windows = Array.isArray(data.windows) ? data.windows.filter(item => typeof item === "string").slice(0, 20).map(item => String(item).slice(0, 200)) : [];
    // Decision 0311: as much as a tool may hand on. What the Host reads for a look goes to the model another way.
    const fits = wholeFrontEnabled() && !what.place ? Math.min(long || what.earlier ? limits.whole : limits.outline, limits.whole - Buffer.byteLength(JSON.stringify(windows))) : undefined;
    const app = appOf(data.app), name = what.named ?? what.window, all = (Array.isArray(data.elements) ? data.elements : []).slice(0, most + 10).flatMap(raw => {
      const element = elementOf(raw, app, what.earlier ? limits.earlier : limits.terminal);
      if (!element) return [];
      const { id: _id, ...shown } = element;
      const end = what.earlier && shown.value && fits ? endOf(shown.value, fits - 4_000) : shown.value;
      if (end !== shown.value) Object.assign(shown, { value: end, terminalText: "visible-tail" });
      return [{ shown, size: Buffer.byteLength(JSON.stringify(shown)) + 40, kept: !!name && !isTabName(shown) && holdsWords(`${shown.label} ${shown.value ?? ""}`, name) }];
    });
    // Decision 0300: a window says last what is newest, so what doesn't fit goes from its middle, but never what names the place.
    const room = fits ?? (long || what.earlier ? 2 : 1) * limits.outline;
    let size = 0;
    const keep = (item: typeof all[number], limit: number) => { if (!item.kept) { if (size + item.size > limit) return false; size += item.size; item.kept = true; } return true; };
    for (const item of all.toReversed()) if (item.kept) { if (fits && size + item.size > fits / 3) item.kept = false; else size += item.size; }
    all.toReversed().every(item => keep(item, room * 2 / 3));
    all.every(item => keep(item, room));
    const elements = all.filter(item => item.kept).map(item => item.shown), truncated = data.truncated === true || elements.length < all.length;
    return { app, window: windowOf(data.window), windows, elements, truncated };
  };
  /** The text of a terminal's window, where exactly one could be read. */
  const terminalArea = (elements: Read["elements"]) => { const areas = elements.filter(item => item.terminalText && item.terminalText !== "unavailable"); return areas.length === 1 && areas[0]!.value?.trim() ? areas[0]! : undefined; };
  /** Decision 0300: the one place a look is aimed at, read by the Host itself before the model is asked. The person's rules for apps hold as they do for the assistant. */
  follows.read = async (where, run) => {
    const computer = context.computer?.(), blocker = inTheWay(computer, where.app);
    if (blocker) return { why: blocker };
    const seen = await readBehind(computer!, { app: where.app, place: true, ...where.named ? computer!.readsPlaces ? { named: where.named } : { window: where.named } : {} });
    if ("error" in seen) {
      const why = ({ not_running: "closed", no_window: "gone", not_shown: "gone", hidden_tab: "hidden", elsewhere: "elsewhere", covered: "covered", several: "several", locked: "locked", no_accessibility: "accessibility", bridge: "bridge", own_app: "refused" } as const)[seen.error === "bridge" && computer!.desktop.bridge ? "" : seen.error] ?? "failed";
      // It didn't answer in time, or could only be read in part and the name isn't in that: it may be there all the same.
      if (why === "failed" && ["slow", "bridge"].includes(seen.error)) return { why, there: "it took too long" };
      return { why, ...seen.message ? { there: text(seen.message, 1_500) } : {} };
    }
    const { app, window, elements } = seen;
    if (!app || verdict(computer!, app) !== "allow") return { why: "refused" };
    const area = isTerminal(app) ? terminalArea(elements) : undefined, shown = area?.value ?? windowText(elements.filter(item => !isTabName(item) && !secret(item as Element)), where.named), title = window?.title ?? "";
    // An older Mac app takes the name for the window's title only.
    if (where.named && !holdsWords(title, where.named) && !holdsWords(shown, where.named)) return { why: "gone", there: seen.windows.join("; ") };
    if (isTerminal(app) ? !area : !/[\p{L}\p{N}]/u.test(shown)) return { why: "unread" };
    if (run?.terminal && area && window) { const at = Date.now(); run.terminal.view = terminalView(app.pid, window.title, area.value!, area.terminalText === "visible" ? "visible" : "visible-tail", () => Date.now() - at < 60_000); }
    context.logs.info("computer", `look app=${JSON.stringify(app.name)} bundle=${app.bundleID} elements=${elements.length}${seen.truncated ? " truncated" : ""}`);
    return { app, title, text: shown, at: Date.now(), ...seen.truncated && !area ? { cut: true as const } : {} };
  };
  /** Decision 0309: an app that has just come forward, or a Mac that was just unlocked, takes a moment to show its windows. One that doesn't answer isn't asked again. */
  follows.readSoon = async (where, run, goesOn = () => true) => {
    let seen = await follows.read!(where, run);
    for (let tries = 1; tries < 3 && isMissing(seen) && seen.why !== "failed" && goesOn(); tries++) { await Bun.sleep(500); seen = await follows.read!(where, run); }
    return seen;
  };
  const peek = async (call: FunctionCall) => {
    await allowed(call, "observe");
    const computer = context.computer?.(), name = String(call.args.app).trim(), title = typeof call.args.window === "string" ? call.args.window.trim() : "", blocker = inTheWay(computer, name), run = follows.get(call.conversationId);
    // With a saved password Ox gets past the lock itself, so that isn't what stops it.
    const unlocks = blocker === "locked" && macUnlockEnabled() && computer?.desktop.unlockSaved === true && (!follows.get(call.conversationId) || computer.unlocksAlone);
    if (blocker && blocker !== "old" && !unlocks) follows.blocked(call.conversationId, blocker);
    if (blocker === "off" || !computer) throw new OxError("unavailable", `Computer use is off on ${host}. Nothing was read.`, "Tell the user to turn on \"Let OpenOx use this Mac\" in Settings › Host and connections on that Mac.");
    if (blocker === "old") throw new OxError("not_supported", `OpenOx on ${host} is too old to read a window in the background.`, "Observe the app in front instead, or ask the user to update OpenOx on that Mac.");
    // Decision 0310: a last step beside the chats gets past the lock with this same call. The window is read where it is, and nothing comes forward for it.
    const last = tidyStepsEnabled() && unlockRecordEnabled() && run?.phase === "final" && !run.task && !run.desktop && !run.terminal?.scope, read = () => call.untimed(() => readBehind(computer, { app: name, ...title ? { window: title } : {}, ...call.args.earlier === true ? { earlier: true } : {} }, call.signal, !!run && tidyStepsEnabled()));
    const opened = unlocks && last ? await begin(call, "accessibility", "observe") : undefined;
    if (opened?.result) return opened.result;
    const holds = opened?.task ?? (last && computer.agentConversation === call.conversationId ? computer.agentTask : undefined);
    // Read, and shut again: it doesn't stand open while the assistant thinks. What is still to be done there opens it once more.
    const shutAgain = () => { if (!opened && !run?.peeked) return; if (run) run.peeked = undefined; const shut = computer.claim(); computer.over(call.conversationId); shut(0); };
    if (opened && run) run.peeked = true;
    if (unlocks && !opened) throw new OxError("unavailable", `${host} is locked, so no window can be read in the background.`,
      "Bring the app forward with ox.computer.open_app, then observe with screenshot false: Ox unlocks this Mac by itself once nobody is using it, and locks it again afterwards.");
    if (blocker && !opened) throw problem(blocker === "accessibility" ? "no_accessibility" : blocker, "observe");
    let seen = await read();
    // A Mac that was just unlocked takes a moment to show its windows.
    for (let tries = 1; opened && tries < 3 && "error" in seen && ["no_window", "not_shown", "elsewhere", "covered", "hidden_tab"].includes(seen.error) && !call.signal.aborted; tries++) { await call.untimed(() => Bun.sleep(500)); seen = await read(); }
    if ("error" in seen && holds?.stopped.aborted) return halted(call, holds);
    if ("error" in seen) {
      if (!["covered", "hidden_tab", "no_window", "elsewhere"].includes(seen.error)) shutAgain();
      log(call, "look", null, ` error=${seen.error}`);
      if (seen.error === "not_running") throw new OxError("not_found", `${name} isn't running on ${host}.`, "Say so, or open it only if the task needs it.");
      if (seen.error === "slow") throw new OxError("unavailable", `${name} on ${host} didn't answer in time, so nothing was read.`, "Try once more. If it stays like this, say that it couldn't be read, not that it isn't there.");
      if (seen.error === "covered") throw new OxError("unavailable", `${name} has a window${seen.message ? ` (${seen.message})` : ""}, but nothing in it can be read while other windows cover it.`, "In a quiet look, bring it forward with ox.computer.open_app and observe with screenshot false. Otherwise say that it can't be read in the background now.");
      if (seen.error === "hidden_tab") throw new OxError("not_found", `${title ? `"${title}"` : "It"} is in a tab of ${name} that isn't shown, so it can't be read in the background.`, `In a quiet look, bring ${name} forward and observe with tab 1, then 2 and so on. With the user's permission (Settings › Host and connections on ${host}) every tab can be read where it is.`);
      if (seen.error === "no_window" || seen.error === "elsewhere") throw new OxError("not_found", `${name} has no window that can be read in the background${title ? ` called "${title}"` : ""}${seen.error === "elsewhere" ? ": it's on another desktop" : ""}${seen.message ? `. Its windows: ${seen.message}` : "."}`,
        "Name one of its windows. If none can be read, bring the app forward with ox.computer.open_app and observe.");
      throw failure(call, seen.error, "observe", seen.message);
    }
    const { app, window, windows, elements, truncated } = seen;
    if (await enforce(call, computer, [app]).catch(error => { shutAgain(); throw error; })) { shutAgain(); throw new OxError("permission_denied", `${app?.name ?? name} is set to Ask on ${host}, so it isn't read in the background.`, "Ask the user, or observe it in front with their approval."); }
    // Decision 0300: a look that takes whichever window happens to be in use for the one it means would report on the wrong one.
    if (run?.phase === "check" && !title && windows.length > 1) throw new OxError("invalid_argument", `${app?.name ?? name} has several windows or tabs, so say which in window: ${windows.join("; ")}`, "Copy words from the title of the one you look for.");
    const area = terminalArea(elements);
    // One that was refused the front and then read this way has looked. The step someone asked for by its words is still to be done.
    if (run && !run.asked && !run.stepRefused) run.inUse = undefined;
    if (run?.terminal && app?.bundleID === "com.apple.Terminal" && window && area) {
      const at = Date.now();
      run.terminal.view = terminalView(app.pid, window.title, area.value!, area.terminalText === "visible" ? "visible" : "visible-tail", () => Date.now() - at < 60_000);
    }
    follows.saw(call.conversationId, app, window?.title, elements);
    // A check does nothing at the computer, and its chat is gone afterwards. What it saw is in its own record.
    if (run?.phase !== "check") {
      computer.recordAgent(call.conversationId, app, "look", await labelFor(call));
    }
    // It may stand open for somebody else's work.
    if (computer.agentConversation === call.conversationId) computer.usedOpen(app, window?.title);
    log(call, "look", app, ` elements=${elements.length}${truncated ? " truncated" : ""}`);
    shutAgain();
    return { background: true, app, window, windows, elements, truncated, screenshot: "not taken: read in the background" };
  };
  /** Decision 0296: a terminal shows one of its tabs, and only that one can be read. Another is shown, read, and left again at once (`back`), unless a last step is to be typed there. */
  const otherTab = async (call: FunctionCall, computer: Computer, task: AgentTask, tabs: number, back: boolean) => {
    const app = front.app;
    if (!isTerminal(app)) throw new OxError("invalid_state", "No terminal is in front, so no tab was changed.", "Bring it forward with ox.computer.open_app first.");
    if (await enforce(call, computer, [app])) throw new OxError("permission_denied", `${app!.name} is set to Ask on ${host}, so its tabs weren't changed.`);
    const show = async (key: string) => {
      for (let at = 0; at < tabs; at++) {
        const result = await send(call, computer, task, "act", { action: "press", key, pid: app!.pid });
        if (result === "stopped") return false;
        if (!result.ok) throw failure(call, result.error, "act", result.message);
      }
      commandLines.delete(app!.pid);
      return true;
    };
    forgetUnnamed(app!);
    if (!await show("ControlOrMeta+Shift+]")) return halted(call, task);
    // The terminal draws the tab first.
    await call.untimed(() => Bun.sleep(300));
    let seen: Awaited<ReturnType<typeof look>>;
    try { seen = await look(call, computer, task, false); }
    finally {
      const returned = back && !task.stopped.aborted && await show("ControlOrMeta+Shift+[").catch(() => false);
      // What it saw stands; its controls are out of reach again.
      if (back && !task.stopped.aborted) { latest?.elements.clear(); front = { app, window: null }; }
      if (!returned) moved.set(app!.bundleID, Date.now());
    }
    return seen === "stopped" ? halted(call, task) : seen;
  };
  const handlers: Record<string, (call: FunctionCall, planned?: PlanInput) => Promise<unknown>> = {
    "ox.computer.observe": async call => {
      if (typeof call.args.app === "string" && call.args.app.trim()) return peek(call);
      const tabs = typeof call.args.tab === "number" ? call.args.tab : 0, run = follows.get(call.conversationId);
      if (tabs && (!run || run.task || run.desktop || run.terminal?.scope || run.typed !== undefined))
        throw new OxError("invalid_argument", "tab is for a quiet look and for the last step that follows it.", "Here, show the tab with its key through ox.computer.act.");
      const begun = await begin(call, "screen", "observe");
      if (begun.result) return begun.result;
      const { computer, task } = begun;
      if (tabs) return otherTab(call, computer, task, tabs, run!.phase === "check" || !run!.asked);
      const seen = await look(call, computer, task, call.args.screenshot !== false);
      return seen === "stopped" ? halted(call, task) : { ...seen, ...await state(call) };
    },
    "ox.computer.open_app": async call => {
      const begun = await begin(call, "accessibility", "open_app");
      if (begun.result) return begun.result;
      const { computer, task } = begun, name = String(call.args.app).trim(), policy = computer.appPolicy;
      const missing = (result: Exclude<CommandResult, { ok: true }>) => {
        log(call, "open_app", front.app, ` error=${result.error}`);
        return failure(call, result.error, "open_app", result.error === "not_found" ? `No app called "${name}" is on ${host}.` : result.message);
      };
      let target: Named = { name };
      const picked = computerTrustEnabled() && Object.keys((await approvals.current()).actions).some(key => key.startsWith("ox.computer.app:"));
      const desktop = follows.get(call.conversationId)?.desktop, scope = follows.get(call.conversationId)?.terminal?.scope;
      if (scope || desktop || policy.mode === "allowlist" || Object.keys(policy.rules).length || picked) {
        const resolved = await send(call, computer, task, "open_app", { app: name, resolve: true });
        if (resolved === "stopped") return halted(call, task);
        if (!resolved.ok) throw missing(resolved);
        const found = appOf(isObject(resolved.data) ? resolved.data.app : undefined);
        if (desktop && (!desktop.active() || found?.bundleID !== desktop.target.bundleID || found.pid !== desktop.target.pid))
          throw new OxError("invalid_state", "The original application is no longer running. Nothing was opened.");
        if (scope && (!scope.active() || found?.bundleID !== "com.apple.Terminal" || verdict(computer, found) !== "allow"))
          throw new OxError("invalid_state", "Terminal is no longer available for this watch.");
        target = found ?? target;
      }
      const asking = await enforce(call, computer, [target]), install = isInstaller(target);
      if ((install || asking) && follows.check(call.conversationId)) throw new OxError("permission_denied", `A follow-through check can't ask for approval, so ${name} wasn't opened.`,
        "Finish this check with what you could see; the final step in the chat can ask.");
      if (install || asking) {
        const lines = [...install ? [reasons.install] : [], ...asking ? ["This app asks before each step"] : [], `Open "${name}"`];
        const decision = await confirm(call, task, target, lines, install ? "ox.computer.install" : "ox.computer.app", install ? "install" : "app", false);
        if (typeof decision === "object") return decision;
        await reopen(call, computer);
        ready(computer, "accessibility", call);
      }
      // Decision 0310: Terminal comes with a window where it wasn't open, which is the assistant's own as well. A quiet look has no use for that.
      const bare = tidyStepsEnabled() && !follows.check(call.conversationId) && /^(?:terminal|终端|com\.apple\.terminal)$/i.test(name) && computer.readsInBackground && await noWindowThere(call, computer);
      const result = await send(call, computer, task, "open_app", { app: name });
      if (result === "stopped") return halted(call, task);
      if (!result.ok) throw missing(result);
      const app = appOf(isObject(result.data) ? result.data.app : undefined);
      if (bare && app?.bundleID === "com.apple.Terminal") { commandLines.delete(app.pid); await noteOwn(call, computer, app, undefined); }
      if (!sameApp(app, front.app)) latest = undefined;
      front = { app, window: null };
      focused = undefined;
      real = undefined;
      cardAnswered = false;
      log(call, "open_app", app);
      follows.opened(call.conversationId, name, app);
      follows.acted(call.conversationId);
      computer.recordAgent(call.conversationId, app, "open_app");
      computer.usedOpen(app);
      // Decision 0309: what is observed in front has neither the rows of a list nor the end of a long window, so of the one place a look is for the Host reads all again.
      const look = follows.check(call.conversationId) ? follows.get(call.conversationId) : undefined, where = look?.where;
      const place = app && where?.app && (app.bundleID === look!.bundleID || [app.name, app.bundleID].some(known => known.toLowerCase() === where.app!.toLowerCase())) ? await call.untimed(() => follows.readSoon!({ ...where, app: where.app! }, look, () => !task.stopped.aborted)) : undefined;
      if (!place || isMissing(place) || look!.titled && !holdsWords(place.title, where!.named ?? "")) return { app, ...await state(call) };
      Object.assign(look!, { looked: true, sight: place });
      computer.usedOpen(app, place.title, await openedFor(call));
      return { app, place: { window: place.title, shows: place.text, ...place.cut ? { cut: "Only its start and its end are here." } : {} }, ...await state(call) };
    },
    "ox.computer.act": async (call, planned) => {
      if (planned) await allowed(call, "act");
      const begun = planned ?? await begin(call, "accessibility", "act");
      if (begun.result) return begun.result;
      const { computer, task } = begun;
      const action = String(call.args.action), target = isObject(call.args.target) ? call.args.target : undefined;
      const follow = follows.get(call.conversationId), terminal = follow?.terminal;
      if (follow?.task) {
        const job = follow.task;
        await job.verify();
        const view = job.view;
        if (!job.ready || !job.grant.operations.includes("scrollWindow") || action !== "scroll" || target || call.args.commits) job.skip("outside");
        if (!view?.current() || view.decision || !view.window.canScroll || view.window.identity !== job.grant.window?.identity) return job.skip("window");
        const result = await send(call, computer, task, "task_scroll", { taskWindow: view.binding, pid: view.window.pid, deltaY: call.args.deltaY });
        job.check();
        if (result === "stopped" || !result.ok || !isObject(result.data) || result.data.taskWindow !== view.binding || result.data.scrolled !== true)
          job.skip("window");
        computer.recordAgent(call.conversationId, front.app, "scroll");
        return front;
      }
      const desktop = follow?.desktop;
      const previousInput = desktop?.input;
      const checkDesktop = () => {
        if (!desktop) return;
        if (!desktop.active() || desktop.changed || previousInput === "pending" || !desktop.view?.current() || desktop.view.decision ||
          !previousInput && desktop.view.sample !== desktop.expected) {
          desktop.changed = true;
          throw new OxError("invalid_state", "The original desktop task could not be verified. No input sent.", "Report the change. Do not retry.");
        }
      };
      const checkTerminal = () => {
        if (terminal?.scope && (!terminal.scope.active() || terminal.sent || !terminal.expected || !terminal.view?.binding ||
            terminal.view.target !== terminal.scope.target || terminal.uncertainInput))
          throw new OxError("invalid_state", "The approved Terminal step is unavailable or already used. Do not retry.");
        if (!terminal?.expected || terminal.sent) return;
        const view = terminal.view;
        if (!terminalProgressEnabled() || terminal.uncertainInput || !view?.current() || view.decision || !sameTerminal(view, terminal.expected) ||
          follow?.typed === undefined && !sameEnding(view.ending, terminal.expected.ending))
          throw new OxError("invalid_state", "The original Terminal prompt could not be verified. No input sent.", "Do not repeat this step. Report the changed or missing target.");
      };
      checkDesktop();
      checkTerminal();
      if (desktop) desktop.input = "pending";
      const key = typeof call.args.key === "string" ? keyOf(call.args.key) : "", commits = typeof call.args.commits === "string" ? call.args.commits.trim() : "";
      const typed = typeof call.args.text === "string" ? call.args.text : "";
      const invalid = (message: string) => new OxError("invalid_argument", message, "Check ox.computer.act's input and try again.");
      let element: Element | undefined, point: Point | undefined;
      if (target?.element !== undefined) {
        if (target.x !== undefined || target.y !== undefined) throw invalid("Give target an element or a point, not both.");
        element = latest?.conversation === call.conversationId ? latest.elements.get(String(target.element)) : undefined;
        if (!element) throw new OxError("invalid_state", `Element ${String(target.element)} isn't in this chat's latest observation.`, "Call ox.computer.observe again and use an element ID from its result.");
      } else if (target) {
        if (typeof target.x !== "number" || typeof target.y !== "number") throw invalid("A point target needs both x and y, from 0 to 1.");
        point = { x: target.x, y: target.y };
      }
      if (["click", "double_click", "right_click", "drag"].includes(action) && !element && !point) throw invalid(`${action} needs a target: an element ID or a point.`);
      if (action === "drag" && (typeof call.args.toX !== "number" || typeof call.args.toY !== "number")) throw invalid("drag needs toX and toY, from 0 to 1.");
      if (action === "type" && typeof call.args.text !== "string") throw invalid("type needs text.");
      if (action === "press" && !isDesktopKey(key)) throw invalid(`"${key}" isn't a key the computer can press. Use a name such as Enter, Tab, ArrowDown or ControlOrMeta+s.`);
      if (action === "scroll" && !call.args.deltaX && !call.args.deltaY) throw invalid("scroll needs deltaX or deltaY.");
      const checked = front.app;
      // Decision 0310: what opens or closes a window goes to the one in front, whatever the step names.
      if (tidyStepsEnabled() && isTerminal(checked) && action === "press" && ["n", "t", "w"].some(letter => only(key, letter, "ControlOrMeta"))) element = point = undefined;
      if (!checked) throw new OxError("invalid_state", `The assistant doesn't know which app is in front on ${host}, so nothing was sent.`, "Call ox.computer.observe or ox.computer.open_app first.");
      // A last step beside the chats may look in a terminal as in a request of the person's, in a window of its own, and no more.
      const beside = tidyStepsEnabled() && !!follow && follow.phase === "final" && !follow.asked && !follow.task && !follow.desktop && !follow.terminal?.scope && besideThem(call.conversationId);
      const notItsOwn = (nothing: string, clear = "") => ownWindows.some(own => own.pid === checked.pid && own.chat === call.conversationId)
        ? new OxError("permission_denied", `Ox can't tell now whether this window of ${checked.name} is the one you opened, so ${nothing}.`, `${clear}Try it once more. If that is refused as well, leave it and say so: don't open another window.`)
        : new OxError("permission_denied", `This is a window of the user's in ${checked.name}${follow?.own ? ", and a follow-up of yours shows no card" : ""}, so ${nothing}.`,
          `${clear}To look something up, open a window of your own in Terminal (ControlOrMeta+n), run it there, which needs no approval, and close that window (ControlOrMeta+w) before you end.${follow?.own ? " For all else say in one sentence what is ready and what is left, so that they can ask for it." : ""}`);
      // One of its own writes nothing in a window of theirs, and presses only what opens a window there or shows another tab. In its own the keyboard is where it belongs, whatever the step names.
      if (beside && follow!.own && isTerminal(checked) && (action === "type" || action === "press" && !/^ControlOrMeta\+(?:[ntw]|Shift\+[[\]])$|^Control\+(?:Shift\+)?Tab$/.test(key))) {
        // What is to be stopped there may still be writing, and a window has a name only while its text is still.
        if (!await ownInFront(call, computer, checked, controlOf(key) === "c" ? 1_500 : undefined)) throw notItsOwn(action === "type" ? "nothing was typed there" : `${key} wasn't pressed there`);
        element = point = undefined;
      }
      const apps = element && latest!.app && !sameApp(latest!.app, checked) ? [latest!.app, checked] : [checked];
      const subject = element ?? (point ? at(point, call.conversationId) : ["type", "press"].includes(action) ? focused : undefined);
      const drop = action === "drag" ? at({ x: Number(call.args.toX), y: Number(call.args.toY) }, call.conversationId) : undefined;
      const asking = await enforce(call, computer, apps);
      if (terminal?.scope && (asking || planned || !follow?.asked || checked.bundleID !== "com.apple.Terminal" ||
          target || commits || call.args.observe === true || subject && secret(subject) ||
          !(action === "type" && follow.typed === undefined && typed === follow.asked.text ||
            action === "press" && key === "Enter" && follow.typed === follow.asked.text))) {
        terminal.uncertainInput = true;
        throw new OxError("permission_denied", "Only the original line followed by Return once was approved. No input sent.");
      }
      if (planned && (asking || !element || secret(element) || element.enabled === false || cardAnswered || isTerminal(checked) || isInstaller(checked) || isSettings(checked)))
        throw new OxError("permission_denied", "This control needs a separate decision. No planned input was sent.");
      if (subject && secret(subject) && typesInto(action, key)) return handOver(call, computer, task, checked, "secure", subject.label);
      // Decision 0093: with the gate, a key (or typing with no target) is judged by the control that really has focus: the Mac app sends it there,
      // whatever element the step names. Not knowing it, the step is judged as going anywhere.
      const trusted = computerTrustEnabled();
      // Only from this task, and for a little while: the person may have used the computer since (decision 0093).
      const realFocus = real && real.pid === checked.pid && real.epoch === computer.personEpoch && real.task === task && Date.now() - real.at < 120_000 ? real.element : undefined;
      const judged = trusted && (action === "press" || action === "type" && !element && !point) ? realFocus : subject;
      // Where the person has said something about messages in this app, Return in its message box is one, also if the model doesn't say so. A long document that is open there is none.
      const mayBe = trusted && messageGrantsEnabled() && !commits && action === "press" && key === "Enter" && apps.length === 1 && !isTerminal(checked) && !browsers.test(checked.bundleID) && !isMail(checked.bundleID)
        && approvals.resolution(`ox.computer.send:${checked.bundleID}`, "ask").scope === "action" ? await keyboardIn(call, computer, checked) ?? (judged && { item: judged, letters: 0 }) : undefined;
      const quiet = mayBe?.item.role === "AXTextArea" && !searching(mayBe.item) && mayBe.letters <= limits.message;
      // A key goes to the focus; the element it names may be a Send button the agent means (either makes it a final step).
      // Decision 0311: of a window that never ends nobody knows what stands at such a place. It may be the button that sends.
      const unknown = !commits && !!point && (!subject || subject.height > 0.5 && !textFields.has(subject.role)) && ["click", "double_click"].includes(action) && latest?.stopped === true && latest.conversation === call.conversationId;
      const commitsTo = unknown || !!commits || (action === "click" || action === "double_click" || action === "press" && key === "Enter")
        && (commitLabel.test(judged?.label ?? "") || trusted && action === "press" && commitLabel.test(subject?.label ?? ""))
        || trusted && messageGrantsEnabled() && (action === "press" ? mailSends(checked, key) : action === "click" && sendLabel.test(judged?.label.trim() ?? "")) || quiet;
      // Decision 0303: words in the box of an agent's program are a message to it, whatever the model calls it. Where commands in a terminal are blocked, that is no way around it.
      const talksThere = messageGrantsEnabled() && !planned && !terminal?.scope && isTerminal(checked), tabs = action === "press" ? key === "Tab" || controlOf(key) === "i" : action === "type" && typed.includes("\t");
      const program = talksThere && tabs ? await tabbed(call, computer, checked) : undefined;
      const agent = talksThere && checked.bundleID === "com.apple.Terminal" && terminalStep(action, key, typed, judged, program) === "run" && ["press", "type"].includes(action) ? await inAgent(call, computer, task, checked, action, key, typed) : undefined;
      // Decision 0308: where what runs beside the chats asks for such a message, the card shows its words as well. The one step they have asked for word by word needs none, nor does the task of someone who always lets commands run there.
      const asksBeside = computerOrderEnabled() && besideThem(call.conversationId) && !follow?.asked && (follow?.own === true || approvals.policy("ox.computer.terminal", "ask") === "ask");
      const box = computer.checksDrafts && !asking && (!follow || asksBeside) && apps.length === 1 && approvals.policy("ox.computer.terminal", "ask") !== "block" ? agent?.box : undefined;
      const screens = !trusted || !isTerminal(checked) || latest?.conversation !== call.conversationId ? []
        : [...latest.elements.values()].flatMap(item => item.terminalText && item.terminalText !== "unavailable" && item.value ? [item.value.trimEnd().split("\n").slice(-14)] : []);
      const asks = screens.find(asksHere), onLine = trusted && isTerminal(checked) ? lineFor(computer, checked) : unknownLine;
      // One key may answer at once what a program asks there, and also where the Host can't read the terminal, unless it goes on with a line the Host knows.
      const answering = !box && (!!asks || trusted && visibleTerminalEnabled() && isTerminal(checked) && !screens.length && !(onLine.known && onLine.text))
        && (action === "press" && character(key) || action === "type" && typed.trim().length === 1 && !lineBreaks.test(typed));
      const alert = trusted && checked.bundleID === "com.apple.finder" && (binned || !!latest && sameApp(latest.app, checked)
        && [...latest.elements.values()].some(item => item.role === "AXButton" && permanentLabel.test(item.label.trim()) || permanentText.test(item.label)));
      const found = box ? undefined : apps.map(app => ({ app, kind: trusted ? trustCategory(action, key, typed, judged, app, drop, alert, program) ?? (answering && app === checked ? "terminal" as const : undefined) : category(action, key, typed, subject, app, drop) }))
        .find(item => item.kind), where = found?.app ?? checked;
      // Typing at a target clicks it first, which may be another window or pane of the terminal: the line isn't known then.
      const line = action === "type" && (element || point) ? elsewhere(onLine) : onLine;
      const step = found?.kind === "terminal" ? terminalStep(action, key, typed, judged, program) : undefined, stops = step === "stop" || step === "close" || step === "quit";
      // Decision 0298: a line at a shell's prompt is judged by what it would do there, not by what the model calls it. What only looks, and everyday work that stays on this computer, needs no card.
      const mine = approvals.personalRequest(call.conversationId), away = !!context.relayOrigin?.(call.conversationId);
      const typedThere = trusted && step === "run" && (!follow || beside) && !planned && apps.length === 1 ? await atShell(call, computer, checked, action, key, typed, line) : undefined, shell = follow && !(typedThere?.reading.kind === "look" && staysHere(typedThere.text)) ? undefined : typedThere;
      // A project's code runs outside any sandbox: not unasked right after something was put there, nor what came from elsewhere, nor in a folder that isn't known or holds such things.
      const why = (at: string | undefined) => approvals.taskAllows(call, putThere) ? "just" as const : at && brought.has(at) ? "lately" as const : !mine || !at || passing(at) ? "code" as const : undefined;
      const projects = shell?.reading.runs ? [{ runs: shell.reading.runs, at: shell.reading.at }, ...shell.reading.also ?? []].map(project => ({ ...project, why: why(project.at) })) : [], doubtful = projects.find(project => project.why);
      const reading: Reading | undefined = !shell || !doubtful?.why || shell.reading.own || shell.reading.kind === "look" ? shell?.reading : shell.reading.kind === "work" ? runsProjectCode(doubtful.runs, doubtful.why) : alsoRuns(shell.reading, doubtful.runs);
      const rule = approvals.resolution("ox.computer.terminal", "ask"), own = asking || away || rule.policy === "ask" && rule.scope !== "fallback";
      const free = !own && (reading?.kind === "look" || reading?.kind === "work"), closing = !own && step === "close" && only(key, "w", "ControlOrMeta") && apps.length === 1 ? await closesOwn(call, computer, checked) : undefined, stopping = beside && !own && step === "stop" && controlOf(key) === "c" && !element && !point && apps.length === 1 && !!await ownInFront(call, computer, checked, 1_500), effect = reading && reading.kind !== "look" && reading.kind !== "work" && reading.kind !== "unknown" ? reading : undefined;
      const covers = effect?.scope && mine && !own ? `ox.computer.terminal:${effect.kind}:${effect.scope}` : undefined, committing = !!box || commitsTo && !shell;
      // Decision 0297: sending words in an app, or running something in a terminal, is asked for once: what the person allowed for this request, or from then on, isn't asked again.
      // For a line that can't be judged, what the model says it does counts.
      const words = !!box || quiet || !(shell && reading?.kind === "unknown" ? commitsTo : committing) || onlySends(commits || judged?.label || "", judged?.label ?? "", subject?.label ?? "");
      // Not a command of more weight or one the Host can't see, nor the answer to what another program asks on the terminal's last lines: those are asked each time.
      // What the last look showed there is on the line too, unless the Host knows the whole line.
      const commands = trusted && step === "run" ? ["", ...line.known ? [] : screens.map(rows => afterPrompt(rows.at(-1)!))].map(start => `${start} ${line.text}${typed}`.trim()) : [];
      const unsure = answering || commands.length > 0 && (!!line.unseen || otherControls.test(typed) || onlyAnswers(`${line.text}${typed}`) || commands.some(fromBang) || commands.some(fromHistory) && (!screens.length || screens.some(rows => atPrompt(rows.at(-1)!) || afterPrompt(rows.at(-1)!))) || !!asks);
      // Return after a key that was just approved as the answer is the same answer, as long as that question still stands there: a menu that acts on the key alone may show its next one.
      const sameAnswer = trusted && action === "press" && key === "Enter" && answered?.task === task && answered.pid === checked.pid && line.text.trim() === answered.text && answered.until > Date.now()
        && questionOf((await shownNow(call, computer, checked) ?? "").trimEnd().split("\n").slice(-20)).includes(answered.question);
      // What stands in such a box beside the assistant's own words goes only when the person says so, also where commands in a terminal are always allowed. What they have set for messages there holds for all else it says there, such as a bare yes, but
      // not for the program's own commands.
      const toProgram = agent?.program && { action: `ox.computer.send:${checked.bundleID}#${agent.program}`, app: programName(agent.program), place: checked.name }, setThere = agent && (agent.program ? [agent.program] : agentPrograms).map(program => approvals.resolution(`ox.computer.send:${checked.bundleID}#${program}`, "ask")).find((found, index, all) => all.length === 1 || found.scope === "action" && found.policy !== "allow");
      const doubted = !!agent && !box && (!agent.own || setThere?.scope === "action" && setThere.policy !== "allow" && !/^\s*[/!&$]/.test(agent.text ?? ""));
      if (doubted && toProgram && setThere!.policy === "block") return refuseMessage(call, toProgram.action, messageWords(toProgram).title, where);
      const careful = box ? false : doubted ? true : shell ? !!effect || reading?.kind === "unknown" && (!words || weighty(shell.text) || fromHistory(shell.text) || fromBang(shell.text) || onlyAnswers(shell.text)) : unsure || commands.some(weighty) || trusted && (step === "paste" || step === "key");
      const messages = box ? `ox.computer.send:${checked.bundleID}#${box.program}` : trusted && !found && committing && words && apps.length === 1 && where.bundleID && !browsers.test(where.bundleID) ? `ox.computer.send:${where.bundleID}` : undefined;
      if (messages && messageGrantsEnabled() && approvals.policy(messages, "ask") === "block") return refuseMessage(call, messages, messageWords(box ? { action: messages, app: programName(box.program), place: checked.name } : { action: messages, app: where.name }).title, where);
      // What the person's answer to a card goes on with is still their request.
      const theirs = mine || !!messages && messageGrantsEnabled() && approvals.answersCard(call.conversationId);
      const offered = trusted && !asking && !careful && apps.length === 1 && words && !follow && theirs && !away && !(messages && messageGrantsEnabled() && isMail(messages));
      // A longer answer is for what the assistant wrote itself. What the person has written there goes only when they say so.
      const written = offered && messages && !box && messageGrantsEnabled() ? await judgeWords(call, computer, task, checked, action, key, element ? { element: element.id } : point) : undefined, unsaid = written === "other" || doubted && agent.more ? holdsMore : written === "unreadable" ? cannotRead : undefined;
      const grant = !offered || messages && !box && messageGrantsEnabled() && typeof written !== "object" ? undefined : messages ?? (found?.kind === "terminal" ? "ox.computer.terminal" : undefined);
      let expects: Expects | undefined = box?.expects ?? (typeof written === "object" ? written : undefined);
      const known = computer.personEpoch;
      const allows = () => covers && approvals.taskAllows(call, covers) ? "task" as const : !grant ? undefined : approvals.taskAllows(call, grant) ? "task" as const : approvals.policy(grant, "ask") === "allow" ? "action" as const
        // Whoever always lets commands run there means messages as well, unless they have said something about those.
        : box && approvals.resolution(grant, "ask").scope === "fallback" && approvals.policy("ox.computer.terminal", "ask") === "allow" ? "action" as const : undefined;
      const granted = allows();
      const to: To | undefined = !messageGrantsEnabled() ? undefined : box ? { action: grant ?? "", app: programName(box.program), place: checked.name } : offered && messages ? { action: grant ?? "", app: where.name } : undefined;
      /** Decision 0303: right before a message goes without a card, something isn't as it was when that was decided. */
      const notSent = async () => {
        forget(call.conversationId);
        await recordApproval(call, "ox.computer.act", "cancelled", "once", undefined, undefined, to && messageWords(to).title);
        return new OxError("conflict", `What stands in the message box of ${to?.app ?? checked.name}, or who is using ${host}, changed just before it was sent. Nothing was sent.`,
          "Look at it again. If the box holds only what you have typed, send it. If it holds words of the person's, leave them there and say so.");
      };
      /** Undefined where it can't be told, and then it is asked again. */
      const yesFor = async (lines: readonly string[], seen: Awaited<ReturnType<typeof typedIn>>): Promise<Yes | undefined> => {
        const asked = { app: checked.bundleID, step: committing && words ? "" : lines.join("\n"), at: Date.now() };
        if (box) return { ...asked, place: box.program, typed: bare(box.text), shown: "" };
        // Words that no box shows can't be compared.
        if (!isTerminal(checked)) return seen && (asked.step || seen.words) ? { ...asked, place: seen.title, typed: seen.typed, shown: seen.shown } : undefined;
        const line = shellLine(await shownNow(call, computer, checked) ?? ""), at = line?.text.trim() ? await shellAt(checked.pid, line.prompt) : undefined;
        return at && { ...asked, place: at.folder, typed: line!.text.trim(), shown: "" };
      };
      /** Whether it is still for the same thing. Words alone don't say where they are going; for all else the window or the folder has to be as it was. */
      const lasts = async (given: Yes) => given.step !== "" || !await mayBeAnother(computer, given);
      const holdsFor = async (given: Yes, now: Yes) => given.app === now.app && given.place === now.place && given.typed === now.typed && given.step === now.step && given.shown === now.shown && await lasts(given);
      let usedYes: Yes | undefined;
      const decide = async (kind: Category | undefined, trash: boolean) => {
        const commit = committing && !trash, step = stepLine(action, judged, key, typed, trash);
        // Decision 0093: with the gate, the card says what the step does in plain words (a command: what the Host knows is on its line).
        const [first, last] = answering && !terminalStep(action, key, typed, judged, program) && !commit ? [step, "It answers what's running here."]
          : trusted && kind && !commit ? trustLines(kind, action, key, typed, judged, where, line, trash, program)
          : [kind ? (trusted ? trustReasons : reasons)[kind] : undefined, commit ? commits || (unknown ? unknownPlace : step) : step];
        const told = (said: string) => plainly(visible(said)), said = box?.text.replace(/\s*[\r\n]+\s*/g, " ") ?? (quiet && typeof written === "object" ? written.drafts[0] : undefined), quoted = said && visible(plainly(said)), judgement = !shell || !reading ? undefined : reading.kind === "look" ? onlyLooked : reading.kind === "work" ? everyday : reading;
        const plain: Plain | undefined = judgement && { words: { does: told(judgement.does), then: judgement.then, zh: { does: told(judgement.zh.does), then: judgement.zh.then } }, command: visible(plainly(shell!.text)), ...covers ? { covers } : {} };
        const asksFirst = asking && !trash ? ["This app asks before each step"] : [];
        const lines = quoted !== undefined ? [`“${quoted.length > 400 ? `${quoted.slice(0, 380).trimEnd()}…` : quoted}”`] : plain ? [...asksFirst, plain.words.does, plain.words.then] : [...first ? [first] : [], ...asksFirst, last, ...unsaid ? [unsaid] : []].map(text => trusted ? plainly(text) : text);
        // The person may use the Mac while the card waits, so what was typed there has to be what it was when they were asked.
        // What only stops something doesn't depend on that.
        const read = () => typedIn(call, computer, checked, !words, answering || onlyAnswers(`${line.text}${typed}`));
        // For the box of an agent's program that is compared as a whole, below.
        const person = computer.personEpoch, before = trash || stops || box ? undefined : await read(), yes = computerOrderEnabled() && besideThem(call.conversationId) && !trash ? await yesFor(lines, before) : undefined, given = letGoOn.get(call.conversationId);
        letGoOn.delete(call.conversationId);
        if (yes && given && await holdsFor(given, yes)) {
          usedYes = given;
          await recordApproval(call, commit ? "ox.computer.act" : `ox.computer.${kind ?? "app"}`, "allowedByPolicy", "once", undefined, undefined, to && messageWords(to).title);
          return undefined;
        }
        let decision: Awaited<ReturnType<typeof confirm>> | undefined, gone = false;
        try { decision = await confirm(call, task, where, lines, commit ? "ox.computer.act" : kind ? `ox.computer.${kind}` : "ox.computer.app", commit ? undefined : kind ?? "app", commit, trash || effect ? undefined : grant, plain, trash ? undefined : to, quoted && quoted.length > 160 ? said : undefined); }
        // After a No, or where the person does it themselves, the background needs no other word of that.
        finally { if (decision !== "approved") { letGo({ pid: checked.pid }); gone = follows.tellsOfWords(call.conversationId) === "out"; } }
        if (decision === "handover") return handOver(call, computer, task, where, "commit", commits || step, gone ? going : undefined);
        if (decision !== "approved") return decision;
        await cleared(call);
        if (task.stopped.reason === "agent") {
          forget(call.conversationId);
          const left = follows.tellsOfWords(call.conversationId), keeps = !!yes && await lasts(yes);
          if (keeps) letGoOn.set(call.conversationId, yes);
          throw new OxError("conflict", `Approved. But ${host} was needed for something else while the card waited, so it isn't done yet.${left === "out" ? ` The text was taken out of ${checked.name} again.` : left ? ` The text may still stand in ${checked.name}.` : ""}`,
            `Do it once more: open ${checked.name}, look whether the same thing is in front, ${left === "unsure" ? "type the text only if it doesn't stand there any more," : left ? "type exactly the same text" : "bring it back to where it was"} and do the same step.${keeps ? " It isn't asked again." : ""}`);
        }
        usedYes = yes;
        const reopened = await reopen(call, computer);
        ready(computer, "accessibility", call);
        // Whoever answers at the Mac itself has used it as well, so that alone doesn't count here.
        const still = box && await asItWas(call, computer, checked, box);
        if (still) expects = still.expects;
        if (box && !still) {
          forget(call.conversationId);
          throw new OxError("conflict", `What stands in the box of ${programName(box.program)} changed while the card waited. Nothing was sent.`, "Look at it again. If the words are still right, clear the box, type them again and send them; it asks once more. Otherwise say what is left.");
        }
        const used = computer.personEpoch !== person, now = before && (used || reopened) ? await read() : before, asked = lines.join("\n");
        // Where nobody was there since, the title and what else the window shows have changed by themselves (decision 0306); the latter may go on so when it is asked a second time.
        const again = asksAgain.get(task) === asked, other = before && (now?.typed !== before.typed || used && (now.title !== before.title || now.shown !== before.shown && !again));
        const unread = !box && !trash && !stops && !again && (before ? before.unread && (used || reopened) : reopened);
        if (other || unread) {
          asksAgain.set(task, asked);
          forget(call.conversationId);
          throw new OxError("conflict", `${used ? `Someone used ${checked.name} while the card waited, and what it shows has changed` : `What is typed in ${checked.name} ${unread ? "can't be read, so nobody can say whether it is as it was" : "isn't what it was when the card was shown"}`}. Nothing was sent.`, "Look at it again. If it is still right, do the step again; it asks once more. Otherwise say what is left.");
        }
        return undefined;
      };
      const perform = (trash: boolean) => {
        checkDesktop();
        checkTerminal();
        if (desktop) desktop.view = undefined;
        if (terminal?.scope) terminal.uncertainInput = true;
        return send(call, computer, task, "act", { action, ...expects ? { expects } : {},
          // In its own window the keyboard is where it belongs, and the look at it has given everything there another number.
          ...(follow && free ? {} : element ? { element: element.id } : point ?? {}),
          ...visibleTerminalEnabled() ? { visibleTerminal: true } : {},
          ...terminal?.expected && !terminal.sent ? { terminalInput: true, terminalStart: follow?.typed === undefined } : {},
          ...terminal?.scope ? { terminalTarget: terminal.view?.binding, ...action === "press" ? { terminalLine: follow?.typed } : {} } : {},
          ...(action === "drag" ? { toX: call.args.toX, toY: call.args.toY } : {}), ...(action === "type" ? { text: call.args.text } : {}), ...(action === "press" ? { key } : {}),
          ...(action === "scroll" ? { deltaX: call.args.deltaX ?? 0, deltaY: call.args.deltaY ?? 0 } : {}), pid: checked.pid, ...cardAnswered ? { activate: true } : {}, ...trash ? { trash: true } : {},
          ...planned ? { checkedPlan: 1, stepID: planned.stepID, windowID: planned.windowID, controlID: planned.controlID,
            ...computerEventsEnabled() && computer.planEvents ? { waitForChange: true } : {} } : {} });
      };
      const trash = action === "drag" && found?.kind === (trusted ? "trash" : "delete");
      // Decision 0093: with the gate, each critical kind is a permission: Allow runs (recorded as allowed), Block refuses, Ask shows the card.
      const saved = trusted && found?.kind ? approvals.policy(`ox.computer.${found.kind}`, permissionOf(found.kind).fallback) : undefined;
      // What the person allowed is for what they ask for at home, not for what the agent follows up on by itself, nor, in a terminal, for a request from outside.
      const permission = saved === "allow" && (careful || follow?.own || found?.kind === "terminal" && context.relayOrigin?.(call.conversationId)) ? "ask" : saved;
      if (permission === "block") return refuse(call, found!.kind!, where);
      const opens = tidyStepsEnabled() && trusted && isTerminal(checked) && action === "press" && (only(key, "n", "ControlOrMeta") || only(key, "t", "ControlOrMeta"));
      if (opens && beside && follow!.own && (own || rule.policy === "block" || !tellsApart(checked)))
        throw new OxError("permission_denied", `A window that you open in ${checked.name} couldn't be closed again without the user's approval, so none was opened.`, "Go on without one. If something can't be looked up then, say so.");
      // What someone had begun to write there would go with it.
      if (follow && free && permission !== "allow" && !await ownInFront(call, computer, checked))
        throw notItsOwn("the line wasn't run", shell!.text.replace(/\s/g, "") === line.text.replace(/\s/g, "") ? "Take it off the line with Control+u. " : "");
      if (follow?.own && typedThere?.reading.kind === "secret" && ["files", "search"].includes(typedThere.reading.scope ?? ""))
        throw new OxError("permission_denied", "Which files that line reads is only known as it runs, and keys or passwords may be among them. That needs the user's approval, and a follow-up of yours shows no card, so it wasn't run.",
          "Clear the line with Control+u. Find the file with one command, and read it with the next, by its path or in a folder that you name: neither needs approval.");
      if (beside && follow!.own && step === "run" && !free) {
        throw new OxError("permission_denied", "That line needs the user's approval, and a follow-up of yours shows no card, so it wasn't run.",
          `${await ownInFront(call, computer, checked) ? "Take it off the line with Control+u and close your window with ControlOrMeta+w." : "Leave that line as it is."} Then say in one sentence what is ready and what is left, so that they can ask for it.`);
      }
      const fits = async () => { const held = shell && await context.health?.()?.hold(call.conversationId, approvals.requestOf(call), shell.text); if (held) throw new OxError(held.code, held.message, `${held.recovery} The line is still typed there: clear it with Control+u.`); };
      await fits();
      if (planned && (committing || found)) throw new OxError("permission_denied", "Use the ordinary approval path for this action.");
      // Decision 0073: the key the person asked a follow-through to press, in that app, right after exactly the text they asked for or saw as it was set up, runs without the
      // "Run a command" card; once (a final step has an asked-for step only with the gate on). Any other commit step, or an app with its own Ask rule, still asks.
      if (terminal?.scope) {
        if (!follow || !follows.spent || committing || (action === "type" ? !!found : found?.kind !== "terminal"))
          throw new OxError("permission_denied", "This step requires a separate decision.");
        if (action === "type") await follows.spent(follow.schedule, follow.token);
        await approvals.current();
      }
      // Decision 0308: words that couldn't be taken out for this one's sake would go with its own, as long as that work goes on. What stands there once it is over has been told, or is what it was to do.
      const left = action === "type" && !isTerminal(checked) ? leftThere.get(checked.pid) : undefined;
      if (left && left.chat !== call.conversationId) {
        leftThere.delete(checked.pid);
        if (follows.get(left.chat) && (element ? element.value?.trim() !== "" : point || (await keyboardIn(call, computer, checked))?.letters !== 0))
          throw new OxError("conflict", `Text from your work in the background may still stand in ${checked.name}: “${left.words}”. Nothing was typed.`, "Look first. If exactly that stands in the box you want to use, take it out, then type yours. Leave anything else there.");
      }
      const dictated = follow?.asked && action === "press" && key === follow.asked.key ? isTerminal(checked) ? !!agent?.text && bare(agent.text) === bare(follow.asked.text) : follows.askedFor(call.conversationId, checked, key) : false;
      const going = !computerOrderEnabled() || !committing && !dictated ? undefined : !isTerminal(checked) ? ownWords.words(call.conversationId, checked.pid) : agent?.program && agent.own ? agent.text : undefined;
      if (going) await notTwice(call, computer, checked, going, isTerminal(checked) ? agent?.program : undefined);
      const asked = action === "press" && found?.kind === "terminal" && apps.length === 1 && !committing && !asking &&
        (!!terminal?.scope || !unsure && !commands.some(risky) && await follows.askedStep(call.conversationId, checked, key));
      if (asked && follow?.asked && action === "press") {
        // A draft in a program's own box can't be told from its hint before the line is there.
        if (!terminal?.scope && joinsDraft(await shownNow(call, computer, checked) ?? "", follow.asked.text))
          throw new OxError("conflict", "There was already text on that line, so Return wasn't pressed. The new text is typed after it.", "Say so, and leave it to the user.");
        follow.onItsWay = "sending";
      }
      const again = !!box && !box.typing && oneYes === task;
      if (isTerminal(checked)) oneYes = undefined;
      if (free) await recordApproval(call, "ox.computer.terminal", "allowedByPolicy", rule.scope, undefined, undefined, reading!.kind === "look" ? "Run a command that only looks" : undefined);
      else if ((committing || found && permission !== "allow" || asking) && !asked && !granted && !again && !sameAnswer && !closing && !stopping) {
        const answer = await decide(found?.kind, trash);
        if (answer) return answer;
        if (box?.typing) oneYes = task;
      } else if (granted || again) {
        await recordApproval(call, committing ? "ox.computer.act" : `ox.computer.${found!.kind}`, "allowedByPolicy", granted ?? "task", undefined, undefined, to && messageWords(to).title);
        // Writing that took a moment, in which it may have been taken back or someone may have come to the Mac.
        if (expects && (!again && !allows() || computer.personEpoch !== known)) throw await notSent();
      }
      else if (permission === "allow") await recordApproval(call, `ox.computer.${found!.kind}`, "allowedByPolicy", scopeOf(found!.kind!));
      if (planned) await planned.prepare();
      if (follow?.asked && action === "type") {
        // What the person left on that line would be sent along with it.
        if (screens.some(rows => afterShell(rows.at(-1)!)?.trim())) throw new OxError("conflict", "There is already text on that line, so nothing was typed.", "Say so, and leave it to the user.");
        follow.onItsWay = "typing";
      }
      // Decision 0308: the message they asked for word by word goes without a card, so beside the chats it isn't added to words that stand in its box already, unless they are its own.
      if (computerOrderEnabled() && besideThem(call.conversationId) && action === "type" && typed.trim() === follow?.asked?.text.trim() && !isTerminal(checked) && !point) {
        const holds = element ? { item: element, letters: undefined } : await keyboardIn(call, computer, checked), field = holds && textFields.has(holds.item.role) ? { ...holds.item, ...holds.letters === undefined ? {} : { letters: holds.letters } } : undefined;
        if (field && (field.value ?? "").trim() && typeof ownWords.judge(checked.pid, { chat: call.conversationId, turn: task, epoch: computer.personEpoch }, [field], true) !== "object")
          throw new OxError("conflict", `There are words in that box of ${checked.name} already, so nothing was typed.`, "They may be the user's. Leave them there, end now, and say so.");
      }
      // Waiting for the person's answer can take long.
      if (cardAnswered) await fits();
      // Decision 0310: a look, a window of its own, and its own words taken off the line again leave nothing half done there.
      const undone = !follow?.did && beside && isTerminal(checked) && action === "press" && (free || controlOf(key) === "u" && line.known), partly = follow?.phase === "final" && !follow.asked && action !== "scroll" && (!!follow.did || !undone && !opens && !closing && !stopping), there = shell?.tty ? await shells.groups(shell.tty).catch(() => undefined) : undefined, began = Date.now();
      if (partly) follow.onItsWay = action === "type" ? "typing" : key === "Enter" ? "sending" : "acting";
      // Of long words the box may show only the end. Then it has to have been empty before them.
      const inTerminal = messageGrantsEnabled() && checked.bundleID === "com.apple.Terminal", moment = { chat: call.conversationId, turn: task, epoch: computer.personEpoch };
      const empty = inTerminal && action === "type" && !element && !point && boxIn((await frontTerminal(call, computer, checked))?.foot ?? "")?.text.trim() === "";
      const goingTo = placeOf();
      // Held back before its key went out, nothing of it has happened, and it goes on later with what allowed it.
      if (await cleared(call) || task.stopped.aborted) {
        if (usedYes) letGoOn.set(call.conversationId, usedYes);
        await follows.heldBack(call.conversationId, asked);
        return halted(call, task, false);
      }
      // What is only written in the box that is open leads to no other conversation. A message may begin a new one, and a click in a terminal choose another. Noted before it goes, as its answer may never come.
      const atBox = !element && !point || !isTerminal(checked) && textFields.has(subject?.role ?? ""), writes = ["click", "type"].includes(action) || edits.test(key) && (isTerminal(checked) || textFields.has(judged?.role ?? ""));
      if (action !== "scroll" && !(atBox && writes)) moved.set(checked.bundleID, Date.now());
      // Its prompt may have come only now, and once something stands on its line, or another one is in front, nobody can tell it any more.
      const unnamed = (opens || action === "type" && !element && !point) && isTerminal(checked) ? ownWindows.findLast(own => own.pid === checked.pid && own.chat === call.conversationId && !own.id) : undefined;
      if (unnamed) await recognise(call, computer, checked, unnamed, 600);
      const before = opens ? await windowSoon(call, computer, checked, 600) : undefined;
      let result = await perform(trash), trashed = trash || found?.kind === "trash";
      if (result !== "stopped" && result.ok && isTerminal(checked)) {
        if (closing) ownWindows = ownWindows.filter(item => item !== closing);
        const inLine = action === "scroll" || action === "type" && !element && !point || action === "press" && (character(key) || ["Enter", "Backspace"].includes(key) || ["c", "u"].includes(controlOf(key) ?? ""));
        if (!inLine) forgetUnnamed(checked);
        if (opens) await noteOwn(call, computer, checked, before);
      }
      if (follow && result !== "stopped") follow.onItsWay = undefined;
      if (partly && result !== "stopped" && result.ok) {
        follow.onLine = action === "type" && isTerminal(checked) && (!follow.acted || follow.onLine === true);
        follow.acted = action === "type" && follow.acted !== "partway" ? "typed" : "partway";
      }
      if (follow && opens) follow.onLine = false;
      if (undone && follow.onLine && result !== "stopped" && result.ok) follow.acted = follow.onLine = undefined;
      answered = answering && asks && result !== "stopped" && result.ok
        ? { task, pid: checked.pid, text: nextLine(unknownLine, action, key, typed).text.trim(), question: questionOf(asks), until: Date.now() + 60_000 } : undefined;
      if (planned && (result === "stopped" || !result.ok || !isObject(result.data) || result.data.windowID !== planned.windowID))
        throw new OxError("invalid_state", "The Mac did not confirm the same window. Do not repeat the input.");
      if (result !== "stopped" && !result.ok && result.error === "trash" && !trash) {
        log(call, "act", checked, ` action=${action} error=trash`);
        // Decision 0093: with the gate, moving to the Trash is its own permission (Allow by default).
        const toTrash = trusted && !follow?.own ? approvals.policy("ox.computer.trash", permissionOf("trash").fallback) : "ask";
        if (toTrash === "block") return refuse(call, "trash", checked);
        if (toTrash === "allow") await recordApproval(call, "ox.computer.trash", "allowedByPolicy", scopeOf("trash"));
        else {
          const answer = await decide(trusted ? "trash" : "delete", true);
          if (answer) return answer;
        }
        result = await perform(true);
        trashed = true;
      }
      if (result === "stopped") return halted(call, task);
      if (!result.ok) {
        if (terminal?.scope) throw new OxError("invalid_state", "The Terminal step could not be verified. Do not retry.");
        // Decision 0071: an own_app refusal says what of OpenOx's covers the point; with nothing said, OpenOx itself is the app in front.
        const covering = result.error === "own_app" && (result.message === "notice" || result.message === "window") ? result.message : undefined;
        log(call, "act", checked, ` action=${action} error=${result.error}${covering ? ` covering=${covering}` : ""}`);
        if (result.error === "draft_changed") throw await notSent();
        if (result.error === "secure_field") return handOver(call, computer, task, checked, "secure", subject?.label);
        if (result.error === "front_changed") {
          forget(call.conversationId);
          throw new OxError("invalid_state", `${checked.name} is no longer in front on ${host}${result.message ? ` (${result.message} is)` : ""}, so nothing was sent.`,
            "Call ox.computer.observe before anything else. If the app doesn't come back to the front, stop and tell the user.");
        }
        if (result.error === "other_app") throw new OxError("invalid_state", `That point is in ${result.message || "another app"}'s window, not ${checked.name}'s, so nothing was sent.`,
          "Bring that app forward with ox.computer.open_app first (its rules apply), or choose a point in the app in front.");
        if (result.error === "drop_other_app") throw new OxError("invalid_state", `The drag would end in ${result.message || "another app"}'s window, not ${checked.name}'s, so nothing was sent.`,
          "End the drag inside the app in front, or bring that app forward with ox.computer.open_app first (its rules apply).");
        if (result.error === "own_app") {
          forget(call.conversationId);
          // open_app can't move OpenOx's notice, but brings the app back over OpenOx's window.
          if (covering === "notice") throw new OxError("permission_denied", `OpenOx's notice covers that point on ${host}, so nothing was sent.`,
            "Observe, then choose a point the app shows (not under the notice), or type into the focused control with no target. Don't repeat the same target.");
          if (covering === "window") throw new OxError("permission_denied", `OpenOx's own window is over that point on ${host}, so nothing was sent.`,
            `Bring ${checked.name} forward with ox.computer.open_app, observe, then act again.`);
          throw new OxError("permission_denied", `The assistant can't use OpenOx itself on ${host}, so nothing was sent.`, "Use ox.computer.open_app to bring back the app you were using.");
        }
        throw failure(call, result.error, "act", result.message);
      }
      const data = isObject(result.data) ? result.data : {}, next = appOf(data.app);
      if (terminal?.scope) {
        if (!terminal.scope.active() || !sameApp(next, checked) || data.terminalTarget !== terminal.view?.binding ||
            action === "type" && data.changed !== true) throw new OxError("invalid_state", "The Terminal input was not confirmed. Do not repeat it.");
        terminal.uncertainInput = false;
      }
      if (desktop) {
        if (!sameApp(next, checked) || data.changed === false) {
          desktop.changed = true;
          throw new OxError("invalid_state", "The app did not confirm this step. Do not repeat the input.");
        }
        desktop.input = "accepted";
      }
      if (terminal?.expected && !terminal.sent && action === "type" && (data.changed === false || !sameApp(next, checked))) {
        terminal.uncertainInput = true;
        throw new OxError("invalid_state", "Terminal did not confirm the text changed. Do not type it again or submit it.");
      }
      if (shell && reading?.kind !== "look") void watchLine(call, computer, there ? shell : { ...shell, tty: "" }, began, there ?? new Set()).catch(error => context.logs.warning("computer", `watch failed: ${error instanceof Error ? error.message : String(error)}`));
      if (shell && mine) {
        // What it put into files may be run next; a file it made itself isn't someone's to be written over.
        if (shell.reading.puts || effect?.scope?.startsWith("=")) approvals.putFiles(call);
        for (const path of shell.reading.kind === "work" ? shell.reading.makes ?? [] : []) approvals.allowForTask(call, `ox.computer.terminal:delete:=${path}`);
      }
      if (shell) {
        brought.add(shell.reading.brings ?? []);
        // The person has said that this may run.
        if (doubtful || shell.reading.own) for (const { at } of projects) if (at) brought.settle(at);
      }
      if (inTerminal) noteBox(checked, moment, action, typed, !!(element || point), empty);
      else if (computerOrderEnabled() && isTerminal(checked)) onLines.set(checked.pid, action === "type" && !element && !point ? { ...moment, pid: checked.pid, at: Date.now(), pieces: [...onLines.get(checked.pid)?.chat === call.conversationId ? onLines.get(checked.pid)!.pieces : [], typed], fresh: false } : undefined);
      if (box) commandLines.delete(checked.pid);
      if (trusted) {
        if (isTerminal(checked) && !box) remember(computer, checked, action, key, typed, action === "type" && !!(element || point));
        // The one in front now is read like any other it comes to.
        if (closing) commandLines.delete(checked.pid);
        if (trashed && checked.bundleID === "com.apple.finder") binned = true;
        const now = isObject(data.focused) && data.focused.pid === next?.pid && next ? focusedOf(data.focused, next) : null;
        if (!isTerminal(checked)) ownWords.note(checked.pid, { ...moment, epoch: computer.personEpoch }, { action, key, text: typed, sent: committing }, now && next?.pid === checked.pid && textFields.has(now.role) ? now : undefined);
        real = now && next ? { pid: next.pid, epoch: computer.personEpoch, task, at: Date.now(), element: { id: "", x: 0, y: 0, width: 0, height: 0, role: now.role,
          label: now.label, ...now.secure ? { secure: true as const } : {} } } : undefined;
      }
      if (!sameApp(next, checked)) { latest = undefined; focused = undefined; }
      else if (element || point) focused = subject;
      else if (action === "press" && !character(key)) focused = undefined;
      front = { app: next, window: windowOf(data.window) };
      cardAnswered = false;
      log(call, "act", checked, ` action=${action}${action === "type" ? ` chars=${typed.length}` : ""}${action === "press" ? ` key=${character(key) ? "character" : key}` : ""}${committing ? " committed" : ""}${asked ? " asked" : ""}${reading ? ` line=${reading.kind}` : ""}`);
      follows.acted(call.conversationId);
      if (terminal?.expected && follow?.asked && action === "press" && key === follow.asked.key && follow.typed?.trim() === follow.asked.text.trim() &&
        checked.bundleID === "com.apple.Terminal" && sameApp(checked, next)) terminal.sent = true;
      // Typing at a point clicks there first, so only typing into the focus or a named element counts as typing for the step asked for (decision 0073).
      if (action === "type" && !point) follows.typed(call.conversationId, checked, typed, element?.id); else follows.otherAction(call.conversationId, checked);
      if (going) follows.wentAlready(call.conversationId, false);
      if (going && next && sameApp(next, checked)) { went.push({ app: checked.bundleID, place: isTerminal(checked) ? agent!.program! : goingTo, words: bare(going), at: Date.now(), beside: besideThem(call.conversationId) }); if (went.length > 50) went.shift(); }
      // What they asked for has gone out, in a program at the prompt or in a message box.
      if (follow && (asked || follows.askedFor(call.conversationId, checked, action === "press" ? key : ""))) follow.sent = true;
      computer.recordAgent(call.conversationId, checked, action);
      computer.usedOpen(checked, goingTo);
      if (!fastComputerUseEnabled()) return front;
      // Decision 0071: what the step did (the focused control; for typing and keys, whether its value changed), and a look in the same call when asked.
      // Only a control of the app in front, and only when the assistant may use that app.
      const shown = isObject(data.focused) && data.focused.pid === next?.pid && ["allow", "ask"].includes(verdict(computer, next));
      const after = { ...front, ...data.focused !== undefined ? { focused: shown ? focusedOf(data.focused, next) : null } : {},
        ...shown && ["type", "press"].includes(action) && typeof data.changed === "boolean" ? { changed: data.changed } : {} };
      if (call.args.observe !== true) return after;
      // The step is done: a look that fails doesn't make it look undone (the agent mustn't repeat it).
      const seen = await look(call, computer, task, call.args.screenshot !== false, true)
        .catch((error: unknown) => ({ lookFailed: lookFailure(error) }));
      if (seen === "stopped") return halted(call, task);
      return { ...after, ...seen };
    },
  };

  if (computerFastFieldsEnabled()) handlers["ox.computer.fill"] = async call => {
    const id = call.conversationId, run = eligible(id), computer = context.computer?.();
    const review = (reason: string) => ({ state: "review", completed: 0, reason });
    if (!run || !computer || !computerFastFieldsEnabled() || attempted.has(run) || call.page ||
      !approvals.byPerson(call) || approvals.requestOf(call) !== run.request) return review("No current direct request. No input sent.");
    const { bundleID, windowTitle, field, text, select } = call.args;
    if (typeof windowTitle !== "string" || !windowTitle.trim() || typeof field !== "string" || !field.trim() ||
      controlCharacter.test(windowTitle) || controlCharacter.test(field) || typeof select === "string" && controlCharacter.test(select))
      return review("Use the exact window and field names. No input sent.");
    const bounded = { ...call, signal: AbortSignal.any([call.signal, AbortSignal.timeout(5_000)]) };
    const bridge = computer.planEpoch, person = computer.personEpoch;
    const current = () => !bounded.signal.aborted && computerFastFieldsEnabled() && eligible(id) === run &&
      computer.planEpoch === bridge && computer.personEpoch === person && approvals.requestOf(call) === run.request;
    const changed = () => review("The request or computer changed. No input sent.");
    try {
      const route = await run.route();
      if (!await context.ownerActive?.(run.owner) || !current()) return changed();
      const begun = await begin(bounded, "screen", "observe");
      if (begun.result || begun.computer !== computer || !current()) return changed();
      const seen = await look(bounded, computer, begun.task, false);
      if (seen === "stopped" || !current() || !latest?.evidence || latest.id !== seen.observation || latest.evidence.route !== route) return changed();
      if (latest.app?.bundleID !== bundleID || latest.window?.title !== windowTitle || verdict(computer, latest.app) !== "allow")
        return review("The expected window is not available for a checked edit. No input sent.");
      const editor = uniqueControl(latest.evidence.controls, field);
      if (!editor) return review("No unique matching field. No input sent.");
      const steps = [{ focus: editor.id }, { type: text }, ...select !== undefined ? [{ select }] : []];
      return await handlers["ox.computer.plan"]!({ ...bounded, args: { version: 1, observation: seen.observation, steps } });
    } finally {
      attempted.add(run);
      forget(id);
    }
  };

  if (computerPlansEnabled()) handlers["ox.computer.plan"] = async call => {
    const id = call.conversationId, run = eligible(id), computer = context.computer?.(), task = computer?.agentTask;
    const named = call.name === "ox.computer.fill";
    const first = latest, basis = first?.evidence;
    const allowProgress = named && computerFieldProgressEnabled();
    let completed = 0, pending = false;
    const review = (reason: string) => ({ state: "review", completed, reason });
    if (!run || !computer || !task || !first || !basis || first.conversation !== id || task !== owner || task.conversation !== id ||
      !first.app || !first.window || basis.run !== run || call.args.observation !== first.id || attempted.has(run) || call.page ||
      !approvals.byPerson(call) || approvals.requestOf(call) !== run.request) return review("No current direct observation for this request. No input sent.");
    const steps = call.args.steps;
    if (!Array.isArray(steps) || !isObject(steps[0]) || typeof steps[0].focus !== "string" || !isObject(steps[1]) || typeof steps[1].type !== "string" ||
        steps.length === 3 && (!isObject(steps[2]) || typeof steps[2].select !== "string")) return review("Expected focus, type, then optionally select.");
    const text = steps[1].type, row = steps.length === 3 ? steps[2].select : undefined;
    const field = basis.controls.find(item => item.id === steps[0].focus);
    const safe = (item: PlanControl) => !!item.controlID && (!named || item.visible) && item.enabled !== false && !secret(item) && !commitLabel.test(item.label)
      && !deleteLabel.test(item.label) && item.width > 0 && item.height > 0;
    if (!field || !safe(field) || !field.label || !["AXTextField", "AXTextArea"].includes(field.role) || field.value !== "" ||
      !text.trim() || controlCharacter.test(text) || row !== undefined && (!row.trim() || commitLabel.test(row) || deleteLabel.test(row)))
      return review("Use a verified empty text field and an ordinary selection only.");
    attempted.add(run);
    const planID = crypto.randomUUID(), end = performance.now() + 5_000;
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(5_000)]);
    const bound = { ...call, signal };
    const current = () => (!named || computerFastFieldsEnabled()) && (!allowProgress || computerFieldProgressEnabled()) &&
      !signal.aborted && !task.stopped.aborted && task.state.kind === "working" && !task.handedBack &&
      !task.asking && performance.now() < end && eligible(id) === run && computer.agentTask === task &&
      computer.planEpoch === basis.bridge && computer.personEpoch === basis.person && sameApp(first.app, front.app) &&
      verdict(computer, first.app) === "allow" && approvals.requestOf(call) === run.request;
    const authorized = async () => current() && await context.ownerActive?.(run.owner) && await run.route() === basis.route && current();
    const stillHere = (view: Observation | undefined) => view?.evidence?.run === run && view.evidence.windowID === basis.windowID &&
      view.evidence.bridge === basis.bridge && view.evidence.person === basis.person && view.evidence.route === basis.route &&
      sameApp(view.app, first.app) && view.window?.title === first.window?.title;
    const interrupted = () => ({ state: pending ? "uncertain" : "interrupted", completed,
      reason: pending ? "Input not confirmed. Do not repeat it." : "Control or request changed. Discard the rest of the plan." });
    const unique = (controls: PlanControl[], role: string, label: string) => {
      const match = uniqueControl(controls, label, named && role !== "AXRow" ? undefined : role);
      return match && match.role === role && safe(match) ? match : undefined;
    };
    let target = field;
    const start = named && field.focused ? 1 : 0;
    try {
      for (let index = start; index < steps.length; index++) {
        if (!await authorized() || !stillHere(latest)) return interrupted();
        if (!call.profile.chargeComputerInput(id, index === start)) return review("The request reached its step or time limit.");
        const stepID = `${planID}:${index + 1}`;
        const prepare = async () => {
          if (!current()) throw new OxError("cancelled", "The request changed before dispatch.");
          await createJSON(run.receipt, { state: "pending", planID, stepID, completed });
          if (!await authorized() || !stillHere(latest)) {
            await unlink(run.receipt);
            throw new OxError("cancelled", "The request changed before dispatch.");
          }
          pending = true;
          unresolved.add(run);
        };
        const args = { action: index === 1 ? "type" : "click", target: { element: target.id }, ...index === 1 ? { text } : {} };
        await handlers["ox.computer.act"]!({ ...bound, name: "ox.computer.act", args },
          { computer, task, windowID: basis.windowID, controlID: target.controlID, stepID, prepare });
        if (!pending || !current()) return interrupted();
        const until = Math.min(end, performance.now() + 2_000);
        const read = { ...bound, signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) };
        let prefix = "";
        for (;;) {
          if (!await authorized()) return interrupted();
          const seen = await look(read, computer, task, false, true);
          if (seen === "stopped" || !current() || !stillHere(latest) || !latest?.evidence || performance.now() > until) return interrupted();
          const controls = latest.evidence.controls;
          const editor = unique(controls, field.role, field.label);
          if (!editor || editor.controlID !== field.controlID) return interrupted();
          if (allowProgress && index === 1) {
            if (!editor.focused || editor.value === undefined || !text.startsWith(editor.value) || !editor.value.startsWith(prefix)) return interrupted();
            prefix = editor.value;
          }
          const match = row === undefined ? undefined : unique(controls, "AXRow", row);
          const checked = index === 0 ? editor.focused && editor.value === ""
            : index === 1 ? editor.focused && editor.value === text
            : editor.value === text && match?.controlID === target.controlID && match.selected === true;
          if (checked && pending) {
            await unlink(run.receipt);
            pending = false;
            unresolved.delete(run);
            completed++;
            await call.update({ message: `Verified ${completed}/${steps.length - start}` });
          }
          if (checked && (index !== 1 || row === undefined)) { target = editor; break; }
          if (checked && match && match.selected === false) { target = match; break; }
          if (index === 1 && (!allowProgress || checked) &&
            (editor.value && editor.value !== text || !editor.focused || controls.some(item => item.role === "AXRow" && item.label === row)))
            return pending ? interrupted() : review("No unique unselected row. Nothing was opened.");
          if (index === 0 && editor.value !== "" || index === 2 && (!match || match.controlID !== target.controlID)) return interrupted();
          if (performance.now() >= until) return interrupted();
          await Bun.sleep(Math.min(60, Math.max(1, until - performance.now())));
        }
      }
      return { state: "verified", completed };
    } catch (error) {
      if (pending || signal.aborted || task.stopped.aborted) {
        log(call, "plan", first.app, ` completed=${completed} pending=${pending}`);
        return interrupted();
      }
      if (error instanceof OxError) return review(error.message);
      if (error instanceof Error && "code" in error && error.code === "EEXIST") return review("An earlier input is unconfirmed. Check its effect first.");
      throw error;
    }
  };

  // Decision 0299: only reads, or clears what OpenOx itself made, so it needs neither the screen nor a card.
  if (computerHealthEnabled()) handlers["ox.computer.health"] = async call => {
    const health = context.health?.();
    if (!health) throw new OxError("unavailable", `${host} can't tell how it is doing.`);
    if (follows.get(call.conversationId) && (call.args.clear || call.args.goOn)) throw new OxError("permission_denied", "A follow-up only looks. Nothing was changed.");
    if (call.args.goOn === true && !(approvals.byPerson(call) && health.goOn(call.conversationId, approvals.requestOf(call)))) throw new OxError("permission_denied", "Nothing has had to wait in this chat, or the user hasn't answered since they were told. Nothing was changed.",
      "Tell them in one sentence what waits and why, and ask; their next message is the answer.");
    return health.report(call.args.clear === true ? await call.untimed(() => health.clear({ all: true }, 20_000)) : undefined);
  };

  // Decision 0059: the user asks the assistant to unlock the Mac, or offers the password: a saved password unlocks it; otherwise the unlock card waits.
  // An unlock the user asked for is theirs: OpenOx doesn't lock the Mac again (a quiet check's isn't, and shows no card).
  if (macUnlockEnabled()) handlers["ox.computer.unlock"] = async call => {
    if (approvals.liveSpeech(call)) throw new OxError("permission_denied", "Hands-free speech cannot unlock the Mac.");
    await allowed(call, "observe");
    // A step already unlocks with a saved password when it needs the Mac (and OpenOx locks it again after); work that follows something up doesn't unlock it on request, which would leave it open.
    const run = follows.get(call.conversationId);
    if (run) {
      log(call, "unlock", null, ` refused=${run.phase}`);
      throw new OxError("permission_denied", "A follow-through doesn't unlock the Mac on request. Nothing was done.", "A step that needs the Mac unlocks it by itself, and it's locked again afterwards. Otherwise finish with one line on what you saw.");
    }
    const computer = context.computer?.();
    if (!computer?.agentEnabled) {
      follows.blocked(call.conversationId, computer ? "off" : "bridge");
      throw new OxError("unavailable", `Computer use is off on ${host}. Nothing was sent.`,
        "Tell the user to turn on \"Let OpenOx use this Mac\" in Settings › Host and connections on that Mac.");
    }
    const what = await openedFor(call, true);
    await computer.settled();
    if (!computer.desktop.bridge) throw failure(call, "bridge", "observe");
    // Unlocked already, maybe by OpenOx for a step: the user asked for it, so it stays unlocked.
    if (!computer.desktop.locked) { log(call, "unlock", null, " result=already"); computer.keepUnlocked(what); return { unlocked: true }; }
    const controllers = computer.controllers;
    if (controllers.length) throw new OxError("unavailable", `${controllers[0]} is in control of ${host}, so OpenOx doesn't unlock it now. Nothing was done.`,
      "Tell the user they can unlock it on that device's screen, where it asks for the Mac's password.");
    const open = await unlockFor(call, computer, true);
    try {
      await computer.settled();
      if (!computer.desktop.bridge) throw failure(call, "bridge", "observe");
      if (computer.desktop.locked) throw failure(call, "locked", "observe");
      computer.keepUnlocked(what);
      return { unlocked: true };
    } finally { open?.(); }
  };

  /** Decision 0306: someone touched the Mac in the middle of a step, and it was locked under the agent's hands. That isn't a failure: the step waits for them, as the next one would. */
  const handsOff = (handler: (call: FunctionCall) => Promise<unknown>) => async (call: FunctionCall) => {
    try { return await handler(call); } catch (error) {
      const computer = context.computer?.(), task = computer?.agentTask;
      // Closing that card is an answer, too.
      if (error instanceof OxError && error.code === "cancelled" || !computer || task?.conversation !== call.conversationId || task.state.kind !== "paused" || !task.state.locked || task.stopped.aborted || call.signal.aborted) throw error;
      const result = await pause(call, computer, task);
      if (!result) throw error;
      return result;
    }
  };

  return {
    handlers: Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, oneAtATime(handsOff(handler))])),
    ...computerOrderEnabled() ? { atScreen: (id: number) => context.computer?.()?.atScreen(id) } : {},
    hiddenFunctions: id => {
      if (!context.computer?.()?.agentEnabled) return Object.keys(handlers);
      if (!handlers["ox.computer.plan"]) return [];
      const run = id !== undefined && eligible(id);
      if (!run || attempted.has(run)) return ["ox.computer.plan", "ox.computer.fill"];
      if (!handlers["ox.computer.fill"]) return [];
      if (!computerFastFieldsEnabled() || latest?.evidence?.run === run) return ["ox.computer.fill"];
      return ["ox.computer.plan"];
    },
    transientImages: id => {
      if (!latest || latest.conversation !== id) return [];
      const image = latest.windowImage;
      delete latest.windowImage;
      if (image) return [image];
      return !computerOutlineOnly() && !windowViewRequested() && latest.screenshot ? [{ marker: latest.id, data: latest.screenshot, mimeType: "image/jpeg" }] : [];
    },
    conversationRemoved: async id => { forget(id); letGo({ chat: id }); },
    conversationReplaced: async (from, to) => { context.computer?.()?.chatMoved(from, to); },
    // Stopping is a No to what stands there and wasn't sent yet.
    conversationStopped: async id => { letGo({ chat: id }); },
    requestSettled: async id => {
      follows.clearCandidate(id);
      if (latest?.conversation === id) delete latest.windowImage;
    },
  };
};

import { OxError } from "@openox/agent/linux";
import { replyStart } from "../notifications";
import { hostTimeZone } from "./schedules-recurrence";
import { isObject } from "./services/support";

/** Decision 0300: where a look looks: one place in an app (`named`: words from the title of its window or tab, or the name of the session or chat inside it), a page, or something else that only the model can read. */
export type Where = { app?: string; named?: string; page?: string; other?: string };
/** What a look comes to. Unknown isn't an answer: nobody saw it. */
export type Verdict = "met" | "not_met" | "unknown";
const reasons = ["locked", "bridge", "screen", "accessibility", "off", "old", "refused", "closed", "gone", "hidden", "elsewhere", "covered", "several", "inUse", "unread", "unclear", "failed"] as const;
/** Why nobody saw it. `old`: the Mac app can't read behind the person's work. `refused`: the person keeps the app from the assistant. `closed`: the app isn't open. `gone`: nothing there has that name. `hidden`: a tab that isn't shown.
 * `elsewhere`: a window on another desktop. `covered`: one that other windows have covered for so long that its app put it to sleep. `several`: more than one fits. `inUse`: it takes the computer itself, and someone is using it. `unread`: nothing was read, or not this place. `unclear`: what is there doesn't show it. `failed`: the look itself went wrong. */
export type Unseen = typeof reasons[number];
/** Decision 0309: a request of the person's own is being worked on, or has the computer and waits for their answer. */
export type Theirs = "works" | "asks";
/** `again`: how long until it can be tried again, where that is known. `from`: where what it saw came from, if that isn't public. */
export type LookEnd = { result: Verdict; why?: Unseen; /** Of "inUse": it was a request of the person's own that had the computer. */ theirs?: Theirs; saw?: string; again?: number; from?: string[] };
/** `cut`: what stands between the start and the end of a long window is missing. */
export type Sight = { app: { name: string; bundleID: string; pid: number }; title: string; text: string; /** When it was read. */ at: number; cut?: true };
/** `there`: what is there instead. */
export type Missing = { why: Unseen; there?: string };
export const isMissing = (value: Sight | Missing): value is Missing => "why" in value;
/** The names of tabs and options tell which there are, not what is in the window. */
export const isTabName = (item: { role: string }) => item.role === "AXRadioButton";

const oneLine = (text: string, limit = 200) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line; };
const plain = (text: string) => text.normalize("NFKC").replace(/[\u200b-\u200f\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
export const holdsWords = (text: string, words: string) => plain(text).includes(plain(words));

export function placeOf(value: unknown): Where {
  const where: Where = {};
  if (isObject(value)) for (const key of ["app", "named", "page", "other"] as const) { const text = value[key]; if (typeof text === "string" && text.trim()) where[key] = text.trim(); }
  if (["app", "page", "other"].filter(key => where[key as keyof Where]).length !== 1 || where.named && !where.app || where.page && !/^https?:\/\/[^\s/]+/i.test(where.page))
    throw new OxError("invalid_argument", "Say in where the one place Ox can see it, so nothing was set up.",
      "where is { app: \"Terminal\", named: \"words from the title of its window or tab, or the name of the session in it\" }, { page: \"https://…\" }, or { other: \"the folder Exports\" } for files, lists and connected services.");
  return where;
}
export const validWhere = (where: unknown): boolean => { try { return JSON.stringify(placeOf(where)) === JSON.stringify(where) && Object.values(where as Where).every(text => text.length <= 2_000); } catch { return false; } };
/** Whether the place was found by the title of its window or tab. From then on only its title tells it from one that merely mentions the name. One that isn't shown is known by its title too, if that has the name. */
export const titledBy = (where: Where | undefined, seen: Sight | Missing | undefined) => !!where?.named && !!seen && holdsWords(!isMissing(seen) ? seen.title : ["hidden", "elsewhere", "covered"].includes(seen.why) ? seen.there ?? "" : "", where.named);
export const isUnseen = (value: unknown): value is Unseen => reasons.some(reason => reason === value);

/** What the model gets of a window: the lines with the name first, since they tell the state of a session in a list, then the start and the newest of the rest. */
export function windowText(elements: { role: string; label: string; value?: string; enabled?: false }[], named?: string) {
  const lines: string[] = [];
  for (const item of elements) {
    const line = [item.label, item.value].filter(Boolean).join(": ").replace(/[ \t]+/g, " ").trim();
    // A row says what the words inside it say again.
    if (line && line !== lines.at(-1) && !(item.role === "AXStaticText" && lines.at(-1)?.startsWith(line))) lines.push(line);
  }
  const all = lines.join("\n"), short = all.length <= 6_000 ? all : `${all.slice(0, 1_000)}\n…\n${all.slice(-5_000)}`, about = named ? lines.filter(line => holdsWords(line, named)).slice(0, 6) : [];
  return about.length ? `Lines with "${named}":\n${about.join("\n")}\n\nThe window:\n${short}` : short;
}

/** The one line a look ends with when it hasn't ended the matter. An empty one tells nothing. */
export function lineOf(reply: string): LookEnd {
  const text = oneLine(reply, 1_000), unclear = /^[\s"“*_]*(?:can(?:['’]?t|not) tell|unknown|uncertain|unclear|看不出来?|不确定|无法判断)[\s"”*_]*(?:[:：,，.。;；–—-]+\s*|$)/iu.exec(text),
    yet = /^[\s"“*_]*(?:not[ _]yet|还没有?|尚未)[\s"”*_]*(?:[:：]\s*|$)/iu.exec(text), saw = oneLine(text.slice((unclear ?? yet)?.[0].length ?? 0));
  if (unclear) return { result: "unknown", why: "unclear", ...saw ? { saw } : {} };
  return !text ? { result: "unknown", why: "unread" } : { result: "not_met", ...saw ? { saw } : {} };
}

/** A look that saw nothing is tried again after a minute, then after four; from then on at its usual pace. */
export const lookAgain = (times: number): number | undefined => [60_000, 4 * 60_000][times - 1];

/** What bringing the app forward can solve, once nobody is using the computer. A place with another name may be on another desktop. */
export const needsFront = (why: Unseen) => why === "hidden" || why === "elsewhere" || why === "covered" || why === "gone" || why === "locked";
/** What keeps the whole computer from being read, so it holds up everything that is followed there. */
export const wholeComputer = (why: Unseen) => ["locked", "bridge", "screen", "accessibility", "off", "old", "inUse"].includes(why);

const clock = (at: number, language: "en" | "zh-Hans", now = Date.now()) => {
  const zone = hostTimeZone(), day = (value: number) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" }).format(value);
  return new Intl.DateTimeFormat(language === "zh-Hans" ? "zh-CN" : "en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...day(at) === day(now) ? {} : { month: "short", day: "numeric" } }).format(at);
};
const faults: [RegExp, en: string, zh: string][] = [
  [/\b40[13]\b|unauthori[sz]ed|api[ _-]?key|authentication|invalid_grant|sign in again/i, "the AI service didn’t accept the sign-in or key", "AI 服务未能验证账号或密钥"],
  [/\b(?:429|529)\b|rate.?limit|quota|overloaded|too many requests/i, "the AI service is busy", "AI 服务正忙"],
  [/econnrefused|enotfound|etimedout|fetch failed|connection error|socket hang up|unable to connect|timed? out|\b50[234]\b/i, "the AI model couldn’t be reached", "连不上 AI 模型"],
  [/^it took too long$/, "it took too long", "花的时间太长"], [/^it was stopped$/, "it was stopped", "中途停了"],
];
/** What went wrong with a look, in words: a provider answers in code. */
function faultOf(message: string): [en: string, zh: string] {
  const known = faults.find(([pattern]) => pattern.test(message)), at = message.indexOf("{");
  if (known) return [known[1], known[2]];
  let words: unknown;
  if (at >= 0) try { const body = JSON.parse(message.slice(at)); words = body?.error?.message ?? body?.message; } catch { words = "…"; }
  const said = oneLine(typeof words === "string" ? message.slice(0, at) + words : message).replace(/[.。]$/, "");
  return [said, said];
}
/** Decision 0309: a look that let a request of theirs go first says so, and not that somebody was there. */
type Said = Unseen | Theirs;
export const saidWhy = ({ why, theirs }: { why: Unseen; theirs?: Theirs }): Said => why === "inUse" && (theirs === "works" || theirs === "asks") ? theirs : why;
type Unreadable = { it: string; inApp: string; app: string; host: string; said: string };
function whyEnglish(why: Said, { it, inApp, app, host, said }: Unreadable) {
  switch (why) {
    case "hidden": return `${it} is in a tab of ${app} that isn’t shown, so I can’t see it until nobody is using ${host}.`;
    case "elsewhere": return `I can’t see ${inApp} right now: it seems to be on another desktop of ${host}, and I only go there when nobody is using it.`;
    case "covered": return `I can’t read ${inApp} right now: other windows cover it, and by now it has gone to sleep. I’ll bring it to the front once nobody is using ${host}.`;
    case "locked": return `${host} is locked, so I can’t see ${inApp}. I’ll look again as soon as it’s unlocked.`;
    case "bridge": return `OpenOx isn’t open on ${host}, so I can’t see ${inApp}. I’ll look again as soon as it is.`;
    case "off": return `“Let OpenOx use this Mac” is off on ${host}, so I can’t see ${inApp}. You can turn it on in Settings › Host and connections.`;
    case "screen": case "accessibility": return `OpenOx needs ${why === "screen" ? "Screen Recording" : "Accessibility"} on ${host} to see ${inApp}. You can turn it on in System Settings › Privacy & Security.`;
    case "old": return `OpenOx on ${host} is too old to see ${inApp} in the background.`;
    case "refused": return `${app} is set so that I can’t read it, so I can’t see ${inApp}. You can change that in Settings › Permissions › Computer.`;
    case "closed": return `${app} isn’t open on ${host}, so I can’t see ${it}.`;
    case "gone": return `I can’t find ${inApp} any more. It may have been closed or renamed.`;
    case "several": return `There is more than one ${inApp}, so I can’t tell which to look at.`;
    case "inUse": return `To see ${inApp} I’d have to bring it to the front, and someone is using ${host}. I’ll look as soon as nobody is.`;
    case "works": return `I’m busy with something else you asked for, and will look at ${inApp} right after that.`;
    case "asks": return `I can’t look at ${inApp} yet: something else you asked for has the computer and waits for your answer. I’ll look right after that.`;
    case "unread": return `I couldn’t read ${inApp}.`;
    case "unclear": return `I can see ${inApp}, but can’t tell whether it has happened${said ? `: ${said}` : "."}`;
    case "failed": return `I couldn’t look at ${inApp}${said ? `: ${faultOf(said)[0]}` : ""}.`;
  }
}
function whyChinese(why: Said, { it, inApp, app, host, said }: Unreadable) {
  switch (why) {
    case "hidden": return `${it}在${app}的后台标签里，我现在看不到，要等没人用${host}时才会切过去看。`;
    case "elsewhere": return `现在看不到${inApp}：它好像在${host}的另一个桌面上，没人用电脑的时候我才会过去看。`;
    case "covered": return `现在读不到${inApp}：它被别的窗口挡住太久，里面的内容休眠了。没人用${host}的时候我会切过去看。`;
    case "locked": return `${host}锁着，我看不到${inApp}。解锁后我会马上再看。`;
    case "bridge": return `${host}上的 OpenOx 没有打开，我看不到${inApp}。打开后我会马上再看。`;
    case "off": return `${host}上的“让 OpenOx 使用这台 Mac”关着，我看不到${inApp}。可以在“设置 › 主机与连接”里打开。`;
    case "screen": case "accessibility": return `${host}上的 OpenOx 没有“${why === "screen" ? "屏幕录制" : "辅助功能"}”权限，我看不到${inApp}。可以在“系统设置 › 隐私与安全性”里打开。`;
    case "old": return `${host}上的 OpenOx 版本太旧，不能在后台看${inApp}。`;
    case "refused": return `你没有允许我看${app}，所以看不到${inApp}。可以在“设置 › 权限 › 电脑”里更改。`;
    case "closed": return `${host}上没有打开${app}，我看不到${it}。`;
    case "gone": return `我在${app}里找不到${it}了，可能已经关掉或改了名字。`;
    case "several": return `${app}里不止一个${it}，我分不清该看哪一个。`;
    case "inUse": return `要看${inApp}得把它切到前面，可${host}一直有人在用。没人用的时候我会马上看。`;
    case "works": return `我正在忙你交代的另一件事，做完马上去看${inApp}。`;
    case "asks": return `我还没法看${inApp}：你交代的另一件事占着电脑，在等你回答。你回答后我马上去看。`;
    case "unread": return `我没能读到${inApp}。`;
    case "unclear": return `我看得到${inApp}，但判断不出有没有等到${said ? `：${said}` : "。"}`;
    case "failed": return `这几次都没看成${inApp}${said ? `：${faultOf(said)[1]}` : ""}。`;
  }
}
/** In Chinese a space stands only between a Latin letter or digit and a Chinese one. */
const spaced = (text: string) => `${/^[\x21-\x7e]/.test(text) ? " " : ""}${text}${/[\x21-\x7e]$/.test(text) ? " " : ""}`;
/** Why something can't be seen, in one sentence. */
export function whyUnseen(where: Where | undefined, why: Said, host: string, detail: string | undefined, language: "en" | "zh-Hans") {
  const app = where?.app ?? "", said = detail ? oneLine(detail) : "", name = where?.named ?? (where?.other && oneLine(where.other, 80));
  if (language === "en") { const it = name ? `“${name}”` : app || where?.page || "what I’m waiting for"; return whyEnglish(why, { it, inApp: where?.named ? `${it} in ${app}` : it, app, host, said }); }
  const it = name ? `「${name}」` : spaced(app || where?.page || "要等的内容");
  return whyChinese(why, { it, inApp: where?.named ? `${spaced(app)}里的${it}` : it, app: spaced(app), host: spaced(host), said }).trim().replace(/ (?=[，。：；、）”])/g, "");
}
const ended = (text: string, zh: boolean) => /[.!?。！？…]$/u.test(text) ? text : `${text}${zh ? "。" : "."}`;
/** One sentence after the other. A Latin full stop keeps the space after it, also before Chinese. */
const sentences = (parts: string[], zh: boolean) => parts.map((part, at) => at < parts.length - 1 && (!zh || /[.!?]$/.test(part)) ? `${part} ` : part).join("");
/** Decision 0309: what would let it look on a locked Mac: a saved password, or the switch for that. */
export type LockHelp = "password" | "switch";
export const lockHelp: Record<LockHelp, [en: string, zh: string]> = {
  password: ["To let me look while it’s locked, save your Mac password in Settings › Host and connections.", "想让我锁屏时也能看，可以在“设置 › 主机与连接”里保存 Mac 密码。"],
  switch: ["To let me look while it’s locked, turn on “Unlock by itself for a look” in Settings › Host and connections.", "想让我锁屏时也能看，可以在“设置 › 主机与连接”里打开“锁屏时自己解锁查看”。"],
};
/** What the chat hears once nobody has seen it for a while: what can't be seen and why, what was seen last, and what comes next. The time stays open (`{time}`, at `seenAt`), so that each device writes it in its own time zone. */
export function unseenNote(where: Where | undefined, why: Said, host: string, detail: string | undefined, last: { at: number; text: string } | undefined, help?: LockHelp) {
  const say = (language: "en" | "zh-Hans") => {
    // Some of these say themselves when it looks again.
    const zh = language === "zh-Hans", next = why === "locked" && help ? lockHelp[help][zh ? 1 : 0] : ["locked", "bridge", "inUse", "works", "asks"].includes(why) ? "" : why !== "hidden" ? zh ? "我会继续试。" : "I’ll keep trying."
      : zh ? `允许 OpenOx 读取${spaced(where?.app ?? "")}的标签后，我随时都能看（在${spaced(host)}上的“设置 › 主机与连接”里打开）。` : `Let OpenOx read ${where?.app}’s tabs and I can always look (on ${host}: Settings › Host and connections).`;
    return sentences([whyUnseen(where, why, host, detail, language), last && (zh ? `上次看到是 {time}：${oneLine(last.text)}` : `Last seen {time}: ${oneLine(last.text)}`), next].flatMap(part => part ? [ended(part, zh)] : []), zh);
  };
  return { summary: say("en"), summaryZh: say("zh-Hans"), ...last ? { seenAt: last.at } : {}, ...why === "hidden" ? { button: "Allow reading tabs", buttonZh: "允许读取标签" } : {} };
}
/** What is left of it once it has happened. */
export const lastStep = {
  busy: ["I’ll do the last step once this chat is free.", "等这个聊天空下来，我就做最后一步。"], going: ["I’m still on the last step.", "最后一步还在做。"],
  inUse: ["I’ll do the last step once nobody is using the computer.", "等没人用电脑的时候，我就做最后一步。"], late: ["There was no time left for the last step. Tell me if you still want it.", "最后一步没来得及做。还需要的话告诉我。"],
  stopped: ["I stopped the last step, as asked at the computer. Tell me if you still want it.", "最后一步按你在电脑上的意思停下了。还需要的话告诉我。"],
  unsent: ["I didn’t send the line, because the terminal had changed. Please have a look there.", "那一行没有发出去，因为终端里的内容变了。请看一眼。"],
  unsure: ["I’m not sure the line was sent. Please have a look there.", "不确定那一行有没有发出去。请看一眼。"],
  sent: ["I sent it, but couldn’t see what came of it.", "已经发出去了，但没能看到后来怎么样。"],
  partly: ["The last step was cut short. Part of it may be done. Please have a look there.", "最后一步没能做完，有一部分可能已经做了。请看一眼。"],
  restarted: ["OpenOx restarted during the last step, so I’m not sure it was finished. Tell me if you still want it.", "做最后一步时 OpenOx 重启了，不确定有没有做完。还需要的话告诉我。"],
} satisfies Record<string, [en: string, zh: string]>;
export const lastStepFailed = (fault: string): [en: string, zh: string] => { const [en, zh] = faultOf(fault); return [`The last step didn’t work: ${en}. Tell me if you still want it.`, `最后一步没做成：${zh}。还需要的话告诉我。`]; };
/** What the chat hears when it has happened but something is still to be said of the last step: first what was seen (`saw`), whatever became of the rest. */
export const happenedNote = (saw: string, [rest, restZh]: readonly [en: string, zh: string]) => ({ summary: `${saw ? `It happened: ${ended(oneLine(saw), false)}` : "It happened."} ${rest}`, summaryZh: sentences([saw ? `已经等到了：${ended(oneLine(saw), true)}` : "已经等到了。", restZh], true) });
/** The same for a notification, in the time zone of this computer. */
export const notedText = (note: { summary: string; summaryZh: string; seenAt?: number }, language: "en" | "zh-Hans") => (language === "zh-Hans" ? note.summaryZh : note.summary).replace("{time}", note.seenAt === undefined ? "" : clock(note.seenAt, language));

/** What stands in the record for a look that saw nothing, in both languages so that every device shows the same. */
const unreadLines: Record<Said, [en: string, zh: string]> = {
  locked: ["The computer was locked.", "电脑锁着。"], bridge: ["OpenOx wasn’t open on the computer.", "电脑上没有打开 OpenOx。"], screen: ["Screen Recording is off for OpenOx.", "OpenOx 没有“屏幕录制”权限。"],
  accessibility: ["Accessibility is off for OpenOx.", "OpenOx 没有“辅助功能”权限。"], off: ["Computer use is off.", "没有允许 OpenOx 使用这台电脑。"], old: ["OpenOx on the computer is too old to look in the background.", "电脑上的 OpenOx 版本太旧，不能在后台看。"],
  refused: ["The assistant may not read this app.", "没有允许助手看这个应用。"], closed: ["The app isn’t open.", "应用没有打开。"], gone: ["It isn’t there, or has another name.", "找不到，可能关掉了或改了名字。"], hidden: ["It’s in a tab that isn’t shown.", "它在后台标签里。"],
  elsewhere: ["It seems to be on another desktop.", "它好像在另一个桌面上。"], covered: ["Other windows had covered it for too long.", "它被别的窗口挡住太久，读不到。"], several: ["More than one thing there has that name.", "那里不止一个叫这个名字。"], inUse: ["Someone was using the computer.", "有人在用电脑。"], works: ["Ox was busy with something you had asked for.", "当时在忙你交代的事。"], asks: ["Something you had asked for was waiting for your answer.", "你交代的事当时在等你回答。"], unread: ["Nothing could be read.", "没读到内容。"],
  unclear: ["What is there doesn’t show it.", "看到的内容说明不了。"], failed: ["The look failed.", "没看成。"],
};
export const unreadLine = (why: Unseen) => unreadLines[why][0].replace(/’/g, "'");
/** A look as the clients get it. The whole of what was said is in the chat; the history has how it begins. */
export function lookRow<T extends { why?: Unseen; theirs?: Theirs; note?: string; said?: string }>(look: T) {
  const plain = look.said && replyStart(look.said, 600);
  const run = plain ? { ...look, said: plain, ...look.note && look.said!.startsWith(look.note.slice(0, 400)) ? { note: plain } : {} } : look;
  if (!run.why) return run;
  const [because, becauseZh] = unreadLines[saidWhy({ why: run.why, theirs: run.theirs })];
  if (run.why !== "failed" || !run.note) return { ...run, because, becauseZh };
  const [en, zh] = faultOf(run.note);
  return { ...run, note: undefined, because: `${because.slice(0, -1)}: ${en}.`, becauseZh: `${becauseZh.slice(0, -1)}：${zh}。` };
}

/** What the assistant is told when it sets something up that can't be seen: undefined where it is seen, or will be. */
export function refusal(where: Where, missing: Missing, host: string): OxError | undefined {
  const app = where.app!, there = missing.there ? ` There: ${missing.there}.` : "";
  switch (missing.why) {
    case "closed": return new OxError("not_found", `${app} isn't open on ${host}, so nothing was set up.${missing.there ? ` Open are: ${missing.there}.` : ""}`, "Use the name of an app that is open. If it is yet to be opened, set this up then.");
    case "gone": return new OxError("not_found", `${app} has no window, tab or session called "${where.named ?? ""}", so nothing was set up.${there}`, "Copy into named the words that tell the right one from the others, as they are written there.");
    case "several": return new OxError("invalid_argument", `${where.named ? `In ${app}, more than one has "${where.named}" in its name` : `${app} has more than one window or tab`}, so nothing was set up.${there}`, "Say which in named, with words that only the right one has.");
    case "refused": return new OxError("permission_denied", `The assistant may not read ${app} on ${host}, so nothing was set up.`, "Tell the user. They can change it in Settings › Permissions › Computer.");
    default: return undefined;
  }
}

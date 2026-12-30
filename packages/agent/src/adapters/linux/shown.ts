import type { Message, ToolCall } from "@earendil-works/pi-ai";
import { evidenceReply, isEvidenceModelMessage } from "./evidence";
import { isReplyNote, isSteerMessage, joinsRequest } from "./steer";
import { stepsOf, type Step } from "./transcript";

/** Decision 0302: what the person is shown of a request: its reply, and the steps that matter, in the language of their messages. */

const wide = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
const structured = /\n\s*\n|^\s*(?:[-*+|>]\s|[•·▪◦●]|\d+[.)](?=\D)|\d+[、．）]|#{1,6}\s)|```/m;
/** A character of Chinese says about as much as two of English. */
const remarkWidth = 160;
/** Short and plain: beside a step it is a remark of the agent's to itself. In the owner's chats remarks had 126 characters at most and replies 1,000 at least. */
export function isRemark(text: string) {
  const words = text.trim();
  return words.length <= remarkWidth && !structured.test(words) && widthOf(words) <= remarkWidth;
}
function widthOf(text: string) { let width = 0; for (const char of text) width += wide.test(char) ? 2 : 1; return width; }

/** `own`: the agent's own bookkeeping. `look`: it reads or looks at a place (`at`). `move`: it only gets somewhere. `tap`: a click, which may be either. `do`: something for the person. */
export type StepUse = "own" | "look" | "move" | "tap" | "do";
/** A function's name with dots only, so that a direct tool and a script name the same one. */
const dotted = (name: string) => name.replaceAll("_", ".");
/** What the agent keeps for itself or on the person's own pages, and how it finds its way. */
const own = /^ox\.(?:react$|evidence\.(?!search$|fetch$|shop$)|(?:goal|todo|schedule|followUp|watch|memory|discovery|idea|feed|library|identity|plan|provider|app)\.|skill\.(?!run$)|settings\.(?:models|open)$|conversation\.(?:model|setModel|rename|children|wait)$|secret\.list$|computer\.(?:health|plan)$|service\.(?:list|listAttached|inspect|attach|detach|validate)$|phone\.needsComputer$)/;
/** Of that, what changes something, and what hands the person a page or something to ask next: words before it are not on the way to anything, so they may be the reply. */
const kept = /^ox\.(?:react|phone\.needsComputer|user\.follow|(?:web\.browser|service)\.showPage|(?:goal|todo|schedule|followUp|watch|memory|discovery|idea|library|identity|plan)\.(?!(?:list|get|report|event)$)\w+)$/;
const looks = /^ox\.(?:computer\.(?:observe|open\.app)|(?:web|evidence)\.fetch|web\.downloadText|web\.browser\.(?:navigate|readText|getPageState|list|getNavigationHistory|listCapturedEvents|readCapturedEvent)|fs\.(?:read|list|stat|glob|grep|attach|convert)|conversation\.(?:get|search)|space\.(?:list|data\.read|source\.read)|repository\.(?:list|conflicts)|network\.\w+)$/;
const moves = /^ox\.(?:computer\.unlock|web\.browser\.(?:goBack|goForward|reload|stopLoading|waitForNavigation|startCapture|stopCapture|markCapture|clearScripts|injectScript))$/;
const site = (url: unknown) => { try { return new URL(String(url)).hostname.replace(/^www\./, ""); } catch { return undefined; } };

export function stepUse(name: string, args: unknown): { use: StepUse; at?: string } {
  const fn = dotted(name), input = args && typeof args === "object" ? args as Record<string, unknown> : {}, text = (key: string) => typeof input[key] === "string" ? input[key] as string : "";
  if (own.test(fn)) return { use: "own" };
  if (moves.test(fn)) return { use: "move" };
  if (looks.test(fn)) {
    if (fn.startsWith("ox.computer.")) return { use: "look", ...text("app") ? { at: text("app") } : {} };
    if (fn.startsWith("ox.fs.")) return /(?:^|\/)skills\/|^\/?tmp\/|\.log$/i.test(text("path")) ? { use: "own" } : { use: "look", at: "files" };
    if (/^ox\.(?:conversation|space|repository)\./.test(fn)) return { use: "look", at: fn.split(".")[1]! };
    const at = site(input.url);
    return { use: "look", ...at ? { at } : {} };
  }
  // Which file, to tell another try from another file.
  if (fn.startsWith("ox.fs.")) { const at = text("to") || text("path"); return { use: "do", ...at ? { at } : {} }; }
  if (fn === "ox.computer.act" || fn === "ox.web.browser.interact") {
    const action = text("action");
    if (text("commits") || ["type", "drag", "select", "check"].includes(action)) return { use: "do" };
    if (action === "press") return { use: /(?:^|\+)(?:Enter|Return)$/i.test(text("key")) ? "do" : "move" };
    if (action === "scroll" || action === "right_click") return { use: "move" };
    return { use: "tap" };
  }
  return { use: "do" };
}

/** Whether a call only noted something down. A script counts by what it did and, until that is known, by the functions it names. */
export function onlyKeeps(call: Pick<ToolCall, "name"> & { arguments?: unknown }, steps: readonly Pick<Step, "name">[] | undefined) {
  if (call.name !== "execute") return kept.test(dotted(call.name));
  const names = steps?.length ? steps.map(step => step.name) : String((call.arguments as { source?: unknown } | undefined)?.source ?? "").match(/\box\.[\w.]+(?=\s*\()/g) ?? [];
  return names.length > 0 && names.every(name => kept.test(dotted(name)));
}
type Said = { content: Message["content"] };
const callsOf = (message: Said) => typeof message.content === "string" ? [] : message.content.flatMap(part => part.type === "toolCall" ? [part] : []);
/** Whether the agent took a step in the same breath, so that short words with it are a remark. */
export const stepsBeside = (message: Said, stepsAt: (call: string) => readonly Step[] | undefined) => callsOf(message).some(call => !onlyKeeps(call, stepsAt(call.id)));
/** Words in the other of Chinese and English than the person's. Neither can be told of every text, and of other languages nobody can. */
export function inAnotherLanguage(text: string, language: Words | undefined) {
  const words = languageOf(text);
  return (language === "zh" || language === "en") && (words === "zh" || words === "en") && words !== language;
}
/** Whether words of the agent's are a remark: short and plain, with a step beside them. Beside nothing but its bookkeeping they may be the reply, but only in the person's language (decision 0304). */
export const saysToItself = (text: string, message: Said, stepsAt: (call: string) => readonly Step[] | undefined, language?: Words) =>
  callsOf(message).length > 0 && isRemark(text) && (stepsBeside(message, stepsAt) || inAnotherLanguage(text, language));

/** The messages since the person last wrote: their request, or what they added to it while the agent worked. */
export function sinceTheirWords(messages: readonly Message[]) {
  let start = messages.length - 1;
  while (start > 0 && (messages[start]!.role !== "user" || isReplyNote(messages[start]!))) start--;
  return messages.slice(Math.max(0, start));
}
/** The last the agent had told them before they added to the request it was working on. */
export function hadBefore(messages: readonly Message[], language?: Words) {
  const at = messages.length - sinceTheirWords(messages).length;
  if (!at || !isSteerMessage(messages[at]!)) return "";
  let start = at - 1;
  while (start > 0 && (messages[start]!.role !== "user" || joinsRequest(messages[start]!))) start--;
  return arrived(messages.slice(start, at), language).words.at(-1) ?? "";
}
type Ended = readonly (readonly [string, readonly Step[]])[];
const stepsIn = (messages: readonly Message[], ending: Ended = []) => new Map([...ending, ...messages.flatMap(message => message.role === "toolResult" ? [[message.toolCallId, stepsOf(message.details)] as const] : [])]);
/** What has reached the person of the agent's words, without its remarks to itself. `fresh`: what it said after its last step; without any, they may not know what came of that step. A message sent along the way (`along`) has reached them and is no reply. */
export function arrived(messages: readonly Message[], language?: Words, ending?: Ended) {
  const steps = stepsIn(messages, ending), words: string[] = [], along: string[] = [];
  let fresh: string[] = [];
  const say = (...said: string[]) => { words.push(...said); fresh.push(...said); };
  for (const message of messages) {
    const reply = evidenceReply(message);
    if (reply) say(reply.text);
    if (message.role === "toolResult") for (const { name, message: told } of steps.get(message.toolCallId) ?? []) if (name === "ox.user.progress" && told) { words.push(told); along.push(told); }
    if (message.role !== "assistant" || isEvidenceModelMessage(message)) continue;
    say(...message.content.flatMap(part => part.type === "text" && part.text.trim() && !saysToItself(part.text, message, call => steps.get(call), language) ? [part.text] : []));
    if (stepsBeside(message, call => steps.get(call))) fresh = [];
  }
  return { words, fresh, along };
}
const minds = (call: ToolCall, steps: ReadonlyMap<string, readonly Step[]>) => onlyMinds({ name: call.name, args: call.arguments, steps: steps.get(call.id) ?? [] });
/** What the person has heard if a request of theirs is ending without the word they wait for; undefined if it isn't, or if the agent has been asked for it. A thumbs-up is an answer if nothing else was done, and a card says what it says. */
export function unanswered(messages: readonly Message[], language?: Words) {
  const { words, fresh } = arrived(messages, language), steps = stepsIn(messages), calls = messages.flatMap(message => message.role === "assistant" ? callsOf(message) : []);
  if (fresh.length || messages.some(isReplyNote) || [...steps.values()].flat().some(step => step.handoff !== undefined)) return undefined;
  return calls.some(call => call.name === "ox_react") && calls.every(call => minds(call, steps)) ? undefined : { has: words };
}

export type Words = "zh" | "en" | "other";
const script = (name: string) => new RegExp(`\\p{Script=${name}}`, "gu");
const han = script("Han"), elsewhere = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Greek}]/u;
const english = new Set("a an the is are was be do does did has have what how why when where which who to of in on for with and or my me i you it its this that these please can could should would will not from at now again still if there his her their our we they".split(" "));
const foreign = new Set("le la les des du est et un une pour que qui dans sur avec pas je il elle nous vous quel quelle el los las del y es para en con no por como qué der die das und ist ein eine für mit nicht ich wir sie o os da do em não uma lo gli di che per sono".split(" "));
/** The language a message is written in; undefined if it doesn't tell ("ok", a link, a name). */
export function languageOf(text: string): Words | undefined {
  const plain = text.replace(/```[\s\S]*?```|`[^`\n]*`/g, " ").replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ").replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」|『[^』\n]*』/g, " ");
  if (elsewhere.test(plain)) return "other";
  const words = plain.toLowerCase().match(/\p{Script=Latin}+/gu) ?? [], small = words.filter(word => english.has(word)).length;
  const chinese = plain.match(han)?.length ?? 0;
  // An English sentence with a Chinese word in it, not a Chinese one that passes English text on.
  if (chinese) return /^\P{L}*\p{Script=Latin}/u.test(plain) && small >= 2 && words.length > chinese ? "en" : "zh";
  if (words.length < 3) return undefined;
  if (words.some(word => /[^a-z]/.test(word)) || words.filter(word => foreign.has(word)).length > small) return "other";
  return small ? "en" : undefined;
}
const fits = (label: string, language: Words | undefined) => language === "zh" ? /\p{Script=Han}/u.test(label) && !elsewhere.test(label)
  : language === "en" ? !/\p{Script=Han}/u.test(label) && !elsewhere.test(label) : true;

const bundle = /^[a-z0-9-]+(?:\.[a-z0-9-]+){2,}$/i;
/** What a step is called when the agent's own label is in the wrong language. */
function plainLabel(name: string, at: string | undefined, use: StepUse, language: "zh" | "en", types: boolean) {
  const fn = dotted(name), say = (zh: string, en: string) => language === "zh" ? zh : en, place = at && !bundle.test(at) ? at : undefined;
  if (fn.startsWith("ox.computer.")) return use === "look" ? place ? say(`查看 ${place}`, `Look at ${place}`) : say("查看电脑", "Look at the computer") : types ? say("输入文字", "Type text") : say("操作电脑", "Use the computer");
  if (/search|\.shop$/i.test(fn)) return say("搜索", "Search");
  if (/^ox\.(?:web|evidence)\./.test(fn)) return use === "look" ? at ? say(`打开 ${at}`, `Open ${at}`) : say("查看网页", "Read a web page") : say("操作网页", "Work on a web page");
  if (fn === "ox.fs.rm") return say("删除文件", "Delete a file");
  if (fn.startsWith("ox.fs.")) return use === "look" ? say("查看文件", "Look through files") : say("保存文件", "Save a file");
  if (fn.startsWith("ox.code.")) return say("运行命令", "Run a command");
  if (fn.startsWith("ox.media.")) return say("制作素材", "Work on media");
  if (fn.startsWith("ox.service.")) return say("使用已连接的服务", "Use a connected service");
  if (fn.startsWith("ox.conversation.")) return say("查看聊天", "Look through chats");
  if (fn.startsWith("ox.space.")) return say("更新空间", "Update a Space");
  if (fn.startsWith("ox.settings.")) return say("更改设置", "Change a setting");
  return say("处理一步", "Take a step");
}

/** How the agent gets somewhere in an app or on a page, and not what for, going by what it calls it. */
const mechanics = /菜单|输入框|侧边?栏|标签页?|窗口|弹窗|滚|往[上下左右]|[上下]翻|翻[到页回]|切换?[到回]|切回|[关退]掉|关闭?设置|收起|展开|光标|焦点|点到|末尾|回到|^(?:移到(?!废纸篓|回收|归档)|[上下]一|选第.项)|等(?:待|一下|它|结果|页面|窗口|\d)|日志|截[图屏]|^tab$|^(?:move (?:to|down|up)|leave|dismiss)\b|\b(?:menu|sidebar|tabs?|window|scroll|focus|cursor|composer|input (?:box|field)|text ?(?:box|field)|switch (?:to|back)|close (?:the )?(?:dialog|popup|menu)|collapse|expand|wait(?:ing)?|logs?|screenshot)\b/i;
const inApp = /^ox\.(?:computer|web\.browser)\./, internal = /\box\.\w|__ox/;
const again = /^(?:再|重新|又|接着|继续)|重试|换[个种](?:办法|方式|方法)|\b(?:again|retry(?:ing)?|once more|another (?:try|way))\b/i;
const searches = /search|\.shop$/i;

export interface ShownCall { name: string; purpose: string; args: Record<string, unknown>; steps: readonly Step[]; failed: boolean }
type Part = { name: string; purpose: string; failed: boolean; use: StepUse; at?: string };
function partsOf(call: ShownCall): Part[] {
  const part = (name: string, purpose: string, failed: boolean, step: Partial<Step> | undefined, args: object): Part => {
    const { use, at } = step?.use ? { use: step.use, at: step.at } : stepUse(name, args);
    return { name: dotted(name), purpose, failed, use: use === "tap" && mechanics.test(purpose) ? "move" : use, ...at ? { at } : {} };
  };
  if (call.name !== "execute") return [part(call.name, call.purpose, call.failed, call.steps[0], call.args)];
  return call.steps.filter(step => !step.name.startsWith("ox.user.")).map(step => part(step.name, step.purpose, step.status === "error", step, step.path ? { path: step.path } : {}));
}
/** Whether a call was nothing but the agent's own bookkeeping. */
export const onlyMinds = (call: Pick<ShownCall, "name" | "args" | "steps">) => { const parts = partsOf({ ...call, purpose: "", failed: false }); return parts.length > 0 && parts.every(part => part.use === "own"); };
/** The places a script names. Steps from before this decision don't say where they looked. */
const placesIn = (source: string) => [...[...source.matchAll(/\bapp\s*:\s*(["'`])([^"'`\n]{1,200})\1/g)].map(match => match[2]!),
  ...[...source.matchAll(/\burl\s*:\s*(["'`])(https?:\/\/[^"'`\s]+)\1/g)].flatMap(match => site(match[2]) ?? [])];

/** The label of each call that is listed, in order, and undefined for the others: what does something, and the first look at each place. */
export function listedCalls(calls: readonly ShownCall[], language?: Words): (string | undefined)[] {
  // Whether a label is in the right language and, for a look or a click, says what for. "看" alone doesn't. In other languages nobody can tell, so the agent's words stay.
  const says = (label: string, part?: Part) => fits(label, language) && !internal.test(label) && !(language !== "other" && part && part.use !== "do" && inApp.test(part.name) && (mechanics.test(label) || widthOf(label) < 5));
  const read = calls.map(call => {
    const parts = partsOf(call), does = parts.filter(part => part.use === "do" || part.use === "tap"), looked = parts.filter(part => part.use === "look"), saw = looked.filter(part => !part.failed);
    const places = [...saw.flatMap(part => part.at ?? []), ...saw.some(part => !part.at) ? placesIn(String(call.args.source ?? "")) : []];
    const main = does.filter(part => part.use === "do").at(-1) ?? does.at(-1) ?? saw[0] ?? looked[0] ?? parts[0];
    const label = says(call.purpose, main) ? call.purpose : [main, ...does, ...looked].find(part => part?.purpose && says(part.purpose, part))?.purpose
      ?? plainLabel(main?.name ?? call.name, places[0] ?? main?.at, main?.use ?? "do", language === "zh" || !language && /\p{Script=Han}/u.test(call.purpose) ? "zh" : "en", call.args.action === "type");
    const broken = parts.filter(part => part.failed);
    return { label, own: call.purpose, again: again.test(call.purpose), names: new Set(parts.map(part => part.name)), broken: new Set((broken.length ? broken : parts).map(part => part.name)), files: new Set(does.flatMap(part => part.at && !part.failed ? [part.at] : [])), lost: new Set(does.flatMap(part => part.at && part.failed ? [part.at] : [])), places: places.map(place => place.toLowerCase()), saw: saw.length > 0,
      // A script that called nothing worked something out; one that only sent a message has shown it.
      use: does.length || !parts.length && !call.steps.length && !internal.test(call.purpose) ? "do" : looked.length ? "look" : parts.some(part => part.use === "move") ? "move" : "own",
      search: does.length > 0 && does.every(part => searches.test(part.name)), failed: call.failed || (does.length ? does.at(-1)!.failed : looked.length > 0 && !saw.length) };
  });
  /** What failed and then worked is told by what worked: the same thing by the agent's own name for it, or another try ("again") with the tool that failed, both for the same files where they name some, in whatever folder; or each of the files saved later. Anything else is another job. */
  const settled = (call: (typeof read)[number], index: number) => {
    const worked = read.slice(index + 1).filter(later => !later.failed), same = worked.filter(later => [...call.broken].some(name => later.names.has(name)));
    const title = (file: string) => file.split("/").at(-1), forIts = (files: ReadonlySet<string>) => !call.lost.size || !files.size || [...call.lost].every(file => [...files].some(other => title(other) === title(file)));
    return worked.some(later => later.own === call.own && forIts(later.files)) || same.some(later => later.again && forIts(later.files))
      || call.lost.size > 0 && [...call.lost].every(file => same.some(later => later.files.has(file)));
  };
  const seen = new Set<string>(), labels = new Set<string>();
  let looked = false, searched = false;
  return read.map((call, index) => {
    const fresh = call.saw && (!looked || call.places.some(place => !seen.has(place)));
    if (call.saw) looked = true;
    for (const place of call.places) seen.add(place);
    // Said already, unless it came out differently.
    const told = `${call.failed} ${call.label}`;
    if (!call.label || labels.has(told)) return undefined;
    // A look or a search that failed for good shows in the reply, if it matters.
    if (call.failed && (call.use !== "do" || call.search || settled(call, index))) return undefined;
    if (call.use !== "do" && !(call.use === "look" && fresh) || call.search && searched && call.again) return undefined;
    labels.add(told);
    searched ||= call.search;
    return call.label;
  });
}

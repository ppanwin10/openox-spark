import { expect } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { callTool, textOf, view, type Model, type Wire } from "./held-model";
import type { Fixture } from "./model-browser";

/** Shared by the tests of decisions 0296 and 0297: a person's message in which a scripted model makes the calls given, the Mac app's side of the bridge, and what the Host tells the person. */
export const words = "Please set this up";
export type Step = { name: string; args: Record<string, unknown> };
export const lastUser = (request: { messages: Wire[] }) => textOf(request.messages.findLast(message => message.role === "user")?.content);
/** The tool results the model has had since the last message. */
export const sinceUser = (request: { messages: Wire[] }) => request.messages.slice(request.messages.findLastIndex(message => message.role === "user") + 1).filter(message => message.role === "tool");
export const say = (text: string) => new Response(`data: ${JSON.stringify({ id: "said", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`
  + `data: ${JSON.stringify({ id: "said", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
/** What a message asks for, without what work beside a chat is told of that chat (decision 0307). */
export const withoutChat = (text: string) => text.replace(/<chat>[\s\S]*?<\/chat>/g, "");
/** What a tool gave back. A note from OpenOx may follow it (decision 0302). */
export const parsed = (text: string) => { try { return JSON.parse(text.slice(0, text.lastIndexOf("}") + 1)) as Record<string, any>; } catch { return { error: text } as Record<string, any>; } };

/** `detail`: what is folded on the card. `zh`: its words in Chinese, where the Host gives them. */
export type Card = { title: string; prompt: string; options: string[]; detail?: string; zh?: string };
/** The person writes `text`; the model makes these calls in turn. Every approval card is answered with `answers`, in order; one more than that fails the test; `undefined` is one that is answered elsewhere, as `seen` does. `meanwhile`: what happens while a card waits, `seen`: what to look at then. Gives each call's result, and the cards. */
export async function turn(f: Fixture, model: Model, chat: number, calls: Step[], answers: (string | undefined)[] = [], text = words, meanwhile?: () => void, seen?: () => Promise<void>) {
  // Where a card for something the person does themselves ends the turn, their answer starts the next one, and the model goes on with the rest of the calls.
  const before = model.plan, own = (request: { messages: Wire[] }) => lastUser(request).includes(text) || lastUser(request).includes("<user_interaction>"), cards: Card[] = [];
  const waits = (request: { messages: Wire[] }) => textOf(request.messages.at(-1)?.content).includes('"awaiting_user"');
  let next = 0;
  model.plan = request => own(request) ? next < calls.length && !waits(request) ? callTool(calls[next]!.name, { purpose: "Set it up", ...calls[next++]!.args }) : undefined : before?.(request);
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text });
  try {
    for (const end = Date.now() + 40_000; ; await Bun.sleep(20)) {
      if (Date.now() > end) throw new Error(`The reply never ended after ${next} of ${calls.length} calls.`);
      const shown = await view(f, chat), card = shown.pendingPrompt as { id: string; prompt: string; options: string[] } | null | undefined;
      if (card) {
        const answer = answers[cards.length], elsewhere = cards.length < answers.length && answer === undefined;
        if (answer === undefined && !elsewhere) throw new Error(`Asked for approval: ${card.prompt}`);
        const kind = (shown.blocks as { kind: { type: string; detail?: string; translated?: Record<string, Record<string, string>> } }[]).findLast(block => block.kind.type === "confirm")?.kind;
        cards.push({ title: card.prompt.split("\n")[0]!, prompt: card.prompt, options: card.options, ...kind?.detail ? { detail: kind.detail } : {}, ...kind?.translated ? { zh: card.prompt.split("\n").slice(2).map(line => kind.translated!["zh-Hans"]![line] ?? line).join("\n") } : {} });
        await seen?.();
        if (meanwhile) { meanwhile(); await Bun.sleep(150); }
        if (!elsewhere) await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer });
        await f.until(() => view(f, chat), value => value.pendingPrompt?.id !== card.id);
      } else if (!shown.busy && next === calls.length) break;
    }
  } finally { model.plan = before; }
  const { messages } = model.requests.findLast(own)!, start = messages.findLastIndex(message => message.role === "user" && textOf(message.content).includes(text));
  const results = messages.slice(start + 1).filter(message => message.role === "tool").map(message => textOf(message.content));
  expect(results).toHaveLength(calls.length);
  return { results, cards };
}
/** The same, where any card is one too many. */
export const ask = async (f: Fixture, model: Model, chat: number, calls: Step[]) => (await turn(f, model, chat, calls)).results;

/** What the Host notifies the person of, without the ordinary replies to their own messages ("Answer 2"). */
export const notices = (f: Fixture) => {
  const seen: { tag: string; body: string }[] = [], host = f.host as unknown as { notify(notice: { tag: string; body(language: string): string }): void }, notify = host.notify.bind(host);
  host.notify = notice => { const body = notice.body("en"); if (!/^Answer \d+$/.test(body)) seen.push({ tag: notice.tag, body }); notify(notice); };
  return seen;
};

export type Command = { type: string; id: string; op: string; guarded?: boolean; app?: string; window?: string; place?: boolean; named?: string; earlier?: boolean; watchTerminal?: boolean; maxElements?: number; fields?: "focus" | "beside" | "window"; pid?: number; x?: number; y?: number; action?: string; text?: string; key?: string; element?: string; expects?: { drafts?: string[]; boxes?: string; box?: string; end?: string } };
type Reply = { ok: boolean; data?: unknown; error?: string; message?: string } | undefined;
export const terminal = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
const apps = [terminal, { name: "Messages", bundleID: "com.apple.MobileSMS", pid: 303 }, { name: "WeChat", bundleID: "com.tencent.xinWeChat", pid: 404 }, { name: "Google Chrome", bundleID: "com.google.Chrome", pid: 505 }, { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }, { name: "iTerm2", bundleID: "com.googlecode.iterm2", pid: 909 }, { name: "Mail", bundleID: "com.apple.mail", pid: 707 }, { name: "Superhuman", bundleID: "com.superhuman.electron", pid: 808 }];
/** Decision 0300: what the Mac app can tell from the rest: a window, a tab of Terminal that isn't the one shown (`tab`), or a window on another desktop (`desk`). `text`: what Terminal shows; `rows` and `says`: a list's rows and the words
 * in another app's window, in order; `button`: one that stands after so many of them; `tall`: something that covers all of it, such as a picture far above, which the Mac gives as if it began at the top of the screen. `before`: what has scrolled away. `slow`: its app doesn't answer in time. `cut`: only the start and the end of it could be read. `asleep`: other windows have covered it for so long that nothing in it can be read until it is shown. */
export type Place = { app: string; title: string; text?: string; before?: string; rows?: string[]; says?: string[]; button?: { at: number; label: string }; tall?: "AXImage" | "AXTextArea"; tab?: boolean; desk?: boolean; slow?: boolean; cut?: boolean; asleep?: boolean };
/** `text`: what Terminal shows. `draft`: what is typed in another app's message field, `shows`: what else its window says. `hold`: a command it never answers. `before`: what happens as each command arrives. `did`: the commands of these kinds so far. */
type Mac = { /** The window of the terminal that is in front, and those behind it: ⌘N and ⌘T open one, ⌘W closes one. */ front: string; windows: { id: string; window: string; text: string }[]; /** No other window opens there, whatever key asks for one. */ single?: boolean; /** What a window shows that has just opened. */ fresh?: string; /** How many times it can't name the window in front, as its text isn't still. */ unnamed?: number; /** How many times it still names the one from before, as a new one takes a moment to come. */ late?: number; /** Every look gives its elements new numbers, and one from before is gone. */ renumbered?: boolean; /** Terminal isn't running until it is opened, or has no window until then. */ closed?: boolean | "no window"; /** How many times its window isn't seen before it comes forward, though it has one: it is on another desktop, or the Mac was just unlocked. */ unseen?: number; /** Without Screen Recording. */ blind?: boolean; /** Its message box keeps what stands there, whatever key deletes it. */ sticks?: boolean; /** An app keeps the display on for a film or a call, as macOS tells while that app is in front, or behind the lock screen as well. */ film?: "in front" | "always"; /** How many looks after an unlock find its windows not back yet. */ waking?: number; /** What an app is called in the language of this Mac. */ called?: Record<string, string>; places?: Place[]; tabs: "allowed" | "ask" | "denied"; app: typeof terminal; button: string; saved: boolean; idle: number; /** How many seconds ago the person last used which app; undefined for a Mac app that doesn't tell them apart. */ used?: Record<string, number>; text: string; draft: string; /** What stands in a second message box beside the same button. */ other: string; /** What stands in a box of the same window that has nothing to do with the button, such as a document that is open beside the chat. */ apart: string; /** How many files or pictures stand beside the message box, each with a button to remove it. */ attached: number; /** The keyboard is on something of this kind and not in the message box. */ on: string; /** An app whose message box can't be read. */ mute: boolean; /** A window too large to find all of its boxes. */ vast: boolean; shows: string[]; /** The title of the other apps' windows. */ title: string; window: string; readable: boolean; hold: string; before?: () => void; commands: Command[];
  messages: { type: string; on?: boolean; background?: boolean; id?: string }[]; send(value: unknown): void; status(locked: boolean, saved?: boolean): void; did(...ops: string[]): Command[];
  /** Decision 0306: whether it is locked; `stuck`: it doesn't lock when told to; `deaf`: it still does what comes between a touch and the lock; `touch`: someone moves its mouse or presses a key; `leave`: the Mac app goes away. */ readonly locked: boolean; stuck: boolean; deaf: boolean; touch(): void; leave(): Promise<void> };
/** The Mac app's side of the bridge, with Terminal and two apps to write messages in. `idle` is how many seconds nobody has used the Mac. `places`: what is open, for a Mac app that tells its windows and tabs apart (decision 0300);
 * `tabs`: whether macOS lets it read Terminal's tabs. `guards`: one that locks the Mac by itself for whoever touches it while OpenOx has it open (decision 0306). */
export async function macApp(f: Fixture, options: { locked?: boolean; unlockSaved?: boolean; places?: Place[]; tabs?: Mac["tabs"]; guards?: boolean; /** Of one that comes back to an open Mac: whether OpenOx had opened it. */ opened?: boolean } = {}) {
  await f.host.updateSettings({ computerUse: true });
  const { secret } = JSON.parse(await readFile(join(f.host.paths.data, "computer-bridge.json"), "utf8")) as { secret: string };
  const socket = new WebSocket(`${f.origin.replace("http", "ws")}/api/computer/bridge`, { headers: { authorization: `Bearer ${secret}` } } as unknown as string[]);
  let numbers = 0, isLocked = options.locked === true, opened: "guarded" | "plain" | undefined, openings = 0, touched = false, halted = "", chosen = false;
  const mac: Mac = { front: crypto.randomUUID(), windows: [], places: options.places, tabs: options.tabs ?? "allowed", app: terminal, button: "Send", saved: options.unlockSaved === true, idle: 1, used: {}, text: "Exporting 3 of 5", draft: "", other: "", apart: "", attached: 0, on: "", mute: false, vast: false, shows: [], title: "Ann", window: "Export", readable: true, hold: "", commands: [], messages: [],
    send: value => socket.send(JSON.stringify(value)), did: (...ops) => mac.commands.filter(command => ops.includes(command.op)),
    get locked() { return isLocked; }, stuck: false, deaf: false,
    // What OpenOx does there stops first, so that nothing of it reaches the lock screen, which takes a moment to come.
    touch: () => { touched = true; halted = mac.commands.at(-1)?.id ?? ""; mac.send({ type: "local-input" }); if (opened === "guarded" && !mac.stuck) locksLater(); },
    leave: async () => { socket.close(); await f.until(async () => f.host.computer!.desktop.bridge, there => !there); },
    status: (locked, saved = mac.saved) => { mac.saved = saved; isLocked = locked; if (locked) { opened = undefined; touched = false; } else openings++; mac.send({ type: "status", version: 1, background: 1, drafts: 1, ...telling(), display: { width: 1440, height: 900 }, screen: !mac.blind, accessibility: true, locked, unlockSaved: saved }); } };
  /** As on a Mac, that takes a moment, whoever asked for it. */
  const locksLater = (then?: () => void) => { const mine = openings; setTimeout(() => { if (!isLocked && openings === mine) mac.status(true); then?.(); }, 250); };
  // Each app has a message box of its own.
  const written = new Map<number, string>();
  Object.defineProperty(mac, "draft", { get: () => written.get(mac.app.pid) ?? "", set: (text: string) => { written.set(mac.app.pid, text); }, configurable: true });
  const telling = () => ({ ...options.guards ? { guards: 1 } : {}, ...mac.places ? { places: 1, terminalTabs: mac.tabs } : {} });
  const has = (text: string, part: string) => { const plain = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase(); return plain(text).includes(plain(part)); };
  const holds = (place: Place) => place.text ?? [...place.rows ?? [], ...place.says ?? []].join("\n");
  const contents = (place: Place, limit: number, earlier = false) => { const text = `${earlier ? `${place.before ?? ""}\n` : ""}${place.text ?? ""}`.trim(); return place.app === "Terminal"
    ? [{ id: "t1", role: "AXTextArea", label: "", value: text.slice(-limit), terminalText: text.length > limit ? "visible-tail" : "visible", x: 0, y: 0, width: 1, height: 1 }]
    : [...place.tall ? [[place.tall, "The whole page"]] : [], ...(place.rows ?? []).map(label => ["AXRow", label]), ...(place.says ?? []).map(label => ["AXStaticText", label])].map(([role, label], index) => ({ id: `w${index}`, role, label, x: 0, y: index / 100, ...label === "The whole page" ? { width: 1, height: 1 } : { width: 0.5, height: 0.01 } })).toSpliced(place.button?.at ?? 0, 0, ...place.button ? [{ id: "button", role: "AXButton", label: place.button.label, x: 0.9, y: 0.9, width: 0.05, height: 0.05 }] : []); };
  /** What Accessibility gives of a terminal's window besides its text: the name of each tab, also of those that aren't shown. */
  const bar = (place: Place) => place.app !== "Terminal" || mac.places!.filter(other => other.app === "Terminal" && !other.desk).length < 2 ? []
    : mac.places!.filter(other => other.app === "Terminal" && !other.desk).map((other, index) => ({ id: `r${index}`, role: "AXRadioButton", label: other.title, x: index / 10, y: 0, width: 0.1, height: 0.02 }));
  /** The window or tab in front: of the app in front, the one that is shown. */
  const shown = () => mac.places?.find(place => place.app === mac.app.name && !place.tab && !place.desk);
  /** A terminal's window has more in its title than the tab has: what runs in it and its size. */
  const windowTitle = (place: Place) => place.app === "Terminal" ? `${place.title} — zsh — 80×24` : place.title;
  /** Of the window in front it gives so many, from its start. */
  const first = <T>(all: T[], most: number) => ({ elements: all.slice(0, most), truncated: all.length > most });
  /** Of a long window its start and its end. */
  const within = <T>(all: T[], most: number, cut: boolean) => ({ elements: all.length > most ? [...all.slice(0, Math.floor(most / 3)), ...all.slice(-(most - Math.floor(most / 3)))] : all, truncated: cut || all.length > most });
  /** What the Mac app answers when it is asked for one place (`place`) or, by the assistant, for a window it names. */
  const lookAt = (command: Command): Reply => {
    const app = apps.find(item => [item.name, item.bundleID].includes(command.app!) && mac.places!.some(place => place.app === item.name)), titles = (list: Place[]) => list.map(place => place.title).join("; ");
    if (!isLocked && mac.waking) { mac.waking--; return { ok: false, error: "elsewhere" }; }
    if (!app) return { ok: false, error: "not_running", message: [...new Set(mac.places!.map(place => place.app))].join("; ") };
    const own = mac.places!.filter(place => place.app === app.name), scripted = app === terminal && mac.tabs === "allowed", words = command.named ?? command.window;
    const open = own.filter(place => scripted || !isLocked && !place.tab && !place.desk), titled = words ? open.filter(place => has(place.title, words)) : open;
    const fits = titled.length || !command.named ? titled : open.filter(place => has(holds(place), words!));
    if (!isLocked && own.some(place => place.slow)) return { ok: false, error: "slow" };
    const asleep = open.filter(place => place.asleep);
    if (!isLocked && asleep.length && (!titled.length || titled[0]!.asleep)) return { ok: false, error: "covered", message: titles(asleep) };
    if (command.place && fits.length > 1) return { ok: false, error: "several", message: titles(fits) };
    if (fits[0]) return { ok: true, data: { app, window: { title: scripted ? fits[0].title : windowTitle(fits[0]) }, windows: open.map(place => place.title), ...within([...scripted ? [] : bar(fits[0]), ...contents(fits[0], command.earlier ? 20_000 : 4_000, command.earlier)], command.maxElements ?? 200, fits[0].cut === true) } };
    const away = own.filter(place => !open.includes(place)), meant = away.filter(place => !words || has(place.title, words));
    if (isLocked) return { ok: false, error: "locked" };
    if (meant.some(place => place.tab)) return { ok: false, error: "hidden_tab", message: titles(meant) };
    if (meant.length || !open.length && away.length) return { ok: false, error: "elsewhere", message: titles(away) };
    return { ok: false, error: command.place ? "not_shown" : "no_window", message: [titles(open), ...open.flatMap(place => place.rows ?? [])].filter(Boolean).join("; ") };
  };
  // As the Mac app does: a terminal's newest text, 500 characters of it from the window in front and 4,000 from one behind it. Where that isn't all, the latter is without its rules and wide gaps, and the end of it comes as it stands as well.
  const excerpt = (limit: number) => { const all = mac.text.trim(), partial = all.length > limit; return { terminalText: partial ? "visible-tail" : "visible",
    value: (partial && limit > 500 ? all.replace(/^[ \t─━═┄┈╭╮╰╯┌┐└┘│┃\-]{8,}$/gmu, "").replace(/[ \t]{8,}/g, "  ").trim() : all).slice(-limit), ...partial && limit > 500 ? { foot: all.slice(-4_096) } : {} }; };
  const boxes = (pid = mac.app.pid) => mac.mute ? [] : [{ id: "m1", role: "AXTextArea", label: "Message", value: (pid === mac.app.pid ? mac.draft : written.get(pid) ?? "").slice(0, 500), x: 0, y: 0.8, width: 0.8, height: 0.1 }, ...mac.other ? [{ id: "m2", role: "AXTextArea", label: "Reply", value: mac.other.slice(0, 500), x: 0, y: 0.4, width: 0.8, height: 0.1 }] : []];
  const area = (limit: number) => mac.app === terminal || limit > 500 ? [{ id: "t1", role: "AXTextArea", label: "", ...excerpt(limit), x: 0, y: 0, width: 1, height: 1 }]
    : [...boxes(), { id: "b1", role: "AXButton", label: mac.button, x: 0.85, y: 0.8, width: 0.1, height: 0.1 }];
  /** What has to stand there at the moment of the key or the click, as the Mac app checks it: all of it, not only the beginning. */
  const bare = (text: string) => text.replace(/[\s\u200b\ufeff\u2060]+/gu, "");
  const stands = ({ action, expects }: Command) => { if (!expects) return true;
    if (expects.box !== undefined) return mac.app === terminal && mac.text.includes(expects.box) && mac.text.split(expects.box).at(-1)!.trim().split("\n").length <= 5 && mac.window.endsWith(expects.end!);
    const drafts = expects.drafts!.map(bare), filled = mac.mute ? [] : [mac.draft, mac.other].map(bare).filter(Boolean);
    return mac.app !== terminal && !mac.attached && (action === "press" && !expects.boxes ? !mac.mute && bare(mac.draft) === drafts[0] : expects.boxes === "boxes-1" && filled.includes(drafts[0]!) && filled.every(text => drafts.includes(text))); };
  const answer = (command: Command): Reply => {
    if (command.op === "idle") return { ok: true, data: { seconds: mac.idle, ...mac.film === "always" || mac.film && !isLocked ? { watching: true } : {}, ...command.app && mac.used ? { app: mac.used[command.app] ?? 86_400 } : {} } };
    if (options.guards && !["unlock", "unlock_with", "lock", "unlock_keep"].includes(command.op)) { if (!mac.deaf && (halted === command.id || touched && opened === "guarded")) return { ok: false, error: "stopped" }; if (isLocked) return { ok: false, error: "locked" }; }
    if (mac.closed && command.op === "look" && [terminal.name, terminal.bundleID].includes(command.app!)) return { ok: false, error: mac.closed === true ? "not_running" : "no_window" };
    if (mac.unseen && command.op === "look" && [terminal.name, terminal.bundleID].includes(command.app!) && mac.unseen-- > 0) return { ok: false, error: "no_window" };
    if (mac.places && command.op === "look") return lookAt(command);
    if (mac.places && command.op === "observe") { const place = shown(); return { ok: true, data: { app: mac.app, window: { title: place ? windowTitle(place) : "" }, display: { width: 1440, height: 900 }, ...first(place ? [...bar(place), ...contents(place, 500).filter(item => item.role !== "AXRow")] : [], command.maxElements ?? 200) } }; }
    if (mac.places && command.op === "act" && mac.app === terminal) {
      const tabs = mac.places.filter(place => place.app === "Terminal" && !place.desk), at = tabs.findIndex(place => !place.tab), step = /^ControlOrMeta\+Shift\+([[\]])$/.exec(command.key ?? "")?.[1];
      if (step) tabs.forEach((place, index) => { place.tab = index !== (at + (step === "]" ? 1 : tabs.length - 1)) % tabs.length; });
      else if (command.action === "type") tabs[at]!.text += command.text!;
      return { ok: true, data: { app: mac.app, window: { title: shown() ? windowTitle(shown()!) : "" }, changed: true } };
    }
    // Decision 0303: of the window in use, the box with the focus, those that stand with what is about to be clicked, or all of them. `letters`: how long all of a text is, of which the look has only the beginning.
    if (command.op === "look" && command.fields) {
      const pid = apps.find(app => [app.name, app.bundleID].includes(command.app!))!.pid, all = boxes(pid), one = command.fields === "focus";
      if (command.fields === "beside" && command.element !== "b1" && command.x === undefined) return { ok: false, error: "element_gone" };
      if (one && mac.on) return { ok: true, data: { elements: [{ id: "b1", role: mac.on, label: mac.button, x: 0.85, y: 0.8, width: 0.1, height: 0.1 }], attached: 0, truncated: false } };
      const apart = mac.apart && command.fields === "window" ? [{ id: "m3", role: "AXTextArea", label: "Document", value: mac.apart.slice(0, 500), x: 0.5, y: 0, width: 0.5, height: 0.8 }] : [], whole: Record<string, string> = { m1: pid === mac.app.pid ? mac.draft : written.get(pid) ?? "", m2: mac.other, m3: mac.apart };
      return { ok: true, data: { elements: (one ? all.slice(0, 1) : [...all, ...apart]).map(item => ({ ...item, letters: bare(whole[item.id]!).length })), attached: mac.attached, truncated: !one && mac.vast, ...one ? {} : { boxes: "boxes-1" } } };
    }
    const other = command.op === "look" && apps.find(app => app !== terminal && [app.name, app.bundleID].includes(command.app!));
    if (other) return !mac.readable ? { ok: false, error: "slow" } : { ok: true, data: { app: other, window: { title: mac.title }, windows: [mac.title], elements: [...boxes(other.pid), ...mac.shows.map((label, index) => ({ id: `s${index}`, role: "AXStaticText", label, x: 0, y: 0.1, width: 0.8, height: 0.1 }))], truncated: false } };
    if (command.op === "look") return mac.readable ? { ok: true, data: { app: terminal, window: { title: mac.window }, windows: [mac.window, "Another"], elements: area(4_000), truncated: false } }
      : { ok: false, error: "no_window", message: mac.window };
    if (mac.closed && command.op === "open_app" && [terminal.name, terminal.bundleID].includes(command.app!)) Object.assign(mac, { closed: false, windows: [], front: crypto.randomUUID(), window: "ann — -zsh — 80×24", text: mac.fresh ?? "Last login: Tue Dec 29 09:41:00 on ttys003\nann@mac ~ % " });
    if (command.op === "open_app") { mac.unseen = 0; mac.app = apps.find(app => app.name === command.app || app.bundleID === command.app) ?? mac.app; for (const place of mac.places ?? []) if (place.app === mac.app.name) place.desk = place.asleep = false; return { ok: true, data: { app: mac.app } }; }
    if (command.op === "observe") return { ok: true, data: { app: mac.app, window: { title: mac.window }, display: { width: 1440, height: 900 }, elements: area(500), truncated: false, ...command.watchTerminal && mac.app === terminal && !(mac.unnamed && mac.unnamed-- > 0) ? { terminalTarget: mac.late && mac.late-- > 0 ? mac.windows.at(-1)?.id ?? mac.front : mac.front } : {} } };
    // As the Mac app does, the lock's new state follows its answer.
    if (command.op === "lock" && !isLocked && (mac.stuck || touched && opened !== "guarded")) return { ok: false, error: mac.stuck ? "not_locked" : "in_use" };
    // Typed on a device of theirs: it is theirs from then on.
    if (command.op === "unlock_with") { opened = undefined; openings++; isLocked = false; setTimeout(() => { if (!isLocked) mac.status(false); }, 10); return { ok: true }; }
    if (command.op === "unlock") { opened = command.guarded ? "guarded" : "plain"; openings++; touched = false; }
    if (command.op === "lock" && options.guards && !isLocked) { locksLater(() => mac.send({ type: "result", id: command.id, ok: true })); return undefined; }
    // The person asked for it, so it is theirs.
    if (command.op === "unlock_keep") { opened = undefined; return { ok: true }; }
    if (command.op === "unlock" || command.op === "lock") { const locks = isLocked = command.op === "lock"; setTimeout(() => { if (isLocked === locks) mac.status(locks); }, 10); return { ok: true, data: { locked: command.op === "lock" } }; }
    // All of a box is chosen, and goes with the next key.
    if (command.op === "act" && command.key === "ControlOrMeta+a") chosen = true;
    else if (command.op === "act" && command.key === "Backspace" && mac.app !== terminal) { if (!mac.sticks) mac.draft = chosen ? "" : mac.draft.slice(0, -1); chosen = false; }
    else if (command.op === "act") chosen = false;
    if (command.op === "act") { if (command.action === "type") { if (mac.app === terminal) mac.text += command.text; else mac.draft += command.text; } else if (command.key === "Enter" && mac.app !== terminal) mac.draft = "";
      // What stands at a shell's prompt goes with ⌃U and ⌃C.
      else if (mac.app === terminal && ["Control+u", "Control+c"].includes(command.key!)) mac.text = mac.text.replace(/^(\S+@\S+ \S+ [%$#] |❯ ).*$(?![\s\S])/m, "$1");
      else if (mac.app === terminal && ["ControlOrMeta+n", "ControlOrMeta+t"].includes(command.key!)) { if (!mac.single) {
        mac.windows.push({ id: mac.front, window: mac.window, text: mac.text });
        Object.assign(mac, { front: crypto.randomUUID(), window: "ann — -zsh — 80×24", text: mac.fresh ?? "Last login: Tue Dec 29 09:41:00 on ttys003\nann@mac ~ % " });
      } } else if (mac.app === terminal && command.key === "ControlOrMeta+w") { const next = mac.windows.pop(); Object.assign(mac, { front: next?.id ?? "", window: next?.window ?? "", text: next?.text ?? "" }); }
      // A click on the button sends what the box holds.
      else if (command.action === "click" && (command.element === "b1" || command.x === 0.9) && mac.app !== terminal) mac.draft = "";
      return { ok: true, data: { app: mac.app, window: { title: mac.window }, changed: true, ...mac.app === terminal ? {} : { focused: mac.mute ? null : { pid: mac.app.pid, role: "AXTextArea", label: "Message", value: mac.draft.slice(0, 200) } } } }; }
    return { ok: false, error: "failed", message: "Unknown command." };
  };
  socket.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    mac.messages.push(message);
    if (message.type !== "command") return;
    if (mac.called?.[message.app]) message.app = mac.called[message.app];
    // Refused at the moment of the key, nothing of it happens.
    if (message.op === "act" && !stands(message)) { mac.send({ type: "result", id: message.id, ok: false, error: "draft_changed" }); return; }
    mac.commands.push(message);
    mac.before?.();
    if (mac.hold === message.op) return;
    const numbered = mac.renumbered && message.op === "act" && message.element ? message.element.split("·") : undefined;
    if (numbered && numbered[1] !== String(numbers)) { mac.send({ type: "result", id: message.id, ok: false, error: "element_gone" }); return; }
    if (numbered) message.element = numbered[0];
    const reply = answer(message);
    if (mac.renumbered && message.op === "observe" && reply?.ok) { numbers++; const data = reply.data as { elements: { id: string }[] }; data.elements = data.elements.map(item => ({ ...item, id: `${item.id}·${numbers}` })); }
    if (reply) mac.send({ type: "result", id: message.id, ...reply });
  });
  await new Promise<void>((resolve, reject) => { socket.addEventListener("open", () => resolve()); socket.addEventListener("error", () => reject(new Error("The bridge was refused."))); });
  mac.send({ type: "hello", ...options.opened === undefined ? {} : { opened: options.opened }, version: 1, background: 1, drafts: 1, ...telling(), display: { width: 1440, height: 900 }, screen: true, accessibility: true, locked: options.locked === true, unlockSaved: options.unlockSaved === true });
  await f.until(async () => f.host.computer!.desktop, state => state.bridge && state.locked === (options.locked === true));
  return mac;
}
/** The Mac app does this one at once, and says so only after a while. */
export const slowly = (mac: Awaited<ReturnType<typeof macApp>>, id: string, milliseconds: number) => { const tell = mac.send; mac.send = value => { if ((value as { id?: string }).id !== id) return tell(value); mac.send = tell; setTimeout(() => tell(value), milliseconds); }; };

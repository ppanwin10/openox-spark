import { outputLimit, tail } from "./vm/coding";

/** Decision 0103: the commands the agent runs in a chat, kept in the Host's memory for the Run card: the latest request's, bounded, never written to disk, never sent to the model, a notice or the Inbox. */
export type CommandState = "waiting" | "queued" | "running" | "done" | "failed" | "stopped" | "timedOut";
export interface CommandEntry {
  id: string; purpose: string; folder: string; /** Decision 0108: the share it ran in, so that the Changes sheet can find the folder again. */ folderId: string; inside?: string; command: string; state: CommandState;
  askedAt: number; startedAt?: number; lastOutputAt?: number; endedAt?: number; exitCode?: number | null; signal?: string; durationMs?: number;
  /** The end of what it printed, at most the runner's 32 KB, as text; `cut` says that the start was left out. */
  output: string; cut: boolean;
}
/** `now` is the Host's clock when it answered, so that a screen with a different clock still counts minutes from the Host's own times. `total` (decision 0113) is how many commands the latest request ran: more than `commands` once it ran more than the Host keeps. */
export interface CommandsView { commands: CommandEntry[]; running: boolean; endedAt: number | null; now: number; total: number }
export interface CommandAsk { purpose: string; folder: string; folderId: string;
  /** Decision 0108: where that share's folder was then, so that a share taken away and another folder shared under the same id is not taken for it. */ folderPath: string; inside?: string; command: string }
export interface CommandEnd { exitCode: number | null; signal?: string; stopped?: boolean; timedOut?: boolean; durationMs: number; output: string; truncated: boolean }
/** What the runner tells as one command goes: asked (waiting for the person's card), then queued for a free place, started, printing and ended; or dropped when it never ran. */
export interface CommandHandle { queued(): void; started(): void; output(chunk: Buffer): void; ended(result: CommandEnd): void; dropped(): void }

const perRequest = 20, chatLimit = 5, throttleMs = 1_000;
/** Control characters other than newline and tab (C0, DEL and C1): the card shows text, not a terminal. */
const controls = /(?![\n\t])\p{Cc}/gu;
const clean = (text: string) => text.replace(controls, "");
const active = (state: CommandState) => state === "waiting" || state === "queued" || state === "running";

interface Held { entry: CommandEntry; path: string; chunks: Buffer[]; kept: number; total: number; text?: { output: string; cut: boolean } }
interface Chat { request: string; held: Held[]; endedAt: number | null;
  /** Decision 0113: how many commands the request asked for and how many of them failed or timed out, for the review card (`held` keeps only the last twenty). */
  count: number; failed: number;
  /** Decision 0111: where each repository the request's commands ran in stood just before its first command there: a commit's hash, or "empty" for a repository with no commit yet. Memory only, as the commands are. */
  bases: Map<string, string>;
  /** Decision 0113: the files git listed as not committed in each of those repositories just before the first command there, with their state, and when that was: what was already there is not the request's change. */
  dirty: Map<string, Dirty> }
/** The files that were not committed when a request's first command ran in a repository (a path and what git called it), and the time the Host looked. */
export interface Dirty { at: number; files: Map<string, string> }

export class CommandLog {
  private readonly chats = new Map<number, Chat>();
  private readonly told = new Map<number, { at: number; timer?: ReturnType<typeof setTimeout> }>();
  private states = 0;
  /** `changed` is told that a chat's commands changed, at most once a second for each chat. `now` is the clock (a test moves it on to see minutes pass). */
  private readonly changed: (chat: number) => void;
  private readonly now: () => number;
  constructor(changed: (chat: number) => void, now: () => number = Date.now) { this.changed = changed; this.now = now; }

  get size() { return this.chats.size; }
  has(chat: number) { return this.chats.has(chat); }

  ask(chat: number, request: string, info: CommandAsk): CommandHandle {
    let state = this.chats.get(chat);
    // The next request's first command replaces what the last one ran.
    if (!state || state.request !== request) state = { request, held: [], endedAt: null, count: 0, failed: 0, bases: new Map(), dirty: new Map() };
    state.endedAt = null;
    state.count += 1;
    this.chats.delete(chat);
    this.chats.set(chat, state);
    const entry: CommandEntry = { id: crypto.randomUUID(), purpose: info.purpose, folder: info.folder, folderId: info.folderId, ...info.inside ? { inside: info.inside } : {}, command: info.command, state: "waiting",
      askedAt: this.now(), output: "", cut: false };
    const held: Held = { entry, path: info.folderPath, chunks: [], kept: 0, total: 0 };
    state.held.push(held);
    if (state.held.length > perRequest) state.held.splice(0, state.held.length - perRequest);
    this.evict();
    this.tell(chat, true);
    const touch = (urgent: boolean) => { const current = this.chats.get(chat); if (current?.held.includes(held)) { this.chats.delete(chat); this.chats.set(chat, current); this.tell(chat, urgent); return current; } return undefined; };
    return {
      queued: () => { if (entry.state === "waiting") { entry.state = "queued"; touch(true); } },
      started: () => { if (entry.state === "waiting" || entry.state === "queued") { entry.state = "running"; entry.startedAt = entry.lastOutputAt = this.now(); touch(true); } },
      output: chunk => {
        if (entry.state !== "running") return;
        held.total += chunk.length; held.chunks.push(chunk); held.kept += chunk.length;
        while (held.kept - held.chunks[0]!.length >= outputLimit && held.chunks.length > 1) held.kept -= held.chunks.shift()!.length;
        held.text = undefined;
        entry.lastOutputAt = this.now();
        touch(false);
      },
      ended: result => {
        if (!active(entry.state)) return;
        entry.state = result.stopped ? "stopped" : result.timedOut ? "timedOut" : result.exitCode === 0 ? "done" : "failed";
        const live = this.chats.get(chat);
        if (live?.held.includes(held) && (entry.state === "failed" || entry.state === "timedOut")) live.failed += 1;
        entry.endedAt = this.now();
        entry.exitCode = result.exitCode;
        if (result.signal) entry.signal = result.signal;
        entry.durationMs = result.durationMs;
        // What the model was given is what the card ends with.
        held.text = { output: clean(result.output), cut: result.truncated };
        held.chunks = []; held.kept = 0;
        touch(true);
      },
      dropped: () => {
        const current = this.chats.get(chat);
        if (!current || !active(entry.state)) return;
        if (current.held.includes(held)) current.count -= 1;
        current.held = current.held.filter(item => item !== held);
        // A chat left with nothing to show is told too, or its screens would keep the last state they read.
        if (!current.held.length) { this.chats.delete(chat); this.untell(chat); this.states += 1; this.changed(chat); } else this.tell(chat, true);
      },
    };
  }

  /** The request ended: the card is let go two minutes later by the screen. A command that somehow still looks active is marked stopped, so that nothing shows as running for ever. */
  requestEnded(chat: number, request: string) {
    const state = this.chats.get(chat);
    if (!state || state.request !== request) return;
    for (const { entry } of state.held) if (active(entry.state)) { entry.state = "stopped"; entry.endedAt = this.now(); }
    state.endedAt = this.now();
    this.tell(chat, true);
  }

  list(chat: number): CommandsView {
    const state = this.chats.get(chat);
    if (!state) return { commands: [], running: false, endedAt: null, now: this.now(), total: 0 };
    const commands = state.held.map(held => {
      if (!held.text) {
        const { output, truncated } = tail(held.chunks, held.total);
        held.text = { output: clean(output), cut: truncated };
      }
      return { ...held.entry, output: held.text.output, cut: held.text.cut };
    });
    return { commands, running: commands.some(entry => entry.state === "running" || entry.state === "queued"), endedAt: state.endedAt, now: this.now(), total: state.count };
  }

  /** Decision 0113: what the request's commands came to, for the review card: how many were asked for, how many failed or timed out, and the last one. Nothing for a request that is no longer the chat's latest. */
  summary(chat: number, request: string) {
    const state = this.chats.get(chat);
    if (!state || state.request !== request) return { total: 0, failed: 0 };
    const last = state.held.at(-1)?.entry;
    return { total: state.count, failed: state.failed, ...last ? { last: { purpose: last.purpose, state: last.state, ...last.exitCode !== undefined ? { exitCode: last.exitCode } : {} } } : {} };
  }

  forget(chat: number) { this.chats.delete(chat); this.untell(chat); }
  /** Decision 0118: tells the screens that show a chat's commands to read them again, as something beside the commands has changed (an approval for the chat). */
  refresh(chat: number) { this.tell(chat, true); }
  /** Decision 0108: the shared folders the latest request's commands ran in (by share id, with the name the card shows and where the share's folder was), in the order they first ran. A share's id is
   * free again once it is taken away, so the place is the latest command's: an older command's would be the share that is gone. */
  folders(chat: number) {
    const seen = new Map<string, { name: string; path: string }>();
    for (const { entry, path } of this.chats.get(chat)?.held ?? []) seen.set(entry.folderId, { name: entry.folder, path });
    return [...seen].map(([id, place]) => ({ id, ...place }));
  }
  /** How many changes of state (a command asked, queued, started, ended or dropped, a request ended) there have been, so that a reading made before one can be told from one made after it. */
  get version() { return this.states; }
  /** Decision 0111: the folders (a share and the folder inside it, as given for the command) the latest request's commands ran in, in the order they first ran, each pair once. */
  repos(chat: number) {
    const seen = new Map<string, { id: string; name: string; path: string; cwd: string }>();
    for (const { entry, path } of this.chats.get(chat)?.held ?? []) {
      const cwd = entry.inside ?? "";
      seen.set(`${entry.folderId}\0${cwd}`, { id: entry.folderId, name: entry.folder, path, cwd });
    }
    return [...seen.values()];
  }
  /** Decision 0111: where a repository stood when the latest request's first command ran in it (see `Chat.bases`); the first reading for a request is kept, and one for a request that is no longer the chat's latest is not. */
  base(chat: number, key: string) { return this.chats.get(chat)?.bases.get(key); }
  setBase(chat: number, request: string, key: string, value: string) {
    const state = this.chats.get(chat);
    if (state && state.request === request && !state.bases.has(key)) state.bases.set(key, value);
  }
  /** Decision 0113: the files that were not committed when the latest request's first command ran in a repository (see `Chat.dirty`); kept in the same way as the base. */
  dirty(chat: number, key: string) { return this.chats.get(chat)?.dirty.get(key); }
  setDirty(chat: number, request: string, key: string, value: Dirty) {
    const state = this.chats.get(chat);
    if (state && state.request === request && !state.dirty.has(key)) state.dirty.set(key, value);
  }
  clear() { for (const chat of [...this.told.keys()]) this.untell(chat); this.chats.clear(); }

  /** The chats it keeps are the five used most recently; one with a command still waiting, queued or running is not let go. */
  private evict() {
    for (const [chat, state] of this.chats) {
      if (this.chats.size <= chatLimit) return;
      if (state.held.some(held => active(held.entry.state))) continue;
      this.chats.delete(chat);
      this.untell(chat);
    }
  }

  /** A change of state (a command asked, queued, started, ended) is told at once; what a command prints is told at most once a second: the first at once, and one more at the end of the second if anything changed meanwhile. */
  private tell(chat: number, urgent = false) {
    if (urgent) this.states += 1;
    const mark = this.told.get(chat) ?? { at: 0 };
    this.told.set(chat, mark);
    const wait = mark.at + throttleMs - this.now();
    if (urgent || wait <= 0) {
      // A telling that was waiting for the end of the second is not needed now: this one is it.
      if (mark.timer) { clearTimeout(mark.timer); mark.timer = undefined; }
      mark.at = this.now(); this.changed(chat); return;
    }
    if (mark.timer) return;
    mark.timer = setTimeout(() => { mark.timer = undefined; mark.at = this.now(); this.changed(chat); }, wait);
    mark.timer.unref?.();
  }
  private untell(chat: number) {
    const mark = this.told.get(chat);
    if (mark?.timer) clearTimeout(mark.timer);
    this.told.delete(chat);
  }
}

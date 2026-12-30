import { readFile } from "node:fs/promises";
import { writeJSON } from "./config";

/** `look` and `step`: work beside the chats. `request`: a step of what the person has asked for. `asked`: they asked for the Mac itself to be unlocked. `device`: they unlocked it from a device of theirs. */
export type UnlockFor = "look" | "step" | "request" | "asked" | "device";
/** `touched`: locked at once, as someone touched it. `kept`: left open because they asked for it. `theirs`: left to whoever was using it. `open`: it can't be locked, so far. `passed`: it stayed open for what is on record next. */
export type UnlockEnd = "locked" | "touched" | "kept" | "theirs" | "open" | "passed";
/** `name`: the task or the device. `chat`: the one they asked in; its name isn't kept here, since a chat is often called by its first words, and may be deleted. `temporary`: a conversation that isn't kept, so neither are the titles of its windows. `saw`: the apps and windows used there, and `more` than that. */
export interface Unlock { at: number; for: UnlockFor; name: string; chat?: number; mainChat?: true; temporary?: true; saw: { app: string; title?: string }[]; more?: true; until?: number; end?: UnlockEnd }
export type UnlockedFor = Pick<Unlock, "for" | "name" | "chat" | "mainChat" | "temporary">;

const most = 200, windows = 8, ofOne = 3;
const purposes = ["look", "step", "request", "asked", "device"], ends = ["locked", "touched", "kept", "theirs", "open", "passed"];
const same = (row: UnlockedFor, what: UnlockedFor) => row.for === what.for && row.name === what.name && row.chat === what.chat;
const valid = (row: Unlock) => !!row && Number.isFinite(row.at) && purposes.includes(row.for) && typeof row.name === "string" && (row.chat === undefined || Number.isSafeInteger(row.chat)) && Array.isArray(row.saw) && row.saw.every(item => typeof item?.app === "string")
  && (row.until === undefined || Number.isFinite(row.until)) && (row.end === undefined || ends.includes(row.end));

/** Decision 0309: every time this Mac was unlocked through OpenOx. It stays on this computer, beside the Profile's content, so a reset has to clear it. */
export class Unlocks {
  private rows: Unlock[];
  /** The Mac app has been away while one was open. It locks the Mac by itself then, and nobody knows when. */
  private lost: boolean;
  private writing: Promise<void> = Promise.resolve();
  private readonly path: string;
  private readonly report: (error: unknown) => void;
  private constructor(path: string, rows: Unlock[], report: (error: unknown) => void) { this.path = path; this.rows = rows; this.report = report; this.lost = !!this.current; }

  static async open(path: string, report: (error: unknown) => void = () => {}) {
    let rows: Unlock[] = [];
    try {
      const stored = JSON.parse(await readFile(path, "utf8")) as { version?: unknown; unlocks?: unknown };
      if (stored?.version === 1 && Array.isArray(stored.unlocks)) rows = (stored.unlocks as Unlock[]).filter(valid);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") report(error); }
    return new Unlocks(path, rows, report);
  }

  /** The one that is still open. */
  private get current() { const last = this.rows.at(-1); return last && (last.end === undefined || last.end === "open") ? last : undefined; }
  begin(what: UnlockedFor, at = Date.now()) {
    this.lost = false;
    this.rows.push({ at, ...what, saw: [] });
    if (this.rows.length > most) this.rows.shift();
    this.save();
  }
  /** It is open, and used for this now. */
  goesOn(what: UnlockedFor, at = Date.now()) {
    const row = this.current;
    if (!row || same(row, what)) return;
    this.end("passed", at);
    this.begin(what, at);
  }
  saw(app: string, title?: string, what?: UnlockedFor) {
    // What was opened for a look may be somebody else's by the time that has read its window.
    const row = !what ? this.current : this.rows.findLast(row => same(row, what) && (row.end === undefined || row.end === "open" || row.end === "passed" && Date.now() - row.until! < 60_000)), window = !row || row.temporary ? undefined : title?.trim().slice(0, 200) || undefined;
    if (!row || row.saw.some(item => item.app === app && (!window || item.title === window))) return;
    // An app is opened before its window is read.
    const bare = row.saw.find(item => item.app === app && !item.title);
    if (bare) bare.title = window;
    else if (row.saw.length < windows && row.saw.filter(item => item.app === app).length < ofOne) row.saw.push({ app, ...window ? { title: window } : {} });
    else if (row.more) return;
    else row.more = true;
    this.save();
  }
  end(how: UnlockEnd, at = Date.now()) {
    const row = this.current;
    if (!row || row.end === how) return;
    row.end = how;
    if (how !== "open") { if (!this.lost) row.until = at; this.lost = false; }
    this.save();
  }
  /** The Mac app is gone. */
  away() { this.lost = !!this.current; }
  /** It is back. `open`: with the Mac as OpenOx had left it. Otherwise the next lock ends the entry. */
  back(open: boolean) { if (open) this.lost = false; }
  /** The newest first. What is theirs has no length: how long they used it isn't on record. */
  list() {
    return this.rows.map(({ at, until, ...row }, index) => ({ at: new Date(at).toISOString(), ...row, ...this.lost && index === this.rows.length - 1 && !row.end ? { end: "locked" as const } : {},
      ...until === undefined || row.end === "kept" || row.end === "theirs" ? {} : { seconds: Math.round((until - at) / 100) / 10 } })).reverse();
  }
  /** An edited message puts another chat in the place of the one it was asked in. */
  moved(from: number, to: number) {
    const theirs = this.rows.filter(row => row.chat === from);
    for (const row of theirs) row.chat = to;
    if (theirs.length) this.save();
  }
  async clear() { this.rows = []; this.lost = false; this.save(); await this.flush(); }
  async flush() { await this.writing; }
  private save() { this.writing = this.writing.then(() => writeJSON(this.path, { version: 1, unlocks: this.rows })).catch(this.report); }
}

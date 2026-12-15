import { randomUUID } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";

/** Decision 0105, step 2 (slice 2a): what a device that was away reads again: each thing that changed after its number, with the number of its latest
 * change, or everything (another log, or a number the log can't vouch for). */
export type CatchUp = { log: string; seq: number; changed: [string, number][] } | { log: string; seq: number; reload: true };

const keepFor = 30 * 24 * 60 * 60 * 1_000;
/** More things changed than this since a device's number: reading everything is cheaper. */
const mostChanged = 1_000;
const mostKeys = 100_000;
const saveAfter = 1_000;

/** What an event changes: a chat (or its run card) by its number, any other kind by its name. A reply being written (`stream`), the computer's power and
 * readiness (`host`) and a reset (`content`, which starts a new log) aren't changes a device reads again. Decision 0107 (2d-1): a Space's data written names
 * each Space granted its data file (`library:<id>`, one change each), so a device reads again only theirs. */
export function changeKey(event: { type: string; id?: unknown; conversationId?: unknown; space?: unknown }) {
  if (event.type === "stream" || event.type === "host" || event.type === "content") return undefined;
  if (event.type === "conversation") return Number.isSafeInteger(event.id) ? `conversation:${event.id}` : undefined;
  if (event.type === "commands") return Number.isSafeInteger(event.conversationId) ? `commands:${event.conversationId}` : undefined;
  if (event.type === "library" && typeof event.space === "string" && /^[A-Za-z0-9-]{1,64}$/.test(event.space)) return `library:${event.space}`;
  return /^[A-Za-z]{1,40}$/.test(event.type) ? event.type : undefined;
}

/**
 * Decision 0105, step 2 (slice 2a, OPENOX_CHANGE_FEED): the workspace's change log. Each change gets the next number as its event is sent, and the log
 * keeps, for each thing that changed, the number of its latest change and when, for 30 days. A file beside host.json keeps it across restarts. A log the
 * Host didn't close (it died) may have handed out numbers it never kept, so the next start begins a new one, and every device reads everything once.
 */
export class ChangeLog {
  private log: string = randomUUID();
  private seq = 0;
  /** The highest number dropped: a device whose number is below it may have missed a change. */
  private floor = 0;
  /** The workspace's content epoch (decision 0081) the log was made under. */
  private epoch: number | undefined;
  /** What the Host's settings said (as a mark) when devices last read them, or when it last started with this log. */
  private settings: string | undefined;
  /** This log goes on from one kept before, so devices may hold its numbers. */
  private continued = false;
  /** In number order: a change moves its key to the end. */
  private readonly keys = new Map<string, { seq: number; at: number }>();
  private saving: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  private readonly file: string;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  private readonly now: () => number;
  private constructor(file: string, profile: string, warn: (message: string) => void, now: () => number) {
    this.file = file;
    this.profile = profile;
    this.warn = warn;
    this.now = now;
  }

  static async open(file: string, profile: string, warn: (message: string) => void, now: () => number = Date.now) {
    const changes = new ChangeLog(file, profile, warn, now);
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null);
    let stored: any;
    try { stored = raw ? JSON.parse(raw) : undefined; } catch {}
    const valid = stored?.format === 1 && stored.profile === profile && typeof stored.log === "string" && /^[0-9a-f-]{36}$/.test(stored.log)
      && Number.isSafeInteger(stored.seq) && stored.seq >= 0 && Number.isSafeInteger(stored.floor) && stored.floor >= 0 && stored.floor <= stored.seq
      && stored.keys !== null && typeof stored.keys === "object" && !Array.isArray(stored.keys);
    if (valid && stored.clean === true) {
      changes.log = stored.log;
      changes.seq = stored.seq;
      changes.floor = stored.floor;
      if (Number.isSafeInteger(stored.epoch)) changes.epoch = stored.epoch;
      if (typeof stored.settings === "string") changes.settings = stored.settings;
      changes.continued = true;
      const entries: [string, { seq: number; at: number }][] = [];
      for (const [key, value] of Object.entries(stored.keys as Record<string, unknown>)) {
        if (Array.isArray(value) && Number.isSafeInteger(value[0]) && value[0] > stored.floor && value[0] <= stored.seq && Number.isFinite(value[1])) {
          entries.push([key, { seq: value[0], at: value[1] }]);
        }
      }
      for (const [key, entry] of entries.sort((a, b) => a[1].seq - b[1].seq)) changes.keys.set(key, entry);
    } else if (raw !== undefined) {
      warn(valid ? "the change log wasn't closed, so a new one starts and every device reads everything once" : `the change log (${file}) could not be read, so a new one starts`);
    }
    changes.prune();
    // Until it's closed, the file says it's open: a Host that dies leaves it so.
    changes.persist(false);
    return changes;
  }

  /** With the gate off no log is kept, so one turned on later starts afresh. */
  static async remove(file: string) { await rm(file, { force: true }).catch(() => {}); }

  /** The number this change gets. */
  record(key: string) {
    const seq = ++this.seq;
    this.keys.delete(key);
    this.keys.set(key, { seq, at: this.now() });
    if (this.keys.size > mostKeys) this.prune();
    // A number handed out after the log was closed is never kept: the file says it's open, so the next start begins a new log.
    if (this.closed) this.persist(false);
    else this.timer ??= setTimeout(() => { this.timer = undefined; this.persist(false); }, saveAfter);
    return seq;
  }

  get current() { return { log: this.log, seq: this.seq }; }

  /** What changed after number `seq` of log `log`, or that the device reads everything: another log, a number below the floor or ahead of this log, or
   * too many changes to be worth reading one by one. */
  since(log: string | undefined, seq: number | undefined): CatchUp {
    this.prune();
    const everything = { log: this.log, seq: this.seq, reload: true as const };
    if (log !== this.log || seq === undefined || !Number.isSafeInteger(seq) || seq < this.floor || seq > this.seq) return everything;
    const changed: [string, number][] = [];
    for (const [key, entry] of this.keys) {
      if (entry.seq <= seq) continue;
      changed.push([key, entry.seq]);
      if (changed.length > mostChanged) return everything;
    }
    return { log: this.log, seq: this.seq, changed };
  }

  /** The Host's settings as it starts. Saying something else than devices last read (a gate turned on or off, an update that changed its features or
   * models), they changed: a device catching up reads them again, as after a `settings` event, so a gate turned off (the copy's) is heard without reading
   * everything. A brand-new log's first settings are numbered for no one: no device holds its numbers yet. */
  settingsAt(mark: string) {
    if (this.settings === mark) return;
    const heard = this.continued || this.settings !== undefined;
    this.settings = mark;
    if (heard) this.record("settings");
    else this.persist(false);
  }

  /** The settings a device was just sent: what devices last read, which the next start compares its own with (so a change made while running, which its
   * own event numbered, isn't numbered again then). */
  settingsSent(mark: string) {
    if (this.settings === mark || this.closed) return;
    this.settings = mark;
    this.timer ??= setTimeout(() => { this.timer = undefined; this.persist(false); }, saveAfter);
  }

  /** The workspace's content epoch now: a log made under another one belongs to a workspace a reset erased, so a new one starts, whether or not a
   * `content` event said so (a reset finished at start, or one whose resume failed). */
  contentEpoch(epoch: number) {
    if (this.epoch === epoch) return;
    const known = this.epoch !== undefined;
    this.epoch = epoch;
    if (known) this.reset();
    else this.persist(false);
  }

  /** A reset: the workspace starts again, and so does its log. */
  reset() {
    this.log = randomUUID();
    this.seq = 0;
    this.floor = 0;
    this.keys.clear();
    this.persist(false);
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.persist(true);
    await this.saving;
  }

  flush() { return this.saving; }

  private prune() {
    const oldest = this.now() - keepFor;
    for (const [key, entry] of this.keys) {
      if (entry.at >= oldest && this.keys.size <= mostKeys) continue;
      this.keys.delete(key);
      this.floor = Math.max(this.floor, entry.seq);
    }
  }

  private persist(clean: boolean) {
    const file = this.file, body = JSON.stringify({ format: 1, profile: this.profile, log: this.log, seq: this.seq, floor: this.floor, epoch: this.epoch, settings: this.settings, clean,
      keys: Object.fromEntries([...this.keys].map(([key, entry]) => [key, [entry.seq, entry.at]])) });
    this.saving = this.saving.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    }).catch(error => this.warn(`the change log could not be saved: ${error instanceof Error ? error.message : String(error)}`));
  }
}

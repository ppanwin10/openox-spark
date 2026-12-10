import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";

/** Decision 0100: a request the person made that is working, and the last time it was seen working. */
export interface ActiveRun { chat: number; request: string; began: number; seen: number }

/**
 * The requests the person made that are working, kept in a small file beside host.json. A request that ends (it finished, failed or was stopped) takes its record away; a Host that closes
 * or dies while one works leaves it, and the next start says so in that chat. The file only decides whether to say a word, so one that cannot be read is replaced, with a warning.
 */
export class ActiveRuns {
  private runs: ActiveRun[] = [];
  /** What an earlier Host left behind, read when this one opened. */
  readonly left: ActiveRun[] = [];
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string | undefined;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  private constructor(file: string | undefined, profile: string, warn: (message: string) => void) {
    this.file = file;
    this.profile = profile;
    this.warn = warn;
  }

  /** Nothing is read or written: with the gate off no record is kept. */
  static unused() { return new ActiveRuns(undefined, "", () => {}); }

  static async open(file: string, profile: string, warn: (message: string) => void) {
    const records = new ActiveRuns(file, profile, warn);
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null);
    if (raw === undefined) return records;
    let stored: any;
    try { if (raw === null) throw new Error("it could not be read"); stored = JSON.parse(raw); }
    catch (error) {
      warn(`the record of active runs (${file}) could not be read, so it is replaced: ${error instanceof Error ? error.message : String(error)}`);
      records.persist();
      return records;
    }
    // Chat numbers belong to one Profile; another Profile's records mean nothing here.
    if (stored?.format === 1 && stored.profile === profile && Array.isArray(stored.runs)) {
      for (const run of stored.runs) {
        const valid = run && typeof run === "object" && Number.isSafeInteger(run.chat) && run.chat >= 0 && typeof run.request === "string" && run.request.length > 0 && run.request.length <= 100
          && Number.isFinite(run.began) && Number.isFinite(run.seen);
        if (valid && records.left.length < 1_000) records.left.push({ chat: run.chat, request: run.request, began: run.began, seen: run.seen });
      }
    }
    return records;
  }

  /** What was left behind is dealt with: the file holds only what works now. */
  forgetLeft() {
    if (!this.left.length) return;
    this.left.length = 0;
    this.persist();
  }

  begin(chat: number, request: string, now: number) {
    this.runs = [...this.runs.filter(run => run.request !== request), { chat, request, began: now, seen: now }];
    this.persist();
  }

  end(request: string) {
    if (!this.runs.some(run => run.request === request)) return;
    this.runs = this.runs.filter(run => run.request !== request);
    this.persist();
  }

  /** Each beat the working requests are seen again, so that the line after an interruption can say when. */
  beat(now: number) {
    if (!this.runs.length) return;
    this.runs = this.runs.map(run => ({ ...run, seen: now }));
    this.persist();
  }

  working() { return this.runs.length; }

  /** The requests that are working now. */
  list(): readonly ActiveRun[] { return this.runs; }

  /** Data controls › Reset: nothing is kept, and the file goes. */
  async clear() {
    this.runs = [];
    this.left.length = 0;
    if (!this.file) return;
    const file = this.file;
    this.saving = this.saving.then(() => rm(file, { force: true })).catch(error => this.warn(`the record of active runs could not be removed: ${error instanceof Error ? error.message : String(error)}`));
    await this.saving;
  }

  flush() { return this.saving; }

  private persist() {
    if (!this.file) return;
    const file = this.file, body = JSON.stringify({ format: 1, profile: this.profile, runs: this.runs });
    this.saving = this.saving.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    }).catch(error => this.warn(`the record of active runs could not be saved: ${error instanceof Error ? error.message : String(error)}`));
  }
}

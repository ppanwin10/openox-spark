import { chmod, readFile, rename, writeFile } from "node:fs/promises";

/** A guard on memory only: marks are made for chats that exist, so this is far above what a person has. */
const most = 100_000;

/** Decision 0084: the chats whose work came through the relay, where the agent may not use the computer (unless the screen gate is on), and the tasks the relay wrote, whose runs are relay
 * work in whatever chat they run. A chat is marked by what the person sends there through the relay and made their own again by a message they send at home; a chat made from a marked
 * one starts marked. Kept in a small file, so a restart does not hand a relay chat back to the computer while the schedules in it go on. A file that cannot be read is not read as an
 * empty one: `damaged` is set, nothing is written over it, and the relay does not start until a person has looked at it. */
export class RelayChats {
  private readonly ids = new Set<number>();
  private readonly tasks = new Set<string>();
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string | undefined;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  /** The record is there and could not be read. */
  damaged = false;
  private constructor(file: string | undefined, profile: string, warn: (message: string) => void) {
    this.file = file;
    this.profile = profile;
    this.warn = warn;
  }

  /** Nothing is read or written: with remote access off no chat comes through the relay. */
  static unused() { return new RelayChats(undefined, "", () => {}); }

  static async open(file: string, profile: string, warn: (message: string) => void) {
    const marks = new RelayChats(file, profile, warn);
    const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? undefined : null);
    if (raw === undefined) return marks;
    let stored: any;
    try { if (raw === null) throw new Error("it could not be read"); stored = JSON.parse(raw); }
    catch (error) {
      marks.damaged = true;
      warn(`the record of the chats that came through the relay (${file}) is damaged, so the relay stays off until it is looked at: ${error instanceof Error ? error.message : String(error)}`);
      return marks;
    }
    // Chat numbers belong to one Profile; another Profile's marks mean nothing here.
    if ((stored?.format === 1 || stored?.format === 2) && stored.profile === profile) {
      if (Array.isArray(stored.chats)) for (const id of stored.chats) if (Number.isSafeInteger(id)) marks.ids.add(id);
      if (Array.isArray(stored.schedules)) for (const id of stored.schedules) if (typeof id === "string" && id.length <= 100) marks.tasks.add(id);
    }
    return marks;
  }

  has(id: number) { return this.ids.has(id); }
  count() { return this.ids.size; }

  add(id: number) {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    while (this.ids.size > most) this.ids.delete(this.ids.values().next().value!);
    this.persist();
  }

  delete(id: number) {
    if (this.ids.delete(id)) this.persist();
  }

  /** A chat made from another one, or on its behalf, starts as that one is. */
  inherit(from: number, to: number) {
    if (this.ids.has(from)) this.add(to);
  }

  /** A task the relay wrote (or changed): what it starts is relay work, however it is run. */
  hasTask(id: string) { return this.tasks.has(id); }
  addTask(id: string) {
    if (this.tasks.has(id)) return;
    this.tasks.add(id);
    while (this.tasks.size > most) this.tasks.delete(this.tasks.values().next().value!);
    this.persist();
  }
  deleteTask(id: string) {
    if (this.tasks.delete(id)) this.persist();
  }

  flush() { return this.saving; }

  private persist() {
    if (!this.file || this.damaged) return;
    const file = this.file, body = JSON.stringify({ format: 2, profile: this.profile, chats: [...this.ids], schedules: [...this.tasks] });
    this.saving = this.saving.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    }).catch(error => this.warn(`the chats that came through the relay could not be saved: ${error instanceof Error ? error.message : String(error)}`));
  }
}

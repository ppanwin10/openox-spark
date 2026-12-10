import { chmod, readFile, rename, writeFile } from "node:fs/promises";

const most = 5_000;

/** Decision 0084: the chats whose work came through the relay, where the agent may not use the computer (unless the screen gate is on). A chat is marked by what the person sends there
 * through the relay and made their own again by a message they send at home; a chat made from a marked one starts marked. Kept in a small file, so a restart does not hand a relay
 * chat back to the computer while the schedules in it go on. */
export class RelayChats {
  private readonly ids = new Set<number>();
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string | undefined;
  private readonly profile: string;
  private readonly warn: (message: string) => void;
  private constructor(file: string | undefined, profile: string, warn: (message: string) => void) {
    this.file = file;
    this.profile = profile;
    this.warn = warn;
  }

  /** Nothing is read or written: with remote access off no chat comes through the relay. */
  static unused() { return new RelayChats(undefined, "", () => {}); }

  static async open(file: string, profile: string, warn: (message: string) => void) {
    const marks = new RelayChats(file, profile, warn);
    const stored = await readFile(file, "utf8").then(JSON.parse, () => undefined);
    // Chat numbers belong to one Profile; another Profile's marks mean nothing here.
    if (stored?.format === 1 && stored.profile === profile && Array.isArray(stored.chats)) for (const id of stored.chats) if (Number.isSafeInteger(id)) marks.ids.add(id);
    return marks;
  }

  has(id: number) { return this.ids.has(id); }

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

  flush() { return this.saving; }

  private persist() {
    if (!this.file) return;
    const file = this.file, body = JSON.stringify({ format: 1, profile: this.profile, chats: [...this.ids] });
    this.saving = this.saving.then(async () => {
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, body, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    }).catch(error => this.warn(`the chats that came through the relay could not be saved: ${error instanceof Error ? error.message : String(error)}`));
  }
}

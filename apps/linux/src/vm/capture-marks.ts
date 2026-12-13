import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { contentState, resetSource, syncContentState } from "./content-state";

/**
 * Decision 0113 §5: the Host's mark on a picture it took (ox.code.capture). The marks are kept here, outside the shared folder and the chat's, one for each picture: where it is, a hash of its
 * bytes, the request that took it, the page it came from, when and at which commit. A picture counts as seen working only while its bytes are the ones that were saved, so a picture the agent
 * drew, or saved over a capture, has no mark. The marks name pages and commits of the chats they belong to, so Data controls treats the file as content: exported with the rest, cleared by Reset.
 */
export type CaptureMark = { chat: number; request: string; path: string; sha: string; share: string; page: string; at: number; commit?: string; problems?: number };
const kept = 500;

export const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
/** The most a picture may be (the capture refuses a larger one), so what is read back to check a hash is bounded too. */
export const pictureLimit = 5 * 1024 * 1024;
/** Where the Host saves a picture: in the chat's own folder, under a name of letters, digits and hyphens with the moment it was taken. */
export const pictureFile = (chat: number, path: string) => new RegExp(`^conversations/${chat}/capture-[A-Za-z0-9-]{1,41}-\\d{17}\\.png$`).test(path);

export class CaptureMarks {
  private static readonly all = new Map<string, CaptureMarks>();
  static for(state: string) {
    const known = CaptureMarks.all.get(state) ?? new CaptureMarks(join(state, "captures.json"));
    CaptureMarks.all.set(state, known);
    return known;
  }
  private marks: CaptureMark[] | undefined;
  private writing: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  private constructor(file: string) { this.file = file; }

  private async load() {
    // A file that cannot be read or is not the marks is no marks: the next picture starts it again.
    this.marks ??= await readFile(this.file, "utf8").then(text => { const found = JSON.parse(text) as unknown; return Array.isArray(found) ? (found as CaptureMark[]).filter(mark => mark && typeof mark.path === "string" && typeof mark.sha === "string" && typeof mark.request === "string") : []; }).catch(() => []);
    return this.marks;
  }
  /** Writes the marks as they are now, whole and in one step, after any write already under way. */
  private async save(marks: CaptureMark[]) {
    const write = this.writing.catch(() => {}).then(async () => {
      await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.file}.${crypto.randomUUID()}`;
      await writeFile(temporary, JSON.stringify(marks), { mode: 0o600 });
      await rename(temporary, this.file);
    });
    this.writing = write;
    await write;
  }
  /** Keeps the mark of a picture just saved (the oldest go beyond 500). */
  async record(mark: CaptureMark) {
    const marks = await this.load();
    marks.push(mark);
    if (marks.length > kept) marks.splice(0, marks.length - kept);
    await this.save(marks);
  }
  /** Data controls: the file, for the export and for the hash Reset is confirmed against. */
  async contentSnapshot() {
    await this.writing.catch(() => {});
    const file = await contentState(this.file);
    return { data: {}, files: file ? [{ path: "vm/state/captures.json", data: file.data }] : [] };
  }
  /** Data controls: Reset clears the marks, if the file is as it was when Reset was confirmed. A Reset that is run again after it was interrupted (recovery runs every module's hook again with the hash it was confirmed with) finds the marks already cleared: that is the same Reset, not a change. */
  async resetContent(expected: string | null | undefined) {
    await this.writing.catch(() => {});
    const file = await contentState(this.file);
    resetSource(file, expected, !file || (await this.load()).length === 0);
    this.marks = [];
    if (file) { await this.save([]); await syncContentState(this.file); }
  }
  /** The pictures a request of this chat took that are still as they were saved, newest first. `read` gives a file's bytes (nothing when there is none). */
  async seen(chat: number, request: string, read: (path: string) => Promise<Uint8Array | undefined>, most = 4): Promise<CaptureMark[]> {
    const found: CaptureMark[] = [];
    for (const mark of [...await this.load()].reverse()) {
      if (found.length >= most) break;
      if (mark.chat !== chat || mark.request !== request) continue;
      if (await read(mark.path).then(bytes => !!bytes && hashOf(bytes) === mark.sha, () => false)) found.push(mark);
    }
    return found;
  }
}

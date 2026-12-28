import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const whole = (path: string) => path.replace(/^~(?=\/|$)/, homedir()), kept = 7 * 86_400_000;
/** Whether something is there, and whether that is a folder. What can't be looked at counts as there. */
export const standing = (path: string): false | "file" | "folder" => {
  try { return statSync(whole(path)).isDirectory() ? "folder" : "file"; } catch (error) { return /^(?:ENOENT|ENOTDIR)$/.test((error as NodeJS.ErrnoException).code ?? "") ? false : "file"; }
};
/** Folders whose content is by nature from elsewhere. */
export const passing = (path: string) => /^(?:(?:\/private)?\/tmp|(?:\/private)?\/var\/folders|~\/Downloads|~\/\.Trash|~\/Library\/Caches|\/Volumes)(?:\/|$)/.test(path);

/** Decision 0298: the folders into which the agent brought something from elsewhere (a clone, a download, what was unpacked), so that running what is in one asks once, also in a later request.
 * It is kept with the Host's own data and not with the person's content: a Reset takes stock of that, and refuses what it doesn't know. */
export class Brought {
  private readonly file: string;
  private kept: Record<string, number> = {};
  /** `data`: the Host's folder; without one it is only kept while this lasts. */
  constructor(data: string | undefined) { this.file = data ? join(data, "brought.json") : ""; }
  forget() { this.kept = {}; if (this.file) rmSync(this.file, { force: true }); }
  private read(): Record<string, number> {
    try { const found = this.file ? JSON.parse(readFileSync(this.file, "utf8")) as Record<string, number> : this.kept; return Object.fromEntries(Object.entries(found).filter(([, at]) => typeof at === "number" && at > Date.now() - kept)); } catch { return {}; }
  }
  private write(found: Record<string, number>) {
    if (!this.file) { this.kept = found; return; }
    try { writeFileSync(`${this.file}.new`, JSON.stringify(Object.fromEntries(Object.entries(found).toSorted((a, b) => b[1] - a[1]).slice(0, 200))), { mode: 0o600 }); renameSync(`${this.file}.new`, this.file); } catch {}
  }
  add(folders: readonly string[]) { if (folders.length) this.write({ ...this.read(), ...Object.fromEntries(folders.map(folder => [whole(folder), Date.now()])) }); }
  /** Something was brought into this folder, one inside it or one it is in; not into the person's whole home folder, which holds everything. */
  private near(folder: string) { const at = whole(folder); return Object.keys(this.read()).filter(other => other === at || other.startsWith(`${at}/`) || at.startsWith(`${other}/`) && other !== homedir()); }
  has(folder: string) { return this.near(folder).length > 0; }
  /** The person said that what is in it may run. */
  settle(folder: string) { const gone = new Set(this.near(folder)); if (gone.size) this.write(Object.fromEntries(Object.entries(this.read()).filter(([path]) => !gone.has(path)))); }
}

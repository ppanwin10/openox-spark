import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { claimSimulator } from "./simulator-claim";

const hour = 60 * 60_000, day = 24 * hour;
/** `sizes`: how much it took after each use, the newest last. `measuredAt`: when `bytes` was last read. `emptied`: nothing is in it since it was cleared. */
export interface Item { what: string; path?: string; simulator?: string; inode?: number; born?: number; usedAt: number; bytes?: number; measuredAt?: number; sizes: number[]; emptied?: true }
export type Leftover = Item & { bytes: number; why: "unused" | "limit" | "grew" };
export interface Limits { now?: number; days?: number; limit?: number; leak?: number; /** Everything that nothing uses, however new. */ all?: boolean }
type Tool = "xcrun" | "lsof" | "find" | "du";
type Places = { roots?: string[]; simulators?: string; tools?: Partial<Record<Tool, string>> };
const tools: Record<Tool, string> = { xcrun: "/usr/bin/xcrun", lsof: "/usr/sbin/lsof", find: "/usr/bin/find", du: "/usr/bin/du" };

/** `ok` is false where it failed or took too long, and then what it said is worth nothing. */
const said = async (command: string[], seconds: number, more: { cwd?: string; env?: Record<string, string> } = {}) => {
  const limit = Number(process.env.OX_TEST_HEALTH_TOOL_MS) || seconds * 1_000;
  try {
    const child = Bun.spawn(command, { ...more.cwd ? { cwd: more.cwd } : {}, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: limit, env: { ...process.env, LC_ALL: "en_US.UTF-8", ...more.env } });
    // Something it started may go on, and keep its output open.
    let late: ReturnType<typeof setTimeout> | undefined;
    const text = await Promise.race([new Response(child.stdout).text(), new Promise<undefined>(resolve => { late = setTimeout(() => resolve(undefined), limit + 500); })]);
    clearTimeout(late);
    return text === undefined ? { text: "", ok: false } : { text, ok: await child.exited === 0 };
  } catch { return { text: "", ok: false }; }
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };
/** A project's own settings that name something for Git to run, or send it elsewhere for more of them. */
const runsMore = (settings: string) => /fsmonitor|filter|hookspath|command|showsignature|program|external|textconv|pager|editor|include|askpass|helper/i.test(settings.replace(/"[^"\n]*"/g, "").replace(/=.*$/gm, ""));

/** Where that is written: beside a Mac's own Host for everything on that Mac, else with the Host's data. */
export const sharedMade = join(homedir(), "Library/Application Support/OpenOx/made");
export const madeFolder = (data: string) => process.env.OPENOX_MADE_DIR || (data === join(homedir(), "Library/Application Support/OpenOx/mac-host/data") ? sharedMade : join(data, "made"));

/** Decision 0299: what OpenOx made on this computer and can make again: temporary folders, logs, old builds, its test simulators. One small file for each, so that the Host and the scripts that build and
 * test OpenOx can all write here at once. Only what is recorded is ever cleared, only while it is still the thing that was recorded, and never where it can't be told whether something uses it. */
export class Made {
  private roots: Promise<string[]>;
  readonly folder: string;
  private places: Places;
  constructor(folder: string, places: Places = {}) {
    this.folder = folder; this.places = places;
    this.roots = Promise.all((places.roots ?? [tmpdir(), "/private/tmp", join(homedir(), "Library/Developer/Xcode/DerivedData")]).map(path => realpath(path).catch(() => ""))).then(found => found.filter(Boolean));
  }
  private tool(name: Tool) { return this.places.tools?.[name] ?? tools[name]; }
  private file(key: string) { return join(this.folder, `${new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 20)}.json`); }
  private keyOf(item: Item) { return item.path ?? item.simulator!; }
  private placeOf(item: Item) { return item.path ?? join(this.places.simulators ?? join(homedir(), "Library/Developer/CoreSimulator/Devices"), item.simulator!); }
  private async sizeOf(item: Item) {
    const size = /^\d+/.exec((await said(["/usr/bin/nice", "-n", "10", this.tool("du"), "-sk", this.placeOf(item)], 600)).text)?.[0];
    return size === undefined ? item.bytes ?? 0 : Number(size) * 1_024;
  }
  /** One change to an item at a time, whichever program makes it. */
  private async alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    const lock = `${this.file(key)}.lock`;
    let held = false;
    for (const end = Date.now() + 15 * 60_000; !held; await Bun.sleep(held ? 0 : 20)) {
      try { await mkdir(this.folder, { recursive: true, mode: 0o700 }); await writeFile(lock, String(process.pid), { flag: "wx", mode: 0o600 }); held = true; }
      catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // A disk without any room is just when clearing is needed.
        if (code === "ENOSPC" || code === "EDQUOT") break;
        if (code !== "EEXIST") throw error;
        const holder = Number(await readFile(lock, "utf8").catch(() => ""));
        if (holder && !alive(holder) || Date.now() > end) { const gone = `${lock}.${crypto.randomUUID()}`; await rename(lock, gone).then(() => rm(gone, { force: true }), () => {}); }
      }
    }
    try { return await work(); } finally { if (held) await rm(lock, { force: true }); }
  }
  private async read(key: string): Promise<Item | undefined> { try { const item = JSON.parse(await readFile(this.file(key), "utf8")) as Item; return valid(item) ? item : undefined; } catch { return undefined; } }
  private async save(item: Item) {
    const file = this.file(this.keyOf(item)), next = `${file}.${crypto.randomUUID()}`;
    try { await writeFile(next, JSON.stringify(item), { mode: 0o600 }); await rename(next, file); } catch (error) { await rm(next, { force: true }); throw error; }
  }
  async list(): Promise<Item[]> {
    const names = await readdir(this.folder).catch(() => []);
    const items = await Promise.all(names.filter(name => name.endsWith(".json")).map(async name => { try { return JSON.parse(await readFile(join(this.folder, name), "utf8")) as Item; } catch { return undefined; } }));
    return items.filter(valid).toSorted((a, b) => a.usedAt - b.usedAt);
  }
  /** The file or folder at a path that OpenOx may call its own: there, not a link, this account's, and inside a place for things that come and go. */
  private async own(path: string) {
    const roots = await this.roots, found = await lstat(path).catch(() => undefined);
    return found && (found.isDirectory() || found.isFile()) && found.uid === process.getuid?.() && await realpath(path) === path && roots.some(root => path.startsWith(`${root}/`)) && !roots.includes(path) ? found : undefined;
  }
  /** Records something just made; with `since`, only if it is no older than that. */
  async note({ path, simulator, what, at = Date.now(), since }: { path?: string; simulator?: string; what: string; at?: number; since?: number }) {
    const found = path === undefined ? undefined : await this.own(path);
    // The system tells some times in whole seconds.
    if (path !== undefined && (!found || since !== undefined && found.birthtimeMs < since - 1_000)) throw new Error(`${path} isn't something OpenOx may clear away later`);
    await this.alone(path ?? simulator!, () => this.save({ what, ...path === undefined ? { simulator: simulator! } : { path, inode: found!.ino, born: found!.birthtimeMs }, usedAt: at, sizes: [] }));
  }
  /** Records a simulator somebody has just made with this name. */
  async noteSimulator(name: string, since: number) {
    for (const [udid, device] of await this.devices() ?? []) {
      const born = device.name === name ? (await lstat(this.placeOf({ what: name, simulator: udid, usedAt: 0, sizes: [] })).catch(() => undefined))?.birthtimeMs : undefined;
      if (born !== undefined && born >= since) await this.note({ simulator: udid, what: name });
    }
  }
  /** It has just been used: it isn't old any more, and how it grew shows from use to use. */
  async used(key: string, at = Date.now()) {
    // First that it is in use, since adding up its size can take a while.
    const item = await this.alone(key, async () => {
      const item = await this.read(key);
      if (!item) return undefined;
      const { emptied: _, ...rest } = item, next = { ...rest, usedAt: Math.max(at, item.usedAt) };
      await this.save(next);
      return next;
    });
    if (!item) return undefined;
    const bytes = await this.sizeOf(item);
    return await this.alone(key, async () => {
      const now = await this.read(key);
      if (!now) return undefined;
      const next = { ...now, bytes, measuredAt: Date.now(), sizes: [...now.sizes, bytes].slice(-6) };
      await this.save(next);
      return next;
    });
  }
  async forget(key: string) { await this.alone(key, () => rm(this.file(key), { force: true })); }
  private same(item: Item, found: { ino: number; birthtimeMs: number } | undefined) { return !!found && found.ino === item.inode && found.birthtimeMs === item.born; }
  /** What is recorded and still what it was, with what it takes now; anything else is dropped from the record. */
  async kept(now = Date.now()) {
    const items: (Item & { bytes: number })[] = [];
    for (const item of await this.list()) {
      if (item.path !== undefined && !this.same(item, await this.own(item.path))) { await this.forget(item.path); continue; }
      const { bytes, measuredAt = 0 } = item;
      if (bytes !== undefined && (item.simulator ? item.usedAt <= measuredAt || item.emptied : now - measuredAt < hour)) { items.push({ ...item, bytes }); continue; }
      const size = await this.sizeOf(item);
      // Someone may have used it meanwhile, and that counts for more than its size.
      const latest = await this.alone(this.keyOf(item), async () => { const latest = await this.read(this.keyOf(item)); if (latest) await this.save({ ...latest, bytes: size, measuredAt: Date.now() }).catch(() => {}); return latest; });
      if (latest) items.push({ ...latest, bytes: size });
    }
    return items;
  }
  async total(now = Date.now()) { return (await this.kept(now)).reduce((sum, item) => sum + item.bytes, 0); }
  /** What may go now: unused for long enough, or over the limit for all of it together, or growing at every use. */
  async due({ now = Date.now(), days = 3, limit = 20e9, leak = 10e9, all = false }: Limits = {}): Promise<Leftover[]> {
    const items = await this.kept(now), free = items.filter(item => !item.emptied && now - item.usedAt >= hour), chosen = new Map<Item, Leftover["why"]>();
    for (const item of free) {
      const { sizes } = item, grew = sizes.length > 3 && sizes.every((size, at) => at === 0 || size > sizes[at - 1]!) && sizes.at(-1)! >= leak;
      if (grew) chosen.set(item, "grew"); else if (all || now - item.usedAt >= days * day) chosen.set(item, "unused");
    }
    let left = items.reduce((sum, item) => sum + (chosen.has(item) ? 0 : item.bytes), 0);
    for (const item of free) if (left > limit && !chosen.has(item)) { chosen.set(item, "limit"); left -= item.bytes; }
    const wanted = free.filter(item => chosen.has(item)).map(item => ({ ...item, why: chosen.get(item)! })), idle = wanted.length ? await this.idle(wanted) : [];
    return wanted.filter((_, at) => idle[at]);
  }
  /** Whether nothing uses these and nothing in them is only there. False wherever that can't be told. */
  private async idle(items: Item[]) {
    const [devices, open] = await Promise.all([items.some(item => item.simulator) ? this.devices() : undefined, items.some(item => item.path) ? this.open() : undefined]);
    return Promise.all(items.map(async item => item.simulator ? devices?.get(item.simulator)?.name === item.what && devices.get(item.simulator)!.state === "Shutdown"
      : !!open && !open.some(path => path === item.path || path.startsWith(`${item.path}/`)) && !await this.unsaved(item.path!)));
  }
  async clear(limits: Limits = {}) {
    const cleared: Leftover[] = [];
    for (const item of await this.due(limits)) {
      const done = await this.alone(this.keyOf(item), async () => {
        // It may have been used since it was chosen, and choosing and clearing the ones before it may have taken minutes.
        const latest = await this.read(this.keyOf(item));
        if (latest?.usedAt !== item.usedAt) return undefined;
        return item.simulator ? await this.erase(item) : await this.remove(item);
      }).catch(() => undefined);
      if (done) cleared.push(done);
    }
    return cleared;
  }
  /** A simulator's disk goes back to how it was made; the simulator itself stays, for the next test. */
  private async erase(item: Leftover) {
    let release: () => void;
    // Whoever has it may be building what it will start there next.
    try { release = claimSimulator(item.what); } catch { return undefined; }
    try {
      if (!(await this.idle([item]))[0] || !(await said([this.tool("xcrun"), "simctl", "erase", item.simulator!], 600)).ok) return undefined;
      const { bytes: _, why: __, ...rest } = item, bytes = await this.sizeOf(rest);
      await this.save({ ...rest, bytes, measuredAt: Date.now(), sizes: [], emptied: true }).catch(() => {});
      return { ...item, bytes: Math.max(0, item.bytes - bytes) };
    } finally { release(); }
  }
  private async remove(item: Leftover) {
    if (!(await this.idle([item]))[0] || !this.same(item, await this.own(item.path!))) return undefined;
    await rm(item.path!, { recursive: true, force: true }).catch(() => {});
    if (await lstat(item.path!).catch(() => undefined)) return undefined;
    await rm(this.file(item.path!), { force: true });
    return item;
  }
  private async devices() {
    const { text, ok } = await said([this.tool("xcrun"), "simctl", "list", "devices", "--json"], 60);
    try { return ok ? new Map(Object.values((JSON.parse(text) as { devices: Record<string, { name: string; udid: string; state: string }[]> }).devices).flat().map(device => [device.udid, device])) : undefined; } catch { return undefined; }
  }
  /** Every file and folder a program of this account has open. */
  private async open() {
    const { text, ok } = await said([this.tool("lsof"), "-w", "-n", "-P", "-u", String(process.getuid?.() ?? 0), "-Fn"], 60), paths = text.split("\n").filter(line => line.startsWith("n/")).map(line => line.slice(1));
    return ok && paths.length ? paths : undefined;
  }
  /** Whether a Git project in there holds work that is nowhere else, or may. */
  private async unsaved(path: string) {
    const { text, ok } = await said([this.tool("find"), path, "-name", ".git", "-prune"], 300);
    if (!ok) return true;
    const env = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    for (const mark of text.split("\n").filter(Boolean)) {
      const project = dirname(mark);
      try {
        const place = (await lstat(mark)).isFile() ? resolve(project, /^gitdir: (.+)$/m.exec(await readFile(mark, "utf8"))![1]!.trim()) : mark;
        for (const settings of [join(place, "config"), join(place, "config.worktree"), join(place, "../../config")]) if (runsMore(await readFile(settings, "utf8").catch(() => ""))) return true;
      } catch { return true; }
      const [changed, alone] = await Promise.all([said(["git", "status", "--porcelain", "--ignore-submodules=all"], 60, { cwd: project, env }), said(["git", "log", "--all", "--not", "--remotes", "-n", "1", "--format=%h"], 60, { cwd: project, env })]);
      if (!changed.ok || changed.text.trim() || !alone.ok || alone.text.trim()) return true;
    }
    return false;
  }
}
const valid = (item: Item | undefined): item is Item => typeof item?.what === "string" && typeof item.usedAt === "number" && Array.isArray(item.sizes) && (typeof item.path === "string" || /^[0-9A-Fa-f-]{36}$/.test(item.simulator ?? ""));

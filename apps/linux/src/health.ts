import { watch as watchFolder, type FSWatcher } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { dirname } from "node:path";
import { OxError } from "@openox/agent/linux";
import { HTTPError } from "./http";
import { lowBattery, lowSpace, machine, strains, strainsOf, type Machine, type Strain } from "./machine";
import type { Leftover, Made } from "./made";
import { calledIn, heavyIn } from "./vm/shell-line";

export type HealthPress = "clear" | "look" | "goOn" | "stop";
/** A line of the Host's in a chat. `press`: what its one button does, for as long as it is the newest that waits for an answer. */
export interface HealthNote { kind: "health"; id: string; at: number; reason: "space" | "battery" | "heat" | "stopped" | "long" | "cleared"; summary: string; summaryZh: string; button?: string; buttonZh?: string; percent?: number; bytes?: number; name?: string; cause?: "space" | "memory"; press?: HealthPress }
/** What only answers the person's own press is no reason to notify them. */
export const answersPress = ({ reason, cause }: Pick<HealthNote, "reason" | "cause">) => reason === "cleared" || reason === "stopped" && !cause;
export type HealthLanguage = "en" | "zh-Hans";
/** What the rules need of the Host. `away`: how long until the computer may count as free, 0 when nobody uses it. `post` answers with the chat it went to: the one given, or Main chat. */
export interface HealthHost { away(): Promise<number>; working(): boolean; post(chat: number | undefined, note: HealthNote): Promise<number>; say(chat: number, text: string): Promise<void>; changed(chat: number): void; log(text: string): void }
export interface OwnWork { chat: number; name: string; /** The computer as it was when the work began, where the watching begins later. */ before?: Promise<Machine>; pids(): Promise<number[]>;
  /** False where it goes on running all the same. */ stop(): boolean | void | Promise<boolean | void>; /** Told instead of a line in the chat, where the work itself can say it. */ stopped?(why: { cause: "space" | "memory"; bytes: number }): void;
  usage?(pids: number[]): Promise<{ memory: number; cores: number }> }

const minute = 60_000, hour = 60 * minute, day = 24 * hour, gigabyte = 1e9;
const timing = (name: string, fallback: number) => Number(process.env[`OX_TEST_HEALTH_${name}`]) || fallback;
const saying = (error: unknown) => error instanceof Error ? error.message : String(error);
const share = ({ free, total }: Machine) => Math.floor(free / total * 100);
export const sizeText = (bytes: number) => bytes >= 10 * gigabyte ? `${Math.round(bytes / gigabyte)} GB` : bytes >= gigabyte ? `${(bytes / gigabyte).toFixed(1)} GB` : `${bytes > 0 ? Math.max(1, Math.round(bytes / 1e6)) : 0} MB`;
const because: Record<Strain, (now: Machine) => string> = { space: now => `Only ${share(now)}% of this computer's space is free`, battery: now => `This computer has ${now.battery!.percent}% battery left and isn't plugged in`,
  heat: () => "This computer is very hot", memory: () => "This computer has run out of memory", busy: () => "This computer is already very busy" };
/** The person's own words, sent for them when they press the button. */
const words: Record<"look" | "goOn", Record<HealthLanguage, string>> = { look: { en: "See what takes up this Mac's space and list what could go. Don't delete anything yet.", "zh-Hans": "看看这台 Mac 的空间被什么占了，列出可以清的，先别删。" }, goOn: { en: "Don't wait, go on.", "zh-Hans": "不用等了，继续吧。" } };
const mac = process.platform === "darwin", here = mac ? "this Mac" : "this computer", hereZh = mac ? "这台 Mac " : "这台电脑", Here = mac ? "This Mac" : "This computer";
/** What a line says and what its button is called, in both languages, so that every device shows the same. */
function said({ reason, percent, bytes, name, cause, press }: Pick<HealthNote, "reason" | "percent" | "bytes" | "name" | "cause" | "press">): Pick<HealthNote, "summary" | "summaryZh" | "button" | "buttonZh"> {
  const [summary, summaryZh] = reason === "space" ? [`Only ${percent}% of ${here}'s space is free.`, `${hereZh}只剩 ${percent}% 的空间了。`]
    : reason === "battery" && press === "stop" ? [`Only ${percent}% battery is left and ${name} is still running. Plug in ${here}, or stop it.`, `电量只剩 ${percent}%，${name} 还在跑。请接上电源，或者先停下它。`]
    : reason === "battery" ? [`Only ${percent}% battery is left, so ${name} hasn't started. Plug in ${here}, or run it as it is.`, `电量只剩 ${percent}%，${name} 先没有开始。可以先接上电源，也可以就这样继续。`]
    : reason === "heat" ? [`${Here} has been very hot for a while, and ${name} is still running.`, `${hereZh}热了好一阵，${name} 还在跑。`]
    : reason === "long" ? [`${name} has kept ${here} fully busy for an hour.`, `${name} 已经满负荷跑了一个小时。`]
    : reason === "cleared" && bytes === 0 ? [`There was nothing left to clear. ${percent}% of ${here}'s space is free.`, `已经没有可清的了，现在可用空间 ${percent}%。`]
    : reason === "cleared" ? [`Cleared ${bytes ? `${sizeText(bytes)} of ` : ""}OpenOx's old files. ${percent}% of ${here}'s space is free now.`, `已清掉 OpenOx 的旧文件，${bytes ? `空出 ${sizeText(bytes)}，` : ""}现在可用空间 ${percent}%。`]
    : !cause ? [`I stopped ${name}.`, `已停下 ${name}。`]
    : cause === "space" ? [`I stopped ${name}: it was filling the disk (${sizeText(bytes ?? 0)} so far).`, `我停掉了 ${name}：它一直在写硬盘，已经写了 ${sizeText(bytes ?? 0)}。`] : [`I stopped ${name}: it was taking all the memory.`, `我停掉了 ${name}：它快把内存占满了。`];
  const [button, buttonZh] = press === "clear" ? [`Clear OpenOx's old test data (${sizeText(bytes ?? 0)})`, `清掉 OpenOx 的旧测试数据，可空出 ${sizeText(bytes ?? 0)}`] : press === "look" ? ["See what takes it up", "看看是什么占的"]
    : press === "goOn" ? ["Go on now", "现在继续"] : press === "stop" ? ["Stop it", "停下"] : [];
  return { summary: summary!, summaryZh: summaryZh!, ...button ? { button, buttonZh: buttonZh! } : {} };
}
const usageOf = async (pids: number[]) => {
  const text = await new Response(Bun.spawn(["/bin/ps", "-o", "rss=,pcpu=", "-p", pids.join(",")], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 }).stdout).text();
  const rows = text.split("\n").map(line => line.trim().split(/\s+/).map(Number)).filter(row => row.length === 2 && row.every(Number.isFinite));
  return { memory: rows.reduce((sum, row) => sum + row[0]! * 1_024, 0) / totalmem(), cores: rows.reduce((sum, row) => sum + row[1]!, 0) / 100 / availableParallelism() };
};
type Told = "space" | "battery" | "heat";
/** `coming`: the computer is still removing them. */
type Cleared = { items: Leftover[]; bytes: number; coming?: true };
type Saved = { told: Partial<Record<Told, number>>; open?: { id: string; chat: number; press: HealthPress; work?: string; over?: Strain }; /** Being cleared since the button was pressed. */ clearing?: { id: string; chat: number } };

/** Decision 0299: looks at the computer before heavy work and while its own runs, clears away what OpenOx made, and says something only when something is really wrong. Nothing here runs on a clock of its own. */
export class Health {
  private reading?: { at: number; value: Promise<Machine> };
  private saved?: Promise<Saved>;
  /** What the assistant has been told keeps heavy work waiting in a chat, and in which request it was told. */
  private warned = new Map<number, { request: string | undefined; over: Strain[]; at: number }>();
  /** What has had to wait in a chat and hasn't run since, by its name. */
  private waiting = new Map<number, string>();
  private begun = new Map<number, string | undefined>();
  private works = new Map<string, { work: OwnWork; end(): void }>();
  /** What the person, told of it, said to go on in spite of, and until when. */
  private anyway: { until: number; over: Strain[] } = { until: 0, over: [] };
  private timer?: ReturnType<typeof setTimeout>;
  private watcher?: FSWatcher;
  private tidying = false;
  private closed = false;
  private last: Promise<unknown> = Promise.resolve();
  private host: HealthHost;
  readonly made: Made;
  private file: string;
  constructor(host: HealthHost, made: Made, file: string) { this.host = host; this.made = made; this.file = file; }

  private state() {
    return this.saved ??= readFile(this.file, "utf8").then((text): Saved => { const saved = JSON.parse(text) as Saved; return saved && typeof saved.told === "object" ? saved : { told: {} }; }).catch((): Saved => ({ told: {} }));
  }
  /** For after a restart. What is known counts all the same where it can't be written, as on a full disk. */
  private async keep() {
    const next = `${this.file}.${crypto.randomUUID()}`;
    try {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(next, JSON.stringify(await this.state()), { mode: 0o600 });
      await rename(next, this.file);
    } catch (error) { await rm(next, { force: true }).catch(() => {}); this.host.log(`not kept: ${saying(error)}`); }
  }
  async read(fresh = false) {
    if (fresh || !this.reading || Date.now() - this.reading.at > 10_000) this.reading = { at: Date.now(), value: machine.read(dirname(this.file)) };
    const now = await this.reading.value, { told } = await this.state(), before = Object.keys(told).length;
    // Clearly better again, so the next time is a new one.
    if (now.free >= now.total * (lowSpace + 0.02)) delete told.space;
    if (!now.battery || now.battery.plugged || now.battery.percent >= lowBattery + 10) delete told.battery;
    if (now.heat === "ok" && !this.works.size) delete told.heat;
    if (Object.keys(told).length !== before) await this.keep();
    return now;
  }
  private inSpiteOf(strain: Strain) { return Date.now() < this.anyway.until && this.anyway.over.includes(strain); }
  private goesOn(over: Strain[]) { this.anyway = { until: Date.now() + hour, over: [...new Set([...strains.filter(strain => this.inSpiteOf(strain)), ...over])] }; }
  private async strained(fresh: boolean) {
    const now = await this.read(fresh), over = strainsOf(now).filter(strain => !this.inSpiteOf(strain)), [first, ...more] = over.map(strain => because[strain](now));
    return first ? { over, why: [first, ...more.map(text => text.replace(/^This computer/, "it"))].join(", and ") } : undefined;
  }
  /** The first telling counts, so that hearing it again in the message with their answer doesn't undo the answer. */
  private warn(chat: number, request: string | undefined, over: Strain[]) {
    const told = this.warned.get(chat);
    if (!told || Date.now() - told.at > hour || over.some(strain => !told.over.includes(strain))) this.warned.set(chat, { request, over, at: Date.now() });
  }
  /** Why heavy work waits just now; undefined where it doesn't. */
  async waits(fresh = false) { return (await this.strained(fresh))?.why; }
  /** The answer in place of a line that is too much for the computer as it is; undefined where it may run. */
  async hold(chat: number, request: string | undefined, line: string) {
    const program = heavyIn(line);
    if (!program) return undefined;
    const found = await this.strained(true), name = program === "the simulator" ? program : calledIn(line);
    if (!found) { this.waiting.delete(chat); return undefined; }
    this.warn(chat, request, found.over); this.waiting.set(chat, name);
    this.host.log(`held ${program} conversation=${chat}: ${found.why}`);
    return new OxError("unavailable", `${found.why}, so ${name} wasn't started.`, "Do it in a lighter way if there is one, or go on with what doesn't need it. If what the user asked for can't be done without it, say why in one sentence and ask whether to go on anyway; "
      + "once they say so, call ox.computer.health with goOn true and run it. Otherwise don't mention it. If it can wait, a quiet follow-up can look with ox.computer.health until the computer is better.");
  }
  /** Said once in a request, as the agent begins to use the computer, and only when something is wrong. */
  async begin(chat: number, request: string | undefined) {
    if (this.begun.has(chat) && this.begun.get(chat) === request) return undefined;
    this.begun.set(chat, request);
    const found = await this.strained(true);
    if (!found) return undefined;
    this.warn(chat, request, found.over);
    return `${found.why}. Heavy work (builds, tests, installs, downloads, simulators) waits.`;
  }
  /** The person said to go on although they were told: in a later message than the one in which the assistant learned of it. */
  goOn(chat: number, request: string | undefined) {
    const told = this.warned.get(chat);
    if (!told || !request || told.request === request) return false;
    this.warned.delete(chat); this.goesOn(told.over);
    return true;
  }
  /** Keeps an eye on something the agent started, for as long as it runs. */
  watch(work: OwnWork) {
    if (this.closed) return () => {};
    const id = crypto.randomUUID(), usage = work.usage ?? usageOf, first = work.before ?? this.read(true);
    let hot = 0, full = 0, mentioned = false, misses = 0, timer: ReturnType<typeof setTimeout>;
    first.catch(() => {});
    const end = () => { clearTimeout(timer); this.works.delete(id); }, on = () => this.works.has(id);
    this.works.set(id, { work, end });
    const look = async () => {
      const pids = await work.pids();
      if (!on()) return;
      if (!pids.length) return end();
      const now = await this.read(true), use = await usage(pids), found = strainsOf(now).filter(strain => !this.inSpiteOf(strain));
      if (!on()) return;
      const bytes = (await first.catch(() => now)).free - now.free, cause = now.free < (this.inSpiteOf("space") ? 5 * gigabyte : now.total * lowSpace) && bytes >= 3 * gigabyte ? "space" as const : now.memory === "critical" && use.memory >= 0.3 && !this.inSpiteOf("memory") ? "memory" as const : undefined;
      misses = 0;
      if (cause) {
        // Not said, and watched on, for as long as it runs all the same.
        if (await work.stop() === false) { this.host.log(`couldn't stop ${work.name} conversation=${work.chat}`); return; }
        end();
        this.host.log(`stopped ${work.name} conversation=${work.chat} cause=${cause} bytes=${bytes}`);
        if (work.stopped) work.stopped({ cause, bytes });
        else await this.post(work.chat, { reason: "stopped", name: work.name, cause, ...cause === "space" ? { bytes } : {} });
        return;
      }
      hot = found.includes("heat") ? hot || Date.now() : 0;
      if (hot && Date.now() - hot >= timing("HOT_MS", 5 * minute)) await this.tell("heat", now, { chat: work.chat, name: work.name, press: "stop" }, id);
      if (found.includes("battery")) await this.tell("battery", now, { chat: work.chat, name: work.name, press: "stop" }, id);
      full = use.cores >= 0.8 ? full || Date.now() : 0;
      if (full && !mentioned && Date.now() - full >= timing("HOUR_MS", hour)) {
        mentioned = true;
        await this.post(work.chat, { reason: "long", name: work.name, press: "stop" }, id);
      }
    };
    const run = () => void look().catch(error => { this.host.log(`a look failed: ${saying(error)}`); if (++misses > 100) end(); }).finally(() => { if (on()) timer = setTimeout(run, timing("MS", 15_000)); });
    timer = setTimeout(run, timing("MS", 15_000));
    return end;
  }
  private async post(chat: number | undefined, note: Omit<HealthNote, "kind" | "id" | "at" | "summary" | "summaryZh" | "button" | "buttonZh">, work?: string) {
    const state = await this.state(), before = state.open?.chat, id = crypto.randomUUID();
    const at = await this.host.post(chat, { kind: "health", id, at: Date.now(), ...note, ...said(note) });
    // One button at a time: an older line's goes.
    if (note.press) state.open = { id, chat: at, press: note.press, ...work ? { work } : {}, ...note.press === "goOn" ? { over: note.reason as Strain } : {} };
    await this.keep();
    if (before !== undefined && before !== at) this.host.changed(before);
    this.host.changed(at);
  }
  private async tell(reason: Told, now: Machine, { chat, ...more }: { chat?: number; name?: string; bytes?: number; press: HealthPress }, work?: string) {
    const { told } = await this.state();
    if (told[reason]) return;
    told[reason] = Date.now();
    this.host.log(`told reason=${reason} free=${share(now)}%${more.bytes ? ` own=${more.bytes}` : ""}`);
    try { await this.post(chat, { reason, ...reason === "space" ? { percent: share(now) } : reason === "battery" ? { percent: now.battery!.percent } : {}, ...more }, work); }
    catch (error) { delete told[reason]; this.host.log(`not told: ${saying(error)}`); }
  }
  /** After work has ended in a chat, or before it begins: whether something is really wrong. */
  async check(chat?: number, stopped = false) {
    const waited = chat === undefined ? undefined : this.waiting.get(chat);
    if (chat !== undefined) this.waiting.delete(chat);
    const now = await this.read(true), found = strainsOf(now);
    if (found.includes("space") && !(await this.state()).told.space) {
      const own = async () => (await this.made.due({ all: true })).reduce((sum, item) => sum + item.bytes, 0);
      let bytes = await own();
      if (bytes && await this.host.away() === 0 && !this.host.working()) { await this.clear({ all: true }); bytes = await own(); }
      const after = await this.read(true);
      if (strainsOf(after).includes("space")) await this.tell("space", after, bytes >= timing("WORTH", 500e6) ? { press: "clear", bytes } : { press: "look" });
    }
    // Something waits for power, unless the person stopped it all.
    if (waited && !stopped && found.includes("battery") && !this.inSpiteOf("battery")) await this.tell("battery", now, { chat: chat!, name: waited, press: "goOn" });
  }
  /** The newest line's button, once. */
  async press(id: string, language: HealthLanguage) {
    const state = await this.state(), open = state.open;
    if (!open || open.id !== id) throw new HTTPError(409, "That has been answered already.");
    delete state.open;
    if (open.press === "clear") state.clearing = { id, chat: open.chat };
    await this.keep(); this.host.changed(open.chat);
    const later = (work: Promise<unknown>) => void work.catch(error => this.host.log(`${open.press} failed: ${saying(error)}`));
    if (open.press === "look") await this.host.say(open.chat, words.look[language]);
    else if (open.press === "goOn") { this.goesOn(open.over ? [open.over] : []); await this.host.say(open.chat, words.goOn[language]); }
    else if (open.press === "stop") later(this.halt(open.work ?? "", open.chat));
    else later(this.finish());
  }
  /** Stops what the person said to stop, and says so once it has. */
  private async halt(id: string, chat: number) {
    const found = this.works.get(id);
    if (!found || await found.work.stop() === false) return;
    if (!found.work.stopped) await this.post(chat, { reason: "stopped", name: found.work.name });
  }
  /** Clears what the person asked for, which may take minutes, and says how it went. */
  private async finish() {
    const state = await this.state(), { clearing } = state;
    if (!clearing) return;
    try {
      const { items, bytes } = await this.clear({ all: true }, timing("PATIENCE_MS", 20 * minute)), percent = share(await this.read(true));
      if (this.closed) return;
      delete state.clearing;
      await this.post(clearing.chat, { reason: "cleared", percent, ...bytes || !items.length ? { bytes } : {} });
    } catch (error) {
      if (this.closed) return;
      // It can be pressed again.
      delete state.clearing; state.open ??= { ...clearing, press: "clear" }; this.host.changed(clearing.chat);
      await this.keep();
      throw error;
    }
  }
  /** As the Host starts: goes on with what was being cleared, and sets the clock for what may go later, also for what a script puts on record from now on. */
  async start() {
    this.plan();
    await mkdir(this.made.folder, { recursive: true, mode: 0o700 }).then(() => { if (!this.closed) this.watcher = watchFolder(this.made.folder, { persistent: false }, () => { if (!this.planned) this.plan(); }); }).catch(error => this.host.log(`the record can't be watched: ${saying(error)}`));
    this.watcher?.on("error", () => {});
    await this.finish();
  }
  /** The line whose button can be pressed, or whose press is being carried out. */
  async open() { const { open, clearing } = await this.state(); return clearing ? { id: clearing.id, busy: true as const } : open && { id: open.id }; }
  /** One clearing at a time: the next one finds what is left. macOS says at once that a simulator is erased and removes its files in the minutes after, so this waits, for as long as `patience`, until the
   * space is there. `bytes`: what came back. */
  async clear(limits: Parameters<Made["clear"]>[0] = {}, patience = 20 * minute): Promise<Cleared> {
    const work = this.last.then(async () => ({ before: await this.read(true), items: await this.made.clear(limits) }));
    this.last = work.catch(() => {});
    const { before, items } = await work, bytes = items.reduce((sum, item) => sum + item.bytes, 0), every = timing("BACK_MS", 5_000), end = Date.now() + patience;
    for (const item of items) this.host.log(`cleared ${item.what} bytes=${item.bytes} why=${item.why}`);
    // Less than that is there at once, and wouldn't show beside what else goes on.
    if (bytes < gigabyte) return { items, bytes };
    const back = async () => (await this.read(true)).free - before.free;
    let now = await back(), coming = false;
    // It can stand still for a while when the disk has other work.
    for (let best = now, still = 0; now < bytes * 0.9 && still < 24 && !this.closed; best = Math.max(best, now)) {
      if (Date.now() >= end) { coming = true; break; }
      await Bun.sleep(Math.min(every, Math.max(0, end - Date.now())));
      now = await back(); still = now > best + every * 10_000 ? 0 : still + 1;
    }
    this.host.log(`came back bytes=${now} of=${bytes}`);
    return { items, bytes: now >= bytes * 0.9 ? bytes : Math.max(0, now), ...coming ? { coming } : {} };
  }
  get planned() { return this.tidying || this.timer !== undefined; }
  /** Sets the one clock there is, and only while something OpenOx made is still there: for when the first of it may go. */
  plan(soon = timing("PLAN_MS", 10 * minute)) {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined; this.tidying = true;
      void this.tidy().catch(error => this.host.log(`clearing failed: ${saying(error)}`)).finally(() => { this.tidying = false; });
    }, soon);
    this.timer.unref?.();
  }
  private async tidy() {
    if (!(await this.made.list()).some(item => !item.emptied)) return;
    if ((await this.made.due()).length) {
      const away = await this.host.away();
      if (away || this.host.working()) return this.plan(Math.max(away, timing("PLAN_MS", 10 * minute)));
      await this.clear();
    }
    const [next] = (await this.made.list()).filter(item => !item.emptied);
    if (next) this.plan(Math.min(day, Math.max(timing("PLAN_MS", 10 * minute), next.usedAt + 3 * day - Date.now())));
  }
  /** What the agent is told when it asks. */
  async report(cleared?: Cleared) {
    const now = await this.read(true), items = await this.made.kept();
    return { freeSpace: `${sizeText(now.free)} (${share(now)}%)`, ...now.battery ? { battery: `${now.battery.percent}%${now.battery.plugged ? ", plugged in" : ""}` } : {}, load: now.load.toFixed(1), memory: now.memory, heat: now.heat, waits: await this.waits() ?? null,
      own: { size: sizeText(items.reduce((sum, item) => sum + item.bytes, 0)), items: items.map(item => ({ what: item.what, size: sizeText(item.bytes), lastUsed: new Date(item.usedAt).toISOString() })) },
      ...cleared ? { cleared: cleared.items.map(item => ({ what: item.what, size: sizeText(item.bytes) })), ...cleared.coming ? { stillClearing: true as const } : {} } : {} };
  }
  /** After a reset the chats are gone, and with them what was said there. */
  async forget() { this.warned.clear(); this.waiting.clear(); this.begun.clear(); this.saved = Promise.resolve({ told: {} }); await this.keep(); }
  close() { this.closed = true; clearTimeout(this.timer); this.timer = undefined; this.watcher?.close(); for (const { end } of [...this.works.values()]) end(); }
}

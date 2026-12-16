import { readdir, readFile, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { modelConnectionsEnabled, writeJSON } from "./config";
import { connectionSource } from "./model-connections";

/** Decision 0090: the usage ledger. What each connection and model reported, counted per local day by this computer: replies and tokens, and nothing else (no message, chat, key or token). */
export const periods = ["today", "week", "month", "all"] as const;
export type Period = (typeof periods)[number];
const names = ["replies", "unreported", "input", "output", "cacheRead", "cacheWrite", "reasoning"] as const;
export type Counters = Record<(typeof names)[number], number>;
type Dict<T> = Record<string, T>;
type Days = Dict<Dict<Dict<Counters>>>;
const keptDays = 400, dayMs = 86_400_000;

// Ids come from providers and servers, so every level is a dictionary without a prototype.
const dict = <T,>() => Object.create(null) as Dict<T>;
const zero = (): Counters => ({ replies: 0, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const dayOf = (at: number, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const shifted = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function parse(text: string): { since: number; days: Days } | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!object(value) || value.format !== 1 || typeof value.since !== "number" || !Number.isFinite(value.since) || !object(value.days)) return undefined;
  const days: Days = dict();
  for (const [day, connections] of Object.entries(value.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !object(connections)) return undefined;
    const into = days[day] = dict<Dict<Counters>>();
    for (const [connection, models] of Object.entries(connections)) {
      if (!object(models)) return undefined;
      const rows = into[connection] = dict<Counters>();
      for (const [model, row] of Object.entries(models)) {
        if (!object(row)) return undefined;
        rows[model] = Object.fromEntries(names.map(name => [name, count(row[name])])) as Counters;
      }
    }
  }
  return { since: value.since, days };
}

export class UsageLedger {
  private writing: Promise<void> = Promise.resolve();
  private queued = false;
  private readonly path: string;
  private readonly zone: () => string;
  private readonly report: (error: unknown) => void;
  private startedAt: number;
  private days: Days;

  private constructor(path: string, zone: () => string, report: (error: unknown) => void, startedAt: number, days: Days) {
    this.path = path;
    this.zone = zone;
    this.report = report;
    this.startedAt = startedAt;
    this.days = days;
  }

  static async open(path: string, zone: () => string, report: (error: unknown) => void = () => {}) {
    // A killed write leaves a temporary file beside the intact ledger; there is one writer, so any such file is stale.
    const folder = dirname(path), stem = `${basename(path)}.`;
    for (const name of await readdir(folder).catch(() => [] as string[])) if (name.startsWith(stem) && name.endsWith(".tmp")) await unlink(join(folder, name)).catch(() => {});
    let text: string | undefined;
    try { text = await readFile(path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") report(error); }
    const found = text === undefined ? undefined : parse(text);
    // An unreadable ledger must not stop the Host: it is kept aside and counting starts again.
    if (text !== undefined && !found) await rename(path, `${path}.unreadable`).catch(report);
    const ledger = new UsageLedger(path, zone, report, found?.since ?? Date.now(), found?.days ?? dict());
    if (!found) { ledger.persist(); await ledger.flush(); }
    return ledger;
  }

  /** Counts one reply a model sent back. Tokens are added only where the provider reported them; otherwise the reply is one that did not report. Never throws: counting must not fail a reply. */
  record(message: Pick<AssistantMessage, "provider" | "model" | "usage" | "stopReason">, at = Date.now()) {
    try {
      const usage = message.usage, input = count(usage?.input), output = count(usage?.output), cacheRead = count(usage?.cacheRead), cacheWrite = count(usage?.cacheWrite);
      const reported = input + output + cacheRead + cacheWrite > 0;
      // A request that failed or was stopped before it reported anything returned no reply to count.
      if (!reported && (message.stopReason === "error" || message.stopReason === "aborted")) return;
      const day = (this.days[dayOf(at, this.zone())] ??= dict()), connection = (day[message.provider] ??= dict());
      const row = (connection[message.model] ??= zero());
      row.replies++;
      if (!reported) row.unreported++;
      else { row.input += input; row.output += output; row.cacheRead += cacheRead; row.cacheWrite += cacheWrite; row.reasoning += count(usage?.reasoning); }
      this.persist();
    } catch (error) { this.report(error); }
  }

  summary(period: Period, now = Date.now()) {
    const today = dayOf(now, this.zone());
    const first = period === "all" ? undefined : period === "today" ? today : period === "week" ? shifted(today, -6) : `${today.slice(0, 8)}01`;
    const found = dict<Dict<Counters>>();
    let earliest: string | undefined;
    for (const [day, connections] of Object.entries(this.days)) {
      if (first !== undefined && day < first) continue;
      if (earliest === undefined || day < earliest) earliest = day;
      for (const [connection, models] of Object.entries(connections)) {
        const into = (found[connection] ??= dict());
        for (const [model, row] of Object.entries(models)) {
          const sum = (into[model] ??= zero());
          for (const name of names) sum[name] += row[name];
        }
      }
    }
    return { since: this.startedAt, period, from: first ?? earliest ?? null, to: today,
      connections: Object.keys(found).sort().map(id => {
        const source = connectionSource(id);
        const identity = source.connectionId ? { ...source, id: source.connectionId } : { id, ...(modelConnectionsEnabled() ? { legacy: true } : {}) };
        return { ...identity, models: Object.keys(found[id]!).sort().map(model => ({ id: model, ...found[id]![model]! })) };
      }), reported: [] as never[] };
  }

  /** Empties the counts and starts again from now. */
  async clear() {
    this.days = dict();
    this.startedAt = Date.now();
    this.persist();
    await this.flush();
  }

  /** Waits for the writes already asked for; writes nothing when nothing changed. */
  flush() { return this.writing; }

  // One write at a time, each of the whole file to a temporary name and then renamed, so a killed write leaves the earlier counts; writes that arrive meanwhile share the next one.
  private persist() {
    if (this.queued) return;
    this.queued = true;
    this.writing = this.writing.then(async () => {
      this.queued = false;
      const oldest = shifted(dayOf(Date.now(), this.zone()), -keptDays);
      for (const day of Object.keys(this.days)) if (day < oldest) delete this.days[day];
      await writeJSON(this.path, { format: 1, since: this.startedAt, days: this.days });
    }).catch(error => this.report(error));
  }
}

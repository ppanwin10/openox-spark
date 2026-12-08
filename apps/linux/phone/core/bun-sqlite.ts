// bun:sqlite over the native bridge: the same synchronous calls, on SQLite inside the app.
import { native, b64 } from "./native";
const encode = (value: unknown) => value instanceof Uint8Array ? { $b64: b64.encode(value) } : typeof value === "bigint" ? { $int: value.toString() } : value === undefined ? null : typeof value === "boolean" ? (value ? 1 : 0) : value;
const decodeRow = (row: Record<string, unknown> | null) => {
  if (!row) return row;
  for (const [key, value] of Object.entries(row)) if (value && typeof value === "object" && "$b64" in value) row[key] = b64.decode((value as { $b64: string }).$b64);
  return row;
};
const params = (args: unknown[]) => {
  if (args.length === 1 && args[0] && typeof args[0] === "object" && !(args[0] instanceof Uint8Array) && !Array.isArray(args[0])) return JSON.stringify({ named: Object.fromEntries(Object.entries(args[0] as Record<string, unknown>).map(([key, value]) => [key, encode(value)])) });
  return JSON.stringify({ list: (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map(encode) });
};
class Statement {
  private readonly db: Database;
  private readonly sql: string;
  constructor(db: Database, sql: string) { this.db = db; this.sql = sql; }
  all(...args: unknown[]) { return (this.db.call("all", this.sql, params(args)) as Record<string, unknown>[]).map(decodeRow); }
  get(...args: unknown[]) { return decodeRow(this.db.call("get", this.sql, params(args)) as Record<string, unknown> | null); }
  run(...args: unknown[]) { return this.db.call("run", this.sql, params(args)) as { changes: number; lastInsertRowid: number }; }
  values(...args: unknown[]) { return this.all(...args).map(row => Object.values(row!)); }
  finalize() {}
  *iterate(...args: unknown[]) { yield* this.all(...args); }
}
export class Database {
  #handle: number;
  readonly filename: string;
  constructor(filename: string, options: { create?: boolean; readonly?: boolean; readwrite?: boolean } = {}) { this.filename = filename; this.#handle = native.sqlOpen(filename, !!options.readonly); }
  call(op: string, sql: string, json: string) { const reply = JSON.parse(native.sql(this.#handle, op, sql, json)) as { value?: unknown; error?: string }; if (reply.error) throw new Error(reply.error); return reply.value; }
  exec(sql: string) { this.call("exec", sql, "{}"); }
  run(sql: string, ...args: unknown[]) { return this.call("run", sql, params(args)); }
  query(sql: string) { return new Statement(this, sql); }
  prepare(sql: string) { return new Statement(this, sql); }
  transaction<T extends (...args: never[]) => unknown>(work: T) { return ((...args: Parameters<T>) => { this.exec("BEGIN"); try { const result = work(...args); this.exec("COMMIT"); return result; } catch (error) { this.exec("ROLLBACK"); throw error; } }) as T; }
  close() { native.sqlClose(this.#handle); }
}
export default Database;

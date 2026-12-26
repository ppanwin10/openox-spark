import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { OxError } from "./functions";

const decision = Type.Union([Type.Literal("approved"), Type.Literal("alwaysApproved"), Type.Literal("allowedByPolicy"),
  Type.Literal("denied"), Type.Literal("cancelled"), Type.Literal("blockedByPolicy")]);
const entrySchema = Type.Object({ id: Type.String({ format: "uuid" }), action: Type.String({ minLength: 1, maxLength: 160 }),
  label: Type.String({ minLength: 1, maxLength: 200 }), source: Type.Union([Type.String({ maxLength: 300 }), Type.Null()]),
  decision, scope: Type.Union([Type.Literal("action"), Type.Literal("source"), Type.Literal("default"), Type.Literal("fallback"), Type.Literal("once"), Type.Literal("task")]),
  conversationId: Type.Union([Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), Type.Null()]),
  origin: Type.Union([Type.Literal("conversation"), Type.Literal("page")]), recordedAt: Type.String({ format: "date-time" }) }, { additionalProperties: false });
export type ApprovalReceipt = Static<typeof entrySchema>;
type Draft = Omit<ApprovalReceipt, "id" | "recordedAt">;
const schema = Type.Object({ records: Type.Record(Type.String(), entrySchema),
  requests: Type.Record(Type.String(), Type.Object({ id: Type.String(), fingerprint: Type.String() }, { additionalProperties: false })) }, { additionalProperties: false });
type State = Static<typeof schema>;
const initial = (): State => ({ records: {}, requests: {} });
const History = defineDoc<State>({ kind: "ox.approval-history", version: 1, scope: "session", initial, checkpointWhen: (_, ops, info) => info.deltasSinceBase >= 31 || ops.length > 100 });
/** Decision 0293: every decision is kept. The recent ones stay where an earlier Host reads them; the older ones move to pages that never change again, so how many there have been never stops the next one. */
const recentLimit = 1_000, pageSize = 500;
const Archive = defineDocFamily<State, null>({ kind: "ox.approval-history.archive", version: 1, scope: "session", family: true, initial, checkpointWhen: () => true });
const indexSchema = Type.Object({ pages: Type.Integer({ minimum: 0 }), rows: Type.Integer({ minimum: 0 }) }, { additionalProperties: false });
const Index = defineDoc<Static<typeof indexSchema>>({ kind: "ox.approval-history.index", version: 1, scope: "session", initial: () => ({ pages: 0, rows: 0 }), checkpointWhen: () => true });
/** Where a reader of the history is: the last decision they were given, and the page it was on. */
export type HistoryPosition = { id: string; page: number };
const invalid = () => new OxError("unavailable", "Approval history is invalid. No empty replacement was created.");
const newestFirst = (state: State) => Object.values(state.records).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || a.id.localeCompare(b.id));
const context = BACKGROUND_CONTEXT, hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
function validEntry(row: ApprovalReceipt) {
  if (!["browserAccess", "serviceAction"].includes(row.action) && !/^ox\.[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(row.action)) return false;
  if (!row.label.trim() || (row.origin === "page" ? row.conversationId !== null : row.conversationId === null)) return false;
  if (row.source === null) return true;
  try { const url = new URL(row.source); return ["http:", "https:"].includes(url.protocol) && url.origin === row.source; }
  catch { return false; }
}
function validated(state: State) {
  if (!Value.Check(schema, state)
    || Object.entries(state.records).some(([id, row]) => id !== row.id || !validEntry(row))
    || Object.keys(state.records).length !== Object.keys(state.requests).length
    || new Set(Object.values(state.requests).map(request => request.id)).size !== Object.keys(state.records).length
    || Object.entries(state.requests).some(([key, request]) => !/^[0-9a-f]{64}$/.test(key)
      || !/^[0-9a-f]{64}$/.test(request.fingerprint) || !state.records[request.id])) {
    throw invalid();
  }
  return state;
}
export class ApprovalHistoryStore {
  private readonly harness: Harness;
  private readonly changed?: () => void;
  constructor(harness: Harness, changed?: () => void) { this.harness = harness; this.changed = changed; }
  /** The recent decisions, and how many pages and older decisions there are, as of one moment. */
  private async current() {
    for (;;) {
      const index = await this.index(), recent = validated(await this.harness.snapshot(History, context) ?? initial());
      if ((await this.index()).pages === index.pages) return { recent, index };
    }
  }
  private async index() {
    const index = await this.harness.snapshot(Index, context) ?? { pages: 0, rows: 0 };
    if (!Value.Check(indexSchema, index)) throw invalid();
    return index;
  }
  private async archived(page: number) {
    const state = await this.harness.snapshot(Archive, String(page), context);
    if (!state) throw invalid();
    return newestFirst(validated(state));
  }
  async contentEmpty() {
    const { recent, index } = await this.current();
    return !Object.keys(recent.records).length && !Object.keys(recent.requests).length && !index.rows && !index.pages;
  }
  /** Refuses before anyone is asked when a decision could not be recorded. */
  async ready() { validated(await this.harness.snapshot(History, context) ?? initial()); }
  async recent() { return newestFirst((await this.current()).recent); }
  async list() {
    const { recent, index } = await this.current(), rows = newestFirst(recent);
    for (let page = index.pages - 1; page >= 0; page--) rows.push(...await this.archived(page));
    return rows;
  }
  /** The next `limit` decisions, newest first. What is archived was the end of the recent list, so a reader goes on from where they were whatever was decided since. */
  async page(limit: number, after?: HistoryPosition) {
    const { recent, index } = await this.current(), read = (page: number) => page === index.pages ? newestFirst(recent) : this.archived(page);
    let page = after ? after.page : index.pages, start = 0;
    while (after) {
      if (page > index.pages) throw new OxError("conflict", "The Approval history changed. Refresh before continuing.");
      const at = (await read(page)).findIndex(row => row.id === after.id);
      if (at >= 0) { start = at + 1; break; }
      page++;
    }
    const found: { row: ApprovalReceipt; page: number }[] = [];
    for (; page >= 0 && found.length <= limit; page--, start = 0) for (const row of (await read(page)).slice(start)) found.push({ row, page });
    const last = found[limit - 1];
    return { rows: found.slice(0, limit).map(entry => entry.row), total: index.rows + Object.keys(recent.records).length,
      next: found.length > limit ? { id: last!.row.id, page: last!.page } : null };
  }
  /** Moves the oldest decisions to pages of their own, in the transaction that needs their place. */
  private async archive(tx: Tx, state: State) {
    const index = await tx.doc(Index), keys = new Map(Object.entries(state.requests).map(([key, request]) => [request.id, key])), oldest = newestFirst(state).reverse();
    for (let start = 0; oldest.length - start > recentLimit - pageSize; start += pageSize) {
      const page = await tx.doc(Archive, String(index.pages), null), rows = oldest.slice(start, start + pageSize);
      for (const { id } of rows) {
        const key = keys.get(id)!;
        page.records[id] = Value.Clone(state.records[id]!); page.requests[key] = Value.Clone(state.requests[key]!);
        delete state.records[id]; delete state.requests[key];
      }
      index.pages++; index.rows += rows.length;
    }
  }
  async record(input: Draft, key: string) {
    if (!key) throw new OxError("invalid_state", "This authorization has no trusted request identity.");
    const request = hash(key), fingerprint = hash(JSON.stringify(input));
    const receipt = await this.harness.commit(async tx => {
      const state = validated(await tx.doc(History)), old = state.requests[request];
      if (old) {
        if (old.fingerprint !== fingerprint || !state.records[old.id]) throw new OxError("conflict", "This authorization receipt belongs to another decision.");
        return Value.Clone(state.records[old.id]!);
      }
      if (Object.keys(state.records).length >= recentLimit) await this.archive(tx, state);
      const id = crypto.randomUUID(), row: ApprovalReceipt = { ...input, id, recordedAt: new Date().toISOString() };
      if (!Value.Check(entrySchema, row) || !validEntry(row)) throw new OxError("invalid_argument", "This trusted authorization receipt is invalid.");
      state.records[id] = row; state.requests[request] = { id, fingerprint };
      return Value.Clone(row);
    }, context);
    this.changed?.();
    return receipt;
  }
}

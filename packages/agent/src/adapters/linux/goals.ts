import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { OxError } from "./functions";
import { goalActivityLimit, goalDraftSchema, goalPatchSchema, goalSchema, type Goal, type GoalPatch } from "./goal-contracts";
import { confirmFieldTimes, dateFields, dateNew, editsDoc, fieldsToApply, fieldTime, forgetItem, keepConflicts, keepReceipt, receiptFor, validEdits, type AppliedChange, type Edits } from "./field-times";
import { requireTodoLinks } from "./todos";
import { makeRoom, rollReceipts } from "../../core/retention";
import { discoveryChatVisible, discoverySignals, signalHash } from "./discovery-signals";

const stateSchema = Type.Object({
  records: Type.Record(Type.String(), goalSchema),
  requests: Type.Record(Type.String(), Type.Object({ fingerprint: Type.String(), id: Type.String({ format: "uuid" }) }, { additionalProperties: false })),
}, { additionalProperties: false });
type State = Static<typeof stateSchema>;
const initial = (): State => ({ records: {}, requests: {} });
const Goals = defineDoc<State>({
  kind: "ox.goals", version: 1, scope: "session", initial,
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
/** Decision 0105 (step 3, 3a): the goals' edits record (see field-times.ts). */
const GoalEdits = editsDoc("ox.goals.edits");
const context = BACKGROUND_CONTEXT;
const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const invalid = (message: string) => new OxError("invalid_argument", message, "Provide a nonempty goal title and explicit outcome criteria, with only declared fields.");
/** Decision 0105 (step 3, 3a): the fields a goal dates. */
const datedValues = (goal: Goal) => ({ title: goal.title, outcome: goal.outcome, completed: goal.completed });
export function goalInput<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw invalid([...Value.Errors(schema, value)].slice(0, 3).map(error => `${error.instancePath || "/"} ${error.message}`).join("; "));
  return value;
}
function validate(state: State) {
  if (!Value.Check(stateSchema, state) || Object.entries(state.records).some(([id, goal]) => id !== goal.id || goal.completed !== (goal.completedAt !== null))) {
    throw new OxError("unavailable", "The Goal store is invalid. No empty replacement was created.", "Restore or repair this Profile before changing goals.");
  }
  return state;
}
/** A goal by its id (own keys only: `__proto__` is no goal). */
const found = (state: State, id: string) => Object.hasOwn(state.records, id) ? state.records[id] : undefined;
function owned(state: State, id: string) {
  if (!Object.hasOwn(state.records, id)) throw new OxError("not_found", "This goal is unavailable in the current Profile.");
  return state.records[id]!;
}
function current(goal: Goal, revision: number) {
  if (goal.revision !== revision || goal.revision >= Number.MAX_SAFE_INTEGER) {
    throw new OxError("conflict", "This goal changed. Read the latest version before saving again.", "Use the current expectedRevision; do not blindly repeat the write.");
  }
}
export async function discoveryGoals(tx: Tx) { return Object.values(validate(await tx.doc(Goals)).records); }
export class GoalStore {
  private readonly harness: Harness;
  /** Decision 0105 (step 3, 3a): each field is dated as it changes (OPENOX_OFFLINE_EDITS); without it nothing is written to the edits record. */
  private readonly dated: boolean;
  constructor(harness: Harness, dated = false) { this.harness = harness; this.dated = dated; }
  /** The edits record in a transaction, when fields are dated. */
  private async editsIn(tx: Tx) { return this.dated ? validEdits(await tx.doc(GoalEdits)) : undefined; }
  /** Decision 0105 (step 3, 3a): the edits record as stored (undefined: never written). */
  async edits() { const stored = await this.harness.snapshot(GoalEdits, context); return stored && validEdits(stored as Edits); }
  /** Decision 0105 (step 4, 4a-2): when each dated field of each goal last changed (ms), by the goal's id (`title`, `outcome`, `completed`): its time at the
   * goal's revision, or (never dated there) when the goal last changed. */
  async fieldTimes() {
    const edits = await this.edits();
    return new Map((await this.list()).map(goal => [goal.id, Object.fromEntries(Object.keys(datedValues(goal)).map(field =>
      [field, edits ? fieldTime(edits, goal, field) : Date.parse(goal.updatedAt)])) as Record<string, number>] as const));
  }
  async confirmTimes(id: string, revision: number, times: Record<string, number>) {
    await this.harness.commit(async tx => {
      const goal = found(validate(await tx.doc(Goals)), id);
      if (goal?.revision === revision) confirmFieldTimes(validEdits(await tx.doc(GoalEdits)), goal, datedValues(goal), times);
    }, context);
  }
  async contentEmpty() {
    const state = validate(await this.harness.snapshot(Goals, context) ?? initial());
    return !Object.keys(state.records).length && !Object.keys(state.requests).length;
  }
  async list() {
    const state = validate(await this.harness.snapshot(Goals, context) ?? initial());
    return Object.values(state.records).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  async get(id: string) { return owned(validate(await this.harness.snapshot(Goals, context) ?? initial()), id); }
  async create(value: unknown, key: string, suggestion?: { conversation: number; text: string }) {
    const prepared = this.prepare(value, key, suggestion);
    return this.harness.commit(async tx => {
      if (suggestion && !await discoveryChatVisible(tx, suggestion.conversation, true))
        throw new OxError("permission_denied", "The original regular conversation is unavailable or chat-only.");
      return this.insert(tx, validate(await tx.doc(Goals)), prepared, suggestion, await this.editsIn(tx));
    }, context);
  }
  private prepare(value: unknown, key: string, suggestion?: { conversation: number; text: string }) {
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(key)) throw invalid("Provide a stable Idempotency-Key of 1-160 ASCII letters, numbers, dots, colons, underscores or hyphens.");
    const input = goalInput(goalDraftSchema, value), title = input.title.trim(), outcome = input.outcome.trim();
    if (!title || !outcome) throw invalid("Enter a goal title and explicit outcome criteria.");
    const draft = { title, outcome, notes: input.notes ?? "", category: input.category ?? null, todoIds: input.todoIds ?? [], ...(input.scheduleIds ? { scheduleIds: input.scheduleIds } : {}) };
    const step = suggestion?.text.trim();
    if (suggestion && (!step || step.length > 500)) throw invalid("A suggested step must contain 1–500 characters.");
    return { draft, step, request: hash(key), fingerprint: hash(JSON.stringify(suggestion ? { ...draft, suggestedStep: step, conversation: suggestion.conversation } : draft)) };
  }
  /** `made`: when a device made it without the Host (its fields are dated then). */
  private async insert(tx: Tx, state: State, { draft, step, request, fingerprint }: ReturnType<GoalStore["prepare"]>, suggestion?: { conversation: number; text: string }, edits?: Edits,
    made?: number) {
    const previous = state.requests[request];
    if (previous) {
      if (previous.fingerprint !== fingerprint || !Object.hasOwn(state.records, previous.id)) {
        throw new OxError("conflict", "This request key belongs to a different or deleted goal.", "Inspect current goals; use a new key only for a genuinely new creation.");
      }
      return { goal: Value.Clone(state.records[previous.id]!), replayed: true };
    }
    await requireTodoLinks(tx, draft.todoIds);
    const left = makeRoom(state.records, 500, goal => goal.completed, goal => goal.completedAt ?? goal.updatedAt);
    if (!left) throw new OxError("limit_exceeded", "You have 500 open goals. Complete or delete one, then try again.", "Tell the user the list is full of open goals and ask which one to complete or delete.");
    if (left.length) {
      const signals = (await discoverySignals(tx)).goals;
      for (const old of left) { delete signals[old]; if (edits) forgetItem(edits, old); }
    }
    rollReceipts(state.requests, 5_000);
    const id = crypto.randomUUID(), at = Date.now(), now = new Date(at).toISOString();
    const first = draft.notes.split("\n").map(line => line.trim()).find(Boolean) ?? "";
    const goal: Goal = { id, ...draft, activity: [{ at: now, kind: "created", headline: "", detail: first.slice(0, 500) }], completed: false, completedAt: null, revision: 1, createdAt: now, updatedAt: now };
    state.records[id] = goal; state.requests[request] = { fingerprint, id };
    if (edits) dateNew(edits, id, Object.keys(datedValues(goal)), made ?? at);
    if (suggestion && step) (await discoverySignals(tx)).goals[id] = { conversation: suggestion.conversation, outcomeHash: signalHash(JSON.stringify([draft.title, draft.outcome])), step };
    return { goal: Value.Clone(goal), replayed: false };
  }
  async update(id: string, value: unknown) {
    const patch = goalInput(goalPatchSchema, value);
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Goals)), goal = owned(state, id);
      current(goal, patch.expectedRevision);
      const now = Date.now(), edits = await this.editsIn(tx);
      await this.change(tx, goal, patch, now, edits && { edits, at: now });
      return Value.Clone(goal);
    }, context);
  }
  /** A checked patch, in the transaction; each field it changes is dated (decision 0105, 3a). */
  private async change(tx: Tx, goal: Goal, patch: Omit<GoalPatch, "expectedRevision">, time: number, dating?: { edits: Edits; at: number | null; explicit?: string[] }) {
    if (patch.todoIds !== undefined) await requireTodoLinks(tx, patch.todoIds.filter(id => !goal.todoIds.includes(id)));
    const before = { values: datedValues(goal), updatedAt: goal.updatedAt, revision: goal.revision };
    const title = (patch.title ?? goal.title).trim(), outcome = (patch.outcome ?? goal.outcome).trim();
    if (!title || !outcome) throw invalid("Enter a goal title and explicit outcome criteria.");
    const completed = patch.completed ?? goal.completed, now = new Date(time).toISOString();
    const status = patch.status?.replace(/\s+/g, " ").trim();
    const notes = patch.notes ?? (status ? [...goal.notes.split("\n"), status].filter(line => line.trim()).join("\n").slice(-8_000).replace(/^[^\n]*\n(?=[\s\S]{7000})/, "") : goal.notes);
    if (status) goal.activity = [{ at: now, kind: "update" as const, headline: patch.headline?.replace(/\s+/g, " ").trim().slice(0, 200) ?? "", detail: status.slice(0, 500) },
      ...goal.activity ?? []].slice(0, goalActivityLimit);
    if (patch.scheduleIds !== undefined) goal.scheduleIds = patch.scheduleIds;
    Object.assign(goal, { title, outcome, notes, todoIds: patch.todoIds ?? goal.todoIds,
      category: patch.category === undefined ? goal.category : patch.category, completed,
      completedAt: completed ? goal.completedAt ?? now : null, revision: goal.revision + 1, updatedAt: now });
    if (dating) dateFields(dating.edits, goal, datedValues, before, dating.at, dating.explicit);
  }
  /** Decision 0105 (step 3, 3a): a goal made on a device without the Host, created once (`change`, the change's id, is its key), its fields dated when the
   * device made it (`at`, never later than now). */
  async applyCreate(change: string, value: unknown, at: number): Promise<AppliedChange<Goal>> {
    const prepared = this.prepare(value, change);
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Goals)), edits = validEdits(await tx.doc(GoalEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) { const kept = found(state, receipt.id); return { result: receipt.result, item: kept && Value.Clone(kept), changed: false }; }
      const { goal, replayed } = await this.insert(tx, state, prepared, undefined, edits, Math.min(at, Date.now()));
      keepReceipt(edits, key, { at: Date.now(), result: "applied", id: goal.id });
      return { result: "applied", item: goal, changed: !replayed };
    }, context);
  }
  /** Decision 0105 (step 3, 3a): a change made on a device without the Host to the goal as it was at `revision`, at the device's time `at`: applied if the goal
   * is still at that revision; once it has moved on, each field only if `at` is later than the field's own time (the latest wins, per field). The same
   * change sent again is answered as the first time. */
  async applyUpdate(change: string, id: string, revision: number, at: number, fields: Record<string, unknown>, options: { recover?: boolean } = {}): Promise<AppliedChange<Goal>> {
    const { expectedRevision: _, ...patch } = goalInput(goalPatchSchema, { ...fields, expectedRevision: revision });
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Goals)), edits = validEdits(await tx.doc(GoalEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) { const kept = found(state, receipt.id); return { result: receipt.result, item: kept && Value.Clone(kept), changed: false }; }
      const goal = found(state, id);
      if (!goal) return { result: "gone", changed: false };
      const { moved, taken, explicit, changed, conflicts, stamp } = fieldsToApply(edits, goal, revision, at, patch, undefined, options.recover);
      if (conflicts.length) await keepConflicts(tx, "goal", id, key, conflicts);
      if (changed && goal.revision >= Number.MAX_SAFE_INTEGER) current(goal, revision);
      if (changed) await this.change(tx, goal, taken, Date.now(), { edits, at: stamp, explicit });
      keepReceipt(edits, key, { at: Date.now(), result: moved ? "merged" : "applied", id });
      return { result: moved ? "merged" : "applied", item: Value.Clone(goal), changed, ...conflicts.length ? { conflicted: true } : {} };
    }, context);
  }
  /** Decision 0105 (step 3, 3e): a goal deleted on a device without the Host, on `revision` (what the device read, or what the Host's question showed):
   * deleted, as the route deletes it, if it's still at that revision, and kept by the change's id; moved on since, nothing is deleted and the answer asks,
   * with the goal as it now is (no receipt). Gone: not there. */
  async applyDelete(change: string, id: string, revision: number): Promise<AppliedChange<Goal>> {
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Goals)), edits = validEdits(await tx.doc(GoalEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) return { result: receipt.result, changed: false };
      const goal = found(state, id);
      if (!goal) return { result: "gone", changed: false };
      if (goal.revision !== revision) return { result: "asks", item: Value.Clone(goal), changed: false };
      delete state.records[id];
      delete (await discoverySignals(tx)).goals[id];
      forgetItem(edits, id);
      keepReceipt(edits, key, { at: Date.now(), result: "applied", id });
      return { result: "applied", changed: true };
    }, context);
  }
  async delete(id: string, revision: number) {
    // Decision 0105 (step 3, 3a): its times go with it, from an edits record that exists (none is made for this).
    const edits = this.dated || await this.harness.snapshot(GoalEdits, context) !== undefined;
    await this.harness.commit(async tx => {
      const state = validate(await tx.doc(Goals));
      current(owned(state, id), revision); delete state.records[id];
      delete (await discoverySignals(tx)).goals[id];
      if (edits) forgetItem(validEdits(await tx.doc(GoalEdits)), id);
    }, context);
    return { deleted: true as const };
  }
}

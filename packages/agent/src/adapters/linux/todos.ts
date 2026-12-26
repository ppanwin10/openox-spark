import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { OxError } from "./functions";
import { cancelNotice, enqueueNotice, InboxState, type InboxDraft } from "./inbox";
import { makeRoom, rollReceipts } from "../../core/retention";
import { todoDraftSchema, todoPatchSchema, todoSchema, type Todo, type TodoPatch } from "./todo-contracts";
import { confirmFieldTimes, dateFields, dateNew, editsDoc, fieldsToApply, fieldTime, forgetItem, keepConflicts, keepReceipt, keepTimes, receiptFor, validEdits, type AppliedChange, type Edits } from "./field-times";

const recordSchema = Type.Object({
  todo: todoSchema, reminderId: Type.Union([Type.String({ format: "uuid" }), Type.Null()]),
}, { additionalProperties: false });
const stateSchema = Type.Object({
  records: Type.Record(Type.String(), recordSchema),
  requests: Type.Record(Type.String(), Type.Object({ fingerprint: Type.String(), id: Type.String({ format: "uuid" }) }, { additionalProperties: false })),
}, { additionalProperties: false });
type State = Static<typeof stateSchema>;
type TodoRecord = State["records"][string];
const initial = (): State => ({ records: {}, requests: {} });
const Todos = defineDoc<State>({
  kind: "ox.todos", version: 1, scope: "session", initial,
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
/** Decision 0105 (step 3, 3a): the to-dos' edits record (see field-times.ts). */
const TodoEdits = editsDoc("ox.todos.edits");
const context = BACKGROUND_CONTEXT;
const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const invalid = (message: string) => new OxError("invalid_argument", message, "Use a nonempty title and, for a reminder, an offset-bearing timestamp with its explicit IANA time zone.");
const conflict = () => new OxError("conflict", "This Todo changed. Read the latest version before saving again.", "List Todos and use the current revision; do not blindly repeat this write.");
/** Decision 0105 (step 3, 3a): the fields a to-do dates, and the patch fields each covers: a reminder's time is its instant, zone and planned date together. */
const datedValues = (todo: Todo) => ({ title: todo.title, completed: todo.completed, dueAt: [todo.dueAt, todo.timeZone, todo.plannedFor ?? null] });
const datedAs: Record<string, string> = { title: "title", completed: "completed", dueAt: "dueAt", timeZone: "dueAt", plannedFor: "dueAt" };

export function todoInput<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw invalid([...Value.Errors(schema, value)].slice(0, 3).map(error => `${error.instancePath || "/"} ${error.message}`).join("; "));
  return value;
}

function validate(state: State) {
  if (!Value.Check(stateSchema, state) || Object.entries(state.records).some(([id, record]) => id !== record.todo.id)) {
    throw new OxError("unavailable", "The Todo store is invalid. No empty replacement was created.", "Restore or repair this Profile before changing Todos.");
  }
  return state;
}

export async function requireTodoLinks(tx: Tx, ids: readonly string[]) {
  if (!ids.length) return;
  const state = validate(await tx.doc(Todos));
  if (ids.some(id => !Object.hasOwn(state.records, id))) throw new OxError("invalid_argument", "A linked Todo is unavailable in the current Profile.");
}
export async function discoveryTodos(tx: Tx) { return validate(await tx.doc(Todos)).records; }

function timing(dueAt: string | null, timeZone: string | null) {
  if (dueAt === null) {
    if (timeZone !== null) throw invalid("A time zone requires an explicit reminder time.");
    return { dueAt: null, timeZone: null };
  }
  if (!timeZone) throw invalid("Choose the IANA time zone for this reminder.");
  try { new Intl.DateTimeFormat("en", { timeZone }).format(0); }
  catch { throw invalid("Choose a valid IANA time zone."); }
  return { dueAt: new Date(dueAt).toISOString(), timeZone };
}

export class TodoStore {
  private readonly harness: Harness;
  /** Decision 0105 (step 3, 3a): each field is dated as it changes (OPENOX_OFFLINE_EDITS); without it nothing is written to the edits record. */
  private readonly dated: boolean;
  constructor(harness: Harness, dated = false) { this.harness = harness; this.dated = dated; }
  /** The edits record in a transaction, when fields are dated. */
  private async editsIn(tx: Tx) { return this.dated ? validEdits(await tx.doc(TodoEdits)) : undefined; }
  /** Decision 0105 (step 3, 3a): the edits record as stored (undefined: never written). */
  async edits() { const stored = await this.harness.snapshot(TodoEdits, context); return stored && validEdits(stored as Edits); }
  /** Decision 0105 (step 4, 4a-2): when each dated field of each to-do last changed (ms), by the to-do's id and the fields as dated here (`title`,
   * `completed`, `dueAt`): its time at the to-do's revision, or (never dated there) when the to-do last changed. */
  async fieldTimes() {
    const edits = await this.edits();
    return new Map((await this.list()).map(todo => [todo.id, Object.fromEntries(Object.keys(datedValues(todo)).map(field =>
      [field, edits ? fieldTime(edits, todo, field) : Date.parse(todo.updatedAt)])) as Record<string, number>] as const));
  }
  async confirmTimes(id: string, revision: number, times: Record<string, number>) {
    await this.harness.commit(async tx => {
      const todo = this.found(validate(await tx.doc(Todos)), id)?.todo;
      if (todo?.revision === revision) confirmFieldTimes(validEdits(await tx.doc(TodoEdits)), todo, datedValues(todo), times);
    }, context);
  }
  async contentEmpty() {
    const state = validate(await this.harness.snapshot(Todos, context) ?? initial());
    return !Object.keys(state.records).length && !Object.keys(state.requests).length;
  }

  async list() {
    const state = validate(await this.harness.snapshot(Todos, context) ?? initial());
    return Object.values(state.records).map(record => record.todo).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  async get(id: string) {
    const state = validate(await this.harness.snapshot(Todos, context) ?? initial());
    return this.owned(state, id).todo;
  }

  /** A to-do by its id (own keys only: `__proto__` is no to-do). */
  private found(state: State, id: string) { return Object.hasOwn(state.records, id) ? state.records[id] : undefined; }

  private owned(state: State, id: string) {
    if (!Object.hasOwn(state.records, id)) throw new OxError("not_found", "This Todo is unavailable in the current Profile.", "List Todos before choosing one.");
    return state.records[id]!;
  }

  /** `reminderUsed`: the Todo's reminder already went off elsewhere (decision 0083: a device that joined this computer alerted it before handing it over). */
  async create(value: unknown, key: string, origin?: { conversationId: number }, options: { reminderUsed?: boolean; verify?: () => void } = {}) {
    const prepared = this.prepare(value, key, origin);
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos)), edits = await this.editsIn(tx);
      options.verify?.();
      return this.insert(state, prepared, options, edits);
    }, context);
  }

  private prepare(value: unknown, key: string, origin?: { conversationId: number }) {
    if (!/^[A-Za-z0-9._:-]{1,160}$/.test(key)) throw invalid("Provide a stable Idempotency-Key of 1-160 ASCII letters, numbers, dots, colons, underscores or hyphens.");
    const input = todoInput(todoDraftSchema, value);
    const title = input.title.trim();
    if (!title) throw invalid("Enter a Todo title.");
    if (origin && (!Number.isSafeInteger(origin.conversationId) || origin.conversationId < 0)) throw invalid("Choose an original source conversation.");
    if (input.plannedFor && (input.dueAt || !Number.isFinite(Date.parse(`${input.plannedFor.date}T00:00:00Z`))
      || new Date(`${input.plannedFor.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.plannedFor.date)) throw invalid("A date-only plan cannot also have a reminder instant.");
    if (input.plannedFor) timing(`${input.plannedFor.date}T00:00:00Z`, input.plannedFor.timeZone);
    const draft = { title, notes: input.notes ?? "", ...timing(input.dueAt ?? null, input.timeZone ?? null),
      ...(input.plannedFor !== undefined ? { plannedFor: input.plannedFor } : {}), ...(origin ? { conversationId: origin.conversationId } : {}) };
    return { draft, request: hash(key), fingerprint: hash(JSON.stringify(draft)) };
  }

  /** `made`: when a device made it without the Host (its fields are dated then). */
  private insert(state: State, { draft, request, fingerprint }: ReturnType<TodoStore["prepare"]>, options: { reminderUsed?: boolean } = {}, edits?: Edits, made?: number) {
    const previous = state.requests[request];
    if (previous) {
      if (previous.fingerprint !== fingerprint || !Object.hasOwn(state.records, previous.id)) throw new OxError("conflict", "This request key belongs to a different or deleted Todo.", "Inspect the current Todos; use a new key only for a genuinely new creation.");
      return { todo: Value.Clone(state.records[previous.id]!.todo), replayed: true };
    }
    const left = makeRoom(state.records, 500, record => record.todo.completed, record => record.todo.updatedAt);
    if (!left) throw new OxError("limit_exceeded", "You have 500 open to-dos. Complete or delete one, then try again.", "Tell the user the list is full of open to-dos and ask which one to complete or delete.");
    if (edits) for (const old of left) forgetItem(edits, old);
    rollReceipts(state.requests, 5_000);
    const id = crypto.randomUUID(), at = Date.now(), now = new Date(at).toISOString();
    const used = draft.dueAt !== null && options.reminderUsed === true;
    const todo: Todo = { id, ...draft, completed: false, revision: 1, reminder: draft.dueAt === null ? null : used ? "queued" : "pending", reminderQueuedAt: used ? now : null,
      createdAt: now, updatedAt: now };
    state.records[id] = { todo, reminderId: todo.reminder ? crypto.randomUUID() : null };
    state.requests[request] = { fingerprint, id };
    if (edits) dateNew(edits, id, Object.keys(datedValues(todo)), made ?? at);
    return { todo: Value.Clone(todo), replayed: false };
  }

  async update(id: string, value: unknown) {
    const patch = todoInput(todoPatchSchema, value);
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos));
      const record = this.owned(state, id), todo = record.todo;
      if (todo.revision !== patch.expectedRevision || todo.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
      const now = Date.now(), edits = await this.editsIn(tx);
      await this.change(tx, record, patch, now, edits && { edits, at: now });
      return Value.Clone(todo);
    }, context);
  }

  /** A checked patch, in the transaction: the reminder follows the time and completion, and each field it changes is dated (decision 0105, 3a). `reminderUsed`
   * (decision 0105, step 4, 4a): a new time's reminder already went off on the device that set it, so it doesn't go off here too. */
  private async change(tx: Tx, record: TodoRecord, patch: Omit<TodoPatch, "expectedRevision">, time: number, dating?: { edits: Edits; at: number | null; explicit?: string[] },
    options: { reminderUsed?: boolean } = {}) {
    const todo = record.todo, before = { values: datedValues(todo), updatedAt: todo.updatedAt, revision: todo.revision };
    const title = (patch.title ?? todo.title).trim();
    if (!title) throw invalid("Enter a Todo title.");
    const next = { title, notes: patch.notes ?? todo.notes, completed: patch.completed ?? todo.completed,
      ...timing(patch.dueAt === undefined ? todo.dueAt : patch.dueAt, patch.timeZone === undefined ? todo.timeZone : patch.timeZone) };
    const plannedFor = patch.plannedFor === undefined ? todo.plannedFor : patch.plannedFor;
    if (plannedFor) timing(`${plannedFor.date}T00:00:00Z`, plannedFor.timeZone);
    const rescheduled = next.dueAt !== todo.dueAt || next.timeZone !== todo.timeZone;
    const now = new Date(time).toISOString();
    if (next.completed || rescheduled) {
      cancelNotice(await tx.doc(InboxState), record.reminderId, now);
      record.reminderId = !next.completed && next.dueAt !== null ? crypto.randomUUID() : null;
      todo.reminder = record.reminderId === null ? null : "pending";
      todo.reminderQueuedAt = null;
      if (rescheduled && options.reminderUsed && todo.reminder === "pending") { todo.reminder = "queued"; todo.reminderQueuedAt = now; }
    }
    Object.assign(todo, next, { ...(plannedFor === undefined ? {} : { plannedFor: next.dueAt === null ? plannedFor : null }),
      revision: todo.revision + 1, updatedAt: now });
    if (dating) dateFields(dating.edits, todo, datedValues, before, dating.at, dating.explicit);
  }

  /** Decision 0105 (step 3, 3a): a to-do made on a device without the Host, created once (`change`, the change's id, is its key), its fields dated when the
   * device made it (`at`, never later than now), so what the device changed on it after isn't beaten by when it arrived. */
  async applyCreate(change: string, value: unknown, at: number): Promise<AppliedChange<Todo>> {
    const prepared = this.prepare(value, change);
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos)), edits = validEdits(await tx.doc(TodoEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) { const kept = this.found(state, receipt.id); return { result: receipt.result, item: kept && Value.Clone(kept.todo), changed: false }; }
      const { todo, replayed } = this.insert(state, prepared, {}, edits, Math.min(at, Date.now()));
      keepReceipt(edits, key, { at: Date.now(), result: "applied", id: todo.id });
      return { result: "applied", item: todo, changed: !replayed };
    }, context);
  }

  /** Decision 0105 (step 3, 3a): a change made on a device without the Host to the to-do as it was at `revision`, at the device's time `at`: applied if the
   * to-do is still at that revision; once it has moved on, each field only if `at` is later than the field's own time (the latest wins, per field). The same
   * change sent again is answered as the first time. Step 4 (4a): a merge from a device's own agent applies its changes the same way; `reminderUsed`, see
   * `change`. */
  async applyUpdate(change: string, id: string, revision: number, at: number, fields: Record<string, unknown>, options: { reminderUsed?: boolean; recover?: boolean } = {}): Promise<AppliedChange<Todo>> {
    const { expectedRevision: _, ...patch } = todoInput(todoPatchSchema, { ...fields, expectedRevision: revision });
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos)), edits = validEdits(await tx.doc(TodoEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) { const kept = this.found(state, receipt.id); return { result: receipt.result, item: kept && Value.Clone(kept.todo), changed: false }; }
      const record = this.found(state, id);
      if (!record) return { result: "gone", changed: false };
      const { moved, taken, explicit, changed, conflicts, stamp } = fieldsToApply(edits, record.todo, revision, at, patch, datedAs, options.recover);
      if (conflicts.length) await keepConflicts(tx, "todo", id, key, conflicts);
      if (changed && record.todo.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
      if (changed) await this.change(tx, record, taken, Date.now(), { edits, at: stamp, explicit }, options);
      keepReceipt(edits, key, { at: Date.now(), result: moved ? "merged" : "applied", id });
      return { result: moved ? "merged" : "applied", item: Value.Clone(record.todo), changed, ...conflicts.length ? { conflicted: true } : {} };
    }, context);
  }

  /** Decision 0105 (step 3, 3e): a to-do deleted on a device without the Host, on `revision` (what the device read, or what the Host's question showed when
   * the person said delete it anyway): deleted, as the route deletes it, if it's still at that revision, and kept by the change's id so the same change sent
   * again is answered the same. Moved on since: nothing is deleted and the answer asks, with the to-do as it now is (no receipt: the change asks until it's
   * confirmed). Gone: not there. */
  async applyDelete(change: string, id: string, revision: number): Promise<AppliedChange<Todo>> {
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos)), edits = validEdits(await tx.doc(TodoEdits)), key = hash(change), receipt = receiptFor(edits, key);
      if (receipt) return { result: receipt.result, changed: false };
      const record = this.found(state, id);
      if (!record) return { result: "gone", changed: false };
      if (record.todo.revision !== revision) return { result: "asks", item: Value.Clone(record.todo), changed: false };
      cancelNotice(await tx.doc(InboxState), record.reminderId, new Date().toISOString());
      delete state.records[id];
      forgetItem(edits, id);
      keepReceipt(edits, key, { at: Date.now(), result: "applied", id });
      return { result: "applied", changed: true };
    }, context);
  }

  /** `keepNotice`: a reminder already queued still goes out (decision 0083: Undo removes a Todo whose reminder was the computer's to send). */
  async delete(id: string, expectedRevision: number, options: { keepNotice?: boolean } = {}) {
    // Decision 0105 (step 3, 3a): its times go with it, from an edits record that exists (none is made for this).
    const edits = this.dated || await this.harness.snapshot(TodoEdits, context) !== undefined;
    await this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos)), record = this.owned(state, id);
      if (record.todo.revision !== expectedRevision) throw conflict();
      if (!options.keepNotice) cancelNotice(await tx.doc(InboxState), record.reminderId, new Date().toISOString());
      delete state.records[id];
      if (edits) forgetItem(validEdits(await tx.doc(TodoEdits)), id);
    }, context);
    return { deleted: true as const };
  }

  /** Queues the reminders that are due; `skip` leaves some pending (decision 0083: on a phone, those held for or handed to a computer). */
  async queueDue(make: (todo: Todo, noticeId: string) => InboxDraft, skip?: (todo: Todo) => boolean) {
    const now = new Date().toISOString();
    return this.harness.commit(async tx => {
      const state = validate(await tx.doc(Todos));
      const due = Object.values(state.records).filter(record => !record.todo.completed && record.todo.reminder === "pending" && record.todo.dueAt !== null && record.todo.dueAt <= now
        && !skip?.(record.todo));
      if (!due.length) return [];
      const inbox = await tx.doc(InboxState), edits = await this.editsIn(tx);
      return due.map(record => {
        if (!record.reminderId || record.todo.revision >= Number.MAX_SAFE_INTEGER) throw new OxError("unavailable", "A Todo reminder has invalid identity or revision.");
        const before = { revision: record.todo.revision, updatedAt: record.todo.updatedAt };
        const notice = enqueueNotice(inbox, make(record.todo, record.reminderId), now);
        record.todo.reminder = "queued";
        record.todo.reminderQueuedAt = now;
        record.todo.updatedAt = now;
        record.todo.revision++;
        // Decision 0105 (step 3, 3a): no field changed, so each keeps its time (a device's change made before this still wins where it's later).
        if (edits) keepTimes(edits, record.todo.id, before, record.todo.revision, Object.keys(datedValues(record.todo)));
        return { todo: Value.Clone(record.todo), notice: Value.Clone(notice) };
      });
    }, context);
  }
}

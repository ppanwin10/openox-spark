import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { keepAnswer, keepConflicts, type EditConflict } from "./field-times";
import { OxError } from "./functions";

/** Decision 0105 (step 3, 3d): when a person last changed each of a chat's title, pin, archive and recall (ms, by the chat's id), so a change a device made
 * without the Host sets a field only where it's the latest; and what each such change did, by its id (hashed), so one sent again (its answer lost) is
 * answered as the first time (kept 30 days, and 10,000 at most). As 3a's edits record, without revisions (a chat has none). A document of its own: nothing
 * is added to a chat's own records, which a build without this reads. A field no person has changed since the gate has no time, the title the Host takes
 * from the first message included. */
export const chatFields = ["title", "favorite", "archived", "recall"] as const;
export type ChatField = typeof chatFields[number];
export type ChatAnswer = { result: "applied" | "merged" };
const stateSchema = Type.Object({
  changed: Type.Record(Type.String(), Type.Record(Type.String({ maxLength: 40 }), Type.Number({ minimum: 0 }))),
  applied: Type.Record(Type.String(), Type.Object({ at: Type.Number({ minimum: 0 }), result: Type.Union([Type.Literal("applied"), Type.Literal("merged")]) },
    { additionalProperties: false })),
}, { additionalProperties: false });
type State = Static<typeof stateSchema>;
const ChatEdits = defineDoc<State>({
  kind: "ox.chats.edits", version: 1, scope: "session", initial: () => ({ changed: {}, applied: {} }),
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
const context = BACKGROUND_CONTEXT;
function valid(state: State) {
  if (!Value.Check(stateSchema, state)) {
    throw new OxError("unavailable", "The record of when chats changed is invalid. No empty replacement was created.", "Restore or repair this Profile before changing chats.");
  }
  return state;
}

export class ChatEditsStore {
  private readonly harness: Harness;
  constructor(harness: Harness) { this.harness = harness; }
  private async stored() { const stored = await this.harness.snapshot(ChatEdits, context); return stored && valid(stored as State); }
  /** When a person last changed each field of this chat (a field without a time: never, since the gate). */
  async times(chat: number): Promise<Partial<Record<ChatField, number>>> {
    const changed = (await this.stored())?.changed;
    return changed && Object.hasOwn(changed, String(chat)) ? { ...changed[String(chat)] } : {};
  }
  /** What the change with this (hashed) id did, if it was applied before. */
  async answered(key: string): Promise<ChatAnswer | undefined> {
    const applied = (await this.stored())?.applied;
    return applied && Object.hasOwn(applied, key) ? { result: applied[key]!.result } : undefined;
  }
  /** Dates these fields of the chat at `at`, and keeps what a device's change did (`receipt`). Nothing to keep, nothing is written. */
  async record(chat: number, fields: readonly ChatField[], at: number, receipt?: { key: string; answer: ChatAnswer; conflicts?: EditConflict[] }) {
    if (!fields.length && !receipt) return;
    await this.harness.commit(async tx => {
      const state = valid(await tx.doc(ChatEdits)), id = String(chat);
      if (receipt?.conflicts?.length) await keepConflicts(tx, "chat", id, receipt.key, receipt.conflicts);
      if (fields.length) state.changed[id] = { ...Object.hasOwn(state.changed, id) ? state.changed[id] : {}, ...Object.fromEntries(fields.map(field => [field, at])) };
      if (receipt) keepAnswer(state.applied, receipt.key, { at: Date.now(), ...receipt.answer });
    }, context);
  }
  /** Deleted chats' times go with them (from a record that exists: none is made for this). */
  async forget(chats: readonly number[]) {
    const changed = (await this.stored())?.changed;
    if (!changed || !chats.some(chat => Object.hasOwn(changed, String(chat)))) return;
    await this.harness.commit(async tx => {
      const state = valid(await tx.doc(ChatEdits));
      for (const chat of chats) delete state.changed[String(chat)];
    }, context);
  }
  /** Decision 0105 (step 4, 4b): a chat that takes another's place (an Undo's fork) takes its times too. */
  async copy(from: number, to: number) {
    const changed = (await this.stored())?.changed;
    if (!changed || !Object.hasOwn(changed, String(from))) return;
    await this.harness.commit(async tx => {
      const state = valid(await tx.doc(ChatEdits));
      if (Object.hasOwn(state.changed, String(from))) state.changed[String(to)] = { ...state.changed[String(from)] };
    }, context);
  }
}

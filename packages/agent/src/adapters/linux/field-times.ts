import { defineDoc, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { OxError } from "./functions";
import { enqueueNotice, InboxState } from "./inbox";
import { stableID } from "./transcript";

/** Decision 0105 (step 3, 3a): beside a store's own document, its edits record: when each field of an item last changed (ms), so a change a device made
 * without the Host is applied, field by field, only where it's the latest; and what each such change did, by its id (hashed), so one sent again (its answer
 * lost) is answered as the first time and not applied twice (kept 30 days, and 10,000 at most). Nothing is added to the store's own document, whose strict
 * schema a build without this checks. An item's times count while they were written at its current revision; changed since without them (the gate off),
 * or never dated, an item counts its updatedAt for every field. */
const fieldTimesSchema = Type.Record(Type.String({ maxLength: 40 }), Type.Number({ minimum: 0 }));
type FieldTimes = Static<typeof fieldTimesSchema>;
const editsSchema = Type.Object({
  changed: Type.Record(Type.String(), Type.Object({ revision: Type.Integer({ minimum: 1 }), fields: fieldTimesSchema }, { additionalProperties: false })),
  applied: Type.Record(Type.String(), Type.Object({ at: Type.Number({ minimum: 0 }), result: Type.Union([Type.Literal("applied"), Type.Literal("merged")]),
    id: Type.String({ format: "uuid" }) }, { additionalProperties: false })),
}, { additionalProperties: false });
export type Edits = Static<typeof editsSchema>;
export const editsDoc = (kind: string) => defineDoc<Edits>({
  kind, version: 1, scope: "session", initial: () => ({ changed: {}, applied: {} }),
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
export function validEdits(edits: Edits) {
  if (!Value.Check(editsSchema, edits)) {
    throw new OxError("unavailable", "The record of when to-dos and goals changed is invalid. No empty replacement was created.", "Restore or repair this Profile before changing them.");
  }
  return edits;
}
type Dated = { id: string; revision: number; updatedAt: string };
export const fieldTime = (edits: Edits, item: Dated, field: string) => {
  const entry = edits.changed[item.id];
  return (entry?.revision === item.revision ? entry.fields[field] : undefined) ?? Date.parse(item.updatedAt);
};
export function confirmFieldTimes(edits: Edits, item: Dated, values: Record<string, unknown>, times: FieldTimes) {
  const fields = Object.fromEntries(Object.keys(values).map(field => [field, Math.max(fieldTime(edits, item, field), times[field] ?? 0)]));
  edits.changed[item.id] = { revision: item.revision, fields };
}
export type EditConflict = { field: string; here: unknown; other: unknown };
const labels: Record<string, [string, string]> = {
  title: ["title", "标题"], outcome: ["outcome", "完成标准"], completed: ["completion", "完成状态"], dueAt: ["reminder", "提醒时间"], timeZone: ["time zone", "时区"],
  favorite: ["pin", "置顶状态"], archived: ["archive status", "归档状态"], recall: ["recall", "跨聊天回忆"],
};
export async function keepConflicts(tx: Tx, kind: "chat" | "goal" | "todo", id: string, key: string, conflicts: EditConflict[]) {
  const inbox = await tx.doc(InboxState), now = new Date().toISOString();
  const [name, zh] = { chat: ["chat", "聊天"], goal: ["goal", "目标"], todo: ["to-do", "待办事项"] }[kind];
  const show = (value: unknown) => typeof value === "boolean" ? value ? "✓" : "✗" : value ?? "—";
  for (const { field, here, other } of conflicts) {
    const [label, labelZh] = labels[field]!, text = `1. ${show(here)}\n2. ${show(other)}`;
    const parts = text.length <= 600 ? [text] : text.match(/[\s\S]{1,300}/gu)!;
    for (const [index, body] of parts.entries()) {
      const notice = stableID(`edit:${kind}:${id}:${key}:${field}:${index}`), part = parts.length > 1 ? ` (${index + 1}/${parts.length})` : "";
      if (Object.hasOwn(inbox.records, notice)) continue;
      try {
        enqueueNotice(inbox, { id: notice, tag: `edit-${kind}`, targetUrl: `/#/${kind === "chat" ? "c" : `${kind}s`}/${id}`, urgency: "normal", occurredAt: now,
          title: { en: `Which ${name} ${label} should stay? Kept 1. Edit to use 2.${part}`, "zh-Hans": `${zh}${labelZh}有冲突。已保留第 1 项，编辑可改用第 2 项。${part}` },
          body: { en: body, "zh-Hans": body } }, now);
        inbox.records[notice]!.delivery.status = "in_app";
      } catch (error) {
        if (error instanceof OxError && error.code === "limit_exceeded") throw new OxError("unavailable", "The Inbox has no room for both edits yet.");
        throw error;
      }
    }
  }
}
export function fieldsToApply<T extends object>(edits: Edits, item: Dated, revision: number, at: number, patch: T, datedAs?: Record<string, string>, recover = false) {
  const current = item.revision === revision, updatedAt = Date.parse(item.updatedAt), fields = Object.entries(patch);
  const conflicts: EditConflict[] = [], times = edits.changed[item.id];
  const accepted = fields.filter(([field, other]) => {
    const date = datedAs?.[field] ?? field, latest = fieldTime(edits, item, date);
    if (current && latest <= updatedAt) return true;
    const legacy = times?.revision !== item.revision || times.fields[date] === undefined;
    if (recover && labels[field] && (!at || !latest || at === latest || legacy && at < latest)) {
      const here = Reflect.get(item, field);
      if (here !== other) conflicts.push({ field, here, other });
      return false;
    }
    return at > latest;
  });
  const explicit = accepted.map(([field]) => datedAs?.[field] ?? field);
  return { taken: Object.fromEntries(accepted) as T, explicit, changed: accepted.length > 0, moved: !current || accepted.length < fields.length,
    conflicts, stamp: recover && !at ? null : at };
}
/** A new item: every field dated at `at`. */
export function dateNew(edits: Edits, id: string, fields: readonly string[], at: number) {
  edits.changed[id] = { revision: 1, fields: Object.fromEntries(fields.map(field => [field, at])) };
}
/** Dates at `at` each field whose value (as `values` gives it) differs from `before` (taken before the change, with the item's updatedAt and revision), and
 * keeps the times with the item's new revision. */
export function dateFields<T extends Dated>(edits: Edits, item: T, values: (item: T) => Record<string, unknown>,
  before: { values: Record<string, unknown>; updatedAt: string; revision: number }, at: number | null, explicit?: readonly string[]) {
  const entry = edits.changed[item.id], known: FieldTimes = entry?.revision === before.revision ? entry.fields : {}, from = Date.parse(before.updatedAt);
  const fields: FieldTimes = {};
  for (const [field, value] of Object.entries(values(item))) {
    const time = known[field] ?? from;
    const changed = explicit?.includes(field) || JSON.stringify(value) !== JSON.stringify(before.values[field]);
    fields[field] = !changed ? time : at === null ? 0 : Math.max(time, at);
  }
  edits.changed[item.id] = { revision: item.revision, fields };
}
/** The item moved to a new revision without a field changing (a reminder queued): each field keeps its time. One without times at the revision it was at
 * gets them, each dated when the item last changed (as it counted until now), so the move itself dates nothing. */
export function keepTimes(edits: Edits, id: string, from: { revision: number; updatedAt: string }, to: number, fields: readonly string[]) {
  const entry = edits.changed[id];
  if (entry?.revision === from.revision) { entry.revision = to; return; }
  const at = Date.parse(from.updatedAt);
  edits.changed[id] = { revision: to, fields: Object.fromEntries(fields.map(field => [field, at])) };
}
export function forgetItem(edits: Edits, id: string) { if (edits.changed[id]) delete edits.changed[id]; }
/** What a change did, if it was applied before (own keys only). */
export const receiptFor = (edits: Edits, key: string) => Object.hasOwn(edits.applied, key) ? edits.applied[key] : undefined;
export function keepReceipt(edits: Edits, key: string, receipt: Edits["applied"][string]) { keepAnswer(edits.applied, key, receipt); }
/** Keeps what a change did under its (hashed) id: those more than 30 days older than it go, and past 10,000 the oldest. */
export function keepAnswer<T extends { at: number }>(receipts: Record<string, T>, key: string, receipt: T) {
  receipts[key] = receipt;
  const floor = receipt.at - 30 * 24 * 60 * 60 * 1000;
  for (const [stored, { at }] of Object.entries(receipts)) if (at < floor) delete receipts[stored];
  const over = Object.keys(receipts).length - 10_000;
  if (over > 0) for (const [stored] of Object.entries(receipts).sort((a, b) => a[1].at - b[1].at).slice(0, over)) delete receipts[stored];
}
/** What applying a change did: `changed`, whether the item changed (so devices are told). 3e: `asks`, a delete not made because the item changed since the
 * device read it (with the item as it now is). */
export type AppliedChange<T> = { result: "applied" | "merged" | "gone" | "asks"; item?: T; changed: boolean; conflicted?: boolean };

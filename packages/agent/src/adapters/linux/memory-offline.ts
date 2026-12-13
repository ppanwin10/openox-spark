import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { textLimit } from "../../profile/files";
import { keepAnswer } from "./field-times";
import { OxError } from "./functions";

/** Decision 0105 (step 3, 3b): what each change to memory a device made without the Host did, by its id (hashed), so one sent again (its answer lost) is
 * answered as the first time and suggests nothing twice (kept 30 days, and 10,000 at most): `file`, the Profile file holding the device's text when Review
 * couldn't take its lines (the first of `parts` when it took more than one). A document of its own: nothing is added to MEMORY.md or to the review queue's strict document, whose suggestions are ordinary
 * ones. */
const answerSchema = Type.Object({
  at: Type.Number({ minimum: 0 }), result: Type.Union([Type.Literal("applied"), Type.Literal("kept")]),
  review: Type.Optional(Type.Integer({ minimum: 0 })), removed: Type.Optional(Type.Integer({ minimum: 0 })), cut: Type.Optional(Type.Integer({ minimum: 0 })),
  file: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })), parts: Type.Optional(Type.Integer({ minimum: 2, maximum: 10 })),
}, { additionalProperties: false });
const stateSchema = Type.Object({ applied: Type.Record(Type.String(), answerSchema) }, { additionalProperties: false });
type State = Static<typeof stateSchema>;
export type MemoryAnswer = Omit<Static<typeof answerSchema>, "at">;
const OfflineMemory = defineDoc<State>({
  kind: "ox.memory.offline", version: 1, scope: "session", initial: () => ({ applied: {} }),
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
const context = BACKGROUND_CONTEXT;
function valid(state: State) {
  if (!Value.Check(stateSchema, state)) {
    throw new OxError("unavailable", "The record of memory changed without the Host is invalid. No empty replacement was created.", "Restore or repair this Profile before changing memory.");
  }
  return state;
}

export class OfflineMemoryStore {
  private readonly harness: Harness;
  constructor(harness: Harness) { this.harness = harness; }
  /** What the change with this (hashed) id did, if it was applied before. */
  async answered(key: string): Promise<MemoryAnswer | undefined> {
    const stored = await this.harness.snapshot(OfflineMemory, context);
    if (!stored) return undefined;
    const applied = valid(stored as State).applied;
    if (!Object.hasOwn(applied, key)) return undefined;
    const { at: _, ...answer } = applied[key]!;
    return answer;
  }
  async keep(key: string, answer: MemoryAnswer) {
    await this.harness.commit(async tx => { keepAnswer(valid(await tx.doc(OfflineMemory)).applied, key, { at: Date.now(), ...answer }); }, context);
  }
}

/** A memory line as an entry: without its list mark and the spaces around it (`- Likes tea` and `* Likes tea` are one). */
export const memoryEntry = (line: string) => line.trim().replace(/^[-*]\s+/, "").trim();
const entries = (text: string) => new Set(text.split(/\r?\n/).map(memoryEntry).filter(Boolean));
/** Decision 0105 (3b): memory changed on a device (`base` → `text`) while it changed on the Host too (`current`): the entries the device added or changed (in
 * its text, not in what it started from, not in the Host's), in order, once each; and how many it removed that the Host still has. */
export function memoryDifference(base: string, text: string, current: string) {
  const before = entries(base), host = entries(current), mine = entries(text);
  return { added: [...mine].filter(entry => !before.has(entry) && !host.has(entry)), removed: [...before].filter(entry => !mine.has(entry) && host.has(entry)).length };
}
/** Decision 0105 (3b): text in parts a Profile text file takes, split at lines (a line too long for one, at a character); joined, they're the text. */
export function memoryParts(text: string, limit = textLimit) {
  const parts: string[] = [];
  let part = "", size = 0;
  const push = () => { if (part) parts.push(part); part = ""; size = 0; };
  const utf8 = (point: number) => point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  for (const line of text.split(/(?<=\n)/)) {
    const bytes = new TextEncoder().encode(line).length;
    if (bytes <= limit) { if (size + bytes > limit) push(); part += line; size += bytes; continue; }
    // Longer than a part takes: split at characters, from the part it starts in.
    for (const char of line) {
      const charBytes = utf8(char.codePointAt(0)!);
      if (size + charBytes > limit) push();
      part += char; size += charBytes;
    }
  }
  push();
  return parts.length ? parts : [""];
}
/** An entry as a suggestion takes it (1,000 characters at most): a longer one is cut at a word, with "…". */
export function suggestionText(entry: string) {
  if (entry.length <= 1_000) return entry;
  const head = entry.slice(0, 999), space = /\s/.test(entry[999]!) ? head.length : head.search(/\s\S*$/);
  return `${(space > 0 ? head.slice(0, space) : head.replace(/[\uD800-\uDBFF]$/, "")).trimEnd()}…`;
}

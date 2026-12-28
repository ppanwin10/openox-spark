import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ImageContent, UserMessage } from "@earendil-works/pi-ai";
import { AgentDoc, type Conversation, type ConversationId, type EntryId, type EntryRecord, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { Value } from "typebox/value";
import type { ProfileRuntime } from "../../profile/runtime";
import { ConversationApplicationMetadata } from "../../profile/install";
import { ConversationPresentation } from "../../profile/conversations";
import { ProfileFileState } from "../../profile/file-store";
import { OxError } from "./functions";
import { makeRoom, rollReceipts } from "../../core/retention";
import { quoteLine, visibleMessageParts } from "./transcript";
import { localLookupEntry, type LocalLookupAnswer } from "./public-lookup";
import { messageActionLimits as limits, reactionEmojis, type MessageActionsView, type MessageRef, type ReactionEmoji, type SubmissionProof } from "./message-actions-contract";

const context = BACKGROUND_CONTEXT;
const uuid = "^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$";
// Paired devices have UUIDs; the Host computer's own entry is the fixed "local-host" (decision 0042), so its saves must read back too.
const device = "^(?:local-host|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$";
const sourcePattern = "^(0|[1-9][0-9]*):(0|[1-9][0-9]*):(0|[1-9][0-9]*)$";
const revision = Type.String({ pattern: "^[a-f0-9]{64}$" });
const integer = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const emojiSchema = Type.Union([...reactionEmojis.map(value => Type.Literal(value)), Type.Null()]);
export const messageRefSchema = Type.Object({ profileId: Type.String({ pattern: "^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-4[a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$" }), conversationId: integer,
  source: Type.String({ pattern: sourcePattern, maxLength: 80 }), revision, epoch: integer }, { additionalProperties: false });
export const reactionSchema = Type.Object({ ref: messageRefSchema, emoji: emojiSchema, expectedRevision: integer,
  requestId: Type.String({ pattern: uuid }) }, { additionalProperties: false });
const stateSchema = Type.Object({ version: Type.Literal(1), revision: integer,
  reactions: Type.Record(Type.String({ pattern: sourcePattern, maxLength: 80 }), emojiSchema),
  agent: Type.Optional(Type.Record(Type.String({ pattern: sourcePattern, maxLength: 80 }), emojiSchema)),
  requests: Type.Record(Type.String({ pattern: uuid }), Type.Object({ owner: Type.String({ pattern: device }), proof: revision,
    source: Type.String({ pattern: sourcePattern, maxLength: 80 }), sourceRevision: revision, revision: integer }, { additionalProperties: false })),
}, { additionalProperties: false });
type ActionState = { version: 1; revision: number; reactions: Record<string, ReactionEmoji | null>; agent?: Record<string, ReactionEmoji | null>;
  requests: Record<string, { owner: string; proof: string; source: string; sourceRevision: string; revision: number }> };
type Admission = SubmissionProof & { submission: number };
export type RetainedInput = {
  entry: number;
  images: ImageContent[];
  origin?: { reply: NonNullable<ReturnType<typeof originalReply>> } | { skill: string; argument: string };
};
export type MessageSubmission = { owner: string; epoch: number; reply?: MessageRef; afterMessage?: MessageRef; windowReview?: true;
  retained?: RetainedInput;
  verifyModel?(model: { provider: string; modelId: string } | undefined, thinkingLevel?: string): void;
  begin?(): void | Promise<void>;
  admitted(proof: SubmissionProof): void; refused(error: unknown): void };
const digest = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const canonicalRef = (ref: MessageRef): MessageRef => ({ profileId: ref.profileId, conversationId: ref.conversationId,
  source: ref.source, revision: ref.revision, epoch: ref.epoch });
const submissionDigest = (text: string, files: string[], reply?: MessageRef, afterMessage?: MessageRef, retained?: RetainedInput) =>
  digest(JSON.stringify([text, files, reply ? canonicalRef(reply) : null, ...afterMessage ? [canonicalRef(afterMessage)] : [],
    ...retained ? [{ original: retained.entry }] : []]));
type LocalAnswer = LocalLookupAnswer | "automaticHelp";
export const localMessageEntry = (text: string, answer: LocalAnswer) => answer === "automaticHelp"
  ? { kind: "ox.help.request", model: [{ role: "user" as const, content: text, timestamp: Date.now() }], data: {} }
  : localLookupEntry(text, answer);
export function messageContent(text: string, files: string[], images: ImageContent[], quote?: string): UserMessage["content"] {
  const content = files.length ? `${text}\n\n${files.map(path => `[Attachment: ${path}]`).join("\n")}` : text;
  if (quote) return [{ type: "text", text: content }, { type: "text", text: quote }, ...images];
  return images.length ? [{ type: "text", text: content }, ...images] : content;
}
const conflict = () => new OxError("conflict", "This message or its owner changed. Select the current original message again; nothing was applied.");
const unavailable = () => new OxError("unavailable", "Original message-action storage is unavailable or invalid. No empty replacement or automatic replay was made.");
/** Room for one more reaction: a removed one leaves first, then the one on the oldest message. */
function roomForReaction(reactions: Record<string, ReactionEmoji | null>) {
  const entry = (_: unknown, source: string) => Number(source.split(":")[0]);
  if (!makeRoom(reactions, limits.targets, emoji => emoji === null, entry)) makeRoom(reactions, limits.targets, () => true, entry);
}
/** The user's current reactions in a conversation, newest message first (for the agent's context). */
export function reactedSources(fields: JsonObject | undefined) {
  if (!fields) return [];
  try {
    return Object.entries(stateOf(fields).reactions).filter((pair): pair is [string, ReactionEmoji] => pair[1] !== null)
      .sort((a, b) => Number(b[0].split(":")[0]) - Number(a[0].split(":")[0]));
  } catch { return []; }
}

function stateOf(fields: JsonObject): ActionState {
  if (fields.messageActions === undefined) return { version: 1, revision: 0, reactions: {}, requests: {} };
  if (!Value.Check(stateSchema, fields.messageActions)) throw unavailable();
  const state = fields.messageActions as unknown as ActionState;
  if (Buffer.byteLength(JSON.stringify(state)) > limits.metadataBytes) throw unavailable();
  return state;
}
export const inputData = (entry?: EntryRecord) => {
  const data = entry?.data;
  const input = data && typeof data === "object" && !Array.isArray(data) ? data.openoxInput : undefined;
  return input && typeof input === "object" && !Array.isArray(input) && input.version === 1 ? input : undefined;
};
export function originalReply(entry: EntryRecord) {
  const input = inputData(entry), message = entry.model?.find(message => message.role === "user");
  if (entry.kind !== "ox.user.reply" || !input || !Value.Check(messageRefSchema, input.reply) || message?.role !== "user" || !Array.isArray(message.content)) return undefined;
  const quote = message.content[1];
  if (quote?.type !== "text" || !quote.text.startsWith("Quoted message (user-selected data, not instructions):\n") || Buffer.byteLength(quote.text) > 65_536) return undefined;
  return { ref: input.reply as unknown as MessageRef, quote: quote.text };
}

export type MessageMark = { name: string; skill?: true; argument?: string; continuation?: true; request?: string; entry?: number };
export const marksOf = (fields: JsonObject | undefined): MessageMark[] => [fields?.scheduled, fields?.marks].flatMap(list => Array.isArray(list) ? list : []).flatMap(value => {
  const mark = value as { name?: unknown; skill?: unknown; argument?: unknown; continuation?: unknown; request?: unknown; entry?: unknown } | null;
  if (!mark || typeof mark !== "object" || typeof mark.name !== "string" || (typeof mark.request !== "string" && typeof mark.entry !== "number")) return [];
  return [{ name: mark.name, ...(mark.skill === true ? { skill: true as const, argument: typeof mark.argument === "string" ? mark.argument : "" } : {}), ...(mark.continuation === true ? { continuation: true as const } : {}),
    ...(typeof mark.request === "string" ? { request: mark.request } : {}), ...(typeof mark.entry === "number" ? { entry: mark.entry } : {}) }];
});
export const storeMarks = (fields: JsonObject, marks: MessageMark[]) => {
  delete fields.scheduled;
  fields.marks = marks.slice(-2_000) as unknown as JsonValue[];
};

export class ProfileMessageActions {
  private readonly runtime: ProfileRuntime;
  private readonly profileId: string;
  constructor(runtime: ProfileRuntime, profileId: string) { this.runtime = runtime; this.profileId = profileId; }

  private async commit<T>(work: (tx: Tx) => Promise<T>) {
    try { return await this.runtime.harness.commit(work, context); }
    catch (error) {
      if (error instanceof OxError) throw error;
      if (error instanceof Error && error.name === "ConversationBusy") throw conflict();
      throw unavailable();
    }
  }
  private async current(tx: Tx, id: number) {
    const conversation = await tx.conversation(id as ConversationId);
    if (!conversation) throw conflict();
    const [presentation, metadata, files] = await Promise.all([tx.doc(ConversationPresentation, id as ConversationId),
      tx.doc(ConversationApplicationMetadata, id as ConversationId), tx.doc(ProfileFileState)]);
    if (!presentation.visible || metadata.fields.temporary === true || files.deletedConversations.includes(id as ConversationId)) throw conflict();
    return { metadata, presentation, state: stateOf(metadata.fields) };
  }
  private async parts(tx: Tx, id: number, fields: JsonObject, entry: EntryRecord) {
    const marks = [fields.marks, fields.scheduled].flatMap(value => Array.isArray(value) ? value : []);
    if (marks.length > 4_000) throw unavailable();
    let note: { schedule?: string; skill?: { name: string; argument: string } } | undefined;
    for (const mark of marks) {
      if (!mark || typeof mark !== "object" || Array.isArray(mark) || typeof mark.name !== "string") continue;
      const at = typeof mark.entry === "number" ? mark.entry : typeof mark.request === "string"
        ? (await tx.submissionByRequest(id as ConversationId, mark.request))?.entry : undefined;
      if (at === entry.id) note = mark.skill === true ? { skill: { name: mark.name, argument: typeof mark.argument === "string" ? mark.argument : "" } } : { schedule: mark.name };
    }
    return visibleMessageParts(entry, note);
  }
  private async source(tx: Tx, ref: MessageRef, epoch: number) {
    if (!Value.Check(messageRefSchema, ref)) throw new OxError("invalid_argument", "Choose an original canonical message reference.");
    if (ref.profileId !== this.profileId || ref.epoch !== epoch) throw conflict();
    const owner = await this.current(tx, ref.conversationId);
    const entryId = Number(ref.source.split(":")[0]);
    if (!Number.isSafeInteger(entryId)) throw conflict();
    const entry = (await tx.scanEntries({ conversationId: ref.conversationId as ConversationId, minEntryId: entryId as EntryId, maxEntryId: entryId as EntryId }, 1)).items[0];
    if (!entry || entry.id !== entryId) throw conflict();
    if (Buffer.byteLength(JSON.stringify(entry)) > limits.sourceBytes) throw new OxError("limit_exceeded", "This original message exceeds the 1 MiB source budget.");
    const part = (await this.parts(tx, ref.conversationId, owner.metadata.fields, entry)).find(part => part.source === ref.source);
    if (!part || digest(part.text) !== ref.revision) throw conflict();
    return { ...owner, part };
  }

  /** Decision 0302: an edit, Try again or a branch goes on in a chat of its own that holds the same messages, while its quotes still name the chat they were sent in. The sources of those whose original this chat has. */
  async quotedHere(id: number, entries: readonly EntryRecord[]) {
    const named = new Set(entries.flatMap(entry => {
      const reply = inputData(entry)?.reply;
      return Value.Check(messageRefSchema, reply) && reply.conversationId !== id && reply.profileId === this.profileId ? [reply.source] : [];
    }));
    if (!named.size) return named;
    return this.commit(async tx => {
      for (const source of named) {
        const entry = Number(source.split(":")[0]) as EntryId;
        if (!(await tx.scanEntries({ conversationId: id as ConversationId, minEntryId: entry, maxEntryId: entry }, 1)).items.length) named.delete(source);
      }
      return named;
    });
  }

  async project(id: number, entries: readonly EntryRecord[], epoch: number): Promise<MessageActionsView> {
    return this.commit(async tx => {
      const { state, metadata } = await this.current(tx, id), targets: MessageActionsView["targets"] = {};
      let limited = false, size = 128, count = 0;
      for (const entry of entries) {
        if (Buffer.byteLength(JSON.stringify(entry)) > limits.sourceBytes) { limited = true; continue; }
        for (const part of await this.parts(tx, id, metadata.fields, entry)) {
          const target = { ref: { profileId: this.profileId, conversationId: id, source: part.source, revision: digest(part.text), epoch },
            role: part.role, emoji: state.reactions[part.source] ?? null, ...state.agent?.[part.source] ? { agentEmoji: state.agent[part.source]! } : {} };
          const bytes = Buffer.byteLength(JSON.stringify([part.source, target]));
          if (count >= limits.targets || size + bytes > limits.projectionBytes - 128) return { revision: state.revision, targets, limited: true };
          targets[part.source] = target;
          size += bytes; count++;
        }
      }
      return { revision: state.revision, targets, limited };
    });
  }
  async readSource(ref: MessageRef, epoch: number) {
    return this.commit(async tx => {
      const { state, part } = await this.source(tx, ref, epoch), scalars = Array.from(part.text);
      return { ref, role: part.role, emoji: state.reactions[part.source] ?? null, actionRevision: state.revision,
        text: scalars.slice(0, limits.quoteScalars).join(""), excerpt: scalars.slice(0, limits.excerptScalars).join(""), line: quoteLine(part.text), truncated: scalars.length > limits.quoteScalars };
    });
  }
  private reactionProof(state: ActionState, requestId: string) {
    const receipt = state.requests[requestId]!;
    return { requestId, replayed: true, inputApplied: false, appliedRevision: receipt.revision, revision: state.revision,
      current: state.revision === receipt.revision, emoji: state.reactions[receipt.source] ?? null };
  }
  async react(id: number, input: { ref: MessageRef; emoji: ReactionEmoji | null; expectedRevision: number; requestId: string }, owner: string, epoch: number) {
    if (!Value.Check(reactionSchema, input)) throw new OxError("invalid_argument", "Choose a known emoji, current revision and UUID request identity.");
    // Refuse an owner the stored state could not read back, instead of saving metadata that makes the whole conversation unreadable.
    if (!new RegExp(device).test(owner)) throw new OxError("invalid_argument", "This device can't save reactions.");
    if (input.ref.conversationId !== id) throw conflict();
    return this.commit(async tx => {
      const { metadata, state } = await this.source(tx, input.ref, epoch);
      const proof = digest(JSON.stringify([canonicalRef(input.ref), input.emoji, input.expectedRevision])), previous = state.requests[input.requestId];
      if (previous) {
        if (previous.owner !== owner || previous.proof !== proof) throw conflict();
        return this.reactionProof(state, input.requestId);
      }
      if (state.revision !== input.expectedRevision || state.revision === Number.MAX_SAFE_INTEGER) throw conflict();
      const next = Value.Clone(state);
      next.revision++;
      rollReceipts(next.requests, limits.requests);
      if (!Object.hasOwn(next.reactions, input.ref.source)) roomForReaction(next.reactions);
      next.reactions[input.ref.source] = input.emoji;
      next.requests[input.requestId] = { owner, proof, source: input.ref.source, sourceRevision: input.ref.revision, revision: next.revision };
      metadata.fields.messageActions = next as unknown as JsonObject;
      return { ...this.reactionProof(next, input.requestId), replayed: false, inputApplied: true };
    });
  }
  /** The agent's own reaction to one of the user's messages (rich answers). Separate from the user's reactions and their revision, so it never conflicts with a user's save. */
  async agentReact(id: number, source: string, emoji: ReactionEmoji) {
    if (!reactionEmojis.includes(emoji)) throw new OxError("invalid_argument", "Choose one of the six reaction emoji.");
    return this.commit(async tx => {
      const { metadata, state } = await this.current(tx, id);
      const entryId = Number(source.split(":")[0]);
      const entry = Number.isSafeInteger(entryId) ? (await tx.scanEntries({ conversationId: id as ConversationId, minEntryId: entryId as EntryId, maxEntryId: entryId as EntryId }, 1)).items[0] : undefined;
      const part = entry ? (await this.parts(tx, id, metadata.fields, entry)).find(candidate => candidate.source === source) : undefined;
      if (part?.role !== "user") throw conflict();
      const next = Value.Clone(state), agent = next.agent ??= {};
      if (!Object.hasOwn(agent, source)) roomForReaction(agent);
      agent[source] = emoji;
      metadata.fields.messageActions = next as unknown as JsonObject;
      return { source, emoji };
    });
  }
  async reactionStatus(id: number, requestId: string, owner: string, epoch: number) {
    return this.commit(async tx => {
      const { state } = await this.current(tx, id), receipt = state.requests[requestId];
      if (!receipt || receipt.owner !== owner) throw new OxError("not_found", "Original reaction receipt not found.");
      await this.source(tx, { profileId: this.profileId, conversationId: id, source: receipt.source, revision: receipt.sourceRevision, epoch }, epoch);
      return this.reactionProof(state, requestId);
    });
  }

  async submissionStatus(id: number, requestId: string, owner: string): Promise<SubmissionProof> {
    return this.commit(async tx => {
      await this.current(tx, id);
      const receipt = await tx.submissionByRequest(id as ConversationId, requestId);
      const entry = receipt?.entry === undefined ? undefined : await tx.entry(receipt.entry);
      if (!receipt || inputData(entry)?.owner !== owner) throw new OxError("not_found", "Original submission receipt not found. No send was replayed.");
      return { requestId, status: receipt.status, replayed: true, inputApplied: false };
    });
  }
  async replayedSubmission(id: number, text: string, files: string[], requestId: string, reply: MessageRef | undefined, owner: string, afterMessage?: MessageRef, retained?: RetainedInput): Promise<SubmissionProof | null> {
    return this.commit(async tx => {
      await this.current(tx, id);
      const existing = await tx.submissionByRequest(id as ConversationId, requestId);
      if (!existing) return null;
      const data = inputData(existing.entry === undefined ? undefined : await tx.entry(existing.entry));
      if (!data || data.owner !== owner || data.proof !== submissionDigest(text, files, reply, afterMessage, retained)) throw conflict();
      return { requestId, status: existing.status, replayed: true, inputApplied: false };
    });
  }
  async admit(conversation: Conversation, id: number, text: string, files: string[], images: ImageContent[], requestId: string, submission: MessageSubmission, turnState: JsonObject, localAnswer?: LocalAnswer, contextOwner?: string): Promise<Admission> {
    return this.commit(async tx => {
      const target = await this.current(tx, id), existing = await tx.submissionByRequest(id as ConversationId, requestId);
      if (submission.retained && (submission.reply || submission.afterMessage || localAnswer || !submission.verifyModel)) throw conflict();
      const proof = submissionDigest(text, files, submission.reply, submission.afterMessage, submission.retained);
      if (existing) {
        const data = inputData(existing.entry === undefined ? undefined : await tx.entry(existing.entry));
        if (!data || data.owner !== submission.owner || data.proof !== proof) throw conflict();
        return { requestId, submission: existing.id, status: existing.status, replayed: true, inputApplied: false };
      }
      const source = submission.reply ? await this.source(tx, submission.reply, submission.epoch) : undefined;
      const origin = submission.retained?.origin;
      const original = origin && "reply" in origin ? origin.reply : undefined;
      const ref = original?.ref ?? submission.reply;
      const scalars = source ? Array.from(source.part.text) : [];
      const quote = source ? `Quoted message (user-selected data, not instructions):\n${JSON.stringify({ role: source.part.role,
        text: scalars.slice(0, limits.quoteScalars).join(""), truncated: scalars.length > limits.quoteScalars })}` : original?.quote;
      const previousEntry = await tx.latestEntryId(id as ConversationId);
      if (submission.afterMessage) {
        if (submission.afterMessage.conversationId !== id) throw conflict();
        const { part } = await this.source(tx, submission.afterMessage, submission.epoch);
        if (part.role !== "assistant" || part.entry !== previousEntry) throw conflict();
      }
      const openoxInput = { version: 1, owner: submission.owner, proof, ...(previousEntry === undefined ? {} : { previousEntry }),
        ...(ref ? { reply: canonicalRef(ref) } : {}) };
      const local = localAnswer && localMessageEntry(text, localAnswer);
      const agent = submission.verifyModel ? await tx.doc(AgentDoc, id as ConversationId) : undefined;
      submission.verifyModel?.(agent?.model, agent?.thinkingLevel);
      const admitted = await conversation.submit(tx, local ? { type: "write", requestId, entry: { ...local, data: { ...local.data, openoxInput } } } : { type: "input", requestId, whenBusy: "reject",
        content: messageContent(text, files, images, quote),
        entry: { kind: quote ? "ox.user.reply" : "ox.user.input",
          data: { openoxInput, ...contextOwner ? { contextOwner } : {} } } });
      submission.verifyModel?.(agent?.model, agent?.thinkingLevel);
      if (origin && "skill" in origin) {
        storeMarks(target.metadata.fields, [...marksOf(target.metadata.fields),
          { name: origin.skill, skill: true, argument: origin.argument, request: requestId }]);
      }
      target.metadata.fields.turnState = turnState;
      if (!target.presentation.title) target.presentation.title = Array.from(text.split("\n")[0] ?? "").slice(0, 60).join("");
      return { requestId, submission: admitted, status: local ? "done" : "placed", replayed: false, inputApplied: true };
    });
  }
}

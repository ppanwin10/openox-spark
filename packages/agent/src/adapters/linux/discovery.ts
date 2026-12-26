import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type ConversationId, type EntryRecord, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { canonical } from "../../core/file-paths";
import { ProfileFileState, type ProfileFileRecord } from "../../profile/file-store";
import type { ReadArtwork } from "./artwork";
import { OxError } from "./functions";
import { makeRoom, rollReceipts } from "../../core/retention";
import { publicLibraryFile } from "./library";
import { discoveryPatchSchema, discoveryPromptSchema, discoveryRecordSchema, feedPublishSchema, generationDraftSchema, generationSchema, ideaPublishSchema,
  type DiscoveryItem, type DiscoveryKind, type Generation } from "./discovery-contracts";

const strict = { additionalProperties: false };
const stateSchema = Type.Object({
  prompt: Type.Object({ text: Type.String({ minLength: 1, maxLength: 2_000 }), revision: Type.Integer({ minimum: 1 }) }, strict),
  items: Type.Record(Type.String(), discoveryRecordSchema), generations: Type.Record(Type.String(), generationSchema),
  current: Type.Object({ feed: Type.Union([Type.String(), Type.Null()]), ideas: Type.Union([Type.String(), Type.Null()]) }, strict),
  requests: Type.Record(Type.String(), Type.Object({ id: Type.String(), fingerprint: Type.String() }, strict)),
  publications: Type.Record(Type.String(), Type.Object({ fingerprint: Type.String(), ids: Type.Array(Type.String()),
    created: Type.Integer({ minimum: 0 }), updated: Type.Integer({ minimum: 0 }) }, strict)),
}, strict);
type State = Static<typeof stateSchema>;
type Record = Static<typeof discoveryRecordSchema>;
const initial = (): State => ({ prompt: { text: "Make me a feed about my interests. Keep the tone clear and direct. Ensure it is quick to skim. Try to avoid clickbait.", revision: 1 },
  items: {}, generations: {}, current: { feed: null, ideas: null }, requests: {}, publications: {} });
const Discovery = defineDoc<State>({ kind: "ox.discovery", version: 1, scope: "session", initial, checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31 });
const context = BACKGROUND_CONTEXT;
const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const invalid = (message: string) => new OxError("invalid_argument", message, "Use declared bounded fields, safe sources and existing public artifacts.");
const conflict = () => new OxError("conflict", "This Feed or Idea changed. Read the current revision before saving.");
export function discoveryInput<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw invalid([...Value.Errors(schema, value)].slice(0, 3).map(error => `${error.instancePath || "/"} ${error.message}`).join("; "));
  return value;
}
function validated(state: State) {
  if (!Value.Check(stateSchema, state) || Object.entries(state.items).some(([id, item]) => id !== item.id)
    || Object.entries(state.generations).some(([id, item]) => id !== item.id)) throw new OxError("unavailable", "The Feed/Ideas metadata is invalid. No empty replacement was created.");
  return state;
}
function requestKey(key: string) {
  if (!/^[A-Za-z0-9._:-]{1,160}$/.test(key)) throw invalid("Provide a stable Idempotency-Key of 1-160 ASCII letters, numbers, dots, colons, underscores or hyphens.");
  return hash(key);
}
const generationIntent = (kind: DiscoveryKind, input: { expectedRevision: number; replaceUnknown?: boolean }, review?: string) =>
  hash(JSON.stringify([kind, { expectedRevision: input.expectedRevision, replaceUnknown: input.replaceUnknown ?? false, review }]));
function sourceURL(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw invalid("Use an absolute http(s) source URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw invalid("Source URLs must be safe http(s) addresses without credentials.");
  for (const [name] of url.searchParams) if (/^(api[-_]?key|access[-_]?token|password|secret|auth[-_]?token)$/i.test(name)) throw invalid("Do not put credentials in source URLs.");
  for (const [name] of new URLSearchParams(url.hash.slice(1))) if (/^(access[-_]?token|password|secret|auth[-_]?token)$/i.test(name)) throw invalid("Do not put credentials in source URL fragments.");
  return url.href;
}
function sourceIdentity(value: string) { const url = new URL(value); url.hash = ""; return url.href; }
export function discoveryPublication(kind: DiscoveryKind, value: unknown) {
  const draft = kind === "feed" ? discoveryInput(feedPublishSchema, value) : discoveryInput(ideaPublishSchema, value);
  for (const item of draft.items) for (const source of item.sources ?? []) {
    if (!source.name.trim()) throw invalid("Enter a source name.");
    sourceURL(source.url);
  }
  return draft;
}
async function image(tx: Tx, path?: string) {
  if (!path) return null;
  let clean: string;
  try { clean = canonical(path); } catch { throw invalid("Use a canonical public image artifact path."); }
  const files = await tx.doc(ProfileFileState), found = Object.values(files.files).find(file => file.path === clean && publicLibraryFile(file, files.deletedConversations));
  if (!found || !/\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(clean)) throw invalid("The image must be an existing public original-owner image artifact.");
  return found.id;
}
function generation(state: State, id: string) {
  if (!Object.hasOwn(state.generations, id)) throw new OxError("not_found", "This generation request is unavailable.");
  return state.generations[id]!;
}
export class DiscoveryStore {
  private readonly harness: Harness;
  private readonly readArtwork: ReadArtwork;
  constructor(harness: Harness, readArtwork: ReadArtwork) { this.harness = harness; this.readArtwork = readArtwork; }
  private async state() { return validated(await this.harness.snapshot(Discovery, context) ?? initial()); }
  async contentEmpty() {
    const state = await this.state();
    return [state.items, state.generations, state.requests, state.publications].every(value => !Object.keys(value).length)
      && state.current.feed === null && state.current.ideas === null && state.prompt.text === initial().prompt.text && state.prompt.revision === 1;
  }
  private async files() {
    const files = await this.harness.snapshot(ProfileFileState, context), references = new Map<string, ProfileFileRecord>();
    for (const file of Object.values(files?.files ?? {})) if (publicLibraryFile(file, files?.deletedConversations ?? [])) {
      for (const id of [file.id, ...(file.aliases ?? [])]) references.set(id, file);
    }
    return references;
  }
  private view(item: Record, files: Map<string, ProfileFileRecord>): DiscoveryItem {
    const { dedupe: _dedupe, imageFileId, ...fields } = item, file = imageFileId ? files.get(imageFileId) : undefined;
    return { ...fields, imagePath: file?.path ?? null, imageMissing: imageFileId !== null && !file, provenance: "modelProvided", modified: Date.parse(item.updatedAt) };
  }
  private pictureRef(item: Record, file: ProfileFileRecord | undefined, viewer: string | null) {
    if (!viewer || item.hidden || item.kind !== "feed" || !item.imageFileId && !item.images?.length) return null;
    return hash(JSON.stringify([viewer, item.id, item.revision, item.images, item.imageFileId, file?.id, file?.path, file?.sha256, file?.size]));
  }
  async picture(id: string, viewer: string, ref: string) {
    const [state, files] = await Promise.all([this.state(), this.files()]);
    const item = Object.hasOwn(state.items, id) ? state.items[id] : undefined;
    const file = item?.imageFileId ? files.get(item.imageFileId) : undefined;
    if (!item || this.pictureRef(item, file, viewer) !== ref) throw conflict();
    return { images: item.images ?? [], local: file && { path: file.path, size: file.size, read: () => this.readArtwork(file) } };
  }
  async list(kind: DiscoveryKind, hidden = false, viewer?: string | null) {
    const [state, files] = await Promise.all([this.state(), this.files()]);
    return Object.values(state.items).filter(item => item.kind === kind && (hidden || !item.hidden)).map(item => {
      const result = this.view(item, files);
      if (viewer === undefined || !item.imageFileId && !item.images?.length) return result;
      return { ...result, pictureRef: this.pictureRef(item, item.imageFileId ? files.get(item.imageFileId) : undefined, viewer) };
    });
  }
  async prompt() { return (await this.state()).prompt; }
  async setPrompt(value: unknown) {
    const input = discoveryInput(discoveryPromptSchema, value);
    return this.harness.commit(async tx => {
      const state = validated(await tx.doc(Discovery));
      if (state.prompt.revision !== input.expectedRevision || state.prompt.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
      if (!input.text.trim()) throw invalid("Enter a Feed prompt.");
      const prompt = { text: input.text, revision: state.prompt.revision + 1 };
      state.prompt = prompt;
      return prompt;
    }, context);
  }
  async update(kind: DiscoveryKind, id: string, value: unknown) {
    const input = discoveryInput(discoveryPatchSchema, value);
    await this.harness.commit(async tx => {
      const state = validated(await tx.doc(Discovery)), item = state.items[id];
      if (!item || item.kind !== kind) throw new OxError("not_found", "This Feed item or Idea is unavailable.");
      if (item.revision !== input.expectedRevision || item.revision >= Number.MAX_SAFE_INTEGER) throw conflict();
      Object.assign(item, { loved: input.loved ?? item.loved, hidden: input.hidden ?? item.hidden, revision: item.revision + 1, updatedAt: new Date().toISOString() });
      if (input.reaction === null) delete item.reaction; else if (input.reaction) item.reaction = input.reaction;
    }, context);
    const [state, files] = await Promise.all([this.state(), this.files()]);
    return this.view(state.items[id]!, files);
  }
  async publish(kind: DiscoveryKind, value: unknown, key: string, caller: number) {
    const draft = discoveryPublication(kind, value);
    const request = hash(`${kind}:${key}`), fingerprint = hash(JSON.stringify(draft));
    if (!key) throw invalid("This publication has no original request identity.");
    const saved = await this.harness.commit(async tx => {
      const state = validated(await tx.doc(Discovery)), old = state.publications[request];
      if (old) {
        if (old.fingerprint !== fingerprint) throw conflict();
        return { ids: [...old.ids], created: old.created, updated: old.updated, replayed: true };
      }
      const requested = draft.generationId ? generation(state, draft.generationId) : undefined;
      if (requested && (requested.kind !== kind || requested.conversationId !== caller)) throw invalid("Publish only to this conversation's generation request.");
      rollReceipts(state.publications, 5_000);
      const ids: string[] = [], seen = new Set<string>(); let created = 0, updated = 0;
      for (const raw of draft.items) {
        const name = raw.name.trim(), body = raw.body.trim();
        if (!name || !body) throw invalid("Enter an item name and body.");
        const sources = (raw.sources ?? []).map(source => ({ name: source.name.trim(), url: sourceURL(source.url) }));
        const action = "action" in raw ? raw.action.trim() : null;
        if (action === "") throw invalid("An Idea needs an explicit proposed action.");
        const dedupe = hash(JSON.stringify([kind, name.toLocaleLowerCase(), sources.map(source => sourceIdentity(source.url)).sort(), kind === "ideas" ? action : null]));
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        const previous = Object.values(state.items).find(item => item.dedupe === dedupe), id = previous?.id ?? crypto.randomUUID();
        if (!previous) {
          const same = Object.fromEntries(Object.entries(state.items).filter(([, item]) => item.kind === kind));
          const left = makeRoom(same, 500, (item, old) => (!item.loved || item.hidden) && !ids.includes(old), item => item.updatedAt);
          if (!left) throw new OxError("limit_exceeded", kind === "feed" ? "All 500 Feed items are loved. Unlove or hide one, then try again." : "All 500 Ideas are loved. Unlove or hide one, then try again.");
          for (const old of left) delete state.items[old];
        }
        if (previous?.revision === Number.MAX_SAFE_INTEGER) throw conflict();
        const now = new Date().toISOString();
        state.items[id] = { id, kind, name, body, sources, action, icon: raw.icon ?? (kind === "feed" ? "🗂️" : "💡"),
          imageFileId: await image(tx, raw.imagePath), dedupe, loved: previous?.loved ?? false, hidden: previous?.hidden ?? false,
          revision: (previous?.revision ?? 0) + 1, createdAt: previous?.createdAt ?? now, updatedAt: now,
          ...("images" in raw && raw.images?.length ? { images: raw.images.map(sourceURL) } : {}), ...("actionKind" in raw && raw.actionKind ? { actionKind: raw.actionKind } : {}),
          ...("why" in raw && raw.why?.trim() ? { why: raw.why.trim() } : {}), ...("category" in raw && raw.category?.trim() ? { category: raw.category.trim() } : {}) };
        ids.push(id); if (previous) updated++; else created++;
      }
      if (requested) {
        requested.publishedAt = new Date().toISOString();
        requested.publicationCount = (requested.publicationCount ?? 0) + ids.length;
      }
      state.publications[request] = { fingerprint, ids, created, updated };
      return { ids, created, updated, replayed: false };
    }, context);
    const [state, files] = await Promise.all([this.state(), this.files()]);
    return { items: saved.ids.flatMap(id => state.items[id] ? [this.view(state.items[id]!, files)] : []), created: saved.created, updated: saved.updated, replayed: saved.replayed };
  }
  async replay(kind: DiscoveryKind, key: string, value: unknown, review?: string) {
    const input = discoveryInput(generationDraftSchema, value), state = await this.state(), previous = state.requests[requestKey(key)];
    if (!previous) return null;
    if (previous.fingerprint !== generationIntent(kind, input, review)) throw conflict();
    return { ...generation(state, previous.id) };
  }
  async prepare(kind: DiscoveryKind, key: string, value: unknown, review?: string) {
    const input = discoveryInput(generationDraftSchema, value), request = requestKey(key), fingerprint = generationIntent(kind, input, review);
    return this.harness.commit(async tx => {
      const state = validated(await tx.doc(Discovery)), previous = state.requests[request];
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw conflict();
        return generation(state, previous.id);
      }
      if (input.expectedRevision !== (kind === "feed" ? state.prompt.revision : 1)) throw conflict();
      rollReceipts(state.requests, 5_000);
      const id = review === undefined ? crypto.randomUUID() : discoveryInput(generationSchema.properties.id, key);
      if (Object.hasOwn(state.generations, id)) throw conflict();
      const item: Generation = { id, kind, prompt: kind === "feed" ? state.prompt.text : "Suggest useful new ways to help using only context the user has chosen to share.",
        promptRevision: input.expectedRevision, conversationId: null, createdAt: new Date().toISOString(), dispatchAttemptedAt: null, submittedAt: null,
        cancelRequestedAt: null, publishedAt: null, publicationCount: null, error: null };
      state.generations[id] = item; state.requests[request] = { id, fingerprint }; state.current[kind] = id;
      return item;
    }, context);
  }
  async getGeneration(id: string) { return generation(await this.state(), id); }
  async forConversation(id: number) { return Object.values((await this.state()).generations).filter(item => item.conversationId === id); }
  /** The chats Feed and Ideas generations ran in, read once (decision 0071's topic read skips them). */
  async generationConversations() {
    return new Set(Object.values((await this.state()).generations).flatMap(item => item.conversationId === null ? [] : [item.conversationId]));
  }
  async transcriptRequests(id: number, entries: readonly EntryRecord[]) {
    // The prefix only avoids loading discovery state for ordinary chats. The original receipt identifies the entry.
    const candidates = new Set(entries.filter(entry => entry.conversationId === id && entry.model?.some(message => {
      if (message.role !== "user") return false;
      const first = typeof message.content === "string" ? message.content : message.content[0]?.type === "text" ? message.content[0].text : "";
      return first.startsWith("[OpenOx ");
    })).map(entry => entry.id));
    if (!candidates.size) return;
    const requests = await this.forConversation(id);
    if (!requests.length) return;
    return this.harness.commit(async tx => {
      const result = new Map<number, DiscoveryKind>();
      for (const request of requests) {
        if (!request.dispatchAttemptedAt) continue;
        const submission = await tx.submissionByRequest(id as ConversationId, request.id);
        if (submission?.entry !== undefined && candidates.has(submission.entry)) result.set(submission.entry, request.kind);
      }
      return result;
    }, context);
  }
  async current(kind: DiscoveryKind) {
    const state = await this.state(), id = state.current[kind];
    return id ? generation(state, id) : null;
  }
  async bind(id: string, conversationId: number) {
    await this.harness.commit(async tx => {
      const item = generation(validated(await tx.doc(Discovery)), id);
      if (item.conversationId !== null && item.conversationId !== conversationId) throw conflict();
      item.conversationId = conversationId;
    }, context);
  }
  async submitted(id: string) {
    await this.harness.commit(async tx => { generation(validated(await tx.doc(Discovery)), id).submittedAt = new Date().toISOString(); }, context);
  }
  async dispatchAttempted(id: string) {
    await this.harness.commit(async tx => { generation(validated(await tx.doc(Discovery)), id).dispatchAttemptedAt = new Date().toISOString(); }, context);
  }
  async cancelRequested(id: string) {
    await this.harness.commit(async tx => { generation(validated(await tx.doc(Discovery)), id).cancelRequestedAt = new Date().toISOString(); }, context);
  }
  async failed(id: string, error: string) {
    await this.harness.commit(async tx => { generation(validated(await tx.doc(Discovery)), id).error = error.slice(0, 2_000); }, context);
  }
}

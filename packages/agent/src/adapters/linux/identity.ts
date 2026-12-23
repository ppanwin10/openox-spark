import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import { Type, type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { canonical } from "../../core/file-paths";
import { ProfileFileState, type ProfileFileRecord } from "../../profile/file-store";
import { ProfileFile } from "../../profile/files";
import { OxError } from "./functions";
import { identityPatchSchema, type AgentIdentity } from "./identity-contracts";
import { publicLibraryFile } from "./library";
import { contentRevision } from "./review";
import { artworkByteLimit, artworkThumbnail, validateArtwork, type ReadArtwork } from "./artwork";

const schema = Type.Object({ name: Type.String({ minLength: 1, maxLength: 100 }), avatarFileId: Type.Union([Type.String(), Type.Null()]),
  revision: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), updatedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]) }, { additionalProperties: false });
type State = Static<typeof schema>;
/** The name an agent starts with, before the person names it. */
export const defaultAgentName = "OpenOx";
const initial = (): State => ({ name: defaultAgentName, avatarFileId: null, revision: 1, updatedAt: null });
const Identity = defineDoc<State>({ kind: "ox.identity", version: 1, scope: "session", initial, checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31 });
const context = BACKGROUND_CONTEXT;
const documentKey = ".ox/Identity.md";
function documentView(file: { text: string; blob: string; saved: boolean } | null | undefined) {
  if (!file || file.saved === false && file.text === "" && file.blob === "") {
    return { path: "Identity.md" as const, exists: false, text: null, revision: "missing" };
  }
  if (file.saved !== true || file.blob !== "" || typeof file.text !== "string" || file.text.length > 8_000) {
    throw new OxError("unavailable", "The original Identity.md is not readable Markdown. It was not replaced.");
  }
  return { path: "Identity.md" as const, exists: true, text: file.text, revision: contentRevision(file.text) };
}
export function identityInput<T extends TSchema>(schema: T, value: unknown): Static<T> {
  if (!Value.Check(schema, value)) throw new OxError("invalid_argument", [...Value.Errors(schema, value)].slice(0, 3).map(error => `${error.instancePath} ${error.message}`).join("; "));
  return value;
}
function validated(state: State) {
  if (!Value.Check(schema, state)) throw new OxError("unavailable", "Agent identity metadata is invalid. No empty replacement was created.");
  return state;
}
export async function isAgentArtwork(tx: Tx, file: ProfileFileRecord) {
  const { avatarFileId } = validated(await tx.doc(Identity));
  return avatarFileId !== null && (avatarFileId === file.id || file.aliases?.includes(avatarFileId) === true);
}
export class IdentityStore {
  private readonly harness: Harness;
  private readonly readArtwork: ReadArtwork;
  constructor(harness: Harness, readArtwork: ReadArtwork) { this.harness = harness; this.readArtwork = readArtwork; }
  async contentEmpty() {
    const state = validated(await this.harness.snapshot(Identity, context) ?? initial());
    return state.name === initial().name && state.avatarFileId === null && state.revision === 1 && state.updatedAt === null && !(await this.document()).exists;
  }
  async document() {
    return documentView(await this.harness.snapshot(ProfileFile, documentKey, context));
  }
  async saveDocument(text: string, expected: string) {
    if (text.length > 8_000 || expected !== "missing" && !/^[a-f0-9]{64}$/.test(expected)) throw new OxError("invalid_argument", "Invalid Identity.md text or source revision.");
    return this.harness.commit(async tx => {
      const file = await tx.doc(ProfileFile, documentKey, null);
      if (documentView(file).revision !== expected) throw new OxError("conflict", "Identity.md changed. Reopen the document before saving.");
      file.text = text; file.saved = true;
      return documentView(file);
    }, context);
  }
  async get(): Promise<AgentIdentity> {
    return (await this.withPortrait()).agent;
  }
  private async portraitSource(versioned: boolean) {
    const state = validated(await this.harness.snapshot(Identity, context) ?? initial()), files = await this.harness.snapshot(ProfileFileState, context);
    const file = state.avatarFileId ? Object.values(files?.files ?? {}).find(file => [file.id, ...(file.aliases ?? [])].includes(state.avatarFileId!)
      && publicLibraryFile(file, files?.deletedConversations ?? [])) : undefined;
    const version = versioned && file ? contentRevision(JSON.stringify([state.revision, file.id, file.path, file.sha256])) : undefined;
    return { state, file, version, pending: files?.pending.length };
  }
  async withPortrait(versioned = false) {
    const { state, file, version } = await this.portraitSource(versioned);
    const agent = { name: state.name, avatarPath: file?.path ?? null, avatarMissing: state.avatarFileId !== null && !file, revision: state.revision, updatedAt: state.updatedAt };
    return { agent, portrait: file ? { id: file.aliases?.[0] ?? file.id, sha256: file.sha256 } : undefined, portraitVersion: version };
  }
  async portraitPreview(expected: string) {
    const { file, version, pending } = await this.portraitSource(true);
    if (pending || !file || version !== expected) throw new OxError("conflict", "The Agent portrait changed. Refresh the original.");
    if (!/\.svg$/i.test(file.path) || !file.size || file.size > artworkByteLimit) throw new OxError("invalid_argument", "Choose a supported vector portrait.");
    const bytes = Buffer.from(await this.readArtwork(file));
    return artworkThumbnail(bytes, "portrait");
  }
  async verifyPortrait(expected: string) {
    const current = await this.portraitSource(true);
    if (current.pending || current.version !== expected) throw new OxError("conflict", "The Agent portrait changed while it was being read.");
  }
  async update(value: unknown, expectedPortrait?: { id: string; sha256: string }) {
    const input = identityInput(identityPatchSchema, value);
    await this.harness.commit(async tx => {
      const state = validated(await tx.doc(Identity));
      if (state.revision !== input.expectedRevision || state.revision >= Number.MAX_SAFE_INTEGER) throw new OxError("conflict", "This Agent identity changed. Read it before saving.");
      const name = (input.name ?? state.name).trim();
      if (!name) throw new OxError("invalid_argument", "Enter an Agent name.");
      let avatarFileId = state.avatarFileId;
      if (input.avatarPath !== undefined) {
        if (input.avatarPath === null) avatarFileId = null;
        else {
          const path = canonical(input.avatarPath), files = await tx.doc(ProfileFileState);
          const file: ProfileFileRecord | undefined = Object.values(files.files).find(file => file.path === path && publicLibraryFile(file, files.deletedConversations));
          if (expectedPortrait && (!file || file.sha256 !== expectedPortrait.sha256 ||
            file.id !== expectedPortrait.id && !file.aliases?.includes(expectedPortrait.id))) {
            throw new OxError("conflict", "The selected image changed. Choose it again before saving.");
          }
          if (!file) throw new OxError("invalid_argument", "Choose an existing public image artifact of at most 2 MiB.");
          if (files.pending.length) throw new OxError("conflict", "The original file is changing. Refresh before saving the portrait.");
          await validateArtwork(path, file, this.readArtwork);
          avatarFileId = file.id;
        }
      }
      Object.assign(state, { name, avatarFileId, revision: state.revision + 1, updatedAt: new Date().toISOString() });
    }, context);
    return this.get();
  }
}

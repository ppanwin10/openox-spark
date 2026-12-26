import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { OxError } from "./functions";
import { spaceDataSourceSchema, spaceNotesSchema, type SpaceNotes, type SpaceDataSnapshot, type SpaceDataSource } from "./library-contracts";

const hash = Type.String({ pattern: "^[a-f0-9]{64}$" });
const schema = Type.Object({
  version: Type.Literal(1), revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), data: spaceNotesSchema,
  receipts: Type.Array(Type.Object({
    id: Type.String({ format: "uuid" }), fingerprint: hash, sourceRevision: hash, revision: Type.Integer({ minimum: 1 }),
    at: Type.String({ format: "date-time" }), source: spaceDataSourceSchema,
  }, { additionalProperties: false }), { maxItems: 256 }),
  updatedAt: Type.Union([Type.Null(), Type.String({ format: "date-time" })]), source: spaceDataSourceSchema,
}, { additionalProperties: false });
export type SpaceDataDocument = Static<typeof schema>;
const spaceDataBytes = 65_536, spaceReceipts = 100;
export const spaceDataHash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
export const spaceDataFingerprint = (value: SpaceNotes) => spaceDataHash(JSON.stringify({ notes: value.notes, items: value.items.map(({ id, text, checked }) => ({ id, text, checked })) }));
export function spaceDataSnapshot(fileId: string, path: string, sourceRevision: string, document: SpaceDataDocument): SpaceDataSnapshot {
  const fingerprint = spaceDataFingerprint(document.data);
  const receipt = document.receipts.find(item => item.revision === document.revision && item.fingerprint === fingerprint);
  return { fileId, path, sourceRevision, revision: document.revision, data: document.data, updatedAt: receipt?.at ?? null, source: receipt?.source ?? null };
}
export function parseSpaceData(text: string): SpaceDataDocument {
  if (Buffer.byteLength(text) > spaceDataBytes) throw new OxError("limit_exceeded", "A Space data file is limited to 64 KiB.");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new OxError("unavailable", "The original Space data file is not valid JSON. Nothing was replaced."); }
  if (!Value.Check(schema, value) || new Set(value.data.items.map(item => item.id)).size !== value.data.items.length
    || new Set(value.receipts.map(item => item.id)).size !== value.receipts.length
    || value.receipts.some(item => item.revision > value.revision) || value.revision === 0 && (value.receipts.length || value.updatedAt !== null || value.source !== null)) {
    throw new OxError("unavailable", "The original Space notes schema is invalid or unsupported. Nothing was replaced.");
  }
  return value;
}
export function spaceDataReceipt(document: SpaceDataDocument, requestId: string, sourceRevision: string, fingerprint: string) {
  const receipt = document.receipts.find(item => item.id === requestId);
  if (receipt && (receipt.fingerprint !== fingerprint || receipt.sourceRevision !== sourceRevision)) throw new OxError("conflict", "This request belongs to different Space input. It was not replayed.");
  return receipt;
}
export function spaceDataCommit(document: SpaceDataDocument, requestId: string, sourceRevision: string, data: SpaceNotes, source: SpaceDataSource) {
  const fingerprint = spaceDataFingerprint(data), receipt = spaceDataReceipt(document, requestId, sourceRevision, fingerprint);
  if (receipt) {
    return { historical: true, inputApplied: receipt.revision === document.revision && receipt.fingerprint === spaceDataFingerprint(document.data), document };
  }
  if (document.revision >= Number.MAX_SAFE_INTEGER) throw new OxError("limit_exceeded", "This Space data has reached its revision limit.");
  const revision = document.revision + 1;
  const at = new Date().toISOString();
  // Decision 0293: the newest saves prove a repeat; older proofs leave before the file outgrows its size.
  const next = { ...document, revision, data, updatedAt: at, source,
    receipts: [...document.receipts, { id: requestId, fingerprint, sourceRevision, revision, at, source }].slice(-spaceReceipts) };
  while (next.receipts.length > 1 && Buffer.byteLength(JSON.stringify(next)) >= spaceDataBytes) next.receipts.shift();
  parseSpaceData(JSON.stringify(next));
  return { historical: false, inputApplied: true, document: next };
}

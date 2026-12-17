import { Type, type Static } from "typebox";

const strict = { additionalProperties: false };
const purpose = Type.String({ minLength: 1, maxLength: 240 });
const reason = Type.String({ minLength: 1, maxLength: 2_000 });
export const memoryProposalSchema = Type.Object({
  type: Type.Literal("memory"), text: Type.String({ minLength: 1, maxLength: 1_000 }),
  classification: Type.Union([Type.Literal("explicit"), Type.Literal("inferred")]),
}, strict);
export const skillProposalSchema = Type.Object({
  type: Type.Literal("skill"), operation: Type.Union([Type.Literal("create"), Type.Literal("update")]),
  name: Type.String({ minLength: 1, maxLength: 100 }), description: Type.String({ minLength: 1, maxLength: 1_000 }),
  instructions: Type.String({ minLength: 1, maxLength: 32_000 }), services: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 32 }),
}, strict);
export const reviewDraftSchema = Type.Object({ data: Type.Union([memoryProposalSchema, skillProposalSchema]), reason }, strict);
const revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
export const reviewRevisionSchema = Type.Object({ expectedRevision: revision }, strict);
export const reviewAcceptSchema = Type.Object({ expectedRevision: revision, expectedSourceRevision: Type.String({ minLength: 1, maxLength: 64 }) }, strict);
export const reviewSettingsSchema = Type.Object({
  expectedRevision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), suggestionsEnabled: Type.Boolean(),
}, strict);
export const reviewMemorySchema = Type.Object({
  text: Type.String({ maxLength: 524_288 }), expectedSourceRevision: Type.String({ minLength: 1, maxLength: 64 }),
}, strict);
export const reviewCandidateSchema = Type.Object({
  id: Type.String({ format: "uuid" }), data: reviewDraftSchema.properties.data, reason,
  status: Type.Union([Type.Literal("pending"), Type.Literal("applying"), Type.Literal("accepted"), Type.Literal("rejected"), Type.Literal("needs_review")]),
  revision, createdAt: Type.String({ format: "date-time" }),
  appliedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  decidedAt: Type.Union([Type.String({ format: "date-time" }), Type.Null()]),
  origin: Type.Object({ kind: Type.Union([Type.Literal("manual"), Type.Literal("agent")]),
    conversationId: Type.Union([Type.Integer({ minimum: 0 }), Type.Null()]) }, strict),
  note: Type.Union([Type.String({ maxLength: 2_000 }), Type.Null()]),
}, strict);
export type ReviewCandidate = Static<typeof reviewCandidateSchema>;
export type ReviewDraft = Static<typeof reviewDraftSchema>;
export type ReviewSource = { path: string; text: string | null; revision: string };
const receipt = Type.Object({ candidate: reviewCandidateSchema, replayed: Type.Boolean() }, strict);
const procedure = { purpose, name: Type.String({ minLength: 1, maxLength: 100, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" }) };
const procedureText = { description: Type.String({ minLength: 1, maxLength: 300, description: "When to use this procedure." }),
  instructions: Type.String({ minLength: 1, maxLength: 4_000, description: "Reusable instructions with placeholders, not personal values, secrets or scripts." }) };
const skillRevision = Type.String({ pattern: "^[a-f0-9]{16}$", description: "Current revision from ox_skill_get." });
const procedureResult = { name: procedure.name, revision: skillRevision, enabled: Type.Boolean(), source: Type.Literal("profile") };
export const personalSkillContracts = {
  "ox.skill.create": {
    description: "Save a new personal procedure only on explicit request and approval. Choose a new lowercase kebab-case name. Never replace a skill, add permissions or treat a proposal as a save.",
    inputSchema: Type.Object({ ...procedure, ...procedureText }, strict),
    outputSchema: Type.Object(procedureResult, strict),
  },
  "ox.skill.delete": {
    description: "Delete the exact personal procedure the person requested after confirmation. Read its current revision first. Never delete system or repository skills.",
    inputSchema: Type.Object({ ...procedure, expectedRevision: skillRevision }, strict),
    outputSchema: Type.Object({ name: procedure.name, deleted: Type.Literal(true) }, strict),
  },
};
export const reviewContracts = {
  "ox.memory.propose": {
    description: "Submit an inactive memory suggestion for owner review after approval. Requires enabled suggestions and a non-temporary conversation. Explicit/inferred is your unverified classification, never authority to save. This does not change MEMORY.md or prove that anything was remembered. Do not propose sensitive profiling or collect unrelated history.",
    inputSchema: Type.Object({ purpose, text: memoryProposalSchema.properties.text, classification: memoryProposalSchema.properties.classification, reason }, strict),
    outputSchema: receipt,
  },
  "ox.memory.remember": {
    description: "Save one concise fact the user explicitly asked you to remember to MEMORY.md now. The Host appends it as a single entry, or replaces exactly one existing entry named in replaces, and preserves every other entry. Use only for an explicit request to remember; never for chat-only details, inferred profiling or a review-only request. Confirm only after this receipt.",
    inputSchema: Type.Object({ purpose, text: Type.String({ minLength: 1, maxLength: 500, pattern: "^[^\\n\\r]+$", description: "One concise fact as a single line." }),
      replaces: Type.Optional(Type.String({ minLength: 1, maxLength: 500, pattern: "^[^\\n\\r]+$", description: "The exact text of one existing entry to update." })) }, strict),
    outputSchema: Type.Object({ saved: Type.Literal(true), entry: Type.String(), replaced: Type.Boolean(), unchanged: Type.Boolean() }, strict),
  },
  "ox.memory.forget": {
    description: "On explicit request and approval remove exactly one saved memory. Pass the entire entry without the leading bullet. Never guess which entry or remove unrelated facts.",
    inputSchema: Type.Object({ purpose, text: Type.String({ minLength: 1, maxLength: 500, pattern: "^[^\\n\\r]+$" }) }, strict),
    outputSchema: Type.Object({ forgotten: Type.Literal(true) }, strict),
  },
  "ox.skill.get": {
    description: "Read a personal skill and its current revision before changing or deleting it. Disabled procedures are not available to use. System and repository skills are not personal procedures.",
    inputSchema: Type.Object(procedure, strict),
    outputSchema: Type.Object({ ...procedureResult, description: Type.String(), instructions: Type.String() }, strict),
  },
  "ox.skill.update": {
    description: "On explicit request and approval change one current personal procedure's instructions. Supply the complete updated text and the revision from ox_skill_get. Do not overwrite a concurrent edit.",
    inputSchema: Type.Object({ ...procedure, ...procedureText, expectedRevision: skillRevision }, strict),
    outputSchema: Type.Object(procedureResult, strict),
  },
  "ox.skill.propose": {
    description: "Submit an inactive SKILL.md create/update proposal after approval. The owner must review and publish it; proposal receipt never means installed or enabled. Existing scripts/resources and permissions are not expanded. Static validation is not model-quality or security certification.",
    inputSchema: Type.Object({ purpose, operation: skillProposalSchema.properties.operation, name: skillProposalSchema.properties.name,
      description: skillProposalSchema.properties.description, instructions: skillProposalSchema.properties.instructions,
      services: skillProposalSchema.properties.services, reason }, strict),
    outputSchema: receipt,
  },
};

// Decision 0083 (0068's round 13): the package a device sends when it joins a computer with its own data, and the rules both sides share.
// - The manifest (version 1) names the device and carries its small items in full (memory lines, goals, Todos), one entry each with a stable source ID and a
//   fingerprint; chats are sent separately as conversation packages, and keys only for the providers the person chose.
// - Kept once: a memory line the computer already has (ignoring case and spacing), a goal with the same title and outcome, a Todo with the same text and due
//   time, a chat this device sent before unchanged, a skill with the same steps (whatever its name).
// - Part 1b: the person's own skills are items too, sent separately as .skill packages; the agent's SOUL and description come with its name; and the default
//   model, if it's a built-in provider's. No device had sent a manifest before them, so the version stays 1.
// - Decision 0085 (14b): the iPhone app's chat from while the computer was away comes back as a manifest marked `away`. A computer that doesn't know the
//   field refuses it (unknown fields are), so the app sends one only to a computer whose GET /api/combine says `away`.
// - Decision 0105 (step 4, 4a): a device's own agent merges back by difference: a manifest marked `difference` lists done goals and to-dos whose reminder a
//   computer took, each with its fields' times. Only a computer whose GET /api/combine says `difference` takes one; any other refuses it, as with `away`.
// - Decision 0105 (step 4, 4b): in a manifest by difference, a chat can carry its mark: the entry ending its last whole turn (`upTo`), its turns, and when
//   its title, pin, archive and recall last changed. The device sends it only to a computer whose `difference` lists `chats`.
// - Decision 0105 (step 4, 4c): a manifest by difference can say which kinds the device and the computer both merge by difference (`merges`); the device
//   sends it only to a computer whose `difference` lists `skills` or `identity`, and the computer merges by difference only the kinds it names.
import { createHash } from "node:crypto";
import { chatFields } from "@openox/agent/linux";

export const combineVersion = 1;
export const undoDays = 7;
/** The review's limit for a memory line: a longer one can't be a suggestion, so it's listed as not moved. */
export const memorySuggestionLimit = 1_000;
export const previewMinutes = 10;
/** Part 3b: what a computer's copy may bring onto This iPhone, in its chats' files (1 GB; the rest stay on the computer). */
export const copyCapBytes = () => { const set = Number(process.env.OPENOX_COMBINE_COPY_CAP); return Number.isFinite(set) && set > 0 ? set : 1_073_741_824; };
export const stagingHours = 24;
/** Decision 0105 (step 4): the kinds this build merges by difference (4c adds the person's own skills and the agent's name, SOUL and description). */
export const differenceKinds = ["memory", "goals", "todos", "chats", "skills", "identity"] as const;

export type DeviceKind = "iPhone" | "iPad" | "Mac";
export type ChatItem = { kind: "chat"; id: string; fingerprint: string; title: string; lastActivity: number | null; mainChat?: true; favorite?: true; archived?: true;
  recallOff?: true;
  /** Part 3b, in a computer's package for Keep a copy only: its files' size, and the device and chat it came from when a combine brought it. */
  bytes?: number; from?: { device: string; source: string };
  /** Decision 0105 (step 4, 4b), by difference: the device's entry ending the chat's last whole turn, how many turns its package has up to it, and when its
   * title, pin, archive and recall last changed (ms, on its own clock). */
  upTo?: number; turns?: number; times?: ChatTimes };
/** Decision 0105 (step 4, 4b): a chat's fields' times, by the names 3d dates them with. */
export type ChatTimes = Partial<Record<typeof chatFields[number], number>>;
export type MemoryItem = { kind: "memory"; id: string; fingerprint: string; text: string };
/** Decision 0105 (step 4, 4a): in a manifest by difference, when the device last changed each of an item's fields (ms, on its own clock): a goal's title,
 * outcome, notes and done; a to-do's title, notes, done and due time (its instant and zone, as one). */
export type FieldTimes = Partial<Record<"title" | "outcome" | "notes" | "completed" | "due", number>>;
export const goalFields = ["title", "outcome", "notes", "completed"] as const;
export const todoFields = ["title", "notes", "completed", "due"] as const;
/** By difference (4a), a goal done on the device is listed too (`completed`), so its being done can come. */
export type GoalItem = { kind: "goal"; id: string; fingerprint: string; title: string; outcome: string; notes?: string; category?: string; completed?: true; times?: FieldTimes };
/** By difference (4a), a to-do whose reminder a computer took is listed too (`moved`), so what's changed on it can come. */
export type TodoItem = { kind: "todo"; id: string; fingerprint: string; title: string; notes?: string; dueAt: string | null; timeZone: string | null; completed: boolean;
  moved?: true; times?: FieldTimes };
/** One of the person's own skills (made, imported or learned): `id` is `skill:{name}`; `enabled` is whether it's on. */
export type SkillItem = { kind: "skill"; id: string; fingerprint: string; name: string; description: string; enabled: boolean };
export type ManifestItem = ChatItem | MemoryItem | GoalItem | TodoItem | SkillItem;
export type ModelChoiceItem = { provider: string; modelId: string; thinkingLevel?: string };
export type Manifest = {
  version: number;
  /** The sending device: its own Host's ID (stable for its install), its name and its kind. */
  device: { host: string; name: string; kind: DeviceKind };
  createdAt: string;
  /** The agent: its name, and `custom` when the person set it up (a name, a SOUL other than the default, a description). Part 1b adds its SOUL (null when
   * there's none) and its description (Identity.md; null when there's none); they move with the name, as one agent. */
  identity: { name: string; custom: boolean; soul?: string | null; description?: string | null };
  /** The default model, only when it's a built-in provider's (never Apple's model or another custom one): it moves with Move. */
  defaultModel?: ModelChoiceItem | null;
  /** Tabs, as the device arranged them (moved only with Move). */
  tabs: string[] | null;
  /** Providers with a key on the device; never the keys. */
  keys: { provider: string; label: string }[];
  items: ManifestItem[];
  /** Decision 0085: an away space's (the chat on the iPhone while this computer was away): whether it was asleep (else it couldn't be reached), and since when. */
  away?: { asleep: boolean; since: string };
  /** Decision 0105 (step 4, 4a): the device merges by difference: its goals and to-dos carry their fields' times, done goals and moved to-dos are listed, and
   * the computer takes only what changed since its last merge. Sent only to a computer whose GET /api/combine says `difference`. */
  difference?: true;
  /** Decision 0105 (step 4, 4c): the kinds both the device and the computer merge by difference; without it, those from before 4c (memory, goals, to-dos,
   * and chats that say where they are). */
  merges?: string[];
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** Memory lines and titles compare ignoring case and spacing. */
export const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
export const memoryLine = (line: string) => line.replace(/^\s*[-*]\s+/, "").trim();
export const memoryLines = (text: string) => text.split(/\r?\n/).filter(line => /^\s*[-*]\s+\S/.test(line)).map(memoryLine).filter(Boolean);
export const fingerprintOf = (value: unknown) => sha256(JSON.stringify(value));
export const memoryID = (text: string) => `memory:${sha256(normalize(text)).slice(0, 32)}`;
export const goalKey = (title: string, outcome: string) => `${normalize(title)}\u0000${normalize(outcome)}`;
export const todoKey = (title: string, dueAt: string | null) => `${normalize(title)}\u0000${dueAt === null ? "" : new Date(Date.parse(dueAt)).toISOString()}`;
/** A skill's steps, as a hash: without its name (a copy kept under another name is the same skill) and without the counts learning keeps (they change with
 * use). The description is spaced as SKILL.md writes it. */
export const skillFingerprint = (skill: { description: string; instructions: string; services: string[]; resources: Record<string, string> }) =>
  fingerprintOf([skill.description.split(/\s+/).filter(Boolean).join(" "), skill.instructions.trim(), [...skill.services].sort(),
    Object.entries(skill.resources).filter(([path]) => path !== "references/learned.json").sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class ManifestError extends Error {}
const fail = (message: string): never => { throw new ManifestError(message); };
const text = (value: unknown, max: number, field: string, empty = false) => typeof value === "string" && (empty || value.trim()) && value.length <= max ? value : fail(`${field} is invalid`);
const optionalText = (value: unknown, max: number, field: string) => value === undefined ? undefined : text(value, max, field, true);
const flag = (value: unknown, field: string) => value === undefined ? undefined : value === true ? true as const : fail(`${field} is invalid`);
const id = (value: unknown, prefix: string) => typeof value === "string" && value.startsWith(`${prefix}:`) && /^[A-Za-z0-9:._-]{3,120}$/.test(value) ? value : fail("An item's id is invalid");
const hex = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : fail("An item's fingerprint is invalid");
const time = (value: unknown, field: string) => value === null ? null : typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : fail(`${field} is invalid`);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key)) || fail(`Unknown field in ${String(value.kind ?? "the manifest")}`);
/** Decision 0105 (step 4, 4a): an item's fields' times: only its kind's fields, each a time in ms. */
const fieldTimes = <F extends string>(value: unknown, fields: readonly F[]): Partial<Record<F, number>> | undefined => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("An item's times are invalid");
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.some(([field, at]) => !(fields as readonly string[]).includes(field) || typeof at !== "number" || !Number.isFinite(at) || at < 0)) fail("An item's times are invalid");
  return Object.fromEntries(entries) as Partial<Record<F, number>>;
};

/** Reads a manifest strictly: unknown fields, and anything secret-looking, are refused (W18). A newer version asks for an update. `difference` (decision
 * 0105, step 4, 4a; a computer with OPENOX_COMBINE_DIFFERENCE): a manifest by difference is taken too, with its done goals, moved to-dos and times; 4c:
 * and the kinds it merges by difference (`merges`, only in one by difference). */
export function readManifest(value: unknown, options: { difference?: boolean } = {}): Manifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("The manifest is invalid");
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version)) fail("The manifest has no version");
  if ((raw.version as number) > combineVersion) throw new NewerVersion();
  if (raw.version !== combineVersion) fail("This manifest's version isn't supported");
  only(raw, ["version", "device", "createdAt", "identity", "tabs", "keys", "items", "defaultModel", "away", ...options.difference ? ["difference", "merges"] : []]);
  const difference = flag(raw.difference, "The manifest's difference") === true;
  const merges = raw.merges === undefined ? undefined : difference && Array.isArray(raw.merges) && raw.merges.length <= 16
    && raw.merges.every(kind => typeof kind === "string" && /^[a-z]{1,20}$/.test(kind)) ? [...new Set(raw.merges as string[])] : fail("The manifest's merges are invalid");
  const awayRaw = raw.away as Record<string, unknown> | undefined;
  if (awayRaw !== undefined && (!awayRaw || typeof awayRaw !== "object" || Array.isArray(awayRaw))) fail("The manifest's away is invalid");
  if (awayRaw) only(awayRaw, ["asleep", "since"]);
  const away = awayRaw ? { asleep: typeof awayRaw.asleep === "boolean" ? awayRaw.asleep : fail("The manifest's away is invalid"),
    since: time(awayRaw.since, "The manifest's away time") ?? fail("The manifest's away time is invalid") } : undefined;
  const device = raw.device as Record<string, unknown> | undefined;
  if (!device || typeof device !== "object") fail("The manifest names no device");
  only(device!, ["host", "name", "kind"]);
  const kind = ["iPhone", "iPad", "Mac"].includes(device!.kind as string) ? device!.kind as DeviceKind : fail("The device's kind is invalid");
  const identity = raw.identity as Record<string, unknown> | undefined;
  if (!identity || typeof identity !== "object") fail("The manifest has no identity");
  only(identity!, ["name", "custom", "soul", "description"]);
  const document = (value: unknown, field: string) => value === undefined ? undefined : value === null ? null : text(value, 8_000, field, true);
  const soul = document(identity!.soul, "The agent's SOUL"), description = document(identity!.description, "The agent's description");
  const model = raw.defaultModel as Record<string, unknown> | null | undefined;
  if (model !== undefined && model !== null && (typeof model !== "object" || Array.isArray(model))) fail("The default model is invalid");
  if (model) only(model, ["provider", "modelId", "thinkingLevel"]);
  const defaultModel = model ? { provider: text(model.provider, 80, "The default model's provider"), modelId: text(model.modelId, 200, "The default model"),
    ...model.thinkingLevel !== undefined ? { thinkingLevel: text(model.thinkingLevel, 20, "The default model's reasoning") } : {} } : model;
  const tabs = raw.tabs === null ? null : Array.isArray(raw.tabs) && raw.tabs.length <= 32 && raw.tabs.every(tab => typeof tab === "string" && tab.length <= 80) ? raw.tabs as string[]
    : fail("The manifest's Tabs are invalid");
  const keys = Array.isArray(raw.keys) && raw.keys.length <= 32 ? raw.keys.map(entry => {
    const key = entry as Record<string, unknown>;
    if (!key || typeof key !== "object") fail("A key entry is invalid");
    only(key, ["provider", "label"]);
    return { provider: text(key.provider, 80, "A key's provider"), label: text(key.label, 120, "A key's label") };
  }) : fail("The manifest's keys are invalid");
  if (!Array.isArray(raw.items) || raw.items.length > 20_000) fail("The manifest's items are invalid");
  const seen = new Set<string>();
  const items = (raw.items as unknown[]).map((entry): ManifestItem => {
    const item = entry as Record<string, unknown>;
    if (!item || typeof item !== "object") fail("An item is invalid");
    let parsed: ManifestItem;
    if (item.kind === "chat") {
      only(item, ["kind", "id", "fingerprint", "title", "lastActivity", "mainChat", "favorite", "archived", "recallOff", "bytes", "from",
        ...difference ? ["upTo", "turns", "times"] : []]);
      const from = item.from as Record<string, unknown> | undefined;
      if (from !== undefined && (!from || typeof from !== "object" || Array.isArray(from))) fail("A chat's origin is invalid");
      if (from) only(from, ["device", "source"]);
      const count = (value: unknown, least: number) => Number.isSafeInteger(value) && (value as number) >= least ? value as number : fail("A chat's mark is invalid");
      if ((item.upTo === undefined) !== (item.turns === undefined)) fail("A chat's mark is invalid");
      const marked = item.upTo === undefined ? {} : { upTo: count(item.upTo, 0), turns: count(item.turns, 1) }, times = fieldTimes(item.times, chatFields);
      parsed = { kind: "chat", id: id(item.id, "chat"), fingerprint: hex(item.fingerprint), title: text(item.title, 300, "A chat's title", true),
        lastActivity: item.lastActivity === null ? null : typeof item.lastActivity === "number" && Number.isFinite(item.lastActivity) ? item.lastActivity : fail("A chat's time is invalid"),
        ...flag(item.mainChat, "mainChat") ? { mainChat: true as const } : {}, ...flag(item.favorite, "favorite") ? { favorite: true as const } : {},
        ...flag(item.archived, "archived") ? { archived: true as const } : {}, ...flag(item.recallOff, "recallOff") ? { recallOff: true as const } : {},
        ...item.bytes === undefined ? {} : { bytes: Number.isSafeInteger(item.bytes) && (item.bytes as number) >= 0 ? item.bytes as number : fail("A chat's size is invalid") },
        ...from ? { from: { device: text(from.device, 200, "A chat's origin"), source: id(from.source, "chat") } } : {}, ...marked, ...times ? { times } : {} };
    } else if (item.kind === "memory") {
      only(item, ["kind", "id", "fingerprint", "text"]);
      // Memory as a whole holds 512 KiB, so one line can't be longer.
      const line = text(item.text, 524_288, "A memory");
      if (/[\r\n]/.test(line)) fail("A memory must be one line");
      parsed = { kind: "memory", id: id(item.id, "memory"), fingerprint: hex(item.fingerprint), text: line.trim() };
    } else if (item.kind === "goal") {
      only(item, ["kind", "id", "fingerprint", "title", "outcome", "notes", "category", ...difference ? ["completed", "times"] : []]);
      const notes = optionalText(item.notes, 8_000, "A goal's notes");
      const category = item.category === undefined ? undefined : item.category === "health" ? "health" : fail("A goal's category is invalid");
      const completed = flag(item.completed, "A goal's state"), times = fieldTimes(item.times, goalFields);
      parsed = { kind: "goal", id: id(item.id, "goal"), fingerprint: hex(item.fingerprint), title: text(item.title, 200, "A goal's title"),
        outcome: text(item.outcome, 2_000, "A goal's outcome"), ...notes !== undefined ? { notes } : {}, ...category !== undefined ? { category } : {},
        ...completed ? { completed } : {}, ...times ? { times } : {} };
    } else if (item.kind === "skill") {
      only(item, ["kind", "id", "fingerprint", "name", "description", "enabled"]);
      const name = typeof item.name === "string" && item.name.length <= 100 && skillName.test(item.name) ? item.name : fail("A skill's name is invalid");
      if (item.id !== `skill:${name}`) fail("A skill's id is invalid");
      parsed = { kind: "skill", id: id(item.id, "skill"), fingerprint: hex(item.fingerprint), name, description: text(item.description, 8_000, "A skill's description"),
        enabled: typeof item.enabled === "boolean" ? item.enabled : fail("A skill's state is invalid") };
    } else if (item.kind === "todo") {
      only(item, ["kind", "id", "fingerprint", "title", "notes", "dueAt", "timeZone", "completed", ...difference ? ["moved", "times"] : []]);
      const notes = optionalText(item.notes, 10_000, "A Todo's notes");
      const moved = flag(item.moved, "A Todo's reminder"), times = fieldTimes(item.times, todoFields);
      parsed = { kind: "todo", id: id(item.id, "todo"), fingerprint: hex(item.fingerprint), title: text(item.title, 240, "A Todo's title"), ...notes !== undefined ? { notes } : {},
        dueAt: time(item.dueAt, "A Todo's due time"), timeZone: item.timeZone === null ? null : text(item.timeZone, 64, "A Todo's time zone"),
        completed: typeof item.completed === "boolean" ? item.completed : fail("A Todo's state is invalid"), ...moved ? { moved } : {}, ...times ? { times } : {} };
    } else return fail("An item's kind is invalid");
    if (seen.has(parsed.id)) fail("An item is listed twice");
    seen.add(parsed.id);
    return parsed;
  });
  return { version: combineVersion, device: { host: text(device!.host, 120, "The device's host"), name: text(device!.name, 100, "The device's name"), kind },
    createdAt: time(raw.createdAt, "The manifest's time") ?? fail("The manifest has no time"),
    identity: { name: text(identity!.name, 100, "The agent's name"), custom: identity!.custom === true, ...soul !== undefined ? { soul } : {},
      ...description !== undefined ? { description } : {} }, ...defaultModel !== undefined ? { defaultModel } : {}, tabs, keys, items, ...away ? { away } : {},
    ...difference ? { difference: true as const } : {}, ...merges ? { merges } : {} };
}

export class NewerVersion extends Error {}

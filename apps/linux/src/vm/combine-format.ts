// Decision 0083 (0068's round 13): the package a device sends when it joins a computer with its own data, and the rules both sides share.
// - The manifest (version 1) names the device and carries its small items in full (memory lines, goals, Todos), one entry each with a stable source ID and a
//   fingerprint; chats are sent separately as conversation packages, and keys only for the providers the person chose.
// - Kept once: a memory line the computer already has (ignoring case and spacing), a goal with the same title and outcome, a Todo with the same text and due
//   time, a chat this device sent before unchanged.
import { createHash } from "node:crypto";

export const combineVersion = 1;
export const undoDays = 7;
/** The review's limit for a memory line: a longer one can't be a suggestion, so it's listed as not moved. */
export const memorySuggestionLimit = 1_000;
export const previewMinutes = 10;
export const stagingHours = 24;

export type DeviceKind = "iPhone" | "iPad" | "Mac";
export type ChatItem = { kind: "chat"; id: string; fingerprint: string; title: string; lastActivity: number | null; mainChat?: true; favorite?: true; archived?: true;
  recallOff?: true };
export type MemoryItem = { kind: "memory"; id: string; fingerprint: string; text: string };
export type GoalItem = { kind: "goal"; id: string; fingerprint: string; title: string; outcome: string; notes?: string; category?: string };
export type TodoItem = { kind: "todo"; id: string; fingerprint: string; title: string; notes?: string; dueAt: string | null; timeZone: string | null; completed: boolean };
export type ManifestItem = ChatItem | MemoryItem | GoalItem | TodoItem;
export type Manifest = {
  version: number;
  /** The sending device: its own Host's ID (stable for its install), its name and its kind. */
  device: { host: string; name: string; kind: DeviceKind };
  createdAt: string;
  /** The agent's name; `custom` when the person set it (the default is OpenOx's). */
  identity: { name: string; custom: boolean };
  /** Tabs, as the device arranged them (moved only with Move). */
  tabs: string[] | null;
  /** Providers with a key on the device; never the keys. */
  keys: { provider: string; label: string }[];
  items: ManifestItem[];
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

export class ManifestError extends Error {}
const fail = (message: string): never => { throw new ManifestError(message); };
const text = (value: unknown, max: number, field: string, empty = false) => typeof value === "string" && (empty || value.trim()) && value.length <= max ? value : fail(`${field} is invalid`);
const optionalText = (value: unknown, max: number, field: string) => value === undefined ? undefined : text(value, max, field, true);
const flag = (value: unknown, field: string) => value === undefined ? undefined : value === true ? true as const : fail(`${field} is invalid`);
const id = (value: unknown, prefix: string) => typeof value === "string" && value.startsWith(`${prefix}:`) && /^[A-Za-z0-9:._-]{3,120}$/.test(value) ? value : fail("An item's id is invalid");
const hex = (value: unknown) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : fail("An item's fingerprint is invalid");
const time = (value: unknown, field: string) => value === null ? null : typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : fail(`${field} is invalid`);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key)) || fail(`Unknown field in ${String(value.kind ?? "the manifest")}`);

/** Reads a manifest strictly: unknown fields, and anything secret-looking, are refused (W18). A newer version asks for an update. */
export function readManifest(value: unknown): Manifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("The manifest is invalid");
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== "number" || !Number.isInteger(raw.version)) fail("The manifest has no version");
  if ((raw.version as number) > combineVersion) throw new NewerVersion();
  if (raw.version !== combineVersion) fail("This manifest's version isn't supported");
  only(raw, ["version", "device", "createdAt", "identity", "tabs", "keys", "items"]);
  const device = raw.device as Record<string, unknown> | undefined;
  if (!device || typeof device !== "object") fail("The manifest names no device");
  only(device!, ["host", "name", "kind"]);
  const kind = ["iPhone", "iPad", "Mac"].includes(device!.kind as string) ? device!.kind as DeviceKind : fail("The device's kind is invalid");
  const identity = raw.identity as Record<string, unknown> | undefined;
  if (!identity || typeof identity !== "object") fail("The manifest has no identity");
  only(identity!, ["name", "custom"]);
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
      only(item, ["kind", "id", "fingerprint", "title", "lastActivity", "mainChat", "favorite", "archived", "recallOff"]);
      parsed = { kind: "chat", id: id(item.id, "chat"), fingerprint: hex(item.fingerprint), title: text(item.title, 300, "A chat's title", true),
        lastActivity: item.lastActivity === null ? null : typeof item.lastActivity === "number" && Number.isFinite(item.lastActivity) ? item.lastActivity : fail("A chat's time is invalid"),
        ...flag(item.mainChat, "mainChat") ? { mainChat: true as const } : {}, ...flag(item.favorite, "favorite") ? { favorite: true as const } : {},
        ...flag(item.archived, "archived") ? { archived: true as const } : {}, ...flag(item.recallOff, "recallOff") ? { recallOff: true as const } : {} };
    } else if (item.kind === "memory") {
      only(item, ["kind", "id", "fingerprint", "text"]);
      // Memory as a whole holds 512 KiB, so one line can't be longer.
      const line = text(item.text, 524_288, "A memory");
      if (/[\r\n]/.test(line)) fail("A memory must be one line");
      parsed = { kind: "memory", id: id(item.id, "memory"), fingerprint: hex(item.fingerprint), text: line.trim() };
    } else if (item.kind === "goal") {
      only(item, ["kind", "id", "fingerprint", "title", "outcome", "notes", "category"]);
      const notes = optionalText(item.notes, 8_000, "A goal's notes");
      const category = item.category === undefined ? undefined : item.category === "health" ? "health" : fail("A goal's category is invalid");
      parsed = { kind: "goal", id: id(item.id, "goal"), fingerprint: hex(item.fingerprint), title: text(item.title, 200, "A goal's title"),
        outcome: text(item.outcome, 2_000, "A goal's outcome"), ...notes !== undefined ? { notes } : {}, ...category !== undefined ? { category } : {} };
    } else if (item.kind === "todo") {
      only(item, ["kind", "id", "fingerprint", "title", "notes", "dueAt", "timeZone", "completed"]);
      const notes = optionalText(item.notes, 10_000, "A Todo's notes");
      parsed = { kind: "todo", id: id(item.id, "todo"), fingerprint: hex(item.fingerprint), title: text(item.title, 240, "A Todo's title"), ...notes !== undefined ? { notes } : {},
        dueAt: time(item.dueAt, "A Todo's due time"), timeZone: item.timeZone === null ? null : text(item.timeZone, 64, "A Todo's time zone"),
        completed: typeof item.completed === "boolean" ? item.completed : fail("A Todo's state is invalid") };
    } else return fail("An item's kind is invalid");
    if (seen.has(parsed.id)) fail("An item is listed twice");
    seen.add(parsed.id);
    return parsed;
  });
  return { version: combineVersion, device: { host: text(device!.host, 120, "The device's host"), name: text(device!.name, 100, "The device's name"), kind },
    createdAt: time(raw.createdAt, "The manifest's time") ?? fail("The manifest has no time"),
    identity: { name: text(identity!.name, 100, "The agent's name"), custom: identity!.custom === true }, tabs, keys, items };
}

export class NewerVersion extends Error {}

/** Decision 0081: what this device has read from its Host, kept encrypted to open while the Host can't be reached.
 * - Only the reads below (0081 point 1), each with the time it was read: the 20 chats opened last, each with its newest 200 messages, 40 other reads,
 *   and 200 MB at most.
 * - AES-GCM, with a key the page can use but not read out (non-extractable), kept with the copy in this origin's IndexedDB. In the apps that's the
 *   Host's own storage, which goes when the Host is removed; on Apple devices WebKit protects stored keys with the Keychain. Plain only in memory.
 * - An offline start (the Host's one-file page, opened by the app or the service worker) reads from it; every change then waits for the Host. */
import { api, getContentEpoch, portableFormat, useCopy } from "./client";

/** A kept read: when it was read, and its answer once read back or recorded (`id`, `bytes`: where and how big it's stored). */
type Entry = { at: number; body?: unknown; id?: string; bytes?: number; /** Kept by a full copy's rules (0107), not 0081's. */ full?: true;
  /** Decision 0105 (2b-3a): the change number the page had heard when it was read, in `numbersLog`. */ n?: number;
  /** Decision 0105 (2b-3b): read in by filling and not opened here since (over the cap, these go first, the oldest chats first), and a chat's own last activity. */
  filled?: true; activity?: number };
/** Decision 0081's copy as one record, before 0105's step 2: read once, then moved to the store below. */
type Saved = { version: 1; savedAt: number; entries: [string, { at: number; body: unknown }][]; avatar?: string };
/** What the index keeps of a read (decision 0105, step 2). */
type Meta = { id: string; at: number; bytes: number; full?: 1; n?: number; filled?: 1; act?: number };
/** Decision 0105, step 2 (2b-1): each kept read is sealed on its own, under a random ID, so a write seals only what changed; this index, sealed too, says
 * which is where, how big and when it was read. Nothing about a read, not even its path, is stored in the clear. A copy read back holds its index and what
 * the page has asked for in memory; the rest is read from storage when asked for. */
type Index = { version: 3; savedAt: number; entries: [string, Meta][]; avatar?: string;
  /** Decision 0105 (2b-3a): the change log the reads' numbers are from. */ log?: string;
  /** Decision 0107 (2b-2b): the workspace it's of (see `workspaceOf`), so a tab adds another's reads only to a copy of its own workspace. */ workspace?: string;
  /** Decision 0107 (2b-4): when a page last reached the Host, and that it was written with the Host's full copy on, so it goes after 30 days without. */
  reached?: number; expires?: 1 };
type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
type Box = Sealed & { at: number; bytes?: number };
/** Decision 0107 (0105, step 2, 2c): a file a full copy keeps: its size and the Host's time for it (as the Host gave them before it was read), its type, when it
 * was kept and last opened here, what its parts take stored, and their ids (each part sealed on its own, in the `parts` store). Decision 0107 (2d-1): a
 * Space's page is kept as one (`page:` and its entry's path; its time is the Space's), with its Space, the policy it runs under, its bridge's version and the
 * Space's mark (its revision, and the picture as parts of its own; none when it has none or it's too large: the tile shows a globe). */
type Mark = { revision: string; type: string; size: number; bytes: number; parts: string[]; room?: true };
type CopiedFile = { size: number; modified: number; type: string; kept: number; opened: number; bytes: number; parts: string[];
  page?: { space: string; policy: string; bridge: string; linked?: string; mark?: Mark } };
/** A kept file's parts and what it takes stored, its page's mark with it. */
const partsOf = (file: CopiedFile) => [...file.parts, ...file.page?.mark?.parts ?? []];
const storedSize = (file: CopiedFile) => file.bytes + (file.page?.mark?.bytes ?? 0);
/** The list of kept files, sealed, beside the index ("files" in `data`), with when it was written: nothing about a file is stored in the clear, its size and
 * time included. */
type FileList = { version: 1; at: number; files: [string, CopiedFile][] };

/** The answers the copy may keep: these GET paths (with their query), nothing else. Never credentials, devices, logs, memory, a Space's page or a file. */
const allowed = [/^\/api\/session$/, /^\/api\/settings$/, /^\/api\/identity$/, /^\/api\/conversations$/, /^\/api\/conversations\/main$/,
  /^\/api\/conversations\/\d+$/, /^\/api\/(?:feed|ideas)(?:\?[^#]*)?$/, /^\/api\/goals$/, /^\/api\/goals\/[A-Za-z0-9_-]+$/, /^\/api\/spaces(?:\?[^#]*)?$/,
  /^\/api\/spaces\/navigation$/, /^\/api\/library(?:\?[^#]*)?$/, /^\/api\/connectors$/, /^\/api\/computer$/, /^\/api\/computer\/readiness$/,
  /^\/api\/schedules(?:\?summary=1)?$/, /^\/api\/todos\?summary=1$/];
/** Decision 0107 (0105, step 2, 2b-2a): a full copy keeps these too: memory and its suggestions, the agent's skills, every to-do, watches, a chat's run card
 * and the Settings sections a person reads (and the identity with its document, and every chat with all its messages). Decision 0107 (2c): and the Files
 * page's lists and a Space's own read, so Files, the viewer and a Space open without the Host. Decision 0107 (point 2, from the OE-16 journey): and Activity's
 * updates with their count, so Activity shows them without the Host (an update's own read, which opens its details, isn't kept). */
const fullOnly = [/^\/api\/review(?:\?summary=1)?$/, /^\/api\/review\/[^/?#]+$/, /^\/api\/skills$/, /^\/api\/todos(?:\?[^#]*)?$/, /^\/api\/watches(?:\?[^#]*)?$/,
  /^\/api\/watches\/[^/?#]+$/, /^\/api\/conversations\/\d+\/commands$/, /^\/api\/settings\/models$/, /^\/api\/settings\/usage(?:\?period=[a-z]+)?$/,
  /^\/api\/run-limit$/, /^\/api\/voice-input$/, /^\/api\/media\/voices$/, /^\/api\/files\?path=[^&#]*$/, /^\/api\/spaces\/[A-Za-z0-9-]{1,64}$/,
  /^\/api\/notifications(?:\?summary=1)?$/];
/** What carries a credential, or is kept nowhere, is never kept, whatever the lists above say: devices and pairing, saved passwords, the secure store,
 * provider sign-ins and ADC, connector sign-in flows, the outside connection, data controls' exports and resets, browser data, and the Changes sheet (0108). */
const neverKept = [/^\/api\/(?:devices|passwords|secrets|data-controls|browser-data)(?:[/?#]|$)/, /^\/api\/settings\/(?:providers|connections)(?:[/?#]|$)/,
  /^\/api\/connectors\/requests(?:[/?#]|$)/, /^\/api\/conversations\/\d+\/changes(?:[/?#]|$)/];
const chatView = /^\/api\/conversations\/\d+$/;
/** Decision 0107 (0105, step 2, 2d-1): with kept Space pages, a full copy also keeps the slots a Space's page reads without asking (the Host lists them with the
 * Space), as the owner's route reads them, and the page's own answers to `ox.space.source.read` (`answer:`, by the page and its arguments). */
const slotRead = /^\/api\/spaces\/([A-Za-z0-9-]{1,64})\/data\/([a-z][a-z0-9_-]{0,39})\/read$/, spaceRead = /^\/api\/spaces\/([A-Za-z0-9-]{1,64})$/, answers = /^answer:/;
const pageData = (path: string) => slotRead.test(path) || answers.test(path);
/** Small reads a start needs (and the Main chat's id, which pruning keeps): held in memory, never only in storage. */
const held = /^\/api\/(?:session|settings|conversations\/main)$/;
const base = { chats: 20, messages: 200, others: 40, bytes: 200 * 1024 * 1024, avatar: 512 * 1024, every: 30_000,
  /** Decision 0105 (2b-3b): how long filling waits before asking again whether this device fills now, and how much it reads in before it writes. */
  again: 60_000, step: 4 * 1024 * 1024,
  /** Decision 0107 (2c): the files a full copy keeps, apart from the reads: `files` in all; one of up to `fileOnce` read at once, a larger one only where this
   * device fills, none over `fileMost` (shown from the copy, it's decrypted whole); stored in parts of `part`; asked about every `check`. */
  files: 200 * 1024 * 1024, fileOnce: 2 * 1024 * 1024, fileMost: 50 * 1024 * 1024, part: 4 * 1024 * 1024, check: 600_000,
  /** How long a kept file counts as just opened (shown again sooner, its list isn't written again). */
  mark: 60_000 };
/** A full copy has no limit of chats, messages or other reads; for everything but files, 1 GB in the apps and 0081's 200 MB in a browser (2b-2b), and files
 * on their own, 1 GB in the apps (up to 100 MB each) and 200 MB in a browser (up to 50 MB each). */
const fullBase = { ...base, chats: Infinity, messages: Infinity, others: Infinity, bytes: 1024 * 1024 * 1024, files: 1024 * 1024 * 1024, fileMost: 100 * 1024 * 1024 };
const fullBrowser = { ...fullBase, bytes: base.bytes, files: base.files, fileMost: base.fileMost };
/** Decision 0107 (2b-2b): the Host offers a full copy (its gate, with the copy's), and whether this page is in the apps. */
let offer = { offered: false, inApp: false };
/** The workspace this page's copy is of (see `workspaceOf`), from the settings the page has (read whether or not the copy keeps them). */
let workspace: string | undefined;
/** The limits; a test may lower them for one tab (OC-04), never raise them. A full copy has no limits of chats, messages or other reads to lower. */
function limits() {
  let lowered: Partial<typeof base> = {};
  try { lowered = JSON.parse(sessionStorage.getItem("ox.offlineCopy.limits") ?? "{}") as Partial<typeof base>; } catch {}
  return Object.fromEntries(Object.entries(!full ? base : offer.inApp ? fullBase : fullBrowser).map(([key, value]) => {
    const asked = full && ["chats", "messages", "others"].includes(key) ? undefined : lowered[key as keyof typeof base];
    return [key, typeof asked === "number" && Number.isSafeInteger(asked) && asked >= 0 ? Math.min(asked, value) : value];
  })) as typeof base;
}

const entries = new Map<string, Entry>();
/** Temporary chats this page has seen (their views say so): nothing of them is kept. */
const temporaryChats = new Set<string>();
/** Reads recorded since the last write: the only ones the next write seals. */
const changed = new Set<string>();
let avatar: string | undefined;
/** The Host's gate: unknown until its settings are read (reads are held in memory till then), then on or off. */
let gate: boolean | undefined;
/** Decision 0107: this copy keeps everything a person can open (in the apps, with the Host's OPENOX_FULL_COPY). `merged`: what's stored is in `entries`
 * (opened from, or read in), so a write adds to it rather than replacing it; `merging`: being read in. */
let full = false, merged = false, merging: Promise<void> | undefined;
/** Decision 0107 (2b-2b): each stored read this page has known (read in, or written), as `id@at`: one stored that it doesn't know is another tab's, which a full
 * copy adds to what it writes; one it knew and let go of stays gone. */
const seen = new Set<string>();
const version = (meta: { id: string; at: number }) => `${meta.id}@${meta.at}`;
/** A copy's workspace: the Host's content epoch, profile and Host (a reset, another profile or Host is another copy). */
const workspaceOf = (settings: unknown) => { const read = settings as { contentEpoch?: unknown; profile?: { id?: unknown }; host?: { id?: unknown } } | undefined;
  return JSON.stringify([read?.contentEpoch ?? null, read?.profile?.id ?? null, read?.host?.id ?? null]); };
/** Decision 0105 (2b-3a, a full copy with the change log): the copy kept current. Each kept read has the change number the page had heard when it was read,
 * in this log; a change marks the kept reads it covers that are older (with its number), and they're read again in the background. */
let numbersLog: string | undefined;
/** The reads a change made old: the newest such change's number, and when it was marked (a read is read again once its marks have settled). */
const old = new Map<string, { seq: number; at: number }>();
type ChangeNumber = { log: string; seq: number };
let current: { now(): ChangeNumber | undefined; read(path: string): Promise<"ok" | "gone" | "away" | "failed"> } | undefined;
/** Decision 0105 (2b-3b): with a full copy and the change log, what wasn't read here yet is read in: the page's list in order (every chat, then the pages a
 * person can open), and the items kept lists name (each memory suggestion, each watch); `may`: whether this device fills now. */
let filling: { list(): string[]; may(): Promise<boolean> } | undefined;
const fillItems = new Set<string>();
/** Read in since the page started (or found gone, or failed): not read in again till it starts again. */
const fillTried = new Set<string>();
/** Paths read in the background now (filling, and reading old ones again), and the changes heard meanwhile for one filling reads in (it isn't kept yet, so
 * nothing marks it): it's marked once kept. (Whether a read is the page's own or the copy's goes with the read itself: `record`'s `background`.) */
const reading = new Set<string>();
const lateMarks = new Map<string, number>();
/** `fillReady`: the start's reads and the copy's catch-up are done. `fillBytes`: what's been read in since the last write. */
let fillReady = false, heardReady = false, fillBytes = 0, fillTimer: ReturnType<typeof setTimeout> | undefined;
/** Decision 0107 (2b-4): when this page last reached the Host, and the latest time the stored copy knows. */
let reachedAt: number | undefined, knownReached: number | undefined;
/** Decision 0107 (2c): files this page was asked to keep (shown, played, opened or downloaded) and hasn't looked at yet; those larger than a read at once it
 * couldn't keep yet, kept once this device fills (while the page lives); and how it keeps them (see `copyFiles`). */
const filesAsked = new Set<string>(), filesWanted = new Set<string>();
let fileHooks: { may(): Promise<boolean>; own(): boolean; connected(): boolean } | undefined;
let filesTimer: ReturnType<typeof setTimeout> | undefined, wantedTimer: ReturnType<typeof setTimeout> | undefined, checkTimer: ReturnType<typeof setTimeout> | undefined,
  nextCheck: ReturnType<typeof setTimeout> | undefined, checking = false, checkAgain = false;
/** Decision 0107 (2d-1): whether the Host keeps Space pages with a full copy (unknown until its settings are read), the Spaces the page knows (to find the
 * Space a page shown in a chat is), the Spaces whose page is wanted now (`true`: shown here, so its slots are read again too), those being read in now, pages
 * too large for this device at a version, and the version of the Host's page bridge (its settings say it). A plain mark (not what's kept) says pages may be
 * kept here. */
let pagesOffered: boolean | undefined, spacesKnown: () => { id: string; entryPath: string | null }[] = () => [];
const pagesWanted = new Map<string, boolean>(), pagesSyncing = new Set<string>(), pagesRefused = new Map<string, string>();
/** Pages read in by filling that the files' cap dropped as they were kept, by version: not read in again until shown, or their version moves. */
const pagesDropped = new Map<string, string>();
/** Each Space's slots its page reads without asking, as its latest read here says: only those are kept. */
const slotsOf = new Map<string, Set<string>>();
let pagesTimer: ReturnType<typeof setTimeout> | undefined, pagesRunning = false, lastBridge: string | undefined;
const pagesMark = "ox.keptPages";
/** `recorded`: something was read from the Host since this page started (a copy only read back is not). */
let offline = false, dirty = false, recorded = false, timer: ReturnType<typeof setTimeout> | undefined, lastSave = 0;
/** Counts wipes: a save that began before one is undone, not kept. */
let generation = 0, lastWipeStopped = false;
/** Decision 0105 (step 3, 3a): told of each wipe, and whether it stopped the copy (the changes made without the Host go with it). */
const wipeHooks = new Set<(stop: boolean) => void>();
let saved: { at: number; bytes: number } | null = null;
/** That a copy may exist, so a page with the gate off looks for one to delete, and nothing else opens the database. */
const marker = "ox.offlineCopy";
const DB = "ox-offline";

type Native = { offlineCopy?(exists: boolean): void; kept?(): Promise<{ id: string; size: number }[]>; discard?(id: string): Promise<unknown> };
const native = () => (window as unknown as { openoxNative?: Native }).openoxNative;

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    // Version 4 (decision 0107, 2c) adds the kept files' parts, and 5 (decision 0105, step 3, 3a) the changes made without the Host; what the earlier
    // stores hold stays.
    const request = indexedDB.open(DB, 5);
    request.onupgradeneeded = () => { for (const store of ["keys", "data", "files", "entries", "parts", "outbox"]) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store); };
    request.onsuccess = () => {
      const db = request.result;
      // Another page changing the database (a newer build's, or a wipe deleting it) isn't held up by this one.
      db.onversionchange = () => db.close();
      // Opened only after another page let go (a page of the previous build): this attempt was given up, so it closes.
      if (settled) { db.close(); return; }
      settled = true;
      resolve(db);
    };
    request.onerror = () => { settled = true; reject(request.error); };
    request.onblocked = () => { if (!settled) { settled = true; reject(new Error("blocked")); } };
  });
}
function call<T>(db: IDBDatabase, name: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest) {
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(name, mode), request = run(transaction.objectStore(name));
    transaction.oncomplete = () => resolve(request.result as T);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
/** One transaction over several stores: what `run` asks of them happens together, or not at all. */
function transact(db: IDBDatabase, names: string[], run: (...stores: IDBObjectStore[]) => void) {
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(names, "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("Aborted"));
    run(...names.map(name => transaction.objectStore(name)));
  });
}
async function seal(key: CryptoKey, text: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text)) };
}
const unseal = async (key: CryptoKey, sealed: Sealed) => new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data));
async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>) {
  const db = await database();
  try { return await run(db); } finally { db.close(); }
}
/** WebKit couldn't store the key (it keeps its own wrapping key in the app's Keychain, which an app built without that entitlement can't use): no copy here. */
let unusable = false;
/** The key, made once; `add` keeps two tabs from each making one. */
async function cryptoKey(db: IDBDatabase, create: boolean): Promise<CryptoKey | undefined> {
  const found = await call<CryptoKey | undefined>(db, "keys", "readonly", store => store.get("copy"));
  if (found || !create) return found;
  const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  try { await call(db, "keys", "readwrite", store => store.add(made, "copy")); return made; }
  catch (error) {
    // Another tab made one first, or it can't be stored at all.
    const other = await call<CryptoKey | undefined>(db, "keys", "readonly", store => store.get("copy")).catch(() => undefined);
    if (!other && error instanceof DOMException && error.name === "DataCloneError") unusable = true;
    return other;
  }
}

/** Whether this page can keep a copy at all: a secure page (HTTPS or this computer) with IndexedDB and WebCrypto, and a key it can store. */
const possible = () => !unusable && window.isSecureContext && typeof indexedDB !== "undefined" && !!crypto.subtle;
export const copyPossible = () => possible();
/** The copy is on in this page: files can be kept with it. */
export const copyOn = () => gate === true && possible();

/** The agent's identity keeps its name and picture only, not its identity document (0081 point 1). */
const reduced = (path: string, body: unknown) => path === "/api/identity" && body && typeof body === "object"
  ? { ...body as object, soul: { path: "SOUL.md", exists: false, text: null, revision: "missing" } } : body;
/** `replayed` (decision 0107, 2d-3): an answer the Host gave before, kept again now: it doesn't say the Host was reached. */
function record(path: string, body: unknown, at?: ChangeNumber, background = false, replayed = false) {
  if (offline || gate === false) return;
  // Decision 0107 (2b-4): the Host answered.
  if (!replayed) reachedAt = Date.now();
  if (neverKept.some(pattern => pattern.test(path))) return;
  // The session carries its own number (2b-3a), and says which log numbers are from: what was read after it is at least that current.
  const own = path === "/api/session" ? (body as { changes?: ChangeNumber } | null)?.changes : undefined;
  if (own && typeof own.log === "string" && Number.isSafeInteger(own.seq)) { if (own.log !== numbersLog) switchLog(own.log); at = own; }
  else if (at && numbersLog === undefined) numbersLog = at.log;
  // Only what 0081 doesn't keep counts as a full copy's (the to-dos summary is 0081's).
  const kept0081 = allowed.some(pattern => pattern.test(path)), fullRead = !kept0081 && (fullOnly.some(pattern => pattern.test(path)) || pagesOffered === true && slotKept(path));
  if (!kept0081 && !(full && fullRead)) return;
  // A temporary chat's run card is kept nowhere, like its chat (a card read before its chat's view goes at the next write, without the chat).
  const card = /^(\/api\/conversations\/\d+)\/commands$/.exec(path)?.[1];
  if (card && temporaryChats.has(card)) return;
  // A temporary chat isn't saved anywhere, so not here either.
  if (chatView.test(path) && (body as { summary?: { temporary?: boolean } } | null)?.summary?.temporary === true) { temporaryChats.add(path); forget(path); return; }
  // A chat keeps its newest messages; nothing is copied deeply here: a long chat is read again and again while it works, and it's written out at most
  // every 30 s (and when the page is hidden or closed).
  body = chatView.test(path) ? newest(body) : full ? body : reduced(path, body);
  const previous = entries.get(path);
  // A number from another log (an answer begun before the Host started a new one) says nothing here.
  const n = at && at.log === numbersLog ? at.seq : undefined;
  // An answer from before the one kept (begun before it, ending after) doesn't replace it (2b-3a).
  if (n !== undefined && previous?.n !== undefined && previous.n > n) return;
  // What a full copy's rules change is marked, so it goes once the copy is no longer full: what only it keeps, the identity with its document, a chat longer
  // than 0081 keeps. The rest (the reads a start needs among them) is the same either way, and stays.
  const blocks = (body as { blocks?: unknown[] } | null)?.blocks;
  const marks = full && (fullRead || path === "/api/identity" || chatView.test(path) && Array.isArray(blocks) && blocks.length > base.messages);
  if (path === "/api/conversations") pruneChats(body);
  if (full) noteItems(path, body);
  // Newest last: the map's order is the order things were read. A read kept before keeps its place in storage (the answer there till the next write).
  entries.delete(path);
  // What filling read in stays so until the page itself reads it; reading it again in the background doesn't change that (2b-3b).
  const filled = background ? previous ? previous.filled : true as const : undefined, activity = chatView.test(path) ? activityOf(body) : undefined;
  entries.set(path, { at: Date.now(), body, ...previous?.id ? { id: previous.id, bytes: previous.bytes } : {}, ...marks ? { full: true as const } : {}, ...n === undefined ? {} : { n },
    ...filled ? { filled } : {}, ...activity === undefined ? {} : { activity } });
  // Read after the change that made it old: current. Begun before it: still old (2b-3a).
  if (n !== undefined && n >= (old.get(path)?.seq ?? Infinity)) old.delete(path);
  changed.add(path);
  recorded = true;
  if (gate) schedule();
  // A chat, a suggestion or a watch that wasn't there is read in too (2b-3b).
  if (fillReady && /^\/api\/(?:conversations|review|watches)$/.test(path)) rereadSoon();
  // Decision 0107 (2d-1): a Space read with the slots its page reads: its page is kept here, or kept current; another version of the Host's page bridge makes
  // kept pages again.
  const viewed = spaceRead.exec(path)?.[1];
  if (viewed) noteSpace(viewed, body, background);
  if (path === "/api/settings") noteBridge(body);
}
/** A chat's own last activity (or when it began), from its view. */
function activityOf(body: unknown) {
  const summary = (body as { summary?: { lastActivity?: unknown; createdAt?: unknown } } | null)?.summary, value = summary?.lastActivity ?? summary?.createdAt;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
/** Decision 0105 (2b-3b): what a kept list names that a person can open on its own (each memory suggestion, each watch), read in after the page's list. */
function noteItems(path: string, body: unknown) {
  const items = path === "/api/review" ? (body as { candidates?: { id?: unknown }[] } | null)?.candidates
    : path === "/api/watches" ? (body as { watches?: { id?: unknown }[] } | null)?.watches : undefined;
  if (!Array.isArray(items)) return;
  const prefix = `${path}/`;
  for (const item of [...fillItems]) if (item.startsWith(prefix)) fillItems.delete(item);
  for (const item of items) if (typeof item?.id === "string" && item.id) fillItems.add(prefix + encodeURIComponent(item.id));
}
/** Chats deleted on another device: once the Host's list is read (whole, under its 500), chats it no longer has go, the Main chat aside. */
function pruneChats(body: unknown) {
  const items = (body as { items?: { id?: unknown }[] } | null)?.items;
  if (!Array.isArray(items) || items.length >= 500) return;
  // Main chat kept but not read back yet: which chat it is isn't known, so nothing is pruned this time.
  const mainEntry = entries.get("/api/conversations/main");
  if (mainEntry && mainEntry.body === undefined) return;
  const listed = new Set(items.map(item => item?.id)), main = (mainEntry?.body as { id?: unknown } | undefined)?.id;
  for (const path of [...entries.keys()]) {
    const id = chatView.test(path) ? Number(path.slice(path.lastIndexOf("/") + 1)) : NaN;
    if (Number.isSafeInteger(id) && !listed.has(id) && id !== main) entries.delete(path);
  }
}
/** A chat the Host deleted (or no longer has) goes from the copy too. */
function forget(path: string) {
  changed.delete(path);
  if (!entries.delete(path)) return;
  if (gate) schedule();
}
function schedule() {
  dirty = true;
  if (timer !== undefined) return;
  timer = setTimeout(() => { timer = undefined; void persist(); }, Math.max(2_000, lastSave + limits().every - Date.now()));
}
addEventListener("pagehide", () => { if (dirty) void persist(); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && dirty) void persist();
  // Filling waits while the page is hidden (2b-3b).
  if (document.visibilityState === "visible" && fillReady) rereadSoon();
});

/** A chat keeps its newest messages. */
function newest(body: unknown) {
  const view = body as { blocks?: unknown[] } | null;
  const most = limits().messages;
  return view && Array.isArray(view.blocks) && view.blocks.length > most ? { ...view, blocks: view.blocks.slice(-most) } : body;
}
/** The 20 chats opened last and 40 other reads; over the size cap (what each read takes stored), the oldest chats go first. What's left is kept. */
function trimmed(): [string, Entry][] {
  const { chats: most, others, bytes } = limits();
  const drop = (path: string) => { entries.delete(path); changed.delete(path); };
  // No longer a full copy (the gate off): what only its rules kept goes; what's read again is kept by 0081's.
  if (!full) for (const [path, entry] of [...entries]) if (entry.full) drop(path);
  // Decision 0107 (2d-1): no longer keeping Space pages, what their pages read goes.
  if (pagesOffered === false) for (const path of [...entries.keys()]) if (pageData(path)) drop(path);
  const chats = [...entries].filter(([path]) => chatView.test(path)).sort((a, b) => b[1].at - a[1].at);
  for (const [path] of chats.slice(most)) drop(path);
  // Pages read further (a Feed's next page, a Library sorted another way) add up: the 40 read last stay, and what a start needs always does.
  const rest = [...entries].filter(([path]) => !chatView.test(path) && !/^\/api\/(?:session|settings|conversations(?:\/main)?)$/.test(path));
  for (const [path] of rest.slice(0, Math.max(0, rest.length - others))) drop(path);
  let total = [...entries.values()].reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
  // Over the cap, chats filling read in (and not opened here since) go first, the oldest chats first; then the chats read least recently (2b-3b).
  const order = (a: Entry, b: Entry) => (a.filled ? 0 : 1) - (b.filled ? 0 : 1) || (a.filled && b.filled ? (a.activity ?? a.at) - (b.activity ?? b.at) : a.at - b.at);
  while (total > bytes) {
    const oldest = [...entries].filter(([path]) => chatView.test(path)).sort((a, b) => order(a[1], b[1]))[0];
    if (!oldest) break;
    drop(oldest[0]);
    total -= oldest[1].bytes ?? 0;
  }
  // A run card goes with its chat.
  for (const path of [...entries.keys()]) { const chat = /^(\/api\/conversations\/\d+)\/commands$/.exec(path)?.[1]; if (chat && !entries.has(chat)) drop(path); }
  return [...entries];
}

/** The writes, one at a time (one asked for while another runs follows it, with what's changed by then): the app waits for them when it leaves the
 * foreground (decision 0105, 1c). */
let writing: Promise<void> = Promise.resolve();
function persist() {
  writing = writing.then(async () => { if (gate && !offline && dirty && possible()) await write(); }).catch(() => {});
  return writing;
}
async function write() {
  // What's stored is read in first, so this write adds to it.
  if (merging) await merging;
  dirty = false;
  clearTimeout(timer);
  timer = undefined;
  lastSave = Date.now();
  const run = generation, fresh = new Set(changed), gone = new Set<string>();
  changed.clear();
  try {
    const sealed = new Map<string, Sealed>(), stored = new Map<string, Entry>();
    let listed: Index["entries"] = [];
    // Decision 0107 (2b-2b): a full copy's writes take turns across tabs (each reads what the others wrote just before it writes).
    const locked = <T>(run: () => Promise<T>) => full && navigator.locks ? navigator.locks.request("ox.offlineCopy", run) as Promise<T> : run();
    const result = await locked(() => withDatabase(async db => {
      const key = await cryptoKey(db, true);
      if (!key) throw new Error("No key");
      if (full) await addOthers(db, key, fresh);
      // What's new is sealed first: a storage transaction can't wait for the encryption. Its place is set first, so a read recorded meanwhile keeps it.
      for (const path of fresh) {
        const entry = entries.get(path);
        if (entry?.body === undefined) continue;
        const id = entry.id ??= crypto.randomUUID(), box = await seal(key, JSON.stringify(entry.body));
        sealed.set(id, box);
        stored.set(path, entry);
        const now = entries.get(path);
        if (now?.id === id) now.bytes = box.data.byteLength;
      }
      const at = Date.now();
      listed = [];
      for (const [path, entry] of trimmed()) if (entry.id) listed.push([path, { id: entry.id, at: entry.at, bytes: entry.bytes ?? 0, ...entry.full ? { full: 1 as const } : {},
        ...entry.n === undefined ? {} : { n: entry.n }, ...entry.filled ? { filled: 1 as const } : {}, ...entry.activity === undefined ? {} : { act: entry.activity } }]);
      const ids = new Set(listed.map(([, meta]) => meta.id));
      // Decision 0107 (2b-4): the latest time a page reached the Host, and that the copy goes after 30 days without (the Host's full copy on).
      const reached = Math.max(reachedAt ?? 0, knownReached ?? 0) || undefined;
      const index = await seal(key, JSON.stringify({ version: 3, savedAt: at, entries: listed, ...avatar ? { avatar } : {}, ...workspace === undefined ? {} : { workspace },
        ...numbersLog === undefined ? {} : { log: numbersLog }, ...reached === undefined ? {} : { reached }, ...offer.offered ? { expires: 1 as const } : {} } satisfies Index));
      const bytes = listed.reduce((sum, [, meta]) => sum + meta.bytes, index.data.byteLength);
      // One transaction: the new reads, the index, and nothing it doesn't list (a page writes what it holds, as 0081's single record did). A read it lists
      // that's no longer stored (another tab's write let go of it) means nothing is written this time. A copy that's no longer full keeps no files (2c).
      const fileless = !full;
      await transact(db, ["data", "entries", "parts"], (data, records, parts) => {
        const keys = records.getAllKeys();
        keys.onsuccess = () => {
          const now = new Set(keys.result.map(String));
          for (const [, meta] of listed) if (!sealed.has(meta.id) && !now.has(meta.id)) gone.add(meta.id);
          if (gone.size) { records.transaction.abort(); return; }
          for (const [id, value] of sealed) if (ids.has(id)) records.put(value, id);
          for (const id of now) if (!ids.has(id)) records.delete(id);
          data.put({ ...index, at, bytes } satisfies Box, "index");
          data.delete("copy");
          if (fileless) { data.delete("files"); parts.clear(); }
        };
      });
      return { at, bytes, reached };
    }));
    // Wiped while this was written (signed out, or cleared in another tab): what it wrote goes too.
    if (run !== generation) { await removeCopy(lastWipeStopped); return; }
    for (const [, meta] of listed) seen.add(version(meta));
    // A full copy keeps everything: what's written is let go from memory (the page holds what it uses) and read from storage when asked for.
    if (full) for (const [path, entry] of stored) if (entries.get(path) === entry && !held.test(path)) entry.body = undefined;
    saved = { at: result.at, bytes: result.bytes };
    knownReached = result.reached;
    fillBytes = 0;
    localStorage.setItem(marker, "1");
    native()?.offlineCopy?.(true);
  } catch {
    if (run !== generation) return;
    // Another tab's write let go of reads this page holds (each writes what it holds): those this page never read back go, the others are sealed again,
    // and it's written again. Otherwise it's tried again with the next read.
    for (const [path, entry] of [...entries]) if (entry.id && gone.has(entry.id)) { if (entry.body === undefined) entries.delete(path); else changed.add(path); }
    for (const path of fresh) if (entries.has(path)) changed.add(path);
    if (gone.size) schedule(); else dirty = true;
  }
}

/** Decision 0107 (0105, step 2, 2b-2b): a full copy adds what other tabs of this browser wrote since this page last looked (each writes what it holds, and a
 * full copy lets go of what it has written, so it couldn't write another tab's reads back): a read it doesn't hold comes in as a kept place, and of two
 * answers to one read the newer stays (this page's, sealed now, or the stored one, read from storage when asked for). What this page let go of itself (a
 * chat deleted, the size cap) stays gone, and only a copy of this page's workspace is added to. */
async function addOthers(db: IDBDatabase, key: CryptoKey, fresh: Set<string>) {
  const box = await call<Box | undefined>(db, "data", "readonly", store => store.get("index"));
  if (!box || workspace === undefined) return;
  const index = JSON.parse(await unseal(key, box)) as Index;
  if (index.version !== 3 || index.workspace !== workspace) return;
  if (index.reached !== undefined) knownReached = Math.max(knownReached ?? 0, index.reached);
  let added = false;
  for (const [path, meta] of index.entries) {
    if (seen.has(version(meta))) continue;
    seen.add(version(meta));
    const entry = entries.get(path);
    if (entry?.id === meta.id && entry.at === meta.at) continue;
    const newer = !!entry && (entry.at > meta.at || entry.at === meta.at && (entry.id ?? "") > meta.id);
    // This page's answer is the newer: it's written (again, if an older one was written in its place), and the other goes with this write.
    if (newer && (entry.id !== meta.id || fresh.has(path) || entry.body !== undefined)) { if (entry.id === meta.id) fresh.add(path); continue; }
    // The stored answer is the newer (or this page has none, or no longer holds its own): kept as a place to read from. A start's own reads stay in memory as
    // this page read them.
    fresh.delete(path);
    entries.set(path, { at: meta.at, id: meta.id, bytes: meta.bytes, ...held.test(path) && entry?.body !== undefined ? { body: entry.body } : {}, ...meta.full ? { full: true as const } : {}, ...fillMarks(meta),
      ...numberOf(meta, index.log) });
    added = true;
  }
  // In the order things were read. (A chat deleted on the Host goes when this page next reads the chats list: its list may be older than the other tab's.)
  if (!added) return;
  const sorted = [...entries].sort((a, b) => a[1].at - b[1].at);
  entries.clear();
  for (const [path, entry] of sorted) entries.set(path, entry);
}

/** Decision 0105 (2b-3b): what filling read in, and a chat's own activity, from a stored index. */
const fillMarks = (meta: Meta) => ({ ...meta.filled ? { filled: true as const } : {}, ...meta.act === undefined ? {} : { activity: meta.act } });
/** Decision 0105 (2b-3a): a kept read's number from a stored index, when it's from this copy's log (or the copy has none yet). */
function numberOf(meta: { n?: number }, log: string | undefined) {
  if (log !== undefined && numbersLog === undefined) numbersLog = log;
  return meta.n !== undefined && log !== undefined && log === numbersLog ? { n: meta.n } : {};
}
/** Numbers from another log say nothing in this one: the kept reads have none until they're read again, and its marks go. */
function switchLog(log: string) {
  const known = numbersLog !== undefined;
  numbersLog = log;
  if (!known) return;
  dropNumbers();
}
function dropNumbers() {
  for (const entry of entries.values()) delete entry.n;
  old.clear();
}
/** Clear keeps the log (reads go on taking numbers in it); signing out, a reset or the gate off forget it. */
function forgetNumbers(keepLog = false) {
  if (!keepLog) numbersLog = undefined;
  old.clear();
  clearTimeout(rereadTimer);
  rereadTimer = undefined;
}
/** What a change covers among the kept reads (decision 0105, 2b-3a): a chat's own, its run card, or what each kind of change is read from. */
const covers: Record<string, RegExp[]> = {
  settings: [/^\/api\/settings$/, /^\/api\/settings\/(?:models|usage)(?:\?|$)/, /^\/api\/run-limit$/, /^\/api\/voice-input$/, /^\/api\/media\/voices$/],
  devices: [/^\/api\/session$/], identity: [/^\/api\/identity$/], review: [/^\/api\/review(?:[?/]|$)/], skills: [/^\/api\/skills$/],
  todos: [/^\/api\/todos(?:\?|$)/], goals: [/^\/api\/goals(?:\/|$)/], watches: [/^\/api\/watches(?:[?/]|$)/], schedules: [/^\/api\/schedules(?:\?|$)/],
  discovery: [/^\/api\/(?:feed|ideas)(?:\?|$)/], library: [/^\/api\/(?:library|spaces)(?:[?/]|$)/, /^\/api\/files\?path=/], computer: [/^\/api\/computer$/],
  services: [/^\/api\/connectors$/], repositories: [/^\/api\/connectors$/], notifications: [/^\/api\/notifications(?:\?|$)/],
};
function covered(key: string): RegExp[] {
  const [kind, id] = key.split(":");
  if (kind === "conversation" && /^\d{1,15}$/.test(id ?? "")) return [new RegExp(`^/api/conversations/${id}$`), /^\/api\/conversations(?:\/main)?$/, /^\/api\/settings\/usage(?:\?|$)/];
  if (kind === "commands" && /^\d{1,15}$/.test(id ?? "")) return [new RegExp(`^/api/conversations/${id}/commands$`)];
  // Decision 0107 (2d-1): a Space's data written (one change for each Space granted its data file): that Space's reads, and the Library's lists and folders
  // (its data file changed); no other Space's.
  if (kind === "library" && /^[A-Za-z0-9-]{1,64}$/.test(id ?? "")) return [/^\/api\/library(?:[?/]|$)/, /^\/api\/spaces(?:\?|$)/, /^\/api\/spaces\/navigation$/,
    new RegExp(`^/api/spaces/${id}(?:/|$)`), /^\/api\/files\?path=/];
  return id === undefined ? covers[kind ?? ""] ?? [] : [];
}
function mark(path: string, seq: number) { old.set(path, { seq: Math.max(old.get(path)?.seq ?? 0, seq), at: Date.now() }); }
/** Decision 0105 (2b-3a): with a full copy and the change log, the page's number (`now`), and how a kept read is read again (`read`). */
export function keepCurrent(now: () => ChangeNumber | undefined, read: (path: string) => Promise<"ok" | "gone" | "away" | "failed">) { current = { now, read }; }
/** A change heard: the kept reads it covers that were read before it are read again in the background. */
export function copyChanged(key: string, seq: number, log: string) {
  if (!full || !current || log !== numbersLog) return;
  const paths = covered(key);
  if (!paths.length) return;
  for (const [path, entry] of entries) if ((entry.n === undefined || entry.n < seq) && paths.some(pattern => pattern.test(path))) mark(path, seq);
  // Being read in by filling (not kept yet, so nothing above marks it): marked once it's kept (2b-3b).
  for (const path of reading) if (!entries.has(path) && paths.some(pattern => pattern.test(path))) lateMarks.set(path, Math.max(lateMarks.get(path) ?? 0, seq));
  rereadSoon();
}
/** The oldest number among the kept reads (reads without one are read again anyway). */
function oldestNumber(): ChangeNumber | undefined {
  if (numbersLog === undefined) return undefined;
  let oldest = Infinity;
  for (const entry of entries.values()) if (entry.n !== undefined) oldest = Math.min(oldest, entry.n);
  return Number.isFinite(oldest) ? { log: numbersLog, seq: oldest } : undefined;
}
type CatchUp = { log: string; seq: number; changed?: [string, number][]; reload?: true };
/** The Host answers (each stream's `ready`): the copy asks what changed since its oldest kept read, apart from the page's own number, which it doesn't move.
 * What changed is read again; the reads it shows unchanged take its number, so the next catch-up asks from there; reads without a number are read again once.
 * A copy the log can't vouch for (another log, too old) is read again whole, oldest first. */
export async function copyCatchUp(feed: ChangeNumber, changes: (since: ChangeNumber) => Promise<CatchUp | undefined>) {
  heardReady = true;
  if (merging) await merging;
  if (!full || !current || offline) return;
  if (numbersLog === undefined) numbersLog = feed.log;
  const since = oldestNumber();
  const answer = since ? await changes(since).catch(() => undefined) : undefined;
  if (!full || offline) return;
  if (answer && answer.log !== numbersLog) switchLog(answer.log);
  // Numbers ahead of the log (a Host folder put back from before them) say nothing: every read is read again, and numbered anew.
  else if (answer && since && since.seq > answer.seq) dropNumbers();
  const byDifference = !!answer?.changed && since?.log === answer.log && since.seq <= answer.seq;
  // The page's own answers kept with Space pages (2d-1) aren't read from the Host: only the page asks for them again.
  for (const [path, entry] of entries) if (!answers.test(path) && (entry.n === undefined || answer && !byDifference)) mark(path, answer?.seq ?? 0);
  if (byDifference) {
    for (const [key, seq] of answer!.changed!) copyChanged(key, seq, answer!.log);
    let moved = false;
    for (const [path, entry] of entries) if (entry.n !== undefined && entry.n < answer!.seq && !old.has(path)) { entry.n = answer!.seq; moved = true; }
    if (moved) schedule();
  }
  // What wasn't read here yet is read in once what changed has been (2b-3b).
  fillReady = true;
  rereadSoon();
  // Space pages that waited for the Host (2d-1).
  if (pagesWanted.size) schedulePages();
}
/** The Host answers again (or the copy stopped showing in its place): old reads are read again, and what wasn't read yet is read in. */
export function resumeCopyRereads() { if (old.size || fillReady) rereadSoon(); if (pagesWanted.size) schedulePages(); }
/** Decision 0105 (2b-3b): what a full copy reads in that wasn't read here (`list`, in order), and whether this device fills now (`may`). */
export function fillCopy(list: () => string[], may: () => Promise<boolean>) { filling = { list, may }; }
/** Decision 0107 (2b-4): the Host answered without a read (a stream up, a change heard): the copy's reach time moves on, written at least each hour. */
export function copyReached() {
  if (offline || gate !== true) return;
  reachedAt = Date.now();
  if (offer.offered && localStorage.getItem(marker) === "1" && reachedAt - (knownReached ?? 0) > 3_600_000) schedule();
}
const keeps = (path: string) => !neverKept.some(pattern => pattern.test(path))
  && (allowed.some(pattern => pattern.test(path)) || full && fullOnly.some(pattern => pattern.test(path)));
/** What wasn't read here yet, in order: the page's list (every chat, then the pages), then what kept lists name. */
function toFill() {
  const paths: string[] = [];
  for (const path of [...filling?.list() ?? [], ...fillItems]) if (!entries.has(path) && !fillTried.has(path) && keeps(path) && !temporaryChats.has(path)) paths.push(path);
  return paths;
}
/** Asked again in a while, when this device doesn't fill now. */
function fillLater() {
  if (fillTimer !== undefined) return;
  fillTimer = setTimeout(() => { fillTimer = undefined; if (fillReady) rereadSoon(0); }, limits().again);
}
/** Reads in the next two not read here yet: false when there's nothing to read in now (nothing left, over 80% of the cap, hidden, or this device doesn't fill
 * now). After each 4 MB read in, the copy is written before more is read, so what's written is let go; a write that fails stops filling for a while. */
async function fillNext() {
  if (!filling || !full || !fillReady || !possible() || document.visibilityState !== "visible") return false;
  const stored = [...entries.values()].reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
  if (stored + fillBytes >= limits().bytes * 0.8) return false;
  const next = toFill().slice(0, 2);
  if (!next.length) return false;
  // What's read in but not written (a write failed): written first, and nothing more is read in until it is.
  if (fillBytes >= limits().step) { await persist(); if (fillBytes >= limits().step) { fillLater(); return false; } }
  if (!await filling.may().catch(() => false)) { fillLater(); return false; }
  // A change heard meanwhile is read first; the page may have gone offline or stopped keeping a full copy.
  if (old.size) return true;
  if (!current || offline || preview || gate !== true || !full) return false;
  for (const path of next) reading.add(path);
  let results: Awaited<ReturnType<NonNullable<typeof current>["read"]>>[];
  try { results = await Promise.all(next.map(path => current!.read(path))); }
  finally { for (const path of next) reading.delete(path); }
  for (const [index, path] of next.entries()) {
    const late = lateMarks.get(path);
    lateMarks.delete(path);
    // The Host can't be reached: read in once it answers again.
    if (results[index] === "away") continue;
    fillTried.add(path);
    if (results[index] === "gone") forget(path);
    const kept = results[index] === "ok" ? entries.get(path) : undefined;
    if (!kept) continue;
    if (kept.body !== undefined) fillBytes += JSON.stringify(kept.body).length;
    // Changed while it was read in: read again, as any kept read a change makes old.
    if (late !== undefined && (kept.n === undefined || kept.n < late)) mark(path, late);
  }
  if (results.includes("away")) return false;
  // Written (which lets go of what's read in, and counts from zero again); a write that fails leaves the count, so filling stops for a while.
  if (fillBytes >= limits().step) { await persist(); if (fillBytes >= limits().step) { fillLater(); return false; } }
  return true;
}
let rereadTimer: ReturnType<typeof setTimeout> | undefined, rereading = false, rereadAgain = false;
/** Marks settle 2 s: a chat that keeps changing is read again once it has stopped, and a timer already set isn't put off by more marks. One that comes due
 * during a pass runs again once the pass ends. */
function rereadSoon(wait = 2_000) {
  if (rereadTimer !== undefined) return;
  rereadTimer = setTimeout(() => { rereadTimer = undefined; if (rereading) rereadAgain = true; else void rereadOld(); }, Math.max(0, wait));
}
/** Two at a time, chats first and the oldest numbers first (so a pass cut short still moves the copy on), whether or not they're on screen; only while the
 * Host answers (not offline, nor while the copy shows in its place). */
async function rereadOld() {
  if (rereading) return;
  rereading = true;
  try {
    for (;;) {
      if (!current || offline || preview || gate !== true) return;
      for (const path of [...old.keys()]) if (!entries.has(path)) old.delete(path);
      const now = Date.now(), settled = [...old].filter(([, marked]) => now - marked.at >= 2_000).map(([path]) => path);
      if (!settled.length) {
        if (old.size) { rereadSoon(2_000 - (now - Math.min(...[...old.values()].map(marked => marked.at)))); return; }
        // Nothing changed is waiting: what wasn't read here yet is read in (2b-3b).
        if (await fillNext()) continue;
        return;
      }
      const rank = (path: string) => 2 * (entries.get(path)?.n ?? -1) + (chatView.test(path) ? 0 : 1);
      const next = settled.sort((a, b) => rank(a) - rank(b)).slice(0, 2), marks = next.map(path => old.get(path));
      for (const path of next) reading.add(path);
      const results = await Promise.all(next.map(path => current!.read(path))).finally(() => { for (const path of next) reading.delete(path); });
      for (const [index, path] of next.entries()) {
        // The Host can't be reached: it stays old, read once it answers again.
        if (results[index] === "away") continue;
        // Gone from the Host, or not given to this device here: it leaves the copy.
        if (results[index] === "gone") forget(path);
        // Failed (the Host's own error): it loses its number, so it's read again at each catch-up and doesn't hold the copy's number back.
        const entry = entries.get(path);
        if (results[index] === "failed" && entry?.n !== undefined) { delete entry.n; schedule(); }
        // Done until the next change, unless one came while it was read.
        if (old.get(path) === marks[index]) old.delete(path);
      }
      if (results.includes("away")) return;
    }
  } finally {
    rereading = false;
    if (rereadAgain) { rereadAgain = false; rereadSoon(0); }
  }
}

/** The Host's gate, from its settings. Off, nothing is kept, and a copy kept before is deleted (files `held` in message boxes stay). */
export function setCopyEnabled(on: boolean, held: string[] = []) {
  if (gate === on) return;
  gate = on && possible();
  // What was read before the gate was known is saved now; a copy only read back (0105's opening) isn't saved again as if new.
  if (gate) { if (recorded) schedule(); return; }
  entries.clear();
  changed.clear();
  seen.clear();
  forgetNumbers();
  merged = false;
  if (localStorage.getItem(marker)) void wipeCopy({ off: true, held });
}

/** Decision 0107 (0105, step 2, 2b-2b): whether this browser keeps a full copy, as it was asked once (null: not answered yet, so 0081's copy). The apps keep one
 * without asking. Signing out (and a revoked or reset device) forgets it with the copy. */
const fullAnswer = "ox.fullCopy";
export const fullCopyAnswer = () => { const answer = localStorage.getItem(fullAnswer); return answer === "yes" || answer === "no" ? answer : null; };
export function offerFullCopy(offered: boolean, inApp: boolean, settings: unknown) {
  offer = { offered, inApp };
  workspace = workspaceOf(settings);
  setFullCopy(offered && (inApp || fullCopyAnswer() === "yes"));
}
/** The browser's answer, from the question or Data controls: applied from the next write. */
export function answerFullCopy(answer: "yes" | "no") {
  localStorage.setItem(fullAnswer, answer);
  setFullCopy(offer.offered && (offer.inApp || answer === "yes"));
}
// Answered (or forgotten) in another tab: this one follows, so the two don't write different copies in turn.
window.addEventListener("storage", (event: StorageEvent) => {
  if (event.key === fullAnswer || event.key === null) setFullCopy(offer.offered && (offer.inApp || fullCopyAnswer() === "yes"));
});
/** Decision 0107 (0105, step 2, 2b-2a): in the apps, with the Host's OPENOX_FULL_COPY, the copy keeps everything a person can open. Turned on in a page
 * that didn't open from the copy, what's stored is read in first, so it's added to; turned off, the next write keeps only 0081's reads and limits. */
function setFullCopy(on: boolean) {
  if (full === on) return;
  full = on;
  if (!on) old.clear();
  if (on && !merged && !offline && possible() && localStorage.getItem(marker) === "1") merging = mergeStored().finally(() => { merging = undefined; });
  if (gate && (recorded || merged)) schedule();
  // Turned on once the Host has answered with the change log (a browser that says yes): what wasn't read here yet is read in (2b-3b).
  if (on && heardReady && !offline) { fillReady = true; rereadSoon(); }
}
/** What's stored, read in behind what this page has read since it started (which is newer): kept places, not answers (each is read when asked for). */
async function mergeStored() {
  try {
    // The Host has answered this page, so the copy is read in whatever its age (2b-4).
    const stored = await readStored(false);
    if (!full || merged) return;
    // Only this workspace's copy is read in: one of another (reset while this device was closed, another profile or Host) is replaced by the first write,
    // as before. This page's settings were read just before.
    const here = entries.get("/api/settings")?.body, there = stored?.bodies.get("/api/settings");
    if (stored && (here === undefined || there === undefined || workspaceOf(here) !== workspaceOf(there))) { merged = true; return; }
    const older = new Map<string, Entry>();
    if (stored?.index) for (const [path, meta] of stored.index.entries) {
      seen.add(version(meta));
      const entry = entries.get(path);
      // The answers read with the index (a start's, the chats list, the chat it opens on) come with it: pruning needs the Main chat's.
      const body = stored.bodies.get(path);
      if (!entry) older.set(path, { at: meta.at, id: meta.id, bytes: meta.bytes, ...body === undefined ? {} : { body }, ...meta.full ? { full: true as const } : {}, ...fillMarks(meta), ...numberOf(meta, stored.index.log) });
      // Read again here: its answer is newer, in the same place in storage.
      else if (!entry.id) { entry.id = meta.id; entry.bytes = meta.bytes; }
    } else if (stored?.legacy) for (const [path, entry] of stored.legacy.entries) if (!entries.has(path)) { older.set(path, { at: entry.at, body: entry.body }); changed.add(path); }
    const newer = [...entries];
    entries.clear();
    for (const [path, entry] of [...older, ...newer]) entries.set(path, entry);
    if (stored?.index && !avatar) avatar = stored.index.avatar;
    if (stored?.index?.reached !== undefined) knownReached = Math.max(knownReached ?? 0, stored.index.reached);
    merged = true;
    // Chats deleted on another device: the chats list read here (or the stored one, until this page reads it) leaves out what's no longer there.
    const list = entries.get("/api/conversations")?.body;
    if (list !== undefined) pruneChats(list);
  } catch {}
}

type Stored = { index?: Index; legacy?: Saved; bodies: Map<string, unknown>; bytes: number; /** 2b-4: gone 30 days without the Host. */ expired?: true };
/** Decision 0107 (0105, step 2, 2b-4): a copy kept with the Host's full copy on (one from before 2b-4: holding what only a full copy keeps) that hasn't reached
 * the Host for 30 days (one from before: since its newest read). */
const expiry = 30 * 24 * 60 * 60 * 1000;
function expired(index: Index) {
  const last = index.reached ?? index.entries.reduce((latest, [, meta]) => Math.max(latest, meta.at), 0);
  return (index.expires === 1 || index.entries.some(([, meta]) => meta.full === 1)) && last > 0 && Date.now() - last > expiry;
}
/** The reads a start needs, and what it opens on: the chats list and the chat its address names, or else the Main chat. Read with the index, so the page
 * shows them at once, as when the whole copy was read (decision 0105, 1b). */
function startReads(bodies: Map<string, unknown>) {
  const named = /^#\/c\/(\d+)(?:$|[/?])/.exec(location.hash)?.[1], main = (bodies.get("/api/conversations/main") as { id?: unknown } | undefined)?.id;
  return ["/api/conversations", named ? `/api/conversations/${named}` : typeof main === "number" ? `/api/conversations/${main}` : ""].filter(Boolean);
}
/** The copy as stored, decrypted in memory only: its index, with the answers to the reads a start needs (the rest are read back when asked for), or
 * 0081's single record from before, whole (moved to the new store by this page's next write). `fresh`: a copy past 30 days without the Host is only said to
 * be so (2b-4); a page the Host has answered reads it in all the same. */
async function readStored(fresh = true): Promise<Stored | undefined> {
  return await withDatabase(async db => {
    const key = await cryptoKey(db, false);
    if (!key) return undefined;
    const box = await call<Box | undefined>(db, "data", "readonly", store => store.get("index"));
    if (box) {
      const index = JSON.parse(await unseal(key, box)) as Index, bodies = new Map<string, unknown>();
      if (index.version !== 3) return undefined;
      // Nothing of a copy gone 30 days without the Host is read (2b-4).
      if (fresh && expired(index)) return { expired: true, bodies, bytes: 0 } satisfies Stored;
      // Several reads in one transaction, then decrypted together.
      const read = async (paths: string[]) => {
        const records = await new Promise<(Sealed | undefined)[]>((resolve, reject) => {
          const transaction = db.transaction("entries"), store = transaction.objectStore("entries");
          const requests = paths.map(path => { const id = index.entries.find(([kept]) => kept === path)?.[1].id; return id ? store.get(id) : undefined; });
          transaction.oncomplete = () => resolve(requests.map(request => request?.result as Sealed | undefined));
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
        await Promise.all(records.map(async (record, at) => { if (record) bodies.set(paths[at]!, JSON.parse(await unseal(key, record))); }));
      };
      await read(["/api/session", "/api/settings", "/api/conversations/main"]);
      await read(startReads(bodies));
      return { index, bodies, bytes: box.bytes ?? box.data.byteLength };
    }
    const old = await call<Box | undefined>(db, "data", "readonly", store => store.get("copy"));
    if (!old) return undefined;
    const legacy = JSON.parse(await unseal(key, old)) as Saved;
    return legacy.version === 1 ? { legacy, bodies: new Map(legacy.entries.map(([path, entry]) => [path, entry.body])), bytes: old.data.byteLength } : undefined;
  });
}
function load(stored: Stored) {
  entries.clear();
  changed.clear();
  merged = true;
  numbersLog = stored.index?.log;
  if (stored.index) {
    for (const [path, meta] of stored.index.entries) {
      const body = stored.bodies.get(path);
      seen.add(version(meta));
      entries.set(path, { at: meta.at, id: meta.id, bytes: meta.bytes, ...body === undefined ? {} : { body }, ...meta.full ? { full: true as const } : {}, ...fillMarks(meta), ...numberOf(meta, stored.index.log) });
    }
    avatar = stored.index.avatar;
    knownReached = stored.index.reached;
    saved = { at: stored.index.savedAt, bytes: stored.bytes };
  } else if (stored.legacy) {
    // Moved over: the next write seals each read on its own, and deletes the single record.
    for (const [path, entry] of stored.legacy.entries) { entries.set(path, { at: entry.at, body: entry.body }); changed.add(path); }
    avatar = stored.legacy.avatar;
    saved = { at: stored.legacy.savedAt, bytes: stored.bytes };
  }
}
/** A kept read's answer: read from storage the first time it's asked for (a copy read back holds its index and the reads a start needs). */
async function bodyOf(path: string) {
  const entry = entries.get(path);
  if (!entry || entry.body !== undefined || !entry.id) return entry?.body;
  const id = entry.id;
  let text: string | undefined;
  try {
    text = await withDatabase(async db => {
      const key = await cryptoKey(db, false), record = await call<Sealed | undefined>(db, "entries", "readonly", store => store.get(id));
      return key && record ? await unseal(key, record) : undefined;
    });
  } catch { return undefined; }
  const now = entries.get(path);
  if (now !== entry) return now?.body;
  // Gone from storage (another tab's write didn't hold it): not kept here any more.
  if (text === undefined) { entries.delete(path); return undefined; }
  const body = JSON.parse(text) as unknown;
  // A full copy holds only what a start needs (and, offline, what's shown): the page holds the rest itself.
  if (!full || held.test(path) || offline) entry.body = body;
  return body;
}

/** An offline start: the copy is read and answers the page's reads. Whether there's a copy to show. */
export async function openCopy() {
  offline = true;
  if (!possible()) return false;
  try {
    const stored = await readStored();
    if (!stored) return false;
    if (stored.expired) { await expire(); return false; }
    load(stored);
    return entries.get("/api/session")?.body !== undefined && entries.get("/api/settings")?.body !== undefined;
  } catch { return false; }
}

/** Decision 0105: opening fast. A page that may reach its Host shows what this copy last held at once (when the Host's settings, as kept, have fast opening),
 * and reads the copy holds come from it until the Host answers; anything else is read from the Host as usual. Whether there's a copy to show. */
let preview = false;
/** Whether the Host's settings said fast opening when last read here: a plain hint, so a device without it never decrypts its copy to find out. */
const fastHint = "ox.fastOpen";
export function setFastOpenHint(on: boolean) { if (on) localStorage.setItem(fastHint, "1"); else localStorage.removeItem(fastHint); }
/** Decision 0105 (1c): the iPhone app is leaving the foreground, and it may be closed in the background before the next write: with fast opening, what
 * the copy doesn't have yet is written now, so the next opening shows what was last seen. The app waits for it. */
export async function keepCopyNow() {
  if (localStorage.getItem(fastHint) !== "1") return false;
  if (dirty) await persist();
  else await writing;
  return true;
}
export async function previewCopy() {
  if (offline || !possible() || localStorage.getItem(marker) !== "1" || localStorage.getItem(fastHint) !== "1") return false;
  try {
    // A copy that takes longer than this to read isn't faster than the Host.
    const stored = await Promise.race([readStored(), new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 1_500))]);
    // Past 30 days without the Host (2b-4): not shown. It goes only if the Host can't be reached (an offline start); one that answers has reached it.
    if (stored?.expired) return false;
    const settings = stored?.bodies.get("/api/settings") as { features?: { fastOpen?: boolean } } | undefined;
    if (!stored || stored.bodies.get("/api/session") === undefined || settings?.features?.fastOpen !== true) return false;
    load(stored);
    preview = true;
    return true;
  } catch { return false; }
}
export const copyPreview = () => preview;
/** The Host answered, or didn't in time: from now on reads go to it (what the copy holds answers only when it can't be reached, as before). */
export function endPreview() { preview = false; }

const deleteDatabase = () => typeof indexedDB === "undefined" ? Promise.resolve()
  : new Promise<void>(resolve => { const request = indexedDB.deleteDatabase(DB); request.onsuccess = request.onerror = request.onblocked = () => resolve(); });
/** What this page holds of the copy goes. `stop`: and nothing more is kept until its settings say the gate is on again (a page signed out or revoked
 * keeps reading the Host's answers, and they're not to be kept); after Clear it goes on keeping what's read from then on. */
function forgetAll(stop: boolean) {
  generation++;
  recorded = false;
  localStorage.removeItem(fastHint);
  lastWipeStopped = stop;
  if (stop) localStorage.removeItem(fullAnswer);
  entries.clear();
  changed.clear();
  seen.clear();
  forgetNumbers(!stop);
  // Filling starts again with the next catch-up (2b-3b); the copy's reach time goes with it (2b-4).
  fillItems.clear();
  fillTried.clear();
  lateMarks.clear();
  fillReady = false;
  fillBytes = 0;
  clearTimeout(fillTimer);
  fillTimer = undefined;
  knownReached = undefined;
  merged = false;
  avatar = undefined;
  saved = null;
  dirty = false;
  clearTimeout(timer);
  timer = undefined;
  // The files asked for or waiting to be kept go too; what's opened from then on is kept again (2c).
  filesAsked.clear();
  filesWanted.clear();
  for (const waiting of [filesTimer, wantedTimer, checkTimer]) clearTimeout(waiting);
  filesTimer = wantedTimer = checkTimer = undefined;
  // And the Space pages waiting to be kept; what's shown from then on is kept again (2d-1).
  pagesWanted.clear();
  pagesRefused.clear();
  pagesDropped.clear();
  slotsOf.clear();
  clearTimeout(pagesTimer);
  pagesTimer = undefined;
  localStorage.removeItem(pagesMark);
  // Off stays off (nothing is held then either).
  if (stop && gate) gate = undefined;
  // Decision 0105 (step 3, 3a): the changes made without the Host go with it.
  for (const run of wipeHooks) run(stop);
}
/** Tells other tabs of a wipe, and whether it stopped the copy (signed out, revoked, reset) or only cleared it. */
const wiped = "ox.offlineCopy.wiped";
/** The ids of kept files that messages waiting to be sent name (in any of this Host's queues), and `also`. */
export function keptNamed(also: string[] = []) {
  const named = new Set<string>(), name = (path: unknown) => { const id = typeof path === "string" ? /^(?:kept|native):([^/]+)\//.exec(path)?.[1] : undefined; if (id) named.add(id); };
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith("ox.queue.")) continue;
    try { for (const item of JSON.parse(localStorage.getItem(key) ?? "[]") as { files?: unknown }[]) if (Array.isArray(item?.files)) item.files.forEach(name); } catch {}
  }
  also.forEach(name);
  return named;
}
/** Clear: the copy goes, with the files kept as they were opened (2c), and files waiting with messages (with the key they need) stay; the marker stays while
 * there are some. The gate off: so do files no waiting message names (the app's too), and once none are left, everything. A stop: everything. */
async function removeCopy(stop: boolean, off = false, held: string[] = []) {
  if (stop) { await deleteDatabase(); return; }
  const named = off ? keptNamed(held) : null;
  let files = 0;
  try {
    files = await withDatabase(async db => {
      await transact(db, ["data", "entries", "parts", "outbox"], (data, records, parts, outbox) => {
        data.delete("copy"); data.delete("index"); data.delete("files"); records.clear(); parts.clear(); outbox.clear();
      });
      if (named) for (const id of (await call<IDBValidKey[]>(db, "files", "readonly", store => store.getAllKeys())).map(String))
        if (!named.has(id)) await call(db, "files", "readwrite", store => store.delete(id));
      return await call<number>(db, "files", "readonly", store => store.count());
    });
  } catch {}
  if (named) for (const file of await native()?.kept?.().catch(() => []) ?? []) if (!named.has(file.id)) void native()?.discard?.(file.id);
  if (files || Object.keys(localStorage).some(key => key.startsWith("ox.queue.bound."))) return;
  localStorage.removeItem(marker);
  if (off) await deleteDatabase();
}
/** Deletes the copy on this device, with the changes made without the Host (decision 0105, 3a). Data controls › Clear: the copy (files waiting with
 * messages stay). `off`, the gate turned off: also kept files no waiting message names, and then everything once those are sent. `stop`, signing out, a
 * revoked device, a reset workspace: everything, with the messages waiting to be sent and what was being written offline. */
export async function wipeCopy({ stop = false, off = false, held = [] as string[] } = {}) {
  // Nothing was ever kept here (the gate is off): storage and the apps are left as they are.
  const kept = gate === true || !!localStorage.getItem(marker);
  forgetAll(stop);
  if (!kept) return;
  if (!off) localStorage.setItem(wiped, JSON.stringify({ at: Date.now(), stop }));
  native()?.offlineCopy?.(false);
  if (!stop) { await removeCopy(false, off, held); return; }
  await removeEverything();
}
/** The copy, the messages waiting to be sent and what was being written offline, and the files of waiting messages (the app's too). */
async function removeEverything() {
  localStorage.removeItem(marker);
  for (const key of Object.keys(localStorage)) if (key.startsWith("ox.queue.") || key === "ox.live-carry") localStorage.removeItem(key);
  // The database goes before anything is waited for, so a page that reloads at once (a reset) has it deleted all the same.
  const deleted = deleteDatabase();
  for (const file of await native()?.kept?.().catch(() => []) ?? []) void native()?.discard?.(file.id);
  await deleted;
}
/** Decision 0107 (0105, step 2, 2b-4): a copy gone 30 days without the Host goes whole, as at a sign-out, before anything is shown; the browser's answer stays,
 * and the page goes on as a device without one (keeping what it reads from then on). */
async function expire() {
  forgetAll(false);
  knownReached = undefined;
  localStorage.setItem(wiped, JSON.stringify({ at: Date.now(), stop: false }));
  native()?.offlineCopy?.(false);
  await removeEverything();
}
// Another tab wiped it (signed out, or cleared it in Data controls): this one lets go of what it holds too.
window.addEventListener("storage", (event: StorageEvent) => {
  if (event.key !== wiped || event.newValue === null) return;
  let stop = false;
  try { stop = (JSON.parse(event.newValue) as { stop?: unknown }).stop === true; } catch {}
  forgetAll(stop);
});

/** For Data controls: the copy's size (with the files it keeps, 2c) and when it was last saved, or null without one. */
export async function copyInfo(): Promise<{ at: number; bytes: number } | null> {
  if (!localStorage.getItem(marker) || !possible()) return saved;
  try {
    return await withDatabase(async db => {
      const box = (name: string) => call<Box | undefined>(db, "data", "readonly", store => store.get(name)), size = (stored: Box) => ({ at: stored.at, bytes: stored.bytes ?? stored.data.byteLength });
      const index = saved ? undefined : await box("index") ?? await box("copy"), reads = saved ?? (index ? size(index) : null);
      // The files' size and time are sealed with their list (2c).
      const sealed = await call<Sealed | undefined>(db, "data", "readonly", store => store.get("files")), key = sealed ? await cryptoKey(db, false) : undefined;
      const list = sealed && key ? JSON.parse(await unseal(key, sealed)) as FileList : undefined;
      if (list?.version !== 1) return reads;
      const bytes = list.files.reduce((sum, [, file]) => sum + file.bytes, sealed!.data.byteLength);
      return { at: Math.max(reads?.at ?? 0, list.at), bytes: (reads?.bytes ?? 0) + bytes };
    });
  } catch { return saved; }
}

/** Decision 0107 (0105, step 2, 2c): the files opened on this device, kept with a full copy. A file shown (an image), played, opened in the viewer or
 * downloaded is read again from the Host (it loads straight from it, not through the page's reads) and kept, encrypted with the copy's key: up to 2 MB at
 * once, larger only where this device fills (2b-3b), none over 100 MB in the apps or 50 MB in a browser. Over the files' own cap the least recently opened
 * go first. Without the Host, a kept file shows from the copy. `may`: whether this device fills now; `own`: this is the Host's own computer, which keeps no
 * files (its page reads the Host where it is); `connected`: the Host answers. */
export function copyFiles(hooks: NonNullable<typeof fileHooks>) { fileHooks = hooks; }
/** Whether the Host offers a full copy (so what's kept shows without it, and what isn't says when it will). */
export const fullCopyOffered = () => offer.offered;
const keepsFiles = () => gate === true && full && possible() && !offline && !!fileHooks && !fileHooks.own();
/** A file shown, played, opened or downloaded from the Host: kept, or marked opened now if it's kept already. */
export function copyFile(path: string) {
  if (!path || !keepsFiles()) return;
  filesAsked.add(path);
  filesTimer ??= setTimeout(() => { filesTimer = undefined; void keepAsked(); }, 300);
}
const fileAddress = (path: string) => `/api/files/content?path=${encodeURIComponent(path)}`;
async function storedFiles(db: IDBDatabase, key: CryptoKey) {
  const box = await call<Sealed | undefined>(db, "data", "readonly", store => store.get("files"));
  const list = box ? JSON.parse(await unseal(key, box)) as FileList : undefined;
  return new Map(list?.version === 1 ? list.files : []);
}
/** A wipe since `at` (this page's, or another tab's it may not have heard of yet). */
const wipedSince = (at: number) => { try { return ((JSON.parse(localStorage.getItem(wiped) ?? "{}") as { at?: number }).at ?? 0) >= at; } catch { return false; } };
/** Changes the kept files' list as stored, in turn with other tabs: `change` edits it (false: nothing to write), `added` are the parts of what it adds, and the
 * parts of files it drops or replaces go; then, over the files' cap, the least recently opened go first (of those opened as long ago, such as pages filling read
 * in, the one kept last, so a page that doesn't fit drops itself rather than another). Nothing is written after a wipe since `since`. */
async function changeFiles(change: (list: Map<string, CopiedFile>) => boolean, { added = new Map<string, Sealed>(), since = Date.now(), run = generation } = {}) {
  const locked = <T>(work: () => Promise<T>) => navigator.locks ? navigator.locks.request("ox.offlineCopy.files", work) as Promise<T> : work();
  // Nothing after a wipe since this was asked for (here or in another tab), and no file added once this page keeps none (it said no, or the gate went off).
  const current = () => run === generation && !wipedSince(since) && (!added.size || keepsFiles());
  const written = await locked(() => withDatabase(async db => {
    const key = await cryptoKey(db, true);
    if (!key || !current()) return false;
    const list = await storedFiles(db, key), before = new Set([...list.values()].flatMap(partsOf));
    if (!change(list)) return false;
    let total = [...list.values()].reduce((sum, file) => sum + storedSize(file), 0);
    for (const [path, file] of [...list].sort((a, b) => a[1].opened - b[1].opened || b[1].kept - a[1].kept)) {
      if (total <= limits().files) break;
      list.delete(path);
      total -= storedSize(file);
    }
    const kept = new Set([...list.values()].flatMap(partsOf));
    const box = list.size ? await seal(key, JSON.stringify({ version: 1, at: Date.now(), files: [...list] } satisfies FileList)) : undefined;
    // Sealing waits: a wipe meanwhile means nothing is written.
    if (!current()) return false;
    await transact(db, ["data", "parts"], (data, parts) => {
      for (const [id, part] of added) if (kept.has(id)) parts.put(part, id);
      for (const id of before) if (!kept.has(id)) parts.delete(id);
      if (box) data.put(box satisfies Sealed, "files"); else data.delete("files");
    });
    return true;
  }));
  // Wiped as this was written (another tab's wipe lands in its own time): what it wrote goes too.
  if (written && (run !== generation || wipedSince(since))) await removeCopy(run !== generation ? lastWipeStopped : wipedStop());
  else if (written) localStorage.setItem(marker, "1");
}
const wipedStop = () => { try { return (JSON.parse(localStorage.getItem(wiped) ?? "{}") as { stop?: unknown }).stop === true; } catch { return false; } };
/** The files asked for: those kept already are marked opened now; the Host is asked about the others (one read), which are kept where this device may. */
async function keepAsked() {
  const asked = [...filesAsked], now = Date.now(), unkept: string[] = [], run = generation;
  filesAsked.clear();
  if (!keepsFiles()) return;
  try {
    await changeFiles(list => {
      let marked = false;
      for (const path of asked) {
        const file = list.get(path);
        if (!file) unkept.push(path);
        else if (now - file.opened >= limits().mark) { file.opened = now; marked = true; }
      }
      return marked;
    }, { run });
  } catch { return; }
  if (unkept.length) await keepNew(unkept, run);
}
/** The Host's word on these files (500 at a time): each one's size and time; one it doesn't have isn't there. Undefined when it didn't answer. */
async function statFiles(paths: string[]) {
  const found = new Map<string, { size: number; modified: number }>();
  try {
    for (let at = 0; at < paths.length; at += 500) {
      const { files } = await api<{ files: ({ path: string; size: number; modified: number } | { path: string; gone: true })[] }>("/api/files/stat",
        { method: "POST", json: { paths: paths.slice(at, at + 500) } });
      for (const file of files) if (!("gone" in file)) found.set(file.path, { size: file.size, modified: file.modified });
    }
  } catch { return undefined; }
  return found;
}
/** Whether this device may read a file of this size into the copy now (`may` is asked once, when it's needed). */
const readable = async (size: number, may: () => Promise<boolean>) => size <= limits().fileMost && (size <= limits().fileOnce || await may());
const askOnce = () => { let answer: Promise<boolean> | undefined; return () => answer ??= fileHooks!.may().catch(() => false); };
/** Files not kept yet, asked about (one read) and read in one at a time where this device may now; a larger one it may not read yet waits until it may. */
async function keepNew(paths: string[], run: number) {
  const found = await statFiles(paths), may = askOnce();
  if (run !== generation) return;
  if (!found) { if (filesWanted.size) wantLater(); return; }
  for (const path of paths) {
    const file = found.get(path);
    filesWanted.delete(path);
    if (!file || file.size > limits().fileMost) continue;
    const allowed = await readable(file.size, may);
    if (run !== generation) return;
    if (!allowed) { filesWanted.add(path); continue; }
    if (!keepsFiles() || !fileHooks!.connected()) break;
    await readFile(path, file, run).catch(() => {});
  }
  if (run === generation && filesWanted.size) wantLater();
}
/** Larger files wait for this device to fill, asked again as filling is (2b-3b). */
function wantLater() {
  const run = generation;
  wantedTimer ??= setTimeout(async () => {
    wantedTimer = undefined;
    if (run !== generation || !filesWanted.size || !keepsFiles()) return;
    if (fileHooks!.connected() && await fileHooks!.may().catch(() => false)) await keepNew([...filesWanted], run); else wantLater();
  }, limits().again);
}
/** Reads a file from the Host into the copy: sealed in parts as it comes, then stored with the list in one write. Its time is the one the Host gave before it
 * was read, so a change meanwhile shows at the next check, and it's read again. */
async function readFile(path: string, found: { size: number; modified: number }, run: number) {
  const since = Date.now(), { fileMost } = limits(), key = await withDatabase(db => cryptoKey(db, true));
  const response = key && run === generation ? await fetch(fileAddress(path), { credentials: "same-origin" }) : undefined;
  if (!key || !response?.ok || !response.body || run !== generation) { await response?.body?.cancel().catch(() => {}); return; }
  const sealed = await sealStream(response.body, key, run, size => size <= fileMost);
  if (!sealed) return;
  const type = response.headers.get("content-type") ?? "", now = Date.now();
  await changeFiles(list => {
    list.set(path, { size: sealed.size, modified: found.modified, type, kept: now, opened: list.get(path)?.opened ?? now, bytes: sealed.bytes, parts: [...sealed.parts.keys()] });
    return true;
  }, { added: sealed.parts, since, run });
}
/** A body sealed in parts as it comes, padded as a whole (its size is kept beside it; the parts' room past it is zeros), so what's stored shows only its order
 * of size; undefined when it's given up: a wipe meanwhile, or `allowed` saying no to its size so far. */
async function sealStream(body: NonNullable<Response["body"]>, key: CryptoKey, run: number, allowed: (size: number) => boolean | Promise<boolean>) {
  const { part } = limits(), parts = new Map<string, Sealed>(), reader = body.getReader();
  const sealPart = async (bytes: Uint8Array<ArrayBuffer>) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    parts.set(crypto.randomUUID(), { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes) });
  };
  let buffer = new Uint8Array(part), filled = 0, size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (run !== generation || !await allowed(size)) { await reader.cancel().catch(() => {}); return undefined; }
    for (let offset = 0; offset < value.byteLength;) {
      const take = Math.min(part - filled, value.byteLength - offset);
      buffer.set(value.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      if (filled === part) { await sealPart(buffer); buffer = new Uint8Array(part); filled = 0; }
    }
  }
  for (let pad = padded(size) - size; pad > 0;) {
    const take = Math.min(part - filled, pad);
    filled += take;
    pad -= take;
    if (filled === part) { await sealPart(buffer); buffer = new Uint8Array(part); filled = 0; }
  }
  if (filled) await sealPart(buffer.slice(0, filled));
  return { parts, size, bytes: [...parts.values()].reduce((sum, sealed) => sum + sealed.data.byteLength, 0) };
}
/** Padmé: a length rounded up so it shows only its order of size (at most 12% more), and never under 64 KB. */
function padded(length: number) {
  if (length <= 65_536) return 65_536;
  const exponent = Math.floor(Math.log2(length)), step = 2 ** (exponent - Math.floor(Math.log2(exponent)) - 1);
  return Math.ceil(length / step) * step;
}
/** Decision 0107 (2c): the kept files kept current. A file can change with nothing numbered (the agent's commands write files too), so the copy asks the Host about
 * the files it keeps, in one read, as its stream comes up (at the start and at each catch-up), after a Library change, and every 10 minutes while the Host
 * answers. One that changed is read again where this device may read it (2 MB or less, or where it fills) and leaves the copy otherwise; one that's gone
 * leaves it. */
export function checkCopiedFiles() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(() => { checkTimer = undefined; void checkFiles(); }, 1_500);
}
async function checkFiles() {
  if (!keepsFiles()) return;
  clearTimeout(nextCheck);
  nextCheck = setTimeout(checkCopiedFiles, limits().check);
  // One asked for while another runs follows it.
  if (checking) { checkAgain = true; return; }
  if (!fileHooks!.connected()) return;
  checking = true;
  const run = generation;
  try {
    const list = await withDatabase(async db => { const key = await cryptoKey(db, false); return key ? await storedFiles(db, key) : new Map<string, CopiedFile>(); });
    // Decision 0107 (2d-1): a kept Space page is asked about by its entry's path: changed, its Space's page is read again; gone, it leaves the copy.
    const paths = [...new Set([...list.keys()].map(key => pageOf(key) ?? key))];
    const found = paths.length ? await statFiles(paths) : undefined;
    if (!found || !keepsFiles() || run !== generation) return;
    const may = askOnce(), again: string[] = [], gone = new Set<string>();
    for (const [path, kept] of list) {
      const entry = pageOf(path), now = found.get(entry ?? path);
      if (!now) { gone.add(path); if (entry !== undefined) dropAnswers(entry); }
      else if (entry !== undefined) { if (kept.page && Math.floor(now.modified) !== Math.floor(kept.modified)) wantPage(kept.page.space, false); }
      else if (now.size !== kept.size || now.modified !== kept.modified) { if (await readable(now.size, may)) again.push(path); else gone.add(path); }
    }
    if (gone.size) await changeFiles(stored => [...gone].filter(path => stored.delete(path)).length > 0, { run });
    for (const path of again) {
      if (run !== generation || !keepsFiles() || !fileHooks!.connected()) break;
      await readFile(path, found.get(path)!, run).catch(() => {});
    }
  } catch {} finally {
    checking = false;
    if (checkAgain) { checkAgain = false; checkCopiedFiles(); }
  }
}
/** Decision 0107 (2c): a kept file, decrypted in memory only, to show or save without the Host (null when it isn't kept); it counts as opened. */
export async function copiedFile(path: string): Promise<Blob | null> {
  if (!possible() || localStorage.getItem(marker) !== "1") return null;
  let broken = false;
  try {
    const blob = await withDatabase(async db => {
      const key = await cryptoKey(db, false), file = key ? (await storedFiles(db, key)).get(path) : undefined;
      if (!key || !file) return null;
      const plain = await openParts(db, key, file);
      broken = !plain;
      // Its last part was padded: the list keeps its size.
      return plain && new Blob(plain).slice(0, file.size, file.type);
    });
    if (blob) copyFile(path);
    // A file whose parts are gone or can't be read leaves the list, so it's kept again when next opened with the Host there.
    if (broken) void changeFiles(list => list.delete(path)).catch(() => {});
    return blob;
  } catch { return null; }
}
/** A kept file's parts, decrypted in memory only; null when one is gone or can't be read. */
async function openParts(db: IDBDatabase, key: CryptoKey, file: CopiedFile) {
  const parts = await new Promise<(Sealed | undefined)[]>((resolve, reject) => {
    const transaction = db.transaction("parts"), store = transaction.objectStore("parts"), requests = file.parts.map(id => store.get(id));
    transaction.oncomplete = () => resolve(requests.map(request => request.result as Sealed | undefined));
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  if (parts.some(sealed => !sealed)) return null;
  return await Promise.all(parts.map(sealed => crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed!.iv }, key, sealed!.data))).catch(() => null);
}

/** Decision 0107 (0105, step 2, 2d-1): Space pages kept with a full copy (the Host's OPENOX_KEPT_PAGES), where files are kept. A Space's page is kept as the
 * Host frames it for a device to keep (no opening: nothing kept can act as the page), with the policy it runs under, its bridge's version and its Space's
 * mark, as a file is (sealed in parts, padded, in the files' cap, the least recently opened going first, up to 2 MB where this device doesn't fill); and the
 * slots its page reads without asking, as reads. It's read in when it's shown here with the Host or by filling, and again when its Space's page changes (its
 * time) or the Host's bridge does (shown, or where this device fills): a Library change reads its Space again, and a Space's data written or its page's
 * permissions changed (`library:<id>`; data written names each Space granted its file) only that Space's. */
const pageKey = (path: string) => `page:${path}`;
const pageOf = (key: string) => key.startsWith("page:") ? key.slice(5) : undefined;
const keepsPages = () => pagesOffered === true && keepsFiles();
type SpaceRead = { entryPath?: unknown; missing?: unknown; modified?: unknown; readable?: unknown; iconPath?: unknown; iconRevision?: unknown; portableVersion?: unknown; fileId?: unknown };
export type KeptPage = { body: string; policy: string; bridge: string; space: string; at: number; linked?: string };
/** The Host's settings say whether it keeps Space pages; off, what was kept of them goes (the full copy stays); on, those kept with another version of its
 * bridge are made again where this device fills. */
export function keepSpacePages(on: boolean) {
  if (pagesOffered === on) return;
  pagesOffered = on;
  if (on) { staleBridges(); return; }
  pagesWanted.clear();
  pagesRefused.clear();
  pagesDropped.clear();
  slotsOf.clear();
  for (const path of [...entries.keys()]) if (pageData(path)) forget(path);
  if (localStorage.getItem(pagesMark) !== "1" || !possible()) return;
  void changeFiles(list => { const keys = [...list.keys()].filter(key => pageOf(key) !== undefined); for (const key of keys) list.delete(key); return keys.length > 0; })
    .then(() => localStorage.removeItem(pagesMark), () => {});
}
export const keptPagesOffered = () => pagesOffered === true;
/** The Spaces the page knows (its sidebar and tabs), so that a page shown in a chat is known as its Space's. */
export function knownSpaces(list: typeof spacesKnown) { spacesKnown = list; }
/** A Space's page shown here with the Host (in its Space, a chat or the viewer): kept, or kept current, with the slots it reads. */
export function pageShown(path: string) {
  if (!keepsPages()) return;
  const id = spaceOf(path);
  if (id) wantPage(id, true);
}
function spaceOf(path: string) {
  const known = spacesKnown().filter(space => space.entryPath === path);
  if (known.length) return known.length === 1 ? known[0]!.id : undefined;
  const kept = [...entries].filter(([read, entry]) => spaceRead.test(read) && (entry.body as SpaceRead | undefined)?.entryPath === path);
  return kept.length === 1 ? spaceRead.exec(kept[0]![0])![1] : undefined;
}
/** A Space read (its page's own, or the copy's): the slots its page reads without asking (one it no longer reads so leaves the copy at once), and its page
 * is wanted, unless the copy is reading it in now. */
function noteSpace(id: string, body: unknown, background: boolean) {
  const readable = (body as SpaceRead | null)?.readable;
  if (!keepsPages() || !Array.isArray(readable)) return;
  keepSlots(id, readable);
  if (!pagesSyncing.has(id)) wantPage(id, !background);
}
function keepSlots(id: string, readable: unknown[]) {
  const slots = new Set(readable.filter((slot): slot is string => typeof slot === "string"));
  slotsOf.set(id, slots);
  for (const path of [...entries.keys()]) { const match = slotRead.exec(path); if (match?.[1] === id && !slots.has(match[2]!)) forget(path); }
  return slots;
}
/** A slot's read is kept when its Space's latest read lists it (one kept before is read again until its Space is read here). */
function slotKept(path: string) {
  const match = slotRead.exec(path);
  if (!match) return false;
  const known = slotsOf.get(match[1]!);
  return known ? known.has(match[2]!) : entries.has(path);
}
const bridgeOf = (body: unknown) => { const bridge = (body as { pageBridge?: unknown } | null)?.pageBridge; return typeof bridge === "string" ? bridge : ""; };
/** The version of the Host's page bridge, from its settings: pages kept with another are made again, as filling reads (where this device fills), or when shown. */
function noteBridge(body: unknown) {
  const bridge = bridgeOf(body);
  if (bridge === lastBridge) return;
  lastBridge = bridge;
  staleBridges();
}
function staleBridges() {
  const bridge = lastBridge;
  if (!bridge || !keepsPages()) return;
  void keptList().then(async list => {
    const stale = [...list.values()].flatMap(kept => kept.page && kept.page.bridge !== bridge ? [kept.page.space] : []);
    if (!stale.length || !await fileHooks!.may().catch(() => false) || bridge !== lastBridge) return;
    for (const id of stale) wantPage(id, false);
  });
}
function wantPage(id: string, shown: boolean) {
  if (!keepsPages()) return;
  pagesWanted.set(id, pagesWanted.get(id) === true || shown);
  schedulePages();
}
function schedulePages() { pagesTimer ??= setTimeout(() => { pagesTimer = undefined; void keepPages(); }, 300); }
/** One Space at a time, while the Host answers: its read (unless just read), then its page and slots. What waits for the Host is kept till it answers. */
async function keepPages() {
  if (pagesRunning) return;
  pagesRunning = true;
  const run = generation;
  let waiting = false;
  try {
    for (const [id, shown] of pagesWanted) {
      if (run !== generation || !keepsPages() || !current) { pagesWanted.clear(); break; }
      if (!fileHooks!.connected()) { waiting = true; break; }
      pagesWanted.delete(id);
      pagesSyncing.add(id);
      try {
        const path = `/api/spaces/${id}`, entry = entries.get(path);
        if (!entry || Date.now() - entry.at > 5_000) {
          const result = await current.read(path);
          if (result === "away") { pagesWanted.set(id, shown); waiting = true; break; }
          if (result === "gone") { await dropPages(id); continue; }
          if (result !== "ok") continue;
        }
        const space = await bodyOf(path) as SpaceRead | undefined;
        if (space) await syncPage(id, space, shown, run);
      } catch {} finally { pagesSyncing.delete(id); }
    }
  } finally {
    pagesRunning = false;
    if (!waiting && pagesWanted.size) schedulePages();
  }
}
/** A Space's page read in when it isn't kept, its Space opens another page, its page's time moved or another version of the Host's bridge made it; then its
 * Space's mark, and the slots its page reads now (each one not kept, or every one when shown here), those it doesn't any more going. */
async function syncPage(id: string, space: SpaceRead, shown: boolean, run: number) {
  const entry = typeof space.entryPath === "string" ? space.entryPath : "";
  if (!entry || space.missing === true || !Array.isArray(space.readable)) return;
  const key = pageKey(entry), modified = typeof space.modified === "number" ? space.modified : 0, bridge = bridgeOf(entries.get("/api/settings")?.body);
  const list = await keptList(), moved = [...list].filter(([other, kept]) => other !== key && kept.page?.space === id).map(([other]) => other);
  for (const other of moved) dropAnswers(pageOf(other)!);
  if (moved.length) await changeFiles(stored => moved.filter(other => stored.delete(other)).length > 0, { run });
  const kept = list.get(key);
  const linked = space.portableVersion === 3 && typeof space.fileId === "string" ? space.fileId : undefined;
  if (!kept?.page || kept.page.space !== id || kept.page.linked !== linked || kept.modified !== modified || !!bridge && kept.page.bridge !== bridge)
    await readPage(id, entry, modified, bridge, run, shown, linked);
  else if (shown && Date.now() - kept.opened >= limits().mark) await changeFiles(stored => { const now = stored.get(key); if (now) now.opened = Date.now(); return !!now; }, { run });
  if (run !== generation || !keepsPages()) return;
  const readable = keepSlots(id, space.readable as unknown[]);
  if (!(await keptList()).get(key)?.page) return;
  await keepMark(id, key, space, shown, run);
  for (const slot of readable) {
    if (run !== generation || !current || !fileHooks!.connected()) return;
    const path = `/api/spaces/${id}/data/${slot}/read`;
    if (shown || !entries.has(path)) await current.read(path);
  }
}
/** The Space's page as the Host frames it for a device to keep (`kept=1`), stored once whole with its policy and bridge's version. Larger than a read at once
 * it's kept only where this device fills (asked once it's that large); refused, it leaves the copy and isn't read again until its version moves. One the Host
 * can't frame any more (gone, or no longer a page it shows) leaves the copy. One read in by filling, not shown here, counts as never opened: over the files'
 * cap it goes first, as 2b-3b's chats read in by filling do, so it never pushes out a file opened here. */
async function readPage(id: string, entry: string, modified: number, known: string, run: number, shown: boolean, linked?: string) {
  const key = pageKey(entry), version = `${modified}@${known}${linked ? `:${linked}` : ""}`;
  if (pagesRefused.get(key) === version || !shown && pagesDropped.get(key) === version) return;
  const since = Date.now(), may = askOnce(), { fileOnce, fileMost } = limits(), sealKey = await withDatabase(db => cryptoKey(db, true));
  if (!sealKey || run !== generation) return;
  const suffix = linked ? `&linked=${encodeURIComponent(id)}&epoch=${getContentEpoch()}` : "";
  const response = await fetch(`/api/files/frame?path=${encodeURIComponent(entry)}&v=${encodeURIComponent(String(modified))}&kept=1${suffix}`, { credentials: "same-origin" })
    .catch(() => undefined);
  const policy = response?.headers.get("content-security-policy") ?? "", bridge = response?.headers.get("x-openox-bridge") ?? "";
  const drop = async () => { dropAnswers(entry); await changeFiles(list => list.delete(key), { run }); };
  if (!response?.ok || !response.body || !policy || !/^[a-f0-9]{64}$/.test(bridge) || run !== generation) {
    await response?.body?.cancel().catch(() => {});
    if (response && [404, 415].includes(response.status)) await drop();
    return;
  }
  let refused = false;
  const format = linked && portableFormat(true);
  const sealed = await sealStream(response.body, sealKey, run, async size => {
    if (format && size > format.limit) { pagesRefused.set(key, version); return false; }
    if (size <= fileOnce || size <= fileMost && await may()) return true;
    refused = true;
    return false;
  });
  if (!sealed) { if (refused) { pagesRefused.set(key, version); await drop(); } return; }
  const now = Date.now();
  await changeFiles(list => {
    const mark = list.get(key)?.page?.mark;
    list.set(key, { size: sealed.size, modified, type: "text/html", kept: now, opened: shown ? now : list.get(key)?.opened ?? 0, bytes: sealed.bytes,
      parts: [...sealed.parts.keys()], page: { space: id, policy, bridge, ...linked ? { linked } : {}, ...mark ? { mark } : {} } });
    return true;
  }, { added: sealed.parts, since, run });
  if (shown) pagesDropped.delete(key);
  else if (!(await keptList()).get(key)?.page && run === generation) pagesDropped.set(key, version);
  localStorage.setItem(pagesMark, "1");
}
/** The most a Space's mark kept with its page takes; a larger one isn't kept (its tile shows a globe). */
const markMost = 256 * 1024;
/** The Space's mark kept with its page, read again when its revision moves: its picture, or (none, too large, not a picture) the revision alone, so it isn't
 * read again until it moves. One the Host can't give now is tried again the next time, and one left out for room (`room`) when the page is shown. */
async function keepMark(id: string, key: string, space: SpaceRead, shown: boolean, run: number) {
  const revision = typeof space.iconPath === "string" && typeof space.iconRevision === "string" && /^[a-f0-9]{64}$/.test(space.iconRevision) ? space.iconRevision : "";
  const kept = (await keptList()).get(key)?.page;
  if (!kept || (kept.mark?.revision ?? "") === revision && !(shown && kept.mark?.room)) return;
  const set = (mark: Mark | undefined, added?: Map<string, Sealed>, since?: number) => changeFiles(list => {
    const file = list.get(key), page = file?.page;
    if (!file || !page || page.space !== id) return false;
    // A page filling read in goes first over the cap, so a picture that would push it out is left out: the revision alone (its tile shows a globe).
    const over = !!mark?.bytes && !file.opened && [...list.values()].reduce((sum, other) => sum + storedSize(other), 0) - (page.mark?.bytes ?? 0) + mark.bytes > limits().files;
    const placed = over ? { revision: mark!.revision, type: "", size: 0, bytes: 0, parts: [], room: true as const } : mark;
    if (placed) page.mark = placed; else delete page.mark;
    return true;
  }, { run, ...added ? { added } : {}, ...since ? { since } : {} });
  if (!revision) { await set(undefined); return; }
  const since = Date.now(), sealKey = await withDatabase(db => cryptoKey(db, true));
  if (!sealKey || run !== generation) return;
  const response = await fetch(`/api/spaces/${encodeURIComponent(id)}/icon?v=${revision}`, { credentials: "same-origin" }).catch(() => undefined);
  if (!response || !response.ok && ![400, 403, 404, 409, 415].includes(response.status)) { await response?.body?.cancel().catch(() => {}); return; }
  const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const sealed = response.ok && response.body && /^image\/[a-z0-9.+-]{1,40}$/.test(type) ? await sealStream(response.body, sealKey, run, size => size <= markMost) : undefined;
  if (!sealed) await response.body?.cancel().catch(() => {});
  if (run !== generation) return;
  await set(sealed ? { revision, type, size: sealed.size, bytes: sealed.bytes, parts: [...sealed.parts.keys()] } : { revision, type: "", size: 0, bytes: 0, parts: [] },
    sealed?.parts, since);
}
/** A Space gone from the Host: its page, its slots and the page's own answers leave the copy. */
async function dropPages(id: string) {
  slotsOf.delete(id);
  for (const path of [...entries.keys()]) if (slotRead.exec(path)?.[1] === id) forget(path);
  const gone = [...await keptList()].filter(([, kept]) => kept.page?.space === id).map(([key]) => key);
  for (const key of gone) dropAnswers(pageOf(key)!);
  if (gone.length) await changeFiles(list => gone.filter(key => list.delete(key)).length > 0);
}
/** The page's own answers, kept for a page that leaves the copy, go with it. */
function dropAnswers(entry: string) { for (const path of [...entries.keys()]) if (path.startsWith(`answer:${entry}:`)) forget(path); }
/** The kept files' list (pages with them), decrypted in memory only. */
async function keptList() {
  if (!possible() || localStorage.getItem(marker) !== "1") return new Map<string, CopiedFile>();
  return await withDatabase(async db => { const key = await cryptoKey(db, false); return key ? await storedFiles(db, key) : new Map<string, CopiedFile>(); })
    .catch(() => new Map<string, CopiedFile>());
}
/** When a kept page and its data were last read: the newest of the page, its Space's read and its slots. */
function readAt(kept: CopiedFile, space: string) {
  if (kept.page?.linked) return kept.kept;
  let at = Math.max(kept.kept, entries.get(`/api/spaces/${space}`)?.at ?? 0);
  for (const [path, entry] of entries) if (slotRead.exec(path)?.[1] === space) at = Math.max(at, entry.at);
  return at;
}
/** A Space's page kept here, decrypted in memory only, to run without the Host: its text, the policy and Space kept with it, and when it and its data were last
 * read; null when it isn't kept. It counts as opened. */
export async function keptSpacePage(path: string, maxBytes?: number): Promise<KeptPage | null> {
  if (pagesOffered !== true || !possible() || localStorage.getItem(marker) !== "1") return null;
  try {
    const found = await withDatabase(async db => {
      const key = await cryptoKey(db, false), kept = key ? (await storedFiles(db, key)).get(pageKey(path)) : undefined;
      if (kept && maxBytes !== undefined && kept.size > maxBytes) return null;
      const plain = key && kept?.page ? await openParts(db, key, kept) : null;
      return plain && kept?.page ? { kept, page: kept.page, body: new TextDecoder().decode(await new Blob(plain).slice(0, kept.size).arrayBuffer()) } : null;
    });
    if (!found) return null;
    if (keepsFiles() && Date.now() - found.kept.opened >= limits().mark) {
      void changeFiles(list => { const now = list.get(pageKey(path)); if (now) now.opened = Date.now(); return !!now; }).catch(() => {});
    }
    return { body: found.body, policy: found.page.policy, bridge: found.page.bridge, space: found.page.space, at: readAt(found.kept, found.page.space),
      ...found.page.linked ? { linked: found.page.linked } : {} };
  } catch { return null; }
}
/** For a Space's tile (where its page can't run, and its preview): when its page kept here was last read, and its Space's mark kept with it (decrypted in
 * memory only; null when there's none); null when the page isn't kept. Decision 0107 (2d-2): its Space, and whether it was kept with the bridge the Host last
 * named (its settings as kept, or as last read here: a copy cleared and kept again holds them only once they're read again; an app's viewer runs only such a
 * page, and its policy, if it sandboxes the page without its origin). */
export async function keptPageTile(path: string, artwork?: { id: string; revision: string }): Promise<{ at: number; mark: Blob | null; space: string; current: boolean; policy: string; linked?: string } | null> {
  if (pagesOffered !== true || !possible() || localStorage.getItem(marker) !== "1") return null;
  const run = generation;
  try {
    return await withDatabase(async db => {
      const key = await cryptoKey(db, false), kept = key ? (await storedFiles(db, key)).get(pageKey(path)) : undefined;
      if (!key || !kept?.page) return null;
      if (artwork && (kept.page.space !== artwork.id || kept.page.mark?.revision !== artwork.revision)) return null;
      const mark = kept.page.mark, plain = mark?.parts.length ? await openParts(db, key, { ...kept, parts: mark.parts }) : null;
      if (generation !== run || !pagesOffered) return null;
      const bridge = bridgeOf(entries.get("/api/settings")?.body) || lastBridge || "";
      return { at: readAt(kept, kept.page.space), mark: plain && mark ? new Blob(plain, { type: mark.type }).slice(0, mark.size, mark.type) : null, space: kept.page.space,
        current: !!bridge && kept.page.bridge === bridge, policy: kept.page.policy, ...kept.page.linked ? { linked: kept.page.linked } : {} };
    });
  } catch { return null; }
}
/** A kept Space's own read (its name), for its tile. */
export const keptSpaceRead = async (id: string) => await bodyOf(`/api/spaces/${id}`) as { id?: string; name?: string } | undefined;
const answerPath = (path: string, args: unknown) => {
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  const { purpose: _purpose, ...rest } = args as Record<string, unknown>;
  return `answer:${path}:${JSON.stringify(Object.keys(rest).sort().map(name => [name, rest[name]]))}`;
};
/** What a kept page's call is answered with without the Host: a readable slot's snapshot as last read, or the page's own answer to the same arguments of
 * `ox.space.source.read`; undefined when there's none (the call needs the Host). */
export async function keptAnswer(path: string, space: string, name: string, args: unknown): Promise<{ value: unknown } | undefined> {
  const slot = (args as { slot?: unknown } | null)?.slot;
  const read = name === "ox.space.data.read" ? typeof slot === "string" && /^[a-z][a-z0-9_-]{0,39}$/.test(slot) ? `/api/spaces/${space}/data/${slot}/read` : undefined
    : name === "ox.space.source.read" ? answerPath(path, args) : undefined;
  const body = read ? await bodyOf(read) : undefined;
  return body === undefined ? undefined : { value: structuredClone(body) };
}
/** Decision 0107 (2d-2): what an app's viewer answers a kept page's calls with, as the frame's answers are made above: the slots its page reads, as last read,
 * and the page's own answers to `ox.space.source.read`, with their arguments (as they were asked, without the purpose). */
export type KeptPageData = { reads: { slot: string; value: unknown }[]; sources: { arguments: Record<string, unknown>; value: unknown }[] };
export async function keptPageData(path: string, space: string): Promise<KeptPageData> {
  const data: KeptPageData = { reads: [], sources: [] }, prefix = `answer:${path}:`;
  for (const read of [...entries.keys()]) {
    const slot = slotRead.exec(read);
    if (slot?.[1] === space) {
      const value = await bodyOf(read);
      if (value !== undefined) data.reads.push({ slot: slot[2]!, value: structuredClone(value) });
    } else if (read.startsWith(prefix)) {
      let pairs: unknown;
      try { pairs = JSON.parse(read.slice(prefix.length)); } catch { continue; }
      const value = await bodyOf(read);
      if (value !== undefined && Array.isArray(pairs)) data.sources.push({ arguments: Object.fromEntries(pairs as [string, unknown][]), value: structuredClone(value) });
    }
  }
  return data;
}
/** The page's own answer to `ox.space.source.read`, given by the Host: kept with its arguments and time, for the page without the Host (its 20 latest). */
export function keepAnswer(path: string, args: unknown, value: unknown) {
  const key = keepsPages() ? answerPath(path, args) : undefined;
  if (!key) return;
  const previous = entries.get(key);
  entries.delete(key);
  entries.set(key, { at: Date.now(), body: value, full: true, ...previous?.id ? { id: previous.id, bytes: previous.bytes } : {} });
  changed.add(key);
  recorded = true;
  schedule();
  const prefix = `answer:${path}:`, mine = [...entries.keys()].filter(other => other.startsWith(prefix));
  for (const other of mine.slice(0, Math.max(0, mine.length - 20))) forget(other);
}
/** Decision 0107 (2d-3): a Space's slot as the Host answered a change its kept page made here: kept (unless what's kept is newer), and stored before that
 * change and what it showed go, so neither a read nor a reload in between shows older data. Whether it's stored (true when there's nothing to store: the
 * copy doesn't keep the slot, or keeps a newer read of it). It counts as old at the next change it's covered by, as a read with no number does.
 * `replayed`: the slot as the Host had it when it asked about the change, kept as the person keeps their Mac's (perhaps while it's away), which doesn't
 * count as reaching the Host (the copy's 30 days without it go on). */
export async function keepSlotRead(space: string, slot: string, snapshot: unknown, replayed = false) {
  const path = `/api/spaces/${space}/data/${slot}/read`, next = snapshot as { fileId?: unknown; revision?: unknown };
  const kept = entries.has(path) ? await bodyOf(path) as { fileId?: unknown; revision?: unknown } | undefined : undefined;
  if (kept && kept.fileId === next.fileId && Number(kept.revision) > Number(next.revision)) return true;
  record(path, snapshot, undefined, false, replayed);
  if (!changed.has(path)) return true;
  dirty = true;
  await persist();
  return !changed.has(path);
}

/** Decision 0081 point 4: photos and files added to a waiting message (in a browser; the apps keep theirs), encrypted with the copy's key until sent. */
export const queuedFilesLimit = 25 * 1024 * 1024;
type KeptFile = Sealed & { size: number; at: number } & ({ metadata: Sealed } | { name: string; type: string });
/** Keeps a file for a waiting message; its id, which starts with when it was kept. */
export async function keepFile(file: File, protectName = false) {
  if (!gate || !possible()) throw new Error("This browser can't keep files for later.");
  const id = `${Date.now()}-${crypto.randomUUID()}`, iv = crypto.getRandomValues(new Uint8Array(12)), bytes = await file.arrayBuffer();
  await withDatabase(async db => {
    const key = await cryptoKey(db, true);
    if (!key) throw new Error("No key");
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    const details = { name: file.name, type: file.type };
    const fields = protectName ? { metadata: await seal(key, JSON.stringify(details)) } : details;
    await call(db, "files", "readwrite", store => store.put({ iv, data, ...fields, size: file.size, at: Date.now() } satisfies KeptFile, id));
  });
  localStorage.setItem(marker, "1");
  return id;
}
/** A kept file, to send; null if it's gone (cleared from this device). */
export async function keptFile(id: string) {
  if (!possible()) return null;
  try {
    return await withDatabase(async db => {
      const key = await cryptoKey(db, false), kept = await call<KeptFile | undefined>(db, "files", "readonly", store => store.get(id));
      if (!key || !kept) return null;
      const details = "metadata" in kept ? JSON.parse(await unseal(key, kept.metadata)) : kept;
      if (typeof details?.name !== "string" || typeof details.type !== "string") return null;
      return new File([await crypto.subtle.decrypt({ name: "AES-GCM", iv: kept.iv }, key, kept.data)], details.name, { type: details.type });
    });
  } catch { return null; }
}
export async function dropFile(id: string) { try { await withDatabase(db => call(db, "files", "readwrite", store => store.delete(id))); } catch {} }
/** Whether a kept file is still on this device. */
export async function hasKeptFile(id: string) {
  if (!possible()) return false;
  try { return await withDatabase(db => call<number>(db, "files", "readonly", store => store.count(id))) > 0; } catch { return false; }
}
/** The kept files, with when each was kept (read from their ids, so nothing is decrypted). */
export async function keptFiles() {
  if (!localStorage.getItem(marker) || !possible()) return [];
  try {
    return (await withDatabase(db => call<IDBValidKey[]>(db, "files", "readonly", store => store.getAllKeys())))
      .map(key => ({ id: String(key), at: Number(/^(\d+)-/.exec(String(key))?.[1] ?? 0) }));
  } catch { return []; }
}
/** What the kept files take in all. */
export async function keptFilesSize() {
  if (!localStorage.getItem(marker) || !possible()) return 0;
  try { return await withDatabase(async db => (await call<KeptFile[]>(db, "files", "readonly", store => store.getAll())).reduce((sum, file) => sum + file.size, 0)); }
  catch { return 0; }
}

/** The agent's picture, kept small with the copy (0081 point 1), so an offline start shows it. */
export async function keepAvatar(url: string) {
  if (!gate || offline || url.startsWith("data:")) return;
  try {
    const response = await fetch(url, { credentials: "same-origin" });
    const blob = response.ok ? await response.blob() : null;
    if (!blob || blob.size > limits().avatar || !blob.type.startsWith("image/")) return;
    const read = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
    if (read !== avatar) { avatar = read; schedule(); }
  } catch {}
}
/** In an offline start, the kept picture. */
export const copiedAvatar = () => offline || preview || offlineShell() && document.documentElement.hasAttribute("data-host-away") ? avatar : undefined;
/** An offline start: the page shows the copy. */
export const offlineStart = () => offline;
/** The page is the Host's one-file page, which opens without the Host. */
export const offlineShell = () => !!document.querySelector('meta[name="openox-offline"]');
/** When the copy shown was saved. */
export const copyTime = () => saved?.at ?? null;

/** Decision 0105 (step 3, 3a): the changes made without the Host (offline-edits.ts), sealed with the copy's key as one record in their own store, so
 * nothing about them is stored in the clear, not even how many there are. They go with the copy, each time it goes (`onCopyWiped`). */
const editsRecord = "edits";
export function onCopyWiped(run: (stop: boolean) => void) { wipeHooks.add(run); }
/** The copy's workspace (see `workspaceOf`), from the settings the page has. */
export const copyWorkspace = () => workspace;
export const waitingStore = () => workspace ? `ox.queue.bound.${workspace}` : undefined;
export async function readWaiting(store: string): Promise<unknown> {
  const raw = localStorage.getItem(store);
  if (!raw) return [];
  const [box] = JSON.parse(raw);
  const key = await withDatabase(db => cryptoKey(db, false));
  if (!key || store !== waitingStore()) throw new Error("The waiting messages cannot be opened on this device.");
  const bytes = Uint8Array.from(atob(box.data), char => char.charCodeAt(0));
  const entry = JSON.parse(await unseal(key, { iv: new Uint8Array(box.iv), data: bytes.buffer }));
  if (entry.store !== store || !Array.isArray(entry.items)) throw new Error("The waiting messages belong to a different workspace.");
  return entry.items;
}
export async function writeWaiting(store: string, items: { files: string[] }[]) {
  if (store !== waitingStore()) throw new Error("Workspace changed");
  if (!items.length) { localStorage.removeItem(store); return; }
  if (!copyOn()) throw new Error("This device cannot keep messages.");
  const run = generation, since = Date.now(), key = await withDatabase(db => cryptoKey(db, true));
  if (!key) throw new Error("This device cannot protect messages.");
  const box = await seal(key, JSON.stringify({ store, items }));
  if (run !== generation || wipedSince(since) || store !== waitingStore()) throw new Error("Workspace changed");
  const files = items.flatMap(item => item.files.flatMap(path => /^(?:native|kept):[^/]+\//.exec(path)?.[0] ?? []));
  const data = btoa(Array.from(new Uint8Array(box.data), byte => String.fromCharCode(byte)).join(""));
  localStorage.setItem(marker, "1");
  localStorage.setItem(store, JSON.stringify([{ iv: Array.from(box.iv), data, files }]));
}
/** The copy holds this read now: a change made without the Host is checked against it as it's kept (after Clear, nothing is, until it's read again). */
export const copyHolds = (path: string) => entries.has(path);
export function savedChatTime(path: string) {
  const entry = entries.get(path);
  if (!chatView.test(path) || !full || !copyOn() || !saved || !entry?.id || changed.has(path) || old.has(path)) return null;
  const age = Date.now() - entry.at;
  return age >= 0 && age < expiry ? entry.at : null;
}
export async function readEdits(): Promise<unknown> {
  if (!possible() || !localStorage.getItem(marker)) return undefined;
  return await withDatabase(async db => {
    const key = await cryptoKey(db, false), sealed = key ? await call<Sealed | undefined>(db, "outbox", "readonly", store => store.get(editsRecord)) : undefined;
    return key && sealed ? JSON.parse(await unseal(key, sealed)) as unknown : undefined;
  });
}
/** Writes them (null: deletes them). Written as the copy was wiped, they go too. */
export async function writeEdits(value: unknown) {
  if (value === null) {
    if (possible() && localStorage.getItem(marker)) await withDatabase(db => call(db, "outbox", "readwrite", store => store.delete(editsRecord)));
    return;
  }
  // Kept only with the copy's gate on (not after signing out, nor before the Host's settings say so).
  if (!possible() || gate !== true) throw new Error("This device can't keep changes.");
  const run = generation;
  await withDatabase(async db => {
    const key = await cryptoKey(db, true);
    if (!key) throw new Error("No key");
    const sealed = await seal(key, JSON.stringify(value));
    if (run === generation) await call(db, "outbox", "readwrite", store => store.put(sealed, editsRecord));
  });
  if (run !== generation) {
    if (lastWipeStopped) await deleteDatabase(); else await withDatabase(db => call(db, "outbox", "readwrite", store => store.delete(editsRecord))).catch(() => {});
    throw new Error("Wiped");
  }
  localStorage.setItem(marker, "1");
}

useCopy({ record, forget, replay: path => bodyOf(path), offline: () => offline, previewing: () => preview, kept: path => gate === true && entries.has(path),
  full: () => gate === true && full, number: () => current?.now() });

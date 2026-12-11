/** Decision 0081: what this device has read from its Host, kept encrypted to open while the Host can't be reached.
 * - Only the reads below (0081 point 1), each with the time it was read: the 20 chats opened last, each with its newest 200 messages, 40 other reads,
 *   and 200 MB at most.
 * - AES-GCM, with a key the page can use but not read out (non-extractable), kept with the copy in this origin's IndexedDB. In the apps that's the
 *   Host's own storage, which goes when the Host is removed; on Apple devices WebKit protects stored keys with the Keychain. Plain only in memory.
 * - An offline start (the Host's one-file page, opened by the app or the service worker) reads from it; every change then waits for the Host. */
import { useCopy } from "./client";

/** A kept read: when it was read, and its answer once read back or recorded (`id`, `bytes`: where and how big it's stored). */
type Entry = { at: number; body?: unknown; id?: string; bytes?: number };
/** Decision 0081's copy as one record, before 0105's step 2: read once, then moved to the store below. */
type Saved = { version: 1; savedAt: number; entries: [string, { at: number; body: unknown }][]; avatar?: string };
/** Decision 0105, step 2 (2b-1): each kept read is sealed on its own, under a random ID, so a write seals only what changed; this index, sealed too, says
 * which is where, how big and when it was read. Nothing about a read, not even its path, is stored in the clear. A copy read back holds its index and what
 * the page has asked for in memory; the rest is read from storage when asked for. */
type Index = { version: 3; savedAt: number; entries: [string, { id: string; at: number; bytes: number }][]; avatar?: string };
type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
type Box = Sealed & { at: number; bytes?: number };

/** The answers the copy may keep: these GET paths (with their query), nothing else. Never credentials, devices, logs, memory, a Space's page or a file. */
const allowed = [/^\/api\/session$/, /^\/api\/settings$/, /^\/api\/identity$/, /^\/api\/conversations$/, /^\/api\/conversations\/main$/,
  /^\/api\/conversations\/\d+$/, /^\/api\/(?:feed|ideas)(?:\?[^#]*)?$/, /^\/api\/goals$/, /^\/api\/goals\/[A-Za-z0-9_-]+$/, /^\/api\/spaces(?:\?[^#]*)?$/,
  /^\/api\/spaces\/navigation$/, /^\/api\/library(?:\?[^#]*)?$/, /^\/api\/connectors$/, /^\/api\/computer$/, /^\/api\/computer\/readiness$/,
  /^\/api\/schedules(?:\?summary=1)?$/, /^\/api\/todos\?summary=1$/];
const chatView = /^\/api\/conversations\/\d+$/;
const base = { chats: 20, messages: 200, others: 40, bytes: 200 * 1024 * 1024, avatar: 512 * 1024, every: 30_000 };
/** The limits; a test may lower them for one tab (OC-04), never raise them. */
function limits() {
  let lowered: Partial<typeof base> = {};
  try { lowered = JSON.parse(sessionStorage.getItem("ox.offlineCopy.limits") ?? "{}") as Partial<typeof base>; } catch {}
  return Object.fromEntries(Object.entries(base).map(([key, value]) => {
    const asked = lowered[key as keyof typeof base];
    return [key, typeof asked === "number" && Number.isSafeInteger(asked) && asked >= 0 ? Math.min(asked, value) : value];
  })) as typeof base;
}

const entries = new Map<string, Entry>();
/** Reads recorded since the last write: the only ones the next write seals. */
const changed = new Set<string>();
let avatar: string | undefined;
/** The Host's gate: unknown until its settings are read (reads are held in memory till then), then on or off. */
let gate: boolean | undefined;
/** `recorded`: something was read from the Host since this page started (a copy only read back is not). */
let offline = false, dirty = false, recorded = false, timer: ReturnType<typeof setTimeout> | undefined, lastSave = 0;
/** Counts wipes: a save that began before one is undone, not kept. */
let generation = 0, lastWipeStopped = false;
let saved: { at: number; bytes: number } | null = null;
/** That a copy may exist, so a page with the gate off looks for one to delete, and nothing else opens the database. */
const marker = "ox.offlineCopy";
const DB = "ox-offline";

type Native = { offlineCopy?(exists: boolean): void; kept?(): Promise<{ id: string; size: number }[]>; discard?(id: string): Promise<unknown> };
const native = () => (window as unknown as { openoxNative?: Native }).openoxNative;

function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(DB, 3);
    request.onupgradeneeded = () => { for (const store of ["keys", "data", "files", "entries"]) if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store); };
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
function record(path: string, body: unknown) {
  if (offline || gate === false || !allowed.some(pattern => pattern.test(path))) return;
  // A temporary chat isn't saved anywhere, so not here either.
  if (chatView.test(path) && (body as { summary?: { temporary?: boolean } } | null)?.summary?.temporary === true) { forget(path); return; }
  // A chat keeps its newest messages; nothing is copied deeply here: a long chat is read again and again while it works, and it's written out at most
  // every 30 s (and when the page is hidden or closed).
  body = chatView.test(path) ? newest(body) : reduced(path, body);
  if (path === "/api/conversations") pruneChats(body);
  // Newest last: the map's order is the order things were read. A read kept before keeps its place in storage (the answer there till the next write).
  const previous = entries.get(path);
  entries.delete(path);
  entries.set(path, { at: Date.now(), body, ...previous?.id ? { id: previous.id, bytes: previous.bytes } : {} });
  changed.add(path);
  recorded = true;
  if (gate) schedule();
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
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && dirty) void persist(); });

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
  const chats = [...entries].filter(([path]) => chatView.test(path)).sort((a, b) => b[1].at - a[1].at);
  for (const [path] of chats.slice(most)) drop(path);
  // Pages read further (a Feed's next page, a Library sorted another way) add up: the 40 read last stay, and what a start needs always does.
  const rest = [...entries].filter(([path]) => !chatView.test(path) && !/^\/api\/(?:session|settings|conversations(?:\/main)?)$/.test(path));
  for (const [path] of rest.slice(0, Math.max(0, rest.length - others))) drop(path);
  let total = [...entries.values()].reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
  while (total > bytes) {
    const oldest = [...entries].filter(([path]) => chatView.test(path)).sort((a, b) => a[1].at - b[1].at)[0];
    if (!oldest) break;
    drop(oldest[0]);
    total -= oldest[1].bytes ?? 0;
  }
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
  dirty = false;
  clearTimeout(timer);
  timer = undefined;
  lastSave = Date.now();
  const run = generation, fresh = new Set(changed), gone = new Set<string>();
  changed.clear();
  try {
    const sealed = new Map<string, Sealed>();
    const result = await withDatabase(async db => {
      const key = await cryptoKey(db, true);
      if (!key) throw new Error("No key");
      // What's new is sealed first: a storage transaction can't wait for the encryption. Its place is set first, so a read recorded meanwhile keeps it.
      for (const path of fresh) {
        const entry = entries.get(path);
        if (entry?.body === undefined) continue;
        const id = entry.id ??= crypto.randomUUID(), box = await seal(key, JSON.stringify(entry.body));
        sealed.set(id, box);
        const now = entries.get(path);
        if (now?.id === id) now.bytes = box.data.byteLength;
      }
      const at = Date.now(), listed: Index["entries"] = [];
      for (const [path, entry] of trimmed()) if (entry.id) listed.push([path, { id: entry.id, at: entry.at, bytes: entry.bytes ?? 0 }]);
      const ids = new Set(listed.map(([, meta]) => meta.id));
      const index = await seal(key, JSON.stringify({ version: 3, savedAt: at, entries: listed, ...avatar ? { avatar } : {} } satisfies Index));
      const bytes = listed.reduce((sum, [, meta]) => sum + meta.bytes, index.data.byteLength);
      // One transaction: the new reads, the index, and nothing it doesn't list (a page writes what it holds, as 0081's single record did). A read it lists
      // that's no longer stored (another tab's write let go of it) means nothing is written this time.
      await transact(db, ["data", "entries"], (data, records) => {
        const keys = records.getAllKeys();
        keys.onsuccess = () => {
          const now = new Set(keys.result.map(String));
          for (const [, meta] of listed) if (!sealed.has(meta.id) && !now.has(meta.id)) gone.add(meta.id);
          if (gone.size) { records.transaction.abort(); return; }
          for (const [id, value] of sealed) if (ids.has(id)) records.put(value, id);
          for (const id of now) if (!ids.has(id)) records.delete(id);
          data.put({ ...index, at, bytes } satisfies Box, "index");
          data.delete("copy");
        };
      });
      return { at, bytes };
    });
    // Wiped while this was written (signed out, or cleared in another tab): what it wrote goes too.
    if (run !== generation) { await removeCopy(lastWipeStopped); return; }
    saved = result;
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

/** The Host's gate, from its settings. Off, nothing is kept, and a copy kept before is deleted (files `held` in message boxes stay). */
export function setCopyEnabled(on: boolean, held: string[] = []) {
  if (gate === on) return;
  gate = on && possible();
  // What was read before the gate was known is saved now; a copy only read back (0105's opening) isn't saved again as if new.
  if (gate) { if (recorded) schedule(); return; }
  entries.clear();
  changed.clear();
  if (localStorage.getItem(marker)) void wipeCopy({ off: true, held });
}

type Stored = { index?: Index; legacy?: Saved; bodies: Map<string, unknown>; bytes: number };
/** The reads a start needs, and what it opens on: the chats list and the chat its address names, or else the Main chat. Read with the index, so the page
 * shows them at once, as when the whole copy was read (decision 0105, 1b). */
function startReads(bodies: Map<string, unknown>) {
  const named = /^#\/c\/(\d+)(?:$|[/?])/.exec(location.hash)?.[1], main = (bodies.get("/api/conversations/main") as { id?: unknown } | undefined)?.id;
  return ["/api/conversations", named ? `/api/conversations/${named}` : typeof main === "number" ? `/api/conversations/${main}` : ""].filter(Boolean);
}
/** The copy as stored, decrypted in memory only: its index, with the answers to the reads a start needs (the rest are read back when asked for), or
 * 0081's single record from before, whole (moved to the new store by this page's next write). */
async function readStored(): Promise<Stored | undefined> {
  return await withDatabase(async db => {
    const key = await cryptoKey(db, false);
    if (!key) return undefined;
    const box = await call<Box | undefined>(db, "data", "readonly", store => store.get("index"));
    if (box) {
      const index = JSON.parse(await unseal(key, box)) as Index, bodies = new Map<string, unknown>();
      if (index.version !== 3) return undefined;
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
  if (stored.index) {
    for (const [path, meta] of stored.index.entries) {
      const body = stored.bodies.get(path);
      entries.set(path, { at: meta.at, id: meta.id, bytes: meta.bytes, ...body === undefined ? {} : { body } });
    }
    avatar = stored.index.avatar;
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
  entry.body = JSON.parse(text) as unknown;
  return entry.body;
}

/** An offline start: the copy is read and answers the page's reads. Whether there's a copy to show. */
export async function openCopy() {
  offline = true;
  if (!possible()) return false;
  try {
    const stored = await readStored();
    if (!stored) return false;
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
  entries.clear();
  changed.clear();
  avatar = undefined;
  saved = null;
  dirty = false;
  clearTimeout(timer);
  timer = undefined;
  // Off stays off (nothing is held then either).
  if (stop && gate) gate = undefined;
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
/** Clear: the copy goes, and files waiting with messages (with the key they need) stay; the marker stays while there are some. The gate off: so do files no
 * waiting message names (the app's too), and once none are left, everything. A stop: everything. */
async function removeCopy(stop: boolean, off = false, held: string[] = []) {
  if (stop) { await deleteDatabase(); return; }
  const named = off ? keptNamed(held) : null;
  let files = 0;
  try {
    files = await withDatabase(async db => {
      await transact(db, ["data", "entries"], (data, records) => { data.delete("copy"); data.delete("index"); records.clear(); });
      if (named) for (const id of (await call<IDBValidKey[]>(db, "files", "readonly", store => store.getAllKeys())).map(String))
        if (!named.has(id)) await call(db, "files", "readwrite", store => store.delete(id));
      return await call<number>(db, "files", "readonly", store => store.count());
    });
  } catch {}
  if (named) for (const file of await native()?.kept?.().catch(() => []) ?? []) if (!named.has(file.id)) void native()?.discard?.(file.id);
  if (files) return;
  localStorage.removeItem(marker);
  if (off) await deleteDatabase();
}
/** Deletes the copy on this device. Data controls › Clear: the copy (files waiting with messages stay). `off`, the gate turned off: also kept files no
 * waiting message names, and then everything once those are sent. `stop`, signing out, a revoked device, a reset workspace: everything, with the
 * messages waiting to be sent and what was being written offline. */
export async function wipeCopy({ stop = false, off = false, held = [] as string[] } = {}) {
  // Nothing was ever kept here (the gate is off): storage and the apps are left as they are.
  const kept = gate === true || !!localStorage.getItem(marker);
  forgetAll(stop);
  if (!kept) return;
  if (!off) localStorage.setItem(wiped, JSON.stringify({ at: Date.now(), stop }));
  native()?.offlineCopy?.(false);
  if (!stop) { await removeCopy(false, off, held); return; }
  localStorage.removeItem(marker);
  for (const key of Object.keys(localStorage)) if (key.startsWith("ox.queue.") || key === "ox.live-carry") localStorage.removeItem(key);
  // The database goes before anything is waited for, so a page that reloads at once (a reset) has it deleted all the same.
  const deleted = deleteDatabase();
  // The files of waiting messages go too; the apps keep theirs.
  for (const file of await native()?.kept?.().catch(() => []) ?? []) void native()?.discard?.(file.id);
  await deleted;
}
// Another tab wiped it (signed out, or cleared it in Data controls): this one lets go of what it holds too.
window.addEventListener("storage", (event: StorageEvent) => {
  if (event.key !== wiped || event.newValue === null) return;
  let stop = false;
  try { stop = (JSON.parse(event.newValue) as { stop?: unknown }).stop === true; } catch {}
  forgetAll(stop);
});

/** For Data controls: the copy's size and when it was last saved, or null without one. */
export async function copyInfo(): Promise<{ at: number; bytes: number } | null> {
  if (saved) return saved;
  if (!localStorage.getItem(marker) || !possible()) return null;
  try {
    return await withDatabase(async db => {
      const box = await call<Box | undefined>(db, "data", "readonly", store => store.get("index")) ?? await call<Box | undefined>(db, "data", "readonly", store => store.get("copy"));
      return box ? { at: box.at, bytes: box.bytes ?? box.data.byteLength } : null;
    });
  } catch { return null; }
}

/** Decision 0081 point 4: photos and files added to a waiting message (in a browser; the apps keep theirs), encrypted with the copy's key until sent. */
export const queuedFilesLimit = 25 * 1024 * 1024;
type KeptFile = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; name: string; type: string; size: number; at: number };
/** Keeps a file for a waiting message; its id, which starts with when it was kept. */
export async function keepFile(file: File) {
  if (!gate || !possible()) throw new Error("This browser can't keep files for later.");
  const id = `${Date.now()}-${crypto.randomUUID()}`, iv = crypto.getRandomValues(new Uint8Array(12)), bytes = await file.arrayBuffer();
  await withDatabase(async db => {
    const key = await cryptoKey(db, true);
    if (!key) throw new Error("No key");
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    await call(db, "files", "readwrite", store => store.put({ iv, data, name: file.name, type: file.type, size: file.size, at: Date.now() } satisfies KeptFile, id));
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
      return key && kept ? new File([await crypto.subtle.decrypt({ name: "AES-GCM", iv: kept.iv }, key, kept.data)], kept.name, { type: kept.type }) : null;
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
export const copiedAvatar = () => offline ? avatar : undefined;
/** An offline start: the page shows the copy. */
export const offlineStart = () => offline;
/** The page is the Host's one-file page, which opens without the Host. */
export const offlineShell = () => !!document.querySelector('meta[name="openox-offline"]');
/** When the copy shown was saved. */
export const copyTime = () => saved?.at ?? null;

useCopy({ record, forget, replay: path => bodyOf(path), offline: () => offline, previewing: () => preview, kept: path => gate === true && entries.has(path) });

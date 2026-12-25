/** Decision 0105 (step 3, 3a): changes made on this device without the Host wait as operations, in order, sealed in the copy's database, and go to the
 * Host once it's back (POST /api/changes/apply), one at a time, each applied once: to-dos (add, done or not, title, due date and reminder) and goals
 * (add, title, outcome, done). Each keeps its own id, the item and the revision it was made on, the fields it changed, and its time on the Host's clock
 * (this device's, corrected by how far it was from the Host's when the Host last answered). Reads show them at once, and what they change says it's
 * waiting to sync. Security settings, keys, sign-ins, permissions, devices and data controls never wait: they need the Host itself.
 * 3b: memory saved in its sheet waits too, as the text the sheet started from and the new text; another edit starts from what waits. The Host takes it as
 * it is when its memory is still as it started from, and otherwise keeps its own and puts the lines changed here in Review (`kept`), which is said once.
 * 3c: a card answered in a chat waits too (an option, a form's values, or Cancel), and shows as answered, marked until the Host has it; the Host gives it
 * only if the chat still waits on that card, and otherwise says what became of the card (`ended`), which the card says once. What changes a permission,
 * hands the work to the person, or holds a secret never waits.
 * 3d: a chat's title, pin, archive and recall changed from its menus wait too, and show at once in the chat list and the chat; the Host takes each field
 * where it's the latest. The chat list and the chat the page shows are drawn again over the reads they came from as what waits changes, with no new read.
 * 3e: a to-do, a goal or a side chat deleted waits too, made on what this device last saw of it (a to-do's or goal's revision; a chat's last activity, title,
 * pin, archive and recall), and goes from what shows at once; its own changes still waiting go with it, and one added here goes with nothing sent. The Host
 * deletes it only if it didn't change since; otherwise it asks (`asks`), and the item comes back, as the Host has it, with the question until the person
 * answers: Delete (sent again, naming what the question showed: `confirmed`) or Keep (the change goes).
 * Decision 0107 (2d-3): a kept Space page's save waits too, only while the Host can't be reached (see `keptSave`), one per Space and slot, and its page's
 * reads show it; the Host may ask about it (its rules ask first, or the slot changed there since), and the person answers in the Space. */
import type { Goal, SpaceNotes, Todo } from "@openox/agent/linux";
import { api, APIError, ask, clearInfoToasts, failed, keptRead, toast, useEdits } from "./client";
import { HostAwayError } from "./connection";
import { h } from "./dom";
import { openFile } from "./file-viewer";
import { spacedLatin, t } from "./i18n";
import { keptNeedsHost, keptViewerOpen, keptWrites, keptWritesChanged, type KeptResult } from "./kept-pages";
import { copyHolds, copyOn, copyPossible, copyWorkspace, keepSlotRead, keptAnswer as keptPageAnswer, keptPagesOffered, keptSpaceRead, offlineStart, onCopyWiped, readEdits,
  writeEdits } from "./offline-copy";

type Kind = "todo.create" | "todo.update" | "todo.delete" | "goal.create" | "goal.update" | "goal.delete" | "memory.text" | "card.answer" | "chat.update" | "chat.delete"
  | "space.write";
/** `item`: 3d, for a chat, its id. `name`: the item's title as it showed once changed, to name it if the change can't be made. 3b: `sent`, a memory change
 * that may have reached the Host (marked before it's first sent), which a later save doesn't join; 3e: and a to-do or goal made here, which a delete then
 * follows instead of taking it back. `version`, how often a save joined it (in its revision, so an older sheet is noticed). 3e: `asks`, a delete the Host
 * asked about, with the item (a chat's summary) as the Host then had it: it stays, and isn't sent again, until the person answers. Decision 0107 (2d-3): a
 * kept page's save: its Space is the item, `version` counts its saves, `requests` are the page's requests that made it (their data's fingerprint, the
 * revision each was made on and the save it made), and `asks` what the Host asked about it (`SpaceAsks`). */
type Edit = { id: string; kind: Kind; item?: string; revision?: number; at: number; fields: Record<string, unknown>; name: string; workspace: string; sent?: true; version?: number; fromConflict?: true;
  asks?: Fields; requests?: SpaceRequest[] };
type SpaceRequest = { id: string; data: string; base: string; version: number };
/** Decision 0107 (2d-3): what the Host asked about a kept page's save: whether to let it save (`permission`, with the digest the person's Allow sends back), or
 * whether to use it though the slot changed there since (`changed`, with the revision there now and the slot as it is). */
type SpaceAsks = { reason: "permission" | "changed" | "conflict"; digest?: string; revision?: string; snapshot?: Fields };
type Stored = { version: 1; offset?: number; edits: Edit[] };
/** 3b: `review`, how many lines of memory went to Review; `removed`, how many removed here the Host still has; `file`, the Profile file holding the text when
 * Review couldn't take its lines (the first of `parts`). 3c: `answer`, how a card that no longer waited was answered (none: it had ended). 3d: `item`, for a
 * chat, its summary as the Host now has it. */
type Answer = { id: string; result: "applied" | "merged" | "gone" | "refused" | "kept" | "ended" | "asks"; item?: Fields & { id: string; revision: number }; review?: number;
  removed?: number; cut?: number; file?: string; parts?: number; answer?: string; reason?: string; digest?: string; revision?: string; snapshot?: Fields; blocked?: true };
const results: readonly unknown[] = ["applied", "merged", "gone", "refused", "kept", "ended", "asks"];
type Fields = Record<string, unknown>;

/** The Host's gate, with a copy this page keeps. 3b: whether its settings offer memory too (`memoryOffered`), and its kind of machine. 3c: cards too. 3d: chats.
 * 3e: deletes. Decision 0107 (2d-3): a kept Space page's saves. */
let on = false, known = false, memoryOffered = false, cardsOffered = false, chatsOffered = false, deletesOffered = false, spacesOffered = false, machine: "mac" | "computer" = "mac";
/** 3c: what the Host said of cards answered here that it couldn't give them to (by the card's id): answered already (`answer`), or ended. Kept on this page
 * only, and said once: gone when the person leaves the chat after it was drawn there (`shown`). */
const cardNotes = new Map<string, { chat: number; answer?: string; shown?: true }>();
/** 3d: each chat list and chat view the page was given, by its rows or its blocks (for as long as it holds them): the read it came from, when (`at`), and
 * what of the changes waiting and the Host's answers it showed (`drawn`), so it's drawn again over that read when they change, with no new read. 3c's cards
 * too: after Clear while away, an open chat shows its card waiting again at once. */
const reads = new WeakMap<object, { path: string; body: Fields; at: number; drawn: string }>();
/** 3d: what the Host answered about changes sent from here, as it then had them: a chat's summary, or that it's gone; and (3c) a card given here. Drawn
 * over reads made before the answer came (`at`), so what shows doesn't go back to an older read once a change leaves. Each goes from a read's path (the
 * list's, the chat's) once the Host answers a read of it after the answer, so a later change on the Host is never covered. This page only: at most 100,
 * and none once the copy is wiped or the gate is off. */
type HostAnswer = { at: number; paths: string[]; chat: number; summary?: Fields; gone?: true; card?: string; answer?: string };
let hostAnswers: HostAnswer[] = [];
function heardAnswer(entry: Omit<HostAnswer, "at" | "paths">) {
  const chat = `/api/conversations/${entry.chat}`;
  hostAnswers = [...hostAnswers.slice(-99), { at: Date.now(), paths: entry.card !== undefined ? [chat] : entry.gone ? ["/api/conversations"] : ["/api/conversations", chat], ...entry }];
}
/** 3e: the same for to-dos and goals: a to-do or goal as the Host answered a change to it (`item`), or that it's gone (deleted from here, or elsewhere), drawn
 * over reads of its list made before the answer until the Host answers a newer one; so a deleted one doesn't come back from an older read, and a delete made
 * after one of this device's own changes is made on the revision that change made. This page only, at most 100. */
type ItemAnswer = { at: number; path: "/api/todos" | "/api/goals"; id: string; item?: Fields; gone?: true };
let itemAnswers: ItemAnswer[] = [];
const heardItem = (entry: Omit<ItemAnswer, "at">) => { itemAnswers = [...itemAnswers.slice(-99), { at: Date.now(), ...entry }]; };
/** 3e: whether this device has messages waiting to be sent in a chat (the page's queue, decision 0064): such a chat's delete waits for the Host. */
let queuedIn: (chat: number) => boolean = () => false;
export function chatsQueued(check: (chat: number) => boolean) { queuedIn = check; }
/** The changes waiting, in order, as stored; `loading`: being read from storage. */
let edits: Edit[] = [], loading: Promise<void> | undefined;
/** How far the Host's clock is ahead of this device's (ms), as last heard, and as stored. */
let offset: number | undefined, storedOffset: number | undefined, keepingOffset = false;
/** Counts wipes: what began before one doesn't write after it. */
let generation = 0;
const listeners = new Set<() => void>();
const changed = () => { for (const run of listeners) run(); };
/** Other tabs of this browser hear that the changes waiting changed (nothing is said about them). */
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("ox.offlineEdits") : undefined;
channel?.addEventListener("message", () => { if (on) void load(); });
const locked = <T>(name: string, work: () => Promise<T>) => navigator.locks ? navigator.locks.request(name, work) as Promise<T> : work();
const record = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);
const iso = (at: number) => new Date(at).toISOString();
/** A request can leave this device for the Host now (it isn't away, and this isn't an offline start). */
const reachable = () => !document.documentElement.hasAttribute("data-host-away") && !offlineStart();
/** The changes of the workspace this page shows (another's, kept before a reset or from another profile, are never shown or sent). */
const current = () => edits.filter(edit => edit.workspace === copyWorkspace());

/** The Host's gate, from its settings (after the copy's). Off, the changes waiting go: with the copy, when its gate is off too, or on their own. */
export function setEditsEnabled(enabled: boolean, options: { memory?: boolean; cards?: boolean; chats?: boolean; deletes?: boolean; spaces?: boolean; machine?: "mac" | "computer" } = {}) {
  memoryOffered = options.memory === true;
  cardsOffered = options.cards === true;
  chatsOffered = options.chats === true;
  deletesOffered = options.deletes === true;
  spacesOffered = options.spaces === true;
  machine = options.machine ?? machine;
  const next = enabled && copyPossible();
  if (known && next === on) return;
  known = true;
  on = next;
  if (on) { void load(); return; }
  generation++;
  const had = edits.length > 0;
  edits = [];
  cardNotes.clear();
  hostAnswers = [];
  itemAnswers = [];
  storedOffset = undefined;
  if (copyOn()) void writeEdits(null).catch(() => {});
  if (had) changed();
}
export const editsOn = () => on;
/** Settles once the changes waiting have been read from storage (as the page starts, they may still be on their way). */
export const editsReady = () => on && loading ? loading.catch(() => {}) : Promise.resolve();
/** The page redraws what shows the changes waiting (the pill, the To-dos and Goals pages). */
export function onEditsChanged(run: () => void) { listeners.add(run); }
/** The changes waiting to go (3e: not those whose delete the Host asked about, which wait for the person's answer), those, and all of them. */
export const editsWaiting = () => on ? current().filter(edit => !edit.asks).length : 0;
export const editsAsking = () => on ? current().filter(edit => edit.asks).length : 0;
export const editsPending = () => on ? current().length : 0;
/** Decision 0105 (3b): memory saved here without the Host may wait (the Host's settings offer it, and this device keeps changes). */
export const memoryEditsOn = () => on && memoryOffered;
/** Memory changed here whose change hasn't reached the Host. */
export const memoryWaiting = () => on && current().some(edit => edit.kind === "memory.text");
/** A suggestion from memory changed on a device without the Host: its reason ("Changed on Percy's iPhone while away"), in this device's language. */
export function memoryReason(reason: string, manual: boolean) {
  const device = memoryOffered && manual ? /^Changed on (.+) while away$/.exec(reason)?.[1] : undefined;
  return device ? spacedLatin(t("editMemoryFrom", { device })) : undefined;
}
/** Decision 0105 (3c): a card's answer here may wait for the Host (its settings offer it, and this device keeps changes). */
const cardAnswersOn = () => on && cardsOffered;
/** 3c: an approval's answers that may wait (as the Host takes them). Always approve changes a permission; I'll do it myself, I'll do it and Let OpenOx
 * try hand the work to the person. */
const approvalAnswers: readonly unknown[] = ["Approve", "Approve once", "Approve for this task", "Deny", "Cancel"];
/** 3c: what of an answer to this card (as the chat shows it) waits: only on a card the Host says a device may answer (`offline`: the agent's own questions
 * and listed approvals; never a hand-off, a secret, a permission, a key or a sign-in), an approval's option the Host lists there (and the list above), a
 * choice's option or the person's own words, or a form's values or Cancel. Undefined: it can't, and the card (or that button) waits for the Host. */
function keptAnswer(card: Fields, body: Fields): Fields | undefined {
  const kind = card.promptKind ?? "choice", answer = text(body.answer)?.trim();
  if (kind === "approval" ? !Array.isArray(card.offline) : card.offline !== true) return undefined;
  if (kind === "form") {
    if (body.cancel === true) return { cancel: true };
    return record(body.values) ? { values: Object.fromEntries(Object.entries(body.values).map(([key, value]) => [key, String(value ?? "")])) } : undefined;
  }
  if (!answer || answer.length > 2_000) return undefined;
  if (kind === "approval") return approvalAnswers.includes(answer) && (card.offline as unknown[]).includes(answer) && Array.isArray(card.options) && card.options.includes(answer)
    ? { answer } : undefined;
  return kind === "choice" ? { answer } : undefined;
}
/** 3c: answers to cards in this chat can wait here now: the Host's settings offer it, and the copy holds the chat's own read, which an answer is checked
 * against as it's kept (after Clear, not until the chat is read again). */
export const cardsKeptIn = (chat: number | null) => cardAnswersOn() && chat !== null && copyWorkspace() !== undefined && copyHolds(`/api/conversations/${chat}`);
/** 3c: whether this answer to this card in this chat would wait now, the Host away (the card's buttons that would are live, the others wait for the Host as
 * before); otherwise the card waits for the Host like any other. */
export const cardKeeps = (chat: number | null, card: Fields, body: Fields) => cardsKeptIn(chat) && keptAnswer(card, body) !== undefined;
/** 3c: the chat the page shows now (null: none): what was said of cards in another the person left is said. */
export function showingChat(chat: number | null) {
  for (const [card, note] of cardNotes) if (note.shown && note.chat !== chat) cardNotes.delete(card);
}
/** 3c: what's said of these cards was drawn in the chat. */
export function cardNotesShown(cards: string[]) {
  for (const card of cards) { const note = cardNotes.get(card); if (note) note.shown = true; }
}
/** A to-do or goal changed here (or made here) whose change hasn't reached the Host (3e: one the Host asks about says that instead). */
export const waitingToSync = (id: string) => on && current().some(edit => !edit.asks && (edit.item === id || edit.kind.endsWith(".create") && edit.id === id));
/** 3d: a chat changed here (its title, pin, archive or recall) whose change hasn't reached the Host. */
export const chatWaiting = (id: number) => on && current().some(edit => edit.kind === "chat.update" && edit.item === String(id));
async function editsClear(pending: (edit: Edit) => boolean) {
  if (!on) return true;
  const workspace = copyWorkspace();
  const stored = await readEdits() as Stored | undefined;
  return !!workspace && on && copyWorkspace() === workspace && !edits.some(pending) &&
    (stored === undefined || stored.version === 1 && Array.isArray(stored.edits) && !stored.edits.some(pending));
}
export const editsClearForSignOut = () => editsClear(() => true);
export function chatEditsClear(id: number) {
  const workspace = copyWorkspace();
  return editsClear(edit => edit.workspace === workspace && (edit.kind === "card.answer" ? edit.fields.chat === id :
    (edit.kind === "chat.update" || edit.kind === "chat.delete") && edit.item === String(id)));
}
/** 3e: the delete of this to-do, goal or chat (by its id) the Host asked about, if there is one. */
const askingDelete = (item: string) => on ? current().find(edit => edit.kind.endsWith(".delete") && edit.item === item && edit.asks) : undefined;
export const deleteAsks = (id: string) => askingDelete(id) !== undefined;
export const chatDeleteAsks = (id: number) => askingDelete(String(id)) !== undefined;
/** 3e: the Host's question, under what it asks about. */
export const deleteAsksLine = () => spacedLatin(t("editDeleteAsks", { machine: t(machine === "mac" ? "connMachineMac" : "connMachineComputer") }));
/** 3e: a chat as the Host compares it with what a device saw: its last activity, title, pin, archive and recall. */
const seenOf = (chat: Fields) => ({ lastActivity: typeof chat.lastActivity === "number" ? chat.lastActivity : null, title: text(chat.title) ?? "", favorite: chat.favorite === true,
  archived: chat.archived === true, recall: chat.recallOff !== true });
/** 3e: the person's answer to the Host's question about a delete. Delete: it goes again (at once, the Host there), naming what the question showed (a to-do's
 * or goal's revision, the chat as the Host then had it), so it's made unless the item changed again since, and then the Host asks again. Keep: the change
 * goes, and the item stays as the Host has it. */
export async function answerDelete(item: string, remove: boolean) {
  const edit = askingDelete(item);
  if (!edit) return;
  const confirmed = edit.kind === "chat.delete" ? seenOf(edit.asks!) : edit.asks!.revision;
  await save(list => remove ? list.map(other => other.id !== edit.id ? other : (({ asks: _, ...rest }) => ({ ...rest, fields: { ...rest.fields, confirmed } }))(other))
    : list.filter(other => other.id !== edit.id));
  changed();
  if (remove && reachable()) void flushEdits();
}
/** 3e: a side chat's Delete would wait here now, the Host away: the Host's settings offer it, the copy holds the chat list (what the delete is made on), and
 * no message waits to be sent in it from here. */
export const chatDeleteWaits = (chat: number) => on && deletesOffered && copyWorkspace() !== undefined && copyHolds("/api/conversations") && !queuedIn(chat);
/** The page's line while the Host can't be reached: what's changed here goes to it once it's back. */
export const editsLater = () => on && document.documentElement.hasAttribute("data-host-away")
  ? spacedLatin(t("editsGoLater", { machine: t(document.documentElement.dataset.hostAway === "computer" ? "connMachineComputer" : "connMachineMac") })) : null;
/** The pages keep that line (`data-edits-later`) while the gate is on, shown only while the Host is away: going away or coming back changes it in place.
 * A page drawn again then would read while the Host can't answer, and once it's back the page would read everything instead of what changed (0105, 2a). */
export function showEditsLater() {
  const text = editsLater();
  for (const note of document.querySelectorAll<HTMLElement>("[data-edits-later]")) { note.hidden = !text; note.textContent = text ?? ""; }
}

function load() {
  const run = generation;
  return loading = (async () => {
    let stored: Stored | undefined;
    // Not read now: what this page holds stays as it is.
    try { stored = await readEdits() as Stored | undefined; } catch { return; }
    if (!on || run !== generation) return;
    edits = stored?.version === 1 && Array.isArray(stored.edits) ? stored.edits : [];
    storedOffset = stored?.offset;
    offset ??= storedOffset;
    changed();
  })();
}
/** Changes the stored list in turn with other tabs (`change` gets it as stored), with the offset as last heard. */
async function save(change: (list: Edit[]) => Edit[]) {
  const run = generation;
  await locked("ox.offlineEdits", async () => {
    const stored = await readEdits().catch(() => undefined) as Stored | undefined;
    if (run !== generation) throw new Error("Wiped");
    const list = change(stored?.version === 1 ? stored.edits : edits);
    await writeEdits({ version: 1, ...offset === undefined ? {} : { offset }, edits: list } satisfies Stored);
    if (run !== generation) throw new Error("Wiped");
    edits = list;
    storedOffset = offset;
  });
  channel?.postMessage(0);
}
onCopyWiped(stop => {
  generation++;
  const had = edits.length > 0;
  edits = [];
  cardNotes.clear();
  hostAnswers = [];
  itemAnswers = [];
  storedOffset = undefined;
  clearTimeout(retry);
  // Signed out, revoked or reset: nothing is kept again until the Host's settings say so.
  if (stop) { on = false; known = false; }
  // After Clear the chat shown can't keep its card's answer until it's read again, even with nothing waiting: drawn again, the card waits for the Host.
  if (had || on) changed();
});

/** The Host answered: how far its clock is from this device's. Its Date says the second, so the middle of it is taken. Kept for a start without the Host
 * when it moved by more than a couple of seconds. */
function clock(host: number) {
  if (!Number.isFinite(host)) return;
  const heard = offset = host + 500 - Date.now();
  if (!on || keepingOffset || storedOffset !== undefined && Math.abs(heard - storedOffset) < 2_000) return;
  keepingOffset = true;
  void (loading ?? Promise.resolve()).then(() => storedOffset !== undefined && Math.abs(heard - storedOffset) < 2_000 ? undefined : save(list => list))
    .catch(() => {}).finally(() => { keepingOffset = false; });
}

/** A change the page asked for while the Host is away: kept, when it's one that may wait, and answered as the Host would (the item as it now shows).
 * Only what it changes is kept; a change with nothing to change answers the item as it is. Undefined: it can't wait. */
async function capture(path: string, method: string, body: unknown): Promise<unknown> {
  if (!on) return undefined;
  await loading;
  if (path === "/api/review/memory" && method === "PUT") return memoryOffered ? await captureMemory(body) : undefined;
  const respond = /^\/api\/conversations\/(\d+)\/respond$/.exec(path);
  if (respond && method === "POST") return cardsOffered ? await captureCard(Number(respond[1]), body) : undefined;
  const chat = /^\/api\/conversations\/(\d+)$/.exec(path);
  if (chat && method === "PATCH") return chatsOffered ? await captureChat(Number(chat[1]), body) : undefined;
  if (chat && method === "DELETE") return deletesOffered ? await captureChatDelete(Number(chat[1])) : undefined;
  const target = /^\/api\/(todos|goals)(?:\/([0-9a-f-]{36}))?$/.exec(path), workspace = copyWorkspace();
  if (target?.[2] && method === "DELETE") return deletesOffered ? await captureDelete(target[1] === "todos", target[2], body) : undefined;
  if (!target || !record(body) || workspace === undefined) return undefined;
  const todo = target[1] === "todos", id = target[2];
  const made = (fields: Fields | undefined) => fields && { kind: (todo ? "todo.create" : "goal.create") as Kind, fields, name: String(fields.title) };
  const change = method === "POST" && !id ? made(todo ? newTodo(body) : newGoal(body)) : method === "PATCH" && id ? await update(todo, id, body) : undefined;
  if (!change) return undefined;
  if ("unchanged" in change) return change.unchanged;
  const edit: Edit = { id: crypto.randomUUID(), kind: change.kind, ...id ? { item: id, revision: body.expectedRevision as number } : {}, at: Date.now() + (offset ?? 0),
    fields: change.fields, name: change.name, workspace };
  // 3e: changed while the Host asks about its delete, it's kept (the question goes).
  await save(list => [...list.filter(other => !(id && other.item === id && other.asks)), edit]);
  changed();
  if (!id) return todo ? { todo: createdTodo(edit), replayed: false } : { goal: createdGoal(edit), replayed: false };
  return (await shownItem(todo, id))!;
}
/** Decision 0105 (3b): memory saved in its sheet, when the sheet started from what's shown now (not another tab's older read). Saved again before its change
 * has gone, it joins that change (its text the last saved; saved back to the text it started from, nothing is left to send), so a line corrected while
 * away reaches the Host only as corrected. A change that may have gone isn't joined (the Host may have answered its id for its older text): the next one
 * starts from it. Answered as the Host would, with a revision of its own until the Host has it. */
async function captureMemory(body: unknown) {
  const workspace = copyWorkspace(), read = await keptRead<Fields>("/api/review");
  if (!record(body) || typeof body.text !== "string" || new TextEncoder().encode(body.text).length > 512 * 1024 || workspace === undefined || !read) return undefined;
  const memory = (shown("/api/review", read) as { memory?: { text?: unknown; revision?: unknown } }).memory, text = body.text;
  if (typeof memory?.text !== "string" || memory.revision !== body.expectedSourceRevision) return undefined;
  if (memory.text === text) return memory;
  const base = memory.text, shownRevision = memory.revision;
  await save(list => {
    const latest = list.findLast(edit => edit.kind === "memory.text" && edit.workspace === workspace);
    // Changed in another tab since it was shown here.
    if (latest ? memoryRevision(latest) !== shownRevision : String(shownRevision).startsWith("offline:")) throw new Error("Changed");
    if (latest && !latest.sent) {
      if (text === latest.fields.base) return list.filter(edit => edit.id !== latest.id);
      return list.map(edit => edit.id === latest.id ? { ...edit, fields: { ...edit.fields, text }, version: (edit.version ?? 0) + 1 } : edit);
    }
    return [...list, { id: crypto.randomUUID(), kind: "memory.text", at: Date.now() + (offset ?? 0), fields: { base, text }, name: t("memory"), workspace } satisfies Edit];
  });
  changed();
  return (shown("/api/review", read) as { memory: unknown }).memory;
}
/** Decision 0105 (3c): a card answered in a chat as it shows here (the Host's last word on the chat): kept when it still shows waiting and its answer may wait.
 * Answered as the Host would; a card with an answer waiting already keeps that one. */
async function captureCard(chat: number, body: unknown) {
  const workspace = copyWorkspace(), view = await keptRead<Fields>(`/api/conversations/${chat}`);
  if (!record(body) || typeof body.promptId !== "string" || workspace === undefined || !view || !Array.isArray(view.blocks)) return undefined;
  const card = body.promptId, shownView = shown(`/api/conversations/${chat}`, view) as Fields;
  if (current().some(edit => edit.kind === "card.answer" && edit.fields.card === card)) return { answered: true };
  const block = (shownView.blocks as unknown[]).find(block => record(block) && record(block.kind) && block.kind.type === "confirm" && block.kind.promptId === card) as Fields | undefined;
  const answer = block && keptAnswer(block.kind as Fields, body);
  if (!answer) return undefined;
  const title = record(view.summary) ? text(view.summary.title) ?? "" : "";
  await save(list => [...list, { id: crypto.randomUUID(), kind: "card.answer", at: Date.now() + (offset ?? 0), fields: { chat, card, ...answer }, name: title, workspace } satisfies Edit]);
  changed();
  return { answered: true };
}
/** Decision 0105 (3d): a chat's title, pin, archive or recall changed from its menus, as it shows here (its row in the list as last read, or its own read):
 * only what changes is kept. Unarchiving (Data controls lists archived chats from the Host), Main chat's archive, a temporary chat and a chat's model wait
 * for the Host. Answered as the Host would: the chat as it now shows. */
async function captureChat(chat: number, body: unknown) {
  const workspace = copyWorkspace(), was = await chatAsShown(chat);
  if (!record(body) || workspace === undefined || !was || was.temporary === true || !Object.keys(body).length
    || Object.keys(body).some(key => !["title", "favorite", "archived", "recall"].includes(key))) return undefined;
  const title = text(body.title)?.trim().slice(0, 200), fields: Fields = {};
  if (body.title !== undefined) { if (!title) return undefined; if (title !== was.title) fields.title = title; }
  if (body.favorite !== undefined) { if (typeof body.favorite !== "boolean") return undefined; if (body.favorite !== (was.favorite === true)) fields.favorite = body.favorite; }
  if (body.archived !== undefined) { if (body.archived !== true || was.mainChat === true) return undefined; if (was.archived !== true) fields.archived = true; }
  if (body.recall !== undefined) { if (typeof body.recall !== "boolean") return undefined; if (body.recall === (was.recallOff === true)) fields.recall = body.recall; }
  if (!Object.keys(fields).length) return was;
  // 3e: changed while the Host asks about its delete, it's kept (the question goes).
  await save(list => [...list.filter(other => !(other.item === String(chat) && other.asks)), { id: crypto.randomUUID(), kind: "chat.update", item: String(chat),
    at: Date.now() + (offset ?? 0), fields, name: text(fields.title) ?? (text(was.title) || t("untitled")), workspace } satisfies Edit]);
  changed();
  return await chatAsShown(chat);
}
/** 3d: a chat as this page shows it: its row in the list as last read, or its own read, with the changes waiting. */
async function chatAsShown(chat: number) {
  const list = await keptRead<Fields>("/api/conversations"), items = list && (shown("/api/conversations", list) as Fields).items;
  const row = Array.isArray(items) ? items.find(item => record(item) && item.id === chat) as Fields | undefined : undefined;
  if (row) return row;
  const view = await keptRead<Fields>(`/api/conversations/${chat}`), summary = view && (shown(`/api/conversations/${chat}`, view) as Fields).summary;
  return record(summary) && summary.id === chat ? summary : undefined;
}
/** Decision 0105 (3e): a to-do or goal deleted as it shows here: its changes waiting go with it, and the delete is made on the revision it shows (what the
 * device last read, or the Host answered since). One added here that never left goes with all its changes, and nothing is sent; one whose add may have
 * reached the Host (`sent`: its answer lost, or on its way as the Host went) is added again and deleted after, the delete going to the one the Host made.
 * Deleted again while the Host asks about it: delete it anyway. Answered as the route answers. */
async function captureDelete(todo: boolean, id: string, body: unknown) {
  const workspace = copyWorkspace(), prefix = todo ? "todo." : "goal.";
  if (!record(body) || workspace === undefined || !Number.isSafeInteger(body.expectedRevision)) return undefined;
  const made = current().find(edit => edit.kind === `${prefix}create` && edit.id === id);
  if (made && !made.sent) {
    await save(list => list.filter(edit => edit.id !== id && edit.item !== id));
    changed();
    return { deleted: true };
  }
  const item = await shownItem(todo, id) as Fields | undefined, deleting = current().find(edit => edit.kind === `${prefix}delete` && edit.item === id);
  if (deleting) { if (deleting.asks) await answerDelete(id, true); return { deleted: true }; }
  if (!item || !Number.isSafeInteger(item.revision)) return undefined;
  await save(list => [...list.filter(edit => edit.item !== id), { id: crypto.randomUUID(), kind: `${prefix}delete` as Kind, item: id, revision: item.revision as number,
    at: Date.now() + (offset ?? 0), fields: {}, name: text(item.title) ?? "", workspace } satisfies Edit]);
  changed();
  return { deleted: true };
}
/** Decision 0105 (3e): a side chat deleted from its menu, made on the chat as this device last saw it (its row in the chat list as last read, with what the
 * Host answered since): its changes and card answers waiting go with it. Main chat, a temporary or archived chat, one the copy's list doesn't show and one
 * with messages waiting to be sent from here wait for the Host. Deleted again while the Host asks about it: delete it anyway. */
async function captureChatDelete(chat: number) {
  const workspace = copyWorkspace(), seen = await chatSeen(chat), id = String(chat);
  if (workspace === undefined || !seen || queuedIn(chat)) return undefined;
  const deleting = current().find(edit => edit.kind === "chat.delete" && edit.item === id);
  if (deleting) { if (deleting.asks) await answerDelete(id, true); return { deleted: true }; }
  await save(list => [...list.filter(edit => !(edit.kind === "chat.update" && edit.item === id) && !(edit.kind === "card.answer" && edit.fields.chat === chat)),
    { id: crypto.randomUUID(), kind: "chat.delete", item: id, at: Date.now() + (offset ?? 0), fields: { seen: seenOf(seen) }, name: text(seen.title) || t("untitled"), workspace } satisfies Edit]);
  changed();
  return { deleted: true };
}
/** 3e: a side chat as this device last saw it, without the changes to it waiting here: its row in the chat list as last read, with what the Host answered
 * since. None for one that list doesn't show as a side chat. */
async function chatSeen(chat: number) {
  const list = await keptRead<Fields>("/api/conversations");
  let row = list && Array.isArray(list.items) ? list.items.find(item => record(item) && item.id === chat) as Fields | undefined : undefined;
  for (const entry of hostAnswers) if (entry.chat === chat && entry.paths.includes("/api/conversations")) row = entry.gone ? undefined : row && entry.summary ? { ...row, ...entry.summary } : row;
  return row && row.mainChat !== true && row.temporary !== true && row.archived !== true ? row : undefined;
}
/** 3d: a chat's summary (its row in the list, or its own) with the changes to it waiting, in order. */
function changedChat(summary: Fields, waiting: Edit[]) {
  let next = summary;
  for (const edit of waiting) {
    if (edit.kind !== "chat.update" || edit.item !== String(summary.id)) continue;
    const { title, favorite, archived, recall } = edit.fields;
    next = { ...next, ...typeof title === "string" ? { title } : {}, ...typeof favorite === "boolean" ? { favorite } : {}, ...archived === true ? { archived: true } : {} };
    if (typeof recall === "boolean") { const { recallOff: _, ...rest } = next; next = recall ? rest : { ...rest, recallOff: true }; }
  }
  return next;
}
/** 3d: the chat list read at `at`, with what the Host answered since (a chat as it now has it, or gone) and then the changes waiting: each changed chat as
 * changed, the pinned ones first, as the Host lists them (then by last activity). */
function listShown(body: Fields, at: number): Fields {
  const waiting = on ? current().filter(edit => edit.kind === "chat.update" || edit.kind === "chat.delete") : [];
  const since = hostAnswers.filter(entry => entry.at > at && entry.paths.includes("/api/conversations"));
  if (!waiting.length && !since.length || !Array.isArray(body.items)) return body;
  let items = body.items as unknown[];
  for (const entry of since) items = entry.gone ? items.filter(item => !record(item) || item.id !== entry.chat)
    : items.map(item => record(item) && item.id === entry.chat ? { ...item, ...entry.summary } : item);
  // 3e: a chat deleted here goes; one the Host asks about stays, as the Host had it when it asked (over a read kept here; one the Host answered since shows it).
  for (const edit of waiting) {
    if (edit.kind !== "chat.delete") continue;
    items = edit.asks ? at ? items : items.map(item => record(item) && String(item.id) === edit.item ? { ...item, ...edit.asks } : item)
      : items.filter(item => !record(item) || String(item.id) !== edit.item);
  }
  const rows = items.map(item => record(item) ? changedChat(item, waiting) : item) as Fields[];
  if (since.length || waiting.some(edit => typeof edit.fields.favorite === "boolean" || edit.asks)) {
    rows.sort((a, b) => Number(b.favorite === true) - Number(a.favorite === true) || Number(b.lastActivity ?? 0) - Number(a.lastActivity ?? 0) || Number(b.id) - Number(a.id));
  }
  return { ...body, items: rows };
}
/** 3c, 3d: a chat read at `at` as it shows here: its summary as the Host answered since, then with the changes to it waiting; a card answered here shows its
 * answer, marked as waiting for the Host (`answerWaits`, its kind of machine) until the Host gave it, and doesn't wait any more; a card the Host couldn't
 * give an answer from here says what became of it (`answerNote`), at the card of the step that asked it. */
function chatShown(chat: number, view: Fields, at: number) {
  const changes = on ? current().filter(edit => edit.kind === "chat.update" && edit.item === String(chat)) : [];
  const since = hostAnswers.filter(entry => entry.at > at && entry.paths.includes(`/api/conversations/${chat}`));
  let summary = view.summary;
  for (const entry of since) if (entry.summary && record(summary)) summary = { ...summary, ...entry.summary };
  if (changes.length && record(summary)) summary = changedChat(summary, changes);
  return cardsShown(chat, summary === view.summary ? view : { ...view, summary }, since.flatMap(entry => entry.card ? [[entry.card, entry.answer ?? ""] as const] : []));
}
/** 3d: what a read of this path shows of the changes waiting and the Host's answers: for the list, every chat's; for a chat, its own, its cards' answers and
 * what was said of them, and whether its card's answer can wait here (3c: the copy holds the chat). */
function drawnOf(path: string) {
  const waiting = on ? current() : [], chat = /^\/api\/conversations\/(\d+)$/.exec(path)?.[1], id = Number(chat);
  const answers = hostAnswers.filter(entry => entry.paths.includes(path)).map(entry => entry.at);
  if (chat === undefined) return JSON.stringify([waiting.filter(edit => edit.kind === "chat.update" || edit.kind === "chat.delete").map(edit => [edit.id, edit.fields, edit.asks ?? null]), answers]);
  return JSON.stringify([waiting.filter(edit => edit.kind === "chat.update" && edit.item === chat || edit.kind === "card.answer" && edit.fields.chat === id)
    .map(edit => [edit.id, edit.fields]), answers,
  [...cardNotes].filter(([, note]) => note.chat === id).map(([card, note]) => [card, note.answer ?? null]), cardsKeptIn(id)]);
}
/** 3d: the chat list or a chat as shown from a read made at `at`, kept by its rows or blocks with that read. */
function drawRead(path: string, body: Fields, at: number) {
  const chat = /^\/api\/conversations\/(\d+)$/.exec(path)?.[1], next = chat === undefined ? listShown(body, at) : chatShown(Number(chat), body, at);
  const key = next[chat === undefined ? "items" : "blocks"];
  if (key && typeof key === "object") reads.set(key, { path, body, at, drawn: drawnOf(path) });
  return next;
}
/** 3d: the chat list the page shows (by its rows) drawn again over the read it came from, when what waits for it or the Host's answers changed since it was
 * drawn; undefined when they didn't, or the rows aren't a read's (the page changed them since). Nothing is read. */
export function chatsAgain<T>(rows: unknown): T[] | undefined {
  const read = rows && typeof rows === "object" ? reads.get(rows) : undefined;
  if (!read || read.drawn === drawnOf(read.path)) return undefined;
  return drawRead(read.path, read.body, read.at).items as T[];
}
/** 3c, 3d: the same for the chat the page shows (by its blocks): its summary, its blocks and the card it waits on, drawn again over the read they came from. */
export function chatAgain<T>(view: { blocks?: unknown }): T | undefined {
  const read = view.blocks && typeof view.blocks === "object" ? reads.get(view.blocks) : undefined;
  if (!read || read.drawn === drawnOf(read.path)) return undefined;
  return drawRead(read.path, read.body, read.at) as unknown as T;
}
/** `given`: 3d, cards answered here that the Host gave since the read, by id, with their answers. */
function cardsShown(chat: number, view: Fields, given: readonly (readonly [string, string])[] = []) {
  const waiting = on ? current().filter(edit => edit.kind === "card.answer" && edit.fields.chat === chat) : [];
  const noted = [...cardNotes].filter(([, note]) => note.chat === chat);
  if (!waiting.length && !given.length && !noted.length || !Array.isArray(view.blocks)) return view;
  const answers = new Map<string, { answer: string; waits?: true }>([...given.map(([card, answer]) => [card, { answer }] as const),
    ...waiting.map(edit => [String(edit.fields.card), { answer: text(edit.fields.answer) ?? (record(edit.fields.values) ? "Submitted" : "Cancelled"), waits: true as const }] as const)]);
  const blocks = view.blocks.map((block: unknown) => {
    const kind = record(block) && record(block.kind) && block.kind.type === "confirm" ? block.kind : undefined;
    const edit = kind && typeof kind.promptId === "string" ? answers.get(kind.promptId) : undefined;
    if (edit) {
      const { promptId: _, ...rest } = kind!;
      return { ...block as Fields, kind: { ...rest, answer: edit.answer, ...edit.waits ? { answerWaits: machine } : {} } };
    }
    const ids = kind && Array.isArray(kind.cards) ? kind.cards : [];
    const note = noted.find(([card]) => ids.includes(card));
    if (!note) return block;
    return { ...block as Fields, kind: { ...kind, answerNote: { card: note[0], ...note[1].answer === undefined ? {} : { answer: note[1].answer } } } };
  });
  const { pendingPrompt, ...rest } = view, answered = record(pendingPrompt) && answers.has(String(pendingPrompt.id));
  return { ...rest, blocks, ...pendingPrompt !== undefined && !answered ? { pendingPrompt } : {} };
}
/** The revision memory shows while a change to it waits (undefined: none waits). */
const memoryRevision = (edit: Edit | undefined) => edit && `offline:${edit.id}:${edit.version ?? 0}`;
const text = (value: unknown) => typeof value === "string" ? value : undefined;
/** A new to-do's fields: its title, and its notes and reminder time when it has them. */
function newTodo(body: Fields): Fields | undefined {
  const title = text(body.title)?.trim(), timing = timingOf(body);
  if (!title || !timing || Object.keys(body).some(key => !["title", "notes", "dueAt", "timeZone", "localDueAt"].includes(key))) return undefined;
  const notes = text(body.notes) ?? "";
  return { title, ...notes ? { notes } : {}, ...timing.dueAt ? timing : {} };
}
function newGoal(body: Fields): Fields | undefined {
  const title = text(body.title)?.trim(), outcome = text(body.outcome)?.trim(), notes = text(body.notes) ?? "";
  if (!title || !outcome || Object.keys(body).some(key => !["title", "outcome", "notes"].includes(key))) return undefined;
  return { title, outcome, ...notes ? { notes } : {} };
}
/** A reminder's time as the page sends it: an instant, or (with planning) a local time in this device's zone, which is its instant here. */
function timingOf(body: Fields): { dueAt: string | null; timeZone: string | null } | undefined {
  const local = text(body.localDueAt), zone = body.timeZone === null ? null : text(body.timeZone);
  if (local !== undefined) {
    if (zone !== Intl.DateTimeFormat().resolvedOptions().timeZone || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) || !Number.isFinite(Date.parse(local))) return undefined;
    return { dueAt: new Date(local).toISOString(), timeZone: zone };
  }
  if (body.dueAt === undefined && body.timeZone === undefined) return { dueAt: null, timeZone: null };
  const dueAt = body.dueAt === null ? null : text(body.dueAt);
  return dueAt === undefined || zone === undefined || (dueAt === null) !== (zone === null) ? undefined : { dueAt: dueAt && new Date(dueAt).toISOString(), timeZone: zone };
}
/** A change to a to-do or goal as shown: the fields it changes (title, done, a to-do's reminder time, a goal's outcome), or the item when it changes
 * nothing. Anything else it would change (notes, links) waits for the Host. */
async function update(todo: boolean, id: string, body: Fields): Promise<{ kind: Kind; fields: Fields; name: string } | { unchanged: unknown } | undefined> {
  const revision = body.expectedRevision, item = await shownItem(todo, id) as Fields | undefined;
  if (!item || !Number.isSafeInteger(revision) || (revision as number) < 1) return undefined;
  const fields: Fields = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "expectedRevision" || ["dueAt", "timeZone", "localDueAt"].includes(key) && todo) continue;
    const same = JSON.stringify(key === "title" || key === "outcome" ? text(value)?.trim() : value) === JSON.stringify(item[key]);
    if (same) continue;
    if (key === "completed" && typeof value === "boolean" || key === "title" && text(value)?.trim() || key === "outcome" && !todo && text(value)?.trim()) fields[key] = typeof value === "string" ? value.trim() : value;
    else return undefined;
  }
  if (todo && ["dueAt", "timeZone", "localDueAt"].some(key => key in body)) {
    const timing = timingOf(body);
    if (!timing) return undefined;
    if (timing.dueAt !== item.dueAt || timing.timeZone !== item.timeZone) Object.assign(fields, timing);
  }
  return Object.keys(fields).length ? { kind: todo ? "todo.update" : "goal.update", fields, name: text(fields.title) ?? String(item.title) } : { unchanged: item };
}
/** A to-do or goal as this page shows it: as last read, with the changes waiting. */
async function shownItem(todo: boolean, id: string) {
  const path = todo ? "/api/todos" : "/api/goals", read = await keptRead<Fields>(path);
  const list = read && shown(path, read) as { todos?: Fields[]; goals?: Fields[] };
  return (todo ? list?.todos : list?.goals)?.find(item => item.id === id);
}

function createdTodo(edit: Edit): Todo {
  const dueAt = text(edit.fields.dueAt) ?? null;
  return { id: edit.id, title: String(edit.fields.title), notes: text(edit.fields.notes) ?? "", completed: false, dueAt, timeZone: text(edit.fields.timeZone) ?? null,
    revision: 1, reminder: dueAt ? "pending" : null, reminderQueuedAt: null, createdAt: iso(edit.at), updatedAt: iso(edit.at) };
}
function createdGoal(edit: Edit): Goal {
  const notes = text(edit.fields.notes) ?? "", first = notes.split("\n").map(line => line.trim()).find(Boolean) ?? "";
  return { id: edit.id, title: String(edit.fields.title), outcome: String(edit.fields.outcome), notes, category: null, todoIds: [],
    activity: [{ at: iso(edit.at), kind: "created", headline: "", detail: first.slice(0, 500) }], completed: false, completedAt: null, revision: 1,
    createdAt: iso(edit.at), updatedAt: iso(edit.at) };
}
/** A change to a to-do as the Host makes it: done cancels its reminder, a new time sets one. */
function changedTodo(todo: Todo, edit: Edit): Todo {
  const next: Todo = { ...todo, ...edit.fields as Partial<Todo>, updatedAt: iso(edit.at) };
  const rescheduled = next.dueAt !== todo.dueAt || next.timeZone !== todo.timeZone;
  if (next.completed || rescheduled) { next.reminder = !next.completed && next.dueAt !== null ? "pending" : null; next.reminderQueuedAt = null; }
  if (rescheduled && todo.plannedFor !== undefined) next.plannedFor = next.dueAt === null ? todo.plannedFor : null;
  return next;
}
const changedGoal = (goal: Goal, edit: Edit): Goal => {
  const next: Goal = { ...goal, ...edit.fields as Partial<Goal>, updatedAt: iso(edit.at) };
  return { ...next, completedAt: next.completed ? goal.completedAt ?? iso(edit.at) : null };
};
/** What a read of to-dos or goals answers, with the changes waiting applied in order: new ones added, changed ones as changed. Memory (3b): the last text
 * waiting. The chat list and a chat (3c, 3d): with what waits for them, kept with the read they came from. */
function shown(path: string, body: unknown, live = false): unknown {
  if ((path === "/api/conversations" || /^\/api\/conversations\/\d+$/.test(path)) && record(body)) {
    // 3d: the Host's own answer has what it answered about changes before it; a read kept here is older than any of them still kept.
    const at = live ? Date.now() : 0;
    if (live && hostAnswers.some(entry => entry.at < at && entry.paths.includes(path))) {
      hostAnswers = hostAnswers.flatMap(entry => entry.at >= at || !entry.paths.includes(path) ? [entry] : entry.paths.length > 1 ? [{ ...entry, paths: entry.paths.filter(other => other !== path) }] : []);
    }
    return drawRead(path, body, at);
  }
  if (!record(body)) return body;
  const waiting = on ? current() : [];
  if (path === "/api/review") {
    const last = waiting.findLast(edit => edit.kind === "memory.text");
    return last && record(body.memory) ? { ...body, memory: { ...body.memory, text: last.fields.text, revision: memoryRevision(last) } } : body;
  }
  const list = /^\/api\/(todos|goals)$/.exec(path)?.[1], one = /^\/api\/(todos|goals)\/([0-9a-f-]{36})$/.exec(path);
  const kind = list ?? one?.[1];
  if (!kind) return body;
  const todo = kind === "todos", prefix = todo ? "todo." : "goal.", own = todo ? "/api/todos" : "/api/goals";
  // 3e: the Host's own answer to a read of the list has what it answered about changes before it.
  const at = live && list ? Date.now() : 0;
  if (at) itemAnswers = itemAnswers.filter(entry => entry.path !== own || entry.at >= at);
  const since = itemAnswers.filter(entry => entry.path === own && entry.at > at), mine = waiting.filter(edit => edit.kind.startsWith(prefix));
  if (!mine.length && !since.length) return body;
  const newer = (answered: Fields, item: Fields) => Number(answered.revision) >= Number(item.revision) ? answered : item;
  const apply = (items: Fields[]) => {
    let next = items;
    for (const entry of since) next = entry.gone ? next.filter(item => item.id !== entry.id) : next.map(item => item.id === entry.id && entry.item ? newer(entry.item, item) : item);
    for (const edit of mine) {
      if (edit.kind.endsWith(".create")) {
        if (!next.some(item => item.id === edit.id)) next = todo ? [...next, createdTodo(edit)] : [createdGoal(edit), ...next];
      // 3e: deleted here, it goes; one the Host asks about stays, as the Host had it when it asked (or as read since).
      } else if (edit.kind.endsWith(".delete")) {
        next = edit.asks ? next.map(item => item.id === edit.item ? newer(edit.asks!, item) : item) : next.filter(item => item.id !== edit.item);
      } else next = next.map(item => item.id !== edit.item ? item : todo ? changedTodo(item as Todo, edit) : changedGoal(item as unknown as Goal, edit));
    }
    return next;
  };
  if (one) return apply([body]).find(item => item.id === one[2]) ?? body;
  const items = body[kind];
  return Array.isArray(items) ? { ...body, [kind]: apply(items as Fields[]) } : body;
}

let flushing = false, retry: ReturnType<typeof setTimeout> | undefined, backoff = 5_000;
/** The Host is back: the changes waiting go in order, one at a time (one tab at a time), and one leaves the list only on the Host's own word about it, whatever
 * that is: its answer naming the change and what it did, or that it can't read it (400, invalid_change: refused). Anything else (the connection, the Host busy, a relay or a
 * proxy that won't take it, an answer that isn't about it) and it stays and goes again later: its id keeps the Host from applying it twice. What was changed on a to-do or goal made here goes to the one the Host made, and what was made on a change the Host applied as it was
 * goes on the revision that change made. A change the Host couldn't make is said once for its item (by the name it last showed here); an item that's gone
 * takes the rest of its changes with it. */
export async function flushEdits() {
  // Decision 0107 (2d-3): nothing goes while the app's viewer shows a kept page (its questions would be under it); it goes once the viewer closes.
  if (!on || spacesOffered && keptViewerOpen()) return;
  await loading;
  if (!edits.some(goes)) return;
  if (navigator.locks) await navigator.locks.request("ox.offlineEdits.send", { ifAvailable: true }, async lock => { if (lock) await send(); });
  else await send();
}
/** 3e: what goes to the Host: everything but a delete it asks about, which waits for the person (another workspace's goes, to be dropped). */
const goes = (edit: Edit) => !edit.asks || edit.workspace !== copyWorkspace();
function memoryNotice(answer: Answer) {
  if (!answer.file) return answer.review ? "editMemoryKept" : answer.removed ? "editMemoryKeptRemoved" : undefined;
  if ((answer.parts ?? 1) > 1) return answer.cut ? "editMemoryCutFiles" : "editMemoryFiles";
  return answer.cut ? "editMemoryCutFile" : "editMemoryFile";
}
async function send() {
  if (flushing) return;
  flushing = true;
  clearTimeout(retry);
  const run = generation, told = new Set<string>();
  let again = false;
  try {
    await load();
    for (let edit: Edit | undefined = edits.find(goes); edit && on && run === generation; edit = edits.find(goes)) {
      let answer: Answer | undefined;
      // 3b: before a memory change first leaves this device, it's marked as maybe gone (kept across a reload), so no later save joins it; what goes is it as
      // marked (a save in another tab may have joined it just before). It's marked only when it can leave, and unmarked if it didn't. 3e: a to-do or goal
      // made here too, so deleting it then can't take back one the Host may have made (its answer lost). Decision 0107 (2d-3): a kept page's save too, so
      // none joins it once it may have gone.
      let marked = false;
      if ((edit.kind === "memory.text" || edit.kind === "space.write" || edit.kind.endsWith(".create")) && !edit.sent && edit.workspace === copyWorkspace()) {
        if (!reachable()) { again = true; break; }
        const id = edit.id;
        await save(list => list.map(other => other.id === id ? { ...other, sent: true } : other));
        edit = edits.find(other => other.id === id);
        if (!edit) continue;
        marked = true;
      }
      if (edit.workspace === copyWorkspace()) {
        try {
          const reply = await api<unknown>("/api/changes/apply", { method: "POST", json: { id: edit.id, kind: edit.kind, ...edit.item ? { item: edit.item, revision: edit.revision } : {},
            at: edit.at, fields: edit.fields } });
          if (!record(reply) || reply.id !== edit.id || !results.includes(reply.result)) { again = true; break; }
          answer = reply as Answer;
        } catch (error) {
          if (marked && error instanceof HostAwayError) {
            const id = edit.id;
            await save(list => list.map(other => other.id === id ? (({ sent: _, ...rest }) => rest)(other) : other));
          }
          // Only the Host's word that it can't read the change (400, invalid_change) means it never will be taken. This device unknown to it (401) stays,
          // and goes with the copy when it's wiped.
          if (edit.kind === "space.write" && error instanceof APIError && error.status === 409 && error.code === "conflict") {
            answer = { id: edit.id, result: "asks", reason: "conflict" };
          } else if (error instanceof APIError && error.status === 400 && error.code === "invalid_change") answer = { id: edit.id, result: "refused" };
          else { again = true; break; }
        }
      }
      if (run !== generation) return;
      // Decision 0107 (2d-3): a kept page's save the Host took: the slot as the Host answered it is kept before the change and what it showed go (otherwise it
      // stays, and goes again: the Host answers it the same).
      if (edit.kind === "space.write" && answer?.result === "applied" && record(answer.snapshot)
        && !await keepSlotRead(String(edit.item), String(edit.fields.slot), answer.snapshot).catch(() => false)) {
        again = true;
        break;
      }
      const item = edit.item ?? edit.id, name = edits.findLast(other => (other.item ?? other.id) === item)?.name ?? edit.name;
      // 3d (and 3c): what the Host now has, drawn over what was read before its answer, until the page reads again.
      if (edit.kind === "chat.update" && (answer?.result === "applied" || answer?.result === "merged") && record(answer.item)) heardAnswer({ chat: Number(edit.item), summary: answer.item });
      if (edit.kind === "chat.update" && answer?.result === "gone") heardAnswer({ chat: Number(edit.item), gone: true });
      if (edit.kind === "card.answer" && answer?.result === "applied") {
        heardAnswer({ chat: Number(edit.fields.chat), card: String(edit.fields.card), answer: text(edit.fields.answer) ?? (record(edit.fields.values) ? "Submitted" : "Cancelled") });
      }
      // 3e: a chat deleted (here or elsewhere) goes; one the Host asks about, or archived there since (refused), shows as the Host has it (an archived one
      // leaves Side chats). A to-do or goal: as the Host now has it, or gone.
      const deleted = edit.kind.endsWith(".delete") && (answer?.result === "applied" || answer?.result === "gone");
      if (edit.kind === "chat.delete" && deleted) heardAnswer({ chat: Number(edit.item), gone: true });
      if (edit.kind === "chat.delete" && (answer?.result === "asks" || answer?.result === "refused") && record(answer.item)) heardAnswer({ chat: Number(edit.item), summary: answer.item });
      const list = edit.kind.startsWith("todo.") ? "/api/todos" : edit.kind.startsWith("goal.") ? "/api/goals" : undefined;
      if (list && edit.item && (deleted || answer?.result === "gone")) heardItem({ path: list, id: edit.item, gone: true });
      else if (list && edit.item && record(answer?.item) && ["applied", "merged", "asks"].includes(answer!.result)) heardItem({ path: list, id: edit.item, item: answer!.item });
      await settle(edit, answer);
      if (edit.kind === "space.write" && answer?.reason === "conflict" && ![...askViews].some(view => view.space === item && view.element.isConnected)) {
        const id = edit.id;
        toast(conflictLine(edit), "info", undefined, { icon: "warning", linger: 8_000, action: { label: t("keptReviewDraft"), run: () => void reviewDraft(id).catch(failed) } });
      }
      // 3e: a delete the Host found gone was made elsewhere: nothing to say.
      if ((answer?.result === "gone" && !edit.kind.endsWith(".delete") || answer?.result === "refused") && !told.has(item)) {
        told.add(item);
        // 3d: a chat no longer on the Host (deleted, or replaced by a message edited and run again), by the title it showed here (as written, while the
        // words around it are spaced). 3e: a chat deleted here and archived on the Host since isn't deleted, and is in Archived chats.
        // Decision 0107 (2d-3): a kept page's save its Space can't take any more, or that the person's rules on the Host block.
        const archived = edit.kind === "chat.delete" && answer.result === "refused" && record(answer.item) && answer.item.archived === true, space = edit.kind === "space.write";
        const said = answer.result === "gone" ? space ? "keptWriteGone" : edit.kind === "chat.update" ? "editChatGone" : "editGone" : archived ? "editChatArchived"
          : space && answer.blocked === true ? "keptWriteBlocked" : edit.kind === "card.answer" ? "editCardRefused" : "editRefused";
        toast(said === "editChatGone" || said === "editChatArchived" || said === "keptWriteGone" || said === "keptWriteBlocked"
          ? spacedLatin(t(said, { title: "\u0000", machine: t(machine === "mac" ? "connMachineMac" : "connMachineComputer") })).replace("\u0000", () => name)
          : t(said, { title: name }), "error");
      }
      // 3c: the card no longer waited: said at the card, once.
      if (answer?.result === "ended" && edit.kind === "card.answer") {
        cardNotes.set(String(edit.fields.card), { chat: Number(edit.fields.chat), ...typeof answer.answer === "string" ? { answer: answer.answer } : {} });
      }
      // 3b: memory changed on the Host meanwhile, said once: the lines changed here went to Review; or, Review full, the whole text to a file, which opens; or
      // (with neither) those removed here are still there. With none of these, the Host had them all, and there's nothing to say.
      const kept = answer?.result === "kept" ? memoryNotice(answer) : undefined;
      if (kept && !told.has(kept)) {
        told.add(kept);
        const file = answer!.file, words = { machine: t(machine === "mac" ? "connMachineMac" : "connMachineComputer"), name: file?.split("/").at(-1) ?? "", count: answer!.parts ?? 1 };
        toast(spacedLatin(t(kept, words)), "info", undefined, file ? { action: { label: t("open"), run: () => openFile(file) }, linger: 8_000 }
          : kept === "editMemoryKept" ? { action: { label: t("editMemoryOpen"), run: () => { location.hash = "#/memory/suggestions"; } }, linger: 6_000 } : { linger: 6_000 });
      }
      changed();
    }
  } catch { again = true; }
  finally { flushing = false; }
  if (run !== generation) return;
  if (again && current().some(goes)) { retry = setTimeout(() => void flushEdits(), backoff); backoff = Math.min(backoff * 2, 60_000); }
  else backoff = 5_000;
  changed();
}
async function settle(edit: Edit, answer: Answer | undefined) {
  // 3e: a delete the Host asks about stays, with the item as the Host has it, until the person answers. Decision 0107 (2d-3): a kept page's save too, with what
  // the Host asked.
  const asks = edit.fromConflict && (answer?.result === "gone" || answer?.result === "refused") ? { reason: "conflict" }
    : answer?.result !== "asks" ? undefined : edit.kind === "space.write" ? spaceAsked(answer) : edit.kind.endsWith(".delete") && record(answer.item) ? answer.item : undefined;
  if (asks) {
    await save(list => list.map(other => other.id === edit.id ? { ...other, asks } : other));
    return;
  }
  const made = edit.kind.endsWith(".create") && answer?.result === "applied" ? answer.item : undefined;
  const moved = edit.kind.endsWith(".update") && answer?.result === "applied" && answer.item?.revision === edit.revision! + 1 ? answer.item.revision : undefined;
  // A kept page's save takes only itself (another slot's of its Space stands on its own).
  const gone = edit.kind !== "space.write" && (answer?.result === "gone" || edit.kind.endsWith(".delete") && answer?.result === "applied") ? edit.item : undefined;
  await save(list => list.filter(other => other.id !== edit.id && (gone === undefined || other.item !== gone)).flatMap(other => {
    if (edit.kind.endsWith(".create") && other.item === edit.id) return made ? [{ ...other, item: made.id }] : [];
    if (moved !== undefined && other.item === edit.item && other.revision === edit.revision) return [{ ...other, revision: moved }];
    return [other];
  }));
}

/** Decision 0105 (3b): memory saved (or cleared) from what shows while a change to it waits goes the same way, the Host there or not: it joins that change, or
 * follows it, and goes once that's answered. Sent to the Host, a revision it never gave would be refused as changed. */
async function queued(path: string, method: string, body: unknown): Promise<unknown> {
  if (!on) return undefined;
  // 3e: deleted again while the Host asks about its delete, the Host there or not: delete it anyway, through what waits (so nothing asking is left behind).
  const deleting = method === "DELETE" ? /^\/api\/(?:todos|goals)\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? /^\/api\/conversations\/(\d+)$/.exec(path)?.[1] : undefined;
  if (deleting && askingDelete(deleting)) { await answerDelete(deleting, true); return { deleted: true }; }
  if (path !== "/api/review/memory" || method !== "PUT" || !record(body) || !String(body.expectedSourceRevision).startsWith("offline:")) return undefined;
  await loading;
  const kept = await captureMemory(body).catch(() => undefined);
  if (kept === undefined) throw new APIError(409, "This document changed. Reload before saving.");
  if (reachable()) void flushEdits();
  return kept;
}

/** Decision 0107 (2d-3): a kept Space page's saves may wait here: the Host's settings offer it, and this device keeps Space pages. */
const spacesOn = () => on && spacesOffered && keptPagesOffered();
const machineName = () => t(machine === "mac" ? "connMachineMac" : "connMachineComputer");
/** The change waiting for a Space's slot (one at most). */
const spaceWrite = (space: string, slot: unknown) => on ? current().find(edit => edit.kind === "space.write" && edit.item === space && edit.fields.slot === slot) : undefined;
/** The revision a kept page sees of a slot while its change waits: a token of this device's, new with each save. */
const spaceToken = (edit: Edit) => `pending:${edit.id}:${edit.version ?? 1}`;
/** A Space's slot as its kept page reads it (from the copy, as the page's own reads are answered). */
const keptSlot = async (space: string, slot: string) => (await keptPageAnswer("", space, "ox.space.data.read", { slot }).catch(() => undefined))?.value as Fields | undefined;
/** A slot's snapshot as kept, with the change waiting for it: the data it saves, its token, and that it waits. */
const spaceShown = (kept: Fields, edit: Edit): Fields => ({ ...kept, sourceRevision: spaceToken(edit), revision: Number(kept.revision ?? 0) + (edit.version ?? 1),
  data: edit.fields.data, updatedAt: iso(edit.at), source: { kind: "owner", submissionId: edit.requests?.at(-1)?.id ?? edit.id }, pending: true });
/** What the Host asked about a kept page's save, as kept with it. */
const spaceAsked = (answer: Answer): SpaceAsks => ({ reason: answer.reason === "changed" || answer.reason === "conflict" ? answer.reason : "permission", ...typeof answer.digest === "string" ? { digest: answer.digest } : {},
  ...typeof answer.revision === "string" ? { revision: answer.revision } : {}, ...record(answer.snapshot) ? { snapshot: answer.snapshot } : {} });
/** What a kept page is answered, in the shape the Host answers its calls. */
const pageError = (code: string, message: string, recovery = "Inspect the current state and function help before retrying."): KeptResult => ({ ok: false, error: { code, message, recovery } });
const needsHost = (message = keptNeedsHost()): KeptResult => ({ ok: false, error: { code: "needs_host", message, recovery: "" } });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Notes and a checklist, as a Space's slot takes them. */
const spaceNotes = (value: unknown): value is SpaceNotes => record(value) && Object.keys(value).length === 2 && typeof value.notes === "string" && value.notes.length <= 32_000
  && Array.isArray(value.items) && value.items.length <= 200 && value.items.every(item => record(item) && Object.keys(item).length === 3 && typeof item.id === "string"
    && uuid.test(item.id) && typeof item.text === "string" && item.text.length >= 1 && item.text.length <= 500 && typeof item.checked === "boolean")
  && new Set(value.items.map(item => (item as Fields).id)).size === value.items.length;
/** The fingerprint of what a request saves, as the Host's receipts keep it: a repeated request with other data is another's. */
async function notesPrint(data: Fields) {
  const items = (data.items as Fields[]).map(({ id, text, checked }) => ({ id, text, checked }));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify({ notes: data.notes, items })));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
const unchanged = new Error("Unchanged");
/** Decision 0107 (2d-3): a kept page's save (`ox.space.data.write`), only while the Host can't be reached, and only where it could go: a slot its page reads
 * from the copy, granted readWrite, its writes not blocked when last read (`writable`); otherwise as the Host would answer (it needs the Host, or isn't
 * allowed). Checked as the Host checks a save: on the revision the slot has here (the Host's, then each save's token), a request repeated with the same data
 * answered the same, with other data refused. One change per Space and slot, made on the Host's revision before the first save (`base`), with what it was
 * made for; a save replaces its data until it may have gone, and after that (until the Host answers it) a save on that slot needs the Host. */
async function keptSave(space: string, args: unknown): Promise<KeptResult> {
  if (reachable()) return needsHost();
  const input: Fields = record(args) ? args : {}, { slot, data, sourceRevision: base, requestId: request } = input;
  if (typeof input.purpose !== "string" || !input.purpose || input.purpose.length > 240 || typeof slot !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(slot)
    || typeof base !== "string" || !base || base.length > 200 || typeof request !== "string" || !uuid.test(request) || !spaceNotes(data)) {
    return pageError("invalid_argument", "Send the slot, the revision last read, a new request id, and the notes and checklist to save.");
  }
  const workspace = copyWorkspace(), read = await keptSpaceRead(space).catch(() => undefined) as Fields | undefined, kept = await keptSlot(space, slot);
  if (workspace === undefined || !read || !kept || typeof kept.sourceRevision !== "string" || !Array.isArray(read.readable) || !read.readable.includes(slot)
    || !Array.isArray(read.writable)) return needsHost();
  const grant = (Array.isArray(read.dataGrants) ? read.dataGrants : []).find(item => record(item) && item.slot === slot) as Fields | undefined;
  if (!read.writable.includes(slot) || grant?.access !== "readWrite") return pageError("permission_denied", t("keptWriteRefused"));
  if (typeof grant.id !== "string" || typeof grant.fileId !== "string" || typeof grant.entrySha256 !== "string") return needsHost();
  const provenance = { page: grant.entrySha256, grant: grant.id, file: grant.fileId }, revision = kept.sourceRevision, name = text(read.name) || t("librarySpaceKind");
  const print = await notesPrint(data as Fields), at = Date.now() + (offset ?? 0);
  let answer = needsHost();
  try {
    await save(list => {
      const index = list.findIndex(edit => edit.kind === "space.write" && edit.item === space && edit.fields.slot === slot && edit.workspace === workspace);
      const edit = index < 0 ? undefined : list[index]!, repeat = edit?.requests?.find(earlier => earlier.id === request);
      if (edit && repeat) {
        answer = repeat.data === print && repeat.base === base ? { ok: true, value: { inputApplied: repeat.version === (edit.version ?? 1), historical: true, snapshot: spaceShown(kept, edit) } }
          : pageError("conflict", "This request belongs to different Space input. It was not replayed.");
        throw unchanged;
      }
      if (edit?.sent || edit?.asks) { answer = needsHost(spacedLatin(t("keptEarlierWaits", { machine: machineName() }))); throw unchanged; }
      if (base !== (edit ? spaceToken(edit) : revision)) { answer = pageError("conflict", "The original Space data changed. Read the current source before saving again."); throw unchanged; }
      const version = (edit?.version ?? 0) + 1, requests = [...edit?.requests ?? [], { id: request, data: print, base, version }].slice(-100);
      const next: Edit = edit ? { ...edit, at, fields: { ...edit.fields, data }, version, requests }
        : { id: crypto.randomUUID(), kind: "space.write", item: space, at, fields: { slot, data, base, ...provenance }, name, workspace, version, requests };
      answer = { ok: true, value: { inputApplied: true, historical: false, snapshot: spaceShown(kept, next) } };
      return edit ? list.map((other, place) => place === index ? next : other) : [...list, next];
    });
  } catch (error) { return error === unchanged ? answer : needsHost(); }
  changed();
  return answer;
}
/** Decision 0107 (2d-3): a kept page's read of a slot whose change waits here (`ox.space.data.read`): what it saved, over the slot as kept. Undefined for any
 * other read (answered from the copy as before). */
async function keptSaved(space: string, args: unknown): Promise<KeptResult | undefined> {
  const edit = spaceWrite(space, record(args) ? args.slot : undefined), kept = edit && await keptSlot(space, String(edit.fields.slot));
  return edit && kept ? { ok: true, value: spaceShown(kept, edit) } : undefined;
}
/** Decision 0107 (2d-3): the person's answer to the Host's question about a kept page's save. Allow: it goes again with the Host's digest, for this change
 * only; Use this change: it goes again on the revision the Host has now, with the person's Allow if they gave one (it isn't bound to the revision). Don't,
 * or Keep my Mac's: it goes from here (keeping the Mac's, the slot as the Host had it when it asked is kept first, as it was then: this isn't the Host
 * answering now). */
export async function answerSpaceWrite(id: string, yes: boolean) {
  const edit = on ? current().find(other => other.id === id && other.kind === "space.write" && other.asks) : undefined;
  if (!edit) return;
  const asks = edit.asks as SpaceAsks;
  if (asks.reason === "conflict") return;
  if (yes) {
    const next = asks.reason === "changed" ? { ...edit.fields, base: asks.revision } : { ...edit.fields, allow: asks.digest };
    await save(list => list.map(other => other.id === id ? (({ asks: _asks, ...rest }) => ({ ...rest, fields: next }))(other) : other));
  } else {
    if (asks.reason === "changed" && asks.snapshot) await keepSlotRead(String(edit.item), String(edit.fields.slot), asks.snapshot, true).catch(() => false);
    await save(list => edit.fromConflict ? list.map(other => other.id === id ? { ...other, asks: { reason: "conflict" } } : other) : list.filter(other => other.id !== id));
  }
  changed();
  if (yes && reachable()) void flushEdits();
}
const conflictLine = (edit: Edit) => t("keptDraftConflict", { title: "\u0000" }).replace("\u0000", () => edit.name);
const draftOf = (id: string) => on ? current().find(edit => edit.id === id && edit.kind === "space.write" && edit.asks?.reason === "conflict") : undefined;
async function reviewDraft(id: string) {
  const edit = draftOf(id);
  if (!edit?.item || !spaceNotes(edit.fields.data)) return;
  const { notes, items } = edit.fields.data;
  const body = h("textarea", { className: "field", rows: 6, readonly: true, "aria-label": t("keptReviewDraft"), "data-testid": "space-draft-text",
    value: [notes, ...items.map(item => `[${item.checked ? "x" : " "}] ${item.text}`)].filter(Boolean).join("\n") });
  const closeIfGone = () => { if (!draftOf(id)) body.closest("dialog")?.dispatchEvent(new Event("cancel")); };
  listeners.add(closeIfGone);
  const choice = await ask({ title: t("keptReviewDraft"), message: conflictLine(edit), body, testID: "space-draft",
    actions: [{ label: t("keptDraftResend"), value: "resend", primary: true }, { label: t("discard"), value: "discard", destructive: true }] })
    .finally(() => listeners.delete(closeIfGone));
  if (choice !== "resend" && choice !== "discard") return;
  if (choice === "discard" && !await ask({ title: t("discardChanges"), confirm: t("discard"), destructive: true, testID: "space-draft-discard" })) return;
  if (!draftOf(id)) return;
  await save(list => list.flatMap(other => {
    if (other.workspace !== edit.workspace || other.id !== id || other.asks?.reason !== "conflict") return [other];
    if (choice === "discard") return [];
    const { asks: _, fields: { allow: _allow, ...fields }, ...rest } = other;
    return [{ ...rest, id: crypto.randomUUID(), fields, fromConflict: true as const }];
  }));
  changed();
  if (choice === "resend") {
    location.hash = `#/spaces/${encodeURIComponent(edit.item)}`;
    if (reachable()) void flushEdits();
  }
}
/** Decision 0107 (2d-3): the Host's questions about a Space's kept saves, above its page in its Space (each drawn again as what waits changes; let go once it
 * has left the page). */
const askViews = new Set<{ element: HTMLElement; space: string; seen: boolean }>();
function spaceAsksView(space: string) {
  if (!spacesOffered) return null;
  const view = { element: h("div", { className: "space-asks", "data-testid": "space-asks", hidden: true }), space, seen: false };
  askViews.add(view);
  drawAsks(view);
  return view.element;
}
function drawAsks(view: { element: HTMLElement; space: string }) {
  const asking = on ? current().filter(edit => edit.kind === "space.write" && edit.item === view.space && edit.asks) : [];
  view.element.hidden = !asking.length;
  view.element.replaceChildren(...asking.map(edit => {
    const changedThere = (edit.asks as SpaceAsks).reason === "changed", slot = String(edit.fields.slot);
    if (edit.asks?.reason === "conflict") {
      const message = conflictLine(edit);
      if (location.hash === `#/spaces/${view.space}`) clearInfoToasts(message);
      return h("div", { className: "delete-asks", role: "group", "data-testid": `space-asks-${slot}` },
        h("span", { className: "delete-asks-line" }, message),
        h("button", { type: "button", className: "button large secondary", "data-testid": "space-asks-review",
          onclick: () => void reviewDraft(edit.id).catch(failed) }, t("keptReviewDraft")));
    }
    const line = spacedLatin(t(changedThere ? "keptAsksChanged" : "keptAsksAllow", { title: "\u0000", machine: machineName() })).replace("\u0000", () => edit.name);
    return h("div", { className: "delete-asks", role: "group", "data-testid": `space-asks-${slot}` }, h("span", { className: "delete-asks-line" }, line),
      h("div", { className: "delete-asks-actions" },
        h("button", { type: "button", className: "button primary small", "data-testid": changedThere ? "space-asks-use" : "space-asks-allow",
          onclick: () => void answerSpaceWrite(edit.id, true) }, t(changedThere ? "keptAsksUse" : "keptAsksAllowYes")),
        h("button", { type: "button", className: "button secondary small", "data-testid": changedThere ? "space-asks-keep" : "space-asks-deny",
          onclick: () => void answerSpaceWrite(edit.id, false) }, changedThere ? spacedLatin(t("keptAsksKeep", { machine: machineName() })) : t("keptAsksDeny"))));
  }));
}
keptWrites({
  on: spacesOn,
  call: async (space, name, args) => {
    if (!spacesOn()) return undefined;
    await loading;
    return name === "ox.space.data.write" ? await keptSave(space, args) : name === "ox.space.data.read" ? await keptSaved(space, args) : undefined;
  },
  waiting: space => spacesOn() ? current().filter(edit => edit.kind === "space.write" && edit.item === space && !edit.asks).length : 0,
  asks: spaceAsksView,
  closed: () => { if (spacesOn() && reachable()) void flushEdits(); },
});
listeners.add(() => {
  keptWritesChanged();
  for (const view of askViews) {
    if (view.element.isConnected) view.seen = true;
    else if (view.seen) { askViews.delete(view); continue; }
    drawAsks(view);
  }
});

useEdits({ capture, queued, shown, clock });

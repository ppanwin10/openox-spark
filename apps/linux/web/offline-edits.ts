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
 * where it's the latest. The chat list and the chat the page shows are drawn again over the reads they came from as what waits changes, with no new read. */
import type { Goal, Todo } from "@openox/agent/linux";
import { api, APIError, keptRead, toast, useEdits } from "./client";
import { HostAwayError } from "./connection";
import { openFile } from "./file-viewer";
import { spacedLatin, t } from "./i18n";
import { copyHolds, copyOn, copyPossible, copyWorkspace, offlineStart, onCopyWiped, readEdits, writeEdits } from "./offline-copy";

type Kind = "todo.create" | "todo.update" | "goal.create" | "goal.update" | "memory.text" | "card.answer" | "chat.update";
/** `item`: 3d, for a chat, its id. `name`: the item's title as it showed once changed, to name it if the change can't be made. 3b: `sent`, a memory change
 * that may have reached the Host (marked before it's first sent), which a later save doesn't join; `version`, how often a save joined it (in its revision, so
 * an older sheet is noticed). */
type Edit = { id: string; kind: Kind; item?: string; revision?: number; at: number; fields: Record<string, unknown>; name: string; workspace: string; sent?: true; version?: number };
type Stored = { version: 1; offset?: number; edits: Edit[] };
/** 3b: `review`, how many lines of memory went to Review; `removed`, how many removed here the Host still has; `file`, the Profile file holding the text when
 * Review couldn't take its lines (the first of `parts`). 3c: `answer`, how a card that no longer waited was answered (none: it had ended). 3d: `item`, for a
 * chat, its summary as the Host now has it. */
type Answer = { id: string; result: "applied" | "merged" | "gone" | "refused" | "kept" | "ended"; item?: Fields & { id: string; revision: number }; review?: number;
  removed?: number; file?: string; parts?: number; answer?: string };
const results: readonly unknown[] = ["applied", "merged", "gone", "refused", "kept", "ended"];
type Fields = Record<string, unknown>;

/** The Host's gate, with a copy this page keeps. 3b: whether its settings offer memory too (`memoryOffered`), and its kind of machine. 3c: cards too. 3d: chats. */
let on = false, known = false, memoryOffered = false, cardsOffered = false, chatsOffered = false, machine: "mac" | "computer" = "mac";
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
export function setEditsEnabled(enabled: boolean, options: { memory?: boolean; cards?: boolean; chats?: boolean; machine?: "mac" | "computer" } = {}) {
  memoryOffered = options.memory === true;
  cardsOffered = options.cards === true;
  chatsOffered = options.chats === true;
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
  storedOffset = undefined;
  if (copyOn()) void writeEdits(null).catch(() => {});
  if (had) changed();
}
export const editsOn = () => on;
/** Settles once the changes waiting have been read from storage (as the page starts, they may still be on their way). */
export const editsReady = () => on && loading ? loading.catch(() => {}) : Promise.resolve();
/** The page redraws what shows the changes waiting (the pill, the To-dos and Goals pages). */
export function onEditsChanged(run: () => void) { listeners.add(run); }
export const editsWaiting = () => on ? current().length : 0;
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
/** A to-do or goal changed here (or made here) whose change hasn't reached the Host. */
export const waitingToSync = (id: string) => on && current().some(edit => edit.item === id || edit.kind.endsWith(".create") && edit.id === id);
/** 3d: a chat changed here (its title, pin, archive or recall) whose change hasn't reached the Host. */
export const chatWaiting = (id: number) => on && current().some(edit => edit.kind === "chat.update" && edit.item === String(id));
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
  const target = /^\/api\/(todos|goals)(?:\/([0-9a-f-]{36}))?$/.exec(path), workspace = copyWorkspace();
  if (!target || !record(body) || workspace === undefined) return undefined;
  const todo = target[1] === "todos", id = target[2];
  const made = (fields: Fields | undefined) => fields && { kind: (todo ? "todo.create" : "goal.create") as Kind, fields, name: String(fields.title) };
  const change = method === "POST" && !id ? made(todo ? newTodo(body) : newGoal(body)) : method === "PATCH" && id ? await update(todo, id, body) : undefined;
  if (!change) return undefined;
  if ("unchanged" in change) return change.unchanged;
  const edit: Edit = { id: crypto.randomUUID(), kind: change.kind, ...id ? { item: id, revision: body.expectedRevision as number } : {}, at: Date.now() + (offset ?? 0),
    fields: change.fields, name: change.name, workspace };
  await save(list => [...list, edit]);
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
  await save(list => [...list, { id: crypto.randomUUID(), kind: "chat.update", item: String(chat), at: Date.now() + (offset ?? 0), fields,
    name: text(fields.title) ?? (text(was.title) || t("untitled")), workspace } satisfies Edit]);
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
  const waiting = on ? current().filter(edit => edit.kind === "chat.update") : [], since = hostAnswers.filter(entry => entry.at > at && entry.paths.includes("/api/conversations"));
  if (!waiting.length && !since.length || !Array.isArray(body.items)) return body;
  let items = body.items as unknown[];
  for (const entry of since) items = entry.gone ? items.filter(item => !record(item) || item.id !== entry.chat)
    : items.map(item => record(item) && item.id === entry.chat ? { ...item, ...entry.summary } : item);
  const rows = items.map(item => record(item) ? changedChat(item, waiting) : item) as Fields[];
  if (since.length || waiting.some(edit => typeof edit.fields.favorite === "boolean")) {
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
  if (chat === undefined) return JSON.stringify([waiting.filter(edit => edit.kind === "chat.update").map(edit => [edit.id, edit.fields]), answers]);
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
  const waiting = on ? current() : [];
  if (!waiting.length || !record(body)) return body;
  if (path === "/api/review") {
    const last = waiting.findLast(edit => edit.kind === "memory.text");
    return last && record(body.memory) ? { ...body, memory: { ...body.memory, text: last.fields.text, revision: memoryRevision(last) } } : body;
  }
  const list = /^\/api\/(todos|goals)$/.exec(path)?.[1], one = /^\/api\/(todos|goals)\/([0-9a-f-]{36})$/.exec(path);
  const kind = list ?? one?.[1];
  if (!kind) return body;
  const todo = kind === "todos", prefix = todo ? "todo." : "goal.";
  const apply = (items: Fields[]) => {
    let next = items;
    for (const edit of waiting) {
      if (!edit.kind.startsWith(prefix)) continue;
      if (edit.kind.endsWith(".create")) {
        if (!next.some(item => item.id === edit.id)) next = todo ? [...next, createdTodo(edit)] : [createdGoal(edit), ...next];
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
  if (!on) return;
  await loading;
  if (!edits.length) return;
  if (navigator.locks) await navigator.locks.request("ox.offlineEdits.send", { ifAvailable: true }, async lock => { if (lock) await send(); });
  else await send();
}
async function send() {
  if (flushing) return;
  flushing = true;
  clearTimeout(retry);
  const run = generation, told = new Set<string>();
  let again = false;
  try {
    await load();
    for (let edit: Edit | undefined = edits[0]; edit && on && run === generation; edit = edits[0]) {
      let answer: Answer | undefined;
      // 3b: before a memory change first leaves this device, it's marked as maybe gone (kept across a reload), so no later save joins it; what goes is it as
      // marked (a save in another tab may have joined it just before). It's marked only when it can leave, and unmarked if it didn't.
      let marked = false;
      if (edit.kind === "memory.text" && !edit.sent && edit.workspace === copyWorkspace()) {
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
          if (!(error instanceof APIError) || error.status !== 400 || error.code !== "invalid_change") { again = true; break; }
          answer = { id: edit.id, result: "refused" };
        }
      }
      if (run !== generation) return;
      const item = edit.item ?? edit.id, name = edits.findLast(other => (other.item ?? other.id) === item)?.name ?? edit.name;
      // 3d (and 3c): what the Host now has, drawn over what was read before its answer, until the page reads again.
      if (edit.kind === "chat.update" && (answer?.result === "applied" || answer?.result === "merged") && record(answer.item)) heardAnswer({ chat: Number(edit.item), summary: answer.item });
      if (edit.kind === "chat.update" && answer?.result === "gone") heardAnswer({ chat: Number(edit.item), gone: true });
      if (edit.kind === "card.answer" && answer?.result === "applied") {
        heardAnswer({ chat: Number(edit.fields.chat), card: String(edit.fields.card), answer: text(edit.fields.answer) ?? (record(edit.fields.values) ? "Submitted" : "Cancelled") });
      }
      await settle(edit, answer);
      if ((answer?.result === "gone" || answer?.result === "refused") && !told.has(item)) {
        told.add(item);
        // 3d: a chat no longer on the Host (deleted, or replaced by a message edited and run again), by the title it showed here (as written, while the
        // words around it are spaced).
        const said = answer.result === "gone" ? edit.kind === "chat.update" ? "editChatGone" : "editGone" : edit.kind === "card.answer" ? "editCardRefused" : "editRefused";
        toast(said === "editChatGone" ? spacedLatin(t(said, { title: "\u0000", machine: t(machine === "mac" ? "connMachineMac" : "connMachineComputer") })).replace("\u0000", () => name)
          : t(said, { title: name }), "error");
      }
      // 3c: the card no longer waited: said at the card, once.
      if (answer?.result === "ended" && edit.kind === "card.answer") {
        cardNotes.set(String(edit.fields.card), { chat: Number(edit.fields.chat), ...typeof answer.answer === "string" ? { answer: answer.answer } : {} });
      }
      // 3b: memory changed on the Host meanwhile, said once: the lines changed here went to Review; or, Review full, the whole text to a file, which opens; or
      // (with neither) those removed here are still there. With none of these, the Host had them all, and there's nothing to say.
      const kept = answer?.result === "kept" ? answer.file ? (answer.parts ?? 1) > 1 ? "editMemoryFiles" : "editMemoryFile" : answer.review ? "editMemoryKept"
        : answer.removed ? "editMemoryKeptRemoved" : undefined : undefined;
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
  if (again && current().length) { retry = setTimeout(() => void flushEdits(), backoff); backoff = Math.min(backoff * 2, 60_000); }
  else backoff = 5_000;
  changed();
}
async function settle(edit: Edit, answer: Answer | undefined) {
  const made = edit.kind.endsWith(".create") && answer?.result === "applied" ? answer.item : undefined;
  const moved = edit.kind.endsWith(".update") && answer?.result === "applied" && answer.item?.revision === edit.revision! + 1 ? answer.item.revision : undefined;
  const gone = answer?.result === "gone" ? edit.item : undefined;
  await save(list => list.filter(other => other.id !== edit.id && (gone === undefined || other.item !== gone)).flatMap(other => {
    if (edit.kind.endsWith(".create") && other.item === edit.id) return made ? [{ ...other, item: made.id }] : [];
    if (moved !== undefined && other.item === edit.item && other.revision === edit.revision) return [{ ...other, revision: moved }];
    return [other];
  }));
}

/** Decision 0105 (3b): memory saved (or cleared) from what shows while a change to it waits goes the same way, the Host there or not: it joins that change, or
 * follows it, and goes once that's answered. Sent to the Host, a revision it never gave would be refused as changed. */
async function queued(path: string, method: string, body: unknown): Promise<unknown> {
  if (!on || path !== "/api/review/memory" || method !== "PUT" || !record(body) || !String(body.expectedSourceRevision).startsWith("offline:")) return undefined;
  await loading;
  const kept = await captureMemory(body).catch(() => undefined);
  if (kept === undefined) throw new APIError(409, "This document changed. Reload before saving.");
  if (reachable()) void flushEdits();
  return kept;
}

useEdits({ capture, queued, shown, clock });

// Decision 0083 (0068's round 13): a computer's side of a device joining it with its own data. Not on This iPhone.
// - GET    /api/combine                          available, the format version, whether this computer is empty (Move), its counts, who is combining now
// - POST   /api/combine/preview                  {manifest, device?} -> the preview (10 minutes): will be added, to review, already there, will run here,
//                                                stays on the device, never moves; the keys offered; the name question; the Tabs
// - POST   /api/combine/imports                  {preview, keys, name} -> an import, staging; one import at a time (409 naming the other device)
// - PUT    /api/combine/imports/:id/chats/:item   a chat's conversation package, staged (nothing is visible before the commit)
// - PUT    /api/combine/imports/:id/keys          {keys: [{provider, key}]}: only the chosen providers; kept in memory until the commit, never written or logged
// - GET    /api/combine/imports/:id               its state, what's still missing, and its receipt once committed
// - POST   /api/combine/imports/:id/commit        applies everything from a journal (a commit cut off by a restart completes at start), records each item made in
//                                                the import's ledger, adds the summary card to Main chat last, and answers with the receipt; again: the same receipt
// - POST   /api/combine/imports/:id/skip          {chats, keys}: what the device couldn't send (a chat it can't package, a key it can't read); listed as not moved
// - DELETE /api/combine/imports/:id               Cancel: staging is dropped; a commit that can't finish is rolled back (what changed since stays, as with Undo)
// - GET    /api/combine/imports                   the list for Data controls
// - POST   /api/combine/imports/:id/undo          {confirm} -> first what will be removed and what stays (changed since), then removes the rest as one unit; 7 days
// - GET    /api/combine/labels                    the goals an import added, for their "From iPhone" label while it can be undone (chats carry theirs)
// The imports are content (Data controls exports them and Reset clears them): vm/state/combine-imports.json. What's staged, with the device's manifest, is
// in vm/combine-staging/<import> (outside what Data controls reads, so a large chat can't hold it up) until the commit, Cancel, 24 hours or Reset.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OxError, type ImportedFrom } from "@openox/agent/linux";
import { appNavigationOf, readJSON, writeJSON, type AppNavigation } from "../config";
import { conversationPackageLimits, packageMessages, packageTitle, readConversationPackage } from "../conversation-package";
import { HTTPError, bodyBytes, json, payload } from "../http";
import { NewerVersion, ManifestError, combineVersion, fingerprintOf, goalKey, memoryLines, memorySuggestionLimit, normalize, previewMinutes, readManifest, stagingHours, todoKey, undoDays,
  type ChatItem, type GoalItem, type Manifest, type MemoryItem, type TodoItem } from "./combine-format";
import type { VMContext, VMFactory } from "./context";
import { contentState, resetSource, syncContentState } from "./content-state";

export const combineImportsPath = "vm/state/combine-imports.json";

const day = 86_400_000;
/** The largest manifest a preview reads: 20,000 items within the stores' own limits. */
const manifestBytes = 32 * 1_048_576;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
// Undoing and cancelling are recorded before anything is removed, so a restart in between finishes the removal rather than the commit.
type State = "staging" | "committing" | "committed" | "cancelled" | "undone" | "expired" | "undoing" | "cancelling";
type Ledger =
  | { kind: "chat"; source: string; fingerprint: string; conversation: number; title: string; lastActivity: number | null; main?: true }
  | { kind: "memory"; source: string; candidate: string; text: string }
  | { kind: "goal"; source: string; goal: string; revision: number; state: string; notes: { lines: number; hash: string } }
  | { kind: "todo"; source: string; todo: string; revision: number; reminder: boolean; state: string; due?: true }
  | { kind: "identity"; before: string; after: string }
  | { kind: "tabs"; before: AppNavigation | null; after: AppNavigation }
  | { kind: "key"; provider: string }
  | { kind: "card"; conversation: number; entry: number; card: Record<string, unknown> };
type Plan = { mode: "combine" | "move"; chats: string[]; memory: string[]; goals: string[]; todos: string[]; name: "computer" | "phone"; tabs: boolean; keys: string[];
  already: number; notMoved: { reason: string; count?: number }[]; kept: string[];
  /** What the device couldn't send: listed as not moved. */
  skip?: { chats: string[]; keys: string[] };
  /** Memory lines too long for a suggestion (the review's limit). */
  tooLong?: number;
  /** The device's reminders (its Todo IDs) that were still to come when it held them: only these are sent here. Unknown: those not yet due. */
  upcoming?: string[] };
type Receipt = { import: string; committedAt: number; undoUntil: number; added: { chats: number; goals: number; todos: number; reminders: number; keys: number };
  review: number; already: number; card: { conversation: number; entry: number } | null;
  /** The device's reminders (its Todo IDs): taken here (the device stops them for good), or left with the device (this computer couldn't take them). */
  reminders: { taken: string[]; left: string[] } };
type ImportRecord = {
  id: string; caller: string; device: Manifest["device"]; state: State; createdAt: number; touchedAt: number; committedAt?: number; undoUntil?: number; undoneAt?: number;
  plan: Plan; ledger: Ledger[]; receipt?: Receipt;
  /** The commit's place: the chat being adopted, items left out (a full store, a key it couldn't save), what the name and Tabs were before it changed them,
   * and the last failure. */
  journal: { adopting?: string; skipped: string[]; identityBefore?: string; tabsBefore?: AppNavigation | null; error?: string;
    /** Undo or Cancel at work: where it ends, its counts as first planned, and the chats it removed. */
    rollback?: { state: "undone" | "cancelled"; removed: number; kept: number; reminders: { return: string[]; keep: string[] } }; removedChats?: number[] };
};
type Preview = { id: string; caller: string; expiresAt: number; manifest: Manifest; plan: Plan; body: Record<string, unknown> };

export const combineModule: VMFactory = (context: VMContext) => {
  const file = join(context.paths.state, "combine-imports.json"), stagingRoot = join(context.paths.root, "combine-staging"), staging = (id: string) => join(stagingRoot, id);
  const manifestFile = (id: string) => join(staging(id), "manifest.json");
  const previews = new Map<string, Preview>(), keys = new Map<string, Map<string, string>>();
  let imports: Record<string, ImportRecord> = {}, loaded = false, timer: ReturnType<typeof setInterval> | undefined, working = 0;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>) => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
  const load = async () => { if (!loaded) { imports = (await readJSON<{ imports?: Record<string, ImportRecord> }>(file, {})).imports ?? {}; loaded = true; } return imports; };
  const save = () => writeJSON(file, { version: combineVersion, imports });
  const profile = () => context.profile();
  /** The device's manifest, staged with its chats until the commit. */
  const manifestOf = async (found: ImportRecord) => {
    const text = await readFile(manifestFile(found.id), "utf8").catch(() => { throw new HTTPError(409, "Start again: this import's staged copy is gone.", "combine_state"); });
    return readManifest(JSON.parse(text));
  };
  /** What a goal or Todo says, as a hash, so Undo can tell the person's edits from the Host's own bookkeeping (a reminder sent, a status line on a goal). */
  const goalState = (goal: { title: string; outcome: string; category?: string | null; completed: boolean; todoIds?: string[] }) =>
    fingerprintOf([goal.title, goal.outcome, goal.category ?? null, goal.completed, [...goal.todoIds ?? []].sort()]);
  const todoState = (todo: { title: string; notes?: string | null; dueAt: string | null; completed: boolean }) => fingerprintOf([todo.title, todo.notes ?? "", todo.dueAt, todo.completed]);
  const noteLines = (notes: string | undefined) => (notes ?? "").split("\n").filter(line => line.trim());
  const notesOf = (goal: { notes?: string }) => ({ lines: noteLines(goal.notes).length, hash: fingerprintOf(noteLines(goal.notes)) });
  /** A goal's notes changed by the person: anything but its first notes followed by status lines (each one an update in its activity). */
  const notesEdited = (goal: { notes?: string; activity?: { kind: string; detail: string }[] }, first: { lines: number; hash: string }) => {
    const lines = noteLines(goal.notes), updates = (goal.activity ?? []).filter(entry => entry.kind === "update" && entry.detail);
    return lines.length < first.lines || fingerprintOf(lines.slice(0, first.lines)) !== first.hash
      || lines.slice(first.lines).some(line => !updates.some(update => line.replace(/\s+/g, " ").trim().startsWith(update.detail)));
  };
  const busyWith = async <T>(work: () => Promise<T>) => { working++; try { return await work(); } finally { working--; } };
  const chatFile = (id: string, item: string) => join(staging(id), `${Buffer.from(item).toString("base64url")}.conversation`);

  /** This computer's content, for the choice screen and Move: empty means no chat with a message, no memory, goal or Todo. */
  const inventory = async () => {
    const chats: { id: number; title: string; lastActivity: number | null; mainChat?: true }[] = [];
    for (let cursor: Parameters<ReturnType<VMContext["profile"]>["list"]>[1] | undefined, guard = 0; guard < 200; guard++) {
      const page = await profile().list(100, cursor);
      for (const chat of page.items) if (!chat.temporary && !chat.background) chats.push({ id: chat.id, title: chat.title, lastActivity: chat.lastActivity, ...chat.mainChat ? { mainChat: true as const } : {} });
      cursor = page.next;
      if (!cursor) break;
    }
    const memory = memoryLines((await profile().memorySnapshot()).text ?? "");
    const goals = (await profile().goals.list()).filter(goal => !goal.completed), todos = (await profile().todos.list()).filter(todo => !todo.completed);
    const reviewing = (await profile().review.list()).candidates.filter(candidate => ["pending", "needs_review", "applying"].includes(candidate.status)
      && candidate.data.type === "memory").map(candidate => candidate.data.type === "memory" ? candidate.data.text : "");
    const used = chats.filter(chat => chat.lastActivity !== null);
    return { chats, used, memory, goals, todos, reviewing, empty: !used.length && !memory.length && !goals.length && !todos.length };
  };
  const counts = (value: Awaited<ReturnType<typeof inventory>>) => ({ chats: value.used.length, memories: value.memory.length, goals: value.goals.length, todos: value.todos.length });
  // An Undo or Cancel not yet finished holds new imports back too: they'd find its items still here.
  const busy = async (host?: string) => Object.values(await load()).find(record => ["staging", "committing", "undoing", "cancelling"].includes(record.state)
    && (host === undefined || record.device.host !== host));

  /** Works out what happens to each item (0068's 5.5 and 5.6), against this computer as it is now. */
  const planOf = async (manifest: Manifest) => {
    const here = await inventory();
    const mode: Plan["mode"] = here.empty ? "move" : "combine";
    const earlier = new Set(Object.values(imports).filter(record => record.state === "committed" && record.device.host === manifest.device.host)
      .flatMap(record => record.ledger.flatMap(entry => entry.kind === "chat" ? [`${entry.source}\u0000${entry.fingerprint}`] : [])));
    const memory = new Set([...here.memory, ...here.reviewing].map(normalize)), goals = new Set(here.goals.map(goal => goalKey(goal.title, goal.outcome)));
    const todos = new Set(here.todos.map(todo => todoKey(todo.title, todo.dueAt)));
    const chats = manifest.items.filter((item): item is ChatItem => item.kind === "chat");
    const added = { chats: [] as ChatItem[], goals: [] as GoalItem[], todos: [] as TodoItem[] }, review: MemoryItem[] = [], already: string[] = [], tooLong: string[] = [];
    for (const chat of chats) (earlier.has(`${chat.id}\u0000${chat.fingerprint}`) ? already : added.chats).push(chat as never);
    for (const item of manifest.items) {
      if (item.kind === "memory") {
        if (memory.has(normalize(item.text))) already.push(item.id);
        else if (item.text.length > memorySuggestionLimit) tooLong.push(item.id);
        else review.push(item);
      }
      else if (item.kind === "goal") (goals.has(goalKey(item.title, item.outcome)) ? already : added.goals).push((goals.has(goalKey(item.title, item.outcome)) ? item.id : item) as never);
      else if (item.kind === "todo" && !item.completed) (todos.has(todoKey(item.title, item.dueAt)) ? already : added.todos).push((todos.has(todoKey(item.title, item.dueAt)) ? item.id : item) as never);
    }
    const reminders = added.todos.filter(todo => todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now());
    const identity = await profile().identity.get(), computerCustom = identity.updatedAt !== null || identity.avatarPath !== null;
    const nameQuestion = mode === "combine" && manifest.identity.custom && computerCustom && normalize(manifest.identity.name) !== normalize(identity.name);
    const keyed = manifest.keys.map(key => ({ ...key, here: context.providers.hasKey(key.provider) }));
    const navigation = context.settings().appNavigation;
    const tabsDiffer = !!manifest.tabs && JSON.stringify(manifest.tabs) !== JSON.stringify(navigation?.tabs ?? null);
    return { mode, added, review, already, tooLong, reminders, identity, nameQuestion, keyed, tabsDiffer, here };
  };

  const previewBody = (preview: Awaited<ReturnType<typeof planOf>>, manifest: Manifest, id: string, expiresAt: number) => ({
    preview: id, expiresAt, mode: preview.mode, device: manifest.device,
    add: { chats: preview.added.chats.length, goals: preview.added.goals.length, todos: preview.added.todos.length,
      items: [...preview.added.chats.map(chat => ({ kind: "chat", id: chat.id, title: chat.title, ...chat.mainChat ? { mainChat: true } : {} })),
        ...preview.added.goals.map(goal => ({ kind: "goal", id: goal.id, title: goal.title })), ...preview.added.todos.map(todo => ({ kind: "todo", id: todo.id, title: todo.title }))] },
    review: { memories: preview.review.length, items: preview.review.map(item => ({ id: item.id, text: item.text })), tooLong: preview.tooLong.length },
    already: { count: preview.already.length },
    run: { reminders: preview.reminders.length },
    stays: ["model", "deviceSettings"], never: ["passwords", "codes", "cards", "passkeys", ...manifest.device.kind === "Mac" ? ["signins"] : []],
    keys: preview.keyed, name: preview.nameQuestion ? { device: manifest.identity.name, computer: preview.identity.name } : null,
    tabs: preview.mode === "move" ? { moves: !!manifest.tabs } : { differ: preview.tabsDiffer },
  });

  const record = async (id: string) => {
    const found = (await load())[id];
    if (!found) throw new HTTPError(404, "That import isn't on this computer.");
    return found;
  };
  const mine = (found: ImportRecord, owner?: string) => { if (owner !== undefined && found.caller !== owner) throw new HTTPError(403, "Another device started this import."); };
  const missing = async (found: ImportRecord) => {
    const staged = new Set(await readdir(staging(found.id)).catch(() => [] as string[]));
    const skipped = { chats: new Set(found.plan.skip?.chats ?? []), keys: new Set(found.plan.skip?.keys ?? []) };
    return { chats: found.plan.chats.filter(item => !skipped.chats.has(item) && !staged.has(`${Buffer.from(item).toString("base64url")}.conversation`)),
      keys: found.plan.keys.filter(provider => !skipped.keys.has(provider) && !keys.get(found.id)?.has(provider)) };
  };
  const stateOf = async (found: ImportRecord) => ({ import: found.id, state: found.state, device: found.device, mode: found.plan.mode,
    ...found.state === "staging" ? { missing: await missing(found) } : {}, ...found.receipt ? { receipt: found.receipt } : {},
    ...found.state === "expired" ? { message: "Start again" } : {}, ...found.state === "committing" && found.journal.error ? { problem: found.journal.error } : {},
    // After Undo or Cancel (wherever it was done), what the device does with its reminders: give these back, stop these for good. Only once it's final.
    ...found.journal.rollback && ["undone", "cancelled"].includes(found.state) ? { reminders: found.journal.rollback.reminders } : {} });

  /** The commit: each step is recorded before and after, so a commit cut off by a restart picks up where it stopped and makes nothing twice. An item a store
   * can't take (it's full, or a key can't be saved) is left out and listed; any other failure leaves the import committing, to try again or Cancel. */
  const apply = (found: ImportRecord) => busyWith(async () => {
    try { return await commitSteps(found); }
    catch (error) {
      found.journal.error = describe(error);
      await save().catch(() => {});
      context.logs.warning("combine", `commit import=${found.id}: ${found.journal.error}`);
      throw error;
    }
  });
  const commitSteps = async (found: ImportRecord) => {
    const done = (kind: Ledger["kind"], source?: string) => found.ledger.some(entry => entry.kind === kind && (source === undefined || "source" in entry && entry.source === source));
    const until = (found.committedAt ??= Date.now()) + undoDays * day;
    found.undoUntil = until;
    delete found.journal.error;
    const manifest = await manifestOf(found), plan = found.plan, items = new Map(manifest.items.map(item => [item.id, item]));
    const skip = { chats: new Set(plan.skip?.chats ?? []), keys: new Set(plan.skip?.keys ?? []) };
    const persist = () => save();
    const leftOut = async (source: string, error: unknown) => {
      // A full store (500 goals or Todos, 200 suggestions) or a key that can't be saved: listed, not a stuck commit.
      if (!source.startsWith("key:") && !(error instanceof OxError && error.code === "limit_exceeded")) throw error;
      if (!found.journal.skipped.includes(source)) found.journal.skipped.push(source);
      await persist();
    };
    if (plan.mode === "move" && plan.chats.some(id => (items.get(id) as ChatItem | undefined)?.mainChat) && !done("chat")) {
      await profile().retireMainChat().catch(error => context.logs.warning("combine", `Main chat kept: ${describe(error)}`));
    }
    for (const source of plan.chats) {
      if (done("chat", source) || skip.chats.has(source)) continue;
      const chat = items.get(source) as ChatItem;
      let conversation = found.journal.adopting === source ? await profile().importedChat(found.id, source) : null;
      if (conversation === null) {
        found.journal.adopting = source;
        await persist();
        const value = readConversationPackage(new Uint8Array(await readFile(chatFile(found.id, source))));
        const main = !!chat.mainChat, moveMain = main && plan.mode === "move" && !(await profile().mainConversation()).id;
        const from: ImportedFrom = { import: found.id, source, device: found.device.name, kind: found.device.kind, until, ...main && !moveMain ? { mainChat: true } : {} };
        const title = moveMain ? "" : main ? `Main chat (from ${found.device.name})` : packageTitle(chat.title || value.header.title);
        conversation = await profile().adopt({ choice: context.defaultModel(), title, files: [...value.artifacts].map(([name, data]) => ({ name, data })),
          messages: folder => packageMessages(value.turns, folder), importedFrom: from, ...moveMain ? { mainChat: true as const } : {},
          ...chat.archived && !moveMain ? { archived: true as const } : {}, ...chat.recallOff ? { recallOff: true as const } : {} });
        if (chat.favorite) await profile().setFavorite(conversation, true).catch(() => {});
      }
      const summary = await profile().summary(conversation);
      found.ledger.push({ kind: "chat", source, fingerprint: chat.fingerprint, conversation, title: summary.title, lastActivity: summary.lastActivity,
        ...summary.mainChat ? { main: true as const } : {} });
      delete found.journal.adopting;
      await persist();
    }
    for (const source of plan.memory) {
      if (done("memory", source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as MemoryItem;
      try {
        const { candidate } = await profile().review.create({ data: { type: "memory", text: item.text, classification: "explicit" }, reason: `From ${found.device.name}` },
          `combine:${found.id}:${source}`.slice(0, 160), { kind: "manual", conversationId: null });
        found.ledger.push({ kind: "memory", source, candidate: candidate.id, text: candidate.data.type === "memory" ? candidate.data.text : item.text });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (plan.memory.length) context.emit({ type: "review" });
    for (const source of plan.goals) {
      if (done("goal", source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as GoalItem;
      try {
        const { goal } = await profile().goals.create({ title: item.title, outcome: item.outcome, ...item.notes ? { notes: item.notes } : {},
          ...item.category ? { category: item.category as "health" } : {} }, `combine:${found.id}:${source}`.slice(0, 160));
        found.ledger.push({ kind: "goal", source, goal: goal.id, revision: goal.revision, state: goalState(goal), notes: notesOf(goal) });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (plan.goals.length) context.emit({ type: "goals" });
    for (const source of plan.todos) {
      if (done("todo", source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as TodoItem;
      // Its reminder is sent here only if it hadn't gone off on the device (held before it was due); one that had is kept as used, never sent twice.
      const upcoming = item.dueAt !== null && (plan.upcoming ? plan.upcoming.includes(source.slice("todo:".length)) : Date.parse(item.dueAt) > Date.now());
      try {
        const { todo } = await profile().todos.create({ title: item.title, ...item.notes ? { notes: item.notes } : {}, ...item.dueAt ? { dueAt: item.dueAt } : {},
          ...item.timeZone && item.dueAt ? { timeZone: item.timeZone } : {} }, `combine:${found.id}:${source}`.slice(0, 160), undefined, { reminderUsed: !upcoming });
        // Armed here is what this import decided (a commit resumed after a restart may find it sent already).
        found.ledger.push({ kind: "todo", source, todo: todo.id, revision: todo.revision, reminder: upcoming, state: todoState(todo), ...todo.dueAt ? { due: true as const } : {} });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (plan.todos.length) {
      context.emit({ type: "todos" });
      // The reminders it brought are armed here now, not at the next unrelated change.
      await context.todosChanged?.().catch(error => context.logs.warning("combine", `reminders: ${describe(error)}`));
    }
    if (plan.name === "phone" && !done("identity")) {
      // What the name was is recorded before it changes, so a restart in between still leaves Undo something to put back.
      const identity = await profile().identity.get();
      if (found.journal.identityBefore === undefined) { found.journal.identityBefore = identity.name; await persist(); }
      const before = found.journal.identityBefore;
      if (normalize(identity.name) !== normalize(manifest.identity.name)) await profile().identity.update({ expectedRevision: identity.revision, name: manifest.identity.name });
      if (normalize(before) !== normalize(manifest.identity.name)) found.ledger.push({ kind: "identity", before, after: manifest.identity.name });
      delete found.journal.identityBefore;
      await persist();
    }
    if (plan.tabs && manifest.tabs && !done("tabs")) {
      // The device's Tabs, but not its Spaces (they don't move in part 1); this computer's other pages go under them, so none goes missing.
      if (!("tabsBefore" in found.journal)) { found.journal.tabsBefore = context.settings().appNavigation ?? null; await persist(); }
      const before = found.journal.tabsBefore ?? null, tabs = manifest.tabs.filter(page => !page.startsWith("space:")).slice(0, 4);
      const after = appNavigationOf({ tabs, others: [...new Set([...before?.tabs ?? [], ...before?.others ?? []].filter(page => !tabs.includes(page)))] });
      if (after) {
        if (JSON.stringify(context.settings().appNavigation ?? null) !== JSON.stringify(after)) await context.updateSettings({ appNavigation: after });
        found.ledger.push({ kind: "tabs", before, after });
      }
      delete found.journal.tabsBefore;
      await persist();
    }
    for (const provider of plan.keys) {
      if (found.ledger.some(entry => entry.kind === "key" && entry.provider === provider) || found.journal.skipped.includes(`key:${provider}`)) continue;
      const key = skip.keys.has(provider) ? undefined : keys.get(found.id)?.get(provider);
      if (context.providers.hasKey(provider)) continue;
      // A key the device couldn't read, one lost with a restart (kept in memory only), or one this computer can't save.
      if (!key) { await leftOut(`key:${provider}`, null); continue; }
      try {
        await context.providers.setKey(provider, key);
        found.ledger.push({ kind: "key", provider });
        await persist();
      } catch (error) { await leftOut(`key:${provider}`, error); }
    }
    keys.delete(found.id);
    const added = { chats: found.ledger.filter(entry => entry.kind === "chat").length, goals: found.ledger.filter(entry => entry.kind === "goal").length,
      todos: found.ledger.filter(entry => entry.kind === "todo").length, reminders: found.ledger.filter(entry => entry.kind === "todo" && entry.reminder).length,
      keys: found.ledger.filter(entry => entry.kind === "key").length };
    const review = found.ledger.filter(entry => entry.kind === "memory").length;
    let card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card") ?? null;
    if (!card) {
      const main = await profile().mainConversation({ ...context.defaultModel() ? { createWith: context.defaultModel()! } : {} });
      if (main.id !== null) {
        const skipped = (prefix: string) => found.journal.skipped.filter(source => source.startsWith(prefix)).length;
        const counted = (reason: string, count: number) => count ? [{ reason, count }] : [];
        const notMoved = [...counted("chats", skip.chats.size), ...plan.notMoved, ...counted("keysFailed", skipped("key:")), ...counted("reviewFull", skipped("memory:")),
          ...counted("memoryLong", plan.tooLong ?? 0), ...counted("goalsFull", skipped("goal:")), ...counted("todosFull", skipped("todo:"))];
        const data = { import: found.id, device: found.device.name, deviceKind: found.device.kind, at: found.committedAt, undoUntil: until, added, review, already: plan.already,
          notMoved, kept: plan.kept };
        // A card added before a restart, but not yet recorded, is the one: never a second.
        const entry = await profile().combineCardEntry(main.id, found.id) ?? await profile().combineCard(main.id, { card: data });
        card = { kind: "card", conversation: main.id, entry, card: data };
        found.ledger.push(card);
        await persist();
      }
    }
    const reminding = manifest.items.filter((item): item is TodoItem => item.kind === "todo" && !item.completed && item.dueAt !== null);
    const device = (item: TodoItem) => item.id.slice("todo:".length);
    found.receipt = { import: found.id, committedAt: found.committedAt, undoUntil: until, added, review, already: plan.already,
      card: card ? { conversation: card.conversation, entry: card.entry } : null,
      reminders: { taken: reminding.filter(item => !found.journal.skipped.includes(item.id)).map(device), left: reminding.filter(item => found.journal.skipped.includes(item.id)).map(device) } };
    found.state = "committed";
    await save();
    await rm(staging(found.id), { recursive: true, force: true });
    context.logs.info("combine", `committed import=${found.id} chats=${added.chats} review=${review} goals=${added.goals} todos=${added.todos} keys=${added.keys}`
      + ` left=${found.journal.skipped.length + skip.chats.size}`);
    context.emit({ type: "settings" });
    return found.receipt;
  };

  /** What never moves, for the summary: website sign-ins only where the device has a browser (a computer; This iPhone's core has none), and secrets always. */
  const neverMoved = (manifest: Manifest) => [...manifest.device.kind === "Mac" ? [{ reason: "signins" }] : [], { reason: "secrets" }];

  /** What Undo removes, and what stays because it changed since (0068's 5.9). */
  const undoPlan = async (found: ImportRecord) => {
    const removes: { kind: string; title: string }[] = [], stays: { kind: string; title: string; reason: string }[] = [], keysKept: string[] = [];
    const removedChats = new Set<number>();
    // The device's reminders (its own Todo IDs) that stay with the computer whatever happens (changed or deleted here); the others are decided as each goes.
    const settled: string[] = [];
    const decisions: { decide?: (device: string, keep: boolean) => Promise<void> } = {};
    const goals = new Map((await profile().goals.list()).map(goal => [goal.id, goal])), todos = new Map((await profile().todos.list()).map(todo => [todo.id, todo]));
    const memory = (await profile().memorySnapshot()).text ?? "";
    const work: (() => Promise<void>)[] = [];
    const removeChat = (conversation: number, title: string) => {
      removes.push({ kind: "chat", title });
      removedChats.add(conversation);
      work.push(async () => { await profile().remove(conversation); });
    };
    // A chat a cut-off commit made but hadn't recorded yet goes too.
    const adopting = found.journal.adopting ? await profile().importedChat(found.id, found.journal.adopting) : null;
    const visible = await profile().existing([...found.ledger.flatMap(entry => entry.kind === "chat" ? [entry.conversation] : []), ...adopting === null ? [] : [adopting]]);
    if (adopting !== null && !found.ledger.some(entry => entry.kind === "chat" && entry.conversation === adopting) && visible.has(adopting)) {
      removeChat(adopting, (await profile().summary(adopting)).title);
    }
    for (const entry of found.ledger) {
      if (entry.kind === "chat") {
        if (!visible.has(entry.conversation)) continue;
        const summary = await profile().summary(entry.conversation);
        if (summary.lastActivity !== entry.lastActivity || summary.title !== entry.title) stays.push({ kind: "chat", title: summary.title, reason: summary.title !== entry.title ? "renamed" : "continued" });
        else removeChat(entry.conversation, summary.title);
      } else if (entry.kind === "memory") {
        const record = await profile().review.get(entry.candidate).catch(() => null);
        if (!record) continue;
        if (["pending", "needs_review"].includes(record.candidate.status)) {
          removes.push({ kind: "suggestion", title: entry.text });
          work.push(async () => { await profile().review.delete(entry.candidate, record.candidate.revision).catch(() => {}); });
        } else if (record.candidate.status === "accepted") {
          const line = `- ${entry.text}`;
          if (memory.split(/\r?\n/).includes(line)) {
            removes.push({ kind: "memory", title: entry.text });
            work.push(async () => {
              const current = await profile().memorySnapshot(), text = current.text ?? "";
              const lines = text.split(/\r?\n/), at = lines.indexOf(line);
              if (at >= 0) { lines.splice(at, 1); await profile().writeFile("MEMORY.md", lines.join("\n"), text); }
            });
          } else stays.push({ kind: "memory", title: entry.text, reason: "edited" });
        }
      } else if (entry.kind === "goal") {
        const goal = goals.get(entry.goal);
        if (!goal) continue;
        if (goalState(goal) !== entry.state || notesEdited(goal, entry.notes)) stays.push({ kind: "goal", title: goal.title, reason: "edited" });
        else { removes.push({ kind: "goal", title: goal.title }); work.push(async () => { await profile().goals.delete(goal.id, goal.revision); }); }
      } else if (entry.kind === "todo") {
        const todo = todos.get(entry.todo), device = entry.source.slice("todo:".length), due = entry.due === true;
        if (!todo || todoState(todo) !== entry.state) {
          // Deleted here or changed here: it's the computer's, and the device doesn't get its reminder back.
          if (todo) stays.push({ kind: "todo", title: todo.title, reason: "edited" });
          if (due) settled.push(device);
          continue;
        }
        removes.push({ kind: due ? "reminder" : "todo", title: todo.title });
        // Sent here already: the device mustn't send it again; otherwise it's the device's again. Decided just before it goes, from the Todo as it is then
        // (it may have been sent since the list was made), and recorded before it goes.
        work.push(async () => {
          const now = (await profile().todos.list()).find(item => item.id === entry.todo);
          if (!now || todoState(now) !== entry.state) { if (due) await decisions.decide?.(device, true); return; }
          // Sent here (or on its way out of this computer's Inbox): the computer's, and its notice still goes out.
          const sent = entry.reminder && now.reminder === "queued";
          if (due) await decisions.decide?.(device, sent);
          await profile().todos.delete(now.id, now.revision, { keepNotice: sent });
        });
      } else if (entry.kind === "identity") {
        const identity = await profile().identity.get();
        if (identity.name === entry.after) { removes.push({ kind: "name", title: entry.after });
          work.push(async () => { const now = await profile().identity.get(); await profile().identity.update({ expectedRevision: now.revision, name: entry.before }); }); }
        else stays.push({ kind: "name", title: identity.name, reason: "edited" });
      } else if (entry.kind === "tabs") {
        if (JSON.stringify(context.settings().appNavigation ?? null) === JSON.stringify(entry.after)) {
          removes.push({ kind: "tabs", title: "" });
          work.push(async () => { await context.updateSettings({ appNavigation: entry.before ?? undefined }); });
        } else stays.push({ kind: "tabs", title: "", reason: "edited" });
      } else if (entry.kind === "key") keysKept.push(entry.provider);
    }
    return { removes, stays, keys: keysKept, work, removedChats, settled, decisions };
  };

  /** The card's undone mark, once. */
  const markUndone = async (found: ImportRecord, card: Extract<Ledger, { kind: "card" }>) => {
    if (await profile().combineCardEntry(card.conversation, found.id, "undone").catch(() => null) !== null) return;
    const counts = found.journal.rollback;
    await profile().combineCard(card.conversation, { undone: { import: found.id, at: found.undoneAt ?? Date.now(), removed: counts?.removed ?? 0, kept: counts?.kept ?? 0 } })
      .catch(error => context.logs.warning("combine", `card: ${describe(error)}`));
  };
  /** Undo, and Cancel of a commit that couldn't finish. Recorded first, so a restart in between finishes the removal (at start, or when asked again); then the
   * plan's removals as one unit; then the card says so. A Move's Main chat that goes leaves a new Main chat behind, with the card, so the computer always has
   * one. What happens to the device's reminders is worked out once, at the first try. */
  const rollBack = (found: ImportRecord, plan: Awaited<ReturnType<typeof undoPlan>>, state: "undone" | "cancelled") => busyWith(async () => {
    found.journal.rollback ??= { state, removed: plan.removes.length, kept: plan.stays.length, reminders: { return: [], keep: [] } };
    const outcome = found.journal.rollback.reminders, decided = (device: string) => outcome.return.includes(device) || outcome.keep.includes(device);
    // Changed or deleted here: the computer's. A reminder decided at an earlier try (and gone since) keeps that decision.
    for (const device of plan.settled) if (!decided(device)) outcome.keep.push(device);
    plan.decisions.decide = async (device, keep) => {
      outcome.return = outcome.return.filter(id => id !== device);
      outcome.keep = outcome.keep.filter(id => id !== device);
      (keep ? outcome.keep : outcome.return).push(device);
      await save();
    };
    found.journal.removedChats = [...new Set([...found.journal.removedChats ?? [], ...plan.removedChats])];
    found.state = state === "undone" ? "undoing" : "cancelling";
    await save();
    for (const work of plan.work) await work();
    const card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card");
    if (card && found.journal.removedChats.includes(card.conversation)) {
      const main = await profile().mainConversation({ ...context.defaultModel() ? { createWith: context.defaultModel()! } : {} });
      if (main.id !== null) {
        card.entry = await profile().combineCardEntry(main.id, found.id) ?? await profile().combineCard(main.id, { card: card.card });
        card.conversation = main.id;
        await save();
        await profile().markRead(main.id).catch(() => {});
      }
    }
    found.state = state;
    found.undoneAt ??= Date.now();
    keys.delete(found.id);
    delete found.journal.removedChats;
    await save();
    await rm(staging(found.id), { recursive: true, force: true });
    if (card) await markUndone(found, card);
    context.emit({ type: "goals" }); context.emit({ type: "todos" }); context.emit({ type: "review" }); context.emit({ type: "settings" });
    await context.todosChanged?.().catch(() => {});
    context.logs.info("combine", `${state} import=${found.id} removed=${found.journal.rollback.removed} kept=${found.journal.rollback.kept}`);
    return { removed: found.journal.rollback.removed, reminders: found.journal.rollback.reminders };
  });

  const expire = () => serial(async () => {
    let changed = false;
    for (const found of Object.values(await load())) {
      if (found.state === "staging" && Date.now() - found.touchedAt > stagingHours * 3_600_000) {
        found.state = "expired";
        keys.delete(found.id);
        await rm(staging(found.id), { recursive: true, force: true });
        changed = true;
        context.logs.info("combine", `staging dropped import=${found.id}`);
      }
    }
    // Finished imports keep what the list and later imports need: a committed one past its Undo, only its chats' sources (so they aren't brought twice).
    const finished = (found: ImportRecord) => ["cancelled", "expired", "undone"].includes(found.state) || found.state === "committed" && (found.undoUntil ?? 0) <= Date.now();
    for (const found of Object.values(imports).filter(finished)) {
      // An undone card keeps its mark (a restart may have come before it), before the card's record goes.
      const card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card");
      if (found.state === "undone" && card) await markUndone(found, card);
      const ledger = found.state === "committed" ? found.ledger.flatMap((entry): Ledger[] => entry.kind === "chat"
        ? [{ kind: "chat", source: entry.source, fingerprint: entry.fingerprint, conversation: entry.conversation, title: "", lastActivity: null }] : []) : [];
      if (JSON.stringify(ledger) !== JSON.stringify(found.ledger) || found.plan.chats.length + found.plan.memory.length + found.plan.goals.length + found.plan.todos.length) {
        found.ledger = ledger;
        found.plan = { ...found.plan, chats: [], memory: [], goals: [], todos: [], upcoming: undefined };
        changed = true;
      }
    }
    // The newest 100 that came to nothing or were undone are kept. Committed ones always are: later imports from the same device check their chats against them.
    const old = Object.values(imports).filter(found => ["cancelled", "expired", "undone"].includes(found.state))
      .sort((a, b) => (b.committedAt ?? b.createdAt) - (a.committedAt ?? a.createdAt)).slice(100);
    for (const found of old) { delete imports[found.id]; changed = true; }
    for (const [id, preview] of previews) if (preview.expiresAt < Date.now()) previews.delete(id);
    if (changed) await save();
  });

  const route = async (request: Request, url: URL, parts: string[], owner?: string): Promise<Response> => {
    try {
      if (!parts.length && request.method === "GET") return json(await serial(async () => {
        const here = await inventory(), other = await busy(), identity = await profile().identity.get();
        return { available: true, version: combineVersion, empty: here.empty, counts: counts(here), name: identity.name,
          busy: other ? { device: other.device.name, host: other.device.host, import: other.id, since: other.createdAt } : null };
      }));
      if (parts.length === 1 && parts[0] === "preview" && request.method === "POST") return json(await serial(async () => {
        const body = await payload<{ manifest?: unknown }>(request, manifestBytes);
        let manifest: Manifest;
        try { manifest = readManifest(body.manifest); }
        catch (error) {
          if (error instanceof NewerVersion) throw new HTTPError(409, "Update OpenOx on this computer to combine with this device.", "combine_update");
          throw new HTTPError(400, describe(error));
        }
        await load();
        const plan = await planOf(manifest), id = crypto.randomUUID(), expiresAt = Date.now() + previewMinutes * 60_000;
        const body_ = previewBody(plan, manifest, id, expiresAt);
        previews.set(id, { id, caller: owner ?? "", expiresAt, manifest, body: body_, plan: {
          mode: plan.mode, chats: plan.added.chats.map(chat => chat.id), memory: plan.review.map(item => item.id), goals: plan.added.goals.map(goal => goal.id),
          todos: plan.added.todos.map(todo => todo.id), name: plan.mode === "move" && manifest.identity.custom ? "phone" : "computer", tabs: plan.mode === "move" && !!manifest.tabs,
          keys: [], already: plan.already.length,
          notMoved: neverMoved(manifest), kept: [...plan.mode === "combine" && plan.tabsDiffer ? ["tabs"] : []] } });
        return body_;
      }));
      if (parts.length === 1 && parts[0] === "labels" && request.method === "GET") return json(await serial(async () => {
        const goals: Record<string, { device: string; kind: string; until: number }> = {};
        for (const found of Object.values(await load())) {
          if (found.state !== "committed" || (found.undoUntil ?? 0) <= Date.now()) continue;
          for (const entry of found.ledger) if (entry.kind === "goal") goals[entry.goal] = { device: found.device.name, kind: found.device.kind, until: found.undoUntil! };
        }
        return { goals };
      }));
      if (parts.length === 1 && parts[0] === "imports" && request.method === "GET") return json(await serial(async () => ({
        // With a commit that stopped (Try again or Cancel here, from any device), and one at work.
        imports: Object.values(await load()).filter(found => ["committed", "undone", "committing", "undoing", "cancelling"].includes(found.state))
          .sort((a, b) => (b.committedAt ?? b.createdAt) - (a.committedAt ?? a.createdAt)).slice(0, 50)
          .map(found => ({ import: found.id, device: found.device, state: found.state, committedAt: found.committedAt, undoUntil: found.undoUntil, undoneAt: found.undoneAt,
            receipt: found.receipt, canUndo: found.state === "committed" && (found.undoUntil ?? 0) > Date.now(),
            ...found.state === "committing" && found.journal.error ? { stopped: true } : {} })) })));
      if (parts.length === 1 && parts[0] === "imports" && request.method === "POST") return json(await serial(async () => {
        const body = await payload<{ preview?: unknown; keys?: unknown; name?: unknown }>(request);
        const preview = typeof body.preview === "string" ? previews.get(body.preview) : undefined;
        if (!preview || preview.expiresAt < Date.now()) throw new HTTPError(409, "The preview is out of date. Look again.", "combine_preview");
        if (owner !== undefined && preview.caller !== owner) throw new HTTPError(403, "Another device made this preview.");
        const other = await busy();
        if (other && other.device.host !== preview.manifest.device.host) {
          throw new HTTPError(409, `${other.device.name} is combining with this computer. Try again when it's done.`, "combine_busy");
        }
        if (other) throw new HTTPError(409, "This device's earlier combine didn't finish. Continue it or cancel it first.", "combine_unfinished");
        // The computer may have changed since the preview; what's planned is worked out again now.
        const fresh = await planOf(preview.manifest);
        const offered = new Set(fresh.keyed.filter(key => !key.here).map(key => key.provider));
        const chosen = Array.isArray(body.keys) ? [...new Set(body.keys.filter((value): value is string => typeof value === "string" && offered.has(value)))] : [];
        const name = body.name === "phone" && (fresh.nameQuestion || fresh.mode === "move") ? "phone" : fresh.mode === "move" && preview.manifest.identity.custom ? "phone" : "computer";
        const notChosen = [...offered].filter(provider => !chosen.includes(provider)).length;
        const plan: Plan = { ...preview.plan, mode: fresh.mode, chats: fresh.added.chats.map(chat => chat.id), memory: fresh.review.map(item => item.id),
          goals: fresh.added.goals.map(goal => goal.id), todos: fresh.added.todos.map(todo => todo.id), already: fresh.already.length, tooLong: fresh.tooLong.length, name, keys: chosen,
          tabs: fresh.mode === "move" && !!preview.manifest.tabs,
          notMoved: [...notChosen ? [{ reason: "keys", count: notChosen }] : [], ...neverMoved(preview.manifest)],
          kept: [...fresh.mode === "combine" && fresh.tabsDiffer ? ["tabs"] : [], ...fresh.nameQuestion && name === "computer" ? ["name"] : []] };
        const id = crypto.randomUUID(), now = Date.now();
        imports[id] = { id, caller: owner ?? "", device: preview.manifest.device, state: "staging", createdAt: now, touchedAt: now, plan, journal: { skipped: [] }, ledger: [] };
        previews.delete(preview.id);
        // The manifest (the device's memory lines, goals and Todos) waits with the staged chats, and goes with them.
        await mkdir(staging(id), { recursive: true, mode: 0o700 });
        await writeFile(manifestFile(id), JSON.stringify(preview.manifest), { mode: 0o600 });
        await save();
        context.logs.info("combine", `import=${id} from=${preview.manifest.device.kind} mode=${plan.mode} chats=${plan.chats.length} review=${plan.memory.length}`);
        return { import: id, mode: plan.mode, chats: plan.chats, keys: plan.keys };
      }), { status: 201 });
      const id = parts[1] ?? "";
      if (parts[0] !== "imports" || !/^[0-9a-f-]{36}$/.test(id)) throw new HTTPError(404, "Not found.");
      if (parts.length === 2 && request.method === "GET") return json(await serial(async () => stateOf(await record(id))));
      if (parts.length === 4 && parts[2] === "chats" && request.method === "PUT") {
        const item = decodeURIComponent(parts[3]!);
        const data = await bodyBytes(request, conversationPackageLimits.archive, "This chat is too large to move.");
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          if (!found.plan.chats.includes(item)) throw new HTTPError(404, "That chat isn't part of this import.");
          readConversationPackage(data);
          await mkdir(staging(id), { recursive: true, mode: 0o700 });
          await writeFile(chatFile(id, item), data, { mode: 0o600 });
          found.touchedAt = Date.now();
          await save();
          return { staged: item };
        }));
      }
      if (parts.length === 3 && parts[2] === "keys" && request.method === "PUT") {
        const body = await payload<{ keys?: unknown }>(request);
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          const held = keys.get(id) ?? new Map<string, string>();
          for (const entry of Array.isArray(body.keys) ? body.keys as { provider?: unknown; key?: unknown }[] : []) {
            if (typeof entry?.provider === "string" && found.plan.keys.includes(entry.provider) && typeof entry.key === "string" && entry.key.trim() && entry.key.length <= 4_096) {
              held.set(entry.provider, entry.key.trim());
            }
          }
          keys.set(id, held);
          found.touchedAt = Date.now();
          await save();
          return { keys: [...held.keys()] };
        }));
      }
      if (parts.length === 3 && parts[2] === "skip" && request.method === "POST") {
        const body = await payload<{ chats?: unknown; keys?: unknown }>(request);
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          const listed = (value: unknown, known: string[]) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && known.includes(entry)) : [];
          const skip = found.plan.skip ?? { chats: [], keys: [] };
          found.plan.skip = { chats: [...new Set([...skip.chats, ...listed(body.chats, found.plan.chats)])], keys: [...new Set([...skip.keys, ...listed(body.keys, found.plan.keys)])] };
          for (const item of found.plan.skip.chats) await rm(chatFile(id, item), { force: true });
          for (const provider of found.plan.skip.keys) keys.get(id)?.delete(provider);
          found.touchedAt = Date.now();
          await save();
          return stateOf(found);
        }));
      }
      if (parts.length === 3 && parts[2] === "commit" && request.method === "POST") {
        const body = await payload<{ upcoming?: unknown }>(request);
        return json(await serial(async () => {
        const found = await record(id);
        if (found.state !== "committing") mine(found, owner);
        if (found.state === "committed" && found.receipt) return found.receipt;
        if (found.state !== "staging" && found.state !== "committing") throw new HTTPError(409, found.state === "expired" ? "Start again" : "This import can't be committed.", "combine_state");
        if (found.state === "staging") {
          const left = await missing(found);
          if (left.chats.length || left.keys.length) throw new HTTPError(409, `Not everything has arrived yet: ${left.chats.length} chats, ${left.keys.length} keys.`, "combine_missing");
          const planned = new Set(found.plan.todos.map(source => source.slice("todo:".length)));
          if (Array.isArray(body.upcoming)) found.plan.upcoming = body.upcoming.filter((value): value is string => typeof value === "string" && planned.has(value));
          found.state = "committing";
          await save();
        }
        return await apply(found);
      }));
      }
      if (parts.length === 2 && request.method === "DELETE") return json(await serial(async () => {
        const found = await record(id);
        if (["committed", "undoing", "undone"].includes(found.state)) throw new HTTPError(409, "This import was committed. Use Undo instead.", "combine_state");
        // A commit that couldn't finish: what it made so far goes (what changed since stays), so this device and others can start again. Any paired device,
        // or this computer's own Data controls, can do it: the device that started it may be gone.
        if (found.state === "committing" || found.state === "cancelling") {
          const plan = await undoPlan(found);
          const result = await rollBack(found, plan, "cancelled");
          return { import: id, state: found.state, removed: result.removed, kept: plan.stays, reminders: result.reminders };
        }
        if (found.state === "staging") {
          mine(found, owner);
          found.state = "cancelled";
          keys.delete(id);
          await rm(staging(id), { recursive: true, force: true });
          await save();
          context.logs.info("combine", `cancelled import=${id}`);
        }
        // Asked again, from any device: the same answer.
        return { import: id, state: found.state, ...found.journal.rollback ? { reminders: found.journal.rollback.reminders } : {} };
      }));
      if (parts.length === 3 && parts[2] === "undo" && request.method === "POST") {
        const body = await payload<{ confirm?: unknown }>(request);
        return json(await serial(async () => {
          const found = await record(id);
          if (found.state === "undone") {
            // Asked again: the same answer, and the card's mark if a restart came before it.
            const card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card");
            if (card) await markUndone(found, card);
            return { import: id, state: "undone", undoneAt: found.undoneAt, ...found.journal.rollback ? { reminders: found.journal.rollback.reminders } : {} };
          }
          const resuming = found.state === "undoing";
          if (!resuming && (found.state !== "committed" || (found.undoUntil ?? 0) <= Date.now())) throw new HTTPError(409, "Undo isn't available for this import any more.", "combine_undo");
          // Another import at work counted some of this one's items as already here: Undo waits until it's done.
          const other = Object.values(imports).find(record => record.id !== id && ["staging", "committing"].includes(record.state));
          if (other && !resuming) throw new HTTPError(409, `${other.device.name} is combining with this computer. Undo when it's done.`, "combine_busy");
          const plan = await undoPlan(found);
          if (body.confirm !== true && !resuming) return { import: id, removes: plan.removes, stays: plan.stays, keys: plan.keys };
          const result = await rollBack(found, plan, "undone");
          return { import: id, state: "undone", removed: result.removed, kept: plan.stays, reminders: result.reminders };
        }));
      }
      throw new HTTPError(404, "Not found.");
    } catch (error) {
      if (error instanceof HTTPError) throw error;
      if (error instanceof ManifestError) throw new HTTPError(400, error.message);
      if (error instanceof OxError) throw new HTTPError(error.code === "conflict" ? 409 : error.code === "not_found" ? 404 : 400, error.message);
      throw error;
    }
  };

  return {
    routes: { combine: route },
    // Data controls: the imports are content (in Export, cleared by Reset with what's staged); a commit or Undo at work holds content operations.
    content: {
      busy: () => working > 0,
      snapshot: async () => {
        const stored = await contentState(file);
        return { data: {}, files: stored ? [{ path: combineImportsPath, data: stored.data }] : [] };
      },
      reset: async expected => {
        const stored = await contentState(file);
        resetSource(stored, expected[combineImportsPath], !Object.keys(await load()).length);
        imports = {};
        previews.clear(); keys.clear();
        await rm(stagingRoot, { recursive: true, force: true });
        if (stored) { await save(); await syncContentState(file); }
      },
    },
    async start() {
      await load();
      // What's staged for an import that isn't staging or committing any more (a restart came between its end and the clean-up) goes now.
      for (const name of await readdir(stagingRoot).catch(() => [] as string[])) {
        if (!["staging", "committing"].includes(imports[name]?.state ?? "")) await rm(staging(name), { recursive: true, force: true });
      }
      // A commit cut off by a restart completes now; an Undo or Cancel cut off finishes its removal.
      for (const found of Object.values(imports).filter(record => record.state === "committing")) {
        void serial(() => apply(found)).catch(error => context.logs.warning("combine", `resuming import=${found.id}: ${describe(error)}`));
      }
      for (const found of Object.values(imports).filter(record => record.state === "undoing" || record.state === "cancelling")) {
        void serial(async () => { await rollBack(found, await undoPlan(found), found.state === "undoing" ? "undone" : "cancelled"); })
          .catch(error => context.logs.warning("combine", `resuming import=${found.id}: ${describe(error)}`));
      }
      await expire();
      timer = setInterval(() => void expire().catch(() => {}), 3_600_000);
      (timer as { unref?(): void }).unref?.();
    },
    async close() { if (timer) clearInterval(timer); },
  };
};

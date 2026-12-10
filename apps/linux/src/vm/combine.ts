// Decision 0083 (0068's round 13): a computer's side of a device joining it with its own data. Not on This iPhone.
// - GET    /api/combine                          available, the format version, whether this computer is empty (Move), its counts, who is combining now; `away`:
//                                                it takes the iPhone app's chats from while it was away (decision 0085)
// - POST   /api/combine/preview                  {manifest, device?} -> the preview (10 minutes): will be added, to review, already there, will run here,
//                                                stays on the device, never moves; the keys offered; the name question; the Tabs
// - POST   /api/combine/imports                  {preview, keys, name} -> an import, staging; one import at a time (409 naming the other device)
// - PUT    /api/combine/imports/:id/chats/:item   a chat's conversation package, staged (nothing is visible before the commit)
// - PUT    /api/combine/imports/:id/skills/:item  one of the person's own skills, as a .skill package (part 1b): staged if it's the one the preview listed
// - PUT    /api/combine/imports/:id/keys          {keys: [{provider, key}]}: only the chosen providers; kept in memory until the commit, never written or logged
// - GET    /api/combine/imports/:id               its state, what's still missing, and its receipt once committed
// - POST   /api/combine/imports/:id/commit        applies everything from a journal (a commit cut off by a restart completes at start), records each item made in
//                                                the import's ledger, adds the summary card to Main chat last, and answers with the receipt; again: the same receipt
// - POST   /api/combine/imports/:id/skip          {chats, keys, skills}: what the device couldn't send (a chat it can't package, a key it can't read); listed as not moved
// - DELETE /api/combine/imports/:id               Cancel: staging is dropped; a commit that can't finish is rolled back (what changed since stays, as with Undo)
// - GET    /api/combine/imports                   the list for Data controls
// - POST   /api/combine/imports/:id/undo          {confirm} -> first what will be removed and what stays (changed since), then removes the rest as one unit; 7 days
// - GET    /api/combine/labels                    the goals an import added, for their "From iPhone" label while it can be undone (chats carry theirs)
// The imports are content (Data controls exports them and Reset clears them): vm/state/combine-imports.json. What's staged, with the device's manifest, is
// in vm/combine-staging/<import> (outside what Data controls reads, so a large chat can't hold it up) until the commit, Cancel, 24 hours or Reset.
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OxError, type ImportedFrom, type ModelChoice } from "@openox/agent/linux";
import { appNavigationOf, phoneHostEnabled, readJSON, writeJSON, type AppNavigation } from "../config";
import { conversationPackageLimits, packageMessages, packageTitle, readConversationPackage } from "../conversation-package";
import { HTTPError, bodyBytes, json, payload } from "../http";
import { NewerVersion, ManifestError, combineVersion, copyCapBytes, fingerprintOf, goalKey, memoryLines, memorySuggestionLimit, normalize, previewMinutes, readManifest,
  skillFingerprint, stagingHours, todoKey, undoDays, type ChatItem, type GoalItem, type Manifest, type MemoryItem, type SkillItem, type TodoItem } from "./combine-format";
import { agentDocuments, descriptionSetUp, nameSetUp, soulSetUp } from "./combine-package";
import type { VMContext, VMFactory } from "./context";
import { contentState, resetSource, syncContentState } from "./content-state";
import { hasProfileSkill, profileSkillNames, resolveSkill, skillCatalog, writeProfileSkill } from "./skills-files";
import { decodeSkillPackage, packageLimits } from "./skills-package";

export const combineImportsPath = "vm/state/combine-imports.json";

const day = 86_400_000;
/** The largest manifest a preview reads: 20,000 items within the stores' own limits. */
const manifestBytes = 32 * 1_048_576;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
// Undoing and cancelling are recorded before anything is removed, so a restart in between finishes the removal rather than the commit.
type State = "staging" | "committing" | "committed" | "cancelled" | "undone" | "expired" | "undoing" | "cancelling";
type Ledger =
  // `messages`: an away chat's (decision 0085), for its card.
  | { kind: "chat"; source: string; fingerprint: string; conversation: number; title: string; lastActivity: number | null; main?: true; adopted?: string; messages?: number }
  | { kind: "memory"; source: string; candidate: string; text: string }
  | { kind: "goal"; source: string; goal: string; revision: number; state: string; notes: { lines: number; hash: string } }
  | { kind: "todo"; source: string; todo: string; revision: number; reminder: boolean; state: string; due?: true }
  // The agent's name, and with part 1b its SOUL and description when they changed (before: null when there was none).
  | { kind: "identity"; before: string; after: string; soul?: { before: string | null; after: string }; description?: { before: string | null; after: string } }
  // A skill the import added under `name`; `already` when one with the same steps was here by the commit (nothing to remove).
  | { kind: "skill"; source: string; name: string; fingerprint: string; already?: true }
  | { kind: "model"; before: ModelChoice | null; after: ModelChoice }
  | { kind: "tabs"; before: AppNavigation | null; after: AppNavigation }
  | { kind: "key"; provider: string }
  | { kind: "card"; conversation: number; entry: number; card: Record<string, unknown> };
type Plan = { mode: "combine" | "move"; chats: string[]; memory: string[]; goals: string[]; todos: string[]; name: "computer" | "phone"; tabs: boolean; keys: string[];
  already: number; notMoved: { reason: string; count?: number }[]; kept: string[];
  /** Part 1b: the person's own skills to add, and whether the device's default model comes (Move). */
  skills?: string[]; model?: boolean;
  /** What the device couldn't send: listed as not moved. */
  skip?: { chats: string[]; keys: string[]; skills?: string[] };
  /** Memory lines too long for a suggestion (the review's limit). */
  tooLong?: number;
  /** Part 3b: chats a computer's copy leaves on it, over This iPhone's cap for their files. */
  tooBig?: number;
  /** The device's reminders (its Todo IDs) that were still to come when it held them: only these are sent here. Unknown: those not yet due. */
  upcoming?: string[];
  /** Part 3 (5.6's rule for every kind): what this import found already here, by its key here (a chat's conversation, a goal's or a to-do's ID, a memory
   * line, a skill's name) and the device's own item. Undoing another import that brought it keeps it, and hands it to this one. */
  also?: Also };
type Also = Record<"chats" | "goals" | "todos" | "memory" | "skills", { here: string; source: string }[]>;
type Receipt = { import: string; committedAt: number; undoUntil: number; added: { chats: number; goals: number; todos: number; reminders: number; keys: number; skills: number };
  review: number; already: number; card: { conversation: number; entry: number } | null;
  /** The device's reminders (its Todo IDs): taken here (the device stops them for good), or left with the device (this computer couldn't take them). */
  reminders: { taken: string[]; left: string[] };
  /** Decision 0085: an away space's import: the chat it brought (the app opens it), and how many of its items this computer couldn't take (a full store; the
   * card lists them, and the iPhone keeps nothing once it's here). */
  away?: { conversation: number | null; left: number } };
type ImportRecord = {
  id: string; caller: string; device: Manifest["device"]; state: State; createdAt: number; touchedAt: number; committedAt?: number; undoUntil?: number; undoneAt?: number;
  plan: Plan; ledger: Ledger[]; receipt?: Receipt;
  /** The commit's place: the chat being adopted, items left out (a full store, a key it couldn't save), what the name and Tabs were before it changed them,
   * and the last failure. */
  journal: { adopting?: string; skipped: string[]; tabsBefore?: AppNavigation | null; error?: string;
    /** The skill being written, and under which name; the computer's agent and default model before they change. */
    adoptingSkill?: { source: string; name: string }; agentBefore?: { name: string; soul?: string | null; description?: string | null }; modelBefore?: ModelChoice | null;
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
  const skillFile = (id: string, item: string) => join(staging(id), `${Buffer.from(item).toString("base64url")}.skill`);
  /** A staged item is written whole or not at all (part 2: a computer can stop while a device sends): under its own name only once it's all there. */
  const stage = async (file: string, data: Uint8Array) => {
    const part = `${file}.${crypto.randomUUID()}.part`;
    try {
      await writeFile(part, data, { mode: 0o600 });
      await rename(part, file);
    } catch (error) {
      await rm(part, { force: true });
      throw error;
    }
  };
  /** A skill's name that's free here: its own, else "{name}-from-iphone" (the device's kind), then "-2", "-3". */
  const freeName = (name: string, kind: string, taken: ReadonlySet<string>) => {
    if (!taken.has(name)) return name;
    const suffix = `-from-${kind.toLowerCase()}`, base = `${name.slice(0, 100 - suffix.length - 3).replace(/-+$/, "")}${suffix}`;
    let free = base;
    for (let n = 2; taken.has(free); n++) free = `${base}-${n}`;
    return free;
  };
  const sameModel = (a: ModelChoice | null | undefined, b: ModelChoice | null | undefined) => !!a && !!b && a.provider === b.provider && a.modelId === b.modelId
    && (a.thinkingLevel ?? null) === (b.thinkingLevel ?? null);
  /** The computer's agent as it is: its name, picture, SOUL and description, and whether the person set any of it. */
  const agentHere = async () => {
    const identity = await profile().identity.get(), documents = await agentDocuments(context);
    return { ...documents, name: identity.name, revision: identity.revision,
      setUp: nameSetUp(identity.name) || identity.avatarPath !== null || soulSetUp(documents.soul) || descriptionSetUp(documents.description) };
  };
  /** A skill's name is taken by any of the skills here, and by any folder in skills/ (one that doesn't load is still someone's). */
  const takenNames = async (catalog: { name: string }[]) => new Set([...catalog.map(skill => skill.name), ...await profileSkillNames(profile())]);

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
    // 0068's 5.4: empty also means the agent is the one OpenOx starts with, so Move never replaces an agent the person set up here.
    const agent = await agentHere(), skills = (await profileSkillNames(profile())).length;
    return { chats, used, memory, goals, todos, reviewing, agent, skills, empty: !used.length && !memory.length && !goals.length && !todos.length && !agent.setUp };
  };
  // For the device's choice screen (part 2): what this computer has, beside what the device has.
  const counts = (value: Awaited<ReturnType<typeof inventory>>) => ({ chats: value.used.length, memories: value.memory.length, goals: value.goals.length, todos: value.todos.length,
    skills: value.skills });
  // An Undo or Cancel not yet finished holds new imports back too: they'd find its items still here.
  const busy = async (host?: string) => Object.values(await load()).find(record => ["staging", "committing", "undoing", "cancelling"].includes(record.state)
    && (host === undefined || record.device.host !== host));

  /** This Host's own chats, by their package IDs (as its own package names them). */
  const ownChats = async () => {
    const ids = new Set<string>();
    for (let cursor: Parameters<ReturnType<typeof profile>["list"]>[1] | undefined, guard = 0; guard < 200; guard++) {
      const page = await profile().list(100, cursor);
      for (const chat of page.items) ids.add(`chat:${chat.createdAt}:${chat.id}`);
      cursor = page.next;
      if (!cursor) break;
    }
    return ids;
  };

  /** Works out what happens to each item (0068's 5.5 and 5.6), against this computer as it is now. */
  const planOf = async (manifest: Manifest) => {
    const here = await inventory();
    // Decision 0085: the chat from while this computer was away joins it as it is; it never replaces anything here (never Move), whatever this computer has.
    const away = manifest.away !== undefined;
    const mode: Plan["mode"] = here.empty && !away ? "move" : "combine";
    // A chat an earlier import from this device brought, unchanged since on the device: where it is here.
    const earlier = new Map(Object.values(imports).filter(record => record.state === "committed" && record.device.host === manifest.device.host)
      .flatMap(record => record.ledger.flatMap((entry): [string, number][] => entry.kind === "chat" ? [[`${entry.source}\u0000${entry.fingerprint}`, entry.conversation]] : [])));
    const memory = new Set([...here.memory, ...here.reviewing].map(normalize));
    const chats = manifest.items.filter((item): item is ChatItem => item.kind === "chat");
    const added = { chats: [] as ChatItem[], goals: [] as GoalItem[], todos: [] as TodoItem[], skills: [] as (SkillItem & { as?: string })[] }, review: MemoryItem[] = [],
      already: string[] = [], tooLong: string[] = [];
    // A skill with the same steps as one here (whatever its name) is kept once; one whose name is in use here comes under another.
    const catalog = await skillCatalog(context), names = await takenNames(catalog);
    const also: Also = { chats: [], goals: [], todos: [], memory: [], skills: [] };
    // Part 3b: a computer's copy coming back to the device a combine brought a chat from leaves that chat out while it's still here.
    const self = `${context.hostID}:${context.settings().profile.id}`, own = chats.some(chat => chat.from?.device === self) ? await ownChats() : new Set<string>();
    const back = (chat: ChatItem) => chat.from?.device === self && own.has(chat.from.source);
    // On This iPhone, a copy's chats come within the cap for their files, newest first; the rest stay on the computer.
    const over = new Set<string>(), tooBig: string[] = [];
    if (phoneHostEnabled()) {
      let used = 0;
      for (const chat of [...chats].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))) {
        if (chat.bytes === undefined || back(chat) || earlier.has(`${chat.id}\u0000${chat.fingerprint}`)) continue;
        if (used + chat.bytes > copyCapBytes()) over.add(chat.id);
        else used += chat.bytes;
      }
    }
    for (const chat of chats) {
      if (back(chat)) { already.push(chat.id); continue; }
      if (over.has(chat.id)) { tooBig.push(chat.id); continue; }
      const conversation = earlier.get(`${chat.id}\u0000${chat.fingerprint}`);
      if (conversation === undefined) added.chats.push(chat);
      else { already.push(chat.id); also.chats.push({ here: String(conversation), source: chat.id }); }
    }
    for (const item of manifest.items) {
      if (item.kind === "memory") {
        if (memory.has(normalize(item.text))) { already.push(item.id); also.memory.push({ here: normalize(item.text), source: item.id }); }
        else if (item.text.length > memorySuggestionLimit) tooLong.push(item.id);
        else review.push(item);
      }
      else if (item.kind === "goal") {
        const same = here.goals.find(goal => goalKey(goal.title, goal.outcome) === goalKey(item.title, item.outcome));
        if (same) { already.push(item.id); also.goals.push({ here: same.id, source: item.id }); } else added.goals.push(item);
      }
      else if (item.kind === "todo" && !item.completed) {
        const same = here.todos.find(todo => todoKey(todo.title, todo.dueAt) === todoKey(item.title, item.dueAt));
        if (same) { already.push(item.id); also.todos.push({ here: same.id, source: item.id }); } else added.todos.push(item);
      }
      else if (item.kind === "skill") {
        const same = catalog.find(skill => skillFingerprint(skill) === item.fingerprint);
        if (same) { already.push(item.id); also.skills.push({ here: same.name, source: item.id }); }
        else { const as = freeName(item.name, manifest.device.kind, names); added.skills.push({ ...item, ...as !== item.name ? { as } : {} }); names.add(as); }
      }
    }
    const reminders = added.todos.filter(todo => todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now());
    // The device's agent: only what the person set there (a name of their own, a SOUL other than OpenOx's, a description) can come, and it never clears what's
    // here. It comes with Move, and with Combine when this computer's agent wasn't set up; when both were, the person chooses. A picture never comes from a
    // phone (its core can't make one), so the computer's stays.
    const identity = here.agent, device = manifest.identity;
    const differs = [...nameSetUp(device.name) && normalize(device.name) !== normalize(identity.name) ? ["name"] : [],
      ...soulSetUp(device.soul) && device.soul.trim() !== (identity.soul ?? "").trim() ? ["soul"] : [],
      ...descriptionSetUp(device.description) && device.description.trim() !== (identity.description ?? "").trim() ? ["description"] : []];
    // An away space's agent stood in for this one: this computer's stays, and no keys or Tabs come from it.
    const agentTakes: "phone" | "computer" | "ask" = away || !differs.length ? "computer" : mode === "move" || !identity.setUp ? "phone" : "ask";
    const keyed = away ? [] : manifest.keys.map(key => ({ ...key, here: context.providers.hasKey(key.provider) }));
    const navigation = context.settings().appNavigation;
    const tabsDiffer = !away && !!manifest.tabs && JSON.stringify(manifest.tabs) !== JSON.stringify(navigation?.tabs ?? null);
    // With Move, the device's default model comes, if it's a built-in provider's and this computer has (or is given) its key.
    const model = mode === "move" && manifest.defaultModel ? manifest.defaultModel : null;
    return { mode, added, review, already, also, tooLong, tooBig, reminders, identity, agentTakes, differs, keyed, tabsDiffer, model, here };
  };

  const previewBody = (preview: Awaited<ReturnType<typeof planOf>>, manifest: Manifest, id: string, expiresAt: number) => ({
    preview: id, expiresAt, mode: preview.mode, device: manifest.device,
    add: { chats: preview.added.chats.length, goals: preview.added.goals.length, todos: preview.added.todos.length, skills: preview.added.skills.length,
      items: [...preview.added.chats.map(chat => ({ kind: "chat", id: chat.id, title: chat.title, ...chat.mainChat ? { mainChat: true } : {} })),
        ...preview.added.goals.map(goal => ({ kind: "goal", id: goal.id, title: goal.title })), ...preview.added.todos.map(todo => ({ kind: "todo", id: todo.id, title: todo.title })),
        ...preview.added.skills.map(skill => ({ kind: "skill", id: skill.id, title: skill.name, ...skill.as ? { as: skill.as } : {} }))] },
    review: { memories: preview.review.length, items: preview.review.map(item => ({ id: item.id, text: item.text })), tooLong: preview.tooLong.length },
    ...preview.tooBig.length ? { tooBig: { chats: preview.tooBig.length } } : {},
    already: { count: preview.already.length },
    run: { reminders: preview.reminders.length },
    stays: [...preview.model ? [] : ["model"], "deviceSettings"], never: ["passwords", "codes", "cards", "passkeys", ...manifest.device.kind === "Mac" ? ["signins"] : []],
    // The name question only when the names differ; the agent's `differs` says what else would change (part 2's screen words the question from it).
    keys: preview.keyed, name: preview.agentTakes === "ask" && preview.differs.includes("name") ? { device: manifest.identity.name, computer: preview.identity.name } : null,
    agent: { takes: preview.agentTakes, differs: preview.differs, device: { name: manifest.identity.name }, computer: { name: preview.identity.name } },
    model: preview.model ? { provider: preview.model.provider, modelId: preview.model.modelId, key: context.providers.hasKey(preview.model.provider) ? "here" : "choose" } : null,
    tabs: preview.mode === "move" ? { moves: !!manifest.tabs } : { differ: preview.tabsDiffer },
    ...manifest.away ? { away: true } : {},
  });

  const record = async (id: string) => {
    const found = (await load())[id];
    // Its own code: a device tells "not on this computer" (gone, as after a Reset) from a computer without combining, whose 404 has none.
    if (!found) throw new HTTPError(404, "That import isn't on this computer.", "combine_unknown");
    return found;
  };
  const mine = (found: ImportRecord, owner?: string) => { if (owner !== undefined && found.caller !== owner) throw new HTTPError(403, "Another device started this import."); };
  const missing = async (found: ImportRecord) => {
    const staged = new Set(await readdir(staging(found.id)).catch(() => [] as string[]));
    const skipped = { chats: new Set(found.plan.skip?.chats ?? []), keys: new Set(found.plan.skip?.keys ?? []), skills: new Set(found.plan.skip?.skills ?? []) };
    return { chats: found.plan.chats.filter(item => !skipped.chats.has(item) && !staged.has(`${Buffer.from(item).toString("base64url")}.conversation`)),
      keys: found.plan.keys.filter(provider => !skipped.keys.has(provider) && !keys.get(found.id)?.has(provider)),
      skills: (found.plan.skills ?? []).filter(item => !skipped.skills.has(item) && !staged.has(`${Buffer.from(item).toString("base64url")}.skill`)) };
  };
  /** What arrived, read once more before a commit starts: an item that doesn't read back (spoiled on the disk, or from before staged items were written
   * whole) is dropped, so it's missing again and the device sends it again. */
  const dropSpoiled = async (found: ImportRecord) => {
    const skipped = { chats: new Set(found.plan.skip?.chats ?? []), skills: new Set(found.plan.skip?.skills ?? []) };
    const listed = found.plan.skills?.length ? (await manifestOf(found)).items : [];
    let dropped = 0;
    const check = async (file: string, read: (data: Uint8Array) => void) => {
      const data = await readFile(file).catch(() => undefined);
      if (!data) return;
      try { read(new Uint8Array(data)); } catch { await rm(file, { force: true }); dropped++; }
    };
    for (const item of found.plan.chats) if (!skipped.chats.has(item)) await check(chatFile(found.id, item), data => { readConversationPackage(data); });
    for (const item of found.plan.skills ?? []) {
      if (skipped.skills.has(item)) continue;
      const entry = listed.find((value): value is SkillItem => value.kind === "skill" && value.id === item);
      await check(skillFile(found.id, item), data => {
        const skill = decodeSkillPackage(data);
        if (!entry || skill.name !== entry.name || skillFingerprint(skill) !== entry.fingerprint) throw new Error("Not the skill the preview listed");
      });
    }
    if (dropped) context.logs.warning("combine", `staged items dropped import=${found.id} count=${dropped}`);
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
    const skip = { chats: new Set(plan.skip?.chats ?? []), keys: new Set(plan.skip?.keys ?? []), skills: new Set(plan.skip?.skills ?? []) };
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
      // An away chat's messages (each of the person's and each reply), for its card.
      const messages = manifest.away ? readConversationPackage(new Uint8Array(await readFile(chatFile(found.id, source)))).turns.length : undefined;
      found.ledger.push({ kind: "chat", source, fingerprint: chat.fingerprint, conversation, title: summary.title, lastActivity: summary.lastActivity,
        ...summary.mainChat ? { main: true as const } : {}, ...messages !== undefined ? { messages } : {} });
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
    for (const source of plan.skills ?? []) {
      if (done("skill", source) || skip.skills.has(source)) continue;
      const item = items.get(source) as SkillItem;
      // Written before a restart but not yet recorded: that one, under the name it was given. Half written (its other files come before its SKILL.md), it can
      // only be this import's (the name was free when it was chosen), so it's written again.
      const pending = found.journal.adoptingSkill?.source === source ? found.journal.adoptingSkill : undefined;
      const writing = pending ? await resolveSkill(context, pending.name).catch(() => undefined) : undefined;
      let name = writing?.owner.kind === "profile" && skillFingerprint(writing) === item.fingerprint ? writing.name : undefined;
      if (pending && !writing && await hasProfileSkill(profile(), pending.name)) await profile().removeFile(`skills/${pending.name}`);
      if (name === undefined) {
        const skill = decodeSkillPackage(new Uint8Array(await readFile(skillFile(found.id, source))));
        const catalog = await skillCatalog(context), same = catalog.find(entry => skillFingerprint(entry) === item.fingerprint);
        if (same) {
          // Here by now (made since the preview): kept once, and Undo leaves it.
          found.ledger.push({ kind: "skill", source, name: same.name, fingerprint: item.fingerprint, already: true });
          await persist();
          continue;
        }
        name = freeName(item.name, found.device.kind, await takenNames(catalog));
        found.journal.adoptingSkill = { source, name };
        await persist();
        await writeProfileSkill(profile(), { ...skill, name });
      }
      // Its state as on the device, either way: a setting left here for that name (a skill removed some other way) doesn't apply to it.
      await context.setSkillEnabled?.(name, item.enabled);
      found.ledger.push({ kind: "skill", source, name, fingerprint: item.fingerprint });
      delete found.journal.adoptingSkill;
      await persist();
    }
    if (plan.skills?.length) context.emit({ type: "skills" });
    if (plan.name === "phone" && !done("identity")) {
      // The device's agent: what the person set there (its name, SOUL and description); what it doesn't have leaves the computer's as it is. What the
      // computer's were is recorded before they change, so a restart in between still leaves Undo something to put back.
      const device = manifest.identity, now = await agentHere();
      const named = nameSetUp(device.name) ? device.name : undefined, soul = soulSetUp(device.soul) ? device.soul : undefined;
      const description = descriptionSetUp(device.description) ? device.description : undefined;
      if (found.journal.agentBefore === undefined) {
        found.journal.agentBefore = { name: now.name, ...soul !== undefined && soul !== (now.soul ?? "") ? { soul: now.soul } : {},
          ...description !== undefined && description !== (now.description ?? "") ? { description: now.description } : {} };
        await persist();
      }
      const before = found.journal.agentBefore, after = named ?? before.name;
      if (named !== undefined && normalize(now.name) !== normalize(named)) await profile().identity.update({ expectedRevision: now.revision, name: named });
      if ("soul" in before && soul !== undefined && soul !== (now.soul ?? "")) await profile().setSoul(soul, now.soulRevision);
      if ("description" in before && description !== undefined && description !== (now.description ?? "")) {
        await profile().identity.saveDocument(description, now.descriptionRevision);
      }
      const entry: Extract<Ledger, { kind: "identity" }> = { kind: "identity", before: before.name, after,
        ...("soul" in before && soul !== undefined ? { soul: { before: before.soul ?? null, after: soul } } : {}),
        ...("description" in before && description !== undefined ? { description: { before: before.description ?? null, after: description } } : {}) };
      if (normalize(before.name) !== normalize(after) || entry.soul || entry.description) found.ledger.push(entry);
      delete found.journal.agentBefore;
      await persist();
      context.emit({ type: "identity" });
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
    if (plan.model && manifest.defaultModel && !done("model") && !found.journal.skipped.includes("model")) {
      // After the keys: the device's default model, if this computer can use it (its provider's key is here); otherwise the computer's stays, listed.
      if (!("modelBefore" in found.journal)) { found.journal.modelBefore = context.settings().defaultModel ?? null; await persist(); }
      let choice: ModelChoice | undefined;
      try { choice = context.providers.validChoice(manifest.defaultModel, { clamp: true }); } catch { choice = undefined; }
      if (choice) {
        if (!sameModel(context.settings().defaultModel, choice)) await context.updateSettings({ defaultModel: choice });
        found.ledger.push({ kind: "model", before: found.journal.modelBefore ?? null, after: choice });
      } else found.journal.skipped.push("model");
      delete found.journal.modelBefore;
      await persist();
    }
    const added = { chats: found.ledger.filter(entry => entry.kind === "chat").length, goals: found.ledger.filter(entry => entry.kind === "goal").length,
      todos: found.ledger.filter(entry => entry.kind === "todo").length, reminders: found.ledger.filter(entry => entry.kind === "todo" && entry.reminder).length,
      keys: found.ledger.filter(entry => entry.kind === "key").length, skills: found.ledger.filter(entry => entry.kind === "skill" && !entry.already).length };
    const review = found.ledger.filter(entry => entry.kind === "memory").length;
    // Decision 0085: an away import's chat, which its card and the app open (the newest, should a space have had two).
    const awayChats = manifest.away ? found.ledger.filter((entry): entry is Extract<Ledger, { kind: "chat" }> => entry.kind === "chat") : [];
    const awayChat = [...awayChats].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))[0]?.conversation ?? null;
    let card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card") ?? null;
    if (!card) {
      const main = await profile().mainConversation({ ...context.defaultModel() ? { createWith: context.defaultModel()! } : {} });
      if (main.id !== null) {
        const skipped = (prefix: string) => found.journal.skipped.filter(source => source.startsWith(prefix)).length;
        const counted = (reason: string, count: number) => count ? [{ reason, count }] : [];
        const notMoved = [...counted("chats", skip.chats.size), ...counted("skills", skip.skills.size), ...plan.notMoved, ...counted("keysFailed", skipped("key:")),
          ...counted("reviewFull", skipped("memory:")), ...counted("memoryLong", plan.tooLong ?? 0), ...counted("goalsFull", skipped("goal:")), ...counted("todosFull", skipped("todo:")),
          ...counted("files", plan.tooBig ?? 0)];
        // What stayed as the computer had it (its agent, by name), and what of the device's agent came: by its name, or the parts without it.
        const kept = [...plan.kept, ...found.journal.skipped.includes("model") ? ["model"] : []];
        const came = found.ledger.find((entry): entry is Extract<Ledger, { kind: "identity" }> => entry.kind === "identity");
        const renamed = !!came && normalize(came.before) !== normalize(came.after);
        const data = { import: found.id, device: found.device.name, deviceKind: found.device.kind, at: found.committedAt, undoUntil: until, added, review, already: plan.already,
          notMoved, kept, ...kept.includes("agent") ? { agent: (await profile().identity.get()).name } : {},
          ...renamed ? { agentFrom: came.after } : came ? { agentParts: [...came.soul ? ["soul"] : [], ...came.description ? ["description"] : []] } : {},
          ...manifest.away ? { away: { asleep: manifest.away.asleep, messages: awayChats.reduce((total, entry) => total + (entry.messages ?? 0), 0), conversation: awayChat } } : {} };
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
      reminders: { taken: reminding.filter(item => !found.journal.skipped.includes(item.id)).map(device), left: reminding.filter(item => found.journal.skipped.includes(item.id)).map(device) },
      ...manifest.away ? { away: { conversation: awayChat, left: found.journal.skipped.length + skip.chats.size + skip.skills.size + (plan.tooLong ?? 0) } } : {} };
    found.state = "committed";
    await save();
    await rm(staging(found.id), { recursive: true, force: true });
    context.logs.info("combine", `committed import=${found.id} chats=${added.chats} review=${review} goals=${added.goals} todos=${added.todos} keys=${added.keys}`
      + ` skills=${added.skills} left=${found.journal.skipped.length + skip.chats.size + skip.skills.size}${manifest.away ? " away=1" : ""}`);
    context.emit({ type: "settings" });
    return found.receipt;
  };

  /** What never moves, for the summary: website sign-ins only where the device has a browser (a computer; This iPhone's core has none), and secrets always. */
  const neverMoved = (manifest: Manifest) => [...phoneHostEnabled() ? [{ reason: "computerOnly" }] : manifest.device.kind === "Mac" ? [{ reason: "signins" }] : [],
    { reason: "secrets" }];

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
    // 5.6's rule for every kind (part 3): what a later import found already here, because this one brought it, came from both. It stays, and goes to that
    // import's ledger under its device's own item, so undoing that one too takes it away (and gives that device its reminder back). Again after a restart,
    // it isn't added twice. Only a later one: an earlier import that found the same line (or name) before, then gone, didn't find this one.
    const others = Object.values(imports).filter(record => record.id !== found.id && record.state === "committed" && (record.committedAt ?? 0) > (found.committedAt ?? 0));
    const shared: { kind: string; title: string; device: string }[] = [];
    const share = (kind: keyof Also, key: string, entry: Extract<Ledger, { source: string }>, same: (other: Ledger) => boolean, title: { kind: string; title: string }) => {
      const by = others.flatMap(record => (record.plan.also?.[kind] ?? []).filter(item => item.here === key).map(item => ({ record, source: item.source })))[0];
      if (!by) return false;
      shared.push({ ...title, device: by.record.device.name });
      work.push(async () => { if (!by.record.ledger.some(same)) by.record.ledger.push({ ...entry, source: by.source }); });
      return true;
    };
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
        else if (share("chats", String(entry.conversation), entry, other => other.kind === "chat" && other.conversation === entry.conversation,
          { kind: "chat", title: summary.title })) continue;
        else removeChat(entry.conversation, summary.title);
      } else if (entry.kind === "memory") {
        const record = await profile().review.get(entry.candidate).catch(() => null);
        if (!record) continue;
        if (["pending", "needs_review", "accepted"].includes(record.candidate.status) && share("memory", normalize(entry.text), entry,
          other => other.kind === "memory" && other.candidate === entry.candidate, { kind: "memory", title: entry.text })) continue;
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
        else if (share("goals", goal.id, entry, other => other.kind === "goal" && other.goal === goal.id, { kind: "goal", title: goal.title })) continue;
        else { removes.push({ kind: "goal", title: goal.title }); work.push(async () => { await profile().goals.delete(goal.id, goal.revision); }); }
      } else if (entry.kind === "todo") {
        const todo = todos.get(entry.todo), device = entry.source.slice("todo:".length), due = entry.due === true;
        if (!todo || todoState(todo) !== entry.state) {
          // Deleted here or changed here: it's the computer's, and the device doesn't get its reminder back.
          if (todo) stays.push({ kind: "todo", title: todo.title, reason: "edited" });
          if (due) settled.push(device);
          continue;
        }
        if (share("todos", todo.id, entry, other => other.kind === "todo" && other.todo === todo.id, { kind: due ? "reminder" : "todo", title: todo.title })) {
          // It stays here for the other device, and goes off here: this device doesn't get its reminder back.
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
        // Each part the import changed goes back unless it was changed since (then it stays, listed). The agent it brought is one line when its name came;
        // otherwise each part that goes is.
        const now = await agentHere(), parts: { kind: string; title: string; run: () => Promise<void> }[] = [];
        if (normalize(entry.before) !== normalize(entry.after)) {
          if (now.name === entry.after) parts.push({ kind: "agent", title: entry.after, run: async () => {
            const identity = await profile().identity.get();
            await profile().identity.update({ expectedRevision: identity.revision, name: entry.before });
          } });
          else stays.push({ kind: "name", title: now.name, reason: "edited" });
        }
        if (entry.soul) {
          const soul = entry.soul;
          if ((now.soul ?? "") === soul.after) parts.push({ kind: "soul", title: "SOUL", run: async () => { await profile().setSoul(soul.before ?? "", (await agentDocuments(context)).soulRevision); } });
          else stays.push({ kind: "soul", title: "SOUL", reason: "edited" });
        }
        if (entry.description) {
          const description = entry.description;
          if ((now.description ?? "") === description.after) parts.push({ kind: "description", title: "Identity.md", run: async () => {
            await profile().identity.saveDocument(description.before ?? "", (await agentDocuments(context)).descriptionRevision);
          } });
          else stays.push({ kind: "description", title: "Identity.md", reason: "edited" });
        }
        if (parts.length) {
          const shown = parts.some(part => part.kind === "agent") ? parts.filter(part => part.kind === "agent") : parts;
          removes.push(...shown.map(({ kind, title }) => ({ kind, title })));
          work.push(async () => { for (const part of parts) await part.run(); context.emit({ type: "identity" }); });
        }
      } else if (entry.kind === "skill") {
        if (entry.already) continue;
        const skill = await resolveSkill(context, entry.name).catch(() => undefined);
        if (skill?.owner.kind !== "profile") continue;
        if (skillFingerprint(skill) !== entry.fingerprint) stays.push({ kind: "skill", title: entry.name, reason: "edited" });
        else if (share("skills", entry.name, entry, other => other.kind === "skill" && other.name === entry.name && !other.already,
          { kind: "skill", title: entry.name })) continue;
        else {
          removes.push({ kind: "skill", title: entry.name });
          work.push(async () => {
            await profile().removeFile(`skills/${entry.name}`);
            await context.forgetSkill?.(entry.name);
            context.emit({ type: "skills" });
          });
        }
      } else if (entry.kind === "model") {
        if (sameModel(context.settings().defaultModel, entry.after)) {
          removes.push({ kind: "model", title: `${entry.after.provider}/${entry.after.modelId}` });
          work.push(async () => { await context.updateSettings({ defaultModel: entry.before ?? undefined }); });
        } else stays.push({ kind: "model", title: "", reason: "edited" });
      } else if (entry.kind === "tabs") {
        if (JSON.stringify(context.settings().appNavigation ?? null) === JSON.stringify(entry.after)) {
          removes.push({ kind: "tabs", title: "" });
          work.push(async () => { await context.updateSettings({ appNavigation: entry.before ?? undefined }); });
        } else stays.push({ kind: "tabs", title: "", reason: "edited" });
      } else if (entry.kind === "key") keysKept.push(entry.provider);
    }
    return { removes, stays, shared, keys: keysKept, work, removedChats, settled, decisions };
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
    // Finished imports keep what the list and later imports need: a committed one past its Undo, only its chats' sources (so they aren't brought twice)
    // and a digest of each as it came here, not its title (part 3b: a copy for the device that brought it can still tell it hasn't changed since).
    const finished = (found: ImportRecord) => ["cancelled", "expired", "undone"].includes(found.state) || found.state === "committed" && (found.undoUntil ?? 0) <= Date.now();
    for (const found of Object.values(imports).filter(finished)) {
      // An undone card keeps its mark (a restart may have come before it), before the card's record goes.
      const card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card");
      if (found.state === "undone" && card) await markUndone(found, card);
      const ledger = found.state === "committed" ? found.ledger.flatMap((entry): Ledger[] => entry.kind === "chat"
        ? [{ kind: "chat", source: entry.source, fingerprint: entry.fingerprint, conversation: entry.conversation, title: "", lastActivity: null,
          ...entry.adopted ? { adopted: entry.adopted } : entry.lastActivity !== null ? { adopted: fingerprintOf([entry.title, entry.lastActivity]) } : {} }] : []) : [];
      if (JSON.stringify(ledger) !== JSON.stringify(found.ledger)
        || found.plan.chats.length + found.plan.memory.length + found.plan.goals.length + found.plan.todos.length + (found.plan.skills?.length ?? 0)) {
        found.ledger = ledger;
        found.plan = { ...found.plan, chats: [], memory: [], goals: [], todos: [], skills: [], upcoming: undefined };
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
          busy: other ? { device: other.device.name, host: other.device.host, import: other.id, since: other.createdAt } : null,
          // Decision 0085: a computer takes the iPhone app's chat from while it was away (This iPhone's own core isn't one).
          ...phoneHostEnabled() ? {} : { away: true } };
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
          todos: plan.added.todos.map(todo => todo.id), name: plan.agentTakes === "phone" ? "phone" : "computer", tabs: plan.mode === "move" && !!manifest.tabs,
          keys: [], already: plan.already.length, skills: plan.added.skills.map(skill => skill.id), model: !!plan.model,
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
        // The person's answer counts only when the preview asked; otherwise the agent comes as worked out (Move, or only the device's set up).
        const name = fresh.agentTakes === "ask" ? body.name === "phone" ? "phone" : "computer" : fresh.agentTakes;
        const notChosen = [...offered].filter(provider => !chosen.includes(provider)).length;
        const plan: Plan = { ...preview.plan, mode: fresh.mode, chats: fresh.added.chats.map(chat => chat.id), memory: fresh.review.map(item => item.id),
          goals: fresh.added.goals.map(goal => goal.id), todos: fresh.added.todos.map(todo => todo.id), already: fresh.already.length, also: fresh.also, tooLong: fresh.tooLong.length,
          ...fresh.tooBig.length ? { tooBig: fresh.tooBig.length } : {}, name, keys: chosen,
          tabs: fresh.mode === "move" && !!preview.manifest.tabs, skills: fresh.added.skills.map(skill => skill.id), model: !!fresh.model,
          // An away space never held a password or a sign-in: nothing to say about what never moves.
          notMoved: [...notChosen ? [{ reason: "keys", count: notChosen }] : [], ...preview.manifest.away ? [] : neverMoved(preview.manifest)],
          kept: [...fresh.mode === "combine" && fresh.tabsDiffer ? ["tabs"] : [], ...fresh.agentTakes === "ask" && name === "computer" ? ["agent"] : []] };
        const id = crypto.randomUUID(), now = Date.now();
        imports[id] = { id, caller: owner ?? "", device: preview.manifest.device, state: "staging", createdAt: now, touchedAt: now, plan, journal: { skipped: [] }, ledger: [] };
        previews.delete(preview.id);
        // The manifest (the device's memory lines, goals and Todos) waits with the staged chats, and goes with them.
        await mkdir(staging(id), { recursive: true, mode: 0o700 });
        await writeFile(manifestFile(id), JSON.stringify(preview.manifest), { mode: 0o600 });
        await save();
        context.logs.info("combine", `import=${id} from=${preview.manifest.device.kind} mode=${plan.mode} chats=${plan.chats.length} review=${plan.memory.length}`
          + ` skills=${plan.skills?.length ?? 0}`);
        return { import: id, mode: plan.mode, chats: plan.chats, keys: plan.keys, skills: plan.skills ?? [] };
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
          await stage(chatFile(id, item), data);
          found.touchedAt = Date.now();
          await save();
          return { staged: item };
        }));
      }
      if (parts.length === 4 && parts[2] === "skills" && request.method === "PUT") {
        const item = decodeURIComponent(parts[3]!);
        const data = await bodyBytes(request, packageLimits.archive, "This skill is too large to move.");
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          if (!(found.plan.skills ?? []).includes(item)) throw new HTTPError(404, "That skill isn't part of this import.");
          const listed = (await manifestOf(found)).items.find((entry): entry is SkillItem => entry.kind === "skill" && entry.id === item);
          let skill;
          try { skill = decodeSkillPackage(data); } catch (error) { throw new HTTPError(400, describe(error)); }
          // Only the skill the preview listed: its name and its steps.
          if (!listed || skill.name !== listed.name || skillFingerprint(skill) !== listed.fingerprint) throw new HTTPError(400, "This isn't the skill the preview listed.");
          await mkdir(staging(id), { recursive: true, mode: 0o700 });
          await stage(skillFile(id, item), data);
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
        const body = await payload<{ chats?: unknown; keys?: unknown; skills?: unknown }>(request);
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          const listed = (value: unknown, known: string[]) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && known.includes(entry)) : [];
          const skip = found.plan.skip ?? { chats: [], keys: [] };
          found.plan.skip = { chats: [...new Set([...skip.chats, ...listed(body.chats, found.plan.chats)])], keys: [...new Set([...skip.keys, ...listed(body.keys, found.plan.keys)])],
            skills: [...new Set([...skip.skills ?? [], ...listed(body.skills, found.plan.skills ?? [])])] };
          for (const item of found.plan.skip.chats) await rm(chatFile(id, item), { force: true });
          for (const item of found.plan.skip.skills ?? []) await rm(skillFile(id, item), { force: true });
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
        // What became of it answers any paired device (the one that started it may have been paired again since); only a staging import is its own.
        if (found.state === "committed" && found.receipt) return found.receipt;
        if (found.state !== "staging" && found.state !== "committing") throw new HTTPError(409, found.state === "expired" ? "Start again" : "This import can't be committed.", "combine_state");
        if (found.state === "staging") mine(found, owner);
        if (found.state === "staging") {
          await dropSpoiled(found);
          const left = await missing(found);
          if (left.chats.length || left.keys.length || left.skills.length) {
            throw new HTTPError(409, `Not everything has arrived yet: ${left.chats.length} chats, ${left.skills.length} skills, ${left.keys.length} keys.`, "combine_missing");
          }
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
          // Any paired device can cancel it too, so a device paired again (or gone) doesn't hold the computer for a day.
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
          if (body.confirm !== true && !resuming) return { import: id, removes: plan.removes, stays: plan.stays, shared: plan.shared, keys: plan.keys };
          const result = await rollBack(found, plan, "undone");
          return { import: id, state: "undone", removed: result.removed, kept: plan.stays, shared: plan.shared, reminders: result.reminders };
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

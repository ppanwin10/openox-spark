// Decision 0083 (0068's round 13): a computer's side of a device joining it with its own data. Not on This iPhone.
// - GET    /api/combine                          available, the format version, whether this computer is empty (Move), its counts, who is combining now; `away`:
//                                                it takes the iPhone app's chats from while it was away (decision 0085); `difference` (decision 0105, step 4):
//                                                the kinds it merges by difference, and with ?device={install}, `last`, that device's last merge here
// - POST   /api/combine/preview                  {manifest, device?} -> the preview (10 minutes): will be added, to review, already there, will run here,
//                                                stays on the device, never moves; the keys offered; the name question; the Tabs; by difference, what
//                                                will be updated, what was deleted here, what an Undo took back, and whether there's nothing new
// - POST   /api/combine/imports                  {preview, keys, name, again?} -> an import, staging; one import at a time (409 naming the other device); by
//                                                difference, `again` brings back what an Undo took, and nothing new is 409 `combine_nothing`
// - PUT    /api/combine/imports/:id/chats/:item   a chat's conversation package, staged (nothing is visible before the commit)
// - PUT    /api/combine/imports/:id/skills/:item  one of the person's own skills, as a .skill package (part 1b): staged if it's the one the preview listed
// - PUT    /api/combine/imports/:id/keys          {keys: [{provider, key}]}: only the chosen providers; kept in memory until the commit, never written or logged
// - GET    /api/combine/imports/:id               its state, what's still missing, and its receipt once committed
// - POST   /api/combine/imports/:id/commit        applies everything from a journal (a commit cut off by a restart completes at start), records each item made in
//                                                the import's ledger, adds the summary card to Main chat last, and answers with the receipt; again: the same receipt
// - POST   /api/combine/imports/:id/skip          {chats, keys, skills}: what the device couldn't send (a chat it can't package, a key it can't read); listed as not moved.
//                                                Decision 0105 (step 4, 4b): `lost`, chats whose place the device lost (409 `mark_missing` from its package): not
//                                                moved, and reset, so the next merge brings them whole
// - DELETE /api/combine/imports/:id               Cancel: staging is dropped; a commit that can't finish is rolled back (what changed since stays, as with Undo)
// - GET    /api/combine/imports                   the list for Data controls
// - POST   /api/combine/imports/:id/undo          {confirm} -> first what will be removed and what stays (changed since), then removes the rest as one unit; 7 days
// - GET    /api/combine/labels                    the goals an import added, for their "From iPhone" label while it can be undone (chats carry theirs)
// - GET    /api/combine/forks/:id                 decision 0105 (step 4, 4b): the chat that took the place of one an Undo replaced by a fork, if any
// The imports are content (Data controls exports them and Reset clears them): vm/state/combine-imports.json. What's staged, with the device's manifest, is
// in vm/combine-staging/<import> (outside what Data controls reads, so a large chat can't hold it up) until the commit, Cancel, 24 hours or Reset.
// Decision 0105 (step 4; decision 0117), OPENOX_COMBINE_DIFFERENCE: a device's own agent merges back by difference. Each merge by difference leaves a mark
// of each item it brought or found here (what the device had, and what this computer had, then); marks outlive Undo's 7 days. The next merge takes only
// what changed since: a memory line once (declined or not), a goal's or to-do's changed fields one by one through the stores' own rule (the latest change
// wins, each field answered once by its receipt). What an Undo took back stays out unless it changed on the device since, or the device asks for it again.
// 4b, chats: a chat's mark is the device's entry its last merge reached (`upTo`) and the chat here as that merge left it. The device then sends only the turns
// after that entry (`parts`, checked as they're staged: 400 `part_mismatch`), appended to the chat here if it didn't go on here since, else to a branch of it;
// a chat deleted here that went on on the device comes back whole; its title, pin, archive and recall merge one by one (3d's rule); a chat brought before
// 4b is matched once by its messages. Undo takes appended messages back by a fork of the chat that takes its place (GET /api/combine/forks/:id: where a chat
// an Undo replaced went, for a page showing it). A chat whose place the device lost (`lost`) is reset: the next merge brings it whole.
// Decision 0117 (4d), an away import with OPENOX_COMBINE_DIFFERENCE: its receipt says what became of each of the away space's items (`items`: brought,
// already here, or left, with why), so the iPhone app keeps in the space only what didn't reach this computer. What the preview found here is checked again
// at the commit (what isn't here any more comes as a new item would), and a goal or to-do found here whose notes differ gets the device's new lines added.
// 4c, the person's own skills and the agent, only for the kinds the device's `merges` names: a skill changed only on the device updates the skill here, its
// files from before kept as Profile content for Undo (combine-skills.ts); changed here too, it comes as a copy; in use, it's left for the next merge. Each
// part of the agent (its name, SOUL and description) is marked as the device and this computer had it, so the agent's question asks only about a part the
// device changed since, and the commit writes only the parts the person took.
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chatFields, contentRevision, OxError, type ChatField, type Goal, type ImportedFrom, type ModelChoice, type Todo } from "@openox/agent/linux";
import { appNavigationOf, combineDifferenceEnabled, editOrderEnabled, phoneHostEnabled, readJSON, writeJSON, type AppNavigation } from "../config";
import { conversationPackageLimits, groupKey, packageMessages, packageTitle, readConversationPackage, type ConversationPackage } from "../conversation-package";
import { HTTPError, bodyBytes, json, payload } from "../http";
import { NewerVersion, ManifestError, combineVersion, copyCapBytes, differenceKinds, fingerprintOf, goalFields, goalKey, memoryLines, memorySuggestionLimit, normalize,
  previewMinutes, readManifest, skillFingerprint, stagingHours, todoFields, todoKey, undoDays, type ChatItem, type GoalItem, type Manifest, type MemoryItem,
  type SkillItem, type TodoItem } from "./combine-format";
import { agentDocuments, descriptionSetUp, nameSetUp, soulSetUp } from "./combine-package";
import { beforeImage, beforeImages, deviceFiles, planSkills, restoreSkill, skillState, updateSkill, type SkillStep, type SkillUpdate } from "./combine-skills";
import type { VMContext, VMFactory } from "./context";
import { contentState, resetSource, syncContentState } from "./content-state";
import { hasProfileSkill, profileSkillNames, resolveSkill, skillCatalog, writeProfileSkill } from "./skills-files";
import { decodeSkillPackage, packageLimits } from "./skills-package";

export const combineImportsPath = "vm/state/combine-imports.json";

const day = 86_400_000;
/** The largest manifest a preview reads: 20,000 items within the stores' own limits. */
const manifestBytes = 32 * 1_048_576;
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
/** Decision 0105 (step 4, 4c): the agent's parts, each merged by difference on its own; and one as a digest: its name (ignoring case and spacing), its SOUL
 * and its description as set up (none otherwise). */
const agentParts = ["name", "soul", "description"] as const;
type AgentPart = typeof agentParts[number];
const agentDigest = (part: AgentPart, agent: { name: string; soul?: string | null; description?: string | null }) => fingerprintOf(part === "name"
  ? normalize(agent.name) : part === "soul" ? soulSetUp(agent.soul) ? agent.soul.trim() : null : descriptionSetUp(agent.description) ? agent.description.trim() : null);
// Undoing and cancelling are recorded before anything is removed, so a restart in between finishes the removal rather than the commit.
type State = "staging" | "committing" | "committed" | "cancelled" | "undone" | "expired" | "undoing" | "cancelling";
/** Decision 0105 (step 4, 4a): what a merge by difference compares of a goal or to-do, field by field: a goal's title, outcome, notes and done; a to-do's
 * title, notes, done and due time (its instant and zone, as one). 4b: and of a chat, its title, pin, archive and recall (on: used in other chats). */
type Field = "title" | "outcome" | "notes" | "completed" | "due";
type Values = { title?: string; outcome?: string; notes?: string; completed?: boolean; due?: [string | null, string | null]; favorite?: boolean; archived?: boolean;
  recall?: boolean };
type Ledger =
  // `messages`: an away chat's (decision 0085), for its card. Decision 0105 (step 4, 4b): `back`, a chat deleted here that went on on the device, back whole.
  | { kind: "chat"; source: string; fingerprint: string; conversation: number; title: string; lastActivity: number | null; main?: true; adopted?: string; messages?: number;
    back?: true }
  | { kind: "memory"; source: string; candidate: string; text: string }
  | { kind: "goal"; source: string; goal: string; revision: number; state: string; notes: { lines: number; hash: string } }
  | { kind: "todo"; source: string; todo: string; revision: number; reminder: boolean; state: string; due?: true }
  // The agent's name, and with part 1b its SOUL and description when they changed (before: null when there was none). Decision 0105 (step 4, 4c): `parts`,
  // the parts the person took when the merge asked only about those the device changed since.
  | { kind: "identity"; before: string; after: string; soul?: { before: string | null; after: string }; description?: { before: string | null; after: string };
    parts?: AgentPart[] }
  // A skill the import added under `name`; `already` when one with the same steps was here by the commit (nothing to remove).
  | { kind: "skill"; source: string; name: string; fingerprint: string; already?: true }
  // Decision 0105 (step 4, 4c): a skill here a merge updated with the device's version: the skill (`name`), its files from before (`image`, Profile content
  // until Undo ends) and its fingerprint before and after. New, as the kinds below: a build without it skips it.
  | { kind: "skill.update"; source: string; name: string; image: string; before: string; after: string }
  | { kind: "model"; before: ModelChoice | null; after: ModelChoice }
  | { kind: "tabs"; before: AppNavigation | null; after: AppNavigation }
  | { kind: "key"; provider: string }
  | { kind: "card"; conversation: number; entry: number; card: Record<string, unknown> }
  // Decision 0105 (step 4, 4a): a merge by difference's mark of one of the device's items, for its next merge: a memory line by its id; a goal or to-do with
  // the item here and its revision once merged, what the device had (`device`) and what this computer had (`now`) then. `long`: a memory line too long to
  // suggest, said once. `gone`: an item deleted here since, which the device had changed. Marks outlive Undo's 7 days; an undone import's are what it took
  // back. New kinds, as are the two below: a build without them skips them. 4b, a chat's: the chat here (`conversation`), the device's entry that ended the
  // last turn brought (`upTo`, never past what was staged) and its turns then, the chat's last message here once merged (`here`), and its title, pin,
  // archive and recall as `device` and `now`. `reset`: the device lost its place in the chat; it outranks every earlier mark of the chat (and the match
  // once) until a later merge marks the chat again, and doesn't count once its import is undone. `taken`: a later merge's mark (only the chat's fields
  // changed) whose place an Undo of the merge before it took back: the mark now has the place before that merge, and the part up to `upTo` stays out of
  // later merges (listed, as taken back `at`) unless the device goes on or asks for it again. 4c: a skill's: the skill here (`id`), and the device's
  // fingerprint then and the skill here's after the merge (`digest`); and each part of the agent's (`agent:name`, `agent:soul`, `agent:description`): a
  // digest of the device's part and of this computer's when it was last looked at.
  | { kind: "mark"; source: string; of: "memory" | "goal" | "todo" | "chat" | "skill" | "agent"; id?: string; revision?: number; device?: Values; now?: Values; long?: true;
    gone?: true; conversation?: number; upTo?: number; turns?: number; here?: number | null; reset?: true; taken?: { upTo: number; at: number };
    digest?: { device: string; here: string | null } }
  // Decision 0105 (step 4, 4a): the fields a merge changed on a goal or to-do brought before: the values it set (`fields`) and what they were (`before`), for
  // Undo; for a to-do, whether it took the device's reminder (`reminder`), or (4a-2) whether its reminder is another computer's (`elsewhere`: the time it
  // set, and the one Undo puts back, never goes off here). Written before any field changes (with all it means to set) and narrowed after.
  | { kind: "goal.update"; source: string; goal: string; fields: Values; before: Values }
  | { kind: "todo.update"; source: string; todo: string; fields: Values; before: Values; reminder?: true; elsewhere?: true }
  // Decision 0105 (step 4, 4b), for Undo: the device's messages a merge appended to a chat it brought before (entries `first` to `last`, `messages` of
  // them, after `before`; `until`, when the chat's "From" label ended before); a branch it made for the device's part of a chat that went on here too
  // (`from`, the chat it was made from, titled `of`; `last`, its last message once made); and the title, pin, archive and recall it set on a chat
  // (`fields`) with what they were (`before`), as for a goal.
  | { kind: "chat.append"; source: string; conversation: number; first: number; last: number; before: number | null; messages: number; until?: number }
  | { kind: "chat.branch"; source: string; conversation: number; from: number; of: string; title: string; messages: number; last: number | null }
  | { kind: "chat.update"; source: string; conversation: number; fields: Values; before: Values };
type Mark = Extract<Ledger, { kind: "mark" }>;
/** Decision 0105 (step 4, 4b): what a merge by difference does with one of the device's chats: bring it whole as a new chat (`add`), or back (`back`: it was
 * deleted here); add the turns after its mark to the chat here (`append`, or a branch of it when the chat went on here: `branch`); match a chat brought
 * before 4b once with the device's (`match`); only mark one brought before 4b and unchanged since (`mark`); or only change its fields (`fields`, also on
 * an append). `conversation` and `here`: the chat here and its last message as the mark has them. */
type ChatStep = { step: "add" | "back" | "append" | "branch" | "match" | "mark" | "fields"; conversation?: number; here?: number | null; fields?: true };
type Plan = { mode: "combine" | "move"; chats: string[]; memory: string[]; goals: string[]; todos: string[]; name: "computer" | "phone"; tabs: boolean; keys: string[];
  already: number; notMoved: { reason: string; count?: number }[]; kept: string[];
  /** Part 1b: the person's own skills to add, and whether the device's default model comes (Move). */
  skills?: string[]; model?: boolean;
  /** What the device couldn't send: listed as not moved. Decision 0105 (step 4, 4b): `lost`, the chats among them whose place the device lost (reset). */
  skip?: { chats: string[]; keys: string[]; skills?: string[]; lost?: string[] };
  /** Memory lines too long for a suggestion (the review's limit). */
  tooLong?: number;
  /** Part 3b: chats a computer's copy leaves on it, over This iPhone's cap for their files. */
  tooBig?: number;
  /** The device's reminders (its Todo IDs) that were still to come when it held them: only these are sent here. Unknown: those not yet due. */
  upcoming?: string[];
  /** Part 3 (5.6's rule for every kind): what this import found already here, by its key here (a chat's conversation, a goal's or a to-do's ID, a memory
   * line, a skill's name) and the device's own item. Undoing another import that brought it keeps it, and hands it to this one. */
  also?: Also;
  /** Decision 0105 (step 4, 4a): a merge by difference: the goals and to-dos brought before that the device changed since (`updates`, its items); those
   * deleted here since that it changed (`gone`); memory lines too long to suggest, seen for the first time (`long`); what an Undo took back that comes again
   * (`again`); how far the device's clock was behind this computer's when it sent the manifest (`offset`, ms added to its times); and when it last merged
   * here (`since`). 4b: what it does with each of the device's chats (`chats`, by its item). 4c: with each of its skills it doesn't add (`skills`; those it
   * updates are in `updates` too, those deleted here in `gone`), and the parts of the agent the device changed since their marks (`agent`), each marked
   * again. */
  difference?: { updates: string[]; gone: string[]; long: string[]; again: string[]; offset: number; since: number | null; chats?: Record<string, ChatStep>;
    skills?: Record<string, SkillStep>; agent?: AgentPart[] };
  /** Decision 0105 (step 4, 4c): by difference, the parts of the agent that come with `name` "phone" (those the question asked about); the rest stay. */
  agentParts?: AgentPart[];
  /** Decision 0105 (step 4, 4b): what the device sends of each chat merged by difference, by its item: its turns from its entries after `after` (its mark's)
   * up to `upTo` (the manifest's), or without `after` the whole chat up to there. Each upload is checked against it. */
  parts?: Record<string, { after?: number; upTo: number }> };
type Also = Record<"chats" | "goals" | "todos" | "memory" | "skills", { here: string; source: string }[]>;
type Receipt = { import: string; committedAt: number; undoUntil: number; added: { chats: number; goals: number; todos: number; reminders: number; keys: number; skills: number };
  review: number; already: number; card: { conversation: number; entry: number } | null;
  /** The device's reminders (its Todo IDs): taken here (the device stops them for good), or left with the device (this computer couldn't take them). */
  reminders: { taken: string[]; left: string[] };
  /** Decision 0085: an away space's import: the chat it brought (the app opens it), and how many of its items this computer couldn't take (a full store; the
   * card lists them, and the iPhone keeps nothing once it's here). */
  away?: { conversation: number | null; left: number };
  /** Decision 0105 (step 4, 4a): a merge by difference: the goals and to-dos it updated, the device's last merge here before it, and whether it changed
   * nothing at all (then it has no card, and Data controls doesn't list it). 4b: the device's new messages it added to chats here (`messages`, into
   * `chats`), the branches it made, and the chats that came back. 4c: and the skills it updated. */
  difference?: { updated: { goals: number; todos: number; chats?: number; skills?: number }; since: number | null; nothing?: true; chats?: ChatsBrought };
  /** Decision 0117 (4d): an away import's word on each of the away space's items (their sources), kept with the import whatever happens to it after. */
  items?: AwayItems };
/** Decision 0117 (4d): `brought`, added here (or found here and given the device's new lines of notes); `already`, everything it carries was here at the
 * commit; `left`, not here, with why: a full store, too long (a memory line to suggest, or notes once the device's lines are added), skipped (the device
 * couldn't send it), or not sent (the preview found it here, so the device wasn't asked for it, and by the commit it was gone). */
type AwayItems = { brought: string[]; already: string[]; left: { source: string; why: "full" | "long" | "skipped" | "notSent" }[] };
/** Decision 0117 (4d): what an away import's preview found here that the commit doesn't, by kind (the device's sources). */
type NotHere = Record<"memory" | "goals" | "todos" | "skills", string[]>;
/** Decision 0105 (step 4, 4b): what a merge by difference did with the device's chats, for its receipt and its card: the new messages it appended (and into
 * how many chats), each branch (the chat it was made from, by its title, and the branch), and each chat that came back. */
type ChatsBrought = { messages: number; chats: number; branches: { title: string; branch: string; conversation: number }[]; back: { title: string; conversation: number }[] };
type ImportRecord = {
  id: string; caller: string; device: Manifest["device"]; state: State; createdAt: number; touchedAt: number; committedAt?: number; undoUntil?: number; undoneAt?: number;
  plan: Plan; ledger: Ledger[]; receipt?: Receipt;
  /** The commit's place: the chat being adopted, items left out (a full store, a key it couldn't save), what the name and Tabs were before it changed them,
   * and the last failure. Decision 0105 (step 4, 4b): `merging`, the device's chat whose part is being added, and how (decided before anything is written):
   * appended after `at`, on a branch made at `at`, or whole; `skip`, how many of its turns a chat brought before 4b has here already. */
  journal: { adopting?: string; skipped: string[]; tabsBefore?: AppNavigation | null; error?: string;
    merging?: { source: string; how: "append" | "branch" | "whole" | "none"; at: number | null; skip: number };
    /** The skill being written, and under which name; the computer's agent and default model before they change. Decision 0105 (step 4, 4c): the skill
     * being updated, and the phase its update reached. */
    adoptingSkill?: { source: string; name: string }; agentBefore?: { name: string; soul?: string | null; description?: string | null }; modelBefore?: ModelChoice | null;
    skillUpdate?: SkillUpdate;
    /** Undo or Cancel at work: where it ends, its counts as first planned, and the chats it removed. Decision 0105 (step 4, 4a): `took`, the device's
     * items (their sources) whose memory line, goal, to-do or changes a merge by difference's Undo took back, recorded as each goes. 4b: `forks`, by the
     * device's chat, each chat whose appended messages it takes back by a fork (`from`), the fork (`to`), the entries copied there, and how far it got. 4c:
     * `images`, the files from before of each skill it couldn't put back (changed or deleted here since, or in use), kept as Profile content until the
     * import's 7 days end. */
    rollback?: { state: "undone" | "cancelled"; removed: number; kept: number; reminders: { return: string[]; keep: string[] }; took?: string[];
      forks?: Record<string, { from: number; to?: number; entries?: [number, number][]; phase: "forking" | "forked" | "pointed" | "retired" }>; images?: string[] };
    removedChats?: number[] };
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
  /** The device's manifest, staged with its chats until the commit (read as it was taken: by difference when it was one). */
  const manifestOf = async (found: ImportRecord) => {
    const text = await readFile(manifestFile(found.id), "utf8").catch(() => { throw new HTTPError(409, "Start again: this import's staged copy is gone.", "combine_state"); });
    return readManifest(JSON.parse(text), { difference: found.plan.difference !== undefined });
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
  const sameModel = (a: ModelChoice | null | undefined, b: ModelChoice | null | undefined) => !!a && !!b && a.provider === b.provider && a.connectionId === b.connectionId && a.modelId === b.modelId
    && (a.thinkingLevel ?? null) === (b.thinkingLevel ?? null);
  /** The computer's agent as it is: its name, picture, SOUL and description, and whether the person set any of it. */
  const agentHere = async () => {
    const identity = await profile().identity.get(), documents = await agentDocuments(context);
    return { ...documents, name: identity.name, revision: identity.revision,
      setUp: nameSetUp(identity.name) || identity.avatarPath !== null || soulSetUp(documents.soul) || descriptionSetUp(documents.description) };
  };
  /** A skill's name is taken by any of the skills here, and by any folder in skills/ (one that doesn't load is still someone's). */
  const takenNames = async (catalog: { name: string }[]) => new Set([...catalog.map(skill => skill.name), ...await profileSkillNames(profile())]);

  // Decision 0105 (step 4, 4a): merging by difference, on a computer (This iPhone takes no merges from a device's own agent).
  const differenceHere = () => combineDifferenceEnabled() && !phoneHostEnabled();
  const correctedTime = (time: number, offset: number) => {
    const now = Date.now();
    return editOrderEnabled() && (!time || time + offset > now) ? 0 : Math.min(now, Math.max(0, time + offset));
  };
  const isoOf = (value: string | null) => value === null ? null : new Date(Date.parse(value)).toISOString();
  /** A goal's or to-do's values as a merge by difference compares them: the device's from its manifest, this computer's from its stores. */
  const goalValues = (goal: { title: string; outcome: string; notes?: string | null; completed?: boolean }): Values =>
    ({ title: goal.title, outcome: goal.outcome, notes: goal.notes ?? "", completed: goal.completed === true });
  const todoValues = (todo: { title: string; notes?: string | null; completed: boolean; dueAt: string | null; timeZone: string | null }): Values =>
    ({ title: todo.title, notes: todo.notes ?? "", completed: todo.completed, due: [isoOf(todo.dueAt), todo.dueAt === null ? null : todo.timeZone] });
  const valuesOf = (item: GoalItem | TodoItem) => item.kind === "goal" ? goalValues(item) : todoValues(item);
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const fieldsOf = (kind: "goal" | "todo"): readonly Field[] => kind === "goal" ? goalFields : todoFields;
  /** Decision 0105 (step 4, 4b): a chat's title, pin, archive and recall as a merge by difference compares them: the device's from its manifest, this
   * computer's from the chat's summary. */
  const chatValues = (chat: { title: string; favorite?: boolean; archived?: boolean; recallOff?: boolean }): Values =>
    ({ title: chat.title, favorite: chat.favorite === true, archived: chat.archived === true, recall: chat.recallOff !== true });
  /** The fields of a chat the device changed since its mark (only the pin and recall of its Main chat: this computer names its copy, and keeps Main chat out
   * of the archive); what an Undo took back stays out unless it changed again since. */
  const changedChatFields = (chat: ChatItem, mark: Mark | undefined, back: Mark | undefined): ChatField[] => {
    const device = chatValues(chat);
    return chatFields.filter(field => (!chat.mainChat || field === "favorite" || field === "recall") && !same(device[field], mark?.device?.[field])
      && (!back || !same(device[field], back.device?.[field])));
  };
  /** What this computer has of a device's items, by their marks: the newest committed import's, and the newest undone import's of what its Undo took back,
   * each with when its import was committed. What an Undo left (changed here since, or found here already) keeps its mark. Imports cancelled, expired or
   * still at work don't count, nor (4b) a chat's reset an Undo ended. */
  const marksOf = (host: string) => {
    const current = new Map<string, { mark: Mark; at: number }>(), taken = new Map<string, { mark: Mark; at: number; undone: number }>();
    for (const record of Object.values(imports)) {
      if (record.device.host !== host || (record.state !== "committed" && record.state !== "undone")) continue;
      const at = record.committedAt ?? 0, took = new Set(record.state === "undone" ? record.journal.rollback?.took ?? [] : []);
      for (const entry of record.ledger) {
        if (entry.kind !== "mark" || entry.reset && record.state === "undone") continue;
        if (!took.has(entry.source)) { if ((current.get(entry.source)?.at ?? -1) <= at) current.set(entry.source, { mark: entry, at }); }
        else if ((taken.get(entry.source)?.at ?? -1) <= at) taken.set(entry.source, { mark: entry, at, undone: record.undoneAt ?? at });
      }
    }
    return { current, taken };
  };
  /** An item's mark, and what an Undo took back of it after that mark (unless the device asks for it again), with when it was undone. */
  const markOf = (marks: ReturnType<typeof marksOf>, source: string, again: boolean) => {
    const current = marks.current.get(source), back = marks.taken.get(source), newer = !again && back && (!current || back.at > current.at) ? back : undefined;
    return { mark: current?.mark, back: newer?.mark, undone: newer?.undone };
  };
  /** Decision 0105 (step 4, 4a-2): the device's to-dos (by its own ids) whose reminder this computer holds, from its own records, in the order they
   * happened: taken by a commit (its receipt's `taken`), kept here by an Undo or a Cancel (it went off here, or stayed here changed), or given back by one.
   * While the device lists a to-do as `moved` it sends no reminder for it, and no other computer takes it, so at most one computer holds it. */
  const remindersHere = (host: string) => {
    const events: { at: number; add: string[]; remove: string[] }[] = [];
    for (const record of Object.values(imports)) {
      if (record.device.host !== host) continue;
      if (record.receipt) events.push({ at: record.receipt.committedAt, add: record.receipt.reminders.taken, remove: [] });
      const rollback = record.journal.rollback;
      if (rollback && (record.state === "undone" || record.state === "cancelled")) {
        events.push({ at: record.undoneAt ?? record.touchedAt, add: rollback.reminders.keep, remove: rollback.reminders.return });
      }
    }
    const held = new Set<string>();
    for (const event of events.sort((a, b) => a.at - b.at)) { for (const id of event.remove) held.delete(id); for (const id of event.add) held.add(id); }
    return held;
  };
  /** The fields of a goal or to-do brought before that the device changed since its mark; what an Undo took back stays out unless it changed again since. */
  const changedFields = (kind: "goal" | "todo", device: Values, mark: Mark, back: Mark | undefined) =>
    fieldsOf(kind).filter(field => !same(device[field], mark.device?.[field]) && (!back || !same(device[field], back.device?.[field])));
  /** The device's last merge here: its newest committed import, by difference or not. */
  const lastMerge = (host: string) => Object.values(imports).filter(record => record.state === "committed" && record.device.host === host)
    .sort((a, b) => (b.committedAt ?? 0) - (a.committedAt ?? 0))[0];
  /** Decision 0105 (step 4, 4c): where the device's skills went here with its merges from before 4c, as their imports keep it (the newest's), and the
   * fingerprint each brought. */
  const skillsBrought = (host: string) => new Map(Object.values(imports).filter(record => record.state === "committed" && record.device.host === host)
    .sort((a, b) => (a.committedAt ?? 0) - (b.committedAt ?? 0)).flatMap(record => record.ledger.flatMap((entry): [string, { name: string; fingerprint: string }][] =>
      entry.kind === "skill" ? [[entry.source, { name: entry.name, fingerprint: entry.fingerprint }]] : [])));
  /** Notes changed on both sides (the plan's question 5): this computer's stay, and the device's new lines are added at the end. */
  const mergedNotes = (here: string, device: string, mark: string) => {
    const known = new Set([...noteLines(here), ...noteLines(mark)].map(line => line.trim()));
    const added = noteLines(device).filter(line => !known.has(line.trim()));
    return added.length ? [here.replace(/\s+$/, ""), ...added].filter(Boolean).join("\n") : here;
  };
  /** How long a goal's or to-do's notes can be (their stores' limits). */
  const notesLimit = (kind: "goal" | "todo") => kind === "goal" ? 8_000 : 10_000;
  /** Decision 0117 (4d): what an away import's preview found here (`also`) that the commit doesn't find any more: a memory line neither in memory nor waiting
   * in Review, a goal or to-do no longer unfinished here with the same title and outcome (or time), no skill here with the same steps. */
  const notHere = async (plan: Plan, items: ReadonlyMap<string, Manifest["items"][number]>): Promise<NotHere> => {
    const waiting = (await profile().review.list()).candidates.filter(candidate => ["pending", "needs_review", "applying"].includes(candidate.status)
      && candidate.data.type === "memory").map(candidate => candidate.data.type === "memory" ? candidate.data.text : "");
    const memory = new Set([...memoryLines((await profile().memorySnapshot()).text ?? ""), ...waiting].map(normalize));
    const goals = new Map((await profile().goals.list()).filter(goal => !goal.completed).map(goal => [goal.id, goal] as const));
    const todos = new Map((await profile().todos.list()).filter(todo => !todo.completed).map(todo => [todo.id, todo] as const));
    const steps = new Set((await skillCatalog(context)).map(skill => skillFingerprint(skill)));
    const gone = (list: { here: string; source: string }[] | undefined, here: (id: string, item: Manifest["items"][number] | undefined) => boolean) =>
      (list ?? []).filter(entry => !here(entry.here, items.get(entry.source))).map(entry => entry.source);
    return {
      memory: gone(plan.also?.memory, (_, item) => item?.kind === "memory" && memory.has(normalize(item.text))),
      goals: gone(plan.also?.goals, (id, item) => { const goal = goals.get(id); return item?.kind === "goal" && !!goal && goalKey(goal.title, goal.outcome) === goalKey(item.title, item.outcome); }),
      todos: gone(plan.also?.todos, (id, item) => { const todo = todos.get(id); return item?.kind === "todo" && !!todo && todoKey(todo.title, todo.dueAt) === todoKey(item.title, item.dueAt); }),
      skills: gone(plan.also?.skills, (_, item) => item?.kind === "skill" && steps.has(item.fingerprint)),
    };
  };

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

  /** Decision 0105 (step 4, 4b): what a merge by difference does with the device's chats that say where they are (`upTo`, `turns`), by their marks here:
   * - none (never brought): it comes whole up to `upTo`; nor (a merge from before 4b brought it) unchanged since: marked, nothing sent; changed since: matched
   *   once at the commit (`match`), or back whole when the chat here is gone. A reset (the device lost its place) outranks both: it comes whole.
   * - marked, and new turns on the device: the part after the mark's entry, appended to the chat here if its last message is still the mark's (`append`),
   *   else to a branch from there (`branch`); deleted here, it comes back whole (`back`); nothing new and deleted here, it stays deleted.
   * - marked, only its title, pin, archive or recall changed: those, one by one (`fields`).
   * What an Undo took back after the mark, unchanged on the device since, stays out and is listed, unless the device asks for it again; so does what it took
   * back before a later mark that only changed the chat's fields (`taken`). A chat's new messages are counted from its turns (at least 1 when its place
   * moved); one brought before 4b, from the messages that import brought (estimated). A branch is made where the last merge left the chat, so a place
   * the chat here doesn't have (or none) brings the chat whole instead. */
  const planChats = async (host: string, chats: ChatItem[], marks: ReturnType<typeof marksOf>, again: boolean) => {
    const steps: Record<string, ChatStep> = {}, parts: Record<string, { after?: number; upTo: number }> = {};
    const added: ChatItem[] = [], back: ChatItem[] = [], already: string[] = [], also: { here: string; source: string }[] = [], brought: string[] = [];
    const updated: { kind: "chat"; id: string; title: string; messages: number; estimated?: true; fields?: true }[] = [];
    const branches: { kind: "chat"; id: string; title: string; messages: number }[] = [], takenBack: { kind: string; id: string; title: string; at: number }[] = [];
    const earlier = new Map<string, { conversation: number; fingerprint: string }>();
    for (const record of Object.values(imports).filter(record => record.state === "committed" && record.device.host === host)
      .sort((a, b) => (a.committedAt ?? 0) - (b.committedAt ?? 0))) {
      for (const entry of record.ledger) if (entry.kind === "chat") earlier.set(entry.source, { conversation: entry.conversation, fingerprint: entry.fingerprint });
    }
    const alive = await profile().existing(chats.flatMap(chat => [marks.current.get(chat.id)?.mark.conversation, earlier.get(chat.id)?.conversation]
      .filter((conversation): conversation is number => conversation !== undefined)));
    for (const chat of chats) {
      const upTo = chat.upTo!, turns = chat.turns!, { mark, back: undone, undone: at } = markOf(marks, chat.id, again);
      if (again && marks.taken.has(chat.id)) brought.push(chat.id);
      // What an Undo took back: the place its mark had (or, for a mark an earlier Undo rewound, what that one took back), unchanged on the device since.
      if (undone && (undone.taken?.upTo ?? undone.upTo) === upTo && !changedChatFields(chat, undone, undefined).length) {
        takenBack.push({ kind: "chat", id: chat.id, title: chat.title, at: at! });
        continue;
      }
      if (!again && mark?.taken && mark.taken.upTo === upTo && !changedChatFields(chat, mark, undefined).length) {
        takenBack.push({ kind: "chat", id: chat.id, title: chat.title, at: mark.taken.at });
        continue;
      }
      const whole = (step: "add" | "back") => { steps[chat.id] = { step }; parts[chat.id] = { upTo }; (step === "add" ? added : back).push(chat); };
      if (!mark || mark.reset || mark.conversation === undefined) {
        const before = mark?.reset ? undefined : earlier.get(chat.id);
        if (!before) whole("add");
        else if (before.fingerprint === chat.fingerprint) {
          steps[chat.id] = { step: "mark", conversation: before.conversation };
          already.push(chat.id);
          if (alive.has(before.conversation)) also.push({ here: String(before.conversation), source: chat.id });
        } else if (!alive.has(before.conversation)) whole("back");
        else {
          steps[chat.id] = { step: "match", conversation: before.conversation };
          parts[chat.id] = { upTo };
          updated.push({ kind: "chat", id: chat.id, title: chat.title, messages: Math.max(0, turns - (await profile().importedGroups(before.conversation)).groups.length),
            estimated: true });
        }
        continue;
      }
      const fields = changedChatFields(chat, mark, undone);
      if (!alive.has(mark.conversation)) { if (upTo !== mark.upTo) whole("back"); continue; }
      if (upTo !== mark.upTo) {
        const here = mark.here ?? null, wentOn = await profile().lastMessage(mark.conversation) !== here, messages = Math.max(1, turns - (mark.turns ?? 0));
        if (wentOn && (here === null || !await profile().hasEntry(mark.conversation, here))) { whole("add"); continue; }
        steps[chat.id] = { step: wentOn ? "branch" : "append", conversation: mark.conversation, here, ...fields.length && !wentOn ? { fields: true as const } : {} };
        parts[chat.id] = { after: mark.upTo!, upTo };
        if (wentOn) branches.push({ kind: "chat", id: chat.id, title: chat.title, messages });
        else updated.push({ kind: "chat", id: chat.id, title: chat.title, messages, ...fields.length ? { fields: true as const } : {} });
      } else if (fields.length) {
        steps[chat.id] = { step: "fields", conversation: mark.conversation };
        updated.push({ kind: "chat", id: chat.id, title: chat.title, messages: 0, fields: true });
      } else already.push(chat.id);
    }
    return { steps, parts, added, back, already, also, brought, updated, branches, takenBack };
  };

  /** Works out what happens to each item (0068's 5.5 and 5.6), against this computer as it is now. Decision 0105 (step 4, 4a): a manifest by difference is
   * planned against the device's marks too; `again` brings back what an Undo took. */
  const planOf = async (manifest: Manifest, options: { again?: boolean } = {}) => {
    const here = await inventory();
    // Decision 0085: the chat from while this computer was away joins it as it is; it never replaces anything here (never Move), whatever this computer has.
    const away = manifest.away !== undefined;
    const mode: Plan["mode"] = here.empty && !away ? "move" : "combine";
    // A chat an earlier import from this device brought, unchanged since on the device: where it is here.
    const earlier = new Map(Object.values(imports).filter(record => record.state === "committed" && record.device.host === manifest.device.host)
      .flatMap(record => record.ledger.flatMap((entry): [string, number][] => entry.kind === "chat" ? [[`${entry.source}\u0000${entry.fingerprint}`, entry.conversation]] : [])));
    const memory = new Set([...here.memory, ...here.reviewing].map(normalize));
    const chats = manifest.items.filter((item): item is ChatItem => item.kind === "chat");
    const added = { chats: [] as ChatItem[], goals: [] as GoalItem[], todos: [] as TodoItem[], skills: [] as (SkillItem & { as?: string; changed?: true })[] },
      review: MemoryItem[] = [], already: string[] = [], tooLong: string[] = [];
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
    // Decision 0105 (step 4, 4a): by difference, each memory line, goal and to-do is first looked up by its mark. A line brought before never comes again,
    // whatever became of it here. A goal or to-do brought before brings only the fields the device changed since (`updates`); one deleted here since stays
    // deleted, and the device's changes to it are listed (`gone`). What an Undo took back after its mark stays out, unless it changed on the device since or
    // the device asks for it again; it's listed (`takenBack`). The rest is new, and comes as Combine brings it. A merge from before the gate left no marks:
    // its items are matched by content once more, as then, and marked from then on. 4b: so are chats that say where they are (`planChats`); one that
    // doesn't (an app from before 4b) comes as before. 4c: chats, skills and the agent only as the device's `merges` says (without it, chats by their
    // marks, as 4b, and skills and the agent as before); memory, goals and to-dos whenever the manifest is by difference, as every computer that takes one.
    const difference = manifest.difference === true && differenceHere();
    const by = (kind: "chats" | "skills" | "identity") => difference && (manifest.merges ? manifest.merges.includes(kind) : kind === "chats");
    const marks = difference ? marksOf(manifest.device.host) : undefined, again = options.again === true;
    const updates: string[] = [], gone: string[] = [], long: string[] = [], brought: string[] = [];
    const takenBack: { kind: string; id: string; title: string; at: number }[] = [];
    const byEntry = (chat: ChatItem) => !!marks && by("chats") && chat.upTo !== undefined && chat.turns !== undefined;
    for (const chat of chats) {
      if (back(chat)) { already.push(chat.id); continue; }
      if (over.has(chat.id)) { tooBig.push(chat.id); continue; }
      if (byEntry(chat)) continue;
      const conversation = earlier.get(`${chat.id}\u0000${chat.fingerprint}`);
      if (conversation === undefined) added.chats.push(chat);
      else { already.push(chat.id); also.chats.push({ here: String(conversation), source: chat.id }); }
    }
    const chatPlan = marks ? await planChats(manifest.device.host, chats.filter(chat => byEntry(chat) && !back(chat) && !over.has(chat.id)), marks, again) : undefined;
    if (chatPlan) {
      added.chats.push(...chatPlan.added);
      already.push(...chatPlan.already);
      also.chats.push(...chatPlan.also);
      brought.push(...chatPlan.brought);
      takenBack.push(...chatPlan.takenBack);
    }
    const stored = difference ? { goal: new Map((await profile().goals.list()).map(goal => [goal.id, goal] as const)),
      todo: new Map((await profile().todos.list()).map(todo => [todo.id, todo] as const)) } : undefined;
    // Decision 0105 (step 4, 4c): the device's skills by their marks (`planSkills`): changed only on the device, an update of the skill here; here too, a copy.
    const skillPlan = marks && by("skills") ? planSkills(manifest.items.filter((item): item is SkillItem => item.kind === "skill"), { markOf: source => markOf(marks, source, again),
      taken: source => marks.taken.has(source), again, earlier: skillsBrought(manifest.device.host), catalog, names, free: name => freeName(name, manifest.device.kind, names) })
      : undefined;
    if (skillPlan) {
      added.skills.push(...skillPlan.added);
      already.push(...skillPlan.already);
      also.skills.push(...skillPlan.also);
      updates.push(...skillPlan.updates);
      gone.push(...skillPlan.gone);
      brought.push(...skillPlan.brought);
      takenBack.push(...skillPlan.takenBack);
    }
    for (const item of manifest.items) {
      if (item.kind === "memory") {
        if (marks) {
          const { mark, back, undone } = markOf(marks, item.id, again);
          if (mark) continue;
          if (back) { takenBack.push({ kind: "memory", id: item.id, title: item.text, at: undone! }); continue; }
          if (again && marks.taken.has(item.id)) brought.push(item.id);
        }
        if (memory.has(normalize(item.text))) { already.push(item.id); also.memory.push({ here: normalize(item.text), source: item.id }); }
        else if (item.text.length > memorySuggestionLimit) { tooLong.push(item.id); if (marks) long.push(item.id); }
        else review.push(item);
      }
      else if (item.kind === "goal" || item.kind === "todo") {
        if (marks) {
          const { mark, back, undone } = markOf(marks, item.id, again), values = valuesOf(item);
          if (again && marks.taken.has(item.id)) brought.push(item.id);
          if (mark) {
            const changed = changedFields(item.kind, values, mark, back), there = mark.gone || !mark.id ? undefined : stored![item.kind].get(mark.id);
            if (!there) { if (changed.length) gone.push(item.id); continue; }
            if (changed.length) { updates.push(item.id); continue; }
            if (back && fieldsOf(item.kind).some(field => !same(values[field], mark.device?.[field]))) {
              takenBack.push({ kind: item.kind, id: item.id, title: item.title, at: undone! });
            }
            // Unchanged since its mark: the earlier merge's, not found again by this one (undoing that merge still takes it).
            already.push(item.id);
            continue;
          }
          if (back && same(values, back.device)) { takenBack.push({ kind: item.kind, id: item.id, title: item.title, at: undone! }); continue; }
          // New on the device: done there, it doesn't come (as a done to-do never has).
          if (item.completed) continue;
        }
        if (item.kind === "goal") {
          const match = here.goals.find(goal => goalKey(goal.title, goal.outcome) === goalKey(item.title, item.outcome));
          if (match) { already.push(item.id); also.goals.push({ here: match.id, source: item.id }); } else added.goals.push(item);
        } else if (!item.completed) {
          const match = here.todos.find(todo => todoKey(todo.title, todo.dueAt) === todoKey(item.title, item.dueAt));
          if (match) { already.push(item.id); also.todos.push({ here: match.id, source: item.id }); }
          // Decision 0105 (step 4, 4a-2): one whose reminder a computer took (`moved`) that this one has no mark of is another computer's (or came before the
          // gate and has changed since): as when the device didn't list it, it doesn't come, so its reminder never goes off on two computers. One an Undo
          // here took back comes again, as anything an Undo took back does (asked again, or changed on the device since).
          else if (!item.moved || marks?.taken.has(item.id)) added.todos.push(item);
        }
      }
      else if (item.kind === "skill" && !skillPlan) {
        const match = catalog.find(skill => skillFingerprint(skill) === item.fingerprint);
        if (match) { already.push(item.id); also.skills.push({ here: match.name, source: item.id }); }
        else { const as = freeName(item.name, manifest.device.kind, names); added.skills.push({ ...item, ...as !== item.name ? { as } : {} }); names.add(as); }
      }
    }
    // A to-do brought before that gained a time on the device hands its reminder to this computer too (one the device kept: not `moved`).
    const handed = updates.flatMap(source => { const item = manifest.items.find(entry => entry.id === source); return item?.kind === "todo" ? [item] : []; })
      .filter(todo => !todo.moved && !todo.completed && todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now());
    // A moved to-do's reminder goes off here only if it's this computer's (see the commit).
    const held = difference ? remindersHere(manifest.device.host) : undefined;
    const reminders = [...added.todos.filter(todo => todo.dueAt !== null && Date.parse(todo.dueAt) > Date.now() && (!todo.moved || !!held?.has(todo.id.slice("todo:".length)))),
      ...handed];
    // The device's agent: only what the person set there (a name of their own, a SOUL other than OpenOx's, a description) can come, and it never clears what's
    // here. It comes with Move, and with Combine when this computer's agent wasn't set up; when both were, the person chooses. A picture never comes from a
    // phone (its core can't make one), so the computer's stays. Decision 0105 (step 4, 4c): by difference, each part by its mark: only a part the device
    // changed since is asked about (or comes), and each such part is marked again, whatever the answer; one an Undo took back stays out (listed) unless it
    // changed on the device since, or the device asks for it again.
    const identity = here.agent, device = manifest.identity;
    const agentMarks = marks && by("identity") ? agentParts.map(part => ({ part, digest: agentDigest(part, device), ...markOf(marks, `agent:${part}`, again) })) : undefined;
    const changedParts = agentMarks?.filter(({ digest, mark, back }) => (!mark || mark.digest?.device !== digest) && (!back || back.digest?.device !== digest))
      .map(({ part }) => part);
    for (const { part, digest, back, undone } of agentMarks ?? []) {
      if (again && marks!.taken.has(`agent:${part}`)) brought.push(`agent:${part}`);
      if (back?.digest?.device === digest) takenBack.push({ kind: "agent", id: `agent:${part}`, title: part === "name" ? device.name : part === "soul" ? "SOUL" : "Identity.md", at: undone! });
    }
    const differs = [...nameSetUp(device.name) && normalize(device.name) !== normalize(identity.name) ? ["name"] : [],
      ...soulSetUp(device.soul) && device.soul.trim() !== (identity.soul ?? "").trim() ? ["soul"] : [],
      ...descriptionSetUp(device.description) && device.description.trim() !== (identity.description ?? "").trim() ? ["description"] : []]
      .filter(part => !changedParts || changedParts.includes(part as AgentPart)) as AgentPart[];
    // An away space's agent stood in for this one: this computer's stays, and no keys or Tabs come from it.
    const agentTakes: "phone" | "computer" | "ask" = away || !differs.length ? "computer" : mode === "move" || !identity.setUp ? "phone" : "ask";
    const keyed = away ? [] : manifest.keys.map(key => ({ ...key, here: context.providers.hasKey(key.provider) }));
    const navigation = context.settings().appNavigation;
    const tabsDiffer = !away && !!manifest.tabs && JSON.stringify(manifest.tabs) !== JSON.stringify(navigation?.tabs ?? null);
    // With Move, the device's default model comes, if it's a built-in provider's and this computer has (or is given) its key.
    const model = mode === "move" && manifest.defaultModel ? manifest.defaultModel : null;
    // By difference, nothing new: nothing to add, review, update or list, and nothing about the agent to ask or bring. (A key the computer has none of is
    // offered every time, as Combine offers it; on its own it isn't news.) Items found here for the first time (a device's first merge by difference, after
    // merges from before the gate) aren't news either, but they still need their marks: that merge is made, and says nothing.
    const since = difference ? lastMerge(manifest.device.host)?.committedAt ?? null : null;
    const nothing = difference && !added.chats.length && !added.goals.length && !added.todos.length && !added.skills.length && !review.length && !updates.length
      && !gone.length && !tooLong.length && !tooBig.length && agentTakes === "computer" && !model && !(mode === "move" && manifest.tabs)
      && !chatPlan?.updated.length && !chatPlan?.branches.length && !chatPlan?.back.length;
    const unmarked = difference && (also.memory.length + also.goals.length + also.todos.length > 0 || Object.values(chatPlan?.steps ?? {}).some(step => step.step === "mark")
      || !!skillPlan && (skillPlan.also.length > 0 || Object.values(skillPlan.steps).some(step => step.step === "mark"))
      || !!changedParts?.some(part => !differs.includes(part)));
    return { mode, added, review, already, also, tooLong, tooBig, reminders, identity, agentTakes, differs, keyed, tabsDiffer, model, here,
      ...changedParts ? { agentParts: differs } : {},
      ...difference ? { difference: { updates, gone, long, again: brought, since, takenBack, nothing: nothing && !unmarked, quiet: nothing, chats: chatPlan!,
        ...skillPlan ? { skills: skillPlan.steps } : {}, ...changedParts ? { agent: changedParts } : {} } } : {} };
  };
  /** The chats the device sends: those it adds whole, and (4b) each chat by difference that has a part to send. */
  const chatsOf = (plan: Awaited<ReturnType<typeof planOf>>) => [...new Set([...plan.added.chats.map(chat => chat.id), ...Object.keys(plan.difference?.chats.parts ?? {})])];
  /** The skills the device sends: those it adds, and (4c) each it updates here. */
  const skillsOf = (plan: Awaited<ReturnType<typeof planOf>>) => [...plan.added.skills.map(skill => skill.id),
    ...Object.entries(plan.difference?.skills ?? {}).flatMap(([source, step]) => step.step === "update" ? [source] : [])];
  /** The parts the device sends (4b), when there are any. */
  const partsOf = (plan: Awaited<ReturnType<typeof planOf>>): Pick<Plan, "parts"> => {
    const parts = plan.difference?.chats.parts ?? {};
    return Object.keys(parts).length ? { parts } : {};
  };
  /** Decision 0105 (step 4, 4b): the chat that took the place of one an Undo replaced by a fork (once it's pointed at), if any. */
  const forkOf = (chat: number) => {
    for (const found of Object.values(imports)) for (const fork of Object.values(found.journal.rollback?.forks ?? {})) {
      if (fork.from === chat && fork.to !== undefined && (fork.phase === "pointed" || fork.phase === "retired")) return fork.to;
    }
    return undefined;
  };
  /** Decision 0105 (step 4, 4b): what names a chat an Undo's fork takes the place of is pointed at the fork: every import's entries for it (its earlier
   * imports' chats, appends and branches, the item's marks), its cards (`entries`: each entry copied into the fork, and the one it has there), and what
   * later imports found here. (The other way round when the fork goes again.) */
  const pointAt = (from: number, to: number, entries: ReadonlyMap<number, number>) => {
    for (const found of Object.values(imports)) {
      for (const entry of found.ledger) {
        if (!("conversation" in entry) || entry.conversation !== from) continue;
        entry.conversation = to;
        if (entry.kind === "card") entry.entry = entries.get(entry.entry) ?? entry.entry;
      }
      const card = found.receipt?.card;
      if (card?.conversation === from) found.receipt!.card = { conversation: to, entry: entries.get(card.entry) ?? card.entry };
      for (const item of found.plan.also?.chats ?? []) if (item.here === String(from)) item.here = String(to);
    }
  };

  const previewBody = (preview: Awaited<ReturnType<typeof planOf>>, manifest: Manifest, id: string, expiresAt: number) => ({
    preview: id, expiresAt, mode: preview.mode, device: manifest.device,
    add: { chats: preview.added.chats.length, goals: preview.added.goals.length, todos: preview.added.todos.length, skills: preview.added.skills.length,
      items: [...preview.added.chats.map(chat => ({ kind: "chat", id: chat.id, title: chat.title, ...chat.mainChat ? { mainChat: true } : {} })),
        ...preview.added.goals.map(goal => ({ kind: "goal", id: goal.id, title: goal.title })), ...preview.added.todos.map(todo => ({ kind: "todo", id: todo.id, title: todo.title })),
        ...preview.added.skills.map(skill => ({ kind: "skill", id: skill.id, title: skill.name, ...skill.as ? { as: skill.as } : {}, ...skill.changed ? { changed: true } : {} }))] },
    review: { memories: preview.review.length, items: preview.review.map(item => ({ id: item.id, text: item.text })), tooLong: preview.tooLong.length },
    ...preview.tooBig.length ? { tooBig: { chats: preview.tooBig.length } } : {},
    already: { count: preview.already.length },
    run: { reminders: preview.reminders.length },
    stays: [...preview.model ? [] : ["model"], "deviceSettings"], never: ["passwords", "codes", "cards", "passkeys", ...manifest.device.kind === "Mac" ? ["signins"] : []],
    // The name question only when the names differ; the agent's `differs` says what else would change (part 2's screen words the question from it). Decision
    // 0105 (step 4, 4c): `changed`, by difference: `differs` names only what the device changed since its last merge, and only those parts would come.
    keys: preview.keyed, name: preview.agentTakes === "ask" && preview.differs.includes("name") ? { device: manifest.identity.name, computer: preview.identity.name } : null,
    agent: { takes: preview.agentTakes, differs: preview.differs, device: { name: manifest.identity.name }, computer: { name: preview.identity.name },
      ...preview.agentParts ? { changed: true } : {} },
    model: preview.model ? { provider: preview.model.provider, modelId: preview.model.modelId, key: context.providers.hasKey(preview.model.provider) ? "here" : "choose" } : null,
    tabs: preview.mode === "move" ? { moves: !!manifest.tabs } : { differ: preview.tabsDiffer },
    ...manifest.away ? { away: true } : {},
    ...preview.difference ? { difference: differenceBody(preview.difference, manifest) } : {},
  });
  /** Decision 0105 (step 4, 4a): by difference, what changed on the device since its last merge here (`since`): the goals and to-dos it brought before and
   * changed (to be updated), those deleted here since that it changed (not brought back), what an Undo took back (left out, unless asked for again), and
   * whether there's nothing new at all: `nothing`, no import to make (asked for anyway: 409 `combine_nothing`); `quiet`, nothing to show, though the import
   * is still made (what it finds here for the first time gets its marks; it adds no card). 4b: `chats`, the new messages it adds to chats here and into how
   * many (`items` names each, with its messages, and those with only their title, pin, archive or recall changed), the chats whose part will be a branch
   * because they went on here too, and those that come back. 4c: the skills it updates (`update.skills`, in `update.items` too; one changed here as well
   * comes as a copy, in `add.items` with `changed`). */
  const differenceBody = (difference: NonNullable<Awaited<ReturnType<typeof planOf>>["difference"]>, manifest: Manifest) => {
    const titled = (source: string) => { const item = manifest.items.find(entry => entry.id === source);
      return item && item.kind !== "memory" ? [{ kind: item.kind, id: item.id, title: item.kind === "skill" ? item.name : item.title }] : []; };
    const update = difference.updates.flatMap(titled), back = difference.takenBack, chats = difference.chats, appended = chats.updated.filter(item => item.messages > 0);
    const skills = update.filter(item => item.kind === "skill").length;
    return { since: difference.since, nothing: difference.nothing, quiet: difference.quiet,
      update: { goals: update.filter(item => item.kind === "goal").length, todos: update.filter(item => item.kind === "todo").length, ...skills ? { skills } : {}, items: update },
      gone: { count: difference.gone.length, items: difference.gone.flatMap(titled) },
      takenBack: { count: back.length, at: back.length ? Math.max(...back.map(item => item.at)) : null, items: back.map(({ kind, id, title }) => ({ kind, id, title })) },
      chats: { messages: appended.reduce((total, item) => total + item.messages, 0), chats: appended.length, items: chats.updated, branches: chats.branches,
        back: { count: chats.back.length, items: chats.back.map(chat => ({ kind: "chat", id: chat.id, title: chat.title })) } } };
  };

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
    ...found.state === "staging" ? { missing: await missing(found), ...found.plan.parts ? { parts: found.plan.parts } : {} } : {},
    ...found.receipt ? { receipt: found.receipt } : {},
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
  /** Decision 0117 (4d; the plan's question 5): an away import's goals and to-dos found here whose notes differ get the device's new lines at the end of the
   * notes here, each through the store's own update (answered once by its receipt), its entry written first with what the notes were (for Undo), so a commit
   * resumed after a restart adds nothing twice. Past the notes' limit, the item is left. Whether any goal or to-do changed. */
  const addNotes = async (found: ImportRecord, items: ReadonlyMap<string, Manifest["items"][number]>, gone: NotHere, persist: () => Promise<void>) => {
    const changed = { goal: false, todo: false };
    for (const [kind, list, missing] of [["goal", found.plan.also?.goals ?? [], gone.goals], ["todo", found.plan.also?.todos ?? [], gone.todos]] as const) {
      for (const { here: id, source } of list) {
        const item = items.get(source);
        if (missing.includes(source) || found.journal.skipped.includes(`notes:${source}`) || (item?.kind !== "goal" && item?.kind !== "todo") || item.kind !== kind) continue;
        const there: Goal | Todo | undefined = kind === "goal" ? (await profile().goals.list()).find(goal => goal.id === id)
          : (await profile().todos.list()).find(todo => todo.id === id);
        if (!there) continue;
        let entry = found.ledger.find((value): value is Extract<Ledger, { kind: "goal.update" | "todo.update" }> =>
          (value.kind === "goal.update" || value.kind === "todo.update") && value.source === source);
        if (!entry) {
          const notes = mergedNotes(there.notes ?? "", item.notes ?? "", "");
          if (notes === (there.notes ?? "")) continue;
          if (notes.length > notesLimit(kind)) { found.journal.skipped.push(`notes:${source}`); await persist(); continue; }
          entry = kind === "goal" ? { kind: "goal.update", source, goal: id, fields: { notes }, before: { notes: there.notes ?? "" } }
            : { kind: "todo.update", source, todo: id, fields: { notes }, before: { notes: there.notes ?? "" } };
          found.ledger.push(entry);
          await persist();
        }
        const change = `combine:${found.id}:${source}:notes`, patch = { notes: entry.fields.notes ?? "" };
        if (kind === "goal") await profile().goals.applyUpdate(change, id, there.revision, Date.now(), patch);
        else await profile().todos.applyUpdate(change, id, there.revision, Date.now(), patch);
        changed[kind] = true;
      }
    }
    return changed;
  };
  /** Decision 0117 (4d): what became of each of an away import's items, for its receipt (`items`), from what its commit recorded. A done to-do isn't taken
   * here (as with any Combine), so it's in none of the lists. */
  const awayItemsOf = (found: ImportRecord, manifest: Manifest, gone: NotHere): AwayItems => {
    const plan = found.plan, skipped = new Set(found.journal.skipped), unsent = new Set([...plan.skip?.chats ?? [], ...plan.skip?.skills ?? []]);
    const recorded = (kinds: Ledger["kind"][], source: string) => found.ledger.find(entry => kinds.includes(entry.kind) && "source" in entry && entry.source === source);
    const foundHere = (kind: keyof Also, source: string) => (plan.also?.[kind] ?? []).some(entry => entry.source === source);
    const items: AwayItems = { brought: [], already: [], left: [] };
    const left = (source: string, why: AwayItems["left"][number]["why"]) => { items.left.push({ source, why }); };
    for (const item of manifest.items) {
      const source = item.id;
      if (item.kind === "chat") {
        if (recorded(["chat"], source)) items.brought.push(source);
        else if (unsent.has(source)) left(source, "skipped");
        else if (foundHere("chats", source)) items.already.push(source);
      } else if (item.kind === "memory") {
        if (recorded(["memory"], source)) items.brought.push(source);
        else if (skipped.has(source)) left(source, "full");
        else if (foundHere("memory", source) && !gone.memory.includes(source)) items.already.push(source);
        else if (item.text.length > memorySuggestionLimit) left(source, "long");
      } else if (item.kind === "goal" || item.kind === "todo") {
        const goal = item.kind === "goal";
        if (recorded(goal ? ["goal", "goal.update"] : ["todo", "todo.update"], source)) items.brought.push(source);
        else if (skipped.has(source)) left(source, "full");
        else if (skipped.has(`notes:${source}`)) left(source, "long");
        else if (foundHere(goal ? "goals" : "todos", source) && !gone[goal ? "goals" : "todos"].includes(source)) items.already.push(source);
      } else {
        const entry = recorded(["skill"], source);
        if (entry?.kind === "skill") (entry.already ? items.already : items.brought).push(source);
        else if (unsent.has(source)) left(source, "skipped");
        else if (foundHere("skills", source)) { if (gone.skills.includes(source)) left(source, "notSent"); else items.already.push(source); }
      }
    }
    return items;
  };
  /** Decision 0105 (step 4, 4a): the rest of a merge by difference, after what it added. Goals and to-dos it found already here get their first mark (one
   * found by its mark keeps that one), and those deleted here that the device changed get a mark saying so (listed once, until the device changes them
   * again). Then what the device changed on the goals and to-dos it brought before, field by field: a field it alone changed since takes its value (applied
   * on the item as it is now); one changed here too goes to whichever change was later, by the store's own rule (`applyUpdate` on a revision the item has
   * moved on from, at the device's time on this computer's clock); notes changed on both keep this computer's, with the device's new lines added at the end
   * (the plan's question 5), and are left out and listed past their limit. Each field is its own change, answered once by the store's receipt, and what the
   * fields were is kept first, so a commit resumed after a restart changes nothing twice and Undo can still put them back. */
  const mergeDifference = async (found: ImportRecord, items: Map<string, Manifest["items"][number]>, mark: (entry: Omit<Mark, "kind">) => void,
    marked: (source: string) => boolean, persist: () => Promise<void>) => {
    const plan = found.plan, difference = plan.difference!, marks = marksOf(found.device.host), held = remindersHere(found.device.host);
    const goalsHere = async () => new Map((await profile().goals.list()).map(goal => [goal.id, goal] as const));
    const todosHere = async () => new Map((await profile().todos.list()).map(todo => [todo.id, todo] as const));
    const valuesHere = (value: Goal | Todo) => "outcome" in value ? goalValues(value) : todoValues(value);
    const goals = await goalsHere(), todos = await todosHere();
    for (const [kind, list] of [["goal", plan.also?.goals ?? []], ["todo", plan.also?.todos ?? []]] as const) {
      for (const entry of list) {
        const item = items.get(entry.source), there: Goal | Todo | undefined = kind === "goal" ? goals.get(entry.here) : todos.get(entry.here);
        if (marks.current.has(entry.source) || (item?.kind !== "goal" && item?.kind !== "todo") || !there) continue;
        mark({ source: entry.source, of: kind, id: there.id, revision: there.revision, device: valuesOf(item), now: valuesHere(there) });
      }
    }
    for (const source of difference.gone) {
      const item = items.get(source);
      if (item?.kind === "goal" || item?.kind === "todo") mark({ source, of: item.kind, gone: true, device: valuesOf(item) });
    }
    await persist();
    let goalsChanged = false;
    for (const source of difference.updates) {
      if (marked(source)) continue;
      const item = items.get(source);
      const { mark: last, back } = markOf(marks, source, difference.again.includes(source));
      if ((item?.kind !== "goal" && item?.kind !== "todo") || !last?.id) continue;
      const kind = item.kind, id = last.id, device = valuesOf(item);
      const read = async (): Promise<Goal | Todo | undefined> => kind === "goal" ? (await goalsHere()).get(id) : (await todosHere()).get(id);
      let there = await read();
      // Deleted here since the preview: as one deleted before it.
      if (!there) { mark({ source, of: kind, gone: true, device }); await persist(); continue; }
      // The update's own entry is written before any field changes, with what it means to set and what the fields were: it's the commit's place (resumed
      // after a restart, it decides the same from the same `before`), and Undo's, or Cancel's if the commit stops partway.
      let entry = found.ledger.find((value): value is Extract<Ledger, { kind: "goal.update" | "todo.update" }> =>
        (value.kind === "goal.update" || value.kind === "todo.update") && value.source === source);
      const before = entry?.before ?? valuesHere(there), wanted: Values = {}, alone = new Set<Field>();
      const deviceTime = (field: Field) => { const time = item.times?.[field]; return time === undefined ? undefined : correctedTime(time, difference.offset); };
      const agreed: Record<string, number> = {};
      for (const field of changedFields(kind, device, last, back)) {
        let value: Values[Field] = device[field], only = same(before[field], last.now?.[field]);
        if (field === "notes" && !only) {
          const notes = mergedNotes(before.notes ?? "", device.notes ?? "", last.device?.notes ?? "");
          if (notes.length > notesLimit(kind)) { if (!found.journal.skipped.includes(`notes:${source}`)) found.journal.skipped.push(`notes:${source}`); continue; }
          value = notes;
          only = true;
        }
        if (same(before[field], value)) {
          const at = deviceTime(field);
          if (at !== undefined && field !== "notes" && same(valuesHere(there)[field], value)) agreed[field === "due" ? "dueAt" : field] = at;
          continue;
        }
        wanted[field] = value as never;
        if (only) alone.add(field);
      }
      if (Object.keys(agreed).length) await (kind === "goal" ? profile().goals : profile().todos).confirmTimes(id, there.revision, agreed);
      const fields = Object.keys(wanted) as Field[];
      if (!fields.length) { mark({ source, of: kind, id, revision: there.revision, device, now: valuesHere(there) }); await persist(); continue; }
      // A to-do whose reminder the device still has (not `moved`): its reminder becomes this computer's with the time this merge sets (`reminder`, only on
      // an entry that sets the time). A time whose reminder already went off there doesn't go off here too.
      const todo = kind === "todo" ? item as TodoItem : undefined, handing = !!todo && !todo.moved && !todo.completed && todo.dueAt !== null;
      // Decision 0105 (step 4, 4a-2): one whose reminder a computer took (`moved`): its new time goes off here only if that computer is this one. Another
      // computer took it (the device merges into more than one), so here the time is taken as used: it never goes off on both.
      const elsewhere = !!todo?.moved && !held.has(source.slice("todo:".length));
      const upcoming = !!todo && todo.dueAt !== null && (plan.upcoming ? plan.upcoming.includes(source.slice("todo:".length)) : Date.parse(todo.dueAt) > Date.now());
      if (!entry) {
        entry = kind === "goal" ? { kind: "goal.update", source, goal: id, fields: wanted, before }
          : { kind: "todo.update", source, todo: id, fields: wanted, before, ...handing && wanted.due !== undefined ? { reminder: true as const } : {},
            ...elsewhere && wanted.due !== undefined ? { elsewhere: true as const } : {} };
        found.ledger.push(entry);
        await persist();
      }
      for (const field of fields) {
        if (!there) break;
        // Already so: this merge's own change, made before a restart.
        if (same(valuesHere(there)[field], wanted[field])) continue;
        const value = wanted[field], patch = field === "due" ? { dueAt: (value as Values["due"])![0], timeZone: (value as Values["due"])![1] } : { [field]: value };
        // Changed only on the device: on the item as it is. Changed here too: on the revision the mark recorded (one it has moved on from), so the later
        // change wins.
        const revision: number = alone.has(field) ? there.revision : Math.max(1, Math.min(last.revision ?? 1, there.revision - 1));
        const recover = editOrderEnabled();
        const at = deviceTime(field) ?? (!recover && alone.has(field) ? Date.now() : 0), change = `combine:${found.id}:${source}:${field}`;
        const result: { result: string; item?: Goal | Todo; conflicted?: boolean } = kind === "goal" ? await profile().goals.applyUpdate(change, id, revision, at, patch, { recover })
          : await profile().todos.applyUpdate(change, id, revision, at, patch, { recover, reminderUsed: field === "due" && (handing ? !upcoming : elsewhere) });
        if (result.conflicted) context.emit({ type: "notifications" });
        there = result.result === "gone" ? undefined : result.item ?? await read();
      }
      // What it set, and what the fields were: kept for Undo. Nothing set (each field lost to a later change here): no entry.
      const after = there ? valuesHere(there) : undefined, set = after ? fields.filter(field => same(after[field], wanted[field])) : [];
      const pick = (values: Values) => Object.fromEntries(set.map(field => [field, values[field]])) as Values;
      if (set.length) {
        entry.fields = pick(wanted);
        entry.before = pick(before);
        // The reminder goes with the time: an entry that didn't set it took none.
        if (entry.kind === "todo.update" && !set.includes("due")) { delete entry.reminder; delete entry.elsewhere; }
        if (kind === "goal") goalsChanged = true;
      } else found.ledger.splice(found.ledger.indexOf(entry), 1);
      // Deleted here while this merge was at work: as one deleted before it.
      if (!there || !after) mark({ source, of: kind, gone: true, device });
      else mark({ source, of: kind, id, revision: there.revision, device, now: after });
      await persist();
    }
    if (goalsChanged) context.emit({ type: "goals" });
  };
  /** Decision 0105 (step 4, 4b): the files a part of a chat brings go into the chat's folder here under names free there, and its turns name them so. */
  const placed = async (conversation: number, value: ConversationPackage, turns: ConversationPackage["turns"]) => {
    const taken = new Set((await profile().listFiles(`conversations/${conversation}`).catch(() => [])).map(entry => entry.name.toLowerCase()));
    const names = new Map<string, string>();
    for (const name of new Set(turns.flatMap(turn => turn.type === "user" ? turn.user.attachments : []))) {
      const dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : "";
      let free = name;
      for (let copy = 2; taken.has(free.toLowerCase()); copy++) free = `${stem} (${copy})${extension}`;
      taken.add(free.toLowerCase());
      names.set(name, free);
    }
    return { files: [...names].flatMap(([name, free]) => { const data = value.artifacts.get(name); return data ? [{ name: free, data }] : []; }),
      turns: turns.map(turn => turn.type === "user" ? { ...turn, user: { ...turn.user, attachments: turn.user.attachments.map(name => names.get(name) ?? name) } } : turn) };
  };
  /** Decision 0105 (step 4, 4b): a chat brought before 4b, matched once with the device's chat (staged whole): the messages that import brought here must be
   * the start of the device's turns, one to one, by time and words (groups an import leaves out, on both sides); a gap, or a turn of theirs matching two
   * of the device's, is no match, and the chat comes whole as a new chat. Otherwise the rest goes at the end of the chat here if nothing came after what
   * that import brought, else to a branch from the last of it; `skip`, how many of the device's turns are here already. */
  const matchOnce = async (conversation: number, value: ConversationPackage) => {
    const here = await profile().importedGroups(conversation), keys = here.groups.map(group => groupKey(group.model));
    const device = value.turns.flatMap((turn, index) => packageMessages([turn], "").map(group => ({ index, key: groupKey(group.model) })));
    const counts = new Map<string, number>();
    for (const { key } of device) counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!keys.length || keys.length > device.length || keys.some((key, at) => device[at]!.key !== key || counts.get(key) !== 1)) {
      return { how: "whole" as const, at: null, skip: 0 };
    }
    const at = here.groups.at(-1)!.entry;
    return { how: here.last === at ? "append" as const : "branch" as const, at, skip: device[keys.length - 1]!.index + 1 };
  };
  /** Decision 0105 (step 4, 4b): a chat's title, pin, archive and recall that the device changed since its mark, each set where the device's change is the
   * latest a person made (3d's rule, through the chat menus' own path: an archive moves the chat's daily tasks to Main chat), at the device's time on this
   * computer's clock (without one: now, when only the device changed it; never over a change here). Each is its own change, answered once by its key;
   * what it set and what that was are kept first, for Undo, and narrowed after. */
  const mergeChatFields = async (found: ImportRecord, source: string, conversation: number, chat: ChatItem, last: Mark | undefined, back: Mark | undefined,
    persist: () => Promise<void>) => {
    const read = async () => { const summary = await profile().summary(conversation).catch(() => undefined); return summary && chatValues(summary); };
    const fields = changedChatFields(chat, last, back), device = chatValues(chat), now = await read(), offset = found.plan.difference!.offset;
    if (!fields.length || !now || !context.applyChatChange) return;
    const pick = (values: Values, list: readonly ChatField[]) => Object.fromEntries(list.map(field => [field, values[field]])) as Values;
    let entry = found.ledger.find((value): value is Extract<Ledger, { kind: "chat.update" }> => value.kind === "chat.update" && value.source === source);
    const before = entry?.before ?? now;
    if (!entry) {
      entry = { kind: "chat.update", source, conversation, fields: pick(device, fields), before: pick(now, fields) };
      found.ledger.push(entry);
      await persist();
    }
    for (const field of fields) {
      const current = await read();
      if (!current || same(current[field], device[field]) && chat.times?.[field] === undefined) continue;
      const time = chat.times?.[field], at = time === undefined ? !editOrderEnabled() && same(before[field], last?.now?.[field]) ? Date.now() : 0 : correctedTime(time, offset);
      await context.applyChatChange(conversation, contentRevision(`combine:${found.id}:${source}:${field}`), at,
        { [field]: device[field] } as { title?: string; favorite?: boolean; archived?: boolean; recall?: boolean });
    }
    const after = await read(), set = after ? fields.filter(field => same(after[field], device[field]) && !same(before[field], device[field])) : [];
    if (set.length) { entry.fields = pick(device, set); entry.before = pick(before, set); }
    else found.ledger.splice(found.ledger.indexOf(entry), 1);
    await persist();
  };
  /** Decision 0105 (step 4, 4b): the device's chats merged by difference that it didn't bring whole, after those it did. Each step's own entries are found
   * again after a restart, and its mark is recorded last, so nothing is added twice:
   * - `append`: the device's turns after the mark go at the end of the chat here, held (without waiting) and only if its last message is still the mark's;
   *   busy (a reply at work), or gone on since the preview, they go to a branch instead. How is recorded before anything is written, and each entry names the
   *   import and the item. A send waiting on the hold goes after them. Its title, pin, archive and recall too, if they changed.
   * - `branch`: a fork of the chat at the mark's last message, "{title} (from {device})", made with where it came from, then the turns.
   * - `match` (brought before 4b): matched once (`matchOnce`), then as above, or whole as a new chat. `mark`: unchanged since, only marked, where that import
   *   left the chat here. `fields`: only its title, pin, archive and recall.
   * A chat gone here since the preview is left out, unmarked: the next merge brings it back whole. And a chat whose place the device lost is reset. */
  const mergeChats = async (found: ImportRecord, tools: { items: Map<string, Manifest["items"][number]>; mark: (entry: Omit<Mark, "kind">) => void;
    marked: (source: string) => boolean; persist: () => Promise<void>; adoptChat: (source: string, chat: ChatItem, value: ConversationPackage) => Promise<number>;
    staged: (source: string) => Promise<ConversationPackage>; until: number }) => {
    const { items, mark, marked, persist, adoptChat, staged, until } = tools, plan = found.plan, difference = plan.difference!, marks = marksOf(found.device.host);
    const skipped = new Set(plan.skip?.chats ?? []);
    const leftOut = async (source: string) => { if (!found.journal.skipped.includes(source)) found.journal.skipped.push(source); delete found.journal.merging; await persist(); };
    for (const [source, step] of Object.entries(difference.chats ?? {})) {
      const chat = items.get(source);
      if (step.step === "add" || step.step === "back" || marked(source) || skipped.has(source) || chat?.kind !== "chat") continue;
      const device = chatValues(chat), { mark: last, back } = markOf(marks, source, difference.again.includes(source)), target = step.conversation!;
      // What a step wrote before a restart is recorded once: its entry may have been saved with a later step's (the fields after an append).
      const recorded = (kind: Ledger["kind"]) => found.ledger.some(entry => entry.kind === kind && "source" in entry && entry.source === source);
      const markChat = async (conversation: number, here: number | null) => {
        const summary = await profile().summary(conversation).catch(() => undefined);
        mark({ source, of: "chat", conversation, upTo: chat.upTo, turns: chat.turns, here, device, ...summary ? { now: chatValues(summary) } : {} });
        delete found.journal.merging;
        await persist();
      };
      const alive = (await profile().existing([target])).has(target);
      if (step.step === "mark") {
        const imported = alive ? await profile().importedGroups(target) : undefined;
        await markChat(target, imported ? imported.groups.at(-1)?.entry ?? imported.last : null);
        continue;
      }
      if (!alive && step.step !== "match") { await leftOut(source); continue; }
      if (step.step === "fields") {
        await mergeChatFields(found, source, target, chat, last, back, persist);
        await markChat(target, last?.here ?? null);
        continue;
      }
      const value = await staged(source);
      let merging: NonNullable<ImportRecord["journal"]["merging"]> = found.journal.merging?.source === source ? found.journal.merging
        : { source, ...step.step !== "match" ? { how: step.step === "branch" ? "branch" as const : "append" as const, at: step.here ?? null, skip: 0 }
          : alive ? await matchOnce(target, value) : { how: "whole" as const, at: null, skip: 0 } };
      if (merging.how !== "whole" && !packageMessages(value.turns.slice(merging.skip), "").length) merging = { ...merging, how: "none" };
      const write = async (conversation: number, skip: number) => {
        const { files, turns } = await placed(conversation, value, value.turns.slice(skip));
        return await profile().appendImported(conversation, { files, messages: folder => packageMessages(turns, folder), combine: { import: found.id, source },
          from: { device: found.device.name, kind: found.device.kind }, until }) ?? null;
      };
      let written: { first: number; last: number; count: number; before: number | null; until?: number } | null = null;
      if (merging.how === "append") {
        const appending = merging;
        written = await profile().importedPart(target, found.id, source, appending.at);
        const held = written ? { value: { written } } : await profile().holdIfFree(target, async () => {
          if (await profile().lastMessage(target) !== appending.at) return undefined;
          found.journal.merging = appending;
          await persist();
          return { written: await write(target, appending.skip) };
        });
        if (held?.value) {
          written = held.value.written;
          if (written && !recorded("chat.append")) found.ledger.push({ kind: "chat.append", source, conversation: target, first: written.first, last: written.last,
            before: written.before, messages: written.count, ...written.until !== undefined ? { until: written.until } : {} });
          if (step.fields) await mergeChatFields(found, source, target, chat, last, back, persist);
          await markChat(target, written?.last ?? appending.at);
          continue;
        }
        merging = { ...merging, how: "branch" };
      }
      if (merging.how === "branch") {
        // A branch starts where the last merge left the chat: without that place here it's left out, and the next merge brings the chat whole.
        const made = await profile().importedChat(found.id, source), at = merging.at;
        if (made === null && (at === null || !await profile().hasEntry(target, at))) { await leftOut(source); continue; }
        found.journal.merging = merging;
        await persist();
        const here = await profile().summary(target), suffix = `(from ${found.device.name})`;
        const title = here.title.endsWith(suffix) ? here.title : `${here.title || (here.mainChat || chat.mainChat ? "Main chat" : chat.title)} ${suffix}`.trim();
        const branch = made ?? await profile().branchImported(target, at!, { title,
          importedFrom: { import: found.id, source, device: found.device.name, kind: found.device.kind, until }, favorite: device.favorite === true,
          archived: device.archived === true && !chat.mainChat, recallOff: device.recall === false });
        written = await profile().importedPart(branch, found.id, source, at) ?? await write(branch, merging.skip);
        const end = await profile().lastMessage(branch);
        if (!recorded("chat.branch")) found.ledger.push({ kind: "chat.branch", source, conversation: branch, from: target, of: here.title,
          title: (await profile().summary(branch)).title, messages: written?.count ?? 0, last: end });
        await markChat(branch, end);
        continue;
      }
      if (merging.how === "whole") {
        found.journal.merging = merging;
        await persist();
        const conversation = await adoptChat(source, chat, value), summary = await profile().summary(conversation);
        if (!recorded("chat")) found.ledger.push({ kind: "chat", source, fingerprint: chat.fingerprint, conversation, title: summary.title,
          lastActivity: summary.lastActivity, ...summary.mainChat ? { main: true as const } : {} });
        delete found.journal.adopting;
        await markChat(conversation, await profile().lastMessage(conversation));
        continue;
      }
      await markChat(target, merging.at);
    }
    for (const source of plan.skip?.lost ?? []) mark({ source, of: "chat", reset: true });
    await persist();
  };
  /** Decision 0105 (step 4, 4c): the device's skills by difference that it doesn't add. Each found here for the first time (kept once), brought before 4c
   * and unchanged on the device since, or deleted here is marked. Each update is made as a Profile operation in phases (`updateSkill`: the skill's files
   * from before kept, then the device's written, under the skills' lock), then recorded with its mark in one write; one deleted here since is marked so.
   * One that can't be made because it changed here since the preview (a resource only too) is left as it is: the device's version is then added as a
   * copy, and marked there. One a run is using is left as it is, now, and listed (`inUse:` in what was left out): the next merge plans it again, as its
   * mark (one brought before 4c gets one where that merge left it, which outlives that import's record) still has the device's version before. */
  const mergeSkills = async (found: ImportRecord, steps: Record<string, SkillStep>, tools: { items: Map<string, Manifest["items"][number]>;
    mark: (entry: Omit<Mark, "kind">) => void; marked: (source: string) => boolean; persist: () => Promise<void>; skipped: ReadonlySet<string> }) => {
    const { items, mark, marked, persist, skipped } = tools, copies: string[] = [];
    for (const entry of found.plan.also?.skills ?? []) {
      const item = items.get(entry.source);
      if (item?.kind === "skill") mark({ source: entry.source, of: "skill", id: entry.here, digest: { device: item.fingerprint, here: item.fingerprint } });
    }
    for (const [source, step] of Object.entries(steps)) {
      const item = items.get(source);
      if (item?.kind !== "skill" || marked(source) || skipped.has(source) || found.journal.skipped.includes(`inUse:${source}`)) continue;
      if (step.step === "mark") mark({ source, of: "skill", id: step.name, digest: { device: item.fingerprint, here: step.ancestor ?? null } });
      else if (step.step === "gone") mark({ source, of: "skill", gone: true, digest: { device: item.fingerprint, here: null } });
      // A copy half written before a restart is finished as one.
      else if (found.journal.adoptingSkill?.source === source) copies.push(source);
      else {
        await persist();
        const name = step.name!, update = { source, name, image: beforeImage(found.id, name), before: step.ancestor!, after: item.fingerprint };
        const files = deviceFiles(decodeSkillPackage(new Uint8Array(await readFile(skillFile(found.id, source)))), name);
        const outcome = await updateSkill(profile(), update, files, { get: () => found.journal.skillUpdate?.source === source ? found.journal.skillUpdate : undefined,
          set: async value => { found.journal.skillUpdate = value; await persist(); } });
        if (outcome === "written") {
          found.ledger.push({ kind: "skill.update", ...update });
          mark({ source, of: "skill", id: name, digest: { device: item.fingerprint, here: item.fingerprint } });
          delete found.journal.skillUpdate;
          await persist();
        } else {
          // No update: the journal first, then its files from before (a restart in between leaves them over, and expire deletes them).
          const kept = found.journal.skillUpdate?.source === source;
          delete found.journal.skillUpdate;
          if (outcome === "gone") mark({ source, of: "skill", gone: true, digest: { device: item.fingerprint, here: null } });
          else if (outcome === "copy") copies.push(source);
          else {
            found.journal.skipped.push(`inUse:${source}`);
            if (step.earlier) mark({ source, of: "skill", id: name, digest: { device: step.ancestor!, here: step.ancestor! } });
          }
          await persist();
          if (kept) await profile().removeFile(update.image).catch(() => {});
        }
        context.logs.info("combine", `skill update import=${found.id} outcome=${outcome}`);
      }
      await persist();
    }
    await persist();
    return copies;
  };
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
    // Decision 0105 (step 4, 4a): by difference, each item handled leaves its mark, in the same write as what it did (one per item and import).
    const difference = plan.difference;
    const marked = (source: string) => found.ledger.some(entry => entry.kind === "mark" && entry.source === source);
    const mark = (entry: Omit<Mark, "kind">) => { if (difference && !marked(entry.source)) found.ledger.push({ kind: "mark", ...entry }); };
    // Decision 0117 (4d): an away import with the gate checks what its preview found here again; what isn't here any more comes as a new item would.
    const gone = manifest.away && differenceHere() ? await notHere(plan, items) : undefined;
    const staged = async (source: string) => readConversationPackage(new Uint8Array(await readFile(chatFile(found.id, source))));
    /** A device's chat brought whole as a new chat here: one a commit cut off by a restart made already is found, not made twice. */
    const adoptChat = async (source: string, chat: ChatItem, value: ConversationPackage) => {
      const made = found.journal.adopting === source ? await profile().importedChat(found.id, source) : null;
      if (made !== null) return made;
      found.journal.adopting = source;
      await persist();
      const main = !!chat.mainChat, moveMain = main && plan.mode === "move" && !(await profile().mainConversation()).id;
      const from: ImportedFrom = { import: found.id, source, device: found.device.name, kind: found.device.kind, until, ...main && !moveMain ? { mainChat: true } : {} };
      const title = moveMain ? "" : main ? `Main chat (from ${found.device.name})` : packageTitle(chat.title || value.header.title);
      const conversation = await profile().adopt({ choice: context.defaultModel(), title, files: [...value.artifacts].map(([name, data]) => ({ name, data })),
        messages: folder => packageMessages(value.turns, folder), importedFrom: from, ...moveMain ? { mainChat: true as const } : {},
        ...chat.archived && !moveMain ? { archived: true as const } : {}, ...chat.recallOff ? { recallOff: true as const } : {} });
      if (chat.favorite) await profile().setFavorite(conversation, true).catch(() => {});
      return conversation;
    };
    const steps = difference?.chats ?? {};
    for (const source of plan.chats) {
      const step = steps[source]?.step;
      if (done("chat", source) || skip.chats.has(source) || step !== undefined && step !== "add" && step !== "back") continue;
      const chat = items.get(source) as ChatItem, value = await staged(source);
      const conversation = await adoptChat(source, chat, value);
      const summary = await profile().summary(conversation);
      // An away chat's messages (each of the person's and each reply), for its card.
      const messages = manifest.away ? value.turns.length : undefined;
      found.ledger.push({ kind: "chat", source, fingerprint: chat.fingerprint, conversation, title: summary.title, lastActivity: summary.lastActivity,
        ...summary.mainChat ? { main: true as const } : {}, ...messages !== undefined ? { messages } : {}, ...step === "back" ? { back: true as const } : {} });
      // Decision 0105 (step 4, 4b): a chat brought whole by difference is marked where the device's chat was when it was staged.
      if (step) mark({ source, of: "chat", conversation, upTo: chat.upTo, turns: chat.turns, here: await profile().lastMessage(conversation), device: chatValues(chat),
        now: chatValues(summary) });
      delete found.journal.adopting;
      await persist();
    }
    if (difference) await mergeChats(found, { items, mark, marked, persist, adoptChat, staged, until });
    // Lines found already here, and lines too long to suggest seen for the first time, are marked first.
    if (difference) {
      for (const entry of plan.also?.memory ?? []) mark({ source: entry.source, of: "memory" });
      for (const source of difference.long) mark({ source, of: "memory", long: true });
      await persist();
    }
    for (const source of [...plan.memory, ...gone?.memory ?? []]) {
      if (done("memory", source) || marked(source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as MemoryItem;
      // Decision 0117 (4d): a line found here at the preview, gone by now and too long to suggest, is left.
      if (item.text.length > memorySuggestionLimit) continue;
      try {
        const { candidate } = await profile().review.create({ data: { type: "memory", text: item.text, classification: "explicit" }, reason: `From ${found.device.name}` },
          `combine:${found.id}:${source}`.slice(0, 160), { kind: "manual", conversationId: null });
        found.ledger.push({ kind: "memory", source, candidate: candidate.id, text: candidate.data.type === "memory" ? candidate.data.text : item.text });
        mark({ source, of: "memory" });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (plan.memory.length || gone?.memory.length) context.emit({ type: "review" });
    for (const source of [...plan.goals, ...gone?.goals ?? []]) {
      if (done("goal", source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as GoalItem;
      try {
        const { goal } = await profile().goals.create({ title: item.title, outcome: item.outcome, ...item.notes ? { notes: item.notes } : {},
          ...item.category ? { category: item.category as "health" } : {} }, `combine:${found.id}:${source}`.slice(0, 160));
        found.ledger.push({ kind: "goal", source, goal: goal.id, revision: goal.revision, state: goalState(goal), notes: notesOf(goal) });
        mark({ source, of: "goal", id: goal.id, revision: goal.revision, device: valuesOf(item), now: goalValues(goal) });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (plan.goals.length || gone?.goals.length) context.emit({ type: "goals" });
    const held = difference ? remindersHere(found.device.host) : undefined;
    for (const source of [...plan.todos, ...gone?.todos ?? []]) {
      if (done("todo", source) || found.journal.skipped.includes(source)) continue;
      const item = items.get(source) as TodoItem;
      // Its reminder is sent here only if it hadn't gone off on the device (held before it was due); one that had is kept as used, never sent twice.
      // Decision 0105 (step 4, 4a-2): one whose reminder a computer took (`moved`: an Undo here took it back after its reminder went off here) wasn't held:
      // it goes off here if that reminder is this computer's and its time is still to come, and is kept as used otherwise.
      const upcoming = item.dueAt !== null && (item.moved ? !!held?.has(source.slice("todo:".length)) && Date.parse(item.dueAt) > Date.now()
        : plan.upcoming ? plan.upcoming.includes(source.slice("todo:".length)) : Date.parse(item.dueAt) > Date.now());
      try {
        const { todo } = await profile().todos.create({ title: item.title, ...item.notes ? { notes: item.notes } : {}, ...item.dueAt ? { dueAt: item.dueAt } : {},
          ...item.timeZone && item.dueAt ? { timeZone: item.timeZone } : {} }, `combine:${found.id}:${source}`.slice(0, 160), undefined, { reminderUsed: !upcoming });
        // Armed here is what this import decided (a commit resumed after a restart may find it sent already).
        // `due`: its Undo decides about the device's reminder; not for a moved one kept as used, which the device stopped for good already.
        found.ledger.push({ kind: "todo", source, todo: todo.id, revision: todo.revision, reminder: upcoming, state: todoState(todo),
          ...todo.dueAt && (upcoming || !item.moved) ? { due: true as const } : {} });
        mark({ source, of: "todo", id: todo.id, revision: todo.revision, device: valuesOf(item), now: todoValues(todo) });
        await persist();
      } catch (error) { await leftOut(source, error); }
    }
    if (difference) await mergeDifference(found, items, mark, marked, persist);
    const noted = gone ? await addNotes(found, items, gone, persist) : undefined;
    if (noted?.goal) context.emit({ type: "goals" });
    if (plan.todos.length || gone?.todos.length || noted?.todo || difference?.updates.length) {
      context.emit({ type: "todos" });
      // The reminders it brought are armed here now, not at the next unrelated change.
      await context.todosChanged?.().catch(error => context.logs.warning("combine", `reminders: ${describe(error)}`));
    }
    // Decision 0105 (step 4, 4c): by difference, the device's skills it doesn't add go first: each update made (or, when it can't be, left for a copy, or
    // in use, for the next merge), and what's marked only, marked. Each skill added (a copy among them) is marked where it went.
    const skillSteps = difference?.skills, copies = skillSteps ? await mergeSkills(found, skillSteps, { items, mark, marked, persist, skipped: skip.skills }) : [];
    for (const source of plan.skills ?? []) {
      if (done("skill", source) || skip.skills.has(source) || skillSteps?.[source]?.step === "update" && !copies.includes(source)) continue;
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
          if (skillSteps) mark({ source, of: "skill", id: same.name, digest: { device: item.fingerprint, here: item.fingerprint } });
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
      if (skillSteps) mark({ source, of: "skill", id: name, digest: { device: item.fingerprint, here: item.fingerprint } });
      delete found.journal.adoptingSkill;
      await persist();
    }
    if (plan.skills?.length) context.emit({ type: "skills" });
    if (plan.name === "phone" && !done("identity")) {
      // The device's agent: what the person set there (its name, SOUL and description); what it doesn't have leaves the computer's as it is. What the
      // computer's were is recorded before they change, so a restart in between still leaves Undo something to put back. Decision 0105 (step 4, 4c): by
      // difference, only the parts the question asked about (`agentParts`); the others stay this computer's.
      const device = manifest.identity, now = await agentHere(), comes = (part: AgentPart) => !plan.agentParts || plan.agentParts.includes(part);
      const named = comes("name") && nameSetUp(device.name) ? device.name : undefined, soul = comes("soul") && soulSetUp(device.soul) ? device.soul : undefined;
      const description = comes("description") && descriptionSetUp(device.description) ? device.description : undefined;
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
        ...("description" in before && description !== undefined ? { description: { before: before.description ?? null, after: description } } : {}),
        ...plan.agentParts ? { parts: plan.agentParts } : {} };
      if (normalize(before.name) !== normalize(after) || entry.soul || entry.description) found.ledger.push(entry);
      delete found.journal.agentBefore;
      await persist();
      context.emit({ type: "identity" });
    }
    // Decision 0105 (step 4, 4c): each part of the agent the device changed since its mark is marked, as the device has it and as this computer has it now
    // (taken, kept, or not asked about), so it isn't asked about again until the device changes it.
    if (difference?.agent?.length) {
      const now = await agentHere();
      for (const part of difference.agent) mark({ source: `agent:${part}`, of: "agent", digest: { device: agentDigest(part, manifest.identity), here: agentDigest(part, now) } });
      await persist();
    }
    if (plan.tabs && manifest.tabs && !done("tabs")) {
      // The device's Tabs, but not its Spaces (they don't move in part 1); this computer's other pages go under them, so none goes missing.
      if (!("tabsBefore" in found.journal)) { found.journal.tabsBefore = context.settings().appNavigation ?? null; await persist(); }
      const before = found.journal.tabsBefore ?? null, tabs = manifest.tabs.filter(page => !page.startsWith("space:")).slice(0, 4);
      const after = appNavigationOf({ tabs, others: [...new Set([...before?.tabs ?? [], ...before?.others ?? []].filter(page => !tabs.includes(page)))], removed: before?.removed?.filter(page => !tabs.includes(page)) ?? [] });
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
    const added = { chats: found.ledger.filter(entry => entry.kind === "chat" && !entry.back).length, goals: found.ledger.filter(entry => entry.kind === "goal").length,
      todos: found.ledger.filter(entry => entry.kind === "todo").length, reminders: found.ledger.filter(entry => entry.kind === "todo" && entry.reminder).length,
      keys: found.ledger.filter(entry => entry.kind === "key").length, skills: found.ledger.filter(entry => entry.kind === "skill" && !entry.already).length };
    const review = found.ledger.filter(entry => entry.kind === "memory").length;
    // Decision 0105 (step 4, 4a): by difference, the goals and to-dos it updated, and those deleted here since that the device changed (not brought back).
    // 4b: the chats whose title, pin, archive or recall it changed, and what it did with the device's chats' new messages. 4c: the skills it updated.
    const chatsUpdated = new Set(found.ledger.flatMap(entry => entry.kind === "chat.update" ? [entry.source] : [])).size;
    const skillsUpdated = found.ledger.filter(entry => entry.kind === "skill.update").length;
    const updated = { goals: found.ledger.filter(entry => entry.kind === "goal.update").length, todos: found.ledger.filter(entry => entry.kind === "todo.update").length,
      ...chatsUpdated ? { chats: chatsUpdated } : {}, ...skillsUpdated ? { skills: skillsUpdated } : {} };
    const goneHere = found.ledger.filter(entry => entry.kind === "mark" && entry.gone).length;
    const appended = found.ledger.filter((entry): entry is Extract<Ledger, { kind: "chat.append" }> => entry.kind === "chat.append");
    const branched = found.ledger.filter((entry): entry is Extract<Ledger, { kind: "chat.branch" }> => entry.kind === "chat.branch");
    const cameBack = found.ledger.filter((entry): entry is Extract<Ledger, { kind: "chat" }> => entry.kind === "chat" && entry.back === true);
    const chats: ChatsBrought | undefined = appended.length || branched.length || cameBack.length ? {
      messages: appended.reduce((total, entry) => total + entry.messages, 0), chats: new Set(appended.map(entry => entry.conversation)).size,
      branches: branched.map(entry => ({ title: entry.of, branch: entry.title, conversation: entry.conversation })),
      back: cameBack.map(entry => ({ title: entry.title, conversation: entry.conversation })) } : undefined;
    // Nothing at all (what was planned turned out to be here already, or lost to a later change here): no card, and Data controls doesn't list it. What was
    // left out is listed (4c: a skill left as it was, in use), so the device doesn't say "Nothing new" after a preview that said what would change.
    const nothing = !!difference && !added.chats && !added.goals && !added.todos && !added.skills && !added.keys && !review && !updated.goals && !updated.todos && !goneHere
      && !chatsUpdated && !skillsUpdated && !chats && !found.ledger.some(entry => entry.kind === "identity" || entry.kind === "tabs" || entry.kind === "model")
      && !found.journal.skipped.length && !skip.chats.size && !skip.skills.size && !plan.tooLong && !plan.tooBig;
    // Decision 0085: an away import's chat, which its card and the app open (the newest, should a space have had two).
    const awayChats = manifest.away ? found.ledger.filter((entry): entry is Extract<Ledger, { kind: "chat" }> => entry.kind === "chat") : [];
    const awayChat = [...awayChats].sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0))[0]?.conversation ?? null;
    let card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card") ?? null;
    if (!card && !nothing) {
      const main = await profile().mainConversation({ ...context.defaultModel() ? { createWith: context.defaultModel()! } : {} });
      if (main.id !== null) {
        const skipped = (prefix: string) => found.journal.skipped.filter(source => source.startsWith(prefix)).length;
        const counted = (reason: string, count: number) => count ? [{ reason, count }] : [];
        const notMoved = [...counted("chats", skip.chats.size), ...counted("skills", skip.skills.size), ...plan.notMoved, ...counted("keysFailed", skipped("key:")),
          ...counted("reviewFull", skipped("memory:")), ...counted("memoryLong", plan.tooLong ?? 0), ...counted("goalsFull", skipped("goal:")), ...counted("todosFull", skipped("todo:")),
          ...counted("files", plan.tooBig ?? 0), ...counted("goneHere", goneHere), ...counted("notesLong", skipped("notes:")), ...counted("skillsInUse", skipped("inUse:"))];
        // What stayed as the computer had it (its agent, by name), and what of the device's agent came: by its name, or the parts without it.
        const kept = [...plan.kept, ...found.journal.skipped.includes("model") ? ["model"] : []];
        const came = found.ledger.find((entry): entry is Extract<Ledger, { kind: "identity" }> => entry.kind === "identity");
        const renamed = !!came && normalize(came.before) !== normalize(came.after);
        // By difference, what was here already isn't news: the card says what changed since the device's last merge (`since`) instead.
        const data = { import: found.id, device: found.device.name, deviceKind: found.device.kind, at: found.committedAt, undoUntil: until, added, review,
          already: difference ? 0 : plan.already, notMoved, kept, ...kept.includes("agent") ? { agent: (await profile().identity.get()).name } : {},
          ...renamed ? { agentFrom: came.after } : came ? { agentParts: [...came.soul ? ["soul"] : [], ...came.description ? ["description"] : []] } : {},
          ...manifest.away ? { away: { asleep: manifest.away.asleep, messages: awayChats.reduce((total, entry) => total + (entry.messages ?? 0), 0), conversation: awayChat } } : {},
          ...difference ? { difference: { updated, since: difference.since, ...chats ? { chats } : {} } } : {} };
        // A card added before a restart, but not yet recorded, is the one: never a second.
        const entry = await profile().combineCardEntry(main.id, found.id) ?? await profile().combineCard(main.id, { card: data });
        card = { kind: "card", conversation: main.id, entry, card: data };
        found.ledger.push(card);
        await persist();
      }
    }
    const device = (item: TodoItem) => item.id.slice("todo:".length);
    // The device's reminders: those this computer now has are taken (the device stops them for good); the rest are left with it. By difference, a to-do
    // whose reminder was taken before (`moved`) is neither, and which are taken is worked out by `remindersTaken`.
    const reminding = manifest.items.filter((item): item is TodoItem => item.kind === "todo" && !item.completed && item.dueAt !== null && !(difference && item.moved));
    const takes = difference ? await remindersTaken(found) : undefined;
    // Decision 0117 (4d): what an away import leaves on the device keeps its reminder there.
    const awayItems = gone ? awayItemsOf(found, manifest, gone) : undefined, leftThere = new Set(awayItems?.left.map(entry => entry.source));
    const taken = reminding.filter(item => takes ? takes.has(item.id) : !found.journal.skipped.includes(item.id) && !leftThere.has(item.id));
    found.receipt = { import: found.id, committedAt: found.committedAt, undoUntil: until, added, review, already: plan.already,
      card: card ? { conversation: card.conversation, entry: card.entry } : null,
      reminders: { taken: taken.map(device), left: reminding.filter(item => !taken.includes(item)).map(device) },
      ...manifest.away ? { away: { conversation: awayChat, left: found.journal.skipped.length + skip.chats.size + skip.skills.size + (plan.tooLong ?? 0) } } : {},
      ...difference ? { difference: { updated, since: difference.since, ...nothing ? { nothing: true as const } : {}, ...chats ? { chats } : {} } } : {},
      ...awayItems ? { items: awayItems } : {} };
    found.state = "committed";
    await save();
    await rm(staging(found.id), { recursive: true, force: true });
    context.logs.info("combine", `committed import=${found.id} chats=${added.chats} review=${review} goals=${added.goals} todos=${added.todos} keys=${added.keys}`
      + ` skills=${added.skills} left=${found.journal.skipped.length + skip.chats.size + skip.skills.size}${manifest.away ? " away=1" : ""}`
      + `${difference ? ` updated=${updated.goals + updated.todos + skillsUpdated} gone=${goneHere}${chats ? ` messages=${chats.messages} branches=${chats.branches.length} back=${chats.back.length}` : ""}`
        + `${nothing ? " nothing=1" : ""}` : ""}`
      + `${awayItems ? ` brought=${awayItems.brought.length} already=${awayItems.already.length} leftThere=${awayItems.left.length}` : ""}`);
    context.emit({ type: "settings" });
    return found.receipt;
  };
  /** Decision 0105 (step 4, 4a): which of the device's to-dos (by its items) have their reminder taken by a merge by difference, each while it's still here:
   * one this merge added, found here already, or gave its time; and one here only through a mark (this merge's or an earlier one's) only if it has a time
   * here. After an Undo gave a reminder back, its to-do here has no time, so a later merge leaves the reminder with the device rather than lose it. 4a-2:
   * nor while its reminder here is used (taken as used while another computer had it, or sent here) and the device's is still to come (held before it
   * was due): taken, it would go off nowhere; the device's goes off at the device's own time, which the copy here may not even have. */
  const remindersTaken = async (found: ImportRecord) => {
    const marked = new Map<string, string>(), certain = new Map<string, string>();
    for (const [source, { mark }] of marksOf(found.device.host).current) if (mark.of === "todo" && mark.id && !mark.gone) marked.set(source, mark.id);
    for (const entry of found.plan.also?.todos ?? []) certain.set(entry.source, entry.here);
    for (const entry of found.ledger) {
      if (entry.kind === "todo") certain.set(entry.source, entry.todo);
      else if (entry.kind === "todo.update" && entry.fields.due?.[0]) certain.set(entry.source, entry.todo);
      else if (entry.kind === "mark" && entry.of === "todo") { if (entry.gone || !entry.id) marked.delete(entry.source); else marked.set(entry.source, entry.id); }
    }
    const stored = new Map((await profile().todos.list()).map(todo => [todo.id, todo] as const)), upcoming = new Set(found.plan.upcoming ?? []);
    return new Set([...[...certain].filter(([, id]) => stored.has(id)).map(([source]) => source),
      ...[...marked].filter(([source, id]) => {
        const here = stored.get(id);
        return !certain.has(source) && !!here?.dueAt && !(here?.reminder === "queued" && upcoming.has(source.slice("todo:".length)));
      }).map(([source]) => source)]);
  };

  /** What never moves, for the summary: website sign-ins only where the device has a browser (a computer; This iPhone's core has none), and secrets always. */
  const neverMoved = (manifest: Manifest) => [...phoneHostEnabled() ? [{ reason: "computerOnly" }] : manifest.device.kind === "Mac" ? [{ reason: "signins" }] : [],
    { reason: "secrets" }];

  /** What Undo removes, and what stays because it changed since (0068's 5.9). */
  const undoPlan = async (found: ImportRecord) => {
    const removes: { kind: string; title: string; count?: number }[] = [], stays: { kind: string; title: string; reason: string }[] = [], keysKept: string[] = [];
    const removedChats = new Set<number>();
    // The device's reminders (its own Todo IDs) that stay with the computer whatever happens (changed or deleted here); the others are decided as each goes.
    const settled: string[] = [];
    const decisions: { decide?: (device: string, keep: boolean) => Promise<void> } = {};
    const goals = new Map((await profile().goals.list()).map(goal => [goal.id, goal])), todos = new Map((await profile().todos.list()).map(todo => [todo.id, todo]));
    const memory = (await profile().memorySnapshot()).text ?? "";
    const work: (() => Promise<void>)[] = [];
    /** Decision 0105 (step 4, 4b): this import's place in one of the device's chats (a part it appended, a branch it made or a chat it brought whole) is
     * taken back. A later merge that only changed the chat's fields marked it at that place: its mark goes back to the place before this import (the mark
     * before it, or none) and keeps what was taken back (`taken`), so the next merge neither starts a branch at an entry the chat no longer has nor takes
     * that part for one that's here. */
    const rewind = (source: string) => {
      const own = found.ledger.find((entry): entry is Mark => entry.kind === "mark" && entry.source === source && entry.of === "chat" && !entry.reset), upTo = own?.upTo;
      if (!own || upTo === undefined) return;
      // The chat's marks that count, as `marksOf` takes them: a committed import's, or an undone one's whose Undo didn't take the chat back.
      const counting = Object.values(imports).filter(record => record.id !== found.id && record.device.host === found.device.host
        && (record.state === "committed" || record.state === "undone" && !record.journal.rollback?.took?.includes(source)));
      const before = counting.filter(record => (record.committedAt ?? 0) < (found.committedAt ?? 0)).sort((a, b) => (b.committedAt ?? 0) - (a.committedAt ?? 0))
        .flatMap(record => record.ledger.filter((entry): entry is Mark => entry.kind === "mark" && entry.source === source && !(entry.reset && record.state === "undone")))[0];
      const place = before && !before.reset ? { conversation: before.conversation, upTo: before.upTo, turns: before.turns, here: before.here } : {};
      for (const record of counting.filter(record => (record.committedAt ?? 0) > (found.committedAt ?? 0))) {
        for (const entry of record.ledger) {
          if (entry.kind !== "mark" || entry.source !== source || entry.reset || entry.upTo !== upTo || entry.conversation !== own.conversation) continue;
          delete entry.conversation; delete entry.upTo; delete entry.turns; delete entry.here;
          Object.assign(entry, place);
          // An earlier Undo's record stays: what it took back reaches further on the device than this one's.
          entry.taken ??= { upTo, at: Date.now() };
        }
      }
    };
    // Decision 0105 (step 4, 4a): what a merge by difference's Undo took back, by the device's item, recorded as each goes: its marks then keep it out of the
    // next merge (the plan's question 4), while what stayed keeps its mark. 4b: a chat's place it took back (`place`) rewinds later marks in the same write.
    const tookBack = async (source: string, place = false) => {
      const rollback = found.journal.rollback;
      if (!found.plan.difference || !rollback || rollback.took?.includes(source)) return;
      (rollback.took ??= []).push(source);
      if (place) rewind(source);
      await save();
    };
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
    const removeChat = (conversation: number, title: string, source?: string) => {
      removes.push({ kind: "chat", title });
      removedChats.add(conversation);
      // Recorded first: the import isn't counted while it's undoing, and a restart in between removes the chat again.
      work.push(async () => { if (source) await tookBack(source, true); await profile().remove(conversation); });
    };
    /** Decision 0105 (step 4, 4b): the messages a merge appended to a chat, taken back. Held without waiting, and only while the chat still ends with them, a
     * fork of it at the entry before them takes its place whole (`forkBack`); what names the chat (the ledgers, the marks, the cards, its schedules and
     * children, the messages waiting for it) is pointed at the fork; then the chat is removed (kept hidden: the fork reads its history). The hold is kept until
     * then. Each phase is recorded, so a restart resumes at it, taking the hold and checking the chat again; one that went on meanwhile, is busy then (a
     * schedule that ran) or whose fork is gone (deleted here) stays, and the fork gives its place back. False: the chat stays (busy, gone on here since, or
     * its fork gone). */
    const takeBack = async (entry: Extract<Ledger, { kind: "chat.append" }>) => {
      const forks = (found.journal.rollback!.forks ??= {}), known = forks[entry.source];
      if (known?.phase === "retired") return true;
      const from = known?.from ?? entry.conversation;
      // Stopped after the chat was removed, before that was recorded.
      if (known?.phase === "pointed" && known.to !== undefined && !(await profile().existing([from])).has(from)) {
        context.chatReplaced?.(from, known.to);
        known.phase = "retired";
        await save();
        return true;
      }
      /** A fork a resumed Undo made that can't take the chat's place after all: what was pointed at it (the ledgers and marks, the cards, the chat's
       * schedules, children and waiting messages) points at the chat again, the chat gets Main chat's role back, and the fork goes if it's still there, unless
       * something was said in it since it was made: then it stays, an ordinary chat. */
      const giveBack = async () => {
        const state = forks[entry.source];
        if (!state) return;
        const fork = state.to ?? await profile().undoFork(found.id, entry.source);
        if (fork !== null) {
          pointAt(fork, from, new Map((state.entries ?? []).map(([kept, copy]) => [copy, kept])));
          // Whatever the phase: `replaced` and `chatReplaced` write their own stores before "pointed" is saved. With nothing to move, they change nothing.
          await profile().replaced(fork, from);
          context.chatReplaced?.(fork, from);
          await profile().revertFork(fork, from, entry.before);
        }
        delete forks[entry.source];
        await save();
      };
      const held = await profile().holdIfFree(from, async () => {
        let state = forks[entry.source];
        if (entry.before === null || await profile().lastMessage(from) !== entry.last) {
          await giveBack();
          return false;
        }
        // A fork recorded before that's gone since (deleted here while the Undo waited, or by a give-back cut off before it was recorded): once removed, the
        // chat would go for good, as nothing would read its history. It keeps its place, whole.
        if (state?.to !== undefined && !(await profile().existing([state.to])).has(state.to)) {
          await giveBack();
          return false;
        }
        if (!state) { state = forks[entry.source] = { from, phase: "forking" }; await save(); }
        if (state.to === undefined) {
          const made = await profile().forkBack(from, entry.before, { import: found.id, source: entry.source }, entry.until);
          Object.assign(state, { to: made.fork, entries: [...made.entries], phase: "forked" });
          await save();
        }
        const to = state.to!;
        if (state.phase === "forked") {
          pointAt(from, to, new Map(state.entries ?? []));
          await profile().replaced(from, to);
          context.chatReplaced?.(from, to);
          state.phase = "pointed";
          await save();
        }
        await profile().remove(from);
        // A message sent to the chat while it was held, after its waiting messages went to the fork, goes there too.
        context.chatReplaced?.(from, to);
        state.phase = "retired";
        await save();
        return true;
      });
      // Busy (a request, or a schedule that ran as the Host started): a fork made before a restart gives the chat its place back.
      if (!held) await giveBack();
      return held?.value === true;
    };
    // A chat a cut-off commit made but hadn't recorded yet goes too. Decision 0105 (step 4, 4b): so do the device's messages it appended, or the branch it made.
    const adopting = found.journal.adopting ? await profile().importedChat(found.id, found.journal.adopting) : null;
    const visible = await profile().existing([...found.ledger.flatMap(entry => entry.kind === "chat" ? [entry.conversation] : []), ...adopting === null ? [] : [adopting]]);
    if (adopting !== null && !found.ledger.some(entry => entry.kind === "chat" && entry.conversation === adopting) && visible.has(adopting)) {
      removeChat(adopting, (await profile().summary(adopting)).title);
    }
    const merging = found.journal.merging, pending: Ledger[] = [];
    if (merging && !found.ledger.some(entry => (entry.kind === "chat.append" || entry.kind === "chat.branch") && entry.source === merging.source)) {
      const target = found.plan.difference?.chats?.[merging.source]?.conversation;
      const branch = merging.how === "branch" ? await profile().importedChat(found.id, merging.source) : null;
      const part = merging.how === "append" && target !== undefined ? await profile().importedPart(target, found.id, merging.source, merging.at) : null;
      if (branch !== null) {
        const title = (await profile().summary(branch).catch(() => undefined))?.title;
        if (title !== undefined) removeChat(branch, title, merging.source);
      } else if (part && target !== undefined) {
        pending.push({ kind: "chat.append", source: merging.source, conversation: target, first: part.first, last: part.last, before: part.before, messages: part.count });
      }
    }
    // Decision 0105 (step 4, 4c): a skill's update a stopped commit was at (its files from before kept, the device's maybe written), as if recorded.
    const updating = found.journal.skillUpdate;
    if (updating && !found.ledger.some(entry => entry.kind === "skill.update" && entry.source === updating.source)) {
      pending.push({ kind: "skill.update", source: updating.source, name: updating.name, image: updating.image, before: updating.before, after: updating.after });
    }
    for (const entry of [...found.ledger, ...pending]) {
      if (entry.kind === "chat") {
        if (!visible.has(entry.conversation)) continue;
        const summary = await profile().summary(entry.conversation);
        if (summary.lastActivity !== entry.lastActivity || summary.title !== entry.title) stays.push({ kind: "chat", title: summary.title, reason: summary.title !== entry.title ? "renamed" : "continued" });
        else if (share("chats", String(entry.conversation), entry, other => other.kind === "chat" && other.conversation === entry.conversation,
          { kind: "chat", title: summary.title })) continue;
        else removeChat(entry.conversation, summary.title, entry.source);
      } else if (entry.kind === "memory") {
        const record = await profile().review.get(entry.candidate).catch(() => null);
        if (!record) continue;
        if (["pending", "needs_review", "accepted"].includes(record.candidate.status) && share("memory", normalize(entry.text), entry,
          other => other.kind === "memory" && other.candidate === entry.candidate, { kind: "memory", title: entry.text })) continue;
        if (["pending", "needs_review"].includes(record.candidate.status)) {
          removes.push({ kind: "suggestion", title: entry.text });
          work.push(async () => { await profile().review.delete(entry.candidate, record.candidate.revision).catch(() => {}); await tookBack(entry.source); });
        } else if (record.candidate.status === "accepted") {
          const line = `- ${entry.text}`;
          if (memory.split(/\r?\n/).includes(line)) {
            removes.push({ kind: "memory", title: entry.text });
            work.push(async () => {
              const current = await profile().memorySnapshot(), text = current.text ?? "";
              const lines = text.split(/\r?\n/), at = lines.indexOf(line);
              if (at >= 0) { lines.splice(at, 1); await profile().writeFile("MEMORY.md", lines.join("\n"), text); await tookBack(entry.source); }
            });
          } else stays.push({ kind: "memory", title: entry.text, reason: "edited" });
        }
      } else if (entry.kind === "goal") {
        const goal = goals.get(entry.goal);
        if (!goal) continue;
        if (goalState(goal) !== entry.state || notesEdited(goal, entry.notes)) stays.push({ kind: "goal", title: goal.title, reason: "edited" });
        else if (share("goals", goal.id, entry, other => other.kind === "goal" && other.goal === goal.id, { kind: "goal", title: goal.title })) continue;
        else { removes.push({ kind: "goal", title: goal.title }); work.push(async () => { await profile().goals.delete(goal.id, goal.revision); await tookBack(entry.source); }); }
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
          await tookBack(entry.source);
        });
      } else if (entry.kind === "goal.update" || entry.kind === "todo.update") {
        // Decision 0105 (step 4, 4a): the fields a merge changed on a goal or to-do it had brought before go back to what they were, each unless it changed
        // here since (then it stays, listed); the item itself stays, as an earlier merge brought it. A to-do whose reminder the merge took from the device
        // (with the time it set): the device gets it back when its time goes back to none and it wasn't sent here, or when a commit that stopped never set
        // the time (it's as it was), as Cancel undoes nothing it didn't do; otherwise it stays this computer's.
        const isGoal = entry.kind === "goal.update", id = entry.kind === "goal.update" ? entry.goal : entry.todo, item = isGoal ? goals.get(id) : todos.get(id);
        const fields = Object.keys(entry.fields) as Field[], device = entry.source.slice("todo:".length), took = entry.kind === "todo.update" && entry.reminder === true;
        const going = (value: Goal | Todo) => { const now = "outcome" in value ? goalValues(value) : todoValues(value); return fields.filter(field => same(now[field], entry.fields[field])); };
        const unset = (value: Goal | Todo) => (found.state === "committing" || found.state === "cancelling") && "dueAt" in value
          && same(todoValues(value).due, entry.before.due);
        if (!item) { if (took) settled.push(device); continue; }
        const goes = going(item), values = "outcome" in item ? goalValues(item) : todoValues(item);
        // Changed here since: it stays, listed (a field already back, as an Undo cut off by a restart left it, isn't).
        if (fields.some(field => !goes.includes(field) && !same(values[field], entry.before[field]))) stays.push({ kind: isGoal ? "goal" : "todo", title: item.title, reason: "edited" });
        if (!goes.length) {
          if (took && unset(item)) work.push(async () => { await decisions.decide?.(device, false); });
          else if (took) settled.push(device);
          continue;
        }
        removes.push({ kind: isGoal ? "goalChange" : "todoChange", title: item.title });
        work.push(async () => {
          const now = isGoal ? (await profile().goals.list()).find(goal => goal.id === id) : (await profile().todos.list()).find(todo => todo.id === id);
          const back = now ? going(now) : [], time = entry.before.due?.[0] ?? null;
          if (took) {
            // Never set by a stopped commit, the time is this computer's own, whose reminder (sent here or not) isn't the device's: it goes back either way.
            const returns = !!now && (unset(now) || back.includes("due") && time === null && (now as Todo).reminder !== "queued");
            await decisions.decide?.(device, !returns);
          }
          if (!now || !back.length) return;
          // Put back as one change of its own, answered once (an Undo resumed after a restart doesn't make it twice). A time put back that has passed doesn't go
          // off now.
          const patch = Object.fromEntries(back.flatMap((field): [string, unknown][] => field === "due" ? [["dueAt", time], ["timeZone", entry.before.due?.[1] ?? null]]
            : [[field, entry.before[field]]]));
          const change = `combine:${found.id}:undo:${entry.source}`;
          if (isGoal) await profile().goals.applyUpdate(change, id, now.revision, Date.now(), patch);
          else await profile().todos.applyUpdate(change, id, now.revision, Date.now(), patch,
            { reminderUsed: time !== null && (Date.parse(time) <= Date.now() || entry.kind === "todo.update" && entry.elsewhere === true) });
          await tookBack(entry.source);
        });
      } else if (entry.kind === "chat.append") {
        // Decision 0105 (step 4, 4b): the device's messages it appended go, by a fork of the chat, unless the chat went on here since (or is busy) or is gone.
        const forking = found.journal.rollback?.forks?.[entry.source];
        // Taken back before a restart: what remains is recording it.
        if (forking?.phase === "retired") { work.push(async () => { await tookBack(entry.source, true); }); continue; }
        const from = forking?.from ?? entry.conversation, title = (await profile().summary(from).catch(() => undefined))?.title
          ?? (forking?.to !== undefined ? (await profile().summary(forking.to).catch(() => undefined))?.title : undefined);
        if (title === undefined) continue;
        if (!forking && (profile().busy(from) || await profile().lastMessage(from) !== entry.last)) { stays.push({ kind: "chat", title, reason: "continuedHere" }); continue; }
        removes.push({ kind: "messages", title, count: entry.messages });
        work.push(async () => { if (await takeBack(entry)) await tookBack(entry.source, true); else stays.push({ kind: "chat", title, reason: "continuedHere" }); });
      } else if (entry.kind === "chat.branch") {
        // A branch it made goes whole, unless it went on here since.
        const summary = await profile().summary(entry.conversation).catch(() => undefined);
        if (!summary) continue;
        if (summary.title !== entry.title) stays.push({ kind: "chat", title: summary.title, reason: "renamed" });
        else if (profile().busy(entry.conversation) || await profile().lastMessage(entry.conversation) !== entry.last) stays.push({ kind: "chat", title: summary.title, reason: "continuedHere" });
        else removeChat(entry.conversation, summary.title, entry.source);
      } else if (entry.kind === "chat.update") {
        // The title, pin, archive and recall it set go back, each unless it changed here since (then the chat stays, listed). What it took back stays out of
        // the next merge when there was no part of the chat it brought (the part's own Undo says so otherwise).
        const summary = await profile().summary(entry.conversation).catch(() => undefined);
        if (!summary) continue;
        const now = chatValues(summary), fields = Object.keys(entry.fields) as ChatField[], going = fields.filter(field => same(now[field], entry.fields[field]));
        if (fields.some(field => !going.includes(field) && !same(now[field], entry.before[field]))) stays.push({ kind: "chat", title: summary.title, reason: "edited" });
        if (!going.length) continue;
        removes.push({ kind: "chatChange", title: summary.title });
        work.push(async () => {
          const current = await profile().summary(entry.conversation).catch(() => undefined);
          if (!current) return;
          const back = going.filter(field => same(chatValues(current)[field], entry.fields[field]));
          for (const field of back) {
            const value = entry.before[field];
            if (field === "title") await profile().rename(entry.conversation, String(value ?? ""));
            else if (field === "favorite") await profile().setFavorite(entry.conversation, value === true);
            else if (field === "archived") await profile().setArchived(entry.conversation, value === true);
            else await profile().setRecall(entry.conversation, value !== false).catch(() => {});
          }
          if (back.length) await profile().chatEdits.record(entry.conversation, back, Date.now());
          if (!found.ledger.some(other => (other.kind === "chat" || other.kind === "chat.append" || other.kind === "chat.branch") && other.source === entry.source)) {
            await tookBack(entry.source);
          }
        });
      } else if (entry.kind === "identity") {
        // Each part the import changed goes back unless it was changed since (then it stays, listed). The agent it brought is one line when its name came;
        // otherwise each part that goes is. Decision 0105 (step 4, 4c): only the parts it took (`parts`), each recorded as taken back as it goes.
        const now = await agentHere(), parts: { kind: string; part: AgentPart; title: string; run: () => Promise<void> }[] = [];
        const came = (part: AgentPart) => !entry.parts || entry.parts.includes(part);
        if (came("name") && normalize(entry.before) !== normalize(entry.after)) {
          if (now.name === entry.after) parts.push({ kind: "agent", part: "name", title: entry.after, run: async () => {
            const identity = await profile().identity.get();
            await profile().identity.update({ expectedRevision: identity.revision, name: entry.before });
          } });
          else stays.push({ kind: "name", title: now.name, reason: "edited" });
        }
        if (came("soul") && entry.soul) {
          const soul = entry.soul;
          if ((now.soul ?? "") === soul.after) parts.push({ kind: "soul", part: "soul", title: "SOUL", run: async () => {
            await profile().setSoul(soul.before ?? "", (await agentDocuments(context)).soulRevision); } });
          else stays.push({ kind: "soul", title: "SOUL", reason: "edited" });
        }
        if (came("description") && entry.description) {
          const description = entry.description;
          if ((now.description ?? "") === description.after) parts.push({ kind: "description", part: "description", title: "Identity.md", run: async () => {
            await profile().identity.saveDocument(description.before ?? "", (await agentDocuments(context)).descriptionRevision);
          } });
          else stays.push({ kind: "description", title: "Identity.md", reason: "edited" });
        }
        if (parts.length) {
          const shown = parts.some(part => part.kind === "agent") ? parts.filter(part => part.kind === "agent") : parts;
          removes.push(...shown.map(({ kind, title }) => ({ kind, title })));
          work.push(async () => {
            for (const part of parts) { await part.run(); await tookBack(`agent:${part.part}`); }
            context.emit({ type: "identity" });
          });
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
            await profile().skillsLock(() => profile().removeFile(`skills/${entry.name}`));
            await context.forgetSkill?.(entry.name);
            await tookBack(entry.source);
            context.emit({ type: "skills" });
          });
        }
      } else if (entry.kind === "skill.update") {
        // Decision 0105 (step 4, 4c): the skill's earlier steps come back (`restoreSkill`), unless it changed or was deleted here since, or a run is using it
        // (now, or when the Undo goes on); a later import that found the updated version keeps it and takes over its files from before. Those go once the
        // earlier steps are back; ones the Undo couldn't put back are the only copy of those steps, so they're kept until the import's 7 days end (`images`).
        const state = await skillState(profile(), entry), drop = () => profile().removeFile(entry.image).then(() => {}, () => {});
        const keep = async () => { const rollback = found.journal.rollback!; rollback.images = [...new Set([...rollback.images ?? [], entry.image])]; await save(); };
        // Put back before a restart (or never written by a stopped commit): only its record and its files from before remain.
        if (state === "before") { work.push(async () => { await tookBack(entry.source); await drop(); }); continue; }
        if (state === "gone") { work.push(keep); continue; }
        if (state === "changed") { stays.push({ kind: "skill", title: entry.name, reason: "edited" }); work.push(keep); continue; }
        if (share("skills", entry.name, entry, other => other.kind === "skill.update" && other.image === entry.image, { kind: "skill", title: entry.name })) continue;
        if (profile().skillInUse(entry.name)) { stays.push({ kind: "skill", title: entry.name, reason: "inUse" }); work.push(keep); continue; }
        removes.push({ kind: "skillSteps", title: entry.name });
        work.push(async () => {
          const outcome = await restoreSkill(profile(), entry);
          if (outcome === "restored") { await tookBack(entry.source); context.emit({ type: "skills" }); await drop(); return; }
          // Changed, or put to use, between the list and the Undo: it stays, and says why.
          if (outcome !== "gone") stays.push({ kind: "skill", title: entry.name, reason: outcome === "inUse" ? "inUse" : "edited" });
          await keep();
        });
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
    // Decision 0105 (step 4, 4a): a merge by difference keeps its marks too, for good, and so does an undone one (what its Undo took back), whatever the gate
    // is now (a computer that turns it off and on again still knows what came). What only Undo used goes from it: what it found already here (an earlier
    // import's Undo reads it within its own 7 days) and its lists of what changed. Imports from before have no marks, and are kept as they were.
    const finished = (found: ImportRecord) => ["cancelled", "expired", "undone"].includes(found.state) || found.state === "committed" && (found.undoUntil ?? 0) <= Date.now();
    for (const found of Object.values(imports).filter(finished)) {
      // An undone card keeps its mark (a restart may have come before it), before the card's record goes.
      const card = found.ledger.find((entry): entry is Extract<Ledger, { kind: "card" }> => entry.kind === "card");
      if (found.state === "undone" && card) await markUndone(found, card);
      const marked = found.plan.difference !== undefined;
      const kept = found.state === "committed" || marked && found.state === "undone";
      const ledger = kept ? found.ledger.flatMap((entry): Ledger[] => entry.kind === "chat" && found.state === "committed"
        ? [{ kind: "chat", source: entry.source, fingerprint: entry.fingerprint, conversation: entry.conversation, title: "", lastActivity: null,
          ...entry.adopted ? { adopted: entry.adopted } : entry.lastActivity !== null ? { adopted: fingerprintOf([entry.title, entry.lastActivity]) } : {} }]
        : marked && entry.kind === "mark" ? [entry] : []) : [];
      if (JSON.stringify(ledger) !== JSON.stringify(found.ledger)
        || found.plan.chats.length + found.plan.memory.length + found.plan.goals.length + found.plan.todos.length + (found.plan.skills?.length ?? 0)
        || marked && (found.plan.also || found.plan.parts || found.plan.difference!.chats || found.plan.difference!.skills || found.plan.difference!.agent
          || found.plan.difference!.updates.length + found.plan.difference!.gone.length + found.plan.difference!.long.length + found.plan.difference!.again.length)) {
        found.ledger = ledger;
        found.plan = { ...found.plan, chats: [], memory: [], goals: [], todos: [], skills: [], upcoming: undefined,
          ...marked ? { also: undefined, parts: undefined, difference: { ...found.plan.difference!, updates: [], gone: [], long: [], again: [], chats: undefined, skills: undefined,
            agent: undefined } } : {} };
        changed = true;
      }
    }
    // Decision 0105 (step 4, 4c): a skill's files from before an update go once its import's Undo can't put them back any more (undone, cancelled, or past
    // its 7 days), unless a later import took them over; so do any kept for an import that isn't at work or undoable (a restart between the two). Those an
    // Undo couldn't put back stay until the import's 7 days end.
    const live = new Set(Object.values(imports).flatMap(found => [...finished(found) ? [] : [...found.ledger.flatMap(entry => entry.kind === "skill.update" ? [entry.image] : []),
      ...found.journal.skillUpdate ? [found.journal.skillUpdate.image] : []], ...(found.undoUntil ?? 0) > Date.now() ? found.journal.rollback?.images ?? [] : []]));
    for (const folder of await profile().listFiles(beforeImages).catch(() => [])) {
      for (const image of await profile().listFiles(folder.path).catch(() => [])) if (!live.has(image.path)) await profile().removeFile(image.path).catch(() => {});
      if (!(await profile().listFiles(folder.path).catch(() => [])).length) await profile().removeFile(folder.path).catch(() => {});
    }
    // The newest 100 that came to nothing or were undone are kept. Committed ones always are: later imports from the same device check their chats against them.
    // So is each undone merge by difference that holds marks: what its Undo took back stays out of later merges.
    const old = Object.values(imports).filter(found => ["cancelled", "expired", "undone"].includes(found.state)
      && !(found.state === "undone" && found.ledger.some(entry => entry.kind === "mark")))
      .sort((a, b) => (b.committedAt ?? b.createdAt) - (a.committedAt ?? a.createdAt)).slice(100);
    for (const found of old) { delete imports[found.id]; changed = true; }
    for (const [id, preview] of previews) if (preview.expiresAt < Date.now()) previews.delete(id);
    if (changed) await save();
  });

  const route = async (request: Request, url: URL, parts: string[], owner?: string): Promise<Response> => {
    try {
      if (!parts.length && request.method === "GET") return json(await serial(async () => {
        const here = await inventory(), other = await busy(), identity = await profile().identity.get(), device = url.searchParams.get("device");
        const last = device ? lastMerge(device) : undefined;
        return { available: true, version: combineVersion, empty: here.empty, counts: counts(here), name: identity.name,
          busy: other ? { device: other.device.name, host: other.device.host, import: other.id, since: other.createdAt } : null,
          // Decision 0085: a computer takes the iPhone app's chat from while it was away (This iPhone's own core isn't one).
          ...phoneHostEnabled() ? {} : { away: true },
          // Decision 0105 (step 4, 4a): what a computer merges by difference, and, asked for a device (its install), that device's last merge here. 4b: chats.
          // 4c: the person's own skills, and the agent (`identity`).
          ...differenceHere() ? { difference: [...differenceKinds], ...device !== null ? { last: last ? { import: last.id, at: last.committedAt ?? null } : null } : {} } : {} };
      }));
      if (parts.length === 1 && parts[0] === "preview" && request.method === "POST") return json(await serial(async () => {
        const body = await payload<{ manifest?: unknown }>(request, manifestBytes);
        let manifest: Manifest;
        try { manifest = readManifest(body.manifest, { difference: differenceHere() }); }
        catch (error) {
          if (error instanceof NewerVersion) throw new HTTPError(409, "Update OpenOx on this computer to combine with this device.", "combine_update");
          throw new HTTPError(400, describe(error));
        }
        await load();
        const plan = await planOf(manifest), id = crypto.randomUUID(), expiresAt = Date.now() + previewMinutes * 60_000;
        const body_ = previewBody(plan, manifest, id, expiresAt);
        // Decision 0105 (step 4, 4a): how far the device's clock is from this computer's, taken as the manifest arrives (the device makes it just before).
        const offset = Date.now() - Date.parse(manifest.createdAt);
        previews.set(id, { id, caller: owner ?? "", expiresAt, manifest, body: body_, plan: {
          mode: plan.mode, chats: chatsOf(plan), memory: plan.review.map(item => item.id), goals: plan.added.goals.map(goal => goal.id),
          todos: plan.added.todos.map(todo => todo.id), name: plan.agentTakes === "phone" ? "phone" : "computer", tabs: plan.mode === "move" && !!manifest.tabs,
          keys: [], already: plan.already.length, skills: skillsOf(plan), model: !!plan.model,
          notMoved: neverMoved(manifest), kept: [...plan.mode === "combine" && plan.tabsDiffer ? ["tabs"] : []], ...plan.agentParts ? { agentParts: plan.agentParts } : {},
          ...plan.difference ? { difference: { updates: plan.difference.updates, gone: plan.difference.gone, long: plan.difference.long, again: plan.difference.again,
            offset, since: plan.difference.since, chats: plan.difference.chats.steps, ...plan.difference.skills ? { skills: plan.difference.skills } : {},
            ...plan.difference.agent ? { agent: plan.difference.agent } : {} }, ...partsOf(plan) } : {} } });
        return body_;
      }));
      if (parts.length === 2 && parts[0] === "forks" && request.method === "GET") return json(await serial(async () => {
        await load();
        let chat = Number(parts[1]), fork: number | undefined;
        for (let hops = 0; hops < 20 && (fork = forkOf(chat)) !== undefined; hops++) chat = fork;
        return { conversation: chat === Number(parts[1]) ? null : chat };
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
        // With a commit that stopped (Try again or Cancel here, from any device), and one at work. Decision 0105 (step 4, 4a): not a merge by difference that
        // changed nothing (it has no card either).
        imports: Object.values(await load()).filter(found => ["committed", "undone", "committing", "undoing", "cancelling"].includes(found.state) && !found.receipt?.difference?.nothing)
          .sort((a, b) => (b.committedAt ?? b.createdAt) - (a.committedAt ?? a.createdAt)).slice(0, 50)
          .map(found => ({ import: found.id, device: found.device, state: found.state, committedAt: found.committedAt, undoUntil: found.undoUntil, undoneAt: found.undoneAt,
            receipt: found.receipt, canUndo: found.state === "committed" && (found.undoUntil ?? 0) > Date.now(),
            ...found.state === "committing" && found.journal.error ? { stopped: true } : {} })) })));
      if (parts.length === 1 && parts[0] === "imports" && request.method === "POST") return json(await serial(async () => {
        const body = await payload<{ preview?: unknown; keys?: unknown; name?: unknown; again?: unknown }>(request);
        const preview = typeof body.preview === "string" ? previews.get(body.preview) : undefined;
        if (!preview || preview.expiresAt < Date.now()) throw new HTTPError(409, "The preview is out of date. Look again.", "combine_preview");
        if (owner !== undefined && preview.caller !== owner) throw new HTTPError(403, "Another device made this preview.");
        const other = await busy();
        if (other && other.device.host !== preview.manifest.device.host) {
          throw new HTTPError(409, `${other.device.name} is combining with this computer. Try again when it's done.`, "combine_busy");
        }
        if (other) throw new HTTPError(409, "This device's earlier combine didn't finish. Continue it or cancel it first.", "combine_unfinished");
        // The computer may have changed since the preview; what's planned is worked out again now. Decision 0105 (step 4, 4a): by difference, `again` brings
        // back what an Undo took (This iPhone's Add them again; never for an away space's merge, which runs by itself: decision 0117), and with nothing new
        // (not even a key chosen to copy) there's no import to make.
        const fresh = await planOf(preview.manifest, { again: body.again === true && !preview.manifest.away });
        const offered = new Set(fresh.keyed.filter(key => !key.here).map(key => key.provider));
        const chosen = Array.isArray(body.keys) ? [...new Set(body.keys.filter((value): value is string => typeof value === "string" && offered.has(value)))] : [];
        if (fresh.difference?.nothing && !chosen.length) throw new HTTPError(409, "Nothing new since this device last combined here.", "combine_nothing");
        // The person's answer counts only when the preview asked; otherwise the agent comes as worked out (Move, or only the device's set up).
        const name = fresh.agentTakes === "ask" ? body.name === "phone" ? "phone" : "computer" : fresh.agentTakes;
        const notChosen = [...offered].filter(provider => !chosen.includes(provider)).length;
        // Decision 0105 (step 4, 4a): by difference, from a device that merged here before, the card says only what changed: not again what every merge
        // says (the keys not chosen, what never moves, the Tabs kept as they were).
        const repeat = !!fresh.difference?.since;
        const plan: Plan = { ...preview.plan, mode: fresh.mode, chats: chatsOf(fresh), memory: fresh.review.map(item => item.id),
          goals: fresh.added.goals.map(goal => goal.id), todos: fresh.added.todos.map(todo => todo.id), already: fresh.already.length, also: fresh.also, tooLong: fresh.tooLong.length,
          ...fresh.tooBig.length ? { tooBig: fresh.tooBig.length } : {}, name, keys: chosen,
          tabs: fresh.mode === "move" && !!preview.manifest.tabs, skills: skillsOf(fresh), model: !!fresh.model, agentParts: fresh.agentParts,
          // An away space never held a password or a sign-in: nothing to say about what never moves.
          notMoved: [...notChosen && !repeat ? [{ reason: "keys", count: notChosen }] : [], ...preview.manifest.away || repeat ? [] : neverMoved(preview.manifest)],
          kept: [...fresh.mode === "combine" && fresh.tabsDiffer && !repeat ? ["tabs"] : [], ...fresh.agentTakes === "ask" && name === "computer" ? ["agent"] : []],
          ...fresh.difference ? { difference: { updates: fresh.difference.updates, gone: fresh.difference.gone, long: fresh.difference.long, again: fresh.difference.again,
            offset: preview.plan.difference?.offset ?? 0, since: fresh.difference.since, chats: fresh.difference.chats.steps,
            ...fresh.difference.skills ? { skills: fresh.difference.skills } : {}, ...fresh.difference.agent ? { agent: fresh.difference.agent } : {} },
            parts: partsOf(fresh).parts } : {} };
        const id = crypto.randomUUID(), now = Date.now();
        imports[id] = { id, caller: owner ?? "", device: preview.manifest.device, state: "staging", createdAt: now, touchedAt: now, plan, journal: { skipped: [] }, ledger: [] };
        previews.delete(preview.id);
        // The manifest (the device's memory lines, goals and Todos) waits with the staged chats, and goes with them.
        await mkdir(staging(id), { recursive: true, mode: 0o700 });
        await writeFile(manifestFile(id), JSON.stringify(preview.manifest), { mode: 0o600 });
        await save();
        context.logs.info("combine", `import=${id} from=${preview.manifest.device.kind} mode=${plan.mode} chats=${plan.chats.length} review=${plan.memory.length}`
          + ` skills=${plan.skills?.length ?? 0}${plan.difference ? ` updates=${plan.difference.updates.length} gone=${plan.difference.gone.length} parts=${Object.keys(plan.parts ?? {}).length}` : ""}`);
        return { import: id, mode: plan.mode, chats: plan.chats, keys: plan.keys, skills: plan.skills ?? [], ...plan.parts ? { parts: plan.parts } : {} };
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
          // Decision 0105 (step 4, 4b): only the part the plan asked for (a whole package for a part, another place, or none, is refused).
          const header = readConversationPackage(data).header, part = found.plan.parts?.[item];
          if ((header.after ?? null) !== (part?.after ?? null) || (header.upTo ?? null) !== (part?.upTo ?? null)) {
            throw new HTTPError(400, "This isn't the part of the chat this import asked for.", "part_mismatch");
          }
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
        const body = await payload<{ chats?: unknown; keys?: unknown; skills?: unknown; lost?: unknown }>(request);
        return json(await serial(async () => {
          const found = await record(id);
          mine(found, owner);
          if (found.state !== "staging") throw new HTTPError(409, "This import isn't taking items now.", "combine_state");
          const listed = (value: unknown, known: string[]) => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && known.includes(entry)) : [];
          const skip = found.plan.skip ?? { chats: [], keys: [] };
          // Decision 0105 (step 4, 4b): a chat whose place the device lost is one it couldn't send too; only one merged by difference can be lost.
          const lost = [...new Set([...skip.lost ?? [], ...listed(body.lost, Object.keys(found.plan.parts ?? {}))])];
          found.plan.skip = { chats: [...new Set([...skip.chats, ...listed(body.chats, found.plan.chats), ...lost])], keys: [...new Set([...skip.keys, ...listed(body.keys, found.plan.keys)])],
            skills: [...new Set([...skip.skills ?? [], ...listed(body.skills, found.plan.skills ?? [])])], ...lost.length ? { lost } : {} };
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
          // The device's reminders it held before they were due, among the to-dos whose reminder it still has (the staged manifest's: not done, with a time,
          // not `moved`). Decision 0105 (step 4, 4a): by difference, the to-dos it updates can hand their reminders over too; and (4a-2) one brought before and
          // unchanged since stays with the device when this computer has it only as used, so it counts too. Each reader asks only about its own items.
          const reminding = new Set((await manifestOf(found)).items.filter((item): item is TodoItem => item.kind === "todo" && !item.completed && item.dueAt !== null
            && !item.moved).map(item => item.id.slice("todo:".length)));
          if (Array.isArray(body.upcoming)) found.plan.upcoming = body.upcoming.filter((value): value is string => typeof value === "string" && reminding.has(value));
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

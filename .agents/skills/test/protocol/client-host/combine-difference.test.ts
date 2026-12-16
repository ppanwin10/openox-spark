import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { readConversationPackage } from "../../../../../apps/linux/src/conversation-package";
import { memoryID, skillFingerprint } from "../../../../../apps/linux/src/vm/combine-format";
import { encodeSkillPackage, zipDecode, zipEncode } from "../../../../../apps/linux/src/vm/skills-package";
import { bundledSkills } from "../../../../../packages/agent/src/core/bundled-skills";
import { gates, combinePaths, send, read, until, startPhone, openComputer, closeComputer, setMemory, memoryText, cleanUp, deviceName, at, zone, handed,
  differenceGates, own, ownDevice, ownManifest, mergeBack, nothingNew, phoneMerge, partOf, say, chats, answer, combine, makeSkill, skillsOf, agentOf, rename, setSoul,
  type Phone, type Running, type Side } from "./fixtures/combine-sides";

// Decision 0105, step 4, slice 4a-1 (OA-H1…OA-H9; decision 0117): with OPENOX_COMBINE_DIFFERENCE (and OPENOX_COMBINE) a computer takes a device's own agent
// back by difference. Each merge leaves a mark of each memory line, goal and to-do it brought or found here (what the device had, and what this computer had,
// then), kept for good; the next takes only what changed since: a line once (accepted, declined or waiting), a goal's or to-do's changed fields one by one
// through the stores' own rule (the latest change wins, by this computer's clock), a to-do's reminder handed over with its time. What was deleted here stays
// deleted, and is said once. A commit cut off picks up where it stopped and changes nothing twice; Cancel puts back what it set, and its marks don't count.
// Undo puts back the fields a merge set unless they changed since, and what it took back stays out unless it changed on the device or the device asks for it
// again. The manifests are made here by hand, as 4a-2's iPhone app will send them; This iPhone's core takes none.
// Slice 4a-2 (OA-H1's phone half, OA-H19 to OA-H21): This iPhone's core with the gate (the app's OX_COMBINE_DIFFERENCE) dates its goals' and to-dos' fields
// as they change, and gives its package by difference when the app asks (only of a computer that takes one); the app's part is `phoneMerge`.
// Slice 4b-1 (OA-H10 to OA-H16, OA-H24 to OA-H28): chats. The core says where each chat is (`chats=1`) and gives a chat's turns after a place; the computer
// appends them to the chat here, or a branch of it when it went on here too, brings back one deleted here, merges a chat's title, pin, archive and recall,
// matches a chat brought before 4b once, and takes appended messages back by a fork. The device's chats are the core's own, merged by `phoneMerge`.
// Slice 4c (OA-H17, OA-H29): the person's own skills and the agent, by difference when the manifest's `merges` names them. A skill changed only on the
// device updates the one here (its files from before kept for Undo, a run using it waited for); changed here too, it comes as a copy. The agent's question
// asks only about a part the device changed since, and the commit writes only the parts taken.
afterAll(cleanUp);

type Goal = { id: string; title: string; outcome: string; notes: string; completed: boolean; revision: number; updatedAt: string };
type Todo = { id: string; title: string; notes?: string; dueAt: string | null; completed: boolean; reminder: string | null; reminderQueuedAt: string | null; revision: number;
  updatedAt: string };
type Ledger = { kind: string; source?: string; [field: string]: unknown };
type Stored = { version: number; imports: Record<string, { state: string; undoUntil?: number; plan: Record<string, any>; ledger: Ledger[]; journal: Record<string, any> }> };

/** The gate, read at each call: on or off for every computer in this process. */
const gate = (on: boolean) => { if (on) process.env.OPENOX_COMBINE_DIFFERENCE = "1"; else delete process.env.OPENOX_COMBINE_DIFFERENCE; };
const goalsOf = async (side: Side) => (await read<{ goals: Goal[] }>(side, "/api/goals")).goals;
const todosOf = async (side: Side) => (await read<{ todos: Todo[] }>(side, "/api/todos")).todos;
const goalNamed = async (side: Side, title: string) => (await goalsOf(side)).find(goal => goal.title === title)!;
const todoNamed = async (side: Side, title: string) => (await todosOf(side)).find(todo => todo.title === title)!;
const lines = async (side: Side) => (await read<{ candidates: { id: string; revision: number; status: string; reason: string; data: { type: string; text?: string } }[] }>(side,
  "/api/review")).candidates.filter(candidate => candidate.data.type === "memory");
/** The imports as stored (vm/state/combine-imports.json). */
const stored = async (side: Running) => JSON.parse(await readFile((await combinePaths(side.data)).imports, "utf8")) as Stored;
const marksOf = (ledger: Ledger[]) => ledger.filter(entry => entry.kind === "mark");
/** The summary cards in a computer's Main chat for one import. */
const cardsOf = async (side: Side, id: string) => {
  const main = await read<{ id: number }>(side, "/api/conversations/main");
  const view = await read<{ blocks: { kind: { items?: { combineCard?: any }[] } }[] }>(side, `/api/conversations/${main.id}`);
  return view.blocks.flatMap(block => block.kind.items ?? []).filter(item => item.combineCard?.import === id).map(item => item.combineCard);
};
const combineState = (side: Side) => read<any>(side, `/api/combine?device=${encodeURIComponent(ownDevice.host)}`);
/** A computer with the gate on (or `env`), with something of its own, so a device combines with it rather than moving in. */
async function computerWith(env: Record<string, string> = differenceGates) {
  const computer = await openComputer(undefined, env);
  await setMemory(computer, "# Memory\n\n- Works at Acme\n");
  return computer;
}
/** The computer stopped and started again, its imports as stored changed meanwhile if `change` says so. */
async function restart(computer: Running, change?: (file: Stored) => void, env: Record<string, string> = differenceGates) {
  await closeComputer(computer);
  if (change) {
    const path = (await combinePaths(computer.data)).imports, file = JSON.parse(await readFile(path, "utf8")) as Stored;
    change(file);
    await writeFile(path, JSON.stringify(file));
  }
  return await openComputer(computer.data, env);
}
/** Decision 0105 (step 4, 4a-2): This iPhone's own goals and to-dos, made and changed as its pages do. */
const goalOn = async (phone: Side, value: { title: string; outcome: string }) =>
  (await read<{ goal: Goal }>(phone, "/api/goals", "POST", value, 201, { "idempotency-key": crypto.randomUUID() })).goal;
const todoOn = async (phone: Side, value: { title: string; dueAt?: string }) => (await read<{ todo: Todo }>(phone, "/api/todos", "POST",
  { ...value, ...value.dueAt ? { timeZone: zone } : {} }, 201, { "idempotency-key": crypto.randomUUID() })).todo;
const changeGoal = async (phone: Side, id: string, patch: Record<string, unknown>) =>
  read<Goal>(phone, `/api/goals/${id}`, "PATCH", { expectedRevision: (await read<Goal>(phone, `/api/goals/${id}`)).revision, ...patch });
const changeTodo = async (phone: Side, id: string, patch: Record<string, unknown>) =>
  read<Todo>(phone, `/api/todos/${id}`, "PATCH", { expectedRevision: (await read<Todo>(phone, `/api/todos/${id}`)).revision, ...patch });
/** This iPhone's package; by difference when asked, as the app asks a computer that takes one. */
const packageOf = (phone: Side, difference: boolean) =>
  read<any>(phone, `/api/combine/package?name=${encodeURIComponent(deviceName)}&kind=iPhone${difference ? "&difference=1" : ""}`);
const itemOf = (manifest: any, id: string) => (manifest.items as any[]).find(item => item.id === id);
const ms = (iso: string) => Date.parse(iso);
const stop = async (phone: Phone) => { phone.child.kill(); await phone.child.exited; };
/** Whether the phone's app is handed the to-do's reminder to send (not held, nor a computer's). */
const sendsHere = async (phone: Phone, id: string) => (await handed(phone)).some(item => item.id === id);
type Store = { applyUpdate(...args: unknown[]): Promise<unknown> };
/** The goals' or the to-dos' store, its applyUpdate replaced while `work` runs (as a Host that stops, or a full disk, would answer). */
async function replaced<T>(side: Running, kind: "goals" | "todos", replacement: (real: Store["applyUpdate"], self: unknown, args: unknown[]) => Promise<unknown>,
  work: () => Promise<T>) {
  const store = side.host.profile[kind] as unknown as Store, real = store.applyUpdate, ownMethod = Object.hasOwn(store, "applyUpdate");
  store.applyUpdate = async function (this: unknown, ...args: unknown[]) { return await replacement(real, this, args); };
  try { return await work(); } finally { if (ownMethod) store.applyUpdate = real; else delete (store as { applyUpdate?: unknown }).applyUpdate; }
}

test("Merge by difference OA-H1 (decision 0105, step 4, 4a) without OPENOX_COMBINE_DIFFERENCE nothing changes: GET /api/combine has no difference, a manifest by difference (or with what only it carries) is refused, and a merge is today's; with it, a manifest from before still merges as today, a device's first merge by difference marks what it finds and says nothing, and This iPhone's core takes none; 4a-2: the core's own package is by difference only with its gate and when asked", async () => {
  const items = [own.memory("Likes tea"), own.goal("g1", { title: "Learn to sail", outcome: "Sail solo" }), own.todo("t1", { title: "Buy milk" })];
  gate(false);
  const off = await computerWith(gates);
  try {
    const plain = await combineState(off);
    expect(plain.available).toBe(true);
    expect(plain).not.toHaveProperty("difference");
    expect(plain).not.toHaveProperty("last");
    for (const manifest of [ownManifest(items), ownManifest([own.goal("g2", { title: "Run a 10k", outcome: "Under an hour", completed: true })], { difference: false }),
      ownManifest([own.todo("t2", { title: "Call mum", moved: true })], { difference: false }),
      ownManifest([own.goal("g3", { title: "Swim", outcome: "1 km" }, { title: Date.now() })], { difference: false })]) {
      const refused = await send(off, "/api/combine/preview", "POST", { manifest });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("Unknown field");
    }
    // Today's merge, twice: no marks; the second finds it all here by content and its card says so.
    const first = await mergeBack(off, ownManifest(items, { difference: false }));
    expect(first.preview).not.toHaveProperty("difference");
    expect(first.receipt).not.toHaveProperty("difference");
    const again = await mergeBack(off, ownManifest(items, { difference: false }));
    expect(again.receipt.added).toMatchObject({ goals: 0, todos: 0 });
    expect((await cardsOf(off, again.started.import))[0]).toMatchObject({ already: 3 });
    expect((await cardsOf(off, again.started.import))[0]).not.toHaveProperty("difference");
    for (const record of Object.values((await stored(off)).imports)) {
      expect(record.ledger.map(entry => entry.kind)).not.toContain("mark");
      expect(record.plan).not.toHaveProperty("difference");
    }
  } finally { await closeComputer(off); }

  gate(true);
  const on = await computerWith();
  try {
    expect(await combineState(on)).toMatchObject({ difference: ["memory", "goals", "todos", "chats", "skills", "identity"], last: null });
    expect(await read<any>(on, "/api/combine")).not.toHaveProperty("last");
    // A manifest from before merges as today, and leaves no marks.
    const today = await mergeBack(on, ownManifest(items, { difference: false }));
    expect(today.preview).not.toHaveProperty("difference");
    expect(today.receipt).not.toHaveProperty("difference");
    expect(marksOf((await stored(on)).imports[today.started.import]!.ledger)).toEqual([]);
    expect((await combineState(on)).last).toEqual({ import: today.started.import, at: today.receipt.committedAt });
    // The device's first merge by difference: everything is here already (found by content, as before), so it says nothing, but it's made, to mark them.
    const first = await mergeBack(on, ownManifest(items));
    expect(first.preview.difference).toMatchObject({ since: today.receipt.committedAt, nothing: false, quiet: true, update: { goals: 0, todos: 0 } });
    expect(first.receipt.difference).toEqual({ updated: { goals: 0, todos: 0 }, since: today.receipt.committedAt, nothing: true });
    expect(await cardsOf(on, first.started.import)).toEqual([]);
    expect((await read<{ imports: { import: string }[] }>(on, "/api/combine/imports")).imports.map(item => item.import)).toEqual([today.started.import]);
    expect(marksOf((await stored(on)).imports[first.started.import]!.ledger).map(entry => entry.source)).toEqual([items[0]!.id, "goal:g1", "todo:t1"]);
    // From then on, the same is nothing new: no import.
    expect((await nothingNew(on, ownManifest(items))).difference).toMatchObject({ since: first.receipt.committedAt, quiet: true });
    expect((await goalsOf(on)).length + (await todosOf(on)).length).toBe(2);
  } finally { await closeComputer(on); }

  // This iPhone's core takes nothing by difference, the gate on or not. 4a-2: its own package is by difference only with the gate, and only when asked
  // (`?difference=1`, which the app asks only of a computer that takes one); otherwise it's today's: no done goal, no to-do whose reminder a computer
  // took, no times.
  const today = [false, [["Buy milk", false, false, false], ["Learn to sail", false, false, false]]];
  const shape = (manifest: any) => [manifest.difference ?? false, (manifest.items as any[]).filter(item => item.kind === "goal" || item.kind === "todo")
    .map(item => [item.title, item.completed === true, item.moved === true, "times" in item]).sort()];
  for (const on of [true, false]) {
    gate(on);
    const core = await startPhone(`own-core-${on ? "on" : "off"}`);
    try {
      expect(await read<any>(core, "/api/combine")).not.toHaveProperty("difference");
      const refused = await send(core, "/api/combine/preview", "POST", { manifest: ownManifest(items) });
      expect(refused.status).toBe(400);
      await goalOn(core, { title: "Learn to sail", outcome: "Sail solo" });
      await changeGoal(core, (await goalOn(core, { title: "Run a 10k", outcome: "Under an hour" })).id, { completed: true });
      await todoOn(core, { title: "Buy milk" });
      await read(core, "/api/combine/package/reminders", "POST", { action: "moved", ids: [(await todoOn(core, { title: "Pay the rent", dueAt: at(24) })).id] });
      expect(shape(await packageOf(core, false))).toEqual(today);
      expect(shape(await packageOf(core, true))).toEqual(on ? [true, [["Buy milk", false, false, true], ["Learn to sail", false, false, true],
        ["Pay the rent", false, true, true], ["Run a 10k", true, false, true]]] : today);
    } finally { await stop(core); }
  }
}, 180_000);

test("Merge by difference OA-H2 (decision 0105, step 4, 4a) each item's mark is kept for good: through the gate turned off and on, past Undo's 7 days and restarts, with only Undo's own data trimmed; Export holds the marks and Reset clears them", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const due = at(24), items = [own.memory("Likes tea"), own.goal("g1", { title: "Learn to sail", outcome: "Sail solo" }), own.todo("t1", { title: "Pay the rent", dueAt: due })];
    const run = await mergeBack(computer, ownManifest(items));
    const goal = await goalNamed(computer, "Learn to sail"), todo = await todoNamed(computer, "Pay the rent");
    const sail = { title: "Learn to sail", outcome: "Sail solo", notes: "", completed: false }, rent = { title: "Pay the rent", notes: "", completed: false, due: [due, "America/Los_Angeles"] };
    const marks = [{ kind: "mark", source: items[0]!.id, of: "memory" },
      { kind: "mark", source: "goal:g1", of: "goal", id: goal.id, revision: goal.revision, device: sail, now: sail },
      { kind: "mark", source: "todo:t1", of: "todo", id: todo.id, revision: todo.revision, device: rent, now: rent }];
    let record = (await stored(computer)).imports[run.started.import]!;
    expect(marksOf(record.ledger)).toEqual(marks);
    // Each kind it had before keeps its shape (a build without this reads it as before); what's new is a kind of its own, which that build skips.
    expect(record.ledger.find(entry => entry.kind === "goal")).toEqual({ kind: "goal", source: "goal:g1", goal: goal.id, revision: goal.revision, state: expect.any(String),
      notes: { lines: 0, hash: expect.any(String) } });
    expect([...new Set(record.ledger.map(entry => entry.kind))].sort()).toEqual(["card", "goal", "mark", "memory", "todo"]);

    // The gate off, within the 7 days: the import is listed and can be undone as before, and its marks stay.
    gate(false);
    computer = await restart(computer, undefined, gates);
    expect((await read<{ imports: { import: string; state: string; canUndo: boolean }[] }>(computer, "/api/combine/imports")).imports)
      .toEqual([expect.objectContaining({ import: run.started.import, state: "committed", canUndo: true })]);
    expect((await read<any>(computer, `/api/combine/imports/${run.started.import}/undo`, "POST", {})).removes.map((item: { kind: string }) => item.kind))
      .toEqual(["suggestion", "goal", "reminder"]);
    expect(marksOf((await stored(computer)).imports[run.started.import]!.ledger)).toEqual(marks);

    // Past its 7 days: only its marks are left of what it brought (the card's and Undo's records go), and what only Undo used.
    gate(true);
    computer = await restart(computer, file => { file.imports[run.started.import]!.undoUntil = Date.now() - 1_000; });
    record = (await stored(computer)).imports[run.started.import]!;
    expect(record.ledger).toEqual(marks);
    expect(record.plan).not.toHaveProperty("also");
    expect(record.plan.difference).toMatchObject({ updates: [], gone: [], long: [], again: [] });
    // Turned off and on again past them: still there.
    gate(false);
    computer = await restart(computer, undefined, gates);
    gate(true);
    computer = await restart(computer);
    expect((await stored(computer)).imports[run.started.import]!.ledger).toEqual(marks);
    // Still known: the same is nothing new, and a goal renamed on the device is updated, not added again.
    await nothingNew(computer, ownManifest(items));
    const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest: ownManifest([items[0], own.goal("g1", { title: "Learn to sail a dinghy", outcome: "Sail solo" }), items[2]]) });
    expect([preview.add.goals, preview.difference.update.goals]).toEqual([0, 1]);

    // Export holds them; Reset clears them with the rest.
    const exported = new Uint8Array(await (await send(computer, "/api/data-controls/exports", "POST", {})).arrayBuffer());
    const file = zipDecode(exported, 128 * 1_048_576, 32 * 1_048_576, 256).find(entry => entry.path.endsWith("vm/state/combine-imports.json"))!;
    expect((JSON.parse(new TextDecoder().decode(file.data)) as Stored).imports[run.started.import]!.ledger).toEqual(marks);
    const prepared = await read<any>(computer, "/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() }, 201);
    expect((await read<any>(computer, `/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId,
      inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" })).phase).toBe("completed");
    expect((await read<{ imports: unknown[] }>(computer, "/api/combine/imports")).imports).toEqual([]);
    expect((await combineState(computer)).last).toBeNull();
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H3 (decision 0105, step 4, 4a) memory lines come once each, by the device's line: one declined never again, one accepted stays, one left waiting stays waiting when the device drops it; a rewritten line is a new one; a commit asked again and a new import with the same manifest suggest nothing twice", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const [a, b, c, b2, d] = ["Likes tea", "Walks to work", "Plays chess on Sundays", "Cycles to work", "Is learning Italian"].map(own.memory);
    const first = await mergeBack(computer, ownManifest([a, b, c]));
    expect(first.receipt.review).toBe(3);
    const named = async (text: string) => (await lines(computer)).filter(line => line.data.text === text);
    const declined = (await named("Likes tea"))[0]!;
    await read(computer, `/api/review/${declined.id}/reject`, "POST", { expectedRevision: declined.revision });
    await read(computer, "/api/review/accept-all", "POST", { ids: [(await named("Walks to work"))[0]!.id] });
    // On the device since: D added, B rewritten as B2, C removed (A still there).
    const manifest = ownManifest([a, b2, d]);
    const second = await mergeBack(computer, manifest);
    expect(second.preview.review.items.map((item: { text: string }) => item.text).sort()).toEqual(["Cycles to work", "Is learning Italian"]);
    expect(second.receipt.review).toBe(2);
    // The commit asked again (its answer lost), then a new import with the same manifest: nothing more.
    expect(await read<any>(computer, `/api/combine/imports/${second.started.import}/commit`, "POST", {})).toEqual(second.receipt);
    await nothingNew(computer, manifest);
    for (const text of ["Likes tea", "Walks to work", "Plays chess on Sundays", "Cycles to work", "Is learning Italian"]) {
      const found = await named(text);
      expect([text, found.length, found[0]!.reason]).toEqual([text, 1, `From ${deviceName}`]);
    }
    expect((await named("Likes tea"))[0]!.status).toBe("rejected");
    expect((await named("Plays chess on Sundays"))[0]!.status).toBe("pending");
    expect((await memoryText(computer)).split("Walks to work").length - 1).toBe(1);
    // The device brings back C, and has B again: neither comes again.
    await nothingNew(computer, ownManifest([a, b, c, b2, d]));
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H4 (decision 0105, step 4, 4a) a goal renamed and finished on the device, a to-do renamed there and ticked here, and a to-do whose reminder the computer has given a new time: each field taken on the item as it is, nothing added twice; one unchanged there was here already, which the card doesn't count", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const run10k = { title: "Run a 10k", outcome: "Finish under an hour" }, rentDue = at(24);
    const plants = own.todo("t3", { title: "Water the plants" });
    const first = await mergeBack(computer, ownManifest([own.goal("g1", run10k), own.todo("t1", { title: "Buy milk" }), own.todo("t2", { title: "Pay the rent", dueAt: rentDue }),
      plants]));
    expect(first.receipt.reminders).toEqual({ taken: ["t2"], left: [] });
    const goalBefore = await goalNamed(computer, "Run a 10k"), milk = await todoNamed(computer, "Buy milk");
    await read(computer, `/api/todos/${milk.id}`, "PATCH", { expectedRevision: milk.revision, completed: true });
    // On the device: the goal renamed and done; the first to-do renamed; the second (its reminder this computer's since the first merge) a day later; the
    // third as it was.
    const later = at(48);
    const run = await mergeBack(computer, ownManifest([own.goal("g1", { title: "Run a half marathon", outcome: run10k.outcome, completed: true }),
      own.todo("t1", { title: "Buy oat milk" }), own.todo("t2", { title: "Pay the rent", dueAt: later, moved: true }), plants]));
    expect(run.preview.add).toMatchObject({ goals: 0, todos: 0 });
    expect(run.preview.difference.update).toEqual({ goals: 1, todos: 2, items: [{ kind: "goal", id: "goal:g1", title: "Run a half marathon" },
      { kind: "todo", id: "todo:t1", title: "Buy oat milk" }, { kind: "todo", id: "todo:t2", title: "Pay the rent" }] });
    expect(run.receipt.difference).toMatchObject({ updated: { goals: 1, todos: 2 }, since: first.receipt.committedAt });
    // The moved to-do's reminder was the computer's already: neither taken nor left.
    expect(run.receipt.reminders).toEqual({ taken: [], left: [] });
    const goals = await goalsOf(computer), todos = await todosOf(computer);
    expect(goals.map(goal => [goal.id, goal.title, goal.completed])).toEqual([[goalBefore.id, "Run a half marathon", true]]);
    // Each field the device alone changed is applied on the goal as it was: one change each.
    expect(goals[0]!.revision).toBe(goalBefore.revision + 2);
    expect(todos.map(todo => [todo.title, todo.completed, todo.dueAt]).sort()).toEqual([["Buy oat milk", true, null], ["Pay the rent", false, later],
      ["Water the plants", false, null]]);
    expect((await todoNamed(computer, "Pay the rent")).reminder).toBe("pending");
    // The unchanged to-do was here already; the card, which says what changed since, doesn't count it.
    expect(run.receipt.already).toBe(1);
    expect(await cardsOf(computer, run.started.import)).toEqual([expect.objectContaining({ already: 0, difference: { updated: { goals: 1, todos: 2 }, since: first.receipt.committedAt } })]);
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H5 (decision 0105, step 4, 4a) a field changed on both sides since the mark goes to the later change, by this computer's clock: a device 10 minutes fast is corrected by its manifest's time; the change that lost doesn't come again; notes changed on both keep this computer's with the device's new lines after them, and past their limit are listed", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    await mergeBack(computer, ownManifest([own.goal("g1", { title: "Learn piano", outcome: "Play one song" }), own.goal("g2", { title: "Read more", outcome: "A book a month" })]));
    const piano = await goalNamed(computer, "Learn piano"), reading = await goalNamed(computer, "Read more");
    const renamed = [await read<Goal>(computer, `/api/goals/${piano.id}`, "PATCH", { expectedRevision: piano.revision, title: "Learn the piano" }),
      await read<Goal>(computer, `/api/goals/${reading.id}`, "PATCH", { expectedRevision: reading.revision, title: "Read every day" })];
    const changedHere = Math.max(...renamed.map(goal => Date.parse(goal.updatedAt)));
    await Bun.sleep(1_100);
    // The device's clock is 10 minutes fast: its times and its manifest's read 10 minutes ahead. Its piano rename was a minute before this computer's (read
    // as it is, it would look later); its reading rename just now.
    const fast = 10 * 60_000;
    const manifest = ownManifest([own.goal("g1", { title: "Piano lessons", outcome: "Play one song" }, { title: changedHere - 60_000 + fast }),
      own.goal("g2", { title: "Read before bed", outcome: "A book a month" }, { title: Date.now() - 200 + fast })], { skew: fast });
    const run = await mergeBack(computer, manifest);
    expect(run.preview.difference.update.goals).toBe(2);
    expect(run.receipt.difference.updated).toEqual({ goals: 1, todos: 0 });
    expect([(await goalsOf(computer)).find(goal => goal.id === piano.id)!.title, (await goalsOf(computer)).find(goal => goal.id === reading.id)!.title])
      .toEqual(["Learn the piano", "Read before bed"]);
    // Undo's record has only what it set, and what that was before.
    expect((await stored(computer)).imports[run.started.import]!.ledger.filter(entry => entry.kind === "goal.update"))
      .toEqual([{ kind: "goal.update", source: "goal:g2", goal: reading.id, fields: { title: "Read before bed" }, before: { title: "Read every day" } }]);
    await nothingNew(computer, manifest);

    // Notes changed on both sides (the plan's question 5): this computer's stay, with the device's new lines after them; past the store's limit (a goal's
    // 8,000 characters) they're left out and listed.
    const shopping = { title: "Shopping list", notes: "Milk\nBread" }, book = { title: "Write a book", outcome: "One draft", notes: "Outline" };
    await mergeBack(computer, ownManifest([own.todo("t1", shopping), own.goal("g3", book)]));
    const list = await todoNamed(computer, "Shopping list"), draft = await goalNamed(computer, "Write a book"), long = `Outline\n${"x".repeat(7_990)}`;
    await read(computer, `/api/todos/${list.id}`, "PATCH", { expectedRevision: list.revision, notes: "Milk\nBread\nEggs" });
    await read(computer, `/api/goals/${draft.id}`, "PATCH", { expectedRevision: draft.revision, notes: long });
    const notes = await mergeBack(computer, ownManifest([own.todo("t1", { ...shopping, notes: "Milk\nBread\nButter" }), own.goal("g3", { ...book, notes: "Outline\nChapter one" })]));
    expect((await todoNamed(computer, "Shopping list")).notes).toBe("Milk\nBread\nEggs\nButter");
    expect((await goalNamed(computer, "Write a book")).notes).toBe(long);
    expect(notes.receipt.difference.updated).toEqual({ goals: 0, todos: 1 });
    expect((await cardsOf(computer, notes.started.import))[0].notMoved).toEqual([{ reason: "notesLong", count: 1 }]);
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H5 / PUX-15: without offline edits an unrelated Host update cannot outdate a newer device rename", async () => {
  const prior = process.env.OPENOX_OFFLINE_EDITS;
  const computer = await computerWith({ ...differenceGates, OPENOX_OFFLINE_EDITS: "0" });
  try {
    expect((await send(computer, "/api/changes/apply", "POST", { id: crypto.randomUUID(), kind: "todo.create", at: Date.now(), fields: { title: "Away" } })).status).toBe(404);
    const outcome = "Plan a visit", items = [own.goal("g", { title: "Trip", outcome }), own.todo("t", { title: "Tickets" })];
    await mergeBack(computer, ownManifest(items));
    const goal = await goalNamed(computer, "Trip"), todo = await todoNamed(computer, "Tickets");
    await changeGoal(computer, goal.id, { title: "Paris" });
    await changeTodo(computer, todo.id, { title: "Train" });
    const skew = 600_000, times = { title: Date.now() + 1 + skew };
    await Bun.sleep(500);
    await changeGoal(computer, goal.id, { notes: "In May" });
    await changeTodo(computer, todo.id, { notes: "For two" });
    const manifest = ownManifest([own.goal("g", { title: "Rome", outcome }, times), own.todo("t", { title: "Flight" }, times)], { skew });
    const run = await mergeBack(computer, manifest);
    expect([await goalsOf(computer), await todosOf(computer)]).toMatchObject([[
      { id: goal.id, title: "Rome", notes: "In May" }], [{ id: todo.id, title: "Flight", notes: "For two" }]]);
    await nothingNew(computer, manifest);
    await read(computer, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
    expect([await goalsOf(computer), await todosOf(computer)]).toMatchObject([[
      { id: goal.id, title: "Paris", notes: "In May" }], [{ id: todo.id, title: "Train", notes: "For two" }]]);
  } finally {
    if (prior === undefined) delete process.env.OPENOX_OFFLINE_EDITS; else process.env.OPENOX_OFFLINE_EDITS = prior;
    await closeComputer(computer);
  }
}, 60_000);

test("Merge by difference PUX-15: an older manifest without a field clock preserves both competing names once and merges the independent fields", async () => {
  const prior = process.env.OPENOX_DEVICE_CONTINUITY;
  const computer = await computerWith({ ...differenceGates, OPENOX_DEVICE_CONTINUITY: "1" });
  try {
    await mergeBack(computer, ownManifest([own.todo("t", { title: "Tickets" }), own.goal("g", { title: "Trip", outcome: "Booked" })]));
    const todo = await todoNamed(computer, "Tickets");
    const goal = await goalNamed(computer, "Trip");
    await changeTodo(computer, todo.id, { title: "Train" });
    await changeGoal(computer, goal.id, { title: "Current trip" });
    const manifest = ownManifest([own.todo("t", { title: "Flight", completed: true }),
      own.goal("g", { title: "Future trip", outcome: "Booked" }, { title: Date.now() + 300_000 })]);
    await mergeBack(computer, manifest);
    await nothingNew(computer, manifest);
    expect(await todosOf(computer)).toMatchObject([{ title: "Train", completed: true }]);
    const updates = (await computer.host.profile.inbox.list()).notifications.filter(notice => notice.targetUrl === `/#/todos/${todo.id}`);
    expect(updates).toHaveLength(1);
    expect(updates[0]!.body.en).toContain("Flight");
    expect(updates[0]!.body.en).toContain("Train");
    expect(await goalsOf(computer)).toMatchObject([{ title: "Current trip" }]);
    expect((await computer.host.profile.inbox.list()).notifications.some(notice => notice.body.en.includes("Future trip"))).toBe(true);
  } finally {
    if (prior === undefined) delete process.env.OPENOX_DEVICE_CONTINUITY; else process.env.OPENOX_DEVICE_CONTINUITY = prior;
    await closeComputer(computer);
  }
}, 60_000);

test("Merge by difference OA-H6 (decision 0105, step 4, 4a) a goal and a to-do deleted here and changed on the device since are neither brought back nor made again; the card says so once; one deleted here and unchanged there isn't mentioned", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const sail = { title: "Learn to sail", outcome: "Sail solo" }, mum = own.todo("t2", { title: "Call mum" });
    await mergeBack(computer, ownManifest([own.goal("g1", sail), own.todo("t1", { title: "Buy milk" }), mum]));
    for (const goal of await goalsOf(computer)) await read(computer, `/api/goals/${goal.id}`, "DELETE", { expectedRevision: goal.revision });
    for (const todo of await todosOf(computer)) await read(computer, `/api/todos/${todo.id}`, "DELETE", { expectedRevision: todo.revision });
    const changed = ownManifest([own.goal("g1", { ...sail, outcome: "Sail across the bay" }), own.todo("t1", { title: "Buy oat milk" }), mum]);
    const run = await mergeBack(computer, changed);
    expect(run.preview.add).toMatchObject({ goals: 0, todos: 0 });
    expect(run.preview.difference.gone).toEqual({ count: 2, items: [{ kind: "goal", id: "goal:g1", title: "Learn to sail" }, { kind: "todo", id: "todo:t1", title: "Buy oat milk" }] });
    expect([await goalsOf(computer), await todosOf(computer)]).toEqual([[], []]);
    // The card says only that: not again what every combine says (what never moves), as the device merged here before.
    expect((await cardsOf(computer, run.started.import))[0].notMoved).toEqual([{ reason: "goneHere", count: 2 }]);
    // Said once; changed on the device again, said again (and still not brought back).
    await nothingNew(computer, changed);
    const again = await mergeBack(computer, ownManifest([own.goal("g1", { ...sail, outcome: "Sail to the island" }), own.todo("t1", { title: "Buy oat milk" }), mum]));
    expect(again.preview.difference.gone.count).toBe(1);
    expect((await cardsOf(computer, again.started.import))[0].notMoved).toEqual([{ reason: "goneHere", count: 1 }]);
    expect([await goalsOf(computer), await todosOf(computer)]).toEqual([[], []]);
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H7 (decision 0105, step 4, 4a) a to-do brought before that gained a time on the device hands its reminder over with it; one that went off there already is kept as sent here; a new one's reminder comes as Combine's does; once moved, a new time comes with nothing to hand over", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank" }), own.todo("t3", { title: "Water the plants" })]));
    const soon = at(2), gone = at(-1), next = at(3);
    const run = await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank", dueAt: soon }), own.todo("t3", { title: "Water the plants", dueAt: gone }),
      own.todo("t2", { title: "Book the dentist", dueAt: next })]));
    expect(run.preview.run.reminders).toBe(2);
    expect(run.receipt.added).toMatchObject({ todos: 1, reminders: 1 });
    expect(run.receipt.difference.updated.todos).toBe(2);
    // The device stops each for good: this computer has them now.
    expect([...run.receipt.reminders.taken].sort()).toEqual(["t1", "t2", "t3"]);
    expect(run.receipt.reminders.left).toEqual([]);
    const reminder = async (title: string) => { const todo = await todoNamed(computer, title); return [todo.dueAt, todo.reminder, todo.reminderQueuedAt !== null]; };
    expect(await reminder("Call the bank")).toEqual([soon, "pending", false]);
    expect(await reminder("Book the dentist")).toEqual([next, "pending", false]);
    expect(await reminder("Water the plants")).toEqual([gone, "queued", true]);
    expect((await stored(computer)).imports[run.started.import]!.ledger.filter(entry => entry.kind === "todo.update").map(entry => [entry.source, entry.reminder]))
      .toEqual([["todo:t1", true], ["todo:t3", true]]);
    // The one that went off on the device isn't sent here too. A reminder of the computer's own, due in a moment, shows the timer has run since (WR-44b's).
    await send(computer, "/api/todos", "POST", { title: "Stretch", dueAt: new Date(Date.now() + 1_500).toISOString(), timeZone: zone }, { "idempotency-key": "stretch" });
    await until(() => todoNamed(computer, "Stretch"), todo => todo.reminder === "queued");
    const notices = (await read<{ notifications: { tag: string }[] }>(computer, "/api/notifications")).notifications.map(notice => notice.tag);
    expect([notices.includes(`todo-${(await todoNamed(computer, "Stretch")).id}`), notices.includes(`todo-${(await todoNamed(computer, "Water the plants")).id}`)])
      .toEqual([true, false]);
    // The device's reminders are this computer's now (moved there): a new time comes, and there's nothing to take or leave.
    const later = at(4);
    const after = await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank", dueAt: later, moved: true }),
      own.todo("t3", { title: "Water the plants", dueAt: gone, moved: true }), own.todo("t2", { title: "Book the dentist", dueAt: next, moved: true })]));
    expect(after.receipt.reminders).toEqual({ taken: [], left: [] });
    expect(await reminder("Call the bank")).toEqual([later, "pending", false]);
    expect((await stored(computer)).imports[after.started.import]!.ledger.find(entry => entry.kind === "todo.update")).not.toHaveProperty("reminder");
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H8 (decision 0105, step 4, 4a) a commit cut off just after a field changed picks up at start and changes nothing twice; asked again, the same receipt; a new import plans nothing already brought; a commit that stopped partway, cancelled, puts back what it set and its marks don't count", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const spanish = { title: "Learn Spanish", outcome: "Order dinner in Spanish" }, swim = { title: "Swim", outcome: "1 km without stopping" };
    await mergeBack(computer, ownManifest([own.goal("g1", spanish), own.goal("g2", swim)]));
    const before = await goalNamed(computer, "Learn Spanish");
    // The device renamed and finished the first goal. The Host stops just after the store took the rename, before the merge wrote what it did.
    const manifest = ownManifest([own.goal("g1", { title: "Learn Italian", outcome: spanish.outcome, completed: true }), own.goal("g2", swim)]);
    const halted = await mergeBack(computer, manifest, { stopBeforeCommit: true });
    await replaced(computer, "goals", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${halted.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    expect([(await goalNamed(computer, "Learn Italian")).completed, (await read<any>(computer, `/api/combine/imports/${halted.started.import}`)).state]).toEqual([false, "committing"]);
    computer = await restart(computer);
    const state = await until(() => read<any>(computer, `/api/combine/imports/${halted.started.import}`), value => value.state === "committed");
    const after = await goalNamed(computer, "Learn Italian");
    expect([after.id, after.completed, after.revision]).toEqual([before.id, true, before.revision + 2]);
    expect((await goalsOf(computer)).length).toBe(2);
    expect(state.receipt.difference.updated).toEqual({ goals: 1, todos: 0 });
    expect(await read<any>(computer, `/api/combine/imports/${halted.started.import}/commit`, "POST", {})).toEqual(state.receipt);
    await nothingNew(computer, manifest);

    // The device changes the other goal; storing its second field fails (a full disk). Cancel takes back the field it set, and the next merge brings both.
    const swimming = ownManifest([own.goal("g1", { title: "Learn Italian", outcome: spanish.outcome, completed: true }),
      own.goal("g2", { ...swim, title: "Swim more", notes: "Tuesdays and Fridays" })]);
    const stopped = await mergeBack(computer, swimming, { stopBeforeCommit: true });
    let calls = 0;
    await replaced(computer, "goals", async (real, self, args) => { if (++calls === 2) throw new Error("No space left on the disk"); return await real.apply(self, args); },
      async () => expect((await send(computer, `/api/combine/imports/${stopped.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    const swimHere = async () => (await goalsOf(computer)).find(goal => goal.outcome === swim.outcome)!;
    expect([(await swimHere()).title, (await swimHere()).notes]).toEqual(["Swim more", ""]);
    expect(await read<any>(computer, `/api/combine/imports/${stopped.started.import}`, "DELETE")).toMatchObject({ state: "cancelled" });
    expect([(await swimHere()).title, (await swimHere()).notes]).toEqual(["Swim", ""]);
    const next = await mergeBack(computer, swimming);
    expect(next.preview.difference.update).toMatchObject({ goals: 1, todos: 0 });
    expect([(await swimHere()).title, (await swimHere()).notes]).toEqual(["Swim more", "Tuesdays and Fridays"]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H9 (decision 0105, step 4, 4a) Undo of a merge that added a goal, suggested a memory line and changed a goal and a to-do: the goal and the suggestion go, each field it set goes back unless changed since (listed as staying); what it took back stays out of the next merge, listed, until the device changes it or asks for it again (the plan's question 4)", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const sail = { title: "Learn to sail", outcome: "Sail solo" }, reading = own.goal("g2", { title: "Read more", outcome: "A book a month" }), tea = own.memory("Likes tea");
    await mergeBack(computer, ownManifest([own.goal("g1", sail), own.todo("t1", { title: "Buy milk" })]));
    const changed = ownManifest([own.goal("g1", { ...sail, title: "Learn to sail a dinghy" }), own.todo("t1", { title: "Buy milk", notes: "Oat, not dairy" }), reading, tea]);
    const merged = await mergeBack(computer, changed);
    expect([merged.receipt.added.goals, merged.receipt.review, merged.receipt.difference.updated]).toEqual([1, 1, { goals: 1, todos: 1 }]);
    const suggested = async () => (await lines(computer)).filter(line => line.data.text === "Likes tea").map(line => line.status);
    expect(await suggested()).toEqual(["pending"]);
    const milk = await todoNamed(computer, "Buy milk");
    await read(computer, `/api/todos/${milk.id}`, "PATCH", { expectedRevision: milk.revision, notes: "Oat or soy" });
    const plan = await read<any>(computer, `/api/combine/imports/${merged.started.import}/undo`, "POST", {});
    expect(plan.removes).toEqual([{ kind: "suggestion", title: "Likes tea" }, { kind: "goal", title: "Read more" }, { kind: "goalChange", title: "Learn to sail a dinghy" }]);
    expect(plan.stays).toEqual([{ kind: "todo", title: "Buy milk", reason: "edited" }]);
    expect(await read<any>(computer, `/api/combine/imports/${merged.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    expect((await goalsOf(computer)).map(goal => goal.title)).toEqual(["Learn to sail"]);
    expect((await todoNamed(computer, "Buy milk")).notes).toBe("Oat or soy");
    expect(await suggested()).toEqual([]);
    // Taken back: left out of the next merge (the line isn't suggested again) and listed; the to-do it left (changed here since) keeps its mark, and is
    // nothing new.
    const after = await nothingNew(computer, changed);
    expect(after.difference.takenBack).toMatchObject({ count: 3, items: [{ kind: "goal", id: "goal:g1", title: "Learn to sail a dinghy" },
      { kind: "goal", id: "goal:g2", title: "Read more" }, { kind: "memory", id: tea.id, title: "Likes tea" }] });
    expect(await suggested()).toEqual([]);
    // An away space's merge, which runs by itself, never brings it back, even asked to (decision 0117).
    const awayPreview = await read<any>(computer, "/api/combine/preview", "POST", { manifest: { ...changed, away: { asleep: true, since: at(-2) } } });
    const refused = await send(computer, "/api/combine/imports", "POST", { preview: awayPreview.preview, keys: [], name: "computer", again: true });
    expect([refused.status, ((await refused.json()) as { code?: string }).code]).toEqual([409, "combine_nothing"]);
    // Add them again: all three come back.
    const again = await mergeBack(computer, changed, { again: true });
    expect([again.receipt.added.goals, again.receipt.review, again.receipt.difference.updated]).toEqual([1, 1, { goals: 1, todos: 0 }]);
    expect((await goalsOf(computer)).map(goal => goal.title).sort()).toEqual(["Learn to sail a dinghy", "Read more"]);
    expect(await suggested()).toEqual(["pending"]);
    // Undone again; then the device renames the first goal once more: that comes without asking, and the others stay out.
    await read(computer, `/api/combine/imports/${again.started.import}/undo`, "POST", { confirm: true });
    const next = await mergeBack(computer, ownManifest([own.goal("g1", { ...sail, title: "Learn to sail a yacht" }), own.todo("t1", { title: "Buy milk", notes: "Oat, not dairy" }),
      reading, tea]));
    expect(next.preview.difference.update.items).toEqual([{ kind: "goal", id: "goal:g1", title: "Learn to sail a yacht" }]);
    expect(next.preview.difference.takenBack.items).toEqual([{ kind: "goal", id: "goal:g2", title: "Read more" }, { kind: "memory", id: tea.id, title: "Likes tea" }]);
    expect((await goalsOf(computer)).map(goal => goal.title)).toEqual(["Learn to sail a yacht"]);
    expect(await suggested()).toEqual([]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H9b (decision 0105, step 4, 4a) a reminder an Undo gave back stays the device's: a later merge with something else new leaves it with the device, as the to-do here has no time, so it isn't lost on both sides", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    // Merge W brings the to-do without a time; on the phone it gets one, and merge X takes its reminder.
    await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank" })]));
    const due = at(3), timed = own.todo("t1", { title: "Call the bank", dueAt: due });
    const x = await mergeBack(computer, ownManifest([timed]));
    expect([x.receipt.reminders, (await todoNamed(computer, "Call the bank")).dueAt]).toEqual([{ taken: ["t1"], left: [] }, due]);
    // Undo of X: the time goes, and the reminder is the device's again (it gives it back: not moved).
    expect(await read<any>(computer, `/api/combine/imports/${x.started.import}/undo`, "POST", { confirm: true }))
      .toMatchObject({ state: "undone", reminders: { return: ["t1"], keep: [] } });
    expect((await todoNamed(computer, "Call the bank")).dueAt).toBeNull();
    // Merge Y, with something else new: the to-do still has its time on the device, and none here, so its reminder is left with the device.
    const y = await mergeBack(computer, ownManifest([timed, own.goal("g1", { title: "Learn to sail", outcome: "Sail solo" })]));
    expect(y.receipt.added.goals).toBe(1);
    expect(y.receipt.reminders).toEqual({ taken: [], left: ["t1"] });
    expect((await todoNamed(computer, "Call the bank")).dueAt).toBeNull();
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H9c (decision 0105, step 4, 4a) a merge that changes only a to-do's title doesn't take its reminder: cancelled partway or undone, the device gets it back rather than stopping it for good; and a commit that stopped before setting a new time gives it back too", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    // W brings the to-do without a time; it gets one on the phone and X takes its reminder; Undo of X gives it back.
    await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank" })]));
    const due = at(3);
    const x = await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank", dueAt: due })]));
    expect(await read<any>(computer, `/api/combine/imports/${x.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ reminders: { return: ["t1"], keep: [] } });
    const bank = async () => { const todo = (await todosOf(computer))[0]!; return [todo.title, todo.dueAt]; };
    expect(await bank()).toEqual(["Call the bank", null]);
    // Renamed on the phone, where it keeps its time and its reminder: Y changes only the title here.
    const renamed = ownManifest([own.todo("t1", { title: "Call the bank today", dueAt: due })]);

    // Y's commit stops just after the store took the title (the Host stopped), and is cancelled: the title goes back, and the reminder isn't kept.
    const stopped = await mergeBack(computer, renamed, { stopBeforeCommit: true });
    await replaced(computer, "todos", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${stopped.started.import}/commit`, "POST", { upcoming: ["t1"] })).ok).toBe(false));
    expect(await bank()).toEqual(["Call the bank today", null]);
    expect(await read<any>(computer, `/api/combine/imports/${stopped.started.import}`, "DELETE")).toMatchObject({ state: "cancelled", reminders: { return: [], keep: [] } });
    expect(await bank()).toEqual(["Call the bank", null]);

    // Y again, committed: it leaves the reminder with the device, its record takes none, and its Undo (which a phone that never heard the answer settles
    // by) doesn't keep it.
    const y = await mergeBack(computer, renamed);
    expect(y.receipt.reminders).toEqual({ taken: [], left: ["t1"] });
    expect((await stored(computer)).imports[y.started.import]!.ledger.find(entry => entry.kind === "todo.update")).not.toHaveProperty("reminder");
    expect(await read<any>(computer, `/api/combine/imports/${y.started.import}/undo`, "POST", { confirm: true }))
      .toMatchObject({ state: "undone", reminders: { return: [], keep: [] } });
    expect(await bank()).toEqual(["Call the bank", null]);

    // A new title and a new time on the phone: the commit stops after the title, before the time (a full disk). Cancel gives the reminder back, as the time
    // it would have taken it with was never set.
    const timed = await mergeBack(computer, ownManifest([own.todo("t1", { title: "Call the bank at 9", dueAt: at(5) })]), { stopBeforeCommit: true });
    let calls = 0;
    await replaced(computer, "todos", async (real, self, args) => { if (++calls === 2) throw new Error("No space left on the disk"); return await real.apply(self, args); },
      async () => expect((await send(computer, `/api/combine/imports/${timed.started.import}/commit`, "POST", { upcoming: ["t1"] })).ok).toBe(false));
    expect(await bank()).toEqual(["Call the bank at 9", null]);
    expect(await read<any>(computer, `/api/combine/imports/${timed.started.import}`, "DELETE")).toMatchObject({ state: "cancelled", reminders: { return: ["t1"], keep: [] } });
    expect(await bank()).toEqual(["Call the bank", null]);

    // The same with a time of the Mac's own: W brings a to-do with none; here it gets one, which goes off (sent here); on the phone it's renamed and given
    // another. The commit stops after the title, before the phone's time: Cancel still gives the phone its reminder back, as the Mac's sent one isn't it.
    await mergeBack(computer, ownManifest([own.todo("t2", { title: "Water the plants" })]));
    const plants = async () => (await todosOf(computer)).find(todo => todo.title.startsWith("Water the plants"))!;
    const mine = await plants();
    await read(computer, `/api/todos/${mine.id}`, "PATCH", { expectedRevision: mine.revision, dueAt: new Date(Date.now() + 1_500).toISOString(), timeZone: zone });
    await until(plants, todo => todo.reminder === "queued");
    const watered = await mergeBack(computer, ownManifest([own.todo("t2", { title: "Water the plants twice", dueAt: at(6) })]), { stopBeforeCommit: true });
    calls = 0;
    await replaced(computer, "todos", async (real, self, args) => { if (++calls === 2) throw new Error("No space left on the disk"); return await real.apply(self, args); },
      async () => expect((await send(computer, `/api/combine/imports/${watered.started.import}/commit`, "POST", { upcoming: ["t2"] })).ok).toBe(false));
    expect((await plants()).title).toBe("Water the plants twice");
    expect(await read<any>(computer, `/api/combine/imports/${watered.started.import}`, "DELETE")).toMatchObject({ state: "cancelled", reminders: { return: ["t2"], keep: [] } });
    expect([(await plants()).title, (await plants()).reminder]).toEqual(["Water the plants", "queued"]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H19 (decision 0105, step 4, 4a-2) This iPhone's package by difference: each goal's and to-do's fields dated as they change on the phone (a to-do's time as `due`; notes not dated), what was made before the gate dated by its last change, done goals and to-dos whose reminder a computer took listed; a computer takes it, though a new done goal, and a to-do whose reminder another computer has, don't come; an away space's package isn't by difference (4d)", async () => {
  gate(false);
  const before = await startPhone("own-dated");
  const sail = await goalOn(before, { title: "Learn to sail", outcome: "Sail solo" }), milk = await todoOn(before, { title: "Buy milk" });
  await stop(before);
  gate(true);
  const phone = await startPhone("own-dated", undefined, before.data), computer = await computerWith();
  try {
    // Made before the gate: each field counts when the item last changed.
    let manifest = await packageOf(phone, true);
    expect(itemOf(manifest, `goal:${sail.id}`).times).toEqual({ title: ms(sail.updatedAt), outcome: ms(sail.updatedAt), completed: ms(sail.updatedAt) });
    expect(itemOf(manifest, `todo:${milk.id}`).times).toEqual({ title: ms(milk.updatedAt), completed: ms(milk.updatedAt), due: ms(milk.updatedAt) });
    // Changed with the gate: only a field that changed is dated anew, when it changed.
    await Bun.sleep(20);
    const renamed = await changeGoal(phone, sail.id, { title: "Learn to sail a dinghy", notes: "Tuesdays" });
    const ticked = await changeTodo(phone, milk.id, { completed: true });
    const rent = await todoOn(phone, { title: "Pay the rent", dueAt: at(24) });
    await Bun.sleep(20);
    const later = await changeTodo(phone, rent.id, { dueAt: at(48), timeZone: zone });
    const run = await goalOn(phone, { title: "Run a 10k", outcome: "Under an hour" });
    await Bun.sleep(20);
    const done = await changeGoal(phone, run.id, { completed: true });
    // The rent's reminder went to a computer: it's listed still, marked, so what changes on it can go there.
    await read(phone, "/api/combine/package/reminders", "POST", { action: "moved", ids: [rent.id] });
    manifest = await packageOf(phone, true);
    expect(manifest).toMatchObject({ difference: true, device: { host: expect.stringMatching(/^own-dated:/) } });
    expect(itemOf(manifest, `goal:${sail.id}`)).toMatchObject({ title: "Learn to sail a dinghy", notes: "Tuesdays",
      times: { title: ms(renamed.updatedAt), outcome: ms(sail.updatedAt), completed: ms(sail.updatedAt) } });
    expect(itemOf(manifest, `todo:${milk.id}`)).toMatchObject({ completed: true,
      times: { title: ms(milk.updatedAt), completed: ms(ticked.updatedAt), due: ms(milk.updatedAt) } });
    expect(itemOf(manifest, `todo:${rent.id}`)).toMatchObject({ moved: true, dueAt: later.dueAt,
      times: { title: ms(rent.updatedAt), completed: ms(rent.updatedAt), due: ms(later.updatedAt) } });
    expect(itemOf(manifest, `goal:${run.id}`)).toMatchObject({ completed: true, times: { title: ms(run.updatedAt), outcome: ms(run.updatedAt), completed: ms(done.updatedAt) } });
    // Only the fields each kind dates: never notes, and a to-do's time as `due` (the only name a computer takes).
    for (const item of (manifest.items as any[]).filter(entry => entry.kind === "goal" || entry.kind === "todo")) {
      expect([item.id, Object.keys(item.times).sort()]).toEqual([item.id, item.kind === "goal" ? ["completed", "outcome", "title"] : ["completed", "due", "title"]]);
    }
    // A computer takes it as it is. This is the phone's first merge there: what's new and still to do comes (the goal); a goal or to-do done on the
    // phone doesn't, nor the to-do whose reminder a computer took (another one, as far as this one knows), so that reminder never goes off twice.
    const first = await phoneMerge(phone, computer);
    expect(first.preview.difference).toMatchObject({ since: null, nothing: false });
    expect([first.receipt.added.goals, first.receipt.added.todos, first.reminders]).toEqual([1, 0, []]);
    expect([(await goalsOf(computer)).map(goal => goal.title), await todosOf(computer)]).toEqual([["Learn to sail a dinghy"], []]);
    // An away space's package isn't by difference, even asked so (4d keeps it whole).
    const away = await startPhone("away-dated", { computer: "Studio Mac", machine: "mac", cause: "asleep", since: new Date().toISOString() });
    try {
      const package_ = await packageOf(away, true);
      expect(package_).toHaveProperty("away");
      expect(package_).not.toHaveProperty("difference");
    } finally { await stop(away); }
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H20 (decision 0105, step 4, 4a-2) This iPhone merged back from its own core, as the app does it: the first merge by difference brings it all and marks it; then only what changed on the phone comes, each once (a goal renamed and done, a to-do ticked, one given a time, whose reminder is held and then the computer's for good, a to-do whose reminder the computer has, given a new time there, a new memory line); at once again, nothing new and no import", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-merge");
  try {
    await setMemory(phone, "# Memory\n\n- Likes tea\n");
    const sail = await goalOn(phone, { title: "Learn to sail", outcome: "Sail solo" });
    await goalOn(phone, { title: "Run a 10k", outcome: "Under an hour" });
    const milk = await todoOn(phone, { title: "Buy milk" }), mum = await todoOn(phone, { title: "Call mum" }), rent = await todoOn(phone, { title: "Pay the rent", dueAt: at(24) });
    // The first merge by difference (none before): all of it new, as Combine brings it; the rent's reminder becomes the computer's.
    const first = await phoneMerge(phone, computer);
    expect(first.state).toMatchObject({ difference: ["memory", "goals", "todos", "chats", "skills", "identity"], last: null });
    expect([first.manifest.difference, first.preview.difference.since, first.preview.difference.nothing]).toEqual([true, null, false]);
    expect(first.receipt.added).toMatchObject({ goals: 2, todos: 3, reminders: 1 });
    expect([first.receipt.review, first.receipt.reminders]).toEqual([1, { taken: [rent.id], left: [] }]);
    await until(() => sendsHere(phone, rent.id), value => !value);
    // On the phone since: the goal renamed and done; a to-do ticked; another given a time (its reminder the phone's); the rent a day later (its reminder
    // the computer's); a new memory line.
    await changeGoal(phone, sail.id, { title: "Learn to sail a dinghy" });
    await changeGoal(phone, sail.id, { completed: true });
    await changeTodo(phone, milk.id, { completed: true });
    const mumDue = at(3), rentDue = at(48);
    await changeTodo(phone, mum.id, { dueAt: mumDue, timeZone: zone });
    await changeTodo(phone, rent.id, { dueAt: rentDue, timeZone: zone });
    await setMemory(phone, "# Memory\n\n- Likes tea\n- Walks to work\n");
    const second = await phoneMerge(phone, computer);
    expect(second.state.last).toEqual({ import: first.started.import, at: first.receipt.committedAt });
    expect(second.preview.add).toMatchObject({ chats: 0, goals: 0, todos: 0 });
    expect(second.preview.review.items.map((item: { text: string }) => item.text)).toEqual(["Walks to work"]);
    expect(second.preview.difference).toMatchObject({ since: first.receipt.committedAt, nothing: false, update: { goals: 1, todos: 3 } });
    expect(second.preview.run.reminders).toBe(1);
    // Held: only the to-dos whose reminder is still the phone's (the rent's is the computer's).
    expect(second.reminders).toEqual([mum.id]);
    expect(second.receipt.difference).toMatchObject({ updated: { goals: 1, todos: 3 }, since: first.receipt.committedAt });
    expect(second.receipt.reminders).toEqual({ taken: [mum.id], left: [] });
    // Each change once on the computer, and nothing twice.
    expect((await goalsOf(computer)).map(goal => [goal.title, goal.completed]).sort()).toEqual([["Learn to sail a dinghy", true], ["Run a 10k", false]]);
    expect((await todosOf(computer)).map(todo => [todo.title, todo.completed, todo.dueAt, todo.reminder]).sort())
      .toEqual([["Buy milk", true, null, null], ["Call mum", false, mumDue, "pending"], ["Pay the rent", false, rentDue, "pending"]]);
    expect((await lines(computer)).map(line => [line.data.text, line.status]).sort()).toEqual([["Likes tea", "pending"], ["Walks to work", "pending"]]);
    // The computer sends both reminders now; the phone, neither.
    await until(() => Promise.all([sendsHere(phone, mum.id), sendsHere(phone, rent.id)]), value => !value[0] && !value[1]);
    // At once again: nothing new, so no import.
    const third = await phoneMerge(phone, computer);
    expect([third.nothing, third.preview.difference.since]).toEqual([true, second.receipt.committedAt]);
    expect((await read<{ imports: unknown[] }>(computer, "/api/combine/imports")).imports.length).toBe(2);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H21 (decision 0105, step 4, 4a-2) from This iPhone's core: Undo on the computer of a merge that gave a to-do a time hands its reminder back, which the phone sends again; the next merge leaves out what the Undo took back, listed, and makes no import; Add them again brings it, the reminder held and taken once more", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-again");
  try {
    const sail = await goalOn(phone, { title: "Learn to sail", outcome: "Sail solo" }), mum = await todoOn(phone, { title: "Call mum" });
    await phoneMerge(phone, computer);
    await changeGoal(phone, sail.id, { title: "Learn to sail a dinghy" });
    const due = at(3);
    await changeTodo(phone, mum.id, { dueAt: due, timeZone: zone });
    const second = await phoneMerge(phone, computer);
    expect(second.receipt.reminders).toEqual({ taken: [mum.id], left: [] });
    await until(() => sendsHere(phone, mum.id), value => !value);
    // Undone on the computer: the title and the time go back, and the reminder is the phone's again (the app returns it, as Use it again does).
    const undone = await read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true });
    expect(undone).toMatchObject({ state: "undone", reminders: { return: [mum.id], keep: [] } });
    await read(phone, "/api/combine/package/reminders", "POST", { action: "return", ids: undone.reminders.return });
    await until(() => sendsHere(phone, mum.id), value => value);
    expect([(await goalsOf(computer))[0]!.title, (await todosOf(computer))[0]!.dueAt]).toEqual(["Learn to sail", null]);
    // The next merge leaves out what the Undo took back and lists it ("Taken back at …" the same day, "on …" after); nothing else is new, so there's no import.
    const next = await phoneMerge(phone, computer);
    expect(next.nothing).toBe(true);
    expect(next.preview.difference.takenBack).toMatchObject({ count: 2, items: [{ kind: "goal", id: `goal:${sail.id}`, title: "Learn to sail a dinghy" },
      { kind: "todo", id: `todo:${mum.id}`, title: "Call mum" }] });
    // Add them again: both come, and the reminder is held and taken once more.
    const again = await phoneMerge(phone, computer, { again: true });
    expect([again.reminders, again.receipt.difference.updated, again.receipt.reminders]).toEqual([[mum.id], { goals: 1, todos: 1 }, { taken: [mum.id], left: [] }]);
    expect([(await goalsOf(computer))[0]!.title, (await todosOf(computer))[0]!.dueAt, (await todosOf(computer))[0]!.reminder]).toEqual(["Learn to sail a dinghy", due, "pending"]);
    await until(() => sendsHere(phone, mum.id), value => !value);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H22 (decision 0105, step 4, 4a-2) a to-do whose reminder went off here before an Undo kept it: changed on the phone after the Undo it comes by itself, its new time going off here (the phone stopped that reminder for good); unchanged, Add them again brings it with its reminder as used; each merge's Undo gives back only a reminder it armed", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-kept");
  try {
    const soon = new Date(Date.now() + 4_000).toISOString();
    const bank = await todoOn(phone, { title: "Call the bank", dueAt: soon }), plants = await todoOn(phone, { title: "Water the plants", dueAt: soon });
    const first = await phoneMerge(phone, computer);
    expect([...first.receipt.reminders.taken].sort()).toEqual([bank.id, plants.id].sort());
    // Both go off here; then that merge is undone: the to-dos go, and their reminders stay this computer's (sent here), so the phone keeps them stopped.
    await until(() => todosOf(computer), list => list.length === 2 && list.every(todo => todo.reminder === "queued"));
    const undone = await read<any>(computer, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    expect([undone.reminders.return, [...undone.reminders.keep].sort()]).toEqual([[], [bank.id, plants.id].sort()]);
    expect(await todosOf(computer)).toEqual([]);
    // On the phone since: the plants for tomorrow. The next merge brings them by themselves (changed after the Undo), and their new time goes off here, not
    // on the phone; the bank is listed as taken back.
    const tomorrow = at(20);
    await changeTodo(phone, plants.id, { dueAt: tomorrow, timeZone: zone });
    const next = await phoneMerge(phone, computer);
    expect(next.preview.difference.takenBack.items).toEqual([{ kind: "todo", id: `todo:${bank.id}`, title: "Call the bank" }]);
    expect([next.preview.run.reminders, next.receipt.added.todos, next.receipt.reminders]).toEqual([1, 1, { taken: [], left: [] }]);
    const plantsHere = await todoNamed(computer, "Water the plants");
    expect([plantsHere.dueAt, plantsHere.reminder]).toEqual([tomorrow, "pending"]);
    expect(await sendsHere(phone, plants.id)).toBe(false);
    // Add them again: the bank comes back (not refused as nothing new), its reminder kept as used: it went off here already.
    const again = await phoneMerge(phone, computer, { again: true });
    expect([again.nothing, again.receipt.added.todos, again.receipt.reminders]).toEqual([false, 1, { taken: [], left: [] }]);
    const bankHere = await todoNamed(computer, "Call the bank");
    expect([bankHere.dueAt, bankHere.reminder]).toEqual([soon, "queued"]);
    // Undone, each merge gives back only a reminder it armed here: not the bank's (kept as used, the phone stopped it for good), but the plants' (to come).
    expect((await read<any>(computer, `/api/combine/imports/${again.started.import}/undo`, "POST", { confirm: true })).reminders).toEqual({ return: [], keep: [] });
    expect((await read<any>(computer, `/api/combine/imports/${next.started.import}/undo`, "POST", { confirm: true })).reminders).toEqual({ return: [plants.id], keep: [] });
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H22b (decision 0105, step 4, 4a-2) a reminder a Cancel kept (its new time went off here before the commit stopped) is this computer's: the phone stops it for good, and a later time from the phone goes off here", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-cancel");
  try {
    // Brought without a time; then given one on the phone, which the next commit sets here just before it stops (the Host stopped).
    const rent = await todoOn(phone, { title: "Pay the rent" });
    await phoneMerge(phone, computer);
    await changeTodo(phone, rent.id, { dueAt: new Date(Date.now() + 3_000).toISOString(), timeZone: zone });
    const cut = await phoneMerge(phone, computer, { stopBeforeCommit: true });
    const held = await read<{ upcoming: string[] }>(phone, "/api/combine/package/reminders", "POST", { action: "hold", ids: cut.reminders });
    expect(held.upcoming).toEqual([rent.id]);
    await replaced(computer, "todos", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${cut.started.import}/commit`, "POST", { upcoming: held.upcoming })).ok).toBe(false));
    // Meanwhile a to-do is added on the computer, which checks its reminders again (as any change there does): the rent's goes off here. Then the commit is
    // cancelled: the time goes back, and the reminder stays this computer's (sent here), so the phone stops it for good.
    await read(computer, "/api/todos", "POST", { title: "Buy stamps" }, 201, { "idempotency-key": crypto.randomUUID() });
    await until(() => todoNamed(computer, "Pay the rent"), todo => todo.reminder === "queued");
    const cancelled = await read<any>(computer, `/api/combine/imports/${cut.started.import}`, "DELETE");
    expect(cancelled).toMatchObject({ state: "cancelled", reminders: { return: [], keep: [rent.id] } });
    expect((await todoNamed(computer, "Pay the rent")).dueAt).toBeNull();
    await read(phone, "/api/combine/package/reminders", "POST", { action: "moved", ids: cancelled.reminders.keep });
    // A new time on the phone: it comes by itself, and goes off here (the reminder is this computer's, by the Cancel), not on the phone.
    const friday = at(30);
    await changeTodo(phone, rent.id, { dueAt: friday, timeZone: zone });
    const next = await phoneMerge(phone, computer);
    expect([next.preview.difference.update.todos, next.receipt.reminders]).toEqual([1, { taken: [], left: [] }]);
    const rentHere = await todoNamed(computer, "Pay the rent");
    expect([rentHere.dueAt, rentHere.reminder]).toEqual([friday, "pending"]);
    expect(await sendsHere(phone, rent.id)).toBe(false);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H23 (decision 0105, step 4, 4a-2) one iPhone merging into two computers: a to-do's reminder the first took goes off only there; the second takes the phone's new times for it as used, and its Undo of one doesn't arm the old time; back in the first, the new time goes off there; once the reminder is the phone's again, a merge into the second, which has the to-do only as used, leaves the reminder with the phone, whether the to-do changed or not", async () => {
  gate(true);
  const studio = await computerWith(), office = await computerWith(), phone = await startPhone("own-two");
  try {
    const mum = await todoOn(phone, { title: "Call mum" });
    await phoneMerge(phone, studio);
    await phoneMerge(phone, office);
    // Given a time on the phone, then merged into Studio: Studio takes its reminder, and the phone stops it.
    await changeTodo(phone, mum.id, { dueAt: at(3), timeZone: zone });
    const taking = await phoneMerge(phone, studio);
    expect(taking.receipt.reminders).toEqual({ taken: [mum.id], left: [] });
    // Twice a later time on the phone, each merged into the office: the time comes, as used there (its reminder is Studio's), and the office's Undo of the
    // second puts back the first as used too.
    const later = at(5), latest = at(6);
    await changeTodo(phone, mum.id, { dueAt: later, timeZone: zone });
    const first = await phoneMerge(phone, office);
    await changeTodo(phone, mum.id, { dueAt: latest, timeZone: zone });
    const second = await phoneMerge(phone, office);
    expect([first.receipt.reminders, second.receipt.reminders]).toEqual([{ taken: [], left: [] }, { taken: [], left: [] }]);
    const atOffice = async (title = "Call mum") => { const todo = await todoNamed(office, title); return [todo.dueAt, todo.reminder]; };
    expect(await atOffice()).toEqual([latest, "queued"]);
    expect((await read<any>(office, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true })).reminders).toEqual({ return: [], keep: [] });
    expect(await atOffice()).toEqual([later, "queued"]);
    // Merged into Studio again: the newest time goes off there.
    const third = await phoneMerge(phone, studio);
    const atStudio = await todoNamed(studio, "Call mum");
    expect([atStudio.dueAt, atStudio.reminder]).toEqual([latest, "pending"]);
    // Studio's two merges undone, newest first: the reminder is the phone's again. Renamed there, then merged into the office before its time: the office
    // has the to-do only as used (and with an earlier time, which an Undo there put back), so the reminder stays with the phone, which goes on sending it.
    expect((await read<any>(studio, `/api/combine/imports/${third.started.import}/undo`, "POST", { confirm: true })).reminders).toEqual({ return: [], keep: [] });
    const back = await read<any>(studio, `/api/combine/imports/${taking.started.import}/undo`, "POST", { confirm: true });
    expect(back.reminders).toEqual({ return: [mum.id], keep: [] });
    await read(phone, "/api/combine/package/reminders", "POST", { action: "return", ids: back.reminders.return });
    await changeTodo(phone, mum.id, { title: "Call mum on Friday" });
    const friday = await phoneMerge(phone, office);
    expect([friday.reminders, friday.receipt.reminders]).toEqual([[mum.id], { taken: [], left: [mum.id] }]);
    expect(await atOffice("Call mum on Friday")).toEqual([later, "queued"]);
    await until(() => sendsHere(phone, mum.id), value => value);
    // Unchanged since (a memory line is all that's new): still left with the phone, though this merge neither adds nor updates the to-do.
    await setMemory(phone, "# Memory\n\n- Calls mum on Fridays\n");
    const unchanged = await phoneMerge(phone, office);
    expect([unchanged.preview.difference.update.todos, unchanged.receipt.review, unchanged.reminders, unchanged.receipt.reminders])
      .toEqual([0, 1, [mum.id], { taken: [], left: [mum.id] }]);
    expect(await atOffice("Call mum on Friday")).toEqual([later, "queued"]);
    await until(() => sendsHere(phone, mum.id), value => value);
  } finally { await stop(phone); await closeComputer(studio); await closeComputer(office); }
}, 180_000);

/** Decision 0105 (step 4, 4b): a chat's messages as its view has them: each of the person's (without the lines naming attached files) and each reply's text. */
const said = async (side: Side, id: number) => (await read<{ messages: { role: string; content: string | { type: string; text?: string }[] }[] }>(side,
  `/api/conversations/${id}`)).messages.flatMap(message => {
  const text = typeof message.content === "string" ? message.content : message.content.flatMap(part => part.type === "text" ? [part.text ?? ""] : []).join("");
  return message.role === "user" ? [text.split("\n").filter(line => !/^\[Attachment: .+\]$/.test(line.trim())).join("\n").trim()]
    : message.role === "assistant" && text ? [text] : [];
});
/** A chat on This iPhone's core, with what's said in it (each answered), and its title. */
const chatOn = async (phone: Side, title: string, ...words: string[]) => {
  const id = (await read<{ id: number }>(phone, "/api/conversations", "POST", {})).id;
  for (const text of words) await say(phone, id, text);
  await read(phone, `/api/conversations/${id}`, "PATCH", { title });
  return id;
};
/** The device's item for one of its chats, as its manifest lists it. */
const itemFor = (manifest: any, id: number) => (manifest.items as any[]).find(item => item.kind === "chat" && (item.id as string).endsWith(`:${id}`));
/** The chats here with this title. */
const chatsNamed = async (side: Side, title: string) => (await chats(side)).filter(chat => chat.title === title);
const chatHere = async (side: Side, title: string) => (await chatsNamed(side, title))[0]?.id as number;
/** A chat's package as it was made: its header, and its turns with what the reader leaves out (the entry each names). */
const unzipped = (bytes: Uint8Array) => {
  const files = zipDecode(bytes, 128 * 1_048_576, 32 * 1_048_576, 256), text = (path: string) => new TextDecoder().decode(files.find(file => file.path === path)!.data);
  return { header: JSON.parse(text("conversation.json")), turns: text("turns.jsonl").split("\n").filter(Boolean).map(line => JSON.parse(line)) };
};
const intents = (turns: any[]) => turns.flatMap(turn => turn.type === "user" ? [turn.user.intent] : []);
/** One of an object's methods replaced while `work` runs (a Host that stops there, or one that waits there). */
async function patched<T>(target: object, name: string, replacement: (real: (...args: any[]) => Promise<any>, self: unknown, args: any[]) => Promise<unknown>,
  work: () => Promise<T>) {
  const methods = target as Record<string, (...args: any[]) => Promise<any>>, real = methods[name]!, own = Object.hasOwn(target, name);
  methods[name] = async function (this: unknown, ...args: any[]) { return await replacement(real, this, args); };
  try { return await work(); } finally { if (own) methods[name] = real; else delete methods[name]; }
}
/** A gate a patched method waits at: `reached` once it's there, and `open` lets it go on. */
const waitHere = () => {
  let reach!: () => void, open!: () => void;
  const reached = new Promise<void>(resolve => { reach = resolve; }), opened = new Promise<void>(resolve => { open = resolve; });
  return { reached, open, wait: async () => { reach(); await opened; } };
};
/** A chat on This iPhone's core made from the turns given, as importing a conversation package makes one, so their times and words are what a case needs. */
const reference = 978_307_200;
const seconds = (milliseconds: number) => milliseconds / 1000 - reference;
async function importChat(phone: Side, title: string, turns: unknown[], files: Record<string, string> = {}) {
  const encoder = new TextEncoder(), sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  const entries = [{ path: "turns.jsonl", data: encoder.encode(turns.map(turn => JSON.stringify(turn)).join("\n") + "\n") },
    ...Object.entries(files).map(([name, text]) => ({ path: `artifacts/${name}`, data: encoder.encode(text) }))];
  const header = { packageVersion: 1, transcriptSchemaVersion: 1, title, createdAt: seconds(Date.now()), exportedAt: seconds(Date.now()), turnCount: turns.length,
    artifactCount: Object.keys(files).length, hasContext: false, hasCompactedContext: false, serviceDomains: [],
    files: entries.map(entry => ({ path: entry.path, bytes: entry.data.length, sha256: sha(entry.data) })) };
  const archive = zipEncode([{ path: "conversation.json", data: encoder.encode(JSON.stringify(header)) }, ...entries], 128 * 1_048_576);
  const staged = await read<{ token: string }>(phone, "/api/conversations/import", "POST", archive);
  return (await read<{ id: number }>(phone, `/api/conversations/import/${staged.token}`, "POST", {}, 201)).id;
}
const person = (intent: string, at: number, attachments: string[] = []) => ({ id: crypto.randomUUID(), type: "user", user: { intent, attachments, at } });
const reply = (at: number, step: { text: string } | { source: string }) => {
  const generation = crypto.randomUUID();
  return { id: crypto.randomUUID(), type: "agent", agent: { at, generations: [{ id: generation, at, model: "fixture-model", outcome: { type: "completed", at: at + 1 } }],
    steps: ["text" in step ? { id: crypto.randomUUID(), generation, type: "text", text: step.text } : { id: crypto.randomUUID(), generation, type: "action",
      action: { type: "execute", execute: { source: step.source, effects: [], outcome: { type: "succeeded", output: "ok" } } } }],
    outcome: { type: "completed", at: at + 1 } } };
};
/** Settings the busy and waiting-send cases need: a message sent while a chat works waits for it (decision 0098). */
const waitingGates = { ...differenceGates, OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_QUEUE_SWEEP_MS: "100" };

test("Merge by difference OA-H10 (decision 0105, step 4, 4b) a chat brought before and continued only on the device: only its new turns and their files are sent (after its mark, up to the manifest's place) and appended to the same chat here, its number unchanged; devices hear the chat change; its mark moves with the messages; nothing starts the agent here", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-append");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip to Kyoto");
    const first = await phoneMerge(phone, computer), firstItem = itemFor(first.manifest, trip);
    expect([firstItem.turns, first.preview.add.items]).toEqual([2, [{ kind: "chat", id: firstItem.id, title: "Trip plan" }]]);
    expect(first.started.parts).toEqual({ [firstItem.id]: { upTo: firstItem.upTo } });
    const here = await chatHere(computer, "Trip plan");
    expect(await said(computer, here)).toEqual(["Plan a trip to Kyoto", "Done."]);
    // On the phone since: one more exchange, with a file.
    const path = (await read<{ path: string }>(phone, `/api/conversations/${trip}/attachments?name=nara.txt`, "POST", new TextEncoder().encode("Deer park, Todai-ji"))).path;
    await say(phone, trip, "Add a day in Nara", [path]);
    const heard: number[] = [], hearing = computer.host.subscribe(event => { if (event.type === "conversation") heard.push(event.id); });
    const second = await phoneMerge(phone, computer, { stopBeforeCommit: true }), item = itemFor(second.manifest, trip);
    expect([item.turns, second.preview.add.items]).toEqual([4, []]);
    expect(second.preview.difference.chats).toEqual({ messages: 2, chats: 1, items: [{ kind: "chat", id: item.id, title: "Trip plan", messages: 2 }], branches: [],
      back: { count: 0, items: [] } });
    expect(second.started.parts).toEqual({ [item.id]: { after: firstItem.upTo, upTo: item.upTo } });
    // What's sent: the two new turns and their file, from the entries after the mark up to the manifest's place.
    const part = readConversationPackage(await partOf(phone, item.id, second.started.parts[item.id]) as Uint8Array);
    expect([part.turns.map(turn => turn.type), [...part.artifacts.keys()], part.header.after, part.header.upTo]).toEqual([["user", "agent"], ["nara.txt"], firstItem.upTo, item.upTo]);
    const receipt = await read<any>(computer, `/api/combine/imports/${second.started.import}/commit`, "POST", { upcoming: [] });
    // A chat's change is sent a moment after it's made.
    await until(async () => heard, ids => ids.includes(here)).catch(() => undefined);
    hearing();
    expect(receipt.difference.chats).toEqual({ messages: 2, chats: 1, branches: [], back: [] });
    // The same chat here, the new messages after the earlier ones, the file in the chat's own folder; nothing started the agent (no reply of its own).
    expect((await chatsNamed(computer, "Trip plan")).map(chat => chat.id)).toEqual([here]);
    expect(await said(computer, here)).toEqual(["Plan a trip to Kyoto", "Done.", "Add a day in Nara", "Done."]);
    const view = await read<{ busy: boolean; messages: unknown[] }>(computer, `/api/conversations/${here}`);
    expect([view.busy, JSON.stringify(view.messages).includes(`[Attachment: conversations/${here}/nara.txt]`), heard.includes(here)]).toEqual([false, true, true]);
    // Its mark moved with them: the device's place now, its turns, and the chat's last message here.
    expect(marksOf((await stored(computer)).imports[second.started.import]!.ledger).find(entry => entry.source === item.id))
      .toMatchObject({ of: "chat", conversation: here, upTo: item.upTo, turns: 4, here: expect.any(Number) });
    // At once again: nothing new.
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H11 (decision 0105, step 4, 4b) a chat continued on both sides: the device's part goes to a branch made where the last merge left it, \"{title} (from {device})\", reading the earlier history from the chat it came from and labelled From iPhone; the chat here unchanged; the next merge appends to the branch", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-branch");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip to Kyoto");
    await phoneMerge(phone, computer);
    const here = await chatHere(computer, "Trip plan"), title = `Trip plan (from ${deviceName})`;
    await say(computer, here, "Book the ryokan");
    await say(phone, trip, "Add a day in Nara");
    const second = await phoneMerge(phone, computer), item = itemFor(second.manifest, trip);
    expect(second.preview.difference.chats).toMatchObject({ messages: 0, chats: 0, items: [], branches: [{ kind: "chat", id: item.id, title: "Trip plan", messages: 2 }] });
    const branch = (await chatsNamed(computer, title))[0]!;
    expect(second.receipt.difference.chats).toEqual({ messages: 0, chats: 0, branches: [{ title: "Trip plan", branch: title, conversation: branch.id }], back: [] });
    expect(await said(computer, here)).toEqual(["Plan a trip to Kyoto", "Done.", "Book the ryokan", "Done."]);
    expect(await said(computer, branch.id)).toEqual(["Plan a trip to Kyoto", "Done.", "Add a day in Nara", "Done."]);
    expect(branch.from).toMatchObject({ device: deviceName, kind: "iPhone" });
    // On the phone again: appended to the branch; the chat here as it was.
    await say(phone, trip, "And Osaka");
    const third = await phoneMerge(phone, computer);
    expect(third.receipt.difference.chats).toEqual({ messages: 2, chats: 1, branches: [], back: [] });
    expect(await said(computer, branch.id)).toEqual(["Plan a trip to Kyoto", "Done.", "Add a day in Nara", "Done.", "And Osaka", "Done."]);
    expect([(await said(computer, here)).length, (await chatsNamed(computer, title)).length]).toEqual([4, 1]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H12 (decision 0105, step 4, 4b) a chat deleted here and continued on the device comes back whole, and the card says so; one deleted here and unchanged on the device stays deleted; nothing is removed here for one deleted on the device", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-back");
  try {
    const packing = await chatOn(phone, "Packing list", "Pack for Kyoto");
    await chatOn(phone, "Budget", "Set a budget");
    const old = await chatOn(phone, "Old notes", "Remember the hotel");
    await phoneMerge(phone, computer);
    for (const title of ["Packing list", "Budget"]) await read(computer, `/api/conversations/${await chatHere(computer, title)}`, "DELETE");
    await say(phone, packing, "Add an umbrella");
    await read(phone, `/api/conversations/${old}`, "DELETE");
    const run = await phoneMerge(phone, computer);
    expect([run.preview.add.items, run.preview.difference.chats?.back]).toEqual([[], { count: 1, items: [{ kind: "chat", id: itemFor(run.manifest, packing).id, title: "Packing list" }] }]);
    const back = await chatHere(computer, "Packing list");
    expect(await said(computer, back)).toEqual(["Pack for Kyoto", "Done.", "Add an umbrella", "Done."]);
    expect([run.receipt.added.chats, run.receipt.difference.chats]).toEqual([0, { messages: 0, chats: 0, branches: [], back: [{ title: "Packing list", conversation: back }] }]);
    expect((await cardsOf(computer, run.started.import))[0].difference.chats.back).toEqual([{ title: "Packing list", conversation: back }]);
    expect([await chatsNamed(computer, "Budget"), (await chatsNamed(computer, "Old notes")).length]).toEqual([[], 1]);
    // Then nothing new: the one deleted here and unchanged on the device stays deleted.
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H13 (decision 0105, step 4, 4b) a chat's title, pin, archive and recall changed on the device since its mark are taken where the device's change is the latest a person made (3d's rule); a rename here later than the device's stays; an archive goes through the menu's path (its daily tasks to Main chat)", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-fields");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip"), notes = await chatOn(phone, "Notes", "Write it down");
    await phoneMerge(phone, computer);
    const tripHere = await chatHere(computer, "Trip plan"), notesHere = await chatHere(computer, "Notes");
    // On the phone: Trip plan renamed, pinned, archived and left out of other chats; Notes renamed. Then, later, Notes renamed here too.
    await read(phone, `/api/conversations/${trip}`, "PATCH", { title: "Kyoto trip", favorite: true, archived: true, recall: false });
    await read(phone, `/api/conversations/${notes}`, "PATCH", { title: "Phone notes" });
    await Bun.sleep(300);
    await read(computer, `/api/conversations/${notesHere}`, "PATCH", { title: "Mac notes" });
    const manifest = await read<any>(phone, `/api/combine/package?name=${encodeURIComponent(deviceName)}&kind=iPhone&difference=1&chats=1`);
    expect(Object.keys(itemFor(manifest, trip).times ?? {}).sort()).toEqual(["archived", "favorite", "recall", "title"]);
    const archived: number[] = [];
    const run = await patched(computer.host, "archiveConversation", async (real, self, args) => { if (args[1] === true) archived.push(args[0]); return await real.apply(self, args); },
      () => phoneMerge(phone, computer));
    expect([...run.preview.difference.chats.items].sort((a: any, b: any) => a.title.localeCompare(b.title))).toEqual([
      { kind: "chat", id: itemFor(run.manifest, trip).id, title: "Kyoto trip", messages: 0, fields: true },
      { kind: "chat", id: itemFor(run.manifest, notes).id, title: "Phone notes", messages: 0, fields: true }]);
    const all = (await read<{ items: { id: number; title: string; favorite: boolean; archived?: true; recallOff?: true }[] }>(computer, "/api/conversations")).items;
    expect(all.find(chat => chat.id === tripHere)).toMatchObject({ title: "Kyoto trip", favorite: true, archived: true, recallOff: true });
    expect([all.find(chat => chat.id === notesHere)!.title, archived, run.receipt.difference.updated]).toEqual(["Mac notes", [tripHere], { goals: 0, todos: 0, chats: 1 }]);
    // Said once: the same again is nothing new, and the title here isn't taken over.
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference PUX-15 / OA-H13: a newer phone edit matching the Host protects that field from an intervening offline rename without another content change", async () => {
  const gates = ["OPENOX_OFFLINE_COPY", "OPENOX_OFFLINE_EDITS"], saved = gates.map(key => [key, process.env[key]] as const);
  const computer = await computerWith({ ...differenceGates, OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" });
  const phone = await startPhone("own-equal-fields");
  try {
    const chat = await chatOn(phone, "Plans", "Where to stay?"), goal = await goalOn(phone, { title: "Trip", outcome: "Booked" });
    const todo = await todoOn(phone, { title: "Tickets" });
    await phoneMerge(phone, computer);
    const here = await chatHere(computer, "Plans"), hostGoal = await goalNamed(computer, "Trip"), hostTodo = await todoNamed(computer, "Tickets");
    await read(computer, `/api/conversations/${here}`, "PATCH", { title: "Hotel" });
    const renamedGoal = await changeGoal(computer, hostGoal.id, { title: "Rome" }), renamedTodo = await changeTodo(computer, hostTodo.id, { title: "Train" });
    await Bun.sleep(20);
    const at = Date.now();
    await Bun.sleep(20);
    await read(phone, `/api/conversations/${chat}`, "PATCH", { title: "Hotel" });
    await changeGoal(phone, goal.id, { title: "Rome" });
    await changeTodo(phone, todo.id, { title: "Train" });
    const equal = await phoneMerge(phone, computer);
    expect(equal.receipt.difference.nothing).toBe(true);
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
    const titles = [];
    for (const target of [{ kind: "chat.update", item: String(here) },
      ...[hostGoal, renamedGoal].map(({ id, revision }) => ({ kind: "goal.update", item: id, revision })),
      ...[hostTodo, renamedTodo].map(({ id, revision }) => ({ kind: "todo.update", item: id, revision }))]) {
      const answer = await read(computer, "/api/changes/apply", "POST", { ...target, id: crypto.randomUUID(), fields: { title: "Earlier" }, at });
      titles.push(answer.item.title);
    }
    expect(titles).toEqual(["Hotel", "Rome", "Rome", "Train", "Train"]);
    expect([await goalsOf(computer), await todosOf(computer)]).toEqual([[renamedGoal], [renamedTodo]]);
  } finally {
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await stop(phone);
    await closeComputer(computer);
  }
}, 60_000);

test("Merge by difference OA-H14 (decision 0105, step 4, 4b) at the write: an idle chat is appended to, held without waiting; one replying here, and one whose turn finished after the preview, go to branches, never next to a reply; a message sent while the step holds a chat lands after the part; the Host stopped after a part's entries, before the ledger: at start the mark is recorded from the chat's own entries, nothing appended twice", async () => {
  gate(true);
  let computer = await computerWith(waitingGates);
  const phone = await startPhone("own-hold");
  try {
    const titles = { idle: "Idle", busy: "Busy", late: "Late", send: "Send" }, ids: Record<string, number> = {}, here: Record<string, number> = {};
    for (const [key, title] of Object.entries(titles)) ids[key] = await chatOn(phone, title, "One");
    await phoneMerge(phone, computer);
    for (const [key, title] of Object.entries(titles)) here[key] = await chatHere(computer, title);
    for (const id of Object.values(ids)) await say(phone, id, "Two");
    const run = await phoneMerge(phone, computer, { stopBeforeCommit: true });
    expect([run.preview.difference.chats?.chats, run.preview.difference.chats?.branches]).toEqual([4, []]);
    // After the preview, here: Busy is replying (and still is at the commit); Late has a turn, finished by the commit.
    await read(computer, `/api/conversations/${here.busy}/messages`, "POST", { text: "Take your time", attachments: [], requestId: crypto.randomUUID() }, 202);
    await until(() => read<{ busy: boolean }>(computer, `/api/conversations/${here.busy}`), view => view.busy);
    await say(computer, here.late!, "Here too");
    // Send's part waits once its chat is held; meanwhile the person sends a message there, which waits for the chat.
    const gate_ = waitHere();
    const receipt = await patched(computer.host.profile, "appendImported", async (real, self, args) => {
      if (args[0] === here.send) await gate_.wait();
      return await real.apply(self, args);
    }, async () => {
      const committing = read<any>(computer, `/api/combine/imports/${run.started.import}/commit`, "POST", { upcoming: [] });
      await gate_.reached;
      expect((await read<{ busy: boolean }>(computer, `/api/conversations/${here.send}`)).busy).toBe(true);
      expect(await read<any>(computer, `/api/conversations/${here.send}/messages`, "POST", { text: "Book it", attachments: [], queue: crypto.randomUUID() }, 202))
        .toMatchObject({ queued: {} });
      gate_.open();
      return await committing;
    });
    const branch = (title: string) => `${title} (from ${deviceName})`;
    expect(receipt.difference.chats).toEqual({ messages: 4, chats: 2, back: [],
      branches: expect.arrayContaining([{ title: "Busy", branch: branch("Busy"), conversation: await chatHere(computer, branch("Busy")) },
        { title: "Late", branch: branch("Late"), conversation: await chatHere(computer, branch("Late")) }]) });
    expect(await said(computer, here.idle!)).toEqual(["One", "Done.", "Two", "Done."]);
    expect(await said(computer, await chatHere(computer, branch("Busy")))).toEqual(["One", "Done.", "Two", "Done."]);
    expect(await said(computer, await chatHere(computer, branch("Late")))).toEqual(["One", "Done.", "Two", "Done."]);
    expect(await said(computer, here.late!)).toEqual(["One", "Done.", "Here too", "Done."]);
    // The reply here was never interrupted, and nothing was put next to it.
    answer();
    await until(() => said(computer, here.busy!), words => words.length === 4);
    expect(await said(computer, here.busy!)).toEqual(["One", "Done.", "Take your time", "Done."]);
    // The message that waited went after the part.
    await until(() => said(computer, here.send!), words => words.length === 6);
    expect(await said(computer, here.send!)).toEqual(["One", "Done.", "Two", "Done.", "Book it", "Done."]);

    // The Host stops just after a part's entries are written, before the merge records them; at start it finds them and only records the mark.
    await say(phone, ids.idle!, "Three");
    const cut = await phoneMerge(phone, computer, { stopBeforeCommit: true });
    await patched(computer.host.profile, "appendImported", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${cut.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    computer = await restart(computer, undefined, waitingGates);
    const state = await until(() => read<any>(computer, `/api/combine/imports/${cut.started.import}`), value => value.state === "committed");
    expect(state.receipt.difference.chats).toMatchObject({ messages: 2, chats: 1 });
    expect(await said(computer, here.idle!)).toEqual(["One", "Done.", "Two", "Done.", "Three", "Done."]);
    expect(marksOf((await stored(computer)).imports[cut.started.import]!.ledger).find(entry => entry.source === itemFor(cut.manifest, ids.idle!).id))
      .toMatchObject({ upTo: itemFor(cut.manifest, ids.idle!).upTo });
    // Review round 1: the device's next turn comes with a pin, and the Host stops as it sets the pin, after the part was recorded with the pin's own entry; at
    // start the part is recorded once, and the pin set.
    await say(phone, ids.idle!, "Four");
    await read(phone, `/api/conversations/${ids.idle}`, "PATCH", { favorite: true });
    const pinned = await phoneMerge(phone, computer, { stopBeforeCommit: true });
    await patched(computer.host, "applyChatChange", async () => { throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${pinned.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    computer = await restart(computer, undefined, waitingGates);
    const settled = await until(() => read<any>(computer, `/api/combine/imports/${pinned.started.import}`), value => value.state === "committed");
    expect([settled.receipt.difference.chats, settled.receipt.difference.updated.chats]).toEqual([{ messages: 2, chats: 1, branches: [], back: [] }, 1]);
    expect((await stored(computer)).imports[pinned.started.import]!.ledger.filter(entry => entry.kind === "chat.append").length).toBe(1);
    expect([(await chats(computer)).find(chat => chat.id === here.idle)!.favorite, await said(computer, here.idle!)])
      .toEqual([true, ["One", "Done.", "Two", "Done.", "Three", "Done.", "Four", "Done."]]);
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
  } finally { answer(); await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H15 (decision 0105, step 4, 4b) Undo of a merge that appended to one chat, branched another and added a third, a fourth appended and continued here since: the appended messages go by a fork of the chat at the entry before them, which takes its place (the longer one hidden, the earlier import pointed at the fork); the branch and the new chat go; the continued one stays; what it took back stays out of the next merge, listed", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-undo");
  try {
    const appended = await chatOn(phone, "Appended", "One"), branched = await chatOn(phone, "Branched", "One"), kept = await chatOn(phone, "Kept", "One");
    const first = await phoneMerge(phone, computer);
    const here = { appended: await chatHere(computer, "Appended"), branched: await chatHere(computer, "Branched"), kept: await chatHere(computer, "Kept") };
    await say(computer, here.branched, "Here");
    for (const id of [appended, branched, kept]) await say(phone, id, "Two");
    await chatOn(phone, "Added", "One");
    const second = await phoneMerge(phone, computer), branch = `Branched (from ${deviceName})`;
    expect(second.receipt.difference.chats).toEqual({ messages: 4, chats: 2, branches: [{ title: "Branched", branch, conversation: await chatHere(computer, branch) }], back: [] });
    expect(second.receipt.added.chats).toBe(1);
    await say(computer, here.kept, "Continued here");
    const plan = await read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", {});
    expect([...plan.removes].sort((a: any, b: any) => a.title.localeCompare(b.title))).toEqual([{ kind: "chat", title: "Added" },
      { kind: "messages", title: "Appended", count: 2 }, { kind: "chat", title: branch }]);
    expect(plan.stays).toEqual([{ kind: "chat", title: "Kept", reason: "continuedHere" }]);
    expect(await read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    // A fork of Appended took its place, with only what came before the part; the longer chat is gone from the list, and where it went is known.
    const fork = await chatHere(computer, "Appended");
    expect([fork !== here.appended, await said(computer, fork), (await send(computer, `/api/conversations/${here.appended}`)).status]).toEqual([true, ["One", "Done."], 404]);
    expect(await read<any>(computer, `/api/combine/forks/${here.appended}`)).toEqual({ conversation: fork });
    const ledger = (await stored(computer)).imports[first.started.import]!.ledger;
    expect(ledger.filter(entry => entry.kind === "chat" && entry.source === itemFor(first.manifest, appended).id).map(entry => entry.conversation)).toEqual([fork]);
    expect(marksOf(ledger).find(entry => entry.source === itemFor(first.manifest, appended).id)).toMatchObject({ conversation: fork });
    expect([await chatsNamed(computer, branch), await chatsNamed(computer, "Added")]).toEqual([[], []]);
    expect(await said(computer, here.kept)).toEqual(["One", "Done.", "Two", "Done.", "Continued here", "Done."]);
    expect(await said(computer, here.branched)).toEqual(["One", "Done.", "Here", "Done."]);
    // The next merge leaves out what the Undo took back, lists it, and has nothing new.
    const next = await phoneMerge(phone, computer);
    expect([next.nothing, next.preview.difference.takenBack.items.map((item: any) => item.title).sort()]).toEqual([true, ["Added", "Appended", "Branched"]]);
    // Asked for again, the messages come back into the fork, the branch and the new chat once more.
    const again = await phoneMerge(phone, computer, { again: true });
    expect(again.receipt.difference.chats).toMatchObject({ messages: 2, chats: 1, branches: [{ title: "Branched", branch }] });
    expect(await said(computer, fork)).toEqual(["One", "Done.", "Two", "Done."]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H15b (decision 0105, step 4, 4b-1 review round 1) Undo of a merge whose part, branch or new chat a later merge only pinned: the later marks go back to the place before it, so the next merge lists what was taken back (not \"nothing new\"), goes on in the fork or branches where the chat was (never from an entry the fork doesn't have, so the import isn't stuck), and Add them again brings the rest back", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-rewind");
  try {
    const ids: Record<string, number> = {}, here: Record<string, number> = {};
    for (const title of ["Kept", "Went on", "Branched"]) ids[title] = await chatOn(phone, title, "One");
    const first = await phoneMerge(phone, computer);
    for (const title of ["Kept", "Went on", "Branched"]) here[title] = await chatHere(computer, title);
    await say(computer, here.Branched!, "Here");
    for (const title of ["Kept", "Went on", "Branched"]) await say(phone, ids[title]!, "Two");
    ids.Added = await chatOn(phone, "Added", "One");
    const second = await phoneMerge(phone, computer);
    expect([second.receipt.added.chats, second.receipt.difference.chats?.messages, second.receipt.difference.chats?.branches.length]).toEqual([1, 4, 1]);
    // A later merge only pins each; then the merge before it is undone.
    for (const id of Object.values(ids)) await read(phone, `/api/conversations/${id}`, "PATCH", { favorite: true });
    const third = await phoneMerge(phone, computer);
    expect(third.receipt.difference.updated.chats).toBe(4);
    expect(await read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    // The later marks: back at the place before the undone merge (none for the chat it brought whole), with what was taken back.
    const marks = marksOf((await stored(computer)).imports[third.started.import]!.ledger), source = (title: string) => itemFor(second.manifest, ids[title]!).id;
    const markFor = (title: string) => marks.find(entry => entry.source === source(title))!;
    for (const title of ["Kept", "Went on", "Branched"]) {
      expect(markFor(title)).toMatchObject({ upTo: itemFor(first.manifest, ids[title]!).upTo, taken: { upTo: itemFor(second.manifest, ids[title]!).upTo, at: expect.any(Number) } });
    }
    expect(markFor("Added")).toMatchObject({ taken: { upTo: itemFor(second.manifest, ids.Added!).upTo } });
    expect(markFor("Added")).not.toHaveProperty("conversation");
    // The device goes on in two of them: one goes on in its fork, the other branches where the chat here was; the two left as they were are listed.
    for (const title of ["Went on", "Branched"]) await say(phone, ids[title]!, "Three");
    const next = await phoneMerge(phone, computer), branch = `Branched (from ${deviceName})`;
    expect(next.preview.difference.takenBack.items.map((item: any) => item.title).sort()).toEqual(["Added", "Kept"]);
    expect(next.receipt.difference.chats).toEqual({ messages: 4, chats: 1, back: [], branches: [{ title: "Branched", branch, conversation: await chatHere(computer, branch) }] });
    const wentOn = (await read<any>(computer, `/api/combine/forks/${here["Went on"]}`)).conversation as number;
    expect(await said(computer, wentOn)).toEqual(["One", "Done.", "Two", "Done.", "Three", "Done."]);
    expect(await said(computer, await chatHere(computer, branch))).toEqual(["One", "Done.", "Two", "Done.", "Three", "Done."]);
    expect(await said(computer, here.Branched!)).toEqual(["One", "Done.", "Here", "Done."]);
    // Add them again: the part into its fork, and the chat brought whole again.
    const again = await phoneMerge(phone, computer, { again: true });
    expect([again.receipt.added.chats, again.receipt.difference.chats]).toEqual([1, { messages: 2, chats: 1, branches: [], back: [] }]);
    const kept = (await read<any>(computer, `/api/combine/forks/${here.Kept}`)).conversation as number;
    expect([await said(computer, kept), (await chatsNamed(computer, "Kept")).map(chat => chat.id)]).toEqual([["One", "Done.", "Two", "Done."], [kept]]);
    expect(await said(computer, await chatHere(computer, "Added"))).toEqual(["One", "Done."]);
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H15c (decision 0105, step 4, 4b-1 review round 2) later marks are rewound to the mark that counts: after Undo of the merge that brought a chat (it stays, it went on) and then of the merge that appended to it, the chat goes on in its fork from where the first merge left it; after Undo of an append and then of the merge that added the chat, it stays out, listed, until asked for again", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-rewound");
  try {
    const undo = async (id: string) => expect(await read<any>(computer, `/api/combine/imports/${id}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    // Brought, appended to, then only pinned. Undo of the first: the chat stays (it went on); then of the append.
    const stays = await chatOn(phone, "Stays", "One");
    const brought = await phoneMerge(phone, computer), staysHere = await chatHere(computer, "Stays");
    await say(phone, stays, "Two");
    const appended = await phoneMerge(phone, computer);
    await read(phone, `/api/conversations/${stays}`, "PATCH", { favorite: true });
    await phoneMerge(phone, computer);
    expect((await read<any>(computer, `/api/combine/imports/${brought.started.import}/undo`, "POST", {})).stays).toEqual([{ kind: "chat", title: "Stays", reason: "continued" }]);
    await undo(brought.started.import);
    await undo(appended.started.import);
    // The device goes on: everything after where the first merge left the chat, into the fork that took its place.
    await say(phone, stays, "Three");
    expect((await phoneMerge(phone, computer)).receipt.difference.chats).toEqual({ messages: 4, chats: 1, branches: [], back: [] });
    const fork = (await read<any>(computer, `/api/combine/forks/${staysHere}`)).conversation as number;
    expect([await said(computer, fork), (await chatsNamed(computer, "Stays")).map(chat => chat.id)]).toEqual([["One", "Done.", "Two", "Done.", "Three", "Done."], [fork]]);
    // Added, appended to, then only pinned. Undo of the append, then of the merge that added the chat: what the device has is what was taken back.
    const out = await chatOn(phone, "Out", "One");
    const added = await phoneMerge(phone, computer);
    await say(phone, out, "Two");
    const more = await phoneMerge(phone, computer);
    await read(phone, `/api/conversations/${out}`, "PATCH", { favorite: true });
    await phoneMerge(phone, computer);
    await undo(more.started.import);
    await undo(added.started.import);
    const next = await phoneMerge(phone, computer);
    expect([next.nothing, next.preview.difference.takenBack.items.map((item: any) => item.title), await chatsNamed(computer, "Out")]).toEqual([true, ["Out"], []]);
    const again = await phoneMerge(phone, computer, { again: true });
    expect([again.receipt.added.chats, await said(computer, await chatHere(computer, "Out"))]).toEqual([1, ["One", "Done.", "Two", "Done."]]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H16 (decision 0105, step 4, 4b) chats brought before 4b and continued on the device are matched once by their messages' times and words: one with a file and one whose reply only ran a step get the rest at the end; one that went on here too gets a branch from the last message they share; one with two turns alike can't be told apart and comes whole as a new chat, once; then nothing is matched again", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-match");
  try {
    const hour = seconds(Date.now() - 3_600_000);
    const map = await importChat(phone, "Map", [person("See the map", hour, ["map.txt"]), reply(hour + 1, { text: "Got it." })], { "map.txt": "Kyoto station" });
    const script = await importChat(phone, "Script", [person("Run it", hour + 10), reply(hour + 11, { source: "print(1)" })]);
    const twice = await importChat(phone, "Twice", [person("Hi", hour + 20), reply(hour + 21, { text: "Hello" }), person("Hi", hour + 20), reply(hour + 21, { text: "Hello" })]);
    const wentOn = await importChat(phone, "Went on", [person("Plan a trip", hour + 30), reply(hour + 31, { text: "Sure." })]);
    // Brought by an app from before 4b: whole, with no mark of where each chat was.
    const before = await phoneMerge(phone, computer, { chats: false });
    expect([before.started.parts, marksOf((await stored(computer)).imports[before.started.import]!.ledger).filter(entry => entry.of === "chat")]).toEqual([undefined, []]);
    const here = { map: await chatHere(computer, "Map"), script: await chatHere(computer, "Script"), twice: await chatHere(computer, "Twice"),
      wentOn: await chatHere(computer, "Went on") };
    for (const id of [map, script, twice, wentOn]) await say(phone, id, "One more");
    await say(computer, here.wentOn, "Here too");
    // Each is estimated from what that import brought, and sent whole, to be matched at the commit.
    const run = await phoneMerge(phone, computer);
    expect(run.preview.difference.chats).toMatchObject({ messages: 8, chats: 4, branches: [] });
    expect(run.preview.difference.chats.items.every((item: any) => item.estimated === true)).toBe(true);
    expect(Object.values(run.started.parts).every((part: any) => part.after === undefined)).toBe(true);
    const branch = `Went on (from ${deviceName})`;
    expect([run.receipt.added.chats, run.receipt.difference.chats]).toEqual([1, { messages: 4, chats: 2, back: [],
      branches: [{ title: "Went on", branch, conversation: await chatHere(computer, branch) }] }]);
    expect(await said(computer, here.map)).toEqual(["See the map", "Got it.", "One more", "Done."]);
    expect(await said(computer, here.script)).toEqual(["Run it", "One more", "Done."]);
    expect(await said(computer, here.wentOn)).toEqual(["Plan a trip", "Sure.", "Here too", "Done."]);
    expect(await said(computer, await chatHere(computer, branch))).toEqual(["Plan a trip", "Sure.", "One more", "Done."]);
    const copies = await chatsNamed(computer, "Twice");
    expect([copies.length, await said(computer, here.twice), await said(computer, copies.find(chat => chat.id !== here.twice)!.id)])
      .toEqual([2, ["Hi", "Hello", "Hi", "Hello"], ["Hi", "Hello", "Hi", "Hello", "One more", "Done."]]);
    // Matched or copied once: each is marked, so the next merge has nothing new and makes no third copy.
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
    expect((await chatsNamed(computer, "Twice")).length).toBe(2);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

/** This iPhone's core's manifest by difference, with where each chat is (`chats`, as a computer that lists chats asks) or without (a 4a computer). */
const manifestOn = (phone: Side, chats: boolean) =>
  read<any>(phone, `/api/combine/package?name=${encodeURIComponent(deviceName)}&kind=iPhone&difference=1${chats ? "&chats=1" : ""}`);

test("Merge by difference OA-H24 (decision 0105, step 4, 4b) This iPhone's core gives a chat by entry: each turn names its last entry; after a place, only the turns since, cut at upTo; a place not in the chat is 409 mark_missing; a chat over 20,000 entries and a fork of it are read whole; the manifest says where each chat is and when its fields changed only with chats=1; a rename is dated", async () => {
  gate(true);
  const phone = await startPhone("own-entries");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip to Kyoto");
    const two = itemFor(await manifestOn(phone, true), trip);
    const notes = await chatOn(phone, "Notes", "Write it down");
    await say(phone, trip, "Add a day in Nara");
    const renamed = Date.now();
    await read(phone, `/api/conversations/${trip}`, "PATCH", { title: "Kyoto trip" });
    const plain = itemFor(await manifestOn(phone, false), trip), item = itemFor(await manifestOn(phone, true), trip);
    for (const field of ["upTo", "turns", "times"]) expect(plain).not.toHaveProperty(field);
    expect([two.turns, item.turns, item.upTo > two.upTo, Object.keys(item.times ?? {}), item.times?.title >= renamed]).toEqual([2, 4, true, ["title"], true]);
    // The chat up to its place: each turn names the last entry its messages came from.
    const whole = unzipped(await partOf(phone, item.id, { upTo: item.upTo }) as Uint8Array);
    expect([whole.turns.map(turn => turn.type), whole.header.upTo, "after" in whole.header]).toEqual([["user", "agent", "user", "agent"], item.upTo, false]);
    expect(whole.turns.every((turn, index) => Number.isSafeInteger(turn.entry) && (index === 0 || turn.entry > whole.turns[index - 1].entry))).toBe(true);
    expect([whole.turns[1].entry, whole.turns[3].entry]).toEqual([two.upTo, item.upTo]);
    // After the earlier place: only the turns since; cut at the third turn's entry, only that turn.
    const since = unzipped(await partOf(phone, item.id, { after: two.upTo, upTo: item.upTo }) as Uint8Array);
    expect([intents(since.turns), since.turns.map(turn => turn.type), since.header.after, since.header.upTo]).toEqual([["Add a day in Nara"], ["user", "agent"], two.upTo, item.upTo]);
    const third = unzipped(await partOf(phone, item.id, { after: two.upTo, upTo: whole.turns[2].entry }) as Uint8Array);
    expect([third.turns.map(turn => turn.type), intents(third.turns)]).toEqual([["user"], ["Add a day in Nara"]]);
    // A place that isn't in this chat (another chat's entry): mark_missing, not a busy chat.
    expect(await partOf(phone, item.id, { after: itemFor(await manifestOn(phone, true), notes).upTo, upTo: item.upTo })).toBe("mark_missing");
    // Asked without a place, today's package: no entries named.
    const today = unzipped(await partOf(phone, item.id) as Uint8Array);
    expect([today.turns.length, today.turns.some(turn => "entry" in turn), "upTo" in today.header]).toEqual([4, false, false]);

    // A chat over 20,000 entries, and a fork of it: by entry, read whole; today's package still has its newest 20,000.
    const day = seconds(Date.now() - 86_400_000);
    const long = await importChat(phone, "Long", Array.from({ length: 20_001 }, (_, index) => person(`Line ${index + 1}`, day + index)));
    const longItem = itemFor(await manifestOn(phone, true), long);
    const turns = async (chat: string, part?: { after?: number; upTo: number }) => intents(readConversationPackage(await partOf(phone, chat, part) as Uint8Array).turns);
    const byEntry = await turns(longItem.id, { upTo: longItem.upTo }), legacy = await turns(longItem.id);
    expect([longItem.turns, byEntry.length, byEntry[0], byEntry.at(-1), legacy.length, legacy[0]]).toEqual([20_001, 20_001, "Line 1", "Line 20001", 20_000, "Line 2"]);
    const fork = (await read<{ id: number }>(phone, `/api/conversations/${long}/branch`, "POST", { entry: longItem.upTo }, 201)).id;
    const forked = await turns(`chat:0:${fork}`, { upTo: longItem.upTo });
    expect([forked.length, forked[0], forked.at(-1)]).toEqual([20_001, "Line 1", "Line 20001"]);
  } finally { await stop(phone); }
}, 300_000);

test("Merge by difference OA-H25 (decision 0105, step 4, 4b) mixed builds: a manifest that doesn't say where its chats are (iPhone build 24, or the core asked without chats=1, as for a 4a computer) merges its chats as today, whole, and the rest by difference; nothing is refused; an app with 4b then marks those chats where they are without sending them, and merges them by difference from then on", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-mixed");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip");
    const sail = await goalOn(phone, { title: "Learn to sail", outcome: "Sail solo" });
    const first = await phoneMerge(phone, computer, { chats: false });
    expect(first.manifest.items.find((entry: any) => entry.kind === "chat")).not.toHaveProperty("upTo");
    expect([first.started.parts, first.receipt.added.chats, first.receipt.added.goals]).toEqual([undefined, 1, 1]);
    await say(phone, trip, "Add a day in Nara");
    await changeGoal(phone, sail.id, { title: "Learn to sail a dinghy" });
    // As today, the chat that changed comes whole once more; the goal, by difference.
    const second = await phoneMerge(phone, computer, { chats: false });
    expect([second.receipt.added.chats, second.receipt.difference.updated]).toEqual([1, { goals: 1, todos: 0 }]);
    expect([(await chatsNamed(computer, "Trip plan")).length, (await goalsOf(computer)).map(goal => goal.title)]).toEqual([2, ["Learn to sail a dinghy"]]);
    // With 4b: unchanged since, the chat is marked where the last merge left it, and not sent.
    const third = await phoneMerge(phone, computer);
    expect([third.nothing, third.preview.difference.quiet, third.started?.chats, third.receipt?.difference.nothing]).toEqual([false, true, [], true]);
    await say(phone, trip, "And Osaka");
    const fourth = await phoneMerge(phone, computer);
    expect([fourth.receipt.difference.chats, (await chatsNamed(computer, "Trip plan")).length]).toEqual([{ messages: 2, chats: 1, branches: [], back: [] }, 2]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H26 (decision 0105, step 4, 4b) an upload that isn't the part the plan asked for is refused (400 part_mismatch); a chat that went on on the device after the preview comes up to the manifest's place, the rest next time; a chat whose place the device lost is reset, survives a restart, and comes whole once, not matched, then by difference; Undo of the merge that reset it lets the earlier marks count again", async () => {
  gate(true);
  let computer = await computerWith();
  const phone = await startPhone("own-parts");
  try {
    const trip = await chatOn(phone, "Trip plan", "Plan a trip to Kyoto");
    await phoneMerge(phone, computer);
    const original = await chatHere(computer, "Trip plan");
    await say(phone, trip, "Add a day in Nara");
    // As the app does, by hand: the plan's part of the chat; then the chat goes on on the device, and uploads that don't fit the plan.
    const manifest = await manifestOn(phone, true), item = itemFor(manifest, trip);
    const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
    const started = await read<any>(computer, "/api/combine/imports", "POST", { preview: preview.preview, keys: [], name: "computer" }, 201);
    const part = started.parts?.[item.id], path = `/api/combine/imports/${started.import}/chats/${encodeURIComponent(item.id)}`;
    expect([part, (await read<any>(computer, `/api/combine/imports/${started.import}`)).parts]).toEqual([{ after: expect.any(Number), upTo: item.upTo }, started.parts]);
    await say(phone, trip, "And Osaka");
    const first = unzipped(await partOf(phone, item.id, part) as Uint8Array).turns[0].entry as number;
    for (const wrong of [await partOf(phone, item.id), await partOf(phone, item.id, { upTo: part.upTo }), await partOf(phone, item.id, { after: part.after, upTo: first })]) {
      const response = await send(computer, path, "PUT", wrong);
      expect([response.status, ((await response.json()) as { code?: string }).code]).toEqual([400, "part_mismatch"]);
    }
    await read(computer, path, "PUT", await partOf(phone, item.id, part));
    await read(computer, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming: [] });
    expect(await said(computer, original)).toEqual(["Plan a trip to Kyoto", "Done.", "Add a day in Nara", "Done."]);
    expect((await phoneMerge(phone, computer)).receipt.difference.chats).toEqual({ messages: 2, chats: 1, branches: [], back: [] });
    expect((await said(computer, original)).slice(4)).toEqual(["And Osaka", "Done."]);

    // After three merges of the chat, the device has lost its place in it (409 mark_missing) and names it lost: the chat here stays, and it's reset.
    await say(phone, trip, "Book the ryokan");
    const lost = await phoneMerge(phone, computer, { lost: [item.id] });
    expect([lost.lost, lost.receipt.difference.chats, (await cardsOf(computer, lost.started.import))[0].notMoved]).toEqual([[item.id], undefined, [{ reason: "chats", count: 1 }]]);
    expect(marksOf((await stored(computer)).imports[lost.started.import]!.ledger).filter(entry => entry.source === item.id))
      .toEqual([{ kind: "mark", source: item.id, of: "chat", reset: true }]);
    expect((await said(computer, original)).length).toBe(6);
    // After a restart the reset still outranks the chat's marks: the next merge brings it whole as a new chat, once, not matched with the one here.
    computer = await restart(computer);
    const whole = await phoneMerge(phone, computer);
    expect([whole.preview.add.items, whole.started.parts]).toEqual([[{ kind: "chat", id: item.id, title: "Trip plan" }],
      { [item.id]: { upTo: itemFor(whole.manifest, trip).upTo } }]);
    const copy = (await chatsNamed(computer, "Trip plan")).find(chat => chat.id !== original)!.id;
    expect(await said(computer, copy)).toEqual(["Plan a trip to Kyoto", "Done.", "Add a day in Nara", "Done.", "And Osaka", "Done.", "Book the ryokan", "Done."]);
    await say(phone, trip, "Pack light");
    const after = await phoneMerge(phone, computer);
    expect([after.receipt.difference.chats, (await chatsNamed(computer, "Trip plan")).length]).toEqual([{ messages: 2, chats: 1, branches: [], back: [] }, 2]);

    // Undo of the two merges since, then of the one that reset the chat: the third merge's mark counts again. What the Undos took back stays out; asked
    // for again, the device's turns since that mark come by difference, into the chat here.
    for (const id of [after.started.import, whole.started.import, lost.started.import]) {
      expect(await read<any>(computer, `/api/combine/imports/${id}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    }
    expect((await chatsNamed(computer, "Trip plan")).map(chat => chat.id)).toEqual([original]);
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
    const again = await phoneMerge(phone, computer, { again: true });
    expect([again.preview.add.items, again.receipt.difference.chats]).toEqual([[], { messages: 4, chats: 1, branches: [], back: [] }]);
    expect([(await said(computer, original)).slice(6), (await chatsNamed(computer, "Trip plan")).length]).toEqual([["Book the ryokan", "Done.", "Pack light", "Done."], 1]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 240_000);

test("Merge by difference OA-H27 (decision 0105, step 4, 4b) cut off: a Host stopped after a branch's fork makes no second branch; an Undo stopped after a chat's fork, after pointing what names the chat at it, and after removing the chat goes on from each at start, with one fork each; the earlier import's ledger and marks name the fork", async () => {
  gate(true);
  let computer = await computerWith();
  const phone = await startPhone("own-cut");
  try {
    const titles = ["Forked", "Pointed", "Retired", "Branched"], ids: Record<string, number> = {}, here: Record<string, number> = {};
    for (const title of titles) ids[title] = await chatOn(phone, title, "One");
    const first = await phoneMerge(phone, computer);
    for (const title of titles) here[title] = await chatHere(computer, title);
    await say(computer, here.Branched!, "Here");
    for (const title of titles) await say(phone, ids[title]!, "Two");
    // The Host stops just after the branch is made; at start the commit finds it by where it came from.
    const run = await phoneMerge(phone, computer, { stopBeforeCommit: true });
    await patched(computer.host.profile, "branchImported", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${run.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    computer = await restart(computer);
    await until(() => read<any>(computer, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
    const branch = `Branched (from ${deviceName})`, branches = await chatsNamed(computer, branch);
    expect([branches.length, await said(computer, branches[0]!.id)]).toEqual([1, ["One", "Done.", "Two", "Done."]]);
    // Undo stops once just after Forked's fork is made, once with Pointed's fork pointed at but the chat still there, and once just after Retired is
    // removed; each time the Host starts again, and the Undo goes on where it stopped.
    const profiles = Object.getPrototypeOf(computer.host.profile) as object, stopped = new Set<string>();
    const stopOnce = (phase: string) => { if (stopped.has(phase)) return; stopped.add(phase); throw new Error("The Host stopped"); };
    await patched(profiles, "forkBack", async (real, self, args) => { const value = await real.apply(self, args); if (args[0] === here.Forked) stopOnce("forked"); return value; },
      () => patched(profiles, "remove", async (real, self, args) => {
        if (args[0] === here.Pointed) stopOnce("pointed");
        const value = await real.apply(self, args);
        if (args[0] === here.Retired) stopOnce("retired");
        return value;
      }, async () => {
        expect((await send(computer, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true })).ok).toBe(false);
        for (let tries = 0; tries < 3; tries++) {
          const count = stopped.size;
          computer = await restart(computer);
          const now = await until(async () => ({ state: (await read<any>(computer, `/api/combine/imports/${run.started.import}`)).state as string, stopped: stopped.size }),
            value => value.state === "undone" || value.stopped > count);
          if (now.state === "undone") break;
        }
      }));
    expect([(await read<any>(computer, `/api/combine/imports/${run.started.import}`)).state, [...stopped].sort()]).toEqual(["undone", ["forked", "pointed", "retired"]]);
    const ledger = (await stored(computer)).imports[first.started.import]!.ledger;
    for (const title of ["Forked", "Pointed", "Retired"]) {
      const named = await chatsNamed(computer, title), fork = named[0]!.id, source = itemFor(first.manifest, ids[title]!).id;
      expect([named.length, fork !== here[title], await said(computer, fork)]).toEqual([1, true, ["One", "Done."]]);
      expect(await read<any>(computer, `/api/combine/forks/${here[title]}`)).toEqual({ conversation: fork });
      expect(ledger.filter(entry => entry.source === source).map(entry => [entry.kind, entry.conversation])).toEqual([["chat", fork], ["mark", fork]]);
    }
    expect(await chatsNamed(computer, branch)).toEqual([]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 240_000);

test("Merge by difference OA-H27 (decision 0105, step 4, 4b) Undos in a row: the later merge's messages, then the earlier one's, each go by a fork of the chat before (followed from the first chat to the last fork); a message sent while an Undo holds a chat goes to its fork; a chat replying here stays, its reply not stopped", async () => {
  gate(true);
  const computer = await computerWith(waitingGates), phone = await startPhone("own-row");
  try {
    const ids: Record<string, number> = {}, here: Record<string, number> = {};
    for (const title of ["Trip plan", "Notes", "Busy"]) ids[title] = await chatOn(phone, title, "One");
    const first = await phoneMerge(phone, computer);
    for (const title of ["Trip plan", "Notes", "Busy"]) { here[title] = await chatHere(computer, title); await say(phone, ids[title]!, "Two"); }
    const second = await phoneMerge(phone, computer);
    await say(phone, ids["Trip plan"]!, "Three");
    const third = await phoneMerge(phone, computer);
    expect(await read<any>(computer, `/api/combine/imports/${third.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    const firstFork = (await read<any>(computer, `/api/combine/forks/${here["Trip plan"]}`, "GET", undefined, 200)).conversation as number;
    expect(await said(computer, firstFork)).toEqual(["One", "Done.", "Two", "Done."]);
    // Busy replies here as the earlier merge is undone; a message sent to Notes while the Undo holds it waits.
    await read(computer, `/api/conversations/${here.Busy}/messages`, "POST", { text: "Take your time", attachments: [], requestId: crypto.randomUUID() }, 202);
    await until(() => read<{ busy: boolean }>(computer, `/api/conversations/${here.Busy}`), view => view.busy);
    const plan = await read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", {});
    expect([[...plan.removes].sort((a: any, b: any) => a.title.localeCompare(b.title)), plan.stays]).toEqual([[{ kind: "messages", title: "Notes", count: 2 },
      { kind: "messages", title: "Trip plan", count: 2 }], [{ kind: "chat", title: "Busy", reason: "continuedHere" }]]);
    // Review round 1: another is sent once the fork has the messages that waited, while the chat is still held, just before it's removed.
    const holding = waitHere(), removing = waitHere();
    const queue = (text: string) => read<any>(computer, `/api/conversations/${here.Notes}/messages`, "POST", { text, attachments: [], queue: crypto.randomUUID() }, 202);
    await patched(computer.host.profile, "forkBack", async (real, self, args) => { if (args[0] === here.Notes) await holding.wait(); return await real.apply(self, args); },
      () => patched(computer.host.profile, "remove", async (real, self, args) => { if (args[0] === here.Notes) await removing.wait(); return await real.apply(self, args); },
        async () => {
          const undoing = read<any>(computer, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true });
          await holding.reached;
          expect(await queue("Book it")).toMatchObject({ queued: {} });
          holding.open();
          await removing.reached;
          expect(await queue("And Nara")).toMatchObject({ queued: {} });
          removing.open();
          expect(await undoing).toMatchObject({ state: "undone" });
        }));
    // Trip plan: a fork of the first fork, followed from the chat the first merge made; the first merge's ledger names it.
    const lastFork = (await read<any>(computer, `/api/combine/forks/${here["Trip plan"]}`)).conversation as number;
    expect([lastFork !== firstFork, await said(computer, lastFork), (await chatsNamed(computer, "Trip plan")).map(chat => chat.id)])
      .toEqual([true, ["One", "Done."], [lastFork]]);
    expect((await stored(computer)).imports[first.started.import]!.ledger.filter(entry => entry.source === itemFor(first.manifest, ids["Trip plan"]!).id)
      .map(entry => entry.conversation)).toEqual([lastFork, lastFork]);
    // The messages sent to Notes went to its fork, in order; neither was dropped with the chat.
    const notesFork = (await read<any>(computer, `/api/combine/forks/${here.Notes}`)).conversation as number;
    await until(() => said(computer, notesFork), words => words.length === 6);
    expect(await said(computer, notesFork)).toEqual(["One", "Done.", "Book it", "Done.", "And Nara", "Done."]);
    // Busy stayed, and its reply wasn't stopped.
    answer();
    await until(() => said(computer, here.Busy!), words => words.length === 6);
    expect(await said(computer, here.Busy!)).toEqual(["One", "Done.", "Two", "Done.", "Take your time", "Done."]);
  } finally { answer(); await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H27b (decision 0105, step 4, 4b-1 review rounds 2 and 3) an Undo cut off once a chat's fork took its place (\"pointed\"), or had Main chat's role and the chat's schedule before \"pointed\" was saved (\"forked\"), that finds the chat busy when it goes on at start, gives the chat its place back: what was pointed at the fork, its schedule too, points at the chat again, the chat keeps Main chat's role and its messages, and the fork goes, or stays an ordinary chat when a message ran in it", async () => {
  gate(true);
  // With the agent's own messages, so Main chat can have a schedule of its own (the morning note's).
  const env = { ...waitingGates, OPENOX_PROACTIVE_MESSAGES: "1" };
  let computer = await openComputer(undefined, env);
  const phone = await startPhone("own-give-back");
  try {
    const main = (await read<{ id: number }>(phone, "/api/conversations/main", "POST", {}, 201)).id;
    await say(phone, main, "Plan my week");
    const notes = await chatOn(phone, "Notes", "One");
    const moved = await phoneMerge(phone, computer);
    const mainHere = (await read<{ id: number }>(computer, "/api/conversations/main")).id!, notesHere = await chatHere(computer, "Notes");
    expect(moved.preview.mode).toBe("move");
    await say(phone, main, "Add yoga on Monday");
    const toMain = await phoneMerge(phone, computer);
    await say(phone, notes, "Two");
    const toNotes = await phoneMerge(phone, computer);
    const profiles = Object.getPrototypeOf(computer.host.profile) as object;
    const busyAtStart = (chat: number, id: string) => patched(profiles, "holdIfFree", async (real, self, args) => args[0] === chat ? undefined : await real.apply(self, args),
      async () => {
        computer = await restart(computer, undefined, env);
        await until(() => read<any>(computer, `/api/combine/imports/${id}`), value => value.state === "undone");
      });

    // "pointed": the Host stops as it removes Notes, after the fork took its place and a message that waited for Notes ran there.
    const holding = waitHere();
    await patched(computer.host.profile, "forkBack", async (real, self, args) => { if (args[0] === notesHere) await holding.wait(); return await real.apply(self, args); },
      () => patched(computer.host.profile, "remove", async (real, self, args) => { if (args[0] === notesHere) throw new Error("The Host stopped"); return await real.apply(self, args); },
        async () => {
          const undoing = send(computer, `/api/combine/imports/${toNotes.started.import}/undo`, "POST", { confirm: true });
          expect(await Promise.race([holding.reached.then(() => "held"), undoing.then(() => "done")])).toBe("held");
          expect(await read<any>(computer, `/api/conversations/${notesHere}/messages`, "POST", { text: "Book it", attachments: [], queue: crypto.randomUUID() }, 202))
            .toMatchObject({ queued: {} });
          holding.open();
          expect((await undoing).ok).toBe(false);
        }));
    const notesFork = (await read<any>(computer, `/api/combine/forks/${notesHere}`)).conversation as number;
    await until(() => said(computer, notesFork), words => words.length === 4);
    await busyAtStart(notesHere, toNotes.started.import);
    const notesSource = itemFor(toNotes.manifest, notes).id;
    expect([await read<any>(computer, `/api/combine/forks/${notesHere}`), await said(computer, notesHere), await said(computer, notesFork)])
      .toEqual([{ conversation: null }, ["One", "Done.", "Two", "Done."], ["One", "Done.", "Book it", "Done."]]);
    expect(await computer.host.profile.undoFork(toNotes.started.import, notesSource)).toBeNull();
    expect((await stored(computer)).imports[moved.started.import]!.ledger.filter(entry => entry.source === notesSource).map(entry => entry.conversation))
      .toEqual([notesHere, notesHere]);

    // "forked" (review round 3): Main chat has the morning note's schedule, due in twelve hours. The Host stops once `replaced` has moved it to the fork,
    // which has Main chat's role by then, before "pointed" is saved.
    const later = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.now() + 12 * 3_600_000);
    expect((await read<any>(computer, "/api/routines/morning-note", "PUT", { enabled: true, time: later })).conversationId).toBe(mainHere);
    const noteIn = async () => (await read<{ routines: { kind: string; conversationId: number | null }[] }>(computer, "/api/routines")).routines
      .find(routine => routine.kind === "morning-note")!.conversationId;
    const mainSource = itemFor(toMain.manifest, main).id;
    await patched(computer.host.profile, "replaced", async (real, self, args) => {
      const value = await real.apply(self, args);
      if (args[0] === mainHere) throw new Error("The Host stopped");
      return value;
    }, async () => expect((await send(computer, `/api/combine/imports/${toMain.started.import}/undo`, "POST", { confirm: true })).ok).toBe(false));
    const mainFork = (await read<{ id: number }>(computer, "/api/conversations/main")).id!;
    expect([mainFork !== mainHere, await noteIn(), (await stored(computer)).imports[toMain.started.import]!.journal.rollback.forks[mainSource].phase])
      .toEqual([true, mainFork, "forked"]);
    await busyAtStart(mainHere, toMain.started.import);
    expect([(await read<{ id: number }>(computer, "/api/conversations/main")).id, (await chats(computer)).filter(chat => chat.mainChat).map(chat => chat.id),
      await said(computer, mainHere), await read<any>(computer, `/api/combine/forks/${mainHere}`), await noteIn()])
      .toEqual([mainHere, [mainHere], ["Plan my week", "Done.", "Add yoga on Monday", "Done."], { conversation: null }, mainHere]);
    expect(await computer.host.profile.undoFork(toMain.started.import, mainSource)).toBeNull();
  } finally { await stop(phone); await closeComputer(computer); delete process.env.OPENOX_PROACTIVE_MESSAGES; }
}, 240_000);

test("Merge by difference OA-H27c (decision 0105, step 4, 4b-1 review round 4) an Undo cut off once a chat's fork took its place (\"pointed\"), or once the fork was made (\"forked\"), whose fork is deleted here meanwhile: going on, it keeps the chat whole, with its part, rather than removing it for good with nothing reading its history, and what was pointed at the fork names the chat again", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-fork-gone");
  try {
    const titles = ["Pointed", "Forked"], ids: Record<string, number> = {}, here: Record<string, number> = {};
    for (const title of titles) ids[title] = await chatOn(phone, title, "One");
    const first = await phoneMerge(phone, computer);
    for (const title of titles) here[title] = await chatHere(computer, title);
    const appended: Record<string, Awaited<ReturnType<typeof phoneMerge>>> = {};
    for (const title of titles) { await say(phone, ids[title]!, "Two"); appended[title] = await phoneMerge(phone, computer); }
    for (const [title, phase, stopAt] of [["Pointed", "pointed", "remove"], ["Forked", "forked", "replaced"]] as const) {
      const chat = here[title]!, id = appended[title]!.started.import, source = itemFor(appended[title]!.manifest, ids[title]!).id;
      // The Host stops at that phase. The fork is a second chat of that name here, and the person deletes it.
      await patched(computer.host.profile, stopAt, async (real, self, args) => { if (args[0] === chat) throw new Error("The Host stopped"); return await real.apply(self, args); },
        async () => expect((await send(computer, `/api/combine/imports/${id}/undo`, "POST", { confirm: true })).ok).toBe(false));
      const fork = (await stored(computer)).imports[id]!.journal.rollback.forks[source];
      expect([fork.phase, (await chatsNamed(computer, title)).map(item => item.id).sort((a, b) => a - b)]).toEqual([phase, [chat, fork.to].sort((a, b) => a - b)]);
      await read(computer, `/api/conversations/${fork.to}`, "DELETE");
      // The Undo goes on: the chat keeps its place and its part, and says so.
      const undone = await read<{ state: string; kept: { kind: string; title: string }[] }>(computer, `/api/combine/imports/${id}/undo`, "POST", { confirm: true });
      expect([undone.state, undone.kept.map(item => [item.kind, item.title])]).toEqual(["undone", [["chat", title]]]);
      expect([await said(computer, chat), (await chatsNamed(computer, title)).map(item => item.id), await read<any>(computer, `/api/combine/forks/${chat}`)])
        .toEqual([["One", "Done.", "Two", "Done."], [chat], { conversation: null }]);
      const imports = (await stored(computer)).imports, rollback = imports[id]!.journal.rollback;
      expect([rollback.forks?.[source], rollback.took ?? []]).toEqual([undefined, []]);
      expect(imports[first.started.import]!.ledger.filter(entry => entry.source === itemFor(first.manifest, ids[title]!).id).map(entry => [entry.kind, entry.conversation]))
        .toEqual([["chat", chat], ["mark", chat]]);
    }
  } finally { await stop(phone); await closeComputer(computer); }
}, 240_000);

test("Merge by difference OA-H28 (decision 0105, step 4, 4b) Main chat brought with Move: the card after its messages isn't the chat going on, so the next part is appended, not branched; Undo of that part after a goals-only merge added its card makes a fork that is Main chat, with the later card and its fields' times, so a device's change older than one here stays out", async () => {
  gate(true);
  const computer = await openComputer(undefined, differenceGates), phone = await startPhone("own-main");
  try {
    const main = (await read<{ id: number }>(phone, "/api/conversations/main", "POST", {}, 201)).id;
    await say(phone, main, "Plan my week");
    const moved = await phoneMerge(phone, computer);
    const mainHere = (await read<{ id: number }>(computer, "/api/conversations/main")).id!;
    expect([moved.preview.mode, await said(computer, mainHere), (await cardsOf(computer, moved.started.import)).length]).toEqual(["move", ["Plan my week", "Done."], 1]);
    await say(phone, main, "Add yoga on Monday");
    const appended = await phoneMerge(phone, computer);
    expect([appended.receipt.difference.chats, await said(computer, mainHere)]).toEqual([{ messages: 2, chats: 1, branches: [], back: [] },
      ["Plan my week", "Done.", "Add yoga on Monday", "Done."]]);
    // A goals-only merge adds its card after the part. The device turns Main chat's recall off; later, here, it goes off and on again.
    await goalOn(phone, { title: "Run a 10k", outcome: "Under an hour" });
    const goals = await phoneMerge(phone, computer);
    expect([goals.receipt.added.goals, goals.receipt.difference.chats]).toEqual([1, undefined]);
    await read(phone, `/api/conversations/${main}`, "PATCH", { recall: false });
    await Bun.sleep(300);
    for (const recall of [false, true]) await read(computer, `/api/conversations/${mainHere}`, "PATCH", { recall });
    // Undo of the part: the fork is Main chat, without the part, with the goals-only merge's card.
    expect((await read<any>(computer, `/api/combine/imports/${appended.started.import}/undo`, "POST", {})).removes).toEqual([{ kind: "messages", title: "", count: 2 }]);
    expect(await read<any>(computer, `/api/combine/imports/${appended.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    const fork = (await read<{ id: number }>(computer, "/api/conversations/main")).id!;
    expect([fork !== mainHere, (await read<any>(computer, `/api/combine/forks/${mainHere}`)).conversation, await said(computer, fork)])
      .toEqual([true, fork, ["Plan my week", "Done."]]);
    expect([(await cardsOf(computer, moved.started.import)).length, (await cardsOf(computer, goals.started.import)).length]).toEqual([1, 1]);
    // The device's change to recall was before the one here: it stays out (the fork has the chat's times), while the part comes again, as the chat
    // changed on the device since.
    const after = await phoneMerge(phone, computer);
    expect([after.receipt.difference.chats, after.receipt.difference.updated]).toEqual([{ messages: 2, chats: 1, branches: [], back: [] }, { goals: 0, todos: 0 }]);
    const listed = (await chats(computer)).find(chat => chat.id === fork)!;
    expect([listed.mainChat, (listed as { recallOff?: true }).recallOff, await said(computer, fork)]).toEqual([true, undefined,
      ["Plan my week", "Done.", "Add yoga on Monday", "Done."]]);
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H30 (decision 0117, step 4, 4d) an away import's receipt says what became of each of the away space's items (`items`): brought (the chat, a memory line for its two folded lines, the goals, one found here with other notes, which gets the away space's new lines here, one found at the preview but renamed here before the commit, which comes as a new goal, and the to-do that fits), already (a line here), and left, each with why (a line too long to suggest; a to-do the full store can't take; a to-do found here whose notes, the away space's lines added, would be too long, which stays as it is here and reminds here), the reminders of the to-dos left with the phone; the receipt stays with the import through Undo, which takes the notes back; with the gate off, no `items` and the notes as today", async () => {
  gate(true);
  const away = await startPhone("away-kept", { computer: "Studio Mac", machine: "mac", cause: "asleep", since: at(-2) });
  const computer = await computerWith();
  let off: Running | undefined;
  try {
    // The away space as its agent left it: the chat; memory (two lines that fold into one source, one the computer has, one too long to suggest); goals
    // (one new, one the computer has with other notes, one the computer has as it is); two new to-dos with reminders, and one the computer has at the same
    // time, with notes that can't be combined with its own (too long together).
    const chat = (await read<{ id: number }>(away, "/api/conversations", "POST", {})).id;
    await read(away, `/api/conversations/${chat}`, "PATCH", { title: "While your Mac was asleep · Dec 15" });
    await say(away, chat, "What should I cook tonight?");
    const long = `Remember ${"this ".repeat(220)}`.trim();
    await setMemory(away, `# Memory\n\n- Likes spicy food\n- likes  SPICY food\n- Works at Acme\n- ${long}\n`);
    const run10k = await goalOn(away, { title: "Run a 10k", outcome: "Under an hour" });
    const sail = (await read<{ goal: Goal }>(away, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo", notes: "Bring a hat\nPack sunscreen" }, 201,
      { "idempotency-key": crypto.randomUUID() })).goal;
    const books = await goalOn(away, { title: "Read more", outcome: "12 books" });
    const tomatoes = await todoOn(away, { title: "Buy tomatoes", dueAt: at(5) }), plumber = await todoOn(away, { title: "Call the plumber", dueAt: at(6) });
    const due = at(7), watering = { title: "Water the plants", dueAt: due, timeZone: zone };
    const water = (await read<{ todo: Todo }>(away, "/api/todos", "POST", { ...watering, notes: `Use the blue can, ${"slowly ".repeat(850).trim()}` }, 201,
      { "idempotency-key": crypto.randomUUID() })).todo;
    // The computer: the sailing goal with notes of its own, the reading goal, the watering to-do with notes of its own, and room for one more to-do.
    await read(computer, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo", notes: "Bring a hat" }, 201, { "idempotency-key": crypto.randomUUID() });
    const reading = (await read<{ goal: Goal }>(computer, "/api/goals", "POST", { title: "Read more", outcome: "12 books" }, 201,
      { "idempotency-key": crypto.randomUUID() })).goal;
    const wateringHere = `Ask the neighbour, ${"kindly ".repeat(850).trim()}`;
    await read(computer, "/api/todos", "POST", { ...watering, notes: wateringHere }, 201, { "idempotency-key": crypto.randomUUID() });
    for (let n = 0; n < 498; n++) await computer.host.profile.todos.create({ title: `Chore ${n}` }, `chore-${n}`);
    // As the app does it: the preview finds the line, both goals and the watering to-do here; then the reading goal is renamed here, before the commit.
    const run = await combine(away, computer, { stopBeforeCommit: true });
    expect([run.preview.away, run.preview.already.count]).toEqual([true, 4]);
    await changeGoal(computer, reading.id, { title: "Read more books" });
    const held = await read<{ upcoming: string[] }>(away, "/api/combine/package/reminders", "POST", { action: "hold", ids: run.reminders });
    const receipt = await read<any>(computer, `/api/combine/imports/${run.started.import}/commit`, "POST", { upcoming: held.upcoming });
    expect(Object.keys(receipt.items ?? {}).sort()).toEqual(["already", "brought", "left"]);
    const items = receipt.items as { brought: string[]; already: string[]; left: { source: string; why: string }[] };
    const chatItem = (run.manifest.items as any[]).find(item => item.kind === "chat").id as string;
    const fitted = items.brought.find(source => source.startsWith("todo:"))!, other = [`todo:${tomatoes.id}`, `todo:${plumber.id}`].find(source => source !== fitted)!;
    expect([`todo:${tomatoes.id}`, `todo:${plumber.id}`]).toContain(fitted);
    expect([...items.brought].sort()).toEqual([chatItem, memoryID("Likes spicy food"), `goal:${run10k.id}`, `goal:${sail.id}`, `goal:${books.id}`, fitted].sort());
    expect(items.already).toEqual([memoryID("Works at Acme")]);
    const bySource = (a: { source: string }, b: { source: string }) => a.source < b.source ? -1 : 1;
    expect([...items.left].sort(bySource)).toEqual([{ source: memoryID(long), why: "long" }, { source: other, why: "full" }, { source: `todo:${water.id}`, why: "long" }]
      .sort(bySource));
    // The to-dos left keep their reminders with the phone; the one that fit is the computer's. (The app gives back only the full store's: the watering
    // to-do's stays held, as the one here reminds; OA-22 sees it.)
    expect({ taken: receipt.reminders.taken, left: [...receipt.reminders.left].sort() }).toEqual({ taken: [fitted.slice("todo:".length)],
      left: [other.slice("todo:".length), water.id].sort() });
    const wateringThere = (await todosOf(computer)).find(todo => todo.title === "Water the plants")!;
    expect([wateringThere.notes, wateringThere.reminder]).toEqual([wateringHere, "pending"]);
    // The sailing goal here has the away space's new line at the end of its notes; the reading goal came as a new one; the folded lines are one suggestion.
    expect((await goalNamed(computer, "Learn to sail")).notes).toBe("Bring a hat\nPack sunscreen");
    expect((await goalsOf(computer)).map(goal => goal.title).sort()).toEqual(["Learn to sail", "Read more", "Read more books", "Run a 10k"]);
    expect((await lines(computer)).filter(line => line.status === "pending" || line.status === "needs_review")
      .map(line => line.data.text?.replace(/\s+/g, " ").toLowerCase())).toEqual(["likes spicy food"]);
    // The receipt is kept with the import, and an Undo doesn't change it; the Undo takes the notes back.
    expect((await read<any>(computer, `/api/combine/imports/${run.started.import}`)).receipt.items).toEqual(items);
    expect(await read<any>(computer, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    expect((await read<any>(computer, `/api/combine/imports/${run.started.import}`)).receipt.items).toEqual(items);
    expect((await goalNamed(computer, "Learn to sail")).notes).toBe("Bring a hat");
    // As 4d's app does it: only the full store's to-do gets its reminder back on the phone.
    const full = items.left.filter(entry => entry.why === "full" && entry.source.startsWith("todo:")).map(entry => entry.source.slice("todo:".length));
    await read(away, "/api/combine/package/reminders", "POST", { action: "release", ids: full });
    expect([await sendsHere(away, other.slice("todo:".length)), await sendsHere(away, water.id)]).toEqual([true, false]);
    // With the gate off: no `items`, and a goal found here keeps its own notes, as today.
    gate(false);
    off = await computerWith(gates);
    await read(off, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo", notes: "Bring a hat" }, 201, { "idempotency-key": crypto.randomUUID() });
    const plain = await combine(away, off);
    expect(plain.receipt).not.toHaveProperty("items");
    expect((await read<any>(off, `/api/combine/imports/${plain.started.import}`)).receipt).not.toHaveProperty("items");
    expect((await goalNamed(off, "Learn to sail")).notes).toBe("Bring a hat");
  } finally {
    gate(true);
    await stop(away);
    await closeComputer(computer);
    if (off) await closeComputer(off);
  }
}, 180_000);

test("Merge by difference OA-H30 (decision 0117, step 4, 4d) an away core tidies its memory after a return: every line of each source the computer took goes, whole (both lines folded into one source), while the memory is the revision the app sent; asked again with nothing of them left, it's done; a line of them written since is refused (409 memory_changed) and nothing goes; This iPhone's own core, and an away core without the gate, don't take it", async () => {
  gate(true);
  const away = await startPhone("away-tidy", { computer: "Studio Mac", machine: "mac", cause: "asleep", since: at(-2) }), thisPhone = await startPhone("own-tidy");
  gate(false);
  const plain = await startPhone("away-plain", { computer: "Studio Mac", machine: "mac", cause: "asleep", since: at(-2) });
  gate(true);
  try {
    const memory = "# Memory\n\n- Likes spicy food\n- likes  SPICY food\n- Works at Acme\n- Has a cat\n";
    const revision = async (side: Side) => (await read<{ memory: { revision: string } }>(side, "/api/review")).memory.revision;
    const tidy = (side: Side, body: unknown) => send(side, "/api/combine/package/memory", "POST", body);
    await setMemory(away, memory);
    const sent = await revision(away), sources = [memoryID("Likes spicy food"), memoryID("Works at Acme")];
    expect(await (await tidy(away, { sources, revision: sent })).json()).toMatchObject({ removed: 3 });
    expect(await memoryText(away)).toBe("# Memory\n\n- Has a cat\n");
    // Asked again (its answer lost): nothing of those sources is left, so it's done.
    expect(await (await tidy(away, { sources, revision: sent })).json()).toMatchObject({ removed: 0 });
    // A line of one of them written since: the memory isn't the one sent, so nothing goes.
    await setMemory(away, "# Memory\n\n- Has a cat\n- Works at  ACME\n");
    const refused = await tidy(away, { sources, revision: sent });
    expect([refused.status, ((await refused.json()) as { code?: string }).code]).toEqual([409, "memory_changed"]);
    expect(await memoryText(away)).toBe("# Memory\n\n- Has a cat\n- Works at  ACME\n");
    for (const side of [thisPhone, plain]) {
      await setMemory(side, memory);
      expect((await tidy(side, { sources, revision: await revision(side) })).status).toBe(404);
      expect(await memoryText(side)).toBe(memory);
    }
  } finally { await stop(away); await stop(thisPhone); await stop(plain); }
}, 90_000);

test("Merge by difference OA-H30 (decision 0117, step 4, 4d) a to-do kept in an away space after its chat was tidied away reminds with its own page (a Remind me instead's too); while its chat is there, on This iPhone's own core, and without the gate, its reminder opens the chat (or its check) as today", async () => {
  gate(true);
  const computer = await computerWith(), phoneHost = process.env.OPENOX_PHONE_HOST;
  try {
    // The reminder list a core hands the app (host.ts says whether it's an away space's), read here from a profile with a chat and two of its to-dos, as a
    // phone's core reads it (OPENOX_PHONE_HOST).
    process.env.OPENOX_PHONE_HOST = "1";
    const { deviceReminderList } = await import("../../../../../apps/linux/src/vm/phone");
    const profile = computer.host.profile, chat = (await read<{ id: number }>(computer, "/api/conversations", "POST", {})).id;
    const make = async (title: string, hours: number) => (await profile.todos.create({ title, dueAt: at(hours), timeZone: zone }, crypto.randomUUID(), { conversationId: chat })).todo;
    const plain = await make("Buy tomatoes", 5), run = await make("Check the oven", 6);
    const settings = { ...computer.host.settings, phoneRunReminders: [run.id] };
    const urls = async (awaySpace: boolean) => Object.fromEntries((await deviceReminderList(profile, settings, Date.now(), awaySpace)).map(item => [item.id, item.url]));
    const today = { [plain.id]: `#/c/${chat}`, [run.id]: `#/reminder/${run.id}` };
    expect(await urls(true)).toEqual(today);
    await read(computer, `/api/conversations/${chat}`, "DELETE");
    expect(await urls(true)).toEqual({ [plain.id]: `#/todos/${plain.id}`, [run.id]: `#/todos/${run.id}` });
    expect(await urls(false)).toEqual(today);
    gate(false);
    expect(await urls(true)).toEqual(today);
  } finally {
    gate(true);
    if (phoneHost === undefined) delete process.env.OPENOX_PHONE_HOST; else process.env.OPENOX_PHONE_HOST = phoneHost;
    await closeComputer(computer);
  }
}, 60_000);

/** Decision 0105 (step 4, 4c): one of the device's own skills as it has it (no services), its item in a manifest, and the kinds a 4c app names when the
 * computer lists them all. */
type DeviceSkill = { description: string; instructions: string; resources?: Record<string, string> };
const deviceSkill = (name: string, skill: DeviceSkill) => ({ name, description: skill.description, instructions: skill.instructions, services: [] as string[],
  resources: skill.resources ?? {} });
const skillItem = (name: string, skill: DeviceSkill) => ({ kind: "skill", id: `skill:${name}`, fingerprint: skillFingerprint(deviceSkill(name, skill)), name,
  description: skill.description, enabled: true });
const allKinds = ["memory", "goals", "todos", "chats", "skills", "identity"];
/** A merge back with the device's skills, as the app makes it: the preview, the import, each skill it asks for sent as the device sends it (its package),
 * then the commit. */
/** A manifest as the app sends it: `merges` only to a computer that lists the person's skills or the agent (one from before 4c would refuse it). */
async function asSent(computer: Side, manifest: any) {
  const lists = (await read<{ difference?: string[] }>(computer, "/api/combine")).difference ?? [];
  return manifest.merges && !lists.includes("skills") && !lists.includes("identity") ? { ...manifest, merges: undefined } : manifest;
}
async function skillMerge(computer: Side, manifest: any, skills: Record<string, DeviceSkill>, options: { again?: true; stopBeforeCommit?: true } = {}) {
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest: await asSent(computer, manifest) });
  const started = await read<{ import: string; skills: string[] }>(computer, "/api/combine/imports", "POST",
    { preview: preview.preview, keys: [], name: "computer", ...options.again ? { again: true } : {} }, 201);
  for (const item of started.skills) {
    const name = item.slice("skill:".length);
    await read(computer, `/api/combine/imports/${started.import}/skills/${encodeURIComponent(item)}`, "PUT", encodeSkillPackage(deviceSkill(name, skills[name]!)));
  }
  if (options.stopBeforeCommit) return { preview, started, receipt: undefined as any };
  return { preview, started, receipt: await read<any>(computer, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming: [] }) };
}
/** A folder of a computer's Profile as its files are (a skill's, or its files kept from before an update), each file's text; undefined when it's gone. */
async function filesOf(side: Running, folder: string): Promise<Record<string, string> | undefined> {
  const profile = side.host.profile, files: Record<string, string> = {};
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await profile.listFiles(relative ? `${folder}/${relative}` : folder)) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.kind === "directory") await walk(path);
      else files[path] = await (await profile.openFile(entry.path)).file.text();
    }
  };
  try { await walk(""); return files; } catch { return undefined; }
}
const skillHere = (side: Side, name: string) => read<{ instructions: string; enabled: boolean; revision: string; description: string }>(side, `/api/skills/${name}`);
/** The Skills editor's save, as the page makes it. */
async function editSkill(side: Side, name: string, instructions: string) {
  const skill = await skillHere(side, name);
  await read(side, `/api/skills/${name}`, "PUT", { description: skill.description, instructions, revision: skill.revision });
}
const packing = (instructions: string, resources?: Record<string, string>): DeviceSkill => ({ description: "Use when packing for a trip.", instructions,
  ...resources ? { resources } : {} });

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) a skill brought before 4c and changed only on the device updates the skill here: its steps and resources as the device's (one changed, one removed, one added), its learned.json and its on/off state this computer's, its files from before kept as Profile content with the import; Undo brings the earlier steps back (the same learned.json and state) and drops them; what it took back stays out, listed, until asked for again", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const v1 = packing("1. Lay out clothes.\n2. Run scripts/pack.js.", { "scripts/pack.js": "return 'v1';", "references/list.md": "- socks",
      "references/learned.json": "{\"device\":1}" });
    // Brought before 4c: a merge by difference from an app that names no `merges` adds it, as today.
    const first = await skillMerge(computer, ownManifest([skillItem("packing", v1)]), { packing: v1 });
    expect(first.receipt.added.skills).toBe(1);
    expect(marksOf((await stored(computer)).imports[first.started.import]!.ledger).some(entry => entry.source === "skill:packing")).toBe(false);
    // Here since: the skill turned off, and its learned.json this computer's own.
    await read(computer, "/api/skills/packing/enabled", "PUT", { enabled: false });
    await computer.host.profile.writeFile("skills/packing/references/learned.json", "{\"computer\":1}");
    const before = await filesOf(computer, "skills/packing");
    // On the device since: new steps, the script changed, a reference removed and another added, its own learned.json changed.
    const v2 = packing("1. Lay out clothes.\n2. Run scripts/pack.js twice.", { "scripts/pack.js": "return 'v2';", "references/extra.md": "- charger",
      "references/learned.json": "{\"device\":2}" });
    const manifest = ownManifest([skillItem("packing", v2)], { merges: allKinds });
    const merged = await skillMerge(computer, manifest, { packing: v2 });
    expect(merged.preview.difference.update).toMatchObject({ skills: 1, items: [{ kind: "skill", id: "skill:packing", title: "packing" }] });
    expect([merged.preview.add.skills, merged.started.skills, merged.receipt.added.skills]).toEqual([0, ["skill:packing"], 0]);
    expect(merged.receipt.difference.updated).toEqual({ goals: 0, todos: 0, skills: 1 });
    const after = await filesOf(computer, "skills/packing");
    expect(Object.keys(after!).sort()).toEqual(["SKILL.md", "references/extra.md", "references/learned.json", "scripts/pack.js"]);
    expect([after!["scripts/pack.js"], after!["references/learned.json"], (await skillHere(computer, "packing")).instructions])
      .toEqual(["return 'v2';", "{\"computer\":1}", v2.instructions]);
    expect((await skillsOf(computer)).find(skill => skill.name === "packing")!.enabled).toBe(false);
    // Its files from before: all but its learned.json, as Profile content with the import.
    const image = `combine/before/${merged.started.import}/packing`;
    expect(await filesOf(computer, image)).toEqual(Object.fromEntries(Object.entries(before!).filter(([path]) => path !== "references/learned.json")));
    const ledger = (await stored(computer)).imports[merged.started.import]!.ledger, fingerprint = skillItem("packing", v2).fingerprint;
    expect(ledger.find(entry => entry.kind === "skill.update")).toEqual({ kind: "skill.update", source: "skill:packing", name: "packing", image,
      before: skillItem("packing", v1).fingerprint, after: fingerprint });
    expect(marksOf(ledger).find(entry => entry.source === "skill:packing")).toMatchObject({ of: "skill", id: "packing", digest: { device: fingerprint, here: fingerprint } });
    // At once again: nothing new.
    await nothingNew(computer, manifest);
    // Undo: its list says what comes back; then the earlier steps and resources, the learned.json and state as they are now, and the files from before gone.
    const plan = await read<any>(computer, `/api/combine/imports/${merged.started.import}/undo`, "POST", {});
    expect([plan.removes, plan.stays]).toEqual([[{ kind: "skillSteps", title: "packing" }], []]);
    expect(await read<any>(computer, `/api/combine/imports/${merged.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    expect(await filesOf(computer, "skills/packing")).toEqual(before);
    expect((await skillsOf(computer)).find(skill => skill.name === "packing")!.enabled).toBe(false);
    expect(await filesOf(computer, image)).toBeUndefined();
    expect((await stored(computer)).imports[merged.started.import]!.journal.rollback.took).toEqual(["skill:packing"]);
    // Taken back: it stays out, listed, until asked for again.
    const out = await nothingNew(computer, manifest);
    expect(out.difference.takenBack.items).toEqual([{ kind: "skill", id: "skill:packing", title: "packing" }]);
    const again = await skillMerge(computer, manifest, { packing: v2 }, { again: true });
    expect([again.receipt.difference.updated.skills, (await skillHere(computer, "packing")).instructions]).toEqual([1, v2.instructions]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) a skill changed on both sides comes as a copy, `{name}-from-{device}` (the next free name when that's taken), and the next merge updates the copy; one with a bundled skill's steps (kept once, as the bundled one) is added beside it when changed, the bundled one never replaced; one edited here between the preview and the commit, in its steps or a resource only, keeps the edit and the device's comes as a copy; one deleted here stays deleted, listed once; one brought before 4c and edited here, then changed on the device, comes as a copy too (counted from what that merge saved)", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    const v1 = packing("Lay out clothes.");
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    // The name a copy would take is in use here already.
    await makeSkill(computer, "packing-from-iphone", "Use when packing light.", "One bag only.");
    // Changed here, and on the device.
    await editSkill(computer, "packing", "Lay out clothes. Weigh the bag.");
    const v2 = packing("Lay out clothes. Roll them.");
    const both = await skillMerge(computer, ownManifest([skillItem("packing", v2)], { merges: allKinds }), { packing: v2 });
    expect(both.preview.add.items).toEqual([{ kind: "skill", id: "skill:packing", title: "packing", as: "packing-from-iphone-2", changed: true }]);
    expect([both.preview.difference.update.skills, both.receipt.added.skills]).toEqual([undefined, 1]);
    expect([(await skillHere(computer, "packing")).instructions, (await skillHere(computer, "packing-from-iphone-2")).instructions,
      (await skillHere(computer, "packing-from-iphone")).instructions]).toEqual(["Lay out clothes. Weigh the bag.", v2.instructions, "One bag only."]);
    // The mark went to the copy: the device's next change updates it, and the skill here stays as it was edited.
    const v3 = packing("Lay out clothes. Roll them. Shoes last.");
    const next = await skillMerge(computer, ownManifest([skillItem("packing", v3)], { merges: allKinds }), { packing: v3 });
    expect([next.receipt.difference.updated.skills, (await skillHere(computer, "packing-from-iphone-2")).instructions,
      (await skillHere(computer, "packing")).instructions]).toEqual([1, v3.instructions, "Lay out clothes. Weigh the bag."]);

    // A copy of a bundled skill (its steps exactly): kept once, as the bundled one. Changed on the device, it's added beside it; the bundled one stays.
    const bundled = bundledSkills.find(skill => skill.name === "visualize")!;
    const charts: DeviceSkill = { description: bundled.description, instructions: bundled.instructions, resources: { ...bundled.resources } };
    const found = await skillMerge(computer, ownManifest([skillItem("packing", v3), skillItem("my-charts", charts)], { merges: allKinds }), { "my-charts": charts });
    expect([found.preview.add.skills, found.receipt.added.skills]).toEqual([0, 0]);
    expect(marksOf((await stored(computer)).imports[found.started.import]!.ledger).find(entry => entry.source === "skill:my-charts")).toMatchObject({ id: "visualize" });
    const charts2: DeviceSkill = { ...charts, instructions: `${bundled.instructions}\n\nAlways add a legend.` };
    const beside = await skillMerge(computer, ownManifest([skillItem("packing", v3), skillItem("my-charts", charts2)], { merges: allKinds }), { "my-charts": charts2 });
    expect(beside.preview.add.items).toEqual([{ kind: "skill", id: "skill:my-charts", title: "my-charts" }]);
    expect([(await skillHere(computer, "my-charts")).instructions, (await skillHere(computer, "visualize")).instructions]).toEqual([charts2.instructions, bundled.instructions]);

    // Edited here between the preview and the commit, in its steps: the edit stays, and the device's version comes as a copy, where its mark goes.
    const v4 = packing("Lay out clothes. Roll them. Shoes last. Snacks.");
    const steps = await skillMerge(computer, ownManifest([skillItem("packing", v4), skillItem("my-charts", charts2)], { merges: allKinds }), { packing: v4 },
      { stopBeforeCommit: true });
    expect(steps.preview.difference.update.skills).toBe(1);
    await editSkill(computer, "packing-from-iphone-2", `${v3.instructions} Edited here.`);
    const kept = await read<any>(computer, `/api/combine/imports/${steps.started.import}/commit`, "POST", { upcoming: [] });
    expect([kept.added.skills, kept.difference.updated.skills]).toEqual([1, undefined]);
    expect([(await skillHere(computer, "packing-from-iphone-2")).instructions, (await skillHere(computer, "packing-from-iphone-3")).instructions])
      .toEqual([`${v3.instructions} Edited here.`, v4.instructions]);
    expect((await stored(computer)).imports[steps.started.import]!.ledger.some(entry => entry.kind === "skill.update")).toBe(false);
    // Then in a resource only, which the editor's revision doesn't see but the skill's full fingerprint does.
    const v5 = packing("Lay out clothes. Roll them. Shoes last. Snacks. Water.");
    const resource = await skillMerge(computer, ownManifest([skillItem("packing", v5), skillItem("my-charts", charts2)], { merges: allKinds }), { packing: v5 },
      { stopBeforeCommit: true });
    expect(resource.preview.difference.update.skills).toBe(1);
    await computer.host.profile.writeFile("skills/packing-from-iphone-3/references/notes.md", "Edited here.");
    const edited = await filesOf(computer, "skills/packing-from-iphone-3");
    const copied = await read<any>(computer, `/api/combine/imports/${resource.started.import}/commit`, "POST", { upcoming: [] });
    expect([copied.added.skills, await filesOf(computer, "skills/packing-from-iphone-3"), (await skillHere(computer, "packing-from-iphone-4")).instructions])
      .toEqual([1, edited, v5.instructions]);
    // Deleted here, then changed on the device: it stays deleted, and is said once (until the device changes it again).
    await read(computer, "/api/skills/packing-from-iphone-4", "DELETE");
    const v6 = packing("Lay out clothes. Roll them. Shoes last. Snacks. Water. Passport.");
    const gone = ownManifest([skillItem("packing", v6), skillItem("my-charts", charts2)], { merges: allKinds });
    const deleted = await skillMerge(computer, gone, { packing: v6 });
    expect([deleted.preview.difference.gone.items, deleted.started.skills, deleted.receipt.added.skills])
      .toEqual([[{ kind: "skill", id: "skill:packing", title: "packing" }], [], 0]);
    expect((await cardsOf(computer, deleted.started.import))[0].notMoved).toContainEqual({ reason: "goneHere", count: 1 });
    expect((await skillsOf(computer)).some(skill => skill.name === "packing-from-iphone-4")).toBe(false);
    await nothingNew(computer, gone);
    // Brought before 4c, edited here since, then changed on the device: counted from the fingerprint that merge saved, not the skill as it is now, so it
    // changed on both sides: the edit stays, and the device's version comes as a copy.
    const laundry = (instructions: string): DeviceSkill => ({ description: "Use when doing the laundry.", instructions });
    const l1 = laundry("Separate colors."), l2 = laundry("Separate colors. Cold water.");
    await skillMerge(computer, ownManifest([skillItem("laundry", l1)]), { laundry: l1 });
    await editSkill(computer, "laundry", "Separate colors. Hang to dry.");
    const earlier = await skillMerge(computer, ownManifest([skillItem("packing", v6), skillItem("my-charts", charts2), skillItem("laundry", l2)], { merges: allKinds }),
      { laundry: l2 });
    expect([earlier.preview.add.items, earlier.preview.difference.update.skills, earlier.receipt.added.skills])
      .toEqual([[{ kind: "skill", id: "skill:laundry", title: "laundry", as: "laundry-from-iphone", changed: true }], undefined, 1]);
    expect([(await skillHere(computer, "laundry")).instructions, (await skillHere(computer, "laundry-from-iphone")).instructions])
      .toEqual(["Separate colors. Hang to dry.", l2.instructions]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) a skill a run is using (its steps read for the run, or taken up by a run just as the update would write) isn't updated: the commit doesn't wait, leaves it as the run has it (its steps and its script), keeps no files from before and lists it under Not moved, so the merge isn't nothing new; the next merge updates it. An Undo that finds it in use leaves it, says so, and keeps its files from before until the import's 7 days end. One brought before 4c gets a mark where that merge left it, so it's still updated once that merge's record is trimmed", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const v1 = packing("Lay out clothes, then run scripts/pack.js.", { "scripts/pack.js": "return 'v1';" });
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    const chat = (await read<{ id: number }>(computer, "/api/conversations", "POST", {})).id;
    const useSkill = async (name: string) => {
      // The /skill path names no request (a request id is for plain messages only).
      await read(computer, `/api/conversations/${chat}/messages`, "POST", { text: "Take your time", skill: name, attachments: [] }, 202);
      await until(() => read<{ busy: boolean }>(computer, `/api/conversations/${chat}`), view => view.busy);
    };
    const ended = () => until(() => read<{ busy: boolean }>(computer, `/api/conversations/${chat}`), view => !view.busy);
    const listed = async (id: string) => (await cardsOf(computer, id))[0]?.notMoved.find((item: { reason: string }) => item.reason === "skillsInUse");
    // The person asks for /packing: the run has read its steps and is still working. The commit doesn't wait: the skill stays as the run has it.
    await useSkill("packing");
    const v2 = packing("Lay out clothes, then run scripts/pack.js twice.", { "scripts/pack.js": "return 'v2';" });
    const manifest = ownManifest([skillItem("packing", v2)], { merges: allKinds });
    const started = Date.now();
    const busy = await skillMerge(computer, manifest, { packing: v2 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect([busy.receipt.difference.updated.skills, busy.receipt.difference.nothing, busy.receipt.added.skills]).toEqual([undefined, undefined, 0]);
    expect([(await filesOf(computer, "skills/packing"))!["scripts/pack.js"], (await skillHere(computer, "packing")).instructions]).toEqual(["return 'v1';", v1.instructions]);
    expect(await listed(busy.started.import)).toEqual({ reason: "skillsInUse", count: 1 });
    const record = (await stored(computer)).imports[busy.started.import]!;
    expect([record.ledger.some(entry => entry.kind === "skill.update"), marksOf(record.ledger).some(entry => entry.source === "skill:packing"), record.journal.skillUpdate])
      .toEqual([false, false, undefined]);
    expect(await filesOf(computer, `combine/before/${busy.started.import}/packing`)).toBeUndefined();
    answer();
    await ended();
    // Planned again by the next merge, and updated.
    const next = await skillMerge(computer, manifest, { packing: v2 });
    expect([next.preview.difference.update.skills, next.receipt.difference.updated.skills, (await filesOf(computer, "skills/packing"))!["scripts/pack.js"]])
      .toEqual([1, 1, "return 'v2';"]);
    // A run takes it up just as the update would write (after the check, its files from before kept): nothing is written, and those files go.
    const v3 = packing("Lay out clothes, then run scripts/pack.js three times.", { "scripts/pack.js": "return 'v3';" });
    const late = await skillMerge(computer, ownManifest([skillItem("packing", v3)], { merges: allKinds }), { packing: v3 }, { stopBeforeCommit: true });
    const raced = await patched(computer.host.profile, "replaceDocuments", async (real, self, args) => {
      computer.host.profile.useSkill("packing", chat);
      return await real.apply(self, args);
    }, () => read<any>(computer, `/api/combine/imports/${late.started.import}/commit`, "POST", { upcoming: [] }));
    expect([raced.difference.updated.skills, (await filesOf(computer, "skills/packing"))!["scripts/pack.js"], await listed(late.started.import)])
      .toEqual([undefined, "return 'v2';", { reason: "skillsInUse", count: 1 }]);
    expect(await filesOf(computer, `combine/before/${late.started.import}/packing`)).toBeUndefined();
    // That run ends.
    await say(computer, chat, "Thanks");
    // Undo of the update while a run is using the skill (taken up after the dialog listed its earlier steps): it stays, and says why; its files from before,
    // the only copy of those steps, are kept until the import's 7 days end.
    const image = `combine/before/${next.started.import}/packing`;
    expect((await read<any>(computer, `/api/combine/imports/${next.started.import}/undo`, "POST", {})).removes).toEqual([{ kind: "skillSteps", title: "packing" }]);
    await useSkill("packing");
    const undone = await read<any>(computer, `/api/combine/imports/${next.started.import}/undo`, "POST", { confirm: true });
    expect([undone.state, undone.kept, (await filesOf(computer, "skills/packing"))!["scripts/pack.js"]])
      .toEqual(["undone", [{ kind: "skill", title: "packing", reason: "inUse" }], "return 'v2';"]);
    const rollback = (await stored(computer)).imports[next.started.import]!.journal.rollback;
    expect([rollback.images, rollback.took ?? [], await filesOf(computer, image) !== undefined]).toEqual([[image], [], true]);
    answer();
    await ended();

    // Brought before 4c (no mark yet) and in use: a mark where that merge left it. Once that merge's record is trimmed (past its 7 days), the next merge
    // still updates the skill, rather than adding the device's version as a copy.
    const laundry = (instructions: string): DeviceSkill => ({ description: "Use when doing the laundry.", instructions });
    const l1 = laundry("Separate colors."), l2 = laundry("Separate colors. Cold water.");
    const before4c = await skillMerge(computer, ownManifest([skillItem("laundry", l1)]), { laundry: l1 });
    await useSkill("laundry");
    const held = await skillMerge(computer, ownManifest([skillItem("laundry", l2)], { merges: allKinds }), { laundry: l2 });
    expect([held.receipt.difference.updated.skills, (await skillHere(computer, "laundry")).instructions, await listed(held.started.import)])
      .toEqual([undefined, l1.instructions, { reason: "skillsInUse", count: 1 }]);
    const ancestor = skillItem("laundry", l1).fingerprint;
    expect(marksOf((await stored(computer)).imports[held.started.import]!.ledger).find(entry => entry.source === "skill:laundry"))
      .toMatchObject({ of: "skill", id: "laundry", digest: { device: ancestor, here: ancestor } });
    answer();
    await ended();
    computer = await restart(computer, file => { for (const id of [before4c.started.import, held.started.import]) file.imports[id]!.undoUntil = Date.now() - 1_000; });
    // The undone update's 7 days aren't over: its kept files from before are still there.
    expect([(await stored(computer)).imports[before4c.started.import]!.ledger.some(entry => entry.kind === "skill"), await filesOf(computer, image) !== undefined])
      .toEqual([false, true]);
    const after = await skillMerge(computer, ownManifest([skillItem("laundry", l2)], { merges: allKinds }), { laundry: l2 });
    expect([after.receipt.difference.updated.skills, after.receipt.added.skills, (await skillHere(computer, "laundry")).instructions]).toEqual([1, 0, l2.instructions]);
    expect((await skillsOf(computer)).some(skill => skill.name === "laundry-from-iphone")).toBe(false);
    // Once they're over, those go too.
    computer = await restart(computer, file => { file.imports[next.started.import]!.undoUntil = Date.now() - 1_000; });
    expect(await filesOf(computer, image)).toBeUndefined();
  } finally {
    answer();
    await closeComputer(computer);
  }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) learning's own write to a skill (its use count, as a run that had the learned skill attached ends) while an update writes the skill waits for the skills' lock, and neither write is lost", async () => {
  gate(true);
  const learning = { OPENOX_LEARNED_SKILLS: "1", OPENOX_SKILLS_FROM_HISTORY: "1" };
  const computer = await computerWith({ ...differenceGates, ...learning });
  try {
    // Its steps long enough to be attached to a request (more than 40 characters).
    const v1 = packing("Lay out the clothes for each day, then run scripts/pack.js for the list.", { "scripts/pack.js": "return 'v1';" });
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    // Learned from this computer's chats (its learned.json is this Profile's): attached to a request it fits, and its use counted when that run ends.
    const learned = { version: 1, from: "chats", name: "packing", profile: computer.host.settings.profile.id, hash: "fixture", title: "Packing", chat: 1, revision: 1,
      savedAt: new Date().toISOString(), uses: 0 };
    await computer.host.profile.writeFile("skills/packing/references/learned.json", JSON.stringify(learned, null, 2));
    const uses = async () => (JSON.parse((await filesOf(computer, "skills/packing"))!["references/learned.json"]!) as { uses: number }).uses;
    const v2 = packing("Lay out the clothes for each day, then run scripts/pack.js twice for the list.", { "scripts/pack.js": "return 'v2';" });
    const staged = await skillMerge(computer, ownManifest([skillItem("packing", v2)], { merges: allKinds }), { packing: v2 }, { stopBeforeCommit: true });
    expect(staged.preview.difference.update.skills).toBe(1);
    const writing = waitHere();
    let locks = 0;
    const receipt = await patched(computer.host.profile, "replaceDocuments", async (real, self, args) => { await writing.wait(); return await real.apply(self, args); }, async () => {
      const commit = read<any>(computer, `/api/combine/imports/${staged.started.import}/commit`, "POST", { upcoming: [] });
      // The update holds the skills' lock: its files from before are kept, the device's about to be written.
      await writing.reached;
      return await patched(computer.host.profile, "skillsLock", async (real, self, args) => { locks++; return await real.apply(self, args); }, async () => {
        // A request the learned skill fits: a run with it attached, which ends; learning then counts the use, and waits for the lock.
        await say(computer, (await read<{ id: number }>(computer, "/api/conversations", "POST", {})).id, "Pack for the trip");
        await until(async () => locks, count => count > 0);
        await Bun.sleep(300);
        expect(await uses()).toBe(0);
        writing.open();
        return await commit;
      });
    });
    expect(receipt.difference.updated.skills).toBe(1);
    await until(uses, count => count === 1);
    const files = await filesOf(computer, "skills/packing");
    expect([files!["scripts/pack.js"], JSON.parse(files!["references/learned.json"]!), (await skillHere(computer, "packing")).instructions])
      .toEqual(["return 'v2';", { ...learned, uses: 1, lastUsedAt: expect.any(String) }, v2.instructions]);
  } finally {
    for (const key of Object.keys(learning)) delete process.env[key];
    await closeComputer(computer);
  }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) the skills' lock: the agent's own changes in a skill's folder (a file moved out of it, the folder removed) and a learned site skill's save (ox_evidence_skill's three files) wait for the lock while another writer (an update, its Undo, the editor, learning) holds it", async () => {
  gate(true);
  const computer = await computerWith();
  try {
    await makeSkill(computer, "packing", "Use when packing for a trip.", "Lay out clothes.");
    await computer.host.profile.writeFile("skills/packing/references/list.md", "- socks");
    const chat = (await read<{ id: number }>(computer, "/api/conversations", "POST", {})).id;
    const view = () => read<{ busy: boolean; messages: { role: string; text?: string }[] }>(computer, `/api/conversations/${chat}`);
    /** A step the agent takes (its code, run by the code tool) while the lock is held: not done until the lock is let go. */
    const held = async (source: string, untouched: () => Promise<boolean>) => {
      let release!: () => void;
      const holding = computer.host.profile.skillsLock(() => new Promise<void>(resolve => { release = resolve; }));
      const before = (await view()).messages.length;
      await read(computer, `/api/conversations/${chat}/messages`, "POST", { text: `run:${Buffer.from(source).toString("base64")}`, attachments: [] }, 202);
      await until(view, value => value.busy);
      await Bun.sleep(600);
      expect([(await view()).busy, await untouched()]).toEqual([true, true]);
      release();
      await holding;
      await until(view, value => !value.busy && value.messages.length > before + 1);
    };
    await held(`return await ox.fs.move({ purpose: "Keep the list", from: "skills/packing/references/list.md", to: "conversations/${chat}/list.md" });`,
      async () => (await filesOf(computer, "skills/packing"))?.["references/list.md"] === "- socks");
    expect((await filesOf(computer, "skills/packing"))?.["references/list.md"]).toBeUndefined();
    await held(`return await ox.fs.rm({ purpose: "Tidy up", path: "skills/packing", recursive: true });`, async () => (await filesOf(computer, "skills/packing")) !== undefined);
    expect(await filesOf(computer, "skills/packing")).toBeUndefined();
    // A learned site skill saved as ox_evidence_skill saves it (its steps, its script and its learned.json), the page read standing in for the browser's.
    const profile = computer.host.profile as any;
    profile.evidence.route = async () => ({ kind: "public", language: "en" });
    Object.assign(profile.options, { learnedSkills: true,
      renderPage: async (url: string) => ({ url, title: "Fares", text: "# Fares\n\nSEA to LAS: $525 round trip", result: { rows: [{ price: "$525" }] } }) });
    const save = (profile.learnedSkillTools() as { name: string; execute(args: unknown, api: unknown, context: unknown): Promise<unknown> }[])
      .find(tool => tool.name === "ox_evidence_skill")!;
    let release!: () => void;
    const holding = computer.host.profile.skillsLock(() => new Promise<void>(resolve => { release = resolve; }));
    const saving = save.execute({ purpose: "Read the fares", url: "https://fares.example/sea-las", code: "return { rows: [] };",
      save: { name: "fare-reader", description: "Read round-trip fares." } }, { conversationId: chat }, {});
    await Bun.sleep(600);
    expect(await filesOf(computer, "skills/fare-reader")).toBeUndefined();
    release();
    await holding;
    await saving;
    expect(Object.keys((await filesOf(computer, "skills/fare-reader"))!).sort()).toEqual(["SKILL.md", "references/learned.json", "scripts/extract.js"]);
  } finally { await closeComputer(computer); }
}, 120_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) an update cut off: the Host stopped after `saved` (its files from before kept, the device's not yet written) and after `written` (before the ledger) each resumes at its phase once, the files from before never written again (but kept again first when they've gone meanwhile); an Undo stopped after the earlier steps came back finishes at start", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const v1 = packing("Lay out clothes.", { "references/list.md": "- socks" });
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    const keptAt = async (image: string) => (await computer.host.profile.statFile(`${image}/SKILL.md`)).modified;
    // Stopped after `saved`.
    const v2 = packing("Lay out clothes. Roll them.", { "references/list.md": "- socks\n- hats" });
    const saved = await skillMerge(computer, ownManifest([skillItem("packing", v2)], { merges: allKinds }), { packing: v2 }, { stopBeforeCommit: true });
    await patched(computer.host.profile, "replaceDocuments", async () => { throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${saved.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    const first = `combine/before/${saved.started.import}/packing`, firstAt = await keptAt(first);
    expect([(await stored(computer)).imports[saved.started.import]!.journal.skillUpdate?.phase, (await skillHere(computer, "packing")).instructions])
      .toEqual(["saved", v1.instructions]);
    await Bun.sleep(20);
    computer = await restart(computer);
    await until(() => read<any>(computer, `/api/combine/imports/${saved.started.import}`), value => value.state === "committed");
    expect([(await skillHere(computer, "packing")).instructions, await keptAt(first)]).toEqual([v2.instructions, firstAt]);
    expect((await stored(computer)).imports[saved.started.import]!.ledger.filter(entry => entry.kind === "skill.update").length).toBe(1);
    // Stopped after `written`, before the ledger.
    const v3 = packing("Lay out clothes. Roll them. Shoes last.", { "references/list.md": "- socks\n- hats\n- shoes" });
    const written = await skillMerge(computer, ownManifest([skillItem("packing", v3)], { merges: allKinds }), { packing: v3 }, { stopBeforeCommit: true });
    let writes = 0;
    await patched(computer.host.profile, "replaceDocuments", async (real, self, args) => { writes++; await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${written.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    const second = `combine/before/${written.started.import}/packing`, secondAt = await keptAt(second);
    expect([writes, (await stored(computer)).imports[written.started.import]!.journal.skillUpdate?.phase, (await skillHere(computer, "packing")).instructions])
      .toEqual([1, "saved", v3.instructions]);
    await Bun.sleep(20);
    computer = await restart(computer);
    await until(() => read<any>(computer, `/api/combine/imports/${written.started.import}`), value => value.state === "committed");
    expect([(await skillHere(computer, "packing")).instructions, await keptAt(second), (await filesOf(computer, second))!["references/list.md"]])
      .toEqual([v3.instructions, secondAt, "- socks\n- hats"]);
    expect((await stored(computer)).imports[written.started.import]!.ledger.filter(entry => entry.kind === "skill.update").length).toBe(1);
    // An Undo stopped just after the earlier steps came back: at start it finishes, records what it took back and drops the files from before.
    await patched(computer.host.profile, "replaceDocuments", async (real, self, args) => { await real.apply(self, args); throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${written.started.import}/undo`, "POST", { confirm: true })).ok).toBe(false));
    expect([(await read<any>(computer, `/api/combine/imports/${written.started.import}`)).state, (await skillHere(computer, "packing")).instructions])
      .toEqual(["undoing", v2.instructions]);
    computer = await restart(computer);
    await until(() => read<any>(computer, `/api/combine/imports/${written.started.import}`), value => value.state === "undone");
    expect([(await skillHere(computer, "packing")).instructions, await filesOf(computer, second)]).toEqual([v2.instructions, undefined]);
    expect((await stored(computer)).imports[written.started.import]!.journal.rollback.took).toEqual(["skill:packing"]);
    // Stopped after `saved`, and its files from before gone meanwhile: at start they're kept again (the skill still as it was), then the update is made.
    const v4 = packing("Lay out clothes. Roll them. Pack boots.", { "references/list.md": "- socks\n- hats\n- boots" });
    const lost = await skillMerge(computer, ownManifest([skillItem("packing", v4)], { merges: allKinds }), { packing: v4 }, { stopBeforeCommit: true });
    const earlier = await filesOf(computer, "skills/packing");
    await patched(computer.host.profile, "replaceDocuments", async () => { throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${lost.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    const third = `combine/before/${lost.started.import}/packing`;
    expect((await stored(computer)).imports[lost.started.import]!.journal.skillUpdate?.phase).toBe("saved");
    await computer.host.profile.removeFile(third);
    computer = await restart(computer);
    await until(() => read<any>(computer, `/api/combine/imports/${lost.started.import}`), value => value.state === "committed");
    expect([(await skillHere(computer, "packing")).instructions, await filesOf(computer, third)])
      .toEqual([v4.instructions, Object.fromEntries(Object.entries(earlier!).filter(([path]) => path !== "references/learned.json"))]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) what an Undo can't put back keeps its files from before until the import's 7 days end: a skill changed as the Undo waits for the skills' lock (a resource written meanwhile) stays as it is, and says so; so does one edited here after a commit stopped with its files from before kept, when that commit is cancelled", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const v1 = packing("Lay out clothes."), v2 = packing("Lay out clothes. Roll them.");
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    const update = await skillMerge(computer, ownManifest([skillItem("packing", v2)], { merges: allKinds }), { packing: v2 });
    const image = `combine/before/${update.started.import}/packing`;
    expect((await read<any>(computer, `/api/combine/imports/${update.started.import}/undo`, "POST", {})).removes).toEqual([{ kind: "skillSteps", title: "packing" }]);
    // Another writer holds the lock as the Undo comes to the skill; meanwhile a resource is written into it, which only its full fingerprint sees.
    let release!: () => void, waits = 0;
    const holding = computer.host.profile.skillsLock(() => new Promise<void>(resolve => { release = resolve; }));
    const undone = await patched(computer.host.profile, "skillsLock", async (real, self, args) => { waits++; return await real.apply(self, args); }, async () => {
      const undoing = read<any>(computer, `/api/combine/imports/${update.started.import}/undo`, "POST", { confirm: true });
      await until(async () => waits, count => count > 0);
      await computer.host.profile.writeFile("skills/packing/references/notes.md", "Written meanwhile.");
      release();
      await holding;
      return await undoing;
    });
    expect([undone.state, undone.kept, (await filesOf(computer, "skills/packing"))!["references/notes.md"], (await skillHere(computer, "packing")).instructions])
      .toEqual(["undone", [{ kind: "skill", title: "packing", reason: "edited" }], "Written meanwhile.", v2.instructions]);
    const rollback = (await stored(computer)).imports[update.started.import]!.journal.rollback;
    expect([rollback.images, rollback.took ?? [], await filesOf(computer, image) !== undefined]).toEqual([[image], [], true]);
    // A commit stopped after `saved`, the skill edited here, then the commit cancelled: the edit stays, and its files from before are kept as well.
    const laundry = (instructions: string): DeviceSkill => ({ description: "Use when doing the laundry.", instructions });
    const l1 = laundry("Separate colors."), l2 = laundry("Separate colors. Cold water.");
    await skillMerge(computer, ownManifest([skillItem("packing", v2), skillItem("laundry", l1)], { merges: allKinds }), { laundry: l1 });
    const stopped = await skillMerge(computer, ownManifest([skillItem("packing", v2), skillItem("laundry", l2)], { merges: allKinds }), { laundry: l2 },
      { stopBeforeCommit: true });
    await patched(computer.host.profile, "replaceDocuments", async () => { throw new Error("The Host stopped"); },
      async () => expect((await send(computer, `/api/combine/imports/${stopped.started.import}/commit`, "POST", { upcoming: [] })).ok).toBe(false));
    const kept = `combine/before/${stopped.started.import}/laundry`;
    expect([(await stored(computer)).imports[stopped.started.import]!.journal.skillUpdate?.phase, await filesOf(computer, kept) !== undefined]).toEqual(["saved", true]);
    await editSkill(computer, "laundry", "Separate colors. Hang to dry.");
    const cancelled = await read<any>(computer, `/api/combine/imports/${stopped.started.import}`, "DELETE");
    expect([cancelled.state, cancelled.kept, (await skillHere(computer, "laundry")).instructions])
      .toEqual(["cancelled", [{ kind: "skill", title: "laundry", reason: "edited" }], "Separate colors. Hang to dry."]);
    expect([(await stored(computer)).imports[stopped.started.import]!.journal.rollback.images, await filesOf(computer, kept) !== undefined]).toEqual([[kept], true]);
    // Once their imports' 7 days are over, both go.
    computer = await restart(computer, file => { for (const id of [update.started.import, stopped.started.import]) file.imports[id]!.undoUntil = Date.now() - 1_000; });
    expect([await filesOf(computer, image), await filesOf(computer, kept)]).toEqual([undefined, undefined]);
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H17 (decision 0105, step 4, 4c) another device that found the updated version here keeps it through the update's Undo, and takes over its files from before, so its own Undo brings the earlier steps back; past Undo's 7 days the files from before go, and the marks stay", async () => {
  gate(true);
  let computer = await computerWith();
  try {
    const v1 = packing("Lay out clothes."), v2 = packing("Lay out clothes. Roll them.");
    await skillMerge(computer, ownManifest([skillItem("packing", v1)], { merges: allKinds }), { packing: v1 });
    const update = await skillMerge(computer, ownManifest([skillItem("packing", v2)], { merges: allKinds }), { packing: v2 });
    const image = `combine/before/${update.started.import}/packing`;
    // An iPad has the skill as the update made it: found here, kept once.
    const ipad = { ...ownManifest([skillItem("packing", v2)], { merges: allKinds }), device: { host: "own-ipad:profile-ipad", name: "Percy's iPad", kind: "iPad" } };
    // Found here, it isn't nothing new: the iPad's merge is made, quietly, to mark it.
    const look = await read<any>(computer, "/api/combine/preview", "POST", { manifest: await asSent(computer, ipad) });
    expect([look.difference.nothing, look.difference.quiet, look.already.count]).toEqual([false, true, 1]);
    const found = await skillMerge(computer, ipad, {});
    expect(found.receipt.added.skills).toBe(0);
    // Undo of the update: the skill stays as the iPad brought it too, and the iPad's import takes over its files from before.
    const plan = await read<any>(computer, `/api/combine/imports/${update.started.import}/undo`, "POST", {});
    expect([plan.removes, plan.shared]).toEqual([[], [{ kind: "skill", title: "packing", device: "Percy's iPad" }]]);
    await read(computer, `/api/combine/imports/${update.started.import}/undo`, "POST", { confirm: true });
    expect([(await skillHere(computer, "packing")).instructions, (await filesOf(computer, image)) !== undefined]).toEqual([v2.instructions, true]);
    expect((await stored(computer)).imports[found.started.import]!.ledger.find(entry => entry.kind === "skill.update")).toMatchObject({ source: "skill:packing", image });
    // The iPad's Undo: the earlier steps come back, and the files from before go.
    expect((await read<any>(computer, `/api/combine/imports/${found.started.import}/undo`, "POST", {})).removes).toEqual([{ kind: "skillSteps", title: "packing" }]);
    await read(computer, `/api/combine/imports/${found.started.import}/undo`, "POST", { confirm: true });
    expect([(await skillHere(computer, "packing")).instructions, await filesOf(computer, image)]).toEqual([v1.instructions, undefined]);
    // Past Undo's 7 days, an update's files from before go at start; its marks stay.
    const laundry = (instructions: string): DeviceSkill => ({ description: "Use when doing the laundry.", instructions });
    await skillMerge(computer, ownManifest([skillItem("packing", v2), skillItem("laundry", laundry("Separate colors."))], { merges: allKinds }),
      { laundry: laundry("Separate colors.") });
    const later = await skillMerge(computer, ownManifest([skillItem("packing", v2), skillItem("laundry", laundry("Separate colors. Cold water."))], { merges: allKinds }),
      { laundry: laundry("Separate colors. Cold water.") });
    expect(later.receipt.difference.updated.skills).toBe(1);
    const kept = `combine/before/${later.started.import}/laundry`;
    expect(await filesOf(computer, kept)).toBeDefined();
    computer = await restart(computer, file => { file.imports[later.started.import]!.undoUntil = Date.now() - 1_000; });
    expect(await filesOf(computer, kept)).toBeUndefined();
    const ledger = (await stored(computer)).imports[later.started.import]!.ledger;
    expect([ledger.some(entry => entry.kind === "skill.update"), marksOf(ledger).some(entry => entry.source === "skill:laundry")]).toEqual([false, true]);
    expect(await read<any>(computer, `/api/combine/imports/${later.started.import}`)).toMatchObject({ state: "committed" });
  } finally { await closeComputer(computer); }
}, 180_000);

test("Merge by difference OA-H29 (decision 0105, step 4, 4c) the agent's question asks only about a part the device changed since its last merge: the name changed on the phone and SOUL only here, the name taken alone and this computer's SOUL kept; a name kept as this computer's isn't asked again; with nothing changed, no question and no import; Undo of the name change puts it back and records it; a name changed alike on both sides marked again by a merge that says nothing, so it isn't asked about once changed here; mixed builds (build 24's app with a 4c computer; a 4c app with a 4b or a 4a computer) ask as today and send nothing an older reader refuses", async () => {
  gate(true);
  const computer = await computerWith(), phone = await startPhone("own-agent");
  try {
    for (const side of [phone, computer]) { await rename(side, "Ava"); await setSoul(side, "Calm and brief."); }
    await setMemory(phone, "# Memory\n\n- Likes tea\n");
    await makeSkill(phone, "trip-planner", "Use when planning a trip.", "Book trains first.");
    await chatOn(phone, "Trip", "Plan a trip");
    // The first merge by difference names `merges`; the agents are the same, so nothing's asked, and each part is marked.
    const first = await phoneMerge(phone, computer);
    expect([first.manifest.merges, first.preview.name, first.preview.agent.takes]).toEqual([allKinds, null, "computer"]);
    expect(marksOf((await stored(computer)).imports[first.started.import]!.ledger).filter(entry => entry.of === "agent").map(entry => entry.source).sort())
      .toEqual(["agent:description", "agent:name", "agent:soul"]);
    // Since: the phone renamed its agent; here, its SOUL changed. Asked about the name alone, taken: the name comes, and this computer's SOUL stays.
    await rename(phone, "Aria");
    await setSoul(computer, "Warm and detailed.");
    const renamed = await phoneMerge(phone, computer, { name: "phone" });
    expect([renamed.preview.name, renamed.preview.agent]).toEqual([{ device: "Aria", computer: "Ava" },
      { takes: "ask", differs: ["name"], device: { name: "Aria" }, computer: { name: "Ava" }, changed: true }]);
    expect(await agentOf(computer)).toMatchObject({ name: "Aria", soul: "Warm and detailed." });
    expect((await stored(computer)).imports[renamed.started.import]!.ledger.find(entry => entry.kind === "identity"))
      .toEqual({ kind: "identity", before: "Ava", after: "Aria", parts: ["name"] });
    // Renamed again on the phone and kept as this computer's: not asked again while the phone keeps that name.
    await rename(phone, "Iris");
    const kept = await phoneMerge(phone, computer);
    expect(kept.preview.agent).toMatchObject({ takes: "ask", differs: ["name"] });
    expect((await agentOf(computer)).name).toBe("Aria");
    await setMemory(phone, "# Memory\n\n- Likes tea\n- Walks to work\n");
    const after = await phoneMerge(phone, computer);
    expect([after.preview.name, after.preview.agent.takes, after.preview.agent.differs]).toEqual([null, "computer", []]);
    // Nothing changed: no question and no import.
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
    // Undo of the name change: the name goes back, recorded as taken back.
    expect(await read<any>(computer, `/api/combine/imports/${renamed.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    expect((await agentOf(computer)).name).toBe("Ava");
    expect((await stored(computer)).imports[renamed.started.import]!.journal.rollback.took).toContain("agent:name");
    // Renamed alike on both since: nothing to ask or bring, but the name's mark is renewed by a merge that says nothing; renamed here afterwards, it isn't
    // asked about, as the phone hasn't changed it since.
    await rename(phone, "Nova");
    await rename(computer, "Nova");
    const alike = await phoneMerge(phone, computer);
    expect([alike.nothing, alike.preview.difference.quiet, alike.preview.agent.takes]).toEqual([false, true, "computer"]);
    await rename(computer, "Bea");
    expect((await phoneMerge(phone, computer)).nothing).toBe(true);
    expect((await agentOf(computer)).name).toBe("Bea");

    // Mixed builds, with real requests. Build 24's app (no `chats=1`, no `merges`) to this 4c computer: asked about every part that differs, as today, and
    // a skill changed on the phone only added.
    await setSoul(phone, "Playful.");
    const trip = await read<any>(phone, "/api/skills/trip-planner");
    await read(phone, "/api/skills/trip-planner", "PUT", { description: trip.description, instructions: "Book trains first. Then hotels.", revision: trip.revision });
    const old = await phoneMerge(phone, computer, { chats: false, stopBeforeCommit: true });
    expect([old.manifest.merges, old.preview.agent.changed, old.preview.agent.differs]).toEqual([undefined, undefined, ["name", "soul"]]);
    expect(old.preview.add.items).toContainEqual({ kind: "skill", id: "skill:trip-planner", title: "trip-planner", as: "trip-planner-from-iphone" });
    expect(old.preview.difference.update.skills).toBeUndefined();
    await read(computer, `/api/combine/imports/${old.started.import}`, "DELETE");
    // A 4c app with a 4b computer (it lists memory, goals, to-dos and chats) and a 4a one (memory, goals and to-dos): no `merges`, which their readers would
    // refuse, and chats' places only for the 4b one; asked as today. (This computer stands in for them, with what they would have answered.)
    const fields = ["version", "device", "createdAt", "identity", "tabs", "keys", "items", "defaultModel", "away", "difference"];
    for (const [lists, places] of [[["memory", "goals", "todos", "chats"], true], [["memory", "goals", "todos"], false]] as const) {
      const run = await phoneMerge(phone, computer, { lists: [...lists], stopBeforeCommit: true });
      expect(Object.keys(run.manifest).filter(key => !fields.includes(key))).toEqual([]);
      expect([(run.manifest.items as any[]).some(item => item.kind === "chat" && item.upTo !== undefined), run.preview.agent.differs]).toEqual([places, ["name", "soul"]]);
      await read(computer, `/api/combine/imports/${run.started.import}`, "DELETE");
    }
  } finally { await stop(phone); await closeComputer(computer); }
}, 180_000);

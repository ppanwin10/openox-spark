import { afterAll, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { zipDecode } from "../../../../../apps/linux/src/vm/skills-package";
import { gates, combinePaths, send, read, until, startPhone, openComputer, closeComputer, setMemory, memoryText, cleanUp, deviceName, at, zone, handed,
  differenceGates, own, ownDevice, ownManifest, mergeBack, nothingNew, phoneMerge, type Phone, type Running, type Side } from "./fixtures/combine-sides";

// Decision 0105, step 4, slice 4a-1 (OA-H1…OA-H9; decision 0117): with OPENOX_COMBINE_DIFFERENCE (and OPENOX_COMBINE) a computer takes a device's own agent
// back by difference. Each merge leaves a mark of each memory line, goal and to-do it brought or found here (what the device had, and what this computer had,
// then), kept for good; the next takes only what changed since: a line once (accepted, declined or waiting), a goal's or to-do's changed fields one by one
// through the stores' own rule (the latest change wins, by this computer's clock), a to-do's reminder handed over with its time. What was deleted here stays
// deleted, and is said once. A commit cut off picks up where it stopped and changes nothing twice; Cancel puts back what it set, and its marks don't count.
// Undo puts back the fields a merge set unless they changed since, and what it took back stays out unless it changed on the device or the device asks for it
// again. The manifests are made here by hand, as 4a-2's iPhone app will send them; This iPhone's core takes none.
// Slice 4a-2 (OA-H1's phone half, OA-H19 to OA-H21): This iPhone's core with the gate (the app's OX_COMBINE_DIFFERENCE) dates its goals' and to-dos' fields
// as they change, and gives its package by difference when the app asks (only of a computer that takes one); the app's part is `phoneMerge`.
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
    expect(await combineState(on)).toMatchObject({ difference: ["memory", "goals", "todos"], last: null });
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
    // An away space's package isn't by difference (until 4d), even asked so.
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
    expect(first.state).toMatchObject({ difference: ["memory", "goals", "todos"], last: null });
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

import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Value } from "typebox/value";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { goalSchema } from "../../../../../packages/agent/src/adapters/linux/goal-contracts";
import { reviewCandidateSchema } from "../../../../../packages/agent/src/adapters/linux/review-contracts";
import { OxError } from "../../../../../packages/agent/src/adapters/linux/functions";
import { todoSchema } from "../../../../../packages/agent/src/adapters/linux/todo-contracts";
import { keepReceipt, type Edits } from "../../../../../packages/agent/src/adapters/linux/field-times";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";

// Decision 0105, step 3, slice 3a (OE-H1…OE-H12): with OPENOX_OFFLINE_EDITS the Host dates each field of a to-do and a goal as it changes, and applies one
// change a device made without it (POST /api/changes/apply): a create once; an update on the revision it was made on; once the item has moved on, each field
// only if the device's time for it is later than the field's own (the latest wins, per field). A change it doesn't take is refused, one to an item that's
// gone says so, and each is answered the same when it comes again, across a restart; one the Host can't save now (its disk full) waits on the device. The
// times and the answers are kept in an edits record beside each store's own document, which stays as it was, so a build without this still reads it; a
// reminder going off keeps them. With the gate off nothing changes.
const gates = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_OFFLINE_COPY", "OPENOX_OFFLINE_EDITS"];
// As the page fixture does: with evidence-only answers the scripted chats this suite asks its cards in never ask them.
const forcedOff = ["OPENOX_EVIDENCE_ONLY"];
const saved = [...gates, ...forcedOff].map(key => [key, process.env[key]] as const);
afterAll(() => saved.forEach(([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; }));

type Item = { id: string; title: string; revision: number; completed: boolean; createdAt: string; updatedAt: string; changed?: Record<string, number>; outcome?: string;
  notes?: string; dueAt?: string | null; timeZone?: string | null; completedAt?: string | null; reminder?: string | null };
type Answer = { id: string; result: string; item?: Item; reason?: string; review?: number; removed?: number; cut?: number; file?: string; parts?: number; answer?: string };
type Times = { revision: number; fields: Record<string, number> };
type Fixture = { host: Host; events: string[]; api(path: string, method?: string, body?: unknown, headers?: Record<string, string>): Promise<Response>; apply(change: object): Promise<Answer>;
  create(kind: "todos" | "goals", body: object): Promise<Item>; patch(kind: "todos" | "goals", id: string, body: object): Promise<Item>;
  read(kind: "todos" | "goals", id: string): Promise<Item | undefined>; restart(on?: boolean): Promise<void>;
  /** When each field of an item last changed, as its store's edits record keeps it (with the revision they were written at). */
  times(kind: "todos" | "goals", id: string): Promise<Times | undefined>;
  /** Every stored revision (base or delta) of the Profile's documents of these kinds, as an older build would read them from its database. */
  stored(kinds: string[]): { kind: string; content: unknown }[] };

function gate(on: boolean) {
  for (const key of gates) process.env[key] = "1";
  for (const key of forcedOff) process.env[key] = "0";
  if (!on) delete process.env.OPENOX_OFFLINE_EDITS;
}

/** `off`: gates unset while this Host runs, put back after. */
async function fixture(on: boolean, work: (fixture: Fixture) => Promise<void>, off: string[] = []) {
  gate(on);
  const prior = off.map(key => [key, process.env[key]] as const);
  for (const key of off) delete process.env[key];
  const data = await mkdtemp(join(tmpdir(), "ox-offline-edits-"));
  const open = () => Host.open({ data, hostID: "Offline edits fixture", version: "fixture", quiet: true });
  let host = await open(), server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const port = server.port!, origin = `http://127.0.0.1:${port}`;
  const events: string[] = [];
  let unsubscribe = host.subscribe(event => events.push(event.type));
  try {
    const { token } = await host.devices.add("Fixture device", "cli");
    const api = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...method === "POST" && /^\/api\/(?:todos|goals)$/.test(path) ? { "idempotency-key": crypto.randomUUID() } : {}, ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = async <T>(response: Response) => {
      if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
      return await response.json() as T;
    };
    const apply = async (change: object) => json<Answer>(await api("/api/changes/apply", "POST", change));
    const create = async (kind: "todos" | "goals", body: object) => {
      const made = await json<{ todo?: Item; goal?: Item }>(await api(`/api/${kind}`, "POST", body));
      return (made.todo ?? made.goal)!;
    };
    const patch = async (kind: "todos" | "goals", id: string, body: object) => json<Item>(await api(`/api/${kind}/${id}`, "PATCH", body));
    const read = async (kind: "todos" | "goals", id: string) => {
      const list = await json<{ todos?: Item[]; goals?: Item[] }>(await api(`/api/${kind}`));
      return (list.todos ?? list.goals)!.find(item => item.id === id);
    };
    const restart = async (next = on) => {
      server.stop(true);
      unsubscribe();
      await host.close();
      gate(next);
      host = await open();
      server = await startServer(host, { hostname: "127.0.0.1", port });
      unsubscribe = host.subscribe(event => events.push(event.type));
    };
    const times = async (kind: "todos" | "goals", id: string) => (await (kind === "todos" ? host.profile.todos : host.profile.goals).edits())?.changed[id];
    const stored = (kinds: string[]) => {
      const db = new Database(join(data, "profiles", host.settings.profile.id, "state", "state.sqlite"), { readonly: true });
      try {
        // A document's kind is stored as JSON.
        return (db.query(`SELECT d.kind AS kind, r.content AS content FROM documents d JOIN document_revisions r ON r.document_id = d.id WHERE d.kind IN (${kinds.map(() => "?").join(", ")})`)
          .all(...kinds.map(kind => JSON.stringify(kind))) as { kind: string; content: string }[]).map(row => ({ kind: JSON.parse(row.kind) as string, content: JSON.parse(row.content) as unknown }));
      } finally { db.close(); }
    };
    await work({ get host() { return host; }, events, api, apply, create, patch, read, restart, times, stored });
  } finally {
    unsubscribe();
    server.stop(true);
    await host.close();
    await rm(data, { recursive: true, force: true });
    for (const [key, value] of prior) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

const later = async () => { await Bun.sleep(15); const at = Date.now(); await Bun.sleep(15); return at; };

test("Offline edits OE-H1 (decision 0105, 3a) without offline edits or Combine by difference: no apply route, no feature in settings, and no field times", async () => {
  await fixture(false, async ({ api, create, patch, stored }) => {
    expect((await api("/api/changes/apply", "POST", { id: crypto.randomUUID(), kind: "todo.create", at: Date.now(), fields: { title: "Away" } })).status).toBe(404);
    const settings = await (await api("/api/settings")).json() as { features: Record<string, unknown> };
    expect([settings.features.offlineCopy, settings.features.offlineEdits]).toEqual([true, undefined]);
    const todo = await create("todos", { title: "Plain" });
    const goal = await create("goals", { title: "Plain goal", outcome: "Done when done" });
    const renamed = await patch("todos", todo.id, { title: "Plainer", completed: true, expectedRevision: 1 });
    const done = await patch("goals", goal.id, { title: "Plainer goal", completed: true, expectedRevision: 1 });
    expect((await api(`/api/todos/${todo.id}`, "DELETE", { expectedRevision: 2 })).status).toBe(200);
    expect([todo, goal, renamed, done].map(item => "changed" in item)).toEqual([false, false, false, false]);
    expect(stored(["ox.todos.edits", "ox.goals.edits"])).toEqual([]);
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
});

test("Offline edits OE-H2 (decision 0105, 3a) the Host's own routes date each field as it changes: on create every field, then only what a change changes; an item from before counts its updatedAt; the items themselves carry nothing new", async () => {
  await fixture(true, async ({ api, create, patch, restart, times }) => {
    expect((await (await api("/api/settings")).json() as { features: Record<string, unknown> }).features.offlineEdits).toBe(true);
    const todo = await create("todos", { title: "Buy milk" }), made = Date.parse(todo.createdAt);
    expect(await times("todos", todo.id)).toEqual({ revision: 1, fields: { title: made, completed: made, dueAt: made } });
    await Bun.sleep(15);
    const renamed = await patch("todos", todo.id, { title: "Buy oat milk", notes: "Two cartons", expectedRevision: 1 });
    expect(await times("todos", todo.id)).toEqual({ revision: 2, fields: { title: Date.parse(renamed.updatedAt), completed: made, dueAt: made } });
    await Bun.sleep(15);
    const done = await patch("todos", todo.id, { completed: true, expectedRevision: 2 });
    expect(await times("todos", todo.id)).toEqual({ revision: 3, fields: { title: Date.parse(renamed.updatedAt), completed: Date.parse(done.updatedAt), dueAt: made } });
    await Bun.sleep(15);
    const due = await patch("todos", todo.id, { dueAt: new Date(Date.now() + 86_400_000).toISOString(), timeZone: "Europe/London", expectedRevision: 3 });
    const dated = (await times("todos", todo.id))!;
    expect([dated.revision, dated.fields.dueAt]).toEqual([4, Date.parse(due.updatedAt)]);
    // The same value saved again changes nothing, so it isn't dated again.
    await Bun.sleep(15);
    await patch("todos", todo.id, { title: "Buy oat milk", completed: true, expectedRevision: 4 });
    expect(await times("todos", todo.id)).toEqual({ revision: 5, fields: dated.fields });

    const goal = await create("goals", { title: "Run a 10k", outcome: "Under an hour" }), started = Date.parse(goal.createdAt);
    expect(await times("goals", goal.id)).toEqual({ revision: 1, fields: { title: started, outcome: started, completed: started } });
    await Bun.sleep(15);
    const outcome = await patch("goals", goal.id, { outcome: "Under 55 minutes", expectedRevision: 1 });
    await Bun.sleep(15);
    const finished = await patch("goals", goal.id, { completed: true, expectedRevision: 2 });
    expect(await times("goals", goal.id)).toEqual({ revision: 3, fields: { title: started, outcome: Date.parse(outcome.updatedAt), completed: Date.parse(finished.updatedAt) } });
    expect([todo, renamed, done, due, goal, outcome, finished].map(item => "changed" in item)).toEqual([false, false, false, false, false, false, false]);

    // Made with the gate off: no times. Changed with it on, the fields it doesn't change count the item's updatedAt from before.
    await restart(false);
    const old = await create("todos", { title: "Old to-do" });
    const oldGoal = await create("goals", { title: "Old goal", outcome: "Kept" });
    await restart(true);
    expect([await times("todos", old.id), await times("goals", oldGoal.id)]).toEqual([undefined, undefined]);
    await Bun.sleep(15);
    const touched = await patch("todos", old.id, { completed: true, expectedRevision: 1 });
    expect(await times("todos", old.id)).toEqual({ revision: 2, fields: { title: Date.parse(old.updatedAt), completed: Date.parse(touched.updatedAt), dueAt: Date.parse(old.updatedAt) } });
    const touchedGoal = await patch("goals", oldGoal.id, { title: "Old goal, renamed", expectedRevision: 1 });
    expect(await times("goals", oldGoal.id)).toEqual({ revision: 2, fields: { title: Date.parse(touchedGoal.updatedAt), outcome: Date.parse(oldGoal.updatedAt), completed: Date.parse(oldGoal.updatedAt) } });
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
});

test("Offline edits OE-H3 (decision 0105, 3a) a create is applied once: the change's id is its key, and the same change again answers what it did the first time", async () => {
  await fixture(true, async ({ api, apply, events }) => {
    const todo = { id: crypto.randomUUID(), kind: "todo.create", at: Date.now(), fields: { title: "Made away", notes: "On the train" } };
    const first = await apply(todo);
    expect([first.id, first.result, first.item?.title, first.item?.notes, first.item?.revision]).toEqual([todo.id, "applied", "Made away", "On the train", 1]);
    expect(events).toContain("todos");
    const again = await apply(todo);
    expect([again.result, again.item?.id]).toEqual(["applied", first.item!.id]);
    const goal = { id: crypto.randomUUID(), kind: "goal.create", at: Date.now(), fields: { title: "Learn to swim", outcome: "Swim 50 m", notes: "Lessons on Sunday" } };
    const made = await apply(goal), twice = await apply(goal);
    expect([made.result, made.item?.title, made.item?.outcome, twice.result, twice.item?.id]).toEqual(["applied", "Learn to swim", "Swim 50 m", "applied", made.item!.id]);
    expect(events).toContain("goals");
    const todos = (await (await api("/api/todos")).json() as { todos: Item[] }).todos, goals = (await (await api("/api/goals")).json() as { goals: Item[] }).goals;
    expect([todos.filter(item => item.title === "Made away").length, goals.filter(item => item.title === "Learn to swim").length]).toEqual([1, 1]);
  });
});

test("Offline edits OE-H4 (decision 0105, 3a) an update made on the item's current revision is applied, its fields dated with the device's time, and devices hear of it", async () => {
  await fixture(true, async ({ create, apply, events, times }) => {
    const todo = await create("todos", { title: "Water the plants" }), goal = await create("goals", { title: "Read more", outcome: "A book a month" });
    events.length = 0;
    const at = await later(), due = new Date(Date.now() + 86_400_000).toISOString();
    const answer = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at, fields: { title: "Water the ferns", completed: true, dueAt: due, timeZone: "Asia/Shanghai" } });
    expect([answer.result, answer.item?.title, answer.item?.completed, answer.item?.dueAt, answer.item?.timeZone, answer.item?.revision]).toEqual(["applied", "Water the ferns", true, due, "Asia/Shanghai", 2]);
    expect([await times("todos", todo.id), "changed" in answer.item!]).toEqual([{ revision: 2, fields: { title: at, completed: at, dueAt: at } }, false]);
    expect(events).toEqual(expect.arrayContaining(["todos", "notifications"]));
    const changed = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at: await later(), fields: { outcome: "Two books a month", completed: true } });
    expect([changed.result, changed.item?.outcome, changed.item?.completed, typeof changed.item?.completedAt, changed.item?.revision]).toEqual(["applied", "Two books a month", true, "string", 2]);
    expect(events).toContain("goals");
    // A device's clock ahead of the Host's can't date a change after now.
    const ahead = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 2, at: Date.now() + 3_600_000, fields: { title: "Water the palms" } });
    expect([ahead.result, (await times("todos", todo.id))!.fields.title! <= Date.now()]).toEqual(["applied", true]);
  });
});

test("Offline edits OE-H5 (decision 0105, 3a) once the item moved on, each field the change sets is applied only if the device's time is later than the field's own: different fields both kept, the same field the latest", async () => {
  await fixture(true, async ({ create, patch, apply, read, restart }) => {
    const todo = await create("todos", { title: "Call the plumber" });
    const before = await later();
    // Renamed on the Host after the device's change was made (revision 2); its completion unchanged since it was made.
    await patch("todos", todo.id, { title: "Call the plumber today", expectedRevision: 1 });
    const after = await later();
    const older = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: before, fields: { title: "Call Mario", completed: true } });
    expect([older.result, older.item?.title, older.item?.completed, older.item?.revision]).toEqual(["merged", "Call the plumber today", true, 3]);
    const newer = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: after, fields: { title: "Call Luigi" } });
    expect([newer.result, newer.item?.title, newer.item?.revision]).toEqual(["merged", "Call Luigi", 4]);
    // Older than every field it sets: nothing changes.
    const stale = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: before, fields: { title: "Call nobody" } });
    expect([stale.result, stale.item?.title, stale.item?.revision]).toEqual(["merged", "Call Luigi", 4]);
    expect((await read("todos", todo.id))?.revision).toBe(4);
    // A reminder's time and its zone change together, dated as one (its time): set on the device after the time last changed, before a Host rename, both
    // are taken.
    const vet = await create("todos", { title: "Take the cat to the vet", dueAt: new Date(Date.now() + 86_400_000).toISOString(), timeZone: "Europe/London" });
    const rescheduled = await later();
    await patch("todos", vet.id, { title: "Take Tom to the vet", expectedRevision: 1 });
    const next = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const both = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: vet.id, revision: 1, at: rescheduled, fields: { dueAt: next, timeZone: "America/New_York" } });
    expect([both.result, both.item?.dueAt, both.item?.timeZone, both.item?.title]).toEqual(["merged", next, "America/New_York", "Take Tom to the vet"]);

    const goal = await create("goals", { title: "Save for a bike", outcome: "€800 by June" });
    const early = await later();
    await patch("goals", goal.id, { outcome: "€900 by June", expectedRevision: 1 });
    const late = await later();
    const a = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at: early, fields: { outcome: "€700 by May", title: "Save for a road bike" } });
    expect([a.result, a.item?.outcome, a.item?.title]).toEqual(["merged", "€900 by June", "Save for a road bike"]);
    const b = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at: late, fields: { completed: true, outcome: "€1,000 by July" } });
    expect([b.result, b.item?.outcome, b.item?.completed, b.item?.title]).toEqual(["merged", "€1,000 by July", true, "Save for a road bike"]);

    // An item from before the gate: every field counts its updatedAt.
    await restart(false);
    const old = await create("todos", { title: "Old" });
    await Bun.sleep(15);
    const moved = await patch("todos", old.id, { completed: true, expectedRevision: 1 });
    await restart(true);
    const ago = Date.parse(moved.updatedAt) - 5;
    const lost = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: old.id, revision: 1, at: ago, fields: { title: "Older" } });
    const won = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: old.id, revision: 1, at: await later(), fields: { title: "Newer" } });
    expect([lost.result, lost.item?.title, won.result, won.item?.title]).toEqual(["merged", "Old", "merged", "Newer"]);
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
});

test("Offline edits OE-H6 (decision 0105, 3a) an item that's gone says so; a field the kind doesn't take, another kind or a value the Host refuses is refused, and nothing changes; an item or kind named like an object's own property is no such thing, and the goals stay writable", async () => {
  await fixture(true, async ({ host, api, create, patch, apply, read }) => {
    const todo = await create("todos", { title: "Gone soon" });
    expect((await api(`/api/todos/${todo.id}`, "DELETE", { expectedRevision: 1 })).status).toBe(200);
    const gone = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: Date.now(), fields: { completed: true } });
    expect([gone.result, gone.item]).toEqual(["gone", undefined]);
    const goal = await create("goals", { title: "Kept", outcome: "Stays" });
    const kept = await create("todos", { title: "Kept to-do" });
    const refusals = [
      { kind: "todo.update", item: kept.id, revision: 1, fields: { notes: "New notes" } },
      { kind: "goal.update", item: goal.id, revision: 1, fields: { notes: "New notes" } },
      { kind: "goal.update", item: goal.id, revision: 1, fields: { title: "Fine", todoIds: [] } },
      { kind: "todo.archive", item: kept.id, revision: 1, fields: {} },
      { kind: "todo.update", item: kept.id, revision: 1, fields: { title: "   " } },
      { kind: "todo.create", fields: { title: "With a reminder", completed: true } },
    ];
    for (const change of refusals) {
      const answer = await apply({ id: crypto.randomUUID(), at: Date.now(), ...change });
      expect([change.kind, answer.result, typeof answer.reason]).toEqual([change.kind, "refused", "string"]);
    }
    expect([(await read("todos", kept.id))?.revision, (await read("todos", kept.id))?.title, (await read("goals", goal.id))?.revision]).toEqual([1, "Kept to-do", 1]);
    expect((await (await api("/api/todos")).json() as { todos: Item[] }).todos.some(item => item.title === "With a reminder")).toBe(false);
    // Not a change at all.
    expect((await api("/api/changes/apply", "POST", { kind: "todo.update", fields: {} })).status).toBe(400);
    // An update names its item by its id: anything else (an object's own property) isn't read as a change.
    for (const kind of ["todo.update", "goal.update"]) for (const item of ["__proto__", "constructor"]) {
      const reply = await api("/api/changes/apply", "POST", { id: crypto.randomUUID(), kind, item, revision: 1, at: Date.now(), fields: { title: "Crafted" } });
      expect([kind, item, reply.status]).toEqual([kind, item, 400]);
    }
    // Asked directly, the stores have no such item; and a kind named like one is refused, as any kind that doesn't wait.
    for (const item of ["__proto__", "constructor", "toString"]) for (const fields of [{ title: "Crafted" }, {}]) {
      const answers = [await host.profile.todos.applyUpdate(crypto.randomUUID(), item, 1, Date.now(), fields),
        await host.profile.goals.applyUpdate(crypto.randomUUID(), item, 1, Date.now(), fields)];
      expect([item, fields, ...answers.map(answer => answer.result)]).toEqual([item, fields, "gone", "gone"]);
    }
    for (const kind of ["__proto__", "constructor", "toString"]) expect([kind, (await apply({ id: crypto.randomUUID(), kind, at: Date.now(), fields: { title: "Crafted" } })).result]).toEqual([kind, "refused"]);
    // Goals are still made, changed and deleted, and a change to one still applies.
    const still = await create("goals", { title: "Still writable", outcome: "Made, changed and deleted" });
    expect((await patch("goals", still.id, { title: "Still writable, really", expectedRevision: 1 })).revision).toBe(2);
    expect((await api(`/api/goals/${still.id}`, "DELETE", { expectedRevision: 2 })).status).toBe(200);
    expect((await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at: Date.now(), fields: { completed: true } })).result).toBe("applied");
  });
});

test("Offline edits OE-H7 (decision 0105, 3a) a change sent again (its answer lost), even after the Host restarts and the item moves on, is answered as the first time and not applied again", async () => {
  await fixture(true, async ({ create, patch, apply, read, restart }) => {
    const todo = await create("todos", { title: "Once" });
    const update = { id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: await later(), fields: { title: "Only once" } };
    const made = { id: crypto.randomUUID(), kind: "todo.create", at: Date.now(), fields: { title: "Created once" } };
    const first = await apply(update), created = await apply(made);
    expect([first.result, first.item?.revision, created.result]).toEqual(["applied", 2, "applied"]);
    await restart();
    await patch("todos", todo.id, { title: "Renamed on the Mac", expectedRevision: 2 });
    const again = await apply(update), createdAgain = await apply(made);
    expect([again.result, again.item?.title, again.item?.revision]).toEqual(["applied", "Renamed on the Mac", 3]);
    expect([createdAgain.result, createdAgain.item?.id]).toEqual(["applied", created.item!.id]);
    expect((await read("todos", todo.id))?.revision).toBe(3);
  });
});

test("Offline edits OE-H8 (decision 0105, 3a) applying a change is a content write: one sent for another workspace (its content epoch) is refused before it's read, as any change is", async () => {
  await fixture(true, async ({ host, api, create }) => {
    const todo = await create("todos", { title: "Before a reset" });
    // As after a reset (Data controls): the workspace's epoch has moved on.
    Object.defineProperty(host, "contentEpoch", { get: () => 7, configurable: true });
    const change = { id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: Date.now(), fields: { title: "From the old workspace" } };
    expect((await api("/api/changes/apply", "POST", change, { "x-openox-content-epoch": "6" })).status).toBe(409);
    const current = await api("/api/changes/apply", "POST", change, { "x-openox-content-epoch": "7" });
    expect([current.status, (await current.json() as Answer).result]).toEqual([200, "applied"]);
  });
});

test("Offline edits OE-H9 (decision 0105, 3a) the to-dos' and goals' own documents stay as a build without this reads them: with changes applied they hold no times or answers, which are in their edits records; a deleted item's times go with it, and times written before the gate was off no longer count once the item changed without them", async () => {
  await fixture(true, async live => {
    const { api, create, patch, apply, read, restart, times, stored } = live;
    const todo = await create("todos", { title: "Pay the gas bill" }), goal = await create("goals", { title: "Paint the fence", outcome: "Two coats" });
    const gone = await create("todos", { title: "Short-lived" });
    await patch("todos", todo.id, { title: "Pay the gas and power bills", expectedRevision: 1 });
    const made = await apply({ id: crypto.randomUUID(), kind: "todo.create", at: Date.now(), fields: { title: "Made away" } });
    const merged = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: Date.now(), fields: { completed: true } });
    const changed = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at: Date.now(), fields: { outcome: "Three coats", completed: true } });
    const added = await apply({ id: crypto.randomUUID(), kind: "goal.create", at: Date.now(), fields: { title: "Fix the gate", outcome: "It closes" } });
    expect([made.result, merged.result, changed.result, added.result]).toEqual(["applied", "merged", "applied", "applied"]);
    expect((await api(`/api/todos/${gone.id}`, "DELETE", { expectedRevision: 1 })).status).toBe(200);
    // Every revision stored of the two documents: nothing named changed or applied, at any depth (a delta's path included).
    const names = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(names) : value && typeof value === "object"
      ? Object.entries(value).flatMap(([key, inner]) => [key, ...names(inner)]) : typeof value === "string" ? [value] : [];
    const own = stored(["ox.todos", "ox.goals"]);
    expect([own.some(row => row.kind === "ox.todos"), own.some(row => row.kind === "ox.goals")]).toEqual([true, true]);
    expect(own.filter(row => names(row.content).some(name => name === "changed" || name === "applied"))).toEqual([]);
    // What they hold reads as before: each item exactly as its strict schema has always been, here and in what devices and the agent are answered.
    const todos = (await (await api("/api/todos")).json() as { todos: Item[] }).todos, goals = (await (await api("/api/goals")).json() as { goals: Item[] }).goals;
    expect([...todos.filter(item => !Value.Check(todoSchema, item)), ...goals.filter(item => !Value.Check(goalSchema, item))]).toEqual([]);
    expect([made.item, merged.item, changed.item, added.item].map(item => item && "changed" in item)).toEqual([false, false, false, false]);
    // The edits records hold the times, and the answers.
    expect(stored(["ox.todos.edits", "ox.goals.edits"]).map(row => row.kind).filter((kind, at, all) => all.indexOf(kind) === at).sort()).toEqual(["ox.goals.edits", "ox.todos.edits"]);
    const todoTimes = await times("todos", todo.id), goalTimes = await times("goals", goal.id);
    expect([todoTimes?.revision, (await read("todos", todo.id))?.revision, Object.keys(todoTimes?.fields ?? {}).sort()]).toEqual([3, 3, ["completed", "dueAt", "title"]]);
    expect([goalTimes?.revision, Object.keys(goalTimes?.fields ?? {}).sort()]).toEqual([2, ["completed", "outcome", "title"]]);
    expect([Object.keys((await live.host.profile.todos.edits())!.applied).length, Object.keys((await live.host.profile.goals.edits())!.applied).length]).toEqual([2, 2]);
    // A deleted item's times went with it, a to-do's or a goal's.
    expect(await times("todos", gone.id)).toBeUndefined();
    const brief = await create("goals", { title: "Brief goal", outcome: "Gone soon" });
    expect((await times("goals", brief.id))?.revision).toBe(1);
    expect((await api(`/api/goals/${brief.id}`, "DELETE", { expectedRevision: 1 })).status).toBe(200);
    expect(await times("goals", brief.id)).toBeUndefined();
    // Changed with the gate off, an item's times from before don't count: its updatedAt does.
    const before = Date.now();
    await Bun.sleep(15);
    await restart(false);
    const offline = await patch("goals", goal.id, { title: "Paint the fence white", expectedRevision: 2 });
    await restart(true);
    expect((await times("goals", goal.id))?.revision).toBe(2);
    const late = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 2, at: before, fields: { title: "Paint the fence blue" } });
    expect([late.result, late.item?.title, Date.parse(offline.updatedAt) > before]).toEqual(["merged", "Paint the fence white", true]);
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
});

test("Offline edits OE-H10 (decision 0105, 3a) a reminder going off on the Host changes no field, so a device's earlier change still wins where it's later: on a to-do from before the gate, on one made on the device (dated by the device's time) and on one whose fields keep their own times; a goal made on the device is dated by its time too", async () => {
  await fixture(false, async live => {
    const { create, patch, apply, read, restart, times } = live;
    const zone = "Europe/London", soon = () => new Date(Date.now() + 2_500).toISOString();
    /** Once it's due, the reminder goes off as the Host's own timer sends it (which may have got there first). */
    const rings = async (id: string, dueAt: string) => {
      await Bun.sleep(Math.max(0, Date.parse(dueAt) - Date.now()) + 50);
      await live.host.profile.todos.queueDue((todo, notice) => ({ id: notice, tag: `todo-${todo.id}`, targetUrl: `/#/todos/${todo.id}`, urgency: "normal",
        title: { en: "Reminder", "zh-Hans": "提醒" }, body: { en: todo.title, "zh-Hans": todo.title }, occurredAt: todo.dueAt! }));
      for (let tries = 0; tries < 100 && (await read("todos", id))?.reminder !== "queued"; tries++) await Bun.sleep(20);
      return (await read("todos", id))!;
    };
    // From before the gate (no times of its own): ticked on the device, then its reminder goes off on the Host, then the tick arrives and is taken.
    const garden = await create("todos", { title: "Water the garden", dueAt: soon(), timeZone: zone });
    expect(await times("todos", garden.id)).toBeUndefined();
    const ticked = await later();
    await restart(true);
    expect([(await rings(garden.id, garden.dueAt!)).revision, await times("todos", garden.id).then(entry => entry?.revision)]).toEqual([2, 2]);
    const tick = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: garden.id, revision: 1, at: ticked, fields: { completed: true } });
    expect([tick.result, tick.item?.completed]).toEqual(["merged", true]);
    // Made on the device with its reminder already past, then ticked there before the Host had it: made at the device's time, so the reminder that goes off
    // as soon as the Host has it doesn't beat the tick.
    const made = await later(), past = new Date(Date.now() - 60_000).toISOString(), tickedThere = await later();
    const parcel = await apply({ id: crypto.randomUUID(), kind: "todo.create", at: made, fields: { title: "Post the parcel", dueAt: past, timeZone: zone } });
    expect([parcel.result, (await times("todos", parcel.item!.id))?.fields.completed]).toEqual(["applied", made]);
    expect((await rings(parcel.item!.id, past)).revision).toBe(2);
    const posted = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: parcel.item!.id, revision: 1, at: tickedThere, fields: { completed: true } });
    expect([posted.result, posted.item?.completed]).toEqual(["merged", true]);
    // Fields with times of their own keep them when the reminder goes off: a device change made before a Host rename takes its done (later than the
    // to-do's own) and not its title (the Host's is later).
    const vet = await create("todos", { title: "Book the vet", dueAt: soon(), timeZone: zone });
    const between = await later();
    await patch("todos", vet.id, { title: "Book the vet for Rex", expectedRevision: 1 });
    const renamed = (await times("todos", vet.id))!.fields.title;
    expect([(await rings(vet.id, vet.dueAt!)).revision, await times("todos", vet.id)]).toEqual([3, { revision: 3, fields: expect.objectContaining({ title: renamed }) }]);
    const both = await apply({ id: crypto.randomUUID(), kind: "todo.update", item: vet.id, revision: 1, at: between, fields: { title: "Book the vet for Max", completed: true } });
    expect([both.result, both.item?.title, both.item?.completed]).toEqual(["merged", "Book the vet for Rex", true]);
    // A goal made on the device and renamed there before the Host had it, which then moves on without its title changing (a status update): made at the
    // device's time, so the rename is still later than the title's own time, and taken.
    const planned = await later(), renamedThere = await later();
    await Bun.sleep(50);
    const trip = await apply({ id: crypto.randomUUID(), kind: "goal.create", at: planned, fields: { title: "Plan a trip", outcome: "Booked by May" } });
    expect((await times("goals", trip.item!.id))?.fields.title).toBe(planned);
    await live.host.profile.goals.update(trip.item!.id, { expectedRevision: 1, status: "Looked at flights to Lisbon", headline: "Flights checked" });
    const renamedTrip = await apply({ id: crypto.randomUUID(), kind: "goal.update", item: trip.item!.id, revision: 1, at: renamedThere, fields: { title: "Plan a trip to Lisbon" } });
    expect([renamedTrip.result, renamedTrip.item?.title, renamedTrip.item?.revision]).toEqual(["merged", "Plan a trip to Lisbon", 3]);
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
}, 30_000);

test("Offline edits OE-H11 (decision 0105, 3a) the answers kept for changes sent again are bounded: those more than 30 days older than the newest go, and past 10,000 the oldest go", () => {
  const day = 24 * 60 * 60 * 1000, now = Date.now(), receipt = (at: number) => ({ at, result: "applied" as const, id: crypto.randomUUID() });
  const edits: Edits = { changed: {}, applied: { old: receipt(now - 31 * day), recent: receipt(now - 29 * day) } };
  keepReceipt(edits, "new", receipt(now));
  expect(Object.keys(edits.applied).sort()).toEqual(["new", "recent"]);
  const full: Edits = { changed: {}, applied: Object.fromEntries(Array.from({ length: 10_000 }, (_, at) => [`r${at}`, receipt(now - day + at)])) };
  keepReceipt(full, "newest", receipt(now));
  expect([Object.keys(full.applied).length, "r0" in full.applied, "r1" in full.applied, "newest" in full.applied]).toEqual([10_000, false, true, true]);
});

test("Offline edits OE-H12 (decision 0105, 3a) a Host that can't save (its disk full) answers 503 and changes nothing, so the device keeps the change and sends it again; only what can't be read as a change is said to be so (400, invalid_change)", async () => {
  await fixture(true, async ({ host, api, create, apply, read }) => {
    const todo = await create("todos", { title: "Pay the water bill" }), goal = await create("goals", { title: "Run a 10k", outcome: "Under an hour" });
    const full = () => Promise.reject(new Error("SQLITE_FULL: database or disk is full"));
    const stores = [host.profile.todos, host.profile.goals] as const, saved = stores.map(store => [store.applyCreate, store.applyUpdate] as const);
    for (const store of stores) Object.assign(store, { applyCreate: full, applyUpdate: full });
    const changes = [
      { kind: "todo.update", item: todo.id, revision: 1, fields: { completed: true } }, { kind: "todo.create", fields: { title: "Never made" } },
      { kind: "goal.update", item: goal.id, revision: 1, fields: { title: "Run a half marathon" } }, { kind: "goal.create", fields: { title: "Never made", outcome: "Ever" } },
    ];
    try {
      for (const change of changes) {
        const reply = await api("/api/changes/apply", "POST", { id: crypto.randomUUID(), at: Date.now(), ...change });
        const body = await reply.json() as { code?: string; result?: string };
        expect([change.kind, reply.status, body.code, body.result]).toEqual([change.kind, 503, undefined, undefined]);
      }
    } finally { stores.forEach((store, at) => Object.assign(store, { applyCreate: saved[at]![0], applyUpdate: saved[at]![1] })); }
    expect([(await read("todos", todo.id))?.revision, (await read("goals", goal.id))?.revision]).toEqual([1, 1]);
    expect((await (await api("/api/todos")).json() as { todos: Item[] }).todos.some(item => item.title === "Never made")).toBe(false);
    // What isn't a change says so, with its own code; once the Host can save, the same change applies.
    for (const body of [{ kind: "todo.update", fields: {} }, { id: crypto.randomUUID(), kind: "goal.update", item: "constructor", revision: 1, at: Date.now(), fields: {} }]) {
      const reply = await api("/api/changes/apply", "POST", body);
      expect([reply.status, (await reply.json() as { code?: string }).code]).toEqual([400, "invalid_change"]);
    }
    expect((await apply({ id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at: Date.now(), fields: { completed: true } })).result).toBe("applied");
  });
});


/** Decision 0105 (3b): MEMORY.md as the Host has it, and set as the person sets it at the computer. */
const memory = async (host: Host) => (await host.profile.memorySnapshot()).text;
const setMemory = async (host: Host, text: string) => { await host.profile.writeFile("MEMORY.md", text, await memory(host)); };
/** Counts the Host's writes to MEMORY.md from now on. */
function memoryWrites(host: Host) {
  const writes: string[] = [], write = host.profile.writeFile.bind(host.profile);
  host.profile.writeFile = async (path, ...rest) => { if (path === "MEMORY.md") writes.push(String(rest[0])); return write(path, ...rest); };
  return writes;
}
const memoryChange = (base: string, text: string) => ({ id: crypto.randomUUID(), kind: "memory.text", at: Date.now(), fields: { base, text } });

test("Offline edits OE-H13 (decision 0105, 3b) memory changed on a device without the Host: with MEMORY.md still as the device started from, its text is written, once; sent again it's answered the same and nothing is written, after a restart too; text the Host already has is applied without a write", async () => {
  await fixture(true, async live => {
    const { host, apply, events, restart } = live;
    const base = "- Likes tea\n- Lives in Leeds\n", text = "- Likes green tea\n- Lives in Leeds\n- Walks to work\n";
    await setMemory(host, base);
    const writes = memoryWrites(host), change = memoryChange(base, text);
    events.length = 0;
    const answer = await apply(change);
    expect([answer, await memory(host), writes]).toEqual([{ id: change.id, result: "applied" }, text, [text]]);
    // Devices hear of it as of any change to memory.
    expect(events).toEqual(expect.arrayContaining(["settings", "review"]));
    // Its answer lost, and one of its lines removed at the computer since: sent again it's answered as the first time, and the line stays removed (taken
    // anew, the change would be kept, and that line suggested again).
    await setMemory(host, "- Likes green tea\n- Lives in Leeds\n");
    const resent = memoryWrites(host);
    expect([await apply(change), await memory(host), resent, (await host.profile.review.list()).candidates]).toEqual([answer, "- Likes green tea\n- Lives in Leeds\n", [], []]);
    // Changed at the computer since, the same change again is answered as the first time: nothing written, nothing suggested.
    await setMemory(host, "- Likes coffee\n");
    const again = memoryWrites(live.host);
    expect([await apply(change), await memory(host), again]).toEqual([answer, "- Likes coffee\n", []]);
    await restart();
    const afterRestart = memoryWrites(live.host);
    expect([await apply(change), await memory(live.host), afterRestart]).toEqual([answer, "- Likes coffee\n", []]);
    // What the Host already has is applied, and not written again.
    const same = memoryChange("- Likes tea\n", "- Likes coffee\n");
    expect([await apply(same), afterRestart]).toEqual([{ id: same.id, result: "applied" }, []]);
    expect((await live.host.profile.review.list()).candidates).toEqual([]);
    // Changed at the computer just as the device's change is written: decided again on what it is now, so the computer's edit stays and the device's
    // line goes to Review.
    const racing = memoryChange("- Likes coffee\n", "- Likes coffee\n- Rides a bike\n"), write = live.host.profile.writeFile.bind(live.host.profile);
    let raced = false;
    live.host.profile.writeFile = async (path, ...rest) => {
      if (path === "MEMORY.md" && !raced) { raced = true; await write("MEMORY.md", "- Likes coffee\n- Plays golf\n"); }
      return write(path, ...rest);
    };
    expect([await apply(racing), await memory(live.host), (await live.host.profile.review.list()).candidates.map(candidate => candidate.data.type === "memory" && candidate.data.text)])
      .toEqual([{ id: racing.id, result: "kept", review: 1, removed: 0, cut: 0 }, "- Likes coffee\n- Plays golf\n", ["Rides a bike"]]);
  });
});

test("Offline edits OE-H14 / PUX-15 (decision 0105, 3b) memory changed on the Host meanwhile: keep both texts when Review shortens a line, including after restart and retry", async () => {
  await fixture(true, async live => {
    const { host, apply, restart, stored } = live;
    // The Host removed a line and added one.
    const base = "- Likes tea\n- Lives in Leeds\n- Has a cat called Tom\n- Owns a bike\n", atHost = "- Likes tea\n- Lives in Leeds\n- Has a cat called Tom\n- Plays chess on Sundays\n";
    await setMemory(host, atHost);
    const long = `Reads ${"very ".repeat(240)}long books on trains`;
    // Changed one line, removed two (one the Host removed too), added two (one twice), one the Host has too, one that's too long, and an empty one.
    const text = `- Likes green tea\n- Lives in Leeds\n- Walks to work\n\n- Swims on Fridays\n- Plays chess on Sundays\n* Walks to work\n- ${long}\n`;
    const writes = memoryWrites(host), change = memoryChange(base, text);
    live.events.length = 0;
    const answer = await apply(change);
    expect([answer, await memory(host), writes]).toEqual([{ id: change.id, result: "kept", review: 4, removed: 2, cut: 1, file: expect.any(String) }, atHost, []]);
    // Devices hear of its suggestions.
    expect(live.events).toContain("review");
    const candidates = (await host.profile.review.list()).candidates, texts = candidates.map(candidate => candidate.data.type === "memory" ? candidate.data.text : "").toSorted();
    const cutText = texts.find(line => line.startsWith("Reads ")) ?? "";
    expect(texts).toEqual(["Likes green tea", cutText, "Swims on Fridays", "Walks to work"]);
    expect(candidates.map(candidate => [candidate.data.type === "memory" && candidate.data.classification, candidate.reason, candidate.origin, candidate.status]))
      .toEqual(Array(4).fill(["explicit", "Changed on Fixture device while away", { kind: "manual", conversationId: null }, "pending"]));
    // Cut at a word, with "…", within what a suggestion takes; each an ordinary suggestion a build without this reads.
    expect([cutText.length <= 1_000, cutText.endsWith(" very…"), long.startsWith(cutText.slice(0, -1)), candidates.every(candidate => Value.Check(reviewCandidateSchema, candidate))])
      .toEqual([true, true, true, true]);
    // Sent again, after a restart too: the same answer, nothing more suggested, nothing written; the answers are kept in a document of their own.
    expect([await apply(change), (await host.profile.review.list()).candidates.length]).toEqual([answer, 4]);
    await restart();
    expect([await apply(change), (await live.host.profile.review.list()).candidates.length, await memory(live.host)]).toEqual([answer, 4, atHost]);
    expect((await live.host.profile.textSnapshot(answer.file!)).text).toBe(text);
    expect(stored(["ox.memory.offline"]).length).toBeGreaterThan(0);
    // Accepting a suggestion adds its line, as for any other (after a blank line, as Accept does).
    const walk = (await live.host.profile.review.list()).candidates.find(candidate => candidate.data.type === "memory" && candidate.data.text === "Walks to work")!;
    const accepted = await live.api(`/api/review/${walk.id}/accept`, "POST", { expectedRevision: walk.revision, expectedSourceRevision: (await live.host.profile.memorySnapshot()).revision });
    expect([accepted.status, await memory(live.host)]).toEqual([200, `${atHost}\n- Walks to work\n`]);
  });
});

test("Offline edits OE-H15 (decision 0105, 3b) memory changes are offered only with the gate: without it the settings don't say so and nothing applies one; with it a memory change that isn't one (not text, too long, naming an item) is refused, and memory stays", async () => {
  await fixture(false, async ({ host, api, stored }) => {
    const features = ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features;
    expect([features.offlineEdits, features.offlineMemory]).toEqual([undefined, undefined]);
    await setMemory(host, "- Likes tea\n");
    expect((await api("/api/changes/apply", "POST", memoryChange("- Likes tea\n", "- Likes coffee\n"))).status).toBe(404);
    expect([await memory(host), (await host.profile.review.list()).candidates, stored(["ox.memory.offline"])]).toEqual(["- Likes tea\n", [], []]);
  });
  await fixture(true, async ({ host, api, apply }) => {
    const features = ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features;
    expect([features.offlineEdits, features.offlineMemory]).toEqual([true, true]);
    await setMemory(host, "- Likes tea\n");
    for (const fields of [{ base: "- Likes tea\n", text: 7 }, { base: null, text: "- Likes coffee\n" }, { text: "- Likes coffee\n" }, { base: "- Likes tea\n", text: "x".repeat(524_289) },
      { base: "- Likes tea\n", text: "记".repeat(200_000) }, { base: "- Likes tea\n", text: "- Likes coffee\n", notes: "More" }]) {
      const answer = await apply({ id: crypto.randomUUID(), kind: "memory.text", at: Date.now(), fields });
      expect([answer.result, typeof answer.reason]).toEqual(["refused", "string"]);
    }
    const named = await api("/api/changes/apply", "POST", { ...memoryChange("- Likes tea\n", "- Likes coffee\n"), item: crypto.randomUUID(), revision: 1 });
    expect([named.status, ((await named.json()) as { result?: string }).result]).toEqual([200, "refused"]);
    expect([await memory(host), (await host.profile.review.list()).candidates]).toEqual(["- Likes tea\n", []]);
  });
});

test("Offline edits OE-H16 (decision 0105, 3b) when Review can't take every line of a kept change, none go there: the device's whole text is saved as a file the Files page shows, named for the device and the change's time, once; with Review empty but more lines than it holds, the same; and if Review fills up mid-way, the lines made stay and the file is written", async () => {
  await fixture(true, async ({ host, api, apply, events }) => {
    const owner = { kind: "manual" as const, conversationId: null }, reason = "Entered by the owner.";
    const fill = async (count: number) => { for (let at = 0; at < count; at++) await host.profile.review.create({ data: { type: "memory", text: `Fact ${at}`, classification: "explicit" }, reason }, `fill-${at}`, owner); };
    const suggested = async () => (await host.profile.review.list()).candidates.flatMap(candidate => candidate.data.type === "memory" && candidate.reason !== reason ? [candidate.data.text] : []).toSorted();
    const stamp = (at: number) => { const date = new Date(at), pad = (value: number) => String(value).padStart(2, "0"); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`; };
    const named = (at: number, suffix = "") => `Memory from Fixture device, ${stamp(at)}${suffix}.md`;
    const read = async (path: string) => (await host.profile.textSnapshot(path)).text;
    const listed = async () => ((await (await api("/api/files?path=")).json()) as { entries: { name: string }[] }).entries.map(entry => entry.name).filter(name => name.startsWith("Memory from")).toSorted();
    const files: string[] = [], write = host.profile.writeFile.bind(host.profile);
    host.profile.writeFile = async (path, ...rest) => { if (path !== "MEMORY.md") files.push(path); return write(path, ...rest); };
    const change = (text: string, minutesAgo: number) => ({ ...memoryChange("- Likes tea\n", text), at: Date.now() - minutesAgo * 60_000 });
    await setMemory(host, "- Likes coffee\n");
    // More new lines than Review holds, with Review empty: a file, no suggestion, memory as the Mac has it.
    const many = change(`- Likes tea\n${Array.from({ length: 201 }, (_, at) => `- Fact from the phone ${at}\n`).join("")}`, 30);
    const manyAnswer = await apply(many);
    expect([manyAnswer, await read(named(many.at)), await suggested(), await memory(host)])
      .toEqual([{ id: many.id, result: "kept", review: 0, removed: 0, cut: 0, file: named(many.at) }, many.fields.text, [], "- Likes coffee\n"]);
    // Review full: the same; devices hear of the file; sent again, the same answer and nothing written.
    await fill(200);
    const full = change("- Likes tea\n- Rides a bike\n- Plays golf\n", 20);
    events.length = 0;
    const fullAnswer = await apply(full);
    expect([fullAnswer, await read(named(full.at)), await suggested(), await memory(host), events.includes("library")])
      .toEqual([{ id: full.id, result: "kept", review: 0, removed: 0, cut: 0, file: named(full.at) }, full.fields.text, [], "- Likes coffee\n", true]);
    expect([await apply(full), files]).toEqual([fullAnswer, [named(many.at), named(full.at)]]);
    // Another change in the same minute has a file of its own.
    const twin = { ...change("- Likes tea\n- Sings in a choir\n", 0), at: full.at };
    expect([(await apply(twin)).file, await listed()]).toEqual([named(full.at, " (2)"), [named(many.at), named(full.at), named(full.at, " (2)")].toSorted()]);
    // Review filling up mid-way (another suggestion landed after the room was checked): the line made stays, and the whole text goes to a file too.
    for (const candidate of (await host.profile.review.list()).candidates.slice(0, 10)) await host.profile.review.delete(candidate.id, candidate.revision);
    const create = host.profile.review.create.bind(host.profile.review);
    let calls = 0;
    host.profile.review.create = async (...args) => {
      if (++calls === 2) throw new OxError("limit_exceeded", "This preview's review or request-receipt limit was reached.");
      return create(...args);
    };
    const midway = change("- Likes tea\n- Grows tomatoes\n- Walks the dog\n- Reads poetry\n", 10);
    const midwayAnswer = await apply(midway);
    host.profile.review.create = create;
    expect([midwayAnswer, await read(named(midway.at)), await suggested()])
      .toEqual([{ id: midway.id, result: "kept", review: 1, removed: 0, cut: 0, file: named(midway.at) }, midway.fields.text, ["Grows tomatoes"]]);
    expect([await apply(midway), await suggested(), files.length]).toEqual([midwayAnswer, ["Grows tomatoes"], 4]);
  });
});

test("Offline edits OE-H16b (decision 0105, 3b) memory longer than a Profile text file takes (200 KB) goes to a file in parts the store accepts, split at lines (a line too long for one, at a character), each part named after the first; together they're the device's whole text, and sent again nothing new is written", async () => {
  await fixture(true, async ({ host, apply }) => {
    for (let at = 0; at < 200; at++) await host.profile.review.create({ data: { type: "memory", text: `Fact ${at}`, classification: "explicit" }, reason: "Entered by the owner." },
      `fill-${at}`, { kind: "manual", conversationId: null });
    const stamp = (at: number) => { const date = new Date(at), pad = (value: number) => String(value).padStart(2, "0"); return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}.${pad(date.getMinutes())}`; };
    const bytes = (text: string) => new TextEncoder().encode(text).length;
    const files: string[] = [], write = host.profile.writeFile.bind(host.profile);
    host.profile.writeFile = async (path, ...rest) => { if (path !== "MEMORY.md") files.push(path); return write(path, ...rest); };
    const parts = async (first: string, count: number) => {
      const names = Array.from({ length: count }, (_, at) => at ? first.replace(/\.md$/, ` (part ${at + 1}).md`) : first);
      return { names, texts: await Promise.all(names.map(async name => (await host.profile.textSnapshot(name)).text)) };
    };
    // About 300 KB of lines, changed on the Mac and on the phone: two parts.
    const base = Array.from({ length: 5_500 }, (_, at) => `- Fact number ${at} worth remembering for a long while\n`).join("");
    await setMemory(host, `${base}- Plays chess\n`);
    const text = `${base}- Rides a bike\n`, change = { ...memoryChange(base, text), at: Date.now() - 20 * 60_000 }, first = `Memory from Fixture device, ${stamp(change.at)}.md`;
    expect(bytes(text)).toBeGreaterThan(250 * 1024);
    const answer = await apply(change);
    const written = await parts(first, 2);
    expect([answer, written.texts.join("") === text, written.texts.map(part => bytes(part) <= 200 * 1024 && part.endsWith("\n")), files])
      .toEqual([{ id: change.id, result: "kept", review: 0, removed: 0, cut: 0, file: first, parts: 2 }, true, [true, true], written.names]);
    expect([await apply(change), files.length]).toEqual([answer, 2]);
    // One line of 250 KB (two- and three-byte characters): split at a character, whole again when joined.
    const line = "记忆é".repeat(40_000), long = { ...memoryChange(base, `- Likes tea\n${line}\n`), at: Date.now() - 10 * 60_000 }, longFirst = `Memory from Fixture device, ${stamp(long.at)}.md`;
    const longAnswer = await apply(long), longParts = await parts(longFirst, 2);
    expect([longAnswer.file, longAnswer.parts, longParts.texts.join("") === long.fields.text, longParts.texts.every(part => bytes(part) <= 200 * 1024)]).toEqual([longFirst, 2, true, true]);
  });
});

// Decision 0105 (step 3, 3c): a card in a chat answered on a device without the Host. A scripted model runs the script in a message ("run:…") and then
// says what it returned ("OUTPUT …"), so a request waits on the card its script asks, and goes on once it's answered.
type CardView = { busy: boolean; pendingPrompt?: { id: string; prompt: string; options: string[] }; blocks: { kind: Record<string, unknown> }[];
  messages: { role: string; content: unknown }[] };
const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("\n") : "";
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-cards", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const cardModel = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (request.method === "GET") return Response.json({ data: [{ id: "fixture" }] });
  const body = await request.json() as { messages: { role: string; content: unknown }[]; tools?: unknown[] };
  const last = body.messages.at(-1)!, latest = textOf(body.messages.findLast(message => message.role === "user")?.content);
  const encoded = /run:([A-Za-z0-9+/=]+)/.exec(latest)?.[1];
  // A step that goes on a while after its card is answered (the model it asks is slow).
  if (latest === "Slow generate") await Bun.sleep(3_000);
  const events = last.role === "tool" ? [chunk({ role: "assistant", content: `OUTPUT ${textOf(last.content)}` }), chunk({}, "stop")]
    : encoded && body.tools?.length ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function",
      function: { name: "execute", arguments: JSON.stringify({ purpose: "Card step", source: Buffer.from(encoded, "base64").toString("utf8") }) } }] }), chunk({}, "tool_calls")]
    : [chunk({ role: "assistant", content: "Done." }), chunk({}, "stop")];
  return new Response(events.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
} });
afterAll(() => cardModel.stop(true));
const script = (source: string) => `run:${Buffer.from(source).toString("base64")}`;
async function untilView(api: Fixture["api"], chat: number, done: (view: CardView) => boolean, timeout = 20_000) {
  for (const deadline = Date.now() + timeout; ; await Bun.sleep(40)) {
    const view = await (await api(`/api/conversations/${chat}`)).json() as CardView;
    if (done(view)) return view;
    if (Date.now() > deadline) throw new Error(`The chat never got there: ${JSON.stringify({ busy: view.busy, pendingPrompt: view.pendingPrompt, last: textOf(view.messages.at(-1)?.content).slice(0, 300) })}`);
  }
}
/** A chat with the scripted model. */
async function cardChat(api: Fixture["api"]) {
  expect((await api("/api/settings/providers/custom", "PUT", { name: "Card fixture", baseUrl: `http://127.0.0.1:${cardModel.port}/v1`, models: ["fixture"] })).status).toBe(200);
  return ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
}
/** Sends a script and waits for the card it asks. */
async function waitingOn(api: Fixture["api"], chat: number, source: string) {
  expect((await api(`/api/conversations/${chat}/messages`, "POST", { text: script(source), requestId: crypto.randomUUID() })).status).toBe(202);
  return (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
}
const scheduleCard = (name: string) => `return await ox.schedule.create({ purpose: "Schedule", name: ${JSON.stringify(name)}, frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 86_400_000).toISOString())}, prompt: "Water the plants" });`;
const schedules = async (api: Fixture["api"]) => ((await (await api("/api/schedules")).json()) as { schedules: { name: string }[] }).schedules.map(schedule => schedule.name);
/** A card asked in a chat as a step asks it (`step`, the function asking it: a form, a hand-off, an approval its function asks itself), with nothing
 * behind it but its answer. */
function asked(host: Host, chat: number, request: object, name = "fixture.card") {
  const step = { name, purpose: "", status: "running" };
  const answer = (host.profile as unknown as { ask(id: number, request: object, signal: AbortSignal, clock: { pause(): void; resume(): void }, step: object, publish: () => Promise<void>): Promise<unknown> })
    .ask(chat, request, new AbortController().signal, { pause() {}, resume() {} }, step, async () => {});
  answer.catch(() => {});
  return { step, answer };
}
const cardChange = (chat: number, card: string, answer: object) => ({ id: crypto.randomUUID(), kind: "card.answer", at: Date.now(), fields: { chat, card, ...answer } });

test("Offline edits OE-H17 (decision 0105, 3c) a card answered on a device without the Host is given once while its chat still waits on it, as the chat's own respond route gives it: the request goes on; sent again (its answer lost) it's answered the same, nothing more given; a choice the agent asked (its option) too; devices hear of it", async () => {
  await fixture(true, async ({ api, apply, events }) => {
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineCards).toBe(true);
    const chat = await cardChat(api);
    const card = await waitingOn(api, chat, scheduleCard("Water plants"));
    expect(card.options).toEqual(["Approve", "Approve for this task", "Always approve", "Deny"]);
    const change = cardChange(chat, card.id, { answer: "Approve" }), before = events.length;
    expect(await apply(change)).toEqual({ id: change.id, result: "applied" });
    const done = await untilView(api, chat, view => !view.busy && view.messages.at(-1)?.role === "assistant");
    expect([await schedules(api), textOf(done.messages.at(-1)!.content)]).toEqual([["Water plants"], expect.stringContaining("OUTPUT")]);
    expect(done.blocks.filter(block => block.kind.type === "confirm").map(block => [block.kind.answer, block.kind.cards])).toEqual([["Approve", [card.id]]]);
    expect(events.slice(before)).toContain("conversation");
    // Its answer lost, the same change again: answered as the first time, not as a card that no longer waits; nothing more is made.
    expect(await apply(change)).toEqual({ id: change.id, result: "applied" });
    expect(await schedules(api)).toEqual(["Water plants"]);

    // A choice's option (a custom answer too), and a form with nothing secret, its values.
    const choice = await waitingOn(api, chat, `return await ox.user.choose({ purpose: "Ask", body: "Tea or coffee?", options: ["Tea", "Coffee"] });`);
    expect((await apply(cardChange(chat, choice.id, { answer: "Coffee" }))).result).toBe("applied");
    const chosen = await untilView(api, chat, view => !view.busy && textOf(view.messages.at(-1)?.content).startsWith("OUTPUT"));
    expect(textOf(chosen.messages.at(-1)!.content)).toContain("Coffee");
  });
}, 60_000);

test("Offline edits OE-H18 (decision 0105, 3c) a card that no longer waits gets nothing: answered at the Mac meanwhile, the answer says so with what was answered; the request stopped, or the Host restarted since, it says the card had ended; each answered the same when sent again", async () => {
  await fixture(true, async ({ api, apply, restart }) => {
    const chat = await cardChat(api);
    const answered = await waitingOn(api, chat, scheduleCard("Answered at the Mac"));
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: answered.id, answer: "Deny" })).status).toBe(200);
    await untilView(api, chat, view => !view.busy);
    const late = cardChange(chat, answered.id, { answer: "Approve" });
    expect(await apply(late)).toEqual({ id: late.id, result: "ended", answer: "Deny" });
    expect(await apply(late)).toEqual({ id: late.id, result: "ended", answer: "Deny" });
    // Answered at the Mac while its step goes on (the model it then asks is slow): said at once, with that answer.
    const slow = await waitingOn(api, chat, `return await ox.provider.generate({ purpose: "Generate", id: "custom", model: "fixture", messages: [{ role: "user", content: "Slow generate" }], maxOutputTokens: 16 });`);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: slow.id, answer: "Approve" })).status).toBe(200);
    const during = cardChange(chat, slow.id, { answer: "Deny" });
    expect([await apply(during), ((await (await api(`/api/conversations/${chat}`)).json()) as CardView).busy]).toEqual([{ id: during.id, result: "ended", answer: "Approve" }, true]);
    await untilView(api, chat, view => !view.busy);
    // An answer never reaches another card: answered at the Mac, the request now waits on its next card; the device's answer to the first ends, and the
    // next one waits as it was.
    const first = await waitingOn(api, chat, `const drink = await ox.user.choose({ purpose: "Ask", body: "Tea or coffee?", options: ["Tea", "Coffee"] });
const milk = await ox.user.choose({ purpose: "Ask", body: "Milk?", options: ["Yes", "No"] });
return [drink, milk];`);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: first.id, answer: "Tea" })).status).toBe(200);
    const next = (await untilView(api, chat, view => !!view.pendingPrompt && view.pendingPrompt.id !== first.id)).pendingPrompt!;
    const toFirst = cardChange(chat, first.id, { answer: "Coffee" });
    expect(await apply(toFirst)).toEqual({ id: toFirst.id, result: "ended", answer: "Tea" });
    expect((await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id).toBe(next.id);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: next.id, answer: "No" })).status).toBe(200);
    const said = textOf((await untilView(api, chat, view => !view.busy && textOf(view.messages.at(-1)?.content).startsWith("OUTPUT"))).messages.at(-1)!.content);
    expect([said.includes("Tea"), said.includes("No"), said.includes("Coffee")]).toEqual([true, true, false]);

    const stopped = await waitingOn(api, chat, scheduleCard("Stopped at the Mac"));
    expect((await api(`/api/conversations/${chat}/stop`, "POST", {})).status).toBe(200);
    await untilView(api, chat, view => !view.busy && !view.pendingPrompt);
    const afterStop = cardChange(chat, stopped.id, { answer: "Approve" });
    expect(await apply(afterStop)).toEqual({ id: afterStop.id, result: "ended" });

    // A card no device may answer (a model provider's delete), answered at the Mac: refused all the same, before the restart and after it (from what the
    // chat keeps of it).
    const unlisted = await waitingOn(api, chat, `return await ox.provider.delete({ purpose: "Remove the provider", id: "custom" });`);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: unlisted.id, answer: "Deny" })).status).toBe(200);
    await untilView(api, chat, view => !view.busy);
    const early = await apply(cardChange(chat, unlisted.id, { answer: "Approve" }));
    expect([early.result, typeof early.reason]).toEqual(["refused", "string"]);

    const restarted = await waitingOn(api, chat, scheduleCard("Before a restart"));
    await restart();
    const late2 = await apply(cardChange(chat, unlisted.id, { answer: "Approve" }));
    expect([late2.result, typeof late2.reason]).toEqual(["refused", "string"]);
    const afterRestart = cardChange(chat, restarted.id, { answer: "Approve" });
    expect(await apply(afterRestart)).toEqual({ id: afterRestart.id, result: "ended" });
    // What the chat keeps says it after the restart too: the card answered at the Mac, with its answer (from another device now).
    const another = cardChange(chat, answered.id, { answer: "Approve" });
    expect(await apply(another)).toEqual({ id: another.id, result: "ended", answer: "Deny" });
    // Nothing was given: no schedule, and the chat waits on nothing.
    expect([await schedules(api), (await untilView(api, chat, view => !view.busy)).pendingPrompt]).toEqual([[], undefined]);
    // A card this chat never asked, and a chat that isn't there: ended too.
    for (const unknown of [cardChange(chat, crypto.randomUUID(), { answer: "Approve" }), cardChange(9_999, crypto.randomUUID(), { answer: "Approve" })]) {
      expect(await apply(unknown)).toEqual({ id: unknown.id, result: "ended" });
    }
  });
}, 90_000);

test("Offline edits OE-H19 (decision 0105, 3c) only listed cards take an answer from a device; anything else is refused even if sent, and the card still waits: Always approve, a hand-off (I'll do it myself, I'll do it, a page), a form with a secret or the Mac password, a form a Host function asks; keys and sign-ins (a secret's delete and its own choice, a model provider's delete, a browser extension's install, a sign-in with a saved login); an action not on the list; an approval that writes a permission; with the gate off no route, no feature, and nothing new kept or shown", async () => {
  // With OPENOX_IMPLICIT_PLANNING (and the proactive agent) a schedule's delete and a goal's follow-through in a chat the person started take no card, so
  // there'd be none to check.
  const planned = ["OPENOX_IMPLICIT_PLANNING"];
  await fixture(false, async ({ api, stored }) => {
    const features = ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features;
    expect(features.offlineCards).toBeUndefined();
    // A one-time check in this chat (its approval writes that run's consent): the card and its step say nothing new.
    const chat = await cardChat(api), card = await waitingOn(api, chat, `return await ox.schedule.create({ purpose: "Check back", name: "Gate off", prompt: "Check back",
  frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 10 * 86_400_000).toISOString())}, conversation: "current" });`);
    const confirms = (view: CardView) => view.blocks.filter(block => block.kind.type === "confirm")
      .map(block => [block.kind.answer ?? null, "cards" in block.kind, "grants" in block.kind, "offline" in block.kind]);
    expect(confirms(await untilView(api, chat, view => !!view.pendingPrompt))).toEqual([[null, false, false, false]]);
    expect((await api("/api/changes/apply", "POST", cardChange(chat, card.id, { answer: "Approve" }))).status).toBe(404);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Deny" })).status).toBe(200);
    expect(confirms(await untilView(api, chat, view => !view.busy))).toEqual([["Deny", false, false, false]]);
    expect(stored(["ox.cards.offline"])).toEqual([]);
  });
  await fixture(true, async ({ host, api, apply }) => {
    const chat = await cardChat(api), card = await waitingOn(api, chat, scheduleCard("Refused"));
    const refused = async (change: ReturnType<typeof cardChange>) => {
      const answer = await apply(change);
      expect([answer.result, typeof answer.reason]).toEqual(["refused", "string"]);
    };
    // The chat's view says which waiting cards a device may answer, and with what: this one (a schedule's create, on the list), Approve and Deny (not
    // Approve for this task, nor Always approve).
    const offline = async () => {
      const view = await untilView(api, chat, view => !!view.pendingPrompt);
      return view.blocks.find(block => block.kind.promptId === view.pendingPrompt!.id)?.kind.offline;
    };
    expect(await offline()).toEqual(["Approve", "Deny"]);
    for (const answer of ["Always approve", "I'll do it myself", "I'll do it", "Let OpenOx try", "Maybe"]) await refused(cardChange(chat, card.id, { answer }));
    for (const shape of [{ values: { city: "York" } }, { cancel: true }, {}, { answer: "Approve", cancel: true }, { answer: "" }, { answer: 7 }]) await refused(cardChange(chat, card.id, shape));
    for (const fields of [{ chat, answer: "Approve" }, { card: card.id, answer: "Approve" }, { chat: "1", card: card.id, answer: "Approve" }]) {
      await refused({ id: crypto.randomUUID(), kind: "card.answer", at: Date.now(), fields } as unknown as ReturnType<typeof cardChange>);
    }
    const named = await api("/api/changes/apply", "POST", { ...cardChange(chat, card.id, { answer: "Approve" }), item: crypto.randomUUID(), revision: 1 });
    expect(((await named.json()) as { result?: string }).result).toBe("refused");
    // Still waiting, it takes an answer that may wait.
    expect((await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id).toBe(card.id);
    expect((await apply(cardChange(chat, card.id, { answer: "Deny" }))).result).toBe("applied");
    await untilView(api, chat, view => !view.busy);
    expect(await schedules(api)).toEqual([]);
    // One answer per change: none, or two at once, is refused where either alone would be taken (a choice takes any words, a form its values).
    const choice = await waitingOn(api, chat, `return await ox.user.choose({ purpose: "Ask", body: "Tea or coffee?", options: ["Tea", "Coffee"] });`);
    await refused(cardChange(chat, choice.id, {}));
    expect((await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id).toBe(choice.id);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: choice.id, answer: "Tea" })).status).toBe(200);
    await untilView(api, chat, view => !view.busy);
    const trip = asked(host, chat, { kind: "form", title: "Trip details", body: "Where to?", fields: [{ name: "city", label: "City" }] });
    const tripCard = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
    await refused(cardChange(chat, tripCard.id, { answer: "York", values: { city: "York" } }));
    expect((await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id).toBe(tripCard.id);
    host.profile.respond(chat, tripCard.id, { cancel: true });
    expect(await trip.answer).toEqual({ kind: "cancelled" });

    // A form asking for a secret, one for the Mac password, a hand-off page, and a form a Host function asks with nothing secret: nothing is given,
    // whatever the answer, and the view doesn't offer them.
    const plain = asked(host, chat, { kind: "form", title: "Trip details", body: "Where to?", fields: [{ name: "city", label: "City" }] });
    const plainCard = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
    expect(await offline()).toBeUndefined();
    for (const answer of [{ values: { city: "York" } }, { cancel: true }]) await refused(cardChange(chat, plainCard.id, answer));
    host.profile.respond(chat, plainCard.id, { cancel: true });
    await plain.answer;
    const secret = asked(host, chat, { kind: "form", title: "Add Secret", body: "Save the secret.", fields: [{ name: "value", label: "Secret value", secret: true }] });
    const secretCard = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
    for (const answer of [{ values: { value: "hunter2" } }, { cancel: true }]) await refused(cardChange(chat, secretCard.id, answer));
    host.profile.respond(chat, secretCard.id, { cancel: true });
    await secret.answer;
    const password = asked(host, chat, { kind: "form", title: "Unlock", body: "The Mac password.", fields: [{ name: "note", label: "Note" }], secure: true });
    const passwordCard = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
    for (const answer of [{ values: { note: "hunter2" } }, { cancel: true }]) await refused(cardChange(chat, passwordCard.id, answer));
    host.profile.respond(chat, passwordCard.id, { cancel: true });
    await password.answer;
    const page = asked(host, chat, { kind: "page", title: "Browser", body: "Take over, then hand back.", page: "page-1", done: "Hand back" });
    const pageCard = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
    for (const answer of [{ answer: "Hand back" }, { cancel: true }]) await refused(cardChange(chat, pageCard.id, answer));
    expect((await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id).toBe(pageCard.id);
    host.profile.respond(chat, pageCard.id, { cancel: true });
    expect(await page.answer).toEqual({ kind: "cancelled" });
    // No longer waiting, they're refused all the same (not said to have ended).
    for (const [id, answer] of [[secretCard.id, { values: { value: "hunter2" } }], [pageCard.id, { answer: "Hand back" }]] as const) await refused(cardChange(chat, id, answer));

    // Keys and sign-ins. A secret's delete: its approval, then its own "Delete secret?" choice (a Host function's, not the agent's question).
    const respond = async (id: string, body: object) => expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: id, ...body })).status).toBe(200);
    const saving = await waitingOn(api, chat, `return await ox.secret.add({ purpose: "Save the token", key: "FIXTURE_TOKEN" });`);
    await respond(saving.id, { values: { value: "s3cret-token" } });
    await untilView(api, chat, view => !view.busy);
    const removing = await waitingOn(api, chat, `return await ox.secret.delete({ purpose: "Remove the token", key: "FIXTURE_TOKEN" });`);
    expect(await offline()).toBeUndefined();
    await refused(cardChange(chat, removing.id, { answer: "Approve" }));
    await respond(removing.id, { answer: "Approve" });
    const sure = (await untilView(api, chat, view => !!view.pendingPrompt && view.pendingPrompt.id !== removing.id)).pendingPrompt!;
    expect([sure.options, await offline()]).toEqual([["Delete", "Cancel"], undefined]);
    await refused(cardChange(chat, sure.id, { answer: "Delete" }));
    await respond(sure.id, { answer: "Cancel" });
    await untilView(api, chat, view => !view.busy);
    const before = ((await (await api(`/api/conversations/${chat}`)).json()) as CardView).messages.length;
    expect((await api(`/api/conversations/${chat}/messages`, "POST", { text: script(`return await ox.secret.list({ purpose: "List secrets" });`), requestId: crypto.randomUUID() })).status).toBe(202);
    const listed = await untilView(api, chat, view => !view.busy && view.messages.length > before + 1 && textOf(view.messages.at(-1)?.content).startsWith("OUTPUT"));
    expect(textOf(listed.messages.at(-1)!.content)).toContain("FIXTURE_TOKEN");
    // A model provider's delete (it removes its saved key).
    const provider = await waitingOn(api, chat, `return await ox.provider.delete({ purpose: "Remove the provider", id: "custom" });`);
    expect(await offline()).toBeUndefined();
    await refused(cardChange(chat, provider.id, { answer: "Approve" }));
    await respond(provider.id, { answer: "Deny" });
    await untilView(api, chat, view => !view.busy);
    expect(((await (await api("/api/settings")).json()) as { providers: { id: string }[] }).providers.some(item => item.id === "custom")).toBe(true);
    // A browser extension's install, and a sign-in with a saved login, as their functions ask them (Approve once installs into, or types the saved
    // password in, the job browser holding the person's sign-ins).
    for (const [name, request] of [["ox.web.browser.extensions.install", { kind: "approval", title: "Install browser extension", body: "Fixture 1.0 from the Chrome Web Store", options: ["Approve once", "Deny"] }],
      ["ox.web.browser.signIn", { kind: "approval", title: "Sign in to example.com", body: "Use your saved login (p•••@example.com) to sign in to example.com?", options: ["Approve once", "Deny"] }]] as const) {
      const pending = asked(host, chat, request, name);
      const asking = (await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt!;
      expect([name, await offline()]).toEqual([name, undefined]);
      await refused(cardChange(chat, asking.id, { answer: "Approve once" }));
      host.profile.respond(chat, asking.id, "Deny");
      expect(await pending.answer).toEqual({ kind: "answer", text: "Deny" });
    }
    // An action not on the list (a schedule's delete): refused, the schedule kept.
    const kept = await waitingOn(api, chat, scheduleCard("Kept"));
    await respond(kept.id, { answer: "Approve" });
    await untilView(api, chat, view => !view.busy);
    const id = ((await (await api("/api/schedules")).json()) as { schedules: { id: string; name: string }[] }).schedules.find(schedule => schedule.name === "Kept")!.id;
    const dropping = await waitingOn(api, chat, `return await ox.schedule.delete({ purpose: "Remove it", id: ${JSON.stringify(id)} });`);
    expect(await offline()).toBeUndefined();
    await refused(cardChange(chat, dropping.id, { answer: "Approve" }));
    await respond(dropping.id, { answer: "Deny" });
    await untilView(api, chat, view => !view.busy);
    expect(await schedules(api)).toEqual(["Kept"]);
    // Running a schedule now isn't on the list (it starts a paused one again, with the permission pausing keeps): a paused schedule's run card isn't
    // marked, a device's Approve is refused, and it stays paused.
    const state = async () => ((await (await api("/api/schedules")).json()) as { schedules: { id: string; state: string }[] }).schedules.find(schedule => schedule.id === id)?.state;
    expect((await api(`/api/schedules/${id}`, "PUT", { enabled: false })).status).toBe(200);
    const paused = await state();
    expect(paused).not.toBe("active");
    const running = await waitingOn(api, chat, `return await ox.schedule.run({ purpose: "Run it now", id: ${JSON.stringify(id)} });`);
    expect(await offline()).toBeUndefined();
    await refused(cardChange(chat, running.id, { answer: "Approve" }));
    await respond(running.id, { answer: "Deny" });
    await untilView(api, chat, view => !view.busy);
    expect(await state()).toBe(paused);
    // "Approve for this task" on a schedule's create isn't a device's to give (the task's later create carrying its run's consent would skip its card):
    // refused; Approve is taken, and the later create still asks, with nothing granted.
    const granted = async () => Object.entries((await Approvals.for(join(host.paths.profiles, host.settings.profile.id, "vm/state")).current()).actions)
      .filter(([action, policy]) => action.startsWith("ox.schedule.execute:") && policy === "allow");
    const both = await waitingOn(api, chat, `await ox.schedule.create({ purpose: "Remind", name: "First reminder", frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 86_400_000).toISOString())}, prompt: "First" });
return await ox.schedule.create({ purpose: "Check back", name: "Check back here", prompt: "Check back", frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 10 * 86_400_000).toISOString())}, conversation: "current" });`);
    await refused(cardChange(chat, both.id, { answer: "Approve for this task" }));
    expect((await apply(cardChange(chat, both.id, { answer: "Approve" }))).result).toBe("applied");
    const consent = (await untilView(api, chat, view => !!view.pendingPrompt && view.pendingPrompt.id !== both.id)).pendingPrompt!;
    expect([consent.prompt.startsWith("Create a schedule"), await offline(), await granted()]).toEqual([true, undefined, []]);
    await respond(consent.id, { answer: "Deny" });
    await untilView(api, chat, view => !view.busy);
    expect([(await schedules(api)).includes("Check back here"), await granted()]).toEqual([false, []]);
  }, planned);
  // A card whose answer writes a permission waits whole (Approve and Deny alike): a goal's standing follow-through (its Approve allows a daily job on paid
  // quota for good) and a one-time check in this chat (its Approve is that run's consent). Nothing is granted, made or turned on.
  const proactive = process.env.OPENOX_PROACTIVE_AGENT;
  process.env.OPENOX_PROACTIVE_AGENT = "1";
  try {
    await fixture(true, async ({ host, api, apply, create }) => {
      const granted = async () => Object.entries((await Approvals.for(join(host.paths.profiles, host.settings.profile.id, "vm/state")).current()).actions)
        .filter(([action, policy]) => action.startsWith("ox.schedule.execute:") && policy === "allow");
      const refused = async (change: ReturnType<typeof cardChange>) => {
        const answer = await apply(change);
        expect([answer.result, typeof answer.reason]).toEqual(["refused", "string"]);
      };
      const goal = await create("goals", { title: "Follow public tennis news", outcome: "Hear about new articles" });
      const chat = await cardChat(api);
      const standing = await waitingOn(api, chat, `return await ox.schedule.create({ purpose: "Check public news daily", name: "Tennis watch", prompt: "Check public tennis news",
  frequency: "interval", intervalSeconds: 86400, timeZone: "America/Los_Angeles", goalId: ${JSON.stringify(goal.id)} });`);
      expect([standing.prompt.startsWith("Follow this goal with public research"), standing.options]).toEqual([true, ["Approve", "Deny"]]);
      const fireAt = new Date(Date.now() + 10 * 86_400_000).toISOString();
      for (const answer of ["Approve", "Deny"]) await refused(cardChange(chat, standing.id, { answer }));
      expect([(await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id, await granted(), await schedules(api)]).toEqual([standing.id, [], []]);
      expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: standing.id, answer: "Deny" })).status).toBe(200);
      await untilView(api, chat, view => !view.busy);
      const once = await waitingOn(api, chat, `return await ox.schedule.create({ purpose: "Check back", name: "Ticket check", prompt: "Check back on the tickets",
  frequency: "once", fireAt: ${JSON.stringify(fireAt)}, conversation: "current" });`);
      for (const answer of ["Approve", "Approve for this task", "Deny"]) await refused(cardChange(chat, once.id, { answer }));
      expect([(await untilView(api, chat, view => !!view.pendingPrompt)).pendingPrompt?.id, await granted(), await schedules(api)]).toEqual([once.id, [], []]);
      // At the Mac it's answered as before: its Approve is that run's consent.
      expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: once.id, answer: "Approve" })).status).toBe(200);
      await untilView(api, chat, view => !view.busy);
      expect([(await granted()).length, await schedules(api)]).toEqual([1, ["Ticket check"]]);
    }, planned);
  } finally { if (proactive === undefined) delete process.env.OPENOX_PROACTIVE_AGENT; else process.env.OPENOX_PROACTIVE_AGENT = proactive; }
}, 120_000);

// Decision 0105, step 3, slice 3d (OE-H20…OE-H22): a chat's title, pin, archive and recall changed on a device without the Host (`chat.update`, the chat's id
// as its item, no revision). Each field is set where the device's time is later than a person's last change to it, kept per chat and field in a record of
// its own (ox.chats.edits), which the chat menus' own changes date too; the title the Host takes from the first message is no person's.
type ChatSummary = { id: number; title: string; favorite: boolean; archived?: true; recallOff?: true; mainChat?: true; model?: { provider: string; modelId: string } | null;
  lastActivity?: number | null; busy?: boolean };
const chatOf = async (api: Fixture["api"], chat: number) => ((await (await api(`/api/conversations/${chat}`)).json()) as { summary: ChatSummary }).summary;
const chatChange = (chat: number, fields: Record<string, unknown>, at = Date.now()) => ({ id: crypto.randomUUID(), kind: "chat.update", item: String(chat), at, fields });
const renamed = async (api: Fixture["api"], chat: number, title: string) => {
  const response = await api(`/api/conversations/${chat}`, "PATCH", { title });
  expect(response.status).toBe(200);
  return await response.json() as ChatSummary;
};
const newChat = async (api: Fixture["api"]) => ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
const mainChat = async (api: Fixture["api"]) => ((await (await api("/api/conversations/main", "POST", {})).json()) as { id: number }).id;
/** Whether devices heard of a change (the Host tells them of a chat's changes together, a moment after the first). */
const heard = async (events: string[], from: number, type: string) => {
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && !events.slice(from).includes(type);) await Bun.sleep(20);
  return events.slice(from).includes(type);
};
const said = async (api: Fixture["api"], chat: number, text: string) => {
  expect((await api(`/api/conversations/${chat}/messages`, "POST", { text, requestId: crypto.randomUUID() })).status).toBe(202);
  await untilView(api, chat, view => !view.busy && view.messages.at(-1)?.role === "assistant");
};

test("Offline edits OE-H20 (decision 0105, 3d) a chat's title, pin, archive and recall changed on a device without the Host are set as the chat menus set them, archiving moving its daily task to Main chat; each is dated with the device's time in a record of its own, never in the chat; devices hear of it; sent again (its answer lost) it's answered the same and nothing is set again", async () => {
  await fixture(true, async ({ host, api, apply, events, stored }) => {
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineChats).toBe(true);
    const chat = await cardChat(api), main = await mainChat(api);
    // A daily task in the chat, approved at the Mac.
    const card = await waitingOn(api, chat, `return await ox.schedule.create({ purpose: "Schedule", name: "Water the plants", frequency: "daily", hour: 8, minute: 0, conversation: "current", prompt: "Water the plants" });`);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Approve" })).status).toBe(200);
    await untilView(api, chat, view => !view.busy);
    const taskChat = async () => ((await (await api("/api/schedules")).json()) as { schedules: { name: string; conversationId: number | null }[] }).schedules
      .find(schedule => schedule.name === "Water the plants")?.conversationId;
    expect(await taskChat()).toBe(chat);
    const at = await later(), before = events.length, change = chatChange(chat, { title: "Plants", favorite: true, archived: true, recall: false }, at);
    const answer = await apply(change);
    expect([answer.id, answer.result, answer.item]).toEqual([change.id, "applied", expect.objectContaining({ id: chat, title: "Plants", favorite: true, archived: true, recallOff: true })]);
    const set = await chatOf(api, chat);
    expect([set.title, set.favorite, set.archived, set.recallOff, await taskChat()]).toEqual(["Plants", true, true, true, main]);
    expect(await heard(events, before, "conversation")).toBe(true);
    expect(await host.profile.chatEdits.times(chat)).toEqual({ title: at, favorite: at, archived: at, recall: at });
    // The times are in their own record only: the chat's own documents, as a build without this reads them, carry none.
    expect([JSON.stringify(stored(["ox.chats.edits"])).includes(String(at)),
      JSON.stringify(stored(["ox.conversation.metadata", "ox.conversation.presentation", "ox.conversation.favorite"])).includes(String(at))]).toEqual([true, false]);
    // Its answer lost, the same change again after the Mac renamed the chat: answered as the first time; the Mac's title stays.
    await renamed(api, chat, "Plants at home");
    const again = await apply(change);
    expect([again.result, (again.item as unknown as ChatSummary).title, (await chatOf(api, chat)).title]).toEqual(["applied", "Plants at home", "Plants at home"]);
  });
}, 60_000);

test("Offline edits OE-H21 (decision 0105, 3d) each of a chat's fields takes the latest change a person made to it: a rename at the Mac after the device's time stays (merged) while the device's pin, which nobody changed, is set; of two devices' renames the later wins, whichever comes first; the title the Host takes from the first message is no person's, so a rename made on a device before it still wins", async () => {
  await fixture(true, async ({ host, api, apply }) => {
    const chat = await cardChat(api);
    await said(api, chat, "Plan the Rome trip");
    const away = await later();
    await renamed(api, chat, "Rome in May");
    // The chat menu's own change is dated, after the device's.
    expect((await host.profile.chatEdits.times(chat)).title).toBeGreaterThan(away);
    const merged = await apply(chatChange(chat, { title: "Rome", favorite: true }, away));
    const now = await chatOf(api, chat);
    expect([merged.result, now.title, now.favorite]).toEqual(["merged", "Rome in May", true]);
    // Two devices: B renamed before A. A's title is kept whether A's change comes first (B's then merged) or B's does.
    for (const first of ["A", "B"]) {
      const b = await later(), a = await later();
      const titleA = `Rome (A, ${first} first)`, fromA = chatChange(chat, { title: titleA }, a), fromB = chatChange(chat, { title: `Rome (B, ${first} first)` }, b);
      const answers = first === "A" ? [await apply(fromA), await apply(fromB)] : [await apply(fromB), await apply(fromA)];
      expect([answers.map(answer => answer.result), (await chatOf(api, chat)).title]).toEqual([first === "A" ? ["applied", "merged"] : ["applied", "applied"], titleA]);
    }
    // A chat renamed on a device before its first message reached the Host: the title taken from that message is no person's, so the rename wins.
    const fresh = await newChat(api), renamedAway = await later();
    await said(api, fresh, "Book the dentist");
    expect((await chatOf(api, fresh)).title).toBe("Book the dentist");
    const first = await apply(chatChange(fresh, { title: "Dentist" }, renamedAway));
    expect([first.result, (await chatOf(api, fresh)).title]).toEqual(["applied", "Dentist"]);
  });
}, 60_000);

test("Offline edits PUX-15 / OE-H5 / OE-H21: two devices choose the same value; an intervening edit arriving last wins only its independent fields", async () => {
  await fixture(true, async ({ api, apply, create, read, restart }) => {
    const goal = await create("goals", { title: "Trip", outcome: "Plan a visit" }), todo = await create("todos", { title: "Tickets" }), chat = await cardChat(api);
    const latest = await later(), dueAt = new Date(latest + 86_400_000).toISOString();
    const edits = (at: number, title: string, due: string, other = false) => [
      { id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at, fields: { title, ...other ? { completed: true } : {} } },
      { id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at, fields: { dueAt: due, timeZone: "UTC", ...other ? { title } : {} } },
      chatChange(chat, { title, ...other ? { favorite: true } : {} }, at),
    ];
    const newest = edits(latest, "Rome", dueAt), middle = edits(latest - 1, "Paris", new Date(latest + 172_800_000).toISOString(), true);
    for (const edit of [...edits(latest - 2, "Rome", dueAt), ...newest]) await apply(edit);
    await restart();
    for (const edit of [...middle, ...newest, ...middle]) await apply(edit);
    expect([await read("goals", goal.id), await read("todos", todo.id), await chatOf(api, chat)]).toMatchObject([
      { title: "Rome", completed: true }, { title: "Paris", dueAt, reminder: "pending" }, { title: "Rome", favorite: true },
    ]);
  });
});

async function continuity(enabled: boolean, work: Parameters<typeof fixture>[1]) {
  const prior = process.env.OPENOX_DEVICE_CONTINUITY;
  process.env.OPENOX_DEVICE_CONTINUITY = enabled ? "1" : "0";
  try { await fixture(true, work); }
  finally { if (prior === undefined) delete process.env.OPENOX_DEVICE_CONTINUITY; else process.env.OPENOX_DEVICE_CONTINUITY = prior; }
}
const notices = async (api: Fixture["api"]) => (await (await api("/api/notifications")).json() as {
  notifications: { id: string; targetUrl: string; body: { en: string }; delivery: { status: string } }[];
}).notifications;

test("Offline edits PUX-15: tied device edits keep both alternatives in the local Inbox, apply independent fields and deduplicate through restart", async () => {
  for (const enabled of [false, true]) await continuity(enabled, async ({ api, apply, create, read, restart }) => {
    const goal = await create("goals", { title: "Trip", outcome: "Plan a visit" }), todo = await create("todos", { title: "Tickets" }), chat = await cardChat(api);
    const at = await later();
    const edits = (title: string, extra = false) => [
      { id: crypto.randomUUID(), kind: "goal.update", item: goal.id, revision: 1, at, fields: { title, ...extra ? { completed: true } : {} } },
      { id: crypto.randomUUID(), kind: "todo.update", item: todo.id, revision: 1, at, fields: { title } },
      chatChange(chat, { title, ...extra ? { favorite: true } : {} }, at),
    ];
    const left = edits("Morning train"), right = edits("Evening flight", true);
    for (const change of [left[0]!, right[1]!, left[2]!]) await apply(change);
    const competing = [right[0]!, left[1]!, right[2]!];
    for (const change of competing) expect((await apply(change)).result).toBe("merged");
    expect([await read("goals", goal.id), await read("todos", todo.id), await chatOf(api, chat)]).toMatchObject([
      { title: "Morning train", completed: true }, { title: "Evening flight" }, { title: "Morning train", favorite: true },
    ]);
    const choices = await notices(api);
    expect(choices.map(notice => notice.targetUrl).sort()).toEqual(enabled ? [`/#/c/${chat}`, `/#/goals/${goal.id}`, `/#/todos/${todo.id}`] : []);
    for (const choice of choices) {
      expect(choice.body.en).toContain("Morning train");
      expect(choice.body.en).toContain("Evening flight");
      expect(choice.delivery.status).toBe("in_app");
    }
    await restart();
    for (const change of competing) await apply(change);
    await apply(chatChange(chat, { title: "Morning train" }, at));
    expect(await notices(api)).toEqual(choices);
  });
}, 60_000);

test("Offline edits PUX-15: a missing or future clock on a competing edit cannot win by reconnect time or lose the competing text", async () => {
  await continuity(true, async ({ api, apply, create, patch, read }) => {
    const goal = await create("goals", { title: "Trip", outcome: "Plan a visit" });
    await patch("goals", goal.id, { title: "Current trip", outcome: "A weekend", expectedRevision: goal.revision });
    const older = { kind: "goal.update", item: goal.id, revision: goal.revision };
    const alternatives = [{ ...older, id: crypto.randomUUID(), at: 0, fields: { title: "Unknown date" } },
      { ...older, id: crypto.randomUUID(), at: Date.now() + 300_000, fields: { outcome: `${"A longer visit ".repeat(95)}with a final stop` } }];
    for (const change of alternatives) await apply(change);
    expect(await read("goals", goal.id)).toMatchObject({ title: "Current trip", outcome: "A weekend", revision: 2 });
    const text = (await notices(api)).map(notice => notice.body.en).join(" ");
    for (const alternative of ["Unknown date", "Current trip", "A weekend", "with a final stop"]) expect(text).toContain(alternative);
  });
});

test("Offline edits PUX-15: an untrusted first clock stays unordered through restart; an omitted time on a competing update is kept only with continuity", async () => {
  for (const enabled of [false, true]) await continuity(enabled, async ({ api, apply, create, read, restart }) => {
    const todo = await create("todos", { title: "Trip" }), at = await later();
    const base = { kind: "todo.update", item: todo.id, revision: todo.revision };
    await apply({ ...base, id: crypto.randomUUID(), at: Date.now() + 300_000, fields: { title: "Clock ahead" } });
    await restart();
    await apply({ ...base, id: crypto.randomUUID(), at, fields: { title: "Second writer" } });
    expect((await read("todos", todo.id))?.title).toBe("Clock ahead");
    const response = await api("/api/changes/apply", "POST", { ...base, id: crypto.randomUUID(), fields: { title: "No time" } });
    expect(response.status).toBe(enabled ? 200 : 400);
    const alternatives = (await notices(api)).map(notice => notice.body.en).join(" ");
    for (const name of ["Clock ahead", "No time", "Second writer"]) expect(alternatives.includes(name)).toBe(enabled);
  });
});

test("Offline edits PUX-15: choosing an inferred chat title explicitly protects it from a later automatic rename", async () => {
  for (const enabled of [false, true]) await continuity(enabled, async ({ api, restart }) => {
    const chat = await cardChat(api);
    await said(api, chat, "Trip plan");
    await renamed(api, chat, "Trip plan");
    await restart();
    await said(api, chat, script(`return await ox.conversation.rename({ purpose: "Name", title: "Agent title" });`));
    expect((await chatOf(api, chat)).title).toBe(enabled ? "Trip plan" : "Agent title");
  });
}, 60_000);

test("Offline edits PUX-15: an unattended run cannot replace plan fields; a user-requested update and background notes still work", async () => {
  for (const enabled of [false, true]) await continuity(enabled, async ({ host, api, create, read }) => {
    const chat = await cardChat(api), goal = await create("goals", { title: "Owner trip", outcome: "Plan a visit" }), todo = await create("todos", { title: "Owner tickets" });
    for (const id of ["ox.goal.update", "ox.todo.update"]) expect((await api("/api/permissions", "PUT", { scope: "action", id, policy: "allow" })).status).toBe(200);
    const background = (source: string) => (host as unknown as { submitTask(person: false, id: number, text: string): Promise<unknown> }).submitTask(false, chat, script(source));
    const goalEdit = (fields: object, revision: number) => `return await ox.goal.update(${JSON.stringify({ purpose: "Plan", id: goal.id, expectedRevision: revision, ...fields })});`;
    await background(goalEdit({ title: "Background trip" }, 1));
    await background(`return await ox.todo.update({ purpose: "Plan", id: "${todo.id}", expectedRevision: 1, title: "Background tickets" });`);
    expect([(await read("goals", goal.id))?.title, (await read("todos", todo.id))?.title])
      .toEqual(enabled ? ["Owner trip", "Owner tickets"] : ["Background trip", "Background tickets"]);
    const revision = enabled ? 1 : 2;
    await background(goalEdit({ notes: "Progress" }, revision));
    await said(api, chat, script(goalEdit({ title: "Requested trip" }, revision + 1)));
    expect(await read("goals", goal.id)).toMatchObject({ title: "Requested trip", notes: "Progress" });
  });
}, 60_000);

test("Offline edits OE-H22 (decision 0105, 3d) a change to a chat deleted meanwhile, or replaced at the Mac by a message edited and run again, says it's gone (the chat that replaced it isn't changed); Main chat's archive, unarchiving, a temporary chat, a title blank or over 200 characters, a chat's model, and an archive whose daily task has no Main chat to move to (and no model to start one) are refused, and nothing changes; with the gate off there's no apply route, the settings don't offer it, and the chat menus' changes are dated nowhere", async () => {
  await fixture(true, async ({ host, api, apply }) => {
    const chat = await cardChat(api), main = await mainChat(api), gone = await newChat(api);
    expect((await api(`/api/conversations/${gone}`, "DELETE")).status).toBe(200);
    const toGone = chatChange(gone, { title: "Gone meanwhile" });
    expect(await apply(toGone)).toEqual({ id: toGone.id, result: "gone" });
    // A message edited and run again at the Mac makes a new chat in its place: the change isn't followed to it.
    const replaced = await newChat(api);
    await said(api, replaced, "Plan the Lisbon trip");
    const entry = ((await (await api(`/api/conversations/${replaced}`)).json()) as CardView).blocks.find(block => block.kind.type === "userText")!.kind.entry;
    const rerun = await api(`/api/conversations/${replaced}/rerun`, "POST", { entry, text: "Plan the Porto trip" });
    expect(rerun.status).toBe(202);
    const replacement = ((await rerun.json()) as { id: number }).id, toReplaced = chatChange(replaced, { title: "Lisbon", favorite: true });
    expect(await apply(toReplaced)).toEqual({ id: toReplaced.id, result: "gone" });
    const after = await chatOf(api, replacement);
    expect([after.title, after.favorite, await host.profile.chatEdits.times(replacement)]).toEqual(["Plan the Lisbon trip", false, {}]);
    const refused = async (change: ReturnType<typeof chatChange>, reason: string) => expect(await apply(change)).toEqual({ id: change.id, result: "refused", reason });
    const titled = (await chatOf(api, chat)).title;
    await refused(chatChange(main, { archived: true }), "Main chat can't be archived.");
    await refused(chatChange(chat, { model: { provider: "custom", modelId: "fixture" } }), "Only title, favorite, archived, recall can change without the Host, not model.");
    // A title that isn't one, blank or over 200 characters (with a pin): refused, nothing changed or dated.
    await refused(chatChange(chat, { title: "   " }), "A chat's title is 1 to 200 characters.");
    await refused(chatChange(chat, { title: "x".repeat(201), favorite: true }), "A chat's title is 1 to 200 characters.");
    const [kept, mainKept] = [await chatOf(api, chat), await chatOf(api, main)];
    expect([kept.title, kept.favorite, kept.model?.modelId, mainKept.archived, await host.profile.chatEdits.times(chat), await host.profile.chatEdits.times(main)])
      .toEqual([titled, false, "fixture", undefined, {}, {}]);
    // Unarchiving (with a rename) and a temporary chat wait for the Host too, though no page sends them: refused, nothing changed or dated.
    const archived = await newChat(api);
    expect((await api(`/api/conversations/${archived}`, "PATCH", { archived: true })).status).toBe(200);
    const temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
    const [archivedBefore, temporaryBefore, archivedTimes] = [await chatOf(api, archived), await chatOf(api, temporary), await host.profile.chatEdits.times(archived)];
    await refused(chatChange(archived, { archived: false, title: "Back again" }), "Unarchiving a chat waits for the Host itself.");
    await refused(chatChange(temporary, { title: "Kept away", favorite: true }), "Changes to a temporary chat wait for the Host itself.");
    expect([archivedBefore.archived, await chatOf(api, archived), await host.profile.chatEdits.times(archived), await chatOf(api, temporary), await host.profile.chatEdits.times(temporary)])
      .toEqual([true, archivedBefore, archivedTimes, temporaryBefore, {}]);
  });
  // Archiving a chat whose daily task needs Main chat to move to, with no Main chat and no model to start it: refused, as at the Mac, and nothing applies.
  await fixture(true, async ({ host, api, apply }) => {
    const chat = await cardChat(api);
    const card = await waitingOn(api, chat, `return await ox.schedule.create({ purpose: "Schedule", name: "Water the plants", frequency: "daily", hour: 8, minute: 0, conversation: "current", prompt: "Water the plants" });`);
    expect((await api(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Approve" })).status).toBe(200);
    await untilView(api, chat, view => !view.busy);
    expect((await api("/api/settings/providers/custom", "DELETE")).status).toBe(200);
    expect(host.defaultModel()).toBeUndefined();
    const title = (await chatOf(api, chat)).title, change = chatChange(chat, { archived: true, title: "Plants" });
    expect(await apply(change)).toEqual({ id: change.id, result: "refused", reason: "Add a model in Settings first: this chat's recurring tasks need Main chat to move to." });
    const kept = await chatOf(api, chat), tasks = ((await (await api("/api/schedules")).json()) as { schedules: { conversationId: number | null }[] }).schedules;
    expect([kept.archived, kept.title, tasks.map(task => task.conversationId), await host.profile.chatEdits.times(chat)]).toEqual([undefined, title, [chat], {}]);
  });
  // Decision 0105 (step 4, 4b): a merge by difference dates a chat's changes too, so its gate is off here as well.
  await fixture(false, async ({ api, stored }) => {
    expect((await api("/api/changes/apply", "POST", chatChange(1, { title: "Away" }))).status).toBe(404);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineChats).toBeUndefined();
    const chat = await cardChat(api);
    await renamed(api, chat, "Renamed at the Mac");
    expect((await api(`/api/conversations/${chat}`, "PATCH", { favorite: true })).status).toBe(200);
    expect(stored(["ox.chats.edits"])).toEqual([]);
  }, ["OPENOX_COMBINE_DIFFERENCE"]);
}, 60_000);

// Decision 0105, step 3, slice 3e (OE-H23, OE-H24): a to-do, a goal or a side chat deleted on a device without the Host (`todo.delete`, `goal.delete`,
// `chat.delete`) is deleted only if nothing changed since the device saw it; otherwise the Host asks (`asks`, with the item as it now is, and no receipt),
// until the person says delete it anyway, naming what the question showed (`confirmed`). Each deletion is answered once, by its receipt in the existing
// edits records, as 3a's and 3d's are.
const deletion = (kind: "todo" | "goal", item: Item, revision = item.revision, fields: Record<string, unknown> = {}) =>
  ({ id: crypto.randomUUID(), kind: `${kind}.delete`, item: item.id, revision, at: Date.now(), fields });

test("Offline edits OE-H23 (decision 0105, 3e) a to-do or goal deleted on a device without the Host is deleted once if it's still at the revision the device read (sent again, the same answer); moved on since, nothing is deleted and the Host asks with it as it now is, until the person confirms what the question showed, asking again if it changed again; one deleted elsewhere is gone", async () => {
  await fixture(true, async ({ host, api, create, patch, read, apply, events, times }) => {
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineDeletes).toBe(true);
    // At the revision the device read: deleted (with its reminder), once; devices hear of it; its times go, its answer stays.
    const milk = await create("todos", { title: "Buy milk", dueAt: new Date(Date.now() + 86_400_000).toISOString(), timeZone: "Europe/London" });
    const run = await create("goals", { title: "Run a 10k", outcome: "Under an hour" });
    events.length = 0;
    const gone = deletion("todo", milk), goalGone = deletion("goal", run);
    expect([await apply(gone), await apply(goalGone)]).toEqual([{ id: gone.id, result: "applied" }, { id: goalGone.id, result: "applied" }]);
    expect([await read("todos", milk.id), await read("goals", run.id), await times("todos", milk.id), await times("goals", run.id)]).toEqual([undefined, undefined, undefined, undefined]);
    expect(events).toEqual(expect.arrayContaining(["todos", "notifications", "goals"]));
    // Sent again (its answer lost): the same answer, nothing more (once what the first one set going has settled).
    await Bun.sleep(500);
    events.length = 0;
    expect([await apply(gone), await apply(goalGone), events]).toEqual([{ id: gone.id, result: "applied" }, { id: goalGone.id, result: "applied" }, []]);
    // A reminder that went off and waits to go out goes with its to-do, as with the route's delete: it's taken back, so it doesn't go out.
    const gym = (await host.profile.todos.create({ title: "Pay the gym", dueAt: new Date(Date.now() - 60_000).toISOString(), timeZone: "Europe/London" }, crypto.randomUUID())).todo;
    await host.profile.todos.queueDue((todo, id) => ({ id, tag: `todo-${todo.id}`, targetUrl: `/#/todos/${todo.id}`, urgency: "normal" as const, title: { en: "Reminder", "zh-Hans": "提醒" },
      body: { en: todo.title, "zh-Hans": todo.title }, occurredAt: todo.dueAt! }));
    const notice = async () => ((await (await api("/api/notifications")).json()) as { notifications: { tag: string; cancelledAt?: string | null }[] }).notifications
      .find(item => item.tag === `todo-${gym.id}`);
    const queued = (await read("todos", gym.id))!, gymGone = deletion("todo", queued);
    expect([queued.reminder, (await notice())?.cancelledAt]).toEqual(["queued", null]);
    expect([await apply(gymGone), await read("todos", gym.id), typeof (await notice())?.cancelledAt]).toEqual([{ id: gymGone.id, result: "applied" }, undefined, "string"]);
    // Changed at the Mac since the device read it: not deleted; the Host asks, with it as it now is; with no receipt, it asks again until confirmed.
    const rent = await create("todos", { title: "Pay rent" }), spanish = await create("goals", { title: "Learn Spanish", outcome: "Hold a conversation" });
    await patch("todos", rent.id, { title: "Pay the rent", expectedRevision: 1 });
    await patch("goals", spanish.id, { outcome: "Order dinner in Spanish", expectedRevision: 1 });
    const late = deletion("todo", rent), lateGoal = deletion("goal", spanish);
    const asked = await apply(late), askedGoal = await apply(lateGoal);
    expect([asked.result, asked.item?.title, asked.item?.revision, askedGoal.result, askedGoal.item?.outcome, askedGoal.item?.revision]).toEqual(["asks", "Pay the rent", 2, "asks", "Order dinner in Spanish", 2]);
    expect([(await apply(late)).result, (await read("todos", rent.id))?.title, (await read("goals", spanish.id))?.outcome]).toEqual(["asks", "Pay the rent", "Order dinner in Spanish"]);
    // Confirmed with what the question showed: deleted, once.
    const confirmed = { ...late, fields: { confirmed: 2 } };
    expect([await apply(confirmed), await read("todos", rent.id), await apply(confirmed)]).toEqual([{ id: late.id, result: "applied" }, undefined, { id: late.id, result: "applied" }]);
    // Changed again after the question: confirmed with what it showed, the Host asks again, with it as it now is; confirmed with that, deleted.
    await patch("goals", spanish.id, { title: "Learn Spanish this year", expectedRevision: 2 });
    const again = await apply({ ...lateGoal, fields: { confirmed: 2 } });
    expect([again.result, again.item?.title, again.item?.revision, (await read("goals", spanish.id))?.title]).toEqual(["asks", "Learn Spanish this year", 3, "Learn Spanish this year"]);
    expect([(await apply({ ...lateGoal, fields: { confirmed: 3 } })).result, await read("goals", spanish.id)]).toEqual(["applied", undefined]);
    // Deleted elsewhere: gone.
    const stamps = await create("todos", { title: "Buy stamps" });
    expect((await api(`/api/todos/${stamps.id}`, "DELETE", { expectedRevision: 1 })).status).toBe(200);
    const elsewhere = deletion("todo", stamps);
    expect(await apply(elsewhere)).toEqual({ id: elsewhere.id, result: "gone" });
    // What isn't a delete or a confirmation: refused or unread, and nothing is deleted.
    const tea = await create("todos", { title: "Buy tea" }), bad = deletion("todo", tea, 1, { confirmed: "2" }), other = deletion("todo", tea, 1, { title: "Buy coffee" });
    expect([await apply(bad), await apply(other)]).toEqual([{ id: bad.id, result: "refused", reason: "Confirm with the revision the question showed." },
      { id: other.id, result: "refused", reason: "Only confirmed can change without the Host, not title." }]);
    expect((await api("/api/changes/apply", "POST", { id: crypto.randomUUID(), kind: "todo.delete", item: tea.id, at: Date.now(), fields: {} })).status).toBe(400);
    expect((await read("todos", tea.id))?.title).toBe("Buy tea");
    // The answers are kept as 3a's are (a build without this reads them): applied, with the item's id; a question or gone keeps none.
    const receipts = [...Object.values((await host.profile.todos.edits())?.applied ?? {}), ...Object.values((await host.profile.goals.edits())?.applied ?? {})];
    expect(receipts.map(receipt => [receipt.result, receipt.id]).sort()).toEqual([["applied", milk.id], ["applied", gym.id], ["applied", rent.id], ["applied", run.id], ["applied", spanish.id]].sort());
  });
});

test("Offline edits OE-H24 (decision 0105, 3e) a side chat deleted on a device without the Host is deleted as its menu deletes it if nothing happened in it since the device saw it, once; a newer message, a rename at the Mac or a request working in it, and the Host asks with the chat as it now is until confirmed; one archived at the Mac since is refused, with the chat; Main chat and a temporary chat wait for the Host; one deleted elsewhere is gone; without the gate there's no route", async () => {
  await fixture(true, async ({ host, api, apply, events }) => {
    const seenOf = (chat: ChatSummary) => ({ lastActivity: chat.lastActivity ?? null, title: chat.title, favorite: chat.favorite, archived: chat.archived === true, recall: chat.recallOff !== true });
    type Seen = ReturnType<typeof seenOf>;
    const chatDeletion = (chat: number, seen: Seen, confirmed?: Seen) => ({ id: crypto.randomUUID(), kind: "chat.delete", item: String(chat), at: Date.now(), fields: { seen, ...confirmed ? { confirmed } : {} } });
    const there = async (chat: number) => (await api(`/api/conversations/${chat}`)).status === 200;
    // Quiet since the device saw it: deleted as its menu deletes it (its relay mark goes too), devices hear of it; sent again, the same answer.
    const quiet = await cardChat(api);
    await said(api, quiet, "Plan the picnic");
    host.relayChats.add(quiet);
    const before = events.length, change = chatDeletion(quiet, seenOf(await chatOf(api, quiet)));
    expect(await apply(change)).toEqual({ id: change.id, result: "applied" });
    expect([await there(quiet), host.relayChats.has(quiet), await heard(events, before, "conversation"), await apply(change)]).toEqual([false, false, true, { id: change.id, result: "applied" }]);
    // A newer message since: the Host asks, with the chat as it now is, and asks again until confirmed; confirmed with what it showed, deleted.
    const talked = await newChat(api);
    await said(api, talked, "Plan the Rome trip");
    const old = seenOf(await chatOf(api, talked));
    await said(api, talked, "And Florence");
    const newer = chatDeletion(talked, old), asked = await apply(newer), now = asked.item as unknown as ChatSummary;
    expect([asked.result, now.lastActivity! > old.lastActivity!, (await apply(newer)).result, await there(talked)]).toEqual(["asks", true, "asks", true]);
    expect([await apply({ ...newer, fields: { seen: old, confirmed: seenOf(now) } }), await there(talked)]).toEqual([{ id: newer.id, result: "applied" }, false]);
    // Renamed at the Mac since: asks; confirmed with what the question showed after it changed again, asks again.
    const named = await newChat(api);
    await said(api, named, "Book the dentist");
    const seen = seenOf(await chatOf(api, named));
    await renamed(api, named, "Dentist");
    const rename = await apply(chatDeletion(named, seen)), shown = rename.item as unknown as ChatSummary;
    expect([rename.result, shown.title]).toEqual(["asks", "Dentist"]);
    expect((await api(`/api/conversations/${named}`, "PATCH", { favorite: true })).status).toBe(200);
    const moved = await apply(chatDeletion(named, seen, seenOf(shown)));
    expect([moved.result, (moved.item as unknown as ChatSummary).favorite, await there(named)]).toEqual(["asks", true, true]);
    // Archived at the Mac since: refused, with the chat as it now is (Side chats doesn't show an archived chat, so there's nowhere to ask); nothing deleted.
    const shelved = await newChat(api);
    await said(api, shelved, "Plan the garden");
    const shelvedSeen = seenOf(await chatOf(api, shelved));
    expect((await api(`/api/conversations/${shelved}`, "PATCH", { archived: true })).status).toBe(200);
    const shelf = await apply(chatDeletion(shelved, shelvedSeen));
    expect([shelf.result, shelf.reason, (shelf.item as unknown as ChatSummary).archived, await there(shelved)]).toEqual(["refused", "This chat was archived since, so it wasn't deleted.", true, true]);
    // A request working in it: asks, even confirmed with what it shows.
    const working = await cardChat(api);
    await waitingOn(api, working, scheduleCard("Working"));
    const busy = seenOf(await chatOf(api, working));
    expect([(await apply(chatDeletion(working, busy))).result, (await apply(chatDeletion(working, busy, busy))).result, await there(working)]).toEqual(["asks", "asks", true]);
    // Main chat and a temporary chat wait for the Host: refused, nothing deleted.
    const main = await mainChat(api), temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
    const mainChange = chatDeletion(main, seenOf(await chatOf(api, main))), temporaryChange = chatDeletion(temporary, seenOf(await chatOf(api, temporary)));
    expect([await apply(mainChange), await apply(temporaryChange), await there(main), await there(temporary)]).toEqual([
      { id: mainChange.id, result: "refused", reason: "Main chat can't be deleted." }, { id: temporaryChange.id, result: "refused", reason: "Changes to a temporary chat wait for the Host itself." },
      true, true]);
    // Deleted elsewhere: gone.
    const elsewhere = await newChat(api), elsewhereSeen = seenOf(await chatOf(api, elsewhere));
    expect((await api(`/api/conversations/${elsewhere}`, "DELETE")).status).toBe(200);
    const late = chatDeletion(elsewhere, elsewhereSeen);
    expect(await apply(late)).toEqual({ id: late.id, result: "gone" });
    // Not the chat as a device saw it: refused; a revision: not read.
    const bad = { ...chatDeletion(named, seen), fields: { seen: { title: "Dentist" } } };
    expect(await apply(bad)).toEqual({ id: bad.id, result: "refused", reason: "Send the chat as this device saw it: its last activity, title, pin, archive and recall." });
    expect((await api("/api/changes/apply", "POST", { ...chatDeletion(named, seen), revision: 1 })).status).toBe(400);
    expect(await there(named)).toBe(true);
  });
  await fixture(false, async ({ api }) => {
    expect((await api("/api/changes/apply", "POST", { id: crypto.randomUUID(), kind: "chat.delete", item: "1", at: Date.now(), fields: {} })).status).toBe(404);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineDeletes).toBeUndefined();
  });
}, 90_000);

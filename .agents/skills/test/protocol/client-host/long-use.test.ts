import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { ApprovalReceipt } from "../../../../../packages/agent/src/adapters/linux/approval-history";
import { zipDecode } from "../../../../../apps/linux/src/vm/skills-package";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model } from "./fixtures/held-model";
import { answers, lines, spin, tool, toolsThen } from "./fixtures/limits";

// Decision 0293: finished work never blocks new work (LU-01–LU-16). Isolated Hosts with a scripted model and the real permission path, starting from the full lists an earlier Host saved.
const alone = { browser: false, name: "long-use" };
const iso = (at: number) => new Date(at).toISOString();
const hash = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const start = Date.parse("2026-01-01T00:00:00Z"), minute = 60_000;
const agent = join(ROOT, "packages/agent");
const load = (name: string) => import(Bun.resolveSync(name, agent));
const profilePath = (f: Fixture, ...parts: string[]) => join(f.host.paths.profiles, f.host.settings.profile.id, ...parts);

/** Changes a list as it is stored, through the profile's own database. */
async function stored(f: Fixture, kind: string, initial: object, change: (state: any, tx: any) => unknown, version = 1) {
  const [{ defineDoc }, { BACKGROUND_CONTEXT }] = await Promise.all([load("@earendil-works/pi-durable"), load("@earendil-works/chord/context")]);
  const document = defineDoc({ kind, version, scope: "session", initial: () => structuredClone(initial), checkpointWhen: () => true });
  return await (f.host.profile as any).runtime.harness.commit(async (tx: any) => change(await tx.doc(document), tx), BACKGROUND_CONTEXT);
}
/** Saves permission rules as an earlier Host left them; one process keeps its rules across a restart, so it is told to read them again. */
async function savedRules(f: Fixture, rules: object) {
  await writeFile(profilePath(f, "vm", "state", "action-policies.json"), JSON.stringify(rules), { mode: 0o600 });
  Object.assign(Approvals.for(profilePath(f, "vm", "state")), { ownerFailure: true });
}
const receipts = (count: number, id: () => string = () => crypto.randomUUID()) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [hash(`older request ${index}`), { fingerprint: hash(`older input ${index}`), id: id() }]));

/** The person asks; the model runs `source` once; the test answers its cards. */
async function act(f: Fixture, model: Model, chat: number, source: string, answer?: string) {
  let taken = false;
  model.plan = () => taken ? undefined : (taken = true, callTool("execute", { purpose: "Do what was asked", source }));
  const before = model.requests.length, cards: any[] = [];
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Please do this" });
  for (const end = Date.now() + 45_000; Date.now() < end; await Bun.sleep(20)) {
    const shown = await view(f, chat), card = shown.pendingPrompt;
    if (card && !cards.some(seen => seen.id === card.id)) {
      cards.push(card);
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer });
    }
    if (!shown.busy && model.requests.length > before + 1) break;
  }
  const result = textOf(model.requests.at(-1)!.messages.findLast(message => message.role === "tool")?.content);
  return { cards, result };
}
const attempt = (call: string) => `return JSON.stringify(await (async () => { ${call} })().then(value => ({ ok: value }), error => ({ error: error.code, message: error.message })));`;
const addTodo = (title: string) => attempt(`return (await ox.todo.create({ purpose: "Add it", title: ${JSON.stringify(title)} })).todo.title;`);
const titles = async (f: Fixture) => (await f.json<{ todos: { title: string }[] }>("/api/todos")).todos.map(todo => todo.title);

const prepareReset = (f: Fixture) => f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
const confirmReset = (f: Fixture, plan: any) => f.json<any>(`/api/data-controls/resets/${plan.requestId}/confirm`, "POST",
  { confirmationId: plan.confirmationId, inventory: plan.inventory, profileId: plan.profileId, epoch: plan.epoch, confirm: true, phrase: "RESET" });

type Page = { available: boolean; records: ApprovalReceipt[]; total: number; nextCursor: string | null };
const historyPage = (f: Fixture, query: Record<string, string> = {}) => f.json<Page>(`/api/approvals/history?${new URLSearchParams(query)}`);
async function everything(f: Fixture) {
  const rows: ApprovalReceipt[] = [];
  let total = 0, cursor: string | null = null;
  do {
    const page: Page = await historyPage(f, { all: "1", limit: "100", ...cursor ? { cursor } : {} });
    rows.push(...page.records); total = page.total; cursor = page.nextCursor;
  } while (cursor);
  expect(rows).toHaveLength(total);
  expect(new Set(rows.map(row => row.id)).size).toBe(total);
  expect(rows.map(row => row.recordedAt)).toEqual(rows.map(row => row.recordedAt).toSorted().toReversed());
  return rows;
}
/** The history an earlier Host left when it stopped granting anything. */
const fullHistory = (f: Fixture, chat: number, count = 5_000) => stored(f, "ox.approval-history", { records: {}, requests: {} }, state => {
  for (let index = 0; index < count; index++) {
    const id = crypto.randomUUID(), key = hash(`earlier decision ${index}`);
    state.records[id] = { id, action: "ox.provider.list", label: "List model providers", source: null, decision: "allowedByPolicy", scope: "fallback",
      conversationId: chat, origin: "conversation", recordedAt: iso(start + index * 1_000) };
    state.requests[key] = { id, fingerprint: key };
  }
});

test("LU-01 a chat with 5,000 saved permission decisions still asks, acts and records", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await fullHistory(f, chat);
    const earlier = (await historyPage(f)).total;
    expect(earlier).toBe(5_000);
    const approved = await act(f, model, chat, addTodo("Water the plants"), "Approve");
    expect(approved.cards).toHaveLength(1);
    expect(approved.result).toContain("Water the plants");
    expect(await titles(f)).toEqual(["Water the plants"]);
    const denied = await act(f, model, chat, addTodo("Never this one"), "Deny");
    expect(denied.cards).toHaveLength(1);
    expect(denied.result).toContain("permission_denied");
    expect(await titles(f)).toEqual(["Water the plants"]);
    const rows = await everything(f);
    expect(rows.slice(0, 2).map(row => [row.action, row.decision, row.conversationId])).toEqual([["ox.todo.create", "denied", chat], ["ox.todo.create", "approved", chat]]);
    expect(rows.filter(row => row.action === "ox.provider.list")).toHaveLength(5_000);
    await f.restart();
    expect(await everything(f)).toEqual(rows);
    const again = await act(f, model, chat, addTodo("Feed the cat"), "Approve");
    expect(again.cards).toHaveLength(1);
    expect(await titles(f)).toEqual(["Water the plants", "Feed the cat"]);
  }, {}, alone);
}, 180_000);

test("LU-02 thousands of real decisions in one chat are each recorded once, and the next card still works", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    for (let round = 0; round < 6; round++) {
      const read = await act(f, model, chat, attempt("for (let index = 0; index < 400; index++) await ox.provider.list({ purpose: \"Check\" }); return \"read 400\";"));
      expect(read).toMatchObject({ cards: [] });
      expect(read.result).toContain("read 400");
    }
    const card = await act(f, model, chat, addTodo("After two thousand"), "Approve");
    expect(card.cards).toHaveLength(1);
    expect(await titles(f)).toEqual(["After two thousand"]);
    const rows = await everything(f);
    expect(rows).toHaveLength(2_401);
    expect(rows[0]).toMatchObject({ action: "ox.todo.create", decision: "approved", conversationId: chat });
    expect(rows.slice(1).every(row => row.action === "ox.provider.list" && row.decision === "allowedByPolicy" && row.conversationId === chat)).toBe(true);
  }, {}, alone);
}, 240_000);

test("LU-03 the history pages without gaps while decisions arrive, keeps an earlier client's bounded list, and is complete in an export and after Reset", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await fullHistory(f, chat);
    await act(f, model, chat, addTodo("First"), "Approve");
    const first = await historyPage(f, { all: "1", limit: "30" });
    expect(first.total).toBe(5_001);
    await act(f, model, chat, addTodo("While reading"), "Approve");
    const seen = [...first.records];
    for (let cursor = first.nextCursor; cursor;) {
      const page: Page = await historyPage(f, { all: "1", limit: "100", cursor });
      expect(page.total).toBe(5_001);
      seen.push(...page.records); cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(5_001);
    expect(new Set(seen.map(row => row.id)).size).toBe(5_001);
    const older = await historyPage(f, { limit: "30" });
    expect(older.records).toHaveLength(30);
    expect(older.records[0]).toMatchObject({ action: "ox.todo.create", decision: "approved" });
    expect(older.total).toBeLessThanOrEqual(5_000);
    expect((await f.api("/api/approvals/history?all=1&limit=30&cursor=bad")).status).toBe(400);
    const found = await historyPage(f, { all: "1", q: "Create a Todo" });
    expect(found.records.map(row => row.action)).toEqual(["ox.todo.create", "ox.todo.create"]);
    const exported = await f.api("/api/data-controls/exports", "POST", {});
    expect(exported.status).toBe(200);
    const files = zipDecode(new Uint8Array(await exported.arrayBuffer()), 128 * 1_048_576, 32 * 1_048_576, 256, undefined, 128 * 1_048_576);
    const content = JSON.parse(new TextDecoder().decode(files.find(file => file.path === "content.json")!.data));
    expect(content.approvalHistory).toHaveLength(5_002);
    const prepared = await prepareReset(f);
    expect(prepared.summary.deleted.approvalHistory).toBe(5_002);
    expect((await confirmReset(f, prepared)).phase).toBe("completed");
    expect(await historyPage(f, { all: "1" })).toMatchObject({ records: [], total: 0, nextCursor: null });
  }, {}, alone);
}, 240_000);

const uuid = () => crypto.randomUUID().toUpperCase();
const daily = { type: "daily", hour: 9, minute: 0, timeZone: "America/Los_Angeles" };
const schedule = (index: number, extra: object = {}) => ({ id: uuid(), name: `Task ${index}`, prompt: "Look at the garden plan.", services: [], condition: null, deadline: null, conversationId: null,
  recurrence: daily, nextFireAt: null, state: "completed", token: null, createdAt: start + index * minute, lastRunAt: start + index * minute, lastOutcome: { kind: "succeeded" }, lastConversationId: null, ...extra });
const resting = (index: number) => schedule(index, { state: "paused", nextFireAt: Date.now() + 86_400_000 });
const makeTask = (f: Fixture, name: string) => f.api("/api/schedules", "POST", { name, prompt: "Look at the garden plan.", recurrence: daily, enabled: false }, { "idempotency-key": crypto.randomUUID() });
const tasks = async (f: Fixture) => (await f.json<{ schedules: { id: string; name: string; state: string }[] }>("/api/schedules")).schedules;

test("LU-04 finished tasks make room, tasks in use never do, and the rules of tasks that are gone leave", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), path = profilePath(f, "vm", "state", "schedules.json"), rules = profilePath(f, "vm", "state", "action-policies.json");
    const finished = Array.from({ length: 80 }, (_, index) => schedule(index, index % 2 ? {} : { state: "expired" })), inUse = Array.from({ length: 20 }, (_, index) => resting(100 + index));
    const orphans = Array.from({ length: 2_000 }, () => `ox.schedule.execute:${uuid()}`), kept = `ox.schedule.execute:${inUse[0]!.id}`;
    const requests = Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => [hash(`task ${index}`), { fingerprint: hash(`draft ${index}`), id: crypto.randomUUID() }]));
    await f.restart(async () => {
      await writeFile(path, JSON.stringify({ version: 1, schedules: [...inUse, ...finished], requests }), { mode: 0o600 });
      await savedRules(f, { format: 2, sources: {}, actions: { "ox.memory.propose": "allow", [kept]: "allow", ...Object.fromEntries(orphans.map(key => [key, "allow"])) } });
    });
    expect((await makeTask(f, "From the page")).status).toBe(201);
    let now = await tasks(f);
    expect(now).toHaveLength(100);
    expect(now.some(row => row.id === finished[0]!.id)).toBe(false);
    expect(now.filter(row => inUse.some(task => task.id === row.id))).toHaveLength(20);
    const asked = await act(f, model, chat, attempt(`return (await ox.schedule.create({ purpose: "Check back", name: "From the chat", prompt: "Look again.", frequency: "once", fireAt: new Date(Date.now() + 3600000).toISOString(), conversation: "current" })).name;`), "Approve");
    expect(asked.result).toContain("From the chat");
    now = await tasks(f);
    expect(now).toHaveLength(100);
    expect(now.filter(row => finished.slice(0, 2).some(task => task.id === row.id))).toEqual([]);
    expect(now.map(row => row.name)).toEqual(expect.arrayContaining(["From the page", "From the chat"]));
    const actions = JSON.parse(await readFile(rules, "utf8")).actions as Record<string, string>;
    expect(orphans.filter(key => key in actions)).toEqual([]);
    expect(actions).toMatchObject({ "ox.memory.propose": "allow", [kept]: "allow" });
    const all = Array.from({ length: 100 }, (_, index) => resting(index));
    await f.restart(async () => { await writeFile(path, JSON.stringify({ version: 1, schedules: all }), { mode: 0o600 }); });
    const refused = await makeTask(f, "One too many");
    expect(refused.status).toBe(409);
    expect((await refused.json() as { error: string }).error).toContain("100 scheduled tasks are active or paused");
    expect((await tasks(f)).map(row => row.id).toSorted()).toEqual(all.map(row => row.id).toSorted());
    expect((await f.api(`/api/schedules/${all[7]!.id}`, "DELETE")).status).toBe(200);
    expect((await makeTask(f, "One too many")).status).toBe(201);
  }, {}, alone);
}, 180_000);

const notice = (index: number, extra: object = {}) => ({ id: crypto.randomUUID(), tag: "older", targetUrl: "/#/activity", urgency: "normal", title: { en: `Older ${index}`, "zh-Hans": `较早 ${index}` },
  body: { en: "Done", "zh-Hans": "已完成" }, createdAt: iso(start + index * minute), occurredAt: iso(start + index * minute), readAt: iso(start + index * minute), cancelledAt: null, delivery: { status: "accepted", attempts: {} }, ...extra });

test("LU-05 a full Inbox still takes a due reminder; unread notices stay", async () => {
  await fixture(async f => {
    const unread = Array.from({ length: 5 }, (_, index) => notice(index, { readAt: null })), read = Array.from({ length: 995 }, (_, index) => notice(10 + index));
    await stored(f, "ox.notifications", { records: {} }, state => { state.records = Object.fromEntries([...unread, ...read].map(row => [row.id, row])); });
    await f.json("/api/todos", "POST", { title: "Call the plumber", dueAt: iso(Date.now() + 1_500), timeZone: "America/Los_Angeles" }, { "idempotency-key": crypto.randomUUID() });
    const inbox = await f.until(() => f.json<any>("/api/notifications"), value => value.notifications.some((row: any) => JSON.stringify(row).includes("Call the plumber")));
    const ids = inbox.notifications.map((row: any) => row.id);
    expect(inbox.notifications.some((row: any) => JSON.stringify(row).includes("Call the plumber"))).toBe(true);
    expect(inbox.warning).toBeNull();
    expect(ids).toHaveLength(1_000);
    expect(unread.every(row => ids.includes(row.id))).toBe(true);
    expect(ids).not.toContain(read[0]!.id);
    expect(ids).toContain(read[1]!.id);
  }, {}, alone);
}, 90_000);

test("LU-06 a chat with full reaction records still saves a reaction; removed ones leave first", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f), [{ ConversationApplicationMetadata }, { BACKGROUND_CONTEXT }] = await Promise.all([import("../../../../../packages/agent/src/profile/install"), load("@earendil-works/chord/context")]);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Hello" });
    const shown = await f.until(() => view(f, chat), value => !value.busy && answers(value).length === 1);
    const target = Object.values<any>(shown.messageActions.targets).find(row => row.role === "assistant");
    const reactions = Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => [`${100_000 + index}:0:0`, index % 2 ? "👍" : null]));
    const requests = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [crypto.randomUUID(), { owner: "local-host", proof: hash(`p${index}`), source: `${100_000 + index % 1_000}:0:0`, sourceRevision: hash(`s${index}`), revision: index + 1 }]));
    const fields = () => (f.host.profile as any).runtime.harness.snapshot(ConversationApplicationMetadata, chat, BACKGROUND_CONTEXT).then((value: any) => value.fields.messageActions);
    await (f.host.profile as any).runtime.harness.commit(async (tx: any) => { (await tx.doc(ConversationApplicationMetadata, chat)).fields.messageActions = { version: 1, revision: 5_000, reactions, requests }; }, BACKGROUND_CONTEXT);
    const requestId = crypto.randomUUID(), input = { ref: target.ref, emoji: "🎉", expectedRevision: 5_000, requestId };
    const saved = await f.api(`/api/conversations/${chat}/reactions`, "POST", input);
    expect({ status: saved.status, body: await saved.json() }).toMatchObject({ status: 200, body: { emoji: "🎉", inputApplied: true } });
    expect((await view(f, chat)).messageActions.targets[target.ref.source].emoji).toBe("🎉");
    const now = await fields();
    expect(Object.values(now.reactions).filter(value => value === "👍")).toHaveLength(500);
    expect(Object.keys(now.requests)).toContain(requestId);
    expect(await f.json<any>(`/api/conversations/${chat}/reactions`, "POST", input)).toMatchObject({ replayed: true, inputApplied: false });
  }, {}, alone);
}, 90_000);

const todo = (index: number, completed: boolean) => { const id = crypto.randomUUID(), at = iso(start + index * minute);
  return { todo: { id, title: `To-do ${index}`, notes: "", completed, dueAt: null, timeZone: null, revision: 1, reminder: null, reminderQueuedAt: null, createdAt: at, updatedAt: at }, reminderId: null }; };
const goal = (index: number, completed: boolean, todoIds: string[] = []) => { const at = iso(start + index * minute);
  return { id: crypto.randomUUID(), title: `Goal ${index}`, outcome: "Done when it is done", notes: "", category: null, todoIds, activity: [], completed, completedAt: completed ? at : null, revision: 1, createdAt: at, updatedAt: at }; };
const post = (f: Fixture, path: string, body: object) => f.api(path, "POST", body, { "idempotency-key": crypto.randomUUID() });
const errorOf = async (response: Response) => ({ status: response.status, error: (await response.json() as { error?: string }).error ?? "" });

test("LU-07 completed to-dos and goals make room, open ones never do, and creation receipts never run out", async () => {
  await fixture(async f => {
    const rows = Array.from({ length: 500 }, (_, index) => todo(index, index < 490)), byId = Object.fromEntries(rows.map(row => [row.todo.id, row]));
    const goals = Array.from({ length: 500 }, (_, index) => goal(index, index < 490, index === 495 ? [rows[0]!.todo.id] : []));
    await stored(f, "ox.todos", { records: {}, requests: {} }, state => { Object.assign(state, { records: byId, requests: receipts(5_000) }); });
    await stored(f, "ox.goals", { records: {}, requests: {} }, state => { Object.assign(state, { records: Object.fromEntries(goals.map(row => [row.id, row])), requests: receipts(5_000) }); });
    expect((await post(f, "/api/todos", { title: "Room for one more" })).status).toBe(201);
    expect((await post(f, "/api/goals", { title: "A new goal", outcome: "It exists" })).status).toBe(201);
    const list = (await f.json<any>("/api/todos")).todos, kept = (await f.json<any>("/api/goals")).goals;
    expect([list.length, kept.length]).toEqual([500, 500]);
    expect(list.map((row: any) => row.title)).toContain("Room for one more");
    expect(list.some((row: any) => row.id === rows[0]!.todo.id)).toBe(false);
    expect(list.filter((row: any) => !row.completed)).toHaveLength(11);
    expect(kept.some((row: any) => row.id === goals[0]!.id)).toBe(false);
    expect(kept.filter((row: any) => !row.completed)).toHaveLength(11);
    // The goal that linked the to-do that left can still take another.
    const linked = goals[495]!, fresh = list.find((row: any) => row.title === "Room for one more").id;
    expect((await f.api(`/api/goals/${linked.id}`, "PATCH", { expectedRevision: 1, todoIds: [...linked.todoIds, fresh] })).status).toBe(200);
    const open = Array.from({ length: 500 }, (_, index) => todo(index, false)), aims = Array.from({ length: 500 }, (_, index) => goal(index, false));
    await stored(f, "ox.todos", {}, state => { state.records = Object.fromEntries(open.map(row => [row.todo.id, row])); });
    await stored(f, "ox.goals", {}, state => { state.records = Object.fromEntries(aims.map(row => [row.id, row])); });
    expect(await errorOf(await post(f, "/api/todos", { title: "Too many" }))).toMatchObject({ status: 409, error: expect.stringContaining("500 open to-dos") });
    expect(await errorOf(await post(f, "/api/goals", { title: "Too many", outcome: "None" }))).toMatchObject({ status: 409, error: expect.stringContaining("500 open goals") });
    expect((await f.api(`/api/todos/${open[3]!.todo.id}`, "PATCH", { expectedRevision: 1, completed: true })).status).toBe(200);
    expect((await f.api(`/api/goals/${aims[3]!.id}`, "PATCH", { expectedRevision: 1, completed: true })).status).toBe(200);
    expect((await post(f, "/api/todos", { title: "Now it fits" })).status).toBe(201);
    expect((await post(f, "/api/goals", { title: "Now it fits", outcome: "Yes" })).status).toBe(201);
  }, {}, alone);
}, 120_000);

test("LU-07b full creation receipts never stop a page watch or a Space", async () => {
  await fixture(async f => {
    await stored(f, "ox.watches", { records: {}, requests: {} }, state => { state.requests = receipts(2_000); });
    await stored(f, "ox.library", { spaces: {}, podcasts: {}, requests: {} }, state => { state.requests = receipts(5_000); });
    expect((await post(f, "/api/watches", { name: "Garden shop", url: "https://example.com/plants", intervalMinutes: 60, enabled: false })).status).toBe(201);
    await f.host.profile.writeFile("artifacts/garden.html", "<!doctype html><title>Garden</title>");
    expect((await post(f, "/api/spaces", { name: "Garden", entryPath: "artifacts/garden.html" })).status).toBe(201);
  }, {}, alone);
}, 60_000);

const feedItem = (index: number, extra: object = {}) => { const at = iso(start + index * minute);
  return { id: crypto.randomUUID(), kind: "feed", name: `Item ${index}`, body: "Something read earlier", icon: "🗂️", sources: [{ name: "Example", url: `https://example.com/${index}` }], action: null, imageFileId: null,
    dedupe: hash(`item ${index}`), revision: 1, loved: false, hidden: false, createdAt: at, updatedAt: at, ...extra }; };

test("LU-08 a full Feed keeps publishing: loved items stay, the oldest others leave, and suggestions from chats keep arriving", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), old = Array.from({ length: 500 }, (_, index) => feedItem(index, index < 3 ? { loved: true } : {}));
    await stored(f, "ox.discovery", { prompt: { text: "Garden", revision: 1 }, items: {}, generations: {}, current: { feed: null, ideas: null }, requests: {}, publications: {} }, state => {
      state.items = Object.fromEntries(old.map(row => [row.id, row]));
      state.publications = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [hash(`publication ${index}`), { fingerprint: hash(`f${index}`), ids: [old[index % 500]!.id], created: 1, updated: 0 }]));
      state.requests = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [hash(`generation ${index}`), { id: crypto.randomUUID(), fingerprint: hash(`g${index}`) }]));
    });
    const publish = (name: string) => attempt(`return (await ox.feed.publish({ purpose: "Share it", items: [{ name: ${JSON.stringify(name)}, body: "Fresh news", sources: [{ name: "Example", url: "https://example.com/${name.length}" }] }] })).created;`);
    const shared = await act(f, model, chat, publish("Tomatoes are ripe"), "Approve");
    expect(shared.cards).toHaveLength(1);
    expect(JSON.parse(shared.result.match(/\{.*\}/)![0].replaceAll("\\\"", "\"")).ok).toBe(1);
    const store = f.host.profile.discovery, items = await store.list("feed", true);
    expect(items).toHaveLength(500);
    expect(items.map(row => row.name)).toEqual(expect.arrayContaining(["Tomatoes are ripe", "Item 0", "Item 1", "Item 2", "Item 4"]));
    expect(items.map(row => row.name)).not.toContain("Item 3");
    // A repeated publication whose item has since left is answered from its receipt.
    const draft = { items: [{ name: "Short-lived", body: "Gone soon", sources: [{ name: "Example", url: "https://example.com/short" }] }] };
    const first = await store.publish("feed", draft, "same-request", chat);
    await stored(f, "ox.discovery", {}, state => { delete state.items[first.items[0]!.id]; });
    expect(await store.publish("feed", draft, "same-request", chat)).toMatchObject({ items: [], created: 1, replayed: true });
    expect((await store.prepare("feed", crypto.randomUUID(), { expectedRevision: 1 })).kind).toBe("feed");
    const ideas = Object.fromEntries(Array.from({ length: 500 }, (_, index) => [crypto.randomUUID(), { conversation: chat, at: iso(start + index * minute), signal: { title: `Idea ${index}`, suggestion: `Try step ${index}` } }]));
    await stored(f, "ox.discovery.signals", { goals: {}, watches: {}, chats: {}, connectors: {} }, state => { state.chats = ideas; });
    expect(await f.host.profile.quietDiscovery.nominate(chat, { title: "Prune the roses", suggestion: "Add a reminder to prune the roses" })).toBe(true);
    await stored(f, "ox.discovery.signals", {}, state => {
      expect(Object.keys(state.chats)).toHaveLength(500);
      expect(state.chats[Object.keys(ideas)[0]!]).toBeUndefined();
      expect(Object.values<any>(state.chats).map(row => row.signal.title)).toContain("Prune the roses");
    });
  }, {}, alone);
}, 120_000);

test("LU-09 decided suggestions make room for a new one; waiting ones never do", async () => {
  await fixture(async f => {
    const row = (index: number, status: string) => { const id = crypto.randomUUID(), at = iso(start + index * minute);
      return [id, { candidate: { id, data: { type: "memory", text: `Fact ${index}`, classification: "explicit" }, reason: "Said in a chat", status, revision: 2, createdAt: at, appliedAt: status === "accepted" ? at : null,
        decidedAt: status === "pending" ? null : at, origin: { kind: "manual", conversationId: null }, note: null }, mutation: null }] as const; };
    const initial = { settings: { revision: 0, suggestionsEnabled: true }, records: {}, requests: {}, imports: {} }, review = f.host.profile.review;
    const suggest = (text: string) => review.create({ data: { type: "memory", text, classification: "explicit" }, reason: "Said in a chat" }, crypto.randomUUID(), { kind: "manual", conversationId: null });
    const mixed = Array.from({ length: 200 }, (_, index) => row(index, index < 5 ? "pending" : index % 2 ? "accepted" : "rejected"));
    await stored(f, "ox.review", initial, state => { Object.assign(state, { records: Object.fromEntries(mixed), requests: receipts(2_000) }); }, 2);
    expect((await suggest("Prefers oat milk")).candidate.status).toBe("pending");
    const now = (await review.list()).candidates;
    expect(now).toHaveLength(200);
    expect(now.filter(item => item.status === "pending")).toHaveLength(6);
    expect(now.some(item => item.id === mixed[5]![0])).toBe(false);
    expect(await review.room([crypto.randomUUID(), crypto.randomUUID()])).toBe(true);
    const waiting = Array.from({ length: 200 }, (_, index) => row(index, "pending"));
    await stored(f, "ox.review", initial, state => { state.records = Object.fromEntries(waiting); }, 2);
    await expect(suggest("One too many")).rejects.toThrow("200 suggestions are waiting");
    expect(await review.room([crypto.randomUUID()])).toBe(false);
    await review.reject(waiting[9]![0], 2);
    expect((await suggest("Now it fits")).replayed).toBe(false);
  }, {}, alone);
}, 60_000);

test("LU-10 one Space's data can be saved hundreds of times and stays small", async () => {
  await fixture(async f => {
    await f.host.profile.writeFile("artifacts/notes.html", "<!doctype html><title>Notes</title>");
    await f.host.profile.writeFile("artifacts/notes.json", JSON.stringify({ version: 1, revision: 0, data: { notes: "", items: [] }, receipts: [], updatedAt: null, source: null }));
    const { space } = await (await post(f, "/api/spaces", { name: "Notes", entryPath: "artifacts/notes.html" })).json() as { space: { id: string; revision: number } };
    const resources = await f.json<any>(`/api/spaces/${space.id}/resources`), file = (await f.json<any>("/api/library?category=documents&limit=100")).items.find((item: any) => item.path === "artifacts/notes.json");
    await f.json(`/api/spaces/${space.id}/data/default`, "PUT", { expectedRevision: space.revision, fileId: file.id, sourceRevision: file.sha256, entrySha256: resources.entry.sha256, access: "readWrite", confirm: true });
    const read = () => f.json<any>(`/api/spaces/${space.id}/data/default/read`), save = (sourceRevision: string, requestId: string, notes: string) =>
      f.api(`/api/spaces/${space.id}/data/default/write`, "POST", { sourceRevision, requestId, data: { notes, items: [] }, confirm: true });
    let source = (await read()).sourceRevision, last = "", before = "";
    for (let index = 1; index <= 300; index++) {
      last = crypto.randomUUID(); before = source;
      const response = await save(source, last, `Entry ${index}`), body = await response.json() as any;
      expect({ index, status: response.status, error: body.error }).toEqual({ index, status: 200, error: undefined });
      source = (await read()).sourceRevision;
    }
    const now = await read();
    expect(now).toMatchObject({ revision: 300, data: { notes: "Entry 300" } });
    expect(now.updatedAt).not.toBeNull();
    expect(Buffer.byteLength(await readFile(join(f.host.profile.content, "artifacts/notes.json")))).toBeLessThan(65_536);
    expect((await save(before, last, "Entry 300")).status).toBe(200);
    expect((await read()).revision).toBe(300);
  }, {}, alone);
}, 120_000);

test("LU-11/12 thousands of finished background chats and steps never stop search, export or Reset", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    model.plan = () => undefined;
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Where did I plant the marigolds?" });
    await f.until(() => view(f, chat), value => !value.busy && answers(value).length === 1);
    await f.restart(async () => {
      const database = new Database(profilePath(f, "state", "state.sqlite"));
      try {
        const kept = database.query("SELECT conversation_id AS chat, kind, record FROM tasks WHERE status = 'terminal' LIMIT 1").get() as { chat: number; kind: string; record: string };
        const parent = JSON.parse((database.query("SELECT record FROM conversations WHERE id = ?").get(chat) as { record: string }).record);
        let next = Number((database.query("SELECT next_id AS id FROM durable_metadata").get() as { id: string }).id);
        const mark = database.prepare("INSERT INTO record_ids (id, record_type) VALUES (?, ?)"), removed: number[] = [];
        database.transaction(() => {
          for (let index = 0; index < 5_100; index++) {
            const conversation = next++; removed.push(conversation); mark.run(conversation, "conversation");
            database.prepare("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, NULL, NULL, ?)").run(conversation, JSON.stringify({ ...parent, id: conversation }));
            for (let step = 0; step < 2; step++) {
              const id = next++; mark.run(id, "task");
              database.prepare("INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (?, ?, ?, 'terminal', 0, 0, ?)")
                .run(id, conversation, kept.kind, JSON.stringify({ ...JSON.parse(kept.record), id, conversationId: conversation }));
            }
          }
          database.prepare("UPDATE durable_metadata SET next_id = ?").run(String(next));
        })();
        Object.assign(f, { removed });
      } finally { database.close(); }
    });
    const { ProfileFileState } = await import("../../../../../packages/agent/src/profile/file-store"), { BACKGROUND_CONTEXT } = await load("@earendil-works/chord/context");
    await (f.host.profile as any).runtime.harness.commit(async (tx: any) => { (await tx.doc(ProfileFileState)).deletedConversations.push(...(f as any).removed); }, BACKGROUND_CONTEXT);
    const search = await f.api(`/api/search?${new URLSearchParams({ q: "marigolds", requestId: crypto.randomUUID() })}`), found = await search.json() as any;
    expect({ status: search.status, error: found.error }).toEqual({ status: 200, error: undefined });
    expect(found.items.map((item: any) => item.source.conversationId)).toContain(chat);
    const plan = await prepareReset(f);
    expect(plan.summary.deleted.tasks).toBeGreaterThan(10_200);
    expect((await f.api("/api/data-controls/exports", "POST", {})).status).toBe(200);
    expect(await confirmReset(f, await prepareReset(f))).toMatchObject({ phase: "completed" });
    expect((await f.json<any>("/api/conversations")).items).toEqual([]);
  }, {}, alone);
}, 180_000);

const working = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_RUN_TICK_MS: "40", OPENOX_QUEUE_SWEEP_MS: "100", OPENOX_RUN_LIMIT_STEPS: "4", OPENOX_RUN_LIMIT_MS: "600000" };

test("LU-13 a message sent into a working request has its own step allowance; without one the request pauses as before", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 6);
    const quiet = await newChat(f);
    await f.json(`/api/conversations/${quiet}/messages`, "POST", { text: "Take six steps" });
    const paused = await f.until(() => view(f, quiet), value => !value.busy && lines(value).length > 0);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "steps", steps: 4 });
    const chat = await newChat(f);
    let steps = 0;
    model.plan = () => steps++ < 6 ? steps === 3 ? spin(1_200) : tool() : undefined;
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Take a few steps" });
    await f.until(async () => steps, value => value === 3);
    const sent = await f.api(`/api/conversations/${chat}/messages`, "POST", { text: "And check the roses too", queue: crypto.randomUUID(), steer: true });
    expect(sent.status).toBe(202);
    const done = await f.until(() => view(f, chat), value => !value.busy && (answers(value).length > 0 || lines(value).length > 0));
    expect(lines(done)).toEqual([]);
    expect(answers(done)).toHaveLength(1);
    expect(steps).toBe(7);
  }, working, alone);
}, 90_000);

test("LU-14 5,000 earlier permission changes never stop the next one", async () => {
  await fixture(async f => {
    const path = profilePath(f, "vm", "state", "action-policies.json");
    await f.restart(() => savedRules(f, { format: 2, sources: {}, actions: {}, muse: { version: 1, revision: 5_000, defaults: { connectors: "some", web: "some" },
      requests: Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [crypto.randomUUID(), { owner: hash("device"), fingerprint: hash(`change ${index}`), revision: index + 1 }])) } }));
    const requestId = crypto.randomUUID(), change = { requestId, expectedRevision: 5_000, operation: "default", target: "web", value: "ask" };
    const saved = await f.api("/api/permissions/@muse", "POST", change);
    expect({ status: saved.status, body: await saved.json() }).toMatchObject({ status: 200, body: { inputApplied: true, revision: 5_001 } });
    const requests = JSON.parse(await readFile(path, "utf8")).muse.requests;
    expect(Object.keys(requests).length).toBeLessThanOrEqual(5_000);
    expect(requests[requestId]).toMatchObject({ revision: 5_001 });
    expect(await f.json<any>("/api/permissions/@muse", "POST", change)).toMatchObject({ replayed: true });
  }, {}, alone);
}, 60_000);

test("LU-15 a request that is still working keeps its permission scope however long it takes", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    let step = 0;
    model.plan = () => step++ === 0 ? spin(1_500) : step === 2 ? callTool("execute", { purpose: "Add it", source: addTodo("After a long step") }) : undefined;
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Do the long part, then add it" });
    const card = await f.until(() => view(f, chat), value => !!value.pendingPrompt || !value.busy && step > 1);
    expect(card.pendingPrompt?.kind).toBe("approval");
    await Bun.sleep(900);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.pendingPrompt.id, answer: "Approve" });
    await f.until(() => view(f, chat), value => !value.busy);
    expect(await titles(f)).toEqual(["After a long step"]);
  }, { OX_TEST_TASK_TTL_MS: "700" }, alone);
}, 60_000);

test("LU-16 the long chat's card and the whole history work in the page", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await fullHistory(f, chat);
    for (const look of [{ name: "desktop-en", cookie: f.mac, width: 1280, options: {}, more: "of 5,001" }, { name: "phone-zh", cookie: f.phone, width: 390, options: { language: "zh", dark: true, touch: true } as const, more: "5,002" }]) {
      let taken = false;
      model.plan = () => taken ? undefined : (taken = true, callTool("execute", { purpose: "Add it", source: addTodo(`From ${look.name}`) }));
      const page = await f.open(look.cookie, look.width, { ...look.options, hash: `#/c/${chat}` });
      const box = page.getByTestId("composer-input");
      await box.fill("Please add it"); await page.getByTestId("send").click();
      const card = page.getByTestId("approval-approve");
      await card.waitFor();
      await shot(page, `lu-card-${look.name}`);
      await card.click(); await card.waitFor({ state: "detached" });
      await f.until(() => titles(f), list => list.includes(`From ${look.name}`));
      expect(await titles(f)).toContain(`From ${look.name}`);
      await page.getByTestId("agent-presence-avatar").click();
      await page.getByTestId("muse-agent-approvals").click();
      const list = page.getByTestId("muse-history-list"), more = page.getByTestId("muse-history-more");
      await more.waitFor();
      expect((await more.innerText()).replaceAll(",", "")).toContain(look.more.replaceAll(",", ""));
      const before = await list.getByRole("button").count();
      await more.click();
      await page.waitForFunction(count => document.querySelectorAll('[data-testid="muse-history-list"] button').length > count, before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await shot(page, `lu-history-${look.name}`);
      await page.context().close();
    }
  }, {}, { browser: true, name: "long-use-page" });
}, 180_000);

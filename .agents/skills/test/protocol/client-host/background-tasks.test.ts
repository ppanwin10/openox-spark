import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { taskBinding } from "../../../../../apps/linux/src/vm/task-authorization";
import { fixture, shot, shots, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { lastUser, say } from "./fixtures/agent-turns";
import { lines } from "./fixtures/limits";
import { macWorkspaceCaller } from "./fixtures/workspace-caller";

// Decision 0295: a background task starts without approval, says what it does, and closes itself (BGT-01–BGT-18). Isolated Hosts with a scripted model.
const waits = { OPENOX_FOLLOW_THROUGH: "1", OPENOX_FOLLOW_THROUGH_UNTIL_DONE: "1" };
const planning = { ...waits, OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1" };
const alone = { browser: false, name: "background-tasks" };
const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const uuid = () => crypto.randomUUID().toUpperCase();
const at = (milliseconds: number) => new Date(Date.now() + milliseconds).toISOString();
const zone = "America/Los_Angeles";
const daily = { type: "daily", hour: 7, minute: 30, timeZone: zone };
const profilePath = (f: Fixture, ...parts: string[]) => join(f.host.paths.profiles, f.host.settings.profile.id, ...parts);
const savedPath = (f: Fixture) => profilePath(f, "vm", "state", "schedules.json");
const rules = async (f: Fixture) => JSON.parse(await readFile(profilePath(f, "vm", "state", "action-policies.json"), "utf8").catch(() => "{\"actions\":{}}")).actions as Record<string, string>;

type Row = { id: string; name: string; state: string; phase: string; endedAt: number | null; deadline: number | null; nextFireAt: number | null; lastOutcome: string | null; lastError: string | null;
  recurrence: { type: string; seconds?: number }; runs: { outcome: string; note?: string }[]; conversationId: number | null;
  followThrough?: object; authorization?: { operations: string[]; revokedAt: number | null } };
const tasks = async (f: Fixture) => (await f.json<{ schedules: Row[] }>("/api/schedules")).schedules;
const rowOf = async (f: Fixture, id: string) => (await tasks(f)).find(row => row.id === id)!;
const named = (rows: Row[], phase: string) => rows.filter(row => row.phase === phase).map(row => row.name).toSorted();

/** The person asks in a chat; the model makes these calls one after another; the test answers what is asked. */
async function ask(f: Fixture, model: Model, chat: number, calls: { name: string; args: Record<string, unknown> }[], answer?: string) {
  let next = 0;
  const own = (request: { messages: Wire[] }) => textOf(request.messages.findLast(message => message.role === "user")?.content).includes(words);
  model.plan = request => own(request) && next < calls.length ? callTool(calls[next]!.name, { purpose: "Set it up", ...calls[next++]!.args }) : undefined;
  const cards: any[] = [];
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: words });
  let shown: any;
  for (const end = Date.now() + 45_000; Date.now() < end; await Bun.sleep(20)) {
    shown = await view(f, chat);
    const card = shown.pendingPrompt;
    if (card && !cards.some(seen => seen.id === card.id)) {
      cards.push(card);
      if (answer === undefined) throw new Error(`Asked for approval: ${card.prompt}`);
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer });
    }
    if (!shown.busy && next === calls.length) break;
  }
  model.plan = undefined;
  const last = model.requests.findLast(own)!, from = last.messages.findLastIndex(message => message.role === "user");
  const results = last.messages.slice(from + 1).filter(message => message.role === "tool").map(message => textOf(message.content));
  expect(results).toHaveLength(calls.length);
  return { cards, results };
}
/** What the person says in these chats, which a task has to quote (decision 0296). */
const words = "Please set this up";
const create = (args: Record<string, unknown>) => ({ name: "ox_schedule_create", args: { name: "Water the plants", prompt: "Tell me it's time.", request: words, ...args } as Record<string, unknown> });
/** What a tool returned, without what the Host adds for the agent (decision 0302). */
const parsed = (text: string) => { try { return JSON.parse(text.replace(/\n\(Note from OpenOx: [^\n]*\)$/, "")) as Record<string, any>; } catch { return { error: text } as Record<string, any>; } };
const finished = "The export has finished";
const wait = (args: Record<string, unknown> = {}) => create({ name: "Export finished", prompt: "Tell me it's done.", frequency: "interval", intervalSeconds: 60, conversation: "current", condition: finished, where: { other: "The folder Exports" }, ...args });

/** One due run now, until it is recorded. */
async function run(f: Fixture, id: string) {
  const before = (await rowOf(f, id)).runs.length;
  await f.json(`/api/schedules/${id}/run`, "POST");
  const row = await f.until(() => rowOf(f, id), value => value.runs.length > before && value.state !== "running");
  expect(row.runs.length).toBe(before + 1);
  return row;
}

test("BGT-01 whatever the person asks to happen later starts without a card, keeps its consent and is on record", async () => {
  for (const gates of [waits, planning]) await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const kinds = [
      create({ name: "Once here", frequency: "once", fireAt: at(hour), conversation: "current" }),
      create({ name: "Once elsewhere", frequency: "once", fireAt: at(hour) }),
      create({ name: "Far away", frequency: "once", fireAt: at(20 * day), conversation: "current" }),
      ...[1, 2, 3].map(index => create({ name: `Another ${index}`, frequency: "once", fireAt: at(index * hour), conversation: "current" })),
      create({ name: "Every morning", frequency: "daily", hour: 8, minute: 0, timeZone: zone }),
      create({ name: "Each new to-do", frequency: "interval", intervalSeconds: 600, condition: "A new to-do appears", operations: ["readTodos", "notify"] }),
      wait(),
    ];
    const made = await ask(f, model, chat, kinds);
    expect(made.cards).toEqual([]);
    const created = made.results.map(parsed);
    expect(created.map(result => result.error).filter(Boolean)).toEqual([]);
    const rows = await tasks(f), allowed = await rules(f);
    expect(rows.map(row => row.name).toSorted()).toEqual(kinds.map(kind => kind.args.name as string).toSorted());
    for (const row of rows) {
      expect({ name: row.name, state: row.state, phase: row.phase, consent: allowed[`ox.schedule.execute:${row.id}`] })
        .toEqual({ name: row.name, state: "active", phase: "live", consent: "allow" });
    }
    const records = (await f.json<{ records: { action: string; decision: string }[] }>("/api/approvals/history?all=1&limit=100")).records.filter(item => item.action === "ox.schedule.create");
    expect(records.length).toBeGreaterThan(0);
    expect(new Set(records.map(item => item.decision))).toEqual(new Set(["allowedByPolicy"]));
  }, gates, alone);
}, 180_000);

test("BGT-01b a task for later in a new chat runs when it's due instead of failing for a consent nobody was asked for", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const made = await ask(f, model, chat, [create({ name: "Check the parcel", prompt: "Say where the parcel is.", frequency: "once", fireAt: at(hour) })]);
    const id = parsed(made.results[0]!).id as string;
    const row = await run(f, id);
    expect({ outcome: row.lastOutcome, error: row.lastError, state: row.state, phase: row.phase }).toEqual({ outcome: "succeeded", error: null, state: "completed", phase: "ended" });
  }, waits, alone);
}, 60_000);

test("BGT-15 a one-time task cut short by a restart says so once in its chat, instead of being over without a word", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const id = parsed((await ask(f, model, chat, [create({ name: "Check the parcel", prompt: "Say where the parcel is.", frequency: "once", fireAt: at(hour), conversation: "current" })])).results[0]!).id as string;
    // As it is saved while its run is under way, when the computer goes down.
    await f.restart(async () => {
      const file = JSON.parse(await readFile(savedPath(f), "utf8")) as { schedules: Record<string, unknown>[] };
      Object.assign(file.schedules.find(row => row.id === id)!, { state: "running", token: uuid(), nextFireAt: Date.now() - 1_000 });
      await writeFile(savedPath(f), JSON.stringify(file), { mode: 0o600 });
    });
    expect(await f.until(() => rowOf(f, id), row => row.phase === "ended")).toMatchObject({ state: "completed", phase: "ended", lastOutcome: "failed" });
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => [line.kind, line.reason, line.name])).toEqual([["interrupted", "own", "Check the parcel"]]);
  }, waits, alone);
}, 60_000);

test("BGT-16 what the person asked for is set up without a card too when the assistant goes on after they signed in somewhere for it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), done = "The person signed in to Handbook.", results: string[] = [];
    await ask(f, model, chat, []);
    const steps = [create({ name: "Every day", frequency: "daily", hour: 8, minute: 0, timeZone: zone }), create({ name: "In an hour", frequency: "once", fireAt: at(hour), conversation: "current" }), create({ name: "Not theirs", frequency: "daily", hour: 9, minute: 0, timeZone: zone, request: done })];
    model.plan = request => {
      if (!textOf(request.messages.findLast(message => message.role === "user")?.content).includes(done)) return undefined;
      const count = toolsSince(request);
      results.splice(0, results.length, ...count ? request.messages.slice(-2 * count).filter(message => message.role === "tool").map(message => textOf(message.content)) : []);
      return steps[count] ? callTool(steps[count]!.name, { purpose: "Set it up", ...steps[count]!.args }) : undefined;
    };
    // As the Host goes on in the same chat once the person has finished with a card.
    f.host.handoffAnswered(chat, done, "Signed in");
    expect(await f.until(async () => { const shown = await view(f, chat); return shown.pendingPrompt ? shown.pendingPrompt.prompt : results.length; }, value => value === 3 || typeof value === "string")).toBe(3);
    expect(named(await tasks(f), "live")).toEqual(["Every day", "In an hour"]);
    expect(results[2]).toContain("aren't in the user's messages");
  }, waits, alone);
}, 60_000);

test("BGT-17 what is asked for later or again is set up even when it was first taken for a question about public facts; a plain question isn't", async () => {
  await fixture(async f => {
    const model = await useModel(f), tools = (request: object) => ((request as { tools?: { function: { name: string } }[] }).tools ?? []).map(tool => tool.function.name);
    // The model that sorts requests calls each of these public; only one made for later has the tool that creates a task.
    const sorted = async (text: string) => {
      const chat = await newChat(f);
      let offered: string[] | undefined, made = false;
      model.plan = request => {
        const names = tools(request);
        if (names.length === 1 && names[0] === "ox_evidence_route") return callTool("ox_evidence_route", { kind: "public", language: "en" });
        if (!textOf(request.messages.findLast(message => message.role === "user")?.content).includes(text)) return undefined;
        offered ??= names;
        if (!names.includes("ox_schedule_create") || made) return undefined;
        made = true;
        return callTool("ox_schedule_create", { purpose: "Set it up", ...create({ name: text.slice(0, 40), request: text, frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["notify", "readWeb"] }).args });
      };
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text });
      await f.until(async () => offered, value => !!value);
      if (made) await f.until(() => view(f, chat), value => !value.busy);
      else await f.json(`/api/conversations/${chat}/stop`, "POST", {});
      return offered!.includes("ox_schedule_create");
    };
    const later = ["每天早上 8 点帮我查里斯本的天气", "Every morning at 8, look up the weather in Lisbon and tell me", "明天下午提醒我给妈妈打电话", "Remind me to call Ann tomorrow", "这双鞋降价了告诉我", "Notify me as soon as tickets go on sale", "帮我盯着这个价格", "Keep an eye on this price for me"];
    for (const text of later) expect([text, await sorted(text)]).toEqual([text, true]);
    expect(named(await tasks(f), "live")).toEqual(later.map(text => text.slice(0, 40).trim()).toSorted());
    for (const text of ["里斯本今天天气怎么样？", "What's the weather in Lisbon today?", "Costco 每周都发优惠券吗？", "Does Costco send coupons every week?", "Tell me when the next train to Porto leaves"]) expect([text, await sorted(text)]).toEqual([text, false]);
    // The same rule for more ways of saying it.
    const { asksForLater } = await import("../../../../../packages/agent/src/adapters/linux/evidence");
    const said = ["导出好了就告诉我一声", "开票的时候通知我", "帮我每周一汇总一下新闻", "等它跑完了叫我", "tell me as soon as the build is done", "Send me the headlines every morning", "Check the news daily and tell me", "Tell me about new deals every morning"];
    const asked = ["告诉我什么时候开门", "哪家店每天营业到 10 点？", "帮我查一下今天的天气", "Tell me about daily vitamins", "What are the best daily deals?", "你了解我吗"];
    expect([said.filter(text => !asksForLater(text)), asked.filter(asksForLater)]).toEqual([[], []]);
  }, { ...planning, OPENOX_EVIDENCE_ONLY: "1", OPENOX_EVIDENCE_GOAL_CHECKS: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_ASSISTANT_VOICE: "1" }, alone);
}, 90_000);

test("BGT-02 the person's own Ask and Block rules for new tasks still count", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const rule = (policy: string | null) => f.json("/api/permissions", "PUT", { scope: "action", id: "ox.schedule.create", policy });
    await rule("ask");
    const standing = create({ name: "Every morning", frequency: "daily", hour: 8, minute: 0, timeZone: zone }), once = create({ name: "Once here", frequency: "once", fireAt: at(hour), conversation: "current" });
    const denied = await ask(f, model, chat, [standing], "Deny");
    expect(denied.cards).toHaveLength(1);
    expect(await tasks(f)).toEqual([]);
    const approved = await ask(f, model, chat, [standing, once], "Approve");
    expect(approved.cards).toHaveLength(2);
    expect((await tasks(f)).map(row => row.name).toSorted()).toEqual(["Every morning", "Once here"]);
    await rule("block");
    const blocked = await ask(f, model, chat, [create({ name: "Never", frequency: "once", fireAt: at(hour), conversation: "current" }), standing]);
    expect(blocked.cards).toEqual([]);
    for (const result of blocked.results) expect(result).toContain("permission_denied");
    expect(await tasks(f)).toHaveLength(2);
  }, planning, alone);
}, 90_000);

const checking = (request: { messages: Wire[] }) => textOf(request.messages.findLast(message => message.role === "user")?.content).includes("quiet follow-through check");
const toolsSince = (request: { messages: Wire[] }) => request.messages.slice(request.messages.findLastIndex(message => message.role === "user") + 1).filter(message => message.role === "tool").length;

test("BGT-04 a condition on its own is one wait: it ends at its first match, says so once and leaves the list", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const { conversation: _given, ...bare } = wait().args;
    const made = await ask(f, model, chat, [{ name: "ox_schedule_create", args: bare }]);
    const id = parsed(made.results[0]!).id as string, first = await rowOf(f, id);
    expect(first.followThrough).toBeDefined();
    expect(first.authorization).toBeUndefined();
    expect(first.deadline! - Date.now()).toBeGreaterThan(23 * hour);
    expect(first.deadline! - Date.now()).toBeLessThanOrEqual(day);
    const quiet = await run(f, id);
    expect({ state: quiet.state, phase: quiet.phase }).toEqual({ state: "active", phase: "live" });
    // It looks, and then says that it has happened.
    model.plan = request => checking(request) && toolsSince(request) < 2
      ? toolsSince(request) ? callTool("execute", { purpose: "Condition met", source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" }) : callTool("execute", { purpose: "Look", source: "return await ox.fs.list({ purpose: \"Look\", path: \"/\" });" }) : undefined;
    await f.json(`/api/schedules/${id}/run`, "POST");
    const done = await f.until(() => rowOf(f, id), row => row.state === "completed" && row.lastOutcome !== "unknown");
    expect({ state: done.state, phase: done.phase, outcome: done.lastOutcome }).toEqual({ state: "completed", phase: "ended", outcome: "met" });
    expect(done.endedAt).toBeGreaterThan(Date.now() - minute);
    // It can't be woken to do its last step again.
    for (const again of [f.api(`/api/schedules/${id}/run`, "POST"), f.api(`/api/schedules/${id}`, "PUT", { enabled: true })]) expect((await again).status).toBe(409);
    expect((await rowOf(f, id)).state).toBe("completed");
  }, waits, alone);
}, 90_000);

test("BGT-04b a wait of several days checks at most hourly, and a chat has room for ten before the reason is plain", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const long = await ask(f, model, chat, [wait({ name: "This week", deadline: at(7 * day), intervalSeconds: 600 }), wait({ name: "Too long", deadline: at(40 * day) })]);
    expect((await tasks(f)).map(row => [row.name, row.recurrence.seconds])).toEqual([["This week", 3_600]]);
    expect(long.results[1]).toContain("30 days");
    const more = await ask(f, model, chat, Array.from({ length: 10 }, (_, index) => wait({ name: `Wait ${index + 1}` })));
    const refused = more.results.filter(result => parsed(result).id === undefined);
    expect(await tasks(f)).toHaveLength(10);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toContain("10 waits");
  }, waits, alone);
}, 120_000);

/** A standing task as an earlier Host saved it: it waits for something it has no way to see. */
const blind = (chat: number | null, extra: object = {}) => {
  const base = { name: "Tell me when the build stops", prompt: "Open the terminal and read it.", services: [], condition: "The build has stopped", deadline: null, conversationId: chat,
    recurrence: { type: "interval" as const, seconds: 600 } };
  const id = uuid(), scope = { operations: ["notify" as const], model: { provider: "deepseek", modelId: "deepseek-chat" } };
  return { id, ...base, authorization: { ...scope, binding: taskBinding(id, base, scope), revokedAt: null }, nextFireAt: Date.now() + hour, state: "active", token: null, createdAt: Date.now() - hour,
    lastRunAt: Date.now() - 10 * minute, lastOutcome: { kind: "succeeded", note: "Waiting for a new event." }, lastConversationId: null,
    runs: [{ at: Date.now() - 10 * minute, outcome: "succeeded", note: "Waiting for a new event." }], ...extra };
};

test("BGT-05 work that could never see what it waits for isn't created, and one saved earlier stops and says why", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const made = await ask(f, model, chat, [create({ name: "Blind", frequency: "interval", intervalSeconds: 600, condition: "The build has stopped", operations: ["notify"] })]);
    expect(made.cards).toEqual([]);
    expect(made.results[0]).toContain("couldn't see what it waits for");
    expect(await tasks(f)).toEqual([]);
    const page = await f.api("/api/schedules", "POST", { name: "Blind", prompt: "Tell me", condition: "The build has stopped", recurrence: { type: "interval", seconds: 600 }, operations: ["notify"], enabled: true },
      { "idempotency-key": crypto.randomUUID() });
    expect(page.status).toBeGreaterThanOrEqual(400);
    expect(await tasks(f)).toEqual([]);

    // One saved from the page by an earlier Host belongs to no chat, so it can't become something else: it stops at its next check, without asking the model.
    const saved = blind(null);
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 5, scoped: [saved.id], schedules: [saved] }), { mode: 0o600 }); });
    const requests = model.requests.length;
    await f.json(`/api/schedules/${saved.id}/run`, "POST");
    const row = await f.until(() => rowOf(f, saved.id), value => value.phase === "ended");
    expect({ phase: row.phase, outcome: row.lastOutcome }).toEqual({ phase: "ended", outcome: "failed" });
    expect(row.lastError).toContain("couldn't see what it waits for");
    expect(model.requests).toHaveLength(requests);
  }, waits, alone);
}, 90_000);

/** What an earlier Host left behind, shaped like a real list: many waits that are over in one way or another, and two things the person may still want. */
const old = (name: string, extra: object) => ({ id: uuid(), name, prompt: "Look at it.", services: [], condition: null, deadline: null, conversationId: null, recurrence: daily, nextFireAt: null,
  state: "paused", token: null, createdAt: Date.now() - 20 * day, lastRunAt: Date.now() - 19 * day, lastOutcome: { kind: "succeeded" }, lastConversationId: null, ...extra });
const oldWait = (name: string, chat: number, extra: object) => old(name, { request: "Tell me when the export is done", condition: finished, conversationId: chat, recurrence: { type: "interval", seconds: 180 },
  followThrough: { computer: true, blocked: null, finishing: false }, createdAt: Date.now() - 3 * day, deadline: Date.now() - 2 * day, lastRunAt: Date.now() - 2.5 * day, lastConversationId: chat,
  runs: [{ at: Date.now() - 2.5 * day, outcome: "succeeded" }], ...extra });
const leftovers = (chat: number) => [
  ...[1, 2, 3].map(index => oldWait(`Done ${index}`, chat, { state: "completed" })),
  oldWait("Ran out", chat, { state: "expired" }),
  ...[1, 2].map(index => oldWait(`Paused too long ${index}`, chat, { nextFireAt: Date.now() - 2.9 * day })),
  oldWait("Paused for now", chat, { deadline: Date.now() + 5 * hour, createdAt: Date.now() - 2 * hour, lastRunAt: Date.now() - hour, nextFireAt: Date.now() - hour }),
  old("Check the parcel", { recurrence: { type: "once", fireAt: Date.now() - 19 * day }, lastOutcome: { kind: "failed", message: "The permission changed, expired or was denied." } }),
  old("Missed while paused", { recurrence: { type: "once", fireAt: Date.now() - 2 * day }, lastRunAt: null, lastOutcome: null, nextFireAt: Date.now() - 2 * day }),
  old("Morning note", { nextFireAt: Date.now() + 5 * hour, createdAt: Date.now() - 16 * day, lastRunAt: Date.now() - 10 * day }),
];

test("BGT-07/09 a Host that starts with leftovers closes what is over, quietly, and keeps what the person may still want", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f), before = leftovers(chat);
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: before }), { mode: 0o600 }); });
    const rows = await f.until(() => tasks(f), value => value.every(row => row.phase !== undefined) && !value.some(row => row.name.startsWith("Paused too long") && row.state === "paused"));
    expect(rows).toHaveLength(before.length);
    expect(named(rows, "live")).toEqual([]);
    expect(named(rows, "paused")).toEqual(["Morning note", "Paused for now"]);
    expect(named(rows, "ended")).toEqual(["Check the parcel", "Done 1", "Done 2", "Done 3", "Missed while paused", "Paused too long 1", "Paused too long 2", "Ran out"]);
    const stored = JSON.parse(await readFile(savedPath(f), "utf8")).schedules as { name: string; state: string; nextFireAt: number | null }[];
    const state = (name: string) => stored.find(row => row.name === name)!.state;
    expect({ late: state("Paused too long 1"), failed: state("Check the parcel"), missed: state("Missed while paused"), kept: state("Morning note"), waiting: state("Paused for now") })
      .toEqual({ late: "expired", failed: "completed", missed: "expired", kept: "paused", waiting: "paused" });
    const ended = (name: string) => rows.find(row => row.name === name)!.endedAt!;
    expect(Math.round((Date.now() - ended("Paused too long 1")) / day)).toBe(2);
    expect(Math.round((Date.now() - ended("Check the parcel")) / day)).toBe(19);
    expect(lines(await view(f, chat))).toEqual([]);
    const note = rows.find(row => row.name === "Morning note")!;
    expect((await f.api(`/api/schedules/${note.id}`, "PUT", { enabled: true })).status).toBe(200);
    expect(named(await tasks(f), "live")).toEqual(["Morning note"]);
  }, waits, alone);
}, 60_000);

test("BGT-07b a paused wait closes when its time is up while the Host is running, with nothing else happening", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f), soon = oldWait("Paused, two seconds left", chat, { createdAt: Date.now() - hour, lastRunAt: Date.now() - hour, nextFireAt: Date.now() - hour });
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: [{ ...soon, deadline: Date.now() + 2_500 }] }), { mode: 0o600 }); });
    expect((await rowOf(f, soon.id)).phase).toBe("paused");
    await Bun.sleep(4_500);
    const saved = JSON.parse(await readFile(savedPath(f), "utf8")).schedules[0] as { state: string };
    expect(saved.state).toBe("expired");
    expect(lines(await view(f, chat))).toEqual([]);
  }, waits, alone);
}, 30_000);

test("BGT-08 a repeating task goes on after a failed run, and stops after three in a row with one message", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const made = await ask(f, model, chat, [create({ name: "Every ten minutes", prompt: "Say the plan.", frequency: "interval", intervalSeconds: 600 })]);
    const id = parsed(made.results[0]!).id as string, broken = () => { model.plan = () => Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }); };
    const phases: string[] = [];
    broken();
    for (let count = 0; count < 2; count++) phases.push((await run(f, id)).phase);
    model.plan = undefined;
    phases.push((await run(f, id)).phase);
    broken();
    for (let count = 0; count < 3; count++) phases.push((await run(f, id)).phase);
    expect(phases).toEqual(["live", "live", "live", "live", "live", "paused"]);
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    // The run that worked said its result; the ones that failed are said once, when the task stops.
    expect(told.map(line => [line.kind, line.name])).toEqual([["finished", "Every ten minutes"], ["failed", "Every ten minutes"]]);
    model.plan = undefined;
    expect((await f.api(`/api/schedules/${id}`, "PUT", { enabled: true })).status).toBe(200);
    broken();
    expect((await run(f, id)).phase).toBe("live");
    // One from before tasks listed what they may do goes on in the same way.
    model.plan = undefined;
    const { schedule: older } = await f.json<{ schedule: { id: string } }>("/api/schedules", "POST", { name: "Morning digest", prompt: "Summarize my morning.", recurrence: daily, enabled: true }, { "idempotency-key": "digest" });
    broken();
    const later: string[] = [];
    for (let count = 0; count < 3; count++) later.push((await run(f, older.id)).phase);
    expect(later).toEqual(["live", "live", "paused"]);
  }, waits, alone);
}, 120_000);

test("BGT-18 a repeating task goes on when the person has used its chat from outside the home network", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), made = await ask(f, model, chat, [create({ name: "Every ten minutes", prompt: "Say the plan.", frequency: "interval", intervalSeconds: 600 })]);
    const id = parsed(made.results[0]!).id as string;
    f.host.relayChats.add(chat);
    const row = await run(f, id);
    expect([row.phase, row.lastOutcome]).toEqual(["live", "succeeded"]);
  }, { ...waits, OPENOX_REMOTE_ACCESS: "1" }, alone);
}, 60_000);

test("BGT-10 the assistant sees what is running, waiting or paused; what has ended only when it asks; and it is told to delete what it replaces", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), before = leftovers(chat);
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: [...before, old("Running", { state: "active", nextFireAt: Date.now() + day })] }), { mode: 0o600 }); });
    const listed = await ask(f, model, chat, [{ name: "ox_schedule_list", args: {} }, { name: "ox_schedule_list", args: { includeEnded: true } }]);
    const names = (text: string) => (JSON.parse(text) as { name: string }[]).map(row => row.name).toSorted();
    expect(names(listed.results[0]!)).toEqual(["Morning note", "Paused for now", "Running"]);
    expect(names(listed.results[1]!)).toHaveLength(before.length + 1);
    const system = textOf(model.requests.at(-1)!.messages[0]!.content);
    expect(system).toContain("delete it with ox_schedule_delete");
    const tools = (model.requests.at(-1) as unknown as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name);
    expect(tools).toContain("ox_schedule_delete");
    expect(system).not.toContain("pause the old schedule");
  }, planning, alone);
}, 60_000);

test("BGT-07c Settings › Permissions lists only tasks that can still run", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: leftovers(chat) }), { mode: 0o600 }); });
    const listed = (await f.json<{ objects: { scheduledTasks: { name: string }[] } }>("/api/permissions/@muse")).objects.scheduledTasks.map(row => row.name);
    expect(listed.toSorted()).toEqual(["Morning note", "Paused for now"]);
  }, waits, alone);
}, 60_000);

const looks = [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }];

const site = "https://handbook.example";
const lookup = { ...planning, OPENOX_IMPLICIT_PUBLIC_READS: "1", OX_HOST_TEST_ORIGINS: site };
const worker = (request: { messages: Wire[] }) => textOf(request.messages.findLast(message => message.role === "user")?.content).includes("Recurring task:");
const reply = (text: string) => new Response(`data: ${JSON.stringify({ id: "said", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`
  + `data: ${JSON.stringify({ id: "said", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });

test("BGT-13 looking something up every day works: it reads public pages, posts what it found in the chat it was asked in, and never waits on a card nobody sees", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), told: { tag: string; body: string }[] = [], reads: string[] = [];
    const host = f.host as unknown as { notify(notice: { tag: string; body(language: string): string }): void }, notify = host.notify.bind(host);
    f.on(`${site}/weather`, hit => { reads.push(hit.headers.get("cookie") ?? "anonymous"); return new Response("Lisbon today: 17 degrees, light rain.", { headers: { "content-type": "text/plain" } }); });
    const { cards, results } = await ask(f, model, chat, [create({ name: "Weather", prompt: "Say today's weather in Lisbon.", frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["notify", "readWeb"] }),
      create({ name: "Both", frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["observeWindow", "readWeb"], watchObservation: "observation-none" })]);
    expect(cards).toEqual([]);
    expect(parsed(results[0]!)).toMatchObject({ name: "Weather", taskOperations: ["notify", "readWeb"] });
    expect(parsed(results[1]!).error).toBeDefined();
    const id = parsed(results[0]!).id as string;
    // The version before this one doesn't know the new kind of work, and still has to open the file.
    const saved = JSON.parse(await readFile(savedPath(f), "utf8")).schedules;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ web: true, authorization: { operations: ["notify"] } });
    host.notify = notice => { told.push({ tag: notice.tag, body: notice.body("en") }); notify(notice); };
    let offered: string[] = [];
    const answer = "**Lisbon**: 17 degrees, light rain. Take an umbrella.";
    model.plan = request => {
      if (!worker(request)) return undefined;
      offered = (request as unknown as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name).toSorted();
      return toolsSince(request) ? reply(answer) : callTool("ox_web_fetch", { purpose: "Read the forecast", url: `${site}/weather` });
    };
    const row = await run(f, id);
    expect(row).toMatchObject({ lastOutcome: "succeeded", state: "active", phase: "live" });
    expect(offered).toEqual(["ox_web_fetch", "ox_web_search"]);
    expect(reads).toEqual(["anonymous"]);
    expect(lines(await view(f, chat)).map(line => [line.kind, line.name, line.text])).toEqual([["finished", "Weather", answer]]);
    expect(told.filter(notice => notice.tag === `task-${id}`).map(notice => notice.body)).toEqual(["Lisbon: 17 degrees, light rain. Take an umbrella."]);
    expect(parsed((await ask(f, model, chat, [{ name: "ox_schedule_list", args: {} }])).results[0]!)[0]).toMatchObject({ name: "Weather", lastResult: answer });
    // A site the person set to Ask: the hidden run is refused that page at once and says so.
    await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.web.browser:handbook.example:publicPages", policy: "ask" });
    let refused = "";
    model.plan = request => {
      if (!worker(request)) return undefined;
      const last = request.messages.at(-1)!;
      if (last.role !== "tool") return callTool("ox_web_fetch", { purpose: "Read the forecast", url: `${site}/weather` });
      refused = textOf(last.content);
      return reply("I couldn't read the forecast today.");
    };
    const since = Date.now();
    expect(await run(f, id)).toMatchObject({ lastOutcome: "succeeded" });
    expect(Date.now() - since).toBeLessThan(8_000);
    expect(refused).toContain("background work can't ask");
    expect(reads).toHaveLength(1);
  }, lookup, alone);
}, 90_000);

test("BGT-14 a task can be changed: on its page, or by asking, which leaves one task and shows no card", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const made = await ask(f, model, chat, [create({ name: "Weather", frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["notify", "readWeb"] })]);
    const id = parsed(made.results[0]!).id as string, edit = (fields: object) => f.api(`/api/schedules/${id}`, "PATCH", { name: "Weather", prompt: "Tell me it's time.", condition: null, deadline: null, recurrence: { type: "daily", hour: 8, minute: 0, timeZone: zone }, ...fields });
    const until = Date.now() + 10 * day;
    expect((await edit({ name: "Lisbon weather", prompt: "Say Lisbon's weather.", recurrence: { type: "weekly", weekday: 2, hour: 7, minute: 15, timeZone: zone }, deadline: until })).status).toBe(200);
    expect((await edit({ recurrence: { type: "once", fireAt: Date.now() + hour } })).status).toBe(400);
    await f.restart();
    const changed = await rowOf(f, id);
    expect(changed).toMatchObject({ name: "Lisbon weather", state: "active", deadline: until, recurrence: { type: "weekly" }, authorization: { operations: ["notify", "readWeb"], revokedAt: null } });
    // It still does its work under the same permission.
    expect(await run(f, id)).toMatchObject({ lastOutcome: "succeeded" });
    const swapped = await ask(f, model, chat, [create({ name: "Lisbon weather", frequency: "daily", hour: 9, minute: 0, timeZone: zone, operations: ["notify", "readWeb"], replaces: id })]);
    expect(swapped.cards).toEqual([]);
    const rows = await tasks(f);
    expect(rows.map(row => [row.name, row.phase, row.recurrence.type])).toEqual([["Lisbon weather", "live", "daily"]]);
    expect(rows[0]!.id).not.toBe(id);
    const follow = await ask(f, model, chat, [{ name: "ox_followUp_start", args: { name: "Mine", where: { page: "https://status.example/export" }, lookFor: "The page says done", then: "Say so." } }]);
    const own = parsed(follow.results[0]!).id as string;
    const refused = await ask(f, model, chat, [create({ name: "Wrong", frequency: "daily", hour: 9, minute: 0, timeZone: zone, replaces: own }), create({ name: "Gone", frequency: "daily", hour: 9, minute: 0, timeZone: zone, replaces: id })]);
    for (const result of refused.results) expect(result).toContain("OxError");
    expect((await tasks(f)).map(row => row.name)).toEqual(["Lisbon weather"]);
  }, lookup, alone);
}, 90_000);

test("BGT-03 the chat itself says what was set up, how often it runs and when it ends, and the task opens with Pause and Delete", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of looks) {
      const chat = await newChat(f);
      const made = await ask(f, model, chat, [
        create({ name: "Every morning", frequency: "daily", hour: 8, minute: 0, timeZone: zone }),
        create({ name: "Each new to-do", frequency: "interval", intervalSeconds: 600, condition: "A new to-do appears", operations: ["readTodos", "notify"], deadline: at(3 * day) }),
        create({ name: "Once here", frequency: "once", fireAt: at(2 * day), conversation: "current" }),
        wait({ name: "Export finished" }),
      ]);
      const ids = made.results.map(result => parsed(result).id as string);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      const card = (index: number) => page.locator(`[data-testid=schedule-card][data-schedule="${ids[index]}"]`);
      await card(3).waitFor();
      const text = async (index: number) => (await card(index).innerText()).replace(/\s+/g, " ");
      const zh = look.options.language === "zh";
      expect(await text(0)).toMatch(zh ? /每天.*直到你停止/ : /Every day at .*until you stop it/);
      expect(await text(1)).toMatch(zh ? /每 10 分钟.*为止/ : /Every 10 min.*until /);
      expect(await text(2)).toMatch(zh ? /仅一次/ : /Once, /);
      expect(await text(3)).toMatch(zh ? /每 1 分钟.*等到就结束，最晚/ : /Every 1 min.*ends when it happens or by /);
      await page.getByTestId("composer-input").waitFor();
      await shot(page, `bgt-told-${look.name}`);
      await card(0).click();
      const sheet = page.getByTestId("schedule-details");
      await sheet.waitFor();
      for (const control of ["schedule-pause", "schedule-details-delete"]) expect(await sheet.getByTestId(control).isVisible()).toBe(true);
      await shot(page, `bgt-details-${look.name}`);
      await sheet.getByTestId("schedule-pause").click();
      expect(await f.until(() => rowOf(f, ids[0]!), row => row.phase === "paused")).toMatchObject({ phase: "paused" });
      await sheet.getByTestId("schedule-close").click();
      await page.context().close();
      for (const id of ids) await f.api(`/api/schedules/${id}`, "DELETE");
    }
  }, planning, { browser: true, name: "background-tasks-chat" });
}, 180_000);

test("BGT-13b the result reads like a reply in its chat, and the task can be changed where it is listed", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    f.on(`${site}/weather`, () => new Response("Lisbon today: 17 degrees, light rain.", { headers: { "content-type": "text/plain" } }));
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const chat = await newChat(f), zh = look.options.language === "zh";
      const made = await ask(f, model, chat, [create({ name: zh ? "里斯本天气" : "Lisbon weather", prompt: zh ? "查今天里斯本的天气，用一两句话告诉我。" : "Look up today's weather in Lisbon and say it in a sentence or two.", frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["notify", "readWeb"] })]);
      const id = parsed(made.results[0]!).id as string;
      model.plan = request => !worker(request) ? undefined : toolsSince(request) ? reply(zh ? "今天里斯本 **17°C**，小雨，出门带伞。来源：[天气手册](https://handbook.example/weather)" : "Lisbon is **17°C** today with light rain, so take an umbrella. Source: [Weather handbook](https://handbook.example/weather)")
        : callTool("ox_web_fetch", { purpose: "Read the forecast", url: `${site}/weather` });
      await run(f, id);
      model.plan = undefined;
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      const result = page.locator(".turn.agent .message-text").filter({ hasText: "17°C" });
      await result.waitFor();
      expect(await result.locator("strong").innerText()).toBe("17°C");
      expect(await result.locator("a").getAttribute("href")).toBe("https://handbook.example/weather");
      await shot(page, `bgt-result-${look.name}`);
      await page.getByTestId("agent-presence-avatar").click();
      await page.getByTestId(`muse-task-${id}`).click();
      const dialog = page.locator("dialog[data-testid=task-dialog][open]");
      await dialog.waitFor();
      expect(await dialog.getByTestId("task-scope").innerText()).toContain(zh ? "搜索和阅读公开网页" : "Search and read public web pages");
      await shot(page, `bgt-task-${look.name}`);
      await dialog.getByTestId("task-edit").click();
      const editor = page.getByTestId("schedule-editor");
      await editor.waitFor();
      expect(await editor.getByTestId("schedule-repeat").locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))).toEqual(["interval", "daily", "weekly"]);
      await editor.getByTestId("schedule-time").fill("09:30");
      await shot(page, `bgt-edit-${look.name}`);
      await editor.getByTestId("dialog-confirm").click();
      const changed = await f.until(() => rowOf(f, id), row => (row.recurrence as { hour?: number }).hour === 9);
      expect(changed).toMatchObject({ state: "active", recurrence: { type: "daily", hour: 9, minute: 30 }, authorization: { operations: ["notify", "readWeb"] } });
      await dialog.waitFor({ state: "hidden" });
      // Edit in the native apps comes here: the form opens over the list, once.
      await page.goto(`${f.origin}/#/schedules/${id}`);
      await editor.waitFor();
      expect(await editor.getByTestId("schedule-time").inputValue()).toBe("09:30");
      expect(new URL(page.url()).hash).toBe("#/schedules");
      await editor.getByTestId("schedule-time").fill("10:15");
      await editor.getByTestId("dialog-confirm").click();
      expect((await f.until(() => rowOf(f, id), row => (row.recurrence as { hour?: number }).hour === 10)).recurrence).toMatchObject({ hour: 10, minute: 15 });
      await page.locator(`[data-schedule="${id}"]`).filter({ hasText: "10:15" }).waitFor();
      await page.reload();
      await page.locator(`[data-schedule="${id}"]`).waitFor();
      expect(await editor.count()).toBe(0);
      await page.goto(`${f.origin}/#/schedules/${crypto.randomUUID()}`);
      await page.getByText(zh ? "当前工作区里已经没有这个事项。" : "This task no longer exists in the current workspace.").waitFor();
      await page.context().close();
      await f.api(`/api/schedules/${id}`, "DELETE");
    }
  }, lookup, { browser: true, name: "background-tasks-page" });
}, 120_000);

test("BGT-11 the Agent tab lists and counts only what is running or waiting; the rest is in a closed History, where a paused task can go on", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f), names = { running: "Watch the garden", note: "Morning note" };
    for (const look of looks) {
      const before = [...leftovers(chat), old(names.running, { state: "active", nextFireAt: Date.now() + day, lastRunAt: null, lastOutcome: null })];
      await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: before }), { mode: 0o600 }); });
      const zh = look.options.language === "zh", page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await page.getByTestId("composer-input").waitFor();
      await page.getByTestId("agent-presence-avatar").click();
      const count = page.getByTestId("muse-task-count"), rows = page.locator("#muse-task-list .scheduled-task-row:visible"), history = page.getByTestId("muse-task-history");
      await count.waitFor();
      expect((await count.innerText()).trim()).toBe(zh ? "1 项定时任务" : "1 scheduled task");
      expect(await rows.locator("strong").allInnerTexts()).toEqual([names.running]);
      expect(await history.getAttribute("aria-expanded")).toBe("false");
      expect((await history.innerText()).trim()).toBe(zh ? "历史" : "History");
      await shot(page, `bgt-agent-${look.name}`);
      await history.click();
      const past = page.getByTestId("muse-task-history-list");
      const listed = past.locator(".scheduled-task-row");
      expect((await listed.first().innerText()).replace(/\s+/g, " ")).toContain(zh ? "已暂停" : "Paused");
      expect(await listed.count()).toBe(5);
      await past.getByTestId("muse-task-history-more").click();
      expect(await listed.count()).toBe(10);
      const said = async (name: string) => (await past.locator(".scheduled-task-row", { hasText: name }).innerText()).replace(/\s+/g, " ");
      expect(await said("Done 1")).toMatch(zh ? /已完成/ : /Done/);
      expect(await said("Paused too long 1")).toMatch(zh ? /已到期/ : /Time ran out/);
      expect(await said("Check the parcel")).toMatch(zh ? /失败/ : /Failed/);
      await shot(page, `bgt-history-${look.name}`);

      const dialog = page.locator("dialog[data-testid=task-dialog][open]");
      await past.locator(".scheduled-task-row", { hasText: names.note }).click();
      await dialog.waitFor();
      await shot(page, `bgt-paused-${look.name}`);
      await dialog.getByTestId("task-toggle").click();
      await dialog.getByTestId("task-toggle").filter({ hasText: zh ? "暂停" : "Pause" }).waitFor();
      await dialog.getByTestId("task-close").click();
      await page.waitForFunction(text => document.querySelector('[data-testid="muse-task-count"]')?.textContent?.trim() === text, zh ? "2 项定时任务" : "2 scheduled tasks");
      await page.locator("#muse-task-list .scheduled-task-row:visible", { hasText: names.running }).click();
      await dialog.waitFor();
      await dialog.getByTestId("task-toggle").click();
      await dialog.getByTestId("task-toggle").filter({ hasText: zh ? "恢复" : "Resume" }).waitFor();
      expect((await tasks(f)).find(row => row.name === names.running)).toMatchObject({ state: "paused", phase: "paused" });
      await dialog.getByTestId("task-close").click();
      await page.waitForFunction(text => document.querySelector('[data-testid="muse-task-count"]')?.textContent?.trim() === text, zh ? "1 项定时任务" : "1 scheduled task");
      expect(await rows.locator("strong").allInnerTexts()).toEqual([names.note]);

      await past.locator(".scheduled-task-row", { hasText: "Done 2" }).click();
      await dialog.waitFor();
      expect(await dialog.getByTestId("task-toggle").count()).toBe(0);
      await dialog.getByTestId("task-delete").click();
      await page.getByTestId("dialog-confirm").click();
      await dialog.waitFor({ state: "detached" });
      expect(await f.until(() => tasks(f), value => !value.some(row => row.name === "Done 2"))).toHaveLength(10);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.context().close();
    }
  }, planning, { browser: true, name: "background-tasks-agent" });
}, 180_000);

test("BGT-11b the Activity page shows the same list, with History closed below it", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    await f.restart(async () => {
      await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: [...leftovers(chat), old("Watch the garden", { state: "active", nextFireAt: Date.now() + day, lastRunAt: null, lastOutcome: null })] }), { mode: 0o600 });
    });
    for (const look of looks) {
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: "#/schedules" });
      const rows = page.locator("[data-testid=schedule-row]:visible");
      await rows.first().waitFor();
      expect(await f.until(() => rows.locator(".row-name").allInnerTexts(), names => names.length > 0)).toEqual(["Watch the garden"]);
      const history = page.getByTestId("automation-history");
      expect(await history.getAttribute("aria-expanded")).toBe("false");
      await shot(page, `bgt-activity-${look.name}`);
      await history.click();
      expect(await rows.count()).toBe(11);
      await shot(page, `bgt-activity-history-${look.name}`);
      await page.context().close();
    }
  }, planning, { browser: true, name: "background-tasks-activity" });
}, 120_000);

test.if(process.platform === "darwin")("BGT-12 the Mac's own views show the same: what is live with its card in the chat, the rest in History, and pause, resume, delete and stop reach the Host", async () => {
  const work = await mkdtemp(join(tmpdir(), "task-views-"));
  try {
    const app = await macWorkspaceCaller(work, "workspace-tasks");
    await fixture(async f => {
      const model = await useModel(f), chat = await newChat(f);
      const made = await ask(f, model, chat, [create({ name: "Lisbon weather", prompt: "Look up today's weather in Lisbon and say it in a sentence or two.", frequency: "daily", hour: 8, minute: 0, timeZone: zone, operations: ["notify", "readWeb"] }),
        wait({ name: "Export finished", deadline: at(20 * hour) }), create({ name: "Water the plants", frequency: "weekly", weekday: "sunday", hour: 9, minute: 30, timeZone: zone }),
        { name: "ox_followUp_start", args: { name: "Copilot's test run", where: { other: "The to-dos" }, lookFor: "The test run is ticked", then: "Say how it went.", every: 300 } }]);
      const [daily, waiting, paused, followUp] = made.results.map(result => parsed(result).id as string);
      await f.json(`/api/schedules/${paused}`, "PUT", { enabled: false });
      // Three looks: one that saw where it stands, and two that failed.
      const looks = async (times: number) => { await f.json(`/api/schedules/${followUp}/run`, "POST"); await f.until(async () => (await f.json<any>("/api/schedules")).followUps.find((row: any) => row.id === followUp), row => row.state === "active" && row.looks.reduce((sum: number, look: any) => sum + (look.times ?? 1), 0) >= times); };
      model.plan = request => !lastUser(request).includes("quiet look at") ? undefined : request.messages.at(-1)!.role === "tool" ? say("NOT YET: 2 of 9 suites are done.") : callTool("ox_todo_list", { purpose: "Look" });
      await looks(1);
      model.plan = request => lastUser(request).includes("quiet look at") ? Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }) : undefined;
      await looks(2); await looks(3);
      model.plan = undefined;
      // What this one waits for has happened, and somebody is at the computer.
      await f.restart(async () => {
        const saved = JSON.parse(await readFile(savedPath(f), "utf8")), row = saved.schedules.find((task: { id: string }) => task.id === waiting);
        row.followThrough.happened = Date.now(); row.nextFireAt = Date.now() + hour;
        await writeFile(savedPath(f), JSON.stringify(saved), { mode: 0o600 });
      });
      await writeFile(join(work, "launch.json"), JSON.stringify({ dataDirectory: join(work, "data"), port: Number(new URL(f.origin).port), name: "This Mac", environment: {} }));
      const review = [JSON.stringify("Review new reports"), JSON.stringify("Add a to-do each time a report is ready."), "Each new match:", JSON.stringify("A new weekly report is on screen"), "every 600 seconds", "Ends (UTC):", "2026-12-28T04:00:00Z",
        "Run the selected model and save results in this task:", JSON.stringify("deepseek / deepseek-flash"), "App and window:", JSON.stringify("Numbers (com.apple.iWork.Numbers) · Weekly review"), "Read visible text in this window", "Add local to-dos without reminders",
        "It can only do what is listed. You can pause or delete it at any time.", "Other actions are skipped and recorded. No passwords, payments, sending or deletion."].join("\n");
      const input = { origin: f.origin, cookie: f.mac, chat, daily, wait: waiting, paused, followUp, review, shots };
      const run = Bun.spawn([app, "-OpenOxAutomation", "YES", "-EphemeralWorkspace", "YES", "-StateDirectory", work, "-LocalHostHome", work, "-localHostAutoStart", "NO"],
        { cwd: work, stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 90_000 });
      const result = await new Response(run.stdout).text();
      expect([await run.exited, result.trim()]).toEqual([0, "done"]);
      const rows = await tasks(f);
      expect({ live: named(rows, "live"), paused: named(rows, "paused") }).toEqual({ live: ["Lisbon weather"], paused: ["Water the plants"] });
      expect((await f.json<{ followUps: { watching: boolean }[] }>("/api/schedules")).followUps.map(row => row.watching)).toEqual([false]);
    }, { ...planning, OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1",
      OPENOX_RUN_SIGNALS: "1", OPENOX_STEER_RUN: "1", OPENOX_CHAT_SETTINGS: "1", OPENOX_DEVICE_CONTINUITY: "1" }, { browser: false, name: "background-tasks-mac" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 300_000);

import { expect, setSystemTime, test } from "bun:test";
import { join } from "node:path";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { callTool, newChat, useModel, view } from "./fixtures/held-model";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

const alone = { browser: false, name: "initiative" };
const on = { OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_EVIDENCE_ONLY: "1", OPENOX_PROACTIVE_MESSAGES: "1",
  OPENOX_BROWSER_TRUST: "1", OPENOX_CLEAR_STATUS: "1" };
const origin = "https://museum.example/exhibits", topic = "East Gallery";
const question = `When does the ${topic} open?`;
const settings = (f: Fixture) => f.json("/api/settings");
const setHelp = (f: Fixture, enabled: boolean) => f.json("/api/settings/quiet-discovery", "PUT", { enabled });
const main = async (f: Fixture) => (await f.json("/api/conversations/main", "POST", {})).id as number;
const policy = (f: Fixture) => Approvals.for(join(f.host.paths.profiles, f.host.settings.profile.id, "vm/state"));
const users = (chat: any) => chat.blocks.filter((block: any) => block.kind.type === "userText").map((block: any) => block.kind.text);
const content = (chat: any) => chat.blocks.flatMap((block: any) => block.kind.items ?? []);
const updates = async (f: Fixture, chat: number) => content(await view(f, chat)).filter((item: any) => item.beside?.found || item.followThrough?.kind === "initiative");
const update = (time: string) => ({ beside: { name: topic, found: true }, source: expect.any(String),
  text: `The East Gallery will open at ${time} on Saturday.\n\n[museum.example](${origin})` });
const scripted = async (f: Fixture) => {
  const model = await useModel(f);
  model.plan = request => {
    const tools = (request as any).tools;
    return tools?.length === 1 && tools[0].function.name === "ox_evidence_route"
      ? callTool("ox_evidence_route", { kind: "direct", language: "en" }) : completions("I noted the East Gallery question.");
  };
  return model;
};
async function say(f: Fixture, chat: number, text: string, requestId?: string) {
  const response = await f.json(`/api/conversations/${chat}/messages`, "POST", { text, requestId });
  expect(response.accepted).toBe(true);
  const result = await f.until(() => view(f, chat), item => !item.busy && !policy(f).scopeOpen(chat));
  expect(result).toMatchObject({ busy: false, error: null });
  return result;
}
const bulletin = (time: string, footer = "Blue") => `The East Gallery will open at ${time} on Saturday. The cafe has a ${footer} sign.`;
function reader(f: Fixture) {
  const state = { text: bulletin("10:00"), reads: 0, wait: undefined as Promise<void> | undefined };
  f.host.browser.readPublic = async url => {
    expect(url).toBe(origin);
    state.reads++;
    await state.wait;
    return { text: state.text, sourceTitle: "Museum bulletin", resolvedUrl: origin };
  };
  return state;
}
async function watch(f: Fixture) {
  const { watch } = await f.json("/api/watches", "POST", { url: origin, name: topic, intervalMinutes: 1440, enabled: true }, { "idempotency-key": crypto.randomUUID() });
  const path = `/api/watches/${watch.id}`;
  expect(await f.until(() => f.json(path), row => row.lastOutcome !== "never")).toMatchObject({ lastOutcome: "baseline" });
  return path;
}
async function check(f: Fixture, path: string, source: ReturnType<typeof reader>, text: string) {
  source.text = text;
  const expectedRevision = (await f.json(path)).revision;
  return f.json(`${path}/check`, "POST", { expectedRevision });
}

test("NIE-01 one evidence-only preference survives restart, chat, Settings and a replay without enabling the paused daily note", async () => {
  await fixture(async f => {
    const model = await scripted(f), chat = await main(f);
    expect((await settings(f)).features.personalInitiative).toBe(true);
    expect((await settings(f)).quietDiscovery).toBe(true);
    expect((await f.api("/api/settings/quiet-discovery", "PUT", { enabled: "yes" })).status).toBe(400);
    await setHelp(f, false);
    await f.restart();
    expect((await settings(f)).quietDiscovery).toBe(false);
    const request = crypto.randomUUID();
    const resumed = await say(f, chat, "恢复自动帮助", request);
    expect(content(resumed)).toContainEqual(expect.objectContaining({ text: expect.stringContaining("已恢复") }));
    expect((await settings(f)).quietDiscovery).toBe(true);
    const paused = await say(f, chat, "Please pause automatic help.");
    expect(content(paused)).toContainEqual(expect.objectContaining({ text: expect.stringContaining("paused") }));
    expect((await settings(f)).quietDiscovery).toBe(false);
    expect(users(await say(f, chat, "恢复自动帮助", request))).toEqual(["恢复自动帮助", "Please pause automatic help."]);
    expect(model.requests).toHaveLength(0);
    await f.restart();
    expect((await settings(f)).quietDiscovery).toBe(false);
    await say(f, chat, 'Translate "resume automatic help" into French.');
    expect((await settings(f)).quietDiscovery).toBe(false);
    expect((await setHelp(f, true)).quietDiscovery).toBe(true);
    expect((await f.json("/api/routines")).routines.every((item: any) => !item.enabled)).toBe(true);
    expect((await f.json("/api/schedules")).schedules).toEqual([]);
  }, on, alone);
  await fixture(async f => {
    await scripted(f);
    expect((await settings(f)).features.personalInitiative).toBeUndefined();
    expect((await settings(f)).quietDiscovery).toBeUndefined();
    expect((await f.api("/api/settings/quiet-discovery", "PUT", { enabled: true })).status).toBe(503);
    await say(f, await main(f), "Pause automatic help");
    expect(f.host.settings.quietDiscovery).toBeUndefined();
  }, { ...on, OPENOX_PERSONAL_INITIATIVE: "0" }, alone);
}, 60_000);

test("NIE-02 the same words from a schedule are not a person turn or command; an explicit routine still runs while paused", async () => {
  await fixture(async f => {
    const model = await scripted(f), prompt = "Pause automatic help";
    const note = await f.json("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", language: "en" });
    const path = `/api/schedules/${note.scheduleId}`, chat = note.conversationId;
    const schedule = (await f.json("/api/schedules")).schedules[0];
    await f.json(path, "PATCH", { name: schedule.name, prompt, condition: null, deadline: null, recurrence: schedule.recurrence });
    const run = async (prior = 0) => {
      await f.json("/api/routines/morning-note/run", "POST", {});
      const result = await f.until(async () => (await f.json("/api/routines")).routines[0], value => value.lastRunAt > prior);
      expect(result.lastOutcome).toBe("succeeded");
      return result.lastRunAt;
    };
    const at = await run();
    expect(JSON.stringify(model.requests[0]?.messages)).toContain(prompt);
    const first = await view(f, chat);
    expect(users(first)).toEqual([]);
    expect(first.messages.some((item: any) => item.role === "user")).toBe(false);
    expect(content(first)).toContainEqual(expect.objectContaining({ text: "I noted the East Gallery question." }));
    expect((await settings(f)).quietDiscovery).toBe(true);
    expect(users(await say(f, chat, prompt))).toEqual([prompt]);
    expect((await settings(f)).quietDiscovery).toBe(false);
    await run(at);
    await f.json("/api/routines/morning-note", "PUT", { enabled: false });
    await f.restart();
    expect(users(await view(f, chat))).toEqual([prompt]);
    expect(model.requests).toHaveLength(2);
    await setHelp(f, true);
    expect((await f.json("/api/routines")).routines[0].enabled).toBe(false);
    expect((await f.json("/api/schedules")).schedules[0]).toMatchObject({ state: "paused", prompt });
  }, on, alone);
}, 60_000);

test("NIE-03/04 a changed public fact earns one sourced line, not a daily repeat; only confirmed new interest re-arms its subject", async () => {
  await fixture(async f => {
    const model = await scripted(f), chat = await main(f), side = await newChat(f);
    let source = reader(f);
    const path = await watch(f);
    await say(f, side, question);
    const requests = model.requests.length;
    await check(f, path, source, bulletin("10:00", "Green"));
    expect(await updates(f, chat)).toEqual([]);
    await check(f, path, source, bulletin("11:00", "Green"));
    const first = await updates(f, chat);
    expect(first).toMatchObject([update("11:00")]);
    const feed = await f.until(() => f.json("/api/feed"), page => page.items.some((row: any) => row.body.includes("11:00")));
    expect(feed.items).toMatchObject([{ provenance: "publicWatch", sources: [{ url: origin }] }]);
    expect((await f.json("/api/ideas")).items).toEqual([]);
    expect(users(await view(f, chat))).toEqual([]);
    await check(f, path, source, bulletin("11:00", "Green"));
    await f.restart();
    source = reader(f);
    await check(f, path, source, bulletin("12:00"));
    expect(await updates(f, chat)).toEqual(first);
    expect(model.requests).toHaveLength(requests);
    await f.json(`/api/conversations/${chat}/read`, "POST", {});
    await say(f, side, "Please write a haiku about the lake.");
    await check(f, path, source, bulletin("13:00"));
    expect(await updates(f, chat)).toEqual(first);
    await say(f, side, `What is happening at ${origin}?`, crypto.randomUUID());
    await check(f, path, source, bulletin("11:00"));
    expect(await updates(f, chat)).toEqual(first);
    await check(f, path, source, bulletin("14:00"));
    expect(await updates(f, chat)).toMatchObject([...first, update("14:00")]);
    expect((await f.json("/api/schedules")).schedules).toEqual([]);
    expect((await f.json("/api/goals")).goals).toEqual([]);
  }, on, alone);
}, 60_000);

test("NIE-05 private chats, generated answers, Ask and Block cannot enlist Main or create an access grant", async () => {
  await fixture(async f => {
    await scripted(f);
    const chat = await main(f), source = reader(f), path = await watch(f);
    const temp = (await f.json("/api/conversations", "POST", { temporary: true })).id;
    await say(f, temp, question);
    await say(f, temp, "Pause automatic help");
    expect((await settings(f)).quietDiscovery).toBe(true);
    const privateChat = await newChat(f);
    await say(f, privateChat, `Only in this chat. ${question}`);
    await say(f, privateChat, question);
    await say(f, chat, "How will the weather be?");
    await check(f, path, source, bulletin("11:00"));
    expect(await updates(f, chat)).toEqual([]);
    await say(f, chat, question);
    for (const [i, rule] of ["ox.web.browser:museum.example:background", "ox.web.browser:museum.example:visit", "ox.feed.publish"].entries()) {
      await policy(f).set(rule, i === 2 ? "block" : "ask");
      await check(f, path, source, bulletin(`${i + 12}:00`));
      expect(await updates(f, chat)).toEqual([]);
      expect((await f.json("/api/feed")).items).toEqual([]);
      expect(policy(f).stored().actions[rule]).toBe(i === 2 ? "block" : "ask");
      await policy(f).set(rule, undefined);
    }
    await check(f, path, source, bulletin("15:00"));
    expect(await updates(f, chat)).toMatchObject([update("15:00")]);
    expect(source.reads).toBe(6);
    expect(await f.json("/api/pages")).toMatchObject({ pages: [] });
  }, on, alone);
}, 60_000);

test("NIE-06 a pause fences a pending observation, even after resume; rich answers never start an unattended generation", async () => {
  await fixture(async f => {
    const model = await scripted(f), chat = await main(f), source = reader(f), path = await watch(f);
    await say(f, chat, question);
    const requests = model.requests.length;
    let release!: () => void;
    source.wait = new Promise<void>(resolve => { release = resolve; });
    const running = check(f, path, source, bulletin("11:00"));
    try {
      expect(await f.until(async () => source.reads, reads => reads === 2)).toBe(2);
      await setHelp(f, false);
      await setHelp(f, true);
    } finally { release(); await running; }
    expect(await updates(f, chat)).toEqual([]);
    await setHelp(f, false);
    await check(f, path, source, bulletin("12:00"));
    await Bun.sleep(150);
    expect((await f.json("/api/feed")).items).toEqual([]);
    expect((await f.json("/api/ideas")).generation).toBeNull();
    expect((await f.json("/api/feed")).generation).toBeNull();
    await f.restart();
    await setHelp(f, true);
    await Bun.sleep(150);
    expect(await updates(f, chat)).toEqual([]);
    expect(model.requests).toHaveLength(requests);
  }, { ...on, OPENOX_DISCOVERY_AUTO_MS: "50" }, alone);
}, 60_000);

test("NIE-03/04 compare complete facts on a long page, not its timestamp, a clipped sentence or an expired interest", async () => {
  await fixture(async f => {
    await scripted(f);
    const chat = await main(f), source = reader(f);
    source.text = bulletin("10:00");
    const path = await watch(f);
    await say(f, chat, question);
    await check(f, path, source, `${bulletin("10:00")} East Gallery last updated: 08:00.`);
    expect(await updates(f, chat)).toEqual([]);
    await check(f, path, source, `${bulletin("10:00")} ${"More details. ".repeat(50)} East Gallery ${"further details ".repeat(50)}`);
    expect(await updates(f, chat)).toEqual([]);
    await check(f, path, source, `${bulletin("11:00")} ${"More details. ".repeat(100)}`);
    expect(await updates(f, chat)).toMatchObject([update("11:00")]);
    await say(f, chat, question);
    setSystemTime(new Date(Date.now() + 31 * 86_400_000));
    try {
      await check(f, path, source, bulletin("15:00"));
      await check(f, path, source, bulletin("16:00"));
      expect(await updates(f, chat)).toHaveLength(1);
    } finally { setSystemTime(); }
  }, on, alone);
}, 60_000);

test("NIE-05 a refusal or private instruction is not renewed interest; a hidden source stays quiet", async () => {
  await fixture(async f => {
    const model = await scripted(f);
    const chat = await main(f), source = reader(f), path = await watch(f);
    await say(f, await newChat(f), "What time is train Atlas-42?");
    await say(f, await newChat(f), `Keep this private. Party Orchid-28. ${question}`);
    await check(f, path, source, bulletin("11:00"));
    expect(await updates(f, chat)).toEqual([]);
    await say(f, chat, question);
    const sent = JSON.stringify(model.requests.at(-1));
    expect(sent.includes("Atlas-42")).toBe(true);
    expect(sent.includes("Orchid-28")).toBe(false);
    await check(f, path, source, bulletin("12:00"));
    const first = await updates(f, chat);
    expect(first).toMatchObject([update("12:00")]);
    await say(f, chat, "Stop sending me updates about the East Gallery.");
    await check(f, path, source, bulletin("13:00"));
    expect(await updates(f, chat)).toEqual(first);
    await say(f, chat, question);
    const feed = await f.until(() => f.json("/api/feed"), page => page.items[0]?.body.includes("13:00"));
    const [item] = feed.items;
    await f.json(`/api/feed/items/${item.id}`, "PATCH", { expectedRevision: item.revision, hidden: true });
    await check(f, path, source, bulletin("14:00"));
    expect(await updates(f, chat)).toEqual(first);
  }, { ...on, OPENOX_EVIDENCE_ONLY: "0" }, alone);
}, 60_000);

test("NIE-01/06 a pause hides a linked Idea, not its real Goal or explicit reminder", async () => {
  await fixture(async f => {
    const model = await scripted(f), chat = await main(f);
    const { todo } = await f.json("/api/todos", "POST", { title: "Check the entrance", timeZone: "UTC",
      dueAt: new Date(Date.now() + 86_400_000).toISOString() }, { "idempotency-key": crypto.randomUUID() });
    const { goal } = await f.json("/api/goals", "POST", { title: "Gallery trip", outcome: "Plan a visit", todoIds: [todo.id] },
      { "idempotency-key": crypto.randomUUID() });
    const ideas = async () => (await f.json("/api/ideas")).items;
    const saved = await f.until(ideas, items => items.length === 1);
    expect(saved).toMatchObject([{ originId: goal.id, action: todo.title }]);
    await say(f, chat, "暂停自动帮助");
    expect(await ideas()).toEqual([]);
    expect((await f.json("/api/goals")).goals).toEqual([goal]);
    expect((await f.json("/api/todos")).todos).toMatchObject([{ id: todo.id, reminder: "pending", dueAt: todo.dueAt }]);
    await say(f, chat, "Turn automatic help back on");
    expect(await ideas()).toEqual(saved);
    expect(model.requests).toHaveLength(0);
  }, on, alone);
}, 60_000);

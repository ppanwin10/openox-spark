import { expect, test } from "bun:test";
import { createDecipheriv, randomBytes } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { lastUser, newChat, useModel, view, working } from "./fixtures/held-model";
import { answers, finishedMarker, lines, results, spin, stopped, tool, toolStops, tools, toolsThen } from "./fixtures/limits";
import { conversationUUID } from "../../../../../apps/linux/src/vm/conversations";
import { RunGuard } from "../../../../../packages/agent/src/adapters/linux/run-guard";
import type { PushMessage } from "../../../../../packages/protocol/src/push";

// Decision 0100: a request the person made pauses at its limit and asks "Keep going?", and a request the Host's end cut short offers Continue (RL-01–RL-14, Host).
// Isolated Hosts in one process with a fake provider as the scripted model and the real agent loop; the limits and the clock's tick are shortened by the test knobs.
const alone = { browser: false, name: "limits" };
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_RUN_TICK_MS: "40", OPENOX_RUN_BEAT_MS: "150" };
const refused = () => new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } });
const pausedBody = { en: "Paused: it reached its limit. Open the chat to keep going.", "zh-Hans": "已暂停：已到时长上限。打开聊天即可继续。" };
const interruptedBody = { en: "Interrupted: OpenOx closed while this was working. Open the chat to continue.", "zh-Hans": "已中断：OpenOx 关闭时，这项任务还没做完。打开聊天即可继续。" };

const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
const notices = async (f: Fixture, chat: number) => ((await f.json<any>("/api/notifications")).notifications as any[]).filter(notice => notice.tag === `conversation-${chat}`);
const runsFile = (f: Fixture) => join(f.host.paths.data, "active-runs.json");
const records = async (f: Fixture) => { try { return JSON.parse(await readFile(runsFile(f), "utf8")) as { format: number; profile: string; runs: { chat: number; request: string; began: number; seen: number }[] }; } catch { return { format: 1, profile: "", runs: [] }; } };
const say = async (f: Fixture, chat: number, text: string) => { await f.json(messages(chat), "POST", { text }); };

test("RL-01 with the gate off, or on without clear status, no request is limited, nothing is kept and the routes are not there; with it on the feature is offered", async () => {
  const knobs = { OPENOX_RUN_LIMIT_STEPS: "1", OPENOX_RUN_LIMIT_MS: "50" };
  for (const env of [{ OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "0" }, { OPENOX_CLEAR_STATUS: "0", OPENOX_RUN_LIMITS: "1" }]) {
    await fixture(async f => {
      const model = await useModel(f);
      expect("runLimits" in ((await f.json<any>("/api/settings")).features ?? {})).toBe(false);
      expect((await f.api("/api/run-limit")).status).toBe(404);
      expect((await f.api("/api/run-limit", "PUT", { minutes: 120 })).status).toBe(404);
      toolsThen(model, 3, () => spin(120));
      const chat = await newChat(f);
      await say(f, chat, "Do three things");
      const done = await idle(f, chat, value => answers(value).length === 1);
      expect(lines(done)).toEqual([]);
      expect(results(model.requests.at(-1)!)).toBe(3);
      await expect(stat(runsFile(f))).rejects.toThrow();
    }, { ...on, ...knobs, ...env }, alone);
  }
  await fixture(async f => {
    expect((await f.json<any>("/api/settings")).features.runLimits).toBe(true);
    expect(await f.json<any>("/api/run-limit")).toEqual({ minutes: 60 });
  }, on, alone);
}, 120_000);

test("RL-02 at the step limit a request pauses: the steps it was allowed ran, the next did not, the chat is free and has one line, and no Stopped mark", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 5);
    const chat = await newChat(f);
    const before = Date.now();
    await say(f, chat, "Do five things");
    const paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)).toHaveLength(1);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "steps", steps: 2, limitSteps: 2 });
    expect(lines(paused)[0].at).toBeGreaterThanOrEqual(before);
    expect(lines(paused)[0].workedMs).toBeGreaterThan(0);
    expect(stopped(paused)).toEqual([]);
    expect(answers(paused)).toEqual([]);
    expect(paused.error ?? null).toBeNull();
    // Nothing goes on by itself.
    await Bun.sleep(400);
    expect(lines(await view(f, chat))).toHaveLength(1);
    // What ran is what the history of the next request carries: two results, no more.
    toolsThen(model, 0);
    await say(f, chat, "Is that all?");
    await idle(f, chat, value => answers(value).length === 1);
    expect(results(model.requests.at(-1)!)).toBe(2);
  }, { ...on, OPENOX_RUN_LIMIT_STEPS: "2", OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-03 at the time limit a step that is running is allowed to finish; only then is the request paused, with no further model request", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 1, () => spin(1800));
    const chat = await newChat(f);
    await say(f, chat, "Run the long step");
    await f.until(async () => ({ view: await view(f, chat), n: model.requests.length }), value => value.view.busy && value.n === 1);
    // Well past the limit (600 ms) and still inside the step: the chat is working and has said nothing.
    await Bun.sleep(1100);
    const during = await view(f, chat);
    expect(during.busy).toBe(true);
    expect(lines(during)).toEqual([]);
    const paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)).toHaveLength(1);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "time", steps: 1, limitMs: 600 });
    expect(lines(paused)[0].workedMs).toBeGreaterThanOrEqual(1700);
    expect(stopped(paused)).toEqual([]);
    expect(answers(paused)).toEqual([]);
    // The step was not cut off: its result is in the history of the next request.
    toolsThen(model, 0);
    await say(f, chat, "What happened?");
    await idle(f, chat, value => answers(value).length === 1);
    const history = model.requests.at(-1)!.messages.filter(message => message.role === "tool");
    expect(history).toHaveLength(1);
    expect(JSON.stringify(history[0]!.content)).toContain(finishedMarker);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
}, 120_000);

const sender = () => {
  const requests: any[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) { requests.push(await request.json()); return new Response(null, { status: 200 }); } });
  return { requests, url: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
};
/** What the phone's notification extension does: open the sealed text with the key only the phone has. */
const open = (key: Buffer, sealed: string) => {
  const raw = Buffer.from(sealed, "base64"), decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString("utf8")) as PushMessage;
};

test("RL-04 a pause tells the person once, like a card that needs them: the chat's title and a fixed sentence in both languages in the Inbox, and `needsAttention` to a registered phone", async () => {
  const to = sender(), key = randomBytes(32);
  try {
    await fixture(async f => {
      const model = await useModel(f);
      expect((await f.api("/api/push/native", "POST", { token: "ab".repeat(32), environment: "development", key: key.toString("base64"), kinds: ["completed", "needsAttention", "failed"] })).status).toBe(200);
      toolsThen(model, 5);
      const chat = await newChat(f);
      await say(f, chat, "Do five things");
      await idle(f, chat, value => lines(value).length > 0);
      const [notice, ...rest] = await f.until(() => notices(f, chat), list => list.length > 0);
      expect(rest).toEqual([]);
      expect(notice.title).toEqual({ en: "Do five things", "zh-Hans": "Do five things" });
      expect(notice.body).toEqual(pausedBody);
      expect(notice.targetUrl).toBe(`/#/c/${chat}`);
      await f.until(async () => to.requests.length, count => count > 0);
      const message = open(key, to.requests[0].sealed);
      expect(message).toMatchObject({ kind: "needsAttention", conversation: `conversation-${chat}`, body: pausedBody.en });
      // Once, however long the Host goes on, and not as a finished answer.
      await Bun.sleep(500);
      expect(await notices(f, chat)).toHaveLength(1);
      expect(to.requests).toHaveLength(1);
    }, { ...on, OPENOX_RUN_LIMIT_STEPS: "2", OPENOX_NATIVE_PUSH: "1", OPENOX_PUSH_RELAY_URL: to.url }, alone);
  } finally { to.stop(); }
}, 120_000);

test("RL-05 Keep going is the person's next message: it starts a request with a new allowance, a second pause is its own line, and a request under its limits ends with none", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 5);
    const chat = await newChat(f);
    await say(f, chat, "Do five things");
    const first = await idle(f, chat, value => lines(value).length === 1);
    await say(f, chat, "Keep going from where you stopped. Check what the last step did before you repeat it.");
    const second = await idle(f, chat, value => lines(value).length === 2);
    expect(lines(second).map(line => [line.kind, line.cause, line.steps])).toEqual([["limit", "steps", 2], ["limit", "steps", 2]]);
    expect(lines(second)[1].at).toBeGreaterThan(lines(first)[0].at);
    expect(stopped(second)).toEqual([]);
    toolsThen(model, 1);
    await say(f, chat, "Keep going again");
    const done = await idle(f, chat, value => answers(value).length === 1);
    expect(lines(done)).toHaveLength(2);
    // Two steps ran in each paused stretch and one in the last: five in all, never an extra one at a boundary.
    expect(results(model.requests.at(-1)!)).toBe(5);
  }, { ...on, OPENOX_RUN_LIMIT_STEPS: "2", OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-06 a schedule's run, a routine's note and a request that is not the person's are never paused, and have no record", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 4);
    const turned = await f.json<any>("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", city: "Portland", language: "en" });
    await f.json("/api/routines/morning-note/run", "POST", {});
    const note = await f.until(async () => ({ routine: (await f.json<any>("/api/routines")).routines[0], shown: await view(f, turned.conversationId) }), value => !!value.routine.lastOutcome && !value.shown.busy && answers(value.shown).length > 0);
    expect(lines(note.shown)).toEqual([]);
    expect(results(model.requests.at(-1)!)).toBe(4);
    expect((await records(f)).runs).toEqual([]);
  }, { ...on, OPENOX_PROACTIVE_MESSAGES: "1", OPENOX_RUN_LIMIT_STEPS: "1", OPENOX_ROUTINE_RETRY_MS: "150" }, alone);
}, 120_000);

test("RL-07 a stop by the person is a stop as before: the Stopped mark, no limit line, no notice, no record", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await records(f)).runs.map(run => run.chat)).toEqual([chat]);
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    const done = await idle(f, chat, value => stopped(value).length === 1);
    expect(stopped(done)).toHaveLength(1);
    expect(lines(done)).toEqual([]);
    expect(await f.until(async () => (await records(f)).runs, runs => runs.length === 0)).toEqual([]);
    await Bun.sleep(300);
    expect((await notices(f, chat)).filter(notice => JSON.stringify(notice.body) === JSON.stringify(pausedBody))).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-08 a message waiting when the request pauses is held, not sent; the person takes it back", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 1, () => spin(1500));
    const chat = await newChat(f);
    await say(f, chat, "Run the long step");
    await f.until(() => view(f, chat), value => value.busy);
    const id = crypto.randomUUID();
    expect((await f.api(messages(chat), "POST", { text: "And then this", queue: id })).status).toBe(202);
    const paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)).toHaveLength(1);
    expect(paused.queued).toMatchObject([{ id, text: "And then this", held: true }]);
    const sent = model.requests.length;
    await Bun.sleep(500);
    expect(model.requests).toHaveLength(sent);
    const taken = await f.json<any>(`/api/conversations/${chat}/queued/take`, "POST");
    expect(taken.items.map((item: any) => item.text)).toEqual(["And then this"]);
  }, { ...on, OPENOX_SEND_WHILE_WORKING: "1", OPENOX_QUEUE_SWEEP_MS: "100", OPENOX_RUN_LIMIT_MS: "500", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
}, 120_000);

test("RL-09 time the computer slept is not work: a clock that jumps hours ahead or is put back adds at most a few ticks, a card that waits adds nothing, and the work around them still counts", () => {
  let now = 1_000_000;
  const guard = new RunGuard({ steps: 1000, workMs: 2000, tickMs: 40 }, () => now);
  for (let tick = 0; tick < 10; tick++) { now += 40; guard.tick(false); }
  expect(guard.workedMs).toBe(400);
  // The Mac slept for three hours: the next tick adds three ticks at most, so no limit is reached.
  now += 3 * 60 * 60_000; guard.tick(false);
  expect(guard.workedMs).toBe(520);
  expect(guard.reached()).toBeUndefined();
  // The clock is put back: nothing is added, and work goes on counting from the new time.
  now -= 3 * 60 * 60_000; guard.tick(false);
  expect(guard.workedMs).toBe(520);
  now += 40; guard.tick(false);
  expect(guard.workedMs).toBe(560);
  // A card waits for the person for a long time: nothing is added, and the tick after it adds only what it adds.
  for (let tick = 0; tick < 500; tick++) { now += 40; guard.tick(true); }
  expect(guard.workedMs).toBe(560);
  now += 40; guard.tick(false);
  expect(guard.workedMs).toBe(600);
  // The limit is reached by work alone, and the cause is the first one reached.
  for (let tick = 0; tick < 35; tick++) { now += 40; guard.tick(false); }
  expect(guard.workedMs).toBe(2000);
  expect(guard.reached()).toBe("time");
  const steps = new RunGuard({ steps: 3, workMs: 1_000_000, tickMs: 40 }, () => now);
  for (const count of [1, 2]) { steps.step(); expect([count, steps.reached()]).toEqual([count, undefined]); }
  steps.step();
  expect(steps.reached()).toBe("steps");
});

test("RL-10 time spent waiting for the person's answer to a card is not work: the request waits longer than its limit, is answered, and carries on", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const other = await newChat(f);
    await say(f, other, "an old chat");
    await idle(f, other, () => model.requests.length === 1);
    const target = conversationUUID(f.host.settings.profile.id, other);
    model.plan = request => lastUser(request) === "delete that old chat" && !request.messages.some(message => message.role === "tool")
      ? tool(`return await ox.conversation.delete({ purpose: "Delete the old chat", id: ${JSON.stringify(target)} });`, "Delete the old chat") : undefined;
    const chat = await newChat(f);
    await say(f, chat, "delete that old chat");
    const asked = await f.until(() => view(f, chat), value => !!value.pendingPrompt);
    // The card waits for two limits' worth of time; the request is not paused while it does, nor when it is answered.
    await Bun.sleep(1700);
    expect((await view(f, chat)).busy).toBe(true);
    expect(lines(await view(f, chat))).toEqual([]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: asked.pendingPrompt.id, answer: "Deny" });
    const done = await idle(f, chat, value => answers(value).length === 1);
    expect(answers(done)).toHaveLength(1);
    expect(lines(done)).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "800", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
}, 120_000);

test("RL-11 a request that is working is kept in a small file, seen again each beat, and removed when it finishes, fails or is stopped", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const [first] = (await records(f)).runs;
    expect(first).toMatchObject({ chat });
    expect(typeof first!.request).toBe("string");
    expect(((await stat(runsFile(f))).mode & 0o777).toString(8)).toBe("600");
    // It is seen working again at each beat.
    const later = await f.until(async () => (await records(f)).runs[0], run => !!run && run.seen > first!.seen);
    expect(later!.seen).toBeGreaterThan(first!.seen);
    expect(later!.began).toBe(first!.began);
    model.release();
    await idle(f, chat);
    expect(await f.until(async () => (await records(f)).runs, runs => runs.length === 0)).toEqual([]);
    // A failed request leaves none either.
    model.plan = refused;
    const broken = await newChat(f);
    await say(f, broken, "this will fail");
    await idle(f, broken, value => !!value.error);
    expect(await f.until(async () => (await records(f)).runs, runs => runs.length === 0)).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-12 a record left behind (a crash) writes one Interrupted line when the Host starts, with the time it was last seen working, and the person is told once; a graceful close during a request is the same", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 0);
    const chat = await newChat(f);
    await say(f, chat, "Something I started");
    await idle(f, chat, value => answers(value).length === 1);
    const seen = Date.now() - 90_000;
    await writeFile(runsFile(f), JSON.stringify({ format: 1, profile: f.host.settings.profile.id, runs: [{ chat, request: crypto.randomUUID(), began: seen - 60_000, seen }] }));
    await f.restart();
    const shown = await f.until(() => view(f, chat), value => lines(value).length > 0);
    expect(lines(shown)).toMatchObject([{ kind: "cutShort", at: seen }]);
    const told = await f.until(() => notices(f, chat), list => list.some(entry => JSON.stringify(entry.body) === JSON.stringify(interruptedBody)));
    expect(told.filter(entry => JSON.stringify(entry.body) === JSON.stringify(interruptedBody))).toHaveLength(1);
    expect((await records(f)).runs).toEqual([]);
    // A second start adds nothing.
    await f.restart();
    await Bun.sleep(300);
    expect(lines(await view(f, chat))).toHaveLength(1);
    expect((await notices(f, chat)).filter(entry => JSON.stringify(entry.body) === JSON.stringify(interruptedBody))).toHaveLength(1);
    // The Host closing while a request works is the interruption.
    const second = await working(f, model, "a long one");
    await f.restart();
    const closed = await f.until(() => view(f, second), value => lines(value).some(line => line.kind === "cutShort"));
    expect(lines(closed).filter(line => line.kind === "cutShort")).toHaveLength(1);
    expect((await records(f)).runs).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 180_000);

test("RL-13 the person's choice of hour: read and saved, refused when it is not one of the five, kept across a restart, and it decides the limit (30 minutes is 150 steps)", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    expect(await f.json<any>("/api/run-limit")).toEqual({ minutes: 60 });
    for (const bad of [{ minutes: 45 }, { minutes: "60" }, { minutes: 0 }, { minutes: -30 }, {}, { minutes: 480.5 }]) expect([JSON.stringify(bad), (await f.api("/api/run-limit", "PUT", bad)).status]).toEqual([JSON.stringify(bad), 400]);
    expect(await f.json<any>("/api/run-limit", "PUT", { minutes: 30 })).toEqual({ minutes: 30 });
    await f.restart();
    expect(await f.json<any>("/api/run-limit")).toEqual({ minutes: 30 });
    // Thirty minutes allow 150 steps (five a minute): the 151st is never started.
    toolsThen(model, 200);
    const chat = await newChat(f);
    await say(f, chat, "Keep taking steps");
    // So many steps take longer than one wait on a busy computer.
    let paused = await idle(f, chat, value => lines(value).length > 0);
    for (let more = 0; !lines(paused).length && more < 5; more++) paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "steps", steps: 150, limitSteps: 150, limitMs: 30 * 60_000 });
    expect((await f.json<any>("/api/run-limit", "PUT", { minutes: 480 })).minutes).toBe(480);
    expect((await f.json<any>("/api/settings")).features.runLimits).toBe(true);
  }, on, alone);
}, 240_000);

test("RL-14 a record of a chat that is gone writes nothing; Data controls › Reset removes the file; a file that cannot be read is replaced with a warning and the Host starts", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 0);
    const gone = await newChat(f);
    await say(f, gone, "to be deleted");
    await idle(f, gone, value => answers(value).length === 1);
    expect((await f.api(`/api/conversations/${gone}`, "DELETE")).status).toBe(200);
    const profile = f.host.settings.profile.id, at = Date.now() - 5000;
    await writeFile(runsFile(f), JSON.stringify({ format: 1, profile, runs: [{ chat: gone, request: crypto.randomUUID(), began: at - 1000, seen: at }, { chat: 987654, request: crypto.randomUUID(), began: at - 1000, seen: at }, { chat: "x", request: 1 }] }));
    await f.restart();
    await Bun.sleep(300);
    expect((await records(f)).runs).toEqual([]);
    expect(f.host.logs.snapshot().filter(row => row.level === "error" || /not told/.test(row.message))).toEqual([]);
    expect(lines(await view(f, gone).catch(() => ({ blocks: [] })))).toEqual([]);
    // A record from weeks ago means nothing now: it is dropped without a word.
    const old = await newChat(f);
    await say(f, old, "an old one");
    await idle(f, old, value => answers(value).length === 1);
    const weeks = 15 * 86_400_000;
    await writeFile(runsFile(f), JSON.stringify({ format: 1, profile, runs: [{ chat: old, request: crypto.randomUUID(), began: at - weeks - 1000, seen: at - weeks }] }));
    await f.restart();
    await Bun.sleep(300);
    expect(lines(await view(f, old))).toEqual([]);
    expect((await records(f)).runs).toEqual([]);
    // Another Profile's file means nothing here.
    const kept = await newChat(f);
    await say(f, kept, "one that stays");
    await idle(f, kept, value => answers(value).length === 1);
    await writeFile(runsFile(f), JSON.stringify({ format: 1, profile: "someone-else", runs: [{ chat: kept, request: crypto.randomUUID(), began: at - 1000, seen: at }] }));
    await f.restart();
    await Bun.sleep(300);
    expect(lines(await view(f, kept))).toEqual([]);
    // A file that cannot be read is replaced, with a warning; the Host starts.
    await writeFile(runsFile(f), "{ not json");
    await f.restart();
    expect((await f.json<any>("/api/settings")).features.runLimits).toBe(true);
    expect(f.host.logs.snapshot().some(row => row.level === "warning" && /active runs/i.test(row.message))).toBe(true);
    expect(JSON.parse(await readFile(runsFile(f), "utf8")).runs).toEqual([]);
    // Reset removes what it holds.
    await writeFile(runsFile(f), JSON.stringify({ format: 1, profile, runs: [{ chat: kept, request: crypto.randomUUID(), began: at, seen: at }] }));
    const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
      { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect(confirmed.status).toBe(200);
    expect((await records(f)).runs).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 180_000);

test("RL-15 a limit that passes while the model is writing waits for the reply: one that ends the request ends it, one that asks for a step runs it and pauses after it; nothing is cut and nothing says Stopped", async () => {
  // The time limit passes while the reply is still on its way; the reply is an answer.
  await fixture(async f => {
    const model = await useModel(f);
    model.hold();
    const chat = await newChat(f);
    await say(f, chat, "Think it over");
    await f.until(async () => model.requests.length, count => count === 1);
    await Bun.sleep(1000);
    expect((await view(f, chat)).busy).toBe(true);
    expect(lines(await view(f, chat))).toEqual([]);
    model.release();
    const done = await idle(f, chat, value => answers(value).length === 1);
    expect(answers(done)).toEqual(["Answer 1"]);
    expect(lines(done)).toEqual([]);
    expect(stopped(done)).toEqual([]);
    expect(toolStops(done)).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
  // The same, and the reply asks for a step: the step runs, then the request pauses.
  await fixture(async f => {
    const model = await useModel(f);
    model.hold();
    toolsThen(model, 1);
    const chat = await newChat(f);
    await say(f, chat, "Think it over, then look");
    await f.until(async () => model.requests.length, count => count === 1);
    await Bun.sleep(1000);
    model.release();
    const paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "time", steps: 1 });
    expect(answers(paused)).toEqual([]);
    expect(stopped(paused)).toEqual([]);
    expect(toolStops(paused)).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
}, 120_000);

test("RL-16 a person's Stop on a request that is already past its limit is a Stop: the Stopped mark, no pause line, no notice, nothing sent to a phone", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 1, () => spin(2500));
    const chat = await newChat(f);
    await say(f, chat, "Run the long step");
    await f.until(() => view(f, chat), value => value.busy);
    // Past the limit (500 ms) and inside the step, the person stops it.
    await Bun.sleep(1000);
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    const done = await idle(f, chat, value => stopped(value).length + toolStops(value).length > 0);
    // The step that was running shows as stopped (a stop of a tool is "Operation stopped.", of a reply "Stopped.").
    expect(stopped(done).length + toolStops(done).length).toBeGreaterThan(0);
    await Bun.sleep(600);
    expect(lines(await view(f, chat))).toEqual([]);
    expect((await notices(f, chat)).filter(notice => JSON.stringify(notice.body) === JSON.stringify(pausedBody))).toEqual([]);
    expect(await f.until(async () => (await records(f)).runs, runs => runs.length === 0)).toEqual([]);
  }, { ...on, OPENOX_RUN_LIMIT_MS: "500", OPENOX_RUN_LIMIT_STEPS: "1000" }, alone);
}, 120_000);

test("RL-17 a reply that asks for several steps at once has them all run before the request pauses: no call is left unstarted and printed as stopped", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = request => results(request) === 0 ? tools(["return 1;", "return 2;", "return 3;"]) : undefined;
    const chat = await newChat(f);
    await say(f, chat, "Do three things at once");
    const paused = await idle(f, chat, value => lines(value).length > 0);
    // One step was the limit, and the three the reply asked for are one turn: all three ran.
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "steps", steps: 3, limitSteps: 1 });
    expect(toolStops(paused)).toEqual([]);
    expect(stopped(paused)).toEqual([]);
    model.plan = undefined;
    await say(f, chat, "Is that all?");
    await idle(f, chat, value => answers(value).length === 1);
    expect(results(model.requests.at(-1)!)).toBe(3);
  }, { ...on, OPENOX_RUN_LIMIT_STEPS: "1", OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-18 a pause that lands while the next reply has not shown a word leaves nothing cut: no Stopped, no empty answer, and the request that was waiting is ended", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    // The first reply asks for a step; the next one is slow to start.
    model.plan = request => { if (results(request) === 0) { model.hold(); return tool(); } return undefined; };
    const chat = await newChat(f);
    await say(f, chat, "Do one thing");
    const paused = await idle(f, chat, value => lines(value).length > 0);
    expect(lines(paused)[0]).toMatchObject({ kind: "limit", cause: "steps", steps: 1 });
    expect(stopped(paused)).toEqual([]);
    expect(toolStops(paused)).toEqual([]);
    expect(answers(paused)).toEqual([]);
    // Nothing is left waiting at the model.
    await f.until(async () => model.active, active => active === 0);
    expect(model.active).toBe(0);
    model.release();
    // The next message continues from the step's result.
    model.plan = undefined;
    await say(f, chat, "Keep going");
    await idle(f, chat, value => answers(value).length === 1);
    expect(results(model.requests.at(-1)!)).toBe(1);
  }, { ...on, OPENOX_RUN_LIMIT_STEPS: "1", OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

test("RL-19 a request that finishes while the Host is closing is finished, not cut short: its record goes", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const [record] = (await records(f)).runs;
    expect(record).toMatchObject({ chat });
    const host = f.host as any;
    // The Host has begun to close (it keeps the records of what it stops), and this request ends first, completed.
    host.runsClosed = true;
    host.finished(chat, { outcome: "completed", text: "Done" }, record!.request, "x");
    await f.host.runs.flush();
    expect((await records(f)).runs).toEqual([]);
    // One that the close stops keeps its record.
    const second = await newChat(f);
    host.runsClosed = false;
    model.hold();
    await say(f, second, "another");
    await f.until(async () => (await records(f)).runs.some(run => run.chat === second), found => found);
    const [other] = (await records(f)).runs.filter(run => run.chat === second);
    host.runsClosed = true;
    host.finished(second, { outcome: "cancelled", stopped: true }, other!.request, "x");
    await f.host.runs.flush();
    expect((await records(f)).runs.map(run => run.chat)).toContain(second);
    host.runsClosed = false;
    model.release();
  }, { ...on, OPENOX_RUN_LIMIT_MS: "600000" }, alone);
}, 120_000);

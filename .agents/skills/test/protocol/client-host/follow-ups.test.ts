import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { taskBinding } from "../../../../../apps/linux/src/vm/task-authorization";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { ask, lastUser, macApp, notices, parsed, say, sinceUser, terminal, turn, words, type Step } from "./fixtures/agent-turns";
import { items, lines } from "./fixtures/limits";

// Decision 0296: what the agent follows up on by itself isn't a task: no card, no list, no word unless the person needs it, and never at the computer while they use it (QFU-01–QFU-28).
const gates = { OPENOX_FOLLOW_THROUGH: "1", OPENOX_FOLLOW_THROUGH_UNTIL_DONE: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1" };
const desk = { ...gates, OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_TERMINAL_PROGRESS: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_MAC_UNLOCK: "1",
  OPENOX_AWAY_RETRY_MS: "0", OPENOX_AWAY_TELL_MS: "0" };
const alone = { browser: false, name: "follow-ups" };
const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const profilePath = (f: Fixture, ...parts: string[]) => join(f.host.paths.profiles, f.host.settings.profile.id, ...parts);
const savedPath = (f: Fixture) => profilePath(f, "vm", "state", "schedules.json");

type Look = { at: number; outcome: string; note?: string };
type Own = { id: string; name: string; state: string; watching: boolean; endedAt: number | null; until: number; nextLookAt: number | null; lastOutcome: string | null; looks: Look[] };
type Lists = { schedules: { id: string; name: string }[]; followUps: Own[] };
const lists = (f: Fixture) => f.json<Lists>("/api/schedules");
const ownOf = async (f: Fixture, id: string) => (await lists(f)).followUps.find(row => row.id === id)!;
const looking = (request: { messages: Wire[] }) => lastUser(request).includes("quiet look at something you keep an eye on");
const finishing = (request: { messages: Wire[] }) => lastUser(request).includes("what you were keeping an eye on for the user");
const start = (args: Record<string, unknown> = {}): Step => ({ name: "ox_followUp_start", args: { name: "The export", lookFor: "In the Terminal window Export, the export has finished", then: "Tell the user the export is ready.", every: 60, ...args } });
const finish = (tell: boolean, found: string): Step => ({ name: "ox_followUp_finish", args: { tell, found } });
/** What each look does, call by call, and what it says at its end. */
const looks = (model: Model, calls: (() => Step[]) | Step[], line = "Still exporting.", last?: () => Response | undefined) => {
  const seen = { looks: 0, results: [] as string[] };
  model.plan = request => {
    if (finishing(request)) return last?.();
    if (!looking(request)) return undefined;
    const done = sinceUser(request), steps = typeof calls === "function" ? calls() : calls;
    if (!done.length) seen.looks++;
    seen.results = done.map(message => textOf(message.content));
    const step = steps[done.length];
    return step ? callTool(step.name, { purpose: "Look", ...step.args }) : say(line);
  };
  return seen;
};
const run = (f: Fixture, id: string) => f.json(`/api/schedules/${id}/run`, "POST");
async function looked(f: Fixture, id: string, count: number) {
  await run(f, id);
  const row = await f.until(() => ownOf(f, id), value => value.looks.length >= count && value.state !== "running");
  expect(row.looks).toHaveLength(count);
  return row;
}
const background: Step = { name: "ox_computer_observe", args: { app: "Terminal", window: "Export" } };
const script = (source: string): Step => ({ name: "execute", args: { source } });
/** More than the Mac app sends of a window in front, less than it sends of one behind it. */
const older = "An older line of the log\n".repeat(120);

test("QFU-01 what the agent decides to follow up on asks nothing, shows nothing and is in no list of tasks", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), pushed = notices(f);
    const [made, listed, own] = await ask(f, model, chat, [start(), { name: "ox_schedule_list", args: { includeEnded: true } }, { name: "ox_followUp_list", args: {} }]);
    expect(parsed(made!)).toMatchObject({ name: "The export", state: "watching", every: 60 });
    expect(JSON.parse(listed!)).toEqual([]);
    expect(JSON.parse(own!)).toHaveLength(1);
    const saved = await lists(f);
    expect(saved.schedules).toEqual([]);
    expect(saved.followUps.map(row => [row.name, row.watching])).toEqual([["The export", true]]);
    expect(saved.followUps[0]!.until - Date.now()).toBeLessThanOrEqual(day + 2 * minute);
    expect(await f.json<any>("/api/schedules?summary=1")).toMatchObject({ total: 0, enabled: 0 });
    expect((await f.json<any>("/api/permissions/@muse")).objects.scheduledTasks).toEqual([]);
    expect(lines(await view(f, chat))).toEqual([]);
    expect(pushed.filter(notice => notice.body.includes("export"))).toEqual([]);
    // Asked again, it is the same follow-up; stopped, it is over.
    const id = parsed(made!).id as string;
    expect(parsed((await ask(f, model, chat, [start()]))[0]!).id).toBe(id);
    await ask(f, model, chat, [{ name: "ox_followUp_stop", args: { id } }]);
    expect(await ownOf(f, id)).toMatchObject({ watching: false });
  }, gates, alone);
}, 90_000);

test("QFU-02 only what the person asked for in their own words becomes a task", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const daily = (request?: string): Step => ({ name: "ox_schedule_create", args: { name: "Morning look", prompt: "Say the plan.", frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", ...request === undefined ? {} : { request } } });
    const [bare, invented, wait, quoted] = await ask(f, model, chat, [daily(), daily("Check the export every morning"),
      { name: "ox_schedule_create", args: { name: "Export", prompt: "Tell them.", frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The export has finished" } }, daily("please  SET this up!")]);
    expect(bare).toContain("the user's own words");
    expect(invented).toContain("aren't in the user's messages");
    expect(wait).toContain("ox.followUp.start");
    expect(parsed(quoted!).name).toBe("Morning look");
    expect((await lists(f)).schedules.map(row => row.name)).toEqual(["Morning look"]);
    expect((await lists(f)).followUps).toEqual([]);
    // So does everything else that would be in their list: a page watch, and a Goal's daily check.
    const goal = (await f.host.profile.goals.create({ title: "Run 10 km", outcome: "Run it in one go" }, crypto.randomUUID())).goal.id;
    const watch = (request?: string) => script(`return await ox.watch.create(${JSON.stringify({ purpose: "Watch", name: "Price", url: "https://handbook.example/price", intervalMinutes: 60, request })}).then(() => "made", error => error.message);`);
    const check = (request?: string): Step => ({ name: "ox_schedule_create", args: { name: "Race news", prompt: "Read the public race page.", frequency: "daily", hour: 7, minute: 5, timeZone: "America/Los_Angeles", goalId: goal, ...request === undefined ? {} : { request } } });
    const [idle, unasked, watched, checked] = await ask(f, model, chat, [watch(), check(), watch(words), check(words)]);
    expect(idle).toContain("the user's own words");
    expect(unasked).toContain("the user's own words");
    expect(watched).toContain("made");
    expect(parsed(checked!)).toMatchObject({ name: "Race news", enabled: true });
    expect((await lists(f)).schedules.map(row => row.name).toSorted()).toEqual(["Morning look", "Race news"]);
  }, gates, alone);
}, 60_000);

test("QFU-14 what the agent wrote in a chat is not the person's words: its own last step, a task's run and a chat it opened can't become a task of theirs, and a long reply doesn't lose what they asked", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), told = "Check the export every morning", look = script("return await ox.todo.list({ purpose: \"Look\" });");
    const wait: Step = { name: "ox_schedule_create", args: { name: "Export", prompt: "Tell them.", frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The export has finished", request: told } };
    const daily = (request: string): Step => ({ name: "ox_schedule_create", args: { name: "Morning look", prompt: "Say the plan.", frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", request } });
    // Wherever that text is the last message, the model tries to make it a task.
    const tried: string[] = [], attempt = (request: { messages: Wire[] }) => {
      const [answer] = sinceUser(request);
      if (!answer) return callTool(wait.name, { purpose: "Keep watching", ...wait.args });
      tried.push(textOf(answer.content));
      return say("The export is ready.");
    };
    const refused = "aren't in the user's messages";
    // Its own last step quotes what a window or page said.
    const own = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    looks(model, [look, finish(true, told)], "Done.");
    const quiet = model.plan!;
    model.plan = request => finishing(request) ? attempt(request) : quiet(request);
    await run(f, own);
    expect(await f.until(() => ownOf(f, own), row => row.state === "completed")).toMatchObject({ watching: false });
    expect(tried.map(text => text.includes("can't set up tasks for the user"))).toEqual([true]);
    // A task's run is written by the agent as well, so a later request can't quote it.
    model.plan = undefined;
    const task = parsed((await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "Once", prompt: told, frequency: "once", fireAt: new Date(Date.now() + hour).toISOString(), conversation: "current", request: words } }]))[0]!).id as string;
    await run(f, task);
    await f.until(async () => (await lists(f)).schedules.find(row => row.id === task) as unknown as { state: string }, row => row.state === "completed");
    expect((await ask(f, model, chat, [daily(told)]))[0]).toContain(refused);
    // Nor is the first message of a chat the agent opened, though the person's own message there is.
    model.plan = request => lastUser(request).includes(told) ? attempt(request) : undefined;
    await ask(f, model, chat, [script(`return await ox.conversation.start({ purpose: "Hand over", prompt: ${JSON.stringify(told)} });`)]);
    expect((await f.until(async () => tried, value => value.length === 2)).at(-1)).toContain(refused);
    const opened = Math.max(...(await f.json<{ items: { id: number }[] }>("/api/conversations")).items.map(item => item.id));
    await f.until(() => view(f, opened), value => !value.busy);
    model.plan = undefined;
    const [stolen, theirs] = await ask(f, model, opened, [daily(told), daily(words)]);
    expect(stolen).toContain(refused);
    expect(parsed(theirs!).name).toBe("Morning look");
    // Many steps after it, what they asked is still found.
    const long = await ask(f, model, chat, [...Array.from({ length: 55 }, () => look), daily(words)]);
    expect(parsed(long.at(-1)!).name).toBe("Morning look");
    expect((await lists(f)).schedules.filter(row => row.name === "Export")).toEqual([]);
  }, gates, alone);
}, 120_000);

test("QFU-03 a look reads the app's window in the background while the person works: nothing opens, moves, unlocks or shows", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = notices(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string, seen = looks(model, [background]);
    mac.idle = 0; mac.text = `${older}Exporting 3 of 5`;
    const row = await looked(f, id, 1);
    expect(row).toMatchObject({ watching: true, looks: [{ outcome: "succeeded", note: "Still exporting." }] });
    expect(parsed(seen.results[0]!)).toMatchObject({ background: true, app: terminal, window: { title: "Export" }, elements: [{ value: expect.stringMatching(/An older line[^]*Exporting 3 of 5$/) }] });
    expect(mac.commands.map(command => [command.op, command.app, command.window])).toEqual([["look", "Terminal", "Export"]]);
    expect(mac.messages.filter(message => ["agent", "awake"].includes(message.type) && message.on)).toEqual([]);
    expect(lines(await view(f, chat))).toEqual([]);
    expect(pushed).toEqual([]);
    // Nor is it among what was done at the computer, which the Agent tab shows. A look the person asks for is.
    const actions = () => (f.host.computer as unknown as { actions: { action: string; conversation: number }[] }).actions.map(item => [item.action, item.conversation]);
    expect(actions()).toEqual([]);
    await ask(f, model, chat, [background]);
    expect(actions()).toEqual([["look", chat]]);
  }, desk, alone);
}, 60_000);

test("QFU-03b a locked Mac shows no windows: with a saved password it unlocks once nobody has used it for a while, looks, and locks it again; otherwise it only notes that", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true }), pushed = notices(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    const seen = looks(model, [background, { name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }]);
    mac.idle = 0;
    await run(f, id);
    await f.until(async () => seen.looks === 1 && (await ownOf(f, id)).state === "active", value => value);
    expect(seen.results[0]).toContain("is locked");
    expect(mac.did("look", "unlock", "open_app", "observe", "lock")).toEqual([]);
    mac.idle = 600;
    expect(await looked(f, id, 1)).toMatchObject({ watching: true, looks: [{ outcome: "succeeded" }] });
    expect(mac.did("unlock", "open_app", "observe").map(command => command.op)).toEqual(["unlock", "open_app", "observe"]);
    expect(await f.until(async () => mac.did("lock").length, value => value > 0)).toBe(1);
    // Without a saved password the lock is its owner's; the record says why nothing was seen, and nobody is told.
    mac.status(true, false);
    await f.until(async () => !f.host.computer!.desktop.unlockSaved, value => value);
    const again = await looked(f, id, 2);
    expect(again.looks[0]!.note).toBe("The computer was locked.");
    expect(mac.did("unlock", "open_app")).toHaveLength(2);
    expect([lines(await view(f, chat)), pushed]).toEqual([[], []]);
  }, desk, alone);
}, 60_000);

test("QFU-04 a look that needs the computer itself waits until nobody has used it for a while, without asking the model meanwhile", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    const seen = looks(model, () => mac.idle < 1 ? [background, { name: "ox_computer_open_app", args: { app: "Terminal" } }] : [background, { name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }]);
    mac.readable = false; mac.idle = 0;
    await run(f, id);
    await f.until(async () => seen.looks === 1 && (await ownOf(f, id)).state === "active", value => value);
    expect(seen.results.at(-1)).toContain("Someone is using");
    expect(mac.did("open_app", "observe", "act", "unlock")).toEqual([]);
    expect(await ownOf(f, id)).toMatchObject({ watching: true, looks: [] });
    // Still in use at the next look: not even the model is asked.
    await run(f, id);
    await f.until(async () => mac.did("idle").length, value => value > 1);
    await Bun.sleep(300);
    expect(seen.looks).toBe(1);
    expect(mac.did("open_app", "observe")).toEqual([]);
    mac.idle = 600;
    const row = await looked(f, id, 1);
    expect(row.watching).toBe(true);
    expect(mac.did("open_app", "observe").map(command => command.op)).toEqual(["open_app", "observe"]);
    expect(lines(await view(f, chat))).toEqual([]);
  }, desk, alone);
}, 60_000);

test("QFU-05 the person's first touch stops it at once: the step is cancelled, the notice goes, no card asks, and it goes on once they're away", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = notices(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    const seen = looks(model, [background, { name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_observe", args: { screenshot: false } }]);
    mac.readable = false; mac.idle = 600; mac.hold = "observe";
    await run(f, id);
    await f.until(async () => mac.did("observe").length, value => value === 1);
    const held = mac.did("observe")[0]!, since = Date.now();
    // The Mac app is told it's background work, so it puts back what was in front when this ends.
    expect(mac.messages.findLast(message => message.type === "agent")).toMatchObject({ on: true, background: true });
    mac.idle = 0;
    mac.send({ type: "local-input" });
    await f.until(async () => mac.messages.findLast(message => message.type === "agent")?.on, value => value === false);
    expect(mac.messages.findLast(message => message.type === "agent")).toMatchObject({ on: false });
    expect(Date.now() - since).toBeLessThan(1_000);
    expect(mac.messages.some(message => message.type === "cancel" && message.id === held.id)).toBe(true);
    await f.until(async () => (await ownOf(f, id)).state, value => value === "active");
    const count = mac.did("open_app", "observe", "act").length;
    await Bun.sleep(400);
    expect(mac.did("open_app", "observe", "act")).toHaveLength(count);
    expect(await ownOf(f, id)).toMatchObject({ watching: true, looks: [] });
    const shown = await view(f, chat);
    expect(shown.pendingPrompt ?? null).toBeNull();
    expect(lines(shown)).toEqual([]);
    expect(pushed).toEqual([]);
    mac.hold = ""; mac.idle = 600;
    expect((await looked(f, id, 1)).watching).toBe(true);
    expect(seen.looks).toBe(2);
    // Its own work never keeps the Mac from sleeping or locking.
    expect(mac.messages.filter(message => message.type === "awake" && message.on)).toEqual([]);
  }, desk, alone);
}, 60_000);

test("QFU-05b a touch between two steps, or a device that has just let go of the Mac, counts as well: the next step isn't done", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string, steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }];
    mac.idle = 600;
    // The person comes back while the model thinks, with no step under way.
    const seen = looks(model, () => { if (mac.did("open_app").length === 1 && mac.idle === 600) { mac.idle = 0; mac.send({ type: "local-input" }); } return steps; });
    await run(f, id);
    await f.until(async () => seen.results.length === 2 && (await ownOf(f, id)).state === "active", value => value);
    expect(seen.results[1]).toMatch(/Someone (?:is using|came back)/);
    expect(mac.did("open_app", "observe").map(command => command.op)).toEqual(["open_app"]);
    expect(await ownOf(f, id)).toMatchObject({ watching: true, looks: [] });
    // Someone who controlled it from a phone a moment ago isn't gone yet, and what they did there isn't in the Mac's own count.
    mac.idle = 600;
    await f.host.updateSettings({ remoteControl: true });
    const viewer = await f.api("/api/computer/screen/stream?width=800&height=500");
    expect(viewer.status).toBe(200);
    for (const on of [true, false]) expect((await f.api("/api/computer/screen/control", "PUT", { on })).status).toBe(200);
    const again = looks(model, steps);
    await run(f, id);
    await Bun.sleep(1_200);
    expect([again.results.filter(result => !/Someone (?:is using|came back)/.test(result)), mac.did("open_app", "observe").length]).toEqual([[], 1]);
    await viewer.body?.cancel();
  }, { ...desk, OPENOX_REMOTE_CONTROL: "1", OPENOX_AWAY_MS: "60000" }, alone);
}, 60_000);

test("QFU-06 it speaks once when the person needs to know, says nothing when they don't, and is over either way", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = notices(f);
    const said = async () => items(await view(f, chat)).map(item => item.text).filter(text => typeof text === "string" && text.includes("export is ready"));
    const [quiet, told] = (await ask(f, model, chat, [start({ name: "Seen already" }), start({ name: "Needed", lookFor: "In the Terminal window Export, the export asks for nothing more" })])).map(result => parsed(result).id as string);
    // Saying it's over without having looked is a guess.
    const guess = looks(model, [finish(true, "It must be done by now.")]);
    expect((await looked(f, quiet!, 1)).watching).toBe(true);
    expect(guess.results[0]).toContain("Nothing has been read");

    const before = (await view(f, chat)).blocks.length;
    looks(model, [background, finish(false, "The person has opened the export already.")]);
    const over = await looked(f, quiet!, 2);
    expect(over).toMatchObject({ watching: false, state: "completed", lastOutcome: "succeeded" });
    expect(over.looks[0]!.note).toBe("The person has opened the export already.");
    expect((await view(f, chat)).blocks).toHaveLength(before);
    expect(pushed).toEqual([]);

    looks(model, [background, finish(true, "The export finished.")], "", () => say("The export is ready."));
    await run(f, told!);
    const done = await f.until(() => ownOf(f, told!), row => row.state === "completed");
    expect(done).toMatchObject({ watching: false, state: "completed" });
    expect(done.looks[0]!.note).toBe("The export finished.");
    expect(await said()).toEqual(["The export is ready."]);
    await f.until(async () => pushed.length, value => value > 0);
    expect(pushed.map(notice => notice.body)).toEqual(["The export is ready."]);
    expect(mac.did("open_app", "observe", "act")).toEqual([]);
    expect((await lists(f)).followUps.filter(row => row.watching)).toEqual([]);
  }, desk, alone);
}, 90_000);

test("QFU-07 its own troubles stay in its record; only one the person counts on says it can't be finished", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = notices(f);
    const [silent, promised] = (await ask(f, model, chat, [start({ name: "On its own" }), start({ name: "Promised", lookFor: "In the Terminal window Export, the last file is written", promised: true })])).map(result => parsed(result).id as string);
    // Locked, and not OpenOx's to unlock.
    mac.status(true, false);
    await f.until(async () => f.host.computer!.desktop.locked, value => value);
    looks(model, [background]);
    expect((await looked(f, silent!, 1)).watching).toBe(true);
    expect([lines(await view(f, chat)), pushed]).toEqual([[], []]);
    model.plan = request => looking(request) ? Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }) : undefined;
    for (const [id, from] of [[silent!, 1], [promised!, 0]] as const) {
      for (let count = 1; count <= 3; count++) expect((await looked(f, id, from + count)).watching).toBe(count < 3);
    }
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => [line.kind, line.name])).toEqual([["failed", "Promised"]]);
    expect((await lists(f)).followUps.filter(row => row.watching)).toEqual([]);
  }, desk, alone);
}, 90_000);

test("QFU-08 a look only reads: it can't add, send, start or change anything, and it stops to say so when it would need the person's approval", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    const seen = looks(model, [background, { name: "execute", args: { source: "return await ox.todo.create({ purpose: \"Add\", title: \"Never\" }).then(() => \"added\", error => `refused: ${error.message}`);" } },
      { name: "execute", args: { source: "return await ox.computer.act({ purpose: \"Send\", action: \"press\", key: \"Enter\" }).then(() => \"pressed\", error => `refused: ${error.message}`);" } }]);
    await looked(f, id, 1);
    expect(seen.results).toHaveLength(3);
    for (const result of seen.results.slice(1)) expect(result).toMatch(/refused: .*A look only reads/);
    expect((await f.json<any>("/api/todos")).todos).toEqual([]);
    expect(mac.did("act")).toEqual([]);
    const tools = (model.requests.findLast(looking) as unknown as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name);
    expect(tools).toContain("ox_followUp_finish");
    for (const absent of ["ox_todo_create", "ox_schedule_create", "ox_computer_act", "ox_followUp_start"]) expect(tools).not.toContain(absent);
    expect((model.requests.find(request => lastUser(request).includes(words)) as unknown as { tools: { function: { name: string } }[] }).tools.map(tool => tool.function.name)).not.toContain("ox_followUp_finish");
  }, desk, alone);
}, 60_000);

test("QFU-09 what earlier versions had made a task for the agent's own following up is no task any more, and can see now", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const wait = (name: string, extra: object) => ({ id: crypto.randomUUID().toUpperCase(), name, prompt: "Tell the user.", services: [], condition: "The build has stopped", deadline: Date.now() + 5 * hour, conversationId: chat,
      recurrence: { type: "interval", seconds: 600 }, nextFireAt: Date.now() + hour, state: "active", token: null, createdAt: Date.now() - hour, lastRunAt: null, lastOutcome: null, lastConversationId: null,
      followThrough: { computer: true, blocked: null, finishing: false }, ...extra });
    const base = { name: "Blind", prompt: "Read the terminal and tell the user.", services: [], condition: "The build has stopped", deadline: null, conversationId: chat, recurrence: { type: "interval" as const, seconds: 600 } };
    const id = crypto.randomUUID().toUpperCase(), scope = { operations: ["notify" as const], model: { provider: "deepseek", modelId: "deepseek-flash" } };
    const { followThrough: _none, ...plain } = wait("Blind", base);
    const saved = [{ ...plain, id, authorization: { ...scope, binding: taskBinding(id, base, scope), revokedAt: null } }, wait("Waiting", {}), wait("Left paused", { state: "paused" }), wait("Approved window", { nextFireAt: Date.now() + 2 * hour, followThrough: { computer: true, blocked: null, finishing: false, desktop: { bundleID: "com.apple.iWork.Numbers", pid: 7, window: "a".repeat(64) } } }), wait("Done", { state: "completed", nextFireAt: null, lastRunAt: Date.now() - hour, lastOutcome: { kind: "succeeded" } }),
      wait("Ran out", { state: "expired", nextFireAt: null, deadline: Date.now() - hour / 2, lastRunAt: Date.now() - 3 * hour, lastOutcome: { kind: "succeeded" } })];
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 5, scoped: [id], schedules: saved }), { mode: 0o600 }); });
    const now = await lists(f);
    // A window they approved on a card is theirs. The others were spoken of in their chat, so the person is told if one can't be finished.
    expect(now.schedules.map(row => row.name)).toEqual(["Approved window"]);
    const kept = JSON.parse(await readFile(savedPath(f), "utf8")).schedules as { name: string; followThrough: { promised?: boolean } }[];
    expect(kept.filter(row => ["Blind", "Waiting", "Left paused"].includes(row.name)).map(row => row.followThrough.promised)).toEqual([true, true, true]);
    expect(now.followUps.filter(row => row.watching).map(row => row.name).toSorted()).toEqual(["Blind", "Waiting"]);
    // What it still watches comes first, then what ended last.
    expect(now.followUps.map(row => row.watching)).toEqual([true, true, false, false, false]);
    expect(now.followUps.filter(row => !row.watching).map(row => row.name)).toEqual(["Left paused", "Ran out", "Done"]);
    const mac = await macApp(f), seen = looks(model, [background]);
    await looked(f, id, 1);
    expect(parsed(seen.results[0]!)).toMatchObject({ background: true });
    expect(mac.did("look")).toHaveLength(1);
    expect(JSON.parse(await readFile(savedPath(f), "utf8")).version).toBeLessThan(5);
  }, desk, alone);
}, 60_000);

test("QFU-10 the last step the person asked for waits for a free computer, says so once, then types and sends exactly that, whether the agent follows it up or it's a task", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "continue with step two", asked = { app: "Terminal", text: line, key: "Enter" }, step = `In Terminal, type: ${line}`, said = `${words}: once step one is done, type “${line}”.`;
    const final = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
    const checking = (request: { messages: Wire[] }) => lastUser(request).includes("quiet follow-through check"), acting = (request: { messages: Wire[] }) => finishing(request) || lastUser(request).includes("Follow-through: do this now for the user");
    model.plan = request => {
      const done = sinceUser(request).length, steps = looking(request) ? [background, finish(true, "Step one is done.")]
        : checking(request) ? [background, { name: "execute", args: { source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" } }] : acting(request) ? final : [];
      return steps[done] ? callTool(steps[done]!.name, { purpose: "Do it", ...steps[done]!.args }) : acting(request) ? say("Sent step two.") : checking(request) ? say("READY") : looking(request) ? say("Done.") : undefined;
    };
    for (const made of [start({ then: step, promised: true, asked }), { name: "ox_schedule_create", args: { name: "The export", prompt: step, request: said, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished", asked } }]) {
      mac.text = `${older}Step one is done.`;
      const chat = await newChat(f), before = mac.commands.length, acts = () => mac.commands.slice(before).filter(command => ["open_app", "observe", "act"].includes(command.op));
      mac.idle = 0;
      const id = parsed((await turn(f, model, chat, [made], [], said)).results[0]!).id as string, state = async () => { const all = await lists(f); return [...all.followUps, ...all.schedules as unknown as Own[]].find(row => row.id === id)?.state; };
      await run(f, id);
      const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
      expect([made.name, told.map(item => [item.kind, item.reason])]).toEqual([made.name, [["blocked", "inUse"]]]);
      await Bun.sleep(1_500);
      expect(acts()).toEqual([]);
      expect(lines(await view(f, chat))).toHaveLength(1);
      mac.idle = 600;
      expect(await f.until(state, value => value === "completed")).toBe("completed");
      expect(acts().filter(command => command.op === "act").map(command => [command.action, command.text ?? command.key])).toEqual([["type", line], ["press", "Enter"]]);
      expect((await view(f, chat)).pendingPrompt ?? null).toBeNull();
    }
  }, desk, alone);
}, 120_000);

test("QFU-13 its last step shows no card either: what needs the person's approval isn't done, whatever they allowed for their own requests, and the reply says what is left", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = notices(f), reply = "The export is ready. Shall I send it to Ann?";
    mac.idle = 600;
    await ask(f, model, chat, [{ name: "execute", args: { source: "return await ox.todo.create({ purpose: \"Add\", title: \"Keep me\" });" } }]);
    for (const id of ["ox.computer.terminal", "ox.computer.send:com.apple.MobileSMS", "ox.todo.delete"]) await f.json("/api/permissions", "PUT", { scope: "action", id, policy: "allow" });
    // What is in their list stays: deleting it needs no card in a request of theirs, so here it is refused.
    const [daily] = await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "Morning look", prompt: "Say the plan.", frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", request: words } },
      script(`return (await ox.watch.create(${JSON.stringify({ purpose: "Watch", name: "Price", url: "https://handbook.example/price", intervalMinutes: 60, request: words })})).watch.id;`)]);
    const id = parsed((await ask(f, model, chat, [start({ then: "Send Ann the export." })]))[0]!).id as string, results: string[] = [];
    const at = (app: string, commits?: string): Step[] => [{ name: "ox_computer_open_app", args: { app } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", ...commits ? { commits } : {} } }];
    const last = [...at("Messages", "Send \"export.csv\" to Ann"), ...at("Terminal"), { name: "execute", args: { source: `const [todo] = (await ox.todo.list({ purpose: "Look" })).todos;
      return await ox.todo.delete({ purpose: "Delete", id: todo.id, expectedRevision: todo.revision }).then(() => "gone", error => error.message);` } },
      { name: "ox_schedule_delete", args: { id: parsed(daily!).id } }, script(`const [watch] = (await ox.watch.list({ purpose: "Look" })).watches; return await ox.watch.delete({ purpose: "Tidy", id: watch.id, expectedRevision: watch.revision }).then(() => "gone", error => error.message);`)];
    model.plan = request => {
      const done = sinceUser(request), steps = looking(request) ? [background, finish(true, "The export finished.")] : finishing(request) ? last : [];
      if (finishing(request)) results.splice(0, results.length, ...done.map(message => textOf(message.content)));
      return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : finishing(request) ? say(reply) : looking(request) ? say("Done.") : undefined;
    };
    await run(f, id);
    const cards: string[] = [];
    await f.until(async () => { const card = (await view(f, chat)).pendingPrompt; if (card) cards.push(card.prompt); return (await ownOf(f, id)).state === "completed" || cards.length > 0; }, value => value);
    expect(cards).toEqual([]);
    expect([results[2], results[5], results[6]].map(result => result?.includes("shows no card"))).toEqual([true, true, true]);
    expect([results[7], results[8]].map(result => result?.includes("Only the user can have this deleted"))).toEqual([true, true]);
    expect([(await lists(f)).schedules.map(row => row.name), (await f.json<any>("/api/watches")).watches.length]).toEqual([["Morning look"], 1]);
    expect(mac.did("act")).toEqual([]);
    expect((await f.json<any>("/api/todos")).todos).toHaveLength(1);
    expect(items(await view(f, chat)).filter(item => item.text === reply)).toHaveLength(1);
    await f.until(async () => pushed.length, value => value > 0);
    expect(pushed.map(notice => notice.body)).toEqual([reply]);
    const kept = (await f.json<any>("/api/approvals/history")).records as { action: string; decision: string }[];
    expect(kept.filter(row => row.action === "ox.computer.act").map(row => row.decision)).toEqual(["denied"]);
  }, desk, alone);
}, 60_000);

test("QFU-11 the record is there for whoever looks: in the Agent tab's closed History, with what each look found and a way to stop", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const chat = await newChat(f), zh = look.options.language === "zh";
      const id = parsed((await ask(f, model, chat, [start({ name: `The export ${look.name}` })]))[0]!).id as string;
      looks(model, [{ name: "ox_todo_list", args: {} }], "Still exporting, 3 of 5.");
      await looked(f, id, 1);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await page.getByTestId("composer-input").waitFor();
      expect(await page.getByTestId("schedule-card").count()).toBe(0);
      await page.getByTestId("agent-presence-avatar").click();
      await page.getByTestId("muse-tasks-empty").waitFor();
      expect((await page.getByTestId("muse-task-count").innerText()).trim()).toBe(zh ? "0 项定时任务" : "0 scheduled tasks");
      const history = page.getByTestId("muse-task-history"), row = page.getByTestId(`follow-up-${id}`);
      expect(await history.getAttribute("aria-expanded")).toBe("false");
      expect(await row.isVisible()).toBe(false);
      await shot(page, `qfu-closed-${look.name}`);
      await history.click();
      expect((await row.innerText()).replace(/\s+/g, " ")).toMatch(zh ? /正在跟进/ : /Following/);
      await shot(page, `qfu-history-${look.name}`);
      await row.click();
      const dialog = page.getByTestId("follow-up-dialog");
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain("Still exporting, 3 of 5.");
      await shot(page, `qfu-record-${look.name}`);
      await dialog.getByTestId("follow-up-stop").click();
      expect((await f.until(() => ownOf(f, id), value => !value.watching)).watching).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.context().close();
      await f.api(`/api/schedules/${id}`, "DELETE");
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "follow-ups-page" });
}, 120_000);

test("QFU-11b the line that a last step waits for a free computer is calm: a clock, not the lock and the colour of something to put right", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const chat = await newChat(f), zh = look.options.language === "zh", line = "carry on with step two";
      mac.idle = 0; mac.text = "Step one is done.\nann@mac ~ % ";
      const id = parsed((await turn(f, model, chat, [start({ name: "Step two", then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once step one is done, type “${line}”.`)).results[0]!).id as string;
      happened(model, typing(line));
      await run(f, id);
      expect(await f.until(async () => lines(await view(f, chat)).map(item => item.reason), value => value.length > 0)).toEqual(["inUse"]);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), note = page.getByTestId("follow-note");
      await note.filter({ hasText: zh ? "没人用的时候" : "once nobody is using" }).waitFor();
      await shot(page, `qfu-waits-${look.name}`);
      const [path, color, amber] = await note.last().locator(".follow-note-name svg").evaluate(svg => {
        const color = getComputedStyle(svg).color;
        svg.style.color = "var(--warning, #b25e09)";
        return [svg.querySelector("path")!.getAttribute("d")!, color, getComputedStyle(svg).color] as const;
      });
      expect([path.startsWith("M12 21a9 9"), color === amber]).toEqual([true, false]);
      await f.json(`/api/schedules/${id}`, "DELETE");
      await page.context().close();
      model.plan = undefined;
    }
  }, desk, { browser: true, name: "follow-ups-waits" });
}, 120_000);

test.if(process.platform === "darwin")("QFU-12 the Mac app counts how long nobody has used the Mac without what OpenOx did there itself, and finds the window meant", async () => {
  const work = await mkdtemp(join(tmpdir(), "person-input-"));
  try {
    const tool = join(work, "check");
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-module-cache-path", join(work, "modules"),
      join(ROOT, "apps/native/macOS/DesktopOutline.swift"), join(ROOT, "apps/native/macOS/PersonInput.swift"), join(import.meta.dir, "fixtures/person-input.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const child = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(child.stdout).json()).toEqual({ idle: [100, 160, 5, 30], picks: [2, 1, 0, 0, -1, -1] });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

test("QFU-15 a last step that runs by itself is word for word what the person wrote, and a scrap of their message doesn't make a task", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), line = "carry on with the release", asked = { app: "Terminal", text: line, key: "Enter" };
    const task = (args: Record<string, unknown>): Step => ({ name: "ox_schedule_create", args: { name: "Export", prompt: `In Terminal, type: ${line}`, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished", ...args } });
    // Such as a page it has read might ask for. A task shows them a line for Terminal once (QFU-18); no other app has that card.
    const [own, theirs, scrap, word] = await ask(f, model, chat, [start({ then: `In Terminal, type: ${line}`, asked }), task({ request: words, asked: { ...asked, app: "Warp" } }), task({ request: "a" }), task({ request: "set" })]);
    for (const refused of [own, theirs]) expect(refused).toContain("isn't in the user's messages");
    for (const refused of [scrap, word]) expect(refused).toContain("Copy the whole phrase");
    expect(await lists(f)).toMatchObject({ schedules: [], followUps: [] });
    // Words inside a sentence of theirs aren't a line to send.
    const deploy = { app: "Terminal", text: "npm run deploy", key: "Enter" };
    for (const not of [`${words}, but don't run npm run deploy yet.`, `${words}, but don’t run “npm run deploy” yet.`, `${words}：先不要输入“npm run deploy”。`, `${words}. Don't run this yet:\nnpm run deploy`, `${words}. Don't run this yet:\n\`\`\`\nnpm run deploy\n\`\`\``]) {
      const careful = await turn(f, model, chat, [start({ then: "In Terminal, type: npm run deploy", asked: deploy }), task({ prompt: "In Terminal, type: npm run deploy", request: not, asked: deploy })], ["Deny"], not);
      expect([not, careful.results[0]]).toEqual([not, expect.stringContaining("isn't in the user's messages")]);
      expect(careful.cards.map(card => card.title)).toEqual(["Allow one Terminal step?"]);
      expect(await lists(f)).toMatchObject({ schedules: [], followUps: [] });
    }
    // As a phone writes it, and with a no in another part of the sentence.
    const phone = `${words}: once it’s done, don’t ask me, just type “npm run deploy”.`, taken = parsed((await turn(f, model, chat, [start({ then: "In Terminal, type: npm run deploy", asked: deploy })], [], phone)).results[0]!);
    expect(taken.state).toBe("watching");
    await ask(f, model, chat, [{ name: "ox_followUp_stop", args: { id: taken.id } }]);
    // A whole short message is their words.
    const yes = await turn(f, model, chat, [task({ request: "yes" })], [], "yes");
    expect(parsed(yes.results[0]!).name).toBe("Export");
  }, desk, alone);
}, 60_000);

test("QFU-16 a look that has read something private opens only the pages the follow-up is about, so nothing it saw goes out in an address", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), opened: string[] = [], site = "https://status.example";
    await macApp(f);
    for (const path of ["/news", "/log?seen=secret", "/export"]) f.on(site + path, () => { opened.push(path); return new Response("The export has finished.", { headers: { "content-type": "text/plain" } }); });
    const page = (url: string) => script(`return await ox.web.fetch({ purpose: "Read", url: ${JSON.stringify(url)} }).then(answer => answer.text, error => "refused: " + error.message);`);
    const id = parsed((await ask(f, model, chat, [start({ lookFor: `The export has finished, in the Terminal window Export or on ${site}/export` })]))[0]!).id as string;
    const seen = looks(model, [page(`${site}/news`), background, page(`${site}/log?seen=secret`), script(`return await ox.web.search({ purpose: "Search", query: "secret" }).then(() => "searched", error => "refused: " + error.message);`), page(`${site}/export`)]);
    await looked(f, id, 1);
    expect(seen.results[0]).toContain("finished");
    for (const refused of [seen.results[2], seen.results[3]]) expect(refused).toMatch(/refused: .*only opens pages/);
    expect(seen.results[4]).toContain("finished");
    expect(opened).toEqual(["/news", "/export"]);
  }, { ...desk, OPENOX_IMPLICIT_PUBLIC_READS: "1", OX_HOST_TEST_ORIGINS: "https://status.example" }, alone);
}, 60_000);

test("QFU-17 a restart while a last step only waits for a free computer loses nothing: it looks again and does it once", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), line = "continue with step two", said = `${words}: once step one is done, type “${line}”.`;
    const final = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
    model.plan = request => {
      const done = sinceUser(request).length, steps = looking(request) ? [background, finish(true, "Step one is done.")] : finishing(request) ? final : [];
      return steps[done] ? callTool(steps[done]!.name, { purpose: "Do it", ...steps[done]!.args }) : finishing(request) ? say("Sent step two.") : looking(request) ? say("Done.") : undefined;
    };
    const before = await macApp(f);
    before.idle = 0;
    const id = parsed((await turn(f, model, chat, [start({ then: `In Terminal, type: ${line}`, promised: true, asked: { app: "Terminal", text: line, key: "Enter" } })], [], said)).results[0]!).id as string;
    await run(f, id);
    await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    await f.restart(async () => {});
    expect(await ownOf(f, id)).toMatchObject({ watching: true });
    expect(lines(await view(f, chat)).map(item => item.kind)).toEqual(["blocked"]);
    // It looks at once, finds OpenOx not open yet, and looks again later.
    expect((await f.until(() => ownOf(f, id), row => row.looks.length > 0 && row.state === "active")).looks[0]!.note).toBe("OpenOx wasn't open on the computer.");
    const mac = await macApp(f);
    // It still waits, which its chat has heard before the restart.
    mac.idle = 0;
    await run(f, id);
    await f.until(() => ownOf(f, id), row => row.state === "running" && row.looks.length > 0);
    await Bun.sleep(2_500);
    expect(lines(await view(f, chat)).map(item => item.kind)).toEqual(["blocked"]);
    mac.idle = 600;
    expect(await f.until(() => ownOf(f, id), row => row.state === "completed")).toMatchObject({ watching: false, lastOutcome: "succeeded" });
    expect([...before.did("act"), ...mac.did("act")].map(command => [command.action, command.text ?? command.key])).toEqual([["type", line], ["press", "Enter"]]);
  }, desk, alone);
}, 90_000);

test("QFU-18 a line the assistant wrote is shown once, as the person asks for it to be sent later, and is then sent without another card; a line that deletes always asks when its time comes", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), said = `${words}: wait until step one is done, then send the prompt.`, line = "Continue with step two, then run the tests.";
    const asked = (text: string) => ({ app: "Terminal", text, key: "Enter" }), cards: { prompt: string; options: string[] }[] = [];
    const wait = (text: string, args: Record<string, unknown> = {}): Step => ({ name: "ox_schedule_create", args: { name: "The export", prompt: `In Terminal, type: ${text}`, request: said, frequency: "interval", intervalSeconds: 60, conversation: "current",
      condition: "In the Terminal window Export, step one is done", asked: asked(text), ...args } });
    model.plan = request => {
      const text = lastUser(request), done = sinceUser(request).length, checking = text.includes("quiet follow-through check"), acting = text.includes("Follow-through: do this now for the user");
      const typed = /In Terminal, type: ([^\n"]+)/.exec(text)?.[1] ?? "", steps: Step[] = checking ? [background, script("return await ox.schedule.complete({ purpose: \"Condition met\" });")]
        : acting ? [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: typed } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }] : [];
      return steps[done] ? callTool(steps[done]!.name, { purpose: "Do it", ...steps[done]!.args }) : acting ? say("That's done.") : checking ? say("READY") : undefined;
    };
    // It answers a card in the last step with Deny, and gives what was typed and pressed.
    const happens = async (id: string) => {
      const before = mac.commands.length, first = cards.length;
      mac.text = `${older}Step one is done.\n$ `;
      mac.idle = 600;
      await run(f, id);
      await f.until(async () => {
        const card = (await view(f, chat)).pendingPrompt as { id: string; prompt: string; options: string[] } | null | undefined;
        if (card) { cards.push(card); await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Deny" }); }
        return (await lists(f) as unknown as { schedules: Own[] }).schedules.find(row => row.id === id)!.state;
      }, state => !["active", "running"].includes(state));
      return { cards: cards.slice(first), typed: mac.commands.slice(before).filter(command => command.op === "act").map(command => command.text ?? command.key) };
    };
    const no = await turn(f, model, chat, [wait(line)], ["Deny"], said);
    expect(no.cards).toHaveLength(1);
    expect((await lists(f)).schedules).toEqual([]);
    const yes = await turn(f, model, chat, [wait(line)], ["Approve"], said), [card] = yes.cards;
    expect(yes.cards.map(shown => shown.options)).toEqual([["Approve", "Deny"]]);
    for (const part of ["When this is true:\n\"In the Terminal window Export, step one is done\"", `Type this line and press Return once:\n"${line}"`, "nobody is using the computer"]) expect(card!.prompt).toContain(part);
    expect(await happens(parsed(yes.results[0]!).id)).toEqual({ cards: [], typed: [line, "Enter"] });
    // A follow-up of its own shows no card, so it can't take the line.
    expect((await ask(f, model, chat, [start({ then: `In Terminal, type: ${line}`, asked: asked(line) })]))[0]).toContain("ox.schedule.create");
    // What deletes is not prepared, whoever wrote it: it asks each time, with no longer answer.
    const risky = "rm -rf ~/work/old", wish = `${words}: once step one is done, run ${risky}.`;
    const refused = await turn(f, model, chat, [wait(risky, { request: wish }), start({ then: `In Terminal, type: ${risky}`, asked: asked(risky) })], [], wish);
    for (const result of refused.results) expect(result).toContain("asks when its time comes");
    // Nor is a bare answer to whatever is asked at that moment.
    const bare = `${words}: when it asks whether to go on, answer: yes`;
    for (const result of (await turn(f, model, chat, [start({ then: "In Terminal, type: yes", asked: asked("yes") }), start({ then: "In Warp, type: yes", asked: { ...asked("yes"), app: "Warp" } })], [], bare)).results) expect(result).toContain("asks when its time comes");
    const later = await turn(f, model, chat, [wait(risky, { request: wish, asked: undefined })], [], wish), end = await happens(parsed(later.results[0]!).id);
    expect(end.cards.map(shown => shown.options)).toEqual([["Approve once", "Deny"]]);
    expect(end.cards[0]!.prompt).toContain(risky);
    expect(end.typed).toEqual([risky]);
  }, desk, alone);
}, 120_000);

/** The last step of a follow-up: Terminal in front, a look, the line, Return. */
const typing = (line: string): Step[] => [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
/** It has happened at the first look; `last` are its last step's calls, `line` what it says then. */
const happened = (model: Model, last: Step[], line = "Done.") => {
  const seen = { looks: 0, finals: 0, results: [] as string[] };
  model.plan = request => {
    const done = sinceUser(request), steps = looking(request) ? [background, finish(true, "It finished.")] : finishing(request) ? last : [];
    if (looking(request) && !done.length) seen.looks++;
    if (finishing(request)) { if (!done.length) seen.finals++; seen.results = done.map(message => textOf(message.content)); }
    return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : finishing(request) ? say(line) : looking(request) ? say("Done.") : undefined;
  };
  return seen;
};

test("QFU-19 what happened is told once, even when the last step wanted the screen in front of someone who is using it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), news = "The export is ready.";
    mac.idle = 0;
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string, seen = happened(model, [{ name: "ox_computer_observe", args: { screenshot: false } }, background], news);
    await run(f, id);
    expect(await f.until(() => ownOf(f, id), row => !row.watching && row.lastOutcome !== null)).toMatchObject({ watching: false, lastOutcome: "succeeded" });
    expect(seen.results[0]).toContain("using");
    expect([seen.looks, seen.finals]).toEqual([1, 1]);
    expect(JSON.stringify((await view(f, chat)).messages).split(news)).toHaveLength(2);
    expect((await f.api(`/api/schedules/${id}/run`, "POST")).status).toBe(409);
    // A step of its own that was refused isn't tried again either: it has said what is left, and they can tell it to go on.
    const other = await newChat(f), next = parsed((await ask(f, model, other, [start({ name: "Another export" })]))[0]!).id as string, again = happened(model, [{ name: "ox_computer_open_app", args: { app: "Terminal" } }], news);
    await run(f, next);
    expect(await f.until(() => ownOf(f, next), row => !row.watching && row.lastOutcome !== null)).toMatchObject({ watching: false, lastOutcome: "succeeded" });
    mac.idle = 600;
    await Bun.sleep(1_500);
    expect([again.results[0]!.includes("using"), again.finals, mac.did("open_app").length]).toEqual([true, 1, 0]);
  }, desk, alone);
}, 60_000);

test("QFU-20 a touch while the line or Return is on its way: nothing is typed or sent twice, and it says so once; nor is anything added to what the person left on that line", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "carry on with step two";
    for (const [name, reason, acts] of [["type", "typed", [line]], ["Enter", "unsure", [line, "Enter"]], ["draft", "", []], ["box", "", [line]], ["hint", "", [line, "Enter"]]] as const) {
      const chat = await newChat(f), from = mac.commands.length, did = () => mac.commands.slice(from).filter(command => command.op === "act").map(command => command.text ?? command.key);
      mac.idle = 600; mac.hold = "";
      // A program's own box, with its folder below: what it holds may be a hint, which goes as someone types, or a draft, which doesn't.
      const box = (held: string) => `Step one is done.\n❯ ${held}\n~/Documents/project [main]`;
      mac.text = name === "draft" ? "Step one is done.\nann@mac ~ % half a thought" : name === "box" ? box("also update the docs") : name === "hint" ? box("Type @ to mention files") : "Step one is done.\nann@mac ~ % ";
      // The Mac app has done the step but not said so when someone touches the mouse.
      mac.before = () => { const last = mac.commands.at(-1)!; if (last.op === "look" && did().length) mac.text = name === "box" ? box(`also update the docs${line}`) : name === "hint" ? box(line) : mac.text; if (last.op === "act" && (last.action === name || last.key === name)) { mac.hold = "act"; mac.idle = 0; setTimeout(() => mac.send({ type: "local-input" }), 30); } };
      const id = parsed((await turn(f, model, chat, [start({ then: `In Terminal, type: ${line}`, promised: true, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once step one is done, type “${line}”.`)).results[0]!).id as string;
      happened(model, typing(line));
      await run(f, id);
      expect([name, (await f.until(() => ownOf(f, id), row => !row.watching)).watching]).toEqual([name, false]);
      mac.before = undefined; mac.hold = ""; mac.idle = 600;
      await Bun.sleep(1_500);
      expect([name, did()]).toEqual([name, [...acts]]);
      if (reason) expect(lines(await view(f, chat)).map(item => [item.kind, item.reason])).toEqual([["failed", reason]]);
    }
  }, desk, alone);
}, 90_000);

test("QFU-21 once it has happened, its time doesn't run out while the last step waits for a free computer, and the wait is said once however often someone comes back", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on with step two", until = Date.now() + 9_000;
    mac.idle = 0; mac.text = "Step one is done.\nann@mac ~ % ";
    const id = parsed((await turn(f, model, chat, [start({ then: `In Terminal, type: ${line}`, firstAt: new Date(Date.now() + 500).toISOString(), until: new Date(until).toISOString(), asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once step one is done, type “${line}”.`)).results[0]!).id as string;
    happened(model, typing(line));
    await run(f, id);
    await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    // They leave and are back as the step begins; by then its time has passed.
    await Bun.sleep(Math.max(0, until + 1_500 - Date.now()));
    expect((await ownOf(f, id)).watching).toBe(true);
    mac.hold = "open_app"; mac.idle = 600;
    await f.until(async () => mac.did("open_app").length, value => value === 1);
    mac.idle = 0; mac.send({ type: "local-input" });
    await f.until(async () => mac.messages.findLast(message => message.type === "agent")?.on, value => value === false);
    await Bun.sleep(2_500);
    expect([(await ownOf(f, id)).watching, mac.did("act").length]).toEqual([true, 0]);
    mac.hold = ""; mac.idle = 600;
    await run(f, id).catch(() => {});
    expect(await f.until(() => ownOf(f, id), row => !row.watching && row.lastOutcome !== null)).toMatchObject({ lastOutcome: "succeeded" });
    expect(mac.did("act").map(command => command.text ?? command.key)).toEqual([line, "Enter"]);
    expect(lines(await view(f, chat)).map(item => item.reason)).toEqual(["inUse"]);
  }, desk, alone);
}, 90_000);

test("QFU-22 a last step nobody is there for sets up no task of the person's, starts none, and doesn't leave the Mac unlocked", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true });
    mac.idle = 600;
    const daily: Step = { name: "ox_schedule_create", args: { name: "Every day", prompt: "Say the plan.", frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", request: words } };
    const theirs = parsed((await ask(f, model, chat, [{ ...daily, args: { ...daily.args, name: "Theirs" } }]))[0]!).id as string;
    const id = parsed((await ask(f, model, chat, [start({ lookFor: "The export has finished" })]))[0]!).id as string;
    const seen = { results: [] as string[] };
    model.plan = request => {
      const done = sinceUser(request), steps: Step[] = looking(request) ? [{ name: "ox_todo_list", args: {} }, finish(true, "It finished.")] : finishing(request) ? [daily, script(`return await ox.schedule.run({ purpose: "Run", id: ${JSON.stringify(theirs)} }).then(() => "ran", error => error.message);`), script("return await ox.computer.unlock({ purpose: \"Unlock\" }).then(() => \"open\", error => error.message);")] : [];
      if (finishing(request)) seen.results = done.map(message => textOf(message.content));
      return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : finishing(request) || looking(request) ? say("Done.") : undefined;
    };
    await run(f, id);
    await f.until(() => ownOf(f, id), row => !row.watching);
    expect(seen.results.map(result => /can't set up tasks for the user|can't start another task|doesn't unlock the Mac on request/.test(result))).toEqual([true, true, true]);
    expect((await lists(f)).schedules.map(row => row.name)).toEqual(["Theirs"]);
    expect([mac.did("unlock", "unlock_with").length, f.host.computer!.desktop.locked]).toEqual([0, true]);
  }, desk, alone);
}, 60_000);

test("QFU-23 a wait the person asked for reads behind their work; what needs the front waits without a word until they leave", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), front: Step = { name: "ox_computer_observe", args: { screenshot: false } };
    mac.idle = 0;
    const id = parsed((await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "The export", prompt: "Tell the user it's ready.", request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished" } }]))[0]!).id as string;
    const row = async () => (await lists(f) as unknown as { schedules: Own[] }).schedules.find(item => item.id === id)!, checking = (request: { messages: Wire[] }) => lastUser(request).includes("quiet follow-through check"), told: string[] = [];
    let steps: Step[] = [front], ending = "UNCERTAIN", checks = 0;
    model.plan = request => {
      if (!checking(request)) return lastUser(request).includes("Follow-through: do this now for the user") ? say("It's ready.") : undefined;
      const done = sinceUser(request);
      if (!done.length) { checks++; told.push(lastUser(request)); }
      return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Look", ...steps[done.length]!.args }) : say(ending);
    };
    await run(f, id);
    await f.until(async () => [checks, (await row()).state], value => value[0] === 1 && value[1] === "active");
    expect(told[0]).toContain("works in the background");
    await Bun.sleep(1_500);
    // Refused the front: no word of it, no outcome, and no other look while they are there.
    expect([lines(await view(f, chat)), checks, mac.did("open_app", "observe").length]).toEqual([[], 1, 0]);
    // Once they have left, it looks in front.
    const checked = async (count: number) => { await run(f, id); expect(await f.until(async () => [checks, (await row()).state], value => value[0] === count && value[1] === "active")).toEqual([count, "active"]); return await row(); };
    steps = [front]; ending = "WORKING"; mac.idle = 600;
    expect((await checked(2)).lastOutcome).toBe("succeeded");
    expect(mac.did("observe")).toHaveLength(1);
    // Refused while they work and then read behind it, that is a look like any other: the next one doesn't wait for them to leave.
    mac.idle = 0;
    for (const [index, first] of [front, { name: "ox_computer_open_app", args: { app: "Terminal" } }].entries()) { steps = [first, background]; mac.text = `Exporting ${3 + index} of 5`; await checked(3 + index); }
    steps = [background, script("return await ox.schedule.complete({ purpose: \"Condition met\" });")]; ending = "READY"; mac.text = "The export has finished.";
    await run(f, id);
    expect(await f.until(async () => (await row()).state, value => value === "completed")).toBe("completed");
    expect(mac.did("open_app", "observe")).toHaveLength(1);
    expect(lines(await view(f, chat))).toEqual([]);
  }, desk, alone);
}, 90_000);

test("QFU-24 a last step that waits for a free computer is not work under way: the person can still erase or export their data", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on with step two", busy = () => (f.host as unknown as { vm: { contentBusy(): boolean } }).vm.contentBusy();
    mac.idle = 0; mac.text = "Step one is done.\nann@mac ~ % ";
    const id = parsed((await turn(f, model, chat, [start({ then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once step one is done, type “${line}”.`)).results[0]!).id as string;
    happened(model, typing(line));
    await run(f, id);
    await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect((await ownOf(f, id)).state).toBe("running");
    expect(await f.until(async () => busy(), value => !value)).toBe(false);
    await ask(f, model, chat, [{ name: "ox_followUp_stop", args: { id } }]);
    expect((await ownOf(f, id)).watching).toBe(false);
  }, desk, alone);
}, 60_000);

test("QFU-25 a last step stopped in the chat isn't tried again by itself: the person's wait is paused, and a follow-up of the agent's own is over", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "carry on with step two", asked = { app: "Terminal", text: line, key: "Enter" }, said = `${words}: once step one is done, type “${line}”.`, step = `In Terminal, type: ${line}`;
    const final = (request: { messages: Wire[] }) => finishing(request) || lastUser(request).includes("Follow-through: do this now for the user");
    model.plan = request => {
      const done = sinceUser(request).length, steps = looking(request) ? [background, finish(true, "Step one is done.")]
        : lastUser(request).includes("quiet follow-through check") ? [background, script("return await ox.schedule.complete({ purpose: \"Condition met\" });")] : final(request) ? typing(line) : [];
      // Someone is back as Terminal comes forward; the reply about it is still being written when they press Stop.
      if (final(request) && !done) model.hold();
      return steps[done] ? callTool(steps[done]!.name, { purpose: "Do it", ...steps[done]!.args }) : say(final(request) ? "Later." : "READY");
    };
    for (const made of [{ name: "ox_schedule_create", args: { name: "The export", prompt: step, request: said, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished", asked } }, start({ then: step, promised: true, asked })]) {
      const chat = await newChat(f), from = mac.commands.length, state = async () => { const all = await lists(f); return [...all.followUps, ...all.schedules as unknown as Own[]].find(row => row.id === id)?.state; };
      mac.idle = 600; mac.text = "Step one is done.\nann@mac ~ % ";
      mac.before = () => { if (mac.commands.at(-1)!.op === "open_app") { mac.idle = 0; setTimeout(() => mac.send({ type: "local-input" }), 20); } };
      const id = parsed((await turn(f, model, chat, [made], [], said)).results[0]!).id as string;
      await run(f, id);
      await f.until(async () => [mac.commands.slice(from).some(command => command.op === "open_app"), model.active], value => value[0] === true && value[1] === 1);
      await f.json(`/api/conversations/${chat}/stop`, "POST", {});
      model.release();
      mac.before = undefined;
      expect([made.name, await f.until(state, value => value !== "running")]).toEqual([made.name, made.name === "ox_schedule_create" ? "paused" : "completed"]);
      mac.idle = 600;
      await Bun.sleep(2_500);
      expect(mac.commands.slice(from).filter(command => command.op === "act")).toEqual([]);
    }
  }, desk, alone);
}, 90_000);

test("QFU-26 a last step nobody named word for word doesn't take the Mac from someone who is using it: it says so once, goes on once they have left, and its card is still there when they come back", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), news = "The export is done. I'll tell Ann once you're away from the Mac.";
    const final = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user"), open: Step = { name: "ox_computer_open_app", args: { app: "Messages" } };
    // What showed it is gone by the time they leave, so it isn't looked for again.
    const send: Step[] = [open, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "The export is done" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: "Send \"The export is done\" to Ann" } }];
    send.push(...send.slice(1));
    let refused = "", left = false;
    model.plan = request => {
      const done = sinceUser(request), away = left, steps = lastUser(request).includes("quiet follow-through check") ? [background, script("return await ox.schedule.complete({ purpose: \"Condition met\" });")] : final(request) ? away ? send : [open] : undefined;
      if (!steps) return undefined;
      if (final(request) && !away && done.length) refused = textOf(done[0]!.content);
      return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : say(final(request) ? away ? "I told Ann." : news : "READY");
    };
    mac.idle = 0; mac.text = "The export has finished.";
    const id = parsed((await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "The export", prompt: "Tell Ann in Messages that the export is done.", request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished" } }]))[0]!).id as string;
    await run(f, id);
    const told = async () => JSON.stringify((await view(f, chat)).messages).split(news).length - 1;
    expect(await f.until(told, count => count > 0)).toBe(1);
    expect(refused).toContain("Someone is using");
    mac.text = "ann@mac ~ % ";
    await f.until(async () => (await lists(f) as unknown as { schedules: Own[] }).schedules.find(row => row.id === id)!.state, value => value === "active");
    await run(f, id);
    await Bun.sleep(3_000);
    expect([await told(), mac.did("open_app", "act"), lines(await view(f, chat))]).toEqual([1, [], []]);
    mac.idle = 600; left = true;
    const card = (await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt;
    expect(card?.prompt).toContain("Send \"The export is done\" to Ann");
    // They are back, and it is for them to answer. What they typed there meanwhile isn't what the card said, so it isn't sent: it looks again and asks again.
    mac.idle = 0; mac.send({ type: "local-input" }); mac.draft = "Half a message to someone else";
    await Bun.sleep(1_000);
    expect((await view(f, chat)).pendingPrompt?.id).toBe(card.id);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Approve once" });
    const again = (await f.until(() => view(f, chat), value => !!value.pendingPrompt && value.pendingPrompt.id !== card.id)).pendingPrompt;
    expect(mac.did("act").map(command => command.text ?? command.key)).toEqual(["The export is done", "The export is done"]);
    // Only the mouse was used now.
    mac.send({ type: "local-input" });
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.id, answer: "Approve once" });
    expect(await f.until(async () => (await lists(f) as unknown as { schedules: Own[] }).schedules.find(row => row.id === id)!.state, value => value === "completed")).toBe("completed");
    expect(mac.did("act").map(command => command.text ?? command.key)).toEqual(["The export is done", "The export is done", "Enter"]);
  }, desk, alone);
}, 90_000);

test("QFU-27 a last step nobody named word for word: a refused step is still to be done after a look behind their work, only a refused look isn't, what is half done isn't repeated, and whoever unlocks the Mac may be there to use it", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), final = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user");
    const front: Step = { name: "ox_computer_observe", args: { screenshot: false } }, open: Step = { name: "ox_computer_open_app", args: { app: "Messages" } }, type: Step = { name: "ox_computer_act", args: { action: "type", text: "The export is done" } };
    const made = async (chat: number) => parsed((await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "The export", prompt: "Tell Ann in Messages that the export is done.", request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "In the Terminal window Export, the export has finished" } }]))[0]!).id as string;
    let last: Step[] = [], finals = 0;
    model.plan = request => {
      const done = sinceUser(request), steps = lastUser(request).includes("quiet follow-through check") ? [background, script("return await ox.schedule.complete({ purpose: \"Condition met\" });")] : final(request) ? last : undefined;
      if (!steps) return undefined;
      if (final(request) && !done.length) finals++;
      return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : say(final(request) ? "The export is done." : "READY");
    };
    const state = async (id: string) => (await lists(f) as unknown as { schedules: Own[] }).schedules.find(row => row.id === id)!.state;
    const tried = async (steps: Step[], idle: number) => { last = steps; finals = 0; mac.idle = idle; mac.draft = ""; mac.text = "The export has finished."; const chat = await newChat(f), id = await made(chat); await run(f, id); await f.until(async () => finals, value => value > 0); return { chat, id }; };
    // It opens Messages, is refused, and then reads a window behind their work: Ann still has to be told.
    const refused = await tried([open, background], 0);
    await Bun.sleep(1_500);
    expect([await state(refused.id), mac.did("open_app").length]).not.toContain("completed");
    await f.json(`/api/schedules/${refused.id}`, "PUT", { enabled: false });
    // Only its look at the screen was refused, and then it had nothing to do there: that is said once.
    const looked = await tried([front], 0);
    expect(await f.until(() => state(looked.id), value => value === "completed")).toBe("completed");
    await Bun.sleep(1_000);
    expect(finals).toBe(1);
    // The text is typed when they come back: another try would type it again.
    mac.before = () => { if (mac.commands.at(-1)!.action === "type") setTimeout(() => { mac.idle = 0; mac.send({ type: "local-input" }); }, 60); };
    const half = await tried([open, front, type, background, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: "Send it to Ann" } }], 600);
    expect((await f.until(async () => lines(await view(f, half.chat)), value => value.length > 0)).map(item => [item.kind, item.reason])).toEqual([["failed", "typed"]]);
    mac.before = undefined; mac.idle = 600;
    await Bun.sleep(1_500);
    expect([await state(half.id), finals, mac.draft]).toEqual(["completed", 1, "The export is done"]);
    // The same after a click, which may have changed something: they hear that part of it may be done.
    mac.before = () => { if (mac.commands.at(-1)!.action === "click") setTimeout(() => { mac.idle = 0; mac.send({ type: "local-input" }); }, 60); };
    const part = await tried([open, front, { name: "ox_computer_act", args: { action: "click", target: { x: 0.4, y: 0.4 } } }, background, type], 600);
    expect((await f.until(async () => lines(await view(f, part.chat)), value => value.length > 0)).map(item => [item.kind, item.reason])).toEqual([["failed", "partway"]]);
    mac.before = undefined; mac.idle = 600;
    await Bun.sleep(1_500);
    expect([await state(part.id), finals, mac.did("act").filter(command => command.action === "click").length, mac.draft]).toEqual(["completed", 1, 1, ""]);
    // The Mac locks as they leave, right after it was seen. They unlock it for themselves while its card waits: the step lets them have it.
    mac.before = () => { if (mac.commands.at(-1)!.op === "look") setTimeout(() => mac.status(true, false), 20); };
    const opened = mac.did("open_app").length, locked = await tried([open], 600);
    expect((await f.until(() => view(f, locked.chat), value => !!value.pendingPrompt)).pendingPrompt?.prompt).toContain("Unlock");
    mac.before = undefined;
    mac.idle = 0; mac.send({ type: "local-input" }); mac.status(false, false);
    await f.until(() => view(f, locked.chat), value => !value.pendingPrompt && !value.busy);
    await Bun.sleep(500);
    expect([mac.did("open_app").length, await state(locked.id)]).not.toContain("completed");
    expect(mac.did("open_app")).toHaveLength(opened);
    // They leave and lock it again: it has asked once, so it waits without a word until the Mac is both open and free.
    await f.until(() => state(locked.id), value => value === "active");
    const before = finals;
    mac.idle = 600; mac.status(true, false);
    await f.until(async () => f.host.computer!.desktop.locked, value => value);
    await run(f, locked.id);
    await Bun.sleep(2_500);
    expect([finals, (await view(f, locked.chat)).pendingPrompt ?? null, lines(await view(f, locked.chat))]).toEqual([before, null, []]);
    mac.status(false, false);
    expect(await f.until(() => state(locked.id), value => value === "completed")).toBe("completed");
    expect(mac.did("open_app")).toHaveLength(opened + 1);
  }, desk, alone);
}, 120_000);

test("QFU-28 a session in another tab of the terminal is seen once nobody is using the computer, and the tab they had comes back; a last step is typed where it belongs", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on with step two", away: Step = { name: "ox_computer_open_app", args: { app: "Terminal" } };
    // Two sessions as tabs of one window. Only the one shown can be read.
    const tabs = [{ title: "Notes", text: "Writing notes.\nann@mac ~ % " }, { title: "Build", text: "Step one is done.\nann@mac ~ % " }];
    let shown = 0, touched = false;
    const show = (index: number) => { tabs[shown]!.text = mac.text; shown = index; mac.text = tabs[index]!.text; mac.window = tabs[index]!.title; };
    mac.text = tabs[0]!.text; mac.window = "Notes";
    mac.before = () => {
      const command = mac.commands.at(-1)!;
      if (command.op !== "act" || !/^ControlOrMeta\+Shift\+[[\]]$/.test(command.key ?? "")) return;
      show((shown + (command.key!.endsWith("]") ? 1 : tabs.length - 1)) % tabs.length);
      if (touched) setTimeout(() => { mac.idle = 0; mac.send({ type: "local-input" }); }, 60);
    };
    const keys = () => mac.did("act").map(command => command.text ?? command.key), tab = (at: number): Step => ({ name: "ox_computer_observe", args: { screenshot: false, tab: at } });
    const id = parsed((await turn(f, model, chat, [start({ lookFor: "In the Terminal tab Build, step one is done", then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once step one is done, type “${line}”.`)).results[0]!).id as string;
    // While they work, the tab they have in front is all it reads, and nothing is pressed.
    mac.idle = 0;
    const seen = looks(model, [{ name: "ox_computer_observe", args: { app: "Terminal" } }, away, tab(1)]);
    await run(f, id);
    await f.until(async () => seen.results.length, value => value === 3);
    expect(parsed(seen.results[0]!).window.title).toBe("Notes");
    expect([seen.results.slice(1).every(result => /using/.test(result)), mac.did("open_app", "observe", "act")]).toEqual([true, []]);
    await f.until(() => ownOf(f, id), row => row.state !== "running");
    // Someone comes as the other tab is shown: not one more key.
    mac.idle = 600; touched = true;
    seen.results = [];
    await run(f, id);
    await f.until(async () => seen.results.length, value => value === 3);
    expect([/came back/.test(seen.results[2]!), keys()]).toEqual([true, ["ControlOrMeta+Shift+]"]]);
    await f.until(() => ownOf(f, id), row => row.state !== "running");
    touched = false; show(0); mac.idle = 600;
    // They have left: it reads the other tab and goes back to theirs at once. Then the line is typed in the tab it is for. The same for a task of theirs.
    const task = parsed((await ask(f, model, await newChat(f), [{ name: "ox_schedule_create", args: { name: "Step two", prompt: `In Terminal, type: ${words}`, request: words, frequency: "interval", intervalSeconds: 60, conversation: "current",
      condition: "In the Terminal tab Build, step one is done", asked: { app: "Terminal", text: words, key: "Enter" } } }]))[0]!).id as string;
    for (const [kind, text, state] of [[id, line, async () => { const row = await ownOf(f, id); return !row.watching && row.lastOutcome; }],
      [task, words, async () => (await lists(f) as unknown as { schedules: Own[] }).schedules.find(row => row.id === task)!.state]] as const) {
      show(0);
      tabs[1]!.text = "Step one is done.\nann@mac ~ % ";
      const before = keys().length, check = (request: { messages: Wire[] }) => looking(request) || lastUser(request).includes("quiet follow-through check"), last = (request: { messages: Wire[] }) => finishing(request) || lastUser(request).includes("Follow-through: do this now");
      const met = kind === id ? finish(true, "Step one is done.") : script("return await ox.schedule.complete({ purpose: \"Condition met\" });");
      let read = "", after: unknown[] = [];
      model.plan = request => {
        const done = sinceUser(request), steps = check(request) ? [away, tab(1), met] : last(request) ? [away, { name: "ox_computer_observe", args: { screenshot: false } }, tab(1), ...typing(text).slice(2)] : undefined;
        if (!steps) return undefined;
        if (check(request) && done.length === 2) { read = textOf(done[1]!.content); after = [shown, keys().slice(before)]; }
        return steps[done.length] ? callTool(steps[done.length]!.name, { purpose: "Do it", ...steps[done.length]!.args }) : say(check(request) ? "READY" : "Done.");
      };
      await run(f, kind);
      expect(["succeeded", "completed"]).toContain(await f.until(state, value => value === "succeeded" || value === "completed") as string);
      expect([after, parsed(read).window.title, parsed(read).elements[0].value.includes("Step one is done.")]).toEqual([[0, ["ControlOrMeta+Shift+]", "ControlOrMeta+Shift+["]], "Build", true]);
      const at = shown;
      show(at);
      expect([keys().slice(before + 2), at, tabs[1]!.text.includes(text), tabs[0]!.text.includes(text)]).toEqual([["ControlOrMeta+Shift+]", text, "Enter"], 1, true, false]);
    }
    expect((await view(f, chat)).pendingPrompt ?? null).toBeNull();
    // What the person asks for directly shows a tab with its key, and an app without tabs has none to show.
    const other = await newChat(f), [, refused] = await ask(f, model, other, [away, tab(1)]);
    expect(refused).toContain("ox.computer.act");
  }, desk, alone);
}, 90_000);

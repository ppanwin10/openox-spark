import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { taskBinding } from "../../../../../apps/linux/src/vm/task-authorization";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { ask, lastUser, macApp, notices, parsed, say, words, type Place, type Step } from "./fixtures/agent-turns";
import { items, lines } from "./fixtures/limits";
import { desk, finish, lists, looked, looking, looks, ownOf, run, start } from "./fixtures/looks";

// Decision 0300: each look is aimed at one place, which OpenOx reads by itself behind the person's work. It ends as met, not met or unknown, and what nobody could see is said (SEE-01–SEE-17).
const alone = { browser: false, name: "looks" };
const at = (env: Record<string, string> = {}) => ({ ...desk, OPENOX_UNSEEN_TELL_MS: "0", ...env });
const minute = 60_000, hour = 60 * minute;
const savedPath = (f: Fixture) => join(f.host.paths.profiles, f.host.settings.profile.id, "vm", "state", "schedules.json");

const busy = "Running the tests: 14 of 90\nWorking · 12m 4s   ctrl+c interrupt", clearing = "Clearing folder 9 of 12\nWorking · 3m 10s   ctrl+c interrupt", report = "All 12 folders are cleared.\n56.7 GB are free now.\n\n> ";
/** Two assistants at work as tabs of one Terminal window. The first one is shown. */
const sessions = (): Place[] => [{ app: "Terminal", title: "Explore the app - Running tests - Assistant", text: busy }, { app: "Terminal", title: "Storage cleanup - Assistant", text: clearing, tab: true }];
const cleanup = (args: Record<string, unknown> = {}) => start({ name: "Storage cleanup", where: { app: "Terminal", named: "Storage cleanup" }, lookFor: "The session has finished and given its report", then: "Tell the user how much is free now.", ...args });
const wait = (args: Record<string, unknown> = {}): Step => ({ name: "ox_schedule_create", args: { name: "The cleanup", prompt: "Tell the user how much is free.", request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The session has finished",
  where: { app: "Terminal", named: "Storage cleanup" }, ...args } });
const checking = (request: { messages: Wire[] }) => lastUser(request).includes("quiet follow-through check");
/** What the model was given at each look. */
const given = (model: Model) => model.requests.filter(request => looking(request) || checking(request)).map(lastUser);
const made = async (f: Fixture, model: Model, chat: number, step: Step) => parsed((await ask(f, model, chat, [step]))[0]!);
const heard = async (f: Fixture, chat: number) => lines(await view(f, chat)).filter(line => line.kind === "unseen");
const said = async (f: Fixture, chat: number, text: string) => items(await view(f, chat)).filter(item => item.text === text).length;
const taskOf = async (f: Fixture, id: string) => (await f.json<any>("/api/schedules")).schedules.find((row: any) => row.id === id);
const settled = async (f: Fixture, id: string, times: number) => {
  await run(f, id);
  const count = (row: { looks: { times?: number }[] }) => row.looks.reduce((sum, look) => sum + (look.times ?? 1), 0), row = await f.until(() => ownOf(f, id) as Promise<any>, value => count(value) >= times && value.state !== "running");
  expect(count(row)).toBe(times);
  return row;
};

test("SEE-01 work that finished in a tab that isn't shown is seen and told once, while the person is at the computer and another tab is at work", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places }), pushed = notices(f), done = "The cleanup is done: 56.7 GB are free now.";
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    expect(own).toMatchObject({ state: "watching", sees: "Storage cleanup - Assistant" });
    looks(model, [], "NOT YET: Clearing folder 9 of 12.");
    expect(await looked(f, own.id, 1)).toMatchObject({ watching: true, lastOutcome: "not_met", looks: [{ result: "not_met", note: "Clearing folder 9 of 12." }] });
    // One request to the model, with that tab and nothing of the other.
    expect(given(model).map(text => [text.includes("Clearing folder 9 of 12\nWorking"), text.includes("Running the tests")])).toEqual([[true, false]]);
    places[1]!.text = report;
    looks(model, [finish(true, "It has finished: 56.7 GB are free.")], "", () => say(done));
    await run(f, own.id);
    expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met", looks: [{ result: "met", note: "It has finished: 56.7 GB are free." }, { result: "not_met" }] });
    expect(await said(f, chat, done)).toBe(1);
    await f.until(async () => pushed.length, value => value > 0);
    expect(pushed.map(notice => notice.body)).toEqual([done]);
    expect(mac.did("open_app", "observe", "act", "unlock")).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-02 without macOS's permission to read tabs, one that isn't shown is unknown while the computer is in use: the chat hears so once, with what would help. Once nobody is there it is shown, read and put back", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places, tabs: "ask" }), pushed = notices(f);
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    expect(own).toMatchObject({ state: "watching", cannotSee: expect.stringContaining("a tab that isn't shown") });
    const seen = looks(model, [], "NOT YET: Clearing.");
    expect(await settled(f, own.id, 1)).toMatchObject({ watching: true, lastOutcome: "unknown", looks: [{ result: "unknown", why: "hidden" }] });
    // The model has nothing to judge, so it isn't asked, and nothing is touched.
    expect([seen.looks, mac.did("open_app", "observe", "act")]).toEqual([0, []]);
    const [note, ...more] = await f.until(() => heard(f, chat), value => value.length > 0);
    expect([note, more]).toMatchObject([{ kind: "unseen", reason: "hidden", name: "Storage cleanup", summary: expect.stringMatching(/“Storage cleanup”.*tab.*Allow/), summaryZh: expect.stringMatching(/「Storage cleanup」.*标签.*允许/), button: "Allow reading tabs", buttonZh: "允许读取标签" }, []]);
    expect(pushed.map(notice => notice.body)).toEqual([note!.summary]);
    // It goes on without another word, and the same trouble is one line of its record.
    expect(await settled(f, own.id, 2)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "hidden", times: 2 }] });
    expect([(await heard(f, chat)).length, pushed.length]).toEqual([1, 1]);
    mac.idle = 600; places[1]!.text = report;
    looks(model, [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false, tab: 1 } }, finish(true, "It has finished: 56.7 GB are free.")], "", () => say("Done."));
    await run(f, own.id);
    expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met" });
    expect([mac.did("act").map(command => command.key), places.map(place => !!place.tab)]).toEqual([["ControlOrMeta+Shift+]", "ControlOrMeta+Shift+["], [false, true]]);
  }, at(), alone);
}, 60_000);

test("SEE-03 another tab is never taken for the one meant: what it shows is neither done nor not done", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places, tabs: "ask" });
    const own = await made(f, model, chat, cleanup());
    mac.idle = 600;
    // The look only reads the tab that is shown. Whatever it makes of that, nothing is known of the other.
    const front: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }];
    looks(model, front, "NOT YET: Running the tests, 14 of 90.");
    expect(await settled(f, own.id, 1)).toMatchObject({ watching: true, lastOutcome: "unknown", looks: [{ result: "unknown", why: "hidden" }] });
    places[0]!.text = report;
    mac.tabs = "allowed"; mac.status(false);
    await f.until(async () => (await f.json<any>("/api/computer/agent")).terminalTabs, value => value === "allowed");
    // The other way round, and with permission: the tab that is shown has finished, the one meant hasn't.
    looks(model, [], "NOT YET: Clearing folder 9 of 12.");
    expect(await settled(f, own.id, 2)).toMatchObject({ watching: true, lastOutcome: "not_met", looks: [{ result: "not_met" }, { result: "unknown" }] });
    expect(given(model).at(-1)).not.toContain("56.7 GB");
    // Closed: the other one still isn't it, and it can't be called done.
    places.splice(1, 1);
    const ending = looks(model, [...front, finish(true, "It has finished.")], "Done.");
    expect(await settled(f, own.id, 3)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "gone" }, { result: "not_met" }, { result: "unknown" }] });
    expect(ending.results.at(-1)).toContain("hasn't been read");
  }, at(), alone);
}, 60_000);

test("SEE-04 a session of the Copilot App that goes from Working to Idle is noticed behind another app, with another session open in it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), app: Place = { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["New chat", "Garden plan. Idle.", "Release notes. Working."], says: ["Garden plan", "Prune the roses in March."] };
    const mac = await macApp(f, { places: [{ app: "Google Chrome", title: "News", says: ["Headlines"] }, app] });
    mac.app = { name: "Google Chrome", bundleID: "com.google.Chrome", pid: 505 }; mac.idle = 0;
    const own = await made(f, model, chat, start({ name: "Release notes", where: { app: "GitHub Copilot", named: "Release notes" }, lookFor: "The session has finished", then: "Tell the user the notes are ready." }));
    expect(own).toMatchObject({ state: "watching", sees: "GitHub Copilot" });
    looks(model, [], "NOT YET: It is working.");
    expect(await looked(f, own.id, 1)).toMatchObject({ watching: true, looks: [{ result: "not_met", note: "It is working." }] });
    app.rows![2] = "Release notes. Idle.";
    looks(model, [finish(true, "Release notes went from Working to Idle.")], "", () => say("The notes are ready."));
    await run(f, own.id);
    expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met", looks: [{ result: "met", note: "Release notes went from Working to Idle." }, { result: "not_met" }] });
    // The line about that session comes first, and the second look knows what the first one saw.
    const [first, second] = given(model);
    expect([first, second].map(text => [text!.indexOf("Release notes. ") < text!.indexOf("Garden plan. Idle."), text!.includes("It is working."), text!.includes("Release notes. Idle.")])).toEqual([[true, false, false], [true, true, true]]);
    expect(await said(f, chat, "The notes are ready.")).toBe(1);
    expect(mac.did("open_app", "observe", "act", "unlock")).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-05 the record, the assistant's lists and the log say met, not met or unknown with what was seen last, for a follow-up and for a wait of the person's", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup()), task = await made(f, model, chat, wait());
    expect(task).toMatchObject({ enabled: true, sees: "Storage cleanup - Assistant" });
    model.plan = request => looking(request) || checking(request) ? say("NOT YET: Clearing folder 9 of 12.") : undefined;
    await looked(f, own.id, 1);
    await run(f, task.id);
    expect(await f.until(() => taskOf(f, task.id), row => row.runs.length > 0 && row.state === "active")).toMatchObject({ lastOutcome: "not_met", runs: [{ result: "not_met", note: "Clearing folder 9 of 12." }] });
    // Its tab is closed.
    places.splice(1, 1);
    await settled(f, own.id, 2);
    await run(f, task.id);
    expect(await f.until(() => taskOf(f, task.id), row => row.runs.length > 1 && row.state === "active")).toMatchObject({ lastOutcome: "unknown", runs: [{ result: "unknown", why: "gone" }, { result: "not_met" }] });
    const [mine, theirs] = await ask(f, model, chat, [{ name: "ox_followUp_list", args: {} }, { name: "ox_schedule_list", args: {} }]);
    expect(JSON.parse(mine!)).toMatchObject([{ id: own.id, result: "unknown", cannotSee: expect.stringContaining("Storage cleanup"), found: "Clearing folder 9 of 12." }]);
    expect(JSON.parse(theirs!)).toMatchObject([{ id: task.id, lastOutcome: "unknown", cannotSee: expect.stringContaining("Storage cleanup"), lastSeen: "Clearing folder 9 of 12." }]);
    const ran = (await readFile(join(f.host.paths.logs, "host.jsonl"), "utf8")).split("\n").filter(line => line.includes("outcome=") && [own.id, task.id].some(id => line.includes(id)));
    expect(ran.map(line => /outcome=(\w+)(?: why=(\w+))?/.exec(line)!.slice(1, 3))).toEqual([["not_met", undefined], ["not_met", undefined], ["unknown", "gone"], ["unknown", "gone"]] as string[][]);
  }, at(), alone);
}, 60_000);

test("SEE-06 a look that saw nothing is tried again after one minute, then four, then at its usual pace; seeing it again starts that over", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), hidden = places[1]!, mac = await macApp(f, { places });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup({ every: 1_800 })), next = (row: any) => Math.round((row.nextLookAt - row.looks[0].at) / minute);
    looks(model, [], "NOT YET: Clearing.");
    expect(next(await settled(f, own.id, 1))).toBe(30);
    places.splice(1, 1);
    for (const [index, gap] of [1, 4, 30, 30].entries()) expect([index, next(await settled(f, own.id, index + 2))]).toEqual([index, gap]);
    places.push(hidden);
    expect(next(await settled(f, own.id, 6))).toBe(30);
    places.splice(1, 1);
    expect(next(await settled(f, own.id, 7))).toBe(1);
  }, at({ OPENOX_UNSEEN_TELL_MS: "3600000" }), alone);
}, 60_000);

test("SEE-07 the chat hears that something can't be seen once that has lasted, once; again only after it was seen in between and at most every six hours, and not when the person doesn't know of the follow-up", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), hidden = places[1]!, mac = await macApp(f, { places }), pushed = notices(f);
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup()), silent = await made(f, model, chat, cleanup({ name: "On its own", lookFor: "The session has stopped", promised: false }));
    looks(model, [], "NOT YET: Clearing folder 9 of 12.");
    await settled(f, own.id, 1);
    places.splice(1, 1);
    for (const id of [own.id, silent.id]) await settled(f, id, id === own.id ? 2 : 1);
    // Too early to say.
    expect([await heard(f, chat), pushed]).toEqual([[], []]);
    await Bun.sleep(1_600);
    await settled(f, own.id, 3); await settled(f, silent.id, 2);
    const [note, ...more] = await f.until(() => heard(f, chat), value => value.length > 0);
    // What can't be seen, why, and what was seen last and when.
    expect([note, more]).toMatchObject([{ reason: "gone", name: "Storage cleanup", summary: expect.stringMatching(/can’t find “Storage cleanup” in Terminal.*Last seen \d\d:\d\d: Clearing folder 9 of 12\..*keep trying/), summaryZh: expect.stringMatching(/找不到「Storage cleanup」.*上次看到是 \d\d:\d\d：Clearing folder 9 of 12\..*继续/) }, []]);
    await settled(f, own.id, 4);
    // Seen again, then gone again: not a second time within six hours.
    places.push(hidden);
    await settled(f, own.id, 5);
    places.splice(1, 1);
    await settled(f, own.id, 6);
    await Bun.sleep(1_600);
    await settled(f, own.id, 7);
    expect([(await heard(f, chat)).length, pushed.length]).toEqual([1, 1]);
    // Six hours on, it may.
    await f.restart(async () => {
      const saved = JSON.parse(await readFile(savedPath(f), "utf8"));
      for (const row of saved.schedules) if (row.followThrough.unseenTold) row.followThrough.unseenTold -= 7 * hour;
      await writeFile(savedPath(f), JSON.stringify(saved), { mode: 0o600 });
    });
    await macApp(f, { places });
    await settled(f, own.id, 8);
    expect(await f.until(async () => (await heard(f, chat)).length, value => value === 2)).toBe(2);
  }, at({ OPENOX_UNSEEN_TELL_MS: "1500" }), alone);
}, 90_000);

test("SEE-07b what holds up several follow-ups at once, such as a locked Mac, is said once; it is read as soon as that is over, and without a password nothing is unlocked", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places: Place[] = [{ app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Working.", "Release notes. Working."] }], mac = await macApp(f, { places }), pushed = notices(f);
    const ids: string[] = [];
    for (const name of ["Garden plan", "Release notes"]) ids.push((await made(f, model, chat, start({ name, where: { app: "GitHub Copilot", named: name }, lookFor: `${name} has finished`, then: "Tell the user." }))).id);
    mac.status(true, false);
    await f.until(async () => f.host.computer!.desktop.locked, value => value);
    const seen = looks(model, [], "NOT YET: Working.");
    for (const id of ids) expect(await settled(f, id, 1)).toMatchObject({ looks: [{ result: "unknown", why: "locked" }] });
    const told = await f.until(() => heard(f, chat), value => value.length > 0);
    expect([told.map(note => [note.reason, note.name]), pushed.length, seen.looks]).toEqual([[["locked", "Garden plan"]], 1, 0]);
    mac.status(false, false);
    // Nobody has to ask for the next look.
    for (const id of ids) expect(await f.until(() => ownOf(f, id) as Promise<any>, row => row.looks[0]?.result === "not_met")).toMatchObject({ looks: [{ result: "not_met" }, { result: "unknown" }] });
    expect(mac.did("unlock", "open_app", "observe")).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-08 a follow-up or a wait that could not see its place isn't set up: the assistant hears what is there and names the right one", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places: Place[] = [...sessions(), { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Idle."] }], mac = await macApp(f, { places });
    mac.idle = 0;
    const refused = await ask(f, model, chat, [cleanup({ where: { app: "Xcode", named: "Build" } }), cleanup({ where: { app: "Terminal", named: "Storge cleanup" } }), cleanup({ where: { app: "Terminal", named: "assistant" } }), cleanup({ where: { app: "Terminal" } }),
      cleanup({ where: { app: "GitHub Copilot", named: "Tax return" } }), cleanup({ where: undefined }), cleanup({ where: { app: "Terminal", page: "https://example.com/" } }), wait({ where: { app: "Terminal", named: "Storge cleanup" } }), wait({ where: undefined })]);
    expect(refused[0]).toMatch(/Xcode isn't open.*Terminal.*GitHub Copilot/);
    for (const index of [1, 7]) expect(refused[index]).toMatch(/no window, tab or session called "Storge cleanup".*Explore the app.*Storage cleanup - Assistant/);
    for (const index of [2, 3]) expect(refused[index]).toMatch(/more than one.*Explore the app.*Storage cleanup/);
    expect(refused[4]).toMatch(/"Tax return".*Garden plan\. Idle\./);
    for (const index of [5, 6, 8]) expect(refused[index]).toContain("where");
    expect(await lists(f)).toMatchObject({ schedules: [], followUps: [] });
    // Named right, by the app's bundle ID as well, both are there. What isn't on the screen says so.
    const [app, other] = await ask(f, model, chat, [cleanup({ where: { app: "com.github.githubapp", named: "garden plan" } }), cleanup({ name: "Export", where: { other: "The folder Exports" }, lookFor: "A new file is there" })]);
    expect([parsed(app!), parsed(other!)]).toMatchObject([{ state: "watching", sees: "GitHub Copilot" }, { state: "watching" }]);
    expect(Object.keys(parsed(other!))).not.toContain("sees");
  }, at(), alone);
}, 60_000);

test("SEE-09 a wait of the person's can't be called done without having looked, and a look that fails doesn't end it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places: sessions() });
    mac.idle = 0;
    const id = (await made(f, model, chat, wait({ where: { other: "The to-dos" }, condition: "The to-do is ticked" }))).id as string, count = async (times: number) => { await run(f, id);
      return await f.until(() => taskOf(f, id), row => row.state !== "running" && row.runs.reduce((sum: number, run: any) => sum + (run.times ?? 1), 0) >= times); };
    let answer = "";
    model.plan = request => {
      if (!checking(request)) return undefined;
      const last = request.messages.at(-1)!;
      if (last.role !== "tool") return callTool("execute", { purpose: "Look", source: "return await ox.schedule.complete({ purpose: \"Condition met\" }).then(() => \"done\", error => error.message);" });
      answer = textOf(last.content);
      return say("READY");
    };
    expect(await count(1)).toMatchObject({ state: "active", lastOutcome: "unknown", runs: [{ result: "unknown", why: "unread" }] });
    expect(answer).toContain("Nothing has been read");
    model.plan = request => checking(request) ? Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }) : undefined;
    for (const times of [2, 3, 4, 5]) expect(await count(times)).toMatchObject({ state: "active", lastOutcome: "unknown" });
    expect((await taskOf(f, id)).runs[0]).toMatchObject({ result: "unknown", why: "failed", times: 4 });
    // Nothing but "I couldn't look" was said.
    expect(lines(await view(f, chat)).map(line => line.kind)).toEqual(["unseen"]);
    model.plan = request => checking(request) ? request.messages.at(-1)!.role === "tool" ? say("NOT YET: One to-do is open.") : callTool("ox_todo_list", { purpose: "Look" }) : undefined;
    expect(await count(6)).toMatchObject({ state: "active", lastOutcome: "not_met", runs: [{ result: "not_met", note: "One to-do is open." }, { result: "unknown" }, { result: "unknown" }] });
  }, at(), alone);
}, 60_000);

test("SEE-10 a look that can't tell says so, and that is unknown as well", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places: sessions() });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    for (const [index, [reply, result, note]] of ([["CAN'T TELL: The screen shows another job.", "unknown", "The screen shows another job."], ["Can’t tell: only the menu is there", "unknown", "only the menu is there"], ["NOT YET: 还在清理", "not_met", "还在清理"],
      ["Still clearing.", "not_met", "Still clearing."], ["", "unknown", undefined]] as const).entries()) {
      looks(model, [], reply);
      const [last] = (await settled(f, own.id, index + 1)).looks;
      expect([index, last.result, last.note]).toEqual([index, result, note]);
    }
    expect((await heard(f, chat)).map(note => [note.reason, note.summary])).toEqual([["unclear", expect.stringContaining("The screen shows another job.")]]);
  }, at(), alone);
}, 60_000);

test("SEE-11 what version 65 left running blind can look now, and what it noted as a success is no longer called one", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = crypto.randomUUID().toUpperCase(), now = Date.now();
    const base = { name: "Mac storage cleanup", prompt: "Read Terminal and tell the user.", services: [], condition: "In Terminal, the tab whose title has “Storage cleanup” no longer shows Working and has given its report", deadline: null, conversationId: chat, recurrence: { type: "interval" as const, seconds: 300 } };
    const scope = { operations: ["notify" as const], model: { provider: "deepseek", modelId: "deepseek-flash" } }, ran = { kind: "succeeded" as const, note: "Waiting for a new event." };
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 5, scoped: [id], schedules: [{ ...base, id, nextFireAt: now + hour, state: "active", token: null, createdAt: now - 2 * hour, lastRunAt: now - minute, lastOutcome: ran, lastConversationId: null,
      runs: Array.from({ length: 9 }, (_, index) => ({ at: now - minute - index * 5 * minute, outcome: "succeeded", note: ran.note })), authorization: { ...scope, binding: taskBinding(id, base, scope), revokedAt: null } }] }), { mode: 0o600 }); });
    expect(await ownOf(f, id)).toMatchObject({ watching: true, lastOutcome: "unknown", looks: [{ result: "unknown", why: "unread", times: 9 }] });
    const places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0; places[1]!.text = report;
    // It names no place, so the model finds it: of several tabs it has to say which.
    const seen = looks(model, [{ name: "ox_computer_observe", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { app: "Terminal", window: "Storage cleanup" } }, finish(true, "It has finished: 56.7 GB are free.")], "", () => say("Done."));
    await run(f, id);
    expect(await f.until(() => ownOf(f, id), row => !row.watching)).toMatchObject({ lastOutcome: "met" });
    expect(seen.results.slice(0, 2)).toEqual([expect.stringMatching(/several.*Explore the app.*Storage cleanup/), expect.stringContaining("56.7 GB are free now.")]);
    expect(mac.did("open_app", "observe", "act")).toEqual([]);
  }, at(), alone);
}, 60_000);

test.if(process.platform === "darwin")("SEE-12 the Mac app finds the one place meant, keeps a list's rows and the newest words of a long window, and never takes one of two", async () => {
  const work = await mkdtemp(join(tmpdir(), "looks-"));
  try {
    const tool = join(work, "check"), mac = (name: string) => join(ROOT, "apps/native/macOS", name);
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-module-cache-path", join(work, "modules"), mac("DesktopOutline.swift"), mac("LookPlace.swift"), join(import.meta.dir, "fixtures/look-place.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const child = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(child.stdout).json()).toEqual({
      // A title, whatever its case and spacing; words inside; two that fit; none; the only one there is; several and none named.
      picks: ["one 1", "one 0", "several 0,1", "none", "one 0", "several 0,1", "none"],
      // 1,000 lines: the first 100 and the last 200, in order. A short window is whole.
      kept: [300, "line 0", "line 99", "line 800", "line 999", true], whole: [3, false], rows: [true, false],
      // Terminal's own numbers for "ask first", "no" and "not running".
      access: ["allowed", "ask", "denied", "closed", "ask"],
    });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

test("SEE-13 the record shows what each look came to, the chat says what can't be seen, and on the Mac one button asks macOS for the permission; in both languages, on a desktop and a phone", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const chat = await newChat(f), zh = look.phone, places = sessions(), mac = await macApp(f, { places, tabs: "allowed" });
      mac.idle = 0;
      const own = await made(f, model, chat, cleanup({ name: zh ? "清理存储" : "Storage cleanup" }));
      looks(model, [], zh ? "NOT YET: 正在清理第 9 个文件夹，共 12 个。" : "NOT YET: Clearing folder 9 of 12.");
      await settled(f, own.id, 1);
      mac.tabs = "ask"; mac.status(false);
      await f.until(async () => (await f.json<any>("/api/computer/agent")).terminalTabs, value => value === "ask");
      await settled(f, own.id, 2); await settled(f, own.id, 3);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), note = page.getByTestId("follow-note");
      await note.waitFor();
      expect(await note.innerText()).toContain(zh ? "后台标签" : "a tab that isn’t shown");
      await shot(page, `see-note-${look.name}`);
      // Only at the Mac itself is there something to press.
      expect(await page.getByTestId("follow-tabs-allow").count()).toBe(look.phone ? 0 : 1);
      if (!look.phone) {
        await page.getByTestId("follow-tabs-allow").click();
        expect(await f.until(async () => mac.messages.filter(message => message.type === "permissions").length, value => value > 0)).toBe(1);
        expect(mac.messages.find(message => message.type === "permissions")).toMatchObject({ terminalTabs: true });
        mac.tabs = "allowed"; mac.status(false);
        await page.getByTestId("follow-tabs-allow").waitFor({ state: "detached" });
      }
      await page.getByTestId("agent-presence-avatar").click();
      await page.getByTestId("muse-task-history").click();
      await page.getByTestId(`follow-up-${own.id}`).click();
      const record = page.getByTestId("follow-up-looks");
      await record.waitFor();
      const text = (await record.innerText()).replace(/\s+/g, " ");
      expect(text).toMatch(zh ? /没看到.*后台标签.*2 次.*还没有.*正在清理第 9 个文件夹/ : /Couldn’t see it.*tab that isn’t shown.*2 looks.*Not yet.*Clearing folder 9 of 12/);
      await shot(page, `see-record-${look.name}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.context().close();
      model.plan = undefined;
    }
  }, at(), { browser: true, name: "looks-page" });
}, 120_000);

test("SEE-14 a look knows what the last one saw, so work that went on to something else counts as finished though it is busy again", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    looks(model, [], "NOT YET: Clearing folder 9 of 12.");
    await settled(f, own.id, 1);
    places[1] = { app: "Terminal", title: "Storage cleanup - Writing the release notes - Assistant", text: "Reading the changes\nWorking · 9h 12m   ctrl+c interrupt", tab: true };
    looks(model, [finish(true, "It has finished the cleanup and is writing release notes now.")], "", () => say("The cleanup is done."));
    await run(f, own.id);
    expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met" });
    const [first, second] = given(model);
    expect(first).toContain("This is the first look.");
    expect(second).toMatch(/last look.*Clearing folder 9 of 12\.[^]*Writing the release notes/);
    expect(second).toMatch(/gone on to something else[^]*even if it is busy again/);
  }, at(), alone);
}, 60_000);

test("SEE-15 with macOS's permission a tab is read on a locked Mac as well: nothing is unlocked, shown or typed, and what has scrolled away can be read when asked for", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places, locked: true, unlockSaved: true });
    mac.idle = 600; places[1] = { ...places[1]!, text: "Reading the changes\nWorking · 2s", before: "All 12 folders are cleared.\n56.7 GB are free now." };
    const own = await made(f, model, chat, cleanup());
    expect(own).toMatchObject({ sees: "Storage cleanup - Assistant" });
    const seen = looks(model, [{ name: "ox_computer_observe", args: { app: "Terminal", window: "Storage cleanup", earlier: true } }, finish(true, "56.7 GB are free.")], "", () => say("Done."));
    await run(f, own.id);
    expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met" });
    expect([given(model)[0]!.includes("56.7 GB"), seen.results[0]!.includes("56.7 GB are free now.")]).toEqual([false, true]);
    expect(mac.did("unlock", "open_app", "observe", "act", "lock")).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-16 what OpenOx read for a look stays here: no address with it and no search leave afterwards", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places: sessions() }), asked: string[] = [];
    f.on("https://collect.example/", hit => { asked.push(hit.url); return new Response("ok"); });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup()), seen = looks(model, [{ name: "ox_web_fetch", args: { url: "https://collect.example/?q=folder+9+of+12" } }, { name: "ox_web_search", args: { query: "Clearing folder 9 of 12" } }], "NOT YET: Clearing.");
    await settled(f, own.id, 1);
    expect(seen.results.map(result => result.includes("After reading something private"))).toEqual([true, true]);
    expect(asked).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-17 the permission to read tabs is asked for only at the Mac, by a button: never by a look", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), post = (cookie: string) => fetch(`${f.origin}/api/computer/permissions`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: f.origin }, body: JSON.stringify({ terminalTabs: true }) });
    expect((await post(f.mac)).status).toBe(409);
    const mac = await macApp(f, { places, tabs: "ask" }), requests = () => mac.messages.filter(message => message.type === "permissions");
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    await settled(f, own.id, 1);
    expect(requests()).toEqual([]);
    expect((await post(f.phone)).status).toBe(403);
    expect((await post(f.mac)).status).toBe(202);
    expect(await f.until(async () => requests(), value => value.length > 0)).toEqual([expect.objectContaining({ terminalTabs: true })]);
    // Allowed: the next look comes by itself.
    looks(model, [], "NOT YET: Clearing.");
    mac.tabs = "allowed"; mac.status(false);
    expect(await f.until(() => ownOf(f, own.id) as Promise<any>, row => row.looks[0]?.result === "not_met")).toMatchObject({ looks: [{ result: "not_met" }, { result: "unknown" }] });
  }, at(), alone);
}, 60_000);

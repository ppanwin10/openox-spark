import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { happenedNote, lastStep, unseenNote, whyUnseen, type Unseen, type Where } from "../../../../../apps/linux/src/vm/looks";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { FollowThroughRuns } from "../../../../../apps/linux/src/vm/follow-through";
import { ScheduleStore, type Schedule } from "../../../../../apps/linux/src/vm/schedules-store";
import { taskBinding } from "../../../../../apps/linux/src/vm/task-authorization";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { ask, lastUser, macApp, notices, parsed, say, sinceUser, turn, words, type Place, type Step } from "./fixtures/agent-turns";
import { lines, notes, read } from "./fixtures/limits";
import { desk, finish, finishing, lists, looked, looking, looks, ownOf, run, start, writing } from "./fixtures/looks";

// Decision 0300: each look is aimed at one place, which OpenOx reads by itself behind the person's work. It ends as met, not met or unknown, and what nobody could see is said (SEE-01–SEE-32).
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
const said = async (f: Fixture, chat: number, text: string) => read(await view(f, chat)).filter(words => words === text).length;
const taskOf = async (f: Fixture, id: string) => (await f.json<any>("/api/schedules")).schedules.find((row: any) => row.id === id);
/** It has ended, and its record says so. */
const over = (f: Fixture, id: string) => f.until(() => ownOf(f, id), row => !row.watching && row.looks[0]?.result === "met");
const settled = async (f: Fixture, id: string, times: number) => {
  // It looks by itself once macOS lets it. A look that is under way already is the one that was wanted.
  const asked = await f.api(`/api/schedules/${id}/run`, "POST");
  if (!asked.ok) expect(asked.status).toBe(409);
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
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met", looks: [{ result: "met", note: "It has finished: 56.7 GB are free." }, { result: "not_met" }] });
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
    expect(own).toMatchObject({ state: "watching", cannotSee: expect.stringMatching(/a tab of Terminal that isn't shown.*Settings › Host and connections/) });
    const seen = looks(model, [], "NOT YET: Clearing.");
    expect(await settled(f, own.id, 1)).toMatchObject({ watching: true, lastOutcome: "unknown", looks: [{ result: "unknown", why: "hidden" }] });
    // The model has nothing to judge, so it isn't asked, and nothing is touched.
    expect([seen.looks, mac.did("open_app", "observe", "act")]).toEqual([0, []]);
    const [note, ...more] = await f.until(() => heard(f, chat), value => value.length > 0);
    expect([note, more]).toMatchObject([{ kind: "unseen", reason: "hidden", name: "Storage cleanup", summary: expect.stringMatching(/^“Storage cleanup” is in a tab of Terminal that isn’t shown.*Let OpenOx read Terminal’s tabs/), summaryZh: expect.stringMatching(/^「Storage cleanup」在 Terminal 的后台标签里.*允许 OpenOx 读取/), button: "Allow reading tabs", buttonZh: "允许读取标签" }, []]);
    expect(pushed.map(notice => notice.body)).toEqual([note!.summary]);
    // It goes on without another word, and the same trouble is one line of its record.
    expect(await settled(f, own.id, 2)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "hidden", times: 2 }] });
    expect([(await heard(f, chat)).length, pushed.length]).toEqual([1, 1]);
    mac.idle = 600; places[1]!.text = report;
    looks(model, [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false, tab: 1 } }, finish(true, "It has finished: 56.7 GB are free.")], "", () => say("Done."));
    await run(f, own.id);
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met" });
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
    // Closed: the other one still isn't it, though it mentions the name, and it can't be called done.
    places.splice(1, 1); places[0]!.text = "The Storage cleanup session has reported.\nAll done.\n\n> ";
    const ending = looks(model, [...front, finish(true, "It has finished.")], "Done.");
    expect(await settled(f, own.id, 3)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "gone" }, { result: "not_met" }, { result: "unknown" }] });
    expect(ending.results.at(-1)).toContain("hasn't been read");
  }, at(), alone);
  // The name of a tab says that it is there, not what is in it; a row of a list tells the state of what it names.
  const runs = new FollowThroughRuns(), app = { name: "GitHub Copilot", bundleID: "com.github.githubapp" }, run = runs.begin(1, { schedule: "s", chat: 1, phase: "check", aimed: true, where: { app: "GitHub Copilot", named: "Garden plan" } });
  for (const [role, looked] of [["AXRadioButton", undefined], ["AXRow", true]] as const) { runs.saw(1, app, "GitHub Copilot", [{ role, label: "Garden plan. Idle." }]); expect([role, run.looked]).toEqual([role, looked]); }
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
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met", looks: [{ result: "met", note: "Release notes went from Working to Idle." }, { result: "not_met" }] });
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
    expect([note, more]).toMatchObject([{ reason: "gone", name: "Storage cleanup", summary: expect.stringMatching(/can’t find “Storage cleanup” in Terminal.*Last seen \{time\}: Clearing folder 9 of 12\..*keep trying/), summaryZh: expect.stringMatching(/找不到「Storage cleanup」.*上次看到是 \{time\}：Clearing folder 9 of 12\..*继续/), seenAt: expect.any(Number) }, []]);
    expect(pushed[0]!.body).toMatch(/Last seen \d\d:\d\d: Clearing/);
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
    const hoursLater = async () => {
      await f.restart(async () => {
        const saved = JSON.parse(await readFile(savedPath(f), "utf8"));
        for (const row of saved.schedules) if (row.followThrough.unseenTold) row.followThrough.unseenTold -= 7 * hour;
        await writeFile(savedPath(f), JSON.stringify(saved), { mode: 0o600 });
      });
      await macApp(f, { places });
    };
    await hoursLater();
    await settled(f, own.id, 8);
    expect(await f.until(async () => (await heard(f, chat)).length, value => value === 2)).toBe(2);
    // Hours after that nobody has seen it yet, which they know.
    await hoursLater();
    await settled(f, own.id, 9);
    await Bun.sleep(300);
    expect(await heard(f, chat)).toHaveLength(2);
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
    // The second one kept quiet about the lock. When its own session goes, that is said.
    mac.idle = 0; mac.status(true, false);
    await f.until(async () => f.host.computer!.desktop.locked, value => value);
    for (const id of ids) await settled(f, id, 3);
    places[0]!.rows = ["Garden plan. Working."];
    mac.status(false, false);
    await f.until(() => ownOf(f, ids[1]!) as Promise<any>, row => row.looks[0]?.why === "gone");
    expect((await f.until(() => heard(f, chat), value => value.length > 1)).map(note => [note.reason, note.name])).toEqual([["locked", "Garden plan"], ["gone", "Release notes"]]);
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
    // The same words about two places are two follow-ups; about one, one.
    const twins = (await ask(f, model, chat, [cleanup(), cleanup({ where: { app: "Terminal", named: "Explore the app" } }), cleanup()])).map(result => parsed(result).id as string);
    expect([new Set(twins).size, twins[0] === twins[2]]).toEqual([2, true]);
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
    expect((await taskOf(f, id)).runs[0]).toMatchObject({ because: "The look failed: 400: bad request.", becauseZh: "没看成：400: bad request。" });
    // Nothing but "I couldn't look" was said, and never in a provider's own code.
    expect(lines(await view(f, chat)).map(line => [line.kind, line.summary, line.summaryZh])).toEqual([["unseen", "I couldn’t read “The to-dos”. I’ll keep trying.", "我没能读到「The to-dos」。我会继续试。"]]);
    const other = await newChat(f), failing = (await made(f, model, other, wait({ where: { other: "The to-dos" }, condition: "The to-do is ticked" }))).id as string;
    model.plan = request => checking(request) ? Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }) : undefined;
    await run(f, failing);
    expect((await f.until(async () => lines(await view(f, other)), said => said.length > 0)).map(line => [line.summary, line.summaryZh]))
      .toEqual([["I couldn’t look at “The to-dos”: 400: bad request. I’ll keep trying.", "这几次都没看成「The to-dos」：400: bad request。我会继续试。"]]);
    model.plan = request => checking(request) ? request.messages.at(-1)!.role === "tool" ? say("NOT YET: One to-do is open.") : callTool("ox_todo_list", { purpose: "Look" }) : undefined;
    expect(await count(6)).toMatchObject({ state: "active", lastOutcome: "not_met", runs: [{ result: "not_met", note: "One to-do is open." }, { result: "unknown" }, { result: "unknown" }] });
    // What keeps the model from answering is said in both languages.
    model.plan = request => checking(request) ? Response.json({ error: { message: "Incorrect API key provided: sk-123." } }, { status: 401 }) : undefined;
    const refused = (await count(7)).runs[0]!;
    expect([refused.because, refused.becauseZh, refused.note]).toEqual(["The look failed: the AI service didn’t accept the sign-in or key.", "没看成：AI 服务未能验证账号或密钥。", undefined]);
  }, at(), alone);
}, 60_000);

test("SEE-09b each kind of place counts as seen once it was really read: a file, a page at its address, a list; not another page, a page that fails or a file that isn't there", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), site = "https://status.example", own = async (where: object, name: string) => (await made(f, model, chat, cleanup({ name, where, lookFor: `${name} is ready` }))).id as string;
    const mac = await macApp(f, { locked: true });
    for (const [path, status] of [["/", 200], ["/export", 200], ["/other", 200], ["/broken", 503]] as const) f.on(site + path, () => new Response("Ready.", { status, headers: { "content-type": "text/plain" } }));
    f.on("https://elsewhere.example/export", () => new Response("Ready.", { headers: { "content-type": "text/plain" } }));
    await f.host.profile.writeFile("report.txt", "Ready.");
    const file = await own({ other: "The file /report.txt" }, "The report"), page = await own({ page: `${site}/export` }, "The export"), broken = await own({ page: `${site}/broken` }, "The status"), list = await own({ other: "The to-dos" }, "The list");
    const read = (path: string): Step => ({ name: "execute", args: { source: `return await ox.fs.read({ purpose: "Read", path: ${JSON.stringify(path)} }).then(file => file.text ?? "read", error => error.message);` } }), fetch = (url: string): Step => ({ name: "ox_web_fetch", args: { url } });
    for (const [index, [id, step, result]] of ([[file, read("/missing.txt"), "unknown"], [file, read("/report.txt"), "not_met"], [page, fetch("https://elsewhere.example/export"), "unknown"], [page, fetch(`${site}/export`), "not_met"],
      [page, fetch(`${site}/`), "unknown"], [broken, fetch(`${site}/broken`), "unknown"], [list, { name: "ox_todo_list", args: {} }, "not_met"]] as const).entries()) {
      const before = (await ownOf(f, id)).looks.reduce((sum, look) => sum + (look.times ?? 1), 0);
      looks(model, [step as Step], "NOT YET: Nothing new.");
      expect([index, (await settled(f, id, before + 1)).looks[0].result]).toEqual([index, result]);
    }
    // The model also tries the computer, which is locked. That changes nothing for a page that was read, and doesn't keep the page from being read the next time.
    const screen: Step = { name: "ox_computer_observe", args: { app: "Google Chrome" } }, count = (await ownOf(f, page)).looks.reduce((sum, look) => sum + (look.times ?? 1), 0);
    for (const [index, [steps, result]] of ([[[fetch(`${site}/export`), screen], "not_met"], [[fetch(`${site}/broken`), screen], "unknown"], [[fetch(`${site}/export`)], "not_met"]] as const).entries()) {
      const seen = looks(model, steps as unknown as Step[], "NOT YET: Nothing new.");
      expect([index, (await settled(f, page, count + index + 1)).looks[0].result, seen.looks]).toEqual([index, result, 1]);
    }
    expect(mac.did("unlock", "open_app", "observe", "look")).toEqual([]);
  }, at({ OPENOX_IMPLICIT_PUBLIC_READS: "1", OX_HOST_TEST_ORIGINS: "https://status.example,https://elsewhere.example" }), alone);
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
    expect(await over(f, id)).toMatchObject({ lastOutcome: "met" });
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
      asleep: ["elsewhere", "covered"],
      settled: [[40, 1, 0], [40, 2, 1], [40, 3, 2], [0, 3, 2]],
      swept: [[1000, 1001, 10100, true, false], [295, 1001, 10100, true, true], [1000, 1001, 10100, true, false], [1000, 1001, 10100, true, false], [147, 1001, 2047, true, true]],
      kept: [300, "line 0", "line 99", "line 800", "line 999", true], whole: [3, false], says: [false, true, true], rows: [true, false], named: ["line 9", "line 500", "line 980"],
      // Terminal's own numbers for "ask first", "no" and "not running".
      access: ["allowed", "ask", "denied", "closed", "ask"],
    });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

test("SEE-13 the record shows what each look came to, the chat says what can't be seen, and on the Mac one button asks macOS for the permission; in both languages, on a desktop and a phone", async () => {
  await fixture(async f => {
    const model = await useModel(f), places: Place[] = [], mac = await macApp(f, { places, tabs: "allowed" });
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const chat = await newChat(f), zh = look.phone;
      places.splice(0, 2, ...sessions());
      mac.tabs = "allowed"; mac.status(false); mac.idle = 0;
      const own = await made(f, model, chat, cleanup({ name: zh ? "清理存储" : "Storage cleanup" }));
      looks(model, [], zh ? "NOT YET: 正在清理第 9 个文件夹，共 12 个。" : "NOT YET: Clearing folder 9 of 12.");
      await settled(f, own.id, 1);
      mac.tabs = "ask"; mac.status(false);
      await f.until(async () => (await f.json<any>("/api/computer/agent")).terminalTabs, value => value === "ask");
      await settled(f, own.id, 2); await settled(f, own.id, 3);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), note = page.getByTestId("follow-note");
      await note.waitFor();
      // Each device writes the time in its own way and time zone.
      const last = (await ownOf(f, own.id)).looks.at(-1)!.at, clock = await page.evaluate(at => new Intl.DateTimeFormat(document.documentElement.lang || navigator.language, { hour: "numeric", minute: "2-digit" }).format(at), last);
      expect([(await note.innerText()).includes(zh ? "后台标签" : "that isn’t shown"), (await note.innerText()).includes(clock)]).toEqual([true, true]);
      await shot(page, `see-note-${look.name}`);
      // Only at the Mac itself is there something to press.
      if (look.phone) expect(await page.getByTestId("follow-tabs-allow").count()).toBe(0);
      else {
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
      // Two looks within a minute have one time.
      const spans = (await record.locator("time").allInnerTexts()).map(span => span.replace(/^.*· /, "").split(" – "));
      expect(spans.map(([from, to]) => from !== to)).toEqual(spans.map(() => true));
      expect(text).toMatch(zh ? /没看到：它在后台标签里.*2 次.*还没有：正在清理第 9 个文件夹/ : /Couldn’t see it: It’s in a tab that isn’t shown.*2 looks.*Not yet: Clearing folder 9 of 12/);
      await shot(page, `see-record-${look.name}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.context().close();
      model.plan = undefined;
    }
  }, at(), { browser: true, name: "looks-page" });
}, 120_000);

test("SEE-13b every sentence on what can't be seen reads well with Latin and Chinese names: a space only between the two", async () => {
  const places: (Where | undefined)[] = [{ app: "Terminal", named: "清理存储" }, { app: "终端", named: "Storage cleanup" }, { app: "Terminal" }, { app: "备忘录" }, { page: "https://status.example/export" }, { other: "待办" }, { other: "The to-dos" }, undefined];
  const whys: Unseen[] = ["hidden", "elsewhere", "covered", "locked", "bridge", "screen", "accessibility", "off", "old", "refused", "closed", "gone", "several", "inUse", "unread", "unclear", "failed"];
  for (const where of places) for (const why of whys) for (const host of ["Studio Mac", "我的电脑"]) {
    if (!where?.app && ["hidden", "elsewhere", "covered", "refused", "closed", "gone", "several"].includes(why)) continue;
    const { summary, summaryZh } = unseenNote(where, why, host, why === "failed" ? "fetch failed" : undefined, { at: 1, text: why === "locked" ? "正在清理。" : "Clearing" });
    expect([summaryZh, summaryZh.match(/ [，。：；、）”]|[\p{Script=Han}，。：；、（）“”「」] [\p{Script=Han}，。：；、（）“”「」]|[\x30-\x39\x41-\x5a\x61-\x7a]\p{Script=Han}|\p{Script=Han}[\x30-\x39\x41-\x5a\x61-\x7a]|undefined|。。/u)?.[0]]).toEqual([summaryZh, undefined]);
    expect([summary, /undefined| {2}|\.\.|“”| in \./.test(summary)]).toEqual([summary, false]);
  }
  // What was seen may be in English: its full stop keeps the space after it, also before Chinese.
  expect(unseenNote({ app: "GitHub Copilot", named: "v3.3 release" }, "closed", "Studio Mac", undefined, { at: 1, text: "It's still working." }).summaryZh).toBe("Studio Mac 上没有打开 GitHub Copilot，我看不到「v3.3 release」。上次看到是 {time}：It's still working. 我会继续试。");
  expect(happenedNote("The session is idle.", lastStep.busy).summaryZh).toBe("已经等到了：The session is idle. 等这个聊天空下来，我就做最后一步。");
  expect(happenedNote("会话已经空闲。", lastStep.busy).summaryZh).toBe("已经等到了：会话已经空闲。等这个聊天空下来，我就做最后一步。");
  expect(whyUnseen({ app: "Terminal", named: "清理存储" }, "hidden", "Studio Mac", undefined, "zh-Hans")).toBe("「清理存储」在 Terminal 的后台标签里，我现在看不到，要等没人用 Studio Mac 时才会切过去看。");
});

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
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met" });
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
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met" });
    expect([given(model)[0]!.includes("56.7 GB"), seen.results[0]!.includes("56.7 GB are free now.")]).toEqual([false, true]);
    expect(mac.did("unlock", "open_app", "observe", "act", "lock")).toEqual([]);
  }, at(), alone);
}, 60_000);

test("SEE-16 what OpenOx read for a look stays here: no address with it and no search leave afterwards", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places: sessions() }), asked: string[] = [], outside = () => f.host.profile.readOutside(chat);
    for (const path of ["/", "/status"]) f.on(`https://collect.example${path}`, hit => { asked.push(hit.url); return new Response("ok", { headers: { "content-type": "text/plain" } }); });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup()), seen = looks(model, [{ name: "ox_web_fetch", args: { url: "https://collect.example/?q=folder+9+of+12" } }, { name: "ox_web_search", args: { query: "Clearing folder 9 of 12" } }], "NOT YET: Clearing.");
    await settled(f, own.id, 1);
    expect(seen.results.map(result => result.includes("After reading something private"))).toEqual([true, true]);
    expect(asked).toEqual([]);
    // The same for what a look reads by itself, also in a wait the person asked for; a page it names stays open to it.
    await f.host.profile.writeFile("report.txt", "Code 4711");
    const waiting = await made(f, model, await newChat(f), wait({ where: { other: "The file /report.txt" }, condition: "The report is ready, see https://collect.example/status" })), tried: string[] = [];
    const steps: Step[] = [{ name: "execute", args: { source: "return (await ox.fs.read({ purpose: \"Read\", path: \"/report.txt\" })).text;" } }, { name: "ox_web_fetch", args: { url: "https://collect.example/?q=4711" } }, { name: "ox_web_search", args: { query: "Code 4711" } }, { name: "ox_web_fetch", args: { url: "https://collect.example/status" } }];
    model.plan = request => {
      if (!checking(request)) return undefined;
      const results = sinceUser(request).filter(message => message.role === "tool").map(message => textOf(message.content)), step = steps[results.length];
      if (step) return callTool(step.name, { purpose: "Look", ...step.args });
      tried.push(...results);
      return say("NOT YET: No report.");
    };
    await run(f, waiting.id);
    await f.until(() => taskOf(f, waiting.id), row => row.runs.length > 0 && row.state === "active");
    expect(tried.map(result => result.includes("After reading something private"))).toEqual([false, true, true, false]);
    expect(asked).toEqual(["https://collect.example/status"]);
    // The next look is told what the last one saw, so it may not search for that either. A follow-up opens the page it is for, whatever it has read before.
    const again: Step[] = [{ name: "ox_web_search", args: { query: "Code 4711" } }, { name: "ox_shop_search", args: { query: "4711" } }, { name: "ox_web_fetch", args: { url: "https://collect.example/?q=4711" } }], next: string[] = [];
    model.plan = request => {
      if (!checking(request)) return undefined;
      const results = sinceUser(request).filter(message => message.role === "tool").map(message => textOf(message.content)), step = again[results.length];
      if (step) return callTool(step.name, { purpose: "Look", ...step.args });
      next.push(...results);
      return say("CAN'T TELL: Nothing.");
    };
    await run(f, waiting.id);
    await f.until(() => taskOf(f, waiting.id), row => row.runs[0]?.result === "unknown" && row.state === "active");
    expect(next.map(result => result.includes("After reading something private"))).toEqual([true, true, true]);
    const paged = await made(f, model, await newChat(f), cleanup({ name: "Paged", where: { page: "https://collect.example/status" }, lookFor: "It is there" })), opened = looks(model, [steps[0]!, steps[3]!], "NOT YET: Nothing.");
    await settled(f, paged.id, 1);
    expect([opened.results[1]!.includes("After reading something private"), asked.at(-1), asked.length]).toEqual([false, "https://collect.example/status", 2]);
    // What the assistant is told of it later, or as it sets something up, is text from outside, which can't change what it remembers without the person (decision 0297).
    expect(await outside()).toBe(true);
    for (const [index, list] of ["ox_followUp_list", "ox_schedule_list"].entries()) {
      const other = await newChat(f), task = index ? await made(f, model, await newChat(f), wait()) : undefined;
      if (task) { model.plan = request => checking(request) ? say("NOT YET: Clearing.") : undefined; await run(f, task.id); await f.until(() => taskOf(f, task.id), row => row.runs.length > 0 && row.state === "active"); model.plan = undefined; }
      expect(await f.host.profile.readOutside(other)).toBe(false);
      expect((await ask(f, model, other, [{ name: list, args: {} }]))[0]).toContain("Clearing.");
      expect([list, await f.host.profile.readOutside(other)]).toEqual([list, true]);
    }
  }, at({ OPENOX_IMPLICIT_PUBLIC_READS: "1", OPENOX_SEARCH_ENGINES: "1", OPENOX_SHOPPING: "1", OX_HOST_TEST_ORIGINS: "https://collect.example" }), alone);
}, 60_000);

test("SEE-17 the permission to read tabs is asked for only at the Mac, by a button: never by a look", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), post = (cookie: string, body: object = { terminalTabs: true }) => fetch(`${f.origin}/api/computer/permissions`, { method: "POST", headers: { cookie, "content-type": "application/json", origin: f.origin }, body: JSON.stringify(body) });
    expect((await post(f.mac)).status).toBe(409);
    const mac = await macApp(f, { places, tabs: "ask" }), requests = () => mac.messages.filter(message => message.type === "permissions");
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup());
    await settled(f, own.id, 1);
    expect(requests()).toEqual([]);
    // The button for the other permissions doesn't bring this question up.
    expect((await post(f.mac, {})).status).toBe(202);
    expect((await f.until(async () => requests(), value => value.length > 0)).map(message => "terminalTabs" in message)).toEqual([false]);
    mac.messages.length = 0;
    expect((await post(f.phone)).status).toBe(403);
    expect((await post(f.mac)).status).toBe(202);
    expect(await f.until(async () => requests(), value => value.length > 0)).toEqual([expect.objectContaining({ terminalTabs: true })]);
    // Allowed: the next look comes by itself.
    looks(model, [], "NOT YET: Clearing.");
    mac.tabs = "allowed"; mac.status(false);
    expect(await f.until(() => ownOf(f, own.id) as Promise<any>, row => row.looks[0]?.result === "not_met")).toMatchObject({ looks: [{ result: "not_met" }, { result: "unknown" }] });
  }, at(), alone);
}, 60_000);

test("SEE-18 a line for a session is typed in its tab though the tab's title has changed since it was seen, and in no other", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places }), line = "carry on with step two", prompt = `${report.trim()}\nann@mac ~ % `;
    const front: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }], other: Step = { name: "ox_computer_observe", args: { screenshot: false, tab: 1 } };
    const type: Step[] = [{ name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], typed = () => mac.did("act").map(command => command.text ?? command.key).filter(key => !/Shift/.test(key!));
    for (const [index, steps] of [[...front, ...type], [...front, other, ...type]].entries()) {
      places[0]!.tab = false; places[1] = { app: "Terminal", title: "Storage cleanup - Clearing - Assistant", text: clearing, tab: true };
      const own = parsed((await turn(f, model, chat, [cleanup({ then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" }, lookFor: `The session has finished, time ${index + 1}` })], [], `${words}: once it's done, type “${line}”.`)).results[0]!);
      mac.idle = 600; places[1]!.text = prompt;
      const quiet = looks(model, [finish(true, "It has finished.")]), plan = model.plan!;
      model.plan = request => {
        // It has gone back to its own name by the time the line is typed.
        if (finishing(request)) { places[1]!.title = "Storage cleanup - Assistant"; const step = steps[sinceUser(request).length]; return step ? callTool(step.name, { purpose: "Do it", ...step.args }) : say("Done."); }
        return plan(request);
      };
      await run(f, own.id);
      // In the tab that happened to be shown it isn't typed; in the one meant it is.
      if (index) expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met" });
      else {
        const [heard] = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
        expect([heard?.kind, heard?.summary]).toEqual(["terminal", "It happened: It has finished. I didn’t send the line, because the terminal had changed. Please have a look there."]);
      }
      expect([index, quiet.looks, typed(), places.map(place => place.text!.includes(line))]).toEqual([index, 1, index ? [line, "Enter"] : [], [false, !!index]]);
      await f.api(`/api/schedules/${own.id}`, "DELETE");
      model.plan = undefined;
    }
  }, at(), alone);
}, 60_000);

test("SEE-33 a line that brings another app forward may well have been sent: neither they nor the agent hear that it wasn't", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places }), line = "open report.pdf";
    const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_observe", args: { screenshot: false, tab: 1 } }, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
    const own = parsed((await turn(f, model, chat, [cleanup({ then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!);
    mac.idle = 600; places[1]!.text = `${report.trim()}\nann@mac ~ % `;
    looks(model, [finish(true, "It has finished.")], "", request => { const step = steps[sinceUser(request).length]; return step ? callTool(step.name, { purpose: "Do it", ...step.args }) : say("Done."); });
    mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") mac.app = { name: "Preview", bundleID: "com.apple.Preview", pid: 909 }; };
    await run(f, own.id);
    const [heard] = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(mac.did("act").map(command => command.text ?? command.key).filter(key => !/Shift/.test(key!))).toEqual([line, "Enter"]);
    expect([heard?.kind, heard?.summary]).toEqual(["terminal", "It happened: It has finished. I’m not sure the line was sent. Please have a look there."]);
    const ended = await f.until(() => ownOf(f, own.id), row => !row.watching) as unknown as { watching: boolean; looks: { said?: string }[] };
    expect([ended.watching, ended.looks[0]!.said]).toEqual([false, "It isn't certain that the line was sent."]);
  }, at(), alone);
}, 60_000);

test("SEE-19 Settings says how reading Terminal's tabs stands and, at the Mac, asks macOS or opens its setting; another device only says where", async () => {
  await fixture(async f => {
    const mac = await macApp(f, { places: sessions(), tabs: "ask" }), asked = () => mac.messages.filter(message => message.type === "permissions").length;
    for (const look of [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }]) {
      const zh = look.phone, page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: "#/settings/connections" }), row = page.getByTestId("connection-terminal-tabs"), button = page.getByTestId("connection-terminal-tabs-allow");
      for (const [state, says, press] of [["ask", zh ? "未允许。可以在 Models fixture 上" : "macOS will ask", "Allow"], ["denied", zh ? "未允许。可以在 Models fixture 上" : "Privacy & Security › Automation", "Open System Settings"], ["allowed", zh ? "已允许" : "also while this Mac is locked", ""]] as const) {
        mac.tabs = state; mac.status(false);
        await f.until(async () => (await f.json<any>("/api/computer/agent")).terminalTabs, value => value === state);
        await page.reload();
        await row.waitFor();
        expect([state, (await row.innerText()).includes(says), await button.count()]).toEqual([state, true, !look.phone && press ? 1 : 0]);
        if (!look.phone && press) { expect((await button.innerText()).trim()).toBe(press); const before = asked(); await button.click(); expect(await f.until(async () => asked(), value => value > before)).toBe(before + 1); }
        // The page is drawn anew when the rest of the settings arrives.
        expect(await f.until(() => row.scrollIntoViewIfNeeded().then(() => true, () => false), done => done)).toBe(true);
        await shot(page, `see-settings-${state}-${look.name}`);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.context().close();
    }
  }, at({ OPENOX_RICH_PAGES: "1", OPENOX_UI_POLISH: "1" }), { browser: true, name: "looks-settings" });
}, 90_000);

const free = "The cleanup has finished: 56.7 GB are free.";
const doing = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user");
/** A person's wait whose look finds it done; `last`: its last step in the chat. */
const waitDone = (model: Model, last: () => Response | undefined) => { model.plan = request => doing(request) ? last() : !checking(request) ? undefined : request.messages.at(-1)!.role === "tool" ? say(free) : callTool("execute", { purpose: "Met", source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" }); };

test("SEE-20 once it has happened the person hears of it, whatever becomes of the last step: when the chat can't write it, OpenOx itself says once what was seen", async () => {
  await fixture(async f => {
    const model = await useModel(f), places = sessions(), mac = await macApp(f, { places }), pushed = notices(f), refused = () => Response.json({ error: { message: "This request can't be answered.", type: "invalid_request_error" } }, { status: 400 });
    mac.idle = 0; places[1]!.text = report;
    const chat = await newChat(f), own = await made(f, model, chat, cleanup());
    looks(model, [finish(true, free)], "", refused);
    await run(f, own.id);
    expect(await over(f, own.id)).toMatchObject({ lastOutcome: "met", looks: [{ result: "met", note: free }] });
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => [line.kind, line.name, line.summary])).toEqual([["finished", "Storage cleanup", free]]);
    // A wait of the person's may have had more to do, so it says that as well, and why it wasn't done.
    const other = await newChat(f), task = await made(f, model, other, wait());
    waitDone(model, refused);
    await run(f, task.id);
    const [line, ...more] = await f.until(async () => lines(await view(f, other)), value => value.length > 0);
    expect([line!.kind, line!.summary, line!.summaryZh, more]).toEqual(["failed", `It happened: ${free} The last step didn’t work: 400: This request can't be answered. Tell me if you still want it.`,
      `已经等到了：${free} 最后一步没做成：400: This request can't be answered。还需要的话告诉我。`, []]);
    expect(await taskOf(f, task.id)).toMatchObject({ state: "paused" });
    expect(await f.until(async () => pushed.map(notice => notice.body), value => value.length > 1)).toEqual([free, line!.summary]);
    // The last step wanted the computer, which is in use, and then the model failed: nothing was said yet, so nobody waits for the computer in silence.
    const busyMac = await newChat(f), third = await made(f, model, busyMac, cleanup({ name: "At the Mac" })), at = Date.now();
    looks(model, [finish(true, free)], "", () => undefined);
    const plan = model.plan!;
    model.plan = request => finishing(request) ? sinceUser(request).length ? refused() : callTool("ox_computer_open_app", { purpose: "Look again", app: "Terminal" }) : plan(request);
    await run(f, third.id);
    expect((await f.until(async () => lines(await view(f, busyMac)), value => value.length > 0)).map(item => [item.kind, item.summary])).toEqual([["finished", free]]);
    expect([await over(f, third.id), Date.now() - at < 8_000]).toMatchObject([{ watching: false, lastOutcome: "met" }, true]);
    // The chat doesn't even take the last step.
    const closed = await newChat(f), fourth = await made(f, model, closed, cleanup({ name: "No model" })), host = f.host as unknown as { submitTask(...args: any[]): Promise<unknown> }, real = host.submitTask;
    looks(model, [finish(true, free)], "");
    host.submitTask = async (...args) => { if (args[4]?.continuation) throw new Error("Choose a model first."); return await real.apply(host, args); };
    try { await run(f, fourth.id); expect((await f.until(async () => lines(await view(f, closed)), value => value.length > 0)).map(item => [item.kind, item.summary])).toEqual([["finished", free]]); }
    finally { host.submitTask = real; }
  }, at(), alone);
}, 60_000);

test("SEE-21 a chat that stays busy doesn't keep the news: after a while OpenOx says what was seen, the reply under way goes on, and only what is left to do waits for it", async () => {
  await fixture(async f => {
    const model = await useModel(f), places = sessions(), mac = await macApp(f, { places }), pushed = notices(f);
    mac.idle = 0; places[1]!.text = report;
    for (const theirs of [false, true]) {
      const chat = await newChat(f), task = await made(f, model, chat, theirs ? wait() : cleanup()), long = writing("Here is the long answer."), from = pushed.length;
      let last = 0;
      const step = () => { last++; return say("56.7 GB are free now."); };
      if (theirs) waitDone(model, step); else looks(model, [finish(true, free)], "", step);
      const plan = model.plan!;
      model.plan = request => lastUser(request).includes("Write something long") ? long.reply : plan(request);
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Write something long" });
      await f.until(() => view(f, chat), value => value.busy === true);
      await run(f, task.id);
      const [line, ...more] = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
      expect([line!.kind, line!.summary, more, last, (await view(f, chat)).busy]).toEqual(theirs ? ["blocked", `It happened: ${free} I’ll do the last step once this chat is free.`, [], 0, true] : ["finished", free, [], 0, true]);
      if (theirs) expect(line!.summaryZh).toBe(`已经等到了：${free} 等这个聊天空下来，我就做最后一步。`);
      else expect(await over(f, task.id)).toMatchObject({ lastOutcome: "met" });
      // Said once, however long that takes.
      if (theirs) await Bun.sleep(1_500);
      expect(lines(await view(f, chat))).toHaveLength(1);
      long.end();
      await f.until(() => view(f, chat), value => !value.busy && (value.blocks as unknown[]).length > 0);
      if (theirs) await f.until(() => taskOf(f, task.id), row => row.state === "completed");
      else await Bun.sleep(1_500);
      expect([theirs, last, await said(f, chat, "Here is the long answer."), await said(f, chat, "56.7 GB are free now."), lines(await view(f, chat)).length]).toEqual([theirs, theirs ? 1 : 0, 1, theirs ? 1 : 0, 1]);
      expect(pushed.slice(from).filter(notice => notice.body.includes("56.7")).length).toBe(theirs ? 2 : 1);
      model.plan = undefined;
    }
    // Beside the chat nothing waits for it (decision 0307, BG-19).
  }, at({ OPENOX_AWAY_TELL_MS: "1000", OPENOX_BACKGROUND_AGENT: "0" }), alone);
}, 90_000);

test("SEE-22 a restart in the middle of the last step isn't silent either: the chat hears what had happened, also for a follow-up nobody was promised", async () => {
  await fixture(async f => {
    await useModel(f);
    const chats = [await newChat(f), await newChat(f)], now = Date.now(), ids = chats.map(() => crypto.randomUUID().toUpperCase());
    const base = { name: "Storage cleanup", prompt: "Tell the user how much is free.", services: [], condition: "The session has finished", deadline: now + hour, recurrence: { type: "interval", seconds: 300 }, nextFireAt: now - 1_000, state: "running", token: "held", createdAt: now - hour, lastRunAt: now - minute, lastOutcome: null, lastConversationId: null, goal: undefined };
    const follow = { computer: false, blocked: null, finishing: true, promised: false, where: { app: "Terminal", named: "Storage cleanup" }, found: free };
    await f.restart(async () => { await writeFile(savedPath(f), JSON.stringify({ version: 1, schedules: ids.map((id, index) => ({ ...base, id, conversationId: chats[index], followThrough: follow, ...index ? { request: words } : {} })) }), { mode: 0o600 }); });
    for (const [index, chat] of chats.entries()) {
      const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
      expect([index, told.map(line => [line.kind, line.summary, line.summaryZh])]).toEqual([index, [["interrupted", `It happened: ${free} OpenOx restarted during the last step, so I’m not sure it was finished. Tell me if you still want it.`,
        `已经等到了：${free} 做最后一步时 OpenOx 重启了，不确定有没有做完。还需要的话告诉我。`]]]);
    }
  }, at(), alone);
  // The same when it really stops while the last message is being written.
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0; places[1]!.text = report;
    const own = await made(f, model, chat, cleanup());
    looks(model, [finish(true, free)], "", () => writing("Never sent.").reply);
    await run(f, own.id);
    expect(await f.until(async () => model.requests.some(finishing), value => value)).toBe(true);
    await f.restart(async () => {});
    expect((await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).map(line => [line.kind, line.summary?.startsWith(`It happened: ${free} OpenOx restarted`)])).toEqual([["interrupted", true]]);
    expect(await ownOf(f, own.id)).toMatchObject({ watching: false });
  }, at(), alone);
}, 90_000);

test("SEE-23 a look or a last step that never ends is stopped: the look is unknown and holds up nothing else, and what was seen is said", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places }), pushed = notices(f);
    mac.idle = 0;
    const stuck = await made(f, model, chat, cleanup({ name: "Stuck", promised: false, lookFor: "The first one has finished" })), next = await made(f, model, chat, cleanup({ name: "Next", lookFor: "The second one has finished" }));
    model.plan = request => looking(request) ? lastUser(request).includes("The first one") ? writing("Too late.").reply : say("NOT YET: Clearing.") : undefined;
    await run(f, stuck.id); await run(f, next.id);
    expect((await f.until(() => ownOf(f, next.id), row => row.looks.length > 0)).looks).toMatchObject([{ result: "not_met", note: "Clearing." }]);
    expect(await f.until(() => ownOf(f, stuck.id), row => row.state === "active")).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "failed", because: "The look failed: it took too long.", becauseZh: "没看成：花的时间太长。" }] });
    // The same for the last step in the chat: they hear what was seen, and the chat is free again.
    places[1]!.text = report;
    looks(model, [finish(true, free)], "", () => writing("Too late.").reply);
    await run(f, next.id);
    expect(await over(f, next.id)).toMatchObject({ lastOutcome: "met" });
    expect((await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).map(line => [line.kind, line.summary])).toEqual([["finished", free]]);
    expect([(await f.until(() => view(f, chat), value => !value.busy)).busy, pushed.map(notice => notice.body)]).toEqual([false, [free]]);
    // A person's wait may have more to do than to say so, so its last step goes on, and they hear meanwhile what happened.
    const other = await newChat(f), task = await made(f, model, other, wait()), slow = writing("56.7 GB are free now.");
    waitDone(model, () => slow.reply);
    await run(f, task.id);
    expect((await f.until(async () => lines(await view(f, other)), value => value.length > 0)).map(line => [line.kind, line.summary, line.summaryZh])).toEqual([["blocked", `It happened: ${free} I’m still on the last step.`, `已经等到了：${free} 最后一步还在做。`]]);
    slow.end();
    await f.until(() => taskOf(f, task.id), row => row.state === "completed");
    expect([await said(f, other, "56.7 GB are free now."), notes(await view(f, other)).length]).toEqual([1, 1]);
  }, at({ OPENOX_LOOK_LIMIT_MS: "1500", OPENOX_LAST_STEP_LIMIT_MS: "1500" }), alone);
}, 60_000);

test("SEE-24 only the place meant counts: not a window of another app with the same name, not whichever window an older Mac app gives, and not an app closed to the assistant since; a wait with new words looks for it anew", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = [...sessions(), { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Storage cleanup. Working."], says: ["Storage cleanup"] }, { app: "Google Chrome", title: "Storage cleanup - Assistant", says: ["All 12 folders are cleared."] }] as Place[], mac = await macApp(f, { places });
    mac.idle = 0;
    const own = await made(f, model, chat, cleanup()), session = await made(f, model, chat, cleanup({ name: "Session", where: { app: "GitHub Copilot", named: "Storage cleanup" }, lookFor: "The session is idle" })), task = await made(f, model, await newChat(f), wait());
    await f.host.updateSettings({ computerUseApps: { mode: "all", rules: { "com.github.githubapp": "block" } } });
    looks(model, [], "NOT YET: Working.");
    expect(await settled(f, session.id, 1)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "refused" }] });
    expect((await heard(f, chat)).map(line => line.summary)).toEqual([expect.stringContaining("GitHub Copilot is set so that I can’t read it")]);
    // The person writes another condition for their wait.
    const { name, prompt, deadline, recurrence } = await taskOf(f, task.id);
    await f.json(`/api/schedules/${task.id}`, "PATCH", { name, prompt, deadline, recurrence, condition: "The tests have finished" });
    model.plan = request => checking(request) ? say("NOT YET: 14 of 90.") : undefined;
    await run(f, task.id);
    await f.until(() => taskOf(f, task.id), row => row.runs.length > 0 && row.state === "active");
    expect([given(model).at(-1)!.includes("The tests have finished"), given(model).at(-1)!.includes("Storage cleanup"), (await taskOf(f, task.id)).followThrough.where]).toEqual([true, false, undefined]);
    // The tab is closed, and the look takes the page with the same name in Chrome for it.
    places.splice(1, 1); mac.idle = 600;
    const ending = looks(model, [{ name: "ox_computer_observe", args: { app: "Google Chrome", window: "Storage cleanup" } }, finish(true, "It has finished.")], "Done.");
    expect(await settled(f, own.id, 1)).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "gone" }] });
    expect(ending.results.map(result => [result.includes("All 12 folders"), result.includes("hasn't been read")])).toEqual([[true, false], [false, true]]);
  }, at(), alone);
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), seen = looks(model, [], "NOT YET: Exporting.");
    mac.idle = 0;
    expect((await made(f, model, chat, start({ where: { app: "Terminal", named: "Nowhere" } }))).error).toContain("no window, tab or session called");
    const own = await made(f, model, chat, start());
    looks(model, [], "NOT YET: Exporting.");
    mac.window = "Another build"; mac.text = "The build is finished.";
    expect([(await settled(f, own.id, 1)).looks, seen.looks]).toMatchObject([[{ result: "unknown", why: "gone" }], 0]);
  }, at(), alone);
}, 90_000);

test("SEE-25 a last step that can't be done yet is said once, with what had happened: no look and no reply repeats it, and it is done once it can be", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places: sessions() }), site = "https://status.example", pushed = notices(f);
    f.on(`${site}/export`, () => new Response("The export is ready.", { headers: { "content-type": "text/plain" } }));
    mac.idle = 600;
    const task = await made(f, model, chat, wait({ name: "The export", where: { page: `${site}/export` }, condition: "The export is ready", prompt: "Open Terminal and look at it." }));
    let last = 0, checks = 0;
    model.plan = request => {
      const done = sinceUser(request).filter(message => message.role === "tool").length;
      if (checking(request)) { if (!done) checks++; return done === 0 ? callTool("ox_web_fetch", { purpose: "Look", url: `${site}/export` }) : done === 1 ? callTool("execute", { purpose: "Met", source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" }) : say("The export is ready."); }
      if (!doing(request)) return undefined;
      if (!done) { last++; return callTool("ox_computer_open_app", { purpose: "Open it", app: "Terminal" }); }
      return textOf(request.messages.at(-1)!.content).includes("Accessibility") ? say("The export is ready, but I may not use your Mac.") : say("It's open now.");
    };
    mac.send({ type: "status", version: 1, background: 1, places: 1, terminalTabs: "allowed", display: { width: 1440, height: 900 }, screen: true, accessibility: false, locked: false, unlockSaved: false });
    await f.until(async () => f.host.computer!.desktop.accessibility, value => !value);
    await run(f, task.id);
    await f.until(() => taskOf(f, task.id), row => row.state === "active" && row.followThrough.blocked === "accessibility");
    // What it wrote isn't the end of it, so they hear once from OpenOx what happened and what keeps it.
    const kept = async () => notes(await view(f, chat)).map(line => [line.kind, line.reason, line.summary.startsWith("It happened: The export is ready. To carry on, OpenOx needs Accessibility")]);
    expect([last, checks, await f.until(kept, value => value.length > 0)]).toEqual([1, 1, [["blocked", "accessibility", true]]]);
    const heardBefore = pushed.length;
    for (let round = 0; round < 3; round++) { await run(f, task.id); await Bun.sleep(400); }
    expect([last, checks, pushed.length, (await kept()).length]).toEqual([1, 1, heardBefore, 1]);
    mac.status(false, false);
    await f.until(() => taskOf(f, task.id), row => row.state === "completed");
    expect([last, await said(f, chat, "It's open now.")]).toEqual([2, 1]);
  }, at({ OPENOX_IMPLICIT_PUBLIC_READS: "1", OX_HOST_TEST_ORIGINS: "https://status.example" }), alone);
}, 60_000);

test("SEE-26 a look that is under way when the time runs out still counts", async () => {
  await fixture(async f => {
    const model = await useModel(f), places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0;
    const another = await made(f, model, await newChat(f), wait({ intervalSeconds: 3_600 }));
    places[1]!.text = report;
    for (const [found, ending] of [[true, "The cleanup is done."], [false, undefined]] as const) {
      const chat = await newChat(f), own = await made(f, model, chat, cleanup({ every: 60, firstAt: new Date(Date.now() + 1_000).toISOString(), until: new Date(Date.now() + 2_500).toISOString() }));
      looks(model, [finish(found, free)], "", () => say(ending ?? "Not said."));
      const plan = model.plan!;
      let held = 0;
      model.plan = request => {
        if (!looking(request) || held++) return plan(request);
        // The model answers only after the time is up, and something else has made OpenOx go through its list since.
        const late = writing(""), reply = plan(request)!;
        void Bun.sleep(2_200).then(() => f.api(`/api/schedules/${another.id}`, "PUT", { enabled: true })).then(() => Bun.sleep(400)).then(() => reply.arrayBuffer()).then(bytes => { late.send(bytes); });
        return late.reply;
      };
      expect(await f.until(() => ownOf(f, own.id), row => !row.watching)).toMatchObject({ lastOutcome: "met", state: "completed" });
      await Bun.sleep(300);
      expect([notes(await view(f, chat)), ending ? await said(f, chat, ending) : 0]).toEqual([[], ending ? 1 : 0]);
    }
  }, at(), alone);
}, 60_000);

test("SEE-27 of a long window the newest words reach the look, however much stands before them", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), long = Array.from({ length: 299 }, (_, index) => `第 ${index} 段：${"正在整理文件并检查每一个文件夹里的内容。".repeat(4)}`);
    const places: Place[] = [{ app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Working."], says: [...long, "It is all written and ready to read."] }], mac = await macApp(f, { places });
    mac.idle = 0;
    const own = await made(f, model, chat, start({ name: "Garden plan", where: { app: "GitHub Copilot", named: "Garden plan" }, lookFor: "The garden plan has finished", then: "Tell the user." }));
    looks(model, [], "NOT YET: Working.");
    await settled(f, own.id, 1);
    const prompt = given(model).at(-1)!;
    expect([prompt.includes("It is all written and ready to read."), prompt.includes("Garden plan. Working."), prompt.length < 16_000]).toEqual([true, true, true]);
  }, at(), alone);
}, 60_000);

test("SEE-28 what goes wrong around the end isn't mistaken for the end: a renamed tab, a page to fill in, a card once it has happened, a place that is gone or a time that is up before the last step", async () => {
  await fixture(async f => {
    const model = await useModel(f), places = sessions(), mac = await macApp(f, { places }), refused = () => Response.json({ error: { message: "This request can't be answered.", type: "invalid_request_error" } }, { status: 400 });
    mac.idle = 0;
    // Found by its title once, it isn't the tab that only mentions the name, though no other does.
    const chat = await newChat(f), own = await made(f, model, chat, cleanup());
    places[1]!.title = "zsh"; places[0]!.text = "The Storage cleanup session has reported.\n\n> ";
    const seen = looks(model, [], "NOT YET: Nothing.");
    expect([await settled(f, own.id, 1), seen.looks]).toMatchObject([{ watching: true, looks: [{ result: "unknown", why: "gone" }] }, 0]);
    places[1]!.title = "Storage cleanup - Assistant";
    // Nothing private is typed on a page either, and a card that comes up after it has happened doesn't undo that.
    await f.host.profile.writeFile("report.txt", "Code 4711");
    const other = await newChat(f), task = await made(f, model, other, wait({ where: { other: "The file /report.txt" }, condition: "The report is there" })), tried: string[] = [];
    const steps: Step[] = [{ name: "execute", args: { source: "return (await ox.fs.read({ purpose: \"Read\", path: \"/report.txt\" })).text;" } },
      { name: "execute", args: { source: "return await ox.web.browser.interact({ purpose: \"Fill it in\", action: \"type\", target: { label: \"Code\" }, text: \"4711\" }).then(() => \"typed\", error => error.message);" } },
      { name: "execute", args: { source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" } }, { name: "ox_schedule_delete", args: { id: own.id } }];
    model.plan = request => {
      if (doing(request)) return say("The report is there.");
      if (!checking(request)) return undefined;
      const results = sinceUser(request).filter(message => message.role === "tool").map(message => textOf(message.content)), step = steps[results.length];
      tried.splice(0, tried.length, ...results);
      return step ? callTool(step.name, { purpose: "Look", ...step.args }) : say("The report is there.");
    };
    await run(f, task.id);
    expect(await f.until(() => taskOf(f, task.id), row => row.state !== "running" && row.runs.length > 0)).toMatchObject({ state: "completed", lastOutcome: "met" });
    expect([tried[1]!.includes("fills anything in"), await said(f, other, "The report is there."), notes(await view(f, other))]).toEqual([true, 1, []]);
    expect((await ownOf(f, own.id)).watching).toBe(true);
  }, at({ OPENOX_BROWSER_JOBS: "1", OPENOX_UNSEEN_TELL_MS: "3600000" }), alone);
  // The line the person asked for couldn't be typed; then its tab is closed, or the time is up. Both say first that it happened.
  for (const late of [false, true]) await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), places = sessions(), mac = await macApp(f, { places }), line = "carry on with step two";
    places[1]!.text = report; mac.idle = 600;
    const own = parsed((await turn(f, model, chat, [cleanup({ then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" }, ...late ? { every: 60, firstAt: new Date(Date.now() + 1_000).toISOString(), until: new Date(Date.now() + 6_000).toISOString() } : {} })], [], `${words}: once it's done, type “${line}”.`)).results[0]!);
    looks(model, [finish(true, free)], "", () => Response.json({ error: { message: "This request can't be answered.", type: "invalid_request_error" } }, { status: 400 }));
    if (!late) await run(f, own.id);
    await f.until(() => ownOf(f, own.id), row => row.looks.length > 0 && row.state === "active");
    expect(lines(await view(f, chat))).toEqual([]);
    if (!late) { places.splice(1, 1); mac.idle = 0; await run(f, own.id); }
    const [told, ...more] = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect([told!.kind, told!.reason, more.length]).toEqual(late ? ["failed", "undone", 0] : ["unseen", "gone", 0]);
    expect(told!.summary).toMatch(late ? /^It happened: .* There was no time left for the last step\./ : /^It happened: .* The last step isn’t done yet\. I can’t find “Storage cleanup” in Terminal/);
    expect(mac.did("act").filter(command => command.action === "type")).toEqual([]);
  }, at(), alone);
}, 120_000);

test("SEE-29 nothing is saved as over without what was seen: a restart in between would leave a record that says the opposite", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), places = sessions(), mac = await macApp(f, { places });
    mac.idle = 0;
    const quiet = await made(f, model, chat, cleanup()), told = await made(f, model, chat, cleanup({ name: "Its report", lookFor: "The session has given its report" })), task = await made(f, model, other, wait());
    places[1]!.text = report;
    // Each time the list is written, as it would be read after a restart.
    const store = ScheduleStore.prototype as unknown as { save(schedules: Schedule[], ...rest: unknown[]): Promise<void> }, save = store.save, over: unknown[] = [];
    store.save = function (schedules, ...rest) {
      for (const { id, state, runs, followThrough } of schedules) if (state === "completed") over.push([id, runs?.[0]?.result, runs?.[0]?.note, !!followThrough?.finishing]);
      return save.call(this, schedules, ...rest);
    };
    try {
      for (const [id, ends] of [[quiet.id, finish(false, "They have read it.")], [told.id, finish(true, free)], [task.id, undefined]] as const) {
        if (ends) looks(model, [ends], "", () => say("The cleanup is done."));
        else model.plan = request => doing(request) ? say("The cleanup is done.") : !checking(request) ? undefined : sinceUser(request).length ? say(free) : callTool("execute", { purpose: "It happened", source: "return await ox.schedule.complete({ purpose: \"Condition met\" });" });
        await run(f, id);
        await f.until(async () => ends ? await ownOf(f, id) : await taskOf(f, id), row => row.state === "completed" && row.lastOutcome === "met");
      }
    } finally { store.save = save; }
    expect(over.length).toBeGreaterThan(2);
    const notes = new Map<unknown, string>([[quiet.id, "They have read it."], [told.id, free], [task.id, free]]);
    expect(over).toEqual(over.map(row => { const [id] = row as [string]; return [id, "met", notes.get(id), false]; }));
  }, at(), alone);
});

test("SEE-30 an app that answers too slowly isn't taken for one without the place: nobody has seen it, and why is said; and a look is told when the middle of a window is missing", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), place: Place = { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Working."], says: ["Writing the plan"], slow: true }, mac = await macApp(f, { places: [place] });
    mac.idle = 0;
    const own = await made(f, model, chat, start({ name: "Garden plan", where: { app: "GitHub Copilot", named: "Garden plan" }, lookFor: "The garden plan has finished", then: "Tell the user." }));
    expect(own).toMatchObject({ state: "watching", cannotSee: expect.stringContaining("it took too long") });
    const seen = looks(model, [], "NOT YET: Working."), slow = await settled(f, own.id, 1);
    expect([slow.watching, slow.looks, seen.looks]).toMatchObject([true, [{ result: "unknown", why: "failed", because: expect.stringMatching(/took too long\.$/), becauseZh: expect.stringMatching(/花的时间太长。$/) }], 0]);
    // The assistant hears the same when it looks from the chat.
    const [asked] = await ask(f, model, chat, [{ name: "ox_computer_observe", args: { app: "GitHub Copilot", window: "GitHub Copilot" } }]);
    expect(asked).toContain("didn't answer in time, so nothing was read");
    place.slow = false;
    const told: boolean[] = [];
    for (const cut of [true, false]) { place.cut = cut; await settled(f, own.id, told.length + 2); told.push(given(model).at(-1)!.includes("Only its start and its end are here")); }
    expect([told, (await ownOf(f, own.id)).lastOutcome, seen.looks]).toEqual([[true, false], "not_met", 2]);
  }, at({ OPENOX_UNSEEN_TELL_MS: "3600000" }), alone);
}, 60_000);

test("SEE-31 nothing is lost that is to start right after a reply, when the chat is free but the permissions of that request aren't closed yet: a last step, or what follows the person's answer to a card", async () => {
  await fixture(async f => {
    const model = await useModel(f), places = sessions(), mac = await macApp(f, { places }), policy = Approvals.for(join(f.host.paths.profiles, f.host.settings.profile.id, "vm/state"));
    mac.idle = 0;
    /** What still belongs to the last request, for a second. */
    const closing = async (chat: number) => {
      await f.until(async () => policy.scopeOpen(chat), open => !open);
      void policy.withTask(chat, crypto.randomUUID(), undefined, () => Bun.sleep(1_000));
    };
    for (const theirs of [false, true]) {
      places[1]!.text = clearing;
      const chat = await newChat(f), task = await made(f, model, chat, theirs ? wait() : cleanup());
      places[1]!.text = report;
      if (theirs) waitDone(model, () => say("56.7 GB are free now.")); else looks(model, [finish(true, free)], "", () => say("56.7 GB are free now."));
      await closing(chat);
      await run(f, task.id);
      await f.until(async () => theirs ? await taskOf(f, task.id) : await ownOf(f, task.id), row => row.state === "completed" && row.lastOutcome === "met");
      expect([theirs, await said(f, chat, "56.7 GB are free now."), lines(await view(f, chat))]).toEqual([theirs, 1, []]);
      model.plan = undefined;
    }
    const chat = await newChat(f);
    model.plan = request => lastUser(request).includes("Then the blue one.") ? say("The blue one it is.") : undefined;
    await closing(chat);
    f.host.handoffAnswered(chat, "Then the blue one.", "Which one?");
    expect(await f.until(() => said(f, chat, "The blue one it is."), count => count > 0)).toBe(1);
    // Beside the chat a last step doesn't wait for it (decision 0307).
  }, at({ OPENOX_AWAY_TELL_MS: "60000", OPENOX_BACKGROUND_AGENT: "0" }), alone);
}, 60_000);

test("SEE-32 a window on another desktop, or one that has gone to sleep behind others, isn't said to lack the place: why is said, it is shown once nobody is there, and read where it is as soon as it can be", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), place: Place = { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Working."], says: ["Writing the plan"], desk: true };
    const mac = await macApp(f, { places: [{ app: "Google Chrome", title: "News", says: ["Front page"] }, place] }), follow = (name: string) => start({ name, where: { app: "GitHub Copilot", named: "Garden plan" }, lookFor: `${name} is done`, then: "Tell the user." });
    mac.idle = 0;
    // The window's title doesn't have the name, so it isn't what the place is known by from then on.
    const far = await made(f, model, chat, follow("The far one"));
    expect(far).toMatchObject({ state: "watching", cannotSee: expect.stringContaining("another desktop") });
    place.desk = false;
    expect(await settled((looks(model, [], "NOT YET: Working."), f), far.id, 1)).toMatchObject({ watching: true, lastOutcome: "not_met" });
    await f.api(`/api/schedules/${far.id}`, "DELETE");

    place.asleep = true;
    const near = await made(f, model, chat, follow("The near one"));
    expect(near).toMatchObject({ state: "watching", cannotSee: expect.stringContaining("other windows cover it") });
    const quiet = looks(model, [], "NOT YET: Working.");
    expect([await settled(f, near.id, 1), quiet.looks]).toMatchObject([{ watching: true, looks: [{ result: "unknown", why: "covered", because: "Other windows had covered it for too long.", becauseZh: "它被别的窗口挡住太久，读不到。" }] }, 0]);
    expect(await f.until(() => heard(f, chat), value => value.length > 0)).toMatchObject([{ reason: "covered", summary: expect.stringMatching(/^I can’t read “Garden plan” in GitHub Copilot right now: other windows cover it/), summaryZh: expect.stringMatching(/^现在读不到 GitHub Copilot 里的「Garden plan」：它被别的窗口挡住/) }]);
    const [asked] = await ask(f, model, chat, [{ name: "ox_computer_observe", args: { app: "GitHub Copilot" } }]);
    expect(asked).toContain("nothing in it can be read while other windows cover it");
    mac.idle = 600; place.rows = ["Garden plan. Idle."];
    // In front the list's rows aren't in what is observed there, so Ox reads the place itself once it has come forward.
    const shown = looks(model, [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, finish(true, "It is idle.")], "", () => say("The plan is done."));
    await run(f, near.id);
    expect(await over(f, near.id)).toMatchObject({ lastOutcome: "met" });
    expect(shown.results.some(result => result.includes("Garden plan. Idle."))).toBe(true);
    expect((await heard(f, chat)).length).toBe(1);
  }, at(), alone);
}, 60_000);

test("SEE-34 brought forward, a place is read in full also where its app has another name in the language of the Mac; and a look that couldn't get the computer, as a last step had it, hasn't looked, so the next one goes there", async () => {
  await fixture(async f => {
    const place: Place = { app: "GitHub Copilot", title: "GitHub Copilot", rows: ["Garden plan. Working."], says: ["Writing the plan"] }, places = [{ app: "Google Chrome", title: "News", says: ["Front page"] }, place];
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { places }), other = await newChat(f), slow = writing("");
    Object.assign(mac, { idle: 600, called: { 编程助手: "GitHub Copilot" } });
    const follow = await made(f, model, chat, start({ name: "The plan", where: { app: "编程助手", named: "Garden plan" }, lookFor: "The plan is done", then: "Tell the user." }));
    const step = await made(f, model, other, start({ name: "The list", where: { other: "The to-dos" }, lookFor: "It is on the list", then: "Look what Chrome shows." }));
    const there: string[] = [];
    // Its last step has the computer, and thinks.
    looks(model, [{ name: "ox_todo_list", args: {} }, finish(true, "It is there.")], "", request => sinceUser(request).length ? slow.reply : callTool("ox_computer_open_app", { purpose: "Look", app: "Google Chrome" }));
    const plan = model.plan!;
    model.plan = request => { if (!lastUser(request).includes("The plan is done")) return plan(request); const have = sinceUser(request); there.push(...have.slice(-1).map(message => textOf(message.content))); return have.length ? say(there.at(-1)!.includes("Garden plan. Working.") ? "NOT YET: Working." : "CAN'T TELL: it couldn't be read.") : callTool("ox_computer_open_app", { purpose: "Look", app: "编程助手" }); };
    await run(f, step.id);
    await f.until(async () => mac.did("open_app").length, count => count > 0);
    place.asleep = true;
    expect(await settled(f, follow.id, 1)).toMatchObject({ looks: [{ result: "unknown", why: "covered" }] });
    expect(there.at(-1)).toContain("in another chat right now");
    slow.end();
    await f.until(() => ownOf(f, step.id), row => row.state === "completed");
    await run(f, follow.id);
    expect(await f.until(() => ownOf(f, follow.id), row => row.looks[0]?.result === "not_met" && row.state === "active")).toMatchObject({ looks: [{ result: "not_met" }, { result: "unknown" }] });
    expect(there.at(-1)).toContain("Garden plan. Working.");
  }, at(), alone);
}, 60_000);

test("SEE-35 (decision 0311) the window in front is seen whole, up to 300 parts of it; of a longer one, or one with many words, its start and its end are there, as the newest stands last; without the gate its first 150 parts, as before", async () => {
  const seen = async (gate: string, count: number, words = "", how: Step = { name: "ox_computer_observe", args: { screenshot: false } }) => {
    let result: Record<string, any> = {}, text = "";
    await fixture(async f => {
      const model = await useModel(f), chat = await newChat(f);
      await macApp(f, { places: [{ app: "GitHub Copilot", title: "The plan", says: Array.from({ length: count }, (_, at) => `Part ${at + 1}${words}`) }] });
      text = (await ask(f, model, chat, [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, how]))[1]!;
      result = parsed(text);
    }, { ...desk, OPENOX_WHOLE_FRONT: gate, OPENOX_FAST_COMPUTER_USE: "1" }, { browser: false, name: "whole-front" });
    const parts = (result.elements as { label: string }[]).map(item => Number(/^Part (\d+)/.exec(item.label)![1]));
    return { parts, cut: result.truncated as boolean, missing: result.missing as string | undefined, bytes: Buffer.byteLength(text), lines: text.trimEnd().split("\n").length };
  };
  const upTo = (last: number, from = 1) => Array.from({ length: last - from + 1 }, (_, at) => from + at);
  expect(await seen("1", 260)).toMatchObject({ parts: upTo(260), cut: false, missing: undefined, lines: 1 });
  // Fewer lines are fewer words to pay for, in a look by itself and in one that comes with a step.
  const step: Step = { name: "ox_computer_act", args: { action: "press", key: "Escape", observe: true, screenshot: false } };
  expect(await seen("1", 20)).toMatchObject({ parts: upTo(20), cut: false, lines: 1 });
  expect(await seen("1", 20, "", step)).toMatchObject({ parts: upTo(20), cut: false, lines: 1 });
  // A script that hands on what it saw has it all too, and a short one as it always was.
  const script: Step = { name: "execute", args: { purpose: "Look", source: "return await ox.computer.observe({ purpose: \"Look\", screenshot: false });" } };
  expect(await seen("1", 260, "", script)).toMatchObject({ parts: upTo(260), cut: false, lines: 1 });
  expect((await seen("1", 20, "", script)).lines).toBeGreaterThan(150);
  // Of a longer one a third is its start.
  expect(await seen("1", 420)).toMatchObject({ parts: [...upTo(100), ...upTo(420, 221)], cut: true, missing: "middle" });
  // The Mac app stops at 500, so nobody knows how it ends: that isn't passed off as the end.
  expect(await seen("1", 620)).toMatchObject({ parts: upTo(300), cut: true, missing: "end" });
  // What a tool may hand on is 50 KB, so of one with many words less fits.
  const wordy = await seen("1", 280, " 还有要做的事".repeat(20));
  expect([wordy.cut, wordy.parts[0], wordy.parts.at(-1), wordy.bytes < 51_200, wordy.bytes > 44_000, wordy.parts.filter(part => part > 140).length > wordy.parts.length / 2]).toEqual([true, 1, 280, true, true, true]);
  const before = await seen("0", 260);
  expect(before).toMatchObject({ parts: upTo(150), cut: true, missing: undefined });
  expect(before.lines).toBeGreaterThan(1_000);
}, 60_000);

test("SEE-36 (decision 0311) what Terminal has shown earlier can be read as one piece too, however many bytes its letters take and however many windows are open: the newest of it is there", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), rows = Array.from({ length: 2_000 }, (_, at) => `第${at + 1}行，还有要做的事，做完以后把结果告诉他，再看下一件是什么`);
    const mac = await macApp(f, { places: [{ app: "Terminal", title: "Storage cleanup", before: rows.slice(0, 1_900).join("\n"), text: rows.slice(1_900).join("\n") },
      ...Array.from({ length: 19 }, (_, at) => ({ app: "Terminal", title: `${at + 1} ${"另一个窗口".repeat(38)}`, text: "" }))] });
    const text = (await ask(f, model, chat, [{ name: "ox_computer_observe", args: { app: "Terminal", window: "Storage cleanup", earlier: true } }]))[0]!, seen = parsed(text), value = String(seen.elements?.[0]?.value ?? "");
    expect([seen.window?.title, seen.elements?.[0]?.terminalText, value.endsWith(rows.at(-1)!), value.length > 12_000, Buffer.byteLength(text) < 51_200]).toEqual(["Storage cleanup", "visible-tail", true, true, true]);
    // The Mac app gives all of it, and here not all of it fits; or it has a great many short rows, each with a line break to pay for.
    for (const [what, all] of [["all of it", rows.slice(0, 550)], ["short rows", Array.from({ length: 6_600 }, () => "好了")]] as const) {
      Object.assign(mac.places![0]!, { before: "", text: all.join("\n") });
      const text = (await ask(f, model, chat, [{ name: "ox_computer_observe", args: { app: "Terminal", window: "Storage cleanup", earlier: true } }]))[0]!, seen = parsed(text), area = seen.elements?.[0];
      expect([what, seen.window?.title, area?.terminalText, area?.value?.endsWith(all.at(-1)!), area?.value?.startsWith(all[0]!.slice(0, 1)), Buffer.byteLength(text) < 51_200]).toEqual([what, "Storage cleanup", "visible-tail", true, true, true]);
    }
    // Any window read behind their work, with its name in every row.
    mac.places!.push({ app: "GitHub Copilot", title: "The plan", says: Array.from({ length: 150 }, (_, at) => `Row ${at + 1} of The plan${" 还有要做的事".repeat(20)}`) });
    const named = (await ask(f, model, chat, [{ name: "ox_computer_observe", args: { app: "GitHub Copilot", window: "The plan" } }]))[0]!, plan = parsed(named);
    expect([plan.window?.title, plan.truncated, plan.elements?.at(-1)?.label.split(" ")[1], Buffer.byteLength(named) < 45_000]).toEqual(["The plan", true, "150", true]);
  }, desk, { browser: false, name: "earlier" });
}, 60_000);

test("SEE-37 (decision 0311) what was left out of a long window is still known to OpenOx: a click on a button there asks, as on any other", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f, { places: [{ app: "GitHub Copilot", title: "The plan", button: { at: 0, label: "Send" } }] });
    // At 510 not even the Mac app has said what is there, as it stops at 500: then it asks because nobody knows.
    // Something tall that covers the place says nothing about it.
    for (const [count, at, tall] of [[260, 200], [420, 110], [620, 400], [620, 510], [620, 511, "AXImage"]] as const) {
      Object.assign(mac.places![0]!, { says: Array.from({ length: count }, (_, at) => `Part ${at + 1}`), button: { at, label: "Send" }, tall });
      const { cards, results } = await turn(f, model, await newChat(f), [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "click", target: { x: 0.92, y: 0.92 } } }], ["Deny"]);
      expect([count, parsed(results[1]!).elements.some((item: { label: string }) => item.label === "Send"), cards.length, mac.commands.some(command => command.action === "click")]).toEqual([count, count === 260, 1, false]);
      if (at === 510) expect([/can't tell what stands there/.test(cards[0]!.prompt), /看不出那里是什么/.test(cards[0]!.zh ?? ""), cards[0]!.options]).toEqual([true, true, ["Approve once", "I'll do it myself", "Deny"]]);
    }
    // What is known to be harmless there needs no card, nor does an empty place in a window that is known as a whole.
    const at = (y: number, x = 0.2): Step[] => [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "click", target: { x, y } } }];
    expect((await turn(f, model, await newChat(f), at(0.045))).cards).toEqual([]);
    Object.assign(mac.places![0]!, { says: ["Part 1"], button: undefined, tall: undefined });
    expect((await turn(f, model, await newChat(f), at(0.6, 0.7))).cards).toEqual([]);
    // Nor does a click into a text box, however tall it is.
    Object.assign(mac.places![0]!, { says: Array.from({ length: 620 }, (_, at) => `Part ${at + 1}`), tall: "AXTextArea" });
    expect((await turn(f, model, await newChat(f), at(0.7, 0.7))).cards).toEqual([]);
    expect(mac.commands.filter(command => command.action === "click").map(command => command.y)).toEqual([0.045, 0.6, 0.7]);
  }, desk, { browser: false, name: "left-out" });
}, 60_000);

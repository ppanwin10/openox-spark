import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { newChat, useModel, view, type Model } from "./fixtures/held-model";
import { ask, macApp, notices, parsed, turn, words, type Step } from "./fixtures/agent-turns";
import { desk, looks, ownOf, run, script, start } from "./fixtures/looks";
import { items, lines } from "./fixtures/limits";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0306: a Mac that OpenOx unlocked never stands open (LK-01–LK-27; LK-14 in computer-use). The Mac here is a scripted one; the waits are shortened.
const alone = { browser: false, name: "mac-lock" };
/** As on the person's own Mac: a card for something they do themselves ends the turn, and their answer to it starts the next one. */
const gates = { OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_FOLLOW_THROUGH: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_FOLDER_ACCESS: "1",
  OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1", OPENOX_NONBLOCKING_HANDOFFS: "1", OPENOX_COMPUTER_TAKE_OVER: "1", OPENOX_COMPUTER_PAGE: "1", OPENOX_REMOTE_CONTROL: "1",
  OPENOX_MUSE_APP_SHELL: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_MAC_UNLOCK: "1", OPENOX_LOCK_WAIT_MS: "700", OPENOX_LOCK_UNUSED_MS: "60000", OPENOX_LOCK_RETRY_MS: "60" };
const open = (app = "GitHub Copilot"): Step => ({ name: "ox_computer_open_app", args: { app } }), seen: Step = { name: "ox_computer_observe", args: { screenshot: false } };
const type = (text: string): Step => ({ name: "ox_computer_act", args: { action: "type", text } }), press = (key: string, commits?: string): Step => ({ name: "ox_computer_act", args: { action: "press", key, ...commits ? { commits } : {} } });
const send = (text: string, commits = `Send ${JSON.stringify(text)} to GitHub Copilot`): Step[] => [open(), seen, type(text), press("Enter", commits)];
type Mac = Awaited<ReturnType<typeof macApp>>;
/** What was done to the lock and with the keys, in order. */
const did = (mac: Mac, from = 0) => mac.commands.slice(from).flatMap(command => command.op === "act" ? [command.action!] : ["unlock", "lock", "unlock_keep"].includes(command.op) ? [command.op] : []);
const locked = async (f: Fixture, mac: Mac) => { await f.until(async () => mac.locked && f.host.computer!.desktop.locked, value => value); expect(mac.locked).toBe(true); };
const notesOf = async (f: Fixture, chat: number, kind: string) => items(await view(f, chat)).flatMap(item => item.followThrough?.kind === kind ? [item.followThrough] : []);
const onMac = (work: (f: Fixture, model: Model, chat: number, mac: Mac) => Promise<void>, extra: Record<string, string> = {}, options: object = alone) => fixture(async f => {
  const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true, guards: true });
  await work(f, model, chat, mac);
}, { ...gates, ...extra }, options);

test("LK-01 while a card waits, the Mac OpenOx unlocked is locked after a moment and not at once; a yes opens it again and the message goes once; a No leaves it locked", async () => {
  await onMac(async (f, model, chat, mac) => {
    let took = 0;
    const waits = async () => { const began = Date.now(); expect(mac.locked).toBe(false); await locked(f, mac); took = Date.now() - began; };
    const yes = await turn(f, model, chat, send("One"), ["Approve once"], words, undefined, waits);
    expect(took).toBeGreaterThan(450);
    expect(yes.cards).toHaveLength(1);
    expect(did(mac)).toEqual(["unlock", "type", "lock", "unlock", "press"]);
    expect(parsed(yes.results.at(-1)!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(mac.draft).toBe("");
    await locked(f, mac);
    // Answered at once, it costs no unlocking.
    let from = mac.commands.length;
    await turn(f, model, chat, send("Two"), ["Approve once"]);
    expect(did(mac, from)).toEqual(["unlock", "type", "press"]);
    await locked(f, mac);
    from = mac.commands.length;
    const no = await turn(f, model, chat, send("Three"), ["Deny"], words, undefined, waits);
    expect(no.results.at(-1)).toContain("declined");
    await Bun.sleep(2_500);
    expect([did(mac, from), mac.locked, mac.draft]).toEqual([["unlock", "type", "lock"], true, "Three"]);
  });
}, 90_000);

test("LK-02 after unlocking, what is typed there has to be what it was when the person was asked; what else the window shows may have changed by itself", async () => {
  await onMac(async (f, model, chat, mac) => {
    const pressed = () => mac.did("act").filter(command => command.action === "press").length;
    const changed = await turn(f, model, chat, send("One"), ["Approve once"], words, undefined, async () => { await locked(f, mac); mac.draft = "One, and delete the rest"; });
    expect(changed.results.at(-1)).toContain("Nothing was sent");
    expect([pressed(), mac.draft]).toEqual([0, "One, and delete the rest"]);
    await locked(f, mac);
    mac.text = "ann@mac ~ % ";
    const line = await turn(f, model, chat, [open("Terminal"), seen, type("node build.js"), press("Enter")], ["Approve once"], words, undefined, async () => { await locked(f, mac); mac.text += " --all"; });
    expect(line.results.at(-1)).toContain("Nothing was sent");
    expect(line.results.at(-1)).not.toContain("Someone used");
    expect(pressed()).toBe(0);
    // A clock in the window goes on by itself: nobody was there.
    mac.draft = ""; mac.shows = ["Saved 1 minute ago"]; mac.title = "Inbox (12)";
    const published = await turn(f, model, chat, send("Notes", "Publish the release"), ["Approve once"], words, undefined, async () => { await locked(f, mac); mac.shows = ["Saved 2 minutes ago"]; mac.title = "Inbox (13)"; });
    expect(parsed(published.results.at(-1)!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(pressed()).toBe(1);
  });
}, 90_000);

test("LK-03 any card of that chat counts, also one for something the person does themselves; a device that watches the screen gets longer, but not for good", async () => {
  await onMac(async (f, model, chat, mac) => {
    await f.host.profile.todos.create({ title: "One" }, crypto.randomUUID());
    const remove = script(`const [todo] = (await ox.todo.list({ purpose: "Look" })).todos; return await ox.todo.delete({ purpose: "Delete", id: todo.id, expectedRevision: todo.revision });`);
    // Because of the card, and not only because nothing is done there.
    const soon = async () => { const at = Date.now(); expect(mac.locked).toBe(false); await locked(f, mac); expect(Date.now() - at).toBeLessThan(2_300); };
    const other = await turn(f, model, chat, [open(), seen, remove, seen], ["Deny"], words, undefined, soon);
    expect(other.cards).toHaveLength(1);
    expect(parsed(other.results.at(-1)!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(did(mac)).toEqual(["unlock", "lock", "unlock"]);
    await locked(f, mac);
    let from = mac.commands.length, card = 0;
    await turn(f, model, chat, send("x", "Pay the invoice"), ["I'll do it myself", "Done"], words, undefined, async () => { if (++card === 2) await soon(); });
    expect(card).toBe(2);
    expect(did(mac, from)).toEqual(["unlock", "type", "lock"]);
    mac.draft = "";
    await f.host.updateSettings({ remoteControl: true });
    from = mac.commands.length;
    await turn(f, model, chat, send("Hi"), ["Deny"], words, undefined, async () => {
      const watching = await f.api("/api/computer/screen/stream?width=800&height=500");
      expect(watching.status).toBe(200);
      try {
        await Bun.sleep(1_500);
        expect(mac.locked).toBe(false);
        await locked(f, mac);
      } finally { await watching.body?.cancel(); }
    });
    expect(did(mac, from)).toEqual(["unlock", "type", "lock"]);
  }, { OPENOX_LOCK_UNUSED_MS: "3500" });
}, 90_000);

test("LK-04 busy with something else for long, the agent doesn't keep the Mac open: its next step unlocks it again, and the chat says once for the request that it was unlocked", async () => {
  await onMac(async (f, model, chat, mac) => {
    let slow = false;
    // The model takes its time after the first look.
    mac.before = () => { if (mac.commands.at(-1)!.op === "observe" && !slow) { slow = true; model.hold(); setTimeout(() => model.release(), 3_000); } };
    const [, first, second] = await ask(f, model, chat, [open(), seen, seen]);
    for (const result of [first, second]) expect(parsed(result!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(did(mac)).toEqual(["unlock", "lock", "unlock"]);
    expect(await notesOf(f, chat, "unlocked")).toHaveLength(1);
    await locked(f, mac);
    await ask(f, model, chat, [open(), seen]);
    expect(await notesOf(f, chat, "unlocked")).toHaveLength(2);
    await locked(f, mac);
    // A step that takes long is no reason to lock it in the middle.
    const from = mac.commands.length;
    mac.hold = "observe";
    mac.before = () => { const last = mac.commands.at(-1)!; if (last.op !== "observe") return; setTimeout(() => mac.send({ type: "result", id: last.id, ok: true, data: { app: mac.app, window: { title: "Slow" }, display: { width: 1440, height: 900 }, elements: [], truncated: false } }), 2_500); };
    expect(parsed((await ask(f, model, chat, [open(), seen]))[1]!)).toMatchObject({ window: { title: "Slow" } });
    expect(did(mac, from)).toEqual(["unlock"]);
    // Nor is the time before that step a reason, however long it takes until it begins.
    mac.hold = "";
    await locked(f, mac);
    const profile = f.host.profile, summary = profile.summary.bind(profile);
    slow = false;
    mac.before = () => { if (mac.commands.at(-1)!.op === "observe" && !slow) { slow = true; model.hold(); setTimeout(() => { profile.summary = async id => { await Bun.sleep(450); return summary(id); }; model.release(); }, 3_000); } };
    const late = mac.commands.length;
    try { expect(parsed((await ask(f, model, chat, [open(), seen, seen]))[2]!)).toMatchObject({ app: { name: "GitHub Copilot" } }); } finally { profile.summary = summary; }
    expect(did(mac, late)).toEqual(["unlock", "lock", "unlock"]);
  }, { OPENOX_LOCK_UNUSED_MS: "1200" });
}, 90_000);

test("LK-05 whoever touches the Mac while the agent works there gets the lock screen at once; the card says so, it stays locked until it is handed back, and once the person has unlocked it, it is theirs", async () => {
  await onMac(async (f, model, chat, mac) => {
    let touched = false;
    mac.before = () => { const last = mac.commands.at(-1)!; if (!touched && last.op === "act" && last.action === "type") { touched = true; mac.touch(); } };
    const steps = [open(), seen, type("Hi"), seen, type("Hi"), seen];
    const handed = await turn(f, model, chat, steps, ["Hand back to OpenOx"], words, undefined, async () => {
      await locked(f, mac);
      await Bun.sleep(1_200);
      expect(did(mac).filter(op => op === "unlock")).toHaveLength(1);
    });
    expect(handed.cards.map(card => card.prompt)).toEqual(["OpenOx locked the computer\n\nSomeone touched the mouse or keyboard of Models fixture. OpenOx is waiting; hand it back when you're done."]);
    // The step that was stopped waits for them itself: it doesn't fail.
    expect(handed.results[2]).toContain("awaiting_user");
    expect(did(mac)).toEqual(["unlock", "type", "lock", "unlock", "type"]);
    expect(mac.draft).toBe("Hi");
    // The card says it, so the chat has no line about it.
    expect(await notesOf(f, chat, "touched")).toEqual([]);
    await locked(f, mac);
    // This time the person opens it with Touch ID while the card waits: touching it changes nothing more, and OpenOx doesn't lock it.
    mac.draft = ""; touched = false;
    const from = mac.commands.length;
    await turn(f, model, chat, steps, ["Hand back to OpenOx"], words, undefined, async () => { await locked(f, mac); mac.status(false); await Bun.sleep(100); mac.touch(); await Bun.sleep(300); expect(mac.locked).toBe(false); });
    await Bun.sleep(2_600);
    expect([did(mac, from), mac.locked]).toEqual([["unlock", "type", "lock", "type"], false]);
  });
}, 90_000);

test("LK-06 touched while a card waits, it is locked at once and one line says so; the answer still counts, once what is there has been compared", async () => {
  await onMac(async (f, model, chat, mac) => {
    const pushed = notices(f), sent = await turn(f, model, chat, send("One"), ["Approve once"], words, undefined, async () => {
      const at = Date.now(); mac.touch(); await Bun.sleep(100); mac.touch(); await locked(f, mac);
      expect(Date.now() - at).toBeLessThan(1_000);
      expect((await f.until(() => notesOf(f, chat, "touched"), notes => notes.length > 0)).map(note => [note.summary, note.summaryZh])).toEqual([[
        "Someone touched the mouse or keyboard of Models fixture while OpenOx had it unlocked. OpenOx locked it at once.", "OpenOx 解锁 Models fixture 期间有人碰了鼠标或键盘，已经马上锁上。"]]);
    });
    expect(parsed(sent.results.at(-1)!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(did(mac)).toEqual(["unlock", "type", "lock", "unlock", "press"]);
    expect(pushed.filter(notice => notice.body.includes("Someone touched"))).toHaveLength(1);
    await locked(f, mac);
    // After someone was there, what the window shows counts as well.
    mac.shows = ["To: Ann"];
    const other = await turn(f, model, chat, send("Notes", "Publish the release"), ["Approve once"], words, undefined, async () => { mac.touch(); await locked(f, mac); mac.shows = ["To: Bob"]; });
    expect(other.results.at(-1)).toContain("Someone used GitHub Copilot while the card waited");
    // Nor does a message go to another person than the one it was for.
    mac.draft = "";
    const moved = await turn(f, model, chat, send("Hi"), ["Approve once"], words, undefined, async () => { mac.touch(); await locked(f, mac); mac.title = "Bob"; });
    expect(moved.results.at(-1)).toContain("Someone used GitHub Copilot while the card waited");
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(1);
  });
}, 90_000);

test("LK-07 touched during a look nobody asked for just then, the Mac is locked at once, the chat has one line and the person one notification, and the look is tried again later", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true, guards: true });
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string, pushed = notices(f);
    looks(model, [open("Terminal"), seen]);
    mac.idle = 600;
    let touched = false;
    mac.before = () => { if (!touched && mac.commands.at(-1)!.op === "observe") { touched = true; mac.idle = 0; mac.touch(); } };
    await run(f, id);
    await locked(f, mac);
    expect(await f.until(() => ownOf(f, id), row => row.looks.length > 0 && row.state === "active")).toMatchObject({ watching: true, looks: [{ result: "unknown", why: "locked" }] });
    expect((await f.until(() => notesOf(f, chat, "touched"), notes => notes.length > 0))).toHaveLength(1);
    expect(pushed.map(notice => notice.body)).toEqual(["Someone touched the mouse or keyboard of Models fixture while OpenOx had it unlocked. OpenOx locked it at once."]);
    expect(did(mac)).toEqual(["unlock", "lock"]);
    // By itself, once nobody uses it.
    mac.idle = 600;
    await f.until(() => ownOf(f, id), row => row.looks[0]?.result === "not_met" && row.state === "active");
    await locked(f, mac);
    expect([did(mac).slice(0, 4), lines(await view(f, chat)).length]).toEqual([["unlock", "lock", "unlock", "lock"], 1]);
  }, { ...desk, OPENOX_LOCK_RETRY_MS: "60" }, alone);
}, 60_000);

test("LK-08 a Mac that doesn't lock is tried again soon, the person hears it once, and it is tried until it is locked", async () => {
  await onMac(async (f, model, chat, mac) => {
    const pushed = notices(f), told = () => pushed.filter(notice => notice.body.includes("couldn’t lock"));
    mac.stuck = true;
    await ask(f, model, chat, [open(), seen]);
    const tries = () => mac.did("lock").length;
    await f.until(async () => tries(), count => count >= 1);
    const began = Date.now();
    await f.until(async () => tries(), count => count >= 2);
    expect(told()).toEqual([]);
    await f.until(async () => told().length, count => count > 0);
    expect(tries()).toBe(3);
    expect(Date.now() - began).toBeLessThan(2_000);
    expect(told().map(notice => notice.body)).toEqual(["OpenOx couldn’t lock Models fixture after using it. Please check on it."]);
    expect((await notesOf(f, chat, "stillOpen")).map(note => note.summaryZh)).toEqual(["OpenOx 用完 Models fixture 后没能锁上，请去看一下。"]);
    await f.until(async () => tries(), count => count >= 4);
    mac.stuck = false;
    await locked(f, mac);
    const all = tries();
    await Bun.sleep(4_200);
    expect([tries(), told().length]).toEqual([all, 1]);
  });
}, 90_000);

test("LK-09 the Mac app goes away while OpenOx has the Mac open, and finds it still open when it is back: it is locked at once", async () => {
  await onMac(async (f, model, chat, mac) => {
    await ask(f, model, chat, [open(), seen]);
    expect(mac.locked).toBe(false);
    // Longer than OpenOx waits before it locks: nothing can be done meanwhile.
    await mac.leave(); await Bun.sleep(2_600);
    const back = await macApp(f, { locked: false, unlockSaved: true, guards: true }), at = Date.now();
    await locked(f, back);
    expect(Date.now() - at).toBeLessThan(900);
    expect(did(back)).toEqual(["lock"]);
  }, { OPENOX_LOCK_RETRY_MS: "2000" });
}, 60_000);

test("LK-16 a Mac app that locked the Mac as it quit, and is back a little later, is no reason to do or say anything", async () => {
  await onMac(async (f, model, chat, mac) => {
    const pushed = notices(f);
    await ask(f, model, chat, [open(), seen]);
    await mac.leave(); await Bun.sleep(3_300);
    const back = await macApp(f, { locked: true, unlockSaved: true, guards: true });
    await Bun.sleep(4_500);
    expect([did(back), pushed.filter(notice => notice.body.includes("lock")).map(notice => notice.body)]).toEqual([[], [expect.stringContaining("Unlocked Models fixture")]]);
  });
}, 60_000);

test("LK-10 a Mac the person asked to have unlocked is theirs: OpenOx doesn't lock it, nor does the Mac app when they touch it", async () => {
  await onMac(async (f, model, chat, mac) => {
    const unlock: Step = { name: "ox_computer_unlock", args: {} };
    await ask(f, model, chat, [unlock]);
    expect(mac.did("unlock").map(command => command.guarded)).toEqual([undefined]);
    mac.touch();
    await Bun.sleep(2_600);
    expect([did(mac).filter(op => op !== "unlock_keep"), mac.locked]).toEqual([["unlock"], false]);
    mac.status(true);
    await locked(f, mac);
    // Opened for a step first, and then asked for.
    const from = mac.commands.length;
    await ask(f, model, chat, [open(), seen, unlock]);
    mac.touch();
    await Bun.sleep(2_600);
    expect([did(mac, from), mac.locked]).toEqual([["unlock", "unlock_keep"], false]);
  });
}, 60_000);

test("LK-11 a Mac app from before leaves the Mac to whoever touches it, as it did, and is still locked while a card waits", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true });
    await turn(f, model, chat, send("One"), ["Approve once"], words, undefined, () => locked(f, mac));
    expect(did(mac)).toEqual(["unlock", "type", "lock", "unlock", "press"]);
    expect(mac.did("unlock").map(command => command.guarded)).toEqual([undefined, undefined]);
    await locked(f, mac);
    const from = mac.commands.length;
    await turn(f, model, chat, send("Two"), ["Approve once"], words, undefined, async () => { mac.touch(); await Bun.sleep(1_500); expect(mac.locked).toBe(false); });
    await Bun.sleep(2_600);
    expect([did(mac, from), mac.locked, await notesOf(f, chat, "touched")]).toEqual([["unlock", "type", "press"], false, []]);
  }, gates, alone);
}, 60_000);

test.if(process.platform === "darwin")("LK-12 the Mac app's own rule: only what OpenOx opened on that condition is locked for a touch, the first half second doesn't count, and once it is locked or the person's, all is forgotten", async () => {
  const work = await mkdtemp(join(tmpdir(), "mac-lock-"));
  try {
    const tool = join(work, "check");
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-module-cache-path", join(work, "modules"),
      join(ROOT, "apps/native/macOS/PersonInput.swift"), join(import.meta.dir, "fixtures/open-mac.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const child = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" });
    expect(await new Response(child.stdout).json()).toEqual({
      // Not open; open for a tenth of a second; for longer: locked for it.
      guarded: [false, false, true], locksOnItsOwn: true, mayLock: true,
      // A Host from before didn't ask for that: it is left to them.
      plain: [true, false, false],
      kept: [false, false], again: [false, false, true], watches: [false, true, false, true],
    });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

test.if(process.platform === "darwin")("LK-21 the Mac app as it is, with a pretend lock screen: it locks for a touch before the Host has said so, once, and when its Host goes or it quits, but not what is the person's or was opened for a Host from before", async () => {
  const work = await mkdtemp(join(tmpdir(), "lock-bridge-")), mac = (name: string) => join(ROOT, "apps/native/macOS", name);
  let socket: Bun.ServerWebSocket<unknown> | undefined;
  const heard: Record<string, any>[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, own) => own.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: { open(ws) { socket = ws; }, message(_, text) { heard.push(JSON.parse(String(text))); }, close() { socket = undefined; } } });
  let child: Bun.Subprocess<"pipe", "pipe", "inherit"> | undefined;
  try {
    const tool = join(work, "check");
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-D", "DEBUG", "-module-cache-path", join(work, "modules"),
      ...["ComputerBridge", "ComputerUse", "DesktopOutline", "LookPlace", "PersonInput", "ReviewedWindow"].map(name => mac(`${name}.swift`)), join(import.meta.dir, "fixtures/lock-bridge.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    await writeFile(join(work, "computer-bridge.json"), JSON.stringify({ version: 1, secret: "ab".repeat(32) }));
    child = Bun.spawn([tool, work, String(server.port)], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const out = child.stdout.getReader(); let text = "";
    const tell = (line: string) => { child!.stdin.write(`${line}\n`); child!.stdin.flush(); };
    /** What was done at the pretend lock screen: how often it was opened and locked. */
    const done = async (line = "steps") => { tell(line); while (!text.includes("\n")) text += new TextDecoder().decode((await out.read()).value!); const [first, ...rest] = text.split("\n"); text = rest.join("\n"); return first!.split(",").filter(step => ["return", "lock"].includes(step)); };
    const wait = async <T>(read: () => T | undefined, what: string) => { for (const end = Date.now() + 12_000; Date.now() < end; await Bun.sleep(20)) { const value = read(); if (value) return value; } throw new Error(`Never came: ${what}`); };
    const state = () => heard.findLast(message => message.type === "hello" || message.type === "status");
    const ask = async (op: string, args: object = {}) => { const id = crypto.randomUUID(); socket!.send(JSON.stringify({ type: "command", id, op, ...args })); const { ok, error } = await wait(() => heard.find(message => message.type === "result" && message.id === id), op); return error ?? ok; };
    /** A new lock screen, opened by OpenOx; past the half second in which a touch doesn't count. */
    const openIt = async (args: object, past = 700) => { tell("again"); await wait(() => state()?.locked === true || undefined, "locked"); expect(await ask("unlock", { careful: true, ...args })).toBe(true); await wait(() => state()?.locked === false || undefined, "open"); await Bun.sleep(past); heard.length = 0; };
    expect(await wait(() => heard.find(message => message.type === "hello"), "hello")).toMatchObject({ guards: 1, locked: true, unlockSaved: true });
    // Decision 0308: asked about one app, it says how long ago someone used that one, and else only how long ago anybody used the Mac.
    for (const args of [{}, { app: "com.example.never" }]) { expect(await ask("idle", args)).toBe(true); const { data } = heard.findLast(message => message.type === "result")!; expect([typeof data.seconds, typeof data.app]).toEqual(["number", "app" in args ? "number" : "undefined"]); }
    expect(await done()).toEqual([]);
    await openIt({ guarded: true });
    tell("touch");
    await wait(() => heard.find(message => message.type === "local-input"), "the touch");
    // Until the lock screen is there, nothing more is done. The Host asks for the lock as well: that is the same one.
    expect(await Promise.all([ask("look", { app: "com.apple.finder" }), ask("lock")])).toEqual(["stopped", true]);
    expect(await wait(() => heard.find(message => message.type === "status"), "its state")).toMatchObject({ locked: true });
    expect(await done()).toEqual(["return", "lock"]);
    // Nobody but the app: the Host says nothing.
    await openIt({ guarded: true });
    tell("touch");
    await wait(() => heard.find(message => message.type === "status" && message.locked), "locked by itself");
    expect(await done()).toEqual(["return", "lock"]);
    await openIt({ guarded: true });
    expect(await ask("unlock_keep")).toBe(true);
    tell("touch"); await Bun.sleep(1_000);
    expect(await done()).toEqual(["return"]);
    await openIt({});
    tell("touch");
    await wait(() => heard.find(message => message.type === "local-input"), "the touch");
    expect([await ask("lock"), await done()]).toEqual(["in_use", ["return"]]);
    // As the lock screen goes, macOS may move something itself: that is nobody's touch.
    socket!.send(JSON.stringify({ type: "agent", on: true, chat: "Main chat" }));
    await openIt({ guarded: true }, 0);
    tell("touch"); await Bun.sleep(300);
    expect([heard.filter(message => message.type === "local-input"), await done()]).toEqual([[], ["return"]]);
    socket!.send(JSON.stringify({ type: "agent", on: false }));
    // The Host goes, and the Mac doesn't lock at first: the app tries again by itself.
    await openIt({ guarded: true });
    tell("stuck");
    socket!.close();
    await Bun.sleep(600);
    expect(await done()).toEqual(["return", "lock"]);
    await wait(() => heard.find(message => message.type === "hello"), "it is back");
    // Only the app knows who has opened it.
    expect(heard.find(message => message.type === "hello")).toMatchObject({ locked: false, opened: true });
    tell("free");
    await wait(() => state()?.locked === true || undefined, "locked at last");
    expect((await done()).slice(0, 3)).toEqual(["return", "lock", "lock"]);
    // It goes while the password is being typed.
    tell("again"); await wait(() => state()?.locked === true || undefined, "locked");
    socket!.send(JSON.stringify({ type: "command", id: "typing", op: "unlock", careful: true, guarded: true }));
    await Bun.sleep(300);
    heard.length = 0; socket!.close();
    expect(await wait(() => heard.find(message => message.type === "hello"), "hello after that")).toMatchObject({ locked: true, opened: false });
    expect(await done()).toEqual(["return", "lock"]);
    await openIt({ guarded: true });
    expect(await done("quit")).toEqual(["return", "lock"]);
    expect(heard.filter(message => message.type === "status")).toEqual([expect.objectContaining({ locked: true })]);
    expect(await child.exited).toBe(0);
    // Started again after a crash that left the Mac open, it locks it, also without a Host. After a restart of the Mac the person has logged in.
    server.stop(true);
    for (const [run, steps] of [["this", "lock"], ["another", ""]] as const) {
      const again = Bun.spawn([tool, work, String(server.port), run], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      await Bun.sleep(1_200);
      again.stdin.write("steps\n"); again.stdin.end();
      expect([run, (await new Response(again.stdout).text()).trim()]).toEqual([run, steps]);
    }
  } finally { child?.kill(); server.stop(true); await rm(work, { recursive: true, force: true }); }
}, 180_000);

const phone: OpenOptions = { touch: true, language: "zh", dark: true }, desktop: OpenOptions = { language: "en" };
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
test("LK-13 the card, the line in the chat and the setting say it, in Chinese on a phone and in English on a computer", async () => {
  await onMac(async (f, model, chat, mac) => {
    const pages = [await f.open(f.phone, 390, { ...phone, hash: `#/c/${chat}` }), await f.open(f.mac, 1280, { ...desktop, hash: `#/c/${chat}` })] as const;
    let touched = false;
    mac.before = () => { const last = mac.commands.at(-1)!; if (!touched && last.op === "act" && last.action === "type") { touched = true; mac.touch(); } };
    await turn(f, model, chat, [open(), seen, type("Hi"), seen], ["Hand back to OpenOx"], words, undefined, async () => {
      for (const [index, page] of pages.entries()) {
        const card = page.getByTestId("pending-desktop");
        await card.waitFor();
        expect((await card.innerText()).replace(/\s+/g, " ")).toContain(index ? "OpenOx locked the computer Someone touched the mouse or keyboard of Models fixture. OpenOx is waiting; hand it back when you're done." : "OpenOx 已锁上电脑 有人碰了 Models fixture 的鼠标或键盘。OpenOx 在等待，用完后交还给它即可。");
        await shot(page, `touched-card-${index ? "en" : "zh"}`);
      }
    });
    await locked(f, mac);
    await turn(f, model, chat, send("One"), ["Deny"], words, undefined, async () => { mac.touch(); await locked(f, mac); });
    for (const [index, page] of pages.entries()) {
      const line = page.locator('[data-testid="follow-note"][data-kind="touched"]');
      await line.waitFor();
      expect((await line.innerText()).replace(/\s+/g, " ")).toContain(index ? "Someone touched the mouse or keyboard of Models fixture while OpenOx had it unlocked. OpenOx locked it at once." : "OpenOx 解锁 Models fixture 期间有人碰了鼠标或键盘，已经马上锁上。");
      await line.scrollIntoViewIfNeeded(); await shot(page, `touched-line-${index ? "en" : "zh"}`);
      await page.goto(`${f.origin}/#/settings/connections`); await page.reload();
      const row = page.getByText(index ? "With your saved password: OpenOx unlocks it when the assistant needs it and locks it again afterwards, also while it waits for your answer or when someone touches the mouse or keyboard." : "使用你保存的密码：助手需要时 OpenOx 会解锁，用完后重新锁定；等你回答时、或有人碰了鼠标键盘时，也会锁上。");
      await row.waitFor();
      // The page draws its rows again as their state arrives.
      expect(await f.until(() => row.scrollIntoViewIfNeeded().then(() => true, () => false), there => there)).toBe(true); await shot(page, `unlock-row-${index ? "en" : "zh"}`);
    }
  }, {}, { name: "mac-lock-page" });
}, 120_000);

test("LK-15 a device that watches the screen as someone touches the Mac reads there why the agent waits", async () => {
  await onMac(async (f, model, chat, mac) => {
    await f.host.updateSettings({ remoteControl: true });
    const page = await f.open(f.phone, 390, { ...phone, hash: `#/c/${chat}` });
    let held = false;
    mac.before = () => { if (!held && mac.commands.at(-1)!.op === "observe") { held = true; model.hold(); } };
    // The next step comes after the touch: it asks, and nothing is unlocked for that.
    const going = turn(f, model, chat, [open(), seen, seen, seen], ["Hand back to OpenOx"], words, undefined, async () => { expect([did(mac), mac.locked]).toEqual([["unlock", "lock"], true]); });
    await f.until(async () => model.active, count => count > 0 && held);
    await page.getByTestId("app-computer").tap();
    const line = page.getByTestId("control-agent-text");
    await line.filter({ hasText: "使用这台电脑" }).waitFor();
    mac.touch();
    await line.filter({ hasText: "有人碰了这台 Mac，OpenOx 已把它锁上，OpenOx 在等待。" }).waitFor();
    await shot(page, "touched-screen-zh");
    model.release();
    const { cards, results } = await going;
    expect(cards.map(card => card.title)).toEqual(["OpenOx locked the computer"]);
    expect(parsed(results.at(-1)!)).toMatchObject({ app: { name: "GitHub Copilot" } });
  }, {}, { name: "mac-lock-screen" });
}, 90_000);

test("LK-17 touched right after a yes, as the message was about to go, nothing goes: it is locked, the agent waits, and the message is asked for again", async () => {
  await onMac(async (f, model, chat, mac) => {
    let touched = false;
    mac.before = () => { if (!touched && mac.commands.at(-1)!.action === "press") { touched = true; mac.touch(); } };
    const { cards, results } = await turn(f, model, chat, [...send("One"), seen, press("Enter", "Send \"One\" to GitHub Copilot")], ["Approve once", "Hand back to OpenOx", "Approve once"], words);
    expect(cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot", "OpenOx locked the computer", "Send a message to GitHub Copilot"]);
    expect(results[3]).toContain("awaiting_user");
    expect(did(mac)).toEqual(["unlock", "type", "press", "lock", "unlock", "press"]);
    expect([mac.draft, await notesOf(f, chat, "touched")]).toEqual(["", []]);
  });
}, 60_000);

test("LK-18 unlocked for a step that then doesn't begin, it is locked again by itself", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true, guards: true });
    const id = parsed((await ask(f, model, chat, [start()]))[0]!).id as string;
    looks(model, [open("Terminal"), seen]);
    mac.idle = 600;
    // Someone has come to it by the time it is open, and touches nothing more.
    mac.before = () => { if (mac.commands.at(-1)!.op === "unlock") mac.idle = 0; };
    await run(f, id);
    await f.until(() => ownOf(f, id), row => row.looks.length > 0 && row.state === "active");
    await locked(f, mac);
    expect([did(mac), mac.did("open_app")]).toEqual([["unlock", "lock"], []]);
  }, { ...desk, OPENOX_LOCK_WAIT_MS: "700" }, alone);
}, 60_000);

test("LK-19 an app that asks before each step is opened after the yes, though the Mac was locked meanwhile", async () => {
  await onMac(async (f, model, chat, mac) => {
    await f.host.updateSettings({ computerUseApps: { mode: "all", rules: { "com.github.githubapp": "ask" } } });
    const { cards, results } = await turn(f, model, chat, [open()], ["Approve once"], words, undefined, () => locked(f, mac));
    expect(cards.map(card => card.prompt)).toEqual([expect.stringContaining('Open "GitHub Copilot"')]);
    expect(parsed(results[0]!)).toMatchObject({ app: { name: "GitHub Copilot" } });
    expect(did(mac)).toEqual(["unlock", "lock", "unlock"]);
  });
}, 60_000);

test("LK-20 a Mac that doesn't lock while the agent goes on: tried no more often than that, and, once someone has touched it, without waiting for the agent", async () => {
  await onMac(async (f, model, chat, mac) => {
    const tries = () => mac.did("lock").length;
    mac.stuck = true;
    await turn(f, model, chat, send("One"), ["Deny"], words, undefined, async () => { await f.until(async () => tries(), count => count > 0); await Bun.sleep(3_000); expect(tries()).toBe(2); mac.stuck = false; });
    await locked(f, mac);
    let held = false;
    mac.draft = "";
    mac.before = () => { if (!held && mac.commands.at(-1)!.op === "observe") { held = true; mac.stuck = true; model.hold(); } };
    const going = turn(f, model, chat, [open(), seen, seen], ["Hand back to OpenOx"]);
    await f.until(async () => model.active, count => count > 0 && held);
    const from = tries();
    mac.touch();
    await f.until(async () => tries(), count => count > from);
    mac.stuck = false;
    const at = Date.now();
    await locked(f, mac);
    expect(Date.now() - at).toBeLessThan(2_500);
    model.release();
    await going;
  }, { OPENOX_LOCK_RETRY_MS: "1000" });
}, 90_000);

test("LK-22 while a card of one chat waits, the Mac isn't unlocked for another chat's step or a quiet look, which couldn't use it anyway", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f, { locked: true, unlockSaved: true, guards: true });
    const made = (await ask(f, model, other, [start()]))[0]!, id = parsed(made.slice(0, made.lastIndexOf("}") + 1)).id as string;
    mac.idle = 600;
    let refused = "", look: unknown;
    const own = "Do this one first";
    await turn(f, model, chat, [open(), seen, script(`return await ox.schedule.list({ purpose: "Look" });`), type("One"), press("Enter", "Send \"One\" to GitHub Copilot")], ["Deny"], own, undefined, async () => {
      await locked(f, mac);
      const before = model.plan;
      looks(model, [open("Terminal"), seen]);
      const looking = model.plan; model.plan = request => looking!(request) ?? before!(request);
      const count = (await ownOf(f, id)).looks.length;
      await run(f, id);
      look = (await f.until(() => ownOf(f, id), row => row.looks.length > count && row.state === "active")).looks[0];
      refused = (await ask(f, model, other, [open()]))[0]!;
      model.plan = before;
    });
    expect(refused).toContain("in another chat right now");
    expect(look).toMatchObject({ result: "unknown" });
    expect(did(mac)).toEqual(["unlock", "type", "lock"]);
  }, { ...desk, ...gates }, alone);
}, 60_000);

test("LK-23 touched while the window is compared after a late yes, the key isn't sent, though the lock screen takes a moment to come", async () => {
  await onMac(async (f, model, chat, mac) => {
    let armed = false, card = 0;
    // The Mac app stops that by itself (LK-21); the Host doesn't count on it.
    mac.deaf = true;
    mac.before = () => { if (armed && mac.commands.at(-1)!.op === "look") { armed = false; mac.touch(); } };
    const { cards } = await turn(f, model, chat, [...send("One"), seen, press("Enter", "Send \"One\" to GitHub Copilot")], ["Approve once", "Hand back to OpenOx", "Approve once"], words, undefined, async () => { if (++card === 1) { await locked(f, mac); armed = true; } });
    expect(cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot", "OpenOx locked the computer", "Send a message to GitHub Copilot"]);
    expect(did(mac)).toEqual(["unlock", "type", "lock", "unlock", "lock", "unlock", "press"]);
    expect(mac.draft).toBe("");
  });
}, 60_000);

test("LK-24 cancelled, the card about the locked Mac is gone: the step ends, and it doesn't come back", async () => {
  await onMac(async (f, model, chat, mac) => {
    let held = false;
    mac.before = () => { if (!held && mac.commands.at(-1)!.op === "observe") { held = true; model.hold(); } };
    const pushed = notices(f), going = turn(f, model, chat, [open(), seen, seen], [undefined], words, undefined, async () => {
      const { pendingPrompt } = await view(f, chat);
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: pendingPrompt.id, cancel: true });
    });
    await f.until(async () => model.active, count => count > 0 && held);
    mac.touch(); await locked(f, mac);
    model.release();
    const { cards } = await going;
    await Bun.sleep(600);
    expect([cards.map(card => card.title), (await view(f, chat)).pendingPrompt ?? null, did(mac)]).toEqual([["OpenOx locked the computer"], null, ["unlock", "lock"]]);
    // The card has said it.
    expect(await notesOf(f, chat, "touched")).toEqual([]);
    expect(pushed.filter(notice => notice.body.includes("OpenOx locked the computer")).length).toBeLessThanOrEqual(1);
  });
}, 60_000);

test("LK-25 touched after the agent's last step there, while it still works on the rest: no card comes, so the chat says it at the end", async () => {
  await onMac(async (f, model, chat, mac) => {
    let held = false;
    mac.before = () => { if (!held && mac.commands.at(-1)!.op === "observe") { held = true; model.hold(); } };
    const going = ask(f, model, chat, [open(), seen]);
    await f.until(async () => model.active, count => count > 0 && held);
    mac.touch(); await locked(f, mac);
    expect(await notesOf(f, chat, "touched")).toEqual([]);
    model.release();
    await going;
    expect(await f.until(() => notesOf(f, chat, "touched"), notes => notes.length > 0)).toHaveLength(1);
    // Also where a card had said so about an earlier touch.
    let looks = 0;
    mac.before = () => { if (mac.commands.at(-1)!.op !== "observe") return; looks++; if (looks === 1) mac.touch(); if (looks === 2) model.hold(); };
    const twice = turn(f, model, chat, [open(), seen, seen], ["Hand back to OpenOx"]);
    await f.until(async () => model.active, count => count > 0 && looks === 2);
    mac.touch(); await locked(f, mac);
    model.release();
    expect((await twice).cards.map(card => card.title)).toEqual(["OpenOx locked the computer"]);
    expect(await f.until(() => notesOf(f, chat, "touched"), notes => notes.length > 1)).toHaveLength(2);
  });
}, 60_000);

test("LK-26 the Mac app is back with the Mac open, but by the person, who had it locked in between: it is left to them. What can't be read isn't sent after someone was there", async () => {
  await onMac(async (f, model, chat, mac) => {
    await ask(f, model, chat, [open(), seen]);
    await mac.leave(); await Bun.sleep(2_600);
    const back = await macApp(f, { locked: false, unlockSaved: true, guards: true, opened: false });
    await Bun.sleep(2_600);
    expect([did(back), back.locked]).toEqual([[], false]);
    back.status(true); await locked(f, back);
    // The app doesn't let its window be read, neither before nor after.
    back.readable = false;
    const pressed = () => back.did("act").filter(command => command.action === "press").length, publish = (touched: boolean) => turn(f, model, chat, send("Notes", "Publish the release"), ["Approve once"], words, undefined, async () => { if (touched) back.touch(); await locked(f, back); });
    expect([(await publish(true)).results.at(-1), pressed()]).toEqual([expect.stringContaining("Nothing was sent"), 0]);
    // Nor can anybody say so where nobody was there: it is asked once more, and then goes.
    back.draft = "";
    const twice = await turn(f, model, chat, [...send("Notes", "Publish the release"), seen, press("Enter", "Publish the release")], ["Approve once", "Approve once"], words, undefined, () => locked(f, back));
    expect(twice.results[3]).toContain("can't be read");
    expect([parsed(twice.results[5]!), pressed()]).toEqual([expect.objectContaining({ app: expect.anything() }), 1]);
  });
}, 60_000);

test("LK-27 a Host that has just started locks what an earlier one had opened, which only the Mac app can tell it; what the person has opened is left to them", async () => {
  await onMac(async (f, model, chat, mac) => {
    await ask(f, model, chat, [open(), seen]);
    expect(mac.locked).toBe(false);
    await f.restart();
    const theirs = await macApp(f, { locked: false, unlockSaved: true, guards: true, opened: false });
    await Bun.sleep(1_000);
    expect(did(theirs)).toEqual([]);
    await theirs.leave();
    const ours = await macApp(f, { locked: false, unlockSaved: true, guards: true, opened: true });
    await locked(f, ours);
    expect(did(ours)).toEqual(["lock"]);
  });
}, 60_000);

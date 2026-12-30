import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { ask, lastUser, macApp, parsed, say, sinceUser, turn, words, type Step } from "./fixtures/agent-turns";
import { desk, finish, finishing, looking, looks, ownOf, run, start, writing } from "./fixtures/looks";
import { items, lines } from "./fixtures/limits";
import { agentIn, running } from "./fixtures/agent-box";
import { shells } from "../../../../../apps/linux/src/vm/terminal-place";
import { OwnWords } from "../../../../../apps/linux/src/vm/own-words";

// Decision 0308: the screen goes to the person, then to the agent they talk to, then to what runs beside the chat (BG-03–BG-05, BG-06b, BG-14b). A scripted model answers both agents.
const alone = { browser: false, name: "background-order" };
const gates = { ...desk, OPENOX_CLEAR_STATUS: "1", OPENOX_UNSEEN_TELL_MS: "0", OPENOX_AWAY_MS: "3000", OPENOX_AWAY_TELL_MS: "60000", OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1" };
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const wait: Step = { name: "ox_schedule_create", args: { name: "The note", prompt: "Write Go into GitHub Copilot.", request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The cleanup has finished", where: { app: "Terminal", named: "Export" } } };
/** The background's last step, and the look before it. */
const isTask = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user");
const met = (request: { messages: Wire[] }) => !lastUser(request).includes("quiet follow-through check") ? undefined : request.messages.at(-1)!.role === "tool" ? say("The cleanup has finished.")
  : callTool("execute", { purpose: "Met", source: 'return await ox.schedule.complete({ purpose: "Condition met" });' });
const isTheirs = (request: { messages: Wire[] }) => lastUser(request).endsWith("Open Messages for me.");
const made = async (f: Fixture, model: Model, chat: number, step: Step) => parsed((await ask(f, model, chat, [step]))[0]!).id as string;
const told = (f: Fixture, chat: number) => f.until(async () => lines(await view(f, chat)), value => value.some(line => line.kind === "finished"));
const read = (shown: any) => items(shown).flatMap((item: any) => typeof item.text === "string" && !item.followThrough ? [item.text as string] : []);
const open: Step = { name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, look: Step = { name: "ox_computer_observe", args: { screenshot: false } };
const type: Step = { name: "ox_computer_act", args: { action: "type", text: "Go" } }, send: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } };
/** The Mac app does this one at once, and says so only after a while. */
const slowly = (mac: Awaited<ReturnType<typeof macApp>>, id: string, milliseconds: number) => { const tell = mac.send; mac.send = value => { if ((value as { id?: string }).id !== id) return tell(value); mac.send = tell; setTimeout(() => tell(value), milliseconds); }; };
const failed = (message: Wire) => /OxError|"error"|Nothing was (done|sent)/.test(textOf(message.content));
/** Does its steps one after the other, and begins again after one that was refused, as an agent does that is told to look again. */
const doing = (steps: Step[], end: string, results: string[] = []) => (request: { messages: Wire[] }) => {
  const have = sinceUser(request);
  results.push(...have.slice(-1).map(message => textOf(message.content)));
  // It is told to end there, and does. A No ends it as well, whatever became of its words meanwhile.
  if (/declined this step/.test(results.at(-1) ?? "") && have.length) return callTool(open.name, { purpose: "Leave it as it was", ...open.args });
  if (have.length > 1 && /declined this step/.test(textOf(have.at(-2)!.content))) return say(failed(have.at(-1)!) ? "Something came in between." : end);
  if (/End now without another step/.test(results.at(-1) ?? "") && have.length) return say("It waits.");
  if (/They may be the user's/.test(results.at(-1) ?? "") && have.length) return say("Something stands there already, so I left it.");
  const at = have.reduce((index, message) => failed(message) ? 0 : index + 1, 0), next = steps[at];
  return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(end);
};
/** The person asks for something at the screen, and how long it took until it was done there. `last`: their answer, which may take. */
const theirs = async (f: Fixture, chat: number, model: Model, results: string[], last = say("Messages is open.")) => {
  const plan = model.plan!, at = Date.now();
  model.plan = request => { if (!isTheirs(request)) return plan(request); const [result] = sinceUser(request); if (!result) return callTool("ox_computer_open_app", { purpose: "Open it", app: "Messages" }); results.push(textOf(result.content)); return last; };
  await f.json(messages(chat), "POST", { text: "Open Messages for me." });
  await f.until(async () => results.length, count => count > 0);
  return Date.now() - at;
};

test("BG-03 the background is at the screen as the person asks for something there: their request has it within three seconds, and the background goes on afterwards from the start of its step, without a word about it", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    mac.idle = 600;
    for (const comes of ["when it is done", "in the middle"] as const) {
      const chat = await newChat(f), slow = writing(""), answer = writing("Messages is open."), mine: string[] = [], results: string[] = [], from = mac.commands.length;
      mac.draft = "";
      const id = await made(f, model, chat, wait), work = doing([open, look, type], "It is written.", results);
      // It has opened the app and thinks about what it saw.
      let thinking = true;
      model.plan = request => met(request) ?? (!isTask(request) ? undefined : thinking && sinceUser(request).length === 2 ? slow.reply : work(request));
      await run(f, id);
      await f.until(async () => mac.commands.slice(from).filter(command => command.op === "observe").length, count => count > 0);
      const took = await theirs(f, chat, model, mine, comes === "in the middle" ? answer.reply : undefined);
      expect([comes, took < 3_000, mine[0]!.includes("Messages"), mine[0]!.includes("in another chat")]).toEqual([comes, true, true, false]);
      const next = async () => { thinking = false; slow.send(await callTool("ox_computer_act", { purpose: "Do it", action: "type", text: "Go" }).arrayBuffer()); };
      if (comes === "in the middle") {
        const had = results.length;
        await next();
        await Bun.sleep(1_200);
        expect([results.length - had, mac.commands.slice(from).filter(command => command.op === "act")]).toEqual([0, []]);
        answer.end();
        expect((await f.until(async () => results.slice(had), value => value.length > 0))[0]).toContain("was needed for something else in between");
      }
      await f.until(() => view(f, chat), value => !value.busy);
      expect(read(await view(f, chat)).at(-1)).toBe("Messages is open.");
      if (comes === "when it is done") await next();
      expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "It is written."]]);
      // What it wanted to type on the way went nowhere, and it opened its app again first.
      const did = mac.commands.slice(from);
      expect([comes, did.filter(command => command.op === "open_app").map(command => command.app), did.filter(command => command.op === "act").map(command => command.text), mac.draft]).toEqual([comes, ["GitHub Copilot", "Messages", "GitHub Copilot"], ["Go"], "Go"]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03b what the background has typed and not sent as the person asks for something there is sent if that comes next, and otherwise taken out again, but never with words of somebody else's; later it is typed and sent once", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "carry on";
    for (const kind of ["thinks", "sends", "types", "theirs too", "stays", "theirs just then"] as const) {
      const adds = kind === "theirs too" || kind === "theirs just then", both = `${line} and my own words`;
      mac.sticks = kind === "stays";
      mac.idle = 600; mac.draft = ""; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const chat = await newChat(f), slow = writing(""), answer = writing("Messages is open."), mine: string[] = [], from = mac.commands.length, did = () => mac.commands.slice(from), pressed = () => did().filter(command => command.key === "Enter").length;
      const own = parsed((await turn(f, model, chat, [start({ name: "Storage cleanup", where: { app: "Terminal", named: "Export" }, lookFor: `The cleanup has finished, ${kind}`, then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
      const steps = [open, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], results: string[] = [];
      let thinking = kind !== "types";
      const sends = kind === "sends" || kind === "types";
      looks(model, [finish(true, "The cleanup has finished.")], "", request => thinking && sinceUser(request).length === 3 ? slow.reply : doing(steps, "Copilot carries on.", results)(request));
      // They ask while the text is still on its way, and Return comes right after it.
      if (kind === "types") mac.before = () => { const { action, id } = mac.commands.at(-1)!, tell = mac.send; if (action !== "type") return; mac.before = undefined; mac.send = value => { if ((value as { id?: string }).id !== id) return tell(value); mac.send = tell; setTimeout(() => tell(value), 500); }; };
      await run(f, own);
      await f.until(async () => did().filter(command => command.action === "type").length, count => count > 0);
      if (kind === "theirs too") mac.draft = both;
      // Between the last look and the key.
      if (kind === "theirs just then") mac.before = () => { if (mac.commands.at(-1)!.fields !== "focus") return; mac.before = undefined; queueMicrotask(() => { mac.draft = both; }); };
      const press = async () => { thinking = false; slow.send(await callTool("ox_computer_act", { purpose: "Do it", action: "press", key: "Enter" }).arrayBuffer()); };
      // Its key comes a moment later, or not before the person has their answer.
      if (kind === "sends") setTimeout(() => void press(), 500);
      const took = await theirs(f, chat, model, mine, answer.reply);
      const at = did().findIndex(command => command.app === "Messages"), before = did().slice(0, at);
      expect([kind, took < 3_000, mine[0]!.includes("in another chat"), before.filter(command => command.key === "Enter").length]).toEqual([kind, true, false, sends ? 1 : 0]);
      // The app of the other one is in front now; in the box of the first stands nothing of it.
      mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
      expect([kind, mac.draft]).toEqual([kind, adds ? both : kind === "stays" ? line : ""]);
      mac.app = { name: "Messages", bundleID: "com.apple.MobileSMS", pid: 303 };
      // While they are still being answered.
      if (!sends) { await press(); await Bun.sleep(400); }
      answer.end();
      const heard = (await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).at(-1)!;
      // What couldn't be taken out doesn't count as its own any more. It isn't typed a second time or sent: they hear that something stands there.
      expect([kind, heard.kind, heard.text ?? heard.message, pressed()]).toEqual([kind, ...{ "thinks": ["finished", "Copilot carries on.", 1], "sends": ["finished", "Copilot carries on.", 1], "types": ["finished", "Copilot carries on.", 1], "theirs too": ["finished", "Something stands there already, so I left it.", 0], "theirs just then": ["finished", "Something stands there already, so I left it.", 0],
        "stays": ["finished", "Something stands there already, so I left it.", 0] }[kind]]);
      // It hears once what became of its words, and the truth.
      const heardOf = results.filter(result => /in between/.test(result));
      expect([kind, heardOf.length, heardOf.some(result => /was taken out again/.test(result)), heardOf.some(result => /may still stand there, or have gone out/.test(result))]).toEqual([kind, sends ? 0 : 1, kind === "thinks", adds || kind === "stays"]);
      if (kind === "stays") expect(did().filter(command => command.action === "type").map(command => command.text)).toEqual([line]);
      if (adds) expect(mac.draft).toBe(both);
      expect(await f.until(() => ownOf(f, own), row => !row.watching)).toMatchObject({ watching: false });
      model.plan = undefined;
    }
  }, gates, alone);
}, 90_000);

test("BG-03c the background waits on a card as the person asks for something at the computer: its text goes out of the box, the card stays, and after their yes, also one given meanwhile, it is typed again and sent without another card", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    for (const says of ["afterwards", "meanwhile", "other words", "twice"] as const) {
      const chat = await newChat(f), mine: string[] = [], results: string[] = [], answer = writing("Messages is open."), before = pressed(), typed = mac.commands.length;
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${says}` } }), work = (request: { messages: Wire[] }) => {
        const have = sinceUser(request).map(message => textOf(message.content)), back = have.findLastIndex(result => /Approved/.test(result)), again: Step = { ...type, args: { action: "type", text: "Go now" } }, steps = [open, look, says === "other words" && back >= 0 ? again : type, send, ...says === "twice" && back >= 0 ? [type, send] : []];
        results.push(...have.slice(-1));
        const next = steps[have.length - back - 1];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("Copilot has it.");
      }, yes = (promptId: string) => f.json(`/api/conversations/${chat}/respond`, "POST", { promptId, answer: "Approve once" });
      model.plan = request => met(request) ?? (isTask(request) ? work(request) : undefined);
      await run(f, id);
      const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
      mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
      expect(mac.draft).toBe("Go");
      const took = await theirs(f, chat, model, mine, answer.reply);
      mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
      const still = (await view(f, chat)).background[0].block.kind;
      expect([says, took < 3_000, mine[0]!.includes("in another chat"), mac.draft, still.promptId]).toEqual([says, true, false, "", card.promptId]);
      mac.app = { name: "Messages", bundleID: "com.apple.MobileSMS", pid: 303 };
      if (says === "meanwhile") {
        // Nothing of it comes into the way of what they have asked for.
        await yes(card.promptId);
        const at = mac.commands.length;
        await Bun.sleep(1_500);
        expect(mac.commands.slice(at).filter(command => ["open_app", "observe", "act"].includes(command.op))).toEqual([]);
      }
      answer.end();
      await f.until(() => view(f, chat), value => !value.busy);
      if (says !== "meanwhile") await yes(card.promptId);
      if (says === "other words" || says === "twice") {
        // The yes was for these words, and for this one time.
        const next = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
        expect([says, pressed() - before, mac.draft]).toEqual([says, says === "twice" ? 1 : 0, says === "twice" ? "Go" : "Go now"]);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: next.promptId, answer: "Deny" });
      }
      expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
      expect(results.find(result => /Approved/.test(result))).toContain("isn't asked again");
      expect(results.filter(result => /in between/.test(result))).toEqual([]);
      expect([says, pressed() - before, mac.commands.slice(typed).filter(command => command.text === "Go").length, (await view(f, chat)).background ?? null]).toEqual([says, says === "other words" ? 0 : 1, says === "other words" ? 1 : says === "twice" ? 3 : 2, null]);
      mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = "";
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03l the same while the Mac is locked, as it is when they write from their phone: it is unlocked for their request, with the card and the text of the background out of the way, and once more after their yes", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { unlockSaved: true, guards: true }), mine: string[] = [], locked = () => f.until(async () => mac.locked, value => value);
    mac.idle = 600;
    const id = await made(f, model, chat, wait), work = doing([open, look, type, send], "Copilot has it.");
    model.plan = request => { if (!isTask(request)) return met(request); if (!sinceUser(request).length && !mac.locked) mac.status(true); return work(request); };
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    expect([mac.draft, await locked()]).toEqual(["Go", true]);
    expect(await theirs(f, chat, model, mine)).toBeLessThan(4_000);
    await f.until(() => view(f, chat), value => !value.busy);
    expect([mine[0]!.includes("Messages"), mine[0]!.includes("in another chat"), await locked()]).toEqual([true, false, true]);
    mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
    expect([mac.draft, (await view(f, chat)).background[0].block.kind.promptId]).toEqual(["", card.promptId]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
    expect([mac.did("act").filter(command => command.key === "Enter").length, mac.draft, await locked()]).toEqual([1, "", true]);
  }, { ...gates, OPENOX_LOCK_WAIT_MS: "700", OPENOX_LOCK_RETRY_MS: "60" }, alone);
}, 60_000);

test("BG-03m two tasks of the background want the computer: one after the other, and neither takes anything from the other or gives up", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing(""), second: string[] = [];
    mac.idle = 600;
    const id = await made(f, model, chat, wait), other = await made(f, model, chat, { ...wait, args: { ...wait.args, name: "The other", prompt: "Write Hi into Messages.", condition: "The second cleanup has finished" } });
    const isOther = (request: { messages: Wire[] }) => isTask(request) && lastUser(request).includes("Write Hi into Messages"), hi = doing([{ name: "ox_computer_open_app", args: { app: "Messages" } }, look], "Messages is open.", second);
    let thinking = true;
    model.plan = request => met(request) ?? (isOther(request) ? hi(request) : !isTask(request) ? undefined : thinking && sinceUser(request).length === 3 ? slow.reply : doing([open, look, type], "It is written.")(request));
    await run(f, id);
    await f.until(async () => mac.did("act").length, count => count === 1);
    await run(f, other);
    await f.until(async () => model.requests.some(isOther), value => value);
    await Bun.sleep(1_500);
    // The list says what the second one waits for.
    expect([mac.did("open_app").map(command => command.app), mac.draft, second, (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === other).waitsForComputer]).toEqual([["GitHub Copilot"], "Go", [], true]);
    thinking = false;
    slow.send(await say("It is written.").arrayBuffer());
    const all = await f.until(async () => lines(await view(f, chat)).filter(line => line.kind === "finished"), value => value.length === 2);
    expect([all.map(line => line.text ?? null), mac.did("open_app").map(command => command.app)]).toEqual([["It is written.", "Messages is open."], ["GitHub Copilot", "Messages"]]);
  }, gates, alone);
}, 60_000);

test("BG-03n what was taken out again isn't called half done when the task fails after that", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing(""), mine: string[] = [];
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    let thinking = true;
    model.plan = request => met(request) ?? (!isTask(request) ? undefined : sinceUser(request).length > 3 ? Response.json({ error: { message: "bad request", type: "invalid_request_error" } }, { status: 400 }) : thinking && sinceUser(request).length === 3 ? slow.reply : doing([open, look, type], "")(request));
    await run(f, id);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 3), value => value);
    await theirs(f, chat, model, mine);
    await f.until(() => view(f, chat), value => !value.busy);
    thinking = false;
    slow.send(await callTool("ox_computer_observe", { purpose: "Look", screenshot: false }).arrayBuffer());
    const row = await f.until(async () => (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === id), task => (task.runs ?? []).some((run: any) => run.outcome === "failed"));
    expect(row.runs.map((run: any) => [run.outcome, /Part of it may be done/.test(run.said ?? "")])).toEqual([["failed", false]]);
  }, gates, alone);
}, 60_000);

test("BG-03o between two chats of the person's own whoever is there first keeps the computer, as before", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), slow = writing("It is open."), mine: string[] = [];
    mac.idle = 600;
    model.plan = request => !lastUser(request).endsWith("Open Copilot.") ? undefined : sinceUser(request).length ? slow.reply : callTool(open.name, { purpose: "Open it", ...open.args });
    await f.json(messages(other), "POST", { text: "Open Copilot." });
    await f.until(async () => mac.did("open_app").length, count => count > 0);
    await theirs(f, chat, model, mine);
    expect(mine[0]).toContain("in another chat right now");
    slow.end();
    await f.until(() => view(f, other), value => !value.busy);
  }, gates, alone);
}, 60_000);

test("BG-03d the same in Terminal, in Copilot's box there: what comes next goes out first, otherwise ⌃U takes it out; it is typed again and sent once, after their yes without another card", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "Fix the list" };
    const box = mac.before!;
    for (const kind of ["thinks", "sends", "card", "theirs too", "stays", "theirs just then"] as const) {
      const kept = kind.startsWith("theirs") ? `${line} And mine.` : kind === "stays" ? line : "";
      let asked = false;
      mac.before = kind === "stays" ? () => { if (mac.commands.at(-1)!.key !== "Control+u") box(); } : box;
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."];
      const chat = await newChat(f), slow = writing(""), answer = writing("Messages is open."), mine: string[] = [], results: string[] = [], from = mac.commands.length, did = () => mac.commands.slice(from), enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter", ...kind === "card" ? { commits: "Send it to Copilot" } : {} } };
      const steps = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, enter], work = doing(steps, "Copilot goes on.", results);
      const id = kind === "card" ? await made(f, model, chat, { ...wait, args: { ...wait.args, prompt: "Tell Copilot in Terminal to go on.", where } })
        : parsed((await turn(f, model, chat, [start({ name: "The list", where, lookFor: `Copilot is done, ${kind}`, then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
      let thinking = kind !== "card";
      const next = (request: { messages: Wire[] }) => thinking && sinceUser(request).length === 3 ? slow.reply : /may still stand there, or have gone out/.test(textOf(request.messages.at(-1)!.content)) ? say("It still stands there, so I left it.") : work(request);
      if (kind === "card") model.plan = request => met(request) ?? (isTask(request) ? next(request) : undefined);
      else looks(model, [finish(true, "Copilot is done.")], "", next);
      await run(f, id);
      const card = kind === "card" ? (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind : undefined;
      await f.until(async () => state.draft, value => value === line);
      // What is to be sent, to whom, and only this one time.
      if (card) expect([card.title, card.prompt.includes(`“${line}”`), card.options]).toEqual(["Send a message to GitHub Copilot in Terminal", true, ["Approve once", "I'll do it myself", "Deny"]]);
      const press = async () => { thinking = false; slow.send(await callTool("ox_computer_act", { purpose: "Do it", ...enter.args }).arrayBuffer()); };
      if (kind === "sends") setTimeout(() => void press(), 500);
      if (kind === "theirs too") state.draft = kept;
      // Between the last look and the key.
      if (kind === "theirs just then") mac.before = () => { box(); if (mac.commands.at(-1)!.op === "look" && !asked) { asked = true; queueMicrotask(() => { state.draft = kept; }); } };
      const took = await theirs(f, chat, model, mine, answer.reply), before = did().slice(0, did().findIndex(command => command.app === "Messages"));
      expect([kind, took < 3_000, mine[0]!.includes("in another chat"), state.draft, [...state.sent], before.filter(command => command.key === "Control+u").length]).toEqual([kind, true, false, kept, kind === "sends" ? [line] : [], ["thinks", "card", "stays"].includes(kind) ? 1 : 0]);
      if (!["sends", "card"].includes(kind)) await press();
      answer.end();
      if (card) {
        await f.until(() => view(f, chat), value => !value.busy);
        expect((await view(f, chat)).background[0].block.kind.promptId).toBe(card.promptId);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
      }
      const heard = (await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).at(-1)!;
      expect([kind, heard.kind, kept ? heard.summary.includes("I didn’t send the line") : heard.text, state.sent, state.draft, (await view(f, chat)).background ?? null]).toEqual([kind, kept ? "terminal" : "finished", kept ? true : "Copilot goes on.", kept ? [] : [line], kept, null]);
      if (card) expect(results.find(result => /Approved/.test(result))).toContain("isn't asked again");
      model.plan = undefined;
    }
  }), gates, alone);
}, 90_000);

test("BG-03e a command at a shell's prompt that waits on its card is taken off the line for the person's request; their yes holds for exactly that line in that folder", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "rm -rf build", waiting = shells.waiting, prompt = "ann@mac site % ";
    let folder = "/Users/ann/site";
    shells.waiting = async () => [{ tty: "ttys001", folder }];
    try {
      for (const kind of ["the same folder", "another folder"] as const) {
        mac.idle = 600; mac.text = prompt; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; folder = "/Users/ann/site";
        const chat = await newChat(f), mine: string[] = [], from = mac.commands.length, pressed = () => mac.commands.slice(from).filter(command => command.key === "Enter").length;
        const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `Clear, ${kind}`, prompt: "Delete the build folder of the site in Terminal." } });
        const work = doing([{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "It is gone.");
        model.plan = request => met(request) ?? (isTask(request) ? work(request) : undefined);
        await run(f, id);
        const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
        expect(mac.text).toBe(`${prompt}${line}`);
        await theirs(f, chat, model, mine);
        await f.until(() => view(f, chat), value => !value.busy);
        expect([kind, mine[0]!.includes("in another chat"), mac.text, pressed()]).toEqual([kind, false, prompt, 0]);
        if (kind === "another folder") folder = "/Users/ann/other/site";
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
        if (kind === "another folder") {
          const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
          // What the card says stands on the line, stands there once.
          expect([pressed(), again.prompt.split(line).length - 1]).toEqual([0, 1]);
          await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Deny" });
        }
        await told(f, chat);
        expect([kind, pressed()]).toEqual([kind, kind === "the same folder" ? 1 : 0]);
        model.plan = undefined;
      }
    } finally { shells.waiting = waiting; }
  }, gates, alone);
}, 90_000);

test("BG-03i in a terminal that can't be read ⌃U is pressed all the same, before the person's request has the computer, and after their yes it is asked once more; not where somebody has been there meanwhile", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), mine: string[] = [], line = "ls -la";
    mac.idle = 600;
    const id = await made(f, model, chat, { ...wait, args: { ...wait.args, prompt: "List the folder in iTerm2." } });
    const work = doing([{ name: "ox_computer_open_app", args: { app: "iTerm2" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "Listed.");
    model.plan = request => met(request) ?? (isTask(request) ? work(request) : undefined);
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind, typed = mac.commands.findIndex(command => command.text === line);
    await theirs(f, chat, model, mine);
    const between = mac.commands.slice(typed + 1, mac.commands.findIndex(command => command.app === "Messages")).filter(command => command.op === "act");
    expect([mine[0]!.includes("in another chat"), between.map(command => [command.key, command.pid])]).toEqual([false, [["Control+u", 909]]]);
    await f.until(() => view(f, chat), value => !value.busy);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
    expect(mac.did("act").filter(command => command.key === "Enter")).toHaveLength(0);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Approve once" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Listed."]);
    expect(mac.did("act").filter(command => command.key === "Enter")).toHaveLength(1);
    // The person has been at the Mac while the card waited, and may have left a line of their own.
    const second = await newChat(f), other = await made(f, model, second, { ...wait, args: { ...wait.args, name: "The next list", prompt: "List the folder in iTerm2." } }), from = mac.commands.length;
    await run(f, other);
    await f.until(() => view(f, second), value => !!value.background);
    mac.idle = 0; mac.send({ type: "local-input" }); await Bun.sleep(400); mac.idle = 600;
    await theirs(f, second, model, []);
    expect(mac.commands.slice(from).filter(command => command.key === "Control+u")).toEqual([]);
  }, gates, alone);
}, 60_000);

test("BG-03f its words are its own however long the card has waited, and also when the person only writes in the chat: they are taken out, and never taken for somebody else's", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), copilot = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }, pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    mac.idle = 600;
    // A card that has waited for eleven minutes.
    const chat = await newChat(f), mine: string[] = [], id = await made(f, model, chat, wait), work = doing([open, look, type, send], "Copilot has it.");
    model.plan = request => met(request) ?? (isTask(request) ? work(request) : undefined);
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    expect(mac.draft).toBe("Go");
    const clock = Date.now;
    Date.now = () => clock() + 11 * 60_000;
    try {
      await theirs(f, chat, model, mine);
      await f.until(() => view(f, chat), value => !value.busy);
      mac.app = copilot;
      expect([mine[0]!.includes("in another chat"), mac.draft]).toEqual([false, ""]);
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
      expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
      expect([pressed(), mac.draft]).toEqual([1, ""]);
    } finally { Date.now = clock; }
    // The person writes something that needs no computer, and the background wants to look at what it has typed.
    const other = await newChat(f), slow = writing(""), answer = writing("Hello."), line = "carry on", before = pressed(), typed = () => mac.did("act").filter(command => command.text === line).length;
    const own = parsed((await turn(f, model, other, [start({ name: "Storage cleanup", where: { app: "Terminal", named: "Export" }, lookFor: "The cleanup has finished", then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
    let thinking = true;
    looks(model, [finish(true, "The cleanup has finished.")], "", request => thinking && sinceUser(request).length === 3 ? slow.reply : doing([open, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "Copilot carries on.")(request));
    await run(f, own);
    await f.until(async () => model.requests.some(request => finishing(request) && sinceUser(request).length === 3), value => value);
    expect(typed()).toBe(1);
    const plan = model.plan!;
    model.plan = request => lastUser(request).endsWith("Hello there.") ? answer.reply : plan(request);
    await f.json(messages(other), "POST", { text: "Hello there." });
    await f.until(async () => model.requests.some(request => lastUser(request).endsWith("Hello there.")), value => value);
    thinking = false;
    slow.send(await callTool("ox_computer_observe", { purpose: "Look again", screenshot: false }).arrayBuffer());
    await f.until(async () => mac.draft === "" && f.host.computer!.agentTask === null, value => value);
    // Nor does it keep the computer while it waits.
    expect([mac.draft, pressed() - before, f.host.computer!.agentTask]).toEqual(["", 0, null]);
    answer.end();
    expect((await told(f, other)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "Copilot carries on."]]);
    expect([typed(), pressed() - before, mac.draft]).toEqual([2, 1, ""]);
  }, gates, alone);
}, 90_000);

test("BG-03g a last step of several parts that has begun waits for their request and goes on from where it was: nothing is done twice, and they aren't told that it is half done", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), another = await newChat(f), mac = await macApp(f), slow = writing(""), answer = writing("Messages is open."), story = writing("Once upon a time."), mine: string[] = [], told_: string[] = [];
    mac.idle = 600; mac.button = "New chat";
    const id = await made(f, model, chat, wait), first: Step = { name: "ox_computer_act", args: { action: "click", target: { element: "b1" } } }, parts = [open, look, first, type];
    let thinking = true;
    model.plan = request => {
      if (!isTask(request)) return lastUser(request).includes("Tell me a story") ? story.reply : met(request);
      const have = sinceUser(request).map(message => textOf(message.content)), back = have.findIndex(result => /in between/.test(result)), at = back < 0 ? have.length : have.length - back - 1;
      if (back < 0) { if (at === 3 && thinking) return slow.reply; return parts[at] ? callTool(parts[at]!.name, { purpose: "Do it", ...parts[at]!.args }) : say("It is written."); }
      if (!at) told_.push(have[back]!);
      const rest = [open, look, type][at];
      return rest ? callTool(rest.name, { purpose: "Go on", ...rest.args }) : say("It is written.");
    };
    await run(f, id);
    await f.until(async () => mac.did("act").length, count => count === 1);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 3), value => value);
    expect(await theirs(f, chat, model, mine, answer.reply)).toBeLessThan(3_000);
    // It waits while they are being answered, and the list says so, also a page that is open already.
    thinking = false;
    const events: string[] = [];
    f.host.subscribe(event => { events.push(event.type); });
    slow.send(await callTool("ox_computer_act", { purpose: "Do it", ...type.args }).arrayBuffer());
    expect(await f.until(async () => (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === id).waitsForComputer ?? false, value => value)).toBe(true);
    expect(events).toContain("schedules");
    await Bun.sleep(4_000);
    // Then for the next one. Together that is longer than a run may work.
    await f.json(messages(another), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    answer.end();
    await Bun.sleep(4_000);
    expect([told_.length, mac.did("act").length]).toEqual([0, 1]);
    story.end();
    expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "It is written."]]);
    expect([mac.did("act").map(command => command.action), mac.did("open_app").map(command => command.app), told_.length]).toEqual([["click", "type"], ["GitHub Copilot", "Messages", "GitHub Copilot"], 1]);
  }, { ...gates, OPENOX_RUN_LIMIT_MS: "7000" }, alone);
}, 60_000);

test("BG-03h a card that waits keeps nobody from the computer: another task of the background looks there meanwhile, and after the yes the first goes on without another card", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), second: string[] = [];
    mac.idle = 600;
    const id = await made(f, model, chat, wait), other = await made(f, model, chat, { ...wait, args: { ...wait.args, name: "The other", prompt: "Write Hi into Messages.", condition: "The second cleanup has finished" } });
    const isOther = (request: { messages: Wire[] }) => isTask(request) && lastUser(request).includes("Write Hi into Messages"), work = doing([open, look, type, send], "Copilot has it."), hi = doing([{ name: "ox_computer_open_app", args: { app: "Messages" } }, look], "Messages is open.", second);
    model.plan = request => met(request) ?? (isOther(request) ? hi(request) : isTask(request) ? work(request) : undefined);
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    expect(mac.draft).toBe("Go");
    await run(f, other);
    const lines_ = await f.until(async () => lines(await view(f, chat)), value => value.some(line => line.kind === "finished"));
    expect(lines_.filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Messages is open."]);
    expect([mac.did("open_app").at(-1)!.app, (await view(f, chat)).background[0].block.kind.promptId]).toEqual(["Messages", card.promptId]);
    mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
    expect(mac.draft).toBe("");
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    const all = await f.until(async () => lines(await view(f, chat)).filter(line => line.kind === "finished"), value => value.length === 2);
    expect([all.map(line => line.text ?? null), mac.did("act").filter(command => command.key === "Enter").length]).toEqual([["Messages is open.", "Copilot has it."], 1]);
  }, gates, alone);
}, 60_000);

test("BG-03j what is still on its way after two seconds is cut off: a look is taken again, and of a key the background hears that it may have gone out", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    for (const kind of ["a look", "a key"] as const) {
      const chat = await newChat(f), mine: string[] = [], results: string[] = [], from = mac.commands.length, did = () => mac.commands.slice(from);
      mac.idle = 600; mac.draft = "";
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } }), enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Tab" } };
      let sent = 0;
      // The Mac app gets this one, and doesn't get to answer.
      mac.before = () => { const { op, key } = mac.commands.at(-1)!; if (op !== (kind === "a look" ? "observe" : "act") || kind === "a key" && key !== "Tab") return; mac.hold = op; setTimeout(() => { mac.hold = ""; }, 0); sent++; mac.before = undefined; };
      model.plan = request => {
        if (!isTask(request)) return met(request);
        const have = sinceUser(request).map(message => textOf(message.content)), cut = have.findIndex(result => /OxError/.test(result)), at = cut < 0 ? have.length : have.length - cut - 1, steps = kind === "a look" ? [open, look] : [open, look, type, enter];
        if (cut >= 0 && !at) results.push(have[cut]!);
        const next = (cut < 0 ? steps : [open, look])[at];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(cut < 0 ? "Never cut." : "Looked again.");
      };
      await run(f, id);
      await f.until(async () => sent, count => count === 1);
      const took = await theirs(f, chat, model, mine);
      expect([kind, took > 1_800, took < 3_500, mine[0]!.includes("in another chat")]).toEqual([kind, true, true, false]);
      expect([kind, (await told(f, chat)).map(line => [line.kind, line.text ?? null])]).toEqual([kind, [["finished", "Looked again."]]]);
      expect([kind, results.length, results[0]!.includes("isn't certain"), results[0]!.includes("nothing was done just now")]).toEqual([kind, 1, kind === "a key", kind === "a look"]);
      expect(did().filter(command => command.key === "Tab")).toHaveLength(kind === "a key" ? 1 : 0);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03k only the message they asked for word by word is kept from words that stand there already: in a note or an address bar the background types as anybody does", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    model.plan = request => met(request) ?? (isTask(request) ? doing([open, look, type], "It is written.")(request) : undefined);
    mac.before = () => { if (mac.commands.at(-1)!.op === "observe") mac.draft = "First line. "; };
    await run(f, id);
    expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "It is written."]]);
    expect(mac.draft).toBe("First line. Go");
  }, gates, alone);
}, 60_000);

test("BG-03p a yes holds for the step on its card and nothing else, and once: another step, the same one in another app or a second time, or a window that says something else by then, is asked for again", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), acts = () => mac.did("act").filter(command => command.action === "click").length;
    const order: Step = { name: "ox_computer_act", args: { action: "click", target: { element: "b1" }, commits: "Order one for $95" } }, cancel: Step = { ...order, args: { ...order.args, commits: "Delete the whole cart" } };
    for (const kind of ["as it was", "another price", "another step", "another app", "twice"] as const) {
      const chat = await newChat(f), mine: string[] = [], before = acts();
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; mac.shows = ["Total $95"]; mac.button = "Buy";
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The order, ${kind}`, prompt: "Order one in Google Chrome." } }), chrome: Step = { name: open.name, args: { app: "Google Chrome" } };
      model.plan = request => {
        if (!isTask(request)) return met(request);
        const have = sinceUser(request).map(message => textOf(message.content)), back = have.findLastIndex(result => /Approved/.test(result)), next = [kind === "another app" && back >= 0 ? { ...chrome, args: { app: "Superhuman" } } : chrome, look, kind === "another step" && back >= 0 ? cancel : order, ...kind === "twice" && back >= 0 ? [order] : []][have.length - back - 1];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("It is ordered.");
      };
      await run(f, id);
      const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
      expect(card.prompt).toContain("Order one for $95");
      await theirs(f, chat, model, mine);
      await f.until(() => view(f, chat), value => !value.busy);
      if (kind === "another price") mac.shows = ["Total $140"];
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
      if (kind !== "as it was") {
        const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
        expect([kind, acts() - before]).toEqual([kind, kind === "twice" ? 1 : 0]);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Deny" });
      }
      expect((await told(f, chat)).filter(line => line.kind === "finished")).toHaveLength(1);
      expect([kind, acts() - before]).toEqual([kind, kind === "as it was" || kind === "twice" ? 1 : 0]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03q text the background had finished, taken out while it wrote its last words, isn't called written: it is typed again first, also where those words come while the text is being taken out; where they come before that, it stays", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), typed = () => mac.did("act").filter(command => command.text === "Go").length;
    for (const ends of ["afterwards", "just then", "before that"] as const) {
      const chat = await newChat(f), slow = writing("It is written."), mine: string[] = [], before = typed();
      mac.idle = 600; mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = ""; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${ends}` } });
      // Where it has only looked besides, and said how far it is, nothing is done twice by another try.
      const looksUp: Step = { name: "execute", args: { source: 'await ox.user.progress({ purpose: "Tell them", message: "Nearly there" }); return await ox.todo.list({ purpose: "Look" });' } };
      let first = true;
      model.plan = request => met(request) ?? (!isTask(request) ? undefined : first && sinceUser(request).length === 4 ? (first = false, slow.reply) : doing([open, look, looksUp, type], "It is written.")(request));
      await run(f, id);
      await f.until(async () => !first, value => value);
      // The Mac app takes a second for the first of the two keys.
      if (ends === "just then") mac.before = () => { const { key, id: command } = mac.commands.at(-1)!; if (key !== "ControlOrMeta+a") return; mac.before = undefined; slowly(mac, command, 1_000); slow.end(); };
      if (ends === "before that") setTimeout(() => slow.end(), 700);
      await theirs(f, chat, model, mine);
      expect([ends, mine[0]]).toEqual([ends, expect.stringContaining('"Messages"')]);
      await f.until(() => view(f, chat), value => !value.busy);
      if (ends === "afterwards") slow.end();
      expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["It is written."]);
      mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 };
      expect([ends, typed() - before, mac.draft]).toEqual([ends, ends === "before that" ? 1 : 2, "Go"]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03r while its words are being taken out, neither a Return of the background's nor a yes gets in between", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    for (const kind of ["a Return", "a yes"] as const) {
      const chat = await newChat(f), slow = writing(""), mine: string[] = [], before = pressed();
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } }), own = kind === "a Return" ? parsed((await turn(f, model, chat, [start({ name: "Storage cleanup", where: { app: "Terminal", named: "Export" }, lookFor: "The cleanup has finished", then: "In GitHub Copilot, type: Go", asked: { app: "GitHub Copilot", text: "Go", key: "Enter" } })], [], `${words}: once it's done, type “Go”.`)).results[0]!).id as string : id;
      let thinking = kind === "a Return";
      const steps = kind === "a Return" ? [open, look, type, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }] : [open, look, type, send], next = (request: { messages: Wire[] }) => thinking && sinceUser(request).length === 3 ? slow.reply : doing(steps, "Copilot has it.")(request);
      if (kind === "a Return") looks(model, [finish(true, "The cleanup has finished.")], "", next); else model.plan = request => met(request) ?? (isTask(request) ? next(request) : undefined);
      await run(f, own);
      const card = kind === "a yes" ? (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind : undefined;
      if (kind === "a Return") await f.until(async () => model.requests.some(request => finishing(request) && sinceUser(request).length === 3), value => value);
      // The Mac app takes half a second for the first of the two keys.
      let at = 0;
      mac.before = () => {
        const last = mac.commands.at(-1)!;
        if (last.key !== "ControlOrMeta+a") return;
        const tell = mac.send;
        mac.before = undefined; at = mac.commands.length;
        mac.send = value => { if ((value as { id?: string }).id !== last.id) return tell(value); mac.send = tell; setTimeout(() => tell(value), 600); };
        if (card) void f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
        else { thinking = false; void callTool("ox_computer_act", { purpose: "Do it", action: "press", key: "Enter" }).arrayBuffer().then(bytes => slow.send(bytes)); }
      };
      await theirs(f, chat, model, mine);
      const between = mac.commands.slice(at, at + mac.commands.slice(at).findIndex(command => command.app === "Messages"));
      expect([kind, at > 0, between.filter(command => command.key === "Enter").length]).toEqual([kind, true, 0]);
      expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
      // Sent once, and after it was typed again.
      const did = mac.commands.slice(at).filter(command => command.op === "act" && (command.text === "Go" || command.key === "Enter")).map(command => command.text ?? command.key);
      expect([kind, did, pressed() - before]).toEqual([kind, ["Go", "Enter"], 1]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03s where its words couldn't be taken out, it hears so after the yes and sends what stands there, once and without another card", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), mine: string[] = [], results: string[] = [];
    mac.idle = 600; mac.sticks = true;
    const id = await made(f, model, chat, wait);
    model.plan = request => {
      if (!isTask(request)) return met(request);
      const have = sinceUser(request).map(message => textOf(message.content)), back = have.findLastIndex(result => /Approved/.test(result)), next = (back < 0 ? [open, look, type, send] : /still stand/.test(have[back]!) ? [open, look, send] : [open, look, type, send])[have.length - back - 1];
      results.push(...have.slice(-1));
      return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("Copilot has it.");
    };
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    await theirs(f, chat, model, mine);
    await f.until(() => view(f, chat), value => !value.busy);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
    expect(results.find(result => /Approved/.test(result))).toMatch(/still stand.*isn't asked again/s);
    expect(mac.did("act").filter(command => command.text === "Go" || command.key === "Enter").map(command => command.text ?? command.key)).toEqual(["Go", "Enter"]);
  }, gates, alone);
}, 60_000);

test("BG-03u what it has typed in an app that isn't in front any more stays there, and it hears so", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing(""), mine: string[] = [], results: string[] = [];
    mac.idle = 600;
    const id = await made(f, model, chat, wait), mail: Step = { name: open.name, args: { app: "Mail" } };
    let thinking = true;
    model.plan = request => {
      if (!isTask(request)) return met(request);
      const have = sinceUser(request).map(message => textOf(message.content)), back = have.findIndex(result => /in between/.test(result)), next = back < 0 ? [open, look, type, mail][have.length] : [open, look, send][have.length - back - 1];
      results.push(...have.slice(-1));
      return back < 0 && have.length === 4 && thinking ? slow.reply : next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("Copilot has it.");
    };
    await run(f, id);
    await f.until(async () => mac.did("open_app").length, count => count === 2);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 4), value => value);
    await theirs(f, chat, model, mine);
    await f.until(() => view(f, chat), value => !value.busy);
    thinking = false;
    slow.send(await callTool(open.name, { purpose: "Go back", ...open.args }).arrayBuffer());
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    expect(results.filter(result => /in between/.test(result)).map(result => /may still stand there, or have gone out/.test(result))).toEqual([true]);
    expect(mac.did("act").map(command => command.text ?? command.key)).toEqual(["Go"]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
  }, gates, alone);
}, 60_000);

test("BG-03t the waiting card of one task doesn't hold up a step they dictated for another, nor a second card of the same task", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    mac.idle = 600;
    const id = await made(f, model, chat, wait), dictated = async (name: string, text: string) => parsed((await turn(f, model, chat, [start({ name, where: { app: "Terminal", named: "Export" }, lookFor: `${name} has finished`, then: `In Messages, type: ${text}`, asked: { app: "Messages", text, key: "Enter" } })], [], `${words}: once it's done, type “${text}” in Messages.`)).results[0]!).id as string;
    const second = await dictated("The second cleanup", "carry on"), third = await dictated("The third cleanup", "and stop then"), work = doing([open, look, type, send, type, send], "Copilot has both.");
    looks(model, [finish(true, "It has finished.")], "", request => doing([{ name: open.name, args: { app: "Messages" } }, look, { ...type, args: { action: "type", text: lastUser(request).includes("and stop then") ? "and stop then" : "carry on" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "It carries on.")(request));
    const plan = model.plan!;
    model.plan = request => met(request) ?? (isTask(request) ? work(request) : plan(request));
    const finished = async (count: number) => (await f.until(async () => lines(await view(f, chat)).filter(line => line.kind === "finished"), value => value.length >= count)).map(line => line.text ?? null), cardOf = async (not?: string) => (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== not)).background[0].block.kind.promptId as string;
    await run(f, id);
    const card = await cardOf();
    await run(f, second);
    expect([await finished(1), pressed()]).toEqual([["It carries on."], 1]);
    // After the first yes it asks a second time, which holds nobody up either.
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card, answer: "Approve once" });
    const next = await cardOf(card);
    await run(f, third);
    expect(await finished(2)).toEqual(["It carries on.", "It carries on."]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: next, answer: "Deny" });
    expect((await finished(3)).at(-1)).toBe("Copilot has both.");
  }, gates, alone);
}, 60_000);

test("BG-03v a Mac that OpenOx unlocked for the background is locked while that waits for their request, and unlocked again when it goes on", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f, { unlockSaved: true, guards: true }), slow = writing(""), story = writing("Once upon a time."), opened = () => mac.commands.filter(command => command.op === "unlock").length;
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    let thinking = true;
    model.plan = request => {
      if (lastUser(request).includes("Tell me a story")) return story.reply;
      if (!isTask(request)) return met(request);
      if (!sinceUser(request).length && !mac.locked) mac.status(true);
      return thinking && sinceUser(request).length === 2 ? slow.reply : doing([open, look, type], "It is written.")(request);
    };
    await run(f, id);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 2), value => value);
    expect([mac.locked, opened()]).toEqual([false, 1]);
    await f.json(messages(other), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    thinking = false;
    slow.send(await callTool("ox_computer_act", { purpose: "Do it", ...type.args }).arrayBuffer());
    const at = Date.now();
    expect(await f.until(async () => mac.locked, value => value)).toBe(true);
    expect(Date.now() - at).toBeLessThan(6_000);
    story.end();
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["It is written."]);
    expect([opened(), await f.until(async () => mac.locked, value => value)]).toEqual([2, true]);
  }, { ...gates, OPENOX_LOCK_RETRY_MS: "60" }, alone);
}, 60_000);

test("BG-03w a Return that was on its way as the two seconds ran out isn't called unsent: the background looks whether it went out, and doesn't send it a second time", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    // The Mac app says so just before the box is looked at, while it is, or long after.
    for (const says of [2_250, 2_500, 2_900]) {
      const chat = await newChat(f), mine: string[] = [], results: string[] = [], before = pressed(), enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter" } };
      mac.idle = 600; mac.draft = ""; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const own = parsed((await turn(f, model, chat, [start({ name: `Storage cleanup ${says}`, where: { app: "Terminal", named: "Export" }, lookFor: `The cleanup has finished ${says}`, then: "In GitHub Copilot, type: carry on", asked: { app: "GitHub Copilot", text: "carry on", key: "Enter" } })], [], `${words}: once it's done, type “carry on”.`)).results[0]!).id as string;
      looks(model, [finish(true, "The cleanup has finished.")], "", request => {
        const have = sinceUser(request).map(message => textOf(message.content)), cut = have.findIndex(result => /OxError/.test(result)), next = cut < 0 ? [open, look, { ...type, args: { action: "type", text: "carry on" } }, enter, look][have.length] : [open, look, look][have.length - cut - 1];
        results.push(...have.slice(-1));
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("Copilot carries on.");
      });
      let gone = false;
      mac.before = () => { const { key, id } = mac.commands.at(-1)!; if (key !== "Enter") return; mac.before = undefined; gone = true; slowly(mac, id, says);
        if (says === 2_500) mac.before = () => { const { fields, id: look } = mac.commands.at(-1)!; if (fields !== "focus") return; mac.before = undefined; const tell = mac.send; mac.send = value => { if ((value as { id?: string }).id !== look) return tell(value); mac.send = tell; setTimeout(() => tell(value), 500); }; }; };
      await run(f, own);
      await f.until(async () => gone, value => value);
      expect(await theirs(f, chat, model, mine)).toBeLessThan(3_500);
      expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot carries on."]);
      expect([says, pressed() - before, results.filter(result => says < 2_900 ? /in between|isn't certain/.test(result) : /wasn't sent/.test(result))]).toEqual([says, 1, []]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-03x what allowed a step isn't used up when the step is held back before its key: neither the permission for a line they dictated nor their yes", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "Fix the list" }, box = mac.before!;
    for (const kind of ["dictated", "a yes"] as const) {
      mac.before = box; mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."];
      const chat = await newChat(f), mine: string[] = [], enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter", ...kind === "a yes" ? { commits: "Send it to Copilot" } : {} } }, steps = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, enter], next = doing(steps, "Copilot goes on.");
      const id = kind === "a yes" ? await made(f, model, chat, { ...wait, args: { ...wait.args, prompt: "Tell Copilot in Terminal to go on.", where } })
        : parsed((await turn(f, model, chat, [start({ name: "The list", where, lookFor: "Copilot is done", then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
      if (kind === "a yes") model.plan = request => met(request) ?? (isTask(request) ? next(request) : undefined); else looks(model, [finish(true, "Copilot is done.")], "", next);
      /** The last look before the key takes so long that their request has the computer by then. */
      const holdLast = (which: number) => { let seen = 0, typed = false, held = false; mac.before = () => { box(); const { op, text, id: command } = mac.commands.at(-1)!; if (text === line) { typed = true; seen = 0; return; } if (typed && op === "look" && ++seen === which && !held) { held = true; mac.before = box; slowly(mac, command, 2_700); void theirs(f, chat, model, mine); } }; return () => held; };
      if (kind === "dictated") {
        const held = holdLast(2);
        await run(f, id);
        await f.until(async () => held(), value => value);
      } else {
        await run(f, id);
        const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
        await theirs(f, chat, model, []);
        await f.until(() => view(f, chat), value => !value.busy);
        const held = holdLast(1);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
        await f.until(async () => held(), value => value);
      }
      expect((await told(f, chat)).filter(item => item.kind === "finished").map(item => item.text ?? null)).toEqual(["Copilot goes on."]);
      expect([kind, state.sent, state.draft, (await view(f, chat)).background ?? null]).toEqual([kind, [line], "", null]);
      model.plan = undefined;
    }
  }), gates, alone);
}, 90_000);

test("BG-03y a yes for words is for the conversation they stood in: once anybody has gone elsewhere in that app, be it the person, their request or the background, it is asked for again; to have looked there, or at another app, or to have clicked into the box changes nothing", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length, click = (element: string): Step => ({ name: "ox_computer_act", args: { action: "click", target: { element } } });
    const goes = { "their request looked there": [open, look], "their request clicked there": [open, look, click("b1")], "their request wrote there": [open, look, { ...type, args: { action: "type", text: "Hi" } }, send], "their request was stopped as it clicked": [open, look, click("b1")] } as Record<string, Step[]>, elsewhere: Step[] = [{ name: open.name, args: { app: "Messages" } }];
    const act = (args: Record<string, unknown>): Step => ({ name: "ox_computer_act", args }), does = { "it clicked elsewhere": [click("b1")], "it pressed a key elsewhere": [act({ action: "press", key: "ControlOrMeta+n" })], "it clicked into the box and emptied it": [click("m1"), act({ action: "press", key: "ControlOrMeta+a" }), act({ action: "press", key: "Backspace" })], "it scrolled": [act({ action: "scroll", deltaY: 100 })],
      "it clicked into the box by its place": [act({ action: "click", target: { x: 0.4, y: 0.85 } })], "it typed at something else": [act({ action: "type", text: "Go", target: { element: "b1" } })] } as Record<string, Step[]>;
    for (const [kind, asks] of [["their request looked there", false], ["their request clicked there", true], ["their request wrote there", true], ["their request was stopped as it clicked", true], ["the person was there", true], ["the person was in another app", false], ["somebody was at a Mac that doesn't say where", true], ["nobody was at a Mac that doesn't say where", false],
      ["a device was in control", true], ["it clicked elsewhere", true], ["it pressed a key elsewhere", true], ["it clicked into the box and emptied it", false], ["it scrolled", false], ["it clicked into the box by its place", false], ["it typed at something else", true]] as const) {
      const chat = await newChat(f), its = does[kind] ?? [];
      mac.idle = 600; mac.used = {}; mac.button = "New chat"; mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = "";
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } });
      model.plan = request => {
        const have = sinceUser(request).map(message => textOf(message.content)), theirs = lastUser(request).endsWith("Go there for me."), back = have.findLastIndex(result => /Approved/.test(result));
        if (!theirs && !isTask(request)) return met(request);
        const next = theirs ? (goes[kind] ?? elsewhere)[have.length] : [open, look, ...back >= 0 ? its : [], ...back >= 0 && kind === "it typed at something else" ? [] : [type], send][have.length - back - 1];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(theirs ? "Done." : "Copilot has it.");
      };
      await run(f, id);
      const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
      // The Mac app has done it, but its word comes too late.
      if (kind === "their request was stopped as it clicked") mac.before = () => { const { action, id: command } = mac.commands.at(-1)!; if (action !== "click") return; mac.before = undefined; slowly(mac, command, 1_500); void f.json(`/api/conversations/${chat}/stop`, "POST"); };
      await f.json(messages(chat), "POST", { text: "Go there for me." });
      if (kind === "their request wrote there") await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt.id, answer: "Approve once" });
      await f.until(() => view(f, chat), value => !value.busy && (kind === "their request was stopped as it clicked" ? !mac.before : read(value).includes("Done.")));
      const before = pressed();
      // Nobody's agent has the computer at that moment, so the Mac app says nothing by itself.
      if (kind === "the person was there") Object.assign(mac, { idle: 0, used: { "com.github.githubapp": 0 } });
      if (kind === "the person was in another app") Object.assign(mac, { idle: 0, used: { "com.apple.MobileSMS": 0 } });
      if (kind.endsWith("doesn't say where")) Object.assign(mac, { idle: kind.startsWith("somebody") ? 0 : 600, used: undefined });
      if (kind === "a device was in control") Object.assign(f.host.computer!, { controlledAt: Date.now() });
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
      if (asks) {
        const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
        expect([kind, pressed() - before, again.promptId !== card.promptId]).toEqual([kind, 0, true]);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Approve once" });
      }
      expect([kind, (await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null), pressed() - before]).toEqual([kind, ["Copilot has it."], 1]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 120_000);

test("BG-03ae a look that was cut off leaves another tab of the terminal in front, so a yes for words in the first one is asked for again; one that has gone back to it changes nothing", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "Fix the list" }, box = mac.before!;
    for (const cut of [true, false]) {
      mac.before = box; mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."];
      const chat = await newChat(f), mine: string[] = [], enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: "Send it to Copilot" } }, steps = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, enter];
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The list, ${cut}`, prompt: "Tell Copilot in Terminal to go on.", where } }), other = parsed((await turn(f, model, chat, [start({ name: "The build", where, lookFor: `The build in the other tab is through, ${cut}` })])).results[0]!).id as string;
      model.plan = request => {
        const have = sinceUser(request);
        const seen: Step[] = [{ name: open.name, args: { app: "Terminal" } }, { name: look.name, args: { screenshot: false, tab: 1 } }, finish(false, "Still going.")], next = looking(request) && seen[have.length];
        if (looking(request)) return next ? callTool(next.name, { purpose: "Look at the other tab", ...next.args }) : say("Still going.");
        return met(request) ?? (isTask(request) ? doing(steps, "Copilot goes on.")(request) : undefined);
      };
      await run(f, id);
      const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind, keys = () => mac.did("act").filter(command => command.key?.startsWith("ControlOrMeta+Shift+")).map(command => command.key), from = keys().length;
      let held = false;
      if (cut) mac.before = () => { box(); const { op, id: command } = mac.commands.at(-1)!; if (op !== "observe" || held || keys().length === from) return; held = true; slowly(mac, command, 2_700); void theirs(f, chat, model, mine); };
      await run(f, other);
      await f.until(async () => cut ? mine.length : keys().length - from, count => count >= (cut ? 1 : 2));
      await f.until(() => view(f, chat), value => !value.busy);
      expect([cut, keys().slice(from)]).toEqual([cut, cut ? ["ControlOrMeta+Shift+]"] : ["ControlOrMeta+Shift+]", "ControlOrMeta+Shift+["]]);
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
      if (cut) {
        const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
        expect([again.promptId !== card.promptId, state.sent]).toEqual([true, []]);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Approve once" });
      }
      expect([cut, (await told(f, chat)).filter(item => item.kind === "finished").map(item => item.text ?? null), state.sent]).toEqual([cut, ["Copilot goes on."], [line]]);
      await f.json(`/api/schedules/${other}`, "DELETE").catch(() => {});
      model.plan = undefined;
    }
  }), gates, alone);
}, 60_000);

test("BG-03aa where a message box can't be read nobody can say what became of the words: the background hears so and doesn't type them twice, whoever types there next hears of them first, and a yes lasts no longer than its card", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), mine: string[] = [], results: string[] = [], typed = (text: string) => mac.did("act").filter(command => command.text === text).length, hello: Step = { ...type, args: { action: "type", text: "Hello" } };
    mac.idle = 600; mac.mute = true;
    const id = await made(f, model, chat, wait);
    let typedFirst = -1;
    model.plan = request => {
      const have = sinceUser(request).map(message => textOf(message.content)), theirs = lastUser(request).endsWith("Write Hello there.");
      if (theirs) {
        mine.push(...have.slice(-1));
        if (/may still stand/.test(mine.at(-1) ?? "") && typedFirst < 0) typedFirst = typed("Hello");
        const next = [open, look, hello, hello][have.length];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("It is there.");
      }
      if (!isTask(request)) return met(request);
      results.push(...have.slice(-1));
      const back = have.findLastIndex(result => /Approved/.test(result)), next = (back < 0 ? [open, look, type, send] : [open, look, send])[have.length - back - 1];
      return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("Copilot has it.");
    };
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    await f.json(messages(chat), "POST", { text: "Write Hello there." });
    await f.until(() => view(f, chat), value => !value.busy && read(value).includes("It is there."));
    // It heard of the other words, and which they are, before it typed its own, once.
    expect([typedFirst, mine.filter(result => /may still stand in GitHub Copilot: “Go”/.test(result)).length, typed("Hello")]).toEqual([0, 1, 1]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    const again = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
    expect(results.find(result => /Approved/.test(result))).toMatch(/may still stand in GitHub Copilot(?!.*isn't asked again)/s);
    expect([typed("Go"), mac.did("act").filter(command => command.key === "Enter").length]).toEqual([1, 0]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: again.promptId, answer: "Approve once" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
    expect([typed("Go"), mac.did("act").filter(command => command.key === "Enter").length]).toEqual([1, 1]);
    // What it had finished before it went on elsewhere is nobody's to take out, once it is over.
    const next = await newChat(f), slow = writing("It is noted."), mail: Step = { name: open.name, args: { app: "Mail" } }, note = await made(f, model, next, { ...wait, args: { ...wait.args, name: "The total" } }), heard: string[] = [];
    mac.draft = "";
    model.plan = request => {
      const have = sinceUser(request), theirs = lastUser(request).endsWith("Write Hello there.");
      if (!theirs && !isTask(request)) return met(request);
      if (theirs) heard.push(...have.slice(-1).map(message => textOf(message.content)));
      const step = (theirs ? [open, look, hello] : [open, look, type, mail])[have.length];
      return step ? callTool(step.name, { purpose: "Do it", ...step.args }) : theirs ? say("It is there.") : have.length === 4 ? slow.reply : say("It is noted.");
    };
    model.requests.length = 0;
    await run(f, note);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 4), value => value);
    await theirs(f, next, model, []);
    slow.end();
    await told(f, next);
    await f.json(messages(next), "POST", { text: "Write Hello there." });
    await f.until(() => view(f, next), value => !value.busy && read(value).includes("It is there."));
    expect([heard.filter(result => /may still stand/.test(result)), typed("Hello")]).toEqual([[], 2]);
    // Nor is anybody told of a box that can be read and is empty by then.
    const last = await newChat(f), third = await made(f, model, last, { ...wait, args: { ...wait.args, name: "The last note" } }), said: string[] = [];
    Object.assign(mac, { mute: false, sticks: true, app: { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }, draft: "" });
    model.plan = request => {
      const have = sinceUser(request), theirs = lastUser(request).endsWith("Write Hello there.");
      if (!theirs && !isTask(request)) return met(request);
      if (theirs) said.push(...have.slice(-1).map(message => textOf(message.content)));
      const step = (theirs ? [open, look, hello] : [open, look, type, send])[have.length];
      return step ? callTool(step.name, { purpose: "Do it", ...step.args }) : say(theirs ? "It is there." : "It is over.");
    };
    await run(f, third);
    const waits = (await f.until(() => view(f, last), value => !!value.background)).background[0].block.kind, keys = mac.did("act").length;
    mac.before = () => { if (mac.commands.at(-1)!.op !== "open_app") return; mac.before = undefined; mac.sticks = false; mac.draft = ""; };
    await f.json(messages(last), "POST", { text: "Write Hello there." });
    await f.until(() => view(f, last), value => !value.busy && read(value).includes("It is there."));
    expect([mac.did("act").slice(keys).map(command => command.key ?? command.text), said.filter(result => /may still stand/.test(result))]).toEqual([["ControlOrMeta+a", "Backspace", "Hello"], []]);
    await f.json(`/api/conversations/${last}/respond`, "POST", { promptId: waits.promptId, answer: "Deny" });
    await told(f, last);
  }, gates, alone);
}, 60_000);

test("BG-03ab a last step that was finished but for its text isn't begun again where it had done anything else: what it did is told, with a line about the text", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), clicks = () => mac.did("act").filter(command => command.action === "click").length, note: Step = { name: "execute", args: { source: 'return await ox.todo.create({ purpose: "Note it", title: "Call Ann" });' } }, first: Step = { name: "ox_computer_act", args: { action: "click", target: { element: "b1" } } };
    const gone = "The text I had typed was taken out again, because the computer was needed for something else. It wasn’t sent.";
    const sends: Step = { name: "execute", args: { source: 'try { await ox.service.invoke({ purpose: "Tell Ann", name: "api:mail:send" }); } catch {} return "Asked";' } };
    for (const [kind, steps, says, hears] of [["a service", [sends, open, look, type], "Ann knows.", `Ann knows.\n\n${gone}`], ["a to-do", [note, open, look, type], "It is noted.", `It is noted.\n\n${gone}`], ["a click, and no words", [open, look, first, type], "NOTHING", `The cleanup has finished.\n\n${gone}`]] as const) {
      const chat = await newChat(f), slow = writing(says), mine: string[] = [], before = clicks(), list = async () => (await f.json<any>("/api/todos")).todos.length as number, had = await list();
      mac.idle = 600; mac.button = "New chat"; mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = "";
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } });
      let tries = 0;
      model.plan = request => { if (!isTask(request)) return met(request); const at = sinceUser(request).length, next = steps[at]; if (!at) tries++; return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : tries > 1 ? say("It did it all once more.") : slow.reply; };
      await run(f, id);
      await f.until(async () => model.requests.some(request => isTask(request) && lastUser(request).includes("Write Go") && sinceUser(request).length === 4), value => value);
      await theirs(f, chat, model, mine);
      await f.until(() => view(f, chat), value => !value.busy);
      slow.end();
      const heard = (await told(f, chat)).filter(line => line.kind === "finished");
      expect([kind, heard.map(line => line.text ?? line.summary), tries, await list() - had, clicks() - before]).toEqual([kind, [hears], 1, kind === "a to-do" ? 1 : 0, kind === "a click, and no words" ? 1 : 0]);
      model.plan = undefined; model.requests.length = 0;
    }
  }, gates, alone);
}, 60_000);

test("BG-03ac a step that was held back before its key isn't called half done when the person sits down at the computer then: it is tried again once they have left, with the same permission", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "Fix the list" }, box = mac.before!, chat = await newChat(f), mine: string[] = [];
    mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
    const steps = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }];
    const id = parsed((await turn(f, model, chat, [start({ name: "The list", where, lookFor: "Copilot is done", then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
    looks(model, [finish(true, "Copilot is done.")], "", doing(steps, "Copilot goes on."));
    // The last look before the key takes so long that their request has the computer by then, and as that is done they are at the Mac themselves.
    let seen = 0, typed = false, held = false;
    mac.before = () => { box(); const { op, text, app, id: command } = mac.commands.at(-1)!; if (app === "Messages") mac.idle = 0; if (text === line) { typed = true; seen = 0; return; } if (typed && op === "look" && ++seen === 2 && !held) { held = true; slowly(mac, command, 2_700); void theirs(f, chat, model, mine); } };
    await run(f, id);
    await f.until(async () => held && mac.idle === 0, value => value);
    const waits = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect([waits.map(line => [line.kind, line.reason ?? null]), state.sent]).toEqual([[["blocked", "inUse"]], []]);
    mac.before = box; mac.idle = 600;
    expect((await told(f, chat)).filter(item => item.kind === "finished").map(item => item.text ?? null)).toEqual(["Copilot goes on."]);
    expect([state.sent, state.draft, (await view(f, chat)).background ?? null]).toEqual([[line], "", null]);
  }), gates, alone);
}, 60_000);

test("BG-03ad once the text of a waiting card has been taken out, a No and “I'll do it myself” say so too: nothing is left to clear away, and the person reads what stood there", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "Fix the list" };
    const box = mac.before!;
    for (const [says, taken] of [["Deny", true], ["Deny", false], ["Deny", "just then"], ["I'll do it myself", true], ["I'll do it myself", false]] as const) {
      mac.before = box;
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."];
      const chat = await newChat(f), mine: string[] = [], results: string[] = [], enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: "Send it to Copilot" } };
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The list, ${says} ${taken}`, prompt: "Tell Copilot in Terminal to go on.", where } }), steps = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, enter];
      model.plan = request => { if (!isTask(request)) return met(request); const have = sinceUser(request), next = steps[have.length]; results.push(...have.slice(-1).map(message => textOf(message.content))); return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say("That is all."); };
      await run(f, id);
      const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
      const answers = () => f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: says });
      // The Mac app takes a moment for the key.
      if (taken === "just then") mac.before = () => { box(); const { key, id: command } = mac.commands.at(-1)!; if (key !== "Control+u") return; mac.before = box; slowly(mac, command, 700); void answers(); };
      if (taken) { await theirs(f, chat, model, mine); await f.until(() => view(f, chat), value => !value.busy); }
      expect([says, taken, state.draft]).toEqual([says, taken, taken ? "" : line]);
      if (taken !== "just then") await answers();
      if (says !== "Deny") {
        const theirsNow = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
        expect([taken, theirsNow.promptKind, theirsNow.prompt.includes(`What had been typed there was taken out again. It was: “${line}”`), theirsNow.prompt.includes("do this step yourself")]).toEqual([taken, "page", taken, true]);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: theirsNow.promptId, answer: "Done" });
      }
      expect((await told(f, chat)).filter(item => item.kind === "finished").map(item => item.text ?? null)).toEqual(["That is all."]);
      const last = results.at(-1)!;
      expect([says, taken, says === "Deny" ? [/still stands in the message box/.test(last), /has been taken out of the message box already/.test(last)] : parsed(last).handedOff]).toEqual([says, taken, says === "Deny" ? [!taken, !!taken] : true]);
      model.plan = undefined;
    }
  }), gates, alone);
}, 90_000);

test("BG-03z words in a search field aren't a message; and an answer that was complete is given though words of its were taken out, and says so", async () => {
  const typed = new OwnWords(), now = { chat: 1, turn: {}, epoch: 0 }, step = { action: "type", key: "", text: "Budget", sent: false };
  for (const [role, label, unsent] of [["AXTextField", "Search", undefined], ["AXSearchField", "", undefined], ["AXTextField", "搜索", undefined], ["AXTextArea", "Message", 7]] as const) {
    typed.forget({ chat: 1 }); typed.note(7, now, step, { role, label });
    expect([role, label, typed.unsent(1)]).toEqual([role, label, unsent]);
  }
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing("The total is 12."), mine: string[] = [], first: Step = { name: "ox_computer_act", args: { action: "click", target: { element: "b1" } } };
    mac.idle = 600; mac.button = "New chat";
    const id = await made(f, model, chat, wait);
    model.plan = request => { if (!isTask(request)) return met(request); const at = sinceUser(request).length; return at === 4 ? slow.reply : callTool([open, look, first, type][at]!.name, { purpose: "Do it", ...[open, look, first, type][at]!.args }); };
    await run(f, id);
    await f.until(async () => model.requests.some(request => isTask(request) && sinceUser(request).length === 4), value => value);
    await theirs(f, chat, model, mine);
    await f.until(() => view(f, chat), value => !value.busy);
    slow.end();
    const heard = (await told(f, chat)).at(-1)!;
    expect([heard.kind, heard.text]).toEqual(["finished", "The total is 12.\n\nThe text I had typed was taken out again, because the computer was needed for something else. It wasn’t sent."]);
  }, gates, alone);
}, 60_000);

test("BG-03af work beside the chat that is over has let go of the computer, though its own chat is only being put away: a request that comes just then has it at once, after a look as after a last step", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), profile = f.host.profile, remove = profile.remove.bind(profile), busy = profile.busy.bind(profile), isLook = (request: { messages: Wire[] }) => lastUser(request).includes("quiet follow-through check");
    let going: number | undefined;
    // In a large Profile that takes its time.
    profile.remove = async (...args) => { going = args[0]; await Bun.sleep(2_000); try { return await remove(...args); } finally { going = undefined; } };
    profile.busy = id => id === going || busy(id);
    mac.idle = 600;
    for (const over of ["a look", "a last step"] as const) {
      const chat = await newChat(f), mine: string[] = [], id = await made(f, model, chat, wait), work = doing([open, look, type], "It is written."), glance = doing([{ name: open.name, args: { app: "Terminal" } }, look], "NOT YET: Exporting 3 of 5.");
      mac.draft = "";
      model.plan = request => isTask(request) ? work(request) : isLook(request) ? over === "a look" ? glance(request) : met(request) : undefined;
      const from = mac.commands.length;
      await run(f, id);
      await f.until(async () => going !== undefined && mac.commands.slice(from).filter(command => command.op === "act").length === (over === "a look" ? 0 : 1) && mac.commands.slice(from).some(command => command.op === "observe"), value => value);
      const took = await theirs(f, chat, model, mine);
      expect([over, mine[0]!.includes("Messages"), mine[0]!.includes("in another chat"), took < 2_000]).toEqual([over, true, false, true]);
      await f.until(async () => going, value => value === undefined);
      await f.json(`/api/schedules/${id}`, "DELETE").catch(() => {});
    }
  }, gates, alone);
}, 60_000);

test("BG-04f a last step that only has news to tell doesn't wait for the computer: they hear it at once, though a request of theirs goes on", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), story = writing("Once upon a time.");
    mac.idle = 600;
    const own = parsed((await turn(f, model, chat, [start({ name: "The export" })])).results[0]!).id as string;
    looks(model, [finish(true, "The export has finished.")], "", request => sinceUser(request).length ? say("The export is ready.") : callTool(open.name, { purpose: "Look once more", app: "Terminal" }));
    const plan = model.plan!;
    model.plan = request => lastUser(request).includes("Tell me a story") ? story.reply : plan(request);
    await f.json(messages(other), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    const at = Date.now();
    await run(f, own);
    expect((await told(f, chat)).map(line => line.text ?? line.summary)).toEqual(["The export is ready."]);
    expect([Date.now() - at < 6_000, (await view(f, other)).busy, mac.did("open_app")]).toEqual([true, true, []]);
    story.end();
  }, gates, alone);
}, 60_000);

test("BG-04g one that waits in line for long says once what it waits for, and gives up after a day", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), story = writing("Once upon a time."), clock = Date.now;
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    model.plan = request => met(request) ?? (isTask(request) ? doing([open, look, type], "It is written.")(request) : lastUser(request).includes("Tell me a story") ? story.reply : undefined);
    await f.json(messages(other), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    await run(f, id);
    const waits = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(waits.map(line => [line.kind, line.reason])).toEqual([["blocked", "inUse"]]);
    await Bun.sleep(2_500);
    expect(lines(await view(f, chat))).toHaveLength(1);
    try {
      Date.now = () => clock() + 24 * 3_600_000;
      const last = await f.until(async () => lines(await view(f, chat)), value => value.length > 1);
      expect(last.slice(1).map(line => [line.kind, line.reason])).toEqual([["failed", "stayedInUse"]]);
    } finally { Date.now = clock; }
    expect([mac.did("open_app"), mac.did("act")]).toEqual([[], []]);
    story.end();
  }, { ...gates, OPENOX_AWAY_TELL_MS: "1000" }, alone);
}, 60_000);

test("BG-04h a card of another tool holds nobody up either; and once the computer is switched off, nothing that waited goes there", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), story = writing("Once upon a time.");
    mac.idle = 600;
    const id = await made(f, model, chat, wait), second = parsed((await turn(f, model, chat, [start({ name: "The second cleanup", where: { app: "Terminal", named: "Export" }, lookFor: "The second cleanup has finished", then: "In Messages, type: carry on", asked: { app: "Messages", text: "carry on", key: "Enter" } })], [], `${words}: once it's done, type “carry on” in Messages.`)).results[0]!).id as string;
    looks(model, [finish(true, "It has finished.")], "", request => doing([{ name: open.name, args: { app: "Messages" } }, look, { ...type, args: { action: "type", text: "carry on" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "It carries on.")(request));
    const plan = model.plan!, ask_: Step = { name: "execute", args: { source: 'return await ox.user.choose({ purpose: "Ask", body: "Send it to Ann?", options: ["Yes", "No"] });' } };
    model.plan = request => met(request) ?? (isTask(request) ? doing([open, look, ask_], "Asked.")(request) : lastUser(request).includes("Tell me a story") ? story.reply : plan(request));
    await run(f, id);
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    await run(f, second);
    expect((await f.until(async () => lines(await view(f, chat)).filter(line => line.kind === "finished"), value => value.length > 0)).map(line => line.text ?? null)).toEqual(["It carries on."]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "No" });
    await f.until(async () => lines(await view(f, chat)).filter(line => line.kind === "finished"), value => value.length === 2);
    // It waits for their request, and meanwhile they switch it off.
    const third = await made(f, model, await newChat(f), { ...wait, args: { ...wait.args, name: "The next note" } });
    await f.json(messages(other), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    const from = mac.commands.length;
    await run(f, third);
    await f.until(async () => (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === third).waitsForComputer ?? false, value => value);
    await f.host.updateSettings({ computerUse: false });
    story.end();
    await f.until(() => view(f, other), value => !value.busy);
    await Bun.sleep(1_500);
    expect(mac.commands.slice(from).filter(command => ["open_app", "observe", "act"].includes(command.op))).toEqual([]);
  }, gates, alone);
}, 60_000);

test("BG-04 while a request of the person's is being worked on, though not at the screen, the background doesn't begin there; it reads behind their work, and begins once they have their answer, or are asked for one themselves", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), slow = writing("Here it is.");
    mac.idle = 600;
    const id = await made(f, model, chat, wait), behind: Step = { name: "ox_computer_observe", args: { app: "Terminal", window: "Export" } };
    const results: string[] = [];
    model.plan = request => met(request) ?? (isTask(request) ? doing([behind, open, look, type], "It is written.", results)(request) : lastUser(request).includes("Tell me a story") ? slow.reply : undefined);
    await f.json(messages(other), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    await run(f, id);
    await f.until(async () => mac.did("look").length, count => count > 0);
    await Bun.sleep(1_500);
    expect([mac.did("look").length > 0, mac.did("open_app", "act")]).toEqual([true, []]);
    slow.end();
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["It is written."]);
    expect([mac.did("open_app").map(command => command.app), mac.did("act").length, results.filter(result => /in between/.test(result))]).toEqual([["GitHub Copilot"], 1, []]);
    // Where the last step is certain to need the computer, the model isn't even asked before.
    const third = await newChat(f), again = writing("There it is."), dictated = parsed((await turn(f, model, third, [start({ name: "Storage cleanup", where: { app: "Terminal", named: "Export" }, lookFor: "The cleanup has finished", then: "In GitHub Copilot, type: carry on", asked: { app: "GitHub Copilot", text: "carry on", key: "Enter" } })], [], `${words}: once it's done, type “carry on”.`)).results[0]!).id as string;
    mac.draft = "";
    looks(model, [finish(true, "The cleanup has finished.")], "", request => doing([open, look, { name: "ox_computer_act", args: { action: "type", text: "carry on" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], "Copilot carries on.")(request));
    const plan = model.plan!;
    model.plan = request => lastUser(request).includes("Tell me another story") ? again.reply : plan(request);
    await f.json(messages(other), "POST", { text: "Tell me another story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me another story")), value => value);
    await run(f, dictated);
    await Bun.sleep(2_500);
    expect(model.requests.filter(finishing)).toHaveLength(0);
    again.end();
    expect((await told(f, third)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot carries on."]);
    // One that has asked them something may wait for hours.
    const second = await newChat(f), next = await made(f, model, second, { ...wait, args: { ...wait.args, name: "The next note" } });
    model.plan = request => met(request) ?? (isTask(request) ? doing([open, look], "It is open.")(request) : !lastUser(request).includes("Which tea") ? undefined
      : sinceUser(request).length ? say("Green.") : callTool("execute", { purpose: "Ask", source: 'return await ox.user.choose({ purpose: "Ask", body: "Which one?", options: ["Green", "Black"] });' }));
    await f.json(messages(other), "POST", { text: "Which tea is best?" });
    const { pendingPrompt } = await f.until(() => view(f, other), value => !!value.pendingPrompt);
    await run(f, next);
    expect((await told(f, second)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["It is open."]);
    expect((await view(f, other)).pendingPrompt?.id).toBe(pendingPrompt.id);
    await f.json(`/api/conversations/${other}/respond`, "POST", { promptId: pendingPrompt.id, answer: "Green" });
  }, gates, alone);
}, 60_000);

test("BG-04d only what they have asked for comes first: a look of another follow-up that takes its time doesn't keep the background from the screen, nor does its own card that they answer by doing it themselves", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing(""), long = writing("Still exporting.");
    mac.idle = 600;
    const id = await made(f, model, chat, wait), other = parsed((await turn(f, model, chat, [start({ name: "The export" })])).results[0]!).id as string;
    let thinking = true;
    model.plan = request => looking(request) ? long.reply : met(request) ?? (!isTask(request) ? undefined : thinking && sinceUser(request).length === 2 ? slow.reply : doing([open, look, type, send], "Copilot has it.")(request));
    await run(f, id);
    await f.until(async () => mac.did("observe").length, count => count > 0);
    await run(f, other);
    await f.until(async () => model.requests.some(looking), value => value);
    thinking = false;
    slow.send(await callTool("ox_computer_act", { purpose: "Do it", ...type.args }).arrayBuffer());
    const card = (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind;
    expect([mac.draft, card.options]).toEqual(["Go", ["Approve once", "I'll do it myself", "Deny"]]);
    // They do it, and say so.
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "I'll do it myself" });
    const turn_ = (await f.until(() => view(f, chat), value => !!value.background && value.background[0].block.kind.promptId !== card.promptId)).background[0].block.kind;
    expect(turn_.title).toBe("Your turn in GitHub Copilot");
    mac.draft = "";
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: turn_.promptId, answer: "Done" });
    expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
    expect(mac.did("act").filter(command => command.key === "Enter")).toHaveLength(0);
    long.end();
  }, gates, alone);
}, 60_000);

test("BG-04e a look waits for nobody: while a card of the person's own keeps the computer, one that needs it is over at once, and the others get their turn", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), background: Step = { name: "ox_computer_observe", args: { app: "Terminal", window: "Export" } };
    mac.idle = 600;
    const [front, behind] = [parsed((await turn(f, model, chat, [start({ name: "In front", where: { other: "A list in GitHub Copilot" }, lookFor: "The list is done" })])).results[0]!).id as string, parsed((await turn(f, model, chat, [start({ name: "Behind" })])).results[0]!).id as string];
    model.plan = request => {
      const have = sinceUser(request).length;
      if (looking(request)) return have ? say("Still at it.") : callTool(...(lastUser(request).includes("The list is done") ? [open.name, { purpose: "Look", ...open.args }] : [background.name, { purpose: "Look", ...background.args }]) as [string, object]);
      const next = lastUser(request).endsWith("Tell Copilot to go.") ? [open, look, type, send][have] : undefined;
      return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : undefined;
    };
    await f.json(messages(chat), "POST", { text: "Tell Copilot to go." });
    const { pendingPrompt } = await f.until(() => view(f, chat), value => !!value.pendingPrompt), at = Date.now();
    await run(f, front); await run(f, behind);
    expect((await f.until(() => ownOf(f, behind), row => row.looks.length > 0)).looks[0]).toMatchObject({ result: "not_met" });
    expect(Date.now() - at).toBeLessThan(5_000);
    expect((await ownOf(f, front)).looks[0]).toMatchObject({ result: "unknown" });
    expect([(await view(f, chat)).pendingPrompt?.id, mac.draft]).toEqual([pendingPrompt.id, "Go"]);
  }, gates, alone);
}, 60_000);

test("BG-05 the same words go to the same place once, whoever of the two is first: the background hears of it, finds them there and asks for nothing, and the person's request hears of it and may send them all the same", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    mac.idle = 600;
    const sends = (request: { messages: Wire[] }) => lastUser(request).endsWith("Tell Copilot to go.");
    for (const first of ["theirs", "background"] as const) {
      const chat = await newChat(f), results: string[] = [], mine: string[] = [], before = pressed();
      mac.draft = "";
      const id = await made(f, model, chat, wait), asks = async () => {
        await f.json(messages(chat), "POST", { text: "Tell Copilot to go." });
        const card = await f.until(() => view(f, chat), value => !!value.pendingPrompt || !value.busy);
        if (card.pendingPrompt) await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.pendingPrompt.id, answer: card.pendingPrompt.options[0] });
        await f.until(() => view(f, chat), value => !value.busy);
      };
      /** Told that it has gone already, the background finds it there and takes it out; the person's agent does it once more, as they have asked for it. */
      const twice = (steps: Step[], end: string, log: string[]) => (request: { messages: Wire[] }) => {
        const have = sinceUser(request).map(message => textOf(message.content)), at = have.findIndex(result => /already \d+ s ago/.test(result)), key = (name: string): Step => ({ name: send.name, args: { action: "press", key: name } });
        if (at < 0) return doing(steps, end, log)(request);
        if (have.length === at + 1) log.push(have[at]!);
        const beside = isTask(request), next = (beside ? [key("ControlOrMeta+a"), key("Backspace")] : [send])[have.length - at - 1];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(beside ? "It has that already." : end);
      };
      const plan = (request: { messages: Wire[] }) => met(request) ?? (isTask(request) ? twice([open, look, type, send], "Copilot has it.", results)(request) : sends(request) ? theirsAt(request) : undefined), theirsAt = twice([open, look, type, send], "Told it.", mine);
      model.plan = plan;
      // Each scene has a conversation of its own in Copilot. What Terminal shows is the same.
      mac.before = () => { const { op, app } = mac.commands.at(-1)!, inTerminal = op === "look" || op === "open_app" ? app === "Terminal" || app === "com.apple.Terminal" : mac.app.name === "Terminal"; mac.window = inTerminal ? "Export" : first === "theirs" ? "Garden plan" : "Harvest plan"; };
      const follows = async () => {
        await run(f, id);
        const shown = await f.until(() => view(f, chat), value => !!value.background || lines(value).some((line: any) => line.kind === "finished"));
        if (shown.background) await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: shown.background[0].block.kind.promptId, answer: "Approve once" });
        return (await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null);
      };
      if (first === "theirs") {
        // As often as they ask for it themselves.
        await asks(); await asks();
        expect([pressed() - before, mine.filter(result => /already \d+ s ago/.test(result))]).toEqual([2, []]);
        expect([await follows(), pressed() - before, mac.draft]).toEqual([["It has that already."], 2, ""]);
        expect(results.at(-1)).toMatch(/Exactly this went to GitHub Copilot already \d+ s ago, sent for the user's own request/);
      } else {
        expect([await follows(), pressed() - before]).toEqual([["Copilot has it."], 1]);
        await asks();
        // They asked for it, so it goes when their agent says it a second time.
        expect([mine.filter(result => /already \d+ s ago, sent by your work in the background/.test(result) && /once more/.test(result)).length, pressed() - before]).toEqual([1, 2]);
      }
      model.plan = undefined;
    }
  }, gates, alone);
}, 90_000);

test("BG-05d where a window has the same title whatever is open in it, the background looks whether it was this conversation, and sends to another one", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length;
    for (const kind of ["the same", "another"] as const) {
      const chat = await newChat(f), told_: string[] = [], before = pressed(), sent: string[] = [];
      mac.idle = 600; mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = ""; mac.title = "GitHub Copilot"; mac.shows = ["You: Go"];
      mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") sent.push(mac.draft); };
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } }), key = (name: string): Step => ({ name: "ox_computer_act", args: { action: "press", key: name } });
      model.plan = request => {
        if (lastUser(request).endsWith("Tell Copilot to go.")) return doing([open, look, type, send], "Told it.")(request);
        if (!isTask(request)) return met(request);
        const have = sinceUser(request).map(message => textOf(message.content)), at = have.findIndex(result => /already \d+ s ago/.test(result));
        if (at < 0) return doing([open, look, type, send], "Copilot has it.")(request);
        if (have.length === at + 1) told_.push(have[at]!);
        const next = [{ name: look.name, args: { app: "GitHub Copilot" } }, ...have[at + 1]?.includes("You: Go") ? [key("ControlOrMeta+a"), key("Backspace")] : [send]][have.length - at - 1];
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(have[at + 1]!.includes("You: Go") ? "It has that already." : "Copilot has it.");
      };
      await f.json(messages(chat), "POST", { text: "Tell Copilot to go." });
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt.id, answer: "Approve once" });
      await f.until(() => view(f, chat), value => !value.busy);
      if (kind === "another") mac.shows = ["You: Something else"];
      await run(f, id);
      const shown = await f.until(() => view(f, chat), value => !!value.background || lines(value).some((line: any) => line.kind === "finished"));
      if (shown.background) await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: shown.background[0].block.kind.promptId, answer: "Approve once" });
      expect([kind, (await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)]).toEqual([kind, [kind === "the same" ? "It has that already." : "Copilot has it."]]);
      expect([kind, told_.length, pressed() - before, sent, mac.draft]).toEqual([kind, 1, kind === "the same" ? 1 : 2, kind === "the same" ? ["Go"] : ["Go", "Go"], ""]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-05e a line they dictated for Terminal keeps its permission when it is told so, and one that was there already counts as done", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "GitHub Copilot" };
    const terminal: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }], enter: Step = { name: "ox_computer_act", args: { action: "press", key: "Enter" } };
    for (const kind of ["the same session", "another session"] as const) {
      const chat = await newChat(f), same = kind === "the same session";
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."];
      const own = parsed((await turn(f, model, chat, [start({ name: "The list", where, lookFor: `Copilot is done, ${kind}`, then: `In Terminal, type: ${line}`, asked: { app: "Terminal", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
      looks(model, [finish(true, "Copilot is done.")], "", request => {
        const have = sinceUser(request).map(message => textOf(message.content)), at = have.findIndex(result => /already \d+ s ago/.test(result)), next = at < 0 ? [...terminal, enter][have.length] : have.length === at + 1 ? (same ? { ...enter, args: { action: "press", key: "Control+u" } } : enter) : undefined;
        return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(at >= 0 && same ? "It has that already." : "Copilot goes on.");
      });
      const plan = model.plan!;
      model.plan = request => lastUser(request).endsWith("Tell Copilot to go on.") ? doing([...terminal, { ...enter, args: { ...enter.args, commits: "Send it to Copilot" } }], "Told it.")(request) : plan(request);
      await f.json(messages(chat), "POST", { text: "Tell Copilot to go on." });
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt.id, answer: "Approve once" });
      await f.until(() => view(f, chat), value => !value.busy);
      expect(state.sent).toEqual([line]);
      await run(f, own);
      const heard = (await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).at(-1)!;
      expect([kind, heard.kind, heard.text ?? heard.summary, state.sent.length, state.draft, (await view(f, chat)).background ?? null]).toEqual([kind, "finished", same ? "It has that already." : "Copilot goes on.", same ? 1 : 2, "", null]);
      model.plan = undefined;
    }
  }), gates, alone);
}, 60_000);

test("BG-05c other words go one after the other, and the same ones go again after a few minutes", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), pressed = () => mac.did("act").filter(command => command.key === "Enter").length, clock = Date.now;
    for (const kind of ["other words", "later"] as const) {
      const chat = await newChat(f), results: string[] = [], before = pressed(), text = kind === "later" ? "Go" : "And stop then";
      mac.idle = 600; mac.app = { name: "GitHub Copilot", bundleID: "com.github.githubapp", pid: 606 }; mac.draft = "";
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The note, ${kind}` } });
      model.plan = request => met(request) ?? (isTask(request) ? doing([open, look, { ...type, args: { action: "type", text } }, send], "Copilot has it.", results)(request) : lastUser(request).endsWith("Tell Copilot to go.") ? doing([open, look, type, send], "Told it.")(request) : undefined);
      await f.json(messages(chat), "POST", { text: "Tell Copilot to go." });
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt.id, answer: "Approve once" });
      await f.until(() => view(f, chat), value => !value.busy);
      expect(pressed() - before).toBe(1);
      if (kind === "later") Date.now = () => clock() + 4 * 60_000;
      try {
        await run(f, id);
        await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await f.until(() => view(f, chat), value => !!value.background)).background[0].block.kind.promptId, answer: "Approve once" });
        expect((await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null)).toEqual(["Copilot has it."]);
      } finally { Date.now = clock; }
      expect([kind, pressed() - before, results.filter(result => /already \d+ s ago/.test(result))]).toEqual([kind, 2, []]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-05b in Terminal, where nobody can say which session it is, whoever comes second is told once that these words just went to Copilot there, before any card, and looks whether it was this one", async () => {
  await fixture(async f => running([{ tty: "ttys001", program: "copilot" }], async () => {
    const model = await useModel(f), { mac, state } = await agentIn(f), line = "Please go on with the list.", where = { app: "Terminal", named: "GitHub Copilot" }, usual = state.title;
    const terminal: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, look, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: "Send it to Copilot" } }];
    /** Once told, it looks: the words stand above the box, or they don't. */
    const careful = (end: string, log: string[]) => (request: { messages: Wire[] }) => {
      const have = sinceUser(request).map(message => textOf(message.content)), told = have.findIndex(result => /went to GitHub Copilot in Terminal/.test(result)), after = have.slice(told + 1);
      if (told < 0) return doing(terminal, end)(request);
      if (!after.length) { log.push(have[told]!); return callTool("ox_computer_observe", { purpose: "Which one is it", app: "Terminal", window: "GitHub Copilot" }); }
      if (after[0]!.includes(`● ${line}`)) return after.length === 1 ? callTool("ox_computer_act", { purpose: "Take it out", action: "press", key: "Control+u" }) : say("It has that already.");
      return after.length === 1 ? callTool("ox_computer_act", { purpose: "Do it", ...terminal[3]!.args }) : say(end);
    };
    for (const kind of ["the same session", "another session", "the background first"] as const) {
      mac.idle = 600; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }; state.draft = ""; state.sent = []; state.log = ["● Done with the list."]; state.title = usual;
      const chat = await newChat(f), theirsLog: string[] = [], beside: string[] = [], asks = (request: { messages: Wire[] }) => lastUser(request).endsWith("Tell Copilot to go on.");
      const id = await made(f, model, chat, { ...wait, args: { ...wait.args, name: `The list, ${kind}`, prompt: "Tell Copilot in Terminal to go on.", where } });
      const his = careful("Told it.", theirsLog), work = careful("Copilot has it.", beside);
      model.plan = request => met(request) ?? (isTask(request) ? work(request) : asks(request) ? his(request) : undefined);
      let cards = 0;
      const answers = async (read: (shown: any) => any, done: (shown: any) => boolean) => { for (let at = 0; at < 3; at++) { const shown = await f.until(() => view(f, chat), value => !!read(value) || done(value)); if (!read(shown)) return; cards++; await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: read(shown), answer: "Approve once" }); await f.until(() => view(f, chat), value => read(value) !== read(shown)); } };
      const his_ = async () => { await f.json(messages(chat), "POST", { text: "Tell Copilot to go on." }); await answers(shown => shown.pendingPrompt?.id, shown => !shown.busy); await f.until(() => view(f, chat), value => !value.busy); };
      const its = async () => { await run(f, id); await answers(shown => shown.background?.[0].block.kind.promptId, shown => lines(shown).some(line => line.kind === "finished")); return (await told(f, chat)).filter(line => line.kind === "finished").map(line => line.text ?? null); };
      if (kind === "the background first") {
        expect([await its(), state.sent]).toEqual([["Copilot has it."], [line]]);
        state.log = ["● Another list."];
        await his_();
        expect([theirsLog.length, theirsLog[0]!.includes("by your work in the background"), state.sent, state.draft]).toEqual([1, true, [line, line], ""]);
      } else {
        await his_();
        expect([state.sent, cards]).toEqual([[line], 1]);
        if (kind === "another session") { state.log = ["● Another list."]; state.title = usual.replace("Fix the list", "Plan the garden"); }
        expect([kind, await its()]).toEqual([kind, [kind === "the same session" ? "It has that already." : "Copilot has it."]]);
        expect([kind, beside.length, beside[0]!.includes("for the user's own request"), state.sent.length, state.draft, cards]).toEqual([kind, 1, true, kind === "the same session" ? 1 : 2, "", kind === "the same session" ? 1 : 2]);
      }
      model.plan = undefined;
    }
  }), gates, alone);
}, 90_000);

test("BG-06b each knows what the other is at: the person's agent, that the background has the computer and in which app; the background, what was asked for in the chat beside it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing(""), systemOf = (request: { messages: Wire[] }) => request.messages.filter(message => ["system", "developer"].includes(message.role)).map(message => textOf(message.content)).join("\n");
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    model.plan = request => met(request) ?? (isTask(request) ? sinceUser(request).length === 2 ? slow.reply : doing([open, look], "It is written.")(request) : undefined);
    await run(f, id);
    await f.until(async () => mac.did("observe").length, count => count > 0);
    const answer = writing("It writes to Copilot."), plan = model.plan!;
    model.plan = request => lastUser(request).endsWith("What are you doing?") ? answer.reply : plan(request);
    await f.json(messages(chat), "POST", { text: "What are you doing?" });
    const asked = await f.until(async () => model.requests.find(request => lastUser(request).endsWith("What are you doing?")), request => !!request);
    expect(systemOf(asked!).split("<background_work>")[1]!.split("</background_work>")[0]).toMatch(/"The note": Write Go into GitHub Copilot\. \(since \d\d:\d\d; it has the computer, in GitHub Copilot\)/);
    // The background's next request comes while they are being answered.
    slow.send(await callTool("ox_computer_observe", { purpose: "Look", app: "Terminal", window: "Export" }).arrayBuffer());
    const next = await f.until(async () => model.requests.findLast(request => isTask(request) && sinceUser(request).length === 3), request => !!request);
    const sectionOf = (request: { messages: Wire[] }) => systemOf(request).split("<background_work>")[1]!.split("</background_work>")[0]!.trim();
    expect(sectionOf(next!)).toContain("“What are you doing?”");
    answer.end();
    await told(f, chat);
    // Its next piece of work has nobody beside it.
    const second = await newChat(f), later = await made(f, model, second, { ...wait, args: { ...wait.args, name: "The next note" } }), from = model.requests.length;
    model.plan = request => met(request) ?? (isTask(request) ? doing([open, look], "It is written.")(request) : undefined);
    await run(f, later);
    await told(f, second);
    expect(model.requests.slice(from).filter(isTask).map(sectionOf)).toEqual(["", "", ""]);
  }, gates, alone);
}, 60_000);

test("BG-14b without the gate whoever comes first has the screen, as before", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), slow = writing("It is open."), mine: string[] = [];
    mac.idle = 600;
    const id = await made(f, model, chat, wait);
    model.plan = request => met(request) ?? (!isTask(request) ? undefined : sinceUser(request).length === 2 ? slow.reply : doing([open, look], "")(request));
    await run(f, id);
    await f.until(async () => mac.did("observe").length, count => count > 0);
    await theirs(f, chat, model, mine);
    expect(mine[0]).toContain("in another chat right now");
    slow.end();
    expect((await told(f, chat)).map(line => line.text)).toEqual(["It is open."]);
    // Nor does the background hear of what they are asking for.
    const second = await newChat(f), answer = writing("Once upon a time."), next = await made(f, model, second, { ...wait, args: { ...wait.args, name: "The next note" } });
    model.plan = request => met(request) ?? (lastUser(request).includes("Tell me a story") ? answer.reply : isTask(request) ? say("Nothing to do.") : undefined);
    await f.json(messages(second), "POST", { text: "Tell me a story." });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("Tell me a story")), value => value);
    const from = model.requests.length;
    await run(f, next);
    const asked = await f.until(async () => model.requests.slice(from).find(isTask), request => !!request), system = asked!.messages.filter(message => ["system", "developer"].includes(message.role)).map(message => textOf(message.content)).join("\n");
    expect(system.split("<background_work>")[1]!.split("</background_work>")[0]).not.toContain("Tell me a story");
    answer.end();
    await f.until(() => view(f, second), value => !value.busy);
  }, { ...gates, OPENOX_COMPUTER_ORDER: "0" }, alone);
}, 60_000);

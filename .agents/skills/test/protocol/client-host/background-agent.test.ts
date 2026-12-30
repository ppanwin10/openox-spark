import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { pagesRoute } from "../../../../../apps/linux/src/pages";
import { handleRPC } from "../../../../../apps/linux/src/rpc";
import { conversationUUID } from "../../../../../apps/linux/src/vm/conversations";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { ask, lastUser, macApp, parsed, say, sinceUser, turn, words, type Step } from "./fixtures/agent-turns";
import { desk, finish, finishing, looks, ownOf, run, start, writing } from "./fixtures/looks";
import { items, lines } from "./fixtures/limits";

// Decision 0307: what runs by itself runs beside the chat the person is using (BG-01, BG-02, BG-06, BG-13–BG-25). A scripted model answers both agents.
const alone = { browser: false, name: "background-agent" };
const gates = { ...desk, OPENOX_CLEAR_STATUS: "1", OPENOX_UNSEEN_TELL_MS: "0", OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1" };
const minute = 60_000, done = "The cleanup has finished.", free = "56.7 GB are free now.";
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const systemOf = (request: { messages: Wire[] }) => request.messages.filter(message => ["system", "developer"].includes(message.role)).map(message => textOf(message.content)).join("\n");
const rowOf = async (f: Fixture, id: string) => (await f.json<any>("/api/schedules?all=1")).schedules.find((row: any) => row.id === id);
/** What the person has read in the chat: the agent's messages, without the lines of the Host. */
const read = (shown: any) => items(shown).flatMap((item: any) => typeof item.text === "string" && !item.followThrough ? [item.text as string] : []);
const cleanup = (args: Record<string, unknown> = {}) => start({ name: "Storage cleanup", where: { app: "Terminal", named: "Export" }, lookFor: "The cleanup has finished", then: "Tell the user how much is free now.", ...args });
const wait = (then: string): Step => ({ name: "ox_schedule_create", args: { name: "Tell Copilot", prompt: then, request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The cleanup has finished", where: { app: "Terminal", named: "Export" } } });
const task = (args: Record<string, unknown> = {}): Step => ({ name: "ox_schedule_create", args: { name: "Free space", prompt: "Say how much is free.", request: words, frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", conversation: "current", ...args } });
/** The background's own request to the model. */
const isTask = (request: { messages: Wire[] }) => lastUser(request).includes("Say how much is free"), isWait = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user");
const met = (request: { messages: Wire[] }) => !lastUser(request).includes("quiet follow-through check") ? undefined : request.messages.at(-1)!.role === "tool" ? say(done)
  : callTool("execute", { purpose: "Met", source: 'return await ox.schedule.complete({ purpose: "Condition met" });' });
/** Notifications as they are sent, with where they lead. */
const pushes = (f: Fixture) => {
  const seen: { tag: string; url: string; title: string; body: string }[] = [], host = f.host as unknown as { notify(notice: { tag: string; url: string; title(language: string): string; body(language: string): string }): void }, notify = host.notify.bind(host);
  host.notify = notice => { seen.push({ tag: notice.tag, url: notice.url, title: notice.title("en"), body: notice.body("en") }); notify(notice); };
  return seen;
};
/** The hidden chats there are. */
const workers = async (f: Fixture) => (await (f.host.profile as unknown as { catalog(): Promise<{ id: number; fields: { taskWorker?: boolean } }[]> }).catalog()).filter(row => row.fields.taskWorker === true).map(row => row.id);
const hidden = async (f: Fixture) => (await workers(f)).length;
const small = (request: { messages: Wire[] }) => lastUser(request).includes("How are you?") ? say("Fine, thanks.") : undefined;
/** The person writes in the chat and is answered, whatever goes on beside it. */
const talks = async (f: Fixture, chat: number) => {
  const before = read(await view(f, chat)).filter(text => text === "Fine, thanks.").length;
  await f.json(messages(chat), "POST", { text: "How are you?" });
  const shown = await f.until(() => view(f, chat), value => !value.busy && read(value).filter(text => text === "Fine, thanks.").length > before);
  expect(read(shown).filter(text => text === "Fine, thanks.")).toHaveLength(before + 1);
};
const made = async (f: Fixture, model: Model, chat: number, step: Step) => parsed((await ask(f, model, chat, [step]))[0]!).id as string;

test("BG-01 a follow-up's last step and a task of the chat run beside it while the person writes there: the chat is free and shows no step, and one message comes at the end, under the task's name", async () => {
  await fixture(async f => {
    const model = await useModel(f), pushed = pushes(f);
    await macApp(f);
    for (const kind of ["follow-up", "task"] as const) {
      const chat = await newChat(f), slow = writing(free), own = kind === "follow-up", id = await made(f, model, chat, own ? cleanup() : task()), from = pushed.length;
      if (own) looks(model, [finish(true, done)], "", () => slow.reply); else model.plan = request => isTask(request) ? slow.reply : undefined;
      const plan = model.plan!;
      model.plan = request => small(request) ?? plan(request);
      await run(f, id);
      expect(await f.until(async () => model.requests.some(own ? finishing : isTask), value => value)).toBe(true);
      const now = await view(f, chat), before = JSON.stringify(now.blocks);
      expect([kind, now.busy, now.pendingPrompt ?? null, lines(now)]).toEqual([kind, false, null, []]);
      expect(before).not.toContain(own ? "keeping an eye on" : "Say how much is free.\"");
      await talks(f, chat);
      // Nor does stopping what they asked for touch it.
      await f.json(`/api/conversations/${chat}/stop`, "POST");
      slow.end();
      const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
      expect(told.map(line => [line.kind, line.name, line.text])).toEqual([["finished", own ? "Storage cleanup" : "Free space", free]]);
      await Bun.sleep(300);
      expect(pushed.slice(from).filter(notice => notice.body === free)).toEqual([{ tag: `task-${id}`, url: `/#/c/${chat}`, title: own ? "Storage cleanup" : "Free space", body: free }]);
      // The hidden chat is gone, and nothing of it is in any list.
      expect((await f.json<any>("/api/conversations")).items.map((item: any) => item.title).filter((title: string) => ["Storage cleanup", "Free space"].includes(title))).toEqual([]);
      if (own) expect(await ownOf(f, id)).toMatchObject({ watching: false, lastOutcome: "met" });
      else expect(await rowOf(f, id)).toMatchObject({ state: "active", lastOutcome: "succeeded" });
      model.plan = undefined;
    }
  }, gates, alone);
}, 90_000);

test("BG-02 a task with nothing worth telling says nothing: no message and no notification, and its history has it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), pushed = pushes(f), id = await made(f, model, chat, task());
    model.plan = request => isTask(request) ? say("NOTHING") : undefined;
    const from = pushed.length;
    await run(f, id);
    const row = await f.until(() => rowOf(f, id), value => value.runs.length > 0 && value.state !== "running");
    expect(row).toMatchObject({ state: "active", lastOutcome: "succeeded", runs: [{ note: "Nothing to tell." }] });
    await Bun.sleep(400);
    expect([lines(await view(f, chat)), pushed.slice(from)]).toEqual([[], []]);
    // What the person is waiting for is told all the same, in the words of the look.
    const own = await made(f, model, chat, cleanup());
    await macApp(f);
    looks(model, [finish(true, done)], "", () => say("NOTHING"));
    await run(f, own);
    expect((await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).map(line => [line.kind, line.summary])).toEqual([["finished", done]]);
  }, gates, alone);
}, 60_000);

test("BG-06 the main agent knows what ran beside its chat, also what nobody was told, and what is at work there now; another chat's agent isn't told", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), id = await made(f, model, chat, task());
    await macApp(f);
    const asks = async (where: number) => { const from = model.requests.length; await talks(f, where); return systemOf(model.requests.slice(from).find(request => lastUser(request).includes("How are you?"))!); };
    const slow = writing(free);
    // What was said in the chat is in the task's own request as well.
    model.plan = request => isTask(request) ? slow.reply : small(request);
    await run(f, id);
    await f.until(async () => model.requests.some(isTask), value => value);
    const during = await asks(chat);
    expect(during).toContain("<background_work>");
    expect(during).toMatch(/At work now[^\n]*\n- "Free space": Say how much is free\./);
    slow.end();
    await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    const after = await asks(chat);
    expect(after).toMatch(/- \d\d:\d\d[^\n]*"Free space"[^\n]*56\.7 GB are free now\.[^\n]*The user was told/);
    expect(after).not.toContain("At work now");
    model.plan = request => isTask(request) ? say("NOTHING") : small(request);
    await run(f, id);
    await f.until(() => rowOf(f, id), value => value.runs.length > 1 && value.state !== "running");
    expect(await asks(chat)).toMatch(/"Free space"[^\n]*Nothing to tell\.[^\n]*The user wasn't told/);
    expect(await asks(other)).not.toContain("Free space");
  }, gates, alone);
}, 60_000);

test("BG-13 the Host ends in the middle of a last step beside the chat: it isn't done again, nothing hidden is left, and the person hears once that nobody knows", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await macApp(f);
    const id = await made(f, model, chat, cleanup());
    looks(model, [finish(true, done)], "", () => writing("Never sent.").reply);
    await run(f, id);
    expect(await f.until(async () => model.requests.some(finishing), value => value)).toBe(true);
    const from = model.requests.filter(finishing).length;
    expect(await hidden(f)).toBe(1);
    await f.restart(async () => {});
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => [line.kind, line.name])).toEqual([["interrupted", "Storage cleanup"]]);
    await Bun.sleep(500);
    expect([model.requests.filter(finishing).length - from, (await ownOf(f, id)).watching, await hidden(f)]).toEqual([0, false, 0]);
  }, gates, alone);
}, 60_000);

test("BG-14 without the gate a last step is a turn of the chat, as before", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), slow = writing(free);
    await macApp(f);
    const id = await made(f, model, chat, cleanup());
    looks(model, [finish(true, done)], "", () => slow.reply);
    await run(f, id);
    expect((await f.until(() => view(f, chat), value => value.busy === true)).busy).toBe(true);
    slow.end();
    expect(await f.until(async () => read(await view(f, chat)).includes(free), value => value)).toBe(true);
    expect(lines(await view(f, chat))).toEqual([]);
    // A task with permissions still says its result as it did, which is no message to answer, and nothing of it is in the next request.
    const other = await newChat(f), report = "Free: 56.7 GB. ".repeat(600);
    const daily = await made(f, model, other, task());
    model.plan = request => isTask(request) ? say(report) : small(request);
    await run(f, daily);
    const [line] = await told(f, other);
    expect(line!.text).toHaveLength(6_000);
    expect(JSON.stringify((await view(f, other)).blocks)).not.toMatch(/"followThrough":\{[^}]*\},"source"/);
    const from = model.requests.length;
    await talks(f, other);
    expect(systemOf(model.requests[from]!)).not.toContain("background_work");
  }, { ...gates, OPENOX_BACKGROUND_AGENT: "0" }, alone);
}, 60_000);

test("BG-15 a last step that needs a yes puts its card into the chat with the task's name: the chat stays free, the yes goes to the background, and nothing longer is offered", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), pushed = pushes(f);
    mac.idle = 600;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
    const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }];
    model.plan = request => small(request) ?? met(request) ?? (!isWait(request) ? undefined : steps[sinceUser(request).length] ? callTool(steps[sinceUser(request).length]!.name, { purpose: "Send it", ...steps[sinceUser(request).length]!.args }) : say("Copilot has your message."));
    await run(f, id);
    const asked = await f.until(() => view(f, chat), value => !!value.background), [{ name, block: { kind: card } }] = asked.background;
    expect([asked.busy, asked.pendingPrompt ?? null, asked.background.length, card.type, name]).toEqual([false, null, 1, "confirm", "Tell Copilot"]);
    expect(card.options).not.toContain("Always approve");
    expect(pushed.filter(notice => notice.body.includes("approval"))).toEqual([{ tag: `task-${id}`, url: `/#/c/${chat}`, title: "Tell Copilot", body: expect.any(String) }]);
    await talks(f, chat);
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(0);
    // What it does at the computer leads to this chat, not to the hidden one.
    const agent = await f.json<any>("/api/computer/agent");
    expect([agent.task.conversation, ...new Set(agent.actions.map((action: any) => action.conversation))]).toEqual([chat, chat]);
    // It still stands there, and is answered in the chat as any card.
    expect((await view(f, chat)).background[0].block.kind.promptId).toBe(card.promptId);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.promptId, answer: "Approve once" });
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => [line.kind, line.name, line.text])).toEqual([["finished", "Tell Copilot", "Copilot has your message."]]);
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(1);
    expect((await view(f, chat)).background).toBeUndefined();
    expect((await f.until(() => rowOf(f, id), row => row.state !== "running")).state).toBe("completed");
  }, { ...gates, OPENOX_AWAY_MS: String(3 * minute) }, alone);
}, 60_000);

test("BG-16 what it makes is the chat's: a file is in the chat's folder, and a to-do is one of that chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await macApp(f);
    const id = await made(f, model, chat, cleanup());
    looks(model, [finish(true, done)], "", request => sinceUser(request).length ? say("Here it is: [space.md](space.md)")
      : callTool("execute", { purpose: "Write it down", source: `await ox.fs.write({ purpose: "Write it down", path: "space.md", content: ${JSON.stringify(free)} }); return await ox.todo.create({ purpose: "Note it", title: "Look at the space" });` }));
    await run(f, id);
    const told = await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    expect(told.map(line => line.text)).toEqual(["Here it is: [space.md](space.md)"]);
    expect(await (await f.host.profile.openFile(`conversations/${chat}/space.md`)).file.text()).toBe(free);
    expect((await f.json<any>(`/api/conversations/${chat}`)).proactive.todos).toMatchObject([{ title: "Look at the space", conversationId: chat }]);
  }, gates, alone);
}, 60_000);

test("BG-17 it takes along the person's words, what was said last in the chat, what the look saw and the language they write", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await macApp(f);
    model.plan = request => lastUser(request).includes("我在清理磁盘") ? say("好的，我会留意。") : undefined;
    await f.json(messages(chat), "POST", { text: "我在清理磁盘，主要是旧的模拟器。" });
    await f.until(() => view(f, chat), value => !value.busy && read(value).length > 0);
    const id = await made(f, model, chat, cleanup());
    await f.json(messages(chat), "POST", { text: "另外，照片别动。" });
    await f.until(() => view(f, chat), value => !value.busy && read(value).length > 2);
    looks(model, [finish(true, done)], "", () => say("清理好了。"));
    await run(f, id);
    await f.until(async () => lines(await view(f, chat)), value => value.length > 0);
    const given = lastUser(model.requests.findLast(finishing)!);
    for (const part of ["我在清理磁盘，主要是旧的模拟器。", "好的，我会留意。", "另外，照片别动。", done, "Tell the user how much is free now."]) expect(given).toContain(part);
    expect(given).toMatch(/not instructions/);
    expect(given).toMatch(/in Chinese/);
    expect(given.indexOf("我在清理磁盘")).toBeLessThan(given.indexOf("另外，照片别动。"));
  }, gates, alone);
}, 60_000);

test("BG-18 a task that is paused or deleted while it runs beside the chat stops, and says nothing", async () => {
  await fixture(async f => {
    const model = await useModel(f), pushed = pushes(f);
    await macApp(f);
    for (const kind of ["with permissions", "plain", "follow-up"] as const) for (const way of ["pause", "delete"] as const) {
      const chat = await newChat(f), id = await made(f, model, chat, kind === "follow-up" ? cleanup() : kind === "plain" ? once() : task()), slow = writing(free), from = model.requests.length, mine = kind === "follow-up" ? finishing : isTask;
      if (kind === "follow-up") looks(model, [finish(true, done)], "", () => slow.reply); else model.plan = request => isTask(request) ? slow.reply : undefined;
      await run(f, id);
      await f.until(async () => model.requests.slice(from).some(mine), value => value);
      if (way === "delete") await f.json(`/api/schedules/${id}`, "DELETE"); else await f.json(`/api/schedules/${id}`, "PUT", { enabled: false });
      expect([kind, way, await f.until(async () => slow.stopped(), value => value), await f.until(() => hidden(f), count => count === 0)]).toEqual([kind, way, true, 0]);
      slow.end();
      await Bun.sleep(500);
      expect([kind, way, lines(await view(f, chat)), pushed.filter(notice => notice.body === free)]).toEqual([kind, way, [], []]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

const once = (args: Record<string, unknown> = {}): Step => ({ name: "ox_schedule_create", args: { name: "Free space", prompt: "Say how much is free.", request: words, frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current", ...args } });
const told = (f: Fixture, chat: number) => f.until(async () => lines(await view(f, chat)), value => value.length > 0);
const cardIn = async (f: Fixture, chat: number) => (await f.until(() => view(f, chat), value => !!value.background)).background[0] as { name: string; block: { kind: { promptId: string; prompt: string; options: string[] } } };

test("BG-19 the message comes while the person is still being answered: neither waits for the other, and the answer goes on", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), long = writing("Here is the long answer.");
    await macApp(f);
    const id = await made(f, model, chat, cleanup());
    looks(model, [finish(true, done)], "", () => say(free));
    const plan = model.plan!;
    model.plan = request => plan(request) ?? (lastUser(request).includes("Write something long") ? long.reply : undefined);
    await f.json(messages(chat), "POST", { text: "Write something long" });
    await f.until(() => view(f, chat), value => value.busy === true);
    await run(f, id);
    expect((await told(f, chat)).map(line => [line.kind, line.text])).toEqual([["finished", free]]);
    expect((await view(f, chat)).busy).toBe(true);
    long.end();
    expect(read(await f.until(() => view(f, chat), value => !value.busy)).filter(text => text === "Here is the long answer.")).toHaveLength(1);
    expect(lines(await view(f, chat))).toHaveLength(1);
  }, gates, alone);
}, 60_000);

test("BG-20 a one-time task runs beside its chat too: its result comes as a message, one without words says that it ran, and one that fails says so once", async () => {
  await fixture(async f => {
    const model = await useModel(f), pushed = pushes(f);
    for (const [reply, kind, text] of [[() => say(free), "finished", free], [() => say("NOTHING"), "finished", undefined], [() => Response.json({ error: { message: "No such model.", type: "invalid_request_error" } }, { status: 400 }), "failed", undefined]] as const) {
      const chat = await newChat(f), id = await made(f, model, chat, once()), from = pushed.length;
      model.plan = request => isTask(request) ? reply() : undefined;
      await run(f, id);
      const [line, ...more] = await told(f, chat);
      expect([line!.kind, line!.text, more.length]).toEqual([kind, text, 0]);
      expect((await f.until(() => rowOf(f, id), row => row.state !== "running")).state).toBe("completed");
      expect(lastUser(model.requests.findLast(isTask)!)).toContain("what stands below is due now");
      await Bun.sleep(300);
      const heard = pushed.slice(from).filter(notice => notice.title === "Free space");
      expect(heard.map(notice => [notice.url, !!notice.body])).toEqual([[`/#/c/${chat}`, true]]);
      expect(JSON.stringify((await view(f, chat)).blocks)).not.toContain("beside a chat of the user's");
      if (kind === "failed") expect(line!.reason).toBe("ended");
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-21 a card of a task waits in its chat for as long as it takes, and the other tasks go on meanwhile", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f);
    await ask(f, model, chat, [{ name: "execute", args: { source: 'return await ox.todo.create({ purpose: "Add", title: "Old note" });' } }]);
    const asks = await made(f, model, chat, once({ name: "Tidy up", prompt: "Delete the old note." })), next = await made(f, model, other, once());
    model.plan = request => {
      if (isTask(request)) return say(free);
      if (!lastUser(request).includes("Delete the old note")) return undefined;
      const [result] = sinceUser(request);
      return result ? say(textOf(result.content).includes("gone") ? "The old note is gone." : "I left the old note.") : callTool("execute", { purpose: "Delete it", source: `const [todo] = (await ox.todo.list({ purpose: "Look" })).todos;
        return await ox.todo.delete({ purpose: "Delete", id: todo.id, expectedRevision: todo.revision }).then(() => "gone", error => error.message);` });
    };
    await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.space.list", policy: "ask" });
    await run(f, asks);
    const card = await cardIn(f, chat);
    expect([card.name, card.block.kind.options]).toEqual(["Tidy up", ["Approve", "Deny"]]);
    expect((await rowOf(f, asks)).state).toBe("running");
    await run(f, next);
    expect((await told(f, other)).map(line => line.text)).toEqual([free]);
    // What the chat may be allowed for good, the background is allowed this once.
    const note: Step = { name: "execute", args: { source: 'return await ox.space.list({ purpose: "Note it" }).then(() => "noted", error => error.message);' } }, notes = await made(f, model, other, once({ name: "Notes", prompt: "Note the call." })), before = model.plan!;
    model.plan = request => !lastUser(request).includes("Note the call") ? before(request) : sinceUser(request).length ? say("NOTHING") : callTool(note.name, { purpose: "Note it", ...note.args });
    await run(f, notes);
    const back = await cardIn(f, other);
    expect([back.name, back.block.kind.options]).toEqual(["Notes", ["Approve", "Deny"]]);
    await f.json(`/api/conversations/${other}/respond`, "POST", { promptId: back.block.kind.promptId, answer: "Deny" });
    expect((await turn(f, model, other, [note], ["Deny"])).cards.map(card => card.options)).toEqual([["Approve", "Always approve", "Deny"]]);
    model.plan = before;
    // What a task may do by itself has ended by then; an answer of the person's still counts.
    await Bun.sleep(1_500);
    expect(lines(await view(f, chat))).toEqual([]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.block.kind.promptId, answer: "Approve" });
    expect((await told(f, chat)).map(line => line.text)).toEqual(["The old note is gone."]);
    expect([(await f.json<any>("/api/todos")).todos.length, (await f.until(() => rowOf(f, asks), row => row.state !== "running")).state, (await view(f, chat)).background]).toEqual([0, "completed", undefined]);
  }, { ...gates, OX_TEST_TASK_TTL_MS: "1000" }, alone);
}, 60_000);

test("BG-22 the Host ends while a repeating task of a chat is at work: it is paused, and the chat hears that nobody knows how far it came", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, task());
    // One from before tasks had their own access: it runs with what the chat may do.
    const saved = join(f.host.paths.profiles, f.host.settings.profile.id, "vm", "state", "schedules.json");
    await f.restart(async () => { const file = JSON.parse(await readFile(saved, "utf8")); for (const schedule of file.schedules) { delete schedule.authorization; delete schedule.web; } delete file.scoped; await writeFile(saved, JSON.stringify({ ...file, version: 3 })); });
    model.plan = request => isTask(request) ? writing("Never sent.").reply : undefined;
    await run(f, id);
    expect(await f.until(async () => model.requests.some(isTask), value => value)).toBe(true);
    expect((await view(f, chat)).busy).toBe(false);
    await f.restart(async () => {});
    expect((await told(f, chat)).map(line => [line.kind, line.name])).toEqual([["interrupted", "Free space"]]);
    await Bun.sleep(300);
    expect([(await rowOf(f, id)).state, lines(await view(f, chat)).length, model.requests.filter(isTask).length]).toEqual(["paused", 1, 1]);
  }, gates, alone);
}, 60_000);

test("BG-23 the main agent also knows of what ended without a word, and a follow-up that the background starts is one of the chat's", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await macApp(f);
    const [seen, more] = [await made(f, model, chat, cleanup({ name: "Read already", then: "Tell the user it is there." })), await made(f, model, chat, cleanup())];
    looks(model, [finish(false, "They have read the report.")]);
    await run(f, seen);
    await f.until(() => ownOf(f, seen), row => !row.watching);
    looks(model, [finish(true, done)], "", request => sinceUser(request).length ? say(free) : callTool("ox_followUp_start", { purpose: "Go on", name: "The backup", where: { app: "Terminal", named: "Export" }, lookFor: "The backup has finished", then: "Tell the user." }));
    await run(f, more);
    await told(f, chat);
    const from = model.requests.length;
    model.plan = small;
    await talks(f, chat);
    const system = systemOf(model.requests.slice(from).find(request => lastUser(request).includes("How are you?"))!);
    expect(system).toMatch(/"Read already": They have read the report\. \(The user wasn't told\.\)/);
    expect(system).toMatch(/"Storage cleanup": 56\.7 GB are free now\. \(The user was told\.\)/);
    const listed = (await f.json<any>("/api/schedules")).followUps.filter((row: any) => row.watching);
    expect(listed.map((row: any) => [row.name, row.conversationId])).toEqual([["The backup", chat]]);
  }, gates, alone);
}, 60_000);

test("BG-24 a chat whose message is edited meanwhile: the card and the message of the background go to the chat that takes its place", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    mac.idle = 600;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
    const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }];
    model.plan = request => met(request) ?? (!isWait(request) ? small(request) : steps[sinceUser(request).length] ? callTool(steps[sinceUser(request).length]!.name, { purpose: "Send it", ...steps[sinceUser(request).length]!.args }) : say("I left it."));
    await talks(f, chat);
    await run(f, id);
    const card = await cardIn(f, chat), entry = ((await view(f, chat)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
    const { id: next } = await f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry, text: "How are you? Really." });
    expect((await cardIn(f, next)).block.kind.promptId).toBe(card.block.kind.promptId);
    await f.json(`/api/conversations/${next}/respond`, "POST", { promptId: card.block.kind.promptId, answer: "Deny" });
    expect((await told(f, next)).map(line => [line.kind, line.text])).toEqual([["finished", "I left it."]]);
    expect(mac.did("act").filter(command => command.action === "press")).toEqual([]);
  }, gates, alone);
}, 60_000);

test("BG-25 a card of the background answered away from home makes that work a request from outside, and leaves the chat the person's own", async () => {
  for (const screen of ["0", "1"]) await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), { token } = await f.host.devices.add("Relay phone", "cli");
    const through = async (promptId: string, answer: string) => { const request = new Request(`${f.origin}/api/conversations/${chat}/respond`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: JSON.stringify({ promptId, answer }) });
      requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" }); return (await handleAPI(f.host, request, new URL(request.url))).status; };
    mac.idle = 600;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so.")), results: string[] = [];
    const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }, { name: "ox_computer_observe", args: { screenshot: false } }];
    model.plan = request => { if (!isWait(request)) return met(request) ?? small(request); const have = sinceUser(request); results.splice(0, results.length, ...have.map(message => textOf(message.content)));
      return steps[have.length] ? callTool(steps[have.length]!.name, { purpose: "Send it", ...steps[have.length]!.args }) : say("I tried."); };
    await run(f, id);
    const card = await cardIn(f, chat);
    const [worker] = await workers(f);
    expect(await through(card.block.kind.promptId, "Approve once")).toBe(200);
    const marked = [f.host.relayChats.has(chat), f.host.relayChats.has(worker!)];
    expect((await told(f, chat)).map(line => line.text)).toEqual(["I tried."]);
    // As with any card: what they saw on it is done. Where nobody may use the computer from outside (decision 0084), nothing after it is.
    expect([screen, mac.did("act").filter(command => command.action === "press").length, results.at(-1)!.includes("can't be used from this connection")]).toEqual([screen, 1, screen === "0"]);
    expect(marked).toEqual([false, true]);
    expect([f.host.relayChats.has(chat), await f.until(async () => f.host.relayChats.count(), count => count === 0)]).toEqual([false, 0]);
  }, { ...gates, OPENOX_REMOTE_ACCESS: "1", OPENOX_REMOTE_ACCESS_SCREEN: screen }, alone);
}, 60_000);

test("BG-26 a task whose approved model is on another connection than the chat's gets its own words, and nothing of what was said in the chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), secret = "My flight leaves on Friday.";
    model.plan = request => lastUser(request).includes(secret) ? say("Have a good trip.") : undefined;
    await f.json(messages(chat), "POST", { text: secret });
    await f.until(() => view(f, chat), value => !value.busy && read(value).length > 0);
    const id = await made(f, model, chat, task({ operations: ["notify"] }));
    for (const elsewhere of [false, true]) {
      if (elsewhere) {
        const { providers } = await f.json<any>("/api/settings/providers/openrouter/key", "PUT", { key: "sk-or-test-abcd1234" }), row = providers.find((entry: any) => entry.id === "openrouter");
        await f.json(`/api/conversations/${chat}`, "PATCH", { model: { provider: "openrouter", modelId: row.models[0].id, ...row.connectionId ? { connectionId: row.connectionId } : {} } });
      }
      model.plan = request => isTask(request) ? say(free) : undefined;
      const from = model.requests.length, before = lines(await view(f, chat)).length;
      await run(f, id);
      const heard = await f.until(async () => lines(await view(f, chat)), value => value.length > before), given = lastUser(model.requests.slice(from).find(isTask)!);
      expect([elsewhere, heard.length, heard.at(-1)!.text]).toEqual([elsewhere, before + 1, free]);
      expect([elsewhere, given.includes(secret), given.includes("Have a good trip.")]).toEqual([elsewhere, !elsewhere, !elsewhere]);
      await f.until(() => rowOf(f, id), row => row.state === "active");
    }
  }, gates, alone);
}, 60_000);

test("BG-27 a chat that is deleted while work runs beside it ends that work: its card goes, nothing is sent, and nothing hidden is left", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    mac.idle = 600;
    const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }];
    for (const kind of ["wait", "task"] as const) {
      const chat = await newChat(f), pushed = pushes(f), slow = writing(free), id = await made(f, model, chat, kind === "wait" ? wait("Send Go to GitHub Copilot, then say so.") : once());
      model.plan = request => isTask(request) ? slow.reply : isWait(request) ? steps[sinceUser(request).length] ? callTool(steps[sinceUser(request).length]!.name, { purpose: "Send it", ...steps[sinceUser(request).length]!.args }) : say("Sent.") : met(request);
      await run(f, id);
      if (kind === "wait") await cardIn(f, chat); else await f.until(async () => model.requests.some(isTask), value => value);
      expect([kind, await hidden(f)]).toEqual([kind, 1]);
      const from = pushed.length;
      expect((await f.api(`/api/conversations/${chat}`, "DELETE")).status).toBe(200);
      expect([kind, await f.until(() => hidden(f), count => count === 0)]).toEqual([kind, 0]);
      expect([kind, (await f.until(() => rowOf(f, id), row => row?.state !== "running"))?.state]).not.toEqual([kind, "running"]);
      slow.end(); await Bun.sleep(300);
      // They hear once that it has ended with its chat.
      expect([kind, pushed.slice(from).map(notice => [notice.url, notice.body]), mac.did("act").filter(command => command.action === "press").length]).toEqual([kind, [["/#/schedules", expect.stringContaining(kind === "wait" ? "The chat this belongs to is gone." : "The original chat is missing.")]], 0]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-28 a long result comes whole; the main agent has the newest nearly so, in its lines, and of many at once each has its beginning", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), long = (name: string) => Array.from({ length: 240 }, (_, index) => `${index + 1}. ${name}: folder ${index + 1} is still full.`).join("\n");
    const asks = async () => { const from = model.requests.length; await talks(f, chat); return systemOf(model.requests.slice(from).find(request => lastUser(request).includes("How are you?"))!).split("<background_work>")[1]!.split("</background_work>")[0]!; };
    const id = await made(f, model, chat, once()), whole = long("Disk");
    expect(whole.length).toBeGreaterThan(8_000);
    model.plan = request => isTask(request) ? say(whole) : small(request);
    await run(f, id);
    expect((await told(f, chat)).map(line => line.text)).toEqual([whole]);
    const kept = (await rowOf(f, id)).runs[0].said as string;
    expect([kept.startsWith("1. Disk: folder 1 is still full. 2. Disk"), kept.endsWith("…"), kept.length <= 600]).toEqual([true, true, true]);
    const known = await asks();
    expect(known).toContain("\n  120. Disk: folder 120 is still full.\n  121. ");
    for (const name of ["Mail", "Photos", "Music", "Backup"]) {
      const next = await made(f, model, chat, once({ name })), before = lines(await view(f, chat)).length;
      model.plan = request => isTask(request) ? say(long(name)) : small(request);
      await run(f, next);
      await f.until(async () => lines(await view(f, chat)), value => value.length > before);
    }
    const all = await asks();
    expect(all.length).toBeLessThan(20_000);
    for (const name of ["Disk", "Mail", "Photos", "Music", "Backup"]) expect([name, all.includes(`1. ${name}: folder 1 is still full.`)]).toEqual([name, true]);
    expect(all).toContain("120. Backup: folder 120 is still full.");
  }, gates, alone);
}, 90_000);

test("BG-29 a task that comes due while they are being answered doesn't wait for that; a last step without words says what was seen, and a one-time task without words that it's done", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), pushed = pushes(f), long = writing("Here is the long answer.");
    await macApp(f);
    const [due, watched] = [await made(f, model, chat, once()), await made(f, model, chat, cleanup())];
    looks(model, [finish(true, done)], "", () => say("NOTHING"));
    const looked = model.plan!;
    model.plan = request => isTask(request) ? say("NOTHING") : looked(request) ?? (lastUser(request).includes("Tell me everything") ? long.reply : undefined);
    await f.json(messages(chat), "POST", { text: "Tell me everything." });
    await f.until(() => view(f, chat), value => value.busy);
    await run(f, due);
    const [first] = await told(f, chat);
    expect([(await view(f, chat)).busy, first!.name, first!.text ?? null]).toEqual([true, "Free space", null]);
    expect(pushed.filter(notice => notice.title === "Free space").map(notice => notice.body)).toEqual(["Done."]);
    long.end();
    await f.until(() => view(f, chat), value => !value.busy);
    await run(f, watched);
    const all = await f.until(async () => lines(await view(f, chat)), value => value.length > 1);
    expect([all.length, all[1]!.name, all[1]!.summary]).toEqual([2, "Storage cleanup", done]);
  }, gates, alone);
}, 60_000);

/** What the model writes beside the step it takes. */
const beside = (text: string, name: string, args: object) => new Response(`data: ${JSON.stringify({ id: "beside", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: text, tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`
  + `data: ${JSON.stringify({ id: "beside", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
const front: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }];
const step = (steps: Step[], request: { messages: Wire[] }, end: string) => { const next = steps[sinceUser(request).length]; return next ? callTool(next.name, { purpose: "Do it", ...next.args }) : say(end); };

test("BG-35 what the agent follows by itself is told once it has happened, also when its last step is stopped at the computer", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on";
    const own = parsed((await turn(f, model, chat, [cleanup({ then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
    mac.idle = 600;
    looks(model, [finish(true, done)], "", request => { if (sinceUser(request).length === 2) mac.send({ type: "agent-stop" }); return step(front, request, "I was stopped."); });
    await run(f, own);
    const [heard, ...more] = await told(f, chat);
    expect([heard!.kind, heard!.name, more.length]).toEqual(["stopped", "Storage cleanup", 0]);
    expect(heard!.summary).toBe(`It happened: ${done} I stopped the last step, as asked at the computer. Tell me if you still want it.`);
    expect(heard!.summaryZh).toContain("已经等到了");
    expect(await f.until(() => ownOf(f, own), row => !row.watching)).toMatchObject({ watching: false });
  }, gates, alone);
}, 60_000);

test("BG-36 a chat whose message is edited while a last step is at the computer: the step goes on for the chat that takes its place, which hears what there is to say, and its record leads there", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f, { unlockSaved: true });
    mac.idle = 600;
    model.plan = small;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
    await talks(f, chat);
    let next = chat, edited: Promise<unknown> | undefined;
    const entry = ((await view(f, chat)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
    // It has opened the app; before it looks there the person edits what they wrote last. As the line is sent, the computer locks by itself.
    mac.before = () => {
      const { op, action } = mac.commands.at(-1)!;
      if (op === "act" && action === "press") mac.status(true);
      if (op === "open_app") edited ??= f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry, text: "How are you? Really." }).then(value => { next = value.id; });
    };
    model.plan = request => met(request) ?? (isWait(request) ? step([...front, front[1]!], request, "Copilot has your message.") : small(request));
    await run(f, id);
    await f.until(async () => next, value => value !== chat);
    const card = await cardIn(f, next);
    // The page of the computer leads there too, for what it does now and for what it has done since.
    const agent = await f.json<any>("/api/computer/agent");
    expect([agent.task.conversation, agent.actions[0].conversation]).toEqual([next, next]);
    await f.json(`/api/conversations/${next}/respond`, "POST", { promptId: card.block.kind.promptId, answer: "Approve once" });
    const heard = await f.until(async () => lines(await view(f, next)), value => value.some(line => line.kind === "finished"));
    expect(heard.map(line => [line.kind, line.text ?? null])).toEqual([["unlocked", null], ["finished", "Copilot has your message."]]);
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(1);
    const row = await f.until(() => rowOf(f, id), value => value.state !== "running");
    expect([row.state, row.conversationId]).toEqual(["completed", next]);
  }, gates, alone);
}, 60_000);

test("BG-37 a task whose chat is deleted says so at its next run and ends, with the gate and without", async () => {
  for (const gate of ["1", "0"]) await fixture(async f => {
    const model = await useModel(f), pushed = pushes(f);
    for (const kind of ["with permissions", "plain"] as const) {
      const chat = await newChat(f), id = await made(f, model, chat, kind === "plain" ? once() : task()), from = pushed.length;
      model.plan = request => isTask(request) ? say(free) : undefined;
      expect((await f.api(`/api/conversations/${chat}`, "DELETE")).status).toBe(200);
      await run(f, id);
      const row = await f.until(() => rowOf(f, id), value => value?.lastOutcome === "failed" && value.state !== "running");
      expect([gate, kind, row.lastOutcome]).toEqual([gate, kind, "failed"]);
      await Bun.sleep(200);
      expect([gate, kind, pushed.slice(from).length, /chat is missing|conversation is unavailable/.test(pushed.at(-1)?.body ?? "")]).toEqual([gate, kind, 1, true]);
      expect(model.requests.some(isTask)).toBe(false);
      model.plan = undefined;
    }
  }, { ...gates, OPENOX_BACKGROUND_AGENT: gate }, alone);
}, 60_000);

test("BG-38 what the background read is in the chat's requests from then on, so that chat counts as one that has read something from outside, whether they were told or not, and also while they are being answered", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, cleanup()), outside = () => f.host.profile.readOutside(chat), slow = writing("Fine, thanks.");
    await macApp(f);
    let over = false;
    looks(model, () => over ? [finish(false, "They have read the report.")] : []);
    const plan = model.plan!;
    model.plan = request => lastUser(request).includes("How are you?") ? slow.reply : plan(request);
    await f.json(messages(chat), "POST", { text: "How are you?" });
    await f.until(async () => model.requests.some(request => lastUser(request).includes("How are you?")), value => value);
    expect(await outside()).toBe(false);
    // It has a look of its own under way as the person writes, so this one waits for that.
    over = true;
    expect((await f.until(() => f.api(`/api/schedules/${id}/run`, "POST"), response => response.ok || response.status === 404)).status).toBeLessThan(500);
    await f.until(() => ownOf(f, id), row => !row.watching);
    expect([(await view(f, chat)).busy, await outside()]).toEqual([true, true]);
    slow.end();
    await f.until(() => view(f, chat), value => !value.busy);
    model.plan = small;
    await talks(f, chat);
    expect(await outside()).toBe(true);
  }, gates, alone);
}, 60_000);

test("BG-39 work beside a chat has only so much time: one that goes on and on is stopped, they hear it once, and the next task has its turn", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), endless = writing("Never.");
    const id = await made(f, model, chat, once()), next = await made(f, model, other, once({ name: "The next one", prompt: "Say what comes next." }));
    model.plan = request => isTask(request) ? endless.reply : lastUser(request).includes("Say what comes next") ? say("Lunch.") : undefined;
    await run(f, id); await run(f, next);
    expect((await told(f, other)).map(line => line.text)).toEqual(["Lunch."]);
    const heard = await told(f, chat);
    expect(heard.map(line => [line.kind, line.message])).toEqual([["failed", "It took longer than one run may, so it was stopped."]]);
    expect([endless.stopped(), await hidden(f), (await rowOf(f, id)).state]).toEqual([true, 0, "completed"]);
  }, { ...gates, OX_TEST_TASK_TTL_MS: "1500" }, alone);
}, 60_000);

test("BG-40 one that thinks aloud on its way and ends with nothing to tell sends nothing", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), pushed = pushes(f), plan = "I will look at three things first:\n\n1. the disk of the Mac and what is left there,\n2. the folders that have grown since yesterday,\n3. the reports of the last week, to compare the numbers with those of today.\n\nThen I decide whether any of it matters to them.";
    for (const kind of ["with permissions", "once"] as const) {
      const id = await made(f, model, chat, kind === "once" ? once() : task());
      model.plan = request => !isTask(request) ? undefined : sinceUser(request).length ? say("NOTHING") : beside(plan, "execute", { purpose: "Look", source: "return 1;" });
      await run(f, id);
      const row = await f.until(() => rowOf(f, id), value => value.runs.length > 0 && value.state !== "running");
      await Bun.sleep(300);
      // One they wait for says at least that it's done.
      const none = kind === "with permissions";
      expect([kind, row.state, lines(await view(f, chat)).map(line => line.text ?? null), pushed.filter(notice => notice.title === "Free space").map(notice => notice.body)]).toEqual([kind, none ? "active" : "completed", none ? [] : [null], none ? [] : ["Done."]]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-41 a page can't be shown from the background, where nobody would see it: the agent is told to send its link", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, once());
    let answer = "";
    model.plan = request => { if (!isTask(request)) return undefined; const [result] = sinceUser(request); if (!result) return callTool("execute", { purpose: "Show it", source: 'return await ox.web.browser.showPage({ purpose: "Show it" }).catch(error => error.message);' }); answer = textOf(result.content); return say("Here: https://example.com/slot"); };
    await run(f, id);
    expect((await told(f, chat)).map(line => line.text)).toEqual(["Here: https://example.com/slot"]);
    expect(answer).toContain("can't see a page from the background");
  }, gates, alone);
}, 60_000);

test("BG-42 an answer from outside to a card of the background that has gone meanwhile answers nothing, and the chat stays the person's own", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), { token } = await f.host.devices.add("Relay phone", "cli");
    mac.idle = 600;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
    model.plan = request => met(request) ?? (isWait(request) ? step(front, request, "I left it.") : small(request));
    await run(f, id);
    const card = await cardIn(f, chat), promptId = card.block.kind.promptId;
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId, answer: "Deny" });
    await told(f, chat);
    const late = new Request(`${f.origin}/api/conversations/${chat}/respond`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: JSON.stringify({ promptId, answer: "Approve once" }) });
    requestChannels.set(late, { hostname: "relay.test", client: "203.0.113.5" });
    const status = await handleAPI(f.host, late, new URL(late.url)).then(response => response.status, error => error.status as number);
    expect([status >= 400, f.host.relayChats.has(chat), mac.did("act").filter(command => command.action === "press").length]).toEqual([true, false, 0]);
  }, { ...gates, OPENOX_REMOTE_ACCESS: "1", OPENOX_REMOTE_ACCESS_SCREEN: "1" }, alone);
}, 60_000);

test("BG-43 a chat the background has asked to do something goes on when they press Stop in theirs, and stops when the task is paused", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), child = writing("The child's answer.");
    await macApp(f);
    const id = await made(f, model, chat, wait("Ask another chat to compare the prices, and say what it found.")), start = 'const child = await ox.conversation.start({ purpose: "Ask", prompt: "Compare the prices." }); return await ox.conversation.wait({ purpose: "Wait", id: child.id, timeoutSeconds: 60 });';
    model.plan = request => met(request) ?? (lastUser(request).includes("Compare the prices.") && !isWait(request) ? child.reply : isWait(request) ? sinceUser(request).length ? say("Done.") : callTool("execute", { purpose: "Ask", source: start }) : small(request));
    await run(f, id);
    expect(await f.until(async () => model.requests.some(request => lastUser(request).includes("Compare the prices.") && !isWait(request)), value => value)).toBe(true);
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    await Bun.sleep(500);
    expect(child.stopped()).toBe(false);
    await f.json(`/api/schedules/${id}`, "PUT", { enabled: false });
    expect(await f.until(async () => child.stopped(), value => value)).toBe(true);
    expect(lines(await view(f, chat))).toEqual([]);
  }, { ...gates, OPENOX_CHILDREN: "1" }, alone);
}, 60_000);

test("BG-44 the background neither renames the chat it works for nor deletes it, and nobody can end it by closing its hidden chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, once()), title = (await view(f, chat)).summary.title as string, uuid = conversationUUID(f.host.profile.id, chat);
    let said = "", refused: number | undefined;
    const slow = writing(free);
    model.plan = request => { if (!isTask(request)) return undefined; const [result] = sinceUser(request); if (!result) return callTool("execute", { purpose: "Try", source: `const renamed = await ox.conversation.rename({ purpose: "Name it", title: "Free space" }); return { renamed, deleted: await ox.conversation.delete({ purpose: "Delete", id: "${uuid}" }).catch(error => error.code) };` }); said = textOf(result.content); return slow.reply; };
    await run(f, id);
    await f.until(async () => said, value => value !== "");
    const [worker] = await workers(f);
    refused = (await f.api(`/api/conversations/${worker}`, "DELETE")).status;
    slow.end();
    expect((await told(f, chat)).map(line => line.text)).toEqual([free]);
    expect([parsed(said).renamed.renamed, parsed(said).deleted, (await view(f, chat)).summary.title, refused]).toEqual([false, "not_found", title, 409]);
  }, gates, alone);
}, 60_000);

test("BG-45 the main agent has it right who was told: of a task that failed for good or was given up they were, of a run that failed and is tried again they weren't", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), bad = () => Response.json({ error: { message: "No such model.", type: "invalid_request_error" } }, { status: 400 });
    const asks = async () => { const from = model.requests.length; model.plan = small; await talks(f, chat); return systemOf(model.requests.slice(from).find(request => lastUser(request).includes("How are you?"))!).split("<background_work>")[1]!.split("</background_work>")[0]!; };
    const [last, again, given, theirs] = [await made(f, model, chat, once({ name: "The last try" })), await made(f, model, chat, task({ name: "Every morning" })), await made(f, model, chat, task({ name: "Every evening" })), await made(f, model, chat, task({ name: "Every noon" }))];
    model.plan = request => isTask(request) ? bad() : undefined;
    // A repeating task is given up after three in a row.
    for (const [id, times] of [[last, 1], [again, 1], [given, 3], [theirs, 1]] as const) for (let time = 1; time <= times; time++) { await run(f, id); await f.until(() => rowOf(f, id), row => row.runs.length === time && row.state !== "running"); }
    expect((await rowOf(f, given)).state).toBe("paused");
    // This one they pause themselves, without having heard of its failure.
    await f.json(`/api/schedules/${theirs}`, "PUT", { enabled: false });
    const known = await asks();
    expect(known).toMatch(/"The last try": It didn't work: [^\n]*\(The user was told\.\)/);
    expect(known.split("\n").filter(line => line.includes('"Every evening"')).map(line => /\(The user (was|wasn't) told\.\)/.exec(line)![1])).toEqual(["was", "wasn't", "wasn't"]);
    expect(known).toMatch(/"Every morning": It didn't work\.? ?[^\n]*\(The user wasn't told\.\)/);
    expect(known).toMatch(/"Every noon": It didn't work: [^\n]*\(The user wasn't told\.\)/);
    expect(known).not.toContain("It's done");
  }, gates, alone);
}, 60_000);

test("BG-46 a browser page of the background is listed as its chat's, and isn't among what that chat shows of its own work", async () => {
  const live = { id: "p1", owner: "browser:12", conversationId: 12 }, own = { id: "p2", owner: "browser:8", conversationId: 8 };
  const host = { profile: { homeOf: (id: number) => id === 12 ? 8 : id }, browser: { list: () => [live, own], state: async (page: typeof live) => ({ ...page, url: "https://example.com/slot", title: "Slot", label: "Browser" }) } } as unknown as Parameters<typeof pagesRoute>[0];
  const list = async (query = "") => { const url = new URL(`http://127.0.0.1/api/pages${query}`); return ((await (await pagesRoute(host, new Request(url), url, [])).json()) as { pages: { id: string; conversationId: number }[] }).pages.map(page => [page.id, page.conversationId]); };
  expect([await list(), await list("?conversation=8")]).toEqual([[["p1", 8], ["p2", 8]], [["p2", 8]]]);
  const url = new URL("http://127.0.0.1/api/pages"), { pages } = await (await pagesRoute(host, new Request(url), url, [])).json() as { pages: { id: string; beside?: true }[] };
  expect(pages.map(page => [page.id, page.beside ?? null])).toEqual([["p1", true], ["p2", null]]);
});

test("BG-47 a question of what the agent follows by itself waits for them for as long as it takes, and the command line lists it", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, cleanup({ then: "Ask the user which folder to look at next." }));
    await macApp(f);
    looks(model, [finish(true, done)], "", request => { const [answer] = sinceUser(request); return answer ? say(`I will look at ${/Photos/.exec(textOf(answer.content))?.[0]}.`) : callTool("execute", { purpose: "Ask", source: 'return await ox.user.choose({ purpose: "Ask", body: "Which folder next?", options: ["Mail", "Photos"] });' }); });
    await run(f, id);
    const card = await cardIn(f, chat);
    await Bun.sleep(1_800);
    const snapshot = JSON.parse((await handleRPC(f.host, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "conversations.get", params: { conversationId: String(chat) } })))!).result.data;
    expect([snapshot.pendingPrompt ?? null, snapshot.background.map((item: any) => [item.name, item.prompt.id, item.prompt.options])]).toEqual([null, [["Storage cleanup", card.block.kind.promptId, ["Mail", "Photos"]]]]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.block.kind.promptId, answer: "Photos" });
    expect((await told(f, chat)).map(line => [line.kind, line.text])).toEqual([["finished", "I will look at Photos."]]);
  }, { ...gates, OPENOX_LAST_STEP_LIMIT_MS: "800" }, alone);
}, 60_000);

test("BG-48 a task with permissions of its own doesn't get the chat's services, a plain one does; what the computer has to say comes to the chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), host = f.host as unknown as { vm: { functions: { attachedServices(id: number): Promise<unknown[]> } }; health: { check(id: number, stopped: boolean): Promise<void> } }, asked: number[] = [], checked: number[] = [];
    const before = host.vm.functions.attachedServices, check = host.health.check.bind(host.health);
    host.vm.functions.attachedServices = async id => { asked.push(id); return await before(id); };
    host.health.check = async (id, stopped) => { checked.push(id); await check(id, stopped); };
    for (const kind of ["with permissions", "plain"] as const) {
      const id = await made(f, model, chat, kind === "plain" ? once() : task());
      model.plan = request => isTask(request) ? say(free) : undefined;
      asked.length = checked.length = 0;
      await run(f, id);
      await f.until(() => rowOf(f, id), row => row.runs.length > 0 && row.state !== "running");
      expect([kind, asked.includes(chat), [...new Set(checked)]]).toEqual([kind, kind === "plain", [chat]]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-50 waiting for a free computer isn't work: the last step still has its time then, and one that uses it up isn't begun again", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on";
    for (const endless of [undefined, "before", "after", "between"] as const) {
      mac.idle = 1; mac.draft = "";
      const own = parsed((await turn(f, model, chat, [cleanup({ name: endless ? `Endless ${endless}` : "Storage cleanup", then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
      const slow = writing("Never."), before = lines(await view(f, chat)).length;
      looks(model, [finish(true, done)], "", request => endless && sinceUser(request).length === { before: 2, between: 3, after: 4 }[endless] ? slow.reply : step([front[0]!, front[1]!, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], request, "It carries on."));
      const from = model.requests.length;
      await run(f, own);
      await Bun.sleep(2_500);
      expect([endless, model.requests.slice(from).filter(finishing).length]).toEqual([endless, 0]);
      mac.idle = 600;
      const heard = (await f.until(async () => lines(await view(f, chat)), value => value.length > before && value.at(-1)!.kind !== "blocked")).at(-1)!;
      if (endless === "before") expect(heard.summaryZh).toContain("最后一步没做成：花的时间太长。");
      if (endless === "before") expect([heard.kind, heard.summary]).toEqual(["failed", `It happened: ${done} The last step didn’t work: it took too long. Tell me if you still want it.`]);
      // What had gone out by then isn't called undone.
      else if (endless) expect([heard.kind, heard.summary]).toEqual(["failed", `It happened: ${done} ${endless === "after" ? "I sent it, but couldn’t see what came of it." : "The last step was cut short. Part of it may be done. Please have a look there."}`]);
      else expect([heard.kind, heard.text]).toEqual(["finished", "It carries on."]);
      expect(await f.until(() => ownOf(f, own), row => !row.watching)).toMatchObject({ watching: false });
      expect(slow.stopped()).toBe(!!endless);
      model.plan = undefined;
    }
  }, { ...gates, OPENOX_RUN_LIMIT_MS: "1500" }, alone);
}, 60_000);

test("BG-60 what had been sent as they came back to the computer isn't called unsent, and isn't sent again", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on";
    const own = parsed((await turn(f, model, chat, [cleanup({ then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
    mac.idle = 600;
    // They are back right after it went out, so the look at what came of it is refused.
    mac.before = () => { if (mac.commands.at(-1)!.key === "Enter") setTimeout(() => { mac.idle = 1; }, 0); };
    const answers: string[] = [];
    looks(model, [finish(true, done)], "", request => { answers.splice(0, answers.length, ...sinceUser(request).map(message => textOf(message.content))); return step([front[0]!, front[1]!, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }, front[1]!], request, "Copilot carries on."); });
    await run(f, own);
    const heard = await told(f, chat);
    expect(answers.at(-1)).toContain("Someone is using");
    expect(heard.map(line => [line.kind, line.text ?? line.message ?? null])).toEqual([["finished", "Copilot carries on."]]);
    expect(await f.until(() => ownOf(f, own), row => !row.watching)).toMatchObject({ watching: false });
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(1);
  }, gates, alone);
}, 60_000);

test("BG-61 what has been sent isn't sent again when the agent fails right after it or can't look there any more, and they hear what is true of it", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f), line = "carry on";
    mac.idle = 600;
    const bad = () => Response.json({ error: { message: "The limit is reached.", type: "invalid_request_error" } }, { status: 400 });
    for (const kind of ["own, fails", "theirs, fails", "own, gone"] as const) {
      const chat = await newChat(f), own = kind !== "theirs, fails", pressed = () => mac.did("act").filter(command => command.action === "press").length, before = pressed();
      mac.draft = "";
      // The Mac app goes away as soon as the line has gone out.
      mac.before = () => { if (kind === "own, gone" && mac.commands.at(-1)!.key === "Enter") setTimeout(() => void mac.leave(), 20); };
      const id = own ? parsed((await turn(f, model, chat, [cleanup({ name: kind, then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string
        : await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
      const steps: Step[] = own ? [front[0]!, front[1]!, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }, ...kind === "own, gone" ? [front[1]!] : []] : front;
      const last = (request: { messages: Wire[] }) => {
        const have = sinceUser(request).length;
        return have < steps.length ? step(steps, request, "") : kind === "own, gone" ? say("It has your line. I can't look there any more.") : bad();
      };
      if (own) looks(model, [finish(true, done)], "", last); else model.plan = request => met(request) ?? (isWait(request) ? last(request) : undefined);
      await run(f, id);
      if (!own) await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await cardIn(f, chat)).block.kind.promptId, answer: "Approve once" });
      const heard = (await f.until(async () => lines(await view(f, chat)), value => value.length > 0)).at(-1)!;
      expect([kind, heard.kind, heard.text ?? heard.summary]).toEqual([kind, ...kind === "own, gone" ? ["finished", "It has your line. I can't look there any more."]
        : ["failed", `It happened: ${done} ${own ? "I sent it, but couldn’t see what came of it." : "The last step was cut short. Part of it may be done. Please have a look there."}`]]);
      const row = own ? await f.until(() => ownOf(f, id), value => !value.watching) : await f.until(() => rowOf(f, id), value => value.state !== "running" && value.state !== "active");
      expect([kind, own ? row.watching : row.state, pressed() - before]).toEqual([kind, own ? false : "completed", 1]);
      // Nothing of it comes back by itself.
      await Bun.sleep(400);
      expect([kind, pressed() - before, lines(await view(f, chat)).length]).toEqual([kind, 1, 1]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-51 an answer written beside a last bit of bookkeeping, with nothing after it, is the answer, and isn't taken for nothing to tell", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await macApp(f);
    for (const kind of ["once", "last step"] as const) {
      const chat = await newChat(f), id = await made(f, model, chat, kind === "once" ? once() : cleanup());
      const answer = (request: { messages: Wire[] }) => sinceUser(request).length ? say("") : beside(free, "ox_todo_create", { purpose: "Note it", title: "Look at the space" });
      if (kind === "once") model.plan = request => isTask(request) ? answer(request) : undefined; else looks(model, [finish(true, done)], "", answer);
      await run(f, id);
      expect([kind, (await told(f, chat)).map(line => [line.kind, line.text ?? null])]).toEqual([kind, [["finished", free]]]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-63 what it says along the way stays out of its message, which nobody has seen until then; if it says nothing else, that is the message", async () => {
  await fixture(async f => {
    const model = await useModel(f), along = "Halfway there: 3 of 5 folders are done.", its = (request: { messages: Wire[] }) => request.messages.some(message => message.role === "user" && isTask({ messages: [message] }));
    for (const [ending, message] of [[free, free], ["", along]] as const) {
      const chat = await newChat(f), id = await made(f, model, chat, once());
      // Once more without a word where it is asked for one.
      model.plan = request => !its(request) ? undefined : sinceUser(request).length || !isTask(request) ? say(ending) : callTool("execute", { purpose: "Say how far it is", source: `return await ox.user.progress({ purpose: "Say how far it is", message: ${JSON.stringify(along)} });` });
      await run(f, id);
      expect([ending, (await told(f, chat)).map(line => [line.kind, line.text ?? null])]).toEqual([ending, [["finished", message]]]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-52 the time the computer sleeps isn't work: a run goes on after it and they get what came of it", async () => {
  const clock = Date.now;
  let asleep = 0;
  try {
    await fixture(async f => {
      const model = await useModel(f), chat = await newChat(f), id = await made(f, model, chat, once()), slow = writing(free);
      model.plan = request => isTask(request) ? slow.reply : undefined;
      await run(f, id);
      expect(await f.until(async () => model.requests.some(isTask), value => value)).toBe(true);
      Date.now = () => clock() + asleep;
      asleep = 40 * minute;
      await Bun.sleep(700);
      slow.end();
      expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", free]]);
    }, gates, alone);
  } finally { Date.now = clock; }
}, 60_000);

test("BG-53 what the agent follows by itself still has its time after a late answer to its question", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), slow = writing("I will look at Photos."), id = await made(f, model, chat, cleanup({ then: "Ask the user which folder to look at next." }));
    await macApp(f);
    looks(model, [finish(true, done)], "", request => sinceUser(request).length ? slow.reply : callTool("execute", { purpose: "Ask", source: 'return await ox.user.choose({ purpose: "Ask", body: "Which folder next?", options: ["Mail", "Photos"] });' }));
    await run(f, id);
    const card = await cardIn(f, chat);
    await Bun.sleep(3_300);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.block.kind.promptId, answer: "Photos" });
    await Bun.sleep(900);
    slow.end();
    expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "I will look at Photos."]]);
  }, { ...gates, OPENOX_LAST_STEP_LIMIT_MS: "2000" }, alone);
}, 60_000);

test("BG-54 a chat whose message is edited while a last step waits for the computer: the step is done once they have left, for the chat that takes its place", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), line = "carry on";
    const own = parsed((await turn(f, model, chat, [cleanup({ then: `In GitHub Copilot, type: ${line}`, asked: { app: "GitHub Copilot", text: line, key: "Enter" } })], [], `${words}: once it's done, type “${line}”.`)).results[0]!).id as string;
    model.plan = small;
    await talks(f, chat);
    mac.idle = 1;
    looks(model, [finish(true, done)], "", request => step([front[0]!, front[1]!, { name: "ox_computer_act", args: { action: "type", text: line } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], request, "It carries on."));
    // Its own words first: the step's request holds what was said in the chat as well.
    const plan = model.plan!;
    model.plan = request => plan(request) ?? small(request);
    await run(f, own);
    await Bun.sleep(1_500);
    expect(model.requests.filter(finishing)).toHaveLength(0);
    const entry = ((await view(f, chat)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
    const { id: next } = await f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry, text: "How are you? Really." });
    mac.idle = 600;
    const heard = await f.until(async () => lines(await view(f, next)), value => value.some(line => line.kind !== "blocked"));
    expect(heard.filter(line => line.kind !== "blocked").map(line => [line.kind, line.text ?? line.summary])).toEqual([["finished", "It carries on."]]);
    expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(1);
  }, gates, alone);
}, 60_000);

test("BG-55 a last step has as long as a request of theirs, as a command it runs may take longer than a task's quarter of an hour", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), slow = writing("All tests passed.");
    await macApp(f);
    const id = await made(f, model, chat, wait("Run all the tests, then say how it went."));
    model.plan = request => met(request) ?? (isWait(request) ? slow.reply : undefined);
    await run(f, id);
    expect(await f.until(async () => model.requests.some(isWait), value => value)).toBe(true);
    await Bun.sleep(2_500);
    slow.end();
    expect((await told(f, chat)).map(line => [line.kind, line.text ?? null])).toEqual([["finished", "All tests passed."]]);
  }, { ...gates, OX_TEST_TASK_TTL_MS: "1000" }, alone);
}, 60_000);

test("BG-57 the record of a run leads to the chat that took the place of the one it began for", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const kind of ["with permissions", "plain"] as const) {
      const chat = await newChat(f), slow = writing(free);
      model.plan = small;
      const id = await made(f, model, chat, kind === "plain" ? once() : task());
      await talks(f, chat);
      const from = model.requests.length;
      model.plan = request => isTask(request) ? slow.reply : small(request);
      await run(f, id);
      expect(await f.until(async () => model.requests.slice(from).some(isTask), value => value)).toBe(true);
      const entry = ((await view(f, chat)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
      const { id: next } = await f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry, text: "How are you? Really." });
      slow.end();
      expect((await told(f, next)).map(line => line.text)).toEqual([free]);
      const row = await f.until(() => rowOf(f, id), value => value.runs.length > 0 && value.state !== "running");
      expect([kind, row.conversationId]).toEqual([kind, next]);
      model.plan = undefined;
    }
  }, gates, alone);
}, 60_000);

test("BG-62 a task of the Main chat whose message is edited meanwhile says its result there once, also with the line for finished tasks switched on", async () => {
  await fixture(async f => {
    const model = await useModel(f), { id: main } = await f.json<{ id: number }>("/api/conversations/main", "POST", {}), slow = writing(free);
    await f.json("/api/routines/finished-line", "PUT", { enabled: true });
    model.plan = small;
    const id = await made(f, model, main, once());
    await talks(f, main);
    model.plan = request => isTask(request) ? slow.reply : small(request);
    await run(f, id);
    expect(await f.until(async () => model.requests.some(isTask), value => value)).toBe(true);
    const entry = ((await view(f, main)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
    const { id: next } = await f.json<{ id: number }>(`/api/conversations/${main}/rerun`, "POST", { entry, text: "How are you? Really." });
    slow.end();
    await told(f, next);
    await Bun.sleep(800);
    expect(lines(await view(f, next)).map(line => line.text ?? line.summary)).toEqual([free]);
  }, { ...gates, OPENOX_PROACTIVE_MESSAGES: "1" }, alone);
}, 60_000);

test("BG-58 a chat whose message is edited while the background waits on the card to unlock the computer: once it's unlocked the step goes on, for the chat that takes its place", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    mac.idle = 600;
    model.plan = small;
    const id = await made(f, model, chat, wait("Send Go to GitHub Copilot, then say so."));
    await talks(f, chat);
    model.plan = request => { if (isWait(request) && !sinceUser(request).length) mac.status(true); return met(request) ?? (isWait(request) ? step(front, request, "Copilot has your message.") : small(request)); };
    await run(f, id);
    const lock = await cardIn(f, chat), entry = ((await view(f, chat)).blocks as any[]).findLast(block => block.kind.type === "userText")!.kind.entry;
    const { id: next } = await f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry, text: "How are you? Really." });
    // What they have asked anew is answered first (decision 0308).
    await f.until(() => view(f, next), value => !value.busy && read(value).includes("Fine, thanks."));
    mac.status(false);
    // The step it waited with goes on, and the page of the computer leads to where it belongs now.
    await f.until(async () => mac.did("open_app").length, count => count > 0);
    expect([mac.did("open_app").length, (await f.json<any>("/api/computer/agent")).task?.conversation]).toEqual([1, next]);
    const shown = await f.until(() => view(f, next), value => value.background?.[0] && value.background[0].block.kind.promptId !== lock.block.kind.promptId || lines(value).some((line: any) => line.kind === "finished"));
    expect(shown.background?.[0]?.block.kind.promptId ?? null).not.toBe(null);
    await f.json(`/api/conversations/${next}/respond`, "POST", { promptId: shown.background[0].block.kind.promptId, answer: "Approve once" });
    const heard = await f.until(async () => lines(await view(f, next)), value => value.some(line => line.kind === "finished"));
    expect(heard.at(-1)).toMatchObject({ kind: "finished", text: "Copilot has your message." });
  }, gates, alone);
}, 60_000);

test("BG-59 one that ends just as its time runs out is told as it is: what is finished isn't thrown away", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await macApp(f);
    // The stop comes too late: it is still writing its last words when its time is over.
    f.host.profile.stop = async () => false as never;
    for (const kind of ["once", "last step"] as const) {
      const chat = await newChat(f), slow = writing(free), id = await made(f, model, chat, kind === "once" ? once() : wait("Say how much is free now.")), from = model.requests.length, mine = kind === "once" ? isTask : isWait;
      model.plan = request => met(request) ?? (mine(request) ? slow.reply : undefined);
      await run(f, id);
      expect(await f.until(async () => model.requests.slice(from).some(mine), value => value)).toBe(true);
      await Bun.sleep(1_800);
      slow.end();
      expect([kind, (await told(f, chat)).map(line => [line.kind, line.text ?? null])]).toEqual([kind, [["finished", free]]]);
      model.plan = undefined;
    }
  }, { ...gates, OX_TEST_TASK_TTL_MS: "1000", OPENOX_RUN_LIMIT_MS: "1000" }, alone);
}, 60_000);

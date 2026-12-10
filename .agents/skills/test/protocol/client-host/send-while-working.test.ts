import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { callTool, lastUser, newChat, textOf, useModel, view, working, type Model } from "./fixtures/held-model";
import { MessageQueue, waitingLimit } from "../../../../../apps/linux/src/message-queue";
import { conversationUUID } from "../../../../../apps/linux/src/vm/conversations";

// Decision 0098: a message sent while a chat works waits in line and goes next (SW-01–SW-14, Host). Isolated Hosts in one process with a fake provider as the scripted model:
// a reply the test holds keeps the chat working, and the Host's own send path runs every message.
const alone = { browser: false, name: "waiting" };
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_QUEUE_SWEEP_MS: "100" };

const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const wait = (f: Fixture, chat: number, text: string, more: object = {}, id = crypto.randomUUID()) => f.api(messages(chat), "POST", { text, queue: id, ...more }).then(response => ({ response, id }));
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
const said = (shown: any) => (shown.blocks as any[]).filter(block => block.kind.type === "userText").map(block => block.kind.text as string);
const answers = (shown: any) => (shown.blocks as any[]).filter(block => block.kind.type === "agentContent").map(block => (block.kind.items as any[]).map(item => item.text ?? "").join(" "));
const queueFile = (f: Fixture) => join(f.host.paths.data, "queued-messages.json");
const stored = async (f: Fixture) => { await f.host.queue.flush(); return JSON.parse(await readFile(queueFile(f), "utf8")); };

test("SW-01 with the gate off a message to a working chat is refused as before and nothing new exists; with it on, a message that does not name itself is refused too, and the gate needs clear status", async () => {
  // Off: the same request a client of the gate would send.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const refused = await f.api(messages(chat), "POST", { text: "second", queue: crypto.randomUUID() });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("still working");
    expect("queued" in await view(f, chat)).toBe(false);
    expect("sendWhileWorking" in ((await f.json<any>("/api/settings")).features ?? {})).toBe(false);
    expect((await f.api(`/api/conversations/${chat}/queued/take`, "POST")).status).toBe(404);
    expect((await f.api(`/api/conversations/${chat}/queued/${crypto.randomUUID()}`, "DELETE")).status).toBe(404);
    model.release();
    await idle(f, chat);
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(1);
    await expect(stat(queueFile(f))).rejects.toThrow();
  }, { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "0" }, alone);
  // Without clear status (and so without the app shell's chat) the gate alone does nothing.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await wait(f, chat, "second")).response.status).toBe(409);
    expect("sendWhileWorking" in ((await f.json<any>("/api/settings")).features ?? {})).toBe(false);
    model.release();
  }, { OPENOX_CLEAR_STATUS: "0", OPENOX_SEND_WHILE_WORKING: "1" }, alone);
  // On: only a message that names itself waits; the rest is as before.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await f.json<any>("/api/settings")).features.sendWhileWorking).toBe(true);
    expect((await view(f, chat)).queued).toEqual([]);
    expect((await f.api(messages(chat), "POST", { text: "second" })).status).toBe(409);
    expect((await f.api(messages(chat), "POST", { text: "second", queue: "not a message id" })).status).toBe(400);
    expect((await f.api(messages(chat), "POST", { text: "second", queue: 7 })).status).toBe(400);
    expect((await view(f, chat)).queued).toEqual([]);
    model.release();
    await idle(f, chat);
    expect(model.requests).toHaveLength(1);
  }, on, alone);
}, 120_000);

test("SW-02 a message sent to a working chat is accepted and listed, kept in a file beside host.json, and not given to the model while the run works", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const before = Date.now();
    const { response, id } = await wait(f, chat, "  second  ", { attachments: ["notes/plan.txt"] });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true, queued: { id } });
    const shown = await view(f, chat);
    expect(shown.busy).toBe(true);
    expect(shown.queued).toEqual([{ id, text: "second", files: ["notes/plan.txt"], at: expect.any(Number) }]);
    expect(shown.queued[0].at).toBeGreaterThanOrEqual(before);
    // Several sweeps go by (every 100 ms here): the run is working, so nothing is sent.
    await Bun.sleep(600);
    expect(model.requests).toHaveLength(1);
    expect((await view(f, chat)).queued).toHaveLength(1);
    // Kept beside host.json, private to the owner of the Host.
    expect(await stored(f)).toMatchObject({ format: 1, profile: f.host.settings.profile.id, items: [{ id, chat, text: "second", files: ["notes/plan.txt"], relayed: false }] });
    expect((await stat(queueFile(f))).mode & 0o777).toBe(0o600);
    // The first request goes on unchanged.
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2);
    expect(done.queued).toEqual([]);
  }, on, alone);
}, 90_000);

test("SW-03 waiting messages go one at a time in the order sent, each as the person's own message with the chat's history, and the list empties", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    for (const text of ["second", "third"]) expect((await wait(f, chat, text)).response.status).toBe(202);
    expect((await wait(f, chat, "fourth", { attachments: ["notes/fourth.txt"] })).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => item.text)).toEqual(["second", "third", "fourth"]);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 4 && answers(value).length === 4);
    expect(model.requests.map(request => lastUser(request).split("\n")[0])).toEqual(["first", "second", "third", "fourth"]);
    // Each carries what came before, answers included: they are the same chat's turns, not new chats.
    expect(JSON.stringify(model.requests[3]!.messages)).toContain("Answer 3");
    expect(textOf(model.requests[3]!.messages.filter(message => message.role === "user").at(-1)!.content)).toContain("[Attachment: notes/fourth.txt]");
    expect(said(done)).toEqual(["first", "second", "third", "fourth"]);
    expect(answers(done)).toEqual(["Answer 1", "Answer 2", "Answer 3", "Answer 4"]);
    // Never beside each other.
    expect(model.peak).toBe(1);
    expect((await stored(f)).items).toEqual([]);
  }, on, alone);
}, 120_000);

test("SW-03b the next message goes as soon as the run ends, not when the sweep comes round (the sweep is a minute here)", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await wait(f, chat, "second")).response.status).toBe(202);
    const before = Date.now();
    model.release();
    expect(await f.until(async () => model.requests.length, count => count === 2)).toBe(2);
    expect(Date.now() - before).toBeLessThan(5_000);
    expect(lastUser(model.requests[1]!)).toBe("second");
  }, { ...on, OPENOX_QUEUE_SWEEP_MS: "60000" }, alone);
}, 60_000);

test("SW-15 the line starts one message at a time even when it is asked to go twice at once: in order, none refused, none lost", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    const item = (text: string) => ({ id: crypto.randomUUID(), chat, text, files: [], at: Date.now(), relayed: false });
    f.host.queue.add(item("one"));
    f.host.queue.add(item("two"));
    const drain = (f.host as unknown as { drain(chat: number): Promise<void> }).drain.bind(f.host);
    await Promise.all([drain(chat), drain(chat), drain(chat)]);
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2 && answers(value).length === 2);
    expect(model.requests.map(request => lastUser(request))).toEqual(["one", "two"]);
    expect(said(done)).toEqual(["one", "two"]);
    expect(f.host.logs.snapshot().filter(row => row.category === "queue" || (row.category === "conversation" && ["warning", "error"].includes(row.level)))).toEqual([]);
  }, { ...on, OPENOX_QUEUE_SWEEP_MS: "60000" }, alone);
}, 60_000);

test("SW-11b a relayed message that waits behind one from home still leaves the chat the relay's when it goes (the home one cleared the mark first)", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    f.host.relayChats.add(chat);
    expect((await wait(f, chat, "from home")).response.status).toBe(202);
    f.host.queueMessage(chat, { id: crypto.randomUUID(), text: "from the relay", files: [], relayed: true });
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 3 && answers(value).length === 3);
    expect(said(done)).toEqual(["first", "from home", "from the relay"]);
    // The relay's message went last, so the chat is the relay's again, and the computer stays out of reach of that turn.
    expect(f.host.relayChats.has(chat)).toBe(true);
  }, on, alone);
}, 90_000);

const mac = process.platform === "darwin" ? test : test.skip;
mac("SW-05b a stop at the Mac that leaves the run to finish normally still holds the line: nothing is sent after it, and the words stay held for the box", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const a = await wait(f, chat, "second");
    // The agent is using the Mac for this chat and the person stops it there: the run itself is not aborted.
    f.host.computer!.beginAgent(chat, { chat: "first", mainChat: false });
    f.host.computer!.stopAgent("mac");
    expect((await view(f, chat)).queued).toEqual([{ id: a.id, text: "second", files: [], at: expect.any(Number), held: true }]);
    model.release();
    const done = await idle(f, chat, value => answers(value).length === 1);
    expect(answers(done)).toEqual(["Answer 1"]);
    await Bun.sleep(500);
    expect(model.requests).toHaveLength(1);
    expect((await view(f, chat)).queued.map((item: any) => item.held)).toEqual([true]);
  }, on, alone);
}, 90_000);

test("SW-05c the Stop request holds what waits before the run is stopped, so a run that ends normally the same moment does not start the next message", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    // A message is waiting in a chat that is not working (its run has just ended); the sweep is a minute, so only the stop acts.
    f.host.queue.add({ id: crypto.randomUUID(), chat, text: "second", files: [], at: Date.now(), relayed: false });
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    expect((await view(f, chat)).queued.map((item: any) => item.held)).toEqual([true]);
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(0);
  }, { ...on, OPENOX_QUEUE_SWEEP_MS: "60000" }, alone);
}, 60_000);

test("SW-16 a message that cannot be started is not lost: it keeps its place and goes on the next try; after five tries it is held and given back", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const real = f.host.submit.bind(f.host);
    let rejected = 0;
    // The first start finds the permission scope of the request that has just ended still open.
    (f.host as any).submit = (...args: Parameters<typeof real>) => rejected++ < 1 ? Promise.reject(new Error("This task's original permission identity is unavailable.")) : real(...args);
    expect((await wait(f, chat, "second")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2 && answers(value).length === 2);
    expect(said(done)).toEqual(["first", "second"]);
    expect(rejected).toBe(2);
    expect(model.requests.map(request => lastUser(request))).toEqual(["first", "second"]);
  }, on, alone);
  // A start that never works does not go on for ever: after five tries the message is held, so the person gets it back, and the Host says so.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    let tries = 0;
    (f.host as any).submit = () => { tries += 1; return Promise.reject(new Error("This task's original permission identity is unavailable.")); };
    const sent = await wait(f, chat, "second");
    model.release();
    const held = await idle(f, chat, value => value.queued.length === 1 && value.queued[0].held === true);
    expect(held.queued[0]).toMatchObject({ id: sent.id, text: "second", held: true });
    expect(tries).toBe(5);
    await Bun.sleep(400);
    expect(tries).toBe(5);
    expect(model.requests).toHaveLength(1);
    expect(f.host.logs.snapshot().some(row => row.category === "queue" && row.level === "warning" && /given back/.test(row.message))).toBe(true);
  }, on, alone);
}, 120_000);

test("SW-17 a message with a name that meets a chat that has just become busy is not swallowed: the retry is sent, and a start that is refused for busy goes into the line", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    const real = f.host.profile.ready.bind(f.host.profile);
    let first = true;
    f.host.profile.ready = (async (id: number) => { if (first) { first = false; throw new Error("This conversation is still working; stop it or wait for it to finish"); } return real(id); }) as typeof f.host.profile.ready;
    const id = crypto.randomUUID();
    expect((await f.api(messages(chat), "POST", { text: "hello", queue: id })).ok).toBe(false);
    // The client asks again with the same name: it goes, once.
    const again = await f.api(messages(chat), "POST", { text: "hello", queue: id });
    expect(again.status).toBe(202);
    const done = await idle(f, chat, value => model.requests.length === 1 && answers(value).length === 1);
    expect(said(done)).toEqual(["hello"]);
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(1);
  }, on, alone);
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    const real = f.host.submit.bind(f.host);
    let refused = false;
    // Another start got in between the check and the send: the message goes into the line instead of being dropped after its 202.
    (f.host as any).submit = (...args: Parameters<typeof real>) => { if (!refused) { refused = true; return Promise.reject(new Error("This conversation is already working; stop it or wait for it to finish")); } return real(...args); };
    const id = crypto.randomUUID();
    expect((await f.api(messages(chat), "POST", { text: "hello", queue: id })).status).toBe(202);
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 1 && answers(value).length === 1);
    expect(said(done)).toEqual(["hello"]);
    expect(model.requests).toHaveLength(1);
  }, on, alone);
}, 120_000);

test("SW-18 a chat that is removed behind the line's back (by the agent, or a schedule) takes its held messages with it", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    f.host.queue.add({ id: crypto.randomUUID(), chat, text: "kept for nobody", files: [], at: Date.now(), relayed: false, held: true });
    await f.host.profile.remove(chat);
    await f.until(async () => f.host.queue.chats(), chats => chats.length === 0);
    expect(f.host.queue.chats()).toEqual([]);
    expect((await stored(f)).items).toEqual([]);
  }, on, alone);
}, 60_000);

test("SW-04b Cancel can be asked twice: a lost answer does not lose the words, for a few minutes; a message that went still answers 404", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const cancelled = await wait(f, chat, "third", { attachments: ["notes/third.txt"] }), kept = await wait(f, chat, "second");
    const path = `/api/conversations/${chat}/queued/${cancelled.id}`;
    expect(await f.json(path, "DELETE")).toEqual({ text: "third", files: ["notes/third.txt"] });
    // The answer was lost and the person asks again: the same words, and nothing else changes.
    expect(await f.json(path, "DELETE")).toEqual({ text: "third", files: ["notes/third.txt"] });
    expect((await view(f, chat)).queued.map((item: any) => item.id)).toEqual([kept.id]);
    // Another chat cannot read them.
    expect((await f.api(`/api/conversations/${await newChat(f)}/queued/${cancelled.id}`, "DELETE")).status).toBe(404);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2);
    // One that went is not given back.
    expect((await f.api(`/api/conversations/${chat}/queued/${kept.id}`, "DELETE")).status).toBe(404);
  }, on, alone);
}, 90_000);

test("SW-04 Cancel takes a message back with its words and files and it is never sent; one already sent, another chat's or an unknown one answers 404", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model), other = await newChat(f);
    const kept = await wait(f, chat, "second"), cancelled = await wait(f, chat, "third", { attachments: ["notes/third.txt"] });
    // Another chat cannot take it.
    expect((await f.api(`/api/conversations/${other}/queued/${cancelled.id}`, "DELETE")).status).toBe(404);
    expect((await view(f, chat)).queued).toHaveLength(2);
    expect(await f.json(`/api/conversations/${chat}/queued/${cancelled.id}`, "DELETE")).toEqual({ text: "third", files: ["notes/third.txt"] });
    expect((await view(f, chat)).queued.map((item: any) => item.id)).toEqual([kept.id]);
    // Asking again for what was taken back gives the same words (a lost answer, SW-04b); an id that never was finds nothing.
    expect(await f.json(`/api/conversations/${chat}/queued/${cancelled.id}`, "DELETE")).toEqual({ text: "third", files: ["notes/third.txt"] });
    expect((await f.api(`/api/conversations/${chat}/queued/${crypto.randomUUID()}`, "DELETE")).status).toBe(404);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2);
    expect(model.requests.map(request => lastUser(request))).toEqual(["first", "second"]);
    expect(said(done)).toEqual(["first", "second"]);
    // One that went is not waiting any more.
    expect((await f.api(`/api/conversations/${chat}/queued/${kept.id}`, "DELETE")).status).toBe(404);
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(2);
  }, on, alone);
}, 90_000);

test("SW-05 a stop holds the line: nothing is sent afterwards, the held messages show, a device takes them back once, and a new message after that is sent as usual", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const a = await wait(f, chat, "second"), b = await wait(f, chat, "third", { attachments: ["notes/third.txt"] });
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    const stopped = await idle(f, chat, value => value.queued.length === 2 && value.queued.every((item: any) => item.held === true));
    expect(stopped.queued.map((item: any) => [item.id, item.text, item.held])).toEqual([[a.id, "second", true], [b.id, "third", true]]);
    // Several sweeps: a stop is not followed by work nobody asked for.
    await Bun.sleep(600);
    expect(model.requests).toHaveLength(1);
    expect((await view(f, chat)).busy).toBe(false);
    expect((await stored(f)).items.map((item: any) => item.held)).toEqual([true, true]);
    // A device takes them back, in order, once.
    expect(await f.json(`/api/conversations/${chat}/queued/take`, "POST")).toEqual({ items: [{ text: "second", files: [] }, { text: "third", files: ["notes/third.txt"] }] });
    expect((await view(f, chat)).queued).toEqual([]);
    expect(await f.json(`/api/conversations/${chat}/queued/take`, "POST")).toEqual({ items: [] });
    // Taking from another chat takes nothing of this one's; an ordinary message afterwards goes straight away.
    expect(await f.json(`/api/conversations/${await newChat(f)}/queued/take`, "POST")).toEqual({ items: [] });
    await f.json(messages(chat), "POST", { text: "after the stop" });
    const done = await idle(f, chat, value => model.requests.length === 2);
    expect(lastUser(model.requests[1]!)).toBe("after the stop");
    expect(done.queued).toEqual([]);
  }, on, alone);
}, 120_000);

test("SW-06 a message that finds the chat free is simply sent, and the same request again is the same message: not queued or sent twice, before or after it went", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    const first = await wait(f, chat, "hello");
    expect(first.response.status).toBe(202);
    expect(await first.response.json()).toEqual({ accepted: true });
    await idle(f, chat, value => model.requests.length === 1 && answers(value).length === 1);
    // The answer was lost and the client asks again: nothing more happens.
    const again = await f.api(messages(chat), "POST", { text: "hello", queue: first.id });
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ accepted: true });
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(1);
    // The same while it waits: one copy.
    const busy = await working(f, model, "busy");
    const second = await wait(f, busy, "waiting");
    const repeated = await f.api(messages(busy), "POST", { text: "waiting", queue: second.id });
    expect(repeated.status).toBe(202);
    expect(await repeated.json()).toEqual({ accepted: true, queued: { id: second.id } });
    expect((await view(f, busy)).queued).toHaveLength(1);
    // And after it went.
    model.release();
    await idle(f, busy, value => value.queued.length === 0 && model.requests.length === 3);
    const late = await f.api(messages(busy), "POST", { text: "waiting", queue: second.id });
    expect(await late.json()).toEqual({ accepted: true });
    await Bun.sleep(300);
    expect(model.requests).toHaveLength(3);
  }, on, alone);
}, 120_000);

test("SW-07 limits: the sixth waiting message is refused plainly, a skill, an empty or an oversize message is not queued, and the first five are kept", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    for (let n = 2; n <= waitingLimit + 1; n++) expect((await wait(f, chat, `message ${n}`)).response.status).toBe(202);
    const sixth = await wait(f, chat, "message 7");
    expect(sixth.response.status).toBe(409);
    expect(await sixth.response.text()).toContain("Too many messages are waiting");
    expect((await view(f, chat)).queued.map((item: any) => item.text)).toEqual(["message 2", "message 3", "message 4", "message 5", "message 6"]);
    // Not queued at all.
    const room = await newChat(f);
    await f.json(messages(room), "POST", { text: "start" });
    await f.until(() => view(f, room), value => value.busy);
    expect((await f.api(messages(room), "POST", { text: "", queue: crypto.randomUUID() })).status).toBe(400);
    expect((await f.api(messages(room), "POST", { text: "x".repeat(100_001), queue: crypto.randomUUID() })).status).toBe(413);
    expect((await f.api(messages(room), "POST", { skill: "import-memory", text: "go", queue: crypto.randomUUID() })).status).toBe(409);
    expect((await view(f, room)).queued).toEqual([]);
    model.release();
  }, on, alone);
}, 120_000);

test("SW-08 a restart keeps the waiting messages: after the Host closed on a working chat they are held (it was a stop), after a crash they go once the chat is free; a file that cannot be read is not read as empty, and another Profile's is ignored", async () => {
  // The Host closes while the chat works: that is a stop the Host makes, so the line is held, not lost.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const a = await wait(f, chat, "second"), b = await wait(f, chat, "third");
    await f.restart();
    const after = await idle(f, chat, value => value.queued.length === 2);
    expect(after.queued.map((item: any) => [item.id, item.text, item.held])).toEqual([[a.id, "second", true], [b.id, "third", true]]);
    await Bun.sleep(500);
    expect(model.requests).toHaveLength(1);
    expect((await f.json<any>(`/api/conversations/${chat}/queued/take`, "POST")).items.map((item: any) => item.text)).toEqual(["second", "third"]);
    model.release();
  }, on, alone);
  // The Host died with messages waiting (nothing stopped them): they are in the file, and go in order when the Host is back.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "first" });
    await idle(f, chat, value => model.requests.length === 1 && answers(value).length === 1);
    const item = (id: string, text: string) => ({ id, chat, text, files: [], at: Date.now(), relayed: false });
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    await writeFile(queueFile(f), JSON.stringify({ format: 1, profile: f.host.settings.profile.id, items: [item(a, "second"), item(b, "third")] }));
    await f.restart();
    const done = await idle(f, chat, value => value.queued.length === 0 && answers(value).length === 3);
    expect(model.requests.map(request => lastUser(request))).toEqual(["first", "second", "third"]);
    expect(said(done)).toEqual(["first", "second", "third"]);
    expect((await stored(f)).items).toEqual([]);
  }, on, alone);
  // A file that cannot be read is left alone, nothing is queued, and the chat answers busy as it did before the gate.
  await fixture(async f => {
    const model = await useModel(f);
    await writeFile(queueFile(f), "{ not json");
    await f.restart();
    expect(f.host.queue.damaged).toBe(true);
    const chat = await working(f, model);
    expect((await wait(f, chat, "second")).response.status).toBe(409);
    expect((await view(f, chat)).queued).toEqual([]);
    model.release();
    await idle(f, chat);
    expect(await readFile(queueFile(f), "utf8")).toBe("{ not json");
  }, on, alone);
  // Another Profile's messages mean nothing here; a damaged item is dropped, the rest kept.
  const directory = await mkdtemp(join(tmpdir(), "ox-queue-file-"));
  try {
    const file = join(directory, "queued-messages.json");
    const item = (id: string, more: object = {}) => ({ id, chat: 3, text: "hello", files: [], at: 1, relayed: false, ...more });
    const [one, two, three] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await writeFile(file, JSON.stringify({ format: 1, profile: "other", items: [item(one)] }));
    expect((await MessageQueue.open(file, "mine", () => {})).chats()).toEqual([]);
    await writeFile(file, JSON.stringify({ format: 1, profile: "mine", items: [item(one), item(two, { text: 5 }), item(three, { chat: -1 }), item("not an id"), item(one, { text: "again" }), item(crypto.randomUUID(), { files: new Array(11).fill("x") })] }));
    const read = await MessageQueue.open(file, "mine", () => {});
    expect(read.list(3).map(entry => [entry.id, entry.text])).toEqual([[one, "hello"]]);
    expect(read.damaged).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 180_000);

test("SW-09 deleting a chat drops its waiting messages and Data controls › Reset drops all of them", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model), keep = await newChat(f);
    await wait(f, chat, "second");
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    await idle(f, chat, value => value.queued.length === 1);
    f.host.queue.add({ id: crypto.randomUUID(), chat: keep, text: "for the other chat", files: [], at: Date.now(), relayed: false, held: true });
    expect(f.host.queue.chats().sort()).toEqual([chat, keep].sort());
    expect((await f.api(`/api/conversations/${chat}`, "DELETE")).status).toBe(200);
    expect(f.host.queue.chats()).toEqual([keep]);
    expect((await stored(f)).items.map((item: any) => item.chat)).toEqual([keep]);
    const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
      { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect(confirmed.status).toBe(200);
    expect(f.host.queue.chats()).toEqual([]);
    expect((await stored(f)).items).toEqual([]);
  }, on, alone);
}, 120_000);

test("SW-10 a message to the Main chat while the Daily note is being written goes after the note", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.hold();
    const turned = await f.json<any>("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", city: "Portland", language: "en" });
    const main = turned.conversationId as number;
    await f.json("/api/routines/morning-note/run", "POST", {});
    const seen = await f.until(async () => ({ view: await view(f, main), requests: model.requests.length }), value => value.view.busy && value.requests === 1);
    expect(seen.view.busy).toBe(true);
    const sent = await wait(f, main, "Also, remind me to call Sam");
    expect(sent.response.status).toBe(202);
    expect((await view(f, main)).queued.map((item: any) => item.text)).toEqual(["Also, remind me to call Sam"]);
    model.release();
    const done = await idle(f, main, value => value.queued.length === 0 && model.requests.length === 2 && answers(value).length === 2);
    expect(lastUser(model.requests[1]!)).toBe("Also, remind me to call Sam");
    expect(said(done).at(-1)).toBe("Also, remind me to call Sam");
    // The note is still the note: its own message came first.
    expect(JSON.stringify(model.requests[0]!.messages)).toContain("good-morning note");
  }, { ...on, OPENOX_PROACTIVE_MESSAGES: "1" }, alone);
}, 120_000);

test("SW-11 a message from home makes the chat the person's own again when it goes, and one that came through the relay leaves it the relay's", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    // From home: the mark is cleared as the message goes.
    const home = await working(f, model);
    f.host.relayChats.add(home);
    expect((await wait(f, home, "from home")).response.status).toBe(202);
    expect(f.host.relayChats.has(home)).toBe(true);
    model.release();
    await idle(f, home, value => model.requests.length === 2 && value.queued.length === 0);
    expect(f.host.relayChats.has(home)).toBe(false);
    // Through the relay: the mark stays.
    const away = await working(f, model, "away first");
    f.host.relayChats.add(away);
    f.host.queueMessage(away, { id: crypto.randomUUID(), text: "from the relay", files: [], relayed: true });
    expect((await view(f, away)).queued).toHaveLength(1);
    model.release();
    await idle(f, away, value => value.queued.length === 0 && model.requests.length === 4);
    expect(lastUser(model.requests[3]!)).toBe("from the relay");
    expect(f.host.relayChats.has(away)).toBe(true);
  }, on, alone);
}, 120_000);

test("SW-12 a request that failed does not stop the line: the next message is still sent", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    // The first request is refused by the provider; every other is answered.
    model.plan = request => lastUser(request) === "first" ? new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } }) : undefined;
    const chat = await working(f, model);
    expect((await wait(f, chat, "second")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.requests.length === 2 && answers(value).length >= 1);
    expect(lastUser(model.requests[1]!)).toBe("second");
    expect(said(done)).toEqual(["first", "second"]);
    expect(answers(done).at(-1)).toBe("Answer 2");
  }, on, alone);
}, 120_000);

test("SW-13 a message that waited is the person's own request when it goes: an action it asks for still asks them", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const other = await newChat(f);
    await f.json(messages(other), "POST", { text: "an old chat" });
    await idle(f, other, value => model.requests.length === 1);
    const target = conversationUUID(f.host.settings.profile.id, other);
    model.plan = request => lastUser(request) === "delete that old chat" && !request.messages.some(message => message.role === "tool")
      ? callTool("execute", { purpose: "Delete the old chat", source: `return await ox.conversation.delete({ purpose: "Delete the old chat", id: ${JSON.stringify(target)} });` }) : undefined;
    const chat = await working(f, model);
    expect((await wait(f, chat, "delete that old chat")).response.status).toBe(202);
    model.release();
    // The message goes, and the deletion asks, as it would for a message typed then.
    const asked = await f.until(() => view(f, chat), value => !!value.pendingPrompt);
    expect(asked.pendingPrompt.options).toContain("Deny");
    expect(((await f.json<any>("/api/conversations")).items as any[]).some(item => item.id === other)).toBe(true);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: asked.pendingPrompt.id, answer: "Deny" });
    await idle(f, chat, value => model.requests.length >= 3);
    expect(((await f.json<any>("/api/conversations")).items as any[]).some(item => item.id === other)).toBe(true);
  }, on, alone);
}, 120_000);

test("SW-14 two chats keep their own lines: each message goes to its own chat, and a stop in one does not hold the other", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const a = await working(f, model, "first in A");
    // The second chat's first request is held with the first: both are working.
    const b = await newChat(f);
    await f.json(messages(b), "POST", { text: "first in B" });
    await f.until(async () => (await view(f, b)).busy && model.requests.length === 2, value => value);
    await wait(f, a, "second in A");
    await wait(f, b, "second in B");
    await wait(f, b, "third in B");
    expect((await view(f, a)).queued.map((item: any) => item.text)).toEqual(["second in A"]);
    expect((await view(f, b)).queued.map((item: any) => item.text)).toEqual(["third in B", "second in B"].reverse());
    await f.json(`/api/conversations/${a}/stop`, "POST");
    await idle(f, a, value => value.queued.length === 1 && value.queued[0].held === true);
    expect((await view(f, b)).queued.every((item: any) => item.held !== true)).toBe(true);
    model.release();
    const done = await idle(f, b, value => value.queued.length === 0 && said(value).length === 3);
    expect(said(done)).toEqual(["first in B", "second in B", "third in B"]);
    expect(said(await view(f, a))).toEqual(["first in A"]);
    expect((await view(f, a)).queued).toHaveLength(1);
  }, on, alone);
}, 120_000);

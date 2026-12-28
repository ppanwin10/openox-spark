import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { noisePNG } from "./fixtures/noise-png";
import { completions, native } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";
import { callTool, deepseekChat, newChat, textOf, view, type Wire } from "./fixtures/held-model";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { waitingLimit } from "../../../../../apps/linux/src/message-queue";

// Decision 0120: a message sent while a chat works can go to the run, to be read at its next step (SR-01–SR-15, Host). Isolated Hosts in one process with a fake provider as the scripted model,
// run with evidence routing on, as the owner's Host runs: the model's first request of each message classifies it, and a reply the test holds keeps the chat working.
const note = "The person sent this while you were working on the request above. Take it into account and carry on.";
const alone = { browser: false, name: "steering" };
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_EVIDENCE_ONLY: "1", OPENOX_QUEUE_SWEEP_MS: "100" };

type Sent = { messages: Wire[]; tools?: { function: { name: string } }[] };
const toolNames = (request: Sent) => (request.tools ?? []).map(tool => tool.function.name);
const classifying = (request: Sent) => toolNames(request).length === 1 && toolNames(request)[0] === "ox_evidence_route";
/** What a user message says, as the person wrote it: the time the harness puts before it is dropped. */
const words = (message: Wire | undefined) => textOf(message?.content).replace(/^\[[^\]\n]+\]\n\n/, "");
const users = (request: Sent) => request.messages.filter(message => message.role === "user");
/** The classification is a tool round of its own: its result is a tool message that holds the time of the request it routes. */
const isRoute = (message: Wire) => message.role === "tool" && textOf(message.content).startsWith("{\"version\":1,\"userAt\"");
/** Where the request the run is working on begins: its user message, which is the newest one that is not a steer. */
const requestStart = (request: Sent) => request.messages.findLastIndex(message => message.role === "user" && !textOf(message.content).includes(note));
/** Whether the run has already taken a step with a tool of its own (the classification is not one). */
const stepped = (request: Sent) => request.messages.slice(requestStart(request) + 1).some(message => message.role === "tool" && !isRoute(message));
/** What the model is shown after the newest tool result of the run's own steps. */
const afterTool = (request: Sent) => request.messages.slice(request.messages.findLastIndex(message => message.role === "tool" && !isRoute(message)) + 1);
const run = (source: string) => callTool("execute", { purpose: "Look at it", source });

type Model = {
  requests: Sent[]; routes: Sent[]; work: Sent[];
  /** The run's own replies wait until `release`; a classifying step is never held. */
  hold(): void; release(): void;
  /** The classifying step itself waits until `releaseRoute`, so that the chat is working before the run has taken a step. */
  holdRoute(): void; releaseRoute(): void;
  /** The route the classifying step picks, from the newest user message it is shown. */
  route: (request: Sent) => "direct" | "public" | "clarify";
  /** What the run's own requests answer; undefined is a short answer in words. */
  plan: (request: Sent) => Response | undefined;
};
/** The usual run: it takes one step with a tool of its own, and answers in words once it has, whether or not a steer came after it. */
const oneStep = (request: Sent) => stepped(request) ? undefined : run("return \"ok\";");
const useRouted = async (f: Fixture, plan: Model["plan"] = oneStep): Promise<Model> => {
  let gate: Promise<void> | undefined, open = () => {}, routeGate: Promise<void> | undefined, openRoute = () => {};
  const model: Model = { requests: [], routes: [], work: [], route: () => "direct", plan,
    hold() { gate = new Promise<void>(resolve => { open = resolve; }); },
    release() { open(); gate = undefined; },
    holdRoute() { routeGate = new Promise<void>(resolve => { openRoute = resolve; }); },
    releaseRoute() { openRoute(); routeGate = undefined; } };
  f.on(deepseekChat, async hit => {
    const request = JSON.parse(hit.body) as Sent;
    model.requests.push(request);
    const held = (waiting: Promise<void> | undefined) => waiting && Promise.race([waiting, new Promise<void>(resolve => hit.signal.addEventListener("abort", () => resolve(), { once: true }))]);
    if (classifying(request)) { model.routes.push(request); await held(routeGate); return callTool("ox_evidence_route", { kind: model.route(request), language: "en" }); }
    model.work.push(request);
    await held(gate);
    return model.plan(request) ?? completions(`Answer ${model.work.length}`);
  });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const id = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: id });
  return model;
};

const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const steer = (f: Fixture, chat: number, text: string, more: object = {}, id = crypto.randomUUID()) => f.api(messages(chat), "POST", { text, queue: id, steer: true, ...more }).then(response => ({ response, id }));
const wait = (f: Fixture, chat: number, text: string, id = crypto.randomUUID()) => f.api(messages(chat), "POST", { text, queue: id }).then(response => ({ response, id }));
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
const said = (shown: any) => (shown.blocks as any[]).filter(block => block.kind.type === "userText").map(block => block.kind.text as string);
const answers = (shown: any) => (shown.blocks as any[]).filter(block => block.kind.type === "agentContent").map(block => (block.kind.items as any[]).map(item => item.text ?? "").join(" "));
const kinds = (shown: any) => (shown.blocks as any[]).map(block => block.kind.type as string);
/** A chat whose newest request is being held: its run is working, and nothing has been read of it yet. */
const working = async (f: Fixture, model: Model, text = "first") => {
  const before = model.work.length;
  model.hold();
  const chat = await newChat(f);
  await f.json(messages(chat), "POST", { text });
  const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === before + 1);
  expect(seen).toMatchObject({ work: before + 1, view: { busy: true } });
  return chat;
};
/** As the relay's listener hands a request to the Host: the channel it came by is recorded. */
const throughRelay = async (f: Fixture) => {
  const { token } = await f.host.devices.add("Relay phone", "cli");
  return (chat: number, body: object) => {
    const request = new Request(`${f.origin}${messages(chat)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: JSON.stringify(body) });
    requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    return handleAPI(f.host, request, new URL(request.url));
  };
};
/** A request from away whose body arrives later: the Host has the headers, has begun to handle the request, and waits for the rest. */
const throughRelayHeld = async (f: Fixture) => {
  const { token } = await f.host.devices.add("Relay phone", "cli");
  return (chat: number, body: object) => {
    let finish!: () => void;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { finish = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify(body))); controller.close(); }; } });
    const request = new Request(`${f.origin}${messages(chat)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: stream, duplex: "half" } as RequestInit);
    requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    return { response: handleAPI(f.host, request, new URL(request.url)), finish };
  };
};
/** The chat's view as a device away from home reads it. */
const viewThroughRelay = async (f: Fixture) => {
  const { token } = await f.host.devices.add("Relay viewer", "cli");
  return async (chat: number) => {
    const request = new Request(`${f.origin}/api/conversations/${chat}`, { headers: { authorization: `Bearer ${token}`, origin: f.origin } });
    requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    return (await handleAPI(f.host, request, new URL(request.url))).json() as Promise<any>;
  };
};

const speechGates = { ...on, OPENOX_VOICE_INPUT: "1", OPENOX_VOICE_STEER: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1",
  OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };
type Turn = { id: string; state: string; target: "task" | "chat"; chat: number };
const talk = (f: Fixture, chat: number) => f.json<Turn>("/api/talk", "POST", { version: 1, chat });
const sendPhrase = (f: Fixture, turn: Turn, text: string) => f.api(`/api/talk/${turn.id}`, "POST", { version: 1, text });
const speechState = (f: Fixture, turn: Turn) => f.json<Turn>(`/api/talk/${turn.id}`);
const chooseSpeech = (f: Fixture) => f.json("/api/voice-input", "PUT", { engine: "browser" });

const taskGates = { ...speechGates, OPENOX_RUN_SIGNALS: "1" };
const nativeSpeech = { ...taskGates, OPENOX_NATIVE_APPS: "1", OPENOX_LOCAL_SPEECH: "1" };
const liveSpeech = { ...nativeSpeech, OPENOX_LIVE_TALK: "1" };
const finalPhrase = (f: Fixture, turn: Turn, text: string, fields: object = {}) =>
  f.api(`/api/talk/${turn.id}`, "POST", { version: 2, text, final: true, quality: "clear", ...fields });
const liveTarget = async (f: Fixture, chat: number) => {
  const shown = await view(f, chat);
  return { version: 5, chat, expectedModel: shown.summary.model, ...shown.busy ? { task: shown.queueTarget } : { activity: shown.summary.lastActivity } };
};
const listen = async (f: Fixture, chat: number) => f.json<Turn & { live?: true }>("/api/talk", "POST", await liveTarget(f, chat));

test("VT-16a live phrases bind before speech; one final reaches the original idle chat and one correction reaches that exact task", async () => {
  await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    const target = await liveTarget(f, chat);
    expect((await f.json("/api/settings")).features.liveTalk).toBeTrue();
    const first = await listen(f, chat);
    expect(first).toMatchObject({ live: true, engine: "auto", state: "ready", target: "chat" });
    const peer = async (path: string, body: object) => native(f.origin + path, { method: "POST", headers: { origin: f.origin, cookie: f.phone,
      "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await peer("/api/talk", target)).status).toBe(409);
    expect((await peer(`/api/talk/${first.id}`, { version: 2, text: "Wrong caller", final: true, quality: "clear" })).status).toBe(404);
    expect((await sendPhrase(f, first, "Reviewed shape")).status).toBe(400);
    model.hold();
    try {
      expect((await finalPhrase(f, first, "Draft a packing list.")).status).toBe(202);
      expect((await finalPhrase(f, first, "Draft a packing list.")).status).toBe(200);
      expect((await finalPhrase(f, first, "Different words")).status).toBe(409);
      const running = await f.until(() => view(f, chat), v => !!v.queueTarget && model.work.length === 1);
      expect(running.queueTarget).toBeString();
      expect((await f.api("/api/talk", "POST", target)).status).toBe(409);
      const correction = await listen(f, chat);
      expect(correction).toMatchObject({ live: true, checkedFor: running.queueTarget, target: "task" });
      expect(await (await finalPhrase(f, correction, "For two days only.")).json()).toMatchObject({ state: "waiting" });
      expect((await finalPhrase(f, correction, "For two days only.")).status).toBe(200);
      await f.host.queue.flush();
      expect(await readFile(join(f.host.paths.data, "queued-messages.json"), "utf8")).not.toContain("For two days only.");
      const next = await listen(f, chat);
      expect(await f.json(`/api/talk/${next.id}`, "DELETE")).toMatchObject({ state: "cancelled" });
      expect(f.host.profile.busy(chat)).toBeTrue();
      expect((await speechState(f, correction)).state).toBe("waiting");
      model.release();
      const done = await idle(f, chat);
      expect(done.busy).toBeFalse();
      expect(said(done)).toEqual(["Draft a packing list.", "For two days only."]);
      expect((await speechState(f, correction)).state).toBe("read");
      expect(afterTool(model.work.at(-1)!).map(words)).toEqual(["For two days only." + note]);
    } finally { model.release(); }
  }, liveSpeech, alone);
}, 60_000);

test("VT-17a/20a only a fresh clear final on a qualified route can submit; old clients and approval-like replies stay separate", async () => {
  await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    expect((await f.json("/api/settings")).features.liveTalk).toBeUndefined();
    expect((await f.api("/api/talk", "POST", await liveTarget(f, chat))).status).toBe(400);
    const review = await f.json<Turn>("/api/talk", "POST", { ...await liveTarget(f, chat), version: 3 });
    expect((await finalPhrase(f, review, "Should not send")).status).toBe(400);
    expect((await sendPhrase(f, review, "Reviewed first")).status).toBe(202);
    expect(said(await idle(f, chat))).toEqual(["Reviewed first"]);
    expect(model.routes.length).toBe(1);
  }, nativeSpeech, alone);
  await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    const turn = await listen(f, chat);
    for (const fields of [{ final: false }, { quality: "echo" }, { quality: "overlap" }, { quality: "unknown" }, { files: [] }, { answer: "Approve" }])
      expect((await finalPhrase(f, turn, "Hold this", fields)).status).toBe(400);
    for (const text of ["Yes.", "允许一次", "Approve this action", "手动输入验证码", "/clear", "Turn on automatic help.", "请关闭主动建议"])
      expect((await finalPhrase(f, turn, text)).status).toBe(400);
    expect((await speechState(f, turn)).state).toBe("ready");
    await chooseSpeech(f);
    expect((await finalPhrase(f, turn, "Wrong engine")).status).toBe(409);
    expect((await f.api("/api/talk", "POST", await liveTarget(f, chat))).status).toBe(409);
    expect(model.routes).toHaveLength(0);
    expect(said(await view(f, chat))).toEqual([]);
  }, liveSpeech, alone);
}, 60_000);

test("VT-18a/19a a late final never starts a new job; Stop stays bound to the displayed request", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined), chat = await working(f, model, "Original task");
    const stop = (t: Turn) => f.api(`/api/talk/${t.id}/stop`, "POST", { version: 1 });
    try {
      const late = await listen(f, chat);
      model.release();
      expect((await idle(f, chat)).busy).toBeFalse();
      model.hold();
      await f.json(messages(chat), "POST", { text: "New task", requestId: crypto.randomUUID() });
      const changed = await f.until(() => view(f, chat), v => !!v.queueTarget);
      expect(changed.queueTarget).toBeString();
      expect((await finalPhrase(f, late, "Too late")).status).toBe(409);
      expect((await stop(late)).status).toBe(409);
      expect(f.host.profile.busy(chat)).toBeTrue();
      const current = await listen(f, chat);
      expect(await (await stop(current)).json()).toEqual({ stopped: true });
      expect((await idle(f, chat)).busy).toBeFalse();
      expect((await finalPhrase(f, current, "Stop is not a phrase")).status).toBe(409);
      expect(said(await view(f, chat))).toEqual(["Original task", "New task"]);
      expect(f.host.queue.list(chat)).toEqual([]);
    } finally { model.release(); }
  }, liveSpeech, alone);
}, 60_000);

test("VT-17a an automatic phrase does not authorize unlocking or a later scheduled action", async () => {
  await fixture(async f => {
    const model = await useRouted(f, request => stepped(request) ? undefined : run(`const results = [];
      for (const step of [() => ox.computer.unlock({ purpose: "Unlock" }),
        () => ox.schedule.create({ purpose: "Watch", name: "Follow up", prompt: "Report", conversation: "current",
          condition: "Ready", frequency: "interval", intervalSeconds: 60 })]) {
        try { await step(); results.push("ran"); } catch (error) { results.push(error.message); }
      }
      return results;`));
    const chat = await newChat(f), first = await listen(f, chat);
    expect((await finalPhrase(f, first, "Check my progress.")).status).toBe(202);
    const done = await idle(f, chat);
    expect(done.busy).toBeFalse();
    expect(done.pendingPrompt).toBeUndefined();
    const results = JSON.stringify(model.work.at(-1)?.messages.filter(m => m.role === "tool"));
    expect(results).toContain("Hands-free speech cannot unlock");
    expect(results).toContain("Hands-free speech cannot schedule");
    expect((await f.json("/api/schedules")).schedules).toEqual([]);
  }, { ...liveSpeech, OPENOX_COMPUTER_USE: "1", OPENOX_MAC_UNLOCK: "1", OPENOX_FOLLOW_THROUGH: "1", OPENOX_FOLLOW_THROUGH_UNTIL_DONE: "1",
    OPENOX_PROACTIVE_AGENT: "1" }, alone);
}, 60_000);

test.if(process.platform === "darwin")("VT-16c–18c/20c Swift uses only a qualified live turn, recovers once and distinguishes withdrawal from Stop", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-conversation-"));
  try {
    const executable = await workspaceCaller(work, "workspace-live-talk");
    for (const enabled of [false, true]) await fixture(async f => {
      const model = await useRouted(f), chat = await newChat(f);
      const route = f.host.talk.route.bind(f.host.talk);
      const starts: number[] = [], texts: string[] = [];
      let interrupted: string | undefined, checks = 0;
      f.host.talk.route = async (request, parts, ...args) => {
        if (request.method === "POST" && parts.length <= 1) {
          const body = await request.clone().json();
          if (!parts.length) starts.push(body.version);
          else {
            expect(body).toEqual({ version: 2, final: true, quality: "clear", text: expect.any(String) });
            texts.push(body.text);
          }
        }
        const response = await route(request, parts, ...args);
        if (request.method === "POST" && parts.length === 1 && texts.length === 1) {
          expect(response.status).toBe(202);
          interrupted = parts[0];
          return Response.json({ error: "Lost receipt" }, { status: 503 });
        }
        if (request.method === "GET" && interrupted && parts[0] === interrupted && ++checks === 1)
          return Response.json({ ...await response.json(), live: false });
        return response;
      };
      const run = async (action: string, id: number) => {
        const input = { action, origin: f.origin, cookie: f.phone, connection: f.host.profile.id, chat: id };
        const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "ignore", stderr: "inherit", timeout: 25_000 });
        expect(await child.exited).toBe(0);
      };
      if (!enabled) {
        await run("older", chat);
        expect(starts).toEqual([3]);
        expect(model.requests).toHaveLength(0);
        return;
      }
      await run("idle", chat);
      expect(checks).toBe(2);
      const done = await idle(f, chat);
      expect(done.busy).toBeFalse();
      expect(said(done)).toEqual(["Show me the route."]);
      expect(answers(done)).toHaveLength(1);
      const id = await working(f, model, "Plan a short trip");
      try {
        await run("withdraw", id);
        expect(f.host.profile.busy(id)).toBeTrue();
        expect(f.host.queue.list(id)).toEqual([]);
        await run("stop", id);
        expect((await idle(f, id)).busy).toBeFalse();
        expect(said(await view(f, id))).toEqual(["Plan a short trip"]);
        expect(starts).toEqual([3, 5, 5, 5]);
        expect(texts).toEqual(["Show me the route.", "Use the morning train."]);
        await f.host.queue.flush();
        expect(await readFile(join(f.host.paths.data, "queued-messages.json"), "utf8")).not.toContain("Use the morning train.");
      } finally { model.release(); }
    }, enabled ? liveSpeech : nativeSpeech, alone);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 145_000);

test.if(process.platform === "darwin")("VT-16d–20d native conversation uses one complete phrase, cuts playback and never resumes after interruption", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-foreground-"));
  try {
    const executable = await workspaceCaller(work, "workspace-live-talk");
    await fixture(async f => {
      const model = await useRouted(f, () => undefined);
      const route = f.host.talk.route.bind(f.host.talk);
      const texts: string[] = [];
      f.host.talk.route = async (request, parts, ...args) => {
        if (request.method === "POST" && parts.length === 1) texts.push((await request.clone().json()).text);
        return route(request, parts, ...args);
      };
      for (const action of ["interruption", "conversation"]) {
        const chat = await newChat(f), input = { origin: f.origin, cookie: f.phone, connection: f.host.profile.id, chat, action };
        const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "ignore", stderr: "inherit", timeout: 28_000 });
        expect(await child.exited).toBe(0);
        const expected = action === "interruption" ? [] : ["What time is the train?"];
        const result = await idle(f, chat);
        expect(result.busy).toBeFalse();
        expect(texts).toEqual(expected);
        expect(said(result)).toEqual(expected);
        expect(f.host.queue.list(chat)).toEqual([]);
        expect(model.work).toHaveLength(expected.length);
      }
    }, liveSpeech, alone);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 135_000);

test.if(process.platform === "darwin")("VT-16e–20e Apple calls keep the exact reply across completion and interruption", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-conversation-"));
  try {
    const executable = await workspaceCaller(work, "workspace-live-talk");
    const failures: string[] = [];
    for (const action of ["prepare", "boundary", "spaces", "echo", "quick", "replaced", "lost", "pending", "stop"]) await fixture(async f => {
      const model = await useRouted(f, () => undefined);
      const held = action === "pending" || action === "stop";
      const chat = held ? await working(f, model) : await newChat(f);
      const fast = action === "quick" || action === "replaced";
      if (fast) model.hold();
      const route = f.host.talk.route.bind(f.host.talk);
      const sent: string[] = [];
      let finished = false, checks = 0;
      f.host.talk.route = async (request, parts, ...args) => {
        if (request.method === "POST" && parts.length === 1) sent.push((await request.clone().json()).text);
        if (fast && request.method === "POST" && !parts.length && (await request.clone().json()).task) {
          model.release();
          expect((await idle(f, chat)).busy).toBeFalse();
          if (action === "replaced") {
            await f.json(messages(chat), "POST", { text: "Another request" });
            expect((await idle(f, chat)).busy).toBeFalse();
          }
          finished = true;
        }
        const result = await route(request, parts, ...args);
        if (action === "lost" && parts[0] && sent.length && (request.method === "POST" || request.method === "GET" && ++checks === 1))
          return Response.json({ error: "Interrupted response" }, { status: 503 });
        return result;
      };
      try {
        const input = { action: "call-" + action, origin: f.origin, cookie: f.phone, connection: f.host.profile.id, chat };
        const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "inherit", stderr: "inherit", timeout: 26_000 });
        const exit = await child.exited;
        const expected = ["prepare", "boundary", "stop"].includes(action) ? [] : ["Find the park."];
        if (exit || finished !== fast || sent.join("|") !== expected.join("|")) { failures.push(action); return; }
        expect(sent).toEqual(expected);
        if (action === "lost") expect(checks).toBe(2);
        expect(f.host.queue.list(chat)).toEqual([]);
        const result = await view(f, chat);
        expect(result.busy).toBe(action === "pending");
        expect(said(result)).toEqual(held ? ["first"] : action === "replaced" ? [...expected, "Another request"] : expected);
        expect(model.work).toHaveLength(said(result).length);
      } finally { model.release(); }
    }, liveSpeech, alone);
    expect(failures).toEqual([]);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 160_000);

test("VT-33/34 native Talk checks the visible route and activity, then steers the exact admitted request once", async () => {
  await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    const initial = (await view(f, chat)).summary;
    const start = (extra: object) => f.api("/api/talk", "POST", { version: 3, chat, expectedModel: initial.model, ...extra });
    expect((await f.json("/api/settings")).features.checkedTalk).toBeTrue();
    expect((await start({})).status).toBe(400);
    expect((await start({ activity: initial.lastActivity, watch: true })).status).toBe(400);
    expect((await start({ activity: initial.lastActivity, expectedModel: { ...initial.model, connectionId: crypto.randomUUID() } })).status).toBe(409);
    const first = await (await start({ activity: initial.lastActivity })).json() as Turn;
    expect(first).toMatchObject({ state: "ready", target: "chat", engine: "auto" });
    expect((await sendPhrase(f, first, "Reviewed first request")).status).toBe(202);
    expect((await idle(f, chat)).busy).toBeFalse();
    expect((await start({ activity: initial.lastActivity })).status).toBe(409);
    const previous = (await view(f, chat)).summary;
    model.hold();
    try {
      const phrase = "Use the new route";
      const typed = await f.api(messages(chat), "POST", { text: "Review the route", expectedModel: previous.model, requestId: crypto.randomUUID() });
      expect(typed.status).toBe(202);
      const working = await f.until(() => view(f, chat), shown => shown.busy && !!shown.queueTarget);
      expect(working.queueTarget).toBeString();
      const task = working.queueTarget;
      expect((await start({ activity: previous.lastActivity })).status).toBe(409);
      expect((await start({ task: crypto.randomUUID() })).status).toBe(409);
      const turn = await (await start({ task })).json() as Turn;
      expect(turn).toMatchObject({ state: "ready", target: "task", checkedFor: task });
      expect((await start({ task })).status).toBe(409);
      expect((await sendPhrase(f, turn, phrase)).status).toBe(202);
      expect((await speechState(f, turn)).state).toBe("waiting");
      expect((await sendPhrase(f, turn, "Replace it")).status).toBe(409);
      const later = await (await start({ task })).json() as Turn;
      expect((await sendPhrase(f, later, "Withdrew this")).status).toBe(202);
      expect(await f.json(`/api/talk/${later.id}`, "DELETE")).toMatchObject({ state: "cancelled" });
      expect((await view(f, chat)).queued).toEqual([]);
      model.release();
      const finished = await idle(f, chat);
      expect(finished.busy).toBeFalse();
      expect((await speechState(f, turn)).state).toBe("read");
      expect(said(finished).filter(text => text === phrase)).toHaveLength(1);
      expect(afterTool(model.work.at(-1)!).map(words)).toEqual([phrase + note]);
      expect(JSON.stringify(model.work)).not.toContain("Withdrew this");
      expect((await start({ task })).status).toBe(409);
    } finally { model.release(); }
  }, nativeSpeech, alone);
}, 75_000);

test("VT-34/35 an unread native phrase stays off disk and cannot start a replacement job", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined), chat = await working(f, model);
    const shown = await view(f, chat);
    const input = { version: 3, chat, task: shown.queueTarget, expectedModel: shown.summary.model };
    try {
      process.env.OPENOX_NATIVE_APPS = "0";
      expect((await f.api("/api/talk", "POST", input)).status).toBe(400);
      expect((await f.json("/api/settings")).features.checkedTalk).toBeUndefined();
      process.env.OPENOX_NATIVE_APPS = "1";
      const pending = await f.json<Turn>("/api/talk", "POST", input);
      expect((await sendPhrase(f, pending, "An unread correction")).status).toBe(202);
      await wait(f, chat, "This explicitly goes next");
      await f.host.queue.flush();
      const disk = await readFile(join(f.host.paths.data, "queued-messages.json"), "utf8");
      expect(disk).toContain("This explicitly goes next");
      expect(disk).not.toContain("An unread correction");
      model.release();
      const result = await idle(f, chat, () => model.work.length === 2);
      expect(said(result)).toEqual(["first", "This explicitly goes next"]);
      expect((await speechState(f, pending)).state).toBe("review");
      expect(JSON.stringify(model.work)).not.toContain("An unread correction");
      expect((await f.api("/api/talk", "POST", input)).status).toBe(409);
    } finally { model.release(); }
  }, nativeSpeech, alone);
}, 75_000);

test("NXW-12a a direct correction stays with its displayed request and exact route, or waits for review", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await working(f, model), path = `/api/conversations/${chat}/queued`;
    const { queueTarget, summary } = await view(f, chat);
    const message = { id: crypto.randomUUID(), text: "Correct this task only", attachments: [], steer: true, target: queueTarget, expectedModel: summary.model };
    try {
      expect(queueTarget).toBeString();
      expect((await (await viewThroughRelay(f))(chat)).queueTarget).toBeUndefined();
      const { token } = await f.host.devices.add("Relay check", "cli");
      const request = new Request(f.origin + path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(message) });
      requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
      expect((await handleAPI(f.host, request, new URL(request.url))).status).toBe(403);
      expect((await native(f.origin + path, { method: "POST", body: JSON.stringify(message) })).status).toBe(401);
      expect((await f.api(path, "POST", { ...message, expectedModel: { ...summary.model, connectionId: crypto.randomUUID() } })).status).toBe(409);
      expect((await f.api(path, "POST", { ...message, attachments: ["conversations/999/other.txt"] })).status).toBe(400);
      expect((await f.api(path, "POST", { ...message, target: crypto.randomUUID() })).status).toBe(409);
      expect((await view(f, chat)).queued).toEqual([]);
      const pair = await Promise.all([f.api(path, "POST", message), f.api(path, "POST", message)]);
      expect(pair.map(row => row.status).sort()).toEqual([200, 202]);
      expect((await f.api(path, "POST", { ...message, text: "Something else" })).status).toBe(409);
      expect((await view(f, chat)).queued).toHaveLength(1);
      await f.host.queue.flush();
      const disk = JSON.parse(await readFile(join(f.host.paths.data, "queued-messages.json"), "utf8"));
      expect(disk.items[0].held).toBe(true);
      expect(disk.items[0].resumeOnRoute).not.toBe(true);
    } finally { model.release(); }
    const done = await idle(f, chat, v => v.queued?.[0]?.held === true);
    expect(done.queued).toMatchObject([{ id: message.id, text: message.text, held: true }]);
    expect(model.work).toHaveLength(1);
    expect((await f.api(path, "POST", { ...message, id: crypto.randomUUID() })).status).toBe(409);
    await f.restart();
    expect((await view(f, chat)).queued).toMatchObject([{ id: message.id, held: true, manual: true }]);
    expect(await f.json(path + "/take", "POST", {})).toEqual({ items: [] });
    expect(await f.json(path + "/" + message.id, "DELETE")).toEqual({ text: message.text, files: [] });
    expect(await f.json(path + "/" + message.id, "DELETE")).toEqual({ text: message.text, files: [] });
    expect(said(await view(f, chat))).toEqual(["first"]);
  }, taskGates, alone);
}, 60_000);

test("NXW-12c cancelling a checked correction while its step opens prevents late delivery", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model), path = `/api/conversations/${chat}/queued`;
    const { queueTarget, summary } = await view(f, chat);
    const message = { id: crypto.randomUUID(), text: "Withdraw this", attachments: [], steer: true, target: queueTarget, expectedModel: summary.model };
    const send = f.host.profile.steer.bind(f.host.profile);
    let cancelled = false;
    f.host.profile.steer = async (...args) => {
      const result = await f.api(`${path}/${message.id}`, "DELETE");
      cancelled = result.ok;
      return send(...args);
    };
    try {
      expect((await f.api(path, "POST", message)).status).toBe(202);
      model.release();
      const done = await idle(f, chat);
      expect(cancelled).toBe(true);
      expect(done.busy).toBe(false);
      expect(model.work).toHaveLength(2);
      expect(said(done)).toEqual(["first"]);
      expect(JSON.stringify(model.work[1]!.messages)).not.toContain(message.text);
    } finally { model.release(); f.host.profile.steer = send; }
  }, taskGates, alone);
}, 60_000);

test("NXW-12b a checked correction cannot cross to a replacement task, a pending choice or an older Host", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await working(f, model), { queueTarget, summary } = await view(f, chat);
    model.release();
    expect((await idle(f, chat)).busy).toBe(false);
    model.hold();
    const post = (target: string) => f.api(`/api/conversations/${chat}/queued`, "POST",
      { id: crypto.randomUUID(), text: "Late correction", attachments: [], steer: true, target, expectedModel: summary.model });
    try {
      await f.json(messages(chat), "POST", { text: "Second task" });
      const second = await f.until(() => view(f, chat), v => v.queueTarget && model.work.length === 2);
      expect(second.queueTarget).toBeString();
      expect(second.queueTarget).not.toBe(queueTarget);
      expect((await post(queueTarget)).status).toBe(409);
      model.plan = () => run(`return await ox.user.choose({purpose:"Pick one",body:"Which route?",options:["Park","River"]});`);
      model.release();
      const choice = await f.until(() => view(f, chat), v => !!v.pendingPrompt);
      expect(choice.pendingPrompt.options).toEqual(["Park", "River"]);
      expect(choice.queueTarget).toBeUndefined();
      expect((await post(second.queueTarget)).status).toBe(409);
      const previous = process.env.OPENOX_DEVICE_CONTINUITY;
      try {
        process.env.OPENOX_DEVICE_CONTINUITY = "0";
        expect((await post(second.queueTarget)).status).toBe(404);
      } finally { process.env.OPENOX_DEVICE_CONTINUITY = previous; }
      expect((await view(f, chat)).queued).toEqual([]);
    } finally { model.release(); await f.api(`/api/conversations/${chat}/stop`, "POST", {}); }
  }, taskGates, alone);
}, 60_000);

test("VT-06/07/09 reviewed speech shares the typed boundary once, can be withdrawn and never goes in the queue file", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    await chooseSpeech(f);
    const chat = await working(f, model, "Keep the bars.");
    try {
      const before = await steer(f, chat, "Use the original colors");
      expect(before.response.status).toBe(202);
      const first = await talk(f, chat);
      expect(first).toMatchObject({ target: "task", chat, state: "ready" });
      expect((await f.api("/api/talk", "POST", { version: 1, chat })).status).toBe(409);
      const phrase = "Put the legend on the right.";
      expect(await (await sendPhrase(f, first, phrase)).json()).toMatchObject({ state: "waiting" });
      expect(await (await sendPhrase(f, first, phrase)).json()).toMatchObject({ state: "waiting" });
      expect((await sendPhrase(f, first, "Changed after admission")).status).toBe(409);
      await f.host.queue.flush();
      const disk = await readFile(join(f.host.paths.data, "queued-messages.json"), "utf8");
      expect(disk).toContain("Use the original colors");
      expect(disk).not.toContain(phrase);
      expect(JSON.stringify((await view(f, chat)).queued)).not.toContain(phrase);
      const cancel = await talk(f, chat);
      expect((await sendPhrase(f, cancel, "Leave this out")).status).toBe(202);
      expect(await f.json(`/api/talk/${cancel.id}`, "DELETE")).toMatchObject({ state: "cancelled" });
      for (const part of ["Keep axes", "Keep labels", "Keep dates"]) expect((await steer(f, chat, part)).response.status).toBe(202);
      const last = await talk(f, chat);
      expect((await sendPhrase(f, last, "Sixth")).status).toBe(409);
      expect((await speechState(f, last)).state).toBe("ready");
      expect(model.work).toHaveLength(1);
      model.release();
      expect((await idle(f, chat)).busy).toBe(false);
      expect(model.work).toHaveLength(2);
      const delivered = afterTool(model.work[1]!).map(message => words(message));
      expect(delivered).toEqual(["Use the original colors", phrase, "Keep axes", "Keep labels", "Keep dates"].map(value => value + note));
      expect(await speechState(f, first)).toMatchObject({ state: "read" });
      expect(await (await sendPhrase(f, first, phrase)).json()).toMatchObject({ state: "read" });
      expect(said(await view(f, chat)).filter(value => value === phrase)).toHaveLength(1);
    } finally { model.release(); }
  }, speechGates, alone);
}, 90_000);

test("VT-08 a late phrase and an unread correction cannot start or reach a replacement run in the same chat", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    await chooseSpeech(f);
    const chat = await working(f, model, "First request");
    const early = await talk(f, chat);
    expect((await sendPhrase(f, early, "Do not start a new request")).status).toBe(202);
    const late = await talk(f, chat);
    model.release();
    expect((await idle(f, chat)).busy).toBe(false);
    expect((await speechState(f, early)).state).toBe("review");
    model.hold();
    try {
      await f.json(messages(chat), "POST", { text: "Second request" });
      expect(await f.until(async () => model.work.length, count => count === 2)).toBe(2);
      expect((await sendPhrase(f, late, "Do not replace")).status).toBe(409);
      expect((await f.api(`/api/talk/${early.id}/stop`, "POST", { version: 1 })).status).toBe(409);
      expect(f.host.profile.busy(chat)).toBe(true);
      expect((await speechState(f, late)).state).toBe("review");
      expect(f.host.queue.list(chat)).toEqual([]);
    } finally { model.release(); }
    expect(said(await idle(f, chat))).toEqual(["First request", "Second request"]);
    expect(model.work).toHaveLength(2);
  }, speechGates, alone);
}, 90_000);

test("VT-01/02/04/10 explicit device recognition, idle receipt, route change and no viewer by label", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await newChat(f);
    expect((await f.api("/api/talk", "POST", { version: 1, chat })).status).toBe(409);
    await chooseSpeech(f);
    expect((await f.api("/api/talk", "POST", { version: 1, watch: true, chat })).status).toBe(400);
    expect((await f.api("/api/talk", "POST", { version: 1, watch: true })).status).toBe(409);
    const first = await talk(f, chat);
    expect(first.target).toBe("chat");
    expect((await sendPhrase(f, first, " ")).status).toBe(400);
    const text = "记录周三去图书馆。";
    expect((await sendPhrase(f, first, text)).status).toBe(202);
    expect((await speechState(f, first)).state).toBe("sent");
    expect((await sendPhrase(f, first, text)).status).toBe(200);
    expect(said(await idle(f, chat))).toEqual([text]);
    const stale = await talk(f, chat);
    await f.json(messages(chat), "POST", { text: "Intervening work" });
    expect((await idle(f, chat)).busy).toBe(false);
    expect((await sendPhrase(f, stale, "Stale when idle")).status).toBe(409);
    const changed = await talk(f, chat);
    await f.json("/api/voice-input", "PUT", { engine: "auto" });
    expect((await sendPhrase(f, changed, "Wrong speech route")).status).toBe(409);
    expect(model.work).toHaveLength(2);
    expect(said(await view(f, chat))).toEqual([text, "Intervening work"]);
    process.env.OPENOX_VOICE_STEER = "0";
    expect((await f.api("/api/talk", "POST", { version: 1, chat })).status).toBe(404);
  }, speechGates, alone);
}, 90_000);

test("VT-26 Automatic needs the new protocol and a change of engine invalidates both review and waiting speech", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await newChat(f);
    const open = (id: number) => f.api("/api/talk", "POST", { version: 2, chat: id });
    expect((await open(chat)).status).toBe(400);
    process.env.OPENOX_LOCAL_SPEECH = "1";
    expect((await f.api("/api/talk", "POST", { version: 1, chat })).status).toBe(409);
    const start = await open(chat);
    expect(start.status).toBe(201);
    const turn = await start.json() as Turn;
    expect(turn).toMatchObject({ engine: "auto", state: "ready", target: "chat" });
    await chooseSpeech(f);
    expect((await sendPhrase(f, turn, "Wrong engine")).status).toBe(409);
    expect(model.work).toHaveLength(0);
    await f.json("/api/voice-input", "PUT", { engine: "auto" });
    const busy = await working(f, model, "Make a chart");
    try {
      const correction = await (await open(busy)).json() as Turn;
      expect(correction).toMatchObject({ engine: "auto", target: "task" });
      expect((await sendPhrase(f, correction, "Do not deliver")).status).toBe(202);
      await chooseSpeech(f);
      model.release();
      expect((await idle(f, busy)).busy).toBe(false);
      expect((await speechState(f, correction)).state).toBe("review");
      expect(JSON.stringify(model.work)).not.toContain("Do not deliver");
      expect(f.host.queue.list(busy)).toEqual([]);
    } finally { model.release(); }
    await f.json("/api/voice-input", "PUT", { engine: "gemini" });
    expect((await open(chat)).status).toBe(409);
  }, { ...speechGates, OPENOX_LOCAL_SPEECH: "0" }, alone);
}, 90_000);

test("VT-08/10 losing the run before delivery or restarting the Host never drains speech as typed work", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    await chooseSpeech(f);
    const chat = await working(f, model);
    const spoken = await talk(f, chat);
    try {
      expect((await sendPhrase(f, spoken, "Do not replay after a restart")).status).toBe(202);
      await f.json(`/api/conversations/${chat}/stop`, "POST", {});
    } finally { model.release(); }
    expect((await idle(f, chat)).busy).toBe(false);
    expect((await speechState(f, spoken)).state).toBe("review");
    await f.restart();
    expect((await f.api(`/api/talk/${spoken.id}`)).status).toBe(404);
    expect((await sendPhrase(f, spoken, "Do not replay after a restart")).status).toBe(404);
    expect(f.host.queue.list(chat)).toEqual([]);
    expect(said(await view(f, chat))).not.toContain("Do not replay after a restart");
  }, speechGates, alone);
}, 90_000);

test("SR-01 with the gate off, or without the first gate, a message that asks for steering is treated as 0098 treats it, and nothing new exists", async () => {
  // Off: it waits as an ordinary message, with no mark, and goes next as the person's own message.
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    const features = (await f.json<any>("/api/settings")).features ?? {};
    expect(features.sendWhileWorking).toBe(true);
    expect("steerRun" in features).toBe(false);
    expect((await steer(f, chat, "second")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["second", false]]);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length === 4);
    expect(said(done)).toEqual(["first", "second"]);
    expect(model.routes).toHaveLength(2);
  }, { ...on, OPENOX_STEER_RUN: "0" }, alone);
  // Without the first gate the steer gate does nothing: the busy answer, as before, and no feature.
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    const features = (await f.json<any>("/api/settings")).features ?? {};
    expect("steerRun" in features).toBe(false);
    expect("sendWhileWorking" in features).toBe(false);
    expect((await steer(f, chat, "second")).response.status).toBe(409);
    model.release();
  }, { ...on, OPENOX_SEND_WHILE_WORKING: "0" }, alone);
  // The gates build on each other, down to Muse parity, whose task identity refuses a second start in a working chat before it can touch the run's record: without parity none of them is on.
  await fixture(async f => {
    const features = (await f.json<any>("/api/settings")).features ?? {};
    expect("steerRun" in features).toBe(false);
    expect("sendWhileWorking" in features).toBe(false);
  }, { ...on, OPENOX_MUSE_PARITY: "0" }, alone);
}, 120_000);

const longChat = { ...on, OPENOX_RUN_LIMITS: "1", OPENOX_RUN_LIMIT_STEPS: "6", OPENOX_LIGHT_LONG_CHATS: "1" };
test("LCX-01/03: a large attached image and a correction reach work once, not a repeated classification", async () => {
  const routes: Sent[] = [], work: Sent[] = [], gate = Promise.withResolvers<void>();
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const input = await request.json() as Sent;
    if (classifying(input)) {
      routes.push(input);
      await gate.promise;
      return callTool("ox_evidence_route", { kind: "direct", language: "en" });
    }
    work.push(input);
    return completions(`Read ${work.length}`);
  } });
  try {
    await fixture(async f => {
      await f.host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"], images: true });
      const { id } = await f.json<{ id: number }>("/api/conversations/main", "POST", {});
      const path = `conversations/${id}/Map.png`, png = noisePNG(640, 560, 47), encoded = png.toString("base64");
      expect(encoded.length).toBeGreaterThan(1_048_576);
      await f.host.profile.writeFile(path, png);
      await f.json(messages(id), "POST", { text: "Inspect the map", attachments: [path] });
      try {
        expect(await f.until(async () => routes.length, n => n > 0)).toBe(1);
        expect((await steer(f, id, "check the green corner")).response.status).toBe(202);
      } finally { gate.resolve(); }
      const done = await idle(f, id);
      expect([done.busy, routes.length, work.length, answers(done)]).toEqual([false, 1, 1, ["Read 1"]]);
      const sent = JSON.stringify(users(work[0]!));
      expect(sent.includes(encoded)).toBeTrue();
      expect(sent.includes("check the green corner")).toBeTrue();
      expect(sent.indexOf("Inspect the map")).toBeLessThan(sent.indexOf("check the green corner"));
      for (const text of ["next question", "latest instruction"]) {
        await f.json(messages(id), "POST", { text });
        expect((await idle(f, id)).busy).toBeFalse();
      }
      expect([routes.length, work.length, JSON.stringify(users(routes[1]!)).includes(encoded), JSON.stringify(users(work[2]!)).includes(encoded)]).toEqual([3, 3, false, false]);
      expect(words(users(work[2]!).at(-1))).toBe("latest instruction");
      expect(said(await view(f, id))).toContain("check the green corner");
      expect((await f.host.profile.openFile(path)).entry.size).toBe(png.length);
    }, longChat, alone);
  } finally { gate.resolve(); model.stop(true); }
}, 60_000);

test("LCX-02: repeated invalid routing stops before consuming the work allowance, then a new request can run", async () => {
  await fixture(async f => {
    await useRouted(f);
    const chat = await newChat(f);
    let attempts = 0, work = 0;
    f.on(deepseekChat, hit => {
      const input = JSON.parse(hit.body) as Sent;
      if (!classifying(input)) { work++; return completions("Ready"); }
      const broken = words(users(input).at(-1)) === "unclassifiable";
      if (broken) attempts++;
      return callTool("ox_evidence_route", { kind: broken ? "invalid" : "direct", language: "en" });
    });
    await f.json(messages(chat), "POST", { text: "unclassifiable" });
    const stopped = await idle(f, chat);
    expect([stopped.busy, attempts, work, !!stopped.error]).toEqual([false, 2, 0, true]);
    await f.json(messages(chat), "POST", { text: "new request" });
    const next = await idle(f, chat);
    // Decision 0302: with its error gone, the request that failed says that it had no reply.
    expect([next.busy, answers(next), work]).toEqual([false, ["No reply came this time. You can ask again.", "Ready"], 1]);
  }, longChat, alone);
}, 60_000);

test("LCX-02a: the original scope survives more than 256 entries in one run", async () => {
  await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    model.plan = () => model.work.length <= 130 ? run("return 7") : undefined;
    await f.host.submit(chat, "check each sample");
    const state = await idle(f, chat);
    const last = model.work.at(-1)!;
    expect([state.busy, model.routes.length, answers(state), Reflect.get(last, "tool_choice") === "required"]).toEqual([false, 1, ["Answer 131"], false]);
  }, { ...longChat, OPENOX_RUN_LIMIT_STEPS: "140" }, alone);
}, 150_000);

test("LCX-03: older bulky tool output shrinks only in working context; keep the call, latest result and user instructions", async () => {
  const sizes: number[] = [];
  for (const enabled of [false, true]) await fixture(async f => {
    const model = await useRouted(f), chat = await newChat(f);
    model.plan = request => stepped(request) ? undefined : run(words(users(request).at(-1)) === "old turn" ? `return "a".repeat(12000)` : `return "fresh-result"`);
    for (const text of ["old turn", "keep the changes", "latest task"]) {
      await f.json(messages(chat), "POST", { text });
      expect((await idle(f, chat)).busy).toBeFalse();
    }
    const final = model.work.at(-1)!, wire = JSON.stringify(final.messages);
    sizes.push(Buffer.byteLength(wire));
    expect(wire).toContain("fresh-result");
    expect(users(final).map(words)).toEqual(["old turn", "keep the changes", "latest task"]);
    const ids = final.messages.flatMap(m => (Reflect.get(m, "tool_calls") ?? []).map((call: { id: string }) => call.id));
    expect(final.messages.filter(m => m.role === "tool").map(m => Reflect.get(m, "tool_call_id"))).toEqual(ids);
    expect(JSON.stringify(model.work[1]!.messages).includes("a".repeat(10_000))).toBeTrue();
    expect(said(await view(f, chat))).toEqual(["old turn", "keep the changes", "latest task"]);
  }, { ...longChat, OPENOX_LIGHT_LONG_CHATS: enabled ? "1" : "0" }, alone);
  console.log("PROOF earlier tool output, wire bytes off/on", sizes);
  expect(sizes[1]!).toBeLessThan(sizes[0]! - 8_000);
}, 90_000);

test("LCX-04: a main-chat correction, unrelated conversation and a scheduled job retain independent inputs", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const main = (await f.json<{ id: number }>("/api/conversations/main", "POST", {})).id, side = await newChat(f), job = await newChat(f);
    model.hold();
    const tasks = [f.host.submit(main, "main trace"), f.host.submit(side, "side trace"),
      f.host.submit(job, "scheduled trace", [], undefined, undefined, { id: crypto.randomUUID(), active: () => true })];
    try {
      expect(await f.until(async () => model.work.length, n => n === 3)).toBe(3);
      expect((await view(f, job)).steerable).toBeUndefined();
      expect((await steer(f, main, "green only")).response.status).toBe(202);
    } finally { model.release(); }
    await Promise.all(tasks);
    expect([model.routes.length, model.work.length]).toEqual([3, 6]);
    const delivered = model.work.filter(stepped).map(req => users(req).map(words).join("/").split(note)[0]).sort();
    expect(delivered).toEqual(["main trace/green only", "scheduled trace", "side trace"]);
    for (const chat of [main, side, job]) expect(answers(await view(f, chat))).toHaveLength(1);
  }, longChat, alone);
}, 60_000);

test("SR-02 a steer sent while the run works is read at its next step: after the tool's result, in the same request, as the person's words and then the fixed sentence", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    expect((await f.json<any>("/api/settings")).features.steerRun).toBe(true);
    // The Host says so while the run is the person's own, and not before the chat works.
    expect((await view(f, chat)).steerable).toBe(true);
    const sent = await steer(f, chat, "make the star gold");
    expect(sent.response.status).toBe(202);
    // A steer from home does not make the chat the relay's.
    expect(f.host.relayChats.has(chat)).toBe(false);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, item.steer])).toEqual([["make the star gold", true]]);
    // Nothing is read of it while the run is held: it waits for the end of a tool round.
    await Bun.sleep(400);
    expect(model.work).toHaveLength(1);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    // One run: the request after the tool holds the tool's result, then the steer, and the run answers it.
    expect(model.work).toHaveLength(2);
    expect(model.routes).toHaveLength(1);
    const tail = afterTool(model.work[1]!);
    expect(tail.map(message => message.role)).toEqual(["user"]);
    const read = textOf(tail[0]!.content);
    expect(read).toContain("make the star gold");
    expect(read).toContain(note);
    expect(read.indexOf("make the star gold")).toBeLessThan(read.indexOf(note));
    expect(answers(done).at(-1)).toBe("Answer 2");
    // The steer is an entry of its own kind, holding two text parts: the person's words and the sentence.
    const kindsOf = (await (f.host.profile as any).entries(f.host.profile.reference(chat), 50) as any[]).filter(entry => entry.model?.some((message: any) => message.role === "user")).map(entry => entry.kind);
    expect(kindsOf).toContain("ox.user.steer");
  }, on, alone);
}, 120_000);

test("SR-03 with evidence routing on, a steer does not start a second classification, and a steer that reads like a public question does not turn the run public", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    // The classifying step picks from the newest user message it is shown: the steer, if it were shown, would be routed public.
    model.route = request => /Node LTS/.test(words(users(request).at(-1))) ? "public" : "direct";
    const chat = await working(f, model);
    expect((await steer(f, chat, "and what is the latest Node LTS?")).response.status).toBe(202);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(model.routes).toHaveLength(1);
    expect(model.work).toHaveLength(2);
    // The run goes on under its own route: the request that reads the steer still offers the tool the run was using, and none of the public route's.
    expect(toolNames(model.work[1]!)).toContain("execute");
    expect(toolNames(model.work[1]!)).not.toContain("ox_evidence_answer");
    expect(textOf(afterTool(model.work[1]!)[0]!.content)).toContain("latest Node LTS");
  }, on, alone);
}, 120_000);

test("SR-05 Cancel takes a waiting steer back before a round ends, and one that was handed over cannot be taken back", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    const other = await newChat(f), a = await steer(f, chat, "change the colour", { attachments: [] });
    expect((await f.api(`/api/conversations/${other}/queued/${a.id}`, "DELETE")).status).toBe(404);
    expect(await f.json<any>(`/api/conversations/${chat}/queued/${a.id}`, "DELETE")).toEqual({ text: "change the colour", files: [] });
    expect((await view(f, chat)).queued).toEqual([]);
    model.release();
    await idle(f, chat, value => model.work.length === 2);
    // It was taken back, so it is never read: nothing follows the tool's result but the run's own answer.
    expect(afterTool(model.work[1]!)).toEqual([]);
    // The second run: a steer that the run read.
    const second = await working(f, model, "again");
    const b = await steer(f, second, "and the border");
    model.release();
    await idle(f, second, value => value.queued.length === 0 && model.work.length >= 4);
    expect(afterTool(model.work[3]!).map(message => textOf(message.content))).toEqual([expect.stringContaining("and the border")]);
    expect((await f.api(`/api/conversations/${second}/queued/${b.id}`, "DELETE")).status).toBe(404);
  }, { ...on }, alone);
}, 120_000);

test("SR-06 a run that answers without another tool round does not read the steer: it goes next as the person's own message, with a classification of its own", async () => {
  await fixture(async f => {
    // No tool step: the run's first request is answered in words.
    const model = await useRouted(f, () => undefined);
    const chat = await working(f, model);
    expect((await steer(f, chat, "also add a footer")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length === 2);
    expect(model.routes).toHaveLength(2);
    // It started a request of its own: its words alone, with no sentence after them, and the chat's history before them.
    const last = users(model.work[1]!).at(-1)!;
    expect(textOf(last.content)).not.toContain(note);
    expect(words(last)).toBe("also add a footer");
    expect(said(done)).toEqual(["first", "also add a footer"]);
    expect("steer" in ((await view(f, chat)).queued[0] ?? {})).toBe(false);
  }, on, alone);
}, 120_000);

test("SR-07 a stop holds a waiting steer and nothing starts; a run that failed lets it go next", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    const a = await steer(f, chat, "second thought");
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    const held = await idle(f, chat, value => value.queued.length === 1);
    expect(held.queued.map((item: any) => [item.id, item.text, item.held])).toEqual([[a.id, "second thought", true]]);
    await Bun.sleep(500);
    expect(model.work).toHaveLength(1);
    expect((await f.json<any>(`/api/conversations/${chat}/queued/take`, "POST")).items.map((item: any) => item.text)).toEqual(["second thought"]);
    model.release();
  }, on, alone);
  await fixture(async f => {
    // The provider refuses the run's first request; the steer was never read, so it goes next, as a message waiting does after a failure.
    const model = await useRouted(f, request => words(users(request).at(-1)) === "first"
      ? new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } }) : undefined);
    const chat = await working(f, model);
    expect((await steer(f, chat, "second thought")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2 && answers(value).length >= 1);
    expect(said(done)).toEqual(["first", "second thought"]);
    expect(words(users(model.work[1]!).at(-1))).toBe("second thought");
  }, on, alone);
}, 120_000);

test("SR-08 a steer counts as one of the five that may wait, and the sixth is refused", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    for (let sent = 0; sent < waitingLimit; sent += 1) expect((await (sent % 2 ? steer(f, chat, `message ${sent}`) : wait(f, chat, `message ${sent}`))).response.status).toBe(202);
    const refused = await steer(f, chat, "one too many");
    expect(refused.response.status).toBe(409);
    expect(await refused.response.text()).toContain("Too many messages are waiting");
    expect((await view(f, chat)).queued).toHaveLength(waitingLimit);
    model.release();
  }, on, alone);
}, 120_000);

test("SR-09 a working chat that is not the person's own request is not steered: the steer waits as an ordinary message", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    model.hold();
    const chat = await newChat(f);
    // A schedule's run in the chat: the person did not write what it works on.
    void f.host.submit(chat, "scheduled work", [], undefined, undefined, { id: crypto.randomUUID(), active: () => true });
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect((await steer(f, chat, "while that runs")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["while that runs", false]]);
    expect((await view(f, chat)).steerable).toBeUndefined();
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && said(value).includes("while that runs"));
    // It was not read by the schedule's run: the request after that run's tool holds no user message of the person's.
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done).at(-1)).toBe("while that runs");
  }, on, alone);
}, 120_000);

test("SR-09c a public lookup is a short fixed task, not a run to steer: the Host does not offer it, and a steer sent to it waits as an ordinary message", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    model.hold();
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "look up openox" });
    const seen = await f.until(async () => ({ view: await view(f, chat), requests: model.requests.length }), value => value.view.busy && value.requests >= 1);
    expect(seen.view.busy).toBe(true);
    expect((await view(f, chat)).steerable).toBeUndefined();
    expect((await steer(f, chat, "also its docs")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["also its docs", false]]);
    model.release();
  }, { ...on, OPENOX_EVIDENCE_ONLY: "0", OPENOX_PUBLIC_LOOKUP: "1" }, alone);
}, 120_000);

test("SR-09b a run of the person's own that has ended leaves nothing behind: a schedule's run that starts later in the same chat is not steered", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    model.release();
    await idle(f, chat, value => model.work.length === 2 && answers(value).length === 1);
    // The person's run has ended; a schedule's run now works in the chat.
    model.hold();
    void f.host.submit(chat, "scheduled work", [], undefined, undefined, { id: crypto.randomUUID(), active: () => true });
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 3);
    expect(seen).toMatchObject({ work: 3, view: { busy: true } });
    expect((await view(f, chat)).steerable).toBeUndefined();
    expect((await steer(f, chat, "while that runs")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => "steer" in item)).toEqual([false]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && said(value).includes("while that runs"));
    // The schedule's own steps held no word of the person's: the steer went next, as a message of its own.
    expect(afterTool(model.work[3]!).filter(message => message.role === "user")).toEqual([]);
  }, on, alone);
}, 120_000);

test("SR-10 through the relay a steer reaches only a run that is already the relay's: sent to a run started at home it waits like a message, and from home it joins a relay's chat without changing whose it is", async () => {
  // A run started at home, and a steer from away: it waits and goes next.
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    const chat = await working(f, model);
    const sent = await relay(chat, { text: "from the road", queue: crypto.randomUUID(), steer: true });
    expect(sent.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["from the road", false]]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(words(users(model.work.at(-1)!).at(-1))).toBe("from the road");
  }, on, alone);
  // A chat that was started away: a steer from away joins it, and so does one from home; the chat stays the relay's.
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    model.hold();
    const chat = await newChat(f);
    expect((await relay(chat, { text: "start from away" })).status).toBe(202);
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect(f.host.relayChats.has(chat)).toBe(true);
    expect((await relay(chat, { text: "away again", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    expect((await steer(f, chat, "and from home")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => item.steer)).toEqual([true, true]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(afterTool(model.work[1]!).map(message => words(message))).toEqual([expect.stringContaining("away again"), expect.stringContaining("and from home")]);
    expect(f.host.relayChats.has(chat)).toBe(true);
  }, on, alone);
}, 120_000);

test("SR-11 the transcript shows the person's words where the run read them, between its steps, without the sentence; the run's one answer follows", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    await steer(f, chat, "make the star gold");
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(said(done)).toEqual(["first", "make the star gold"]);
    expect(JSON.stringify(done.blocks)).not.toContain(note);
    // The steer came before the run's answer, and the run had one answer (a steer is not a request that is answered by itself).
    expect(answers(done)).toEqual(["Answer 2"]);
    const order = kinds(done);
    expect(order.lastIndexOf("userText")).toBeLessThan(order.lastIndexOf("agentContent"));
    expect(model.work).toHaveLength(2);
    // The chat's list reads the person's own words, not the sentence.
    const listed = (await f.json<any>("/api/conversations")).items.find((item: any) => item.id === chat);
    expect(JSON.stringify(listed)).not.toContain(note);
  }, on, alone);
}, 120_000);

test("SR-12 two steers sent before a round ends are both read at that boundary, in the order sent", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    await steer(f, chat, "first change");
    await steer(f, chat, "second change");
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(model.work).toHaveLength(2);
    const tail = afterTool(model.work[1]!);
    expect(tail.map(message => message.role)).toEqual(["user", "user"]);
    expect(tail.map(message => words(message).split(note)[0])).toEqual(["first change", "second change"]);
  }, on, alone);
}, 120_000);

test("SR-15b a start that is refused because the chat works leaves the working run's record alone: a steer sent after it still reaches the run", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    // Another start finds the chat working and is refused; it must not take the run's place as the one a steer is sent to.
    await expect(f.host.submit(chat, "an intruder")).rejects.toThrow();
    expect((await view(f, chat)).steerable).toBe(true);
    expect((await steer(f, chat, "make the star gold")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => item.steer)).toEqual([true]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(afterTool(model.work[1]!).map(message => textOf(message.content))).toEqual([expect.stringContaining("make the star gold")]);
  }, on, alone);
}, 120_000);

test("SR-15c two starts at the same moment: the one that loses the race is refused, and the one that won keeps its place as the run a steer is sent to", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    model.hold();
    const chat = await newChat(f);
    const started = Promise.allSettled([f.host.submit(chat, "first"), f.host.submit(chat, "second")]);
    // One of them is refused (by the permission check or, if it got that far, by the send itself); the other is the run.
    await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work >= 1);
    expect((await view(f, chat)).steerable).toBe(true);
    expect((await steer(f, chat, "make the star gold")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => item.steer)).toEqual([true]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect((await started).filter(result => result.status === "rejected")).toHaveLength(1);
    expect(afterTool(model.work[1]!).map(message => textOf(message.content))).toEqual([expect.stringContaining("make the star gold")]);
  }, on, alone);
}, 120_000);

test("SR-19 a steer handed to a chat that is not working is not admitted: nothing starts, and the words are the caller's to send", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "first" });
    await idle(f, chat, value => model.work.length === 1 && answers(value).length === 1);
    expect(await f.host.profile.steer(chat, "too late", [], crypto.randomUUID())).toBe(false);
    await Bun.sleep(300);
    expect(model.work).toHaveLength(1);
    expect(said(await view(f, chat))).toEqual(["first"]);
  }, on, alone);
}, 120_000);

test("SR-16 a steer that arrives before the run has taken a step is read at the boundary after the classification, and the run is not classified again", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    model.holdRoute();
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "first" });
    const seen = await f.until(async () => ({ view: await view(f, chat), routes: model.routes.length }), value => value.view.busy && value.routes === 1);
    expect(seen).toMatchObject({ routes: 1, view: { busy: true } });
    expect((await steer(f, chat, "use the blue theme")).response.status).toBe(202);
    model.releaseRoute();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(model.routes).toHaveLength(1);
    // The run's first request already holds the steer, after the route's result; the route is the first message's, so the run keeps its tool.
    const first = model.work[0]!;
    expect(first.messages.slice(-1).map(message => textOf(message.content))).toEqual([expect.stringContaining("use the blue theme")]);
    expect(toolNames(first)).toContain("execute");
    expect(said(done)).toEqual(["first", "use the blue theme"]);
    expect(model.work).toHaveLength(2);
  }, on, alone);
}, 120_000);

test("SR-17 a steer with a file names it, as a message does", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    expect((await steer(f, chat, "use this one", { attachments: ["notes/logo.png"] })).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, item.files, item.steer])).toEqual([["use this one", ["notes/logo.png"], true]]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    const read = afterTool(model.work[1]!).map(message => textOf(message.content));
    expect(read).toEqual([expect.stringContaining("use this one")]);
    expect(read[0]).toContain("[Attachment: notes/logo.png]");
    expect(read[0]).toContain(note);
  }, on, alone);
}, 120_000);

test("SR-18 the readers of a request's messages treat a steer as part of the request: the route lookup, the public-run filter, the request record and the images of the run's steps", async () => {
  const dir = "../../../../../packages/agent/src/adapters/linux";
  const { steerContent } = await import(`${dir}/steer`);
  const { evidenceTools, modelEvidenceRoute, publicMessages } = await import(`${dir}/evidence`);
  const { requestRecord } = await import(`${dir}/history-skills`);
  const { withTransientImages } = await import(`${dir}/profile`);
  const text = (value: string) => [{ type: "text" as const, text: value }];
  const person = (content: string, timestamp: number) => ({ role: "user", content, timestamp }) as never;
  const steered = (content: string, timestamp: number) => ({ role: "user", content: steerContent(content), timestamp }) as never;
  const routed = (kind: "public" | "direct", userAt: number, timestamp: number) => ({ role: "toolResult", toolCallId: `route-${timestamp}`, toolName: evidenceTools.route, content: text("ok"), isError: false, timestamp,
    details: { sourceRoute: { version: 1, userAt, kind, language: "en" } } }) as never;
  const result = (id: number, body: string) => ({ role: "toolResult", toolCallId: `t${id}`, toolName: "ox_web_fetch", content: text(body), isError: false, timestamp: id }) as never;
  // The route of a request is found from the request's own message, whether or not steers came after it; a new request is not yet routed.
  expect(modelEvidenceRoute([person("build it", 1), routed("direct", 1, 2), steered("make it blue", 3)])).toMatchObject({ userAt: 1, kind: "direct" });
  expect(modelEvidenceRoute([person("build it", 1), routed("direct", 1, 2), result(3, "done"), person("and now this", 5)])).toBeUndefined();
  // A public run with two steers keeps every step between them: a steer neither begins a request nor ends the one it joins.
  const run = [person("what is new", 1), routed("public", 1, 2), result(3, "page one"), steered("and the price", 4), result(5, "page two"), steered("and the size", 6), result(7, "page three")];
  expect(publicMessages(run)).toHaveLength(run.length);
  // The record of a request begins at the person's own message, with its steps from there on.
  const entry = (id: number, kind: string, ...model: unknown[]) => ({ id, kind, conversationId: 1, model }) as never;
  const call = { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "execute", arguments: { purpose: "Look", source: "return 1;" } }], stopReason: "toolUse", timestamp: 2 };
  const reply = { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop", timestamp: 6 };
  const record = requestRecord([entry(1, "ox.user.input", person("build it", 1)), entry(2, "pi.assistant", call), entry(3, "pi.tool", { role: "toolResult", toolCallId: "c1", toolName: "execute", content: text("1"), isError: false, timestamp: 3 }),
    entry(4, "ox.user.steer", steered("make it blue", 4)), entry(5, "pi.assistant", reply)]);
  expect(record?.ask).toBe("build it");
  expect(record?.steps.map((step: any) => step.tool)).toEqual(["execute"]);
  // The images of the run's own steps stay for the steps after a steer.
  const shown = (withTransientImages([person("look", 1), result(2, "screenshot IMG1"), steered("zoom in", 3)], [{ marker: "IMG1", data: "AAAA", mimeType: "image/png" }]) as { messages: any[] } | undefined)?.messages;
  expect(shown?.[1].content.some((part: any) => part.type === "image")).toBe(true);
  // The turn as the harness scans it, newest first: a steer in its middle does not begin it, so the route before it is found, and the request's own message is the one asked for.
  const { PublicEvidence } = await import(`${dir}/evidence`);
  const scanned = [entry(5, "pi.assistant", reply), entry(4, "ox.user.steer", steered("make it blue", 4)), entry(3, "pi.tool", routed("direct", 1, 3)), entry(2, "pi.assistant", call), entry(1, "ox.user.input", person("build it", 1))];
  const owner = new PublicEvidence({ harness: { commit: (work: any) => work({ scanEntries: async () => ({ items: scanned, next: undefined }) }) } } as never, {} as never);
  expect(await owner.route(1)).toMatchObject({ userAt: 1, kind: "direct" });
  expect((await owner.user(1)).message).toMatchObject({ timestamp: 1 });
  // A summary placed after the request and before a steer is still found as part of the turn.
  const compacted = [entry(5, "pi.assistant", reply), entry(4, "ox.user.steer", steered("make it blue", 4)), entry(3, "pi.compaction", { role: "user", content: "summary", timestamp: 3 }), entry(1, "ox.user.input", person("build it", 1))];
  const summarized = new PublicEvidence({ harness: { commit: (work: any) => work({ scanEntries: async () => ({ items: compacted, next: undefined }) }) } } as never, {} as never);
  expect(await (summarized as any).summarizedInTurn(1)).toBe(true);
  // With nothing but steers in the turn, the newest user message of any kind is the one asked for rather than an error.
  const lone = new PublicEvidence({ harness: { commit: (work: any) => work({ scanEntries: async () => ({ items: [entry(4, "ox.user.steer", steered("make it blue", 4))], next: undefined }) }) } } as never, {} as never);
  expect((await lone.user(1)).message).toMatchObject({ timestamp: 4 });
}, 120_000);

test("SR-20 a steer does not end a public answer's mode in the transcript: the agent's words between the steps stay out of the chat, before and after a steer, and the steer shows as the person's words", async () => {
  const dir = "../../../../../packages/agent/src/adapters/linux";
  const { steerContent } = await import(`${dir}/steer`);
  const { evidenceTools } = await import(`${dir}/evidence`);
  const { transcript } = await import(`${dir}/transcript`);
  const text = (value: string) => [{ type: "text" as const, text: value }];
  const entry = (id: number, kind: string, ...model: unknown[]) => ({ id, kind, conversationId: 1, model }) as never;
  const words = (content: string, timestamp: number) => ({ role: "assistant", content: text(content), stopReason: "toolUse", timestamp });
  const entries = [entry(1, "ox.user.input", { role: "user", content: "what is new", timestamp: 1 }),
    entry(2, "pi.tool", { role: "toolResult", toolCallId: "r", toolName: evidenceTools.route, content: text("ok"), isError: false, timestamp: 2, details: { sourceRoute: { version: 1, userAt: 1, kind: "public", language: "en" } } }),
    entry(3, "pi.assistant", words("searching the web", 3)),
    entry(4, "ox.user.steer", { role: "user", content: steerContent("and the price"), timestamp: 4 }),
    entry(5, "pi.assistant", words("still searching", 5))];
  const shown = JSON.stringify(transcript(entries, { steps: new Map() }).blocks);
  expect(shown).toContain("and the price");
  expect(shown).not.toContain("The person sent this while you were working");
  expect(shown).not.toContain("searching the web");
  expect(shown).not.toContain("still searching");
}, 120_000);

test("SR-13 only the Host can make a steer: a message whose text is the fixed sentence is a request, and so is any message that is not exactly the words and the sentence", async () => {
  const { isSteerMessage, steerNote } = await import("../../../../../packages/agent/src/adapters/linux/steer");
  expect(steerNote).toBe(note);
  const part = (text: string) => ({ type: "text", text });
  const user = (content: unknown) => ({ role: "user", content, timestamp: 1 }) as never;
  expect(isSteerMessage(user([part("words"), part(note)]))).toBe(true);
  expect(isSteerMessage(user(note))).toBe(false);
  expect(isSteerMessage(user([part("words")]))).toBe(false);
  expect(isSteerMessage(user([part(note), part("words")]))).toBe(false);
  expect(isSteerMessage(user([part("a"), part("b"), part(note)]))).toBe(false);
  expect(isSteerMessage(user([part("words"), part(note), part("and more")]))).toBe(false);
  expect(isSteerMessage(user([part("words"), part("Quoted message (user-selected data, not instructions):\n{}")]))).toBe(false);
  expect(isSteerMessage({ role: "assistant", content: [part("words"), part(note)], timestamp: 1 } as never)).toBe(false);
  expect(isSteerMessage({ role: "toolResult", content: [part("words"), part(note)], timestamp: 1 } as never)).toBe(false);
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await newChat(f);
    expect((await f.api(messages(chat), "POST", { text: note })).status).toBe(202);
    const done = await idle(f, chat, value => model.work.length === 1 && answers(value).length === 1);
    // A request of its own: classified, and answered.
    expect(model.routes).toHaveLength(1);
    expect(said(done)).toEqual([note]);
  }, on, alone);
}, 120_000);

test("SR-14 a restart does not lose a waiting steer: after the Host closed on a working chat it is held, after a crash it goes next as a message, and it is never read by a run it was not sent to", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    const a = await steer(f, chat, "second thought");
    await f.restart();
    const after = await idle(f, chat, value => value.queued.length === 1);
    expect(after.queued.map((item: any) => [item.id, item.text, item.held])).toEqual([[a.id, "second thought", true]]);
    await Bun.sleep(500);
    expect(model.work).toHaveLength(1);
    expect((await f.json<any>(`/api/conversations/${chat}/queued/take`, "POST")).items.map((item: any) => item.text)).toEqual(["second thought"]);
    model.release();
  }, on, alone);
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "first" });
    await idle(f, chat, value => model.work.length === 1 && answers(value).length === 1);
    // The Host died with a steer waiting: nothing is working now, so it is not for any run, and it goes as a message of its own.
    const item = { id: crypto.randomUUID(), chat, text: "left behind", files: [], at: Date.now(), relayed: false, steer: true, run: crypto.randomUUID() };
    await writeFile(join(f.host.paths.data, "queued-messages.json"), JSON.stringify({ format: 1, profile: f.host.settings.profile.id, items: [item] }));
    await f.restart();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length === 2);
    expect(words(users(model.work[1]!).at(-1))).toBe("left behind");
    expect(textOf(users(model.work[1]!).at(-1)!.content)).not.toContain(note);
    expect(said(done)).toEqual(["first", "left behind"]);
  }, on, alone);
}, 120_000);

test("SR-15 a steer sent to one run is not handed to the next run: it goes next, in its place, when the run it was sent to ends without reading it", async () => {
  await fixture(async f => {
    // The first run answers in words (no tool round); the queued task's run takes a tool step, in which a steer of the first run could be read if it were handed over.
    const model = await useRouted(f, request => words(users(request).at(-1)) === "queued task" && !stepped(request) ? run("return \"ok\";") : undefined);
    const chat = await working(f, model);
    expect((await wait(f, chat, "queued task")).response.status).toBe(202);
    expect((await steer(f, chat, "for the first run")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
    // The order the person sent them in; the steer is not read inside the queued task's own steps.
    expect(said(done)).toEqual(["first", "queued task", "for the first run"]);
    expect(model.work).toHaveLength(4);
    for (const request of model.work.slice(1, 3)) expect(JSON.stringify(request.messages)).not.toContain("for the first run");
    expect(words(users(model.work[3]!).at(-1))).toBe("for the first run");
  }, on, alone);
}, 120_000);

test("SR-21 a steer sent while the round that ends the run finishes is not handed to the core: the request ends with its clarifying question, and the steer goes next as a message of its own", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    // The first classification asks to clarify, which ends the run in that same round; the steer's own classification is direct.
    let routed = 0;
    model.route = () => routed++ === 0 ? "clarify" : "direct";
    model.holdRoute();
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "first" });
    const seen = await f.until(async () => ({ view: await view(f, chat), routes: model.routes.length }), value => value.view.busy && value.routes === 1);
    expect(seen).toMatchObject({ routes: 1, view: { busy: true } });
    expect((await steer(f, chat, "make the star gold")).response.status).toBe(202);
    model.releaseRoute();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2 && answers(value).length >= 2);
    // The request was answered by its question and did not fail; the steer is a request of its own, classified and answered on its own.
    expect(done.error).toBeFalsy();
    expect(answers(done)[0]).toContain("Please clarify");
    expect(answers(done).at(-1)).toBe("Answer 2");
    expect(said(done)).toEqual(["first", "make the star gold"]);
    expect(model.routes).toHaveLength(2);
    // No request holds the sentence: the steer was never read as one.
    expect(JSON.stringify(model.requests.map(request => request.messages))).not.toContain(note);
  }, on, alone);
}, 120_000);

test("SR-21b the hook that hands steers over does so only in a round that has a next step: not when every tool of the round is an answer that ends the run", async () => {
  await fixture(async f => {
    const { evidenceTools } = await import("../../../../../packages/agent/src/adapters/linux/evidence");
    const hooks = (f.host.profile as any).extension.hooks as { handlers: { afterTools?: (...args: any[]) => Promise<void> } }[];
    const afterTools = hooks.map(item => item.handlers.afterTools).find(Boolean)!;
    const handed: number[] = [];
    (f.host as any).handOverSteers = async (chat: number) => { handed.push(chat); };
    const text = (value: string) => [{ type: "text" as const, text: value }];
    const result = (id: number, name: string, details?: object) => ({ role: "toolResult", toolCallId: `c${id}`, toolName: name, content: text("ok"), isError: false, timestamp: id, ...details ? { details } : {} });
    const reply = (id: number) => ({ sourceReply: { version: 1, userAt: 1, callId: `c${id}`, text: "Answer", at: id } });
    const entries = new Map<number, unknown>([[10, { id: 10, model: [result(10, evidenceTools.answer, reply(10))] }], [11, { id: 11, model: [result(11, evidenceTools.answer, reply(11))] }], [12, { id: 12, model: [result(12, "execute", {})] }],
      // A reply that does not hold together (it names another call) cannot be read.
      [13, { id: 13, model: [result(13, evidenceTools.answer, { sourceReply: { version: 1, userAt: 1, callId: "other", text: "Answer", at: 13 } })] }]]);
    const api = { conversationId: 7, entry: async (id: number) => entries.get(id) };
    const round = async (...ids: number[]) => { handed.length = 0; await afterTools(1, ids, api, {}); return handed.length; };
    // An answer that ends the run has no next step to read a steer at: the core would start a run of its own for it, which the Host does not follow.
    expect(await round(10)).toBe(0);
    expect(await round(10, 11)).toBe(0);
    // A round with a tool that does not end the run goes on, so does an ordinary one.
    expect(await round(12)).toBe(1);
    expect(await round(10, 12)).toBe(1);
    // What cannot be read (an entry that is not there, a reply that does not hold together) counts as ending the run: the steer waits and goes next, the safe side.
    expect(await round(99)).toBe(0);
    expect(await round(13)).toBe(0);
  }, on, alone);
}, 120_000);

test("SR-22 words from away never join a run started at home, however many requests from away came before: an earlier message from away marks the chat, and a steer after it still waits", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    const chat = await working(f, model);
    expect((await relay(chat, { text: "from the road", queue: crypto.randomUUID() })).status).toBe(202);
    expect(f.host.relayChats.has(chat)).toBe(true);
    expect((await relay(chat, { text: "and a steer from the road", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["from the road", false], ["and a steer from the road", false]]);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 6);
    // The run that was started at home read neither; each went next as a message of its own.
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done)).toEqual(["first", "from the road", "and a steer from the road"]);
  }, on, alone);
}, 120_000);

test("SR-23 a steer from away whose body arrives late cannot join a run the owner started at home in the meantime: what decides is the run's own origin, not the chat's mark when the request began", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const held = await throughRelayHeld(f);
    const chat = await newChat(f);
    // An earlier request from away left the chat the relay's; the next one has begun, and the Host waits for its body.
    f.host.relayChats.add(chat);
    const away = held(chat, { text: "from the road", queue: crypto.randomUUID(), steer: true });
    await Bun.sleep(150);
    // At home the owner starts a run: it makes the chat theirs again.
    model.hold();
    await f.json(messages(chat), "POST", { text: "first" });
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect(f.host.relayChats.has(chat)).toBe(false);
    // The body arrives now: the steer is not for a run the owner began.
    away.finish();
    expect((await away.response).status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["from the road", false]]);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done)).toEqual(["first", "from the road"]);
  }, on, alone);
}, 120_000);

test("SR-23b a message from away whose body arrives late marks the chat when it arrives: a message at home sent in the meantime did not make the run it starts the owner's", async () => {
  await fixture(async f => {
    const model = await useRouted(f, () => undefined);
    const held = await throughRelayHeld(f);
    const chat = await newChat(f);
    const away = held(chat, { text: "from the road" });
    await Bun.sleep(150);
    expect(f.host.relayChats.has(chat)).toBe(true);
    // The owner sends a message at home and it is done: the chat is theirs again.
    await f.json(messages(chat), "POST", { text: "at home" });
    await idle(f, chat, value => model.work.length === 1 && answers(value).length === 1);
    expect(f.host.relayChats.has(chat)).toBe(false);
    away.finish();
    expect((await away.response).status).toBe(202);
    // The message came now, so the chat is the relay's again, as for any message from away: the run it starts cannot use the computer.
    expect(f.host.relayChats.has(chat)).toBe(true);
    await idle(f, chat, value => model.work.length === 2 && answers(value).length === 2);
  }, on, alone);
}, 120_000);

test("SR-24 Regenerate, Try again and Branch take a steer as part of the request it was sent to: from the request's entry or the steer's, a branch holds the whole run and a rerun asks the request again", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model, "build it");
    await steer(f, chat, "make the star gold");
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    const [request, steered] = (done.blocks as any[]).map(block => block.kind).filter(kind => kind.type === "userText");
    expect([request.text, steered.text]).toEqual(["build it", "make the star gold"]);
    // The page names the entry of the nearest user message before a reply: for the run's own answer that is the steer's.
    for (const entry of [request.entry, steered.entry]) {
      const branch = await f.json<{ id: number }>(`/api/conversations/${chat}/branch`, "POST", { entry });
      const shown = await view(f, branch.id);
      expect(said(shown)).toEqual(["build it", "make the star gold"]);
      expect(answers(shown)).toEqual(["Answer 2"]);
    }
    const asked = model.routes.length;
    expect((await f.api(`/api/conversations/${chat}/rerun`, "POST", { entry: steered.entry })).status).toBe(202);
    await f.until(async () => model.routes.length, count => count > asked);
    expect(words(users(model.routes.at(-1)!).at(-1))).toBe("build it");
  }, on, alone);
}, 120_000);

test("SR-25 the guard that keeps a background summary from taking in the person's request does not take a steer for that request", async () => {
  await fixture(async f => {
    const { steerContent } = await import("../../../../../packages/agent/src/adapters/linux/steer");
    const hooks = (f.host.profile as any).extension.hooks as { handlers: { beforeCompact?: (...args: any[]) => Promise<unknown> } }[];
    const guard = hooks.map(item => item.handlers.beforeCompact).find(Boolean)!;
    const entry = (id: number, kind: string, ...model: unknown[]) => ({ id, kind, conversationId: 1, model });
    const asked = entry(1, "ox.user.input", { role: "user", content: "build it", timestamp: 1 });
    const steered = entry(4, "ox.user.steer", { role: "user", content: steerContent("make it blue"), timestamp: 4 });
    const step = entry(2, "pi.assistant", { role: "assistant", content: [{ type: "text", text: "working" }], stopReason: "stop", timestamp: 2 });
    const guarded = (kept: unknown[]) => guard({ reason: "threshold", taskId: "t", entries: [asked, step], firstKept: 3 },
      { taskId: "t", conversationId: 1, snapshot: async () => ({ compactions: [{ taskId: "t", blocking: false }] }), entries: async () => ({ items: kept, next: undefined }) }, {});
    // The part kept word for word holds the person's request: the summary goes on. It holds only a steer: the summary would take in the request, so it waits.
    expect(await guarded([asked])).toBeUndefined();
    expect(await guarded([steered])).toEqual({ decline: true });
  }, on, alone);
}, 120_000);

test("SR-26 a steer taken back while an earlier one is being handed over is not read: the Host looks at what waits again before each hand-over", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const chat = await working(f, model);
    await steer(f, chat, "first change");
    const second = await steer(f, chat, "second change");
    // Handing the first over takes a moment, and Cancel of the second lands in it.
    const real = f.host.profile.steer.bind(f.host.profile);
    let inside!: () => void, leave!: () => void;
    const entered = new Promise<void>(resolve => { inside = resolve; }), gate = new Promise<void>(resolve => { leave = resolve; });
    (f.host.profile as any).steer = async (...args: Parameters<typeof real>) => { inside(); await gate; return real(...args); };
    model.release();
    await entered;
    expect((await f.json<any>(`/api/conversations/${chat}/queued/${second.id}`, "DELETE")).text).toBe("second change");
    leave();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    expect(afterTool(model.work[1]!).map(message => words(message).split(note)[0])).toEqual(["first change"]);
  }, on, alone);
}, 120_000);

test("SR-27 a message at home that is accepted after the run was recorded makes the run the owner's: a steer from away after it waits, as for any run started at home", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    model.hold();
    const chat = await newChat(f);
    // The chat is the relay's, as after any message from the phone; the owner answers at home with a request that names itself (a reply, or an offline replay), whose acceptance clears the mark only once it is admitted.
    f.host.relayChats.add(chat);
    expect((await f.api(messages(chat), "POST", { text: "at home", requestId: crypto.randomUUID() })).status).toBe(202);
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect(f.host.relayChats.has(chat)).toBe(false);
    expect((await relay(chat, { text: "from the road", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["from the road", false]]);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done)).toEqual(["at home", "from the road"]);
  }, on, alone);
}, 120_000);

test("SR-28 a steer from away that was waiting when the chat stopped being the relay's is not read by the run: the Host looks at the chat's mark again when it hands over", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    model.hold();
    const chat = await newChat(f);
    expect((await relay(chat, { text: "start from away" })).status).toBe(202);
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    // A run that began as relay work takes a steer from away.
    expect((await relay(chat, { text: "away again", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => item.steer)).toEqual([true]);
    // The chat stops being the relay's before the round ends, as when a message at home is accepted in the meantime.
    f.host.relayChats.delete(chat);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done)).toEqual(["start from away", "away again"]);
  }, on, alone);
  // A message at home accepted since (it makes the run the owner's) and another message from away after it: the chat is the relay's again, but the run is not relay work any more.
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f);
    model.hold();
    const chat = await newChat(f);
    expect((await relay(chat, { text: "start from away" })).status).toBe(202);
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect((await relay(chat, { text: "away again", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    f.host.ownChat(chat);
    expect((await relay(chat, { text: "and once more", queue: crypto.randomUUID() })).status).toBe(202);
    expect(f.host.relayChats.has(chat)).toBe(true);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 6);
    expect(afterTool(model.work[1]!).filter(message => message.role === "user")).toEqual([]);
    expect(said(done)).toEqual(["start from away", "away again", "and once more"]);
  }, on, alone);
}, 120_000);

test("SR-29 the chat's view says a steer is for the run only while it is, and offers the run only to a device that can join it", async () => {
  // A run started at home: offered at home, not to a device away from home, which could not join it. The first run answers in words, so it never reads the steer; the queued task's run takes a tool step and is held.
  await fixture(async f => {
    const model = await useRouted(f, request => words(users(request).at(-1)) === "queued task" && !stepped(request) ? run("return \"ok\";") : undefined);
    const looking = await viewThroughRelay(f);
    const chat = await working(f, model);
    expect((await view(f, chat)).steerable).toBe(true);
    expect((await looking(chat)).steerable).toBeUndefined();
    expect((await wait(f, chat, "queued task")).response.status).toBe(202);
    expect((await steer(f, chat, "for the first run")).response.status).toBe(202);
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["queued task", false], ["for the first run", true]]);
    model.release();
    model.hold();
    // The queued task's run works now: the steer was meant for the first run, which ended without reading it, so it waits like any message.
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 2);
    expect(seen).toMatchObject({ work: 2, view: { busy: true } });
    expect((await view(f, chat)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["for the first run", false]]);
    model.release();
    await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 4);
  }, on, alone);
  // A run that began as relay work is offered to a device away from home too.
  await fixture(async f => {
    const model = await useRouted(f);
    const relay = await throughRelay(f), looking = await viewThroughRelay(f);
    model.hold();
    const chat = await newChat(f);
    expect((await relay(chat, { text: "start from away" })).status).toBe(202);
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect((await looking(chat)).steerable).toBe(true);
    model.release();
  }, on, alone);
}, 120_000);

test("SR-30 Try again after a steered run that a skill started keeps the skill: the rerun from the steer's entry is the skill's request", async () => {
  await fixture(async f => {
    const model = await useRouted(f);
    await f.host.profile.writeFile("skills/tidy/SKILL.md", "---\nname: tidy\ndescription: Tidy the notes.\n---\nTidy the notes.");
    model.hold();
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { skill: "tidy", text: "the kitchen notes" });
    const seen = await f.until(async () => ({ view: await view(f, chat), work: model.work.length }), value => value.view.busy && value.work === 1);
    expect(seen).toMatchObject({ work: 1, view: { busy: true } });
    expect((await steer(f, chat, "and the garage")).response.status).toBe(202);
    model.release();
    const done = await idle(f, chat, value => value.queued.length === 0 && model.work.length >= 2);
    const steered = (done.blocks as any[]).map(block => block.kind).filter(kind => kind.type === "userText").at(-1);
    expect(steered.text).toBe("and the garage");
    const rerun = await f.json<{ id: number }>(`/api/conversations/${chat}/rerun`, "POST", { entry: steered.entry });
    const shown = await f.until(() => view(f, rerun.id), value => (value.blocks as any[]).some(block => block.kind.type === "userText"));
    expect((shown.blocks as any[]).map(block => block.kind).find(kind => kind.type === "userText")).toMatchObject({ skill: { name: "tidy", argument: "the kitchen notes" } });
  }, on, alone);
}, 120_000);

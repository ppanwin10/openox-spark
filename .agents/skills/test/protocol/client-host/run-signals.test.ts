import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { newChat, useModel, view, working, type Model } from "./fixtures/held-model";

// Decision 0099: a long run says what it is doing and for how long, and a run that fails tells the person (RS-01–RS-07, Host). Isolated Hosts in one process with a fake
// provider as the scripted model; the Inbox is read as a client reads it.
const alone = { browser: false, name: "signals" };
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1" };
const refused = () => new Response(JSON.stringify({ error: { message: "Authentication Fails: key sk-test-abcd1234 is not valid" } }), { status: 401, headers: { "content-type": "application/json" } });
const limited = () => new Response(JSON.stringify({ error: { message: "Rate limit reached for key sk-test-abcd1234" } }), { status: 429, headers: { "content-type": "application/json" } });
const malformed = () => new Response(JSON.stringify({ error: { message: "The request was malformed near /Users/someone/secret.txt" } }), { status: 400, headers: { "content-type": "application/json" } });

const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const notices = async (f: Fixture) => (await f.json<any>("/api/notifications")).notifications as any[];
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
/** What a run's failure said to the person: the notices of this chat that are not the answer's. */
const failures = async (f: Fixture, chat: number) => (await notices(f)).filter(notice => notice.tag === `conversation-${chat}`);
const failed = async (f: Fixture, model: Model, plan: () => Response, text = "Please do the thing") => {
  model.plan = plan;
  const chat = await newChat(f);
  await f.json(messages(chat), "POST", { text });
  await idle(f, chat, value => model.requests.length >= 1 && !!value.error);
  return chat;
};
const refusedKey = { en: "Your model sign-in or key was refused. Open Models to sign in again.", "zh-Hans": "模型的登录或密钥被拒绝了。请打开“模型”重新登录。" };

test("CE-08a: a model policy notice opens the failed chat and keeps project details private, with a gate-off control", async () => {
  for (const enabled of [false, true]) await fixture(async f => {
    const model = await useModel(f);
    const refusal = "Organization Policy constraint constraints/vertexai.allowedModels violated for projects/synthetic-example";
    const chat = await failed(f, model, () => Response.json({ error: { message: refusal } }, { status: 400 }));
    const list = await f.until(() => failures(f, chat), rows => rows.length > 0);
    expect(list).toHaveLength(1);
    expect(list[0].targetUrl).toBe(`/#/c/${chat}`);
    expect(list[0].body.en).toContain(enabled ? "choose another" : "Something went wrong");
    expect(JSON.stringify(list[0])).not.toMatch(/synthetic-example|allowedModels|Organization Policy/);
    expect((await view(f, chat)).modelIssue).toBe(enabled ? "model_policy" : undefined);
    expect(model.requests).toHaveLength(1);
    if (enabled) {
      const other = await failed(f, model, () => Response.json({ error: { message: "403 Forbidden on a document" } }, { status: 403 }));
      const next = await f.until(() => failures(f, other), rows => rows.length > 0);
      expect(next).toHaveLength(1);
      expect(next[0].body.en).toContain("Something went wrong");
    }
  }, { ...on, OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: enabled ? "1" : "0" }, alone);
}, 45_000);

test("RS-01 with the gate off a chat's view has no start time, the settings no feature, and a request that fails raises no notice", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect("runStartedAt" in await view(f, chat)).toBe(false);
    expect("runSignals" in ((await f.json<any>("/api/settings")).features ?? {})).toBe(false);
    model.release();
    await idle(f, chat);
    const broken = await failed(f, model, refused);
    await Bun.sleep(300);
    expect(await failures(f, broken)).toEqual([]);
  }, { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "0" }, alone);
  // The gate needs clear status.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect("runStartedAt" in await view(f, chat)).toBe(false);
    expect("runSignals" in ((await f.json<any>("/api/settings")).features ?? {})).toBe(false);
    model.release();
  }, { OPENOX_CLEAR_STATUS: "0", OPENOX_RUN_SIGNALS: "1" }, alone);
}, 90_000);

test("RS-02 the view carries the time a request began while it works, and nothing once it has ended or been stopped", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    expect((await f.json<any>("/api/settings")).features.runSignals).toBe(true);
    const before = Date.now();
    const chat = await working(f, model);
    const during = await view(f, chat);
    expect(during.runStartedAt).toBeGreaterThanOrEqual(before);
    expect(during.runStartedAt).toBeLessThanOrEqual(Date.now());
    // It stays the same request's start while it goes on.
    await Bun.sleep(150);
    expect((await view(f, chat)).runStartedAt).toBe(during.runStartedAt);
    model.release();
    expect("runStartedAt" in await idle(f, chat)).toBe(false);
    // A stopped one leaves none either, and the next request has its own.
    const second = await working(f, model, "again");
    const started = (await view(f, second)).runStartedAt;
    expect(typeof started).toBe("number");
    await f.json(`/api/conversations/${second}/stop`, "POST");
    expect("runStartedAt" in await idle(f, second)).toBe(false);
    model.hold();
    await f.json(messages(second), "POST", { text: "and once more" });
    const next = await f.until(() => view(f, second), value => value.busy && typeof value.runStartedAt === "number");
    expect(next.runStartedAt).toBeGreaterThan(started);
    model.release();
  }, on, alone);
}, 90_000);

test("RS-03 a request that fails because its key was refused raises one notice, with the chat's title and a plain sentence in both languages, and none of the provider's words", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await failed(f, model, refused);
    const [notice, ...rest] = await f.until(() => failures(f, chat), list => list.length > 0);
    expect(rest).toEqual([]);
    expect(notice.title).toEqual({ en: "Please do the thing", "zh-Hans": "Please do the thing" });
    expect(notice.body).toEqual(refusedKey);
    expect(notice.targetUrl).toBe(`/#/c/${chat}`);
    expect(notice.readAt).toBeNull();
    expect(JSON.stringify(notice)).not.toMatch(/Authentication|sk-test|not valid/i);
    // One notice for one failed request, however long the Host goes on.
    await Bun.sleep(400);
    expect(await failures(f, chat)).toHaveLength(1);
    // The next failed request is its own notice.
    await f.json(messages(chat), "POST", { text: "Try once more" });
    const both = await f.until(() => failures(f, chat), list => list.length === 2);
    expect(both).toHaveLength(2);
    expect(new Set(both.map(entry => entry.id)).size).toBe(2);
  }, on, alone);
}, 90_000);

test("RS-04 the other causes have their own sentences: a limit, a server that cannot be reached, and anything else, with none of the provider's words", async () => {
  const causes: [string, () => Response, { en: string; "zh-Hans": string }][] = [
    ["limit", limited, { en: "The model is over its limit or busy.", "zh-Hans": "模型已超出用量上限，或正忙。" }],
    ["unreachable", () => { throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:1"); }, { en: "Couldn't reach the model.", "zh-Hans": "连不上模型。" }],
    ["anything else", malformed, { en: "Something went wrong. Open the chat to see what.", "zh-Hans": "出了点问题。请打开对话查看。" }],
  ];
  for (const [name, plan, body] of causes) {
    await fixture(async f => {
      const model = await useModel(f);
      const chat = await failed(f, model, plan);
      const [notice] = await f.until(() => failures(f, chat), list => list.length > 0);
      expect([name, notice.body]).toEqual([name, body]);
      expect(JSON.stringify(notice)).not.toMatch(/sk-test|ECONNREFUSED|Rate limit|malformed|secret\.txt/i);
    }, on, alone);
  }
}, 240_000);

test("RS-05 a stop, a completed request and a temporary chat raise no failure notice", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    // A stop is the person's own doing.
    const stopped = await working(f, model);
    model.plan = refused;
    await f.json(`/api/conversations/${stopped}/stop`, "POST");
    await idle(f, stopped);
    await Bun.sleep(400);
    expect(await failures(f, stopped)).toEqual([]);
    // A request that completed raises the finished notice, not a failure.
    model.release();
    model.plan = undefined;
    const done = await newChat(f);
    await f.json(messages(done), "POST", { text: "Say hello" });
    const [notice] = await f.until(() => failures(f, done), list => list.length > 0);
    expect(notice.body.en).toBe("Answer 2");
    expect(JSON.stringify(notice)).not.toMatch(/sign-in|limit|reach|went wrong/i);
    // A temporary chat is not kept, so nothing about it is told.
    model.plan = refused;
    const temporary = (await f.json<any>("/api/conversations", "POST", { temporary: true })).id as number;
    await f.json(messages(temporary), "POST", { text: "A private one" });
    await idle(f, temporary, value => !!value.error);
    await Bun.sleep(400);
    expect(await failures(f, temporary)).toEqual([]);
  }, on, alone);
}, 120_000);

test("RS-06 a schedule's run that fails raises no failure notice: the Scheduled page and the Daily note's own retries are where that is told", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = refused;
    const turned = await f.json<any>("/api/routines/morning-note", "PUT", { enabled: true, time: "07:30", city: "Portland", language: "en" });
    await f.json("/api/routines/morning-note/run", "POST", {});
    await f.until(async () => (await f.json<any>("/api/routines")).routines[0], note => !!note.lastOutcome);
    await Bun.sleep(400);
    expect((await notices(f)).filter(notice => JSON.stringify(notice.body).includes("sign-in or key"))).toEqual([]);
    expect(await failures(f, turned.conversationId)).toEqual([]);
  }, { ...on, OPENOX_PROACTIVE_MESSAGES: "1", OPENOX_ROUTINE_RETRY_MS: "150", OPENOX_ROUTINE_PATIENCE_MS: "2500" }, alone);
}, 90_000);

test("RS-07 the Main chat's failure is titled by the request, as a finish is", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = refused;
    const main = (await f.json<any>("/api/conversations/main", "POST", {})).id as number;
    await f.json(messages(main), "POST", { text: "What is on my calendar today?" });
    const [notice] = await f.until(() => failures(f, main), list => list.length > 0);
    expect(notice.title).toEqual({ en: "What is on my calendar today?", "zh-Hans": "What is on my calendar today?" });
    expect(notice.body).toEqual(refusedKey);
    expect(notice.targetUrl).toBe(`/#/c/${main}`);
  }, on, alone);
}, 90_000);

test("RS-08 a follow-through's own final step that fails raises no second notice (the follow-through tells of it), and the turn an answer to a waiting card starts still does", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = refused;
    const host = f.host as any;
    const chat = await newChat(f);
    // What the follow-through's final step is: a scheduled run in the person's chat with the person's rules, as the Host starts it for the schedule engine.
    const step = await host.submitTask(false, chat, "Send the prompt", [], { continuation: true }, crypto.randomUUID(), undefined, undefined, undefined, { trusted: true, title: "Wait for the build" });
    expect(step.outcome).toBe("failed");
    await Bun.sleep(400);
    expect(await failures(f, chat)).toEqual([]);
    expect(host.personal.size).toBe(0);
    // The turn that carries on the person's answer to a card is theirs.
    const other = await newChat(f);
    host.handoffAnswered(other, "Yes, go ahead", "Allow the purchase?");
    const [notice] = await f.until(() => failures(f, other), list => list.length > 0);
    expect(notice.title.en).toBe("Allow the purchase?");
    expect(notice.body).toEqual(refusedKey);
  }, on, alone);
}, 90_000);

test("RS-09 a sign-in that could not be refreshed is told as a refused sign-in, not as something that went wrong", async () => {
  const grant = (message: string) => () => new Response(JSON.stringify({ error: { message } }), { status: 400, headers: { "content-type": "application/json" } });
  for (const message of ["OpenAI Codex token refresh failed (400): invalid_grant", "Anthropic token refresh request failed: invalid_token", "The token expired. Please sign in again."]) {
    await fixture(async f => {
      const model = await useModel(f);
      const chat = await failed(f, model, grant(message));
      const [notice] = await f.until(() => failures(f, chat), list => list.length > 0);
      expect([message, notice.body]).toEqual([message, refusedKey]);
      expect(JSON.stringify(notice)).not.toMatch(/invalid_grant|invalid_token|Codex|Anthropic|expired/i);
    }, on, alone);
  }
}, 240_000);

test("RS-10 a start that is refused leaves nothing behind: the request is not kept as the person's", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const personal = (f.host as any).personal as Set<string>;
    const chat = await working(f, model);
    expect(personal.size).toBe(1);
    // A second start in a working chat is refused, as the queue's retries and a message sent in the same moment are.
    for (let tries = 0; tries < 3; tries++) await expect(f.host.submit(chat, "again")).rejects.toThrow();
    expect(personal.size).toBe(1);
    model.release();
    await idle(f, chat);
    expect(personal.size).toBe(0);
  }, on, alone);
}, 90_000);

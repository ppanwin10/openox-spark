import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions, modelServer, openai, tokens, type Hit } from "./fixtures/provider-fakes";

// Decision 0090, slice C (each connection's status, label and plan on the Host, MC-16–MC-18, MC-20–MC-22): isolated Hosts in one process with fake providers and fake model servers.
// A status comes only from evidence: a reply that completed or was refused, Check now, or a server that answers or does not.
const on = { OPENOX_MODEL_CHOICE: "1", OPENOX_CONNECTION_CHECK_MS: "5" };
const alone = { browser: false, name: "status" };
const anthropicList = "https://api.anthropic.com/v1/models";
const deepseek = { list: "https://api.deepseek.com/models", chat: "https://api.deepseek.com/chat/completions" };

const key = async (f: Fixture, id: string, value = "sk-test-abcd1234") => expect((await f.api(`/api/settings/providers/${id}/key`, "PUT", { key: value })).status).toBe(200);
const settings = (f: Fixture) => f.json<any>("/api/settings");
const providerOf = (payload: any, id: string) => payload.providers.find((entry: any) => entry.id === id);
const check = (f: Fixture, id: string) => f.json<any>(`/api/settings/connections/${encodeURIComponent(id)}/check`, "POST", {});
const wait = () => Bun.sleep(25);
const say = async (f: Fixture, provider: string, modelId: string) => {
  const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider, modelId } });
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
  await f.until(() => f.json<any>(`/api/conversations/${id}`), view => !view.busy);
  return id;
};
const statusAfter = async (f: Fixture, id: string, state: string) => {
  const entry = providerOf(await f.until(() => settings(f), payload => providerOf(payload, id).status?.state === state), id);
  expect(entry.status?.state).toBe(state);
  return entry.status as { state: string; at: number };
};
/** A ChatGPT access token whose claims say who and what plan, as a JWT without a real signature. */
const jwt = (claims: object) => `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

test("MC-01b with the gate off a provider carries no status, label or plan and the check route is not there", async () => {
  await fixture(async f => {
    await key(f, "anthropic");
    const entry = providerOf(await settings(f), "anthropic");
    expect(entry.configured).toBe(true);
    for (const field of ["status", "label", "plan", "checkable"]) expect(field in entry).toBe(false);
    expect((await f.api("/api/settings/connections/anthropic/check", "POST", {})).status).toBe(404);
  }, { OPENOX_MODEL_CHOICE: "0" }, alone);
}, 60_000);

test("MC-16 Check now asks a key's provider for its model list and nothing else: Working with the time, Key refused, Can't reach; the other connections do not change", async () => {
  await fixture(async f => {
    await key(f, "anthropic"); await key(f, "deepseek");
    let answer = () => Response.json({ data: [{ id: "claude-x", type: "model" }] });
    f.on(anthropicList, () => answer());
    expect(providerOf(await settings(f), "anthropic").status).toBeUndefined();
    const events: string[] = [];
    f.host.subscribe(event => { events.push(event.type); });
    const before = Date.now();
    const working = await check(f, "anthropic");
    expect(working.status).toMatchObject({ state: "working" });
    // Open pages hear of the change and read it again.
    expect(events).toContain("settings");
    expect(working.status.at).toBeGreaterThanOrEqual(before);
    expect(f.hits.find(hit => hit.url === anthropicList)!.headers.get("x-api-key")).toBe("sk-test-abcd1234");
    expect(f.hits.find(hit => hit.url === anthropicList)!.headers.get("anthropic-version")).toBe("2023-06-01");
    // Each answer is read from a Working start, so each is a real change. A bad key gets 401 or 403, from Google and xAI a 400.
    for (const [status, state] of [[503, "unreachable"], [401, "keyRefused"], [403, "keyRefused"], [400, "keyRefused"], [402, "limit"], [429, "limit"]] as const) {
      answer = () => Response.json({ data: [] });
      await wait();
      expect((await check(f, "anthropic")).status).toMatchObject({ state: "working" });
      answer = () => Response.json({ error: { message: "no" } }, { status });
      await wait();
      expect((await check(f, "anthropic")).status).toMatchObject({ state });
    }
    answer = () => { throw new TypeError("fetch failed"); };
    await wait();
    expect((await check(f, "anthropic")).status).toMatchObject({ state: "unreachable" });
    // Another key is untouched, and the only requests made were the list requests: never a model call.
    expect(providerOf(await settings(f), "deepseek").status).toBeUndefined();
    expect(f.hits.every(hit => hit.url === anthropicList)).toBe(true);
  }, on, alone);
}, 90_000);

test("MC-16b a second press inside the interval asks nothing new and returns what is known; an unknown or unsupported connection is refused", async () => {
  await fixture(async f => {
    await key(f, "anthropic");
    f.on(anthropicList, () => Response.json({ data: [] }));
    const first = await check(f, "anthropic"), second = await check(f, "anthropic");
    expect(second.status).toEqual(first.status);
    expect(f.hits.filter(hit => hit.url === anthropicList).length).toBe(1);
    expect((await f.api("/api/settings/connections/nothing-here/check", "POST", {})).status).toBe(404);
    // Nothing held, nothing to check.
    expect((await f.api("/api/settings/connections/openai/check", "POST", {})).status).toBe(400);
  }, { OPENOX_MODEL_CHOICE: "1", OPENOX_CONNECTION_CHECK_MS: "60000" }, alone);
}, 60_000);

test("MC-16c Check now makes each kind of provider's own request, and none where it could not tell a good key from a bad one", async () => {
  const secret = "sk-test-abcd1234";
  const asks: { id: string; url: string; query?: string; header: string; value: string }[] = [
    { id: "anthropic", url: "https://api.anthropic.com/v1/models", header: "x-api-key", value: secret },
    { id: "deepseek", url: deepseek.list, header: "authorization", value: `Bearer ${secret}` },
    { id: "openai", url: "https://api.openai.com/v1/models", header: "authorization", value: `Bearer ${secret}` },
    { id: "google", url: "https://generativelanguage.googleapis.com/v1beta/models", query: "?pageSize=1", header: "x-goog-api-key", value: secret },
    { id: "mistral", url: "https://api.mistral.ai/v1/models", header: "authorization", value: `Bearer ${secret}` },
    // OpenRouter's model list is public, so its own key request is the one that can refuse a bad key.
    { id: "openrouter", url: "https://openrouter.ai/api/v1/key", header: "authorization", value: `Bearer ${secret}` },
  ];
  await fixture(async f => {
    expect(providerOf(await settings(f), "anthropic").checkable).toBeUndefined();
    for (const ask of asks) {
      f.on(ask.url, () => Response.json({ data: [] }));
      await key(f, ask.id, secret);
      expect(providerOf(await settings(f), ask.id).checkable).toBe(true);
      expect((await check(f, ask.id)).status).toMatchObject({ state: "working" });
      const hit = f.hits.at(-1)!;
      expect(hit.url).toBe(`${ask.url}${ask.query ?? ""}`);
      expect(hit.method).toBe("GET");
      expect(hit.headers.get(ask.header)).toBe(ask.value);
    }
    // Lists that answer without a key (found by asking each with none) and lookalike APIs whose own header is not known have no check.
    const before = f.hits.length;
    for (const id of ["vercel-ai-gateway", "nvidia", "huggingface", "fireworks", "minimax"]) {
      await key(f, id, secret);
      expect(providerOf(await settings(f), id).configured).toBe(true);
      expect(providerOf(await settings(f), id).checkable).toBeUndefined();
      expect((await f.api(`/api/settings/connections/${id}/check`, "POST", {})).status).toBe(400);
    }
    expect(f.hits.length).toBe(before);
  }, on, alone);
}, 90_000);

test("MC-17 a reply the provider refuses marks the key refused and one that completes marks it working again; a limit says so", async () => {
  await fixture(async f => {
    await key(f, "deepseek");
    const model = providerOf(await settings(f), "deepseek").models[0].id as string;
    let answer: () => Response = () => new Response(JSON.stringify({ error: { message: "Authentication Fails, Your api key is invalid", type: "authentication_error" } }), { status: 401, headers: { "content-type": "application/json" } });
    f.on(deepseek.chat, () => answer());
    expect(providerOf(await settings(f), "deepseek").status).toBeUndefined();
    const events: string[] = [];
    f.host.subscribe(event => { events.push(event.type); });
    await say(f, "deepseek", model);
    expect(await statusAfter(f, "deepseek", "keyRefused")).toMatchObject({ state: "keyRefused" });
    // Open pages hear of the change and read it again.
    expect(events).toContain("settings");
    answer = () => completions("Hello");
    await say(f, "deepseek", model);
    expect((await statusAfter(f, "deepseek", "working")).at).toBeGreaterThan(0);
    for (const status of [429, 402]) {
      answer = () => new Response(JSON.stringify({ error: { message: status === 429 ? "Rate limit reached for requests" : "Insufficient Balance", type: "invalid_request_error" } }), { status, headers: { "content-type": "application/json" } });
      await say(f, "deepseek", model);
      expect(await statusAfter(f, "deepseek", "limit")).toMatchObject({ state: "limit" });
      answer = () => completions("Hello again");
      await say(f, "deepseek", model);
      await statusAfter(f, "deepseek", "working");
    }
  }, on, alone);
}, 180_000);

test("MC-17b a reply that cannot reach the provider says so, and one the person stops says nothing about the key", async () => {
  await fixture(async f => {
    await key(f, "deepseek");
    const model = providerOf(await settings(f), "deepseek").models[0].id as string;
    let answer: (hit: Hit) => Response = () => { throw new TypeError("fetch failed"); };
    f.on(deepseek.chat, hit => answer(hit));
    await say(f, "deepseek", model);
    expect(await statusAfter(f, "deepseek", "unreachable")).toMatchObject({ state: "unreachable" });
    answer = () => new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } });
    await say(f, "deepseek", model);
    await statusAfter(f, "deepseek", "keyRefused");
    // A reply that is stopped says nothing: the refusal stands. The stream stays open until the stop closes the connection, as a real provider's would.
    answer = hit => new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(chunk({ role: "assistant", content: "Working" })));
      hit.signal.addEventListener("abort", () => controller.error(new DOMException("The operation was aborted.", "AbortError")), { once: true });
    } }), { headers: { "content-type": "text/event-stream" } });
    const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider: "deepseek", modelId: model } });
    const asked = f.hits.filter(hit => hit.url === deepseek.chat).length;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "take your time" });
    await f.until(async () => f.hits.filter(hit => hit.url === deepseek.chat).length, count => count > asked);
    expect((await f.json<any>(`/api/conversations/${id}/stop`, "POST", {})).wasRunning).toBe(true);
    await f.until(() => f.json<any>(`/api/conversations/${id}`), view => !view.busy);
    await Bun.sleep(100);
    expect(providerOf(await settings(f), "deepseek").status).toMatchObject({ state: "keyRefused" });
  }, on, alone);
}, 120_000);

test("MC-18 a model server that is stopped reads Server not running, and Working once it answers again, by the page, Check now and a reply alike", async () => {
  const server = modelServer(["llama3.2:latest"]), port = server.port!;
  let again: ReturnType<typeof modelServer> | undefined;
  try {
    await fixture(async f => {
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${port}/v1`, name: "Ollama" })).paired.id as string;
      const state = async () => providerOf(await settings(f), machine).status?.state;
      expect(await state()).toBeUndefined();
      expect((await check(f, machine)).status).toMatchObject({ state: "working" });
      // Each way of finding out starts from the other state, so each is a real change: the list of servers the page reads when it opens...
      server.stop(true);
      await wait();
      await f.json("/api/settings/models");
      expect(await state()).toBe("serverDown");
      again = modelServer(["llama3.2:latest"], undefined, port);
      await f.json("/api/settings/models");
      expect(await state()).toBe("working");
      // ...Check now...
      again.stop(true);
      await wait();
      expect((await check(f, machine)).status).toMatchObject({ state: "serverDown" });
      // ...and a reply.
      again = modelServer(["llama3.2:latest"], undefined, port);
      await say(f, machine, "llama3.2:latest");
      expect(await statusAfter(f, machine, "working")).toMatchObject({ state: "working" });
      again.stop(true);
      await wait();
      await say(f, machine, "llama3.2:latest");
      expect(await statusAfter(f, machine, "serverDown")).toMatchObject({ state: "serverDown" });
    }, on, alone);
  } finally { server.stop(true); again?.stop(true); }
}, 90_000);

test("MC-19 OpenRouter's key request also reports its plan and what it knows of use and limits, only as reported; a failed read keeps the last report and says it is out of date", async () => {
  const url = "https://openrouter.ai/api/v1/key", secret = "sk-or-v1-fixture-9f3a";
  // What OpenRouter answers carries more than is kept: the key's own label and the account and workspace it belongs to must never reach a page.
  const info = (data: object) => Response.json({ data: { label: "sk-or-v1-au7...890", creator_user_id: "user_2dHFtVWx2n56w6HkM0000000000", workspace_id: "0df9e665-d932-5740-b2c7-b52af166bc11", ...data } });
  const full = { is_free_tier: false, limit: 100, limit_remaining: 74.5, limit_reset: "monthly", usage: 25.5, usage_daily: 1.25, usage_weekly: 5, usage_monthly: 20.25,
    free_model_daily_requests: { limit: 50, remaining: 38, used: 12 } };
  const reports = async (f: Fixture) => (await f.json<any>("/api/settings/usage?period=all")).reported as any[];
  await fixture(async f => {
    let answer: () => Response = () => info(full);
    f.on(url, () => answer());
    await key(f, "openrouter", secret);
    await key(f, "deepseek");
    expect(await reports(f)).toEqual([]);
    expect(providerOf(await settings(f), "openrouter").plan).toBeUndefined();
    expect(providerOf(await settings(f), "openrouter").reports).toBe(true);
    expect(providerOf(await settings(f), "deepseek").reports).toBeUndefined();
    await check(f, "openrouter");
    const [first] = await reports(f);
    expect(first).toEqual({ id: "openrouter", at: expect.any(Number), plan: "Paid", monthUsd: 20.25, limitUsd: 100, leftUsd: 74.5, resets: "monthly", free: { left: 38, limit: 50 } });
    expect(providerOf(await settings(f), "openrouter").plan).toBe("Paid");
    // Fewer fields: a missing or unusable one is absent, never zero.
    answer = () => info({ is_free_tier: true, limit: null, limit_remaining: "lots", limit_reset: "yearly", usage_monthly: null, free_model_daily_requests: { limit: 50 } });
    await wait();
    await check(f, "openrouter");
    const [fewer] = await reports(f);
    expect(fewer).toEqual({ id: "openrouter", at: expect.any(Number), plan: "Free" });
    expect(providerOf(await settings(f), "openrouter").plan).toBe("Free");
    // A read that fails keeps the last report with its own time and says it could not refresh; the connection's state says what the failure was:
    // a 500 or no answer can't be reached, a 200 nobody can read still means the key was accepted. Each starts from a read that worked, which clears the note.
    for (const [bad, state] of [[() => new Response("overloaded", { status: 500 }), "unreachable"], [() => new Response("<html>not json</html>", { status: 200 }), "working"],
      [(): Response => { throw new TypeError("fetch failed"); }, "unreachable"]] as const) {
      answer = () => info(full);
      await wait();
      await check(f, "openrouter");
      const [good] = await reports(f);
      expect(good.stale).toBeUndefined();
      answer = bad;
      await wait();
      await check(f, "openrouter");
      expect(await reports(f)).toEqual([{ ...good, stale: true }]);
      expect(providerOf(await settings(f), "openrouter").status).toMatchObject({ state });
    }
    expect(providerOf(await settings(f), "openrouter").plan).toBe("Paid");
    answer = () => info(full);
    await wait();
    await check(f, "openrouter");
    // Never the label, the account, the workspace or the key.
    const text = JSON.stringify([await reports(f), await settings(f)]);
    for (const hidden of ["sk-or-v1-au7", "user_2dHFtVW", "0df9e665", secret]) expect(text).not.toContain(hidden);
    // A replaced or a removed key starts again from nothing.
    await key(f, "openrouter", "sk-or-v1-fixture-other");
    expect(await reports(f)).toEqual([]);
    expect(providerOf(await settings(f), "openrouter").plan).toBeUndefined();
    await wait();
    await check(f, "openrouter");
    expect(await reports(f)).toHaveLength(1);
    expect((await f.api("/api/settings/providers/openrouter/key", "DELETE")).status).toBe(200);
    expect(await reports(f)).toEqual([]);
  }, { ...on, OPENOX_MODEL_USAGE: "1" }, alone);
  // With the gate off nothing is read or reported.
  await fixture(async f => {
    await key(f, "openrouter", secret);
    expect((await f.api("/api/settings/connections/openrouter/check", "POST", {})).status).toBe(404);
    expect(await reports(f)).toEqual([]);
    expect("reports" in providerOf(await settings(f), "openrouter")).toBe(false);
  }, { OPENOX_MODEL_CHOICE: "0", OPENOX_MODEL_USAGE: "1" }, alone);
}, 120_000);

test("MC-20 ChatGPT's plan and a masked label show only when the token carries them", async () => {
  const signIn = async (f: Fixture, access: string) => {
    f.on(openai.token, () => tokens(access, "refresh-1"));
    const started = await f.json<any>("/api/settings/providers/openai/sign-in", "POST", {});
    await f.browse(started.authUrl);
    expect((await f.until(() => f.json<any>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting")).state).toBe("signedIn");
  };
  await fixture(async f => {
    await signIn(f, jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" }, "https://api.openai.com/profile": { email: "pat.lee@example.com" } }));
    const payload = await settings(f), entry = providerOf(payload, "openai");
    expect(entry.account).toBe("signedIn");
    expect(entry.plan).toBe("Plus");
    expect(entry.label).toBe("p•••@example.com");
    expect(JSON.stringify(payload)).not.toContain("pat.lee");
    // An account has no key to check: Check now is for keys and servers, and the token is never sent anywhere.
    expect("checkable" in entry).toBe(false);
    const hits = f.hits.length;
    const refused = await f.api("/api/settings/connections/openai/check", "POST", {});
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("keys and servers");
    expect(f.hits.length).toBe(hits);
    f.host.providers.markSignInAgain("openai");
    expect(providerOf(await settings(f), "openai").account).toBe("signInAgain");
    // Signing out takes what was known with it.
    f.host.providers.setStatus("openai", "limit");
    expect(providerOf(await settings(f), "openai").status).toMatchObject({ state: "limit" });
    f.on(openai.revoke, () => new Response(null, { status: 200 }));
    expect((await f.api("/api/settings/providers/openai/account", "DELETE")).status).toBe(200);
    expect("status" in providerOf(await settings(f), "openai")).toBe(false);
  }, on, alone);
  await fixture(async f => {
    await signIn(f, "access-without-claims");
    const entry = providerOf(await settings(f), "openai");
    expect(entry.account).toBe("signedIn");
    for (const field of ["plan", "label"]) expect(field in entry).toBe(false);
  }, on, alone);
  // The standard top-level email claim also counts; without a plan claim there is no plan.
  await fixture(async f => {
    await signIn(f, jwt({ email: "sam@example.org" }));
    const entry = providerOf(await settings(f), "openai");
    expect(entry.label).toBe("s•••@example.org");
    expect("plan" in entry).toBe(false);
  }, on, alone);
}, 120_000);

test("MC-21 and MC-22 a saved key never used or checked is Not checked yet, a used one is Working until a restart; a key shows only its last four characters and no payload holds a key or token", async () => {
  await fixture(async f => {
    await key(f, "deepseek", "sk-fixture-secret-9f3a");
    const model = providerOf(await settings(f), "deepseek").models[0].id as string;
    f.on(deepseek.chat, () => completions("Hello"));
    let entry = providerOf(await settings(f), "deepseek");
    expect(entry.status).toBeUndefined();
    expect(entry.label).toBe("…9f3a");
    await say(f, "deepseek", model);
    expect((await statusAfter(f, "deepseek", "working")).state).toBe("working");
    // A replaced key starts again from Not checked yet.
    await key(f, "deepseek", "sk-fixture-other-7c1d");
    entry = providerOf(await settings(f), "deepseek");
    expect(entry.status).toBeUndefined();
    expect(entry.label).toBe("…7c1d");
    await key(f, "deepseek", "sk-fixture-secret-9f3a");
    await say(f, "deepseek", model);
    await statusAfter(f, "deepseek", "working");
    // A removed key takes its status with it.
    expect((await f.api("/api/settings/providers/deepseek/key", "DELETE")).status).toBe(200);
    expect("status" in providerOf(await settings(f), "deepseek")).toBe(false);
    await key(f, "deepseek", "sk-fixture-secret-9f3a");
    await f.restart();
    entry = providerOf(await settings(f), "deepseek");
    expect(entry.status).toBeUndefined();
    expect(entry.label).toBe("…9f3a");
    const text = JSON.stringify(await settings(f)) + JSON.stringify(await f.json("/api/settings/models"));
    for (const secret of ["sk-fixture-secret", "9f3a-", "secret-9f3a"]) expect(text).not.toContain(secret);
  }, on, alone);
}, 120_000);

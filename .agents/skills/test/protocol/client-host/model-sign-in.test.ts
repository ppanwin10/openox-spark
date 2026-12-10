import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";

type Hit = { method: string; url: string; headers: Headers; body: string };
type Handler = (hit: Hit) => Response | Promise<Response>;
type SignIn = { session: string; provider: string; state: "waiting" | "signedIn" | "failed" | "cancelled"; authUrl: string | null; opened: boolean; needsCode: boolean;
  code?: string; reason?: string; replaces?: "key" | null };
type Fixture = {
  host: Host; hits: Hit[]; opened: string[];
  on(url: string, handler: Handler): void;
  api(path: string, method?: string, body?: unknown, token?: string): Promise<Response>;
  json<T = any>(path: string, method?: string, body?: unknown, token?: string): Promise<T>;
  second(): Promise<string>;
  browse(link: string, extra?: Record<string, string>): Promise<Response>;
  until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T>;
  signIn(provider: string): Promise<SignIn>;
  finish(started: SignIn): Promise<SignIn>;
  turn(provider: string, modelId: string, text?: string): Promise<{ id: number; error: string | null }>;
  everything(ids: number[]): Promise<string>;
};

const native = globalThis.fetch;
const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const completions = (text: string) => new Response(chunk({ role: "assistant", content: text }) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const responses = (text: string) => {
  const message = (status: string) => ({ type: "message", id: "msg_1", status, role: "assistant", content: status === "completed" ? [{ type: "output_text", text, annotations: [] }] : [] });
  const events = [
    { type: "response.created", response: { id: "resp_1", object: "response", status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: message("in_progress") },
    { type: "response.content_part.added", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
    { type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: text },
    { type: "response.output_text.done", item_id: "msg_1", output_index: 0, content_index: 0, text },
    { type: "response.content_part.done", item_id: "msg_1", output_index: 0, content_index: 0, part: { type: "output_text", text, annotations: [] } },
    { type: "response.output_item.done", output_index: 0, item: message("completed") },
    { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: [message("completed")],
      usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};
const form = (body: string) => Object.fromEntries(new URLSearchParams(body));
const challenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

const openrouter = { auth: "https://openrouter.ai/auth", keys: "https://openrouter.ai/api/v1/auth/keys", chat: "https://openrouter.ai/api/v1/chat/completions", key: "sk-or-v1-FIXTURE-KEY" };
const openai = { authorize: "https://auth.openai.com/api/accounts/authorize", token: "https://auth.openai.com/api/accounts/oauth/token",
  configuration: "https://auth.openai.com/.well-known/openid-configuration", revoke: "https://auth.openai.com/oauth/revoke", responses: "https://api.openai.com/v1/responses" };
const scope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const tokens = (access: string, refresh: string, expiresIn = 3600, granted = scope) => Response.json({ access_token: access, refresh_token: refresh, id_token: "id.token.fixture", scope: granted, expires_in: expiresIn, token_type: "Bearer" });
const google = "https://generativelanguage.googleapis.com/v1beta/models";

async function fixture(gate: boolean, work: (fixture: Fixture) => Promise<void>, extra: Record<string, string> = {}) {
  const env: Record<string, string> = { OPENOX_PROVIDER_SIGNIN: gate ? "1" : "0", OPENOX_VERTEX_ADC: "0", OPENOX_MEDIA_URL: "http://local-media.invalid",
    OPENOX_SIGNIN_RETRY_MS: "5", ...extra };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const handlers = new Map<string, Handler>(), hits: Hit[] = [], opened: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input instanceof Request ? input.clone() : String(input instanceof URL ? input.href : input), init);
    const url = new URL(request.url);
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    const hit: Hit = { method: request.method, url: url.href, headers: request.headers, body: await request.text() };
    hits.push(hit);
    const handler = handlers.get(`${url.origin}${url.pathname}`);
    if (!handler) throw new Error(`Unplanned test request: ${url.origin}${url.pathname}`);
    return handler(hit);
  }, { preconnect: native.preconnect });
  const data = await mkdtemp(join(tmpdir(), "ox-model-sign-in-"));
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    host = await Host.open({ data, hostID: "Sign-in fixture", version: "fixture", quiet: true });
    host.openURL = async url => { opened.push(url); };
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const opened_ = host, base = `http://127.0.0.1:${server.port}`, { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown, as = token) => native(`${base}${path}`, { method,
      headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = async <T,>(path: string, method = "GET", body?: unknown, as = token) => {
      const response = await api(path, method, body, as);
      if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}: ${await response.text()}`);
      return await response.json() as T;
    };
    const until = async <T,>(read: () => Promise<T>, done: (value: T) => boolean) => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const value = await read();
        if (done(value) || Date.now() > deadline) return value;
        await Bun.sleep(25);
      }
    };
    const browse = (link: string, more: Record<string, string> = {}) => {
      const page = new URL(link);
      if (page.hostname === "openrouter.ai") return native(`${page.searchParams.get("callback_url")}?${new URLSearchParams({ code: "OR-CODE", ...more })}`);
      const query = { code: "GPT-CODE", state: page.searchParams.get("state") ?? "", client_id: "client_issued_1", ...more };
      return native(`${page.searchParams.get("redirect_uri")}?${new URLSearchParams(query)}`);
    };
    const signIn = (provider: string) => json<SignIn>(`/api/settings/providers/${provider}/sign-in`, "POST", {});
    const view = (started: SignIn) => json<SignIn>(`/api/settings/providers/sign-in/${started.session}`);
    const settle = async (id: number) => until(() => json<{ busy: boolean; error?: string | null; pendingPrompt?: unknown }>(`/api/conversations/${id}`), value => !value.busy && !value.pendingPrompt);
    await work({
      host: opened_, hits, opened, on: (url, handler) => { handlers.set(url, handler); }, api, json, until, browse, signIn,
      second: async () => (await opened_.devices.add("Second device", "cli")).token,
      finish: async started => { await browse(started.authUrl!); return until(() => view(started), value => value.state !== "waiting"); },
      turn: async (provider, modelId, text = "hello") => {
        const { id } = await json<{ id: number }>("/api/conversations", "POST", { model: { provider, modelId } });
        await json(`/api/conversations/${id}/messages`, "POST", { text });
        const done = await settle(id);
        return { id, error: done.error ?? null };
      },
      everything: async ids => [JSON.stringify(await json("/api/settings")), JSON.stringify(await json("/api/settings/models")),
        ...await Promise.all(ids.map(async id => JSON.stringify(await json(`/api/conversations/${id}`)))), JSON.stringify(opened_.logs.snapshot())].join("\n"),
    });
  } finally {
    server?.stop(true); await host?.close(); globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const orKeys = (f: Fixture, exchanges: any[] = []) => f.on(openrouter.keys, hit => { exchanges.push(JSON.parse(hit.body)); return Response.json({ key: openrouter.key }); });
const provider = async (f: Fixture, id: string) => (await f.json<{ providers: any[] }>("/api/settings")).providers.find(entry => entry.id === id);
const modelFor = (row: { models: { id: string; api: string }[] }, api: "openai-completions" | "openai-responses") => row.models.find(model => model.api === api)!.id;
const chatgpt = (f: Fixture, access = "access-1", refresh = "refresh-1", expiresIn = 3600, exchanges: Record<string, string>[] = []) => f.on(openai.token, hit => {
  const body = form(hit.body); exchanges.push(body);
  return tokens(body.grant_type === "refresh_token" ? "access-2" : access, body.grant_type === "refresh_token" ? "refresh-2" : refresh, body.grant_type === "refresh_token" ? 3600 : expiresIn);
});

// Packet A: Host-only sign-in, tokens, refresh, sign-out and secrets (decision 0089).
test("MS-01 gate off: no sign-in fields, and every new route answers 404", async () => {
  await fixture(false, async f => {
    const settings = await f.json<any>("/api/settings");
    expect(settings.providerSignIn).toBeUndefined();
    expect(settings.providers.some((entry: any) => "account" in entry || "signIn" in entry)).toBe(false);
    for (const [method, path] of [["POST", "/api/settings/providers/openrouter/sign-in"], ["GET", "/api/settings/providers/sign-in/x"], ["POST", "/api/settings/providers/sign-in/x/code"],
      ["DELETE", "/api/settings/providers/sign-in/x"], ["DELETE", "/api/settings/providers/openai/account"], ["GET", "/api/settings/local-servers"]] as const) {
      expect((await f.api(path, method, method === "POST" ? {} : undefined)).status).toBe(404);
    }
    expect((await f.api("/api/settings/providers/google/key", "PUT", { key: "AIzaFixtureKey" })).status).toBe(200);
    expect(f.hits).toEqual([]);
  });
}, 30_000);

test("MS-02 OpenRouter: the Host opens the sign-in page, finishes on the callback and keeps an account that a turn then uses", async () => {
  await fixture(true, async f => {
    const exchanges: any[] = [], authorization: (string | null)[] = [];
    orKeys(f, exchanges);
    f.on(openrouter.chat, hit => { authorization.push(hit.headers.get("authorization")); return completions("Hello from OpenRouter"); });
    expect((await f.json<any>("/api/settings")).providerSignIn).toBe(true);
    expect(await provider(f, "openrouter")).toMatchObject({ configured: false, signIn: true });
    const started = await f.signIn("openrouter");
    expect(started).toMatchObject({ provider: "openrouter", state: "waiting", opened: true, needsCode: expect.any(Boolean) });
    const link = new URL(f.opened.at(-1)!);
    expect(`${link.origin}${link.pathname}`).toBe(openrouter.auth);
    expect(started.authUrl).toBe(link.href);
    expect(link.searchParams.get("code_challenge_method")).toBe("S256");
    expect(new URL(link.searchParams.get("callback_url")!).hostname).toBe("127.0.0.1");
    expect([...link.searchParams.keys()].sort()).toEqual(["callback_url", "code_challenge", "code_challenge_method"]);
    expect((await f.browse(started.authUrl!)).status).toBe(200);
    const done = await f.until(() => f.json<SignIn>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting");
    expect(done.state).toBe("signedIn");
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({ code: "OR-CODE", code_challenge_method: "S256" });
    expect(challenge(exchanges[0].code_verifier)).toBe(link.searchParams.get("code_challenge")!);
    const row = await provider(f, "openrouter");
    expect(row).toMatchObject({ configured: true, account: "signedIn", signIn: true });
    expect(row.models.length).toBeGreaterThan(0);
    const turn = await f.turn("openrouter", modelFor(row, "openai-completions"));
    expect(turn.error).toBeNull();
    expect(authorization).toEqual([`Bearer ${openrouter.key}`]);
  });
}, 60_000);

test("MS-03 cancel closes the callback and saves nothing; a second start works and a stale callback to the first is refused", async () => {
  await fixture(true, async f => {
    orKeys(f);
    const first = await f.signIn("openrouter");
    const stale = new URL(first.authUrl!).searchParams.get("callback_url")!;
    expect((await f.api(`/api/settings/providers/sign-in/${first.session}`, "DELETE")).status).toBe(200);
    expect((await f.json<SignIn>(`/api/settings/providers/sign-in/${first.session}`)).state).toBe("cancelled");
    expect(await native(`${stale}?code=OR-CODE`).then(() => "reached", () => "refused")).toBe("refused");
    expect(await provider(f, "openrouter")).toMatchObject({ configured: false });
    const second = await f.signIn("openrouter");
    const third = await f.signIn("openrouter");
    expect((await f.json<SignIn>(`/api/settings/providers/sign-in/${second.session}`)).state).toBe("cancelled");
    expect((await f.finish(third)).state).toBe("signedIn");
    expect(await native(`${stale}?code=OR-CODE`).then(() => "reached", () => "refused")).toBe("refused");
  });
}, 30_000);

test("MS-04 a refused or failed key exchange says so plainly and saves nothing; Try again works", async () => {
  await fixture(true, async f => {
    f.on(openrouter.keys, () => Response.json({ error: { message: "Code already used" } }, { status: 401 }));
    const refused = await f.finish(await f.signIn("openrouter"));
    expect(refused.state).toBe("failed");
    expect(refused.reason).toMatch(/\S/);
    expect(refused.reason).not.toContain(openrouter.key);
    expect(await provider(f, "openrouter")).toMatchObject({ configured: false });
    f.on(openrouter.keys, () => { throw new Error("connection reset"); });
    expect((await f.finish(await f.signIn("openrouter"))).state).toBe("failed");
    orKeys(f);
    expect((await f.finish(await f.signIn("openrouter"))).state).toBe("signedIn");
  });
}, 60_000);

test("MS-05 ChatGPT: the link names OpenOx with a stable device ID, the exchange proves the verifier, and a turn sends the access token", async () => {
  await fixture(true, async f => {
    const exchanges: Record<string, string>[] = [], authorization: (string | null)[] = [];
    chatgpt(f, "access-1", "refresh-1", 3600, exchanges);
    f.on(openai.responses, hit => { authorization.push(hit.headers.get("authorization")); return responses("Hello from ChatGPT"); });
    const first = await f.signIn("openai");
    const link = new URL(first.authUrl!);
    expect(`${link.origin}${link.pathname}`).toBe(openai.authorize);
    expect(link.searchParams.get("client_id")).toBe("dynamic_agent_client");
    expect(link.searchParams.get("agent_name_hint")).toBe("OpenOx");
    expect(link.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:1455/auth/callback");
    expect(link.searchParams.get("scope")).toContain("chatgpt.tokens.use.direct");
    expect(link.searchParams.get("code_challenge_method")).toBe("S256");
    const hostID = link.searchParams.get("ext_agent_host_id")!;
    expect(hostID).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect((await f.finish(first)).state).toBe("signedIn");
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({ grant_type: "authorization_code", client_id: "client_issued_1", code: "GPT-CODE", redirect_uri: "http://127.0.0.1:1455/auth/callback" });
    expect(challenge(exchanges[0]!.code_verifier!)).toBe(link.searchParams.get("code_challenge")!);
    const row = await provider(f, "openai");
    expect(row).toMatchObject({ configured: true, account: "signedIn", signIn: true });
    expect((await f.turn("openai", modelFor(row, "openai-responses"))).error).toBeNull();
    expect(authorization).toEqual(["Bearer access-1"]);
    f.on(openai.configuration, () => Response.json({ issuer: "https://auth.openai.com", revocation_endpoint: openai.revoke }));
    f.on(openai.revoke, () => new Response(null, { status: 200 }));
    await f.api("/api/settings/providers/openai/account", "DELETE");
    const again = await f.signIn("openai");
    expect(new URL(again.authUrl!).searchParams.get("ext_agent_host_id")).toBe(hostID);
    await f.api(`/api/settings/providers/sign-in/${again.session}`, "DELETE");
  });
}, 60_000);

test("MS-06 ChatGPT: a grant without plan usage, a declined consent and a held port each say so and save nothing", async () => {
  await fixture(true, async f => {
    f.on(openai.token, () => tokens("access-1", "refresh-1", 3600, "openid profile email offline_access resource.invoke"));
    const free = await f.finish(await f.signIn("openai"));
    expect(free).toMatchObject({ state: "failed", code: "noPlanUsage" });
    expect(await provider(f, "openai")).toMatchObject({ configured: false });
    const declined = await f.signIn("openai");
    await f.browse(declined.authUrl!, { error: "access_denied" });
    expect(await f.until(() => f.json<SignIn>(`/api/settings/providers/sign-in/${declined.session}`), value => value.state !== "waiting")).toMatchObject({ state: "failed", code: "declined" });
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 1455, fetch: () => new Response("busy") });
    try {
      const held = await f.signIn("openai");
      expect(held).toMatchObject({ state: "failed", code: "portInUse" });
    } finally { holder.stop(true); }
    expect(await provider(f, "openai")).toMatchObject({ configured: false });
  });
}, 60_000);

test("MS-07 refresh: an expired token is refreshed once under the lock; a refused refresh says Sign in again and never moves the chat", async () => {
  await fixture(true, async f => {
    const exchanges: Record<string, string>[] = [], authorization: (string | null)[] = [];
    chatgpt(f, "access-1", "refresh-1", 60, exchanges);
    f.on(openai.responses, hit => { authorization.push(hit.headers.get("authorization")); return responses("Hello again"); });
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    const modelId = modelFor(await provider(f, "openai"), "openai-responses");
    expect((await f.turn("openai", modelId)).error).toBeNull();
    expect(authorization).toEqual(["Bearer access-2"]);
    const refreshes = exchanges.filter(body => body.grant_type === "refresh_token");
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]).toMatchObject({ refresh_token: "refresh-1", client_id: "client_issued_1" });
    await f.api("/api/settings/providers/openai/account", "DELETE");
    f.on(openai.token, hit => form(hit.body).grant_type === "refresh_token" ? Response.json({ error: "expired" }, { status: 400 }) : tokens("access-9", "refresh-9", 60));
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    const before = f.hits.length;
    const failed = await f.turn("openai", modelId);
    expect(failed.error).toBeTruthy();
    expect(await provider(f, "openai")).toMatchObject({ configured: true, account: "signInAgain" });
    expect(f.hits.slice(before).map(hit => new URL(hit.url).hostname).filter(host => host !== "auth.openai.com")).toEqual([]);
    f.on(openai.token, () => tokens("access-3", "refresh-3"));
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    expect(await provider(f, "openai")).toMatchObject({ configured: true, account: "signedIn" });
  });
}, 90_000);

test("MS-07b a run the provider refuses for its sign-in marks Sign in again, and a later run that succeeds clears it", async () => {
  await fixture(true, async f => {
    chatgpt(f);
    let refused = true;
    f.on(openai.responses, () => refused ? Response.json({ error: { message: "Incorrect API key provided", type: "invalid_request_error" } }, { status: 401 }) : responses("Back again"));
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    const modelId = modelFor(await provider(f, "openai"), "openai-responses");
    expect((await f.turn("openai", modelId)).error).toBeTruthy();
    expect((await f.until(() => provider(f, "openai"), row => row.account === "signInAgain")).account).toBe("signInAgain");
    refused = false;
    expect((await f.turn("openai", modelId)).error).toBeNull();
    expect((await f.until(() => provider(f, "openai"), row => row.account === "signedIn")).account).toBe("signedIn");
  });
}, 60_000);

test("MS-08 sign out removes the account at once; ChatGPT asks OpenAI to end it and retries; OpenRouter says it cannot", async () => {
  await fixture(true, async f => {
    const revocations: Record<string, string>[] = [];
    chatgpt(f);
    orKeys(f);
    f.on(openai.configuration, () => Response.json({ issuer: "https://auth.openai.com", revocation_endpoint: openai.revoke }));
    f.on(openai.revoke, hit => { revocations.push(form(hit.body)); return new Response(null, { status: 200 }); });
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    expect((await f.finish(await f.signIn("openrouter"))).state).toBe("signedIn");
    const keyed = (await provider(f, "openrouter")).models[0].id;
    await f.json("/api/settings/default-model", "PUT", { provider: "openrouter", modelId: keyed });
    const out = await f.json<{ revocation: string }>("/api/settings/providers/openai/account", "DELETE");
    expect(out.revocation).toBe("confirmed");
    expect(revocations).toEqual([{ token: "refresh-1", token_type_hint: "refresh_token", client_id: "client_issued_1" }]);
    expect(await provider(f, "openai")).toMatchObject({ configured: false, models: [] });
    const router = await f.json<{ revocation: string }>("/api/settings/providers/openrouter/account", "DELETE");
    expect(router.revocation).toBe("notOffered");
    expect(await provider(f, "openrouter")).toMatchObject({ configured: false, models: [] });
    expect((await f.json<any>("/api/settings")).defaultModel).toBeNull();
    expect((await f.api("/api/settings/providers/openrouter/account", "DELETE")).status).toBe(404);
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    let attempts = 0;
    f.on(openai.revoke, hit => { revocations.push(form(hit.body)); attempts++; return new Response(null, { status: attempts < 3 ? 500 : 200 }); });
    revocations.length = 0;
    expect((await f.json<{ revocation: string }>("/api/settings/providers/openai/account", "DELETE")).revocation).toBe("pending");
    await f.until(async () => revocations.length, count => count >= 3);
    expect(revocations).toHaveLength(3);
  });
}, 90_000);

test("MS-09 an account and a key replace each other, and the start says so", async () => {
  await fixture(true, async f => {
    chatgpt(f);
    expect((await f.api("/api/settings/providers/openai/key", "PUT", { key: "sk-test-key" })).status).toBe(200);
    expect(await provider(f, "openai")).toMatchObject({ configured: true, signIn: true });
    expect((await provider(f, "openai")).account).toBeUndefined();
    const started = await f.signIn("openai");
    expect(started.replaces).toBe("key");
    expect((await f.finish(started)).state).toBe("signedIn");
    expect(await provider(f, "openai")).toMatchObject({ configured: true, account: "signedIn" });
    expect((await f.api("/api/settings/providers/openai/key", "PUT", { key: "sk-test-key-2" })).status).toBe(200);
    const row = await provider(f, "openai");
    expect(row.configured).toBe(true);
    expect(row.account).toBeUndefined();
    expect((await f.signIn("openai")).replaces).toBe("key");
  });
}, 60_000);

test("MS-10 no token or key appears in any setting, conversation or log", async () => {
  await fixture(true, async f => {
    orKeys(f);
    chatgpt(f);
    f.on(openrouter.chat, () => completions("Hello from OpenRouter"));
    f.on(openai.responses, () => responses("Hello from ChatGPT"));
    expect((await f.finish(await f.signIn("openrouter"))).state).toBe("signedIn");
    expect((await f.finish(await f.signIn("openai"))).state).toBe("signedIn");
    const ids = [(await f.turn("openrouter", modelFor(await provider(f, "openrouter"), "openai-completions"))).id, (await f.turn("openai", modelFor(await provider(f, "openai"), "openai-responses"))).id];
    const everything = await f.everything(ids);
    for (const secret of [openrouter.key, "access-1", "refresh-1", "GPT-CODE", "OR-CODE"]) expect(everything).not.toContain(secret);
    expect(everything).toContain("signedIn");
  });
}, 90_000);

test("MS-11 each Host signs in for itself", async () => {
  await fixture(true, async first => {
    orKeys(first);
    expect((await first.finish(await first.signIn("openrouter"))).state).toBe("signedIn");
    await fixture(true, async other => {
      expect(await provider(other, "openrouter")).toMatchObject({ configured: false });
      expect((await other.json<any>("/api/settings")).defaultModel).toBeNull();
    });
    expect(await provider(first, "openrouter")).toMatchObject({ configured: true, account: "signedIn" });
  });
}, 60_000);

test("MS-12 a paired device starts it and the Host opens the page on its own computer; another device cannot read, finish or cancel it", async () => {
  await fixture(true, async f => {
    orKeys(f);
    const phone = await f.second(), stranger = await f.second();
    const started = await f.json<SignIn>("/api/settings/providers/openrouter/sign-in", "POST", {}, phone);
    expect(f.opened).toHaveLength(1);
    expect(started.opened).toBe(true);
    for (const [method, path, body] of [["GET", `/api/settings/providers/sign-in/${started.session}`, undefined], ["DELETE", `/api/settings/providers/sign-in/${started.session}`, undefined],
      ["POST", `/api/settings/providers/sign-in/${started.session}/code`, { value: "OR-CODE" }]] as const) {
      expect((await f.api(path, method, body, stranger)).status).toBe(404);
    }
    await f.browse(started.authUrl!);
    expect((await f.until(() => f.json<SignIn>(`/api/settings/providers/sign-in/${started.session}`, "GET", undefined, phone), value => value.state !== "waiting")).state).toBe("signedIn");
  });
}, 30_000);

// Packet B: keys and the computer door.
test("MS-13 the guided Gemini key is checked with Google before it is saved", async () => {
  await fixture(true, async f => {
    const checked: string[] = [];
    f.on(google, hit => {
      const key = hit.headers.get("x-goog-api-key")!;
      checked.push(key);
      return key === "AIzaValid" ? Response.json({ models: [] }) : Response.json({ error: { code: 400, message: "API key not valid" } }, { status: 400 });
    });
    const rejected = await f.api("/api/settings/providers/google/key", "PUT", { key: "AIzaWrong" });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "key_rejected" });
    expect(await provider(f, "google")).toMatchObject({ configured: false });
    expect((await f.api("/api/settings/providers/google/key", "PUT", { key: "AIzaValid" })).status).toBe(200);
    expect(await provider(f, "google")).toMatchObject({ configured: true });
    expect(checked).toEqual(["AIzaWrong", "AIzaValid"]);
    await f.api("/api/settings/providers/google/key", "DELETE");
    f.on(google, () => { throw new Error("offline"); });
    const unreachable = await f.api("/api/settings/providers/google/key", "PUT", { key: "AIzaValid" });
    expect(unreachable.status).toBe(502);
    expect(await unreachable.json()).toMatchObject({ code: "key_unverified" });
    expect(await provider(f, "google")).toMatchObject({ configured: false });
    expect((await f.api("/api/settings/providers/openai/key", "PUT", { key: "sk-unchecked" })).status).toBe(200);
  });
}, 30_000);

const modelServer = (models: string[], reply = "Hello from this computer") => Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/models")) return Response.json({ object: "list", data: models.map(id => ({ id, object: "model" })) });
  if (path.endsWith("/chat/completions")) return completions(reply);
  return new Response("Not found", { status: 404 });
} });
const probes = (servers: Record<string, string>) => Object.entries(servers).map(([name, base]) => `${name}=${base}`).join(";");

test("MS-14 the Host lists the model servers it finds on loopback, marks a connected one, and starts or writes nothing", async () => {
  const ollama = modelServer(["llama3.2:latest", "qwen2.5:7b"]), studio = modelServer(["gemma-2-9b"]);
  const closed = modelServer([]); const closedPort = closed.port; closed.stop(true);
  try {
    await fixture(true, async f => {
      const found = await f.json<{ servers: any[] }>("/api/settings/local-servers");
      expect(found.servers).toEqual([
        { id: "ollama", name: "Ollama", baseUrl: `http://127.0.0.1:${ollama.port}/v1`, models: ["llama3.2:latest", "qwen2.5:7b"], connected: false },
        { id: "lmstudio", name: "LM Studio", baseUrl: `http://127.0.0.1:${studio.port}/v1`, models: ["gemma-2-9b"], connected: false }]);
      expect(f.hits).toEqual([]);
      expect((await f.json<any>("/api/settings")).machines).toEqual([]);
      await f.json("/api/settings/machines", "POST", { address: `http://127.0.0.1:${studio.port}/v1`, name: "LM Studio" });
      expect((await f.json<{ servers: any[] }>("/api/settings/local-servers")).servers.map(server => [server.id, server.connected])).toEqual([["ollama", false], ["lmstudio", true]]);
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${ollama.port}/v1`, lmstudio: `http://127.0.0.1:${studio.port}/v1`, jan: `http://127.0.0.1:${closedPort}/v1` }) });
  } finally { ollama.stop(true); studio.stop(true); }
}, 30_000);

test("MS-15 Use connects a found server through today's pairing, and a turn runs through it", async () => {
  const ollama = modelServer(["llama3.2:latest"], "Hello from Ollama");
  try {
    await fixture(true, async f => {
      const [server] = (await f.json<{ servers: any[] }>("/api/settings/local-servers")).servers;
      const paired = await f.json<{ paired: { id: string; name: string; models: string[] } }>("/api/settings/machines", "POST", { address: server.baseUrl, name: server.name });
      expect(paired.paired).toMatchObject({ name: "Ollama", models: ["llama3.2:latest"] });
      expect((await provider(f, paired.paired.id)).models.map((model: any) => model.id)).toEqual(["llama3.2:latest"]);
      expect((await f.turn(paired.paired.id, "llama3.2:latest")).error).toBeNull();
      expect((await f.json<{ servers: any[] }>("/api/settings/local-servers")).servers[0]).toMatchObject({ id: "ollama", connected: true });
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${ollama.port}/v1` }) });
  } finally { ollama.stop(true); }
}, 60_000);

test("MS-16 with nothing found the list is empty, and Look again finds a server that has since started", async () => {
  const placeholder = modelServer([]); const port = placeholder.port; placeholder.stop(true);
  let later: ReturnType<typeof modelServer> | undefined;
  try {
    await fixture(true, async f => {
      expect((await f.json<{ servers: unknown[] }>("/api/settings/local-servers")).servers).toEqual([]);
      later = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => Response.json({ object: "list", data: [{ id: "phi-4", object: "model" }] }) });
      expect((await f.json<{ servers: any[] }>("/api/settings/local-servers")).servers).toMatchObject([{ id: "llamacpp", models: ["phi-4"] }]);
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ llamacpp: `http://127.0.0.1:${port}/v1` }) });
  } finally { later?.stop(true); }
}, 30_000);

test("MS-17 servers that answer badly or slowly are left out and the look is bounded in time", async () => {
  const html = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<html>not a model server</html>", { headers: { "content-type": "text/html" } }) });
  const empty = modelServer([]);
  const slow = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => {}) });
  try {
    await fixture(true, async f => {
      const started = Date.now();
      expect((await f.json<{ servers: unknown[] }>("/api/settings/local-servers")).servers).toEqual([]);
      expect(Date.now() - started).toBeLessThan(4_000);
      expect((await f.json<any>("/api/settings")).machines).toEqual([]);
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${html.port}/v1`, lmstudio: `http://127.0.0.1:${empty.port}/v1`, vllm: `http://127.0.0.1:${slow.port}/v1` }) });
  } finally { html.stop(true); empty.stop(true); slow.stop(true); }
}, 30_000);

test("MS-18 a Host that cannot open a browser still finishes when the final address is pasted", async () => {
  await fixture(true, async f => {
    orKeys(f);
    f.host.openURL = async () => { throw new Error("no display"); };
    const started = await f.signIn("openrouter");
    expect(started).toMatchObject({ state: "waiting", opened: false, needsCode: true });
    expect(started.authUrl).toStartWith(openrouter.auth);
    const callback = new URL(started.authUrl!).searchParams.get("callback_url")!;
    expect((await f.api(`/api/settings/providers/sign-in/${started.session}/code`, "POST", { value: `${callback}?code=OR-CODE` })).status).toBe(200);
    expect((await f.until(() => f.json<SignIn>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting")).state).toBe("signedIn");
    expect((await f.api(`/api/settings/providers/sign-in/${started.session}/code`, "POST", { value: "" })).status).toBe(409);
  });
}, 30_000);

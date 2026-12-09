import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Host } from "../../../../../apps/linux/src/host";

// Decision 0082: the Host as This iPhone's core (OPENOX_PHONE_HOST), run on Bun. The iPhone app's own run is the Simulator journey.
const saved = { ...process.env };
const keychain = new Map<string, string>();
const requests: { tools: string[]; system: string; choice: unknown }[] = [];
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }] });
  const body = await request.json() as { tools?: { function: { name: string } }[]; tool_choice?: unknown; messages: { role: string; content: unknown }[] };
  const system = body.messages.find(message => message.role === "system" || message.role === "developer")?.content;
  const tools = (body.tools ?? []).map(tool => tool.function.name);
  requests.push({ tools, system: typeof system === "string" ? system : JSON.stringify(system), choice: body.tool_choice });
  // The phone runs with sourced work (OPENOX_EVIDENCE_ONLY): a capable model first says what kind of request it is.
  if (tools.length === 1 && tools[0] === "ox_evidence_route") return new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "route-1", type: "function",
    function: { name: "ox_evidence_route", arguments: JSON.stringify({ kind: "direct", language: "en" }) } }] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } });
  return new Response(chunk({ role: "assistant", content: "Done." }) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
} });
let data = "", host: Host, server: { port?: number; stop(force?: boolean): void }, base = "", token = "";
const api = (path: string, method = "GET", body?: unknown) => fetch(`${base}${path}`, { method,
  headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await read(); if (check(value)) return value; if (Date.now() > deadline) throw new Error(`Timed out at ${JSON.stringify(value)?.slice(0, 400)}`); await Bun.sleep(100); }
}
async function filesContaining(directory: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await filesContaining(path, needle));
    else if ((await readFile(path)).includes(needle)) found.push(path);
  }
  return found;
}

beforeAll(async () => {
  Object.assign(process.env, { OPENOX_PHONE_HOST: "1", OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_EVIDENCE_ONLY: "1" });
  (globalThis as { __oxKeychain?: unknown }).__oxKeychain = { get: (name: string) => keychain.get(name) ?? null, set: (name: string, value: string) => { keychain.set(name, value); } };
  data = await mkdtemp(join(tmpdir(), "openox-phone-host-"));
  const { Host } = await import("../../../../../apps/linux/src/host");
  const { startServer } = await import("../../../../../apps/linux/src/server");
  host = await Host.open({ data, hostID: "phone-fixture", version: "fixture", quiet: true });
  server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${server.port}`;
  token = (await host.devices.add("Fixture reader", "cli")).token;
  await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] });
}, 60_000);

afterAll(async () => {
  server?.stop(true);
  await host?.close();
  model.stop(true);
  delete (globalThis as { __oxKeychain?: unknown }).__oxKeychain;
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  if (data) await rm(data, { recursive: true, force: true });
});

test("Phone host WR-36 (decision 0082): settings say This iPhone, and what needs a computer is refused with the reason", async () => {
  const settings = await (await api("/api/settings")).json() as { features?: Record<string, unknown> };
  expect(settings.features?.phone).toBe(true);
  // Connectors and saved passwords need a computer, so the pages don't offer them.
  expect({ connectors: settings.features?.connectors, secureStore: settings.features?.secureStore }).toEqual({ connectors: undefined, secureStore: undefined });
  // The lists pages draw from say there's nothing of the kind here; everything else in those groups is refused with the reason.
  for (const [path, body] of [["/api/pages", { pages: [] }], ["/api/services", { services: [] }], ["/api/schedules", { schedules: [] }], ["/api/watches", { available: false }],
    ["/api/watches?summary=1", { available: false }]] as const) {
    const response = await api(path);
    expect({ path, status: response.status, body: await response.json() }).toEqual({ path, status: 200, body });
  }
  for (const [method, path] of [["GET", "/api/computer/status"], ["POST", "/api/pages"], ["GET", "/api/pages/page-1"], ["GET", "/api/devices"], ["POST", "/api/services/example.com/attach"],
    ["GET", "/api/connectors"], ["GET", "/api/folders"], ["POST", "/api/schedules"], ["POST", "/api/watches"], ["GET", "/api/permissions"], ["GET", "/api/passwords"],
    ["GET", "/api/browser-data"], ["POST", "/api/pair"]] as const) {
    const response = await api(path, method, method === "POST" ? {} : undefined);
    expect({ method, path, status: response.status, body: await response.json() }).toEqual({ method, path, status: 409, body: { error: "This needs OpenOx on a computer.", code: "needs_computer" } });
  }
  expect((await api("/api/conversations")).status).toBe(200);
  expect((await api("/api/goals")).status).toBe(200);
}, 30_000);

test("Phone host (decision 0082): the agent gets only what This iPhone can do, no scripts, and is told where it runs", async () => {
  const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
  const sent = await api(`/api/conversations/${id}/messages`, "POST", { text: "Hello from This iPhone", attachments: [], requestId: crypto.randomUUID() });
  expect(sent.status).toBe(202);
  await until(async () => await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] },
    view => !view.busy && view.messages.some(message => message.role === "assistant"));
  const last = requests.at(-1)!;
  for (const name of last.tools) expect({ name, kept: !/browser|service|computer|folder|schedule|watch|^execute$/.test(name) }).toEqual({ name, kept: true });
  expect(last.tools).toEqual(expect.arrayContaining(["ox_web_fetch", "ox_feed_list", "ox_idea_list"]));
  expect(last.system).toContain("You run on the person's iPhone (This iPhone), and only while the app is open");
}, 30_000);

test("Phone host WR-34 (decision 0082): a model saved without tools, like Apple's on-device model, gets plain chat and answers", async () => {
  // Like the iPhone app's model sheet: Apple's model is a custom provider without tools.
  expect((await api("/api/settings/providers/custom", "PUT", { name: "Apple's on-device model", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["apple-on-device"],
    tools: false })).status).toBe(200);
  expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "apple-on-device" })).status).toBe(200);
  const before = requests.length;
  const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
  expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "What's a quick dinner with tomatoes and eggs?", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
  const view = await until(async () => await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string; content: unknown }[] },
    view => !view.busy && view.messages.some(message => message.role === "assistant"));
  expect(JSON.stringify(view.messages.filter(message => message.role === "assistant"))).toContain("Done.");
  const sent = requests.slice(before);
  expect(sent.length).toBeGreaterThan(0);
  for (const request of sent) expect({ tools: request.tools, choice: request.choice }).toEqual({ tools: [], choice: undefined });
  // Back to the stand-in that has tools, for the tests after this one.
  expect((await api("/api/settings/providers/custom", "PUT", { name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] })).status).toBe(200);
  expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" })).status).toBe(200);
}, 30_000);

test("Phone host WR-24 (decision 0082): a provider key is kept in the Keychain, never in a file or the export", async () => {
  const key = `sk-phone-${crypto.randomUUID()}`;
  expect((await api("/api/settings/providers/openai/key", "PUT", { key })).status).toBe(200);
  expect(keychain.get("credentials")).toContain(key);
  expect(await filesContaining(data, key)).toEqual([]);
  const exported = await fetch(`${base}/api/data-controls/exports`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
  expect(exported.status).toBe(200);
  expect(Buffer.from(await exported.arrayBuffer()).includes(key)).toBe(false);
  expect((await api("/api/settings/providers/openai/key", "DELETE")).status).toBe(200);
  expect(keychain.get("credentials") ?? "").not.toContain(key);
}, 30_000);

test("Phone host (decision 0082): after Data controls' export, a new chat answers once (the source checks don't keep the closed session)", async () => {
  const ask = async (words: string) => {
    const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
    const before = requests.length;
    expect((await api(`/api/conversations/${id}/messages`, "POST", { text: words, attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    await until(async () => await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] },
      view => !view.busy && view.messages.some(message => message.role === "assistant"), 8_000);
    return requests.length - before;
  };
  await ask("Hello before the export");
  const exported = await fetch(`${base}/api/data-controls/exports`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "{}" });
  expect(exported.status).toBe(200);
  await exported.arrayBuffer();
  // Before, each model request failed its source check on the closed session and was sent again, endlessly.
  expect(await ask("Hello after the export")).toBeLessThanOrEqual(4);
}, 60_000);

test("Phone host WR-71 (decision 0085): an away space says which computer it stands in for, and its agent is told", async () => {
  const reply = async (words: string) => {
    const before = requests.length;
    const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
    expect((await api(`/api/conversations/${id}/messages`, "POST", { text: words, attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    await until(async () => await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] },
      view => !view.busy && view.messages.some(message => message.role === "assistant"));
    return requests.slice(before).at(-1)!.system;
  };
  const seen: string[] = [];
  const stop = host.subscribe(event => seen.push(event.type));
  // The name is the computer's, as its page shows it: one line, whatever it holds.
  host.setAway({ computer: "Percy's\nMacBook  ", machine: "mac", cause: "asleep", since: "2026-12-08T19:23:00.000Z" });
  try {
    // Open pages read the settings again.
    expect(seen).toContain("settings");
    const settings = await (await api("/api/settings")).json() as { features?: Record<string, unknown> };
    expect(settings.features?.away).toEqual({ computer: "Percy's MacBook", machine: "mac", cause: "asleep", since: "2026-12-08T19:23:00.000Z" });
    const asleep = await reply("Hello while the Mac sleeps");
    expect(asleep).toContain("You're standing in for Percy's MacBook, the person's computer, which is asleep right now. You run on their iPhone, and only while the app is open");
    expect(asleep).toContain("You don't have Percy's MacBook's chats, files or memory here");
    expect(asleep).not.toContain("You run on the person's iPhone (This iPhone)");
    // What it can't do stays the phone's.
    expect(asleep).toContain("call ox_phone_needsComputer once with its kind");
    // Out of reach for another reason; a time that isn't one is now.
    host.setAway({ computer: "Percy's MacBook", machine: "mac", cause: "away", since: "yesterday" });
    const away = (await (await api("/api/settings")).json() as { features?: { away?: { cause: string; since: string } } }).features?.away;
    expect(away?.cause).toBe("away");
    expect(Math.abs(Date.parse(away!.since) - Date.now())).toBeLessThan(60_000);
    expect(await reply("Hello while the Mac is out of reach")).toContain("You're standing in for Percy's MacBook, the person's computer, which can't be reached right now.");
  } finally { host.setAway(null); stop(); }
  expect(((await (await api("/api/settings")).json()) as { features?: Record<string, unknown> }).features?.away).toBeUndefined();
  expect(await reply("Hello from This iPhone again")).toContain("You run on the person's iPhone (This iPhone), and only while the app is open");
}, 60_000);

test("Phone host (decision 0085): two cores on one iPhone share its Keychain without losing each other's keys", async () => {
  const { Host } = await import("../../../../../apps/linux/src/host");
  const other = await mkdtemp(join(tmpdir(), "openox-phone-away-"));
  // The away space's core opens while This iPhone's is open; each read the Keychain when it opened.
  const away = await Host.open({ data: other, hostID: "away-fixture", version: "fixture", quiet: true });
  const first = `sk-this-${crypto.randomUUID()}`, second = `sk-away-${crypto.randomUUID()}`, third = `sk-meanwhile-${crypto.randomUUID()}`, fourth = `sk-later-${crypto.randomUUID()}`;
  try {
    expect((await api("/api/settings/providers/openai/key", "PUT", { key: first })).status).toBe(200);
    // The other core's list has it at once (what a package for a computer says).
    expect((await away.providers.keyedProviders()).map(item => item.provider)).toContain("openai");
    await away.providers.setKey("anthropic", second);
    expect(keychain.get("credentials")).toContain(first);
    expect(keychain.get("credentials")).toContain(second);
    // Each core sees the other's key without opening again.
    const providers = (await (await api("/api/settings")).json() as { providers: { id: string; configured: boolean }[] }).providers;
    expect(providers.find(provider => provider.id === "anthropic")?.configured).toBe(true);
    expect(away.providers.hasKey("openai")).toBe(true);
    await away.providers.setKey("anthropic", null);
    expect(keychain.get("credentials")).toContain(first);
    expect(keychain.get("credentials")).not.toContain(second);
    // A change starts from what the Keychain holds when it's written: a key This iPhone saved while the away core's change was being made stays.
    const store = (away.providers as unknown as { credentials: { modify(id: string, change: () => Promise<unknown>): Promise<unknown> } }).credentials;
    await store.modify("openrouter", async () => {
      expect((await api("/api/settings/providers/google/key", "PUT", { key: third })).status).toBe(200);
      return { type: "api_key", key: fourth };
    });
    expect([keychain.get("credentials")?.includes(third), keychain.get("credentials")?.includes(fourth)]).toEqual([true, true]);
    await away.providers.setKey("openrouter", null);
    expect((await api("/api/settings/providers/google/key", "DELETE")).status).toBe(200);
  } finally {
    await away.close();
    await rm(other, { recursive: true, force: true });
    expect((await api("/api/settings/providers/openai/key", "DELETE")).status).toBe(200);
  }
}, 60_000);

test("Phone host (decision 0082): with the gate off, a Host isn't This iPhone and refuses nothing for it", async () => {
  const off = await mkdtemp(join(tmpdir(), "openox-phone-off-"));
  const environment = { ...saved, OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1" } as Record<string, string>;
  delete environment.OPENOX_PHONE_HOST;
  const issued = Bun.spawnSync([process.execPath, join(ROOT, "apps/linux/src/main.ts"), "token", "--data", off, "--name", "fixture"], { env: environment }).stdout.toString();
  const headers = { authorization: `Bearer ${/OX_HOST_TOKEN=(\S+)/.exec(issued)?.[1]}` };
  const child = Bun.spawn([process.execPath, join(ROOT, "apps/linux/src/main.ts"), "serve", "--data", off, "--port", "0", "--name", "fixture"], { stdout: "pipe", stderr: "pipe", env: environment });
  try {
    const reader = child.stdout.getReader();
    let output = "", port = 0;
    while (!port) { const { value, done } = await reader.read(); if (done) break; output += new TextDecoder().decode(value); port = Number(/listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1] ?? 0); }
    void (async () => { while (!(await reader.read()).done); })().catch(() => {});
    const settings = await (await fetch(`http://127.0.0.1:${port}/api/settings`, { headers })).json() as { features?: Record<string, unknown> };
    expect(settings.features?.phone).toBeUndefined();
    expect({ connectors: settings.features?.connectors, secureStore: settings.features?.secureStore }).toEqual({ connectors: true, secureStore: true });
    const folders = await fetch(`http://127.0.0.1:${port}/api/folders`, { headers });
    expect((await folders.json() as { code?: string }).code).not.toBe("needs_computer");
    // Decision 0082 (12b): no phone cards or reminder checks on a computer.
    expect((await fetch(`http://127.0.0.1:${port}/api/phone/cards/1/1`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{\"action\":\"dismiss\"}" })).status).toBe(404);
  } finally { child.kill(); await child.exited; await rm(off, { recursive: true, force: true }); }
}, 60_000);

test("Phone host (decision 0082): with no script sandbox (as on the iPhone), a direct tool's call still runs and its result comes back", async () => {
  const child = Bun.spawn([process.execPath, join(ROOT, ".agents/skills/test/protocol/client-host/fixtures/phone-direct-tools.ts")], { stdout: "pipe", stderr: "pipe" });
  const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const line = output.trim().split("\n").at(-1) ?? "";
  const { results, reply } = JSON.parse(line || "{}") as { results?: string[]; reply?: string };
  expect({ results: results?.length, errors: errors.includes("No script sandbox") }).toEqual({ results: 1, errors: false });
  // ox.feed.list's page (the Feed is empty here), not a failure to run its script.
  expect(results![0]!).not.toMatch(/sandbox|QuickJS|createRequire|script_failed|Error:/i);
  expect(results![0]!).toContain("items");
  expect(reply).toContain("Done.");
}, 60_000);

test("Phone host (decision 0082): the phone core's DNS asks the app's resolver and answers as Node's lookup does", async () => {
  const asked: [number, string, number][] = [];
  const done = () => (globalThis as unknown as { __oxLookupDone(id: number, json: string, error: string): void }).__oxLookupDone;
  const prior = (globalThis as { __ox?: unknown }).__ox;
  (globalThis as { __ox?: unknown }).__ox = { lookup(id: number, host: string, family: number) {
    asked.push([id, host, family]);
    setTimeout(() => host === "nowhere.invalid" ? done()(id, "[]", "ENOTFOUND")
      : done()(id, JSON.stringify([{ address: "93.184.215.14", family: 4 }, { address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c", family: 6 }]), ""), 5);
  } };
  try {
    const { lookup } = await import("../../../../../apps/linux/phone/core/node/dns.ts");
    expect(await lookup("example.com", { all: true, verbatim: true })).toEqual([{ address: "93.184.215.14", family: 4 }, { address: "2606:2800:21f:cb07:6820:80da:af6b:8b2c", family: 6 }]);
    expect(await lookup("example.com", 6)).toEqual({ address: "93.184.215.14", family: 4 });
    await expect(lookup("nowhere.invalid", { all: true })).rejects.toMatchObject({ code: "ENOTFOUND" });
    expect(asked.map(([, host, family]) => [host, family])).toEqual([["example.com", 0], ["example.com", 6], ["nowhere.invalid", 0]]);
  } finally { (globalThis as { __ox?: unknown }).__ox = prior; }
});

test("Phone host (decision 0082): in the core's realm, a failing call reads as its error (code, message, recovery), not as the engine's stack", async () => {
  const { OxError } = await import("../../../../../packages/agent/src/adapters/linux/functions");
  const { runScript } = await import("../../../../../packages/agent/src/adapters/linux/execute");
  const declined = async () => { throw new OxError("permission_denied", "The person declined reading the Feed.", "Ask before reading it again."); };
  const limits = { activeMs: 10_000, maxLines: 200, maxBytes: 65_536 };
  const failed = await runScript("return await ox.feed.list({ purpose: \"Read the Feed\" });", { "ox.feed.list": {} }, declined, undefined, limits, true);
  // JavaScriptCore's stack has frames only; the model gets the error itself either way.
  expect(failed).toEqual({ isError: true, text: "OxError: permission_denied: The person declined reading the Feed. Recovery: Ask before reading it again." });
  const ok = await runScript("console.log(\"reading\"); return await ox.feed.list({ purpose: \"Read the Feed\" });", { "ox.feed.list": {} }, async (_name, args) => ({ items: [], args }),
    undefined, limits, true);
  expect(ok).toEqual({ isError: false, text: `reading\n${JSON.stringify({ items: [], args: { purpose: "Read the Feed" } }, null, 2)}` });
});


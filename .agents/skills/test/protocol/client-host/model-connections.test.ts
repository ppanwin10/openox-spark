import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ScheduleStore } from "../../../../../apps/linux/src/vm/schedules-store";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { callTool } from "./fixtures/held-model";
import { chunk, completions, copilotAccess, copilotModels, copilotToken, deviceCode, github, google, granted, modelServer, openai, openrouter, responses } from "./fixtures/provider-fakes";

const on = { OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_USAGE: "1", OPENOX_COPILOT_SIGNIN: "0" };
const alone = { browser: false, name: "connections" };
const work = "fixture-work-key-1234", personal = "fixture-home-key-1234";
const gpt = { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "high" };
const routed = { provider: "openrouter", modelId: "openai/gpt-5.2" };
const settings = (f: Fixture) => f.json("/api/settings");
const usage = (f: Fixture) => f.json("/api/settings/usage");
const keyPath = (id: string) => `/api/settings/providers/${id}/key`;
const key = (f: Fixture, id: string, key: string, extra: object = {}) => f.json(keyPath(id), "PUT", { key, ...extra });
const rows = (data: any, id: string) => data.providers.filter((row: any) => row.id === id && row.configured);
const row = (data: any, id: string) => data.providers.find((item: any) => item.connectionId === id);
const chat = async (f: Fixture, model?: object) => (await f.json("/api/conversations", "POST", { model })).id as number;
const view = (f: Fixture, id: number) => f.json(`/api/conversations/${id}`);
const send = async (f: Fixture, id: number) => {
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "fixture hello" });
  return f.until(() => view(f, id), data => !data.busy);
};
const refused = async (response: Promise<Response>) => expect([400, 404, 409]).toContain((await response).status);
const check = (f: Fixture, id: string) => f.json(`/api/settings/connections/${id}/check`, "POST", {});
const finish = async (f: Fixture, started: any) => {
  await f.browse(started.authUrl);
  return f.until(() => f.json(`/api/settings/providers/sign-in/${started.session}`), data => data.state !== "waiting");
};
const execute = (f: Fixture, source: string) => {
  let called = false;
  f.on(openrouter.chat, () => {
    if (called) return completions("Done");
    called = true;
    const call = { index: 0, id: "call_fixture", type: "function", function: { name: "execute", arguments: JSON.stringify({ purpose: "Change model", source }) } };
    return new Response(chunk({ role: "assistant", tool_calls: [call] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  });
};

const native = { ...on, OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_NATIVE_MODEL_SETTINGS: "1", OPENOX_CONNECTION_CHECK_MS: "0" };

test("NXW-52/53: only one reviewed label wins, without changing an existing route or an unavailable default", async () => {
  await fixture(async f => {
    const first = await key(f, "openrouter", work), a: string = first.defaultModel.connectionId;
    const both = await key(f, "openrouter", personal, { action: "add" });
    const b: string = rows(both, "openrouter").find((entry: { connectionId: string }) => entry.connectionId !== a).connectionId;
    const current = { ...routed, connectionId: b, thinkingLevel: "high" }, id = await chat(f, current);
    const path = `/api/settings/connections/${b}/name`;
    const read = () => f.json("/api/settings?native=1");
    expect(both.nativeModels).toBeUndefined();
    const { nativeModels } = await read();
    expect(nativeModels).toMatchObject({ connection: f.host.settings.profile.id, epoch: f.host.contentEpoch });
    const write = (changes: object) => f.api(path, "PATCH", { nativeEdit: nativeModels, provider: "openrouter", expectedAlias: "", alias: "Office", ...changes });
    for (const gate of ["OPENOX_NATIVE_MODEL_SETTINGS", "OPENOX_NATIVE_APPS", "OPENOX_MODEL_ROUTE_PIN"]) {
      process.env[gate] = "0";
      expect((await read()).nativeModels).toBeUndefined();
      expect((await write({})).status).toBe(403);
      process.env[gate] = "1";
    }
    for (const wrong of [{ device: "another" }, { connection: crypto.randomUUID() }, { epoch: nativeModels.epoch + 1 }]) {
      expect((await write({ nativeEdit: { ...nativeModels, ...wrong } })).status).toBe(409);
    }
    for (const invalid of [{ alias: ["Office"] }, { alias: "A\nB" }, { alias: "📝".repeat(31) }, { expectedAlias: null }, { confirm: true }]) {
      expect((await write(invalid)).status).toBe(400);
    }
    expect((await write({ provider: "openai" })).status).toBe(409);
    const attempts = await Promise.all([write({}), write({ alias: "Desk" })]);
    expect(attempts.map(reply => reply.status).sort()).toEqual([200, 409]);
    const result = await settings(f), saved = row(result, b).alias;
    expect(saved).toBe(attempts[0]!.ok ? "Office" : "Desk");
    expect(row(result, a).alias).toBeUndefined();
    expect(result.defaultModel).toEqual(first.defaultModel);
    expect((await view(f, id)).summary.model).toEqual(current);
    await f.json(keyPath("openrouter"), "DELETE", { connectionId: a });
    expect((await settings(f)).defaultModel).toBeNull();
    await f.restart();
    expect((await write({})).status).toBe(409);
    expect((await write({ expectedAlias: saved, alias: "  " })).status).toBe(200);
    const after = await settings(f);
    expect(row(after, b).alias).toBeUndefined();
    expect(after.defaultModel).toBeNull();
    expect((await view(f, id)).summary.model).toEqual(current);
    expect(f.hits).toHaveLength(0);
    expect(JSON.stringify(await read())).not.toContain(personal);
  }, native, alone);
}, 60_000);

test("NXW-54/55: a stale check cannot target a renamed or replaced key and counting is optional", async () => {
  await fixture(async f => {
    const { defaultModel } = await key(f, "openrouter", work);
    const id = defaultModel.connectionId, path = `/api/settings/connections/${id}`;
    const { nativeModels, modelUsage } = await f.json("/api/settings?native=1");
    expect(nativeModels?.device).toBeString();
    expect(modelUsage).toBeUndefined();
    expect((await f.api("/api/settings/usage?native=1&period=today")).status).toBe(404);
    f.on("https://openrouter.ai/api/v1/key", () => new Response(null, { status: 401 }));
    const checkNow = (expectedAlias: string) => f.api(`${path}/status`, "POST", { nativeEdit: nativeModels, provider: "openrouter", expectedAlias });
    await f.json(path, "PATCH", { alias: "Desk" });
    expect((await checkNow("")).status).toBe(409);
    expect(f.hits).toHaveLength(0);
    expect((await checkNow("Desk")).status).toBe(200);
    expect(row(await settings(f), id).status.state).toBe("keyRefused");
    await f.json(keyPath("openrouter"), "DELETE", { connectionId: id });
    await key(f, "openrouter", personal);
    expect((await checkNow("Desk")).status).toBe(409);
    expect(f.hits.map(hit => hit.url)).toEqual(["https://openrouter.ai/api/v1/key"]);
    expect(f.hits[0]!.headers.get("authorization")).toBe(`Bearer ${work}`);
  }, { ...native, OPENOX_MODEL_USAGE: "0" }, alone);
}, 30_000);

test("MCA-05 connections require both existing gates; older Hosts never discard an explicit connection selector", async () => {
  for (const gate of ["OPENOX_PROVIDER_SIGNIN", "OPENOX_MODEL_CHOICE", "OPENOX_MODEL_CONNECTIONS"]) {
    await fixture(async f => {
      const data = await key(f, "openai", work);
      expect(data.modelConnections).toBeUndefined();
      expect(rows(data, "openai")[0].connectionId).toBeUndefined();
      expect((await f.api("/api/settings/connections/not-a-connection", "PATCH", { alias: "Work" })).status).toBe(404);
      await refused(f.api("/api/conversations", "POST", { model: { ...gpt, connectionId: crypto.randomUUID() } }));
      expect((await view(f, await chat(f, gpt))).summary.model.connectionId).toBeUndefined();
    }, { ...on, [gate]: "0" }, alone);
  }
}, 30_000);

test("MCA-02 an upgrade binds legacy chats and the default once, preserving reasoning but not reassigning earlier usage", async () => {
  await fixture(async f => {
    const sent: string[] = [];
    f.on(openai.responses, hit => { sent.push(`${hit.headers.get("authorization")} ${JSON.parse(hit.body).reasoning.effort}`); return responses("Hello"); });
    await key(f, "openai", work);
    await f.json("/api/settings/default-model", "PUT", gpt);
    const id = await chat(f);
    await send(f, id);
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    const upgraded = await settings(f), connectionId = rows(upgraded, "openai")[0].connectionId;
    expect(upgraded.modelConnections).toBe(true);
    expect(connectionId).toMatch(/^[a-f0-9-]{36}$/);
    const choice = { ...gpt, connectionId };
    expect(upgraded.defaultModel).toEqual(choice);
    expect((await view(f, id)).summary.model).toEqual(choice);
    expect((await view(f, await chat(f, gpt))).summary.model).toEqual(choice);
    expect((await key(f, "anthropic", personal)).defaultModel).toEqual(choice);
    await f.restart();
    expect((await settings(f)).defaultModel).toEqual(choice);
    expect((await send(f, id)).summary.model).toEqual(choice);
    expect(sent).toEqual([`Bearer ${work} high`, `Bearer ${work} high`]);
    const ledger = (await usage(f)).connections;
    expect(ledger).toHaveLength(2);
    expect(ledger.find((item: any) => item.legacy)).toMatchObject({ id: "openai", models: [{ id: gpt.modelId, replies: 1 }] });
    expect(ledger.find((item: any) => item.connectionId === connectionId)).toMatchObject({ provider: "openai", models: [{ id: gpt.modelId, input: 5, output: 3 }] });
    for (const data of [upgraded, ledger, f.host.logs.snapshot(), await readFile(join(f.host.paths.data, "model-usage.json"), "utf8")]) {
      expect(JSON.stringify(data)).not.toContain(work);
    }
  }, { ...on, OPENOX_MODEL_CONNECTIONS: "0" }, alone);
}, 30_000);

test("MCA-03/04 two explicit OpenRouter keys with identical suffixes keep separate destinations, reasoning, status, reports and counts", async () => {
  await fixture(async f => {
    const deliveries: string[] = [];
    f.on(openrouter.chat, hit => {
      const body = JSON.parse(hit.body), key = hit.headers.get("authorization");
      deliveries.push(`${key} ${body.model} ${body.reasoning?.effort ?? body.reasoning_effort}`);
      return completions("Hello", { prompt_tokens: key === `Bearer ${work}` ? 60 : 40, completion_tokens: 9 });
    });
    f.on("https://openrouter.ai/api/v1/key", hit => Response.json({ data: { usage_monthly: hit.headers.get("authorization") === `Bearer ${work}` ? 3 : 8 } }));
    const first = await key(f, "openrouter", work), original = first.defaultModel;
    const a = rows(first, "openrouter")[0].connectionId;
    const both = await key(f, "openrouter", personal, { action: "add" });
    expect(rows(both, "openrouter")).toHaveLength(2);
    const b = rows(both, "openrouter").find((item: any) => item.connectionId !== a).connectionId;
    expect(both.defaultModel).toEqual(original);
    for (const [id, alias] of [[a, "Work"], [b, "Personal"]]) await f.json(`/api/settings/connections/${id}`, "PATCH", { alias });
    const one = { ...routed, connectionId: a, thinkingLevel: "high" }, two = { ...routed, connectionId: b, thinkingLevel: "low" };
    await f.json("/api/settings/default-model", "PUT", one);
    const main = (await f.json("/api/conversations/main", "POST", {})).id;
    const other = await chat(f, one);
    await f.json(`/api/conversations/${other}`, "PATCH", { model: two });
    await refused(f.api("/api/conversations/main", "POST", { model: { ...one, connectionId: b } }));
    await f.restart();
    const restored = await settings(f);
    expect(restored.defaultModel).toEqual(one);
    expect(row(restored, a).alias).toBe("Work");
    expect(row(restored, b).alias).toBe("Personal");
    expect((await send(f, main)).summary.model).toEqual(one);
    expect(row(await settings(f), a).status.state).toBe("working");
    expect(row(await settings(f), b).status).toBeUndefined();
    expect((await send(f, other)).summary.model).toEqual(two);
    expect(deliveries).toEqual([`Bearer ${work} ${one.modelId} high`, `Bearer ${personal} ${two.modelId} low`]);
    expect((await check(f, a)).connectionId).toBe(a);
    expect((await check(f, b)).connectionId).toBe(b);
    const totals = await usage(f);
    for (const [id, input, monthUsd] of [[a, 60, 3], [b, 40, 8]]) {
      expect(totals.connections.find((item: any) => item.connectionId === id).models).toMatchObject([{ id: one.modelId, input, replies: 1 }]);
      expect(totals.reported.find((item: any) => item.connectionId === id).monthUsd).toBe(monthUsd);
    }
    await refused(f.api("/api/conversations", "POST", { model: routed }));
    await refused(f.api("/api/settings/default-model", "PUT", routed));
    await refused(f.api(keyPath("openrouter"), "DELETE"));
    await refused(f.api("/api/settings/connections/openrouter/check", "POST", {}));
    await f.json(keyPath("openrouter"), "DELETE", { connectionId: a });
    await f.restart();
    expect((await settings(f)).defaultModel).toBeNull();
    expect((await view(f, main)).summary.model).toEqual(one);
    await refused(f.api(`/api/conversations/${main}/messages`, "POST", { text: "do not reroute" }));
    await refused(f.api("/api/conversations", "POST", { model: routed }));
    await refused(f.api("/api/conversations", "POST", {}));
    await send(f, other);
    expect(deliveries).toHaveLength(3);
    expect(deliveries.at(-1)).toBe(`Bearer ${personal} ${two.modelId} low`);
    expect((await usage(f)).connections.find((item: any) => item.connectionId === a).models[0].replies).toBe(1);
  }, on, alone);
}, 30_000);

const pin = { ...on, OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_QUEUE_SWEEP_MS: "100" };
const continuity = { ...pin, OPENOX_DEVICE_CONTINUITY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };
type OfflineChoice = { provider: string; connectionId: string; modelId: string };
async function offlineChat(test: (f: Fixture, id: number, route: OfflineChoice, sent: string[]) => Promise<void>) {
  const sent: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.method === "GET") return Response.json({ data: [{ id: "first" }, { id: "second" }] });
    sent.push((await request.json() as { model: string }).model);
    return completions("Fixture reply");
  } });
  try {
    await fixture(async f => {
      const data = await f.json("/api/settings/providers/custom", "PUT", { baseUrl: `http://127.0.0.1:${server.port}/v1`, models: ["first", "second"] });
      const route = { provider: "custom", connectionId: rows(data, "custom")[0].connectionId, modelId: "first" };
      await test(f, await chat(f, route), route, sent);
    }, continuity, alone);
  } finally { server.stop(true); }
}
const routeRefused = async (response: Response) => {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "model_route_changed" });
};

test("PUX-14a the offline sender needs a complete, verified exact choice and request identity", () => offlineChat(async (f, id, route, sent) => {
  const path = `/api/conversations/${id}`, text = "private draft", requestId = crypto.randomUUID();
  expect((await settings(f)).features.deviceContinuity).toBe(true);
  for (const expectedModel of [null, {}, { provider: "custom", modelId: "first" }, { ...route, connectionId: crypto.randomUUID() },
    { ...route, provider: "other" }, { ...route, modelId: "second" }, { ...route, thinkingLevel: "high" }, { ...route, thinkingLevel: null }, { ...route, extra: true }]) {
    await routeRefused(await f.api(`${path}/messages`, "POST", { text, requestId, expectedModel }));
  }
  expect((await f.api(`${path}/messages`, "POST", { text, expectedModel: route })).ok).toBe(false);
  expect((await f.api(`${path}/submissions/${requestId}`)).status).toBe(404);
  expect((await view(f, id)).messages).toEqual([]);
  expect(sent).toEqual([]);
}), 30_000);

test("PUX-14a a lost acknowledgement replays the original receipt before a route change or rollback, never a second effect", () => offlineChat(async (f, id, route, sent) => {
  const path = `/api/conversations/${id}`, body = { text: "send once", requestId: crypto.randomUUID(), expectedModel: route };
  const admitted = await f.api(`${path}/messages`, "POST", body);
  expect(admitted.status).toBe(202);
  expect(await admitted.json()).toMatchObject({ accepted: true, inputApplied: true, requestId: body.requestId });
  await f.until(() => view(f, id), value => !value.busy);
  const changed = { ...route, modelId: "second" };
  await f.json(path, "PATCH", { model: changed });
  f.host.relayChats.add(id);
  const replay = async () => expect(await f.json(`${path}/messages`, "POST", body)).toMatchObject({
    requestId: body.requestId, accepted: true, replayed: true, inputApplied: false, status: "done",
  });
  await replay();
  expect(f.host.relayChats.has(id)).toBe(true);
  expect((await f.api(`${path}/messages`, "POST", { ...body, text: "changed" })).status).toBe(409);
  await routeRefused(await f.api(`${path}/messages`, "POST", { ...body, requestId: crypto.randomUUID() }));
  for (const gate of ["OPENOX_DEVICE_CONTINUITY", "OPENOX_FULL_COPY", "OPENOX_OFFLINE_EDITS", "OPENOX_MODEL_ROUTE_PIN", "OPENOX_MODEL_CONNECTIONS"]) {
    process.env[gate] = "0";
    await f.restart();
    expect((await settings(f)).features.deviceContinuity).toBeUndefined();
    await replay();
    await routeRefused(await f.api(`${path}/messages`, "POST", { ...body, expectedModel: changed, requestId: crypto.randomUUID() }));
    process.env[gate] = "1";
  }
  expect(sent).toEqual(["first"]);
  expect((await view(f, id)).messages.filter((message: any) => message.role === "user")).toHaveLength(1);
}), 30_000);

test("PUX-14a a changed selection at readiness or removal at final admission leaves no input or receipt", () => offlineChat(async (f, id, route, sent) => {
  const path = `/api/conversations/${id}`, body = { text: "late draft", requestId: crypto.randomUUID(), expectedModel: route };
  const profile = f.host.profile, ready = profile.ready.bind(profile);
  f.host.relayChats.add(id);
  profile.ready = async (...args) => { await ready(...args); await profile.setModel(id, { ...route, modelId: "second" }); };
  await routeRefused(await f.api(`${path}/messages`, "POST", body));
  profile.ready = ready;
  expect((await profile.modelChoice(id))?.modelId).toBe("second");
  await profile.setModel(id, route);
  const actions = profile.messageActionsOwner(), admit = actions.admit.bind(actions);
  profile.messageActionsOwner = () => actions;
  actions.admit = async (...args) => {
    await f.host.removeMachine(route.provider, route.connectionId);
    return admit(...args);
  };
  await routeRefused(await f.api(`${path}/messages`, "POST", body));
  expect(rows(await settings(f), "custom")).toHaveLength(0);
  expect(f.host.relayChats.has(id)).toBe(true);
  expect((await f.api(`${path}/submissions/${body.requestId}`)).status).toBe(404);
  expect((await view(f, id)).messages).toEqual([]);
  expect(sent).toEqual([]);
}), 30_000);

test("MCA-06 an in-flight correction uses the original account and reasoning; the new default takes effect in a new chat", async () => {
  await fixture(async f => {
    const first = rows(await key(f, routed.provider, work), routed.provider)[0].connectionId;
    const both = rows(await key(f, routed.provider, personal, { action: "add" }), routed.provider);
    const second = both.find((item: { connectionId: string }) => item.connectionId !== first).connectionId;
    const one = { ...routed, connectionId: first, thinkingLevel: "high" }, two = { ...routed, connectionId: second, thinkingLevel: "low" };
    await f.json("/api/settings/default-model", "PUT", one);
    const id = await chat(f), started = Promise.withResolvers<void>(), release = Promise.withResolvers<Response>();
    const replies: { account: string; level: string; corrected: boolean }[] = [];
    f.on(openrouter.chat, hit => {
      const body = JSON.parse(hit.body);
      replies.push({ account: hit.headers.get("authorization") === `Bearer ${work}` ? "work" : hit.headers.get("authorization") === `Bearer ${personal}` ? "personal" : "unknown",
        level: body.reasoning?.effort ?? body.reasoning_effort, corrected: hit.body.includes("use the blue cover") });
      if (replies.length === 1) { started.resolve(); return release.promise; }
      return completions("Finished");
    });
    const path = `/api/conversations/${id}/messages`;
    await f.json(path, "POST", { text: "Check the plan" });
    try {
      await started.promise;
      await f.json("/api/settings/default-model", "PUT", two);
      expect((await f.json(path, "POST", { queue: crypto.randomUUID(), steer: true, text: "use the blue cover" })).steer).toBe(true);
    } finally { release.resolve(callTool("execute", { purpose: "Read plan", source: "return 1" })); }
    const finished = await f.until(() => view(f, id), data => !data.busy && !data.queued.length);
    expect(finished).toMatchObject({ busy: false, queued: [], summary: { model: one } });
    expect((await send(f, await chat(f, one))).summary.model).toEqual(one);
    expect((await send(f, await chat(f))).summary.model).toEqual(two);
    expect(replies).toEqual([{ account: "work", level: "high", corrected: false }, { account: "work", level: "high", corrected: true },
      { account: "work", level: "high", corrected: true }, { account: "personal", level: "low", corrected: false }]);
  }, pin, alone);
}, 45_000);

test("MCA-06a a recovered queued message cannot follow a changed model route or an ungated client", async () => {
  await fixture(async f => {
    const first = rows(await key(f, routed.provider, work), routed.provider)[0].connectionId;
    const both = rows(await key(f, routed.provider, personal, { action: "add" }), routed.provider);
    const second = both.find((item: { connectionId: string }) => item.connectionId !== first).connectionId;
    const route = { ...routed, connectionId: first, thinkingLevel: "high" };
    const id = await chat(f, route), file = join(f.host.paths.data, "queued-messages.json"), path = `/api/conversations/${id}`;
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<Response>(), received: string[] = [];
    f.on(openrouter.chat, hit => {
      if (hit.body.includes("waiting draft")) received.push(hit.headers.get("authorization") === `Bearer ${work}` ? "work" : "other");
      started.resolve();
      return release.promise.then(() => completions("Done"));
    });
    const queue = crypto.randomUUID();
    await f.json(`${path}/messages`, "POST", { text: "first" });
    let saved: string;
    try {
      await started.promise;
      await f.json(`${path}/messages`, "POST", { text: "waiting draft", queue });
      await f.host.queue.flush();
      saved = await readFile(file, "utf8");
      expect(saved).not.toContain(work);
      expect(JSON.parse(saved).items[0]).toMatchObject({ id: queue, held: true });
      await f.json(`${path}/queued/${queue}`, "DELETE");
    } finally { release.resolve(completions("Done")); }
    expect((await f.until(() => view(f, id), data => !data.busy)).busy).toBe(false);
    for (const [choice, enabled] of [[{ ...route, connectionId: second }, true], [{ ...route, thinkingLevel: "low" }, true], [route, false]] as const) {
      await f.json(path, "PATCH", { model: choice });
      await f.host.queue.flush();
      await writeFile(file, saved);
      process.env.OPENOX_MODEL_ROUTE_PIN = enabled ? "1" : "0";
      await f.restart();
      const after = await f.until(() => view(f, id), data => data.queued[0]?.held || !data.queued.length);
      expect(after.queued).toMatchObject([{ id: queue, held: true, text: "waiting draft" }]);
      expect(received).toEqual([]);
      expect((await f.json(`${path}/queued/take`, "POST")).items).toEqual([{ text: "waiting draft", files: [] }]);
    }
    await f.host.queue.flush();
    await writeFile(file, saved);
    process.env.OPENOX_MODEL_ROUTE_PIN = "1";
    await f.restart();
    const done = await f.until(() => view(f, id), data => !data.busy && !data.queued.length && received.length > 0);
    expect(done).toMatchObject({ busy: false, queued: [] });
    expect(received).toEqual(["work"]);
  }, pin, alone);
}, 60_000);

test("MCA-05 a single-account key needs an exact reconnect or confirmed replacement; stale choices cannot use a replacement, even on rollback", async () => {
  await fixture(async f => {
    const sent: string[] = [];
    f.on(openai.responses, hit => { sent.push(hit.headers.get("authorization")!); return responses("Hello"); });
    const a = rows(await key(f, "openai", work), "openai")[0].connectionId;
    const choice = { ...gpt, connectionId: a };
    await f.json("/api/settings/default-model", "PUT", choice);
    const id = await chat(f);
    for (const extra of [{}, { action: "add" }, { action: "reconnect", connectionId: a }, { action: "replace", connectionId: a }, { action: "replace", confirm: true, connectionId: crypto.randomUUID() }]) {
      await refused(f.api(keyPath("openai"), "PUT", { key: personal, ...extra }));
    }
    await refused(f.api("/api/settings/providers/openai/sign-in", "POST", {}));
    expect(f.opened).toEqual([]);
    expect((await key(f, "openai", work, { action: "reconnect", connectionId: a })).defaultModel).toEqual(choice);
    await send(f, id);
    const replaced = await key(f, "openai", personal, { action: "replace", confirm: true, connectionId: a });
    const b = rows(replaced, "openai")[0].connectionId;
    expect(b).not.toBe(a);
    expect(replaced.defaultModel).toBeNull();
    await refused(f.api(keyPath("openai"), "DELETE", { connectionId: a }));
    await refused(f.api("/api/settings/default-model", "PUT", gpt));
    await refused(f.api(`/api/conversations/${id}/messages`, "POST", { text: "no" }));
    await refused(f.api("/api/conversations", "POST", { model: choice }));
    const replacement = await chat(f, { ...choice, connectionId: b });
    await send(f, replacement);
    process.env.OPENOX_MODEL_CONNECTIONS = "0";
    await f.restart();
    await refused(f.api(`/api/conversations/${id}/messages`, "POST", { text: "no" }));
    await refused(f.api("/api/conversations", "POST", { model: gpt }));
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    expect((await view(f, replacement)).summary.model.connectionId).toBe(b);
    expect(sent).toEqual([`Bearer ${work}`, `Bearer ${personal}`]);
  }, on, alone);
}, 30_000);

test("MCA-01/03 an identical model on two actual loopback servers keeps the selected endpoint after rename and restart", async () => {
  const a = modelServer(["same"], "first endpoint"), b = modelServer(["same"], "second endpoint");
  try {
    await fixture(async f => {
      const pair = async (port: number) => (await f.json("/api/settings/machines", "POST", { name: "Studio", address: `http://127.0.0.1:${port}/v1` })).paired;
      const first = await pair(a.port!), second = await pair(b.port!);
      const firstChoice = { provider: first.id, connectionId: first.connectionId, modelId: "same" };
      expect(first.connectionId).toMatch(/^[a-f0-9-]{36}$/);
      await refused(f.api("/api/conversations", "POST", { model: { ...firstChoice, connectionId: second.connectionId } }));
      const firstChat = await chat(f, firstChoice), secondChat = await chat(f, { provider: second.id, connectionId: second.connectionId, modelId: "same" });
      await f.json(`/api/settings/machines/${first.id}`, "PUT", { name: "Home", connectionId: first.connectionId });
      await refused(f.api(`/api/settings/machines/${first.id}`, "PUT", { address: `http://127.0.0.1:${b.port}/v1` }));
      await f.restart();
      expect(row(await settings(f), first.connectionId).name).toBe("Home");
      expect(JSON.stringify((await send(f, firstChat)).messages)).toContain("first endpoint");
      expect(JSON.stringify((await send(f, secondChat)).messages)).toContain("second endpoint");
      await f.json(`/api/settings/machines/${first.id}`, "DELETE", { connectionId: first.connectionId });
      await refused(f.api(`/api/conversations/${firstChat}/messages`, "POST", { text: "no" }));
      expect((await usage(f)).connections.map((item: any) => item.connectionId).sort()).toEqual([first.connectionId, second.connectionId].sort());
    }, on, alone);
  } finally { a.stop(true); b.stop(true); }
}, 30_000);

test("MCA-04/05 cancelled, failed and racing sign-ins leave the previous key intact; no second OAuth account is offered", async () => {
  await fixture(async f => {
    const path = "/api/settings/providers/openrouter/sign-in";
    const a = rows(await key(f, "openrouter", work), "openrouter")[0].connectionId;
    const replace = { action: "replace", confirm: true, connectionId: a };
    await refused(f.api(path, "POST", {}));
    const cancelled = await f.json(path, "POST", replace);
    await f.json(`/api/settings/providers/sign-in/${cancelled.session}`, "DELETE");
    f.on(openrouter.keys, () => new Response("declined", { status: 401 }));
    expect((await finish(f, await f.json(path, "POST", replace))).state).toBe("failed");
    expect(row(await settings(f), a).label).toBe("…1234");
    f.on(openrouter.keys, () => Response.json({ key: openrouter.key }));
    const racing = await f.json(path, "POST", replace);
    const b = rows(await key(f, "openrouter", personal, replace), "openrouter")[0].connectionId;
    expect((await finish(f, racing)).state).toBe("failed");
    expect(row(await settings(f), b).account).toBeUndefined();
    expect((await finish(f, await f.json(path, "POST", { ...replace, connectionId: b }))).state).toBe("signedIn");
    const account = rows(await settings(f), "openrouter")[0];
    expect(account.account).toBe("signedIn");
    expect(account.connectionId).not.toBe(b);
    await refused(f.api(path, "POST", { action: "add" }));
    await refused(f.api(keyPath("openrouter"), "DELETE", { connectionId: account.connectionId }));
    await refused(f.api("/api/settings/providers/openrouter/account", "DELETE", { connectionId: b }));
    const reconnect = { action: "reconnect", connectionId: account.connectionId };
    f.on(openrouter.keys, () => Response.json({ key: "fixture-different-account" }));
    expect((await finish(f, await f.json(path, "POST", reconnect))).state).toBe("failed");
    f.on(openrouter.keys, () => Response.json({ key: openrouter.key }));
    expect((await finish(f, await f.json(path, "POST", reconnect))).state).toBe("signedIn");
    expect(row(await settings(f), account.connectionId).account).toBe("signedIn");
    await f.json("/api/settings/providers/openrouter/account", "DELETE", { connectionId: account.connectionId });
    expect(rows(await settings(f), "openrouter")).toHaveLength(0);
    expect(JSON.stringify(f.host.logs.snapshot())).not.toContain(openrouter.key);
  }, on, alone);
}, 30_000);

test("MCA-05/07 mismatched, disabled or refused credentials cannot reach another provider; accounting uses dispatch identity even for a late reply", async () => {
  await fixture(async f => {
    const first = rows(await key(f, "openai", work), "openai")[0];
    const other = rows(await key(f, "openrouter", personal), "openrouter")[0];
    await refused(f.api("/api/settings/providers/github-copilot/sign-in", "POST", {}));
    await refused(f.api(keyPath("github-copilot"), "PUT", { key: personal }));
    await refused(f.api(keyPath("google-vertex"), "PUT", { key: personal }));
    await refused(f.api("/api/settings/providers/google-vertex/adc", "PUT", { project: "fixture", location: "global" }));
    for (const connectionId of [null, "", 0, crypto.randomUUID(), other.connectionId]) {
      await refused(f.api("/api/conversations", "POST", { model: { ...gpt, connectionId } }));
    }
    const choice = { ...gpt, connectionId: first.connectionId };
    await refused(f.api("/api/conversations", "POST", { model: { ...choice, thinkingLevel: "max" } }));
    const id = await chat(f, choice);
    f.on(openai.responses, () => Response.json({ error: { message: "invalid api key" } }, { status: 401 }));
    await send(f, id);
    expect(row(await settings(f), first.connectionId).status.state).toBe("keyRefused");
    const reply = Promise.withResolvers<Response>();
    f.on(openai.responses, () => reply.promise);
    const pending = send(f, id);
    await f.until(async () => f.hits.length, n => n >= 2);
    const replaced = await key(f, "openai", personal, { action: "replace", confirm: true, connectionId: first.connectionId });
    reply.resolve(responses("Late"));
    await pending;
    const current = rows(replaced, "openai")[0].connectionId;
    expect(row(await settings(f), current).status).toBeUndefined();
    expect(f.hits.map(hit => hit.url)).toEqual([openai.responses, openai.responses]);
    expect((await usage(f)).connections).toMatchObject([{ connectionId: first.connectionId, models: [{ replies: 1, input: 5 }] }]);
  }, on, alone);
}, 30_000);

test("MCA-02/05 rollback preserves a sole legacy account but never silently changes it", async () => {
  await fixture(async f => {
    const sent: string[] = [];
    f.on(openai.responses, hit => { sent.push(hit.headers.get("authorization")!); return responses("Hello"); });
    await key(f, "openai", work);
    await f.json("/api/settings/default-model", "PUT", gpt);
    const old = await chat(f);
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    const connectionId = (await settings(f)).defaultModel.connectionId, newer = await chat(f);
    process.env.OPENOX_MODEL_CONNECTIONS = "0";
    await f.restart();
    expect((await settings(f)).defaultModel).toEqual(gpt);
    await refused(f.api(keyPath("openai"), "PUT", { key: personal }));
    await send(f, old);
    await send(f, newer);
    expect(sent).toEqual([`Bearer ${work}`, `Bearer ${work}`]);
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    expect((await settings(f)).defaultModel).toEqual({ ...gpt, connectionId });
    expect((await usage(f)).connections).toMatchObject([{ connectionId, models: [{ replies: 2 }] }]);
  }, { ...on, OPENOX_MODEL_CONNECTIONS: "0" }, alone);
}, 30_000);

test("MCA-05 an orphaned legacy conversation cannot adopt a later account by forking or rerunning", async () => {
  await fixture(async f => {
    f.on(openai.responses, () => responses("A reply"));
    await key(f, "openai", work);
    const id = await chat(f, gpt);
    const { entry } = (await send(f, id)).blocks.find((block: any) => block.kind.type === "userText").kind;
    await f.json(keyPath("openai"), "DELETE");
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    await key(f, "openai", personal);
    await refused(f.api(`/api/conversations/${id}/messages`, "POST", { text: "no" }));
    await refused(f.api(`/api/conversations/${id}/branch`, "POST", { entry }));
    await refused(f.api(`/api/conversations/${id}/rerun`, "POST", { entry }));
    expect(f.hits).toHaveLength(1);
  }, { ...on, OPENOX_MODEL_CONNECTIONS: "0" }, alone);
}, 30_000);

test("MCA-03/05 Goal schedules show the bound connection, not whichever key remains", async () => {
  await fixture(async f => {
    await key(f, "openrouter", work);
    const id = await chat(f, routed);
    const store = new ScheduleStore(join(f.host.paths.profiles, f.host.settings.profile.id, "vm/state"), () => {});
    const schedule = (model: typeof routed & { connectionId?: string }) => store.create({
      name: "Fixture", prompt: "Check", services: [], condition: null, deadline: null, conversationId: null,
      recurrence: { type: "daily", hour: 2, minute: 0, timeZone: "UTC" },
      goal: { id: crypto.randomUUID(), conversationId: id, model, timeZone: "UTC" },
    }, Date.now(), { key: crypto.randomUUID(), enabled: false });
    const first = (await schedule(routed)).schedule.id;
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    const a = rows(await settings(f), "openrouter")[0].connectionId;
    const b = rows(await key(f, "openrouter", personal, { action: "add" }), "openrouter").find((item: any) => item.connectionId !== a).connectionId;
    const second = (await schedule({ ...routed, connectionId: b })).schedule.id;
    await f.restart();
    const read = async (id: string) => (await f.json("/api/schedules")).schedules.find((item: any) => item.id === id);
    expect(await read(first)).toMatchObject({ modelAvailable: true, goal: { model: { ...routed, connectionId: a } } });
    expect(await read(second)).toMatchObject({ modelAvailable: true, goal: { model: { ...routed, connectionId: b } } });
    await f.json(keyPath("openrouter"), "DELETE", { connectionId: a });
    await f.restart();
    expect((await read(first)).modelAvailable).toBe(false);
    expect((await read(second)).modelAvailable).toBe(true);
    expect(f.hits).toEqual([]);
  }, { ...on, OPENOX_MODEL_CONNECTIONS: "0" }, alone);
}, 30_000);

test("MCA-05 reject an implicit Gemini replacement before verification; usage stays independently gated", async () => {
  await fixture(async f => {
    f.on(google, () => Response.json({ models: [] }));
    await key(f, "google", work);
    await refused(f.api(keyPath("google"), "PUT", { key: personal }));
    expect(f.hits).toHaveLength(1);
    f.on(openai.responses, () => responses("Hello"));
    const connectionId = rows(await key(f, "openai", work), "openai")[0].connectionId;
    await send(f, await chat(f, { ...gpt, connectionId }));
    expect(row(await settings(f), connectionId).status.state).toBe("working");
    expect((await f.api("/api/settings/usage")).status).toBe(404);
  }, { ...on, OPENOX_MODEL_USAGE: "0" }, alone);
}, 30_000);

test("MCA-04/07 a check that finishes after removal cannot restore the old report or mark a new key working", async () => {
  await fixture(async f => {
    const a = rows(await key(f, "openrouter", work), "openrouter")[0].connectionId;
    const reply = Promise.withResolvers<Response>();
    f.on("https://openrouter.ai/api/v1/key", () => reply.promise);
    const checking = f.api(`/api/settings/connections/${a}/check`, "POST", {});
    await f.until(async () => f.hits.length, n => n === 1);
    await f.json(keyPath("openrouter"), "DELETE", { connectionId: a });
    const b = rows(await key(f, "openrouter", personal), "openrouter")[0].connectionId;
    reply.resolve(Response.json({ data: { usage_monthly: 37 } }));
    await refused(checking);
    expect(row(await settings(f), b).status).toBeUndefined();
    expect((await usage(f)).reported).toEqual([]);
  }, on, alone);
}, 30_000);

test("MCA-07 Copilot honors the authorized model list, refreshes only its own grant and becomes unavailable when disabled", async () => {
  await fixture(async f => {
    let issued = 0;
    f.on(github.device, () => deviceCode());
    f.on(github.token, () => granted());
    f.on(github.copilot, () => copilotToken(++issued, issued === 1 ? 60 : 1800));
    f.on(`${github.api}/models`, () => copilotModels("gemini-3.8-flash"));
    f.on(`${github.api}/chat/completions`, () => completions("Hello"));
    const login = await f.json("/api/settings/providers/github-copilot/sign-in", "POST", {});
    const signed = await f.until(() => f.json(`/api/settings/providers/sign-in/${login.session}`), data => data.state !== "waiting");
    expect(signed.state).toBe("signedIn");
    const choice = { provider: "github-copilot", modelId: "gemini-3.8-flash", connectionId: signed.connectionId };
    await refused(f.api("/api/conversations", "POST", { model: { ...choice, modelId: "gpt-5.6-luna" } }));
    const id = await chat(f, choice);
    await send(f, id);
    expect(f.hits.at(-1)?.headers.get("authorization")).toBe(`Bearer ${copilotAccess(2)}`);
    const before = f.hits.length;
    process.env.OPENOX_COPILOT_SIGNIN = "0";
    await f.restart();
    await refused(f.api(`/api/conversations/${id}/messages`, "POST", { text: "no" }));
    await refused(f.api("/api/conversations", "POST", { model: choice }));
    expect(f.hits).toHaveLength(before);
    process.env.OPENOX_COPILOT_SIGNIN = "1";
    await f.restart();
    expect((await send(f, id)).summary.model).toEqual(choice);
    expect(issued).toBe(2);
  }, { ...on, OPENOX_COPILOT_SIGNIN: "1" }, alone);
}, 30_000);

test("MCA-03 a reasoning change keeps one connection and model total with the actual per-level counts", async () => {
  await fixture(async f => {
    f.on(openai.responses, () => responses("Hello"));
    const connectionId = rows(await key(f, "openai", work), "openai")[0].connectionId;
    const id = await chat(f, { ...gpt, connectionId });
    await send(f, id);
    const low = { ...gpt, connectionId, thinkingLevel: "low" };
    await f.json(`/api/conversations/${id}`, "PATCH", { model: low });
    await send(f, id);
    expect(row(await settings(f), connectionId).status).toMatchObject({ state: "working", modelId: low.modelId, thinkingLevel: "low" });
    await f.restart();
    const ledger = (await usage(f)).connections;
    expect(ledger).toMatchObject([{ connectionId, models: [{ id: gpt.modelId, replies: 2, input: 10, levels: [
      { thinkingLevel: "high", replies: 1, input: 5 }, { thinkingLevel: "low", replies: 1, input: 5 },
    ] }] }]);
  }, on, alone);
}, 30_000);

test("MCA-02 a Host tool selecting an unambiguous model retains the exact key when the pending change applies", async () => {
  await fixture(async f => {
    execute(f, `return await ox.conversation.setModel({purpose:"Choose the fixture model",selection:{provider:"openai",model:"gpt-5.2",thinkingLevel:"high"}})`);
    f.on(openai.responses, () => responses("New choice"));
    const a = rows(await key(f, "openrouter", work), "openrouter")[0].connectionId;
    const b = rows(await key(f, "openai", personal), "openai")[0].connectionId;
    const id = await chat(f, { ...routed, connectionId: a });
    await send(f, id);
    expect(f.hits.filter(hit => hit.url === openrouter.chat)).toHaveLength(2);
    const changed = await f.until(() => view(f, id), current => current.summary.model.connectionId === b);
    expect(changed.summary.model).toEqual({ ...gpt, connectionId: b });
    await send(f, id);
    expect(f.hits.at(-1)?.headers.get("authorization")).toBe(`Bearer ${personal}`);
  }, on, alone);
}, 30_000);

test("MCA-05 a pending provider removal cannot delete a new server registered under the same provider", async () => {
  const first = modelServer(["same"], "first"), second = modelServer(["same"], "second");
  try {
    await fixture(async f => {
      const custom = "/api/settings/providers/custom";
      const save = async (port: number) => rows(await f.json(custom, "PUT", { baseUrl: `http://127.0.0.1:${port}/v1`, models: ["same"] }), "custom")[0].connectionId;
      const a = await save(first.port!);
      const connectionId = rows(await key(f, "openrouter", work), "openrouter")[0].connectionId;
      const id = await chat(f, { ...routed, connectionId });
      execute(f, `return await ox.provider.delete({purpose:"Remove the fixture server",id:"custom"})`);
      await f.json(`/api/conversations/${id}/messages`, "POST", { text: "remove fixture" });
      const pending = await f.until(() => view(f, id), data => !!data.pendingPrompt);
      expect(pending.pendingPrompt?.id).toBeTruthy();
      await f.json(custom, "DELETE", { connectionId: a });
      const b = await save(second.port!);
      await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: pending.pendingPrompt.id, answer: "Approve" });
      await f.until(() => view(f, id), data => !data.busy);
      expect(row(await settings(f), b)?.configured).toBe(true);
      expect((await settings(f)).defaultModel).toBeNull();
      const chosen = await chat(f, { provider: "custom", modelId: "same", connectionId: b });
      expect(JSON.stringify((await send(f, chosen)).messages)).toContain("second");
    }, on, alone);
  } finally { first.stop(true); second.stop(true); }
}, 30_000);

test("MCA-05 malformed choices never invoke a default and server credentials cannot become a public endpoint label", async () => {
  const server = modelServer(["same"]);
  try {
    await fixture(async f => {
      await key(f, "openai", work);
      for (const model of [false, "", null]) await refused(f.api("/api/conversations", "POST", { model }));
      const baseUrl = `http://fixture:${personal}@127.0.0.1:${server.port}/v1`;
      await refused(f.api("/api/settings/providers/custom", "PUT", { baseUrl, models: ["same"] }));
      expect(JSON.stringify(await settings(f))).not.toContain(personal);
      expect(f.hits).toEqual([]);
    }, on, alone);
  } finally { server.stop(true); }
}, 30_000);

test("MCA-05 explicit Vertex metadata is single-account, gated and cannot be replaced by a key", async () => {
  await fixture(async f => {
    const directory = join(f.host.paths.data, "google-adc"), path = "/api/settings/providers/google-vertex/adc";
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "application_default_credentials.json"), "{}", { mode: 0o600 });
    const info = { project: "fixture-project", location: "global" };
    const provider = rows(await f.json(path, "PUT", info), "google-vertex")[0];
    const choice = { provider: provider.id, connectionId: provider.connectionId, modelId: provider.models[0].id };
    const id = await chat(f, choice);
    await refused(f.api(path, "PUT", { ...info, project: "different-project" }));
    await refused(f.api(keyPath(provider.id), "PUT", { key: work }));
    process.env.OPENOX_VERTEX_ADC = "0";
    await f.restart();
    await refused(f.api("/api/conversations", "POST", { model: choice }));
    process.env.OPENOX_VERTEX_ADC = "1";
    await f.restart();
    expect((await view(f, id)).summary.model).toEqual(choice);
    await f.json(path, "DELETE", { connectionId: choice.connectionId });
    expect((await settings(f)).defaultModel).toBeNull();
    expect(f.hits).toEqual([]);
  }, { ...on, OPENOX_VERTEX_ADC: "1" }, alone);
}, 30_000);

test("MCA-03/05 shared picker choices survive a Host round trip without matching by label or provider", async () => {
  await fixture(async f => {
    const first = rows(await key(f, "openrouter", work), "openrouter")[0].connectionId;
    const both = await key(f, "openrouter", personal, { action: "add" });
    const second = rows(both, "openrouter").find((item: any) => item.connectionId !== first).connectionId;
    const { selectionFor, providerFor, connectionName, offered, recentChoices } = await import("../../../../../apps/linux/web/model-selection");
    const a = row(both, first), b = row(both, second);
    expect(connectionName(both, a)).not.toBe(connectionName(both, b));
    const fromWork = selectionFor(a, routed.modelId, "high"), fromHome = selectionFor(b, routed.modelId, "low");
    await f.json("/api/settings/default-model", "PUT", fromWork);
    const id = await chat(f, fromHome);
    await f.restart();
    const kept = (await view(f, id)).summary.model, current = await settings(f);
    expect(providerFor(current, kept)?.connectionId).toBe(second);
    expect(providerFor(current, routed)).toBeUndefined();
    const mixed = { ...current, providers: [{ ...a, connectionId: undefined }] };
    expect(offered(mixed, routed)).toBe(false);
    expect(offered({ ...mixed, modelConnections: false }, routed)).toBe(true);
    expect(recentChoices(kept, current.defaultModel, [fromWork, fromHome])).toEqual([fromHome, fromWork]);
    const removed = await f.json(keyPath("openrouter"), "DELETE", { connectionId: second });
    expect(providerFor(removed, kept)).toBeUndefined();
    expect(providerFor(removed, removed.defaultModel)?.connectionId).toBe(first);
  }, on, alone);
}, 30_000);

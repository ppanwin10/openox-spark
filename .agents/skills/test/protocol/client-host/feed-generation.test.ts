import { expect, test } from "bun:test";
import { bulletin, discoverySettings } from "./fixtures/discovery-records";
import { callTool, lastUser, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

const checked = { ...discoverySettings, OPENOX_NATIVE_APPS: "1", OPENOX_CHECKED_FEED: "1" };
const feed = "/api/feed";
const original = (id: string) => `${feed}/generations/${id}`;
const start = (f: Fixture, key: string, body: object) => f.api(`${feed}/generate`, "POST", body, { "idempotency-key": key });

function publish(model: Model, id: string, items: typeof bulletin[]) {
  model.plan = request => {
    if (request.messages.at(-1)?.role !== "user") return completions("Finished.");
    expect(JSON.stringify(request.messages)).toContain(id);
    return callTool("execute", { purpose: "Report the gallery update",
      source: `return await ox.feed.publish(${JSON.stringify({ purpose: "Share the gallery bulletin", generationId: id, items })});` });
  };
}

test("NXW-94/95: Generate is bound to a reviewed default, caller, revision, previous run and original receipt", () => fixture(async f => {
  const model = await useModel(f);
  const { prompt, generationReview: review } = await f.json(feed);
  const settings = await f.json("/api/settings");
  expect(review).toMatchObject({ model: settings.defaultModel, previous: null,
    scope: { connection: settings.profile.id, epoch: settings.contentEpoch } });
  expect(review.scope.device).toBeString();
  expect(review.model.connectionId).toBeString();
  expect((await f.json("/api/ideas")).generationReview).toBeUndefined();
  const key = crypto.randomUUID(), body = { expectedRevision: prompt.revision, review };
  for (const change of [{ scope: { ...review.scope, connection: crypto.randomUUID() } }, { scope: { ...review.scope, device: "another" } },
    { scope: { ...review.scope, epoch: settings.contentEpoch + 1 } }, { previous: crypto.randomUUID() },
    ...[{ connectionId: crypto.randomUUID() }, { provider: "another" }, { modelId: "another" }, { thinkingLevel: "high" }]
      .map(patch => ({ model: { ...review.model, ...patch } }))]) {
    expect((await start(f, key, { ...body, review: { ...review, ...change } })).status).toBe(409);
  }
  expect((await start(f, key, { ...body, expectedRevision: prompt.revision + 1 })).status).toBe(409);
  expect((await start(f, "not-a-uuid", body)).status).toBe(400);
  expect((await start(f, key, { ...body, review: { ...review, extra: true } })).status).toBe(400);
  expect((await f.api(original(key))).status).toBe(404);
  expect((await f.json("/api/conversations")).items).toHaveLength(0);
  expect(model.requests).toHaveLength(0);
  model.hold();
  try {
    const responses = await Promise.all([start(f, key, body), start(f, key, body)]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 202]);
    const saved = await f.json(original(key));
    expect(saved).toMatchObject({ id: key, kind: "feed", prompt: prompt.text, promptRevision: prompt.revision, status: "running" });
    expect(responses.find(r => r.status === 202)?.headers.get("location")).toBe(original(key));
    for (const response of responses) expect(await response.json()).toMatchObject({ generation: { id: key, conversationId: saved.conversationId } });
    expect(await f.until(() => Promise.resolve(model.requests.length), n => n > 0)).toBe(1);
    expect(await view(f, saved.conversationId)).toMatchObject({ summary: { model: review.model, background: true } });
    expect((await f.json("/api/conversations/main")).id).toBeNull();
    expect((await start(f, key, { ...body, review: { ...review, previous: key } })).status).toBe(409);
    expect((await start(f, crypto.randomUUID(), body)).status).toBe(409);
  } finally { model.release(); }
  expect(await f.until(() => f.json(original(key)), x => x.status !== "running")).toMatchObject({ status: "incomplete" });
  expect((await start(f, crypto.randomUUID(), body)).status).toBe(409);
  const next = (await f.json(feed)).generationReview;
  expect(next.previous).toBe(key);
  await f.json("/api/settings/default-model", "PUT", { ...review.model, modelId: settings.providers
    .find((p: { id: string }) => p.id === review.model.provider).models.find((m: { id: string }) => m.id !== review.model.modelId).id });
  expect((await start(f, crypto.randomUUID(), { ...body, review: next })).status).toBe(409);
  await f.restart();
  expect(await f.json(original(key))).toMatchObject({ id: key, status: "incomplete" });
  expect((await start(f, key, body)).status).toBe(200);
  expect((await f.json("/api/conversations")).items).toHaveLength(1);
  expect(model.requests).toHaveLength(1);
  process.env.OPENOX_CHECKED_FEED = "0";
  expect((await f.json(feed)).generationReview).toBeUndefined();
  expect((await start(f, key, body)).status).toBe(403);
}, checked, { name: "feed-review", browser: false }), 60_000);

test("NXW-96: the original Feed decision distinguishes approved publication from a blocked request and no updates", () => fixture(async f => {
  const model = await useModel(f);
  for (const [policy, expected] of [["ask", "completed"], ["block", "incomplete"], ["allow", "noUpdate"]] as const) {
    await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.feed.publish", policy });
    const page = await f.json(feed), key = crypto.randomUUID();
    publish(model, key, policy === "allow" ? [] : [bulletin]);
    const response = await start(f, key, { expectedRevision: page.prompt.revision, review: page.generationReview });
    expect(response.status).toBe(202);
    const { generation } = await response.json();
    expect(generation.id).toBe(key);
    const current = await f.until(() => view(f, generation.conversationId), value => value.pendingPrompt || !value.busy);
    if (policy === "ask") {
      expect(await f.json(original(key))).toMatchObject({ status: "running", awaitingDecision: true });
      expect(JSON.stringify(current.pendingPrompt)).toContain("Feed");
      expect((await f.json(feed)).items).toEqual([]);
      await f.json(`/api/conversations/${generation.conversationId}/respond`, "POST",
        { promptId: current.pendingPrompt.id, answer: "Approve" });
    } else expect(current.pendingPrompt).toBeFalsy();
    const receipt = await f.until(() => f.json(original(key)), result => !["running", "preparing"].includes(result.status));
    expect(receipt).toMatchObject({ id: key, status: expected, publicationCount: policy === "ask" ? 1 : policy === "allow" ? 0 : null });
    expect((await f.json(feed)).items).toHaveLength(1);
  }
  expect((await f.json("/api/conversations/main")).id).toBeNull();
  expect((await f.json("/api/goals")).goals).toEqual([]);
  expect(f.opened).toEqual([]);
}, checked, { name: "feed-decision", browser: false }), 70_000);

test("NXW-97: Stop on an old generation cannot cancel a later message in its original chat", () => fixture(async f => {
  const model = await useModel(f);
  const { prompt } = await f.json(feed);
  const { generation } = await (await start(f, crypto.randomUUID(), { expectedRevision: prompt.revision })).json();
  const path = original(generation.id);
  const chat = generation.conversationId;
  expect(await f.until(() => f.json(path), g => g.status === "incomplete")).toMatchObject({ status: "incomplete" });
  model.hold();
  try {
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Which day is quieter?" });
    expect(await f.until(() => Promise.resolve(model.active), active => active === 1)).toBe(1);
    expect(lastUser(model.requests.at(-1)!)).toBe("Which day is quieter?");
    const stop = await f.api(`${path}/stop`, "POST", {});
    expect({ status: stop.status, cancelled: (await f.json(path)).cancelRequestedAt !== null }).toEqual({ status: 409, cancelled: false });
    expect((await view(f, chat)).busy).toBeTrue();
  } finally { model.release(); }
  expect(await f.until(() => view(f, chat), v => !v.busy)).toMatchObject({ busy: false, error: null });
  expect(model.requests).toHaveLength(2);
}, checked, { name: "feed-stop", browser: false }), 60_000);

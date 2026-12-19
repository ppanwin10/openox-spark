import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { bulletin, discoveryConversation, discoverySettings, proposal } from "./fixtures/discovery-records";
import { callTool, lastUser, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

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

test("NXW-99c: a generation cannot take a replacement model between readiness and admission", () => fixture(async f => {
  const model = await useModel(f), profile = f.host.profile, ready = profile.ready.bind(profile);
  const { generationReview: review, prompt } = await f.json(feed), key = crypto.randomUUID();
  const other = (await f.json("/api/settings")).providers.find((p: { id: string }) => p.id === review.model.provider)
    .models.find((m: { id: string }) => m.id !== review.model.modelId);
  expect(other).toBeDefined();
  let swapped = false;
  profile.ready = async (...args) => {
    await ready(...args);
    await profile.setModel(args[0], { ...review.model, modelId: other.id });
    swapped = true;
  };
  const body = { review, expectedRevision: prompt.revision };
  try {
    const response = await start(f, key, body);
    const result = await f.until(() => f.json(original(key)), g => g.status !== "running" && g.status !== "preparing");
    expect(swapped).toBeTrue();
    expect({ accepted: response.ok, calls: model.requests.length, submitted: result.submittedAt }).toEqual({ accepted: false, calls: 0, submitted: null });
    expect(await profile.submissionStatus(result.conversationId, key)).toBeNull();
    expect((await view(f, result.conversationId)).messages).toEqual([]);
    expect((await start(f, key, body)).status).toBe(200);
    expect(model.requests).toHaveLength(0);
  } finally { profile.ready = ready; }
}, checked, { name: "feed-route-race", browser: false }), 30_000);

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

for (const phone of [false, true]) {
  test(`NXW-98: ${phone ? "touch" : "desktop"} checks a lost Feed request before another Generate`, () => fixture(async f => {
    const model = await useModel(f), width = phone ? 390 : 1200;
    const page = await f.open(phone ? f.phone : f.mac, width, { hash: "#/feed", dark: phone, touch: phone, language: phone ? "zh" : "en" });
    page.setDefaultTimeout(7_000);
    const generate = page.getByTestId("feed-generate"), check = page.getByTestId("feed-check-generation");
    const retry = page.getByTestId("feed-retry-generation"), status = page.getByTestId("discovery-generation-status");
    const writes: { key: string; body: unknown }[] = [], checks: string[] = [];
    try {
      await generate.waitFor();
      expect(await page.getByTestId("feed-generation-model").count()).toBe(1);
      expect(await page.getByTestId("feed-generation-model").innerText()).toContain("DeepSeek");
      await shot(page, `offer-${width}`);
      expect(model.requests).toHaveLength(0);
      await page.route("**/api/feed/generate", async route => {
        const req = route.request(), key = req.headers()["idempotency-key"]!;
        writes.push({ key, body: req.postDataJSON() });
        if (phone && writes.length === 1) return route.fulfill({ status: 503, json: { error: "Not submitted" } });
        publish(model, key, []);
        const response = await route.fetch(), result = await response.json();
        if (!phone) result.generation.id = crypto.randomUUID();
        await route.fulfill({ response, json: result });
      });
      await page.route("**/api/feed/generations/*", async route => {
        const req = route.request();
        checks.push(`${req.method()} ${new URL(req.url()).pathname}`);
        if (checks.length === 1) return route.fulfill({ status: 503, json: { error: "No answer" } });
        await route.continue();
      });
      await generate.click();
      await check.waitFor();
      expect(await generate.isEnabled()).toBeFalse();
      await shot(page, `uncertain-${width}`);
      await check.click();
      await page.getByTestId("feed-check-failed").waitFor();
      expect(writes).toHaveLength(1);
      expect(await retry.count()).toBe(0);
      await page.goto(`${f.origin}/#/ideas`);
      await page.getByTestId("discovery-page-ideas").waitFor();
      await page.goto(`${f.origin}/#/feed`);
      await check.click();
      if (phone) {
        await retry.waitFor();
        await shot(page, "missing-390");
        expect(model.requests).toHaveLength(0);
        await retry.click();
      }
      await status.filter({ hasText: phone ? "这次没有发布内容" : "No items published" }).waitFor();
      expect(checks).toEqual(Array(2).fill(`GET ${original(writes[0]!.key)}`));
      expect(writes).toEqual(Array(phone ? 2 : 1).fill(writes[0]));
      expect((await f.json(original(writes[0]!.key))).publicationCount).toBe(0);
      expect((await f.json("/api/conversations")).items).toHaveLength(1);
      expect((await f.json("/api/conversations/main")).id).toBeNull();
      expect(model.requests).toHaveLength(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTrue();
      await shot(page, `empty-${width}`);
    } finally { await page.context().close(); }
  }, checked, { name: "feed-lost" }), 60_000);
}

test("NXW-98: rich Feed can stop only the held run, and opens its original publication decision", () => fixture(async f => {
  const model = await useModel(f);
  const page = await f.open(f.phone, 390, { hash: "#/feed", touch: true });
  page.setDefaultTimeout(8_000);
  const generate = page.getByTestId("feed-generate"), stop = page.getByTestId("discovery-stop");
  const status = page.getByTestId("discovery-generation-status");
  try {
    model.hold();
    await generate.click();
    await stop.waitFor();
    const first = (await f.json(feed)).generation;
    expect(first.status).toBe("running");
    expect(await generate.isEnabled()).toBeFalse();
    await shot(page, "working-390");
    const repeated = await status.getByText("Generating", { exact: true }).count();
    await stop.click();
    await status.filter({ hasText: "Generation stopped" }).waitFor();
    model.release();
    expect((await f.json(original(first.id))).status).toBe("cancelled");
    await shot(page, "stopped-390");
    await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.feed.publish", policy: "ask" });
    await page.route("**/api/feed/generate", async route => {
      publish(model, route.request().headers()["idempotency-key"]!, [bulletin]);
      await route.continue();
    });
    await generate.click();
    await status.filter({ hasText: "Needs your decision" }).waitFor();
    const next = (await f.json(feed)).generation;
    expect(next.id).not.toBe(first.id);
    await shot(page, "decision-390");
    const open = page.getByTestId("discovery-generation-open");
    const review = await open.boundingBox(), cancel = await stop.boundingBox();
    expect({ repeated, waitingSpinner: await generate.locator(".spinner").count(),
      together: Math.abs(review!.y - cancel!.y) < 1 }).toEqual({ repeated: 0, waitingSpinner: 0, together: true });
    await open.click();
    await page.waitForURL(`${f.origin}/#/discuss/c/${next.conversationId}?from=%23%2Ffeed`);
    await page.getByTestId("space-context-chat").getByText(/gallery/i).first().waitFor();
    expect((await f.json(feed)).items).toEqual([]);
    await shot(page, "approval-390");
    const actions = page.locator('[data-testid="space-context-chat"] :is([data-testid="space-context-close"], [data-testid="approval-details"], .request-options button)');
    const targets = await actions.evaluateAll(rows => rows.map(row => {
      const box = row.getBoundingClientRect();
      return { action: row.getAttribute("data-testid"), width: box.width, height: box.height };
    }));
    expect(targets.length).toBeGreaterThanOrEqual(4);
    expect(targets.filter(v => v.width < 44 || v.height < 44)).toEqual([]);
    expect((await view(f, next.conversationId)).pendingPrompt).toBeTruthy();
  } finally { model.release(); await page.context().close(); }
}, checked, { name: "feed-stop-ui" }), 60_000);

test("NXW-98b: returning before the response fails keeps the original check and Host guard", () => fixture(async f => {
  const model = await useModel(f), page = await f.open(f.mac, 1200, { hash: "#/feed" });
  const release = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
  page.setDefaultTimeout(6_000);
  let writes = 0;
  try {
    await page.addInitScript(() => Reflect.set(window, "openoxNative", { platform: "macos", hostSwitch: true, showHosts() {}, previewWorkspace() {} }));
    await page.reload();
    const inspect = () => page.evaluate(() => (window as Window & { openoxHostSwitch?(action: string, id: string): string })
      .openoxHostSwitch?.("inspect", crypto.randomUUID()));
    const generate = page.getByTestId("feed-generate");
    await page.route("**/api/feed/generate", async route => {
      writes++; started.resolve(); await release.promise;
      await route.fulfill({ status: 503, json: { error: "Interrupted" } });
    });
    await generate.click();
    await started.promise;
    await page.goto(`${f.origin}/#/ideas`);
    await page.getByTestId("discovery-page-ideas").waitFor();
    expect(await inspect()).toBe("pending");
    await page.goto(`${f.origin}/#/feed`);
    await generate.waitFor();
    expect(await generate.isEnabled()).toBeFalse();
    release.resolve();
    await page.getByTestId("feed-check-generation").click();
    await page.getByTestId("feed-retry-generation").waitFor();
    expect(await inspect()).toBe("pending");
    await page.getByTestId("feed-generation-recovery").getByRole("button", { name: "Cancel" }).click();
    await page.locator('[data-testid="feed-generate"]:enabled').waitFor();
    expect(await inspect()).toBe("ready");
    expect(writes).toBe(1);
    expect(model.requests).toHaveLength(0);
  } finally { release.resolve(); await page.context().close(); }
}, checked, { name: "return-feed" }), 60_000);

test("NXW-99b: a stranded request without a generation chat never suggests opening one", () => fixture(async f => {
  const model = await useModel(f), { prompt } = await f.json(feed);
  await f.host.profile.discovery.prepare("feed", crypto.randomUUID(), { expectedRevision: prompt.revision });
  const page = await f.open(f.phone, 390, { touch: true, hash: "#/feed" });
  try {
    const status = page.getByTestId("discovery-generation-status");
    await status.waitFor();
    expect(await status.innerText()).not.toMatch(/inspect/i);
    expect(await page.getByTestId("discovery-generation-open").count()).toBe(0);
    await page.getByTestId("feed-generate").click();
    await page.getByTestId("dialog").waitFor();
    await shot(page, "restart-390");
    await page.keyboard.press("Escape");
    expect(model.requests).toEqual([]);
  } finally { await page.context().close(); }
}, checked, { name: "feed-unknown" }), 45_000);

test.if(process.platform === "darwin")("NXW-99: paired Swift Feed control checks a lost result, the original decision and a separate Stop", async () => {
  const work = await mkdtemp(join(tmpdir(), "feed-client-"));
  try {
    const app = await workspaceCaller(work, "workspace-discovery");
    await fixture(async f => {
      const { chat, post, idea, other, list, model } = await discoveryConversation(f);
      const requests = model.requests.length, main = await f.json("/api/conversations/main");
      const run = async (action: string, request: string) => {
        const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id,
          chat, post, idea, other, action, request, words: proposal.action, citation: bulletin.sources[0]!.url, why: bulletin.why };
        const caller = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
        const output = await new Response(caller.stdout).text();
        expect(await caller.exited).toBe(0);
        expect(output.trim()).toBe(action);
      };
      const first = crypto.randomUUID(), second = crypto.randomUUID();
      const admitted: string[] = [];
      const originalRequest = f.host.withContentRequest.bind(f.host);
      f.host.withContentRequest = async <T>(req: Request, mutation: boolean, work: () => Promise<T>) => {
        const response = await originalRequest(req, mutation, work);
        if (req.method === "POST" && new URL(req.url).pathname === `${feed}/generate`) {
          admitted.push(req.headers.get("idempotency-key")!);
          if (admitted.length === 1) throw new HTTPError(503, "No response after admission");
        }
        return response;
      };
      await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.feed.publish", policy: "ask" });
      publish(model, first, []);
      await run("generate", first);
      expect(admitted).toEqual([first]);
      expect(await f.until(() => f.json(original(first)), v => v.awaitingDecision)).toMatchObject({ awaitingDecision: true });
      await run("review-generation", first);
      expect(await f.until(() => f.json(original(first)), v => v.status !== "running")).toMatchObject({ status: "noUpdate", publicationCount: 0 });
      expect(model.requests).toHaveLength(requests + 2);
      model.plan = undefined;
      model.hold();
      try {
        await run("stop-generation", second);
        expect(await f.until(() => f.json(original(second)), v => v.status === "cancelled")).toMatchObject({ status: "cancelled" });
      } finally { model.release(); }
      process.env.OPENOX_CHECKED_FEED = "0";
      await run("generation-off", crypto.randomUUID());
      expect(admitted).toEqual([first, second]);
      expect(await f.json("/api/conversations/main")).toEqual(main);
      expect(await list("feed")).toHaveLength(1);
      expect(await list("ideas")).toHaveLength(2);
      expect(f.opened).toEqual([]);
    }, checked, { name: "feed-native", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

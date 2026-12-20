import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPError } from "../../../../../apps/linux/src/http";
import { bulletin, discoveryConversation, discoverySettings, proposal } from "./fixtures/discovery-records";
import { callTool, lastUser, newChat, useModel, view, type Model } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const checked = { ...discoverySettings, OPENOX_NATIVE_APPS: "1", OPENOX_CHECKED_FEED: "1" };
const feed = "/api/feed";
const original = (id: string) => `${feed}/generations/${id}`;
const start = (f: Fixture, key: string, body: object) => f.api(`${feed}/generate`, "POST", body, { "idempotency-key": key });

for (const kind of ["feed", "ideas"] as const) test(`CE-09: ${kind} leads a blocked update to its default model, not another request`, () => fixture(async f => {
  const model = await useModel(f), touch = kind === "feed";
  model.plan = () => Response.json({ error: { message: "Organization Policy constraint constraints/vertexai.allowedModels violated for projects/trial-only." } }, { status: 400 });
  const before = (await f.json("/api/settings")).defaultModel;
  const { generation } = await f.json(`/api/${kind}/generate`, "POST", { expectedRevision: 1 }, { "idempotency-key": crypto.randomUUID() });
  const path = `/api/${kind}/generations/${generation.id}`;
  const run = await f.until(() => f.json(path), result => result.status === "failed");
  expect(run.status).toBe("failed");
  const page = await f.open(touch ? f.phone : f.mac, touch ? 375 : 1200, { touch, language: touch ? "zh" : "en", dark: touch, hash: `#/${kind}` });
  try {
    page.setDefaultTimeout(8000);
    const card = page.getByTestId("discovery-generation-failed");
    await card.waitFor();
    await shot(page, `denied-${kind}`);
    expect(await card.innerText()).toContain(touch ? "你的组织不允许使用这个模型" : "Your organization blocked this model");
    expect(await card.innerText()).toContain(touch ? "默认模型" : "default model");
    expect(await card.innerText()).not.toContain("trial-only");
    expect(await card.getByTestId("discovery-failure-retry").count()).toBe(0);
    expect(run.modelIssue).toBe("model_policy");
    const manage = card.getByTestId("discovery-failure-models");
    if (touch) expect((await manage.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await manage.click();
    await page.getByTestId("default-model").waitFor();
    expect((await f.json("/api/settings")).defaultModel).toEqual(before);
    await page.getByTestId("default-model").click();
    await page.getByTestId("model-option-deepseek-deepseek-v4-pro").click();
    const saved = await f.until(() => f.json("/api/settings"), v => v.defaultModel.modelId !== before.modelId);
    expect(saved.defaultModel).toMatchObject({ connectionId: before.connectionId, modelId: "deepseek-v4-pro" });
    await page.getByTestId("settings-close").click();
    await card.getByText(touch ? "默认模型已更改" : "The default model has changed", { exact: true }).waitFor();
    expect(await manage.count()).toBe(0);
    await shot(page, `default-changed-${kind}`);
    expect((await f.json(`/api/${kind}`)).generation.id).toBe(generation.id);
    await f.json("/api/settings/default-model", "PUT", before);
    expect((await f.json(path)).modelChanged).toBeUndefined();
    expect(model.requests).toHaveLength(1);
  } finally { await page.context().close(); }
}, discoverySettings, { name: "denied-discovery" }), 45_000);

test.if(process.platform === "darwin")("CE-10/CE-10a: paired Apple readers separate failed model details from chat, Feed and Ideas", async () => {
  const work = await mkdtemp(join(tmpdir(), "model-recovery-"));
  try {
    const app = await workspaceCaller(work, "workspace-discovery");
    await fixture(async f => {
      const { chat, post, idea, other, model, list } = await discoveryConversation(f);
      const before = (await f.json("/api/settings")).defaultModel, count = model.requests.length;
      const message = "Organization Policy constraint constraints/vertexai.allowedModels violated for projects/trial-only.";
      model.plan = () => Response.json({ error: { message } }, { status: 400 });
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Check the gallery again" });
      expect(await f.until(() => view(f, chat), v => !v.busy && !!v.error)).toMatchObject({ busy: false, modelIssue: "model_policy" });
      await f.json(`/api/conversations/${chat}`, "PATCH", { model: { ...before, thinkingLevel: "high" } });
      expect((await view(f, chat)).modelChanged).toBeUndefined();
      await f.json(`/api/conversations/${chat}`, "PATCH", { model: { ...before, thinkingLevel: "off" } });
      for (const kind of ["feed", "ideas"]) {
        const { generation: { id } } = await f.json(`/api/${kind}/generate`, "POST", { expectedRevision: 1 }, { "idempotency-key": crypto.randomUUID() });
        expect(await f.until(() => f.json(`/api/${kind}/generations/${id}`), run => run.status === "failed"))
          .toMatchObject({ id, status: "failed", modelIssue: "model_policy" });
      }
      for (const action of ["model-denied", "model-changed"]) {
        if (action === "model-changed") {
          const next = { ...before, modelId: "deepseek-v4-pro" };
          await f.json(`/api/conversations/${chat}`, "PATCH", { model: next });
          await f.json("/api/settings/default-model", "PUT", next);
        }
        const input = { origin: f.origin, cookie: f.mac, peer: f.phone, connection: f.host.settings.profile.id,
          chat, post, idea, other, action, words: proposal.action, citation: bulletin.sources[0]!.url, why: bulletin.why };
        const caller = Bun.spawn([app], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 25_000 });
        const output = await new Response(caller.stdout).text();
        expect(await caller.exited).toBe(0);
        expect(output.trim()).toBe(input.action);
        const current = (await f.json("/api/settings")).defaultModel;
        expect(current).toEqual(action === "model-denied" ? before : { ...before, modelId: "deepseek-v4-pro" });
        expect((await view(f, chat)).summary.model).toEqual(current);
      }
      expect(model.requests).toHaveLength(count + 3);
      expect((await list("feed")).map(row => row.id)).toEqual([post]);
      expect((await list("ideas")).map(row => row.id).sort()).toEqual([idea, other].sort());
    }, checked, { name: "model-recovery", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 110_000);

function publish(model: Model, id: string, items: typeof bulletin[]) {
  model.plan = request => {
    if (request.messages.at(-1)?.role !== "user") return completions("Finished.");
    expect(JSON.stringify(request.messages)).toContain(id);
    return callTool("execute", { purpose: "Report the gallery update",
      source: `return await ox.feed.publish(${JSON.stringify({ purpose: "Share the gallery bulletin", generationId: id, items })});` });
  };
}

const evening = { name: "I can compare evening classes", body: "Find the right night for a pottery class.",
  category: "Learning", action: "Compare evening pottery classes near me." };
async function waitingPublication(f: Fixture, model: Model, kind: "feed" | "ideas") {
  const action = kind === "feed" ? "ox.feed.publish" : "ox.idea.publish";
  await f.json("/api/permissions", "PUT", { scope: "action", id: action, policy: "ask" });
  model.plan = request => {
    if (request.messages.at(-1)?.role !== "user") return completions("Finished.");
    const generationId = /^\[OpenOx (?:feed|ideas) generation ([a-f0-9-]+)\]/.exec(lastUser(request))?.[1];
    if (!generationId) throw new Error("Unexpected request outside the original generation");
    const input = { purpose: "Save the gallery suggestions", generationId, items: kind === "feed" ? [bulletin] : [evening] };
    return callTool("execute", { purpose: input.purpose, source: `return await ${action}(${JSON.stringify(input)});` });
  };
  const { generation } = await f.json<{ generation: { id: string; conversationId: number } }>(
    `/api/${kind}/generate`, "POST", { expectedRevision: 1 }, { "idempotency-key": crypto.randomUUID() });
  const chat = generation.conversationId;
  const current = await f.until(() => view(f, chat), value => value.pendingPrompt || !value.busy);
  expect(current.summary.background).toBeTrue();
  expect(current.pendingPrompt?.options).toContain("Approve");
  expect(JSON.stringify(current.blocks)).toContain(kind === "feed" ? bulletin.name : evening.name);
  return { id: generation.id, chat, path: `/api/${kind}/generations/${generation.id}`, prompt: current.pendingPrompt.id };
}

test("NXW-118: hidden generations stay out of Side chats without hiding a real chat of the same name", () => fixture(async f => {
  const model = await useModel(f), ordinary = await newChat(f);
  await f.json(`/api/conversations/${ordinary}/messages`, "POST", { text: "Ideas generation" });
  expect(await f.until(() => view(f, ordinary), row => !row.busy)).toMatchObject({ busy: false, error: null });
  await f.json(`/api/conversations/${ordinary}`, "PATCH", { title: "Ideas generation" });
  const current = await waitingPublication(f, model, "ideas");
  const page = await f.open(f.mac, 1200, { hash: "#/ideas" });
  try {
    await page.getByTestId(`conversation-${ordinary}`).waitFor();
    await page.getByTestId("discovery-empty").waitFor();
    await shot(page, "ideas-side-1200");
    expect(await page.getByTestId(`conversation-${current.chat}`).count()).toBe(0);
    expect(await page.getByTestId(`conversation-${ordinary}`).innerText()).toContain("Ideas generation");
    expect((await view(f, current.chat)).pendingPrompt.id).toBe(current.prompt);
  } finally {
    await page.context().close();
    await f.json(current.path + "/stop", "POST", {});
  }
}, discoverySettings, { name: "hidden-generation" }), 45_000);

test("NXW-119a: an active rich Feed still has its original Stop without a checked creation offer", () => fixture(async f => {
  const model = await useModel(f);
  model.hold();
  const page = await f.open(f.phone, 390, { hash: "#/feed", touch: true });
  try {
    const generate = page.getByTestId("feed-generate"), stop = page.getByTestId("discovery-stop");
    await generate.click();
    await generate.locator(".spinner").waitFor();
    const running = await f.until(() => f.json(feed), value => value.generation?.status === "running");
    expect(running.generationReview).toBeUndefined();
    expect(running.generation).toMatchObject({ status: "running" });
    await shot(page, "held-unchecked");
    expect(await stop.isVisible()).toBeTrue();
    expect(await page.getByTestId("discovery-generation-status").innerText()).not.toContain("Generating");
    await stop.click();
    expect(await f.until(() => f.json(original(running.generation.id)), value => value.status !== "running"))
      .toMatchObject({ status: "cancelled", publicationCount: null });
    expect(model.requests).toHaveLength(1);
  } finally { model.release(); await page.context().close(); }
}, discoverySettings, { name: "active-feed" }), 45_000);

for (const [kind, width] of [["ideas", 1200], ["ideas", 375], ["feed", 390]] as const) {
  test(`NXW-119/122: ${kind} surfaces its original decision at ${width} without a checked Feed offer`, () => fixture(async f => {
    const model = await useModel(f), current = await waitingPublication(f, model, kind);
    const count = model.requests.length, initial = await f.json("/api/permissions");
    const touch = width < 600, page = await f.open(touch ? f.phone : f.mac, width, { touch, dark: touch, language: width === 375 ? "zh" : "en" });
    page.setDefaultTimeout(8_000);
    const open = page.getByTestId("discovery-generation-open"), stop = page.getByTestId("discovery-stop");
    try {
      const draft = "My unsent itinerary";
      await page.getByTestId("composer-input").fill(draft);
      await page.goto(`${f.origin}/#/${kind}`);
      await page.getByTestId("discovery-empty").waitFor();
      await shot(page, `${kind}-waiting-${width}`);
      expect(await f.json(current.path)).toMatchObject({ kind, status: "running", awaitingDecision: true });
      expect(await page.getByTestId("discovery-generation-status").innerText()).toContain(width === 375 ? "等你确认" : "Needs your decision");
      expect(await page.getByTestId("feed-generate").locator(".spinner").count()).toBe(0);
      if (kind === "ideas") expect(await page.getByTestId("feed-generate").count()).toBe(0);
      if (width === 375) {
        await page.emulateMedia({ reducedMotion: "reduce" });
        for (const viewport of [{ width: 812, height: 375 }, { width, height: 844 }]) {
          await page.setViewportSize(viewport);
          await page.waitForFunction(w => innerWidth === w, viewport.width);
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          const alignment = await page.evaluate(() => {
            const selected = document.querySelector('.app-tab[aria-current="page"]')!, highlight = document.querySelector(".app-tab-indicator")!;
            const tab = selected.getBoundingClientRect(), pill = highlight.getBoundingClientRect();
            return { page: selected.getAttribute("data-testid"), delta: Math.abs(pill.x - tab.x), width: Math.abs(pill.width - tab.width) };
          });
          if (viewport.width > width) await shot(page, "ideas-landscape");
          expect(alignment.page).toBe("app-tab-ideas");
          expect(Math.max(alignment.delta, alignment.width)).toBeLessThan(2);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTrue();
        }
      }
      for (const button of [open, stop]) {
        const rect = await button.boundingBox();
        expect(rect!.height).toBeGreaterThanOrEqual(44);
        expect(rect!.width).toBeGreaterThanOrEqual(44);
        expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + .5);
      }
      if (touch) await open.click();
      else { await open.focus(); await open.press("Enter"); }
      await page.waitForURL(`${f.origin}/#/discuss/c/${current.chat}?from=%23%2F${kind}`);
      const side = page.getByTestId("space-context-chat");
      const approval = side.getByTestId("pending-approval");
      await approval.waitFor();
      expect(model.requests).toHaveLength(count);
      expect((await f.json(`/api/${kind}`)).items).toEqual([]);
      await shot(page, `${kind}-decision-${width}`);
      const small = await side.locator('[data-testid="space-context-close"], [data-testid="approval-details"], .request-options button')
        .evaluateAll(nodes => nodes.filter(node => {
          const rect = node.getBoundingClientRect();
          return rect.width < 44 || rect.height < 44;
        }).map(node => node.getAttribute("data-testid")));
      expect({ titles: await approval.locator(".feed-proposed-titles li").allTextContents(),
        waiting: await page.getByTestId("agent-presence-status").innerText(), small: touch ? small : [] })
        .toEqual({ titles: [kind === "feed" ? bulletin.name : evening.name], waiting: width === 375 ? "等你操作" : "Waiting for you", small: [] });
      await approval.getByTestId("approval-details").click();
      const details = page.getByTestId("arguments-dialog");
      expect(await details.innerText()).toContain(kind === "feed" ? bulletin.sources[0]!.url : evening.action);
      await shot(page, `${kind}-details-${width}`);
      await details.getByTestId("dialog-confirm").click();
      await side.getByTestId("space-context-close").click();
      await page.waitForURL(`${f.origin}/#/${kind}`);
      expect((await view(f, current.chat)).pendingPrompt.id).toBe(current.prompt);
      await open.click();
      const approve = width !== 375;
      await approval.getByTestId(approve ? "approval-approve" : "approval-deny").click();
      const result = await f.until(() => f.json(current.path), value => value.status !== "running");
      expect(result).toMatchObject({ status: approve ? "completed" : "incomplete", publicationCount: approve ? 1 : null });
      await side.getByTestId("space-context-close").click();
      await page.waitForURL(`${f.origin}/#/${kind}`);
      const items = (await f.json(`/api/${kind}`)).items;
      expect(items).toHaveLength(approve ? 1 : 0);
      if (approve) await page.getByTestId(`${kind === "ideas" ? "idea-row" : "feed-post"}-${items[0].id}`).waitFor();
      else {
        await page.getByTestId("discovery-empty").waitFor();
        await page.getByTestId("discovery-generation-status").filter({ hasText: "没有发布" }).waitFor();
      }
      await shot(page, `${kind}-result-${width}`);
      await page.goto(`${f.origin}/#/main`);
      await page.getByTestId("composer-input").waitFor();
      expect(await page.getByTestId("composer-input").inputValue()).toBe(draft);
      expect(await f.json("/api/permissions")).toEqual(initial);
      expect((await f.json("/api/goals")).goals).toEqual([]);
      expect((await f.json("/api/schedules")).schedules).toEqual([]);
      expect(model.requests).toHaveLength(count + 1);
    } finally {
      await page.context().close();
      if ((await view(f, current.chat)).busy) await f.json(current.path + "/stop", "POST", {});
    }
  }, discoverySettings, { name: "generation-review" }), 60_000);
}

test("NXW-121: a failed or late receipt check never opens a replacement decision", () => fixture(async f => {
  const model = await useModel(f), current = await waitingPublication(f, model, "feed");
  const page = await f.open(f.mac, 1200, { hash: "#/feed" });
  const open = page.getByTestId("discovery-generation-open");
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let reads = 0;
  page.setDefaultTimeout(6_000);
  try {
    await page.route(f.origin + current.path, async route => {
      reads++;
      if (reads === 1) return route.fulfill({ status: 503, json: { error: "Interrupted" } });
      held.resolve();
      await release.promise;
      await route.continue();
    });
    await open.click();
    await page.locator('[data-testid="discovery-read-error"],[data-testid="space-context-chat"]').first().waitFor();
    expect({ reads, route: new URL(page.url()).hash }).toEqual({ reads: 1, route: "#/feed" });
    await page.getByTestId("discovery-retry").click();
    await open.click();
    await held.promise;
    await page.goto(`${f.origin}/#/ideas`);
    await page.getByTestId("discovery-page-ideas").waitFor();
    release.resolve();
    await page.goto(`${f.origin}/#/feed`);
    await open.waitFor();
    expect((await view(f, current.chat)).pendingPrompt.id).toBe(current.prompt);
    await page.getByTestId("discovery-stop").click();
    expect(await f.until(() => f.json(current.path), value => value.status !== "running")).toMatchObject({ status: "cancelled" });
    expect(await page.getByTestId("space-context-chat").count()).toBe(0);
    expect((await f.json(feed)).items).toEqual([]);
    expect(model.requests).toHaveLength(1);
  } finally {
    release.resolve();
    await page.context().close();
    if ((await view(f, current.chat)).busy) await f.json(current.path + "/stop", "POST", {});
  }
}, checked, { name: "generation-interrupted" }), 45_000);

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

test.if(process.platform === "darwin")("NXW-99/NXW-120: paired Swift controls check a lost result, the original decision, Stop and a peer's answer", async () => {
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
      expect(await list("ideas")).toHaveLength(2);
      const pending = await waitingPublication(f, model, "ideas");
      expect((await list("ideas")).map(row => row.id)).toEqual([other]);
      await run("review-ideas", pending.id);
      expect(await f.until(() => f.json(pending.path), value => value.status !== "running")).toMatchObject({ status: "completed", publicationCount: 1 });
      expect(admitted).toEqual([first, second]);
      expect(await f.json("/api/conversations/main")).toEqual(main);
      expect(await list("feed")).toHaveLength(1);
      const ideas = await list("ideas");
      expect(ideas).toHaveLength(2);
      expect(ideas.find(item => item.id === other)).toMatchObject(proposal);
      expect(ideas.filter(item => item.name === evening.name)).toHaveLength(1);
      expect(f.opened).toEqual([]);
    }, checked, { name: "feed-native", browser: false });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, noSideScroll, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { completions, openrouter } from "./fixtures/provider-fakes";
import { workspaceCaller } from "./fixtures/workspace-caller";

const enabled = { OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_USAGE: "1", OPENOX_COPILOT_SIGNIN: "0", OPENOX_CONNECTION_CHECK_MS: "0" };
const work = "fixture-work-1543", personal = "fixture-home-1543";
const modelId = "openai/gpt-5.2", keyPath = "/api/settings/providers/openrouter/key";
const selection = (connectionId: string, thinkingLevel = "high") => ({ provider: "openrouter", modelId, connectionId, thinkingLevel });
const settings = (f: Fixture) => f.json("/api/settings");
const connections = (data: any) => data.providers.filter((provider: any) => provider.id === "openrouter" && provider.configured);
const chosen = async (f: Fixture, id: number) => (await f.json(`/api/conversations/${id}`)).summary.model;
const connected = (page: Page, id: string) => page.locator(`[data-testid="provider-openrouter"][data-connection-id="${id}"]`);
const option = (page: Page, id: string, recent = false) =>
  page.locator(`[data-testid="model-${recent ? "recent" : "option"}-openrouter-${modelId}"][data-connection-id="${id}"]`);
const activate = async (page: Page, touch: boolean, id: string) => touch ? page.getByTestId(id).tap() : page.getByTestId(id).click();
async function picker(page: Page, touch = false) {
  await page.getByTestId("composer-input").focus();
  await activate(page, touch, "attach");
  await activate(page, touch, touch ? "plus-model" : "attach-model");
  await page.getByTestId("plus-model-sheet").waitFor();
}
async function name(page: Page, id: string, alias: string) {
  await connected(page, id).getByTestId("provider-menu").click();
  await page.getByTestId("connection-rename").click();
  await page.getByTestId("connection-alias").fill(alias);
  await page.getByTestId("connection-alias-dialog").getByTestId("dialog-confirm").click();
  await connected(page, id).filter({ hasText: alias }).waitFor();
}
async function pair(f: Fixture) {
  const a = connections(await f.json(keyPath, "PUT", { key: work }))[0].connectionId;
  const both = await f.json(keyPath, "PUT", { key: personal, action: "add" });
  const b = connections(both).find((entry: any) => entry.connectionId !== a).connectionId;
  for (const [id, alias] of [[a, "Work"], [b, "Personal"]]) await f.json(`/api/settings/connections/${id}`, "PATCH", { alias });
  await f.json("/api/settings/default-model", "PUT", selection(a));
  return { a, b };
}
const report = (f: Fixture) => f.on("https://openrouter.ai/api/v1/key", hit => Response.json({
  data: { usage_monthly: hit.headers.get("authorization") === `Bearer ${work}` ? 2 : 7 },
}));

for (const touch of [false, true]) test(`CE-07: ${touch ? "phone" : "desktop"} recovers a model denial without replacing the connection or replaying a chat`, () => fixture(async f => {
  const { a } = await pair(f);
  const id = (await f.json("/api/conversations", "POST", { model: selection(a) })).id;
  const reason = touch ? "The project does not have access to this model. Reference: trial-only" :
    "Organization Policy constraint constraints/vertexai.allowedModels violated for projects/trial-only. Disallowed model.";
  let calls = 0;
  f.on(openrouter.chat, () => ++calls === 1 ? Response.json({ error: { message: reason } }, { status: touch ? 403 : 400 }) : completions("The new choice answered"));
  const page = await f.open(touch ? f.phone : f.mac, touch ? 375 : 1200, { touch, dark: touch, language: touch ? "zh" : "en", hash: `#/c/${id}` });
  try {
    page.setDefaultTimeout(8000);
    const field = page.getByTestId("composer-input"), card = page.getByTestId("run-error");
    await field.fill("Walk through the gallery");
    await activate(page, touch, "send");
    await card.waitFor();
    await shot(page, `model-denied-${touch ? "zh" : "en"}`);
    expect(await card.getByTestId("run-error-title").innerText()).toBe(touch ? "当前账号无法使用这个模型" : "Your organization blocked this model");
    expect(await card.getByTestId("retry-reply").count()).toBe(0);
    expect(await card.innerText()).not.toContain("trial-only");
    await activate(page, touch, "run-error-details-toggle");
    expect(await card.innerText()).toContain("trial-only");
    await page.reload();
    await card.waitFor();
    expect(await card.innerText()).not.toContain("trial-only");
    const saved = await f.json(`/api/conversations/${id}`);
    expect(saved.modelIssue).toBe(touch ? "model_access" : "model_policy");
    expect(saved.blocks.filter((block: { kind: { failure?: boolean } }) => block.kind.failure)).toMatchObject([{ kind: { modelIssue: saved.modelIssue } }]);
    expect(connections(await settings(f)).find((row: { connectionId: string }) => row.connectionId === a).status?.state).not.toBe("keyRefused");
    await field.fill("Keep the second question");
    const choose = page.getByTestId("run-error-choose");
    if (touch) expect((await choose.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await activate(page, touch, "run-error-choose");
    const picker = page.getByTestId("recovery-model-sheet");
    await picker.waitFor();
    expect(await picker.innerText()).toContain(touch ? "当前对话的模型" : "Model for this chat");
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
    expect(await field.inputValue()).toBe("Keep the second question");
    expect(await chosen(f, id)).toEqual(selection(a));
    await activate(page, touch, "run-error-choose");
    await picker.getByTestId("model-search").fill("Work gpt-5-mini");
    const alternative = picker.locator(`[data-testid="model-option-openrouter-openai/gpt-5-mini"][data-connection-id="${a}"]`);
    expect(await alternative.isEnabled()).toBeTrue();
    if (touch) await alternative.tap(); else await alternative.click();
    const changed = await f.until(() => chosen(f, id), row => row.modelId !== modelId);
    expect(changed.connectionId).toBe(a);
    expect(changed.modelId).toBe("openai/gpt-5-mini");
    await card.getByTestId("run-error-title").filter({ hasText: touch ? "已为这个对话切换模型" : "This chat now uses a different model" }).waitFor();
    expect(await choose.count()).toBe(0);
    expect(await card.innerText()).toContain(touch ? "没有重新发送" : "wasn’t sent again");
    await shot(page, `choice-confirmed-${touch ? "zh" : "en"}`);
    expect(await field.inputValue()).toBe("Keep the second question");
    expect((await settings(f)).defaultModel).toEqual(selection(a));
    expect(calls).toBe(1);
    await activate(page, touch, "send");
    const second = await f.until(() => f.json(`/api/conversations/${id}`),
      result => !result.busy && result.messages.filter((msg: { role: string }) => msg.role === "user").length === 2);
    expect({ model: second.summary.model.modelId, calls, error: second.error, draft: await field.inputValue() })
      .toEqual({ model: changed.modelId, calls: 2, error: null, draft: "" });
    await page.getByTestId("agent-message").filter({ hasText: "The new choice answered" }).waitFor();
    await shot(page, `after-choice-${touch ? "zh" : "en"}`);
    expect(await card.count()).toBe(1);
    expect(await choose.count()).toBe(0);
    expect(await card.innerText()).not.toContain("trial-only");
    expect(calls).toBe(2);
  } finally { await page.context().close(); }
}, enabled), 55_000);

test("CE-08: distinguish unavailable models, context size, billing and transient service failures from unrelated errors", () => fixture(async f => {
  const { a } = await pair(f);
  let error = "";
  f.on(openrouter.chat, () => Response.json({ error: { message: error } }, { status: 400 }));
  for (const [detail, issue, title] of [
    ["model_not_found: retired deployment", "model_access", "This account can’t use this model"],
    ["403 Permission 'aiplatform.endpoints.predict' denied on resource", "model_access", "This account can’t use this model"],
    ["context_length_exceeded: maximum context length", "model_context", "This request is too long"],
    ["Insufficient credits for this request", "model_credits", "The AI service needs a billing review"],
    ["The model is overloaded", "model_busy", "The AI service is busy"],
    ["A tool rejected the document policy", undefined, "This reply couldn't be completed."],
  ] as const) {
    error = detail;
    const id = (await f.json("/api/conversations", "POST", { model: selection(a) })).id;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Review the timetable" });
    const view = await f.until(() => f.json(`/api/conversations/${id}`), result => !result.busy && !!result.error);
    expect(view.error).toContain(detail);
    expect(view.modelIssue).toBe(issue);
    const page = await f.open(f.mac, 800, { hash: `#/c/${id}` });
    try {
      await page.getByTestId("run-error-title").first().waitFor({ timeout: 8000 });
      expect(await page.getByTestId("run-error-title").last().innerText()).toBe(title);
      if (issue === "model_context") {
        await page.getByTestId("composer-input").fill("Shorter version");
        await page.getByTestId("run-error-new-chat").click();
        await page.waitForURL(url => url.hash === "#/side");
        await page.getByTestId("run-error-new-chat").waitFor({ state: "detached" });
        expect(await page.getByTestId("composer-input").inputValue()).toBe("");
        await page.goBack();
        await page.getByTestId("run-error-new-chat").waitFor();
        expect(await page.getByTestId("composer-input").inputValue()).toBe("Shorter version");
      }
    } finally { await page.context().close(); }
  }
}, enabled), 75_000);

test("CE-08b: an unrelated refusal and a usage restriction are not bad credentials", () => fixture(async f => {
  const { a, b } = await pair(f);
  let message = "";
  f.on(openrouter.chat, () => Response.json({ error: { message } }, { status: 403 }));
  for (const [failure, connection, issue, status] of [
    ["A document could not be read: 403 Forbidden", a, undefined, undefined],
    ["Quota exceeded for this service", a, "provider_limit", "limit"],
    ["Invalid API key", b, "provider_auth", "keyRefused"],
  ] as const) {
    message = failure;
    const { id } = await f.json("/api/conversations", "POST", { model: selection(connection) });
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Review the gallery" });
    const view = await f.until(() => f.json(`/api/conversations/${id}`), result => !result.busy && !!result.error);
    expect(view.error).toContain(failure);
    expect(view.modelIssue).toBe(issue);
    expect(connections(await settings(f)).find((row: { connectionId: string }) => row.connectionId === connection).status?.state).toBe(status);
    const page = await f.open(f.mac, 840, { hash: `#/c/${id}` });
    try {
      const title = page.getByTestId("run-error-title");
      await title.waitFor({ timeout: 8000 });
      expect((await title.innerText()).includes("refused the key")).toBe(status === "keyRefused");
      if (!issue) expect(await page.getByTestId("run-error-models").count()).toBe(0);
    } finally { await page.context().close(); }
  }
}, enabled), 55_000);

test.if(process.platform === "darwin")("NXW-52–56: two paired Swift callers and the browser see the same names, status, levels and use", async () => {
  const directory = await mkdtemp(join(tmpdir(), "native-models-"));
  try {
    const executable = await workspaceCaller(directory, "workspace-models");
    await fixture(async f => {
      const { a, b } = await pair(f);
      const chat = await f.json("/api/conversations", "POST", { model: selection(b, "low") });
      for (const id of [a, b]) await f.json(`/api/settings/connections/${id}`, "PATCH", { alias: "" });
      const third = await f.json(keyPath, "PUT", { key: "fixture-removed-1543", action: "add" });
      const removed: string = connections(third).find((r: { connectionId: string }) => ![a, b].includes(r.connectionId)).connectionId;
      const count = (id: string | null, input: number, thinkingLevel: "high" | "low", days = 0) => {
        const output = input ? 12 : 0, cacheRead = input ? 4 : 0, cacheWrite = input ? 2 : 0;
        f.host.usage!.record({ provider: id ? `@${id}:openrouter` : "openrouter", model: modelId, thinkingLevel, stopReason: "stop",
          usage: { input, output, cacheRead, cacheWrite, reasoning: input ? 7 : 0, totalTokens: input + output + cacheRead + cacheWrite,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }, Date.now() - days * 86_400_000);
      };
      count(a, 50, "high"); count(a, 0, "low"); count(a, 25, "low", 2);
      count(b, 60, "low"); count(removed, 75, "high", 40); count(null, 15, "low", 40);
      await f.json(keyPath, "DELETE", { connectionId: removed });
      f.on("https://openrouter.ai/api/v1/key", () => Response.json({ data: { is_free_tier: false } }));
      const journey = async (disabled: boolean) => {
        const input = { origin: f.origin, cookie: f.phone, peer: f.mac, connection: f.host.settings.profile.id, a, b, removed, disabled };
        const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 45_000 });
        const result = await new Response(child.stdout).text();
        expect(await child.exited).toBe(0);
        expect(result.trim()).toBe(disabled ? "full workspace" : "verified");
      };
      process.env.OPENOX_NATIVE_MODEL_SETTINGS = "0";
      await journey(true);
      process.env.OPENOX_NATIVE_MODEL_SETTINGS = "1";
      await journey(false);
      expect(f.hits.map(hit => hit.url)).toEqual(["https://openrouter.ai/api/v1/key"]);
      expect(f.hits[0]!.headers.get("authorization")).toBe(`Bearer ${work}`);
      expect(await chosen(f, chat.id)).toEqual(selection(b, "low"));
      expect((await settings(f)).defaultModel).toEqual(selection(a));
      const page = await f.open(f.mac, 1200, { hash: "#/settings/models" });
      await connected(page, a).filter({ hasText: "Studio" }).waitFor();
      expect(await connected(page, a).getByTestId("connection-plan").innerText()).toBe("Paid");
      expect(await connected(page, b).innerText()).not.toContain("Studio");
      await shot(page, "peer-models");
      await page.getByTestId("usage-row").click();
      const card = page.locator(`.settings-group[data-connection-id="${a}"]`);
      await card.getByTestId("usage-level-high").waitFor();
      expect(await card.innerText()).toContain("111 tokens");
      expect(await card.getByTestId("usage-level-low").innerText()).toContain("43 tokens");
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, "peer-usage");
    }, { ...enabled, OPENOX_NATIVE_MODEL_SETTINGS: "1", OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_ROUTE_PIN: "1" });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120_000);

test("MCA-02/04/05 upgrade, cancel add, add and rename two independent keys; confirm removal of the exact one", async () => {
  await fixture(async f => {
    await f.json(keyPath, "PUT", { key: work });
    await f.json("/api/settings/default-model", "PUT", { provider: "openrouter", modelId, thinkingLevel: "high" });
    const chat = await f.json("/api/conversations", "POST", {});
    f.on(openrouter.chat, () => completions("Saved before the upgrade"));
    await f.json(`/api/conversations/${chat.id}/messages`, "POST", { text: "fixture conversation" });
    await f.until(() => f.json(`/api/conversations/${chat.id}`), view => !view.busy);
    await f.json(`/api/conversations/${chat.id}`, "PATCH", { title: "Project notes" });
    process.env.OPENOX_MODEL_CONNECTIONS = "1";
    await f.restart();
    const a = connections(await settings(f))[0].connectionId;
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await name(page, a, "Work");
    const add = async () => {
      await connected(page, a).getByTestId("provider-menu").click();
      await page.getByTestId("provider-key-add").click();
      await page.getByTestId("provider-key").fill(personal);
    };
    await add();
    await page.getByTestId("key-dialog").getByTestId("dialog-cancel").click();
    expect(connections(await settings(f))).toHaveLength(1);
    await add();
    await page.getByTestId("key-dialog").getByTestId("dialog-confirm").click();
    const both = await f.until(() => settings(f), data => connections(data).length === 2);
    const b = connections(both).find((entry: any) => entry.connectionId !== a).connectionId;
    await name(page, b, "Personal");
    expect(await page.getByTestId("default-model").innerText()).toContain("Work");
    expect((await settings(f)).defaultModel).toEqual(selection(a));
    expect(await chosen(f, chat.id)).toEqual(selection(a));
    expect(await page.getByTestId("door-account-openrouter").count()).toBe(0);
    expect(await page.locator("body").innerText()).not.toContain(work);
    await shot(page, "mca-connected-en-1280");
    expect(await page.getByTestId("default-model").locator(".model-name").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await connected(page, a).getByTestId("provider-menu").click();
    await page.getByTestId("provider-key-remove").click();
    const warning = page.getByTestId("connection-remove-confirm");
    expect(await warning.innerText()).toContain("Project notes");
    await shot(page, "mca-remove-en-1280");
    await warning.getByTestId("dialog-confirm").click();
    await connected(page, a).waitFor({ state: "detached" });
    expect(await connected(page, b).innerText()).toContain("Personal");
    expect((await settings(f)).defaultModel).toBeNull();
    expect(await page.getByTestId("default-model-row").innerText()).toContain("Unavailable");
    expect(await chosen(f, chat.id)).toEqual(selection(a));
  }, { ...enabled, OPENOX_MODEL_CONNECTIONS: "0" });
}, 90_000);

test("MCA-03 shared narrow picker keeps search, Recent, reasoning, usage and the next chat separate", async () => {
  await fixture(async f => {
    const { a, b } = await pair(f);
    const sent: string[] = [];
    report(f);
    f.on(openrouter.chat, hit => {
      const body = JSON.parse(hit.body);
      sent.push(`${hit.headers.get("authorization")} ${body.reasoning?.effort ?? body.reasoning_effort}`);
      return completions("Reply", { prompt_tokens: 16, completion_tokens: 4 });
    });
    const page = await f.open(f.phone, 390, { hash: "#/side", language: "zh", dark: true, touch: true });
    await page.getByTestId("composer-input").focus();
    await page.getByTestId("attach").tap();
    const row = page.getByTestId("plus-model"), detail = row.locator(".plus-row-detail");
    expect(await detail.innerText()).toContain("高 · OpenRouter · Work");
    expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
    expect(await row.evaluate(node => node.clientHeight)).toBe(await page.getByTestId("plus-files").evaluate(node => node.clientHeight));
    await shot(page, "mca-model-row-zh-390");
    await row.tap();
    await page.getByTestId("model-search").fill("Personal gpt-5.2");
    expect(await option(page, a).count()).toBe(0);
    await option(page, b).tap();
    await picker(page, true);
    await page.getByTestId("model-reasoning-low").tap();
    expect(await option(page, b, true).getAttribute("aria-pressed")).toBe("true");
    expect(await option(page, a, true).getAttribute("aria-pressed")).toBe("false");
    expect(await unnamed(page, '[data-testid="plus-model-sheet"]')).toEqual([]);
    await shot(page, "mca-picker-zh-390");
    await page.keyboard.press("Escape");
    await page.getByTestId("composer-input").fill("first");
    await page.getByTestId("send").tap();
    await page.getByTestId("agent-message").last().waitFor();
    const id = Number(new URL(page.url()).hash.split("/").at(-1));
    expect(await chosen(f, id)).toEqual(selection(b, "low"));
    expect((await settings(f)).defaultModel).toEqual(selection(a));
    await page.goto(`${f.origin}/#/side`);
    await picker(page, true);
    expect(await option(page, a, true).getAttribute("aria-pressed")).toBe("true");
    await option(page, b, true).tap();
    await picker(page, true);
    expect(await page.getByTestId("model-reasoning-low").getAttribute("aria-pressed")).toBe("true");
    await option(page, a, true).tap();
    await page.getByTestId("composer-input").fill("second");
    await page.getByTestId("send").tap();
    await page.getByTestId("agent-message").last().waitFor();
    expect(sent).toEqual([`Bearer ${personal} low`, `Bearer ${work} high`]);
    await page.goto(`${f.origin}/#/settings/models`);
    await page.getByTestId("usage-row").tap();
    for (const [id, alias, amount] of [[a, "Work", "2.00"], [b, "Personal", "7.00"]]) {
      const card = page.locator(`.settings-group[data-connection-id="${id}"]`);
      expect(await card.innerText()).toContain(alias);
      expect(await card.getByTestId("usage-reported-month").innerText()).toContain(amount);
    }
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, "mca-usage-zh-390");
  }, enabled);
}, 90_000);

test("MCA-05 a single-account key offers reconnect and an explicit replacement, never an add or silent substitution", async () => {
  await fixture(async f => {
    await f.json("/api/settings/providers/openai/key", "PUT", { key: work });
    const before = (await settings(f)).defaultModel.connectionId;
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    const menu = page.getByTestId("provider-openai").getByTestId("provider-menu");
    await menu.click();
    expect(await page.getByTestId("provider-key-add").count()).toBe(0);
    await page.getByTestId("connection-reconnect").click();
    await page.getByTestId("provider-key").fill(work);
    await page.getByTestId("key-dialog").getByTestId("dialog-confirm").click();
    await page.getByTestId("key-dialog").waitFor({ state: "detached" });
    expect((await settings(f)).defaultModel.connectionId).toBe(before);
    await menu.click();
    await page.getByTestId("provider-key-replace").click();
    await page.getByTestId("connection-replace-confirm").getByTestId("dialog-cancel").click();
    expect(await page.getByTestId("key-dialog").count()).toBe(0);
    expect((await settings(f)).defaultModel.connectionId).toBe(before);
    await menu.click();
    await page.getByTestId("provider-key-replace").click();
    await page.getByTestId("connection-replace-confirm").getByTestId("dialog-confirm").click();
    await page.getByTestId("provider-key").fill(personal);
    await page.getByTestId("key-dialog").getByTestId("dialog-confirm").click();
    await page.getByTestId("key-dialog").waitFor({ state: "detached" });
    expect((await settings(f)).defaultModel).toBeNull();
    expect(await page.getByTestId("provider-openai").getAttribute("data-connection-id")).not.toBe(before);
  }, enabled);
}, 90_000);

test("MCA-06 changing the default on a paired device leaves the active chat and waiting correction on Work", async () => {
  await fixture(async f => {
    const { a, b } = await pair(f);
    const { id } = await f.json("/api/conversations", "POST", {});
    const sent: string[] = [], held = Promise.withResolvers<Response>();
    f.on(openrouter.chat, hit => {
      const body = JSON.parse(hit.body);
      sent.push(`${hit.headers.get("authorization")} ${body.reasoning?.effort ?? body.reasoning_effort}`);
      return sent.length === 1 ? held.promise : completions("Reply");
    });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    const models = await f.open(f.phone, 390, { hash: "#/settings/models", touch: true });
    try {
      await page.getByTestId("composer-input").fill("hold");
      await page.getByTestId("send").click();
      expect(await f.until(async () => sent.length, n => n > 0)).toBe(1);
      await models.getByTestId("default-model").tap();
      await models.getByTestId("model-search").fill("Personal gpt-5.2");
      await option(models, b).tap();
      await models.getByTestId("default-model-sheet").waitFor({ state: "detached" });
      await models.getByTestId("default-model").filter({ hasText: "Personal" }).tap();
      await models.getByTestId("model-reasoning-low").tap();
      expect((await f.until(() => settings(f), value => value.defaultModel?.thinkingLevel === "low")).defaultModel).toEqual(selection(b, "low"));
      await models.keyboard.press("Escape");
      await models.getByTestId("default-model-sheet").waitFor({ state: "detached" });
      await shot(models, "mca-default-en-390");
      await page.getByTestId("composer-input").fill("correction");
      await page.locator('[data-testid="send"][data-state="send"]').click();
      const queued = await f.until(() => f.json(`/api/conversations/${id}`), value => value.queued?.length === 1);
      expect(queued.summary.model).toEqual(selection(a));
      expect(queued.queued[0].text).toBe("correction");
    } finally { held.resolve(completions("First reply")); }
    expect(await f.until(async () => sent.length, n => n === 2)).toBe(2);
    const next = await f.open(f.mac, 1280, { hash: "#/side" });
    await next.getByTestId("composer-input").fill("next chat");
    await next.getByTestId("send").click();
    await next.getByTestId("agent-message").last().waitFor();
    expect(sent).toEqual([`Bearer ${work} high`, `Bearer ${work} high`, `Bearer ${personal} low`]);
  }, { ...enabled, OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "0" });
}, 90_000);

test("MCA-07 refuse Work, keep the draft and require an explicit context choice before using Personal", async () => {
  await fixture(async f => {
    const { a, b } = await pair(f);
    const id = (await f.json("/api/conversations", "POST", { model: selection(a) })).id;
    const calls: string[] = [];
    f.on(openrouter.chat, hit => {
      calls.push(hit.headers.get("authorization")!);
      return calls.at(-1) === `Bearer ${work}` ? Response.json({ error: { message: "Invalid API key" } }, { status: 401 }) : completions("Personal reply");
    });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    await page.getByTestId("composer-input").fill("old context");
    await page.getByTestId("send").click();
    await page.getByTestId("run-error-title").filter({ hasText: "Work" }).first().waitFor();
    await page.getByTestId("composer-input").fill("keep my draft");
    await shot(page, "mca-recovery-en-1280");
    const choose = async () => {
      await picker(page);
      await page.getByTestId("model-search").fill("gpt-5.2");
      expect(await option(page, a).isDisabled()).toBe(true);
      await option(page, b).click();
      await page.getByTestId("model-context-confirm").waitFor();
    };
    await choose();
    const warning = page.getByTestId("model-context-confirm");
    expect(await warning.innerText()).toContain("Personal");
    await shot(page, "mca-context-en-1280");
    await warning.getByTestId("dialog-cancel").click();
    expect(await chosen(f, id)).toEqual(selection(a));
    expect(await page.getByTestId("composer-input").inputValue()).toBe("keep my draft");
    await choose();
    await warning.getByTestId("dialog-action-fresh").click();
    await page.waitForURL(url => url.hash.startsWith("#/c/") && url.hash !== `#/c/${id}`);
    const fresh = Number(new URL(page.url()).hash.split("/").at(-1));
    const blank = await f.json(`/api/conversations/${fresh}`);
    expect(blank.summary.model).toEqual(selection(b));
    expect(blank.messages).toEqual([]);
    await page.goto(`${f.origin}/#/c/${id}`);
    await page.getByTestId("run-error-title").first().waitFor();
    expect(await page.getByTestId("composer-input").inputValue()).toBe("keep my draft");
    await choose();
    await warning.getByTestId("dialog-action-continue").click();
    expect(await f.until(() => chosen(f, id), model => model.connectionId === b)).toEqual(selection(b));
    expect(calls).toEqual([`Bearer ${work}`]);
    expect(await page.getByTestId("composer-input").inputValue()).toBe("keep my draft");
    await page.getByTestId("send").click();
    await page.getByTestId("agent-message").filter({ hasText: "Personal reply" }).waitFor();
    await page.reload();
    await page.getByTestId("run-error-title").waitFor();
    expect(await page.getByTestId("run-error-title").innerText()).not.toContain("Personal");
    expect(calls).toEqual([`Bearer ${work}`, `Bearer ${personal}`]);
    expect((await settings(f)).defaultModel).toEqual(selection(a));
  }, enabled);
}, 90_000);

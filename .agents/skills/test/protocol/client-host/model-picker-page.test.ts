import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Page, Locator } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, focused, shot, shots, unnamed, type Fixture } from "./fixtures/model-browser";
import { copilotModels, copilotToken, deviceCode, github, granted, modelServer, openrouter, openai, responses, tokens } from "./fixtures/provider-fakes";

// Decisions 0090 and 0091, slice A in the browser (MC-25, MC-26, MC-28–MC-31, MC-33–MC-36): the model picker on the Mac browser and a paired phone, at 1280 and 390,
// English light and Chinese dark, with fake providers, fake model servers and a fake GitHub.
const on = { OPENOX_MODEL_CHOICE: "1", OPENOX_COPILOT_SIGNIN: "1" };
const copilotIds = ["claude-haiku-4.5", "claude-opus-5", "claude-sonnet-5.5", "gemini-3.8-flash", "gemini-4-argon", "kimi-k3", "gpt-5.3-codex", "gpt-5.6-luna", "gpt-6-sol", "grok-4.7", "mai-code-1.1-flash"];

const key = async (f: Fixture, id: string) => expect((await f.api(`/api/settings/providers/${id}/key`, "PUT", { key: "sk-fixture-key" })).status).toBe(200);
/** Signs in to an account through the fake provider: ChatGPT and OpenRouter by their loopback page, GitHub Copilot by its device code. */
const signedIn = async (f: Fixture, provider: string) => {
  if (provider === "openrouter") f.on(openrouter.keys, () => Response.json({ key: openrouter.key }));
  if (provider === "openai") f.on(openai.token, () => tokens("access-1", "refresh-1"));
  if (provider === "github-copilot") {
    f.on(github.device, () => deviceCode()); f.on(github.token, () => granted()); f.on(github.copilot, () => copilotToken());
    f.on(`${github.api}/models`, () => copilotModels(...copilotIds));
  }
  const started = await f.json<any>(`/api/settings/providers/${provider}/sign-in`, "POST", {});
  if (!started.device) await f.browse(started.authUrl);
  const done = await f.until(() => f.json<any>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting");
  expect(done.state).toBe("signedIn");
};
const chat = async (f: Fixture, model: object) => (await f.json<{ id: number }>("/api/conversations", "POST", { model })).id;
const modelOf = async (f: Fixture, id: number) => (await f.json<any>(`/api/conversations/${id}`)).summary.model;
const expectSaved = async (f: Fixture, id: number, choice: { provider: string; modelId: string; thinkingLevel?: string }) => {
  const saved = await f.until(() => modelOf(f, id), model => model?.modelId === choice.modelId);
  expect(saved).toMatchObject(choice);
};
const catalog = async (f: Fixture, provider: string) => (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === provider).models as { id: string; name: string; thinkingLevels?: string[] }[];
const tap = (touch: boolean, locator: Locator) => touch ? locator.tap() : locator.click();
/** "+" › Model, as the composer offers it on a desktop (a menu row) and on a phone (a sheet row). */
const openPicker = async (page: Page, touch: boolean, id = "plus-model") => {
  await page.getByTestId("composer-input").waitFor();
  await page.getByTestId("conversation-loading").waitFor({ state: "detached" });
  await page.getByTestId("composer-input").focus();
  await tap(touch, page.getByTestId("attach"));
  await tap(touch, page.getByTestId(touch ? "plus-model" : "attach-model"));
  await page.getByTestId(`${id}-sheet`).waitFor();
};
const closed = (page: Page, id = "plus-model") => page.getByTestId(`${id}-sheet`).waitFor({ state: "detached" });
const checked = (page: Page) => page.locator('[data-testid="model-reasoning"] [aria-pressed="true"]').innerText();
const levels = (page: Page) => page.getByTestId("model-reasoning").getByRole("button").allInnerTexts();
const order = (page: Page, ids: string[]) => page.locator(ids.map(id => `[data-testid="${id}"]`).join(", ")).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));
const texts = (page: Page, selector: string) => page.locator(selector).allInnerTexts();
const rowsIn = (page: Page, connection: string) => page.locator(`[data-testid="model-connection-${connection}"] .model-row`);
const detailOf = (page: Page, touch: boolean) => page.getByTestId(touch ? "plus-model" : "attach-model").innerText();
/** The picker is long: its screenshots are taken part by part, scrolling its body. */
const parts = async (page: Page, name: string, most = 6) => {
  if (!shots) return;
  const dialog = page.locator("dialog.model-picker[open]"), body = dialog.locator(".sheet-body");
  const [room, whole] = await body.evaluate(node => [node.clientHeight, node.scrollHeight] as const);
  for (let part = 1, at = 0; at < whole && part <= most; part++, at += room - 40) {
    await body.evaluate((node, y) => { node.scrollTop = y; }, at);
    await dialog.screenshot({ path: join(shots, `${name}-${part}.png`), animations: "disabled" });
  }
  await body.evaluate(node => { node.scrollTop = 0; });
};
/** Closes the "+" sheet or menu and waits for it to be gone, so a sheet sliding away is not met by the next tap. */
const closePlus = async (page: Page, touch: boolean) => {
  await page.keyboard.press("Escape");
  await page.getByTestId(touch ? "plus-sheet" : "attach-model").waitFor({ state: "detached" });
};
/** Finds a model with the search field, as a person would among a long list, and chooses it. */
const choose = async (page: Page, touch: boolean, provider: string, model: string) => {
  await page.getByTestId("model-search").fill(model);
  await tap(touch, page.getByTestId(`model-option-${provider}-${model}`));
};

test("MC-28/29/30 Reasoning offers Off or Default and only the levels a model supports, applies at once, moves to the closest level on a model change, and the chip and the Default row say it", async () => {
  await fixture(async f => {
    await key(f, "openai");
    const names = Object.fromEntries((await catalog(f, "openai")).map(model => [model.id, model.name]));
    const can = { provider: "openai", modelId: "gpt-5.2" }, cannotBeOff = { provider: "openai", modelId: "gpt-5" };
    await f.json("/api/settings/default-model", "PUT", can);
    const id = await chat(f, can);
    for (const [width, language, dark, touch, cookie] of [[1280, "en", false, false, f.mac], [390, "zh", true, true, f.phone]] as const) {
      const english = language === "en";
      await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "off" } });
      const page = await f.open(cookie, width, { language, dark, touch, hash: `#/c/${id}` });
      await openPicker(page, touch);
      // One connection and one maker: Recent and a search result need no second line.
      expect(await page.locator('[data-testid^="model-recent-"]').count()).toBe(1);
      expect(await page.locator('[data-testid^="model-recent-"] .setting-description').count()).toBe(0);
      await page.getByTestId("model-search").fill("gpt-5");
      expect(await page.locator('[data-testid^="model-option-"]').count()).toBeGreaterThan(1);
      expect(await page.locator('[data-testid^="model-option-"] .setting-description').count()).toBe(0);
      await page.getByTestId("model-search").fill("");
      expect(await levels(page)).toEqual(english ? ["Off", "Low", "Medium", "High", "Extra high"] : ["关闭", "低", "中", "高", "超高"]);
      expect(await checked(page)).toBe(english ? "Off" : "关闭");
      expect(await page.getByTestId("model-reasoning").locator(".label").innerText()).toBe(english ? "Reasoning" : "推理");
      await shot(page, `picker-reasoning-${language}-${width}`);
      // A level applies at once and the sheet stays open.
      await tap(touch, page.getByTestId("model-reasoning-high"));
      expect((await f.until(() => modelOf(f, id), value => value.thinkingLevel === "high")).thinkingLevel).toBe("high");
      expect(await checked(page)).toBe(english ? "High" : "高");
      expect(await page.getByTestId("plus-model-sheet").isVisible()).toBe(true);
      expect(await unnamed(page, '[data-testid="plus-model-sheet"]')).toEqual([]);
      // Another model keeps the level where it has it, and Default clears it on a model that cannot be turned off.
      await choose(page, touch, "openai", "gpt-5");
      await closed(page);
      await expectSaved(f, id, { ...cannotBeOff, thinkingLevel: "high" });
      await openPicker(page, touch);
      expect(await levels(page)).toEqual(english ? ["Default", "Minimal", "Low", "Medium", "High"] : ["默认", "极简", "低", "中", "高"]);
      expect(await checked(page)).toBe(english ? "High" : "高");
      await page.keyboard.press("Escape");
      await closed(page);
      await tap(touch, page.getByTestId("attach"));
      expect(await detailOf(page, touch)).toContain(english ? `${names["gpt-5"]} · High` : `${names["gpt-5"]} · 高`);
      await closePlus(page, touch);
      await openPicker(page, touch);
      await tap(touch, page.getByTestId("model-reasoning-default"));
      expect((await f.until(() => modelOf(f, id), value => value.thinkingLevel === undefined)).thinkingLevel).toBeUndefined();
      await page.keyboard.press("Escape");
      await closed(page);
      await tap(touch, page.getByTestId("attach"));
      expect(await detailOf(page, touch)).not.toContain(english ? "High" : "高");
      expect(await detailOf(page, touch)).toContain(names["gpt-5"]!);
      await closePlus(page, touch);
      // The closest level: Extra high is not on this model, High is.
      await f.json(`/api/conversations/${id}`, "PATCH", { model: { ...can, thinkingLevel: "xhigh" } });
      await page.reload();
      await openPicker(page, touch);
      await choose(page, touch, "openai", "gpt-5");
      await closed(page);
      await expectSaved(f, id, { ...cannotBeOff, thinkingLevel: "high" });
      // A model that cannot reason, and one with a single level, have no Reasoning to choose.
      for (const none of ["gpt-4.1", "gpt-5-pro"]) {
        await openPicker(page, touch);
        await choose(page, touch, "openai", none);
        await closed(page);
        await expectSaved(f, id, { provider: "openai", modelId: none });
        await openPicker(page, touch);
        expect(await page.getByTestId("model-reasoning").count()).toBe(0);
        await page.keyboard.press("Escape");
        await closed(page);
      }
      await page.context().close();
    }
    // The Default model row opens the same picker and shows the level.
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    const chip = page.getByTestId("default-model");
    await chip.waitFor();
    expect(await chip.innerText()).toBe(names["gpt-5.2"]);
    await chip.click();
    await page.getByTestId("default-model-sheet").waitFor();
    expect(await levels(page)).toEqual(["Off", "Low", "Medium", "High", "Extra high"]);
    await page.getByTestId("model-reasoning-medium").click();
    expect((await f.until(() => f.json<any>("/api/settings"), value => value.defaultModel?.thinkingLevel === "medium")).defaultModel).toMatchObject({ ...can, thinkingLevel: "medium" });
    await page.keyboard.press("Escape");
    await closed(page, "default-model");
    await page.getByTestId("default-model").filter({ hasText: "Medium" }).waitFor();
    expect(await page.getByTestId("default-model").innerText()).toBe(`${names["gpt-5.2"]} · Medium`);
    await shot(page, "picker-default-row-en-1280", 1000);
    await page.reload();
    expect(await page.getByTestId("default-model").innerText()).toBe(`${names["gpt-5.2"]} · Medium`);
    await page.context().close();
  }, on);
}, 240_000);

test("MC-25/26/33/35 the picker lists every connection under Accounts, Keys and the computers, each by maker where it serves several, collapses long lists, finds a model among hundreds and dims what cannot answer", async () => {
  const ollama = modelServer(["llama3.2:latest", "qwen2.5:7b"]);
  const ollamaPort = ollama.port;
  try {
    await fixture(async f => {
      f.on("http://studio.example/v1/models", () => Response.json({ object: "list", data: [{ id: "gemma-2-9b", object: "model" }] }));
      await key(f, "anthropic");
      await signedIn(f, "openrouter"); await signedIn(f, "github-copilot"); await signedIn(f, "openai");
      f.host.providers.markSignInAgain("openai");
      const paired = await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${ollama.port}/v1`, name: "Ollama" });
      await f.json("/api/settings/machines", "POST", { address: "http://studio.example/v1", name: "Studio" });
      ollama.stop(true);
      const anthropic = await catalog(f, "anthropic");
      await f.json("/api/settings/default-model", "PUT", { provider: "anthropic", modelId: anthropic[0]!.id });
      const id = await chat(f, { provider: "github-copilot", modelId: "claude-sonnet-5.5" });

      const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
      await openPicker(page, false);
      const sheet = page.getByTestId("plus-model-sheet");
      expect(await sheet.locator(".sheet-title").innerText()).toBe("Model");
      expect(await order(page, ["model-group-recent", "model-group-account", "model-group-key", "model-group-computer", "model-group-other"]))
        .toEqual(["model-group-recent", "model-group-account", "model-group-key", "model-group-computer", "model-group-other"]);
      expect(await texts(page, '[data-testid="model-group-account"] .model-connection-title')).toEqual(["ChatGPT", "GitHub Copilot", "OpenRouter"]);
      expect(await texts(page, '.model-group > .settings-group-title')).toEqual(["Recent", "Accounts", "Keys", "On this computer", "On another computer"]);
      // Recent: the model in use, then the default model.
      expect(await page.locator('[data-testid^="model-recent-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid"))))
        .toEqual(["model-recent-github-copilot-claude-sonnet-5.5", `model-recent-anthropic-${anthropic[0]!.id}`]);
      expect(await page.getByTestId("model-recent-github-copilot-claude-sonnet-5.5").locator(".setting-description").innerText()).toBe("Anthropic · GitHub Copilot");
      expect(await page.getByTestId(`model-recent-anthropic-${anthropic[0]!.id}`).locator(".setting-description").innerText()).toBe("Anthropic");
      expect(await page.getByTestId("model-recent-github-copilot-claude-sonnet-5.5").getAttribute("aria-pressed")).toBe("true");
      await parts(page, "picker-all-en-1280");
      // An account that needs Sign in again keeps its models, dimmed and not choosable, and says why with the fix.
      expect(await page.getByTestId("model-state-openai").innerText()).toContain("Sign in again");
      expect(await page.getByTestId("model-fix-openai").innerText()).toBe("Sign in");
      const dimmed = rowsIn(page, "openai");
      expect(await dimmed.count()).toBe(3);
      expect(await dimmed.evaluateAll(nodes => nodes.every(node => (node as HTMLButtonElement).disabled))).toBe(true);
      expect(await page.getByTestId("model-showall-openai").innerText()).toMatch(/^Show all \d+$/);
      // GitHub Copilot: eight models and Show all 11, grouped by maker in the order they appear.
      expect(await rowsIn(page, "github-copilot").count()).toBe(8);
      expect(await page.getByTestId("model-showall-github-copilot").innerText()).toBe("Show all 11");
      expect(await texts(page, '[data-testid="model-connection-github-copilot"] .model-maker-title')).toEqual(["Anthropic", "Google", "Moonshot AI", "OpenAI"]);
      expect(await rowsIn(page, "github-copilot").first().locator(".setting-description").count()).toBe(0);
      await page.getByTestId("model-showall-github-copilot").click();
      expect(await rowsIn(page, "github-copilot").count()).toBe(11);
      expect(await texts(page, '[data-testid="model-connection-github-copilot"] .model-maker-title')).toEqual(["Anthropic", "Google", "Moonshot AI", "OpenAI", "xAI", "Microsoft"]);
      expect(await page.getByTestId("model-showall-github-copilot").count()).toBe(0);
      // OpenRouter's 403 models: a few at first, then by maker, each maker's long list folded.
      expect(await rowsIn(page, "openrouter").count()).toBe(8);
      expect(await page.getByTestId("model-showall-openrouter").innerText()).toBe("Show all 403");
      await page.getByTestId("model-showall-openrouter").click();
      expect(await page.locator('[data-testid="model-connection-openrouter"] .model-maker-title').count()).toBeGreaterThan(40);
      // A gateway's "Maker: Name" is shown as the name alone, under its maker's heading.
      const prefixed = (await catalog(f, "openrouter")).find(model => /^Anthropic: Claude/.test(model.name))!;
      expect(await page.getByTestId(`model-option-openrouter-${prefixed.id}`).locator(".setting-title").innerText()).toBe(prefixed.name.replace(/^Anthropic: /, ""));
      expect(await page.getByTestId("model-showall-openrouter-openai").innerText()).toMatch(/^Show all \d+$/);
      expect(await rowsIn(page, "openrouter").count()).toBeLessThan(403);
      // A key serves one maker, so no maker headings; its models fold at eight.
      expect(await page.locator('[data-testid="model-connection-anthropic"] .model-maker-title').count()).toBe(0);
      expect(await rowsIn(page, "anthropic").count()).toBe(8);
      // The computers: a server that stopped is dimmed with Look again; one that answers is not.
      const machine = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === paired.paired.id);
      await page.getByTestId(`model-state-${machine.id}`).waitFor();
      expect(await page.getByTestId(`model-state-${machine.id}`).innerText()).toContain("Server not running");
      expect(await page.getByTestId(`model-fix-${machine.id}`).innerText()).toBe("Look again");
      expect(await rowsIn(page, machine.id).evaluateAll(nodes => nodes.every(node => (node as HTMLButtonElement).disabled))).toBe(true);
      // Look again finds the server once it is back: the note goes and its models can be chosen.
      const back = modelServer(["llama3.2:latest", "qwen2.5:7b"], undefined, ollamaPort);
      try {
        await page.getByTestId(`model-fix-${machine.id}`).click();
        await page.getByTestId(`model-state-${machine.id}`).waitFor({ state: "detached" });
        expect(await rowsIn(page, machine.id).evaluateAll(nodes => nodes.length > 0 && nodes.every(node => !(node as HTMLButtonElement).disabled))).toBe(true);
      } finally { back.stop(true); }
      const other = page.getByTestId("model-group-other");
      expect(await other.locator(".model-connection-title").innerText()).toBe("Studio");
      expect(await other.locator(".model-state").count()).toBe(0);
      expect(await other.locator(".model-row").first().isEnabled()).toBe(true);
      expect(await unnamed(page, '[data-testid="plus-model-sheet"]')).toEqual([]);
      await parts(page, "picker-expanded-en-1280", 3);

      // Search finds a model by its name, its maker and its connection; every result says where it is from.
      const search = page.getByTestId("model-search");
      await search.fill("claude");
      expect(await page.getByTestId("model-group-recent").count()).toBe(0);
      expect(await page.getByTestId("model-option-github-copilot-claude-sonnet-5.5").locator(".setting-description").innerText()).toBe("Anthropic · GitHub Copilot");
      expect(await page.getByTestId(`model-option-anthropic-${anthropic.find(model => /claude/i.test(model.name))!.id}`).locator(".setting-description").innerText()).toBe("Anthropic");
      expect(await page.locator('[data-testid^="model-option-openrouter-"] .setting-description').first().innerText()).toBe("Anthropic · OpenRouter");
      await search.fill("copilot");
      expect(await page.locator(".model-row").count()).toBe(11);
      expect(await page.locator(".model-row .setting-description").allInnerTexts()).toSatisfy((all: string[]) => all.length === 11 && all.every(text => text.endsWith("GitHub Copilot")));
      await search.fill("moonshot");
      expect(await page.getByTestId("model-option-github-copilot-kimi-k3").locator(".setting-description").innerText()).toBe("Moonshot AI · GitHub Copilot");
      await search.fill("anthropic");
      expect(await page.locator('[data-testid^="model-option-anthropic-"]').count()).toBe(anthropic.length);
      await search.fill("no such model anywhere");
      expect(await page.getByTestId("model-empty").innerText()).toBe("No model matches");
      await shot(page, "picker-search-en-1280");
      await search.fill("");
      // A dimmed row cannot be chosen; a live one changes the chat, closes the picker and returns the focus.
      await dimmed.first().click({ force: true }).catch(() => {});
      expect((await modelOf(f, id)).provider).toBe("github-copilot");
      await page.getByTestId("model-option-github-copilot-claude-opus-5").click();
      await closed(page);
      await expectSaved(f, id, { provider: "github-copilot", modelId: "claude-opus-5" });
      expect(["composer-input", "attach"]).toContain(await focused(page));
      // Escape and a tap outside close it without a change.
      await openPicker(page, false);
      await page.keyboard.press("Escape");
      await closed(page);
      await openPicker(page, false);
      await page.mouse.click(8, 8);
      await closed(page);
      expect((await modelOf(f, id)).modelId).toBe("claude-opus-5");
      // Choosing the model already in use closes it too, and sends nothing.
      const sent: string[] = [];
      page.on("request", request => { if (request.method() === "PATCH") sent.push(request.url()); });
      await openPicker(page, false);
      await page.getByTestId("model-recent-github-copilot-claude-opus-5").click();
      await closed(page);
      expect(sent).toEqual([]);
      await page.context().close();

      const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: `#/c/${id}` });
      await openPicker(phone, true);
      await phone.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined))));
      const sheetBox = await phone.getByTestId("plus-model-sheet").evaluate(node => { const box = node.getBoundingClientRect(); return { bottom: Math.round(box.bottom), wide: Math.round(box.width) === innerWidth, height: innerHeight }; });
      expect(sheetBox.wide).toBe(true);
      expect(sheetBox.bottom).toBe(sheetBox.height);
      expect(await texts(phone, '.model-group > .settings-group-title')).toEqual(["最近使用", "账号", "密钥", "这台电脑", "另一台电脑"]);
      expect(await phone.getByTestId("model-showall-github-copilot").innerText()).toBe("显示全部 11 个");
      expect(await phone.getByTestId("model-state-openai").innerText()).toContain("需要重新登录");
      expect(await phone.getByTestId("model-search").getAttribute("placeholder")).toBe("搜索模型、厂商或连接");
      expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await unnamed(phone, '[data-testid="plus-model-sheet"]')).toEqual([]);
      await parts(phone, "picker-all-zh-390");
      await phone.getByTestId("model-search").fill("kimi");
      await phone.getByTestId("model-option-github-copilot-kimi-k3").waitFor();
      expect(await phone.getByTestId("model-option-github-copilot-kimi-k3").locator(".setting-description").innerText()).toBe("Moonshot AI · GitHub Copilot");
      await shot(phone, "picker-search-zh-390");
      await phone.getByTestId("model-option-github-copilot-kimi-k3").tap();
      await closed(phone);
      await expectSaved(f, id, { provider: "github-copilot", modelId: "kimi-k3" });
      await phone.context().close();
    }, on);
  } finally { ollama.stop(true); }
}, 300_000);

test("MC-34 with more than one connection the chip, the + row and the Default row name the connection; with one they name just the model", async () => {
  await fixture(async f => {
    await key(f, "anthropic");
    const alone = await catalog(f, "anthropic");
    const claude = alone.find(model => /^claude/i.test(model.name))!;
    const id = await chat(f, { provider: "anthropic", modelId: claude.id });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    await page.getByTestId("composer-input").waitFor();
    await page.getByTestId("attach").click();
    expect(await detailOf(page, false)).toContain(claude.name);
    expect(await detailOf(page, false)).not.toContain("Anthropic");
    await page.keyboard.press("Escape");
    // GitHub Copilot joins: the same model name now says which connection it is through.
    await signedIn(f, "github-copilot");
    const through = (await catalog(f, "github-copilot")).find(model => alone.some(entry => entry.name === model.name))!;
    const same = alone.find(model => model.name === through.name)!;
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { provider: "github-copilot", modelId: through.id } });
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.getByTestId("attach").click();
    expect(await detailOf(page, false)).toContain(`${through.name} · GitHub Copilot`);
    await page.keyboard.press("Escape");
    await f.json(`/api/conversations/${id}`, "PATCH", { model: { provider: "anthropic", modelId: same.id } });
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.getByTestId("attach").click();
    expect(await detailOf(page, false)).toContain(`${same.name} · Anthropic`);
    await page.keyboard.press("Escape");
    // The Default model row says the same, with the level.
    await f.json("/api/settings/default-model", "PUT", { provider: "github-copilot", modelId: through.id });
    const settings = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await settings.getByTestId("default-model").waitFor();
    expect(await settings.getByTestId("default-model").innerText()).toBe(`${through.name} · GitHub Copilot`);
    await page.context().close();
    await settings.context().close();
  }, on);
}, 180_000);

test("MC-36 a GitHub Copilot sign-in that needs doing again is named as the connection in the picker, with the fix", async () => {
  await fixture(async f => {
    await signedIn(f, "github-copilot");
    const id = await chat(f, { provider: "github-copilot", modelId: "claude-sonnet-5.5" });
    f.host.providers.markSignInAgain("github-copilot");
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    await openPicker(page, false);
    // Eleven models are few enough to scan: no search box.
    expect(await page.getByTestId("model-search").count()).toBe(0);
    expect(await page.getByTestId("model-state-github-copilot").innerText()).toContain("Sign in again");
    expect(await page.locator('[data-testid="model-connection-github-copilot"] .model-connection-title').innerText()).toBe("GitHub Copilot");
    expect(await rowsIn(page, "github-copilot").evaluateAll(nodes => nodes.every(node => (node as HTMLButtonElement).disabled))).toBe(true);
    expect(await page.locator('[data-testid="model-connection-github-copilot"] .model-maker-title').count()).toBeGreaterThan(0);
    await shot(page, "picker-signin-again-en-1280");
    await page.getByTestId("model-fix-github-copilot").click();
    await closed(page);
    await page.waitForFunction(() => location.hash === "#/settings/models");
    await page.getByTestId("provider-github-copilot").waitFor();
    expect(await page.getByTestId("provider-github-copilot").innerText()).toContain("Sign in again");
    await page.context().close();
  }, on);
}, 120_000);

test("MC-26b while a reply runs the picker opens, says why and greys everything out; in the older header the chip opens it and a choice changes the chat", async () => {
  await fixture(async f => {
    f.on(openai.responses, async () => { await Bun.sleep(7_000); return responses("Done"); });
    await key(f, "openai");
    const can = { provider: "openai", modelId: "gpt-5.2" };
    const id = await chat(f, { ...can, thinkingLevel: "high" });
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    await f.until(() => f.json<any>(`/api/conversations/${id}`), view => view.busy === true);
    await openPicker(page, false);
    expect(await page.getByTestId("plus-model-note").innerText()).toBe("You can change the model when this reply finishes.");
    expect(await page.locator("dialog.model-picker .model-row").evaluateAll(nodes => nodes.length > 0 && nodes.every(node => (node as HTMLButtonElement).disabled))).toBe(true);
    expect(await page.getByTestId("model-reasoning").getByRole("button").evaluateAll(nodes => nodes.length > 0 && nodes.every(node => (node as HTMLButtonElement).disabled))).toBe(true);
    await page.keyboard.press("Escape");
    await closed(page);
    expect((await modelOf(f, id)).thinkingLevel).toBe("high");
    await f.until(() => f.json<any>(`/api/conversations/${id}`), view => !view.busy);
    await page.context().close();
  }, on);
  // The header's chip, where the shell's "+" menu is not in use.
  await fixture(async f => {
    await key(f, "openai");
    const names = Object.fromEntries((await catalog(f, "openai")).map(model => [model.id, model.name]));
    const id = await chat(f, { provider: "openai", modelId: "gpt-5.2" });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    const chip = page.getByTestId("model-picker");
    await chip.waitFor();
    expect(await chip.innerText()).toBe(names["gpt-5.2"]);
    await chip.click();
    await page.getByTestId("model-picker-sheet").waitFor();
    await page.getByTestId("model-reasoning-medium").click();
    expect((await f.until(() => modelOf(f, id), value => value.thinkingLevel === "medium")).thinkingLevel).toBe("medium");
    await page.getByTestId("model-search").fill("gpt-5-mini");
    await page.getByTestId("model-option-openai-gpt-5-mini").click();
    await closed(page, "model-picker");
    await expectSaved(f, id, { provider: "openai", modelId: "gpt-5-mini", thinkingLevel: "medium" });
    await chip.filter({ hasText: `${names["gpt-5-mini"]} · Medium` }).waitFor();
    expect(await chip.locator(".model-name").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.context().close();
  }, { ...on, OPENOX_MUSE_APP_SHELL: "0" });
}, 180_000);

test("MC-26c an existing chat never offers the new-chat model while loading", async () => {
  for (const shell of [false, true]) await fixture(async f => {
    await key(f, "openai");
    await f.json("/api/settings/default-model", "PUT", { provider: "openai", modelId: "gpt-5", thinkingLevel: "low" });
    const id = await chat(f, { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "high" });
    for (const touch of shell ? [false, true] : [false]) {
      const page = await f.open(touch ? f.phone : f.mac, touch ? 390 : 1280, { hash: "#/side", language: touch ? "zh" : "en", dark: touch, touch });
      const control = page.getByTestId(shell ? touch ? "plus-model" : "attach-model" : "model-picker");
      const files = page.getByTestId(touch ? "plus-files" : "attach-files");
      const release = Promise.withResolvers<void>();
      await page.getByTestId("composer-input").waitFor();
      if (!shell) expect(await control.innerText()).toBe("GPT-5 · Low");
      await page.route(`${f.origin}/api/conversations/${id}`, async route => { await release.promise; await route.continue(); });
      try {
        await page.evaluate(chat => { location.hash = `#/c/${chat}`; }, id);
        await page.getByTestId("conversation-loading").waitFor();
        if (shell) {
          await tap(touch, page.getByTestId("attach"));
          await files.waitFor();
          expect(await files.isEnabled()).toBe(true);
        }
        expect(await control.count()).toBe(0);
        if (shell) {
          await page.keyboard.press("Escape");
          await files.waitFor({ state: "detached" });
        }
      } finally { release.resolve(); }
      await page.getByTestId("conversation-loading").waitFor({ state: "detached" });
      if (shell) await tap(touch, page.getByTestId("attach"));
      expect(await control.innerText()).toContain(touch ? "GPT-5.2 · 高" : "GPT-5.2 · High");
      await page.context().close();
    }
  }, { ...on, OPENOX_MUSE_APP_SHELL: shell ? "1" : "0", OPENOX_MODEL_CONNECTIONS: "0" });
}, 90_000);

test("MC-26d closing the picker does not release a draft to the old model while a change is pending", async () => {
  await fixture(async f => {
    await key(f, "openai");
    const initial = { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "high" };
    const id = await chat(f, initial);
    const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
    const input = page.getByTestId("composer-input"), send = page.getByTestId("send");
    const sent: string[] = [], release = Promise.withResolvers<void>();
    f.on(openai.responses, hit => { sent.push(JSON.parse(hit.body).model); return responses("Done"); });
    let changes = 0;
    await page.route(`${f.origin}/api/conversations/${id}`, async route => {
      if (route.request().method() === "PATCH") {
        if (++changes > 1) return route.fulfill({ status: 409, json: { error: "Model change refused" } });
        await release.promise;
      }
      await route.continue();
    });
    await input.fill("Keep this draft");
    await openPicker(page, false);
    try {
      await choose(page, false, "openai", "gpt-5-mini");
      await closed(page);
      expect(await f.until(async () => changes, n => n === 1)).toBe(1);
      expect(await modelOf(f, id)).toEqual(initial);
      expect(await send.isDisabled()).toBe(true);
      await input.press("Enter");
      expect(await input.inputValue()).toBe("Keep this draft");
    } finally { release.resolve(); }
    const selected = { ...initial, modelId: "gpt-5-mini" };
    await expectSaved(f, id, selected);
    await page.locator('[data-testid="send"]:enabled').waitFor();
    expect(sent).toEqual([]);
    await send.click();
    await page.getByTestId("agent-message").last().waitFor();
    expect(sent).toEqual([selected.modelId]);
    await input.fill("Still here");
    await openPicker(page, false);
    await choose(page, false, "openai", initial.modelId);
    await page.getByTestId("toast-error").waitFor();
    expect(await input.inputValue()).toBe("Still here");
    expect(await send.isEnabled()).toBe(true);
    expect(await modelOf(f, id)).toEqual(selected);
    expect(changes).toBe(2);
    expect(sent).toHaveLength(1);
  }, { ...on, OPENOX_MODEL_CONNECTIONS: "0" });
}, 90_000);

test("MC-37 Recent lists the model in use, the default model, then the models of the last five chats, each once, and only where the list is long enough to need it", async () => {
  const server = modelServer(["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]);
  try {
    await fixture(async f => {
      await key(f, "anthropic");
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${server.port}/v1`, name: "Ollama" })).paired.id as string;
      const anthropic = await catalog(f, "anthropic");
      await f.json("/api/settings/default-model", "PUT", { provider: "anthropic", modelId: anthropic[0]!.id });
      // Oldest first: the first two fall outside the last five chats, and "charlie" was asked twice. Only chats with a message are listed.
      const ids: number[] = [];
      for (const modelId of ["alpha", "bravo", "charlie", "delta", "charlie", "echo", "foxtrot"]) {
        const id = await chat(f, { provider: machine, modelId });
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
        await f.until(() => f.json<{ items: { id: number; busy: boolean }[] }>("/api/conversations"), list => list.items.some(item => item.id === id && !item.busy));
        ids.push(id);
      }
      const page = await f.open(f.mac, 1280, { hash: `#/c/${ids.at(-1)}` });
      await openPicker(page, false);
      expect(await page.locator('[data-testid^="model-recent-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")))).toEqual([
        `model-recent-${machine}-foxtrot`, `model-recent-anthropic-${anthropic[0]!.id}`, `model-recent-${machine}-echo`, `model-recent-${machine}-charlie`, `model-recent-${machine}-delta`]);
      await page.context().close();
    }, on);
    // Six models are all in view: no Recent.
    await fixture(async f => {
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${server.port}/v1`, name: "Ollama" })).paired.id as string;
      const id = await chat(f, { provider: machine, modelId: "alpha" });
      const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
      await openPicker(page, false);
      expect(await page.locator("dialog.model-picker .model-row").count()).toBe(6);
      expect(await page.getByTestId("model-group-recent").count()).toBe(0);
      await page.context().close();
    }, on);
  } finally { server.stop(true); }
}, 120_000);

test("MC-38 a computer's models are grouped by maker too, and a model no rule knows stands under Other, never under a guessed maker", async () => {
  const server = modelServer(["llama3.2:latest", "qwen2.5:7b", "gemma2:9b", "mistral:7b", "phi3:mini", "deepseek-r1:7b", "my-finetune-v2", "alpha", "bravo"]);
  try {
    await fixture(async f => {
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${server.port}/v1`, name: "Ollama" })).paired.id as string;
      const id = await chat(f, { provider: machine, modelId: "llama3.2:latest" });
      const page = await f.open(f.mac, 1280, { hash: `#/c/${id}` });
      await openPicker(page, false);
      const makers = `[data-testid="model-connection-${machine}"] .model-maker-title`;
      expect(await texts(page, makers)).toEqual(["Meta", "Alibaba", "Google", "Mistral AI", "Microsoft", "DeepSeek", "Other"]);
      expect(await rowsIn(page, machine).count()).toBe(8);
      await parts(page, "picker-computer-makers-en-1280", 2);
      await page.getByTestId(`model-showall-${machine}`).click();
      expect(await rowsIn(page, machine).count()).toBe(9);
      expect(await page.getByTestId(`model-maker-${machine}-other`).locator("xpath=following-sibling::div[1]").locator(".model-row").count()).toBe(3);
      await page.context().close();
    }, on);
  } finally { server.stop(true); }
}, 120_000);

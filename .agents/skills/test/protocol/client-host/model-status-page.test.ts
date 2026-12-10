import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, noSideScroll, shot, toast, unnamed, type Fixture } from "./fixtures/model-browser";
import { modelServer, openai, tokens } from "./fixtures/provider-fakes";

// Decision 0090, slice C in the browser (MC-23): each connection's row on Models with its plan, which one it is, one state and today's tokens, and Check now in the menu;
// on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark, with fake providers and a fake model server.
const on = { OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_USAGE: "1", OPENOX_CONNECTION_CHECK_MS: "5" };
const deepseekList = "https://api.deepseek.com/models";
const jwt = (claims: object) => `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;

const chatgpt = async (f: Fixture) => {
  f.on(openai.token, () => tokens(jwt({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" }, "https://api.openai.com/profile": { email: "pat.lee@example.com" } }), "refresh-1"));
  const started = await f.json<any>("/api/settings/providers/openai/sign-in", "POST", {});
  await f.browse(started.authUrl);
  expect((await f.until(() => f.json<any>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting")).state).toBe("signedIn");
};
const row = (page: Page, id: string) => page.getByTestId(id);
const state = (page: Page, id: string) => row(page, id).getByTestId("connection-state").innerText();
const label = (page: Page, id: string) => row(page, id).getByTestId("connection-label").innerText();
/** The line count of a row's description: it must fit in two lines. */
const lines = (page: Page, id: string) => row(page, id).locator(".setting-description").evaluate(node => {
  const style = getComputedStyle(node), height = node.getBoundingClientRect().height, line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4;
  return Math.round(height / line);
});
const pressCheck = async (page: Page, touch: boolean, id: string, item: string) => {
  const menu = row(page, id).getByTestId(id === "machine-row" ? "machine-menu" : "provider-menu");
  await (touch ? menu.tap() : menu.click());
  const entry = page.getByTestId(item);
  await entry.waitFor();
  await (touch ? entry.tap() : entry.click());
};

test("MC-23 each connection's row on Models says which one it is, its plan, one state in words and today's tokens, and Check now is in its menu", async () => {
  const server = modelServer(["llama3.2:latest"]);
  let again: ReturnType<typeof modelServer> | undefined;
  try {
    await fixture(async f => {
      let answer = () => Response.json({ data: [{ id: "deepseek-chat" }] });
      f.on(deepseekList, () => answer());
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      expect((await f.api("/api/settings/providers/vercel-ai-gateway/key", "PUT", { key: "vck-test-wxyz9876" })).status).toBe(200);
      await chatgpt(f);
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${server.port}/v1`, name: "Ollama" })).paired.id as string;
      f.host.usage!.record({ provider: "openai", model: "gpt-5.2", stopReason: "stop",
        usage: { input: 30_000, output: 11_200, cacheRead: 0, cacheWrite: 0, totalTokens: 41_200, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any);

      const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
      await row(page, "provider-openai").waitFor();
      // An account: its plan beside the name, an email with all but its first letter hidden, signed in, and today's tokens.
      expect(await row(page, "provider-openai").getByTestId("connection-plan").innerText()).toBe("Plus");
      expect(await label(page, "provider-openai")).toBe("p•••@example.com");
      expect(await state(page, "provider-openai")).toBe("Signed in · 41.2K tokens today");
      // A key never used or checked says so, and shows only its last four characters; no plan is invented for it.
      expect(await label(page, "provider-deepseek")).toBe("…1234");
      expect(await state(page, "provider-deepseek")).toBe("Not checked yet");
      expect(await row(page, "provider-deepseek").getByTestId("connection-plan").count()).toBe(0);
      // A server: its address and whether it answered as the page opened.
      expect(await label(page, "machine-row")).toBe(`http://127.0.0.1:${server.port}/v1`);
      expect(await state(page, "machine-row")).toBe("Working · Just now");
      // The state line replaces the old Connected / Models listed tag.
      expect(await row(page, "machine-row").innerText()).not.toMatch(/Connected|Models listed|Can't connect/);
      await shot(page, "status-en-1280");
      // Check now on the key: Working with the time; then Key refused; then Can't reach, each said in words.
      await pressCheck(page, false, "provider-deepseek", "provider-check");
      await toast(page, "Checked just now");
      await page.getByTestId("provider-deepseek").getByTestId("connection-state").filter({ hasText: "Working · Just now" }).waitFor();
      answer = () => Response.json({ error: { message: "Authentication Fails" } }, { status: 401 });
      await pressCheck(page, false, "provider-deepseek", "provider-check");
      await page.getByTestId("provider-deepseek").getByTestId("connection-state").filter({ hasText: "Key refused" }).waitFor();
      answer = () => Response.json({ error: { message: "Rate limit reached" } }, { status: 429 });
      await pressCheck(page, false, "provider-deepseek", "provider-check");
      await page.getByTestId("provider-deepseek").getByTestId("connection-state").filter({ hasText: "Limit reached" }).waitFor();
      answer = () => { throw new TypeError("fetch failed"); };
      await pressCheck(page, false, "provider-deepseek", "provider-check");
      await page.getByTestId("provider-deepseek").getByTestId("connection-state").filter({ hasText: "Can't reach DeepSeek" }).waitFor();
      // The account has no Check now; its menu is Sign out.
      await row(page, "provider-openai").getByTestId("provider-menu").click();
      await page.getByTestId("provider-sign-out").waitFor();
      expect(await page.getByTestId("provider-check").count()).toBe(0);
      await page.keyboard.press("Escape");
      // A key whose provider has no request that tells a good key from a bad one (its list is public) has none either; its state comes from replies.
      expect(await state(page, "provider-vercel-ai-gateway")).toBe("Not checked yet");
      await row(page, "provider-vercel-ai-gateway").getByTestId("provider-menu").click();
      await page.getByTestId("provider-key-replace").waitFor();
      expect(await page.getByTestId("provider-check").count()).toBe(0);
      await page.keyboard.press("Escape");
      // A server that stops reads Server not running, and Check now on it looks again.
      server.stop(true);
      await pressCheck(page, false, "machine-row", "machine-check");
      await row(page, "machine-row").getByTestId("connection-state").filter({ hasText: "Server not running" }).waitFor();
      again = modelServer(["llama3.2:latest"], undefined, Number(new URL((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === machine).baseUrl).port));
      await pressCheck(page, false, "machine-row", "machine-check");
      await row(page, "machine-row").getByTestId("connection-state").filter({ hasText: "Working · Just now" }).waitFor();
      // The account that must sign in again says so, with its button.
      f.host.providers.markSignInAgain("openai");
      await page.reload();
      await row(page, "provider-openai").waitFor();
      expect(await state(page, "provider-openai")).toBe("Sign in again · 41.2K tokens today");
      expect(await row(page, "provider-openai").getByTestId("account-sign-in-openai").count()).toBe(1);
      expect(await unnamed(page, '[data-testid="settings"]')).toEqual([]);
      expect(await noSideScroll(page)).toBe(true);
      await page.context().close();

      // The same rows on a paired phone, in Chinese, dark: every description within two lines, nothing wider than the screen.
      f.host.providers.clearSignInAgain("openai");
      again?.stop(true);
      const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
      await row(phone, "provider-openai").waitFor();
      expect(await row(phone, "provider-openai").getByTestId("connection-plan").innerText()).toBe("Plus");
      expect(await state(phone, "provider-openai")).toBe("已登录 · 今天 4.1万 tokens");
      expect(await state(phone, "provider-deepseek")).toBe("连不上 DeepSeek");
      expect(await state(phone, "machine-row")).toBe("服务没有运行");
      for (const id of ["provider-openai", "provider-deepseek", "machine-row"]) {
        expect(await lines(phone, id)).toBeLessThanOrEqual(2);
        expect((await state(phone, id)).length).toBeGreaterThan(0);
      }
      await pressCheck(phone, true, "provider-deepseek", "provider-check");
      await toast(phone, "刚刚检查过");
      expect(await unnamed(phone, '[data-testid="settings"]')).toEqual([]);
      expect(await noSideScroll(phone)).toBe(true);
      await shot(phone, "status-zh-390");
      await phone.context().close();
    }, on);
  } finally { server.stop(true); again?.stop(true); }
}, 180_000);

test("MC-23b with the gate off the rows are as before: no plan, label or state line", async () => {
  await fixture(async f => {
    expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await row(page, "provider-deepseek").waitFor();
    expect(await row(page, "provider-deepseek").getByTestId("connection-state").count()).toBe(0);
    expect(await row(page, "provider-deepseek").getByTestId("provider-menu").count()).toBe(1);
    await row(page, "provider-deepseek").getByTestId("provider-menu").click();
    expect(await page.getByTestId("provider-check").count()).toBe(0);
    await page.context().close();
  }, { OPENOX_MODEL_CHOICE: "0" });
}, 90_000);

// Slice C2 (MC-19b, MC-19c): OpenRouter's plan and what its key request reports, on the Usage page and on Models.
const openrouterKey = "https://openrouter.ai/api/v1/key";
/** What OpenRouter answers; the label and the account are there to prove that neither reaches a page. */
const keyInfo = (data: object) => Response.json({ data: { label: "sk-or-v1-au7...890", creator_user_id: "user_2dHFtVWx2n56w6HkM0000000000", ...data } });
const reported = { is_free_tier: false, limit: 100, limit_remaining: 74.5, limit_reset: "monthly", usage_monthly: 20.25, free_model_daily_requests: { limit: 50, remaining: 38, used: 12 } };
const counted = (f: Fixture, provider: string, model: string) => f.host.usage!.record({ provider, model, stopReason: "stop",
  usage: { input: 300, output: 120, cacheRead: 0, cacheWrite: 0, totalTokens: 420, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any);
const text = (page: Page, id: string) => page.getByTestId(id).innerText();

test("MC-19b the Usage page names OpenRouter's plan and what it reported, as of a time, with Refresh; fewer fields show fewer rows; a failed refresh keeps the report and says so; in both languages", async () => {
  await fixture(async f => {
    let answer: () => Response = () => keyInfo(reported);
    f.on(openrouterKey, () => answer());
    expect((await f.api("/api/settings/providers/openrouter/key", "PUT", { key: "sk-or-v1-fixture-9f3a" })).status).toBe(200);
    const asked = () => f.hits.filter(hit => hit.url === openrouterKey).length;
    counted(f, "openrouter", "anthropic/claude-sonnet-5");
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await row(page, "provider-openrouter").waitFor();
    // Models has not asked yet: no plan beside the name.
    expect(await row(page, "provider-openrouter").getByTestId("connection-plan").count()).toBe(0);
    expect(asked()).toBe(0);
    // Opening Usage asks once, and the card carries the plan and the report.
    await page.getByTestId("usage-row").click();
    const card = page.getByTestId("usage-connection-openrouter");
    await card.getByTestId("usage-reported").waitFor();
    expect(asked()).toBe(1);
    expect(await card.getByTestId("connection-plan").innerText()).toBe("Paid");
    expect(await text(page, "usage-reported-title")).toBe("Reported by OpenRouter");
    expect(await text(page, "usage-reported-month")).toContain("$20.25");
    expect(await text(page, "usage-reported-left")).toContain("$74.50 of $100.00");
    expect(await text(page, "usage-reported-left")).toContain("Resets monthly");
    expect(await text(page, "usage-reported-free")).toContain("38 of 50 left");
    expect(await text(page, "usage-reported-asof")).toMatch(/^As of \d{1,2}:\d{2}/);
    expect(await card.getByTestId("usage-reported-stale").count()).toBe(0);
    await shot(page, "reported-en-1280");
    // Refresh with fewer fields: the plan changes, and a row the provider did not report goes (it is never shown as zero).
    answer = () => keyInfo({ is_free_tier: true });
    await page.getByTestId("usage-refresh-openrouter").click();
    await card.getByTestId("connection-plan").filter({ hasText: "Free" }).waitFor();
    for (const id of ["usage-reported-month", "usage-reported-left", "usage-reported-free"]) expect(await page.getByTestId(id).count()).toBe(0);
    answer = () => keyInfo(reported);
    await page.getByTestId("usage-refresh-openrouter").click();
    await card.getByTestId("connection-plan").filter({ hasText: "Paid" }).waitFor();
    // A refresh that fails keeps what was known and says it could not refresh.
    answer = () => new Response("overloaded", { status: 500 });
    await page.getByTestId("usage-refresh-openrouter").click();
    await card.getByTestId("usage-reported-stale").waitFor();
    expect(await text(page, "usage-reported-stale")).toMatch(/^Couldn't refresh\. Showing the report from \d{1,2}:\d{2}/);
    expect(await text(page, "usage-reported-month")).toContain("$20.25");
    expect(asked()).toBe(4);
    // A report is not a count: after Clear usage the card stays with its report and nothing counted.
    await page.getByTestId("usage-clear").click();
    await page.getByTestId("dialog-confirm").click();
    await page.getByTestId("usage-empty").waitFor();
    expect(await page.getByTestId("usage-total-openrouter").count()).toBe(0);
    expect(await text(page, "usage-reported-month")).toContain("$20.25");
    expect(asked()).toBe(4);
    // Back on Models the row carries the plan the Host knows.
    await page.getByTestId("settings-back").click();
    await row(page, "provider-openrouter").getByTestId("connection-plan").filter({ hasText: "Paid" }).waitFor();
    expect(await page.content()).not.toContain("sk-or-v1-au7");
    expect(await page.content()).not.toContain("user_2dHFtVW");
    // Opening Usage again asks again (the Host decides how often it really asks), and a read that works clears the note.
    answer = () => keyInfo(reported);
    await page.getByTestId("usage-row").click();
    await page.getByTestId("usage-reported").waitFor();
    await page.getByTestId("usage-reported-stale").waitFor({ state: "detached" });
    expect(asked()).toBe(5);
    await page.context().close();

    // The same on a paired phone, in Chinese, dark.
    answer = () => keyInfo(reported);
    const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
    await row(phone, "provider-openrouter").waitFor();
    await phone.getByTestId("usage-row").tap();
    const zh = phone.getByTestId("usage-connection-openrouter");
    await zh.getByTestId("usage-reported").waitFor();
    expect(await zh.getByTestId("connection-plan").innerText()).toBe("付费");
    expect(await text(phone, "usage-reported-title")).toBe("OpenRouter 报告的数据");
    expect(await text(phone, "usage-reported-month")).toContain("20.25");
    expect(await text(phone, "usage-reported-left")).toContain("每月重置");
    expect(await text(phone, "usage-reported-free")).toContain("剩余 38 次，共 50 次");
    expect(await text(phone, "usage-reported-asof")).toMatch(/^截至 /);
    expect(await unnamed(phone, '[data-testid="settings"]')).toEqual([]);
    expect(await noSideScroll(phone)).toBe(true);
    await shot(phone, "reported-zh-390");
    await phone.context().close();
  }, on);
}, 180_000);

test("MC-19c with the status gate off the Usage page asks OpenRouter nothing and shows no plan or report", async () => {
  await fixture(async f => {
    f.on(openrouterKey, () => { throw new Error("OpenRouter must not be asked"); });
    expect((await f.api("/api/settings/providers/openrouter/key", "PUT", { key: "sk-or-v1-fixture-9f3a" })).status).toBe(200);
    counted(f, "openrouter", "anthropic/claude-sonnet-5");
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await page.getByTestId("usage-row").click();
    await page.getByTestId("usage-connection-openrouter").waitFor();
    for (const id of ["usage-reported", "usage-refresh-openrouter", "connection-plan"]) expect(await page.getByTestId(id).count()).toBe(0);
    expect(f.hits.filter(hit => hit.url === openrouterKey).length).toBe(0);
    await page.context().close();
  }, { OPENOX_MODEL_CHOICE: "0", OPENOX_MODEL_USAGE: "1" });
}, 90_000);

// Slice C2 (MC-27): a chat whose reply failed says which connection and why in the words its Models row uses, and its fix opens Models.
const deepseekChat = "https://api.deepseek.com/chat/completions";
const failedChat = async (f: Fixture, provider: string, modelId: string) => {
  const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider, modelId } });
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
  const done = await f.until(() => f.json<{ busy: boolean; error?: string | null }>(`/api/conversations/${id}`), value => !value.busy);
  expect(done.error).toBeTruthy();
  return id;
};

test("MC-27 when a key is refused, a limit is hit or a server is down during a chat, the chat's card names the connection and agrees with its Models row, and its fix opens Models; with the gate off the card is as before", async () => {
  const server = modelServer(["llama3.2:latest"]), port = server.port!;
  try {
    await fixture(async f => {
      let status = 401;
      f.on(deepseekChat, () => new Response(JSON.stringify({ error: { message: status === 401 ? "Authentication Fails" : "Rate limit reached for requests" } }), { status, headers: { "content-type": "application/json" } }));
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      const machine = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${port}/v1`, name: "Ollama" })).paired.id as string;
      // Each card is read right after its own failure, with the row it agrees with: English at 1280, and Chinese, dark, on a paired phone at 390.
      const look = async (one: { chat: number; en: string; zh: string; provider: string; rowEn: string; rowZh: string; opens: boolean }, picture: boolean) => {
        for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
          const english = language === "en";
          const page = await f.open(width === 1280 ? f.mac : f.phone, width, { language, dark, touch: width < 600, hash: `#/c/${one.chat}` });
          const title = page.getByTestId("run-error-title");
          await title.waitFor();
          expect(await title.innerText()).toBe(english ? one.en : one.zh);
          if (picture) await shot(page, `chat-card-${language}-${width}`);
          // A refused key or a server that is down is fixed in Models; a limit is waited out, so its card offers no such button.
          expect(await page.getByTestId("run-error-models").count()).toBe(one.opens ? 1 : 0);
          if (one.opens) {
            expect(await page.getByTestId("run-error-models").innerText()).toBe(english ? "Open Models" : "打开模型设置");
            await page.getByTestId("run-error-models").click();
          } else await page.evaluate(() => { location.hash = "#/settings/models"; });
          await page.waitForFunction(() => location.hash === "#/settings/models");
          await row(page, one.provider).waitFor();
          expect(await state(page, one.provider)).toBe(english ? one.rowEn : one.rowZh);
          await page.context().close();
        }
      };
      await look({ chat: await failedChat(f, "deepseek", model), en: "DeepSeek refused the key", zh: "DeepSeek 拒绝了这个密钥", provider: "provider-deepseek", rowEn: "Key refused", rowZh: "密钥被拒绝", opens: true }, true);
      status = 429;
      await look({ chat: await failedChat(f, "deepseek", model), en: "DeepSeek is over its limit", zh: "DeepSeek 已超出用量上限", provider: "provider-deepseek", rowEn: "Limit reached", rowZh: "已达上限", opens: false }, false);
      server.stop(true);
      await Bun.sleep(25);
      await look({ chat: await failedChat(f, machine, "llama3.2:latest"), en: "Ollama isn't running", zh: "Ollama 没有运行", provider: "machine-row", rowEn: "Server not running", rowZh: "服务没有运行", opens: true }, false);
    }, on);
  } finally { server.stop(true); }
  // With the gate off the card keeps its old wording and the Models row has no state line.
  await fixture(async f => {
    f.on(deepseekChat, () => new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401, headers: { "content-type": "application/json" } }));
    expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
    const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
    const chat = await failedChat(f, "deepseek", model);
    const page = await f.open(f.mac, 1280, { hash: `#/c/${chat}` });
    await page.getByTestId("run-error-title").waitFor();
    expect(await page.getByTestId("run-error-title").innerText()).toBe("Your AI service didn't accept the key");
    await page.context().close();
  }, { OPENOX_MODEL_CHOICE: "0" });
}, 240_000);

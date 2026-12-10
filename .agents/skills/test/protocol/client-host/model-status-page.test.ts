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

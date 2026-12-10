import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, noSideScroll, shot, toast, unnamed, type Fixture } from "./fixtures/model-browser";
import { modelServer, openai, tokens } from "./fixtures/provider-fakes";

// Decision 0090, slice B in the browser (MC-24): the Usage page opened from Models and from General, on the Mac browser and a paired phone, at 1280 and 390, English light and
// Chinese dark. The ledger is seeded with replies on days whose period is certain whatever today's date is.
const on = { OPENOX_MODEL_USAGE: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_COPILOT_SIGNIN: "1" };
const dayMs = 86_400_000;
type Reply = { provider: string; model: string; at: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number };

const seed = (f: Fixture, replies: Reply[]) => {
  for (const reply of replies) {
    const input = reply.input ?? 0, output = reply.output ?? 0, cacheRead = reply.cacheRead ?? 0, cacheWrite = reply.cacheWrite ?? 0;
    f.host.usage!.record({ provider: reply.provider, model: reply.model, stopReason: "stop",
      usage: { input, output, cacheRead, cacheWrite, reasoning: reply.reasoning ?? 0, totalTokens: input + output + cacheRead + cacheWrite,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any, reply.at);
  }
};
const open = async (page: Page, touch: boolean) => {
  await page.getByTestId("usage-row").waitFor();
  await (touch ? page.getByTestId("usage-row").tap() : page.getByTestId("usage-row").click());
  await page.getByTestId("usage-intro").waitFor();
};
const pick = async (page: Page, touch: boolean, period: string) => {
  await (touch ? page.getByTestId(`usage-period-${period}`).tap() : page.getByTestId(`usage-period-${period}`).click());
  await page.locator(`[data-testid="usage-period-${period}"][aria-pressed="true"]`).waitFor();
  await page.getByTestId("usage-intro").waitFor();
};
const cards = (page: Page) => page.locator('[data-testid^="usage-connection-"]').evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")!.slice("usage-connection-".length)));
const rows = (page: Page, connection: string) => page.locator(`[data-testid="usage-connection-${connection}"] [data-testid^="usage-model-"]`).evaluateAll(nodes => nodes.map(node => node.querySelector(".setting-title")!.textContent));
const text = (page: Page, id: string) => page.getByTestId(id).innerText();
/** Signs in to ChatGPT through the fake provider, as the Models page does. */
const chatgpt = async (f: Fixture) => {
  f.on(openai.token, () => tokens("access-1", "refresh-1"));
  const started = await f.json<any>("/api/settings/providers/openai/sign-in", "POST", {});
  await f.browse(started.authUrl);
  const done = await f.until(() => f.json<any>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting");
  expect(done.state).toBe("signedIn");
};

test("MC-24 the Usage page shows what this computer counted per connection and model, by period, from Models and from General, in both languages; Clear asks first", async () => {
  const server = modelServer(["llama3.2:latest"]);
  try {
    await fixture(async f => {
      expect((await f.api("/api/settings/providers/anthropic/key", "PUT", { key: "sk-fixture-key" })).status).toBe(200);
      const settings = await f.json<any>("/api/settings");
      const [first, second] = settings.providers.find((entry: any) => entry.id === "anthropic").models as { id: string; name: string }[];
      const paired = (await f.json<any>("/api/settings/machines", "POST", { address: `http://127.0.0.1:${server.port}/v1`, name: "Ollama" })).paired.id as string;
      await chatgpt(f);
      const now = Date.now(), monthFirst = new Date(now); monthFirst.setDate(1); monthFirst.setHours(12, 0, 0, 0);
      const previousMonth = monthFirst.getTime() - dayMs;
      // Anthropic's key: three replies today and one three days ago. Ollama: two replies ten days ago. GitHub Copilot: two replies on the last day of last month.
      // A connection that was removed, 45 days ago, with a reply that reported nothing.
      seed(f, [
        { provider: "openai", model: "gpt-5.2", at: now, input: 10, output: 5 },
        ...[0, 1, 2].map(() => ({ provider: "anthropic", model: first!.id, at: now, input: 100, output: 50, cacheRead: 20, reasoning: 5 })),
        { provider: "anthropic", model: second!.id, at: now - 3 * dayMs, input: 40, output: 10 },
        { provider: paired, model: "llama3.2:latest", at: now - 10 * dayMs, input: 30, output: 12 }, { provider: paired, model: "llama3.2:latest", at: now - 10 * dayMs, input: 30, output: 12 },
        { provider: "github-copilot", model: "claude-sonnet-5.5", at: previousMonth, input: 200, output: 100, cacheWrite: 10 }, { provider: "github-copilot", model: "claude-sonnet-5.5", at: previousMonth, input: 200, output: 100, cacheWrite: 10 },
        { provider: "gone-provider", model: "mystery-1", at: now - 45 * dayMs, input: 7, output: 3 }, { provider: "gone-provider", model: "mystery-1", at: now - 45 * dayMs },
      ]);

      const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
      await page.getByTestId("usage-row").waitFor();
      expect(await text(page, "usage-row")).toContain("Tokens by connection and model");
      await open(page, false);
      expect(await page.locator("#settings-title").innerText()).toBe("Usage");
      expect(await text(page, "usage-intro")).toMatch(/^Counted by this computer since .+\. Only what the provider or server reports\.$/);
      expect(await page.locator('[data-testid^="usage-period-"]').allInnerTexts()).toEqual(["Today", "7 days", "This month", "All time"]);
      // 7 days is where it opens: this key's replies, and not what is older.
      expect(await page.getByTestId("usage-period-week").getAttribute("aria-pressed")).toBe("true");
      expect(await cards(page)).toContain("anthropic");
      expect(await rows(page, "anthropic")).toEqual(expect.arrayContaining([first!.name, second!.name]));
      expect(await cards(page)).not.toContain(paired);
      expect(await cards(page)).not.toContain("gone-provider");
      // Today: only today's three replies, broken down as the server reported them; the total is input, cached and output together.
      await pick(page, false, "today");
      expect(await cards(page)).toEqual(["openai", "anthropic"]);
      expect(await rows(page, "anthropic")).toEqual([first!.name]);
      expect(await text(page, "usage-total-anthropic")).toBe("510 tokens · 3 replies");
      expect(await text(page, `usage-model-anthropic-${first!.id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`)).toContain("Input 300 · Output 150 · Cached 60 · Reasoning 15");
      // This month never holds the last day of last month or older.
      await pick(page, false, "month");
      expect(await cards(page)).toContain("anthropic");
      expect(await cards(page)).not.toContain("github-copilot");
      expect(await cards(page)).not.toContain("gone-provider");
      // All time holds everything, each connection named as the Models page names it; a removed connection keeps its id.
      await pick(page, false, "all");
      expect(await cards(page)).toEqual(["openai", "anthropic", paired, "github-copilot", "gone-provider"]);
      expect(await page.locator('[data-testid="usage-connection-openai"] .settings-group-title').innerText()).toBe("ChatGPT");
      expect(await text(page, "usage-total-openai")).toBe("15 tokens · 1 reply");
      expect(await text(page, "usage-note-openai")).toBe("ChatGPT doesn't share how much of your plan is left.");
      expect(await text(page, "usage-total-anthropic")).toBe("560 tokens · 4 replies");
      expect(await text(page, `usage-total-${paired}`)).toBe("84 tokens · 2 replies");
      expect(await text(page, "usage-total-github-copilot")).toBe("620 tokens · 2 replies");
      expect(await text(page, "usage-model-github-copilot-claude-sonnet-5-5")).toContain("Input 420 · Output 200");
      expect(await page.locator('[data-testid="usage-connection-github-copilot"] .settings-group-title').innerText()).toBe("GitHub Copilot");
      expect(await page.locator('[data-testid="usage-connection-gone-provider"] .settings-group-title').innerText()).toBe("gone-provider");
      expect(await text(page, "usage-unreported-gone-provider")).toBe("1 reply didn't report its tokens, so it isn't counted.");
      expect(await text(page, "usage-total-gone-provider")).toBe("10 tokens · 2 replies");
      // What a provider does not share is said plainly; a model on this computer has no limit.
      expect(await text(page, "usage-note-github-copilot")).toBe("GitHub Copilot doesn't share how much of your plan is left.");
      expect(await text(page, `usage-note-${paired}`)).toBe("No limit is applied to models on this computer.");
      // Tokens and replies only: no bar, percentage, price or Upgrade anywhere.
      expect(await page.locator('[role="progressbar"], meter, progress').count()).toBe(0);
      expect(await page.getByTestId("settings-body").innerText()).not.toMatch(/%|\$|upgrade|credit|budget/i);
      expect(await unnamed(page, '[data-testid="settings"]')).toEqual([]);
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, "usage-all-en-1280");

      // Back returns to Models, from where it was opened.
      await page.getByTestId("settings-back").click();
      await page.getByTestId("usage-row").waitFor();
      expect(await page.locator("#settings-title").innerText()).toBe("Models");
      await page.context().close();

      // General has the same row; Back from there returns to General.
      const general = await f.open(f.mac, 1280, { hash: "#/settings/general" });
      await general.getByTestId("muse-advanced-usage").waitFor();
      await general.getByTestId("muse-advanced-usage").click();
      await general.getByTestId("usage-intro").waitFor();
      expect(await general.locator("#settings-title").innerText()).toBe("Usage");
      await general.getByTestId("settings-back").click();
      await general.getByTestId("muse-advanced-usage").waitFor();
      await general.context().close();

      // The same page on a paired phone, in Chinese, dark.
      const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
      await open(phone, true);
      await pick(phone, true, "all");
      expect(await phone.locator('[data-testid^="usage-period-"]').allInnerTexts()).toEqual(["今天", "近 7 天", "本月", "全部"]);
      expect(await text(phone, "usage-intro")).toMatch(/^由这台电脑统计，从 .+ 起，只统计服务商或服务端报告的数量。$/);
      expect(await text(phone, "usage-total-anthropic")).toBe("560 tokens · 4 条回复");
      expect(await text(phone, "usage-unreported-gone-provider")).toBe("有 1 条回复没有报告 token 数，未计入。");
      expect(await text(phone, "usage-note-github-copilot")).toBe("GitHub Copilot 不会告诉我们你的额度还剩多少。");
      expect(await text(phone, "usage-note-openai")).toBe("ChatGPT 不会告诉我们你的订阅还剩多少。");
      expect(await text(phone, `usage-note-${paired}`)).toBe("这台电脑上的模型没有任何限额。");
      expect(await unnamed(phone, '[data-testid="settings"]')).toEqual([]);
      expect(await noSideScroll(phone)).toBe(true);
      await shot(phone, "usage-all-zh-390");
      await phone.context().close();

      // Clear usage asks first, says chats and files are untouched, and leaves the page empty and the Host's counts gone.
      const clearing = await f.open(f.mac, 1280, { hash: "#/settings/models" });
      await open(clearing, false);
      await pick(clearing, false, "all");
      await clearing.getByTestId("usage-clear").click();
      const confirm = clearing.getByTestId("usage-clear-confirm");
      await confirm.waitFor();
      expect(await confirm.innerText()).toContain("Clear the counts? Chats and files aren't touched.");
      await clearing.keyboard.press("Escape");
      await confirm.waitFor({ state: "detached" });
      expect((await f.json<any>("/api/settings/usage")).connections.length).toBeGreaterThan(0);
      await clearing.getByTestId("usage-clear").click();
      await confirm.waitFor();
      await clearing.getByTestId("dialog-confirm").click();
      await toast(clearing, "Usage cleared");
      await clearing.getByTestId("usage-empty").waitFor();
      expect(await text(clearing, "usage-empty")).toBe("Nothing counted yet. Counting starts with the next reply.");
      expect(await clearing.getByTestId("usage-clear").count()).toBe(0);
      expect((await f.json<any>("/api/settings/usage")).connections).toEqual([]);
      await shot(clearing, "usage-empty-en-1280");
      await clearing.context().close();
    }, on);
  } finally { server.stop(true); }
}, 180_000);

test("MC-24b with the gate off Models and General have no Usage row", async () => {
  await fixture(async f => {
    const models = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await models.getByTestId("default-model-row").waitFor();
    expect(await models.getByTestId("usage-row").count()).toBe(0);
    await models.context().close();
    const general = await f.open(f.mac, 1280, { hash: "#/settings/general" });
    await general.getByTestId("muse-advanced-models").waitFor();
    expect(await general.getByTestId("muse-advanced-usage").count()).toBe(0);
    await general.context().close();
  }, { OPENOX_MODEL_USAGE: "0" });
}, 90_000);

test("MC-24c a period with nothing in it says so, and is not the empty page; All time still shows what was counted, and Clear stays", async () => {
  await fixture(async f => {
    seed(f, [{ provider: "gone-provider", model: "mystery-1", at: Date.now() - 45 * dayMs, input: 7, output: 3 }]);
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await open(page, false);
    expect(await text(page, "usage-empty")).toBe("Nothing counted in this period.");
    expect(await cards(page)).toEqual([]);
    expect(await page.getByTestId("usage-clear").count()).toBe(1);
    await pick(page, false, "all");
    expect(await cards(page)).toEqual(["gone-provider"]);
    expect(await page.getByTestId("usage-empty").count()).toBe(0);
    await page.context().close();
  }, on);
}, 90_000);

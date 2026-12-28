import { expect, test } from "bun:test";
import { join } from "node:path";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { newChat, view } from "./fixtures/held-model";
import { ask, script, useTeller, type Teller } from "./fixtures/telling";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0302: a reply shows what it answers (QR-01–QR-08).
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1" };
const withModel = (work: (f: Fixture, teller: Teller) => Promise<void>, extra: Record<string, string> = on) => fixture(async f => work(f, await useTeller(f)), extra, { name: "reply-quote" });
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const messages = (page: Page) => page.getByTestId("agent-message");
const opened = async (f: Fixture, id: number, width = 1280, options: OpenOptions = {}) => { const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash: `#/c/${id}` }); await page.getByTestId("user-message").first().waitFor(); return page; };
/** Reply to a message of the agent's, as with the mouse; on a phone the message is pressed. */
const replyTo = async (page: Page, words: string, touch = false) => {
  const part = page.locator(".message-part").filter({ hasText: words }).last();
  await part.scrollIntoViewIfNeeded();
  if (touch) { await part.locator(".message-text").tap(); await part.getByTestId("message-reply").tap(); } else { await part.hover(); await part.getByTestId("message-reply").click(); }
  await page.getByTestId("reply-source").waitFor();
};
const send = async (page: Page, text: string) => { await page.getByTestId("composer-input").fill(text); await page.getByTestId("send").click(); await page.getByTestId("user-message").filter({ hasText: text }).waitFor(); };
const answerWith = "**测试**都过了：\n\n- 共 `81` 项，详见 [报告](https://example.com/report)。\n- 明天上线。";

test("QR-01 the message box shows one line of what is being answered, in plain words, with × to take it back", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (const [width, options] of [[1280, { language: "en" }], [390, { touch: true, language: "zh", dark: true }]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options);
      await replyTo(page, "都过了", !!options.touch);
      const bar = page.getByTestId("reply-draft"), line = page.getByTestId("reply-source");
      expect(await line.innerText()).toBe("测试都过了： 共 81 项，详见 报告。 明天上线。");
      const size = await line.evaluate(node => ({ height: node.getBoundingClientRect().height, line: parseFloat(getComputedStyle(node).lineHeight), bar: node.closest("[data-testid=reply-draft]")!.getBoundingClientRect().height }));
      expect(size.height).toBeLessThan(size.line * 1.6 + 26); expect(size.bar).toBeLessThanOrEqual(56);
      await shot(page, `quote-box-${width}`);
      await page.getByTestId("reply-cancel").click();
      await bar.waitFor({ state: "hidden" });
      await send(page, `没有引用 ${width}`);
      expect(await page.getByTestId("user-message").last().getByTestId("sent-quote").count()).toBe(0);
      await page.context().close();
    }
  });
}, 120_000);

test("QR-02 the sent message shows the same line above it, at once and after a reload; nobody sees fields or formatting signs", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    const page = await opened(f, id, 390, { touch: true, language: "en" });
    await replyTo(page, "都过了", true);
    teller.answers = [["好，明天早上发。"]];
    await send(page, "那就明天发");
    const mine = page.getByTestId("user-message").filter({ hasText: "那就明天发" }), quote = mine.getByTestId("sent-quote");
    await quote.waitFor();
    expect(await quote.innerText()).toBe("测试都过了： 共 81 项，详见 报告。 明天上线。");
    expect(await mine.locator(".bubble").innerText()).toBe("那就明天发");
    expect(await mine.innerText()).not.toMatch(/role|truncated|Quoted|\{|\}|\*\*|`|https/);
    // Above the bubble, on its side, no wider than a message may be.
    const [above, bubble] = [await quote.boundingBox(), await mine.locator(".bubble").boundingBox()];
    expect(above!.y + above!.height).toBeLessThanOrEqual(bubble!.y + 1);
    expect(Math.abs(above!.x + above!.width - bubble!.x - bubble!.width)).toBeLessThanOrEqual(2);
    expect(above!.height).toBeGreaterThanOrEqual(24);
    await shot(page, "quote-sent");
    await page.reload(); await quote.waitFor();
    expect(await quote.innerText()).toBe("测试都过了： 共 81 项，详见 报告。 明天上线。");
    // The agent was given it as before.
    expect(JSON.stringify(teller.requests.at(-1)!.messages)).toContain("Quoted message (user-selected data");
  });
}, 120_000);

test("QR-03 a tap on the line goes to the original and marks it for a moment; one far up is fetched, and the chat's end is one tap away again", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (let n = 0; n < 6; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(60)}`]], id);
    const page = await opened(f, id, 1280, { language: "en" });
    await replyTo(page, "都过了");
    await send(page, "那就明天发");
    const quote = page.getByTestId("user-message").filter({ hasText: "那就明天发" }).getByTestId("sent-quote"), original = page.locator(".message-part").filter({ hasText: "都过了" }).first();
    const inView = () => original.evaluate(node => { const box = node.getBoundingClientRect(), list = node.closest(".scroller")!.getBoundingClientRect(); return box.top >= list.top + 40 && box.bottom <= list.bottom; });
    expect(await inView()).toBe(false);
    await quote.click();
    const flashed = page.locator("[data-flash]");
    await flashed.waitFor();
    expect(await flashed.innerText()).toContain("都过了");
    expect(await f.until(inView, value => value)).toBe(true);
    await shot(page, "quote-original");
    await flashed.waitFor({ state: "detached", timeout: 4_000 });
    // It stays there, whatever the chat does.
    await page.waitForTimeout(600); expect(await inView()).toBe(true);
    // Reachable by the keyboard, too, and named for those who can't see it.
    await quote.focus();
    expect(await quote.evaluate(node => [node.tagName, node.getAttribute("aria-label")])).toEqual(["BUTTON", "Original message: 测试都过了： 共 81 项，详见 报告。 明天上线。"]);
  });
}, 120_000);

test("QR-08 an original further up than what is shown is fetched with what stands around it, marked, and the newest messages are one tap away again", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (let n = 0; n < 6; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(60)}`]], id);
    const page = await opened(f, id, 390, { touch: true, language: "en" });
    await replyTo(page, "都过了", true);
    await send(page, "那就明天发");
    await f.until(() => view(f, id), value => !value.busy);
    // The page holds only the chat's end, as with a long one.
    await page.route(url => url.pathname === `/api/conversations/${id}`, async route => { const response = await route.fetch(), shown = await response.json(); await route.fulfill({ response, json: { ...shown, blocks: shown.blocks.slice(-4) } }); });
    await page.reload(); const quote = page.getByTestId("sent-quote"); await quote.waitFor();
    expect(await messages(page).filter({ hasText: "都过了" }).count()).toBe(0);
    await quote.tap();
    const flashed = page.locator("[data-flash]"); await flashed.waitFor();
    expect(await flashed.innerText()).toContain("都过了");
    expect(await page.getByTestId("search-anchor-status").innerText()).toStartWith("Original message");
    await shot(page, "quote-far");
    await page.getByTestId("search-anchor-latest").tap();
    await quote.waitFor();
    expect(await messages(page).filter({ hasText: "都过了" }).count()).toBe(0);
  });
}, 120_000);

test("QR-04 a quoted remark that is folded away is opened and marked", async () => {
  // It was a message of its own when it was answered: before this decision.
  let id = 0;
  await fixture(async f => {
    const teller = await useTeller(f), look = (purpose: string) => script(purpose, `return await ox.fs.list({ purpose: "看", path: "/" });`);
    ({ id } = await ask(f, teller, "看看进度", [[look("看进度")], ["Couldn't see it; retrying.", look("再看一次")], ["还在跑。"]]));
    const shown = await view(f, id), said = shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).find((entry: any) => entry.said).said;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "这句是什么？", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[said.source].ref });
    await f.until(() => view(f, id), value => !value.busy && value.blocks.filter((block: any) => block.kind.type === "userText").length === 2);
    const page = await opened(f, id), quote = page.getByTestId("sent-quote");
    expect(await quote.innerText()).toBe("Couldn't see it; retrying.");
    expect(await page.locator(".activity-steps").count()).toBe(0);
    await quote.click();
    const flashed = page.locator("[data-flash]"); await flashed.waitFor();
    expect(await flashed.innerText()).toContain("Couldn't see it; retrying.");
    expect(await page.locator(".activity-steps").innerText()).toContain("Couldn't see it; retrying.");
  }, on, { name: "reply-quote" });
}, 120_000);

test("QR-05 if the original was changed or deleted, the line stays and a tap says so; nothing else happens", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    const page = await opened(f, id);
    await replyTo(page, "都过了");
    await send(page, "那就明天发");
    const quote = page.getByTestId("sent-quote"); await quote.waitFor();
    await page.route(url => url.pathname.endsWith("/message-source"), route => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "This message or its owner changed." }) }));
    await page.evaluate(() => { for (const node of document.querySelectorAll("[data-search-source]")) if (node.textContent?.includes("都过了") && node.closest("[data-testid=agent-message]")) node.removeAttribute("data-search-source"); });
    const at = page.url();
    await quote.click();
    await page.getByText("The original message was changed or deleted.").waitFor();
    expect([page.url(), await quote.innerText()]).toEqual([at, "测试都过了： 共 81 项，详见 报告。 明天上线。"]);
  });
}, 120_000);

test("QR-06 a long original is shortened to two lines, and a person's own message can be quoted as well", async () => {
  await withModel(async (f, teller) => {
    const long = "这是一段很长的话，".repeat(60), { id } = await ask(f, teller, long, [["收到。"]]);
    const shown = await view(f, id), mine = shown.blocks[0].kind.source as string;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "补充一点", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[mine].ref });
    const after = await f.until(() => view(f, id), value => !value.busy && value.blocks.filter((block: any) => block.kind.type === "userText").length === 2);
    const quote = after.blocks.findLast((block: any) => block.kind.type === "userText").kind.quote;
    expect(quote).toEqual({ role: "user", text: `${long.slice(0, 280).trimEnd()}…` });
    const page = await opened(f, id, 390, { touch: true }), line = page.getByTestId("sent-quote");
    expect(await line.locator("span").last().evaluate(node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)))).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await shot(page, "quote-long");
  });
}, 120_000);

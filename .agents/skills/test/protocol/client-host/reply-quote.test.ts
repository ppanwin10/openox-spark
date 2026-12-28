import { expect, test } from "bun:test";
import { join } from "node:path";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { newChat, view } from "./fixtures/held-model";
import { ask, script, useTeller, type Teller } from "./fixtures/telling";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0302: a reply shows what it answers (QR-01–QR-17).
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
/** Once the chat has come to rest: whether the original's first line is clear of everything that covers or fades the top, and near it or in view as a whole. */
const rests = async (page: Page, words: string, how: string) => {
  await page.waitForTimeout(300);
  const { below, whole } = await page.evaluate(async words => {
    const list = document.querySelector('[data-testid="transcript"]')!.parentElement!; let last = -1;
    for (let still = 0; still < 6;) { await new Promise(done => setTimeout(done, 50)); still = list.scrollTop === last ? still + 1 : 0; last = list.scrollTop; }
    const box = [...document.querySelectorAll('[data-testid="agent-message"]')].find(node => node.textContent!.includes(words))!.querySelector(".bubble, .message-text")!.getBoundingClientRect(), { top } = box;
    const covers = [...document.querySelectorAll(".app-presence, .agent-presence, .connection-pill, .run-card:not([hidden]), [data-testid=search-anchor-status]")].map(node => node.getBoundingClientRect().bottom), style = getComputedStyle(list);
    const fade = parseFloat(/rgb\(0, 0, 0\) ([\d.]+)px/.exec(style.maskImage || style.webkitMaskImage)?.[1] ?? "0");
    return { below: Math.round(top - Math.max(...covers, list.getBoundingClientRect().top + fade)), whole: box.bottom <= document.querySelector(".composer")!.getBoundingClientRect().top + 2 };
  }, words);
  await shot(page, `quote-rest-${how.replaceAll(" ", "-")}`);
  expect({ how, below: below >= 0 && (below < 120 || whole) ? "can be read" : below }).toEqual({ how, below: "can be read" });
};
const answerWith = "**测试**都过了：\n\n- 共 `81` 项，详见 [报告](https://example.com/report)。\n- 明天上线。";

test("QR-01 the message box shows one line of what is being answered, in plain words, with × to take it back", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (const [width, options] of [[1280, { language: "en" }], [390, { touch: true, language: "zh", dark: true }]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options);
      await replyTo(page, "都过了", !!options.touch);
      const bar = page.getByTestId("reply-draft"), line = page.getByTestId("reply-source");
      expect(await line.innerText()).toBe("测试都过了： 共 81 项，详见 报告。 明天上线。");
      const size = await page.evaluate(() => { const [bar, node] = ["reply-draft", "reply-source"].map(id => document.querySelector(`[data-testid=${id}]`)!) as [Element, Element];
        return { height: node.getBoundingClientRect().height, line: parseFloat(getComputedStyle(node).lineHeight), bar: bar.getBoundingClientRect().height }; });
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

test("QR-09 on a phone a tap on the line works with the cursor in the message box, right after sending too, and leaves it there: the box doesn't take the tap for itself", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    await replyTo(page, "都过了", true);
    teller.answers = [["好，明天早上发。"]];
    await send(page, "那就明天发");
    await page.getByText("好，明天早上发。").waitFor();
    const quote = page.getByTestId("sent-quote"), box = page.getByTestId("composer-input"), typing = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.testid);
    await box.tap();
    expect(await typing()).toBe("composer-input");
    await quote.tap();
    await page.locator("[data-flash]").waitFor({ timeout: 5_000 });
    expect(await page.locator("[data-flash]").innerText()).toContain("都过了");
    expect(await typing()).toBe("composer-input");
    // The line and × in the box, where the cursor always is by then.
    await replyTo(page, "明天早上发", true);
    await box.tap();
    const pressed = (id: string) => page.getByTestId(id).evaluate(button => { const event = new PointerEvent("pointerdown", { bubbles: true, cancelable: true }); button.dispatchEvent(event); return event.defaultPrevented; });
    expect([await pressed("reply-source"), await pressed("reply-cancel")]).toEqual([true, true]);
    await page.getByTestId("reply-cancel").tap();
    await page.getByTestId("reply-draft").waitFor({ state: "hidden" });
    expect(await typing()).toBe("composer-input");
    await page.context().close();
  });
}, 60_000);

test("QR-10 under an iPhone's status bar the original comes to rest where it can be read, not behind the name or in the fade below it: from the sent line, from the line in the message box, and fetched from further up", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (let n = 0; n < 6; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(60)}`]], id);
    const shown = await view(f, id), words = "第 3 个回答", original = shown.blocks.find((block: any) => block.kind.items?.[0]?.text?.startsWith(words)).kind.items[0].source as string;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[original].ref });
    await f.until(() => view(f, id), value => !value.busy);
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    const statusBar = async () => { await page.addStyleTag({ content: ":root { --app-safe-top: 59px !important }" }); await page.waitForTimeout(300); };
    await statusBar();
    await page.getByTestId("sent-quote").tap();
    await rests(page, words, "sent");
    await page.getByTestId("scroll-bottom").tap(); await page.waitForTimeout(700);
    await replyTo(page, words, true);
    await page.getByTestId("reply-source").tap();
    await rests(page, words, "box");
    await page.getByTestId("reply-cancel").tap();
    // The page holds only the chat's end, as with a long one.
    await page.route(url => url.pathname === `/api/conversations/${id}`, async route => { const response = await route.fetch(), whole = await response.json(); await route.fulfill({ response, json: { ...whole, blocks: whole.blocks.slice(-4) } }); });
    await page.reload(); await page.getByTestId("sent-quote").waitFor(); await statusBar();
    await page.getByTestId("sent-quote").tap();
    await rests(page, words, "fetched");
    await page.context().close();
  });
}, 120_000);

test("QR-11 a tap while a reply is being written goes to the original and stays there, and the reply doesn't pull the chat back to its end", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (let n = 0; n < 4; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(60)}`]], id);
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    await replyTo(page, "都过了", true);
    let begin = () => {}, finish = () => {}; const begun = new Promise<void>(resolve => { begin = resolve; }), writing = new Promise<void>(resolve => { finish = resolve; });
    // Line after line for as long as the test looks.
    teller.answers = [[{ until: begun }, `好的，慢慢说：\n\n${Array.from({ length: 40 }, (_, line) => `${line + 1}. 这是第 ${line + 1} 点，说得详细一些。`).join("\n")}`, { until: writing }, `\n\n${"还有几句补充。".repeat(80)}`, "\n\n说完了。"]];
    // Sent from the page, which then follows the reply.
    await send(page, "那就明天发");
    // Tapped at once, while the page is still on its way to the newest message.
    const quote = page.getByTestId("sent-quote"); await quote.waitFor();
    await quote.evaluate(button => (button as HTMLElement).click());
    await page.locator("[data-flash]").waitFor();
    begin();
    await page.getByText("这是第 12 点", { exact: false }).first().waitFor({ state: "attached" });
    await page.waitForTimeout(900);
    const seen = () => page.evaluate(() => { const original = [...document.querySelectorAll('[data-testid="agent-message"]')].find(node => node.textContent!.includes("都过了"))!.getBoundingClientRect(); return original.top > 0 && original.bottom < innerHeight; });
    expect(await seen()).toBe(true);
    finish();
    await f.until(() => view(f, id), value => !value.busy);
    await page.waitForTimeout(600);
    expect(await seen()).toBe(true);
    await page.context().close();
  });
}, 120_000);

test("QR-13 a card that waits at the chat's end, or was just answered there, doesn't pull the chat back from the original", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]);
    for (let n = 0; n < 4; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(60)}`]], id);
    await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.todo.create", policy: "ask" });
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    await replyTo(page, "都过了", true);
    let finish = () => {}; const working = new Promise<void>(resolve => { finish = resolve; });
    teller.answers = [[script("记到待办", `return await ox.todo.create({ purpose: "记到待办", title: "明天发" });`)], ["记好了，再核对一遍：\n\n- 第一项。\n", { until: working }, "- 第二项。\n\n都对。"]];
    await send(page, "那就记下来");
    const quote = page.getByTestId("sent-quote"), seen = () => page.evaluate(() => { const original = [...document.querySelectorAll('[data-testid="agent-message"]')].find(node => node.textContent!.includes("都过了"))!.getBoundingClientRect(); return original.top > 0 && original.bottom < innerHeight; });
    const card = page.getByTestId("pending-approval"); await card.waitFor();
    await quote.evaluate(button => (button as HTMLElement).click());
    await page.locator("[data-flash]").waitFor();
    // The message box gets a second line, which gives the list another size.
    await page.getByTestId("composer-input").fill("第一行\n第二行\n第三行");
    await page.waitForTimeout(900);
    expect(await seen()).toBe(true);
    // Back at the card, answered there; the agent works on and writes.
    await page.getByTestId("scroll-bottom").tap();
    await page.waitForTimeout(600);
    await card.locator('[data-testid^="approval-approve"]').first().tap();
    await card.waitFor({ state: "detached" });
    await page.getByText("第一项").waitFor();
    await quote.evaluate(button => (button as HTMLElement).click());
    await page.waitForTimeout(200);
    finish();
    await f.until(() => view(f, id), value => !value.busy);
    await page.waitForTimeout(600);
    expect(await seen()).toBe(true);
    await page.context().close();
  }, { ...on, OPENOX_SAFE_SPACE: "1" });
}, 120_000);

test("QR-12 after an edit, Try again or a branch, which go on in a chat of their own, the line still leads to its original there", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]), shown = await view(f, id), first = shown.blocks.find((block: any) => block.kind.type === "agentContent").kind.items[0].source as string;
    teller.answers = [["好，明天早上发。"]];
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[first].ref });
    const after = await f.until(() => view(f, id), value => !value.busy && value.blocks.length > 2), mine = after.blocks.findLast((block: any) => block.kind.type === "userText").kind;
    teller.answers = [["好，后天早上发。"]];
    const rerun = await f.json<{ id: number }>(`/api/conversations/${id}/rerun`, "POST", { entry: mine.entry, text: "那就后天发" });
    expect(rerun.id).not.toBe(id);
    const edited = await f.until(() => view(f, rerun.id), value => !value.busy && value.blocks.some((block: any) => block.kind.text === "那就后天发"));
    const again = edited.blocks.findLast((block: any) => block.kind.type === "userText").kind;
    expect([again.quote?.text.slice(0, 7), again.reply.conversationId]).toEqual(["测试都过了：", rerun.id].map((value, index) => index ? value : "测试都过了： "));
    // Fetched with what stands around it, as for an original far up, it says the same.
    const own = Object.values<any>(edited.messageActions.targets).findLast(target => target.role === "user").ref;
    const around = await f.json<any>(`/api/conversations/${rerun.id}/message-source?${new URLSearchParams({ source: own.source, revision: own.revision, profileId: own.profileId, epoch: String(own.epoch), window: "1" })}`);
    expect(around.view.blocks.findLast((block: any) => block.kind.type === "userText").kind.reply?.conversationId).toBe(rerun.id);
    const page = await opened(f, rerun.id, 390, { touch: true, language: "zh" });
    await page.getByTestId("sent-quote").tap();
    await page.locator("[data-flash]").waitFor({ timeout: 5_000 });
    expect(await page.locator("[data-flash]").innerText()).toContain("都过了");
    expect(page.url()).toEndWith(`#/c/${rerun.id}`);
    await page.context().close();
  });
}, 60_000);

test("QR-14 a quote of a message in another chat leads to that chat, after an edit too", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [[answerWith]]), shown = await view(f, id), first = shown.blocks.find((block: any) => block.kind.type === "agentContent").kind.items[0].source as string;
    const { id: other } = await ask(f, teller, "今天做什么", [["先看测试。"]]);
    const mine = async (chat: number, text: string) => (await f.until(() => view(f, chat), value => !value.busy && value.blocks.some((block: any) => block.kind.text === text))).blocks.findLast((block: any) => block.kind.type === "userText").kind;
    teller.answers = [["好，明天早上发。"]];
    await f.json(`/api/conversations/${other}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[first].ref });
    const sent = await mine(other, "那就明天发");
    teller.answers = [["好，后天早上发。"]];
    const rerun = await f.json<{ id: number }>(`/api/conversations/${other}/rerun`, "POST", { entry: sent.entry, text: "那就后天发" }), again = await mine(rerun.id, "那就后天发");
    expect([sent.reply.conversationId, again.reply.conversationId]).toEqual([id, id]);
    const page = await opened(f, rerun.id, 390, { touch: true, language: "zh" });
    await page.getByTestId("sent-quote").tap();
    await page.locator("[data-flash]").waitFor({ timeout: 5_000 });
    expect(await page.locator("[data-flash]").innerText()).toContain("都过了");
    expect(page.url()).toEndWith(`#/c/${id}`);
    await page.context().close();
  });
}, 60_000);

test("QR-15 on a wide window the original's first line can be read as well, with the agent's panel open, where the name isn't over the chat, and with it closed", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [["都过了。"]]);
    for (let n = 0; n < 6; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。`, `\n\n${"说明。".repeat(400)}`]], id);
    const short = await ask(f, teller, "还有吗", [["没有了，都在上面。"]], id), words = "没有了，都在上面";
    for (let n = 6; n < 9; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(400)}`]], id);
    const source = short.shown.blocks.findLast((block: any) => block.kind.type === "agentContent").kind.items[0].source as string;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: (await view(f, id)).messageActions.targets[source].ref });
    await f.until(() => view(f, id), value => !value.busy);
    const page = await opened(f, id, 1280, { language: "zh" });
    expect(await page.locator(".app-presence").isVisible()).toBe(true);
    await page.getByTestId("sent-quote").click();
    await rests(page, words, "wide");
    await page.getByTestId("scroll-bottom").click(); await page.waitForTimeout(700);
    await page.getByTestId("agent-presence-avatar").click();
    await page.locator(".app-presence").waitFor({ state: "hidden" });
    await page.getByTestId("sent-quote").click();
    await rests(page, words, "wide with the panel");
    await page.context().close();
  });
}, 120_000);

test("QR-16 the original comes to rest below what lies over the top of the chat: the card of a running command, and the notice that the computer is away", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [["都过了。"]]);
    for (let n = 0; n < 5; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(120)}`]], id);
    const shown = await view(f, id), words = "第 2 个回答", source = shown.blocks.find((block: any) => block.kind.items?.[0]?.text?.startsWith(words)).kind.items[0].source as string;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[source].ref });
    await f.until(() => view(f, id), value => !value.busy);
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    // The page's own card, as it is while a command runs.
    const card = (shown: boolean) => page.locator(".run-card").evaluate((node, shown) => { (node as HTMLElement).hidden = !shown; }, shown);
    await card(true);
    await page.getByTestId("sent-quote").tap();
    await rests(page, words, "with a card");
    await card(false);
    await page.getByTestId("scroll-bottom").tap(); await page.waitForTimeout(700);
    await page.context().setOffline(true);
    await page.locator(".connection-pill").waitFor({ timeout: 25_000 });
    await page.getByTestId("sent-quote").tap();
    await rests(page, words, "away");
    await page.context().close();
  }, { ...on, OPENOX_SAFE_SPACE: "1", OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1" });
}, 90_000);

test("QR-17 without the app's layout the original comes to rest below the agent's picture and the fade as well", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "测试怎么样", [["都过了。"]]);
    for (let n = 0; n < 5; n++) await ask(f, teller, `第 ${n} 个问题`, [[`第 ${n} 个回答。\n\n${"说明。".repeat(120)}`]], id);
    const shown = await view(f, id), words = "第 2 个回答", source = shown.blocks.find((block: any) => block.kind.items?.[0]?.text?.startsWith(words)).kind.items[0].source as string;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "那就明天发", requestId: crypto.randomUUID(), reply: shown.messageActions.targets[source].ref });
    await f.until(() => view(f, id), value => !value.busy);
    const page = await opened(f, id, 390, { touch: true, language: "zh" });
    expect(await page.evaluate(() => [!!document.querySelector(".app-presence"), !!document.querySelector(".chat-stage > .agent-presence")])).toEqual([false, true]);
    await page.getByTestId("sent-quote").tap();
    await rests(page, words, "old layout");
    await page.context().close();
  }, { ...on, OPENOX_MUSE_APP_SHELL: "0", OPENOX_AGENT_PRESENCE: "1" });
}, 90_000);

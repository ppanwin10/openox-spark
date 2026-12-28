import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, lastUser, newChat, useModel, view, working, type Model } from "./fixtures/held-model";
import { completions } from "./fixtures/provider-fakes";
import { conversationUUID } from "../../../../../apps/linux/src/vm/conversations";

// Decision 0099 (RS-P1–RS-P3): the line under the agent's name on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark, with a fake provider as
// the scripted model. What the line says while a command runs and for how long the request has worked.
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1" };
const off = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "0" };
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const status = (page: Page) => page.getByTestId("agent-presence-status");
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
/** A step that runs for a while (the code has no timers, so it spins) and names a command, as the agent's code does. */
const spin = (seconds: number) => callTool("execute", { purpose: "Run the tests", source: `/* ox.code.run( */ const end = Date.now() + ${seconds * 1000}; while (Date.now() < end) {} return "ok";` });
/** The Host reports that the request began this long ago (the line reads it, so a test need not wait minutes). */
const began = (f: Fixture, ago: number) => { const start = Date.now() - ago; f.host.profile.runStartedAt = (() => start) as typeof f.host.profile.runStartedAt; };

test("RS-P1 a step that runs a command reads 'Running a command' (Mac 1280 English, phone 390 Chinese), and 'Thinking' without the gate", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = request => request.messages.some(message => message.role === "tool") ? completions("All done") : spin(6);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "Run the tests" });
    const page = await open(f, f.mac, 1280, chat);
    await status(page).filter({ hasText: "Running a command" }).waitFor();
    expect((await status(page).innerText()).trim()).toBe("Running a command");
    await shot(page, "command-en-1280");
    await page.getByTestId("agent-message").filter({ hasText: "All done" }).waitFor({ timeout: 20_000 });
    await page.context().close();

    const second = await newChat(f);
    // The line speaks the language of the message (decision 0302).
    await f.json(messages(second), "POST", { text: "再跑一次测试" });
    const phone = await open(f, f.phone, 390, second, { language: "zh", dark: true, touch: true });
    await status(phone).filter({ hasText: "正在运行命令" }).waitFor();
    expect((await status(phone).innerText()).trim()).toBe("正在运行命令");
    await shot(phone, "command-zh-dark-390");
    await phone.getByTestId("agent-message").filter({ hasText: "All done" }).waitFor({ timeout: 20_000 });
    await phone.context().close();
  }, on);
  // Without the gate the same step keeps the line it had.
  await fixture(async f => {
    const model = await useModel(f);
    model.plan = request => request.messages.some(message => message.role === "tool") ? completions("All done") : spin(4);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "Run the tests" });
    const page = await open(f, f.mac, 1280, chat);
    await status(page).filter({ hasText: "Thinking" }).waitFor();
    await Bun.sleep(1_000);
    expect((await status(page).innerText()).trim()).toBe("Thinking");
    await page.getByTestId("agent-message").filter({ hasText: "All done" }).waitFor({ timeout: 20_000 });
  }, off);
}, 180_000);

test("RS-P2 the line adds how long the request has worked from the first minute, updates itself at the minute without a new read, shows hours, and says nothing while a card waits", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    // Not yet a minute: the line is as it was. The minute comes, and the line changes by itself.
    began(f, 59_300);
    const page = await open(f, f.mac, 1280, chat);
    await status(page).filter({ hasText: "Thinking" }).waitFor();
    expect((await status(page).innerText()).trim()).toBe("Thinking");
    await status(page).filter({ hasText: "Thinking · 1 min" }).waitFor({ timeout: 5_000 });
    await shot(page, "elapsed-en-1280");
    // Later in the same run, and over an hour.
    began(f, 125_000);
    await page.reload();
    await status(page).filter({ hasText: "Thinking · 2 min" }).waitFor();
    began(f, (60 + 5) * 60_000);
    await page.reload();
    await status(page).filter({ hasText: "Thinking · 1 h 5 min" }).waitFor();
    began(f, 2 * 3_600_000 + 30_000);
    await page.reload();
    await status(page).filter({ hasText: "Thinking · 2 h" }).waitFor();
    await page.context().close();
    // The same on a phone, in Chinese.
    began(f, 3 * 60_000 + 10_000);
    const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    await status(phone).filter({ hasText: "正在想 · 3 分钟" }).waitFor();
    await shot(phone, "elapsed-zh-dark-390");
    began(f, 75 * 60_000);
    await phone.reload();
    await status(phone).filter({ hasText: "正在想 · 1 小时 15 分钟" }).waitFor();
    // A card that waits for the person has no time on it.
    const other = await newChat(f);
    const target = conversationUUID(f.host.settings.profile.id, other);
    await f.json(messages(other), "POST", { text: "An old chat" });
    await f.until(() => view(f, other), value => !value.busy);
    model.release();
    await f.until(() => view(f, chat), value => !value.busy);
    model.plan = request => lastUser(request) === "把那个旧聊天删掉" && !request.messages.some(message => message.role === "tool")
      ? callTool("execute", { purpose: "Delete the old chat", source: `return await ox.conversation.delete({ purpose: "Delete the old chat", id: ${JSON.stringify(target)} });` }) : undefined;
    await f.json(messages(chat), "POST", { text: "把那个旧聊天删掉" });
    await f.until(() => view(f, chat), value => !!value.pendingPrompt);
    began(f, 10 * 60_000);
    await phone.reload();
    await status(phone).filter({ hasText: "等你操作" }).waitFor();
    expect((await status(phone).innerText()).trim()).toBe("等你操作");
  }, on);
  // Without the gate the line has no time, even where the Host could tell it.
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    began(f, 125_000);
    const page = await open(f, f.mac, 1280, chat);
    await status(page).filter({ hasText: "Thinking" }).waitFor();
    await Bun.sleep(800);
    expect((await status(page).innerText()).trim()).toBe("Thinking");
    model.release();
  }, off);
}, 240_000);

test("RS-P3 the line is one status element that a screen reader hears whole, and a long status with its time stays inside a 390-point header", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    began(f, (60 + 5) * 60_000);
    const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    await status(phone).filter({ hasText: "正在想 · 1 小时 5 分钟" }).waitFor();
    const pill = phone.locator(".app-name-pill");
    expect(await pill.getAttribute("role")).toBe("status");
    expect(await status(phone).evaluate(node => node.getClientRects().length > 0 && node.getBoundingClientRect().right <= innerWidth && node.getBoundingClientRect().left >= 0)).toBe(true);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // One element holds the whole line: the words and the time are not separate controls.
    expect(await status(phone).evaluate(node => node.querySelectorAll("button, a, input").length)).toBe(0);
    model.release();
  }, on);
}, 120_000);

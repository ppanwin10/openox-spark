import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, focused, shot, toast, unnamed, type Fixture } from "./fixtures/model-browser";
import { lastUser, newChat, useModel, view, working } from "./fixtures/held-model";

// Decision 0098 (SW-P1–SW-P6): the chat's composer and the bubble of a message that waits, on the Mac browser and a paired phone, at 1280 and 390, English light and
// Chinese dark, with a fake provider as the scripted model. A reply the test holds keeps the chat working.
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "0" };
const box = (page: Page) => page.getByTestId("composer-input");
const button = (page: Page, state: "send" | "stop") => page.locator(`[data-testid="send"][data-state="${state}"]`);
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
const said = async (page: Page) => (await page.getByTestId("user-message").allInnerTexts()).map(text => text.trim().split("\n")[0]);
const waiting = (f: Fixture, chat: number, text: string, more: object = {}) => f.api(messages(chat), "POST", { text, queue: crypto.randomUUID(), ...more });

test("SW-P1 while the chat works the box takes a message: Send replaces Stop once there are words, the message waits as a bubble with the offline queue's words and Cancel, and goes when the chat is free; Mac 1280 English, phone 390 Chinese", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    // An empty box while it works is Stop; words make it Send, named for what it does.
    await button(page, "stop").waitFor();
    expect(await page.getByTestId("send").getAttribute("aria-label")).toBe("Stop");
    await box(page).fill("second");
    await button(page, "send").waitFor();
    expect(await page.getByTestId("send").getAttribute("aria-label")).toBe("Send");
    await box(page).press("Enter");
    const bubble = page.getByTestId("queued-message");
    await bubble.waitFor();
    expect(await bubble.innerText()).toContain("second");
    expect(await page.getByTestId("queued-status").innerText()).toContain("Waiting for OpenOx to finish");
    expect(await page.getByTestId("queued-cancel").innerText()).toBe("Cancel");
    expect(await box(page).inputValue()).toBe("");
    // The Host has it and the model has not; the box is a Stop button again.
    expect((await view(f, chat)).queued.map((item: any) => item.text)).toEqual(["second"]);
    expect(model.requests).toHaveLength(1);
    await button(page, "stop").waitFor();
    await shot(page, "waiting-en-1280");
    // The chat is free: it goes as an ordinary message, in its place, and its answer comes.
    model.release();
    await page.getByTestId("agent-message").filter({ hasText: "Answer 2" }).waitFor();
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    expect(await said(page)).toEqual(["first", "second"]);
    expect(lastUser(model.requests[1]!)).toBe("second");
    expect((await view(f, chat)).queued).toEqual([]);
    await page.context().close();

    // A paired phone, in Chinese, dark: the return key is a new line, so Send is the button; native copy; the bubble fits the screen.
    const second = await working(f, model, "第一条");
    const phone = await open(f, f.phone, 390, second, { language: "zh", dark: true, touch: true });
    await button(phone, "stop").waitFor();
    await box(phone).fill("第二条");
    await button(phone, "send").waitFor();
    expect(await phone.getByTestId("send").getAttribute("aria-label")).toBe("发送");
    await phone.getByTestId("send").tap();
    await phone.getByTestId("queued-message").waitFor();
    expect(await phone.getByTestId("queued-status").innerText()).toContain("等 OpenOx 忙完再发");
    expect(await phone.getByTestId("queued-cancel").innerText()).toBe("取消");
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(phone, "waiting-zh-dark-390");
    model.release();
    await phone.getByTestId("agent-message").filter({ hasText: "Answer 4" }).waitFor();
    expect(await phone.getByTestId("queued-message").count()).toBe(0);
    expect(await said(phone)).toEqual(["第一条", "第二条"]);
    await phone.context().close();
  }, on);
}, 180_000);

test("SW-P2 an empty box is Stop: after a stop what was waiting is not sent, its words come back to the box with a line saying so, and the bubble goes", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await waiting(f, chat, "second")).status).toBe(202);
    expect((await waiting(f, chat, "third")).status).toBe(202);
    const page = await open(f, f.mac, 1280, chat);
    await page.getByTestId("queued-message").first().waitFor();
    expect(await page.getByTestId("queued-message").count()).toBe(2);
    await button(page, "stop").click();
    await toast(page, "What was waiting to send is back in the box.");
    expect(await box(page).inputValue()).toBe("second\n\nthird");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await button(page, "send").waitFor();
    expect((await view(f, chat)).queued).toEqual([]);
    // Nothing started by itself after the stop.
    await Bun.sleep(500);
    expect(model.requests).toHaveLength(1);
    // The words are the person's again: Send sends them as one message (the model answers now).
    model.release();
    await box(page).press("Enter");
    await page.getByTestId("agent-message").filter({ hasText: "Answer 2" }).waitFor();
    expect(lastUser(model.requests[1]!)).toBe("second\n\nthird");
    await shot(page, "after-stop-en-1280");
  }, on);
}, 120_000);

test("SW-P3 Cancel puts the words and the files back in the box and the message is never sent; it works from the keyboard and every control has a name", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    await page.getByTestId("attach-input").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("some notes") });
    await page.getByTestId("attachment-chip").waitFor();
    await box(page).fill("with a file");
    await button(page, "send").waitFor();
    await box(page).press("Enter");
    const bubble = page.getByTestId("queued-message");
    await bubble.waitFor();
    expect(await bubble.innerText()).toContain("with a file");
    expect(await bubble.innerText()).toContain("notes.txt");
    expect(await page.getByTestId("attachment-chip").count()).toBe(0);
    expect(await unnamed(page, '[data-testid="queued-message"]')).toEqual([]);
    expect(await page.getByTestId("queued-status").getAttribute("role")).toBe("status");
    // From the keyboard.
    await page.getByTestId("queued-cancel").focus();
    expect(await focused(page)).toBe("queued-cancel");
    await page.keyboard.press("Enter");
    await page.getByTestId("attachment-chip").waitFor();
    expect(await box(page).inputValue()).toBe("with a file");
    expect(await page.getByTestId("attachment-chip").innerText()).toContain("notes.txt");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    expect((await view(f, chat)).queued).toEqual([]);
    model.release();
    await Bun.sleep(500);
    expect(model.requests).toHaveLength(1);
  }, on);
}, 120_000);

test("SW-P4 with the gate off the composer is as it was: words in the box while it works leave Stop, and Enter does nothing", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    await box(page).fill("second");
    await button(page, "stop").waitFor();
    await box(page).press("Enter");
    await Bun.sleep(400);
    expect(model.requests).toHaveLength(1);
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    expect(await box(page).inputValue()).toBe("second");
    expect(await page.getByTestId("send").getAttribute("data-state")).toBe("stop");
    model.release();
  }, { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "0" });
}, 120_000);

test("SW-P5 a draft that needs a free chat keeps Stop: an edit of an earlier message, while another device makes the chat work", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "hello" });
    await f.until(() => view(f, chat), value => !value.busy && value.blocks.some((block: any) => block.kind.type === "agentContent"));
    const page = await open(f, f.mac, 1280, chat);
    await page.getByTestId("user-message").first().waitFor();
    const mine = page.locator(".turn.user").last();
    await mine.hover();
    await mine.getByTestId("message-more").click();
    await page.getByTestId("edit-message").click();
    expect(await box(page).inputValue()).toBe("hello");
    // Another device sends a message and the chat works.
    model.hold();
    await f.json(messages(chat), "POST", { text: "from the phone" });
    await button(page, "stop").waitFor();
    await box(page).fill("hello again");
    await Bun.sleep(300);
    expect(await page.getByTestId("send").getAttribute("data-state")).toBe("stop");
    await box(page).press("Enter");
    await Bun.sleep(400);
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    expect((await view(f, chat)).queued).toEqual([]);
    model.release();
  }, on);
}, 120_000);

test("SW-P6 the waiting message and its line fit a 390-point phone in both languages and themes, with the bubble, the line and Cancel readable", async () => {
  for (const [language, dark, wait, cancel] of [["en", false, "Waiting for OpenOx to finish", "Cancel"], ["zh", true, "等 OpenOx 忙完再发", "取消"]] as const) {
    await fixture(async f => {
      const model = await useModel(f);
      const chat = await working(f, model, "a request that takes a while");
      expect((await waiting(f, chat, "A longer message that waits: it has enough words to wrap onto a second line on a narrow screen, so the wrapping and the line below it can be seen")).status).toBe(202);
      const page = await open(f, f.phone, 390, chat, { language, dark, touch: true });
      await page.getByTestId("queued-message").waitFor();
      expect(await page.getByTestId("queued-status").innerText()).toContain(wait);
      expect(await page.getByTestId("queued-cancel").innerText()).toBe(cancel);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const box = await page.getByTestId("queued-message").boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390.5);
      // A finger's size on a phone, though the line looks as it did.
      expect((await page.getByTestId("queued-cancel").boundingBox())!.height).toBeGreaterThanOrEqual(30);
      await shot(page, `waiting-long-${language}-${dark ? "dark" : "light"}-390`);
      model.release();
    }, on);
  }
}, 180_000);

test("SW-P7 after a stop the held messages go to the box of a device that is being looked at, not to a background tab that happened to reload first", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    expect((await waiting(f, chat, "second")).status).toBe(202);
    const background = await open(f, f.mac, 1280, chat);
    const looked = await open(f, f.phone, 390, chat, { touch: true });
    await background.getByTestId("queued-message").waitFor();
    await looked.getByTestId("queued-message").waitFor();
    // The Mac's page is in a background tab; the phone's answers late, so the background tab would be first to read the held messages.
    await background.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
    await looked.route(new RegExp(`/api/conversations/${chat}$`), async route => { await Bun.sleep(900); await route.continue(); });
    await button(looked, "stop").tap();
    await toast(looked, "What was waiting to send is back in the box.");
    expect(await box(looked).inputValue()).toBe("second");
    await Bun.sleep(500);
    expect(await box(background).inputValue()).toBe("");
  }, on);
}, 120_000);

test("SW-P8 what is typed while a message is on its way to the Host is kept, and a message the Host does not take comes back to the box", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    // A slow link: the Host's answer comes late, and the person goes on typing.
    await page.route(new RegExp(`/api/conversations/${chat}/messages$`), async route => { await Bun.sleep(900); await route.continue(); });
    await box(page).fill("second");
    await box(page).press("Enter");
    await box(page).fill("and then this");
    await page.getByTestId("queued-message").waitFor();
    expect(await box(page).inputValue()).toBe("and then this");
    expect((await view(f, chat)).queued.map((item: any) => item.text)).toEqual(["second"]);
    await page.unroute(new RegExp(`/api/conversations/${chat}/messages$`));
    // The Host does not take the next one: its words come back after what is in the box, with the Host's reason.
    await page.route(new RegExp(`/api/conversations/${chat}/messages$`), route => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "Too many messages are waiting for this chat." }) }));
    await box(page).press("Enter");
    await page.getByTestId("toast-error").filter({ hasText: "Too many messages are waiting" }).waitFor();
    expect(await box(page).inputValue()).toBe("and then this");
    expect(await page.getByTestId("queued-message").count()).toBe(1);
    model.release();
  }, on);
}, 120_000);

test("SW-P9 a message written while the Host was away and still waiting on the device keeps its place: a new one does not jump ahead of it into the Host's line", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    const key = `ox.queue.${f.host.hostID}.${f.host.settings.profile.id}`;
    await page.evaluate(([name, id, epoch]) => {
      localStorage.setItem(name as string, JSON.stringify([{ id: crypto.randomUUID(), chat: id, text: "written while away", files: [], at: Date.now(), state: "busy", epoch }]));
    }, [key, chat, f.host.contentEpoch] as const);
    await page.reload();
    await box(page).waitFor();
    await page.getByTestId("queued-message").waitFor();
    await box(page).fill("typed now");
    // The Host's line is not open to it: the device's own message, written earlier, goes first. The button is still Stop, and Enter sends nothing.
    await button(page, "stop").waitFor();
    await box(page).press("Enter");
    await Bun.sleep(500);
    expect((await view(f, chat)).queued).toEqual([]);
    expect(await box(page).inputValue()).toBe("typed now");
    expect(await page.getByTestId("queued-message").count()).toBe(1);
    model.release();
    // The device's message goes when the chat is free; then the new one can be sent, after it.
    const first = await f.until(() => view(f, chat), value => !value.busy && value.blocks.filter((block: any) => block.kind.type === "userText").length === 2 && model.requests.length === 2);
    expect(first.blocks.filter((block: any) => block.kind.type === "userText").map((block: any) => block.kind.text)).toEqual(["first", "written while away"]);
    await button(page, "send").waitFor();
    await box(page).press("Enter");
    const done = await f.until(() => view(f, chat), value => !value.busy && value.blocks.filter((block: any) => block.kind.type === "userText").length === 3 && model.requests.length === 3);
    expect(done.blocks.filter((block: any) => block.kind.type === "userText").map((block: any) => block.kind.text)).toEqual(["first", "written while away", "typed now"]);
  }, on);
}, 180_000);

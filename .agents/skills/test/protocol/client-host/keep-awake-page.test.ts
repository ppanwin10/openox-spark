import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { newChat, useModel } from "./fixtures/held-model";

// Decision 0101 (KA-P1): the quiet line a chat gets when its work holds the Mac awake, on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark.
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_KEEP_AWAKE_RUNS: "1" };
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
const note = (page: Page) => page.locator("[data-testid=follow-note][data-kind=awake]");

test("KA-P1 the line says the Mac is kept awake in one sentence, with no button, as a status element, in both languages", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    await f.host.profile.postNotice(chat, { kind: "awake", at: Date.now() });
    const page = await open(f, f.mac, 1280, chat);
    const line = note(page);
    await line.waitFor();
    expect(await line.getAttribute("role")).toBe("status");
    expect((await line.innerText()).trim()).toBe("Keeping your Mac awake while this runs.");
    expect(await line.locator(".follow-note-text").count()).toBe(0);
    expect(await line.locator("button").count()).toBe(0);
    await shot(page, "awake-en-1280");
    await page.context().close();
    const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    const zh = note(phone);
    await zh.waitFor();
    expect((await zh.innerText()).trim()).toBe("运行期间，Mac 不会休眠。");
    expect(await zh.locator("button").count()).toBe(0);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(phone, "awake-zh-dark-390");
  }, on);
}, 120_000);

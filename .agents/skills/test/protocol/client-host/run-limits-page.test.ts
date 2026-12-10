import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { newChat, useModel, view } from "./fixtures/held-model";
import { answers, lines, toolsThen } from "./fixtures/limits";

// Decision 0100 (RL-P1–RL-P6): the two lines a chat gets (a pause at the limit, a run the Host's end cut short) and the Long runs group in Settings, on the Mac browser and a paired
// phone, at 1280 and 390, English light and Chinese dark, with a fake provider as the scripted model.
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_LIMITS: "1", OPENOX_RUN_TICK_MS: "40", OPENOX_RUN_BEAT_MS: "150", OPENOX_RUN_LIMIT_STEPS: "2", OPENOX_RUN_LIMIT_MS: "600000" };
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
const idle = (f: Fixture, chat: number, done: (value: any) => boolean = () => true) => f.until(() => view(f, chat), value => !value.busy && done(value));
const note = (page: Page, kind: string) => page.locator(`[data-testid=follow-note][data-kind=${kind}]`);
const said = async (page: Page) => (await page.getByTestId("user-message").allInnerTexts()).map(text => text.trim().split("\n")[0]);
const goingOn = { en: "Keep going from where you stopped. Check what the last step did before you repeat it.", zh: "从刚才停下的地方继续，先确认上一步做完了没有，再往下做。" };
/** A chat whose request used its allowance (two steps) and paused. */
const paused = async (f: Fixture, model: Awaited<ReturnType<typeof useModel>>) => {
  toolsThen(model, 5);
  const chat = await newChat(f);
  await f.json(messages(chat), "POST", { text: "Do five things" });
  const done = await idle(f, chat, value => lines(value).length > 0);
  expect(lines(done)).toHaveLength(1);
  return chat;
};

test("RL-P1 a pause shows its line in the chat with Keep going; the button sends the person's own message, a new request starts, and the line stays without the button (Mac 1280, English)", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await paused(f, model);
    const page = await open(f, f.mac, 1280, chat);
    const line = note(page, "limit");
    await line.waitFor();
    expect(await line.getAttribute("role")).toBe("status");
    expect((await line.locator(".follow-note-name").innerText()).trim()).toBe("Paused");
    expect((await line.locator(".follow-note-text").innerText()).trim()).toBe("Reached the 2-step limit · under a minute of work so far.");
    const button = line.getByTestId("follow-keep-going");
    expect((await button.innerText()).trim()).toBe("Keep going");
    await shot(page, "pause-en-1280");
    toolsThen(model, 0);
    await button.click();
    await page.getByTestId("agent-message").filter({ hasText: /^Answer \d+/ }).waitFor();
    expect(await said(page)).toEqual(["Do five things", goingOn.en]);
    // The line is still there, as the record of what happened, but the button is not.
    await line.waitFor();
    expect(await line.getByTestId("follow-keep-going").count()).toBe(0);
    expect(answers(await idle(f, chat, value => answers(value).length === 1))).toHaveLength(1);
  }, on);
}, 120_000);

test("RL-P2 only the newest line offers the button: after anything follows it, and for the earlier of two pauses, it is not there, also after a reload", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 5);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "Do five things" });
    await idle(f, chat, value => lines(value).length === 1);
    await f.json(messages(chat), "POST", { text: "Keep going" });
    await idle(f, chat, value => lines(value).length === 2);
    const page = await open(f, f.mac, 1280, chat);
    await note(page, "limit").nth(1).waitFor();
    expect(await note(page, "limit").count()).toBe(2);
    // Two lines, one button: it belongs to the newest.
    expect(await page.getByTestId("follow-keep-going").count()).toBe(1);
    expect(await note(page, "limit").nth(1).getByTestId("follow-keep-going").count()).toBe(1);
    // Something the person writes after it takes the button away, and a reload does not bring it back.
    toolsThen(model, 0);
    await f.json(messages(chat), "POST", { text: "Never mind, just answer" });
    await idle(f, chat, value => answers(value).length === 1);
    await page.reload();
    await note(page, "limit").nth(1).waitFor();
    expect(await page.getByTestId("follow-keep-going").count()).toBe(0);
  }, on);
}, 120_000);

test("RL-P3 a run the Host's end cut short shows the Interrupted line with the clock time and Continue, which sends the same words (Mac 1280, English)", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    toolsThen(model, 0);
    const chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "Something I started" });
    await idle(f, chat, value => answers(value).length === 1);
    const seen = Date.now() - 5_000;
    await writeFile(join(f.host.paths.data, "active-runs.json"), JSON.stringify({ format: 1, profile: f.host.settings.profile.id, runs: [{ chat, request: crypto.randomUUID(), began: seen - 600_000, seen }] }));
    await f.restart();
    const page = await open(f, f.mac, 1280, chat);
    const line = note(page, "cutShort");
    await line.waitFor();
    expect((await line.locator(".follow-note-name").innerText()).trim()).toBe("Interrupted");
    // The time is the one the page's own clock and language make of the moment the run was last seen working.
    const clock = await page.evaluate(at => new Intl.DateTimeFormat(navigator.language, { hour: "numeric", minute: "2-digit" }).format(at), seen);
    expect((await line.locator(".follow-note-text").innerText()).trim()).toBe(`At ${clock} · OpenOx closed while this was working.`);
    expect((await line.getByTestId("follow-continue").innerText()).trim()).toBe("Continue");
    await shot(page, "interrupted-en-1280");
    await line.getByTestId("follow-continue").click();
    await page.getByTestId("agent-message").filter({ hasText: /^Answer 2/ }).waitFor();
    expect(await said(page)).toEqual(["Something I started", goingOn.en]);
    expect(await line.getByTestId("follow-continue").count()).toBe(0);
  }, on);
}, 120_000);

test("RL-P4 on a 390-point phone in Chinese and the dark theme both lines are in Chinese, nothing scrolls sideways and the button is a finger-size target", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await paused(f, model);
    const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    const line = note(phone, "limit");
    await line.waitFor();
    expect((await line.locator(".follow-note-name").innerText()).trim()).toBe("已暂停");
    expect((await line.locator(".follow-note-text").innerText()).trim()).toBe("已到 2 步上限，工作时长：不到 1 分钟。");
    const button = line.getByTestId("follow-keep-going");
    expect((await button.innerText()).trim()).toBe("继续");
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(36);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(phone, "pause-zh-dark-390");
    toolsThen(model, 0);
    await button.click();
    await phone.getByTestId("agent-message").filter({ hasText: /^Answer \d+/ }).waitFor();
    expect(await said(phone)).toEqual(["Do five things", goingOn.zh]);
    await phone.context().close();
    // The interrupted line, in the same language and theme.
    const other = await newChat(f);
    await f.json(messages(other), "POST", { text: "Something I started" });
    await idle(f, other, value => answers(value).length >= 1);
    const seen = Date.now() - 5_000;
    await writeFile(join(f.host.paths.data, "active-runs.json"), JSON.stringify({ format: 1, profile: f.host.settings.profile.id, runs: [{ chat: other, request: crypto.randomUUID(), began: seen - 600_000, seen }] }));
    await f.restart();
    const again = await open(f, f.phone, 390, other, { language: "zh", dark: true, touch: true });
    const cut = note(again, "cutShort");
    await cut.waitFor();
    expect((await cut.locator(".follow-note-name").innerText()).trim()).toBe("已中断");
    const clock = await again.evaluate(at => new Intl.DateTimeFormat(navigator.language, { hour: "numeric", minute: "2-digit" }).format(at), seen);
    expect((await cut.locator(".follow-note-text").innerText()).trim()).toBe(`${clock} · OpenOx 关闭时，这项任务还没做完。`);
    expect((await cut.getByTestId("follow-continue").innerText()).trim()).toBe("继续");
    expect(await again.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(again, "interrupted-zh-dark-390");
  }, on);
}, 180_000);

test("RL-P5 Settings › General › Long runs: shows the hour, saves a choice that survives a reload, and is not there without the gate", async () => {
  await fixture(async f => {
    await useModel(f);
    const page = await f.open(f.mac, 1280, { hash: "#/settings/general" });
    const group = page.getByTestId("long-runs");
    await group.waitFor();
    expect((await group.locator("h3").innerText()).trim()).toBe("Long runs");
    const select = page.getByTestId("long-runs-select");
    expect(await select.inputValue()).toBe("60");
    expect(await select.evaluate((element: HTMLSelectElement) => [...element.options].map(option => [option.value, option.text.trim()]))).toEqual([["30", "30 minutes"], ["60", "1 hour"], ["120", "2 hours"], ["240", "4 hours"], ["480", "8 hours"]]);
    expect((await group.getByTestId("long-runs-where").innerText()).trim()).toBe("A task you started pauses at its next step once it has worked this long, and asks whether to keep going. Time your computer slept, or waited for you, doesn't count.");
    await shot(page, "long-runs-en-1280");
    await select.selectOption("120");
    await f.until(() => f.json<any>("/api/run-limit"), value => value.minutes === 120);
    expect(await f.json<any>("/api/run-limit")).toEqual({ minutes: 120 });
    await page.reload();
    expect(await page.getByTestId("long-runs-select").inputValue()).toBe("120");
    await page.context().close();
    // On a phone in Chinese and the dark theme.
    const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/general" });
    const zh = phone.getByTestId("long-runs");
    await zh.waitFor();
    expect((await zh.locator("h3").innerText()).trim()).toBe("长时间任务");
    expect(await phone.getByTestId("long-runs-select").evaluate((element: HTMLSelectElement) => [...element.options].map(option => option.text.trim()))).toEqual(["30 分钟", "1 小时", "2 小时", "4 小时", "8 小时"]);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(phone, "long-runs-zh-dark-390");
  }, on);
  // Without the gate the group is not there.
  await fixture(async f => {
    await useModel(f);
    const page = await f.open(f.mac, 1280, { hash: "#/settings/general" });
    await page.getByTestId("setting-language").waitFor();
    expect(await page.getByTestId("long-runs").count()).toBe(0);
  }, { ...on, OPENOX_RUN_LIMITS: "0" });
}, 180_000);

test("RL-P6 Keep going is disabled while its message is on its way, and a message the Host does not take brings the button back with the reason", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await paused(f, model);
    const page = await open(f, f.mac, 1280, chat);
    const button = note(page, "limit").getByTestId("follow-keep-going");
    await button.waitFor();
    // The first try is refused; the answer is held back long enough to see the button disabled.
    let refused = true;
    await page.route(`**/api/conversations/${chat}/messages`, async route => {
      if (!refused) { await route.continue(); return; }
      await Bun.sleep(600);
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The Host could not take it just now." }) });
    });
    await button.click();
    expect(await button.isDisabled()).toBe(true);
    // The page says it did not go, and the Host's reason is in the details.
    const toast = page.getByTestId("toast-error").first();
    await toast.waitFor();
    expect(await toast.getByTestId("toast-technical-detail").textContent()).toContain("The Host could not take it just now.");
    await f.until(async () => button.isEnabled(), enabled => enabled);
    expect(await button.isEnabled()).toBe(true);
    expect(await said(page)).toEqual(["Do five things"]);
    // The second try goes through.
    refused = false;
    toolsThen(model, 0);
    // The error's toast may still be over the button, so the second try is the click itself, not a pointer's.
    await button.dispatchEvent("click");
    await page.getByTestId("agent-message").filter({ hasText: /^Answer \d+/ }).waitFor();
    expect(await said(page)).toEqual(["Do five things", goingOn.en]);
  }, on);
}, 120_000);

test("RL-P7 the lines read the limit that was reached and what was used, in whole minutes and hours, in both languages: a time limit with its steps, a step limit with its work", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    const line = (more: object) => f.host.profile.postNotice(chat, { kind: "limit", at: Date.now(), limitSteps: 300, ...more } as Record<string, string | number>);
    await line({ cause: "time", steps: 214, workedMs: 3_600_000, limitMs: 3_600_000 });
    await line({ cause: "time", steps: 1, workedMs: 1_800_000, limitMs: 1_800_000 });
    await line({ cause: "time", steps: 300, workedMs: 7_500_000, limitMs: 7_500_000 });
    await line({ cause: "steps", steps: 300, workedMs: 2_460_000, limitMs: 3_600_000 });
    const texts = async (page: Page) => (await note(page, "limit").locator(".follow-note-text").allInnerTexts()).map(text => text.trim());
    const page = await open(f, f.mac, 1280, chat);
    await note(page, "limit").nth(3).waitFor();
    expect(await texts(page)).toEqual(["Reached the 1 h limit · 214 steps so far.", "Reached the 30 min limit · 1 step so far.", "Reached the 2 h 5 min limit · 300 steps so far.",
      "Reached the 300-step limit · 41 min of work so far."]);
    await page.context().close();
    const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    await note(phone, "limit").nth(3).waitFor();
    expect(await texts(phone)).toEqual(["已到 1 小时上限，目前已执行 214 个步骤。", "已到 30 分钟上限，目前已执行 1 个步骤。", "已到 2 小时 5 分钟上限，目前已执行 300 个步骤。",
      "已到 300 步上限，工作时长：41 分钟。"]);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(phone, "limits-zh-dark-390");
  }, on);
}, 120_000);

test("RL-P8 the time an interrupted run was last seen carries its day when it was not today: the weekday within the last week, the date before that", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f);
    const day = 86_400_000, now = Date.now();
    const at = (ago: number) => now - ago * day;
    // Now, two days ago and twenty days ago, oldest first so that the newest line is the last.
    for (const ago of [20, 2, 0]) await f.host.profile.postNotice(chat, { kind: "cutShort", at: at(ago) });
    const page = await open(f, f.mac, 1280, chat);
    await note(page, "cutShort").nth(2).waitFor();
    const shown = (await note(page, "cutShort").locator(".follow-note-text").allInnerTexts()).map(text => text.trim());
    const expected = await page.evaluate(stamps => {
      const clock = { hour: "numeric", minute: "2-digit" } as const;
      return [new Intl.DateTimeFormat(navigator.language, { month: "short", day: "numeric", ...clock }).format(stamps[0]), new Intl.DateTimeFormat(navigator.language, { weekday: "short", ...clock }).format(stamps[1]),
        new Intl.DateTimeFormat(navigator.language, clock).format(stamps[2])];
    }, [at(20), at(2), at(0)]);
    expect(shown).toEqual(expected.map(when => `At ${when} · OpenOx closed while this was working.`));
    // Three different forms, so a day is never read as a time of today.
    expect(new Set(shown).size).toBe(3);
    expect(shown[1]).toMatch(/[A-Za-z]{3}/);
  }, on);
}, 120_000);

test("RL-P9 an hour the Host does not take is not left on the screen: the group is drawn again from what is saved, and the error is told", async () => {
  await fixture(async f => {
    await useModel(f);
    const page = await f.open(f.mac, 1280, { hash: "#/settings/general" });
    const select = page.getByTestId("long-runs-select");
    await select.waitFor();
    await page.route("**/api/run-limit", route => route.request().method() === "PUT"
      ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Nothing was saved." }) }) : route.continue());
    await select.selectOption("240");
    await page.getByTestId("toast-error").first().waitFor();
    // What the Host has is what the group shows again.
    await f.until(() => page.getByTestId("long-runs-select").inputValue(), value => value === "60");
    expect(await page.getByTestId("long-runs-select").inputValue()).toBe("60");
    expect(await f.json<any>("/api/run-limit")).toEqual({ minutes: 60 });
  }, on);
}, 120_000);

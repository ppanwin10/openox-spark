import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, focused, noSideScroll, shot, toast, unnamed, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

// Decision 0094 (PM-20–PM-22): Settings › General › Daily note on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark,
// with a fake provider as the scripted model. What is written, where it appears and what the person can see about it.
const on = { OPENOX_PROACTIVE_MESSAGES: "1" };
const deepseekChat = "https://api.deepseek.com/chat/completions";
const reply = "Good morning. Nothing needs you today.";

const useDeepSeek = async (f: Fixture) => {
  const requests: any[] = [];
  f.on(deepseekChat, hit => { requests.push(JSON.parse(hit.body)); return completions(reply); });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
  return requests;
};
const note = async (f: Fixture) => (await f.json<any>("/api/routines")).routines[0] as any;
const text = (page: Page, id: string) => page.getByTestId(id).innerText();
const general = (f: Fixture, cookie: string, width: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: "#/settings/general" });

test("PM-20 Settings › General has a Daily note: off until the person turns it on, then its time, its city, what it needs, when the next one comes and Send one now; in both languages", async () => {
  await fixture(async f => {
    const requests = await useDeepSeek(f);
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("daily-note").waitFor();
    // Off: one switch, what it is, and where it appears. No fields until it is on.
    expect(await text(page, "daily-note-title")).toBe("Morning note");
    expect(await page.getByTestId("daily-note-switch").isChecked()).toBe(false);
    expect(await text(page, "daily-note-status")).toBe("Off. Turn it on to get a note each morning.");
    for (const id of ["daily-note-time", "daily-note-city", "daily-note-send"]) expect(await page.getByTestId(id).count()).toBe(0);
    expect(await text(page, "daily-note-where")).toContain("your Main chat and in the Inbox");
    expect(await text(page, "daily-note-where")).toContain("reads your todos, goals, Feed and Ideas (read only); turning this on allows that");
    expect(await text(page, "daily-note-where")).toContain("has to be on and awake");
    await shot(page, "daily-note-off-en-1280");
    // On: the fields, the status and the button; the Host has the schedule.
    await page.getByTestId("daily-note-switch").click();
    await toast(page, "Morning note on");
    await page.getByTestId("daily-note-time").waitFor();
    expect(await page.getByTestId("daily-note-switch").isChecked()).toBe(true);
    expect(await page.getByTestId("daily-note-time").inputValue()).toBe("07:30");
    expect(await text(page, "daily-note-status")).toMatch(/^Next note: /);
    expect(await note(f)).toMatchObject({ enabled: true, time: "07:30", language: "en" });
    // A time and a city are saved as they are changed.
    await page.getByTestId("daily-note-time").fill("06:45");
    await page.getByTestId("daily-note-time").blur();
    await page.getByTestId("daily-note-city").fill("Portland");
    await page.getByTestId("daily-note-city").blur();
    expect(await f.until(() => note(f), value => value.time === "06:45" && value.city === "Portland")).toMatchObject({ time: "06:45", city: "Portland" });
    // A place that is not a place name is refused with what to do, and the field goes back to what was saved.
    await page.getByTestId("daily-note-city").fill("<b>Portland</b>");
    await page.getByTestId("daily-note-city").blur();
    await page.getByTestId("toast-error").filter({ hasText: "Enter a place name" }).waitFor();
    await page.waitForFunction(() => (document.querySelector('[data-testid="daily-note-city"]') as HTMLInputElement | null)?.value === "Portland");
    expect((await note(f)).city).toBe("Portland");
    await shot(page, "daily-note-on-en-1280");
    // Send one now: it is written in the Main chat, and what the agent was asked carries the city.
    await page.getByTestId("daily-note-send").click();
    await toast(page, "Your agent is writing a note");
    const written = await f.until(() => note(f), value => !!value.lastOutcome);
    expect(written.lastOutcome).toBe("succeeded");
    expect(JSON.stringify(requests.at(-1).messages.filter((message: any) => message.role === "user").at(-1))).toContain("Today's weather in Portland");
    await page.goto(`${f.origin}/#/c/${written.conversationId}`);
    await page.getByTestId("agent-message").filter({ hasText: reply }).waitFor();
    // Back in Settings: clearing the city leaves the weather out, and turning the note off says so.
    await page.goto(`${f.origin}/#/settings/general`);
    await page.getByTestId("daily-note-city").fill("");
    await page.getByTestId("daily-note-city").blur();
    expect((await f.until(() => note(f), value => value.city === null)).city).toBeNull();
    await page.getByTestId("daily-note-switch").click();
    await toast(page, "Morning note off");
    await page.getByTestId("daily-note-status").filter({ hasText: "Off." }).waitFor();
    expect(await page.getByTestId("daily-note-time").count()).toBe(0);
    expect((await note(f)).enabled).toBe(false);
    await page.context().close();

    // The same on a paired phone, in Chinese, dark: native copy, everything named, nothing wider than the screen.
    const phone = await general(f, f.phone, 390, { language: "zh", dark: true, touch: true });
    await phone.getByTestId("daily-note").waitFor();
    expect(await text(phone, "daily-note-title")).toBe("晨间简报");
    expect(await text(phone, "daily-note-status")).toBe("已关闭。打开后每天早上会收到一条简报。");
    await phone.getByTestId("daily-note-switch").tap();
    await toast(phone, "晨间简报已打开");
    await phone.getByTestId("daily-note-city").waitFor();
    expect(await text(phone, "daily-note-status")).toMatch(/^下一条：/);
    expect(await note(f)).toMatchObject({ enabled: true, language: "zh-Hans" });
    expect(await text(phone, "daily-note-where")).toContain("主聊天和收件箱");
    expect(await text(phone, "daily-note-where")).toContain("待办、目标、动态和灵感（只读）");
    await phone.getByTestId("daily-note-city").fill("杭州");
    await phone.getByTestId("daily-note-city").blur();
    expect((await f.until(() => note(f), value => value.city === "杭州")).city).toBe("杭州");
    expect(await unnamed(phone, '[data-testid="daily-note"]')).toEqual([]);
    expect(await noSideScroll(phone)).toBe(true);
    await shot(phone, "daily-note-on-zh-390");
    await phone.getByTestId("daily-note-send").tap();
    await toast(phone, "助手正在写简报");
    expect((await f.until(() => note(f), value => value.lastRunAt > written.lastRunAt)).lastRunAt).toBeGreaterThan(written.lastRunAt);
    expect(requests.length).toBe(2);
    await phone.context().close();
  }, on);
}, 240_000);

test("PM-20b a save redraws the page, and the text the person is typing in another field comes through it", async () => {
  await fixture(async f => {
    await useDeepSeek(f);
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("daily-note").waitFor();
    await page.getByTestId("daily-note-switch").click();
    await page.getByTestId("daily-note-time").waitFor();
    // Chromium reports a blur and a change when a redraw removes the field that has the focus, and WebKit does not; the page must not depend on it, so here the city does not report them.
    await page.evaluate(() => { (window as any).swallow = true; for (const type of ["blur", "change"]) document.addEventListener(type, event => {
      if ((window as any).swallow && (event.target as HTMLElement).dataset?.testid === "daily-note-city") event.stopImmediatePropagation();
    }, true); });
    // The time's save is held, so the person has already started on the city when it lands.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/routines/morning-note", async route => { if (route.request().method() === "PUT") await held; await route.continue(); });
    const refetched: string[] = [];
    page.on("request", request => { if (request.method() === "GET" && new URL(request.url()).pathname === "/api/routines") refetched.push(request.url()); });
    await page.getByTestId("daily-note-time").fill("08:15");
    await page.getByTestId("daily-note-city").focus();
    await page.getByTestId("daily-note-city").pressSequentially("Portland");
    const answered = page.waitForResponse(response => response.request().method() === "PUT" && response.url().endsWith("/api/routines/morning-note"));
    release();
    await answered;
    expect((await f.until(() => note(f), value => value.time === "08:15")).time).toBe("08:15");
    // The save makes the page draw again (it asks the Host for the note once more); the city being typed must come through it, still in the person's hands.
    expect(await f.until(async () => refetched.length, count => count > 0)).toBeGreaterThan(0);
    await Bun.sleep(300);
    expect(await page.getByTestId("daily-note-city").inputValue()).toBe("Portland");
    expect(await focused(page)).toBe("daily-note-city");
    // Leaving the field saves it: the field the page drew again had its text handed to it, so the browser has no change of its own to report.
    await page.evaluate(() => { (window as any).swallow = false; });
    await page.getByTestId("daily-note-city").blur();
    expect(await f.until(() => note(f), value => value.city === "Portland")).toMatchObject({ time: "08:15", city: "Portland" });
    await page.getByTestId("daily-note-status").filter({ hasText: "8:15" }).waitFor();
    await page.context().close();
  }, on);
}, 90_000);

test("PM-20c a refused save is still told when the page was drawn again while it was on its way", async () => {
  await fixture(async f => {
    await useDeepSeek(f);
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("daily-note").waitFor();
    await page.getByTestId("daily-note-switch").click();
    await page.getByTestId("daily-note-city").waitFor();
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/routines/morning-note", async route => { if (route.request().method() === "PUT") await held; await route.continue(); });
    await page.getByTestId("daily-note-city").fill("<b>Portland</b>");
    await page.getByTestId("daily-note-city").blur();
    // A change made elsewhere draws this page again while the refused save is still on its way.
    const refetched: string[] = [];
    page.on("request", request => { if (request.method() === "GET" && new URL(request.url()).pathname === "/api/routines") refetched.push(request.url()); });
    await f.json("/api/routines/morning-note", "PUT", { language: "en" });
    expect(await f.until(async () => refetched.length, count => count > 0)).toBeGreaterThan(0);
    await Bun.sleep(300);
    release();
    await page.getByTestId("toast-error").filter({ hasText: "Enter a place name" }).waitFor();
    expect(await page.getByTestId("daily-note-city").inputValue()).toBe("");
    expect((await note(f)).city).toBeNull();
    await page.context().close();
  }, on);
}, 90_000);

test("PM-21 turning the note on with no model chosen says what to do and changes nothing", async () => {
  await fixture(async f => {
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("daily-note").waitFor();
    await page.getByTestId("daily-note-switch").click();
    await page.getByTestId("toast-error").filter({ hasText: "Choose a default model in Settings" }).waitFor();
    await page.getByTestId("daily-note-status").filter({ hasText: "Off." }).waitFor();
    expect(await page.getByTestId("daily-note-switch").isChecked()).toBe(false);
    expect((await note(f)).enabled).toBe(false);
    expect((await f.json<any>("/api/schedules")).schedules).toEqual([]);
    await page.context().close();
  }, on);
}, 90_000);

test("PM-22 with the gate off General has no Daily note and no routine is asked for", async () => {
  await fixture(async f => {
    const page = await general(f, f.mac, 1280);
    const asked: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/api/routines")) asked.push(request.url()); });
    await page.reload();
    await page.getByTestId("muse-advanced-models").waitFor();
    expect(await page.getByTestId("daily-note").count()).toBe(0);
    expect(asked).toEqual([]);
    expect((await f.api("/api/routines")).status).toBe(404);
    await page.context().close();
  }, { OPENOX_PROACTIVE_MESSAGES: "0" });
}, 60_000);

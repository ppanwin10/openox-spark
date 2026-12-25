import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, focused, noSideScroll, shot, toast, unnamed, type Fixture } from "./fixtures/model-browser";
import { completions } from "./fixtures/provider-fakes";

// Decision 0094 (PM-20–PM-22): Settings › General › Daily note on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark,
// with a fake provider as the scripted model. What is written, where it appears and what the person can see about it.
// Decision 0097 (FL-08, FL-09): the Finished tasks switch beside it, and the line a finished task leaves in the Main chat.
const on = { OPENOX_PROACTIVE_MESSAGES: "1" };
const deepseekChat = "https://api.deepseek.com/chat/completions";
const reply = "Good morning. Nothing needs you today.";

const useDeepSeek = async (f: Fixture, answer = reply) => {
  const requests: any[] = [];
  f.on(deepseekChat, hit => { requests.push(JSON.parse(hit.body)); return completions(answer); });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
  return requests;
};
const note = async (f: Fixture) => (await f.json<any>("/api/routines")).routines[0] as any;
const text = (page: Page, id: string) => page.getByTestId(id).innerText();
const general = (f: Fixture, cookie: string, width: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: "#/settings/general" });

const reviewSettings = { ...on, OPENOX_NATIVE_APPS: "1", OPENOX_UI_POLISH: "1", OPENOX_ROUTINE_SETTINGS: "1" };
for (const compact of [false, true]) test(`NXW-485/488 checked General edits and requests one ${compact ? "wrap-up" : "morning note"} without sending the draft`, () => fixture(async f => {
  const requests = await useDeepSeek(f);
  const page = await f.open(compact ? f.phone : f.mac, compact ? 375 : 1280, { language: compact ? "zh" : "en", touch: compact, dark: compact });
  const id = compact ? "wrap-up" : "daily-note", sub = (key: string) => page.getByTestId(`${id}-${key}`);
  const kind = compact ? "evening-wrap-up" : "morning-note";
  const current = async () => (await f.json("/api/routines")).routines[compact ? 1 : 0];
  const writes: string[] = [];
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const draft = page.getByTestId("composer-input");
    await draft.fill("Unsent draft for this routine");
    page.on("request", req => {
      if (req.method() !== "GET" && req.url().includes("/api/routines")) writes.push(req.method()+" "+req.url().slice(f.origin.length));
    });
    await page.evaluate(() => { location.hash = "#/settings/general"; });
    const toggle = sub("switch"), edit = sub("edit"), send = sub("send");
    await toggle.waitFor();
    expect(await toggle.isChecked()).toBeFalse();
    expect(await sub("where").innerText()).toContain(compact ? "只读" : "read only");
    expect((await f.json("/api/schedules")).schedules).toHaveLength(0);
    await toggle.click();
    await edit.waitFor({ timeout: 4000 });
    expect(await toggle.isChecked()).toBeTrue();
    const original = await current();
    expect(original).toMatchObject({ enabled: true, language: compact ? "zh-Hans" : "en" });
    expect(await edit.innerText()).toContain(original.time);
    expect(await edit.innerText()).toContain(original.timeZone);
    await edit.click();
    const editor = sub("editor"), confirm = editor.getByTestId("dialog-confirm"), cancel = editor.getByTestId("dialog-cancel");
    await sub("time").fill("29:23");
    await confirm.click();
    await editor.getByRole("alert").waitFor();
    expect(writes).toHaveLength(1);
    expect(await page.getByTestId("daily-note-city").count()).toBe(compact ? 0 : 1);
    await cancel.click();
    await page.getByTestId("dialog").getByTestId("dialog-confirm").click();
    await editor.waitFor({ state: "hidden" });
    await edit.click();
    const time = compact ? "20:15" : "08:15";
    await sub("time").fill(time);
    if (!compact) await page.getByTestId("daily-note-city").fill("Lisbon");
    await shot(page, `routine-edit-${id}`);
    await confirm.click();
    await editor.waitFor({ state: "hidden" });
    await edit.filter({ hasText: time }).waitFor();
    expect(await current()).toMatchObject({ time, city: compact ? null : "Lisbon", scheduleId: original.scheduleId, conversationId: original.conversationId });
    expect(await noSideScroll(page)).toBeTrue();
    expect(await unnamed(page, `[data-testid="${id}"]`)).toEqual([]);
    expect(requests).toHaveLength(0);
    await send.scrollIntoViewIfNeeded();
    await shot(page, `routine-active-${id}`);
    await send.click();
    expect(await f.until(current, row => !!row.lastOutcome)).toMatchObject({ lastOutcome: "succeeded", enabled: true });
    expect(requests).toHaveLength(1);
    const asked = JSON.stringify(requests[0].messages);
    expect(asked).not.toContain("Unsent draft");
    expect(asked).toContain(compact ? "evening wrap-up" : "Today's weather in Lisbon");
    await page.locator(`[data-testid="${id}-switch"]:checked:enabled`).click();
    await edit.waitFor({ state: "hidden" });
    expect(await current()).toMatchObject({ enabled: false, nextFireAt: null });
    expect((await f.json("/api/routines")).finishedLine.enabled).toBeFalse();
    expect(writes).toEqual(["PUT", "PUT", "POST", "PUT"].map(method => `${method} /api/routines/${kind}${method === "POST" ? "/runs" : ""}?review=1`));
    await page.getByTestId("settings-close").click();
    expect(await draft.inputValue()).toBe("Unsent draft for this routine");
  } finally { await page.context().close(); }
}, reviewSettings), 50_000);

test("NXW-486 check a committed change and an interrupted request by reading, never resending either", () => fixture(async f => {
  const requests = await useDeepSeek(f);
  const page = await general(f, f.mac, 1280);
  const id = (key: string) => page.getByTestId("daily-note-"+key);
  const writes: string[] = [];
  try {
    await id("switch").waitFor();
    await page.route("**/api/routines/morning-note**", async route => {
      const request = route.request();
      if (request.method() === "GET") return route.continue();
      writes.push(request.method());
      await route.fetch();
      await route.abort();
    });
    await id("switch").click();
    await id("check").waitFor({ timeout: 5000 });
    expect((await note(f)).enabled).toBeTrue();
    expect(await id("send").count()).toBe(0);
    await id("check").click();
    await id("edit").click();
    await id("city").fill("Oslo");
    const dialog = id("editor");
    await dialog.getByTestId("dialog-confirm").click();
    await dialog.getByRole("button", { name: "Check result" }).waitFor();
    expect(await id("city").inputValue()).toBe("Oslo");
    await dialog.getByRole("button", { name: "Check result" }).click();
    await dialog.waitFor({ state: "hidden" });
    await id("edit").filter({ hasText: "Oslo" }).waitFor();
    expect(writes).toEqual(["PUT", "PUT"]);
    await id("send").click();
    await id("check").waitFor();
    expect(await f.until(() => note(f), item => !!item.lastOutcome)).toMatchObject({ lastOutcome: "succeeded" });
    await shot(page, "routine-unknown");
    await id("check").click();
    await id("send").waitFor();
    expect(writes).toEqual(["PUT", "PUT", "POST"]);
    expect(requests).toHaveLength(1);
  } finally { await page.context().close(); }
}, reviewSettings), 45_000);

test("NXW-488 malformed routine offers show a recoverable error rather than an editable substitute", () => fixture(async f => {
  const page = await f.open(f.phone, 375, { touch: true });
  try {
    await page.getByTestId("composer-input").waitFor();
    let invalid = true, failures = 0;
    await page.route("**/api/routines?review=1", async route => {
      if (!invalid) return route.continue();
      failures++;
      const response = await route.fetch(), data = await response.json();
      data.routines[1].review.scope.device = "peer";
      await route.fulfill({ json: data });
    });
    await page.evaluate(() => { location.hash = "#/settings/general"; });
    await page.getByTestId("routine-retry").waitFor({ timeout: 4000 });
    expect(failures).toBeGreaterThan(0);
    expect(await page.getByTestId("daily-note-switch").count()).toBe(0);
    invalid = false;
    await page.getByTestId("routine-retry").click();
    await page.getByTestId("wrap-up-switch").waitFor();
    expect((await f.json("/api/schedules")).schedules).toHaveLength(0);
    await page.getByTestId("daily-note-switch").click();
    await page.getByTestId("daily-note-check").waitFor();
    expect(await page.getByTestId("daily-note").innerText()).toContain("model");
    expect((await f.json("/api/schedules")).schedules).toHaveLength(0);
  } finally { await page.context().close(); }
}, reviewSettings), 30_000);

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
    expect(await page.getByTestId("finished-line").count()).toBe(0);
    expect(await page.getByTestId("wrap-up").count()).toBe(0);
    expect(asked).toEqual([]);
    expect((await f.api("/api/routines")).status).toBe(404);
    await page.context().close();
  }, { OPENOX_PROACTIVE_MESSAGES: "0" });
}, 60_000);

const wrap = async (f: Fixture) => (await f.json<any>("/api/routines")).routines.find((row: any) => row.kind === "evening-wrap-up") as any;
/** What a person looks at: the group in the middle of the page with no toast over it. */
const lookAt = async (page: Page, id: string) => {
  await page.getByTestId(id).evaluate(node => node.scrollIntoView({ block: "center" }));
  await page.getByTestId("toast-info").first().waitFor({ state: "detached" }).catch(() => {});
};

test("PM-29 Settings › General has an Evening wrap-up beside the Daily note: off until the person turns it on, then its time, when the next one comes and Send one now, with no city; the note's group is as it was", async () => {
  await fixture(async f => {
    const wrote = "Good evening. Nothing is open for tomorrow.";
    const requests = await useDeepSeek(f, wrote);
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("daily-note").waitFor();
    await page.getByTestId("wrap-up").waitFor();
    // Off: one switch, what it is, what it reads and where it appears. No fields until it is on.
    expect(await text(page, "wrap-up-title")).toBe("Wrap-up in your Main chat");
    expect(await page.getByTestId("wrap-up-switch").isChecked()).toBe(false);
    expect(await text(page, "wrap-up-status")).toBe("Off. Turn it on to get a wrap-up each evening.");
    for (const id of ["wrap-up-time", "wrap-up-send", "wrap-up-city"]) expect(await page.getByTestId(id).count()).toBe(0);
    expect(await text(page, "wrap-up-where")).toContain("reads your todos, goals and scheduled tasks (read only); turning this on allows that");
    expect(await text(page, "wrap-up-where")).toContain("your Main chat and in the Inbox");
    expect(await text(page, "wrap-up-where")).toContain("more than three hours late is skipped");
    // The note's group is as it was.
    expect(await text(page, "daily-note-title")).toBe("Morning note");
    expect(await text(page, "daily-note-status")).toBe("Off. Turn it on to get a note each morning.");
    await lookAt(page, "wrap-up");
    await shot(page, "wrap-up-off-en-1280");
    // On: the time, the status and the button; the Host has the schedule at 21:00, and the note is still off.
    await page.getByTestId("wrap-up-switch").click();
    await toast(page, "Evening wrap-up on");
    await page.getByTestId("wrap-up-time").waitFor();
    expect(await page.getByTestId("wrap-up-switch").isChecked()).toBe(true);
    expect(await page.getByTestId("wrap-up-time").inputValue()).toBe("21:00");
    expect(await text(page, "wrap-up-status")).toMatch(/^Next wrap-up: /);
    expect(await wrap(f)).toMatchObject({ enabled: true, time: "21:00", language: "en" });
    expect(await page.getByTestId("wrap-up-city").count()).toBe(0);
    // The only city field a page can have is the note's, and the note is off.
    expect(await page.getByTestId("daily-note-city").count()).toBe(0);
    expect((await note(f)).enabled).toBe(false);
    // A time is saved as it is changed.
    await page.getByTestId("wrap-up-time").fill("22:15");
    await page.getByTestId("wrap-up-time").blur();
    expect(await f.until(() => wrap(f), value => value.time === "22:15")).toMatchObject({ time: "22:15" });
    await lookAt(page, "wrap-up");
    await shot(page, "wrap-up-on-en-1280");
    // Send one now: it is written in the Main chat, and what the agent was asked is the wrap-up.
    await page.getByTestId("wrap-up-send").click();
    await toast(page, "Your agent is writing a wrap-up");
    const written = await f.until(() => wrap(f), value => !!value.lastOutcome);
    expect(written.lastOutcome).toBe("succeeded");
    expect(JSON.stringify(requests.at(-1).messages.filter((message: any) => message.role === "user").at(-1))).toContain("evening wrap-up");
    await page.goto(`${f.origin}/#/c/${written.conversationId}`);
    await page.getByTestId("agent-message").filter({ hasText: wrote }).waitFor();
    // Back in Settings: turning it off says so, and the note's group did not move.
    await page.goto(`${f.origin}/#/settings/general`);
    await page.getByTestId("wrap-up-switch").click();
    await toast(page, "Evening wrap-up off");
    await page.getByTestId("wrap-up-status").filter({ hasText: "Off." }).waitFor();
    expect(await page.getByTestId("wrap-up-time").count()).toBe(0);
    expect((await wrap(f)).enabled).toBe(false);
    expect(await page.getByTestId("daily-note-switch").isChecked()).toBe(false);
    await page.context().close();
  }, on);
}, 180_000);

test("PM-30 the wrap-up on a paired phone, in Chinese, dark: native copy, everything named, nothing wider than the screen", async () => {
  await fixture(async f => {
    const requests = await useDeepSeek(f, "晚上好。明天没有待办。");
    const phone = await general(f, f.phone, 390, { language: "zh", dark: true, touch: true });
    await phone.getByTestId("wrap-up").waitFor();
    expect(await text(phone, "wrap-up-title")).toBe("在主聊天里写回顾");
    expect(await text(phone, "wrap-up-status")).toBe("已关闭。打开后每天晚上会收到一条回顾。");
    await phone.getByTestId("wrap-up-switch").tap();
    await toast(phone, "晚间回顾已打开");
    await phone.getByTestId("wrap-up-time").waitFor();
    expect(await text(phone, "wrap-up-status")).toMatch(/^下一条回顾：/);
    expect(await wrap(f)).toMatchObject({ enabled: true, language: "zh-Hans", time: "21:00" });
    expect(await text(phone, "wrap-up-where")).toContain("主聊天和收件箱");
    expect(await text(phone, "wrap-up-where")).toContain("待办、目标和已安排的任务（只读）");
    expect(await text(phone, "wrap-up-where")).toContain("晚了三个多小时的回顾会直接跳过");
    expect(await unnamed(phone, '[data-testid="wrap-up"]')).toEqual([]);
    expect(await noSideScroll(phone)).toBe(true);
    await lookAt(phone, "wrap-up");
    await shot(phone, "wrap-up-on-zh-390");
    await phone.getByTestId("wrap-up-send").tap();
    await toast(phone, "助手正在写回顾");
    expect((await f.until(() => wrap(f), value => !!value.lastOutcome)).lastOutcome).toBe("succeeded");
    expect(JSON.stringify(requests.at(-1).messages.filter((message: any) => message.role === "user").at(-1))).toContain("Simplified Chinese");
    await phone.context().close();
  }, on);
}, 120_000);

const lineOn = async (f: Fixture) => (await f.json<any>("/api/routines")).finishedLine.enabled as boolean;

test("FL-08 Settings › General has Finished tasks beside the Daily note: off until the person turns it on, saved on the Host, a refused save is told, in both languages with every control named", async () => {
  await fixture(async f => {
    await useDeepSeek(f);
    const page = await general(f, f.mac, 1280);
    await page.getByTestId("finished-line").waitFor();
    // Its own group, after the Daily note's, and the Daily note is as it was.
    expect(await page.evaluate(() => [...document.querySelectorAll('[data-testid="daily-note"], [data-testid="finished-line"]')].map(node => node.getAttribute("data-testid")))).toEqual(["daily-note", "finished-line"]);
    expect(await text(page, "daily-note-title")).toBe("Morning note");
    expect(await page.getByTestId("finished-line").locator("h3").innerText()).toBe("Finished tasks");
    expect(await text(page, "finished-line-title")).toBe("Line in your Main chat");
    expect(await page.getByTestId("finished-line-switch").isChecked()).toBe(false);
    expect(await text(page, "finished-line-status")).toBe("Off. Turn it on to get a line in your Main chat when a task you scheduled finishes.");
    expect(await text(page, "finished-line-where")).toBe("Each line shows the start of the result and opens the chat the task ran in. The Inbox gets the same result as before. At most ten lines a day.");
    expect(await lineOn(f)).toBe(false);
    await shot(page, "finished-line-off-en-1280");
    await page.getByTestId("finished-line-switch").click();
    await toast(page, "Finished tasks on");
    await page.getByTestId("finished-line-status").filter({ hasText: "a line with its result is added to your Main chat" }).waitFor();
    expect(await text(page, "finished-line-status")).toContain("Tasks that repeat more often than daily keep their results in the Inbox.");
    expect(await page.getByTestId("finished-line-switch").isChecked()).toBe(true);
    expect(await lineOn(f)).toBe(true);
    await shot(page, "finished-line-on-en-1280");
    // The Daily note's switch is its own: turning it on leaves this one on, and it is still on after a reload.
    await page.getByTestId("daily-note-switch").click();
    await page.getByTestId("daily-note-time").waitFor();
    expect(await page.getByTestId("finished-line-switch").isChecked()).toBe(true);
    await page.reload();
    await page.getByTestId("finished-line").waitFor();
    expect(await page.getByTestId("finished-line-switch").isChecked()).toBe(true);
    // Off says so, and the Host has it.
    await page.getByTestId("finished-line-switch").click();
    await toast(page, "Finished tasks off");
    await page.getByTestId("finished-line-status").filter({ hasText: "Off." }).waitFor();
    expect(await lineOn(f)).toBe(false);
    // A save the Host does not take is told, and the switch is what the Host has.
    await page.route("**/api/routines/finished-line", route => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The Host could not save that." }) }));
    await page.getByTestId("finished-line-switch").click();
    await page.getByTestId("toast-error").first().waitFor();
    await page.waitForFunction(() => (document.querySelector('[data-testid="finished-line-switch"]') as HTMLInputElement | null)?.checked === false);
    expect(await lineOn(f)).toBe(false);
    await page.context().close();

    // The same on a paired phone, in Chinese, dark: native copy, everything named, nothing wider than the screen.
    const phone = await general(f, f.phone, 390, { language: "zh", dark: true, touch: true });
    await phone.getByTestId("finished-line").waitFor();
    expect(await phone.getByTestId("finished-line").locator("h3").innerText()).toBe("任务完成提示");
    expect(await text(phone, "finished-line-title")).toBe("在主聊天里留一行");
    expect(await text(phone, "finished-line-status")).toBe("已关闭。打开后，你安排的任务完成时，主聊天里会留下一行结果。");
    await phone.getByTestId("finished-line-switch").tap();
    await toast(phone, "任务完成提示已打开");
    await phone.getByTestId("finished-line-status").filter({ hasText: "主聊天里会留下一行结果" }).waitFor();
    expect(await text(phone, "finished-line-status")).toBe("你安排的任务完成时，主聊天里会留下一行结果。比每天更频繁重复的任务，结果只放在收件箱里。");
    expect(await text(phone, "finished-line-where")).toBe("每一行会显示结果的开头，点开可进入任务运行时的聊天。收件箱里的提醒和以前一样。每天最多十行。");
    expect(await lineOn(f)).toBe(true);
    expect(await unnamed(phone, '[data-testid="finished-line"]')).toEqual([]);
    expect(await noSideScroll(phone)).toBe(true);
    // The picture is taken once the toast has gone, with the group in view.
    await phone.getByTestId("toast-info").first().waitFor({ state: "detached", timeout: 15_000 });
    await phone.getByTestId("finished-line").scrollIntoViewIfNeeded();
    await shot(phone, "finished-line-on-zh-390");
    await phone.context().close();
  }, on);
}, 240_000);

test("FL-09 a finished task's line arrives in the Main chat while it is open, stays after a reload, names the task, shows the start of its result and opens the chat it ran in; long text stays on the screen in both languages", async () => {
  const long = `Tide table https://example.com/${"a".repeat(200)} then ${Array.from({ length: 40 }, (_, index) => `word${index}`).join(" ")}`;
  const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll<HTMLElement>('[data-testid="follow-note"]')]
    .every(card => card.scrollWidth <= card.clientWidth && card.getBoundingClientRect().right <= innerWidth + 0.5));
  await fixture(async f => {
    await useDeepSeek(f, long);
    const main = (await f.json<{ id: number }>("/api/conversations/main", "POST", {})).id;
    await f.json("/api/routines/finished-line", "PUT", { enabled: true });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${main}` });
    await page.getByTestId("composer-input").waitFor();
    expect(await page.getByTestId("follow-note").count()).toBe(0);
    const made = await f.json<any>("/api/schedules", "POST", { name: "Check the tide table", prompt: "Look into the tide table", recurrence: { type: "once", fireAt: Date.now() + 86_400_000 }, enabled: true },
      { "idempotency-key": crypto.randomUUID() });
    await f.json(`/api/schedules/${made.schedule.id}/run`, "POST", {});
    // It arrives by itself, in the chat that is open: the task's name, the start of its result and a way to the chat it ran in.
    const card = page.getByTestId("follow-note");
    await card.waitFor({ timeout: 20_000 });
    expect(await card.getAttribute("data-kind")).toBe("finished");
    expect(await card.locator(".follow-note-name > span:not(.visually-hidden)").innerText()).toBe("Check the tide table");
    // A screen reader hears that it is a finished task: the check mark alone says so only to the eye.
    expect(await card.locator(".follow-note-name .visually-hidden").textContent()).toBe("Finished: ");
    expect(await card.locator(".follow-note-text").innerText()).toStartWith("Tide table https://example.com/");
    expect(await card.getByTestId("follow-open").innerText()).toBe("Open");
    expect(await card.getByTestId("follow-open").getAttribute("aria-label")).toBe("Open Check the tide table");
    expect(await unnamed(page, '[data-testid="follow-note"]')).toEqual([]);
    expect(await fits(page)).toBe(true);
    await shot(page, "finished-line-card-en-1280");
    // Still there after a reload, once.
    await page.reload();
    await page.getByTestId("follow-note").waitFor();
    expect(await page.getByTestId("follow-note").count()).toBe(1);
    // Open goes to the chat the task ran in, where its whole result is.
    const run = ((await f.json<any>("/api/schedules")).schedules as any[]).find(row => row.id === made.schedule.id).conversationId as number;
    expect(run).not.toBe(main);
    await page.getByTestId("follow-open").click();
    await page.waitForFunction(id => location.hash.startsWith(`#/c/${id}`), run);
    await page.getByTestId("agent-message").filter({ hasText: "Tide table https://example.com/" }).waitFor();
    await page.context().close();

    // On a phone, in Chinese, dark: the same line, and one with no words of its own, which says it is done.
    const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: `#/c/${main}` });
    await phone.getByTestId("follow-note").waitFor();
    expect(await phone.getByTestId("follow-open").innerText()).toBe("打开");
    expect(await phone.getByTestId("follow-open").getAttribute("aria-label")).toBe("打开 Check the tide table");
    await f.host.profile.postNotice(main, { kind: "finished", schedule: made.schedule.id, name: "没有文字的任务", at: Date.now(), chat: run });
    await phone.waitForFunction(() => document.querySelectorAll('[data-testid="follow-note"]').length === 2);
    expect(await phone.getByTestId("follow-note").nth(1).locator(".follow-note-text").innerText()).toBe("已完成。");
    expect(await phone.getByTestId("follow-note").nth(1).locator(".follow-note-name .visually-hidden").textContent()).toBe("已完成：");
    for (const index of [0, 1]) expect(await unnamed(phone, `[data-testid="follow-note"] >> nth=${index}`)).toEqual([]);
    expect(await fits(phone)).toBe(true);
    await shot(phone, "finished-line-card-zh-390");
    await phone.context().close();
  }, on);
}, 240_000);

test("FL-09b a finished task's line after an ended wait leaves Keep waiting where it was", async () => {
  await fixture(async f => {
    await useDeepSeek(f);
    const main = (await f.json<{ id: number }>("/api/conversations/main", "POST", {})).id;
    // The Host's own line for a wait that ran out, then a finished task's line after it.
    await f.host.profile.postNotice(main, { kind: "expired", schedule: "WAIT-1", name: "Wait for the tide", at: Date.now() });
    await f.host.profile.postNotice(main, { kind: "finished", schedule: "TASK-1", name: "Check the tide table", at: Date.now() + 1, chat: main, summary: "Low tide at 4:12 PM." }, { keepRead: true });
    const page = await f.open(f.mac, 1280, { hash: `#/c/${main}` });
    // The Host says that wait can start again.
    const row = { id: "WAIT-1", name: "Wait for the tide", prompt: "Tell me", recurrence: { type: "interval", seconds: 60 }, summary: "Every minute", state: "expired", nextFireAt: null, lastRunAt: null,
      lastOutcome: null, conversationId: main, condition: "The tide is high", deadline: Date.now() - 1_000, followThrough: { blocked: null, computer: false, finishing: false }, renewable: true };
    await page.route("**/api/schedules", route => route.request().method() === "GET" ? route.fulfill({ json: { schedules: [row] } }) : route.continue());
    await page.reload();
    await page.getByTestId("follow-note").first().waitFor();
    expect(await page.locator('[data-testid="follow-note"]').evaluateAll(cards => cards.map(card => card.getAttribute("data-kind")))).toEqual(["expired", "finished"]);
    await page.getByTestId("follow-keep-waiting").waitFor();
    expect(await page.getByTestId("follow-keep-waiting").count()).toBe(1);
    await page.context().close();
  }, on);
}, 90_000);

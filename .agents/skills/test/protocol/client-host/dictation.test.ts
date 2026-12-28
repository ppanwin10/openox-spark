import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { lastUser, newChat, useModel } from "./fixtures/held-model";
import { appSpeech, browserSpeech, desktop, does, heard, openChat, phone, seen, set, wave, type Look } from "./fixtures/speaking";

// Decision 0301: a tap on the microphone and the message box listens; the words appear in it as they are spoken, in any language; ✓ keeps them and × puts the box back (STT-01–STT-36).
const gates = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_VOICE_INPUT: "1", OPENOX_VOICE_STEER: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_ROUTE_PIN: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_LOCAL_SPEECH: "1", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1" };
const looks: Look[] = [phone, desktop];
const field = (page: Page) => page.getByTestId("composer-input");
const press = (page: Page, look: Look, id: string) => look.phone ? page.getByTestId(id).tap() : page.getByTestId(id).click();
const listening = (page: Page, seconds = 4) => page.getByTestId("dictation-cancel").waitFor({ timeout: seconds * 1000 });
const over = (page: Page) => page.getByTestId("dictation-cancel").waitFor({ state: "detached", timeout: 6000 });
/** Someone says this; it is in the box once the recognizer has handed it over. */
const say = async (page: Page, words: string, whole = words) => { await set(page, { words }); await page.waitForFunction(text => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === text, whole, { timeout: 5000 }); };
const live = (page: Page) => page.waitForFunction(() => Reflect.get(window, "__heard").pieces.length > 1, undefined, { timeout: 5000 });
const asked = async (page: Page, action: string) => (await heard(page)).calls.filter(call => call.action === action);
const note = (page: Page) => page.locator('[data-testid="toast-info"], [data-testid="toast-error"]');
const only = { name: "dictation" };
type Chat = { page: Page; chat: number; look: Look; model: Awaited<ReturnType<typeof useModel>> };
/** One chat in one look, in an app that has all of this. */
const inApp = (look: Look, work: (f: Fixture, at: Chat) => Promise<void>, options: Parameters<typeof appSpeech>[1] = {}, extra: Record<string, string> = {}) => fixture(async f => {
  const model = await useModel(f), chat = await newChat(f), page = await openChat(f, look, chat);
  try {
    await page.getByTestId("dictate").waitFor();
    await appSpeech(page, { platform: look.phone ? "ios" : "macos", ...options });
    await work(f, { page, chat, look, model });
  } finally { await page.context().close(); }
}, { ...gates, ...extra }, only);

for (const look of looks) test(`STT-01 one tap and the message box listens, before the Host or the recognizer has answered: × for +, the waveform and ✓ for the microphone and Send, nothing in front and nothing moved (${look.name})`, () => inApp(look, async (_f, { page }) => {
  let answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; });
  await page.route("**/api/media/dictation?*", async route => { await held; await route.continue(); });
  await set(page, { holdListen: true });
  const before = await seen(page), mic = page.getByTestId("dictate");
  // The microphone is a button like the others, named for what a tap does.
  expect(await mic.innerText()).toBe("");
  expect(await mic.getAttribute("aria-label")).toBe(look.phone ? "语音转文字" : "Speech to text");
  expect([before.mic!.width, before.mic!.height]).toEqual([before.plus!.width, before.plus!.height]);
  await press(page, look, "dictate");
  await listening(page, 0.5);
  const now = await seen(page);
  expect(now).toMatchObject({ over: false, words: "", hint: look.phone ? "正在听…" : "Listening…", plus: null, mic: null, send: null });
  expect((await heard(page)).asked).toBe(1);
  expect([now.box.top, now.box.bottom, now.box.height]).toEqual([before.box.top, before.box.bottom, before.box.height]);
  expect(Math.abs(now.cancel!.x - before.plus!.x)).toBeLessThanOrEqual(6);
  expect(now.cancel!.x).toBeLessThan(now.text!.x);
  expect(now.text!.x).toBeLessThan(now.wave!.x);
  expect(now.wave!.x).toBeLessThan(now.done!.x);
  expect(now.done!.x + now.done!.width / 2).toBeLessThanOrEqual(now.box.right);
  for (const button of [now.cancel!, now.done!]) expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(look.phone ? 40 : 32);
  await page.waitForTimeout(250);
  await shot(page, `stt01-listening-${look.name}`);
  answer(); await page.waitForFunction(() => !!Reflect.get(window, "__heard").letListen); await does(page, "letListen");
  await say(page, look.phone ? "帮我查一下明天的天气" : "Check the weather tomorrow");
  await shot(page, `stt01-words-${look.name}`);
  // No language is asked for or named.
  expect(await asked(page, "listen")).toEqual([{ action: "listen", id: expect.any(String) }]);
  expect(await page.locator("body").innerText()).not.toMatch(/普通话|英语|Mandarin|English/);
}), 60_000);

test("STT-02 the waveform follows the voice: high when it is loud, flat when nobody speaks, and still for someone who wants less motion", () => inApp(phone, async (_f, { page }) => {
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await does(page, "loud", 0.6);
  await page.waitForTimeout(700);
  const loud = await wave(page);
  await does(page, "loud", 0);
  await page.waitForTimeout(3600);
  const quiet = await wave(page);
  expect(Math.max(...loud)).toBeGreaterThan(0.6);
  expect(Math.max(...quiet)).toBeLessThan(0.2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await does(page, "loud", 0.6);
  await page.waitForTimeout(500);
  const still = await wave(page);
  await page.waitForTimeout(300);
  expect(await wave(page)).toEqual(still);
}), 60_000);

for (const look of looks) test(`STT-03 the words appear while they are spoken and are corrected there; a burst comes in word by word, a second line makes room, and the newest words stay in sight (${look.name})`, () => inApp(look, async (_f, { page }) => {
  const idle = await seen(page), zh = look.phone;
  await press(page, look, "dictate");
  await listening(page); await live(page);
  await say(page, zh ? "帮我" : "Tell");
  expect((await seen(page)).box.height).toBe(idle.box.height);
  // The box is watched while a burst of words arrives.
  await page.evaluate(() => {
    const field = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!, values: string[] = [field.value];
    Reflect.set(window, "__values", values);
    const look = () => { if (values.at(-1) !== field.value) values.push(field.value); requestAnimationFrame(look); };
    look();
  });
  const burst = zh ? "帮我告诉小明下午三点开会" : "Tell Daniel the meeting is at three today";
  await say(page, burst);
  const values = await page.evaluate(() => Reflect.get(window, "__values") as string[]);
  expect(values.length).toBeGreaterThan(3);
  expect(values.every(value => burst.startsWith(value))).toBe(true);
  // English comes in whole words.
  if (!zh) expect(values.every(value => value === burst || burst[value.length] === " ")).toBe(true);
  await say(page, zh ? "帮我告诉小敏下午四点开会" : "Tell Danielle the meeting is at four today");
  const long = (zh ? "再把会议的地点和要带的材料也写进去，" : "and add the place and what everyone has to bring, ").repeat(18).trim();
  await say(page, long);
  const now = await seen(page);
  expect(now.box.height).toBeGreaterThan(idle.box.height + 60);
  expect(now.card).toBe(look.phone);
  expect(await field(page).evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(2);
  // Under the words, the waveform has the row to itself.
  if (look.phone) expect(now.wave!.width).toBeGreaterThan(200);
  expect(now.wave!.y).toBeGreaterThan(now.text!.y);
  await shot(page, `stt03-long-${look.name}`);
}), 60_000);

test("STT-04 what is said from the first moment is recognized, although the Host and the recognizer take their time", () => inApp(phone, async (_f, { page }) => {
  let answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; });
  await page.route("**/api/media/dictation?*", async route => { await held; await route.continue(); });
  // The small file with the capture code doesn't arrive at all.
  await page.route("**/speech-pcm-v1.js", () => {});
  await set(page, { holdListen: true });
  await press(page, phone, "dictate");
  await page.waitForTimeout(900);
  expect((await heard(page)).pieces).toEqual([]);
  answer(); await page.waitForFunction(() => !!Reflect.get(window, "__heard").letListen);
  await page.waitForTimeout(300); await does(page, "letListen");
  await page.waitForFunction(() => Reflect.get(window, "__heard").pieces.length > 16);
  const pieces = (await heard(page)).pieces.filter(piece => piece[1] !== 0), rate = 32_768 / (60 * 16_000);
  // From the start of the sound, and without a gap.
  expect(pieces[0]![0]!).toBeLessThan(0.35 * 16_000 * rate);
  for (const [index, piece] of pieces.slice(1).entries()) expect(Math.abs(piece[0]! - pieces[index]![1]!)).toBeLessThan(12);
}, { rising: true }), 60_000);

for (const look of looks) test(`STT-05 ✓ keeps the words to be edited and sends nothing; they are sent with Send (${look.name})`, () => inApp(look, async (_f, { page, model }) => {
  const zh = look.phone, words = zh ? "帮我订两张票" : "book two tickets", whole = zh ? "帮我订两张票。" : "Book two tickets.";
  await press(page, look, "dictate");
  await listening(page); await live(page);
  await say(page, words);
  await set(page, { final: whole, slow: 700 });
  if (zh) await press(page, look, "dictation-done"); else await page.keyboard.press("Enter");
  // The last words may take a moment: ✓ says so and can't be pressed twice.
  await page.waitForTimeout(400);
  expect(await page.getByTestId("dictation-done").isDisabled()).toBe(true);
  await over(page);
  const now = await seen(page);
  expect(now).toMatchObject({ words: whole, caret: [whole.length, whole.length], cancel: null, wave: null, done: null, over: false });
  expect([now.plus, now.mic, now.send].every(Boolean)).toBe(true);
  expect((await heard(page)).open).toBe(0);
  expect(await note(page).count()).toBe(0);
  expect(model.requests).toHaveLength(0);
  await field(page).focus(); await page.keyboard.press("End"); await page.keyboard.type(zh ? "靠窗。" : " By the window.");
  await shot(page, `stt05-kept-${look.name}`);
  await press(page, look, "send");
  const sent = whole + (zh ? "靠窗。" : " By the window.");
  await page.getByTestId("user-message").filter({ hasText: sent }).waitFor({ timeout: 5000 });
  expect(model.requests.map(lastUser)).toContain(sent);
}), 60_000);

for (const look of looks) test(`STT-06 × and Escape put the box back exactly as it was: its words, the cursor and its shape (${look.name})`, () => inApp(look, async (_f, { page, chat, model }) => {
  const draft = look.phone ? "买牛奶\n买面包" : "Buy milk\nBuy bread";
  await field(page).fill(draft);
  await field(page).evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(3, 5));
  const before = await seen(page);
  for (const way of ["cancel", "escape", "early"] as const) {
    await press(page, look, "dictate");
    await listening(page);
    if (way !== "early") {
      await live(page);
      await set(page, { words: look.phone ? "鸡蛋" : "eggs" });
      await page.waitForFunction(text => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value !== text, draft);
      // What stood there stays around the new words.
      expect((await seen(page)).words).toBe(look.phone ? "买牛奶鸡蛋面包" : "Buy eggs ilk\nBuy bread");
    }
    if (way === "escape") await page.keyboard.press("Escape"); else await press(page, look, "dictation-cancel");
    await over(page);
    expect(await seen(page)).toMatchObject({ words: draft, caret: [3, 5], card: before.card, box: before.box, hint: before.hint });
    expect((await heard(page)).open).toBe(0);
    await set(page, { words: "" });
  }
  // The recognizer is told, and what it still says goes nowhere; the saved draft is the old one too.
  expect((await asked(page, "cancel")).length).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => { location.hash = "#/settings/general"; });
  await page.getByTestId("setting-language").waitFor();
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
  await page.waitForFunction(text => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === text, draft);
  expect(model.requests).toHaveLength(0);
}), 60_000);

test("STT-07 the words go in at the cursor, with a space where the languages have one", () => inApp(desktop, async (_f, { page }) => {
  // | is the cursor, [ ] what is selected.
  for (const [draft, words, whole] of [["Buy|", "milk", "Buy milk"], ["Buy |", "milk", "Buy milk"], ["Buy | today", "milk", "Buy milk today"], ["Buy |today", "milk", "Buy milk today"], ["Buy [tea] now", "milk", "Buy milk now"],
    ["买|", "牛奶", "买牛奶"], ["买|回家", "牛奶", "买牛奶回家"], ["打开|", "Settings", "打开 Settings"], ["Open|", "设置", "Open 设置"], ["好。|", "Then", "好。Then"], ["(|)", "later", "(later)"], ["One|, two", "more", "One more, two"], ["First\n|", "second", "First\nsecond"]] as const) {
    const text = draft.replace(/[|[\]]/g, ""), start = draft.search(/[|[]/), end = draft.includes("]") ? draft.indexOf("]") - 1 : start;
    await field(page).fill(text);
    await field(page).evaluate((node, [from, to]) => (node as HTMLTextAreaElement).setSelectionRange(from!, to!), [start, end]);
    await set(page, { words: "" });
    await press(page, desktop, "dictate");
    await listening(page);
    await say(page, words, whole);
    await press(page, desktop, "dictation-done");
    await over(page);
    expect([draft, (await seen(page)).words, (await seen(page)).caret[0]]).toEqual([draft, whole, whole.indexOf(words) + words.length]);
  }
}), 90_000);

for (const look of looks) test(`STT-08 tapping into the words or typing ends it and keeps them; what the recognizer says later doesn't come in (${look.name})`, () => inApp(look, async (_f, { page }) => {
  await field(page).focus();
  await press(page, look, "dictate");
  await listening(page); await live(page);
  // The keyboard stays as it was: the box keeps the cursor.
  expect((await seen(page)).focus).toBe("composer-input");
  const words = look.phone ? "明天下午开会" : "Meeting tomorrow";
  await say(page, words);
  await page.keyboard.type("!");
  await over(page);
  await set(page, { words: "Something else entirely" });
  await page.waitForTimeout(400);
  expect((await seen(page)).words).toBe(words + "!");
  expect((await heard(page)).open).toBe(0);
  await set(page, { words: "" });
  await press(page, look, "dictate");
  await listening(page);
  await say(page, look.phone ? "吧" : "then", look.phone ? "明天下午开会!吧" : "Meeting tomorrow! then");
  if (look.phone) await field(page).tap(); else await field(page).click();
  await over(page);
  expect((await seen(page)).words).toBe(look.phone ? "明天下午开会!吧" : "Meeting tomorrow! then");
  expect(await note(page).count()).toBe(0);
}), 60_000);

test("STT-08b letters that are still being composed aren't lost when the microphone is tapped", () => inApp(desktop, async (_f, { page }) => {
  if (process.env.OX_ENGINE === "webkit") return;
  await field(page).focus();
  const keyboard = await page.context().newCDPSession(page);
  await keyboard.send("Input.imeSetComposition", { text: "ni hao", selectionStart: 6, selectionEnd: 6 });
  await press(page, desktop, "dictate");
  await listening(page);
  await say(page, "明天见", "ni hao 明天见");
  await press(page, desktop, "dictation-done");
  await over(page);
  expect((await seen(page)).words).toBe("ni hao 明天见");
}), 60_000);

for (const look of looks) test(`STT-10 holding the microphone, or a right-click, offers the languages, Talk and the settings, and doesn't listen; the choice stays (${look.name})`, () => inApp(look, async (_f, { page }) => {
  const mic = page.getByTestId("dictate"), zh = look.phone;
  const hold = async () => {
    if (!look.phone) { await mic.click({ button: "right" }); return; }
    const at = await mic.evaluate(node => { const box = node.getBoundingClientRect(); return { clientX: box.x + 10, clientY: box.y + 10 }; }), touch = { pointerType: "touch", pointerId: 7, isPrimary: true, button: 0, bubbles: true, ...at };
    await mic.dispatchEvent("pointerdown", touch);
    await page.waitForTimeout(650);
    await mic.dispatchEvent("pointerup", touch);
    await mic.dispatchEvent("click", { bubbles: true, detail: 1 });
  };
  await hold();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  expect((await menu.locator("button").allInnerTexts()).map(text => text.split("\n")[0])).toEqual(zh ? ["自动", "中文（普通话）", "英语（美国）", "语音对话", "更多语言和设置"] : ["Automatic", "Chinese (Mandarin)", "English (United States)", "Talk", "More languages and settings"]);
  expect(await page.getByTestId("speech-auto").getAttribute("aria-checked")).toBe("true");
  expect(await menu.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().top + 1; })).toBe(true);
  await menu.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.then(() => true))));
  await shot(page, `stt10-menu-${look.name}`);
  expect((await heard(page)).asked).toBe(0);
  await press(page, look, "speech-en-US");
  expect(await asked(page, "choose")).toEqual([{ action: "choose", language: "en-US" }]);
  expect((await heard(page)).asked).toBe(0);
  await hold();
  await page.locator('[data-testid="speech-en-US"][aria-checked="true"]').waitFor();
  expect(await page.getByTestId("speech-auto").getAttribute("aria-checked")).toBe("false");
  await press(page, look, "voice-settings");
  await page.getByTestId("voice-language").waitFor();
  expect(await page.getByTestId("voice-language").inputValue()).toBe("en-US");
}), 60_000);

for (const look of looks) test(`STT-11 Settings lists every language the device recognizes, says what the microphone does, and names no two languages as the only ones (${look.name})`, () => inApp(look, async (_f, { page }) => {
  await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
  const choice = page.getByTestId("voice-language"), zh = look.phone;
  await choice.waitFor();
  expect((await choice.locator("option").allInnerTexts()).sort()).toEqual((zh ? ["自动", "阿拉伯语（沙特阿拉伯）", "英语（美国）", "法语（法国）", "日语（日本）", "中文（普通话）"]
    : ["Automatic", "Arabic (Saudi Arabia)", "English (United States)", "French (France)", "Japanese (Japan)", "Chinese (Mandarin)"]).sort());
  expect(await choice.inputValue()).toBe("");
  const form = page.getByTestId("voice-input-settings");
  expect(await form.innerText()).not.toMatch(/混合|mix|征求|ask before/i);
  expect(await form.innerText()).toContain(zh ? "点一下麦克风" : "microphone");
  expect(await page.getByTestId("voice-input-auto").innerText()).toContain(zh ? "不会离开" : "stays on");
  await shot(page, `stt11-settings-${look.name}`);
  await choice.selectOption("fr-FR");
  await page.waitForFunction(() => Reflect.get(window, "__heard").info.choice === "fr-FR");
  expect(await asked(page, "choose")).toEqual([{ action: "choose", language: "fr-FR" }]);
  expect(await unnamed(page, '[data-testid="voice-input-settings"]')).toEqual([]);
  // One that Apple recognizes on its own computers is told as that.
  await page.evaluate(() => { Reflect.get(window, "__heard").info.device = false; location.hash = "#/settings/voice"; });
  await page.getByTestId("voice-input-row").click();
  await page.getByTestId("voice-input-auto").filter({ hasText: "Apple" }).waitFor();
}), 60_000);

for (const look of looks) test(`STT-12 a refused permission is one sentence that names the switch, with a button to it; the box is as before and the next tap works (${look.name})`, () => inApp(look, async (_f, { page }) => {
  const zh = look.phone;
  await field(page).fill(zh ? "草稿" : "Draft");
  const before = await seen(page);
  for (const [change, says, pane] of [
    [{ deny: "NotAllowedError" }, zh ? /设置.*麦克风/ : /Settings.*Microphone/, "microphone"],
    [{ answer: { state: "denied" } }, zh ? /设置.*语音识别/ : /Settings.*Speech Recognition/, "speech"],
    [{ answer: { state: "off" } }, zh ? /设置.*听写/ : /Settings.*Dictation/, undefined],
    [{ answer: { state: "restricted" } }, zh ? /不允许/ : /isn’t allowed/, undefined],
    [{ answer: { state: "offline", languages: ["ar-SA"] } }, zh ? /阿拉伯语.*网/ : /Arabic.*connection/, undefined],
    [{ deny: "NotFoundError" }, zh ? /麦克风/ : /microphone/, undefined],
  ] as const) {
    await set(page, change as any);
    await press(page, look, "dictate");
    await note(page).waitFor({ timeout: 4000 });
    await over(page);
    const text = (await note(page).innerText()).trim();
    expect(text).toMatch(says);
    // One sentence.
    expect(text.split("\n")[0]!.match(/[。.!！?？]/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(await seen(page)).toMatchObject({ words: before.words, box: before.box, over: false });
    expect((await heard(page)).open).toBe(0);
    expect(await page.getByTestId("toast-action").count()).toBe(pane ? 1 : 0);
    if (pane) {
      if (pane === "microphone") await shot(page, `stt12-refused-${look.name}`);
      await press(page, look, "toast-action");
      expect((await asked(page, "settings")).at(-1)).toEqual({ action: "settings", pane });
    }
    await set(page, { deny: undefined, answer: { state: "listening", languages: ["zh-CN"], device: true } });
    // Allowed meanwhile: the same tap listens, and the sentence is gone.
    await press(page, look, "dictate");
    await listening(page); await live(page);
    expect(await note(page).count()).toBe(0);
    await press(page, look, "dictation-cancel");
    await over(page);
  }
}), 90_000);

test("STT-12b the system's permission questions make the app inactive for a moment: that doesn't end what they are asked for", () => inApp(phone, async (_f, { page }) => {
  await set(page, { holdMic: true, holdListen: true });
  const away = () => page.evaluate(() => { window.dispatchEvent(new Event("openox-background")); });
  await press(page, phone, "dictate");
  await listening(page);
  await away();
  await does(page, "letMic");
  await page.waitForFunction(() => !!Reflect.get(window, "__heard").letListen);
  await away();
  await does(page, "letListen");
  await say(page, "现在可以了");
  // From then on it does end it: the app is left.
  await away();
  await over(page);
  expect(await seen(page)).toMatchObject({ words: "现在可以了" });
  expect((await heard(page)).open).toBe(0);
}), 60_000);

for (const look of looks) test(`STT-13 a call, another app or a recognizer that stops doesn't take the words away, and it never listens again by itself (${look.name})`, () => inApp(look, async (_f, { page, model }) => {
  const zh = look.phone, cases: [string, (page: Page) => Promise<unknown>, boolean][] = [
    ["a call", page => does(page, "lose"), true],
    ["the recognizer", page => set(page, { problem: "failed" }), true],
    ["the connection", page => set(page, { problem: "offline" }), true],
    ["the app's own error", page => set(page, { fail: true }), true],
    ["the app left", page => page.evaluate(() => { window.dispatchEvent(new Event("openox-background")); }), false],
    ["the page hidden", page => page.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, value: true }); document.dispatchEvent(new Event("visibilitychange")); Object.defineProperty(document, "hidden", { configurable: true, value: false }); }), false],
  ];
  let whole = "";
  for (const [index, [name, stop, told]] of cases.entries()) {
    await set(page, { words: "" });
    await press(page, look, "dictate");
    await listening(page); await live(page);
    const words = zh ? `第${index}句。` : `Sentence ${index}.`;
    whole += (whole && !zh ? " " : "") + words;
    await say(page, words, whole);
    await stop(page);
    await over(page);
    expect([name, (await seen(page)).words, (await heard(page)).open]).toEqual([name, whole, 0]);
    if (told) { await note(page).first().waitFor({ timeout: 3000 }); expect(await note(page).first().innerText()).toMatch(zh ? /还在|都在/ : /kept/); }
    await set(page, { problem: undefined, fail: false });
    await page.evaluate(() => { for (const toast of document.querySelectorAll(".toast")) toast.remove(); });
  }
  const times = (await heard(page)).asked;
  await page.waitForTimeout(500);
  expect([(await heard(page)).asked, model.requests.length]).toEqual([times, 0]);
  // Losing the Host's connection isn't losing the recognizer.
  await set(page, { words: "" });
  await press(page, look, "dictate");
  await listening(page); await live(page);
  await page.evaluate(() => { window.dispatchEvent(new Event("offline")); });
  await say(page, zh ? "还在听。" : "Still here.", whole + (zh ? "" : " ") + (zh ? "还在听。" : "Still here."));
}), 90_000);

test("STT-14 leaving the chat ends it, and the words are waiting there", () => inApp(phone, async (f, { page, chat }) => {
  const other = await newChat(f);
  await press(page, phone, "dictate");
  await listening(page);
  await say(page, "先记在这里");
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, other);
  await over(page);
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === "");
  expect((await heard(page)).open).toBe(0);
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === "先记在这里");
}), 60_000);

for (const look of looks) test(`STT-15 when nothing was heard the box is as before, one line says so and offers another language (${look.name})`, () => inApp(look, async (_f, { page }) => {
  await field(page).fill(look.phone ? "草稿" : "Draft");
  await press(page, look, "dictate");
  await listening(page); await live(page);
  await press(page, look, "dictation-done");
  await over(page);
  expect((await seen(page)).words).toBe(look.phone ? "草稿" : "Draft");
  await note(page).waitFor();
  expect(await note(page).innerText()).toMatch(look.phone ? /没听清/ : /catch/);
  await press(page, look, "toast-action");
  await page.getByRole("menu").waitFor();
  expect(await page.getByTestId("speech-auto").count()).toBe(1);
}), 60_000);

test("STT-16 it ends after five minutes, or after a minute without a word, and says so", () => inApp(phone, async (_f, { page }) => {
  await page.clock.install();
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await say(page, "第一句");
  for (let minute = 1; minute <= 5; minute++) {
    expect(await page.getByTestId("dictation-cancel").count()).toBe(1);
    await page.clock.fastForward(50_000);
    await say(page, `第一句${"又说了".repeat(minute)}`);
    await page.clock.fastForward(10_000);
  }
  await over(page);
  expect((await seen(page)).words).toBe(`第一句${"又说了".repeat(5)}`);
  expect(await note(page).innerText()).toContain("5 分钟");
  await page.evaluate(() => { for (const toast of document.querySelectorAll(".toast")) toast.remove(); });
  await set(page, { words: "" });
  await press(page, phone, "dictate");
  await listening(page);
  await page.waitForFunction(() => Reflect.get(window, "__heard").open === 1);
  await page.clock.fastForward(59_000);
  expect(await page.getByTestId("dictation-cancel").count()).toBe(1);
  await page.clock.fastForward(2_500);
  await over(page);
  expect((await heard(page)).open).toBe(0);
  expect(await note(page).innerText()).toMatch(/没听到/);
}), 60_000);

test("STT-17 the Host decides who recognizes; when it can't be asked, what it said last time counts, and without that one line says so. Nothing hangs", () => inApp(phone, async (_f, { page }) => {
  await page.route("**/api/media/dictation?*", route => route.abort());
  await press(page, phone, "dictate");
  await note(page).waitFor({ timeout: 6000 });
  await over(page);
  expect((await heard(page)).open).toBe(0);
  await page.unroute("**/api/media/dictation?*");
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await press(page, phone, "dictation-cancel"); await over(page);
  // From now on it is known. An answer that never comes doesn't hold anything up.
  for (const answer of [(route: { abort(): Promise<void> }) => route.abort(), () => {}]) {
    await page.route("**/api/media/dictation?*", answer as any);
    await set(page, { words: "" });
    await press(page, phone, "dictate");
    await listening(page);
    await say(page, "没有网也能说");
    await press(page, phone, "dictation-cancel"); await over(page);
    await page.unroute("**/api/media/dictation?*");
  }
}), 60_000);

test("STT-18 with a service chosen in Settings it is the same box and waveform; the words come after ✓, × uploads nothing, and silence isn't sent", () => inApp(desktop, async (_f, { page, model }) => {
  const uploads: string[] = [];
  await page.route("**/api/media/dictation?*", route => route.fulfill({ json: { engine: "gemini" } }));
  await page.route("**/api/media/transcriptions?*", async route => { uploads.push(new URL(route.request().url()).search); await new Promise(resolve => setTimeout(resolve, 400)); await route.fulfill({ json: { text: "from the service" } }); });
  await field(page).fill("Words");
  await press(page, desktop, "dictate");
  await listening(page);
  await page.waitForTimeout(900);
  expect(Math.max(...await wave(page))).toBeGreaterThan(0.3);
  await press(page, desktop, "dictation-cancel"); await over(page);
  expect([uploads, (await seen(page)).words]).toEqual([[], "Words"]);
  await press(page, desktop, "dictate");
  await listening(page);
  await page.waitForTimeout(900);
  await press(page, desktop, "dictation-done");
  await over(page);
  expect((await seen(page)).words).toBe("Words from the service");
  expect(uploads).toHaveLength(1);
  expect(uploads[0]).toContain("engine=gemini");
  await does(page, "loud", 0);
  await page.waitForTimeout(200);
  await press(page, desktop, "dictate");
  await listening(page);
  await page.waitForTimeout(900);
  await press(page, desktop, "dictation-done");
  await over(page);
  expect([uploads.length, (await seen(page)).words]).toEqual([1, "Words from the service"]);
  await note(page).waitFor();
  expect((await heard(page)).calls.filter(call => call.action === "listen")).toEqual([]);
  expect(model.requests).toHaveLength(0);
}), 60_000);

test("STT-19 in a browser its own recognizer listens, in the browser's language or the chosen one; it says once where speech may go, and goes on when the recognizer pauses", () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, desktop, chat);
  try {
    await page.getByTestId("dictate").waitFor();
    await browserSpeech(page, { languages: ["fr-FR", "de-DE"] });
    await press(page, desktop, "dictate");
    const question = page.getByTestId("speech-consent");
    await question.waitFor();
    expect(await question.innerText()).toMatch(/Google|Apple/);
    expect((await heard(page)).starts).toEqual([]);
    await page.getByTestId("dialog-cancel").click();
    await over(page);
    expect((await heard(page)).open).toBe(0);
    await press(page, desktop, "dictate");
    await question.waitFor();
    await page.getByTestId("dialog-confirm").click();
    await listening(page);
    await page.waitForFunction(() => Reflect.get(window, "__heard").starts.length === 1);
    expect((await heard(page)).starts).toEqual([{ lang: "fr-FR", continuous: true, interim: true }]);
    const shown = (text: string) => page.waitForFunction(value => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === value, text, { timeout: 4000 });
    await does(page, "hear", "Demain"); await shown("Demain");
    await does(page, "hear", "Demain matin", true); await does(page, "hear", " à neuf"); await shown("Demain matin à neuf");
    await does(page, "hear", " à neuf heures", true);
    // Chrome's recognizer ends after a silence. The person hasn't finished.
    await does(page, "end");
    await page.waitForFunction(() => Reflect.get(window, "__heard").starts.length === 2);
    await does(page, "hear", "et après"); await shown("Demain matin à neuf heures et après");
    await press(page, desktop, "dictation-done");
    await over(page);
    expect((await seen(page)).words).toBe("Demain matin à neuf heures et après");
    // Asked once.
    await page.getByTestId("dictate").click({ button: "right" });
    await page.getByTestId("speech-de-DE").click();
    await press(page, desktop, "dictate");
    await page.waitForFunction(() => Reflect.get(window, "__heard").starts.length === 3);
    expect(await question.count()).toBe(0);
    expect((await heard(page)).starts!.at(-1)!.lang).toBe("de-DE");
    // The browser refuses the microphone.
    await does(page, "error", "not-allowed");
    await over(page);
    await note(page).waitFor();
    expect(await note(page).innerText()).toMatch(/browser/i);
    // The choice stays on this device.
    await page.reload();
    await page.getByTestId("dictate").waitFor();
    await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
    await page.getByTestId("voice-language").waitFor();
    expect(await page.getByTestId("voice-language").inputValue()).toBe("de-DE");
    expect(await page.getByTestId("voice-language").locator("option").count()).toBeGreaterThan(55);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-20 an app from before this listens as far as it can: with installed languages in the new box, the start of a long text included; otherwise it says that it needs an update", () => fixture(async f => {
  await useModel(f);
  for (const older of ["mixed", "ready", "missing"] as const) {
    const chat = await newChat(f), page = await openChat(f, phone, chat);
    try {
      await page.getByTestId("dictate").waitFor();
      await appSpeech(page, { older });
      await press(page, phone, "dictate");
      if (older === "missing") {
        await note(page).waitFor();
        await over(page);
        expect(await note(page).innerText()).toContain("更新");
        expect((await heard(page)).open).toBe(0);
        continue;
      }
      await listening(page); await live(page);
      expect((await heard(page)).calls.map(call => [call.action, call.language, call.mode])).toEqual([["status", "zh-CN", "mixed"], ["start", "zh-CN", older === "mixed" ? "mixed" : undefined]]);
      await say(page, "今天早上我去了公园，然后");
      // It hands over only the last words of a long text.
      await say(page, "去了公园，然后买了面包", "今天早上我去了公园，然后买了面包");
      await set(page, { final: "今天早上我去了公园，然后买了面包。" });
      await press(page, phone, "dictation-done");
      await over(page);
      expect((await seen(page)).words).toBe("今天早上我去了公园，然后买了面包。");
    } finally { await page.context().close(); }
  }
}, gates, only), 90_000);

test("STT-22 Talk is still there, in + on a phone, in the header of a wide window and in the menu of the held microphone, and names no languages either", () => fixture(async f => {
  await useModel(f);
  for (const look of looks) {
    const chat = await newChat(f), page = await openChat(f, look, chat);
    try {
      await page.getByTestId("dictate").waitFor();
      await appSpeech(page, { platform: look.phone ? "ios" : "macos" });
      if (look.phone) { await page.getByTestId("attach").tap(); await page.getByTestId("plus-talk").tap(); } else await page.getByTestId("chat-talk").click();
      await page.getByTestId("talk-start").waitFor();
      const text = await page.getByTestId("talk-strip").innerText();
      expect(text).not.toMatch(/普通话|英语|Mandarin|English/);
      expect(text).toMatch(look.phone ? /不会离开/ : /stays on/);
      await press(page, look, "talk-start");
      await page.getByTestId("talk-finish").waitFor();
      await set(page, { words: "Look it up", final: "Look it up." });
      await page.getByTestId("talk-strip").filter({ hasText: "Look it up" }).waitFor();
      await press(page, look, "talk-finish");
      await page.getByTestId("talk-words").waitFor();
      expect(await page.getByTestId("talk-words").inputValue()).toBe("Look it up.");
      expect((await seen(page)).words).toBe("");
      expect((await heard(page)).open).toBe(0);
    } finally { await page.context().close(); }
  }
}, gates, only), 60_000);

test("STT-23 when something else writes into the box, it is left alone", () => inApp(desktop, async (_f, { page }) => {
  await press(page, desktop, "dictate");
  await listening(page);
  await say(page, "spoken words");
  await field(page).evaluate(node => { (node as HTMLTextAreaElement).value = "A saved message"; node.dispatchEvent(new Event("input")); });
  await set(page, { words: "spoken words and more" });
  await over(page);
  await page.waitForTimeout(300);
  expect((await seen(page)).words).toBe("A saved message");
  expect((await heard(page)).open).toBe(0);
}), 60_000);

test("STT-26 it can be used from the keyboard and is named for a screen reader", () => inApp(desktop, async (_f, { page }) => {
  await page.getByTestId("dictate").focus();
  await page.keyboard.press("Enter");
  await listening(page); await live(page);
  expect(await page.getByTestId("dictation-cancel").getAttribute("aria-label")).toBe("Cancel");
  expect(await page.getByTestId("dictation-done").getAttribute("aria-label")).toBe("Done");
  expect(await unnamed(page, '[data-testid="composer"]')).toEqual([]);
  expect(await page.getByTestId("dictation-status").innerText()).toBe("Listening…");
  expect((await seen(page)).focus).toBe("dictation-done");
  // On × Return is ×.
  await page.getByTestId("dictation-cancel").focus();
  await say(page, "gone again");
  await page.keyboard.press("Enter");
  await over(page);
  expect(await seen(page)).toMatchObject({ words: "", focus: "dictate" });
  await page.keyboard.press("Enter");
  await listening(page);
  await say(page, "kept");
  expect((await seen(page)).words).toBe("kept");
  await page.keyboard.press("Enter");
  await over(page);
  expect(await seen(page)).toMatchObject({ words: "kept", focus: "composer-input" });
}), 60_000);

test.if(process.platform === "darwin")("STT-30–36 the apps: which language, one text out of recognizers that stop or start over, two languages at once, and the next recognizer when one can't start", async () => {
  const work = await mkdtemp(join(tmpdir(), "spoken-"));
  try {
    const tool = join(work, "check"), shared = (name: string) => join(ROOT, "apps/native/Shared", name);
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-parse-as-library", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`,
      "-module-cache-path", join(work, "modules"), shared("SpokenWords.swift"), shared("Dictation.swift"), join(import.meta.dir, "fixtures/spoken-words.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const child = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" }), device = { state: "listening", device: true };
    expect(await new Response(child.stdout).json()).toEqual({
      match: ["fr-FR", "fr-CA", "fr-FR", "fr-FR", "zh-CN", "zh-TW", "zh-CN", "zh-HK", "zh-HK", "en-US", "en-US", "es-419", "es-ES", "nb-NO", "ar-SA", "hi-IN", "hi-Latn", "none", "none", "none"],
      // The keyboard's, then the system's. A second one only if one of the two is written in Latin letters and the other isn't.
      wanted: [["zh-CN", "en-US"], ["en-US", "zh-CN"], ["fr-FR"], ["ja-JP"], ["de-DE", "ru-RU"], ["ja-JP"], ["de-DE"], []],
      mine: [["en-US", "zh-CN", "en-GB", "fr-FR"], ["en-US", "ja-JP"]],
      joined: ["Buy milk and bread", "买牛奶和面包", "打开 Settings", "One. Two", "Line\nnext", "word", "word"],
      utterances: ["Call the dentist And buy milk", "Call the dentist tomorrow Buy milk", "Ice cream is good", "Call the dentist and buy milk", "我想吃饭我们走吧", "Call"],
      long: [2, true, true, "The first part", "The first part and the second."],
      loud: [true, 2, true, "Without a pause"],
      unlimited: [1, false],
      restarted: [3, "Before the pause after it"],
      failing: ["failed", 3, "Kept", "offline", "Half a sentence", "Half a sentence"],
      finishing: ["As far as it got", true],
      pair: [true, 60, true, true],
      engines: {
        answers: [{ ...device, languages: ["zh-CN", "en-US"] }, { state: "listening", device: false, languages: ["zh-CN"] }, { state: "denied", device: false, languages: ["zh-CN"] }, { state: "offline", device: false, languages: ["zh-CN"] },
          { ...device, languages: ["ja-JP"] }, { ...device, languages: ["zh-CN", "en-US"] }],
        // iOS is asked only when Apple's own computers are needed.
        asked: [0, 3],
        tried: ["zh-CN+en-US", "zh-CN+en-US", "zh-CN", "zh-CN+en-US", "zh-CN+en-US", "zh-CN", "zh-CN+en-US", "ja-JP", "zh-CN+en-US"],
        words: ["Device", "Device.", "refused"], info: ["ja-JP", ["en-US", "zh-CN", "ja-JP"], 21, true],
      },
    });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 180_000);

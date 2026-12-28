import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { lastUser, newChat, useModel } from "./fixtures/held-model";
import { appSpeech, browserSpeech, copied, desktop, does, heard, holdMicrophone, olderReplies, openChat, phone, seen, set, wave, type Look } from "./fixtures/speaking";

// Decision 0301: a tap on the microphone and the message box listens; the words appear in it as they are spoken, in any language; ✓ keeps them and × puts the box back (STT-01–STT-37).
const gates = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_PROMPT_CLARITY: "0", OPENOX_VOICE_INPUT: "1", OPENOX_VOICE_STEER: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_ROUTE_PIN: "1",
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
/** WebKit has Apple's names for the languages. */
const apple = (name: string) => name.replace("English (US)", "English (United States)");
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
  await page.waitForTimeout(250);
  const { cancel, done } = await seen(page);
  for (const button of [cancel!, done!]) expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(look.phone ? 40 : 32);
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
  await page.waitForTimeout(1800);
  // The newest are on the right; the loud ones move out on the left.
  const quiet = (await wave(page)).slice(-20);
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
  // The box takes a moment to grow.
  await page.waitForTimeout(300);
  const now = await seen(page);
  expect(now.box.height).toBeGreaterThan(idle.box.height + 60);
  expect(now.card).toBe(look.phone);
  expect(await field(page).evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(2);
  // Under the words, the waveform has the row to itself; on a desktop it stays with the buttons.
  if (look.phone) { expect(now.wave!.width).toBeGreaterThan(200); expect(now.wave!.y).toBeGreaterThan(now.text!.y); }
  expect(Math.abs(now.wave!.y - now.done!.y)).toBeLessThanOrEqual(2);
  await shot(page, `stt03-long-${look.name}`);
}), 60_000);

test("STT-03b a guess that the recognizer takes back is gone again, and what follows stands where it stood", () => inApp(desktop, async (_f, { page }) => {
  await field(page).fill("Buy milk today");
  await field(page).evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(4, 8));
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "the", "Buy the today");
  await say(page, "", "Buy milk today");
  await say(page, "bread", "Buy bread today");
  await press(page, desktop, "dictation-done"); await over(page);
  expect(await seen(page)).toMatchObject({ words: "Buy bread today", caret: [9, 9] });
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

test("STT-04b what is said right before ✓ is recognized too, also by an app that lags behind", () => inApp(phone, async (_f, { page }) => {
  await set(page, { holdMic: true, lag: 250 });
  await press(page, phone, "dictate");
  await page.waitForTimeout(400); await does(page, "letMic");
  await live(page); await say(page, "好");
  await page.waitForTimeout(600);
  await press(page, phone, "dictation-done");
  await over(page);
  const { pieces, finishedAfter } = await heard(page);
  // The piece that wasn't full yet is there when the last words are asked for.
  expect([pieces.length, pieces.at(-1)![2]! < 2048]).toEqual([finishedAfter!, true]);
}), 60_000);

for (const look of looks) test(`STT-05 ✓ keeps the words to be edited and sends nothing; they are sent with Send (${look.name})`, () => inApp(look, async (f, { page, model }) => {
  const zh = look.phone, words = zh ? "帮我订两张票" : "book two tickets", whole = zh ? "帮我订两张票。" : "Book two tickets.";
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await press(page, look, "dictate");
  await listening(page); await live(page);
  await say(page, words);
  await set(page, { final: whole, slow: 700 });
  // Someone has clicked on the page meanwhile.
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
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
  // On a computer one goes on typing. A phone's keyboard comes when it's asked for.
  expect(now.focus).toBe(zh ? "" : "composer-input");
  if (zh) { await field(page).focus(); await page.keyboard.press("End"); }
  await page.keyboard.type(zh ? "靠窗。" : " By the window.");
  await shot(page, `stt05-kept-${look.name}`);
  await press(page, look, "send");
  const sent = whole + (zh ? "靠窗。" : " By the window.");
  await page.getByTestId("user-message").filter({ hasText: sent }).waitFor({ timeout: 5000 });
  expect((await f.until(async () => model.requests.map(lastUser), requests => requests.includes(sent)))).toContain(sent);
}), 60_000);

test("STT-05c after ✓ one can type on at once, or leave: the last words still come, and stand before what was typed", () => inApp(desktop, async (f, { page, chat, model }) => {
  const other = await newChat(f);
  await field(page).focus();
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "book two");
  await set(page, { final: "Book two tickets.", slow: 700 });
  // Return is held a little too long, which is no second Return.
  await page.keyboard.down("Enter"); await page.keyboard.down("Enter");
  await page.waitForTimeout(100);
  await page.keyboard.up("Enter");
  await page.keyboard.type(" Thanks!");
  await over(page);
  expect((await seen(page)).words).toBe("Book two tickets. Thanks!");
  await set(page, { words: "", final: undefined, slow: 0 });
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "Bye", "Book two tickets. Thanks! Bye");
  await page.keyboard.down("Enter");
  await over(page);
  for (let repeat = 0; repeat < 3; repeat++) { await page.keyboard.down("Enter"); await page.waitForTimeout(40); }
  await page.keyboard.up("Enter");
  expect([(await seen(page)).words, model.requests.length]).toEqual(["Book two tickets. Thanks! Bye", 0]);
  await set(page, { words: "" });
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "for now", "Book two tickets. Thanks! Bye for now");
  await set(page, { final: "for now, friends.", slow: 700 });
  await press(page, desktop, "dictation-done");
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, other);
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === "");
  await page.waitForTimeout(900);
  expect((await seen(page)).words).toBe("");
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === "Book two tickets. Thanks! Bye for now, friends.");
  // Typed in front of them: they stay as they are, and what was still missing comes after them, though the last words are written a little differently.
  await field(page).fill("");
  await set(page, { words: "", final: undefined, slow: 0 });
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "look at this");
  await set(page, { final: "Look at this plan.", slow: 700 });
  await press(page, desktop, "dictation-done");
  await field(page).evaluate(node => { (node as HTMLTextAreaElement).setSelectionRange(0, 0); }); await page.keyboard.type("Hi, ");
  await over(page);
  expect((await seen(page)).words).toBe("Hi, look at this plan.");
}), 60_000);

test("STT-05d ✓ closes the microphone at once, also while the Host hasn't said yet who recognizes", () => inApp(phone, async (_f, { page }) => {
  let answer = () => {};
  await page.route("**/api/media/transcriptions?*", route => route.fulfill({ json: { text: "说完了。" } }));
  await set(page, { final: "说完了。" });
  for (const engine of ["auto", "gemini"]) {
    await page.evaluate(() => localStorage.removeItem("ox.dictation-engine"));
    await page.route("**/api/media/dictation?*", async route => { await new Promise<void>(resolve => { answer = resolve; }); await route.fulfill({ json: { engine } }); });
    await press(page, phone, "dictate");
    await listening(page); await page.waitForTimeout(700);
    await press(page, phone, "dictation-done");
    await page.waitForTimeout(600);
    expect([engine, (await heard(page)).open]).toEqual([engine, 0]);
    answer();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === "说完了。", undefined, { timeout: 5000 });
    await over(page);
    await field(page).fill("");
    await page.unroute("**/api/media/dictation?*");
  }
}), 60_000);

test("STT-05b when the last words never come, ✓ ends it after a few seconds with the words that are there", () => inApp(phone, async (_f, { page }) => {
  await press(page, phone, "dictate");
  await listening(page);
  await say(page, "明早八点出发");
  await set(page, { slow: 60_000 });
  await press(page, phone, "dictation-done");
  await page.getByTestId("dictation-cancel").waitFor({ state: "detached", timeout: 9000 });
  expect((await seen(page)).words).toBe("明早八点出发");
  expect((await heard(page)).open).toBe(0);
  // The app hears that nobody waits any more.
  const { calls } = await heard(page);
  expect(calls.filter(call => call.action === "cancel").map(call => call.id)).toEqual(calls.filter(call => call.action === "listen").map(call => call.id));
}), 60_000);

for (const look of looks) test(`STT-06 × and Escape put the box back exactly as it was: its words, the cursor and its shape (${look.name})`, () => inApp(look, async (_f, { page, chat, model }) => {
  const draft = look.phone ? "买牛奶\n买面包" : "Buy milk\nBuy bread";
  await field(page).fill(draft);
  await field(page).evaluate(node => (node as HTMLTextAreaElement).setSelectionRange(3, 5));
  // The box has taken its shape for two lines.
  await page.waitForTimeout(300);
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
    await page.waitForTimeout(250);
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

test("STT-06b a short draft that became a card with the words is a single row again after ×; one that was a card already stays one", () => inApp(phone, async (_f, { page }) => {
  await field(page).fill("买牛奶回家");
  await page.waitForTimeout(300);
  const before = await seen(page);
  expect(before.card).toBe(false);
  await press(page, phone, "dictate");
  await listening(page);
  await set(page, { words: "顺便再买一些面包鸡蛋和水果" });
  await page.waitForFunction(() => document.querySelector('[data-testid="composer"]')!.hasAttribute("data-expanded"));
  await press(page, phone, "dictation-cancel");
  await over(page);
  await page.waitForTimeout(300);
  expect(await seen(page)).toMatchObject({ words: "买牛奶回家", card: false, box: before.box });
  // It has been longer, and keeps the shape it had then.
  await field(page).fill("买牛奶回家，顺便再买一些面包鸡蛋和水果，晚上做饭");
  await page.waitForFunction(() => document.querySelector('[data-testid="composer"]')!.hasAttribute("data-expanded"));
  await field(page).fill("买牛奶回家");
  await page.waitForTimeout(300);
  const card = await seen(page);
  expect(card.card).toBe(true);
  await press(page, phone, "dictate");
  await listening(page);
  await say(page, "再买面包", "买牛奶回家再买面包");
  await press(page, phone, "dictation-cancel");
  await over(page);
  await page.waitForTimeout(300);
  expect(await seen(page)).toMatchObject({ words: "买牛奶回家", card: true, box: card.box });
}), 60_000);

test("STT-06c × before the microphone has opened closes it as soon as it does", () => inApp(phone, async (_f, { page }) => {
  await set(page, { holdMic: true });
  await press(page, phone, "dictate");
  await listening(page);
  await press(page, phone, "dictation-cancel");
  await over(page);
  await does(page, "letMic");
  await page.waitForTimeout(300);
  expect([(await heard(page)).open, (await heard(page)).pieces.length, await note(page).count()]).toEqual([0, 0, 0]);
}), 60_000);

test("STT-06d speaking into a message that is being edited and then leaving doesn't touch the chat's own draft", () => inApp(desktop, async (f, { page, chat }) => {
  const other = await newChat(f);
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Old words" });
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  await field(page).fill("My draft");
  // Once with the words in the box, once with ✓ and words that come only after it was left.
  for (const late of [false, true]) {
    const mine = page.locator(".turn.user").filter({ hasText: "Old words" }).last();
    await mine.hover(); await mine.getByTestId("message-more").click(); await page.getByTestId("edit-message").click();
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === "Old words");
    await set(page, { words: "", ...late ? { final: "and new ones", slow: 600 } : {} });
    await press(page, desktop, "dictate");
    await listening(page); await live(page);
    if (late) await press(page, desktop, "dictation-done"); else await say(page, "and new ones", "Old words and new ones");
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, other);
    await over(page);
    await page.waitForTimeout(late ? 900 : 300);
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
    await page.waitForFunction(() => !!document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value);
    expect((await seen(page)).words).toBe("My draft");
  }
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
  await page.keyboard.type(look.phone ? "！" : "!");
  await over(page);
  await set(page, { words: "Something else entirely" });
  await page.waitForTimeout(400);
  expect((await seen(page)).words).toBe(words + (look.phone ? "！" : "!"));
  expect((await heard(page)).open).toBe(0);
  await set(page, { words: "" });
  await press(page, look, "dictate");
  await listening(page);
  await say(page, look.phone ? "别迟到" : "then", look.phone ? "明天下午开会！别迟到" : "Meeting tomorrow! then");
  if (look.phone) await field(page).tap(); else await field(page).click();
  await over(page);
  expect((await seen(page)).words).toBe(look.phone ? "明天下午开会！别迟到" : "Meeting tomorrow! then");
  expect(await note(page).count()).toBe(0);
}), 60_000);

test("STT-08c words that are still coming in one after the other are all there at once when it ends", () => inApp(phone, async (_f, { page }) => {
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  const whole = "please remember to call the dentist and to buy milk bread and apples on the way home";
  await page.evaluate(words => new Promise<void>(resolve => {
    const field = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
    Reflect.get(window, "__heard").words = words;
    const watch = setInterval(() => { if (field.value && field.value.length < words.length) { clearInterval(watch); window.dispatchEvent(new Event("pagehide")); resolve(); } }, 4);
  }), whole);
  await over(page);
  expect((await seen(page)).words).toBe(whole);
}), 60_000);

test("STT-08d a letter typed while the words are still coming in stands after them", () => inApp(desktop, async (_f, { page }) => {
  await field(page).focus();
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  const whole = "please remember to call the dentist and to buy milk bread and apples on the way home";
  await set(page, { words: whole });
  await page.waitForFunction(words => { const value = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value; return !!value && value.length < words.length; }, whole, { polling: 5 });
  await page.keyboard.type("!");
  await over(page);
  await page.waitForTimeout(150);
  expect((await seen(page)).words).toBe(`${whole}!`);
  expect((await seen(page)).caret).toEqual([whole.length + 1, whole.length + 1]);
  // The same right after ✓, while the last words are still on their way.
  await field(page).fill("");
  const long = Array.from({ length: 6 }, () => whole).join(" and ");
  await set(page, { words: "", final: `${long}.`, slow: 1_200 });
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await set(page, { words: long });
  await page.waitForFunction(words => { const value = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value; return !!value && value.length < words.length; }, long, { polling: 5 });
  await page.keyboard.press("Enter");
  await page.keyboard.type(" Thanks a lot!", { delay: 25 });
  await over(page);
  expect((await seen(page)).words).toBe(`${long}. Thanks a lot!`);
  // A letter that is deleted is gone, and what wasn't there yet still comes.
  for (const done of [false, true]) {
    const all = done ? `${long}.` : long;
    await field(page).fill("");
    await set(page, { words: "", final: all, slow: done ? 900 : 0 });
    await press(page, desktop, "dictate");
    await listening(page); await live(page);
    await set(page, { words: long });
    await page.waitForFunction(words => { const value = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value; return !!value && value.length < words.length; }, long, { polling: 5 });
    if (done) await page.keyboard.press("Enter");
    await page.keyboard.press("Backspace");
    await over(page); await page.waitForTimeout(200);
    const value = (await seen(page)).words, at = [...all].findIndex((letter, index) => letter !== value[index]);
    expect([done, value]).toEqual([done, all.slice(0, at) + all.slice(at + 1)]);
  }
}), 60_000);

test("STT-08b letters that are still being composed aren't lost when the microphone is tapped", () => inApp(desktop, async (_f, { page }) => {
  if (process.env.OX_ENGINE === "webkit") return;
  await field(page).focus();
  const keyboard = await page.context().newCDPSession(page);
  await keyboard.send("Input.imeSetComposition", { text: "ni hao", selectionStart: 6, selectionEnd: 6 });
  await page.evaluate(() => document.addEventListener("compositionend", () => Reflect.set(window, "__settled", true)));
  await press(page, desktop, "dictate");
  await listening(page);
  // The input method has let go of them, so it can't put something else in their place later.
  expect(await page.evaluate(() => Reflect.get(window, "__settled"))).toBe(true);
  await say(page, "明天见", "ni hao 明天见");
  await press(page, desktop, "dictation-done");
  await over(page);
  expect((await seen(page)).words).toBe("ni hao 明天见");
}), 60_000);

test("STT-09 someone who is typing keeps the phone's keyboard, from the tap to ×", () => inApp(phone, async (_f, { page }) => {
  await field(page).tap();
  await page.keyboard.type("Draft");
  await page.evaluate(() => { Reflect.set(window, "__left", 0); document.querySelector('[data-testid="composer-input"]')!.addEventListener("blur", () => Reflect.set(window, "__left", Reflect.get(window, "__left") + 1)); });
  await press(page, phone, "dictate");
  await listening(page);
  await say(page, "明天", "Draft 明天");
  await press(page, phone, "dictation-cancel");
  await over(page);
  expect([(await seen(page)).focus, (await seen(page)).words, await page.evaluate(() => Reflect.get(window, "__left"))]).toEqual(["composer-input", "Draft", 0]);
}), 60_000);

for (const look of looks) test(`STT-10 holding the microphone, or a right-click, offers the languages, Talk and the settings, and doesn't listen; the choice stays (${look.name})`, () => inApp(look, async (_f, { page }) => {
  const zh = look.phone, hold = () => holdMicrophone(page, look.phone);
  await hold();
  const menu = page.getByRole("menu");
  await menu.waitFor();
  expect((await menu.locator("button").allInnerTexts()).map(text => apple(text.split("\n")[0]!))).toEqual(zh ? ["自动", "中文（普通话）", "英语（美国）", "语音对话", "更多语言和设置"] : ["Automatic", "Chinese (Mandarin)", "English (United States)", "Talk", "More languages and settings"]);
  expect(await page.getByTestId("speech-auto").getAttribute("aria-checked")).toBe("true");
  expect(await menu.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().top + 1; })).toBe(true);
  await menu.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished.then(() => true))));
  await shot(page, `stt10-menu-${look.name}`);
  expect((await heard(page)).asked).toBe(0);
  await press(page, look, "speech-en-US");
  expect(await asked(page, "choose")).toEqual([{ action: "choose", language: "en-US" }]);
  expect((await heard(page)).asked).toBe(0);
  // On a phone the keyboard makes room for a menu; whoever was typing goes on afterwards.
  if (look.phone) {
    await field(page).focus();
    await hold();
    await press(page, look, "speech-en-US");
    expect((await seen(page)).focus).toBe("composer-input");
  }
  await hold();
  await page.locator('[data-testid="speech-en-US"][aria-checked="true"]').waitFor();
  expect(await page.getByTestId("speech-auto").getAttribute("aria-checked")).toBe("false");
  await press(page, look, "voice-settings");
  await page.getByTestId("voice-language").waitFor();
  expect(await page.getByTestId("voice-language").inputValue()).toBe("en-US");
}), 60_000);

/** WebKit before iOS 18.4 and macOS 15.4: a field that gets a cursor gets the focus with it. */
const cursorFocuses = (page: Page) => page.evaluate(() => {
  const real = HTMLTextAreaElement.prototype.setSelectionRange;
  HTMLTextAreaElement.prototype.setSelectionRange = function (...at) { this.focus(); real.apply(this, at); };
});

test("STT-09b a phone's keyboard that is closed stays closed, also where setting the cursor would open it, and the next words still go to the right place", () => inApp(phone, async (_f, { page }) => {
  await field(page).fill("买牛奶和面包");
  await field(page).evaluate(node => { (node as HTMLTextAreaElement).setSelectionRange(3, 3); (node as HTMLTextAreaElement).blur(); });
  await cursorFocuses(page);
  const focused: string[] = [];
  const look = async () => { focused.push((await seen(page)).focus); };
  for (const [words, whole] of [["两盒", "买牛奶两盒和面包"], ["热的", "买牛奶两盒热的和面包"]] as const) {
    await set(page, { words: "" });
    await press(page, phone, "dictate");
    await listening(page); await live(page); await look();
    await say(page, words, whole); await look();
    await press(page, phone, "dictation-done"); await over(page); await look();
  }
  await press(page, phone, "dictate");
  await listening(page); await press(page, phone, "dictation-cancel"); await over(page); await look();
  expect([(await seen(page)).words, [...new Set(focused)]]).toEqual(["买牛奶两盒热的和面包", [""]]);
  // Whoever has put the cursor somewhere else since means that place.
  await field(page).evaluate(node => { (node as HTMLTextAreaElement).focus(); (node as HTMLTextAreaElement).setSelectionRange(0, 0); (node as HTMLTextAreaElement).blur(); });
  await set(page, { words: "" });
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await say(page, "明天", "明天买牛奶两盒热的和面包");
}), 60_000);

test("STT-10b with a mouse, holding the button down offers them too", () => inApp(desktop, async (_f, { page }) => {
  const mic = (await page.getByTestId("dictate").boundingBox())!;
  await page.mouse.move(mic.x + mic.width / 2, mic.y + mic.height / 2);
  await page.mouse.down();
  await page.getByRole("menu").waitFor({ timeout: 3000 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await page.getByRole("menu").count()).toBe(1);
  expect((await heard(page)).asked).toBe(0);
  await page.keyboard.press("Escape");
  // The next click is an ordinary one.
  await press(page, desktop, "dictate");
  await listening(page);
}), 60_000);

for (const look of looks) test(`STT-11 Settings lists every language the device recognizes, says what the microphone does, and names no two languages as the only ones (${look.name})`, () => inApp(look, async (_f, { page }) => {
  await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
  const choice = page.getByTestId("voice-language"), zh = look.phone;
  await choice.waitFor();
  expect((await choice.locator("option").allInnerTexts()).map(apple).sort()).toEqual((zh ? ["自动", "阿拉伯语（沙特阿拉伯）", "英语（美国）", "法语（法国）", "日语（日本）", "中文（普通话）"]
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

const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  document.dispatchEvent(new Event("visibilitychange"));
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
});

test("STT-12b the system's permission questions make the app inactive for a moment, and the page hears of it late: that doesn't end what they are asked for", () => inApp(phone, async (_f, { page }) => {
  await set(page, { holdMic: true, holdListen: true });
  const away = () => page.evaluate(() => { window.dispatchEvent(new Event("openox-background")); });
  await press(page, phone, "dictate");
  await listening(page);
  await away();
  await does(page, "letMic");
  await page.waitForFunction(() => !!Reflect.get(window, "__heard").letListen);
  await away();
  await does(page, "letListen");
  await away();
  await say(page, "现在可以了");
  await away();
  await say(page, "现在可以了，接着说");
  // The app is left.
  await hide(page);
  await over(page);
  expect(await seen(page)).toMatchObject({ words: "现在可以了，接着说" });
  expect((await heard(page)).open).toBe(0);
}), 60_000);

for (const look of looks) test(`STT-13 a call, another app or a recognizer that stops doesn't take the words away, and it never listens again by itself (${look.name})`, () => inApp(look, async (_f, { page, model }) => {
  const zh = look.phone, cases: [string, (page: Page) => Promise<unknown>, boolean][] = [
    ["a call", page => does(page, "lose"), true],
    ["a call that only silences it", page => does(page, "mute"), true],
    ["the recognizer", page => set(page, { problem: "failed" }), true],
    ["the connection", page => set(page, { problem: "offline" }), true],
    ["the app's own error", page => set(page, { fail: true }), true],
    ["the app left", hide, false],
    ["the page closed", page => page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); }), false],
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
    if (told) { await note(page).first().waitFor({ timeout: 3000 }); const said = await note(page).first().innerText(); expect(said).toMatch(zh ? /都还在/ : /kept/); expect(/网络断了|connection was lost/.test(said)).toBe(name === "the connection"); }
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

test("STT-13b headphones that come or go silence the microphone for a moment: it goes on", () => inApp(phone, async (_f, { page }) => {
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await does(page, "mute"); await page.waitForTimeout(400); await does(page, "mute", "unmute");
  await page.waitForTimeout(1300);
  await say(page, "还在听");
  expect((await heard(page)).open).toBe(1);
}), 60_000);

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
  // Whatever else takes the box away: without it there is no way to stop, so the microphone closes too.
  await set(page, { words: "" });
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await page.evaluate(() => document.querySelector('[data-testid="composer"]')!.remove());
  await page.waitForTimeout(400);
  expect((await heard(page)).open).toBe(0);
}), 60_000);

test("STT-13c opening Settings ends it and keeps the words", () => inApp(desktop, async (_f, { page }) => {
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "Remember this");
  await page.evaluate(() => { location.hash = "#/settings/voice"; });
  await page.locator("dialog[open]").waitFor();
  await over(page);
  expect([(await seen(page)).words, (await heard(page)).open]).toEqual(["Remember this", 0]);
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
  // Someone who says something every fifty seconds.
  for (let time = 1; time <= 5; time++) {
    await page.clock.fastForward(50_000);
    expect(await page.getByTestId("dictation-cancel").count()).toBe(1);
    await say(page, `第一句${"又说了".repeat(time)}`);
  }
  await page.clock.fastForward(40_000);
  expect(await page.getByTestId("dictation-cancel").count()).toBe(1);
  await page.clock.fastForward(12_000);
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

test("STT-16b a Return meant for ✓, just after it ended by itself, doesn't send the message", () => inApp(desktop, async (_f, { page, model }) => {
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "not ready yet");
  await set(page, { problem: "failed" });
  await over(page);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  expect([(await seen(page)).words, model.requests.length]).toEqual(["not ready yet", 0]);
  await page.waitForTimeout(1_300);
  await page.keyboard.press("Enter");
  await page.getByTestId("user-message").filter({ hasText: "not ready yet" }).waitFor({ timeout: 5000 });
}), 60_000);

test("STT-16c the same with a service, whose words come long after it ended by itself", () => inApp(desktop, async (f, { page, model }) => {
  let answer = () => {};
  const uploads = await service(page, async () => { await new Promise<void>(resolve => { answer = resolve; }); return { text: "Not ready yet." }; });
  await page.clock.install();
  await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700);
  await does(page, "loud", 0); await page.waitForTimeout(300);
  await page.clock.fastForward(61_000);
  expect(await f.until(async () => uploads.length, count => count === 1)).toBe(1);
  await page.clock.fastForward(3_000);
  answer(); await text(page, "Not ready yet."); await over(page);
  await page.keyboard.press("Enter"); await page.waitForTimeout(300);
  expect([(await seen(page)).words, model.requests.length]).toEqual(["Not ready yet.", 0]);
}), 60_000);

test("STT-17 the Host decides who recognizes; when it can't be asked, what it said last time counts, and without that one line says so. Nothing hangs", () => inApp(phone, async (_f, { page }) => {
  // iOS 17.0 doesn't have this yet.
  await page.evaluate(() => { Reflect.set(AbortSignal, "any", undefined); });
  for (const answer of [(route: { abort(): Promise<void> }) => route.abort(), () => {}]) {
    await page.route("**/api/media/dictation?*", answer as any);
    await press(page, phone, "dictate");
    await note(page).waitFor({ timeout: 12_000 });
    await over(page);
    expect([await note(page).innerText(), (await heard(page)).open]).toEqual(["暂时无法确认语音输入设置，请重试或直接打字。", 0]);
    await page.unroute("**/api/media/dictation?*");
  }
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

test("STT-17b the Host is away: a message can still be spoken, as it can be typed", () => inApp(phone, async (f, { page }) => {
  // The Host has said who recognizes.
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await press(page, phone, "dictation-cancel"); await over(page);
  await f.restart(async () => {
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-host-away"), undefined, { timeout: 20_000 });
    expect(await page.getByTestId("dictate").evaluate(node => getComputedStyle(node).opacity)).toBe("1");
    await press(page, phone, "dictate");
    await listening(page);
    await say(page, "等电脑回来再发");
    await press(page, phone, "dictation-done");
    await over(page);
    expect((await seen(page)).words).toBe("等电脑回来再发");
  });
}), 90_000);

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

/** A service that takes recordings; how large each was is in `__sizes`. */
const service = async (page: Page, answer: (upload: number) => Promise<object | undefined>) => {
  const uploads: string[] = [];
  await page.evaluate(() => {
    const real = window.fetch, sizes: number[] = [];
    Reflect.set(window, "__sizes", sizes);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => { if (init?.body instanceof Blob) sizes.push(init.body.size); return real(input, init); }) as typeof fetch;
  });
  await page.route("**/api/media/dictation?*", route => route.fulfill({ json: { engine: "gemini" } }));
  await page.route("**/api/media/transcriptions?*", async route => {
    uploads.push(route.request().url());
    const json = await answer(uploads.length).catch(() => undefined);
    await (json ? route.fulfill({ json }) : route.abort()).catch(() => {});
  });
  return uploads;
};
const text = (page: Page, value: string, timeout = 5000) => page.waitForFunction(want => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === want, value, { timeout });

test("STT-18b with a service, a tap into the box, typing, another chat, a call or leaving the app is as good as ✓: what was said isn't lost", () => inApp(phone, async (f, { page, chat }) => {
  const other = await newChat(f), uploads = await service(page, async upload => ({ text: `第${upload}段。` }));
  let whole = "", count = 0;
  const ways: [string, () => Promise<unknown>][] = [["a tap", () => field(page).tap()], ["typing", async () => { await field(page).evaluate(node => { (node as HTMLTextAreaElement).focus(); }); await page.keyboard.type("好"); }],
    ["a call", () => does(page, "lose")], ["leaving the app", () => hide(page)], ["another chat", () => page.evaluate(id => { location.hash = `#/c/${id}`; }, other)]];
  for (const [name, end] of ways) {
    await press(page, phone, "dictate");
    await listening(page); await page.waitForTimeout(700);
    await end();
    whole += `第${++count}段。${name === "typing" ? "好" : ""}`;
    if (name === "another chat") { await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === ""); await page.waitForTimeout(500); await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat); }
    await text(page, whole);
    await over(page);
    expect([name, uploads.length, (await heard(page)).open]).toEqual([name, count, 0]);
  }
}), 90_000);

test("STT-18c after ✓ the microphone is closed while a service writes, and one can go on typing or leave; × stops it", () => inApp(desktop, async (f, { page, chat }) => {
  let answer = () => {};
  const other = await newChat(f), uploads = await service(page, async upload => { await new Promise<void>(resolve => { answer = resolve; }); return { text: `Part ${upload}.` }; });
  const spoken = async () => { const before = uploads.length; await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, desktop, "dictation-done"); expect(await f.until(async () => uploads.length, count => count > before)).toBe(before + 1); };
  await field(page).fill("Hello"); await field(page).focus();
  await spoken();
  expect((await heard(page)).open).toBe(0);
  await field(page).click(); await page.keyboard.press("End"); await page.keyboard.type(" Greetings");
  await page.waitForTimeout(200);
  expect(await page.getByTestId("dictation-cancel").count()).toBe(1);
  answer();
  await text(page, "Hello Part 1. Greetings"); await over(page);
  await spoken();
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, other);
  await text(page, "");
  // The other chat's microphone is free meanwhile.
  await press(page, desktop, "dictate"); await listening(page); await press(page, desktop, "dictation-cancel"); await over(page);
  answer(); await page.waitForTimeout(300);
  expect((await seen(page)).words).toBe("");
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
  await text(page, "Hello Part 1. Greetings Part 2.");
  await spoken();
  const stopped = page.waitForEvent("requestfailed", { predicate: request => request.url().includes("/api/media/transcriptions"), timeout: 5_000 });
  await press(page, desktop, "dictation-cancel"); await over(page);
  await stopped;
  answer(); await page.waitForTimeout(300);
  expect((await seen(page)).words).toBe("Hello Part 1. Greetings Part 2.");
  // What was typed since ✓ stays then.
  await spoken();
  await field(page).click(); await page.keyboard.press("End"); await page.keyboard.type(" Bye");
  await press(page, desktop, "dictation-cancel"); await over(page);
  answer(); await page.waitForTimeout(300);
  expect((await seen(page)).words).toBe("Hello Part 1. Greetings Part 2. Bye");
}), 90_000);

test("STT-18d a recording that couldn't be sent is kept for another try; without the Host it says at once that the service needs it", () => inApp(phone, async (f, { page }) => {
  const uploads = await service(page, async upload => upload === 1 ? undefined : { text: "都还在。" });
  await press(page, phone, "dictate");
  await listening(page); await page.waitForTimeout(700);
  await press(page, phone, "dictation-done");
  await over(page);
  await note(page).filter({ hasText: "没能发出去" }).waitFor({ timeout: 4000 });
  await page.locator(".toast button").filter({ hasText: "重试" }).tap();
  await text(page, "都还在。");
  const sizes = await page.evaluate(() => Reflect.get(window, "__sizes") as number[]);
  expect([uploads.length, sizes[0]! > 500, sizes[1]]).toEqual([2, true, sizes[0]!]);
  await page.unroute("**/api/media/dictation?*"); await page.unroute("**/api/media/transcriptions?*");
  await f.restart(async () => {
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-host-away"), undefined, { timeout: 20_000 });
    await press(page, phone, "dictate");
    await note(page).filter({ hasText: "语音服务" }).waitFor({ timeout: 4000 });
    await over(page);
    expect([(await heard(page)).open, (await seen(page)).words]).toEqual([0, "都还在。"]);
  });
}), 90_000);

test("STT-18e once a service is known, it is recorded from the tap on, however long the Host takes to say so again", () => inApp(phone, async (_f, { page }) => {
  let answer = () => {};
  const uploads = await service(page, async () => ({ text: "好。" }));
  await press(page, phone, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, phone, "dictation-done"); await over(page);
  await page.unroute("**/api/media/dictation?*");
  await page.route("**/api/media/dictation?*", async route => { await new Promise<void>(resolve => { answer = resolve; }); await route.fulfill({ json: { engine: "gemini" } }); });
  const recorders = await page.evaluate(() => { const Real = MediaRecorder; Reflect.set(window, "__recorders", 0); Reflect.set(window, "MediaRecorder", class extends Real { start(slice?: number) { Reflect.set(window, "__recorders", Reflect.get(window, "__recorders") + 1); super.start(slice); } }); return Reflect.get(window, "__recorders"); });
  expect(recorders).toBe(0);
  await press(page, phone, "dictate"); await listening(page);
  await page.waitForFunction(() => Reflect.get(window, "__recorders") === 1, undefined, { timeout: 900 });
  await page.waitForTimeout(400); answer();
  await press(page, phone, "dictation-done"); await over(page);
  expect(uploads).toHaveLength(2);
}), 60_000);

test("STT-18f an update of the page waits for words that are still being written down", () => inApp(phone, async (f, { page, chat }) => {
  let answer = () => {};
  const other = await newChat(f), uploads = await service(page, async () => { await new Promise<void>(resolve => { answer = resolve; }); return { text: "更新前说的话。" }; });
  await press(page, phone, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, phone, "dictation-done");
  expect(await f.until(async () => uploads.length, count => count === 1)).toBe(1);
  await page.evaluate(id => { Reflect.set(window, "__same", true); location.hash = `#/c/${id}`; }, other);
  await text(page, "");
  // The Host has a newer page from now on.
  await page.route(url => url.pathname.startsWith("/api/") && !["/api/events", "/api/media/transcriptions", "/api/media/dictation"].includes(url.pathname), async route => {
    try { const response = await route.fetch(); await route.fulfill({ response, headers: { ...response.headers(), "x-openox-web": "1111222233334444" } }); } catch {}
  });
  const look = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await look(); await page.waitForTimeout(1_500);
  expect(await page.evaluate(() => Reflect.get(window, "__same"))).toBe(true);
  const reloaded = page.waitForEvent("load", { timeout: 10_000 });
  answer(); await page.waitForTimeout(200); await look();
  await reloaded;
  await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
  await text(page, "更新前说的话。");
}, {}, { OPENOX_CLIENT_REFRESH: "1" }), 60_000);

for (const old of [false, true]) test(`STT-18g words that arrive while someone types somewhere else leave the cursor and the keys there${old ? ", also where setting a cursor moves the focus" : ""}`, () => inApp(desktop, async (f, { page, model }) => {
  let answer = () => {};
  const uploads = await service(page, async () => { await new Promise<void>(resolve => { answer = resolve; }); return { text: "From the service." }; });
  if (old) await cursorFocuses(page);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement).blur();
    const other = document.createElement("input"), keys: string[] = [];
    other.id = "elsewhere"; document.body.append(other); Reflect.set(window, "__keys", keys);
    other.addEventListener("keydown", event => { if (event.key.length > 1) keys.push(event.key); });
  });
  await press(page, desktop, "dictate"); await listening(page);
  // While it listens, and while the service writes, the other field has its own Escape and Return.
  await page.locator("#elsewhere").focus();
  await page.keyboard.type("An"); await page.keyboard.press("Escape"); await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  await press(page, desktop, "dictation-done");
  expect(await f.until(async () => uploads.length, count => count === 1)).toBe(1);
  await page.locator("#elsewhere").focus();
  await page.keyboard.type(" ans"); await page.keyboard.press("Escape"); await page.keyboard.press("Enter");
  answer(); await text(page, "From the service."); await over(page);
  await page.keyboard.type("wer"); await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  expect([await page.locator("#elsewhere").inputValue(), (await seen(page)).words, model.requests.length, await page.evaluate(() => Reflect.get(window, "__keys"))])
    .toEqual(["An answer", "From the service.", 0, ["Escape", "Enter", "Escape", "Enter", "Enter"]]);
}), 60_000);

test("STT-18h with a service, editing a message while it listens or writes loses nothing, and a box takes one recording at a time", () => inApp(desktop, async (f, { page, chat }) => {
  let answer = () => {};
  const other = await newChat(f), uploads = await service(page, async upload => { await new Promise<void>(resolve => { answer = resolve; }); return { text: `Part ${upload}.` }; });
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Old words" });
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  const edit = async () => {
    const mine = page.locator(".turn.user").filter({ hasText: "Old words" }).last();
    await mine.hover(); await mine.getByTestId("message-more").click(); await page.getByTestId("edit-message").click();
    await text(page, "Old words");
  };
  const sent = (count: number) => f.until(async () => uploads.length, value => value === count).then(value => expect(value).toBe(count));
  await field(page).fill("My draft");
  for (const [done, whole] of [[false, "My draft Part 1."], [true, "My draft Part 1. Part 2."]] as const) {
    await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700);
    if (done) await press(page, desktop, "dictation-done");
    await edit();
    await sent(done ? 2 : 1);
    // The box is there for the edit, and keeps only that.
    await over(page);
    answer(); await page.waitForTimeout(300);
    expect((await seen(page)).words).toBe("Old words");
    await page.getByTestId("editing-chip").click();
    await text(page, whole);
  }
  // Back in a chat whose words are still being written down, the microphone says so and offers to give them up.
  const tapped = async () => {
    await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, desktop, "dictation-done");
    await f.until(async () => uploads.length, count => count > 2);
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, other); await text(page, "");
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat); await text(page, "My draft Part 1. Part 2.");
    const before = (await heard(page)).asked;
    await press(page, desktop, "dictate");
    await note(page).filter({ hasText: "Transcribing" }).waitFor({ timeout: 4000 });
    expect([(await heard(page)).asked - before, await page.getByTestId("dictation-cancel").count()]).toEqual([0, 0]);
  };
  await tapped();
  await page.locator(".toast button").filter({ hasText: "Cancel" }).click();
  answer(); await page.waitForTimeout(300);
  expect((await seen(page)).words).toBe("My draft Part 1. Part 2.");
  await sent(3);
  await tapped(); await sent(4);
  answer(); await text(page, "My draft Part 1. Part 2. Part 4.");
  await press(page, desktop, "dictate"); await listening(page); await press(page, desktop, "dictation-cancel"); await over(page);
}), 90_000);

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
    await browserSpeech(page, { languages: ["zh-Hant-HK", "en-150"] });
    await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
    await page.getByTestId("voice-language").waitFor();
    expect(await page.getByTestId("voice-language").inputValue()).toBe("de-DE");
    expect(await page.getByTestId("voice-language").locator("option").count()).toBeGreaterThan(55);
    // One that isn't the browser's own is offered at the microphone too, once it is chosen.
    await page.getByTestId("voice-language").selectOption("ja-JP");
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
    await page.getByTestId("dictate").click({ button: "right" });
    await page.locator('[data-testid="speech-ja-JP"][aria-checked="true"]').waitFor();
    // The browser's own, by the names a recognizer has for them.
    for (const tag of ["zh-HK", "en-US"]) expect(await page.getByTestId(`speech-${tag}`).count()).toBe(1);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

for (const [device, mobile] of [["phone", true], ["tablet", false]] as const) test(`STT-19b on an Android ${device} the browser's recognizer gets the microphone to itself`, () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, phone, chat, { language: "en" });
  try {
    await page.getByTestId("dictate").waitFor();
    await browserSpeech(page, { languages: ["en-US"], mobile, platform: "Android" });
    await press(page, phone, "dictate");
    const question = page.getByTestId("speech-consent");
    await question.waitFor();
    // Whoever makes the browser gets it, and that isn't always Google or Apple.
    expect(await question.innerText()).toContain("Microsoft");
    await page.getByTestId("dialog-confirm").tap();
    await listening(page);
    await page.waitForFunction(() => Reflect.get(window, "__heard").starts.length === 1);
    expect((await heard(page)).asked).toBe(0);
    await does(page, "hear", "Hello there");
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === "Hello there");
    await page.waitForTimeout(100);
    expect(Math.max(...await wave(page))).toBeGreaterThan(0.2);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-20b with two languages an older app hands over the last words of each: a guess in the other one doesn't take the beginning away", () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, phone, chat);
  try {
    await page.getByTestId("dictate").waitFor();
    await appSpeech(page, { older: "mixed" });
    await press(page, phone, "dictate");
    await listening(page); await live(page);
    const first = "今天早上我先去了一趟银行，办完事以后去了公园，天气很好，人也不多，我走了一个小时，然后在湖边坐了一会儿";
    // A short text is there as a whole every time, so its beginning can still be put right.
    await say(page, "今天早上我现去了一趟"); await say(page, "今天早上我先去了一趟"); await say(page, first);
    // First a wrong guess, then a part that has nothing in common with what is there, then one that goes on.
    await set(page, { tail: ["june ten 天气很好，人也不多，我走了一个小时，然后在湖边坐了一会儿，还拍了照片", "june ten lake", "june ten 然后在湖边坐了一会儿，还拍了照片，中午才回家"] });
    const whole = `${first}，还拍了照片，中午才回家`;
    await page.waitForFunction(text => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === text, whole, { timeout: 4000 });
    await press(page, phone, "composer-input");
    await over(page);
    expect((await seen(page)).words).toBe(whole);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-18i words that a service is still writing follow their chat when it gets another number: a new chat's first message, and a reply that is made again", () => inApp(desktop, async (f, { page, chat }) => {
  let answer = (_: object | undefined) => {};
  const uploads = await service(page, () => new Promise<object | undefined>(resolve => { answer = resolve; }));
  const spoken = async () => { const before = uploads.length; await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, desktop, "dictation-done"); expect(await f.until(async () => uploads.length, count => count > before)).toBe(before + 1); };
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Hello" });
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  await page.getByTestId("agent-message").first().waitFor();
  await spoken();
  const reply = page.locator(".message-part").first();
  await reply.hover(); await reply.getByTestId("message-more").click();
  await page.getByTestId("regenerate-reply").click(); await page.getByTestId("dialog-confirm").click();
  await page.waitForFunction(id => /\/c\/\d+$/.test(location.hash) && !location.hash.endsWith(`/${id}`), chat, { timeout: 8000 });
  await page.waitForTimeout(300);
  answer({ text: "Said meanwhile." });
  await text(page, "Said meanwhile.");
  // It couldn't be sent, then the new chat got its number, then it is sent again.
  await page.evaluate(() => { location.hash = "#/new"; });
  await text(page, "");
  await spoken(); answer(undefined);
  await note(page).filter({ hasText: "couldn’t be sent" }).waitFor({ timeout: 4000 });
  await field(page).fill("First message"); await press(page, desktop, "send");
  await page.waitForFunction(() => /\/c\/\d+$/.test(location.hash), undefined, { timeout: 8000 });
  await text(page, "");
  await page.locator(".toast button").filter({ hasText: "Try again" }).click();
  expect(await f.until(async () => uploads.length, count => count === 3)).toBe(3);
  answer({ text: "And this." });
  await text(page, "And this.");
}), 90_000);

test("STT-18j words that arrive while an edited message is on its way are in the chat's draft afterwards", () => inApp(desktop, async (f, { page, chat }) => {
  let answer = () => {}, go = () => {};
  const uploads = await service(page, async () => { await new Promise<void>(resolve => { answer = resolve; }); return { text: "Said meanwhile." }; });
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Old words" });
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  await field(page).fill("My draft");
  await press(page, desktop, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, desktop, "dictation-done");
  expect(await f.until(async () => uploads.length, count => count === 1)).toBe(1);
  const mine = page.locator(".turn.user").filter({ hasText: "Old words" }).last();
  await mine.hover(); await mine.getByTestId("message-more").click(); await page.getByTestId("edit-message").click();
  await text(page, "Old words"); await over(page);
  await field(page).fill("New words");
  await page.route(/\/rerun/, async route => { await new Promise<void>(resolve => { go = resolve; }); await route.continue(); });
  await press(page, desktop, "send"); await text(page, "");
  answer(); await page.waitForTimeout(300);
  go();
  await page.waitForFunction(id => /\/c\/\d+$/.test(location.hash) && !location.hash.endsWith(`/${id}`), chat, { timeout: 8000 });
  await text(page, "My draft Said meanwhile.");
}), 60_000);

/** Four minutes of someone who says some things again and again. */
const longWords = {
  en: "I think that the plan is good and I think that the team is ready. We should call the client on Monday and we should call the bank on Monday too. The first part is the budget and the second part is the budget for next year. I think that the budget is too small and the time is too short. We should ask for more time and we should ask for more people. If they say no then we should call them again and if they say yes then we should start on Monday. The team is ready and the plan is good but the client is not ready and the bank is not ready. I think that we can wait for one week and then we should call them again. The last part is the travel and I think that the travel is too expensive so we should go by train.".split(" ").map((word, index) => `${index ? " " : ""}${word}`),
  zh: "我觉得这个计划很好，我觉得大家都准备好了。星期一我们先给客户打电话，星期一我们也给银行打电话。第一部分是今年的预算，第二部分是明年的预算。我觉得预算太少，我觉得时间也太短。我们应该再要一点时间，我们应该再要一点人手。如果他们说不行，我们就再打一次电话，如果他们说可以，我们就星期一开始。大家都准备好了，计划也很好，可是客户还没有准备好，银行也还没有准备好。我觉得可以再等一个星期，然后我们再打一次电话。最后一部分是出差，我觉得机票太贵，所以我们应该坐火车。".match(/[^，。]{1,2}[，。]?/g)!,
};
for (const language of ["en", "zh"] as const) test(`STT-20c a long text in an older app that listens for two languages: it goes on from what is there, and nothing comes twice (${language})`, () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, phone, chat), words = longWords[language], step = language === "en" ? 0.35 : 0.4;
  const spoken = words.map((text, index) => ({ text, start: index * step, end: index * step + step - 0.02, confidence: 0.9 }));
  // The recognizer of the other language hears fewer words in the same time, all of them guesses.
  const guesses = Array.from({ length: Math.floor(words.length * step / 0.7) }, (_, index) => ({ text: language === "en" ? "因德斯爱"[index % 4]! : [" war", " she", " ding", " how"][index % 4]!, start: index * 0.7, end: index * 0.7 + 0.68, confidence: 0.1 }));
  const replies = language === "en" ? olderReplies(spoken, guesses, 4) : olderReplies(guesses, spoken, 4), whole = words.join("");
  try {
    await page.getByTestId("dictate").waitFor();
    // The stand-in does what the app did: the last reply holds only the end of the text, and begins with guesses.
    expect([replies.at(-1)!.includes(whole.slice(0, 30)), whole.includes(replies.at(-1)!.slice(0, 4))]).toEqual([false, false]);
    await appSpeech(page, { older: "mixed" });
    await press(page, phone, "dictate");
    await listening(page); await live(page);
    await set(page, { tail: replies });
    await page.waitForFunction(() => !Reflect.get(window, "__heard").tail.length, undefined, { timeout: 30_000 });
    await page.waitForTimeout(1_200);
    await press(page, phone, "composer-input");
    await over(page);
    expect((await seen(page)).words).toBe(whole);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-20e in an older app a sentence that is said twice stays twice, also when what it hands over begins a word earlier than before", () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, phone, chat), said = "we really have to be there at nine in the morning".split(" ");
  const words = [...longWords.en.slice(0, 20).map(word => word.trim()), ...said, ...said, ...longWords.en.slice(60, 110).map(word => word.trim())], whole = words.join(" ");
  // Two words that aren't sure yet are heard as one for a moment.
  const replies = Array.from({ length: words.length - 11 }, (_, index) => { const end = index + 12; return words.slice(Math.max(0, end - 48 - (index % 3 === 2 ? 2 : 0)), end).join(" "); });
  try {
    await page.getByTestId("dictate").waitFor();
    await appSpeech(page, { older: "mixed" });
    await press(page, phone, "dictate");
    await listening(page); await live(page);
    await set(page, { tail: replies });
    await page.waitForFunction(() => !Reflect.get(window, "__heard").tail.length, undefined, { timeout: 30_000 });
    await page.waitForTimeout(1_200);
    await press(page, phone, "composer-input");
    await over(page);
    expect((await seen(page)).words).toBe(whole);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-20d with one language an older app hands over everything each time, so what it corrects late is corrected", () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, phone, chat), words = longWords.en.slice(0, 80), whole = words.join("");
  try {
    await page.getByTestId("dictate").waitFor();
    await appSpeech(page, { older: "ready" });
    await press(page, phone, "dictate");
    await listening(page); await live(page);
    await set(page, { tail: Array.from({ length: 20 }, (_, index) => { const text = words.slice(0, (index + 1) * 4).join(""); return index < 14 ? text.replace("I think that the plan", "Eye think at the plan") : text; }) });
    await page.waitForFunction(() => !Reflect.get(window, "__heard").tail.length, undefined, { timeout: 30_000 });
    await page.waitForTimeout(1_200);
    await press(page, phone, "composer-input");
    await over(page);
    expect((await seen(page)).words).toBe(whole);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-20 an app from before this listens as far as it can: with installed languages in the new box; otherwise it says that it needs an update", () => fixture(async f => {
  await useModel(f);
  for (const older of ["mixed", "ready", "missing", "none"] as const) {
    const chat = await newChat(f), page = await openChat(f, phone, chat);
    try {
      await page.getByTestId("dictate").waitFor();
      await appSpeech(page, { older });
      // The page of an app has a browser's recognizer, but no permission to use it.
      await page.evaluate(() => { for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { configurable: true, value: class { start() { Reflect.set(window, "__started", true); } } }); });
      await press(page, phone, "dictate");
      if (older === "missing" || older === "none") {
        await note(page).waitFor();
        await over(page);
        expect(await note(page).innerText()).toContain(older === "none" ? "不能识别" : "更新");
        expect(await page.evaluate(() => Reflect.get(window, "__started"))).toBeUndefined();
        expect((await heard(page)).open).toBe(0);
        continue;
      }
      await listening(page); await live(page);
      expect((await heard(page)).calls.map(call => [call.action, call.language, call.mode ?? "one"])).toEqual([["status", "zh-CN", "mixed"], ["start", "zh-CN", older === "mixed" ? "mixed" : "one"]]);
      await say(page, "今天早上我去了公园，然后");
      await say(page, "今天早上我去了公园，然后买了面包");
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

test("STT-22b in the page of an app that knows nothing about speech, Talk says so and leaves the browser's recognizer alone", () => fixture(async f => {
  await useModel(f);
  const chat = await newChat(f), page = await openChat(f, desktop, chat);
  try {
    await page.getByTestId("dictate").waitFor();
    await browserSpeech(page);
    await page.evaluate(() => { Reflect.set(window, "openoxNative", { ...Reflect.get(window, "openoxNative"), platform: "macos", version: "fixture" }); });
    await page.getByTestId("chat-talk").click();
    await page.locator('[data-testid="talk-strip"][data-state="unavailable"], .talk-strip[data-state="unavailable"]').first().waitFor();
    expect(await page.getByTestId("talk-strip").innerText()).toContain("this Mac");
    expect([await page.getByTestId("talk-service").count(), (await heard(page)).starts]).toEqual([0, []]);
  } finally { await page.context().close(); }
}, gates, only), 60_000);

test("STT-22c the system's question doesn't end Talk, and a refusal names the switch it is about", () => inApp(phone, async (_f, { page }) => {
  await set(page, { holdListen: true, answer: { state: "denied", languages: ["ar-SA"], device: false } });
  await page.getByTestId("attach").tap(); await page.getByTestId("plus-talk").tap();
  await page.getByTestId("talk-start").tap();
  await page.waitForFunction(() => !!Reflect.get(window, "__heard").letListen);
  await page.evaluate(() => { window.dispatchEvent(new Event("openox-background")); });
  await page.waitForTimeout(200);
  expect(await page.getByTestId("talk-strip").count()).toBe(1);
  await does(page, "letListen");
  await page.getByTestId("talk-strip").filter({ hasText: "「语音识别」" }).waitFor({ timeout: 3000 });
  expect((await heard(page)).open).toBe(0);
}), 60_000);

test("STT-22d a phone that is signed out while a recording is written down, or couldn't be, doesn't show its words or offer them to whoever pairs it next", () => inApp(phone, async (f, { page, chat }) => {
  let answer = (_: object | undefined) => {};
  const other = await newChat(f), uploads = await service(page, () => new Promise<object | undefined>(resolve => { answer = resolve; }));
  const spoken = async () => { const before = uploads.length; await press(page, phone, "dictate"); await listening(page); await page.waitForTimeout(700); await press(page, phone, "dictation-done"); expect(await f.until(async () => uploads.length, count => count > before)).toBe(before + 1); };
  /** The Mac removes the phone, and someone pairs it again. The page hears of it by opening another chat, or in this one. `meanwhile`: before it has asked whether that is so. */
  const removed = async (meanwhile: () => Promise<void>, here = false) => {
    const asked: (() => void)[] = [], own = await page.evaluate(() => fetch("/api/session").then(async answer => (await answer.json()).device.id as string));
    await page.route("**/api/session", async route => { await new Promise<void>(resolve => { asked.push(resolve); }); await route.continue().catch(() => {}); });
    await f.json(`/api/devices/${encodeURIComponent(own)}`, "DELETE");
    await page.evaluate(id => { if (id) location.hash = `#/c/${id}`; else document.dispatchEvent(new Event("visibilitychange")); }, here ? 0 : other);
    await page.getByTestId("signout-cleanup").waitFor({ timeout: 10_000 });
    await meanwhile();
    await page.unroute("**/api/session"); for (const go of asked) go();
    await page.getByTestId("pair-code").waitFor({ timeout: 10_000 });
    await page.getByTestId("pair-code").fill((await f.json<{ code: string }>("/api/devices/pairing", "POST")).code);
    await page.getByTestId("pair-code").press("Enter");
    await page.getByTestId("app-tabbar").waitFor({ timeout: 10_000 });
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
    await page.getByTestId("dictate").waitFor();
  };
  await spoken();
  await removed(async () => { answer({ text: "上一个人说的话。" }); await page.waitForTimeout(300); });
  expect((await seen(page)).words).toBe("");
  await spoken();
  answer(undefined);
  await note(page).filter({ hasText: "没能发出去" }).waitFor({ timeout: 4000 });
  await removed(async () => {});
  expect([(await seen(page)).words, await note(page).filter({ hasText: "没能发出去" }).count()]).toEqual(["", 0]);
  // While it still listens, the microphone is closed at once.
  await press(page, phone, "dictate"); await listening(page); await page.waitForTimeout(500);
  await removed(async () => { await page.waitForTimeout(200); expect((await heard(page)).open).toBe(0); answer({ text: "没说完的话。" }); }, true);
  expect((await seen(page)).words).toBe("");
}, {}, { OPENOX_NATIVE_APPS: "1", OPENOX_SIGN_OUT_REVIEW: "1" }), 90_000);

test("STT-22e Talk speaks of the language it listens for now, Settings of all the person's languages", () => inApp(phone, async (_f, { page }) => {
  await set(page, { info: { choice: "", mine: ["zh-CN", "fr-FR"], all: ["fr-FR", "zh-CN"], device: false, here: true } });
  await page.getByTestId("attach").tap(); await page.getByTestId("plus-talk").tap();
  await page.getByTestId("talk-start").waitFor();
  expect(await page.getByTestId("talk-strip").innerText()).toMatch(/不会离开/);
  await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
  await page.locator("dialog").filter({ hasText: "可能会发给 Apple" }).waitFor({ timeout: 5000 });
}), 60_000);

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

test("STT-25 a new chat that gets its number while someone speaks into it goes on listening", () => inApp(desktop, async (_f, { page }) => {
  await page.evaluate(() => { location.hash = "#/new"; });
  await page.waitForFunction(() => !/\/c\//.test(location.hash) && document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === "");
  await press(page, desktop, "dictate");
  await listening(page); await live(page);
  await say(page, "look at");
  // A file that is added needs a chat to go to.
  await page.getByTestId("attach-input").setInputFiles({ name: "plan.txt", mimeType: "text/plain", buffer: Buffer.from("plan") });
  await page.waitForFunction(() => /\/c\/\d+/.test(location.hash), undefined, { timeout: 5000 });
  await page.waitForTimeout(300);
  await say(page, "look at this plan");
  await set(page, { final: "Look at this plan." });
  await press(page, desktop, "dictation-done"); await over(page);
  expect((await seen(page)).words).toBe("Look at this plan.");
}), 60_000);

test("STT-24 it doesn't listen to its own voice: a tap on the microphone stops reading aloud, and reading aloud ends the listening and keeps the words", () => inApp(desktop, async (f, { page, chat }) => {
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Read this" });
  await page.route("**/api/media", route => route.fulfill({ json: { reachable: true, dictation: true, capabilities: [{ id: "speech", state: "installed", model: "fixture" }] } }));
  await page.route("**/api/media/speech", route => route.fulfill({ contentType: "audio/wav", body: Buffer.from("RIFF") }));
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  await page.reload();
  await page.getByTestId("dictate").waitFor();
  await appSpeech(page, { platform: "macos" });
  await page.evaluate(() => {
    const audio = { playing: false };
    Reflect.set(window, "__audio", audio);
    Reflect.set(window, "Audio", class {
      src = "";
      async play() { audio.playing = true; }
      pause() { audio.playing = false; }
      removeAttribute() { this.src = ""; }
    });
  });
  const reading = (on: boolean) => page.waitForFunction(want => Reflect.get(window, "__audio").playing === want, on);
  const read = async () => {
    const reply = page.locator(".message-part").first();
    await reply.hover();
    await reply.getByTestId("message-more").click();
    await page.getByTestId("read-aloud").click();
  };
  await read();
  await reading(true);
  await press(page, desktop, "dictate");
  await listening(page);
  await reading(false);
  await say(page, "note this");
  await read();
  await over(page);
  await reading(true);
  expect(await field(page).inputValue()).toBe("note this");
  expect((await heard(page)).open).toBe(0);
}), 60_000);

test("STT-26b after a click on the microphone Return is ✓ and Escape is ×, whatever button was used last", () => inApp(desktop, async (_f, { page }) => {
  await page.evaluate(() => {
    const other = document.createElement("button");
    other.id = "elsewhere"; other.textContent = "Copy"; other.onclick = () => { Reflect.set(window, "__pressed", (Reflect.get(window, "__pressed") ?? 0) + 1); };
    document.body.append(other);
  });
  for (const key of ["Enter", "Escape"]) {
    await page.locator("#elsewhere").focus();
    await set(page, { words: "" });
    await press(page, desktop, "dictate");
    await listening(page); await live(page);
    await say(page, "Done", key === "Enter" ? "Done" : "Done Done");
    await page.keyboard.press(key);
    await over(page);
    expect([(await seen(page)).words, await page.evaluate(() => Reflect.get(window, "__pressed"))]).toEqual(["Done", undefined]);
  }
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

test("STT-27 without the gate it is as before: words spoken into a message that is being edited go there, and Settings doesn't end a recording", () => inApp(desktop, async (f, { page, chat }) => {
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Old words" });
  await f.until(() => f.json<any>(`/api/conversations/${chat}`), value => !value.busy);
  await service(page, async upload => ({ text: `and part ${upload}` }));
  const mine = page.locator(".turn.user").filter({ hasText: "Old words" }).last();
  await mine.hover(); await mine.getByTestId("message-more").click(); await page.getByTestId("edit-message").click();
  await text(page, "Old words");
  await page.getByTestId("dictate").click();
  await page.getByTestId("recording").waitFor(); await page.waitForTimeout(700);
  await page.getByTestId("dictation-stop").click();
  await text(page, "Old words and part 1");
  await page.getByTestId("dictate").click();
  await page.getByTestId("recording").waitFor(); await page.waitForTimeout(500);
  await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
  await page.locator("dialog.settings-dialog").waitFor(); await page.waitForTimeout(400);
  expect([(await heard(page)).open, await page.getByTestId("recording").count()]).toEqual([1, 1]);
}, {}, { OPENOX_LOCAL_SPEECH: "0" }), 60_000);

/** The app's saved page with this device's copy of these chats, while the computer is away; and how to bring that back. */
const savedPage = async (f: Fixture, page: Page, chats: number[]) => {
  for (const [index, chat] of chats.entries()) {
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: `记一下${index}` });
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
    await page.getByTestId("user-message").filter({ hasText: `记一下${index}` }).waitFor();
    expect(await f.until(async () => {
      await page.evaluate(() => { for (const state of ["hidden", "visible"]) { Object.defineProperty(document, "visibilityState", { value: state, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); } });
      await page.waitForTimeout(700);
      return copied(page, `记一下${index}`);
    }, Boolean)).toBe(true);
  }
  const saved = await (await fetch(`${f.origin}/offline.html`)).text();
  let away = true;
  await page.route(url => url.origin === f.origin && url.pathname === "/", route => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: saved }));
  await page.route("**/api/**", route => away ? route.abort() : route.continue());
  await page.reload();
  await page.getByTestId("user-message").first().waitFor();
  await appSpeech(page, { platform: "ios" });
  await page.evaluate(() => { Reflect.set(window, "__live", 0); Reflect.set(window, "openoxNative", { ...Reflect.get(window, "openoxNative"), retry() { Reflect.set(window, "__live", Reflect.get(window, "__live") + 1); } }); localStorage.setItem("ox.dictation-engine", "auto"); });
  return () => { away = false; };
};

test("STT-29b on an app's saved page, opening another chat leaves that chat's own draft alone and takes the words to theirs", () => inApp(phone, async (f, { page, chat }) => {
  const other = await newChat(f);
  await savedPage(f, page, [other, chat]);
  const open = async (id: number, words: string) => { await page.evaluate(id => { location.hash = `#/c/${id}`; }, id); await text(page, words); };
  await open(other, ""); await field(page).fill("这里另有一段。");
  await open(chat, "");
  for (const [done, words] of [[false, "说给第一个。"], [true, "说给第一个。还有这句。"]] as const) {
    await set(page, { words: "", final: undefined, slow: 0 });
    await press(page, phone, "dictate"); await listening(page); await live(page);
    if (done) { await set(page, { final: "还有这句。", slow: 600 }); await press(page, phone, "dictation-done"); } else await say(page, "说给第一个。");
    await open(other, "这里另有一段。");
    await page.waitForTimeout(900);
    expect((await seen(page)).words).toBe("这里另有一段。");
    // What the live page will find, too.
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("ox.live-carry")!).drafts.map((entry: string[]) => entry[1]).sort())).toEqual([words, "这里另有一段。"].sort());
    await open(chat, words);
  }
}, {}, { OPENOX_FAST_OPEN: "1" }), 90_000);

test("STT-29 on an app's saved page the live one waits until nobody speaks", () => inApp(phone, async (f, { page, chat }) => {
  const back = await savedPage(f, page, [chat]);
  await press(page, phone, "dictate");
  await listening(page); await live(page);
  await say(page, "电脑回来了我还在说");
  back();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(6_000);
  expect([await page.evaluate(() => Reflect.get(window, "__live")), await page.getByTestId("dictation-cancel").count()]).toEqual([0, 1]);
  await press(page, phone, "dictation-done"); await over(page);
  await page.waitForFunction(() => Reflect.get(window, "__live") > 0, undefined, { timeout: 20_000 });
}, {}, { OPENOX_FAST_OPEN: "1" }), 90_000);

test.if(process.platform === "darwin")("STT-30–37 the apps: which language, one text out of recognizers that stop or start over, two languages at once, and the next recognizer when one can't start", async () => {
  const work = await mkdtemp(join(tmpdir(), "spoken-"));
  try {
    const tool = join(work, "check"), shared = (name: string) => join(ROOT, "apps/native/Shared", name);
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-parse-as-library", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos14.0`,
      "-module-cache-path", join(work, "modules"), shared("SpokenWords.swift"), shared("Dictation.swift"), shared("WorkspaceDictation.swift"), join(import.meta.dir, "fixtures/spoken-words.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const child = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" }), device = { state: "listening", device: true };
    expect(await new Response(child.stdout).json()).toEqual({
      match: ["fr-FR", "fr-CA", "fr-FR", "fr-FR", "zh-CN", "zh-TW", "zh-CN", "zh-HK", "zh-HK", "en-US", "en-US", "es-419", "es-ES", "nb-NO", "ar-SA", "hi-IN", "hi-Latn", "none", "none", "none"],
      // The keyboard's, then the system's. A second one only if one of the two is written in Latin letters and the other isn't.
      wanted: [["zh-CN", "en-US"], ["en-US", "zh-CN"], ["fr-FR"], ["ja-JP"], ["de-DE", "ru-RU"], ["ja-JP"], ["de-DE"], []],
      mine: [["en-US", "zh-CN", "en-GB", "fr-FR"], ["en-US", "ja-JP"]],
      // Four of the person's own at the most, and the chosen one.
      few: ["en-US", "zh-CN", "en-GB", "fr-FR", "de-DE"],
      joined: ["Buy milk and bread", "买牛奶和面包", "打开 Settings", "好的，OK", "One. Two", "Line\nnext", "word", "word"],
      utterances: ["Call the dentist And buy milk", "Call the dentist tomorrow Buy milk", "Ice cream is good", "Call the dentist and buy milk", "我想吃饭我们走吧", "Call"],
      long: [2, true, true, "The first part", "The first part and the second."],
      loud: [true, 2, true, "Without a pause"],
      unlimited: [1, false],
      restarted: [3, "Before the pause after it"],
      failing: ["failed", 3, "Kept", "offline", "Half a sentence", "Half a sentence"],
      finishing: ["As far as it got", true], slowly: "One two three four five",
      pair: [true, 60, true],
      leaning: ["", "明天", "明天", "明天早上", "明天早上", "明天早上", "明天早上考丹尼", "明天早上考丹尼", "明天早上 Call Daniel", "明天早上 Call Daniel", "明天早上 Call Daniel and Sam"],
      lately: ["字字猜", "maybe 的吗"],
      left: [["cancelled", [true], "nobody"], ["cancelled", [], "nobody"]],
      replies: [{ text: "So far" }, { text: "So far" }, { text: "So far", problem: "offline" }, "nobody"],
      here: [[true, true], [false, false], [false, true], [true, true], [false, false]],
      // STT-37: the native workspace's own message box.
      native: { keep: [true, true, true, true, true, true, "Draft. heard 3.", 1, true], undo: [false, "Draft. heard 3.", 2], typed: [true, "Draft. heard 3. heard 1!"], after: [true, true, "heard 3. OK"], "left after": [true, true, true],
        troubles: ["heard 2 stopped", "heard 3 stopped", "Draft. microphone", "Draft. denied de-DE", "Draft. engine"],
        ends: ["true heard 2410. limit", "true heard 1. quiet"], returns: [true, true, false, true, false] },
      engines: {
        answers: [{ ...device, languages: ["zh-CN", "en-US"] }, { state: "listening", device: false, languages: ["zh-CN"] }, { state: "denied", device: false, languages: ["zh-CN"] }, { state: "offline", device: false, languages: ["zh-CN"] },
          { ...device, languages: ["ja-JP"] }, { ...device, languages: ["zh-CN", "en-US"] }],
        // iOS is asked only when Apple's own computers are needed.
        asked: [0, 3], idle: true,
        tried: ["zh-CN+en-US", "zh-CN+en-US", "zh-CN", "zh-CN+en-US", "zh-CN+en-US", "zh-CN", "zh-CN+en-US", "ja-JP", "zh-CN+en-US"],
        words: ["Device", "Device.", "refused"], info: ["ja-JP", ["en-US", "zh-CN", "ja-JP"], 21, true],
      },
    });
    expect(await child.exited).toBe(0);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 180_000);

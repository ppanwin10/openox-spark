import { expect, test } from "bun:test";
import type { Locator, Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { duplex, fixture, hear, shot, simulatedSpeech, tracks, type Fixture } from "./fixtures/model-browser";
import { callTool, lastUser, newChat, useModel, view, working, type Model } from "./fixtures/held-model";
import { holdMicrophone } from "./fixtures/speaking";

// Decision 0120 (SR-P1): the chat's composer while the run is the person's own, on the Mac browser and a paired phone, at 1280 and 390, English light and Chinese dark, with a fake provider as
// the scripted model: Send goes to the run, "Send after it finishes" waits as in 0098, the bubble reads "Sent to the run" with Cancel and turns into the person's message when the run reads it.
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1", OPENOX_PROMPT_CLARITY: "0" };
const box = (page: Page) => page.getByTestId("composer-input");
const button = (page: Page, state: "send" | "stop") => page.locator(`[data-testid="send"][data-state="${state}"]`);
const messages = (chat: number) => `/api/conversations/${chat}/messages`;
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
const said = async (page: Page) => (await page.getByTestId("user-message").allInnerTexts()).map(text => text.trim().split("\n")[0]);
/** The run takes one step with a tool, so that a round ends in which a steer can be read; every other request is answered in words. */
const oneStep = (model: Model) => { model.plan = request => request.messages.some(message => message.role === "tool") ? undefined : callTool("execute", { purpose: "Look at it", source: "return \"ok\";" }); };
const fits = (page: Page) => page.evaluate(() => {
  const composer = document.querySelector<HTMLElement>('[data-testid="composer"]')!.getBoundingClientRect();
  const after = document.querySelector<HTMLElement>(".composer-after")!.getBoundingClientRect();
  return { inside: after.left >= composer.left - 1 && after.right <= composer.right + 1 && after.bottom <= composer.bottom + 1, scroll: document.documentElement.scrollWidth <= innerWidth };
});

const speech = { ...on, OPENOX_VOICE_INPUT: "1", OPENOX_VOICE_STEER: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1",
  OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };

const automatic = { ...speech, OPENOX_LOCAL_SPEECH: "1", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1" };
const liveGates = { ...automatic, OPENOX_NATIVE_APPS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_LIVE_TALK: "1" };

/** Talk, from where it is without holding the microphone: + on a phone, the header of a wide window. */
const openTalk = async (page: Page) => {
  if (page.viewportSize()!.width >= 900) { await page.getByTestId("chat-talk").click(); return; }
  await page.getByTestId("attach").click();
  await page.getByTestId("plus-talk").click();
};
/** The words are in the message box while they are spoken (decision 0301). */
const spoken = (page: Page, text: string) => page.waitForFunction(value => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!.value === value, text, { timeout: 5000 });
const keepWords = async (page: Page) => { await page.getByTestId("dictation-done").click(); await page.getByTestId("dictation-cancel").waitFor({ state: "detached" }); };
const openLive = async (page: Page) => {
  await openTalk(page);
  await page.getByTestId("talk-start").waitFor();
  expect(await page.getByTestId("talk-handsfree").count()).toBe(1);
  expect(await tracks(page)).toBe(0);
};

test("VT-17g chat cannot start capture on a watch receipt", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const page = await open(f, f.phone, 375, chat, { touch: true });
    try {
      await duplex(page);
      await openLive(page);
      await page.route("**/api/talk", async route => {
        const result = await route.fetch();
        await route.fulfill({ response: result, json: { ...await result.json(), watched: true } });
      });
      await page.getByTestId("talk-handsfree").click();
      await page.locator('.talk-strip:is([data-state="live"],[data-state="unavailable"])').waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "__duplex").openings)).toBe(0);
      expect(await page.getByTestId("talk-strip").getAttribute("data-state")).toBe("unavailable");
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, liveGates);
}, 45_000);

test("VT-16b/17b one explicit Start, two foreground phrases, echo suppression, interrupted output and a separate review", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const phone of [false, true]) {
      const id = await newChat(f);
      const page = await open(f, phone ? f.phone : f.mac, phone ? 375 : 1280, id, { language: phone ? "zh" : "en", touch: phone, dark: phone });
      const before = model.requests.length, attempts: string[] = [];
      page.on("request", r => { if (r.method() === "POST" && /\/api\/(?:talk\/[^/]+|media\/(?:speech|transcriptions))$/.test(r.url())) attempts.push(r.url()); });
      try {
        await duplex(page);
        await box(page).fill("Separate typed draft");
        await openLive(page);
        const strip = page.getByTestId("talk-strip");
        expect(await strip.innerText()).toMatch(phone ? /自动发送/ : /automatically/);
        const name = phone ? "compact" : "desktop";
        await shot(page, "vt16-ready-" + name);
        await page.getByTestId("talk-handsfree").click();
        await page.getByTestId("talk-mute").waitFor();
        expect(await tracks(page)).toBe(1);
        await hear(page, "Make a", false);
        await strip.filter({ hasText: "Make a" }).waitFor();
        expect(model.requests.length).toBe(before);
        await page.evaluate(() => { const a = Reflect.get(window, "__duplex"); a.words("Make a list.", true, 0.98); a.finish(); });
        await page.waitForFunction(() => Reflect.get(window, "__duplex").playing);
        expect(lastUser(model.requests.at(-1)!)).toBe("Make a list.");
        const echo = await page.evaluate(() => Reflect.get(window, "__duplex").spoken.at(-1));
        expect(echo).toContain("Answer");
        await hear(page, echo);
        expect(await page.evaluate(() => Reflect.get(window, "__duplex").cuts)).toBe(1);
        await page.waitForFunction(() => Reflect.get(window, "__duplex").starts >= 3);
        expect(attempts).toHaveLength(1);
        expect(await page.evaluate(() => Reflect.get(window, "__duplex").openings)).toBe(1);
        await shot(page, "vt17-active-" + name);
        await hear(page, "Add a raincoat.");
        await page.waitForFunction(() => Reflect.get(window, "__duplex").spoken.length === 2);
        expect(model.requests.length).toBe(before + 2);
        expect(lastUser(model.requests.at(-1)!)).toBe("Add a raincoat.");
        await hear(page, "Unclear destination", true, 0.4);
        await page.getByTestId("talk-words").waitFor();
        expect(await page.getByTestId("talk-words").inputValue()).toBe("Unclear destination");
        expect(await tracks(page)).toBe(0);
        expect(attempts).toHaveLength(2);
        expect(await box(page).inputValue()).toBe("Separate typed draft");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await shot(page, "vt17-review-" + name);
        await page.getByTestId("talk-close").click();
        expect(await said(page)).toEqual(["Make a list.", "Add a raincoat."]);
      } finally { await page.context().close(); }
    }
  }, liveGates);
}, 100_000);

test("VT-18b/19b a working call mutes on typing, End preserves accepted work, Stop is explicit and leaving releases audio", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    oneStep(model);
    const id = await working(f, model, "Hold the current task");
    const page = await open(f, f.mac, 1280, id);
    try {
      await duplex(page);
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "Discard", false);
      await box(page).fill("From the keyboard");
      await page.getByTestId("talk-unmute").waitFor();
      expect(await tracks(page)).toBe(0);
      await page.evaluate(() => Reflect.get(window, "__duplex").late());
      expect(f.host.queue.list(id)).toEqual([]);
      await page.getByTestId("talk-unmute").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "Use blue instead.");
      await page.getByTestId("talk-withdraw").waitFor();
      expect(f.host.queue.list(id).map(item => item.text)).toEqual(["Use blue instead."]);
      await page.getByTestId("talk-end").click();
      expect(await tracks(page)).toBe(0);
      expect(f.host.profile.busy(id)).toBe(true);
      expect(f.host.queue.list(id)).toHaveLength(1);
      model.release();
      const done = await f.until(() => view(f, id), v => !v.busy);
      expect(done.busy).toBe(false);
      expect(JSON.stringify(model.requests.at(-1))).toContain("Use blue instead.");
      expect(await box(page).inputValue()).toBe("From the keyboard");
      // The page has seen the end too.
      await page.waitForFunction(() => /Answer \d/.test(document.querySelector('[data-testid="transcript"]')!.textContent!) && !document.querySelector('[data-testid="working"]')?.getClientRects().length);
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "Not after leaving");
      await page.evaluate(() => window.dispatchEvent(new Event("openox-background")));
      await page.getByTestId("talk-strip").waitFor({ state: "detached" });
      await page.evaluate(() => { Reflect.get(window, "__duplex").late(); window.dispatchEvent(new Event("pageshow")); });
      expect(await tracks(page)).toBe(0);
      model.hold();
      await f.json(messages(id), "POST", { text: "Stop only this task" });
      await page.getByTestId("user-message").filter({ hasText: "Stop only this task" }).waitFor();
      expect(await box(page).inputValue()).toBe("From the keyboard");
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await page.getByTestId("talk-stop-task").click();
      expect((await f.until(() => view(f, id), v => !v.busy)).busy).toBe(false);
      expect(await tracks(page)).toBe(0);
      expect(await said(page)).not.toContain("Not after leaving");
    } finally { model.release(); await page.context().close(); }
  }, liveGates);
}, 90_000);

test("VT-17b/19b missing speech boundaries or an overlapping speaker require review and cannot approve anything", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const page = await open(f, f.mac, 1280, id);
    try {
      await duplex(page);
      for (const stage of ["boundary", "overlap", "choice", "unfinished", "duplicate-end", "no-end"]) {
        await openLive(page);
        await page.getByTestId("talk-handsfree").click();
        await page.getByTestId("talk-mute").waitFor();
        await page.evaluate(mode => {
          const a = Reflect.get(window, "__duplex");
          if (mode !== "boundary") a.begin();
          if (mode === "overlap") a.begin();
          a.words(mode === "choice" ? "Allow once" : "Send a different instruction", true, 0.99);
          if (mode !== "no-end") a.finish();
          if (mode === "duplicate-end") a.finish();
          if (mode === "unfinished") { a.begin(); a.finish(); }
        }, stage);
        await page.getByTestId("talk-words").waitFor({ timeout: 5000 });
        expect(model.requests).toHaveLength(0);
        expect(await tracks(page)).toBe(0);
        expect(await said(page)).toEqual([]);
        await page.getByTestId("talk-close").click();
      }
    } finally { await page.context().close(); }
  }, liveGates);
}, 60_000);

test("VT-16e the reply arrives while the web call is preparing its next turn", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const page = await open(f, f.mac, 1280, id);
    model.hold();
    let finished = false;
    try {
      await duplex(page);
      await page.route("**/api/talk", async route => {
        const body = route.request().postDataJSON();
        if (body.version === 5 && body.task) {
          model.release();
          expect((await f.until(() => view(f, id), shown => !shown.busy)).busy).toBeFalse();
          finished = true;
        }
        await route.continue();
      });
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "  Find the park. ");
      await page.waitForFunction(() => Reflect.get(window, "__duplex").playing);
      expect(finished).toBeTrue();
      expect(await said(page)).toEqual(["Find the park."]);
      expect(model.requests).toHaveLength(1);
      expect(await page.evaluate(() => Reflect.get(window, "__duplex").spoken)).toEqual(["Answer 1"]);
      await page.getByTestId("talk-end").click();
      expect(await tracks(page)).toBe(0);
    } finally { model.release(); await page.context().close(); }
  }, liveGates);
}, 60_000);

test("VT-17e long interim words keep both call controls in reach without scrolling the phone", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const page = await open(f, f.phone, 375, id, { touch: true, dark: true, language: "zh" });
    try {
      await duplex(page);
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "这还是预览。".repeat(80) + "最后几个字", false);
      await page.getByTestId("talk-status").filter({ hasText: "最后几个字" }).waitFor();
      await shot(page, "vt17-long-preview");
      const panel = page.getByTestId("talk-strip");
      expect(await panel.evaluate(node => node.scrollHeight <= node.clientHeight + 1)).toBeTrue();
      for (const id of ["talk-mute", "talk-end"]) {
        expect(await page.getByTestId(id).evaluate(button => {
          const rect = button.getBoundingClientRect();
          return rect.height >= 44 && button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        })).toBeTrue();
      }
      await page.getByTestId("talk-mute").click();
      expect(await tracks(page)).toBe(0);
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, liveGates);
}, 45_000);

test("VT-20b no unverified audio track can start or fall back to service speech", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const id = await newChat(f);
    const page = await open(f, f.mac, 1280, id);
    try {
      await duplex(page, false);
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.locator('.talk-strip[data-state="unavailable"]').waitFor();
      expect(await page.evaluate(() => { const a = Reflect.get(window, "__duplex"); return [a.openings, a.active, a.starts]; })).toEqual([1, 0, 0]);
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, liveGates);
}, 60_000);

test("VT-19b/20b a lost reply is read once, never posted twice, and late microphone access is released on exit", async () => {
  await fixture(async f => {
    const model = await useModel(f), id = await newChat(f);
    const page = await open(f, f.phone, 375, id, { touch: true });
    let posts = 0;
    try {
      await duplex(page);
      await page.route(/\/api\/talk\/[a-f0-9-]+$/, async route => {
        if (route.request().method() !== "POST") return route.continue();
        posts++;
        const receipt = await route.fetch();
        expect(receipt.status()).toBe(202);
        await route.abort();
      });
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "One more item.");
      await page.waitForFunction(() => Reflect.get(window, "__duplex").playing);
      expect(posts).toBe(1);
      expect(model.requests).toHaveLength(1);
      await page.getByTestId("talk-end").click();
      expect(await tracks(page)).toBe(0);
      expect(await page.evaluate(() => Reflect.get(window, "__duplex").playing)).toBeFalse();
      await page.evaluate(() => {
        const media = navigator.mediaDevices, capture = media.getUserMedia.bind(media);
        media.getUserMedia = constraints => new Promise<MediaStream>(resolve => {
          Reflect.set(window, "__lateTrack", () => resolve(capture(constraints)));
        });
      });
      await openLive(page);
      await page.getByTestId("talk-handsfree").click();
      await page.waitForFunction(() => !!Reflect.get(window, "__lateTrack"));
      await page.evaluate(() => { window.dispatchEvent(new Event("openox-background")); Reflect.get(window, "__lateTrack")(); });
      await page.waitForFunction(() => { const a = Reflect.get(window, "__duplex"); return a.openings === 2 && a.active === 0; });
      expect(await page.getByTestId("talk-strip").count()).toBe(0);
      expect(await said(page)).toEqual(["One more item."]);
    } finally { await page.context().close(); }
  }, liveGates);
}, 65_000);

test("NXW-12d a covered paired page cannot take a checked correction away from the visible editor", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await working(f, model), path = `/api/conversations/${chat}/queued`;
    const desktop = await open(f, f.mac, 1280, chat);
    const phone = await open(f, f.phone, 390, chat, { touch: true, language: "zh", dark: true });
    try {
      await box(desktop).fill("Preserve this draft");
      const { queueTarget, summary } = await view(f, chat);
      const message = { id: crypto.randomUUID(), text: "Turn left", attachments: [], steer: true, target: queueTarget, expectedModel: summary.model };
      expect((await f.api(path, "POST", message)).status).toBe(202);
      await phone.getByTestId("queued-cancel").waitFor();
      model.release();
      const end = await f.until(() => view(f, chat), current => !current.busy);
      expect(end.busy).toBe(false);
      expect(await f.json(`${path}/take`, "POST", {})).toEqual({ items: [] });
      await desktop.getByText("Held for review", { exact: true }).waitFor({ timeout: 6_000 });
      await phone.getByText("待你确认", { exact: true }).waitFor();
      expect(await box(desktop).inputValue()).toBe("Preserve this draft");
      expect(await box(phone).inputValue()).toBe("");
      await phone.getByTestId("queued-cancel").tap();
      await desktop.getByTestId("queued-message").waitFor({ state: "detached" });
      expect(await box(phone).inputValue()).toBe("Turn left");
      expect(await box(desktop).inputValue()).toBe("Preserve this draft");
      expect((await view(f, chat)).queued).toEqual([]);
      expect((await f.api(`${path}/${message.id}`, "DELETE")).status).toBe(404);
      expect(model.requests).toHaveLength(1);
    } finally { model.release(); }
  }, { ...automatic, OPENOX_RUN_SIGNALS: "1" }, { name: "native-held" });
}, 90_000);

const setupContrast = (page: Page) => page.getByTestId("voice-input-gemini").evaluate(row => {
  const rgb = (s: string) => s.match(/\d+/g)!.slice(0, 3).map(Number);
  const luminance = (c: number[]) => c.reduce((v, component, i) => {
    const x = component / 255;
    return v + [0.2126, 0.7152, 0.0722][i]! * (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
  }, 0);
  const bg = rgb(getComputedStyle(row.closest(".permission-card")!).backgroundColor);
  const alpha = Number(getComputedStyle(row).opacity);
  const text = rgb(getComputedStyle(row.querySelector("small")!).color).map((v, i) => v * alpha + bg[i]! * (1 - alpha));
  const a = luminance(bg), b = luminance(text);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
});
const nativeSpeech = async (page: Page, available = true, mixed = false) => {
  await simulatedSpeech(page);
  await page.evaluate(({ ready, mixed }) => {
    const state = { requests: 0, chunks: 0, cancels: 0, fail: false, delay: false, release() {}, stream: undefined as MediaStream | undefined,
      starts: [] as string[], rejectStart: false, silent: false };
    Reflect.set(window, "__local", state);
    const sound = new AudioContext({ sampleRate: 16000 });
    const source = sound.createOscillator();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => {
      state.requests++;
      await sound.resume();
      const output = sound.createMediaStreamDestination();
      source.connect(output);
      if (state.requests === 1) source.start();
      state.stream = output.stream;
      if (state.delay) await new Promise<void>(resolve => { state.release = resolve; });
      return output.stream;
    } } });
    Reflect.set(window, "openoxNative", { platform: ready && innerWidth > 600 ? "macos" : "ios", version: "fixture",
      async speech({ action, audio, mode }: { action: string; audio?: string; mode?: string }) {
        if (action === "status") return mixed && mode === "mixed" ? "mixed" : ready ? "ready" : "missing";
        if (action === "start") {
          state.starts.push(mode ?? "single");
          if (state.rejectStart) throw new Error("Local resources unavailable");
        }
        if (action === "audio") {
          if (!audio || !atob(audio).length || state.fail) throw new Error("Audio rejected");
          state.chunks++;
          return mixed ? "Unconfirmed words" : "Write a note";
        }
        if (action === "finish") return state.silent ? "" : mixed ? "打开 Settings，然后 select Voice。" : "Write a note. The train leaves at two.";
        if (action === "cancel") state.cancels++;
        return "";
      } });
  }, { ready: available, mixed });
};

test("VT-45/47 an app that listens for two languages at once does so in Talk and in the message box, without a language switch, a second recognizer or an upload", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const phone of [true, false]) {
      const id = await newChat(f);
      const page = await open(f, phone ? f.phone : f.mac, phone ? 390 : 1280, id, { language: phone ? "en" : "zh", touch: phone, dark: !phone });
      page.setDefaultTimeout(8000);
      const uploads: string[] = [];
      const before = model.requests.length;
      page.on("request", request => { if (request.url().includes("/media/transcriptions")) uploads.push(request.method()); });
      try {
        await nativeSpeech(page, true, true);
        await box(page).fill("Draft.");
        const voice = async (action: string) => {
          await holdMicrophone(page, phone);
          await page.getByTestId(`voice-${action}`).click();
        };
        await voice("talk");
        const strip = page.getByTestId("talk-strip");
        await page.getByTestId("talk-start").waitFor();
        expect(await strip.innerText()).toMatch(phone ? /stays on it/ : /不会离开/);
        expect(await strip.innerText()).not.toMatch(/Mandarin|English|普通话|英语/);
        expect(await page.evaluate(() => Reflect.get(window, "__local").requests)).toBe(0);
        await shot(page, `vt45-ready-${phone ? "phone" : "mac"}`);
        await page.getByTestId("talk-start").click();
        await strip.filter({ hasText: "Unconfirmed words" }).waitFor();
        expect(await page.getByTestId("talk-send").count()).toBe(0);
        await page.getByTestId("talk-finish").click();
        const words = page.getByTestId("talk-words");
        const final = "打开 Settings，然后 select Voice。";
        await words.waitFor();
        expect(await words.inputValue()).toBe(final);
        expect(model.requests).toHaveLength(before);
        await shot(page, `vt47-review-${phone ? "phone" : "mac"}`);
        const edited = "请打开 Settings，选择 Voice。";
        await words.fill(edited);
        await page.getByTestId("talk-send").click();
        await page.locator(".talk-strip[data-state=sent]").waitFor();
        expect((await f.until(() => view(f, id), item => !item.busy)).busy).toBeFalse();
        expect(lastUser(model.requests.at(-1)!)).toBe(edited);
        await page.getByTestId("talk-close").click();
        expect(await box(page).inputValue()).toBe("Draft.");
        await page.getByTestId("dictate").click();
        await spoken(page, "Draft. Unconfirmed words");
        await keepWords(page);
        expect(await box(page).inputValue()).toBe("Draft. " + final);
        // A recognizer that has nothing to say at the end doesn't take back what it said.
        await page.evaluate(() => { Reflect.get(window, "__local").silent = true; });
        await page.getByTestId("dictate").click();
        await spoken(page, "Draft. " + final + "Unconfirmed words");
        await keepWords(page);
        expect(await box(page).inputValue()).toBe("Draft. " + final + "Unconfirmed words");
        await page.evaluate(() => { Reflect.get(window, "__local").rejectStart = true; });
        await page.getByTestId("dictate").click();
        await page.locator(".toast").waitFor();
        await page.getByTestId("dictation-cancel").waitFor({ state: "detached" });
        expect(await page.evaluate(() => {
          const local = Reflect.get(window, "__local");
          return [local.starts, local.requests, local.stream.active, Reflect.get(window, "__speech").starts];
        })).toEqual([["mixed", "mixed", "mixed", "mixed"], 4, false, 0]);
        expect(uploads).toEqual([]);
        expect(model.requests).toHaveLength(before + 1);
        await voice("settings");
        const choice = page.getByTestId("voice-input-auto");
        await choice.waitFor();
        expect(await choice.innerText()).toMatch(phone ? /stays on it/ : /不会离开/);
        await shot(page, `vt45-settings-${phone ? "phone" : "mac"}`);
      } finally { await page.context().close(); }
    }
  }, automatic);
}, 100_000);

test("VT-27/31 the microphone's menu opens Talk without listening; it uses installed speech and writes only the reviewed words", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const page = await open(f, f.mac, 1280, chat);
    const file = `/api/files/content?path=conversations/${chat}/Train.txt`;
    const uploads: string[] = [];
    page.on("request", request => { if (request.url().includes("/media/transcriptions")) uploads.push(request.method()); });
    try {
      await nativeSpeech(page);
      const voice = page.getByTestId("dictate");
      await voice.waitFor();
      for (const draft of ["", "Keep this draft"]) {
        await box(page).fill(draft);
        expect(await voice.evaluate(el => {
          const mic = el.querySelector("svg")!.getBoundingClientRect(), button = el.getBoundingClientRect();
          return { desktop: document.documentElement.hasAttribute("data-desktop-shell"), glyph: mic.width >= 16, square: Math.abs(button.width - button.height) <= 1,
            clear: button.right < document.querySelector('[data-testid="send"]')!.getBoundingClientRect().left };
        })).toEqual({ desktop: true, glyph: true, square: true, clear: true });
      }
      expect(await voice.getAttribute("aria-label")).toBe("Speech to text");
      await holdMicrophone(page, false);
      const menu = page.getByRole("menu");
      expect(await menu.innerText()).toContain("Automatic");
      expect(await menu.innerText()).toContain("Talk");
      await shot(page, "vt31-menu");
      await page.keyboard.press("Escape");
      expect(await voice.evaluate(el => el === document.activeElement)).toBe(true);
      await holdMicrophone(page, false);
      await page.getByTestId("voice-talk").click();
      const strip = page.getByTestId("talk-strip");
      await page.locator(".talk-strip:not([data-state='checking'])[data-state]").waitFor();
      expect(await strip.getAttribute("data-state")).toBe("ready");
      expect(await strip.innerText()).toMatch(/on this Mac/i);
      expect(await page.evaluate(() => Reflect.get(window, "__local").requests)).toBe(0);
      await shot(page, "vt27-ready");
      await page.getByTestId("talk-start").click();
      await strip.filter({ hasText: "Write a note" }).waitFor({ timeout: 8000 });
      expect(await page.getByTestId("talk-send").count()).toBe(0);
      await page.getByTestId("talk-finish").click();
      const words = page.getByTestId("talk-words");
      await words.waitFor();
      expect(await words.inputValue()).toContain("at two");
      expect(await page.evaluate(() => Reflect.get(window, "__local").stream.active)).toBe(false);
      expect(model.requests).toHaveLength(0);
      expect((await f.api(file)).status).toBe(404);
      const edit = "Write a note. The train leaves at three.";
      await words.fill(edit);
      await shot(page, "vt27-review");
      model.plan = request => request.messages.some(item => item.role === "tool") ? undefined :
        callTool("execute", { purpose: "Write note", source: `return await ox.fs.write({ purpose: "Save note", path: "Train.txt", content: ${JSON.stringify(lastUser(request))} });` });
      await page.getByTestId("talk-send").click();
      await page.locator(".talk-strip[data-state=sent]").waitFor();
      expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
      expect(await (await f.api(file)).text()).toBe(edit);
      await page.getByTestId("user-message").filter({ hasText: edit }).waitFor({ timeout: 5000 });
      expect((await said(page)).filter(text => text === edit)).toHaveLength(1);
      expect(await box(page).inputValue()).toBe("Keep this draft");
      expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
      expect(uploads).toEqual([]);
      await page.getByTestId("talk-close").click();
      await holdMicrophone(page, false);
      await page.getByTestId("voice-settings").click();
      const choice = page.getByTestId("voice-input-auto");
      await choice.waitFor();
      expect(await choice.innerText()).toMatch(/on this Mac/i);
      expect(await choice.locator("input").isChecked()).toBe(true);
      expect(await setupContrast(page)).toBeGreaterThanOrEqual(4.5);
      await shot(page, "vt27-settings");
    } finally { await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-28 a browser without speech of its own on the device: Talk asks before each use of its service, the message box once; Automatic and a chosen provider stay as they are", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await f.json("/api/voice-input", "PUT", { engine: "auto" });
    const page = await open(f, f.phone, 375, chat, { dark: true, touch: true, language: "zh" });
    try {
      await simulatedSpeech(page);
      const starts = () => page.evaluate(() => Reflect.get(window, "__speech").starts);
      await box(page).fill("保留草稿");
      await holdMicrophone(page, true);
      expect(await page.getByTestId("voice-talk").innerText()).toContain("语音对话");
      const menu = page.getByRole("menu");
      await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished.then(() => true))));
      await shot(page, "vt31-phone-menu");
      expect(await menu.evaluate(node => ({
        clear: node.getBoundingClientRect().bottom <= document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().top,
        fits: node.scrollWidth <= node.clientWidth,
        targets: [...node.querySelectorAll("button")].every(el => el.getBoundingClientRect().height >= 44),
      }))).toEqual({ clear: true, fits: true, targets: true });
      await page.getByTestId("voice-talk").tap();
      const strip = page.getByTestId("talk-strip");
      await page.locator(".talk-strip[data-state]").waitFor();
      expect(await strip.innerText()).toMatch(/Google.*Apple/);
      const once = page.getByTestId("talk-service");
      expect(await once.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      expect(await starts()).toBe(0);
      await shot(page, "vt28-once");
      await once.tap();
      await page.getByTestId("talk-finish").waitFor();
      expect(await starts()).toBe(1);
      await page.getByTestId("talk-cancel").tap();
      await page.getByTestId("dictate").tap();
      await page.getByTestId("speech-consent").waitFor({ timeout: 5000 });
      await shot(page, "vt28-consent");
      await page.getByTestId("dialog-cancel").tap();
      expect(await starts()).toBe(1);
      expect(await box(page).inputValue()).toBe("保留草稿");
      expect((await f.json("/api/voice-input")).engine).toBe("auto");
      await page.evaluate(() => { location.hash = "#/settings/voiceinput"; });
      await page.getByTestId("voice-input-auto").waitFor();
      expect(await page.getByTestId("voice-input-auto").innerText()).toMatch(/Google.*Apple/);
      expect(await page.getByTestId("voice-input-gemini").innerText()).toContain("听写");
      expect(await setupContrast(page)).toBeGreaterThanOrEqual(4.5);
      await shot(page, "vt28-settings");
      await f.json("/api/voice-input", "PUT", { engine: "gemini" });
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
      await page.getByTestId("attach").tap();
      await page.getByTestId("plus-talk").tap();
      await page.getByTestId("talk-settings").waitFor();
      expect(await strip.innerText()).toContain("自动");
      expect(await starts()).toBe(1);
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-29 local dictation finishes, fails closed after audio errors, and releases a late grant after leaving Talk", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const page = await open(f, f.mac, 1280, chat);
    try {
      await nativeSpeech(page);
      await box(page).fill("Draft.");
      await page.getByTestId("dictate").click();
      await spoken(page, "Draft. Write a note");
      await keepWords(page);
      expect(await box(page).inputValue()).toBe("Draft. Write a note. The train leaves at two.");
      await page.evaluate(() => { Reflect.get(window, "__local").fail = true; });
      await page.getByTestId("dictate").click();
      await page.waitForFunction(() => Reflect.get(window, "__local").cancels > 0);
      await page.getByTestId("dictation-cancel").waitFor({ state: "detached" });
      expect(await box(page).inputValue()).toBe("Draft. Write a note. The train leaves at two.");
      expect(await page.evaluate(() => Reflect.get(window, "__local").stream.active)).toBe(false);
      await page.evaluate(() => { Reflect.get(window, "__local").delay = true; });
      await page.getByTestId("chat-talk").click();
      await page.getByTestId("talk-start").click();
      await page.waitForFunction(() => Reflect.get(window, "__local").requests === 3);
      await page.evaluate(() => {
        // An app that was left is hidden. The system's own question only makes it inactive, and that doesn't end Talk (STT-22c).
        window.dispatchEvent(new Event("openox-background"));
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Reflect.get(window, "__local").release();
      });
      await page.waitForFunction(() => !Reflect.get(window, "__local").stream.active);
      expect(await page.getByTestId("talk-strip").count()).toBe(0);
      expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-28/29 enforce local browser speech; an unsupported browser or failed preference read cannot start capture", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    const page = await open(f, f.mac, 1280, chat);
    try {
      await simulatedSpeech(page);
      await page.evaluate(() => {
        const Engine = Reflect.get(window, "SpeechRecognition");
        Engine.available = async (options: { processLocally: boolean }) => options.processLocally ? "available" : "unavailable";
        const original = Engine.prototype.start;
        Engine.prototype.processLocally = false;
        Engine.prototype.start = function () { Reflect.set(window, "localOnly", this.processLocally); original.call(this); };
      });
      await page.getByTestId("chat-talk").click();
      await page.locator(".talk-strip[data-state]").waitFor();
      expect(await page.getByTestId("talk-start").count()).toBe(1);
      await page.getByTestId("talk-start").click();
      await page.getByTestId("talk-finish").waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "localOnly"))).toBe(true);
      await page.getByTestId("talk-cancel").click();
      await page.evaluate(() => {
        for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: undefined, configurable: true });
        Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia() { Reflect.set(window, "recorded", true); throw new Error("unexpected"); } } });
      });
      await page.getByTestId("chat-talk").click();
      await page.getByTestId("talk-status").filter({ hasText: /type/i }).waitFor();
      expect(await page.getByTestId("talk-start").count()).toBe(0);
      await shot(page, "vt28-unavailable");
      await page.getByTestId("talk-close").click();
      await page.route("**/api/media/dictation?*", route => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
      await page.getByTestId("dictate").click();
      await page.getByTestId("toast-error").waitFor({ timeout: 4000 });
      expect(await page.evaluate(() => Reflect.get(window, "recorded"))).toBeUndefined();
      expect(model.requests).toHaveLength(0);
    } finally { await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-31b a working chat keeps its multiline draft clear of Voice in landscape with reduced motion", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model, "Use the same colours");
    const page = await open(f, f.phone, 844, chat, { language: "zh", dark: true, touch: true });
    try {
      await simulatedSpeech(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      // A page that only gets shorter has a keyboard. It goes when the menu opens, which moves the box; the menu goes along.
      await page.setViewportSize({ width: 844, height: 390 });
      const draft = "这是另一条消息。\n留着等会儿再发。";
      await box(page).fill(draft);
      await page.getByTestId("send-after").waitFor();
      await holdMicrophone(page, true);
      expect(await page.getByTestId("voice-talk").innerText()).toContain("当前任务");
      await page.waitForTimeout(300);
      await shot(page, "vt31b-landscape");
      const geometry = await page.getByRole("menu").evaluate(node => {
        const popup = node.getBoundingClientRect(), composer = document.querySelector('[data-testid="composer"]')!.getBoundingClientRect();
        // There is room for three rows; the rest can be scrolled to.
        const rows = [...node.querySelectorAll("button")], last = rows.at(-1)!;
        last.scrollIntoView({ block: "nearest" });
        const seen = last.getBoundingClientRect();
        node.scrollTop = 0;
        return { gap: composer.top - popup.bottom, visible: popup.top >= 8 && seen.top >= popup.top && seen.bottom <= popup.bottom && rows.every(item => item.getBoundingClientRect().height >= 44) };
      });
      expect(geometry.gap).toBeGreaterThanOrEqual(7);
      expect(geometry.visible).toBe(true);
      await page.getByTestId("voice-talk").tap();
      await page.getByTestId("talk-service").waitFor();
      expect(await page.getByTestId("talk-stop-task").isVisible()).toBe(true);
      await page.getByTestId("talk-close").click();
      expect(await box(page).inputValue()).toBe(draft);
      expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
      expect(f.host.profile.busy(chat)).toBe(true);
    } finally { model.release(); await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-32 Voice offers Talk before the first Main or side message, reserves only on Start and keeps the typed draft", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const main of [true, false]) {
      const page = await f.open(main ? f.phone : f.mac, main ? 390 : 1280, { touch: main, hash: main ? "#/main" : "#/side" });
      try {
        const created: string[] = [];
        page.on("request", request => {
          const path = new URL(request.url()).pathname;
          if (request.method() === "POST" && /^\/api\/conversations(\/main)?$/.test(path)) created.push(path);
        });
        await nativeSpeech(page);
        await box(page).fill("Not part of my request");
        const choose = async () => {
          await holdMicrophone(page, main);
          await page.getByTestId("voice-talk").click();
          await page.getByTestId("talk-start").waitFor({ timeout: 5000 });
        };
        await choose();
        await page.getByTestId("talk-close").click();
        await choose();
        expect(created).toEqual([]);
        expect(await page.evaluate(() => Reflect.get(window, "__local").requests)).toBe(0);
        await shot(page, `vt32-start-${main ? "main" : "side"}`);
        await page.getByTestId("talk-start").click();
        await page.getByTestId("talk-finish").waitFor({ timeout: 6000 });
        if (main) expect(await page.locator(".talk-title").innerText()).toContain("Main chat");
        const chat = Number(await page.getByTestId("talk-strip").getAttribute("data-chat"));
        expect(created).toEqual([main ? "/api/conversations/main" : "/api/conversations"]);
        expect((await view(f, chat)).summary).toMatchObject({ id: chat, lastActivity: null });
        expect((await f.json("/api/conversations/main")).id === chat).toBe(main);
        await page.getByTestId("talk-finish").click();
        const text = main ? "Make a note" : "Save a draft";
        await page.getByTestId("talk-words").fill(text);
        expect(model.requests).toHaveLength(main ? 0 : 1);
        await page.getByTestId("talk-send").click();
        await page.locator(".talk-strip[data-state=sent]").waitFor();
        await page.getByTestId("user-message").filter({ hasText: text }).waitFor({ timeout: 5000 });
        expect(await said(page)).toEqual([text]);
        expect(await box(page).inputValue()).toBe("Not part of my request");
        expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
      } finally { await page.context().close(); }
    }
  }, automatic);
}, 90_000);

test("VT-32 a first spoken request cannot take over a Main chat started elsewhere during setup", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const page = await f.open(f.phone, 390, { touch: true, hash: "#/main" });
    try {
      await nativeSpeech(page);
      await holdMicrophone(page, true);
      await page.getByTestId("voice-talk").waitFor();
      await page.getByTestId("voice-talk").tap();
      await page.getByTestId("talk-start").waitFor();
      const chat = (await f.json("/api/conversations/main", "POST", {})).id;
      await f.json(messages(chat), "POST", { text: "Intervening work" });
      expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
      if (await page.getByTestId("talk-start").isVisible()) {
        await page.getByTestId("talk-start").tap();
        await page.getByTestId("talk-start").waitFor({ state: "detached" });
        await page.waitForFunction(() => !document.querySelector(".talk-strip") || document.querySelector(".talk-strip[data-state=failed]") !== null);
      }
      expect(await page.evaluate(() => Reflect.get(window, "__local").requests)).toBe(0);
      expect(model.requests).toHaveLength(1);
    } finally { await page.context().close(); }
  }, automatic);
}, 90_000);

test("VT-02/06/09 review before steering on desktop and phone, keep drafts and resolve a lost reply without reposting", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await f.json("/api/voice-input", "PUT", { engine: "browser" });
    for (const phone of [false, true]) {
      oneStep(model);
      const chat = await working(f, model, "Make a chart");
      const page = await open(f, phone ? f.phone : f.mac, phone ? 390 : 1280, chat, { language: phone ? "zh" : "en", dark: phone, touch: phone });
      try {
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await simulatedSpeech(page);
        await box(page).fill("Draft stays separate");
        const start = page.getByTestId("talk-start"), send = page.getByTestId("talk-send");
        if (phone) await page.getByTestId("attach").tap();
        const trigger = page.getByTestId(phone ? "plus-talk" : "chat-talk");
        expect(await trigger.count()).toBe(1);
        await trigger.click();
        await start.waitFor();
        expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
        expect(await page.getByTestId("talk-strip").innerText()).toContain(phone ? "语音服务" : "speech service");
        await shot(page, `vt02-${phone ? "phone" : "wide"}`);
        await start.click();
        await page.getByTestId("talk-finish").waitFor();
        await page.evaluate(() => Reflect.get(window, "__speech").heard("move the legend", false));
        expect(await send.count()).toBe(0);
        await page.evaluate(() => Reflect.get(window, "__speech").heard("Move the legend"));
        await page.getByTestId("talk-finish").click();
        const transcript = page.getByTestId("talk-words");
        expect(await transcript.inputValue()).toBe("Move the legend");
        const phrase = phone ? "保留柱形，图例放到右侧。" : "Keep the bars and place the legend on the right.";
        await transcript.fill(phrase);
        expect(await box(page).inputValue()).toBe("Draft stays separate");
        expect(f.host.queue.list(chat)).toEqual([]);
        await shot(page, `vt02-review-${phone ? "phone" : "wide"}`);
        expect(await page.getByTestId("talk-strip").evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().bottom < innerHeight)).toBe(true);
        if (phone) expect(await send.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        let posts = 0;
        await page.route("**/api/talk/*", async route => {
          if (route.request().method() !== "POST") return route.continue();
          posts++;
          if (phone) return route.continue();
          await route.fetch();
          return route.abort();
        });
        await send.click();
        await page.locator('[data-testid="talk-strip"][data-state="waiting"]').waitFor();
        expect(posts).toBe(1);
        expect(await page.getByTestId("talk-withdraw").isVisible()).toBe(true);
        expect(f.host.queue.list(chat).map(item => item.text)).toEqual([phrase]);
        model.release();
        await page.locator('[data-testid="talk-strip"][data-state="read"]').waitFor();
        expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
        expect(await said(page)).toContain(phrase);
        expect(posts).toBe(1);
        expect(await box(page).inputValue()).toBe("Draft stays separate");
        expect(errors).toEqual([]);
      } finally { model.release(); await page.context().close(); }
    }
  }, speech);
}, 120_000);

test("VT-08/09 interrupting a finished review keeps the words on this page without sending or replacing the typed draft", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await f.json("/api/voice-input", "PUT", { engine: "browser" });
    const chat = await newChat(f);
    const page = await open(f, f.mac, 860, chat);
    try {
      await simulatedSpeech(page);
      await box(page).fill("An unrelated draft");
      await page.getByTestId("attach").click();
      await page.getByTestId("plus-talk").click();
      await page.getByTestId("talk-start").click();
      await page.getByTestId("talk-finish").waitFor();
      await page.evaluate(() => Reflect.get(window, "__speech").heard("Keep the bars."));
      await page.getByTestId("talk-finish").click();
      const words = page.getByTestId("talk-words");
      await words.fill("Keep all three bars.");
      await page.evaluate(() => {
        window.dispatchEvent(new Event("offline"));
        window.dispatchEvent(new Event("openox-background"));
        window.dispatchEvent(new Event("online"));
      });
      expect(await words.isVisible()).toBe(true);
      expect(await words.inputValue()).toBe("Keep all three bars.");
      expect(await box(page).inputValue()).toBe("An unrelated draft");
      expect(await page.getByTestId("talk-send").count()).toBe(0);
      expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(1);
      expect(model.requests).toHaveLength(0);
      await shot(page, "vt08-interrupted");
      await page.getByTestId("talk-close").click();
      expect(await words.count()).toBe(0);
    } finally { await page.context().close(); }
  }, speech);
}, 90_000);

test("VT-03/04/05/19 one capture owner, explicit start, interruption, silence, permission denial and no background restart", async () => {
  await fixture(async f => {
    await useModel(f);
    await f.json("/api/voice-input", "PUT", { engine: "browser" });
    const chat = await newChat(f);
    const page = await open(f, f.mac, 1280, chat), second = await open(f, f.phone, 1024, chat);
    await simulatedSpeech(page); await simulatedSpeech(second);
    await box(page).waitFor();
    expect(await page.getByTestId("chat-talk").count()).toBe(1);
    await page.getByTestId("chat-talk").click();
    await page.getByTestId("talk-start").waitFor();
    await second.getByTestId("chat-talk").click();
    await second.getByTestId("talk-status").filter({ hasText: /already open/i }).waitFor();
    expect(await second.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
    await page.getByTestId("talk-start").click();
    await page.getByTestId("talk-finish").waitFor();
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.get(window, "__speech").heard("late command");
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(await page.evaluate(() => [Reflect.get(window, "__speech").aborts, Reflect.get(window, "__speech").starts])).toEqual([1, 1]);
    expect(await page.getByTestId("talk-send").count()).toBe(0);
    await page.getByTestId("talk-strip").waitFor({ state: "detached" });
    await page.getByTestId("chat-talk").click();
    await page.getByTestId("talk-start").click();
    await page.getByTestId("talk-finish").click();
    await page.getByTestId("talk-status").filter({ hasText: /catch that|no speech/i }).waitFor();
    await page.getByTestId("talk-close").click();
    await page.evaluate(() => { Reflect.get(window, "__speech").denied = true; });
    await page.getByTestId("chat-talk").click();
    await page.getByTestId("talk-start").click();
    await page.getByTestId("talk-status").filter({ hasText: /microphone/i }).waitFor();
    await shot(page, "vt03-denied");
    expect(await page.getByTestId("talk-send").count()).toBe(0);
    expect((await view(f, chat)).blocks.filter((block: { kind: { type: string } }) => block.kind.type === "userText")).toHaveLength(0);
    await page.context().close(); await second.context().close();
  }, speech);
}, 120_000);

test("VT-16/17/18/20 unqualified audio stays reviewed; starting cuts playback, interrupting the mic leaves work running, Stop targets that task", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await f.json("/api/voice-input", "PUT", { engine: "browser" });
    const id = await newChat(f);
    await f.json(messages(id), "POST", { text: "Start with horizontal bars" });
    expect((await f.until(() => view(f, id), value => !value.busy)).busy).toBe(false);
    const page = await open(f, f.mac, 1280, id);
    await page.route("**/api/media", route => route.fulfill({ json: { reachable: true, dictation: true, capabilities: [{ id: "speech", state: "installed", model: "fixture" }] } }));
    await page.route("**/api/media/speech", route => route.fulfill({ contentType: "audio/wav", body: Buffer.from("RIFF") }));
    await page.reload();
    await simulatedSpeech(page);
    await page.evaluate(() => {
      const audio = { plays: 0, pauses: 0, playing: false };
      Reflect.set(window, "__audio", audio);
      Reflect.set(window, "Audio", class {
        src = "";
        async play() { audio.plays++; audio.playing = true; }
        pause() { audio.pauses++; audio.playing = false; }
        removeAttribute() { this.src = ""; }
      });
    });
    const play = async () => {
      const reply = page.locator(".message-part").first();
      await reply.hover();
      await reply.getByTestId("message-more").click();
      await page.getByTestId("read-aloud").click();
    };
    await play();
    await page.waitForFunction(() => Reflect.get(window, "__audio").plays > 0);
    model.hold();
    try {
      await f.json(messages(id), "POST", { text: "Now move the legend" });
      expect(await f.until(async () => f.host.profile.busy(id), Boolean)).toBe(true);
      await page.getByTestId("chat-talk").click();
      expect(await page.evaluate(() => Reflect.get(window, "__audio").playing)).toBe(true);
      await page.getByTestId("talk-start").click();
      await page.getByTestId("talk-finish").waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "__audio").pauses)).toBe(1);
      await play();
      await page.evaluate(() => window.dispatchEvent(new Event("openox-background")));
      await page.getByTestId("talk-strip").waitFor({ state: "detached" });
      expect(await page.evaluate(() => [Reflect.get(window, "__audio").plays, Reflect.get(window, "__speech").aborts])).toEqual([1, 1]);
      expect(f.host.profile.busy(id)).toBe(true);
      await page.getByTestId("chat-talk").click();
      await page.getByTestId("talk-start").click();
      await page.getByTestId("talk-finish").waitFor();
      await page.evaluate(() => Reflect.get(window, "__speech").heard("Unreviewed speech"));
      expect(await page.getByTestId("talk-handsfree").count()).toBe(0);
      expect(f.host.queue.list(id)).toEqual([]);
      expect(await page.getByTestId("talk-stop-task").count()).toBe(1);
      await page.getByTestId("talk-stop-task").click();
      expect(await f.until(async () => f.host.profile.busy(id), busy => !busy)).toBe(false);
      expect(await page.evaluate(() => Reflect.get(window, "__speech").aborts)).toBe(2);
      expect(await said(page)).not.toContain("Unreviewed speech");
    } finally { model.release(); await page.context().close(); }
  }, { ...speech, OPENOX_LIVE_TALK: "1" });
}, 100_000);

test("VT-08/10 an approval suspends speech and a spoken yes cannot authorize it", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await f.json("/api/voice-input", "PUT", { engine: "browser" });
    model.plan = () => model.requests.length === 1 ? callTool("execute", { purpose: "Inspect Spaces",
      source: 'return await ox.space.list({purpose:"Inspect Spaces"});' }) : undefined;
    const chat = await working(f, model);
    const page = await open(f, f.phone, 390, chat, { touch: true });
    await simulatedSpeech(page);
    await page.getByTestId("attach").tap();
    await page.getByTestId("plus-talk").tap();
    await page.getByTestId("talk-start").click();
    await page.getByTestId("talk-finish").waitFor();
    model.release();
    await page.getByTestId("pending-approval").waitFor({ timeout: 10_000 });
    await page.getByTestId("talk-strip").waitFor({ state: "detached" });
    await page.evaluate(() => Reflect.get(window, "__speech").heard("yes"));
    expect(await page.evaluate(() => Reflect.get(window, "__speech").aborts)).toBe(1);
    expect((await f.api("/api/talk", "POST", { version: 1, chat })).status).toBe(409);
    expect((await view(f, chat)).pendingPrompt).toBeDefined();
    expect(f.host.queue.list(chat)).toEqual([]);
    await f.json(`/api/conversations/${chat}/stop`, "POST", {});
    await page.context().close();
  }, speech);
}, 90_000);

const focused = { ...on, OPENOX_PROMPT_CLARITY: "1", OPENOX_UI_POLISH: "1", OPENOX_SAFE_SPACE: "1" };
for (const approval of [false, true]) test(`CUI-0${approval ? 2 : 1} a rolling view places the send before its ${approval ? "approval" : "reply"} after a return`, async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await f.json(messages(chat), "POST", { text: "First" });
    expect((await f.until(() => view(f, chat), item => !item.busy)).busy).toBeFalse();
    if (approval) model.plan = () => callTool("execute", { purpose: "Inspect Spaces", source: 'return await ox.space.list({purpose:"Inspect Spaces"});' });
    const page = await open(f, f.phone, 390, chat, { touch: true, dark: approval });
    try {
      await page.getByTestId("agent-message").filter({ hasText: "Answer 1" }).waitFor();
      await page.route(`${f.origin}/api/conversations/${chat}`, async route => {
        const response = await route.fetch(), body = await response.json();
        const start = body.blocks.findLastIndex((item: { kind: { type: string } }) => item.kind.type === "userText");
        await route.fulfill({ response, json: { ...body, blocks: body.blocks.slice(Math.max(0, start)) } });
      });
      const text = approval ? "Ask before reading" : "First";
      model.hold();
      await box(page).fill(text);
      await button(page, "send").click();
      expect(await f.until(async () => model.requests.length, n => n === 2)).toBe(2);
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      model.release();
      const result = approval ? page.getByTestId("pending-approval") : page.getByTestId("agent-message").filter({ hasText: "Answer 2" });
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await result.waitFor({ timeout: 10_000 });
        const turns = await page.locator('[data-testid="user-message"], [data-testid="pending-approval"], [data-testid="agent-message"]')
          .evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));
        expect(turns).toEqual(["user-message", approval ? "pending-approval" : "agent-message"]);
        expect(await said(page)).toEqual([text]);
        if (!reload) await shot(page, approval ? "cui02-decision" : "cui01-reply");
      }
      expect(model.requests).toHaveLength(2);
    } finally {
      model.release();
      if (approval) await f.api(`/api/conversations/${chat}/stop`, "POST", {});
      await page.context().close();
    }
  }, focused);
}, 45_000);

test("CUI-03 matched composers keep the attachment and one send, without count and deferred-send chips", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const phone of [true, false]) {
      const chat = await newChat(f), path = `conversations/${chat}/Trail.txt`;
      await f.host.profile.writeFile(path, "Trail");
      model.hold();
      await f.json(messages(chat), "POST", { text: "Review this", attachments: [path] });
      const page = await open(f, phone ? f.phone : f.mac, phone ? 375 : 1200, chat, { touch: phone, dark: phone, language: phone ? "zh" : "en" });
      try {
        await page.getByTestId("user-message").getByRole("link", { name: "Trail.txt" }).waitFor();
        await box(page).fill("Add the distance");
        await button(page, "send").waitFor();
        expect([await page.getByTestId("files-chip").count(), await page.getByTestId("send-after").count()]).toEqual([0, 0]);
        await shot(page, phone ? "cui03-phone" : "cui03-desktop");
        await button(page, "send").click();
        const queued = page.getByTestId("queued-message");
        await queued.waitFor();
        expect(await queued.getAttribute("data-steer")).not.toBeNull();
        await page.getByTestId("queued-cancel").click();
        await queued.waitFor({ state: "detached" });
        expect(await box(page).inputValue()).toBe("Add the distance");
      } finally { model.release(); await page.context().close(); }
      expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBeFalse();
    }
    expect(model.requests).toHaveLength(2);
  }, focused);
}, 60_000);

test("PUX-05 a correction sent during approval stays with the original request through a second tool and reload", async () => {
  await fixture(async f => {
    await f.api("/api/settings/show-activity", "PUT", { enabled: true });
    const model = await useModel(f);
    for (const phone of [false, true]) {
      const start = model.requests.length;
      model.plan = () => {
        const step = model.requests.length - start;
        if (step === 1) return callTool("execute", { purpose: "Inspect Spaces", source: 'return await ox.space.list({purpose:"Inspect Spaces"});' });
        if (step === 2) return callTool("execute", { purpose: "Use correction", source: 'return "updated";' });
        return undefined;
      };
      const chat = await working(f, model);
      const page = await open(f, phone ? f.phone : f.mac, phone ? 390 : 1280, chat, { language: phone ? "zh" : "en", dark: phone, touch: phone });
      model.release();
      const approval = page.getByTestId("pending-approval");
      await approval.waitFor({ timeout: 10_000 });
      if (phone) {
        const targets = approval.locator(".request-options button");
        expect(await targets.count()).toBeGreaterThanOrEqual(2);
        expect(await targets.evaluateAll(items => Math.min(...items.map(item => item.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(44);
      }
      await box(page).fill("keep the bars");
      await button(page, "send").click();
      await page.getByTestId("queued-cancel").click();
      await page.getByTestId("queued-message").waitFor({ state: "detached" });
      expect(await box(page).inputValue()).toBe("keep the bars");
      await button(page, "send").click();
      const waiting = page.getByTestId("queued-status");
      await waiting.waitFor();
      expect(await approval.isVisible()).toBe(true);
      const pendingText = await waiting.innerText();
      await shot(page, `pux05-${phone ? "phone" : "desktop"}-waiting`);
      await approval.getByTestId("approval-approve").click();
      await page.getByTestId("agent-message").filter({ hasText: `Answer ${start + 3}` }).waitFor({ timeout: 10_000 });
      expect((await f.until(() => view(f, chat), value => !value.busy)).busy).toBe(false);
      expect(JSON.stringify(model.requests[start + 1]!.messages).split("keep the bars")).toHaveLength(2);
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        await page.getByTestId("activity-toggle").first().waitFor();
        expect(await page.getByTestId("activity-toggle").count()).toBe(1);
        expect(await said(page)).toEqual(["first", "keep the bars"]);
        expect(await page.getByTestId("steer-received").innerText()).toBe(phone ? "智能体已读取" : "Read by agent");
        await page.getByTestId("activity-toggle").click();
        // Decision 0302: the steps by what they are for; the functions are one press further.
        await page.getByTestId("activity-all").waitFor();
        expect(await page.getByTestId("activity-step").locator(".step-name").count()).toBe(0);
        await page.getByTestId("activity-all").click();
        expect(await page.getByTestId("activity-step").locator(".step-name").allTextContents()).toEqual(["execute", "ox.space.list", "execute"]);
        expect(await page.getByTestId("activity-card").count()).toBe(1);
        await shot(page, `pux05-${phone ? "phone" : "desktop"}-${reload ? "reloaded" : "done"}`);
      }
      expect(pendingText).toContain(phone ? "等待下一步" : "Waiting for next step");
      await box(page).fill("another request");
      await button(page, "send").click();
      await page.getByTestId("agent-message").filter({ hasText: `Answer ${start + 4}` }).waitFor();
      expect(await said(page)).toEqual(["first", "keep the bars", "another request"]);
      expect(await page.getByTestId("steer-received").count()).toBe(1);
      await page.context().close();
    }
  }, { ...on, OPENOX_PROMPT_CLARITY: "1", OPENOX_SAFE_SPACE: "1" }, { name: "steer-approval" });
}, 120_000);

test("PUX-06/07 the model receives the question, Space receipt and test scope rules only when enabled", async () => {
  for (const enabled of [false, true]) {
    await fixture(async f => {
      const model = await useModel(f);
      const chat = await working(f, model);
      model.release();
      expect((await f.until(() => view(f, chat), item => !item.busy)).busy).toBe(false);
      const system = JSON.stringify(model.requests[0]!.messages.filter(message => message.role === "system"));
      for (const rule of ["never test a tool by asking the person", "ox.space.create returns the registered Space", "a narrow retry is not a full rerun", "simulation is not an end-to-end test"]) {
        expect(system.toLowerCase().includes(rule.toLowerCase())).toBe(enabled);
      }
    }, { ...on, OPENOX_PROMPT_CLARITY: enabled ? "1" : "0" }, { browser: false, name: "honest-outcomes" });
  }
});

test("SR-P1 while the run is the person's own, Send goes to the run and Send after it finishes waits: the bubble says Sent to the run, Cancel takes it back, and a run that reads it shows the person's message; Mac 1280 English, phone 390 Chinese dark", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    oneStep(model);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).waitFor();
    // An empty box is Stop, and the second way is not offered; words make Send, named for what it does, with the other way beside it.
    await button(page, "stop").waitFor();
    expect(await page.locator(".composer-after").isVisible()).toBe(false);
    await box(page).fill("make the star gold");
    await button(page, "send").waitFor();
    expect(await page.getByTestId("send").getAttribute("aria-label")).toBe("Send to the run");
    await page.getByTestId("send-after").waitFor({ state: "visible" });
    expect(await page.getByTestId("send-after").innerText()).toBe("Send after it finishes");
    expect(await fits(page)).toEqual({ inside: true, scroll: true });
    await shot(page, "steer-choice-en-1280");
    // Cancel: the words come back to the box, and the run never reads them.
    await box(page).press("Enter");
    const bubble = page.getByTestId("queued-message");
    await bubble.waitFor();
    expect(await bubble.getAttribute("data-steer")).not.toBeNull();
    expect(await page.getByTestId("queued-status").innerText()).toContain("Sent to the run");
    expect(await page.getByTestId("queued-cancel").innerText()).toBe("Cancel");
    expect((await view(f, chat)).queued.map((item: any) => [item.text, item.steer])).toEqual([["make the star gold", true]]);
    await shot(page, "steer-sent-en-1280");
    await page.getByTestId("queued-cancel").click();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="queued-message"]').length === 0);
    expect(await box(page).inputValue()).toBe("make the star gold");
    expect((await view(f, chat)).queued).toEqual([]);
    // Send again: it is read at the run's next step, and turns into the person's own message between the agent's steps.
    await box(page).press("Enter");
    await bubble.waitFor();
    expect(model.requests).toHaveLength(1);
    model.release();
    await page.getByTestId("agent-message").filter({ hasText: "Answer 2" }).waitFor();
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    expect(await said(page)).toEqual(["first", "make the star gold"]);
    expect(JSON.stringify(model.requests[1]!.messages)).toContain("make the star gold");
    expect((await view(f, chat)).queued).toEqual([]);
    await shot(page, "steer-read-en-1280");
    // A steer is not a request that can be edited: once the chat is free the request's menu has Edit, and the steer's has none.
    await f.until(() => view(f, chat), value => !value.busy);
    const offersEdit = async (bubble: Locator) => {
      await bubble.hover();
      await bubble.getByTestId("message-more").click();
      const offered = (await page.getByTestId("edit-message").count()) > 0;
      await page.keyboard.press("Escape");
      await page.getByTestId("edit-message").waitFor({ state: "detached" });
      return offered;
    };
    expect([await offersEdit(page.locator(".turn.user").first()), await offersEdit(page.locator(".turn.user").last())]).toEqual([true, false]);
    await page.context().close();

    // The other way: it waits for the chat to be free, as in 0098, and the run does not read it.
    const second = await working(f, model, "again");
    const later = await open(f, f.mac, 1280, second);
    await box(later).fill("and then a readme");
    await later.getByTestId("send-after").click();
    const waiting = later.getByTestId("queued-message");
    await waiting.waitFor();
    expect(await waiting.getAttribute("data-steer")).toBeNull();
    expect(await later.getByTestId("queued-status").innerText()).toContain("Waiting for OpenOx to finish");
    expect((await view(f, second)).queued.map((item: any) => [item.text, "steer" in item])).toEqual([["and then a readme", false]]);
    model.release();
    await later.getByTestId("agent-message").filter({ hasText: "Answer" }).last().waitFor();
    await f.until(() => view(f, second), value => !value.busy && value.queued.length === 0);
    expect(JSON.stringify(model.requests.find(request => JSON.stringify(request.messages).includes("again") && request.messages.some(message => message.role === "tool"))?.messages)).not.toContain("and then a readme");
    await later.context().close();

    // A paired phone, in Chinese, dark: the return key is a new line, so Send is the button; native copy; the choice fits the screen.
    const third = await working(f, model, "第一条");
    const phone = await open(f, f.phone, 390, third, { language: "zh", dark: true, touch: true });
    await button(phone, "stop").waitFor();
    await box(phone).fill("把星星改成金色");
    await button(phone, "send").waitFor();
    expect(await phone.getByTestId("send").getAttribute("aria-label")).toBe("发给进行中的任务");
    await phone.getByTestId("send-after").waitFor({ state: "visible" });
    expect(await phone.getByTestId("send-after").innerText()).toBe("忙完再发送");
    expect(await fits(phone)).toEqual({ inside: true, scroll: true });
    await shot(phone, "steer-choice-zh-dark-390");
    await phone.getByTestId("send").tap();
    await phone.getByTestId("queued-message").waitFor();
    expect(await phone.getByTestId("queued-status").innerText()).toContain("已发给进行中的任务");
    expect(await phone.getByTestId("queued-cancel").innerText()).toBe("取消");
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(phone, "steer-sent-zh-dark-390");
    model.release();
    await phone.getByTestId("agent-message").filter({ hasText: "Answer" }).last().waitFor();
    expect(await phone.getByTestId("queued-message").count()).toBe(0);
    await phone.context().close();
  }, on, { name: "steering-page" });
}, 240_000);

test("SR-P1b with the gate off the box is as it was: Send is Send, there is no second way, and a message waits as in 0098", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).fill("second");
    await button(page, "send").waitFor();
    expect(await page.getByTestId("send").getAttribute("aria-label")).toBe("Send");
    expect(await page.locator(".composer-after").isVisible()).toBe(false);
    await box(page).press("Enter");
    const bubble = page.getByTestId("queued-message");
    await bubble.waitFor();
    expect(await bubble.getAttribute("data-steer")).toBeNull();
    expect(await page.getByTestId("queued-status").innerText()).toContain("Waiting for OpenOx to finish");
    model.release();
    await page.context().close();
  }, { ...on, OPENOX_STEER_RUN: "0" }, { name: "steering-page-off" });
}, 120_000);

test("SR-P1c a steer whose run ended without reading it is labelled as a message that waits while the next run works", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    // The first run answers in words, so it never reads a steer.
    const chat = await working(f, model);
    const page = await open(f, f.mac, 1280, chat);
    await box(page).fill("and then a readme");
    await page.getByTestId("send-after").click();
    await page.getByTestId("queued-message").waitFor();
    await box(page).fill("make the star gold");
    await box(page).press("Enter");
    const steered = page.locator('[data-testid="queued-message"][data-steer]');
    await steered.waitFor();
    expect(await steered.getByTestId("queued-status").innerText()).toContain("Sent to the run");
    // The first run ends without reading it, and the other message starts the next run (held): the steer, meant for the first run, now waits like any message.
    model.release();
    model.hold();
    await f.until(async () => ({ view: await view(f, chat), requests: model.requests.length }), value => value.view.busy && value.requests === 2);
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="queued-message"][data-steer]').length === 0);
    const waiting = page.getByTestId("queued-message");
    expect(await waiting.count()).toBe(1);
    expect(await waiting.getByTestId("queued-status").innerText()).toContain("Waiting for OpenOx to finish");
    model.release();
    await page.context().close();
  }, on, { name: "steering-page" });
}, 120_000);

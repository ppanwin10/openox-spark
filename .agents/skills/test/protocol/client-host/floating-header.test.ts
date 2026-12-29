import { expect, test } from "bun:test";
import { join } from "node:path";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { view, newChat } from "./fixtures/held-model";
import { ask, call, useTeller, type Teller } from "./fixtures/telling";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0305: the header floats, one label says how the connection is, no bar at the bottom, and what closes always closes (FH-01–FH-17, FH-19).
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_UI_POLISH: "1", OPENOX_SAFE_SPACE: "1", OPENOX_NATIVE_APPS: "1", OPENOX_COMPUTER_PAGE: "1", OPENOX_SIMPLE_COMPUTER_PAGE: "1", OPENOX_DESKTOP_SHELL: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_CHANGE_FEED: "1", OPENOX_FAST_OPEN: "1",
  OPENOX_CLIENT_REFRESH: "1", OPENOX_CHAT_SETTINGS: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_BROWSER_JOBS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_VOICE_INPUT: "1" };
const withModel = (work: (f: Fixture, teller: Teller) => Promise<void>, extra: Record<string, string> = {}) => fixture(async f => work(f, await useTeller(f)), { ...on, ...extra }, { name: "floating-header" });
const phone: OpenOptions = { touch: true, language: "zh" }, desk: OpenOptions = { language: "zh" };
const sizes = [[390, phone], [1280, desk]] as [number, OpenOptions][];
const paragraph = (index: number) => `第 ${index} 段：今天把几个文件整理了一遍，标题、日期和负责人都对上了，剩下的明天再看。`;
const long = Array.from({ length: 30 }, (_, index) => paragraph(index + 1)).join("\n\n");
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

/** A chat with more than a screen of messages. */
async function longChat(f: Fixture, teller: Teller) {
  const { id } = await ask(f, teller, "整理一下", [[long]]);
  await ask(f, teller, "再整理一下", [[long]], id);
  return id;
}
async function opened(f: Fixture, id: number, width: number, options: OpenOptions, before?: (page: Page) => Promise<void>, until = paragraph(30)) {
  const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash: "#/feed" });
  page.setDefaultTimeout(8_000);
  if (before) await before(page);
  await page.goto(`${f.origin}/#/c/${id}`);
  await page.reload();
  await page.getByText(until).last().waitFor();
  await page.waitForTimeout(500);
  return page;
}
/** Where things are, in whole points. */
const places = (page: Page) => page.evaluate(() => {
  const box = (node: Element | null | undefined) => { const at = node?.getBoundingClientRect(); return at && at.height ? [at.left, at.top, at.width, at.height].map(Math.round) : null; };
  const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller"), middle = [...document.querySelectorAll<HTMLElement>("[data-testid=agent-message] p")].find(node => node.getBoundingClientRect().top > 260);
  return { list: box(scroller), newest: Math.round([...document.querySelectorAll<HTMLElement>("[data-testid=agent-message]")].at(-1)!.getBoundingClientRect().bottom), reading: [middle?.textContent, Math.round(middle?.getBoundingClientRect().top ?? 0)],
    box: box(document.querySelector(".composer")) };
});
const readUp = async (page: Page) => {
  await page.evaluate(() => { const list = document.querySelector<HTMLElement>(".chat-stage > .scroller")!; list.dispatchEvent(new WheelEvent("wheel", { deltaY: -900, bubbles: true })); list.scrollTop -= 900; });
  await page.waitForTimeout(400);
};
const label = (page: Page) => page.getByTestId("connection-pill");
const lose = (page: Page) => page.context().setOffline(true), find = (page: Page) => page.context().setOffline(false);
const lost = (page: Page) => page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-tone") === "away", null, { timeout: 20_000 });
/** How much of a part of the screen isn't the page's own background. */
async function covered(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  const picture = (await page.screenshot({ clip, animations: "disabled" })).toString("base64");
  return page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), letter => letter.charCodeAt(0))])), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data, plain = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!.slice(0, 3).map(Number);
    let other = 0;
    for (let at = 0; at < pixels.length; at += 4) if (plain.some((value, index) => Math.abs(value - pixels[at + index]!) > 6)) other++;
    return other / (pixels.length / 4);
  }, picture);
}

/** As WebKit treats a page an app hands it as data: it keeps no history for it, so nothing is added and going back does nothing. */
const withoutHistory = () => {
  Object.defineProperties(History.prototype, { length: { get: () => 1 }, state: { get: () => null } });
  History.prototype.back = History.prototype.forward = History.prototype.go = () => { Reflect.set(window, "__steps", (Reflect.get(window, "__steps") ?? 0) + 1); };
};
/** How often a page that has no history was sent back in it. */
const stepped = (page: Page) => page.evaluate(() => Reflect.get(window, "__steps") ?? 0);
/** The page as the apps open it: the Host's one-file page, from the copy on the device, once a live page has kept what it read. */
async function fromCopy(f: Fixture, width: number, options: OpenOptions, hash: string) {
  const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash });
  page.setDefaultTimeout(8_000);
  await page.addInitScript(platform => Reflect.set(window, "openoxNative", { platform, opening: sessionStorage.getItem("opening") === "1", showHosts() {}, haptic() {}, offlineCopy() {}, openingFailed() { sessionStorage.setItem("failed", "1"); }, openLive() {}, retry() {},
    fastOpen(on: boolean, build: string) { sessionStorage.setItem("kept", `${on}:${build}`); }, probe: async () => null }), width < 600 ? "ios" : "macos");
  await page.reload();
  await page.waitForFunction(() => /^true:./.test(sessionStorage.getItem("kept") ?? ""), null, { timeout: 25_000 });
  const whole = await (await fetch(`${f.origin}/offline.html`)).text();
  expect(whole).toContain('name="openox-offline"');
  let saved = false;
  await page.route(url => url.origin === f.origin && url.pathname === "/", route => saved ? route.fulfill({ contentType: "text/html; charset=utf-8", body: whole }) : route.fallback());
  await page.addInitScript(`if (sessionStorage.getItem("opening") === "1") (${withoutHistory})()`);
  // What was read is written to the copy a moment later, and at once when the page goes into the background.
  await page.waitForTimeout(1_500);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForFunction(() => localStorage.getItem("ox.offlineCopy") === "1", null, { timeout: 25_000 });
  await page.waitForTimeout(700);
  saved = true;
  await page.evaluate(() => sessionStorage.setItem("opening", "1"));
  await page.reload();
  await page.waitForFunction(() => sessionStorage.getItem("failed") || document.querySelector("[data-testid=composer-input]"));
  expect(await page.evaluate(() => [!!document.querySelector('meta[name="openox-offline"]'), history.length, sessionStorage.getItem("failed")])).toEqual([true, 1, null]);
  return page;
}
const sheet = (page: Page) => page.locator("dialog.settings-dialog[open]");
async function dragDown(page: Page) {
  const at = (await sheet(page).boundingBox())!;
  await page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y)!, fire = (type: string, to: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, pointerType: "touch", clientX: x, clientY: to }));
    fire("pointerdown", y); for (let step = 1; step <= 10; step++) fire("pointermove", y + step * 30); fire("pointerup", y + 300);
  }, { x: at.x + at.width / 2, y: at.y + 12 });
}
async function closes(page: Page, way: "×" | "drag" | "outside" | "Escape") {
  await page.waitForTimeout(350);
  const at = (await sheet(page).boundingBox())!;
  if (way === "×") await sheet(page).getByTestId("settings-close").click();
  else if (way === "Escape") await page.keyboard.press("Escape");
  else if (way === "drag") await dragDown(page);
  else if (at.x < 1) await page.touchscreen.tap(at.width / 2, Math.max(3, at.y / 2)); else await page.mouse.click(Math.max(4, at.x / 2), 300);
  const end = Date.now() + 1_500;
  while (await sheet(page).count() && Date.now() < end) await page.waitForTimeout(40);
  return await sheet(page).count() === 0;
}
/** The agent hands the person a page of Settings, as it did on December 28. */
async function handed(f: Fixture, teller: Teller, id?: number) {
  return (await ask(f, teller, "为什么每次都要我批准", [[call("ox_settings_open", { purpose: "打开权限设置", section: "permissions" })], ["我把“权限”页递给你了。"]], id)).id;
}

test("FH-01 Settings opened from the chat closes with ×, by dragging it down, by a tap outside and with Esc, in a page the app put in from its copy", async () => {
  await withModel(async (f, teller) => {
    const id = await handed(f, teller);
    for (const [width, options] of sizes) {
      const page = await fromCopy(f, width, options, `#/c/${id}`), chip = page.getByTestId("chat-open-settings");
      const went: Record<string, boolean> = {};
      for (const way of width < 600 ? ["×", "drag", "outside"] as const : ["×", "outside", "Escape"] as const) {
        await chip.click(); await sheet(page).waitFor();
        await sheet(page).getByTestId("permission-page").waitFor();
        went[way] = await closes(page, way);
        if (!went[way]) { await page.evaluate(chat => history.replaceState(null, "", `#/c/${chat}`), id); await page.reload(); await chip.waitFor(); }
        else expect(await page.evaluate(() => location.hash)).toBe(`#/c/${id}`);
      }
      expect<object>({ width, ...went }).toEqual(width < 600 ? { width, "×": true, drag: true, outside: true } : { width, "×": true, outside: true, Escape: true });
      // The chat is there again, not a second time.
      await page.getByTestId("composer-input").fill("还在"); await chip.waitFor();
      expect(await page.getByTestId("composer-input").inputValue()).toBe("还在");
      await page.context().close();
    }
  });
}, 120_000);

test("FH-03 in such a page, leaving Settings for a chat and closing a Space work too", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "一条旧对话", [["好的。"]]);
    await f.json(`/api/conversations/${id}`, "PATCH", { archived: true });
    expect((await f.api("/api/files/content?path=artifacts%2Fweekend.html", "PUT", "<h1>周末</h1>")).status).toBe(201);
    const { space } = await f.json<{ space: { id: string } }>("/api/spaces", "POST", { name: "周末", entryPath: "artifacts/weekend.html" }, { "idempotency-key": crypto.randomUUID() });
    const page = await fromCopy(f, 390, phone, "#/main");
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await sheet(page).waitFor();
    const old = page.getByTestId(`archived-open-${id}`);
    if (!await old.count()) await sheet(page).getByTestId("muse-data-archived").click();
    await old.click();
    await page.waitForFunction(chat => location.hash === `#/c/${chat}`, id, { timeout: 3_000 });
    await sheet(page).waitFor({ state: "detached" });
    // Not only in the end, after waiting for a step back that never comes.
    expect(await stepped(page)).toBe(0);
    await page.evaluate(() => { location.hash = "#/library/spaces"; });
    await page.getByTestId("library-item-list").or(page.locator(".library-item-list")).first().waitFor();
    await page.evaluate(id => { location.hash = `#/spaces/${id}`; }, space.id);
    // Without the app shell a Space has its own ×; the shell hides it.
    await page.getByTestId("space-close").dispatchEvent("click");
    await page.waitForFunction(() => location.hash === "#/library/spaces", null, { timeout: 3_000 });
    expect(await stepped(page)).toBe(0);
  });
}, 90_000);

test("FH-04 elsewhere closing is one step back, as before; and if going back ever does nothing, the sheet closes all the same", async () => {
  await withModel(async (f, teller) => {
    const id = await handed(f, teller), page = await f.open(f.phone, 390, { ...phone, hash: "#/feed" });
    page.setDefaultTimeout(8_000);
    await page.evaluate(chat => { location.hash = `#/c/${chat}`; }, id);
    const chip = page.getByTestId("chat-open-settings"), length = () => page.evaluate(() => history.length);
    await chip.waitFor();
    const before = await length();
    for (const _ of [1, 2]) { await chip.click(); await sheet(page).waitFor(); expect(await closes(page, "×")).toBe(true); }
    expect(await length()).toBe(before + 1);
    await page.goBack();
    expect(await page.evaluate(() => location.hash)).toBe("#/feed");
    await page.evaluate(chat => { location.hash = `#/c/${chat}`; }, id);
    await chip.click(); await sheet(page).waitFor();
    await page.evaluate(() => { History.prototype.back = () => {}; });
    expect(await closes(page, "×")).toBe(true);
    expect(await page.evaluate(() => location.hash)).toBe(`#/c/${id}`);
  });
}, 90_000);

test("FH-19 an iPhone gives no page a tap beside its clock: the app says that there was one, and the sheet that is open on top takes it as a tap outside", async () => {
  // iOS lets only a scroll view hear of it, so the app has one behind the page. Both sides use this name.
  const app = await Bun.file(join(import.meta.dir, "../../../../../apps/native/Shared/WorkspaceWebView.swift")).text();
  expect(app).toMatch(/scrollViewShouldScrollToTop[^}]*new Event\('openox-clock'\)/);
  await withModel(async (f, teller) => {
    const id = await handed(f, teller), page = await opened(f, id, 390, phone, undefined, "我把“权限”页递给你了。"), clock = () => page.evaluate(() => { window.dispatchEvent(new Event("openox-clock")); });
    // With nothing open it touches nothing, whatever is behind the clock at that moment.
    await page.evaluate(() => { Reflect.set(window, "__taps", 0); for (const type of ["pointerdown", "click"]) document.addEventListener(type, () => Reflect.set(window, "__taps", Reflect.get(window, "__taps") + 1), true); });
    await clock();
    expect(await page.evaluate(() => [Reflect.get(window, "__taps"), location.hash])).toEqual([0, `#/c/${id}`]);
    await page.getByTestId("chat-open-settings").click();
    await sheet(page).getByTestId("permission-page").waitFor(); await page.waitForTimeout(350);
    // A question over the sheet goes first and is not answered by it; the sheet stays until the next tap.
    await sheet(page).getByTestId("settings-back").click();
    await sheet(page).getByTestId("muse-settings-logout").click();
    const question = page.getByTestId("dialog"); await question.waitFor();
    await clock(); await question.waitFor({ state: "detached" });
    expect(await sheet(page).count()).toBe(1);
    await clock(); await sheet(page).waitFor({ state: "detached" });
    expect(await page.evaluate(() => location.hash)).toBe(`#/c/${id}`);
    await page.getByTestId("composer-input").fill("还在");
  });
}, 60_000);

test("FH-05 when the connection goes and when it comes back, no message moves: at the end of a chat, while reading further up, on a phone and on the Mac", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const [width, options] of sizes) for (const up of [false, true]) {
      const page = await opened(f, id, width, options);
      if (up) await readUp(page);
      const calm = await places(page);
      await lose(page); await lost(page); await page.waitForTimeout(600);
      expect({ width, up, ...await places(page) }).toEqual({ width, up, ...calm });
      if (!up) await shot(page, `lost-${width}`);
      await find(page);
      await page.waitForFunction(() => !document.querySelector('[data-testid="connection-pill"]'), null, { timeout: 25_000 });
      await page.waitForTimeout(400);
      expect({ width, up, ...await places(page) }).toEqual({ width, up, ...calm });
      await page.context().close();
    }
  });
}, 240_000);

test("FH-06 messages can be seen behind the header, between the menu, the avatar and the edge of the screen; only the status bar is kept clear", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const [width, options] of [[390, phone], [390, { ...phone, dark: true }], [1280, desk]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options);
      const at = await page.evaluate(() => { const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect(); const menu = box(".app-menu-button"), name = box(".app-name-pill"), bubble = [...document.querySelectorAll("[data-testid=agent-message]")].at(-1)!.getBoundingClientRect();
        return { left: Math.max(menu.right, bubble.left) + 6, right: name.left - 6, bottom: name.bottom }; });
      const clip = { x: Math.round(at.left), y: 22, width: Math.max(20, Math.round(Math.min(at.right, at.left + 90) - at.left)), height: Math.round(at.bottom - 26) };
      expect({ width, dark: options.dark === true, seen: await covered(page, clip) > 0.9 }).toEqual({ width, dark: options.dark === true, seen: true });
      await shot(page, `header-${width}-${options.dark ? "dark" : "light"}`);
      // With a status bar, as on an iPhone, the clock stands on the plain page.
      await page.addStyleTag({ content: ":root { --safe-top: 59px !important; }" });
      await page.waitForTimeout(300);
      expect(await covered(page, { ...clip, y: 0, height: 30 })).toBeLessThan(0.02);
      expect(await covered(page, { ...clip, y: 74, height: 50 })).toBeGreaterThan(0.9);
      if (!options.dark) await shot(page, `header-${width}-status-bar`);
      await page.context().close();
    }
  });
}, 120_000);

test("FH-07 the strips for the browser and for commands stand over the messages: nothing moves when they come or go, and the beginning of a chat can be scrolled clear of them", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const [width, options] of sizes) for (const where of ["end", "middle"] as const) {
      let there = false;
      const page = await opened(f, id, width, options, async page => {
        await page.route(url => url.pathname === "/api/pages", route => route.fulfill({ json: { pages: there ? [{ id: "live", owner: `browser:${id}`, label: "Browser", conversationId: id, url: "https://example.test/", title: "Example" }] : [] } }));
        await page.route(url => url.pathname === `/api/conversations/${id}`, async route => { const response = await route.fetch(), shown = await response.json(); await route.fulfill({ response, json: { ...shown, busy: there || shown.busy } }); });
      });
      if (where === "middle") await readUp(page);
      const strip = page.getByTestId("browser-panel"), calm = await places(page), change = async (to: boolean) => { there = to; await f.json(`/api/conversations/${id}`, "PATCH", { title: to ? "忙" : "闲" }); await strip.waitFor({ state: to ? "visible" : "hidden" }); await page.waitForTimeout(500); };
      await change(true);
      const during = await places(page);
      // While it works, the agent's three dots stand under the last message.
      expect({ width, where, list: during.list, reading: during.reading, box: during.box }).toEqual({ width, where, list: calm.list, reading: where === "end" ? during.reading : calm.reading, box: calm.box });
      if (where === "end") expect(calm.newest - during.newest).toBeLessThan(80);
      await shot(page, `strip-${width}-${where}`);
      if (where === "middle") {
        await page.evaluate(() => { document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop = 0; });
        await page.waitForTimeout(300);
        const [first, under] = await page.evaluate(() => [document.querySelector("[data-testid=user-message]")!.getBoundingClientRect().top, document.querySelector('[data-testid="browser-panel"]')!.getBoundingClientRect().bottom]);
        expect(first!).toBeGreaterThanOrEqual(under!);
      } else { await change(false); expect(await places(page)).toEqual(calm); }
      await page.context().close();
    }
  });
}, 240_000);

test("FH-08 the label under the avatar says it, and only it: the cause, a way to the details, and that the connection is back", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    const causes = { tailnet: "这台 iPhone 上的 Tailscale 没有开启", timeout: "连不上你的 Mac", refused: "你的 Mac 上的 OpenOx 没有在运行" } as const;
    for (const cause of ["tailnet", "timeout", "refused"] as const) {
      let down = false;
      const page = await opened(f, id, 390, phone, async page => {
        await page.addInitScript(kind => { Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, probe: async () => ({ kind }) }); }, cause);
        await page.route(url => url.pathname.startsWith("/api/"), route => down ? route.abort() : route.fallback());
      });
      // The phone has its network back, and the computer still doesn't answer.
      await lose(page); await lost(page); down = true; await find(page);
      await page.waitForFunction(text => document.querySelector<HTMLElement>('[data-testid="connection-pill"]')?.innerText.trim() === text, causes[cause], { timeout: 25_000 });
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => { const pill = document.querySelector<HTMLElement>('[data-testid="connection-pill"]')!; return { text: pill.innerText.trim(), inside: !!pill.closest(".app-name-pill"), below: pill.getBoundingClientRect().top >= document.querySelector(".agent-presence-name")!.getBoundingClientRect().bottom - 1,
        others: document.querySelectorAll(".connection-pill").length, status: document.querySelector<HTMLElement>("[data-testid=agent-presence-status]")!.hidden }; })).toEqual({ text: causes[cause], inside: true, below: true, others: 1, status: true });
      const at = (await label(page).boundingBox())!, name = (await page.locator(".app-name-pill").boundingBox())!;
      expect(at.x + at.width).toBeLessThanOrEqual(name.x + name.width + 1);
      expect(name.width).toBeLessThanOrEqual(390 - 2 * 66);
      await shot(page, `label-${cause}`);
      // The side menu moves the page aside, and the label with it.
      const beside = () => page.evaluate(() => { const [pill, name] = ['[data-testid="connection-pill"]', ".app-name-pill"].map(selector => document.querySelector(selector)!.getBoundingClientRect()); return Math.round(pill!.left - name!.left); });
      const calm = await beside();
      await page.getByTestId("app-menu-button").tap(); await page.waitForTimeout(600);
      expect(await beside()).toBe(calm);
      await page.mouse.click(380, 500); await page.waitForTimeout(600);
      await label(page).tap();
      await page.getByTestId("connection-card").waitFor();
      expect(await page.evaluate(() => location.hash)).toBe("#/computer");
      await page.goBack();
      down = false;
      await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.textContent === "已连接", null, { timeout: 25_000 });
      expect(await label(page).evaluate(node => !!node.closest(".app-name-pill"))).toBe(true);
      await label(page).waitFor({ state: "detached" });
      await page.context().close();
    }
  });
}, 240_000);

test("FH-09 on the Mac's other pages the label stands under the avatar in the side rail; no page moves for it, on the Mac or on a phone", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const [width, options] of sizes) for (const hash of ["#/feed", "#/goals", "#/computer", "#/todos", "#/library/spaces"]) {
      const page = await opened(f, id, width, options);
      await page.evaluate(value => { location.hash = value; }, hash);
      const title = page.locator(".main h1, .muse-workbench h1, .library-phone-title").filter({ visible: true }).first();
      await title.waitFor(); await page.waitForTimeout(700);
      const calm = await title.boundingBox();
      await lose(page); await lost(page); await page.waitForTimeout(500);
      expect({ width, hash, title: await title.boundingBox() }).toEqual({ width, hash, title: calm });
      const at = (await label(page).boundingBox())!;
      if (width === 1280) {
        const avatar = await page.evaluate(() => { const box = [...document.querySelectorAll<HTMLElement>("[data-muse-avatar]")].map(node => node.getBoundingClientRect()).find(box => box.width > 0 && box.left < 78)!; return { left: box.left, bottom: box.bottom, right: box.right }; });
        expect({ hash, right: at.x + at.width <= 78, under: at.y >= avatar.bottom - 1 && at.y - avatar.bottom < 24, text: (await label(page).innerText()).trim(), full: await label(page).getAttribute("aria-label") }).toEqual({ hash, right: true, under: true, text: "离线", full: "你已离线" });
        // The agent's panel opens beside the chat and has its name: the label stands under that, and with the panel closed under the name in the chat's header.
        const inside = () => label(page).evaluate(node => node.closest(".muse-agent-hero") ? "panel" : node.closest(".desktop-rail") ? "rail" : node.closest(".app-name-pill") ? "header" : "nowhere"), shows = [await inside()];
        await page.evaluate(() => { [...document.querySelectorAll<HTMLElement>("[data-muse-avatar]")].find(node => { const box = node.getBoundingClientRect(); return box.width > 0 && box.left < 78; })!.closest("button")!.click(); });
        await page.getByTestId("muse-agent-close").waitFor(); await page.waitForTimeout(300); shows.push(await inside());
        await page.getByTestId("muse-agent-close").click(); await page.getByTestId("muse-agent-close").waitFor({ state: "detached" }); await page.waitForTimeout(300); shows.push(await inside());
        // In the chat the panel is opened and closed without another page being drawn.
        await page.locator(".app-avatar").click(); await page.getByTestId("muse-agent-close").waitFor(); await page.waitForTimeout(300); shows.push(await inside());
        await page.getByTestId("muse-agent-close").click(); await page.getByTestId("muse-agent-close").waitFor({ state: "detached" }); await page.waitForTimeout(300); shows.push(await inside());
        expect({ hash, shows, visible: await label(page).isVisible() }).toEqual({ hash, shows: ["rail", "panel", "header", "panel", "header"], visible: true });
      } else expect(await label(page).evaluate(node => !!node.closest(".app-name-pill"))).toBe(true);
      if (hash === "#/feed") await shot(page, `label-feed-${width}`);
      await page.context().close();
    }
  });
}, 300_000);

test("FH-11 there is no bar above the message box: it says itself that a message will be sent later, a waiting message says so too, and what else the bars told stands in the details", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller), { todo } = await f.json<{ todo: { id: string } }>("/api/todos", "POST", { title: "浇花" }, { "idempotency-key": crypto.randomUUID() });
    const page = await opened(f, id, 390, phone, async page => void await page.addInitScript(() => {
      const state = { on: true, offered: true, model: true, waiting: false, active: false, chat: 7, computer: "Ann's Mac" };
      Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, probe: async () => ({ kind: "refused" }), away: { report: async () => state, set: async () => state, wait: async () => state, resume: async () => state, open: async () => { Reflect.set(window, "__opened", true); return state; }, dismissOffer: async () => state, chooseModel: async () => state, back: async () => state, chat: async () => ({ ok: true }) } });
    }));
    await page.evaluate(() => { location.hash = "#/todos"; }); await page.getByTestId(`todo-toggle-${todo.id}`).waitFor(); await page.waitForTimeout(1_500);
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, id);
    const box = page.getByTestId("composer-input"), hint = () => box.getAttribute("placeholder");
    await box.waitFor(); const usual = await hint();
    await lose(page); await lost(page);
    expect(await page.locator(".away-banner").count()).toBe(0);
    expect([usual, await hint()]).toEqual(["给 OpenOx 发消息", "先写下来，连上后自动发出"]);
    // All of it can be read in the box.
    expect(await box.evaluate(node => { const field = node as HTMLTextAreaElement, style = getComputedStyle(field), pen = document.createElement("canvas").getContext("2d")!; pen.font = style.font; return pen.measureText(field.placeholder).width <= field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); })).toBe(true);
    await box.fill("明天见"); await page.getByTestId("send").tap();
    await page.getByTestId("queued-message").or(page.locator(".turn.user").filter({ hasText: "明天见" })).first().waitFor();
    expect(await page.locator(".chat-stage").innerText()).toMatch(/等待发送|等待/);
    // A change that waits has no line under the label, which is one line: it is counted in the details.
    await page.evaluate(() => { location.hash = "#/todos"; });
    await page.getByTestId(`todo-toggle-${todo.id}`).tap(); await page.waitForTimeout(500);
    await label(page).tap();
    const card = page.getByTestId("connection-card");
    await card.waitFor();
    expect((await card.getByTestId("connection-edits").innerText()).trim()).toBe("1 项更改等待同步到你的 Mac");
  
    await card.getByTestId("device-separate-chat").tap();
    expect(await page.evaluate(() => Reflect.get(window, "__opened"))).toBe(true);
    await shot(page, "details-390");
  });
}, 90_000);

/** The chat works, as the page is told, so that its Stop button is there. */
const seemsBusy = (page: Page, id: number) => page.route(url => url.pathname === `/api/conversations/${id}`, async route => { const response = await route.fetch(), shown = await response.json(); await route.fulfill({ response, json: { ...shown, busy: true } }); });
test("FH-12 when something the person did fails, a note under the avatar says so and leaves by itself, but not while it is being read; nothing of it is at the bottom, where short confirmations stay", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    await Promise.all(sizes.map(async ([width, options]) => {
      const page = await opened(f, id, width, options, async page => {
        await seemsBusy(page, id);
        await page.route(url => url.pathname === `/api/conversations/${id}/stop`, route => route.fulfill({ status: 400, json: { error: "It had already finished." } }));
      });
      const note = page.getByTestId("toast-error"), stop = page.getByTestId("send"), place = () => note.evaluate(node => { const at = node.getBoundingClientRect(); return { below: at.top >= document.querySelector(".app-name-pill")!.getBoundingClientRect().bottom, upper: at.bottom < innerHeight / 2, inside: at.left >= 0 && at.right <= innerWidth, under: Math.abs(at.left + at.right - (name => name.left + name.right)(document.querySelector(".app-name-pill")!.getBoundingClientRect())) < 4 }; });
      await stop.click(); await note.waitFor();
      expect({ width, ...await place(), said: (await note.innerText()).includes("操作没有完成") }).toEqual({ width, below: true, upper: true, inside: true, under: true, said: true });
      await page.waitForTimeout(300); await shot(page, `failed-${width}`);
      const from = Date.now();
      await note.waitFor({ state: "detached", timeout: 12_000 });
      expect(Date.now() - from).toBeGreaterThan(6_000);
      // Being read, it stays. After that it leaves, or at once with ×.
      await stop.click(); await note.waitFor();
      if (width === 1280) await note.hover(); else await note.evaluate(node => (node.querySelector("details summary") as HTMLElement | null ?? node.querySelector<HTMLElement>("button"))!.focus());
      await page.waitForTimeout(9_500);
      expect(await note.count()).toBe(1);
      await note.getByTestId("toast-dismiss").click(); await note.waitFor({ state: "detached", timeout: 1_500 });
      // A confirmation is still down where it was.
      await page.getByTestId("agent-message").last().hover(); await page.evaluate(() => { const own = document.createElement("button"); own.id = "x"; document.body.append(own); own.remove(); });
      expect(await page.locator("body > .toasts .toast.error").count()).toBe(0);
      await page.context().close();
    }));
  });
}, 120_000);

test("FH-13 a failure that is the connection's has no note at all: a lost network, and the answer of a proxy that finds no Host behind it", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const how of ["network", "proxy"] as const) {
      let down = false;
      const page = await opened(f, id, 390, phone, async page => {
        await seemsBusy(page, id);
        await page.addInitScript(() => { Reflect.set(window, "openoxNative", { platform: "ios", showHosts() {}, probe: async () => ({ kind: "refused" }) }); });
        await page.route(url => url.pathname.startsWith("/api/"), route => !down ? route.fallback() : how === "network" ? route.abort() : route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad Gateway</h1>" }));
      });
      await page.evaluate(() => { const seen: string[] = []; Reflect.set(window, "__notes", seen); new MutationObserver(() => { for (const node of document.querySelectorAll<HTMLElement>(".toast")) seen.push(node.innerText); }).observe(document.body, { subtree: true, childList: true }); });
      down = true;
      await page.getByTestId("send").tap();
      await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-tone") === "away", null, { timeout: 25_000 });
      await page.waitForTimeout(800);
      expect({ how, notes: await page.evaluate(() => Reflect.get(window, "__notes")), label: (await label(page).innerText()).trim() }).toEqual({ how, notes: [], label: "你的 Mac 上的 OpenOx 没有在运行" });
      await page.context().close();
    }
  });
}, 120_000);

test("FH-14 whoever taps what needs the computer while it is away sees the label answer, and hears why; there is no note", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller);
    for (const reducedMotion of [false, true]) {
      const page = await opened(f, id, 390, phone, page => page.emulateMedia({ reducedMotion: reducedMotion ? "reduce" : "no-preference" }));
      await lose(page); await lost(page); await page.waitForTimeout(700);
      const still = await label(page).evaluate(node => getComputedStyle(node.closest(".app-name-pill") ?? node).animationName);
      // The microphone needs the computer here, as it does wherever this device can't recognize speech by itself.
      await page.getByTestId("dictate").dispatchEvent("click");
      const answers = await label(page).evaluate(node => ({ moves: getComputedStyle(node.closest(".app-name-pill") ?? node).animationName, told: node.closest(".app-name-pill")?.hasAttribute("data-asked") === true, heard: document.querySelector('[data-testid="connection-heard"]')?.textContent ?? "" }));
      expect({ reducedMotion, still, notes: await page.locator(".toast").count(), ...answers }).toEqual({ reducedMotion, still: "none", notes: 0, moves: reducedMotion ? "none" : "label-asked", told: true, heard: "现在做不了：连不上你的 Mac。" });
      await page.waitForTimeout(1_600);
      expect(await label(page).evaluate(node => node.closest(".app-name-pill")?.hasAttribute("data-asked"))).toBe(false);
      await page.context().close();
    }
  });
}, 120_000);

test("FH-16 without the gate the pill, its room and the bar above the message box are as they were", async () => {
  await withModel(async (f, teller) => {
    const id = await longChat(f, teller), page = await opened(f, id, 390, phone);
    await lose(page); await lost(page); await page.waitForTimeout(500);
    expect(await page.evaluate(() => ({ own: document.querySelector('[data-testid="connection-pill"]')!.parentElement === document.body, bar: document.querySelectorAll('[data-testid="device-wait-banner"]').length, room: document.documentElement.getAttribute("data-conn-pill") }))).toEqual({ own: true, bar: 1, room: "1" });
  }, { OPENOX_SAFE_SPACE: "0" });
}, 60_000);

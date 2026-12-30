import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { answered } from "./fixtures/answered";

// Decision 0060 (CR-01/02): the Host names its web build in the page and on every API answer, and an open page reloads into a newer one at a safe moment.
const keys = ["OPENOX_CLIENT_REFRESH", "OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_LOCAL_HOST_ENTRY"] as const;
// With `computer`, the Computer page shows a locked Mac's unlock panel (decision 0059).
const computerKeys = ["OPENOX_REMOTE_CONTROL", "OPENOX_COMPUTER_PAGE", "OPENOX_COMPUTER_USE", "OPENOX_MAC_UNLOCK"] as const;
const saved = [...keys, ...computerKeys].map(key => [key, process.env[key]] as const);
afterAll(() => saved.forEach(([key, value]) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; }));

type Fixture = { origin: string; cookie: string; api(path: string, method?: string, body?: unknown): Promise<Response>; phone(): Promise<string> };
async function fixture(refresh: boolean, work: (fixture: Fixture) => Promise<void>, computer = false) {
  for (const key of keys) process.env[key] = "1";
  if (!refresh) delete process.env.OPENOX_CLIENT_REFRESH;
  for (const key of computerKeys) if (computer) process.env[key] = "1"; else delete process.env[key];
  const data = await mkdtemp(join(tmpdir(), "ox-client-refresh-"));
  // A model provider, so chats can be started (no turn is ever sent).
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ data: [{ id: "fixture" }] }) });
  const host = await Host.open({ data, hostID: "Refresh fixture", version: "fixture", quiet: true });
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  host.localWorkspaceOrigin = origin;
  let bridge: WebSocket | undefined;
  try {
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const post = (path: string, body: unknown) => fetch(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const entry = await post("/api/local-workspace", { grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" });
    // A paired phone, which sees the Mac's screen (the Mac's own browser sees a local preview).
    const phone = async () => {
      const { code } = await (await api("/api/devices/pairing", "POST")).json() as { code: string };
      return (await post("/api/pair", { code, name: "QA phone" })).headers.get("set-cookie")!.split(";")[0]!;
    };
    if (computer) {
      // A locked Mac on the Mac app's bridge.
      await host.updateSettings({ remoteControl: true });
      const { secret } = JSON.parse(await readFile(join(data, "computer-bridge.json"), "utf8")) as { secret: string };
      const link = bridge = new WebSocket(`ws://127.0.0.1:${server.port}/api/computer/bridge`, { headers: { authorization: `Bearer ${secret}` } } as unknown as string[]);
      await new Promise<void>((resolve, reject) => { link.addEventListener("open", () => resolve()); link.addEventListener("error", () => reject(new Error("bridge refused"))); });
      link.send(JSON.stringify({ type: "hello", version: 1, display: { width: 1280, height: 800 }, screen: true, accessibility: true, locked: true,
        displays: [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true }] }));
    }
    await work({ origin, cookie: entry.headers.get("set-cookie")!.split(";")[0]!, api, phone });
  } finally {
    bridge?.close();
    server.stop(true);
    model.stop(true);
    await host.close();
    await rm(data, { recursive: true, force: true });
  }
}

type Browser = Awaited<ReturnType<typeof import("../../../../../apps/linux/node_modules/playwright-core").chromium.launch>>;
const launch = async () => {
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  return answered(chromium).launch({ headless: true });
};

/** A phone-sized page past onboarding; `native` adds the iPhone app's bridge (build 9) with a picker and uploads the test answers itself. */
async function openPage(browser: Browser, origin: string, cookie: string, hash: string, native = false) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", hasTouch: true, isMobile: true });
  if (native) await context.addInitScript(() => {
    type Picked = { id: string; name: string; size: number; type: string };
    const hold = window as unknown as { __pick?: (files: Picked[]) => void; __finish?: () => void };
    Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", showHosts() {}, fullControl() {}, haptic() {}, edgeToEdge() {},
      // The system's picker stays open until the test picks.
      pick: () => new Promise<Picked[]>(resolve => { hold.__pick = resolve; }),
      // The upload runs until the test lets it finish.
      async upload(id: string, path: string, headers: Record<string, string>) {
        dispatchEvent(new CustomEvent("openox-native-upload", { detail: { id, sent: 40, total: 100 } }));
        await new Promise<void>(resolve => { hold.__finish = resolve; });
        const response = await fetch(path, { method: "POST", headers, body: "notes" });
        dispatchEvent(new CustomEvent("openox-native-upload", { detail: { id, sent: 100, total: 100 } }));
        return { status: response.status, body: await response.text() };
      },
      discard: () => Promise.resolve(true) }), writable: false, configurable: false });
  });
  const [name, ...value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
  const page = await context.newPage();
  await page.goto(`${origin}/${hash}`); await page.reload();
  const start = page.getByTestId("onboarding-start");
  if (await start.waitFor({ timeout: 3_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
  if (await page.evaluate(() => location.hash) !== hash) { await page.goto(`${origin}/${hash}`); await page.reload(); }
  if (hash.startsWith("#/c/") || hash === "#/main") await page.getByTestId("composer-input").waitFor();
  return { context, page };
}

/** From now on the Host's answers name build `newer()`: it was updated while the page was open. (Not the event stream, which never ends.) */
const nameNewer = (page: Awaited<ReturnType<typeof openPage>>["page"], newer: () => string) =>
  page.route(url => url.pathname.startsWith("/api/") && url.pathname !== "/api/events", async route => {
    try {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "x-openox-web": newer() } });
    } catch {}
  });

const named = (html: string) => /<meta name="openox-web" content="([0-9a-f]{16})">/.exec(html)?.[1];

test("Client refresh CR-01 without the gate the page and API answers name no build; with it both name the same one", async () => {
  await fixture(false, async ({ origin }) => {
    expect(named(await (await fetch(`${origin}/`)).text())).toBeUndefined();
    expect((await fetch(`${origin}/api/health`)).headers.get("x-openox-web")).toBeNull();
  });
  await fixture(true, async ({ origin }) => {
    const build = named(await (await fetch(`${origin}/`)).text());
    expect(build).toMatch(/^[0-9a-f]{16}$/);
    expect(named(await (await fetch(`${origin}/index.html`)).text())).toBe(build);
    expect((await fetch(`${origin}/api/health`)).headers.get("x-openox-web")).toBe(build!);
  });
}, 60_000);

test("Client refresh CR-02 a page told of a newer build reloads at once when nothing is in progress, to the same place and only once; with a draft it waits until the draft is gone", async () => {
  const browser = await launch();
  try {
    await fixture(true, async ({ origin, cookie }) => {
      const { context, page } = await openPage(browser, origin, cookie, "#/main");
      const box = page.getByTestId("composer-input");
      let loads = 0;
      page.on("load", () => { loads++; });
      // From now on the Host names another build: it was updated while the page was open.
      let newer = "1111222233334444";
      await nameNewer(page, () => newer);
      const marked = () => page.evaluate(() => (window as unknown as { marked?: boolean }).marked === true);
      const mark = () => page.evaluate(() => { (window as unknown as { marked?: boolean }).marked = true; });
      const visible = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      // A draft in the message box: nothing reloads, even as answers name the newer build.
      await box.fill("A draft I haven't sent");
      await mark();
      await visible();
      await page.waitForTimeout(1_500);
      expect([await marked(), loads]).toEqual([true, 0]);
      // The draft goes: the next look reloads the page, to the same place.
      await box.fill("");
      const route = await page.evaluate(() => location.hash);
      await visible();
      await page.waitForEvent("load", { timeout: 10_000 });
      await box.waitFor();
      expect(await marked()).toBe(false);
      expect(await page.evaluate(() => location.hash)).toBe(route);
      // The same newer build again: no second reload (no loop, even if the page still doesn't match).
      await mark();
      await visible();
      await page.waitForTimeout(1_500);
      expect([await marked(), loads]).toEqual([true, 1]);
      // Another update: reloads again.
      newer = "5555666677778888";
      await visible();
      await page.waitForEvent("load", { timeout: 10_000 });
      expect(loads).toBe(2);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    });
  } finally { await browser.close(); }
}, 120_000);

test("Client refresh CR-04 nothing in progress is lost: an open temporary chat, a file being picked in the iPhone app or uploading, and an unsent attachment hold the reload until they're done", async () => {
  const browser = await launch();
  try {
    await fixture(true, async ({ origin, cookie, api }) => {
      const temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
      const { context, page } = await openPage(browser, origin, cookie, `#/c/${temporary}`, true);
      let loads = 0;
      page.on("load", () => { loads++; });
      let newer = "aaaa000000000001";
      await nameNewer(page, () => newer);
      const nudge = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      const look = async () => { await nudge(); await page.waitForTimeout(1_500); };
      const reloaded = () => page.waitForEvent("load", { timeout: 10_000 });

      // An open temporary chat: leaving the page ends it, so a reload would delete it.
      await look();
      expect([loads, (await api(`/api/conversations/${temporary}`)).status]).toEqual([0, 200]);
      // Going elsewhere ends it, as before, even with words left in it; then the page reloads where the person went (the leftover draft can't hold it).
      await page.getByTestId("composer-input").fill("words left in the temporary chat");
      await page.evaluate(() => { location.hash = "#/main"; });
      await page.waitForFunction(() => document.querySelector('[data-testid="composer-input"]') && !document.querySelector(".empty-state.temporary"));
      let load = reloaded();
      await nudge();
      await load;
      expect(await page.evaluate(() => location.hash)).toBe("#/main");

      // The iPhone app's picker is open, and the "+" sheet has already closed, when the Host is updated again.
      await page.getByTestId("composer-input").waitFor();
      await page.getByTestId("attach").tap();
      await page.getByTestId("plus-sheet").waitFor();
      await page.getByTestId("plus-files").tap();
      await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
      newer = "aaaa000000000002";
      await look();
      expect(loads).toBe(1);
      // The picked file is uploading.
      await page.evaluate(() => (window as unknown as { __pick(files: unknown[]): void }).__pick([{ id: "f1", name: "Notes.txt", size: 5, type: "text/plain" }]));
      await page.getByTestId("upload-chip").waitFor();
      await look();
      expect(loads).toBe(1);
      // Attached and not sent: still held (as before). Removed: the page reloads.
      await page.evaluate(() => (window as unknown as { __finish(): void }).__finish());
      await page.getByTestId("attachment-chip").waitFor();
      await look();
      expect(loads).toBe(1);
      await page.getByTestId("remove-attachment").tap();
      load = reloaded();
      await nudge();
      await load;
      expect(loads).toBe(2);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    });
  } finally { await browser.close(); }
}, 120_000);

test("Client refresh CR-05 a password typed on the Computer page's lock panel holds the reload; once the field is empty again, the page reloads", async () => {
  const browser = await launch();
  try {
    await fixture(true, async ({ origin, phone }) => {
      const { context, page } = await openPage(browser, origin, await phone(), "#/computer");
      const field = page.getByTestId("desktop-lock-password");
      await field.waitFor({ timeout: 15_000 });
      let loads = 0;
      page.on("load", () => { loads++; });
      await nameNewer(page, () => "bbbb000000000001");
      await field.fill("half a passw");
      await field.blur();
      // The page learns of the update from its own calls: another device pairs, and the Computer page refreshes its devices card.
      const noticed = page.evaluate(() => new Promise<void>(resolve => document.addEventListener("openox-update", () => resolve(), { once: true })));
      await phone();
      await noticed;
      await page.waitForTimeout(1_500);
      expect(loads).toBe(0);
      expect(await field.inputValue()).toBe("half a passw");
      // Cleared: the next try reloads the page.
      await field.fill("");
      await field.blur();
      const load = page.waitForEvent("load", { timeout: 10_000 });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await load;
      expect(loads).toBe(1);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }, true);
  } finally { await browser.close(); }
}, 120_000);

test("Client refresh CR-06 another chat's unsent draft and file don't hold the reload, and are still there after it; a message that may already be sent isn't brought back", async () => {
  const browser = await launch();
  try {
    await fixture(true, async ({ origin, cookie, api }) => {
      const [first, second, third] = await Promise.all([0, 1, 2].map(async () => ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id));
      const { context, page } = await openPage(browser, origin, cookie, `#/c/${third}`);
      const box = page.getByTestId("composer-input");
      // A send whose result is unknown (the Host answered 503): the text comes back to the box, and the app warns before sending it again.
      const sends = `${origin}/api/conversations/${third}/messages`;
      await page.route(sends, route => route.fulfill({ status: 503, json: { error: "The Host is restarting" } }));
      await box.fill("Maybe sent already");
      await page.getByTestId("send").tap();
      await page.waitForFunction(() => (document.querySelector('[data-testid="composer-input"]') as HTMLTextAreaElement | null)?.value === "Maybe sent already");
      await page.unroute(sends);
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, first);
      await page.waitForFunction(() => (document.querySelector('[data-testid="composer-input"]') as HTMLTextAreaElement | null)?.value === "");
      await box.fill("A draft I'll finish later");
      await page.getByTestId("attach-input").setInputFiles({ name: "Notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
      await page.getByTestId("attachment-chip").filter({ hasText: "Notes.txt" }).waitFor();
      // The person moves to another chat, leaving both unsent.
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, second);
      await page.waitForFunction(() => (document.querySelector('[data-testid="composer-input"]') as HTMLTextAreaElement | null)?.value === "");
      expect(await page.getByTestId("attachment-chip").count()).toBe(0);
      let loads = 0;
      page.on("load", () => { loads++; });
      await nameNewer(page, () => "cccc000000000001");
      const load = page.waitForEvent("load", { timeout: 10_000 });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await load;
      expect(await page.evaluate(() => location.hash)).toBe(`#/c/${second}`);
      // Back in the first chat after the reload: the draft and the file are there.
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, first);
      await page.waitForFunction(() => (document.querySelector('[data-testid="composer-input"]') as HTMLTextAreaElement | null)?.value === "A draft I'll finish later");
      await page.getByTestId("attachment-chip").filter({ hasText: "Notes.txt" }).waitFor();
      // The chat whose send may have gone through comes back empty, as after any reload, so it can't be sent twice.
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, third);
      await page.waitForFunction(id => location.hash === `#/c/${id}` && !!document.querySelector('[data-testid="composer-input"]'), third);
      await page.waitForTimeout(500);
      expect(await box.inputValue()).toBe("");
      expect(loads).toBe(1);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    });
  } finally { await browser.close(); }
}, 120_000);

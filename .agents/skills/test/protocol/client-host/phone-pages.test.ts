import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Host } from "../../../../../apps/linux/src/host";
import type { Browser, Page, Response as PageResponse } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0082 (WR-29, WR-31, WR-36 in the page): the web workspace as This iPhone shows it, in Chromium at a phone's size: the Host with the iPhone app's own
// gates (read from PhoneCore.swift), the app's bridge as a stand-in that records what the page asks of it, and a scripted model. The app's own scheme and
// WebKit are the Simulator journey's.
const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;
const coreSource = await readFile(join(ROOT, "apps/native/iOS/Phone/PhoneCore.swift"), "utf8"), gatesAt = coreSource.indexOf("static let gates = ");
const phoneGates = [...coreSource.slice(gatesAt, coreSource.indexOf("]", gatesAt)).matchAll(/"([A-Z_]+)"/g)].map(match => match[1]!);
type Calls = { connect: number; setUp: number; model: number; deleted: number; hosts: number };
type Phone = { host: Host; origin: string; browser: Browser; api(path: string, method?: string, body?: unknown): Promise<Response>;
  open(options?: { language?: "en" | "zh"; dark?: boolean; hash?: string; onboarded?: boolean }): Promise<Page> };

async function fixture(phone: boolean, work: (fixture: Phone) => Promise<void>) {
  const env: Record<string, string> = { ...Object.fromEntries(phoneGates.map(key => [key, "1"])), OPENOX_PHONE_HOST: phone ? "1" : "0", OPENOX_PAIR_PAGE: "0",
    OPENOX_VERTEX_ADC: "0", OPENOX_TAILSCALE_CLI: "", OPENOX_MEDIA_URL: "http://local-media.invalid" };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    throw new Error(`Unplanned test request: ${url.href}`);
  }, { preconnect: native.preconnect });
  const data = await mkdtemp(join(tmpdir(), "ox-phone-pages-"));
  const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
    choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { tools?: { function: { name: string } }[] };
    // Sourced work (OPENOX_EVIDENCE_ONLY): a capable model first says what kind of request it is.
    if (body.tools?.length === 1 && body.tools[0]!.function.name === "ox_evidence_route") return new Response(chunk({ role: "assistant", tool_calls: [{ index: 0,
      id: "route-1", type: "function", function: { name: "ox_evidence_route", arguments: JSON.stringify({ kind: "direct", language: "en" }) } }] }) + chunk({}, "tool_calls")
      + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    return new Response(chunk({ role: "assistant", content: "Done." }) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await engines.chromium.launch({ headless: true });
  let host: Host | undefined, server: { stop(force?: boolean): void; port?: number } | undefined;
  try {
    const { Host } = await import("../../../../../apps/linux/src/host");
    const { startServer } = await import("../../../../../apps/linux/src/server");
    host = await Host.open({ data, hostID: "this-iphone", version: "fixture", quiet: true });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const origin = `http://127.0.0.1:${server.port}`;
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture" })).status).toBe(200);
    // This iPhone's own device, as the core opens it (pairing and the local workspace entry need a computer).
    const session = await host.devices.openWorkspace(host.devices.createWorkspaceGrant().grant, undefined as never, "This iPhone");
    const cookie = `${host.browserCookieName}=${session.token}`;
    const open = async (options: { language?: "en" | "zh"; dark?: boolean; hash?: string; onboarded?: boolean } = {}) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light" });
      // The iPhone app's bridge on This iPhone: records each call.
      await context.addInitScript(() => {
        const calls = { connect: 0, setUp: 0, model: 0, deleted: 0, hosts: 0 };
        Object.defineProperty(window, "__native", { value: calls });
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", showHosts() { calls.hosts++; }, haptic() {}, edgeToEdge() {},
          connectComputer() { calls.connect++; }, setUpComputer() { calls.setUp++; }, chooseModel() { calls.model++; }, deleteEverything() { calls.deleted++; } }),
          writable: false, configurable: false });
      });
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      if (options.onboarded !== false) await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); }, latestRelease);
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(`${origin}/${options.hash ?? "#/main"}`);
      return page;
    };
    await work({ host, origin, browser, api, open });
  } finally {
    await browser.close();
    server?.stop(true);
    await host?.close();
    model.stop(true);
    globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
};
/** What the page asked of the Host that the phone refuses, and what the page threw. */
function watch(page: Page) {
  const refused: string[] = [], errors: string[] = [];
  page.on("response", (response: PageResponse) => {
    if (response.status() !== 409) return;
    void response.json().then(body => { if ((body as { code?: string }).code === "needs_computer") refused.push(new URL(response.url()).pathname); }, () => {});
  });
  page.on("pageerror", error => errors.push(error.message));
  return { refused, errors };
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __native: Calls }).__native);
const openSettings = async (page: Page) => {
  await page.getByTestId("app-menu-button").tap();
  await page.getByTestId("nav-settings").tap();
  await page.getByTestId("settings-tab-general").waitFor();
};

test("Phone pages WR-29 (decision 0082): on This iPhone no page asks for what needs a computer, and none offers it", async () => {
  await fixture(true, async ({ open }) => {
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh" });
      const seen = watch(page);
      await page.getByTestId("app-tabbar").waitFor();
      // The tab bar: no Computer; "+": no services; the sidebar: the line, no Connectors.
      expect(await page.getByTestId("app-tab-computer").count()).toBe(0);
      await page.getByTestId("attach").tap();
      await page.getByTestId("plus-model").waitFor();
      expect({ services: await page.getByTestId("plus-services").count(), photos: await page.getByTestId("plus-photos").count() }).toEqual({ services: 0, photos: 1 });
      await shot(page, `wr29-${language}-plus`);
      await page.keyboard.press("Escape");
      await page.getByTestId("plus-model").waitFor({ state: "detached" });
      await page.getByTestId("app-menu-button").tap();
      await expect(page.getByTestId("app-sidebar-where").textContent()).resolves.toBe(language === "en" ? "On this iPhone · Works while the app is open" : "在这台 iPhone 上 · 打开 App 时才工作");
      expect(await page.getByTestId("app-row-connectors").count()).toBe(0);
      await shot(page, `wr29-${language}-sidebar`);
      await page.getByTestId("nav-settings").tap();
      await page.getByTestId("settings-tab-general").waitFor();
      // Settings: what this iPhone has, and no Log out.
      expect(await page.locator('[data-testid^="settings-tab-"]').evaluateAll(tabs => tabs.map(tab => tab.getAttribute("data-testid")))).toEqual(
        ["settings-tab-general", "settings-tab-data", "settings-tab-help", "settings-tab-legal"]);
      expect(await page.getByTestId("muse-settings-logout").count()).toBe(0);
      await shot(page, `wr29-${language}-settings`);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").waitFor();
      expect(await page.getByTestId("notifications-row").count()).toBe(0);
      expect(await page.getByTestId("muse-advanced-repositories").count()).toBe(0);
      await expect(page.getByTestId("muse-advanced-host").textContent()).resolves.toBe(language === "en" ? "Where OpenOx runs" : "OpenOx 在哪里运行");
      await shot(page, `wr29-${language}-general`);
      await page.getByTestId("muse-advanced-models").tap();
      await page.getByTestId("phone-model-row").waitFor();
      await expect(page.getByTestId("phone-model-row").textContent()).resolves.toContain("Fixture");
      expect(await page.getByText(language === "en" ? "Local machines" : "本地机器").count()).toBe(0);
      await page.getByTestId("phone-model-change").tap();
      expect((await calls(page)).model).toBe(1);
      await shot(page, `wr29-${language}-models`);
      await page.keyboard.press("Escape");
      // Every page the tab bar and the sidebar offer, and the addresses of the ones that need a computer.
      for (const hash of ["#/feed", "#/ideas", "#/goals", "#/library/spaces", "#/activity", "#/computer", "#/connectors", "#/desktop", "#/main"]) {
        await page.goto(`${new URL(page.url()).origin}/${hash}`);
        await page.waitForTimeout(700);
      }
      expect(new URL(page.url()).hash).toBe("#/main");
      expect({ refused: seen.refused, errors: seen.errors }).toEqual({ refused: [], errors: [] });
      await page.context().close();
    }
  });
}, 120_000);

test("Phone pages WR-31 (decision 0082): Settings › Where OpenOx runs shows This iPhone ticked, with Set up a computer and Connect to a computer", async () => {
  await fixture(true, async ({ open }) => {
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh" });
      // The line under the agent's name opens the same page.
      await page.getByTestId("app-menu-button").tap();
      await page.getByTestId("app-sidebar-where").tap();
      await page.getByTestId("where-this-iphone").waitFor();
      await expect(page.getByTestId("where-this-iphone").textContent()).resolves.toBe(language === "en" ? "This iPhoneOn this iPhone · Works while the app is open"
        : "这台 iPhone在这台 iPhone 上 · 打开 App 时才工作");
      await expect(page.getByTestId("where-this-iphone-tick").getAttribute("aria-label")).resolves.toBe(language === "en" ? "In use" : "正在使用");
      await shot(page, `wr31-${language}-where`);
      await page.getByTestId("where-set-up").tap();
      await page.getByTestId("where-connect").tap();
      await page.getByTestId("native-hosts").tap();
      expect(await calls(page)).toMatchObject({ setUp: 1, connect: 1, hosts: 1 });
      // Opened from the line, its ✕ closes Settings back to the chat.
      await page.getByTestId("settings-close").tap();
      await page.getByTestId("where-this-iphone").waitFor({ state: "detached" });
      expect(new URL(page.url()).hash).toBe("#/main");
      await page.context().close();
    }
  });
}, 60_000);

test("Phone pages WR-28 (decision 0082): Delete everything on this iPhone asks first, and only Delete everything hands over to the app", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open();
    await openSettings(page);
    await page.getByTestId("settings-tab-data").tap();
    await page.getByTestId("phone-delete-everything").waitFor();
    expect(await page.getByTestId("muse-data-reset").count()).toBe(0);
    await expect(page.getByTestId("muse-data-privacy").textContent()).resolves.toContain("See what stays on this iPhone");
    await page.getByTestId("muse-data-learn-more").tap();
    await expect(page.getByTestId("data-use-details").textContent()).resolves.toContain("Your AI service's key is kept in this iPhone's Keychain.");
    await page.context().close();
    const again = await open();
    await openSettings(again);
    await again.getByTestId("settings-tab-data").tap();
    await deleteFlow(again);
  });
}, 60_000);

async function deleteFlow(page: Page) {
    await page.getByTestId("phone-delete-everything").tap();
    await page.getByTestId("dialog-cancel").tap();
    expect((await calls(page)).deleted).toBe(0);
    await page.getByTestId("phone-delete-everything").tap();
    await expect(page.getByRole("dialog").last().textContent()).resolves.toContain("Delete everything on this iPhone?");
    await shot(page, "wr28-en-confirm");
    await page.getByTestId("dialog-confirm").tap();
    expect((await calls(page)).deleted).toBe(1);
    await page.context().close();
}

test("Phone pages (decision 0082): the first-run sheet speaks of This iPhone, and with no model, Add a model opens the app's model sheet", async () => {
  await fixture(true, async ({ api, open }) => {
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh", onboarded: false });
      await page.getByTestId("onboarding").waitFor();
      await expect(page.getByTestId("onboarding-workspace").textContent()).resolves.toStartWith(language === "en" ? "This iPhone · " : "这台 iPhone · ");
      const text = await page.getByTestId("onboarding").textContent() ?? "";
      expect(text).toContain(language === "en" ? "It runs on this iPhone" : "它就在这台 iPhone 上运行");
      expect(text).not.toContain(language === "en" ? "computer named above" : "上面这台电脑");
      await shot(page, `phone-${language}-first-run`);
      await page.context().close();
    }
    expect((await api("/api/settings/providers/custom", "DELETE")).status).toBe(200);
    const page = await open();
    await page.getByTestId("add-model").waitFor();
    await expect(page.getByTestId("empty-state").textContent()).resolves.toContain("Choose a model for this iPhone to start chatting.");
    await page.getByTestId("add-model").tap();
    expect((await calls(page)).model).toBe(1);
    expect(new URL(page.url()).hash).toBe("#/main");
    await page.context().close();
  });
}, 60_000);

test("Phone pages (decision 0082): with the gate off, the same pages are a computer's: Connectors, Log out, Repositories and Host and connections", async () => {
  await fixture(false, async ({ open }) => {
    const page = await open();
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.getByTestId("app-sidebar-where").count()).toBe(0);
    await openSettings(page);
    expect(await page.getByTestId("muse-settings-logout").count()).toBe(1);
    await page.getByTestId("settings-tab-general").tap();
    await page.getByTestId("muse-advanced-repositories").waitFor();
    await expect(page.getByTestId("muse-advanced-host").textContent()).resolves.toBe("Host and connections");
    await page.context().close();
  });
}, 60_000);

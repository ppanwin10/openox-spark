import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import type { Browser, Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0054, the Computer page (CP-01–CP-06, CP-09/10): an in-process Host with the scripted model and a synthetic bridge with two displays that also answers computer-use steps.
const hostName = "Computer page fixture";
const phoneAddress = "https://qa-mac.tail0000.ts.net";
const monitor = 69_733_382;
const displays = [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true },
  { id: monitor, name: "QA Monitor", x: 1280, y: -200, width: 1920, height: 1200, main: false }];
const hello = { type: "hello", version: 1, display: { width: 1280, height: 800 }, displays, screen: true, accessibility: true, locked: false };
const vault = { name: "QA Vault", bundleID: "com.openox.qa.vault", pid: 103 };
const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;

type Call = { name: string; arguments: Record<string, unknown> };
type Prompt = { id: string; prompt: string; options: string[] };
type View = { busy: boolean; error?: string | null; pendingPrompt?: Prompt; messages: { role: string; content: unknown }[] };
type Paired = { id: string; cookie: string };
type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; /** The iPhone or Mac app's bridge. */ native?: "ios" | "macos"; touch?: boolean;
  /** The agent's identity is read only once this settles. */ hold?: Promise<void> };
type Fixture = { host: Host; origin: string; browser: Browser; mac: string; phone: Paired;
  api(path: string, method?: string, body?: unknown): Promise<Response>; as(cookie: string, path: string, method?: string): Promise<Response>;
  pair(name: string): Promise<Paired>; open(cookie: string | null, width: number, options?: OpenOptions): Promise<Page>; send(message: object): void;
  /** The Mac app's bridge goes away. */ drop(): void;
  /** The Mac app's frames stop (a display asleep), or come again. */ frames(on: boolean): void;
  chat(id: number, calls: Call[], answer: (prompt: Prompt) => Promise<string>): Promise<string[]> };

const plain = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("") : JSON.stringify(content ?? "");
const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name: `ox_computer_${name}`, arguments: { purpose: `Computer ${name}`, ...args } });
const framed = (id: number, jpeg: Uint8Array) => {
  const bytes = new Uint8Array(4 + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, id);
  bytes.set(jpeg, 4);
  return bytes;
};
const answerStep = (command: { op: string }) => command.op === "observe"
  ? { ok: true, data: { app: vault, window: { title: "Unlock" }, display: { width: 1280, height: 800 }, truncated: false,
    elements: [{ id: "v1", role: "AXSecureTextField", label: "Master key", secure: true, x: 0.3, y: 0.4, width: 0.4, height: 0.04 }] } }
  : { ok: true, data: { app: vault, window: { title: "Unlock" } } };

async function fixture(gate: boolean, work: (fixture: Fixture) => Promise<void>, remote = true, extra: Record<string, string> = {}) {
  const env: Record<string, string> = { OPENOX_COMPUTER_PAGE: gate ? "1" : "0", OPENOX_REMOTE_CONTROL: remote ? "1" : "0", OPENOX_COMPUTER_USE: "1", OPENOX_LOCAL_HOST_ENTRY: "1",
    OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_NATIVE_APPS: "1", OPENOX_PAIR_PAGE: "0",
    OPENOX_EVIDENCE_ONLY: "0", OPENOX_PROACTIVE_AGENT: "0", OPENOX_BROWSER_JOBS: "1", OPENOX_MULTI_BROWSER: "1", OPENOX_BROWSER_TRUST: "1", OPENOX_VERTEX_ADC: "0",
    OPENOX_MEDIA_URL: "http://local-media.invalid", ...extra };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    throw new Error(`Unplanned test request: ${url.href}`);
  }, { preconnect: native.preconnect });
  const data = await mkdtemp(join(tmpdir(), "ox-computer-page-"));
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[] };
    const index = body.messages.findLastIndex(message => message.role === "user" && plain(message.content).includes("SCRIPT:"));
    const script = JSON.parse(Buffer.from(/SCRIPT:([A-Za-z0-9+/=]+)/.exec(plain(body.messages[index]?.content))?.[1] ?? "", "base64").toString() || "{}") as { nonce?: string; calls?: Call[] };
    const results = body.messages.slice(index + 1).filter(message => message.role === "tool").map(message => plain(message.content));
    const next = script.calls?.[results.length];
    const delta = next ? { tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }] }
      : { content: `RESULT ${script.nonce} ${JSON.stringify(results)}` };
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, next ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await chromium.launch({ headless: true });
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined, socket: WebSocket | undefined, streaming: ReturnType<typeof setInterval> | undefined;
  try {
    const painter = await browser.newPage();
    const picture = async (label: string, color: string, width: number, height: number) => {
      await painter.setViewportSize({ width, height });
      await painter.setContent(`<body style="margin:0;background:${color};color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">${label}</body>`);
      return await painter.screenshot({ type: "jpeg", quality: 70 });
    };
    const pictures = new Map([[1, await picture("Built-in", "#2f7d55", 640, 400)], [monitor, await picture("QA Monitor", "#2d5d8c", 960, 600)]]);
    await painter.close();

    host = await Host.open({ data, hostID: hostName, version: "fixture", quiet: true });
    await host.updateSettings({ remoteControl: true, computerUse: true });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const opened = host, port = server.port!, origin = `http://127.0.0.1:${port}`;
    host.localWorkspaceOrigin = origin;
    host.publicOrigin = phoneAddress;
    host.localPort = port;
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const as = (cookie: string, path: string, method = "GET") => native(`${origin}${path}`, { method, headers: { origin, cookie } });
    const post = (path: string, body: unknown) => native(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
    const mac = cookieOf(await post("/api/local-workspace", { grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" }));
    const pair = async (name: string): Promise<Paired> => {
      const { code } = await (await api("/api/devices/pairing", "POST")).json() as { code: string };
      const response = await post("/api/pair", { code, name });
      return { id: ((await response.json()) as { device: { id: string } }).device.id, cookie: cookieOf(response) };
    };
    const phone = await pair("QA phone");
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"], images: true });

    const { secret } = JSON.parse(await readFile(join(data, "computer-bridge.json"), "utf8")) as { secret: string };
    const bridge = new WebSocket(`ws://127.0.0.1:${port}/api/computer/bridge`, { headers: { authorization: `Bearer ${secret}` } } as unknown as string[]);
    socket = bridge;
    const messages: { type: string; id?: string; op?: string; on?: boolean; displays?: { id: number }[] }[] = [];
    bridge.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as (typeof messages)[number];
      messages.push(message);
      if (message.type === "command") bridge.send(JSON.stringify({ type: "result", id: message.id, ...answerStep(message as { op: string }) }));
    });
    await new Promise<void>((resolve, reject) => { bridge.addEventListener("open", () => resolve()); bridge.addEventListener("error", () => reject(new Error("bridge refused"))); });
    bridge.send(JSON.stringify(hello));
    let framing = true;
    streaming = setInterval(() => {
      const capture = messages.filter(message => message.type === "capture").at(-1);
      if (framing && capture?.on) for (const { id } of capture.displays ?? []) bridge.send(framed(id, pictures.get(id)!));
    }, 150);
    for (let tries = 0; tries < 80 && !(opened.computer?.desktop.bridge && opened.computer.desktop.screen); tries++) await Bun.sleep(25);

    const open = async (cookie: string | null, width: number, options: OpenOptions = {}) => {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", hasTouch: options.touch, isMobile: options.touch,
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light", permissions: ["clipboard-read", "clipboard-write"] });
      if (cookie) {
        const [name, ...value] = cookie.split("=");
        await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      }
      await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); }, latestRelease);
      if (options.native) await context.addInitScript(platform => {
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform, version: "0.1.0", showHosts() {}, fullControl() {}, haptic() {}, edgeToEdge() {},
          probe: () => Promise.resolve(null) }), writable: false, configurable: false });
      }, options.native);
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const hold = options.hold;
      if (hold) await page.route("**/api/identity", async route => { await hold; await route.continue().catch(() => {}); });
      await page.goto(`${origin}/${options.hash ?? "#/main"}`);
      return page;
    };
    const chat = async (id: number, calls: Call[], answer: (prompt: Prompt) => Promise<string>) => {
      const nonce = crypto.randomUUID().slice(0, 8), script = Buffer.from(JSON.stringify({ nonce, calls })).toString("base64");
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text: `SCRIPT:${script}`, requestId: crypto.randomUUID() })).status).toBe(202);
      const seen = new Set<string>();
      for (const deadline = Date.now() + 90_000; Date.now() < deadline; await Bun.sleep(40)) {
        const view = await (await api(`/api/conversations/${id}`)).json() as View;
        const pending = view.pendingPrompt;
        if (pending && !seen.has(pending.id)) {
          seen.add(pending.id);
          expect((await api(`/api/conversations/${id}/respond`, "POST", { promptId: pending.id, answer: await answer(pending) })).status).toBe(200);
        } else if (!view.busy && !pending) {
          const reply = plain(view.messages.at(-1)?.content);
          if (reply.startsWith(`RESULT ${nonce} `)) return JSON.parse(reply.slice(`RESULT ${nonce} `.length)) as string[];
          if (view.error) throw new Error(`The turn failed: ${view.error}`);
        }
      }
      throw new Error("The chat turn did not finish");
    };
    await work({ host, origin, browser, mac, phone, api, as, pair, open, chat, send: message => bridge.send(JSON.stringify(message)), drop: () => { clearInterval(streaming); bridge.close(); },
      frames: on => { framing = on; } });
  } finally {
    clearInterval(streaming);
    socket?.close();
    await browser.close();
    server?.stop(true);
    await host?.close();
    model.stop(true);
    globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const shot = async (page: Page, name: string, height?: number) => {
  if (!shots) return;
  const viewport = page.viewportSize()!;
  if (height) await page.setViewportSize({ width: viewport.width, height });
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
  if (height) await page.setViewportSize(viewport);
};
const hash = (page: Page) => page.evaluate(() => location.hash);
const noSideScroll = (page: Page) => page.evaluate(() => {
  const root = document.querySelector<HTMLElement>('[data-testid="computer-page"]')!;
  const outside = [...root.querySelectorAll<HTMLElement>("*")].filter(element => !element.closest(".desktop-stage") && element.getClientRects().length
    && element.getBoundingClientRect().right > innerWidth + 0.5);
  return document.documentElement.scrollWidth <= innerWidth && root.scrollWidth <= root.clientWidth && outside.length === 0;
});
const cards = ["computer-overview", "computer-screen", "computer-agent", "computer-devices"];
const sectionTops = (page: Page) => page.evaluate(() => ["computer-overview", "computer-screen", "computer-agent", "computer-devices"]
  .map(id => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? Number.NaN));
const ascending = (values: number[]) => values.every((value, index) => index === 0 || value > values[index - 1]!);

test("Computer page CP-01/02 without OPENOX_COMPUTER_PAGE the Desktop entry, page and Host console stay; with it This Mac at 1280 opens Computer from the rail, #/desktop lands on #/computer, and status, screen sharing, the switch and Devices with access stack in that order; screen sharing follows OPENOX_REMOTE_CONTROL", async () => {
  await fixture(false, async ({ host, origin, mac, phone, api, open }) => {
    host.localConsoleLink = () => `${origin}/host/console-fixture/`;
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.computerPage).toBeUndefined();
    const page = await open(mac, 1280);
    const entry = page.getByTestId("muse-desktop");
    expect(await entry.getAttribute("aria-label")).toBe("Desktop");
    expect(await entry.getAttribute("href")).toBe("#/desktop");
    await entry.click();
    await page.getByTestId("desktop-page").waitFor();
    expect(await page.locator(".muse-desktop-head h1").innerText()).toBe("Desktop");
    expect(await page.getByTestId("computer-page").count()).toBe(0);
    await page.getByTestId("muse-menu").click();
    await page.getByTestId("muse-host-console").waitFor();
    await page.keyboard.press("Escape");
    await page.goto(`${origin}/#/computer`); await page.reload();
    await page.getByTestId("muse-rail").waitFor();
    expect(await page.getByTestId("computer-page").count()).toBe(0);
    await page.goto(`${origin}/#/settings/connections`); await page.reload();
    await page.getByTestId("connection-host-console").waitFor();
    expect(await page.getByTestId("connection-computer-page").count()).toBe(0);
    await page.context().close();
    const small = await open(phone.cookie, 390);
    await small.getByTestId("tab-menu").click();
    expect(await small.getByTestId("more-row-desktop").innerText()).toBe("Desktop");
    await small.context().close();
  });

  await fixture(true, async ({ host, origin, mac, pair, api, open }) => {
    host.localConsoleLink = () => `${origin}/host/console-fixture/`;
    await pair("QA laptop");
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.computerPage).toBe(true);
    const page = await open(mac, 1280);
    const entry = page.getByTestId("muse-desktop");
    expect(await entry.getAttribute("aria-label")).toBe("Computer");
    expect(await entry.getAttribute("href")).toBe("#/computer");
    await entry.click();
    await page.getByTestId("computer-page").waitFor();
    expect(await hash(page)).toBe("#/computer");
    expect(await page.locator('[data-testid="computer-page"] h1').innerText()).toBe("Computer");
    expect(await entry.getAttribute("aria-current")).toBe("page");
    await page.goto(`${origin}/#/desktop`); await page.reload();
    await page.getByTestId("computer-page").waitFor();
    expect(await hash(page)).toBe("#/computer");

    expect(await page.getByTestId("computer-host").innerText()).toBe(hostName);
    expect(await page.getByTestId("computer-overview-chip").innerText()).toBe("Running");
    expect(await page.getByTestId("computer-state").innerText()).toBe("OpenOx runs on this Mac. Your chats, files and memory are kept here.");
    expect(await page.getByTestId("computer-address").innerText()).toContain("qa-mac.tail0000.ts.net");
    expect(await page.getByTestId("computer-anywhere").innerText()).toBe("Works anywhere on your Tailscale network.");
    expect(await page.getByTestId("computer-tailscale").count()).toBe(0);
    await page.getByTestId("computer-address-copy").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(phoneAddress);

    const screen = page.getByTestId("computer-screen");
    await screen.getByTestId("desktop-turn-off").waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="computer-screen"] [data-testid="desktop-preview"] img[src]').length === 2);
    expect(await screen.getByTestId("desktop-status").innerText()).toContain("No device is connected.");
    expect(await screen.getByTestId("desktop-control").isVisible()).toBe(false);
    expect(await page.locator(".muse-desktop-head").count()).toBe(0);

    expect(await screen.getByTestId("computer-screen-chip").innerText()).toBe("On");
    const agent = page.getByTestId("computer-agent");
    expect(await agent.locator("h2").innerText()).toBe("Let OpenOx use this Mac");
    expect(await agent.getByTestId("computer-agent-chip").innerText()).toBe("On");
    expect(await agent.getByTestId("connection-computer-use-switch").innerText()).toBe("Turn off");

    const devices = page.getByTestId("computer-devices");
    expect(await devices.locator("h2").innerText()).toBe("Devices with access");
    const rows = devices.locator("[data-device]");
    await devices.getByText("QA laptop").waitFor();
    expect(await rows.first().getAttribute("data-device")).toBe("local-host");
    expect(await rows.first().innerText()).toContain("This Mac (Host)");
    expect(await rows.first().innerText()).toContain("This device");
    expect(await devices.getByTestId("computer-revoke-local-host").count()).toBe(0);
    expect(await rows.count()).toBe(4);
    for (const kind of ["Browser", "Command line"]) expect(await devices.innerText()).toContain(kind);
    expect(await devices.locator('[data-testid^="computer-revoke-"]').count()).toBe(3);
    await devices.getByTestId("computer-pair").waitFor();
    expect(await devices.getByTestId("computer-devices-count").innerText()).toBe("4");

    expect(ascending(await sectionTops(page))).toBe(true);
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, "cp-mac-1280-en-light");
    await shot(page, "cp-mac-1280-en-light-full", 1500);

    await page.getByTestId("muse-menu").click();
    await page.getByTestId("nav-settings").waitFor();
    expect(await page.getByTestId("muse-host-console").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.goto(`${origin}/#/settings/connections`); await page.reload();
    await page.getByTestId("connection-computer-page").click();
    await page.getByTestId("computer-page").waitFor();
    expect(await hash(page)).toBe("#/computer");
    expect(await page.getByTestId("connection-host-console").count()).toBe(0);

    await page.goto(`${origin}/#/main`); await page.reload();
    const tab = page.getByTestId("muse-agent-browsers");
    if (!await tab.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await page.locator('[data-testid="agent-presence-avatar"]:visible, [data-testid="muse-agent-open"]:visible').first().click();
    expect(await tab.getAttribute("aria-label")).toBe("Computer and browsers");
    await tab.click();
    const card = page.getByTestId("desktop-card-open");
    expect(await card.getAttribute("aria-label")).toBe(`Computer, ${hostName}`);
    await card.click();
    await page.getByTestId("computer-page").waitFor();
    expect(await hash(page)).toBe("#/computer");

    host.publicOrigin = null;
    await page.reload();
    await page.getByTestId("computer-tailscale").getByText("Same Wi-Fi only until Tailscale is set up").waitFor();
    expect(await page.getByTestId("computer-address").count()).toBe(0);
    await page.getByTestId("computer-tailscale-how").click();
    expect(await page.getByTestId("phone-tailscale-command").innerText()).toEndWith(`serve --bg ${new URL(origin).port}`);
    await page.getByTestId("dialog-confirm").click();
    await shot(page, "cp-mac-1280-en-light-no-tailscale");
    await page.context().close();
  });

  await fixture(true, async ({ mac, open }) => {
    const page = await open(mac, 1280, { hash: "#/computer" });
    await page.getByTestId("computer-devices").getByTestId("computer-pair").waitFor();
    expect(await page.getByTestId("muse-desktop").getAttribute("aria-label")).toBe("Computer");
    expect(await page.getByTestId("computer-screen").count()).toBe(0);
    expect(await page.getByTestId("desktop-page").count()).toBe(0);
    expect(await page.getByTestId("computer-agent").locator("h2").innerText()).toBe("Let OpenOx use this Mac");
    await page.context().close();
  }, false);
}, 240_000);

test("Computer page CP-03 a paired phone at 390 opens Computer from the menu sheet in English (light) and Chinese (dark): the live screen and display strip, the switch read-only, Devices with access with Pair a device, no horizontal scroll; a laptop's screen is as wide as the page", async () => {
  await fixture(true, async ({ phone, pair, open }) => {
    for (const [language, dark] of [["en", false], ["zh", true]] as const) {
      const en = language === "en";
      const page = await open(phone.cookie, 390, { language, dark });
      await page.getByTestId("tab-menu").click();
      const row = page.getByTestId("more-row-desktop");
      expect(await row.innerText()).toBe(en ? "Computer" : "电脑");
      await row.locator("a").click();
      await page.getByTestId("computer-page").waitFor();
      expect(await hash(page)).toBe("#/computer");
      expect(await page.locator('[data-testid="computer-page"] h1').innerText()).toBe(en ? "Computer" : "电脑");
      expect(await page.getByTestId("computer-overview-chip").innerText()).toBe(en ? "Connected" : "已连接");
      expect(await page.getByTestId("computer-state").innerText()).toBe(en ? `This device is connected to ${hostName}. Your chats, files and memory are kept there.`
        : `这台设备已连接到 ${hostName}，你的聊天、文件和记忆都保存在那里。`);
      expect(await page.getByTestId("computer-host").innerText()).toBe(hostName);
      expect(await page.getByTestId("computer-address").innerText()).toContain("qa-mac.tail0000.ts.net");

      await page.locator('[data-testid="computer-screen"] [data-testid="desktop-stage"][data-live="true"]').waitFor();
      expect(await page.getByTestId("desktop-displays").locator("button").allInnerTexts()).toEqual(en ? ["All", "1", "2"] : ["全部", "1", "2"]);
      await page.getByTestId("desktop-control").waitFor();
      // Decision 0055: the keyboard belongs to the full-screen control view, which opens only with Control.
      expect(await page.getByTestId("control-keyboard").count()).toBe(0);

      const agent = page.getByTestId("computer-agent");
      expect(await agent.locator("h2").innerText()).toBe(en ? "Let OpenOx use this Mac" : "让 OpenOx 使用这台 Mac");
      expect(await agent.getByTestId("computer-agent-chip").innerText()).toBe(en ? "On" : "已打开");
      expect(await page.getByTestId("connection-computer-use-switch").count()).toBe(0);

      const devices = page.getByTestId("computer-devices");
      expect(await devices.locator("h2").innerText()).toBe(en ? "Devices with access" : "可以访问的设备");
      expect(await devices.locator("[data-device]").first().getAttribute("data-device")).toBe("local-host");
      expect(await devices.getByTestId(`computer-device-${phone.id}`).innerText()).toContain(en ? "This device" : "本设备");
      expect(await devices.getByTestId("computer-pair").innerText()).toBe(en ? "Pair a new device" : "配对新设备");
      const lines = await devices.locator("[data-device]").evaluateAll(rows => rows.map(row => {
        const text = row.querySelector<HTMLElement>(".setting-text")!, title = row.querySelector<HTMLElement>(".setting-title")!;
        return Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight));
      }));
      for (const count of lines) expect(count).toBeLessThanOrEqual(2);
      expect(ascending(await sectionTops(page))).toBe(true);
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, `cp-phone-390-${language}-${dark ? "dark" : "light"}`);
      await shot(page, `cp-phone-390-${language}-${dark ? "dark" : "light"}-full`, 2000);
      await page.context().close();
    }

    const laptop = await pair("QA laptop");
    const wide = await open(laptop.cookie, 1280, { hash: "#/computer", language: "zh", dark: true });
    await wide.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
    // The live screen fills its card, and the cards share one column.
    const sizes = await wide.evaluate(() => {
      const width = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().width;
      return { stage: width('[data-testid="desktop-stage"]'), screen: width('[data-testid="computer-screen"]'), overview: width('[data-testid="computer-overview"]'),
        devices: width('[data-testid="computer-devices"]') };
    });
    expect(sizes.overview).toBeLessThanOrEqual(860);
    expect(sizes.devices).toBe(sizes.overview);
    expect(sizes.screen).toBe(sizes.overview);
    expect(sizes.screen - sizes.stage).toBeLessThanOrEqual(48);
    expect(await wide.getByTestId("desktop-displays").isVisible()).toBe(false);
    expect(await wide.locator('[data-testid="computer-page"] h1').innerText()).toBe("电脑");
    await shot(wide, "cp-laptop-1280-zh-dark");
    await shot(wide, "cp-laptop-1280-zh-dark-full", 1500);
    await wide.context().close();
  });
}, 240_000);

test("Computer page CP-04 Pair a device on the page, on This Mac and on a phone, opens the pairing dialog with the QR code, the code and the phone guide; the newly paired device joins the list, and #/computer/pair opens the page with the dialog", async () => {
  await fixture(true, async ({ mac, phone, open }) => {
    const page = await open(mac, 1280, { hash: "#/computer" });
    await page.getByTestId("computer-devices").getByTestId("computer-pair").click();
    const dialog = page.getByTestId("pairing-dialog");
    await dialog.waitFor();
    expect(await dialog.getByTestId("pairing-qr").getAttribute("data-link")).toStartWith(`${phoneAddress}/#/pair/`);
    await dialog.getByTestId("phone-guide").waitFor();
    expect(await dialog.getByTestId("phone-step-reach").getAttribute("data-route")).toBe("tailnet");
    const code = await dialog.getByTestId("pairing-code").innerText();
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await shot(page, "cp-pairing-dialog-1280-en-light");

    const tablet = await open(null, 820, { hash: "" });
    await tablet.getByTestId("pair-code").fill(code);
    await tablet.getByTestId("pair-name").fill("QA tablet");
    await tablet.getByTestId("pair-submit").click();
    await tablet.getByTestId("muse-rail").waitFor({ state: "attached" });
    await tablet.context().close();
    await dialog.getByTestId("dialog-confirm").click();
    await page.getByTestId("computer-devices").getByText("QA tablet").waitFor();
    await page.context().close();

    const small = await open(phone.cookie, 390, { hash: "#/computer/pair", language: "zh", dark: true });
    const phoneDialog = small.getByTestId("pairing-dialog");
    await phoneDialog.waitFor();
    expect(await hash(small)).toBe("#/computer");
    expect(await phoneDialog.getByTestId("pairing-qr").getAttribute("data-link")).toStartWith(`${phoneAddress}/#/pair/`);
    await phoneDialog.getByTestId("phone-guide").waitFor();
    expect(await phoneDialog.getByTestId("pairing-code").innerText()).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await shot(small, "cp-pairing-dialog-390-zh-dark");
    await phoneDialog.getByTestId("dialog-confirm").click();
    await small.getByTestId("computer-page").waitFor();
    await small.getByTestId("computer-devices").getByText("QA tablet").waitFor();
    // On a short screen the dialog scrolls; it opens at its title rather than at the focused Done button.
    await small.setViewportSize({ width: 390, height: 560 });
    await small.getByTestId("computer-pair").click();
    const short = small.getByTestId("pairing-dialog");
    await short.getByTestId("pairing-code").waitFor();
    expect(await short.evaluate(element => element.scrollHeight > element.clientHeight && element.scrollTop === 0)).toBe(true);
    expect(await short.getByRole("heading", { name: "配对新设备" }).isVisible()).toBe(true);
    await short.getByTestId("dialog-confirm").click();
    await small.context().close();
  });
}, 180_000);

test("Computer page CP-05 Revoke asks first, then the device leaves the list and its session ends; This Mac has no Revoke, and a device revoking itself is signed out", async () => {
  await fixture(true, async ({ mac, phone, pair, as, open }) => {
    const second = await pair("Second phone");
    const page = await open(mac, 1280, { hash: "#/computer" });
    const watcher = await open(second.cookie, 390, { hash: "#/computer" });
    await watcher.getByTestId("computer-page").waitFor();
    const devices = page.getByTestId("computer-devices");
    await devices.getByTestId(`computer-device-${second.id}`).waitFor();
    expect(await devices.getByTestId("computer-revoke-local-host").count()).toBe(0);
    expect((await as(mac, "/api/devices/local-host", "DELETE")).status).toBe(409);

    await devices.getByTestId(`computer-revoke-${second.id}`).click();
    const confirm = page.getByTestId("computer-revoke-dialog");
    expect(await confirm.innerText()).toContain("Second phone");
    await confirm.getByTestId("dialog-cancel").click();
    await confirm.waitFor({ state: "detached" });
    expect(await devices.getByTestId(`computer-device-${second.id}`).count()).toBe(1);
    await devices.getByTestId(`computer-revoke-${second.id}`).click();
    await page.getByTestId("computer-revoke-dialog").getByTestId("dialog-confirm").click();
    await devices.getByTestId(`computer-device-${second.id}`).waitFor({ state: "detached" });
    await watcher.getByTestId("pair-code").waitFor();
    expect((await as(second.cookie, "/api/devices")).status).toBe(401);
    await watcher.context().close();

    const self = await open(phone.cookie, 390, { hash: "#/computer" });
    await self.getByTestId(`computer-revoke-${phone.id}`).click();
    const signOut = self.getByTestId("computer-revoke-dialog");
    expect(await signOut.innerText()).toContain("signed out");
    await signOut.getByTestId("dialog-confirm").click();
    await self.getByTestId("pair-code").waitFor();
    expect((await as(phone.cookie, "/api/devices")).status).toBe(401);
    await devices.getByTestId(`computer-device-${phone.id}`).waitFor({ state: "detached" });
    expect(await devices.locator("[data-device]").count()).toBe(2);
    await self.context().close();
    await page.context().close();
  });
}, 180_000);

test("Computer page CP-06 while a chat uses the Mac, a phone's Computer page says what OpenOx is using it for, in English and Chinese, and Activity opens the agent panel's Activity; the chat's hand-over card offers the Computer page", async () => {
  await fixture(true, async ({ origin, phone, api, open, chat }) => {
    const id = ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
    expect((await api(`/api/conversations/${id}`, "PATCH", { title: "Unlock the vault" })).status).toBe(200);
    let checked = false;
    const results = await chat(id, [call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false }), call("act", { action: "type", target: { element: "v1" }, text: "x" })], async prompt => {
      expect(prompt.prompt).toContain(`Fill in "Master key" yourself on ${hostName} or from the Computer page, then choose Done.`);
      const zh = await open(phone.cookie, 390, { hash: "#/computer", language: "zh", dark: true });
      const task = zh.getByTestId("computer-agent-task");
      await task.waitFor();
      expect(await task.innerText()).toContain("OpenOx 正在为“Unlock the vault”使用这台 Mac。");
      expect(await task.getByTestId("computer-agent-activity").innerText()).toBe("活动");
      await shot(zh, "cp-agent-task-390-zh-dark");
      await zh.context().close();

      const page = await open(phone.cookie, 390, { hash: "#/computer" });
      await page.getByTestId("computer-agent-task").getByText("OpenOx is using this Mac for “Unlock the vault”.").waitFor();
      expect(ascending(await sectionTops(page))).toBe(true);
      await page.getByTestId("computer-agent-activity").click();
      await page.locator('[data-testid="muse-agent"][data-tab="activity"]').waitFor();
      await page.getByTestId("computer-activity").waitFor();
      expect(await hash(page)).toBe("#/main");

      await page.goto(`${origin}/#/c/${id}`); await page.reload();
      const card = page.getByTestId("pending-desktop");
      await card.waitFor();
      expect(await card.locator(".request-prompt").innerText()).toContain("or from the Computer page");
      expect(await card.getByTestId("desktop-open").innerText()).toBe("Open Computer");
      await card.getByTestId("desktop-open").click();
      await page.locator('[data-testid="computer-page"] [data-testid="desktop-page"][data-mode="control"]').waitFor();
      expect(await hash(page)).toBe("#/computer");
      await page.context().close();
      checked = true;
      return "Done";
    });
    expect(checked).toBe(true);
    expect(JSON.parse(results[2]!)).toMatchObject({ handedOff: true });
    const after = await open(phone.cookie, 390, { hash: "#/computer" });
    await after.getByTestId("computer-agent-chip").waitFor();
    await after.getByTestId("computer-agent-task").waitFor({ state: "detached" });
    await after.context().close();
  });
}, 180_000);

const anatomy = (page: Page) => page.evaluate(ids => ids.map(id => {
  const card = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!, head = card.querySelector(":scope > .computer-card-head")!;
  const chip = head.querySelector<HTMLElement>(".computer-chip");
  return { icon: !!head.querySelector(".computer-card-icon svg"), title: head.querySelector("h2")?.textContent ?? "", chip: chip?.textContent ?? "", tone: chip?.dataset.tone ?? "",
    action: [...head.querySelectorAll(".computer-card-action button")].map(button => button.textContent), width: Math.round(card.getBoundingClientRect().width) };
}), cards);

test("Computer page CP-09 four section cards in order, each with its icon, title, status chip and, where this device may act, its action; one column at 1280 and the full width at 390, with no horizontal scroll (EN light, ZH dark)", async () => {
  await fixture(true, async ({ mac, phone, open }) => {
    const mine = await open(mac, 1280, { hash: "#/computer" });
    await mine.getByTestId("computer-overview-chip").waitFor();
    await mine.getByTestId("computer-devices-count").waitFor();
    await mine.getByTestId("desktop-turn-off").waitFor();
    await mine.getByTestId("computer-agent-chip").waitFor();
    const wide = await anatomy(mine);
    expect(wide.map(card => [card.title, card.chip, card.tone, card.action])).toEqual([
      [hostName, "Running", "on", []],
      ["Screen sharing", "On", "on", ["Turn off"]],
      ["Let OpenOx use this Mac", "On", "on", ["Turn off"]],
      ["Devices with access", "3", "count", ["Pair a new device"]]]);
    expect(wide.every(card => card.icon)).toBe(true);
    expect(new Set(wide.map(card => card.width)).size).toBe(1);
    expect(wide[0]!.width).toBeLessThanOrEqual(860);
    expect(await noSideScroll(mine)).toBe(true);
    await shot(mine, "cp09-mac-1280-en-light", 1700);
    await mine.context().close();

    const small = await open(phone.cookie, 390, { hash: "#/computer", language: "zh", dark: true });
    await small.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
    await small.getByTestId("computer-devices-count").waitFor();
    await small.getByTestId("computer-agent-chip").waitFor();
    const narrow = await anatomy(small);
    expect(narrow.map(card => [card.title, card.chip, card.action])).toEqual([
      [hostName, "已连接", []],
      ["屏幕共享", "已打开", []],
      ["让 OpenOx 使用这台 Mac", "已打开", []],
      ["可以访问的设备", "3", ["配对新设备"]]]);
    expect(narrow.every(card => card.icon)).toBe(true);
    for (const card of narrow) expect(card.width).toBeGreaterThanOrEqual(390 - 24 - 1);
    expect(await noSideScroll(small)).toBe(true);
    await shot(small, "cp09-phone-390-zh-dark", 2000);
    await small.context().close();
  });
}, 180_000);

test("Computer page CP-10 the chips and callouts follow the state: the Host reads Off with Turn on, then Needs permission with the Accessibility callout and Open System Settings, then names the lock in its preview; a phone reads Off with the way to turn it on, then On with the live screen, then Locked", async () => {
  await fixture(true, async ({ mac, phone, send, open }) => {
    const mine = await open(mac, 1280, { hash: "#/computer" });
    const screen = mine.getByTestId("computer-screen"), chip = screen.getByTestId("computer-screen-chip");
    await screen.getByTestId("desktop-turn-off").click();
    await mine.getByTestId("desktop-turn-off-dialog").getByTestId("dialog-confirm").click();
    await screen.getByTestId("desktop-turn-on").waitFor();
    expect(await chip.innerText()).toBe("Off");
    expect(await chip.getAttribute("data-tone")).toBe("off");
    expect(await screen.getByTestId("computer-screen-lead").innerText()).toBe("Let your paired devices see and control this Mac's screens.");
    expect(await screen.getByTestId("desktop-preview").isVisible()).toBe(false);
    expect(await screen.getByTestId("desktop-status").isVisible()).toBe(false);
    await shot(mine, "cp10-mac-off");

    const small = await open(phone.cookie, 390, { hash: "#/computer" });
    const remote = small.getByTestId("computer-screen");
    await remote.getByTestId("desktop-retry").waitFor();
    expect(await remote.getByTestId("computer-screen-chip").innerText()).toBe("Off");
    expect(await remote.getByTestId("computer-screen-lead").innerText()).toBe("See and control the Mac's screens from this device.");
    expect(await remote.getByTestId("desktop-status").innerText()).toBe(`Remote control is off. Turn it on at ${hostName}.`);
    await shot(small, "cp10-phone-off");

    await screen.getByTestId("desktop-turn-on").click();
    await mine.getByTestId("desktop-turn-on-dialog").getByTestId("dialog-confirm").click();
    await screen.getByTestId("desktop-turn-off").waitFor();
    await remote.getByTestId("desktop-retry").click();
    await remote.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
    expect(await remote.getByTestId("computer-screen-chip").innerText()).toBe("On");

    send({ ...hello, type: "status", accessibility: false });
    await mine.waitForFunction(() => document.querySelector('[data-testid="computer-screen-chip"]')?.textContent === "Needs permission", undefined, { timeout: 10_000 });
    expect(await chip.getAttribute("data-tone")).toBe("attention");
    expect(await screen.getByTestId("computer-screen-callout").innerText())
      .toBe("Allow Accessibility for OpenOx in System Settings so your devices can control this Mac.\nOpen System Settings");
    await screen.getByTestId("computer-screen-callout").getByTestId("desktop-permissions").waitFor();
    await remote.getByTestId("desktop-no-accessibility").waitFor();
    expect(await remote.getByTestId("desktop-control").isDisabled()).toBe(true);
    await shot(mine, "cp10-mac-needs-permission");

    send({ ...hello, type: "status", locked: true });
    await mine.waitForFunction(() => document.querySelector('[data-testid="desktop-preview-note"]')?.textContent?.includes("locked"), undefined, { timeout: 10_000 });
    expect(await chip.innerText()).toBe("On");
    await small.waitForFunction(() => document.querySelector('[data-testid="computer-screen-chip"]')?.textContent === "Locked", undefined, { timeout: 10_000 });
    expect(await remote.getByTestId("desktop-status").innerText()).toBe(`${hostName} is locked. Unlock it to see the screen.`);
    await shot(small, "cp10-phone-locked");
    send({ ...hello, type: "status" });
    await small.context().close();
    await mine.context().close();
  });
}, 180_000);

test("Computer page PD-02 once a device pairs with the code, the dialog says it's connected and offers Pair another device and Done; a newer code replaces an open one, which offers New code; English light at 1280 and Chinese dark at 390", async () => {
  await fixture(true, async ({ origin, mac, phone, api, open }) => {
    const pairWith = (code: string, name: string) => fetch(`${origin}/api/pair`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
    const state = (dialog: ReturnType<Page["getByTestId"]>, value: string) => dialog.locator(`[data-testid="pairing-state"][data-state="${value}"]`).waitFor({ timeout: 10_000 });
    const page = await open(mac, 1280, { hash: "#/computer" });
    await page.getByTestId("computer-devices").getByTestId("computer-pair").click();
    const dialog = page.getByTestId("pairing-dialog");
    await state(dialog, "waiting");
    const first = await dialog.getByTestId("pairing-code").innerText();
    expect((await pairWith(first, "QA tablet")).status).toBe(201);
    await state(dialog, "used");
    expect(await dialog.getByTestId("pairing-used").innerText()).toContain("QA tablet is connected");
    expect(await dialog.getByTestId("pairing-code").count()).toBe(0);
    expect(await dialog.getByTestId("pairing-qr").count()).toBe(0);
    expect(await dialog.getByTestId("pairing-another").innerText()).toBe("Pair another device");
    expect(await dialog.getByTestId("dialog-confirm").innerText()).toBe("Done");
    await page.getByTestId("computer-devices").getByText("QA tablet").waitFor();
    await shot(page, "pd-used-1280-en-light");

    await dialog.getByTestId("pairing-another").click();
    await state(dialog, "waiting");
    const second = await dialog.getByTestId("pairing-code").innerText();
    expect(second).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(second).not.toBe(first);
    await dialog.getByTestId("pairing-qr").waitFor();
    // Another device makes a newer code: this one stops working, and the dialog says so.
    expect((await api("/api/devices/pairing", "POST")).status).toBe(201);
    await state(dialog, "replaced");
    expect(await dialog.getByTestId("pairing-state").innerText()).toContain("A newer code replaced this one.");
    await shot(page, "pd-replaced-1280-en-light");
    await dialog.getByTestId("pairing-new").click();
    await state(dialog, "waiting");
    expect(await dialog.getByTestId("pairing-code").innerText()).not.toBe(second);
    await dialog.getByTestId("dialog-confirm").click();
    await dialog.waitFor({ state: "hidden" });
    await page.context().close();

    const small = await open(phone.cookie, 390, { hash: "#/computer/pair", language: "zh", dark: true });
    const phoneDialog = small.getByTestId("pairing-dialog");
    await state(phoneDialog, "waiting");
    expect((await pairWith(await phoneDialog.getByTestId("pairing-code").innerText(), "QA 平板")).status).toBe(201);
    await state(phoneDialog, "used");
    expect(await phoneDialog.getByTestId("pairing-used").innerText()).toContain("QA 平板 已连接");
    expect(await phoneDialog.getByTestId("pairing-another").innerText()).toBe("再配对一台设备");
    expect(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot(small, "pd-used-390-zh-dark");
    await phoneDialog.getByTestId("dialog-confirm").click();
    await small.getByTestId("computer-devices").getByText("QA 平板").waitFor();
    await small.context().close();
  });
}, 180_000);

// Decision 0088 (CP-11–CP-19): the Computer page from where it's opened, with the app shell's gates as the owner's Host has them.
const shellGates = { OPENOX_MUSE_APP_SHELL: "1", OPENOX_ALWAYS_ON: "1", OPENOX_CLIENT_REFRESH: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_CLEAR_STATUS: "1",
  OPENOX_MAC_UNLOCK: "1", OPENOX_OFFLINE_COPY: "1" };
const simpleGates = { ...shellGates, OPENOX_SIMPLE_COMPUTER_PAGE: "1" };
const nameAgent = async (api: Fixture["api"]) => {
  const identity = (await (await api("/api/identity")).json() as { agent: { revision: number } }).agent;
  expect((await api("/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Juniper" })).status).toBe(200);
};
const tops = (page: Page, ids: string[]) => page.evaluate(ids => ids.map(id => {
  const node = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return node && node.getClientRects().length ? node.getBoundingClientRect().top : Number.NaN;
}), ids);
const visible = (page: Page, id: string) => page.getByTestId(id).first().isVisible().catch(() => false);
/** Whether a text shows anywhere on the page (hidden parts don't count). */
const showsText = (page: Page, text: string) => page.evaluate(text => [...document.querySelectorAll<HTMLElement>('[data-testid="computer-page"] *')]
  .some(node => !node.childElementCount && node.textContent?.includes(text) && node.getClientRects().length > 0), text);
const live = (page: Page) => page.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor({ timeout: 20_000 });
/** Waits for a part's text (the agent's name comes in once the page has read it). */
const says = async (page: Page, id: string, text: string) => {
  await page.waitForFunction(([id, text]) => (document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null)?.innerText === text, [id, text], { timeout: 10_000 })
    .catch(() => {});
  return await page.getByTestId(id).innerText();
};
/** End in full-screen control: Done in the app shell's bar, End elsewhere. */
const endControl = (page: Page) => page.locator('[data-testid="control-done"]:visible, [data-testid="control-end"]:visible').first().click();
const lines = async (page: Page, id: string) => (await page.getByTestId(id).innerText()).split(/\n+/);
/** What reached the computer from the page: a click, a touch or a key, never only the page's own housekeeping. */
const presses = (inputs: string[]) => inputs.filter(body => /"kind":"(down|up)"|"type":"touch"|"type":"key"|"type":"text"/.test(body));

test("Computer page CP-11 (decision 0088) without OPENOX_SIMPLE_COMPUTER_PAGE the app shell's page stays 0054's: its cards in the same order, Control, and no Advanced", async () => {
  await fixture(true, async ({ phone, mac, open }) => {
    for (const [cookie, width, native] of [[phone.cookie, 390, "ios"], [mac, 1280, "macos"]] as const) {
      const page = await open(cookie, width, { hash: "#/computer", native, touch: width < 600 });
      await page.getByTestId("computer-overview-chip").waitFor();
      expect(await page.getByTestId("computer-page").getAttribute("data-simple")).toBe(null);
      expect([await page.getByTestId("computer-advanced").count(), await page.getByTestId("computer-subtitle").count(), await page.getByTestId("desktop-tap-hint").count()]).toEqual([0, 0, 0]);
      expect(ascending(await sectionTops(page))).toBe(true);
      if (width < 600) { await live(page); expect(await page.getByTestId("desktop-control").isVisible()).toBe(true); }
      await page.context().close();
    }
  }, true, shellGates);
}, 120_000);

test("Computer page CP-12 (decision 0088) on a paired phone the screen comes first under one plain line, with Tap to control and no Control button; the Host's name, address, Keep awake, devices and the agent's switch wait under a closed Advanced (EN light, ZH dark)", async () => {
  await fixture(true, async ({ phone, open, api }) => {
    await nameAgent(api);
    for (const [language, dark] of [["en", false], ["zh", true]] as const) {
      const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true, language, dark });
      await page.addInitScript(() => {
        const seen: string[] = [];
        Object.defineProperty(window, "__subtitles", { value: seen });
        new MutationObserver(() => {
          const line = document.querySelector<HTMLElement>('[data-testid="computer-subtitle"]');
          if (line && !line.hidden && line.textContent && seen.at(-1) !== line.textContent) seen.push(line.textContent);
        }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
      });
      await page.reload();
      await live(page);
      await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
      const en = language === "en";
      expect(await says(page, "computer-subtitle", en ? "The computer Juniper uses. Tap the screen to control it." : "Juniper 使用的电脑。轻点屏幕即可控制。"))
        .toBe(en ? "The computer Juniper uses. Tap the screen to control it." : "Juniper 使用的电脑。轻点屏幕即可控制。");
      expect(await page.getByTestId("desktop-tap-hint").innerText()).toBe(en ? "Tap to control" : "轻点即可控制");
      const stage = page.getByTestId("desktop-stage");
      expect([await stage.getAttribute("role"), await stage.getAttribute("aria-label")]).toEqual([null, en ? "The computer's screen" : "那台电脑的屏幕"]);
      expect(await page.getByRole("button", { name: en ? "Tap to control" : "轻点即可控制", exact: true }).isVisible()).toBe(true);
      expect(await page.getByTestId("desktop-control").isVisible()).toBe(false);
      expect(await page.getByTestId("computer-screen").getAttribute("data-view")).toBe("client");
      // The screen first: only the title and its line above it.
      const [subtitle, screen, advanced] = await tops(page, ["computer-subtitle", "desktop-stage", "computer-advanced"]);
      expect(subtitle! < screen! && screen! < advanced!).toBe(true);
      for (const id of ["computer-overview", "computer-address", "computer-devices", "computer-agent", "computer-keep-awake-row", "computer-screen-chip", "computer-screen-lead",
        "computer-always-on", "connection-computer-use-switch"]) expect([id, await visible(page, id)]).toEqual([id, false]);
      expect(await showsText(page, hostName)).toBe(false);
      const toggle = page.getByTestId("computer-advanced-toggle");
      expect([await toggle.innerText(), await toggle.getAttribute("aria-expanded")]).toEqual([en ? "Advanced" : "高级", "false"]);
      expect(await noSideScroll(page)).toBe(true);
      const seen = await page.evaluate(() => (window as unknown as { __subtitles: string[] }).__subtitles);
      expect(seen.length > 0 && seen.every(line => line.includes("Juniper"))).toBe(true);
      await shot(page, `cp12-phone-390-${language}${dark ? "-dark" : ""}`);
      await page.context().close();
    }
  }, true, simpleGates);
}, 120_000);

test("Computer page CP-12 (decision 0088) when the first reads fail, the error and Try again show under the screen, and Try again arranges the page", async () => {
  await fixture(true, async ({ phone, open }) => {
    const page = await open(phone.cookie, 390, { native: "ios", touch: true });
    const failing = (route: import("../../../../../apps/linux/node_modules/playwright-core").Route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Down for a moment" }) });
    await page.route("**/api/settings/connections", failing);
    await page.route("**/api/computer/agent", failing);
    await page.evaluate(() => { location.hash = "#/computer"; });
    await page.getByTestId("computer-error").waitFor({ timeout: 15_000 });
    expect([await visible(page, "computer-retry"), await visible(page, "computer-advanced")]).toEqual([true, false]);
    const [screen, error] = await tops(page, ["computer-screen", "computer-error"]);
    expect(screen! < error!).toBe(true);
    await page.unroute("**/api/settings/connections");
    await page.unroute("**/api/computer/agent");
    await page.getByTestId("computer-retry").click();
    await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor({ timeout: 15_000 });
    expect(await visible(page, "computer-error")).toBe(false);
    await page.context().close();
  }, true, simpleGates);
}, 120_000);

test("Computer page CP-13 (decision 0088) a tap on a phone, a click or Enter in a browser opens full-screen control; nothing reaches the computer before it opens; End comes back with the screen first", async () => {
  await fixture(true, async ({ phone, pair, open, api }) => {
    await nameAgent(api);
    const laptop = await pair("QA laptop");
    for (const [cookie, width, touch] of [[phone.cookie, 390, true], [laptop.cookie, 1280, false]] as const) {
      const page = await open(cookie, width, { hash: "#/computer", native: touch ? "ios" : undefined, touch });
      const inputs: string[] = [];
      page.on("request", request => { if (new URL(request.url()).pathname === "/api/computer/screen/input") inputs.push(request.postData() ?? ""); });
      await live(page);
      const stage = page.getByTestId("desktop-stage");
      expect(await page.getByTestId("desktop-tap-hint").innerText()).toBe(touch ? "Tap to control" : "Click to control");
      // What isn't a tap leaves the screen being watched.
      const box = (await stage.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 3;
      const watching = async (what: string) => { await page.waitForTimeout(400); expect([what, await page.getByTestId("desktop-page").getAttribute("data-mode")]).toEqual([what, "watch"]); };
      if (touch) {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }, { x: x + 60, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await watching("two fingers");
      } else {
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y, { steps: 6 }); await page.mouse.up();
        await watching("a drag");
        await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(900); await page.mouse.up();
        await watching("a long press");
        await stage.click({ button: "right" });
        await watching("a right click");
      }
      expect(presses(inputs)).toEqual([]);
      expect(await says(page, "computer-subtitle", `The computer Juniper uses. ${touch ? "Tap" : "Click"} the screen to control it.`))
        .toBe(`The computer Juniper uses. ${touch ? "Tap" : "Click"} the screen to control it.`);
      if (touch) await stage.tap(); else await stage.click();
      // In a desktop browser full-screen control covers the page, which is hidden behind it.
      await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached" });
      await page.getByTestId("control-view").waitFor();
      await page.waitForTimeout(500);
      expect(presses(inputs)).toEqual([]);
      await endControl(page);
      await page.locator('[data-testid="desktop-page"][data-mode="watch"]').waitFor();
      expect(await page.getByTestId("desktop-tap-hint").isVisible()).toBe(true);
      expect((await tops(page, ["desktop-stage", "computer-advanced"])).every(Number.isFinite)).toBe(true);
      // The hint is the button itself: a tap or a click on it (VoiceOver's activation too) opens control.
      inputs.length = 0;
      if (touch) await page.getByTestId("desktop-tap-hint").tap(); else await page.getByTestId("desktop-tap-hint").click();
      await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached", timeout: 10_000 });
      await page.waitForTimeout(500);
      expect(presses(inputs)).toEqual([]);
      await endControl(page);
      await page.locator('[data-testid="desktop-page"][data-mode="watch"]').waitFor();
      if (!touch) {
        inputs.length = 0;
        await stage.focus();
        await page.keyboard.press("Enter");
        await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached" });
        await page.waitForTimeout(500);
        expect(presses(inputs)).toEqual([]);
        await endControl(page);
        await page.locator('[data-testid="desktop-page"][data-mode="watch"]').waitFor();
        // Held: the key that opened control repeats while full-screen control has the focus; none of it is the computer's.
        inputs.length = 0;
        await page.getByRole("button", { name: "Click to control", exact: true }).focus();
        await page.keyboard.down("Enter");
        await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached" });
        for (let i = 0; i < 3; i++) { await page.waitForTimeout(80); await page.keyboard.down("Enter"); }
        await page.keyboard.up("Enter");
        await page.waitForTimeout(500);
        expect(presses(inputs)).toEqual([]);
        await endControl(page);
        await page.locator('[data-testid="desktop-page"][data-mode="watch"]').waitFor();
      }
      await page.context().close();
    }
  }, true, simpleGates);
}, 120_000);

test("Computer page CP-14 (decision 0088) while the agent uses the computer, a phone's screen says so in the agent's name with See activity; locked, the line and Unlock sit under it, and behind the lock panel the screen opens nothing", async () => {
  await fixture(true, async ({ phone, api, open, chat, send, frames }) => {
    await nameAgent(api);
    const id = ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
    expect((await api(`/api/conversations/${id}`, "PATCH", { title: "Unlock the vault" })).status).toBe(200);
    let checked = false;
    void send;
    await chat(id, [call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false }), call("act", { action: "type", target: { element: "v1" }, text: "x" })], async () => {
      for (const [language, dark] of [["zh", true], ["en", false]] as const) {
        const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true, language, dark });
        await page.getByTestId("computer-agent-now").waitFor();
        const expected = language === "en" ? "Juniper is using it now for “Unlock the vault”. See activity" : "Juniper 正在为“Unlock the vault”使用它。 查看活动";
        expect(await says(page, "computer-agent-now", expected)).toBe(expected);
        const [screen, line] = await tops(page, ["desktop-stage", "computer-agent-now"]);
        expect(screen! < line!).toBe(true);
        await shot(page, `cp14-agent-now-390-${language}${dark ? "-dark" : ""}`);
        const button = await page.getByTestId("computer-agent-now-activity").elementHandle();
        send({ ...hello, type: "status" });
        await page.waitForTimeout(800);
        expect(await button!.evaluate(node => node.isConnected)).toBe(true);
        if (language === "en") {
          await page.getByTestId("computer-agent-now-activity").click();
          await page.locator('[data-testid="muse-agent"][data-tab="activity"]').waitFor();
          // The agent's name read late: the line drawn before it takes the name once it's read, with no update from the Host in between.
          let release!: () => void;
          const late = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true, hold: new Promise<void>(resolve => { release = resolve; }) });
          await late.getByTestId("computer-agent-now").waitFor();
          await late.waitForTimeout(500);
          expect(await late.getByTestId("computer-agent-now").innerText()).not.toContain("Juniper");
          release();
          await late.waitForFunction(() => (document.querySelector('[data-testid="computer-agent-now"]') as HTMLElement | null)?.innerText.startsWith("Juniper is using it now"),
            undefined, { timeout: 3_000 });
          await late.context().close();
        }
        await page.context().close();
      }
      checked = true;
      return "Done";
    });
    expect(checked).toBe(true);
    const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true });
    await live(page);
    send({ ...hello, type: "status", locked: true });
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.startsWith("The computer is locked"), undefined, { timeout: 10_000 });
    expect(await showsText(page, hostName)).toBe(false);
    await page.getByTestId("desktop-bar-unlock").waitFor();
    expect(await page.getByTestId("desktop-control").isVisible()).toBe(false);
    await shot(page, "cp14-locked-390");
    send({ ...hello, type: "status" });
    await page.getByTestId("desktop-bar-unlock").waitFor({ state: "hidden" });
    // Its display asleep as it locks (no frames), the lock panel covers the screen after 3 s: no Tap to control there, and Enter opens nothing.
    frames(false);
    await page.waitForTimeout(400);
    send({ ...hello, type: "status", locked: true });
    await page.getByTestId("desktop-lock").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("desktop-tap-hint").isVisible()).toBe(false);
    expect(await page.locator(".desktop-stage-wrap[data-tappable]").count()).toBe(0);
    // The screen's last frames went as it locked: nothing shows through the panel, not a broken image.
    const cleared = await page.locator("img.desktop-frame").evaluateAll(images => images.map(image => [image.getAttribute("src"), getComputedStyle(image).visibility]));
    expect([cleared.length > 0, cleared.filter(([src, visibility]) => src || visibility !== "hidden")]).toEqual([true, []]);
    await page.getByTestId("desktop-stage").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    expect(await page.getByTestId("desktop-page").getAttribute("data-mode")).toBe("watch");
    await shot(page, "cp14-lock-panel-390");
    frames(true);
    send({ ...hello, type: "status" });
    await page.context().close();
  }, true, simpleGates);
}, 180_000);

test("Computer page CP-15 (decision 0088) when the screen can't show, a plain line takes its place and says it's done on the computer: sharing off, Accessibility or Screen Recording missing, the app gone; offline, the Connection card comes first", async () => {
  await fixture(true, async ({ host, phone, mac, open, send, drop }) => {
    const mine = await open(mac, 1280, { hash: "#/computer", native: "macos" });
    await mine.getByTestId("desktop-turn-off").click();
    await mine.getByTestId("desktop-turn-off-dialog").getByTestId("dialog-confirm").click();
    await mine.getByTestId("desktop-turn-on").waitFor();
    const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true });
    const status = page.getByTestId("desktop-status");
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.startsWith("Screen sharing is off"), undefined, { timeout: 10_000 });
    expect(await status.innerText()).toBe("Screen sharing is off on this computer. Turn it on at the computer, on its Computer page.");
    expect([await visible(page, "desktop-stage"), await visible(page, "desktop-tap-hint"), await page.getByTestId("desktop-turn-on").count()]).toEqual([false, false, 0]);
    expect(await showsText(page, hostName)).toBe(false);
    await shot(page, "cp15-sharing-off-390");
    await mine.getByTestId("desktop-turn-on").click();
    await mine.getByTestId("desktop-turn-on-dialog").getByTestId("dialog-confirm").click();
    await mine.getByTestId("desktop-turn-off").waitFor();
    await page.getByTestId("desktop-retry").click();
    await live(page);
    expect(await status.isVisible()).toBe(false);

    send({ ...hello, type: "status", accessibility: false });
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.startsWith("To control it from here"), undefined, { timeout: 10_000 });
    expect(await status.innerText()).toBe("To control it from here, the computer needs Accessibility permission. On the computer, open OpenOx and allow it.");
    expect([await visible(page, "desktop-stage"), await visible(page, "desktop-tap-hint")]).toEqual([true, false]);
    expect(await page.getByTestId("desktop-stage").getAttribute("role")).toBe(null);
    await page.getByTestId("desktop-stage").tap();
    await page.waitForTimeout(400);
    expect(await page.getByTestId("desktop-page").getAttribute("data-mode")).toBe("watch");
    send({ ...hello, type: "status", screen: false });
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.startsWith("To show its screen"), undefined, { timeout: 10_000 });
    expect(await status.innerText()).toBe("To show its screen, the computer needs Screen Recording permission. On the computer, open OpenOx and allow it.");
    send({ ...hello, type: "status" });
    await live(page);

    // Offline: the Connection card is the first thing under the title, and a locked Mac's Unlock from here goes (it couldn't reach it).
    send({ ...hello, type: "status", locked: true });
    await page.getByTestId("desktop-bar-unlock").waitFor({ timeout: 10_000 });
    await page.context().setOffline(true);
    await page.evaluate(() => dispatchEvent(new Event("offline")));
    await page.locator('[data-testid="computer-connection"]:not([hidden])').waitFor({ timeout: 15_000 });
    const [connection, screen] = await tops(page, ["computer-connection", "computer-screen"]);
    expect(connection! < screen!).toBe(true);
    expect(await visible(page, "desktop-bar-unlock")).toBe(false);
    await shot(page, "cp15-offline-390");
    await page.context().setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event("online")));
    send({ ...hello, type: "status" });

    drop();
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.includes("OpenOx app is open on the computer"), undefined, { timeout: 15_000 });
    expect(host.computer!.desktop.bridge).toBe(false);
    await page.context().close();
    await mine.context().close();
  }, true, simpleGates);
}, 180_000);

test("Computer page CP-16 (decision 0088) a phone says the agent can't use the computer only while that's so, with the fix on the computer, and never shows the Host's switch", async () => {
  await fixture(true, async ({ host, phone, api, open, send }) => {
    await nameAgent(api);
    const notice = async (page: Page) => (await page.getByTestId("computer-agent-notice").count()) ? await page.getByTestId("computer-agent-notice").innerText() : null;
    const view = async () => {
      const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true });
      await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
      await page.waitForTimeout(600);
      return page;
    };
    await host.updateSettings({ computerUse: false });
    let page = await view();
    expect(await notice(page)).toBe("Juniper can't use this computer right now: “Let OpenOx use this Mac” is off. Turn it on at the computer, on its Computer page.");
    const [screen, status, advanced] = await tops(page, ["computer-screen", "computer-status", "computer-advanced"]);
    expect(screen! < status! && status! < advanced!).toBe(true);
    await shot(page, "cp16-agent-off-390");
    await page.context().close();
    await host.updateSettings({ computerUse: true });
    send({ ...hello, type: "status", accessibility: false });
    page = await view();
    expect(await notice(page)).toBe("Juniper can't click or type on this computer yet: it needs Accessibility permission. On the computer, open OpenOx and allow it.");
    await page.context().close();
    send({ ...hello, type: "status" });
    page = await view();
    expect(await notice(page)).toBe(null);
    expect(await visible(page, "computer-status")).toBe(false);
    expect([await page.getByTestId("computer-agent").count(), await page.getByTestId("connection-computer-use-switch").count()]).toEqual([0, 0]);
    await page.context().close();
  }, true, simpleGates);
}, 180_000);

test("Computer page CP-17 (decision 0088) a phone says in one line whether the agent keeps working while you're away; what stops it has How to fix, which opens Advanced at the checklist", async () => {
  await fixture(true, async ({ phone, api, open, send }) => {
    await nameAgent(api);
    const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true });
    await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
    await page.waitForTimeout(600);
    expect(await visible(page, "computer-away-line")).toBe(false);
    const line = page.getByTestId("computer-away-line");
    const ready = { type: "readiness", laptop: false, onPower: true, lid: null, externalDisplays: 1, loginItem: "enabled", autoStart: true, keepAwakeHeld: true };
    send(ready);
    await line.getByText("Juniper pauses when the computer sleeps.").waitFor({ timeout: 10_000 });
    await shot(page, "cp17-pauses-390");
    await page.getByTestId("computer-away-fix").click();
    expect(await page.getByTestId("computer-advanced-toggle").getAttribute("aria-expanded")).toBe("true");
    await page.getByTestId("computer-advanced-body").getByTestId("computer-always-on").waitFor();
    expect(await page.getByTestId("computer-always-on").isVisible()).toBe(true);
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    await line.getByText("Juniper keeps working while you're away.").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("computer-away-fix").count()).toBe(0);
    send({ ...ready, loginItem: "notRegistered" });
    await line.getByText("Juniper stops if the computer restarts.").waitFor({ timeout: 10_000 });
    await page.getByTestId("computer-away-fix").waitFor();
    await page.context().close();
  }, true, simpleGates);
}, 120_000);

test("Computer page CP-18 (decision 0088) Advanced on a phone: the computer's name and where things are kept, the address with Copy, Keep awake, the checklist and the devices with Pair and Revoke; closing hides them", async () => {
  await fixture(true, async ({ phone, pair, api, open }) => {
    await nameAgent(api);
    const laptop = await pair("QA laptop");
    // Chinese first (it only reads), then English uses each part, Revoke last.
    for (const [language, dark] of [["zh", true], ["en", false]] as const) {
      const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true, language, dark });
      await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
      await page.getByTestId("computer-advanced-toggle").click();
      const body = page.getByTestId("computer-advanced-body");
      await body.getByTestId("computer-about").waitFor();
      const en = language === "en";
      expect(await lines(page, "computer-about")).toEqual(en ? ["Computer name", hostName, "Your chats, files and memory are kept on it."]
        : ["电脑名称", hostName, "你的聊天、文件和记忆都保存在它上面。"]);
      expect(await body.locator(".computer-access-label").innerText()).toBe(en ? "Address this device uses" : "这台设备使用的地址");
      expect(await body.getByTestId("computer-address").locator("code").innerText()).toBe(new URL(phoneAddress).host);
      expect(await body.getByTestId("computer-anywhere").isVisible()).toBe(true);
      await body.getByTestId("computer-devices").waitFor();
      await body.getByTestId(`computer-device-${laptop.id}`).waitFor();
      // The checklist's words point at the computer, not at this phone.
      expect(await body.getByTestId("computer-always-on").innerText()).toContain(en ? "Open the OpenOx app on the computer to check." : "在那台电脑上打开 OpenOx App 才能检查。");
      await page.waitForTimeout(500);
      await shot(page, `cp18-advanced-390-${language}${dark ? "-dark" : ""}`, 1700);
      if (en) {
        await body.getByTestId("computer-address-copy").click();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(phoneAddress);
        const keep = body.getByTestId("computer-keep-awake");
        await keep.waitFor();
        const before = await keep.isChecked();
        await keep.click();
        await page.waitForFunction(before => (document.querySelector('[data-testid="computer-keep-awake"]') as HTMLInputElement | null)?.checked === !before, before, { timeout: 10_000 });
        await body.getByTestId("computer-pair").click();
        await page.getByTestId("pairing-dialog").waitFor();
        await page.keyboard.press("Escape");
        await page.getByTestId("pairing-dialog").waitFor({ state: "detached" });
        await body.getByTestId(`computer-revoke-${laptop.id}`).click();
        await page.getByTestId("computer-revoke-dialog").getByTestId("dialog-confirm").click();
        await body.getByTestId(`computer-device-${laptop.id}`).waitFor({ state: "detached" });
        await page.getByTestId("computer-advanced-toggle").click();
        expect([await body.isVisible(), await page.getByTestId("computer-advanced-toggle").getAttribute("aria-expanded")]).toEqual([false, "false"]);
      }
      await page.context().close();
    }
  }, true, simpleGates);
}, 180_000);

test("Computer page CP-19 (decision 0088) on the Host computer: one line naming the agent, Screen sharing first, then Let OpenOx use this Mac and While you're away; Advanced holds This Mac, the address phones use and the devices (EN light, ZH dark)", async () => {
  await fixture(true, async ({ mac, api, open }) => {
    await nameAgent(api);
    for (const [language, dark] of [["en", false], ["zh", true]] as const) {
      const page = await open(mac, 1280, { hash: "#/computer", native: "macos", language, dark });
      await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
      await page.getByTestId("computer-agent-chip").waitFor();
      const en = language === "en";
      expect(await says(page, "computer-subtitle", en ? "Juniper works on this Mac." : "Juniper 在这台 Mac 上工作。")).toBe(en ? "Juniper works on this Mac." : "Juniper 在这台 Mac 上工作。");
      expect(await page.getByTestId("computer-screen").getAttribute("data-view")).toBe("host");
      const [screen, agent, advanced] = await tops(page, ["computer-screen", "computer-agent", "computer-advanced"]);
      expect(screen! < agent! && agent! < advanced!).toBe(true);
      expect(await page.locator('[data-testid="computer-screen"] .computer-card-heading h2').innerText()).toBe(en ? "Screen sharing" : "屏幕共享");
      expect([await visible(page, "desktop-turn-off"), await visible(page, "connection-computer-use-switch")]).toEqual([true, true]);
      expect([await visible(page, "computer-overview"), await visible(page, "computer-devices"), await visible(page, "desktop-tap-hint")]).toEqual([false, false, false]);
      expect(await page.getByTestId("computer-always-on").innerText()).toContain(en ? "Open the OpenOx app on this computer to check." : "在这台电脑上打开 OpenOx App 才能检查。");
      const [, , away, keep] = await tops(page, ["computer-screen", "computer-agent", "computer-always-on", "computer-keep-awake-row"]);
      expect(agent! < away! && away! < keep! && keep! < advanced!).toBe(true);
      await shot(page, `cp19-mac-1280-${language}${dark ? "-dark" : ""}`, 1300);
      await page.getByTestId("computer-advanced-toggle").click();
      const body = page.getByTestId("computer-advanced-body");
      await body.getByTestId("computer-about").waitFor();
      expect(await lines(page, "computer-about")).toEqual(en ? ["This Mac", hostName, "OpenOx runs on this Mac. Your chats, files and memory are kept here."]
        : ["这台 Mac", hostName, "OpenOx 在这台 Mac 上运行，你的聊天、文件和记忆都保存在这里。"]);
      expect(await body.locator(".computer-access-label").innerText()).toBe(en ? "Address phones use" : "手机使用的地址");
      expect(await body.getByTestId("computer-devices").isVisible()).toBe(true);
      await shot(page, `cp19-mac-advanced-1280-${language}${dark ? "-dark" : ""}`, 1700);
      await page.context().close();
    }
  }, true, simpleGates);
}, 180_000);

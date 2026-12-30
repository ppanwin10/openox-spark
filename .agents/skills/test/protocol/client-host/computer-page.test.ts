import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { withoutChat } from "./fixtures/agent-turns";
import { duplex, hear, simulatedSpeech, tracks } from "./fixtures/model-browser";
import { workspaceCaller } from "./fixtures/workspace-caller";
import type { Browser, Locator, Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./fixtures/one-browser";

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
type ChartJourney = { request: string; correction: string; writes: string[]; nextCorrections: number[]; editor?: Page;
  fieldTrial?: { requests: number; receipts: string[] } };
type Prompt = { id: string; prompt: string; options: string[] };
type View = { busy: boolean; error?: string | null; pendingPrompt?: Prompt; messages: { role: string; content: unknown }[] };
type Paired = { id: string; cookie: string };
type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; /** The iPhone or Mac app's bridge. */ native?: "ios" | "macos"; touch?: boolean;
  /** The page's event streams are kept in `window.streams`, so a test can make one fail. */ streams?: boolean;
  /** The agent's identity is read only once this settles. */ hold?: Promise<void> };
type Fixture = { host: Host; origin: string; browser: Browser; mac: string; phone: Paired;
  api(path: string, method?: string, body?: unknown): Promise<Response>; as(cookie: string, path: string, method?: string, body?: unknown): Promise<Response>;
  pair(name: string): Promise<Paired>; open(cookie: string | null, width: number, options?: OpenOptions): Promise<Page>; send(message: object): void;
  /** The Mac app's bridge goes away. */ drop(): void;
  /** The Mac app's frames stop (a display asleep), or come again. */ frames(on: boolean): void;
  changePicture(): void;
  commands(): string[];
  /** The Mac app holds its answers to an operation until released (the agent stays in the middle of a step). */ hold(op: string): () => void;
  /** The input events the Mac app was sent so far. */ inputs(): { type: string; kind?: string; held?: string[] }[];
  /** The model thinks in the next turn a card's answer starts until released, as a real one takes a while before its first step. */ holdThinking(): () => void;
  /** Answers each card; `null` when the test answered it some other way (a button on a page). */
  chat(id: number, calls: Call[], answer: (prompt: Prompt) => Promise<string | null>): Promise<string[]> };

const plain = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("") : JSON.stringify(content ?? "");
const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name: `ox_computer_${name}`, arguments: { purpose: `Computer ${name}`, ...args } });
const framed = (id: number, jpeg: Uint8Array) => {
  const bytes = new Uint8Array(4 + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, id);
  bytes.set(jpeg, 4);
  return bytes;
};
/** What the stand-in Mac app answers the agent's steps as (QA Vault's unlock window, unless a test says otherwise). */
const vaultWindow = { app: vault, title: "Unlock", elements: [{ id: "v1", role: "AXSecureTextField", label: "Master key", secure: true, x: 0.3, y: 0.4, width: 0.4, height: 0.04 }] };
let stepWindow: { app: typeof vault; title: string; elements: Record<string, unknown>[] } = vaultWindow;
const answerStep = (command: { op: string }) => command.op === "observe"
  ? { ok: true, data: { app: stepWindow.app, window: { title: stepWindow.title }, display: { width: 1280, height: 800 }, truncated: false, elements: stepWindow.elements } }
  : { ok: true, data: { app: stepWindow.app, window: { title: stepWindow.title } } };

async function fixture(gate: boolean, work: (fixture: Fixture) => Promise<void>, remote = true, extra: Record<string, string> = {}, chart?: ChartJourney) {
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
  let thinking: Promise<void> | undefined;
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
    if (extra.OPENOX_TALK_GUIDE === "1" && extra.OPENOX_COMPUTER_PLANS !== "1" && body.tools?.some(tool => tool.function.name === "ox_computer_plan"))
      throw new Error("Watch-only guidance offered planned input");
    const index = body.messages.findLastIndex(message => message.role === "user" && withoutChat(plain(message.content)).includes(chart?.request ?? "SCRIPT:"));
    const script = JSON.parse(Buffer.from(/SCRIPT:([A-Za-z0-9+/=]+)/.exec(withoutChat(plain(body.messages[index]?.content)))?.[1] ?? "", "base64").toString() || "{}") as { nonce?: string; calls?: Call[] };
    const results = body.messages.slice(index + 1).filter(message => message.role === "tool").map(message => plain(message.content));
    // With OPENOX_NONBLOCKING_HANDOFFS a card left waiting ends the turn, as its note asks; the turn its answer starts goes on with the script.
    const last = body.messages.at(-1);
    if (thinking && (last?.role === "user" && plain(last.content).includes("<user_interaction>") ||
      extra.OPENOX_TALK_GUIDE === "1" && results.length === 2)) await thinking;
    if (last?.role === "tool" && plain(last.content).includes('"awaiting_user"'))
      return new Response(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: `WAITING ${script.nonce}` }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } });
    let next = script.calls?.[results.length];
    if (chart?.fieldTrial) {
      chart.fieldTrial.requests++;
      chart.fieldTrial.receipts.push(...results);
      if (!results.length && body.tools?.some(tool => tool.function.name === "ox_computer_fill"))
        next = call("fill", { purpose: "Move the chart legend", bundleID: "com.example.chart", windowTitle: "Quarterly", field: "Legend position", text: "Right",
          ...extra.OPENOX_COMPUTER_FIELD_RECEIPTS === "1" ? { receiptOnly: true } : {} });
    } else if (chart) {
      const corrections = body.messages.slice(index + 1).filter(message => message.role === "user" && plain(message.content).includes(chart.correction));
      if (results.length === 1) chart.nextCorrections.push(corrections.length);
      const text = corrections.length ? "Right" : "Left";
      const first: { elements?: { id: string }[]; observation?: string } | undefined = results[0] ? JSON.parse(results[0]) : undefined;
      const focus = first?.elements?.[0]?.id;
      next = (extra.OPENOX_COMPUTER_PLANS === "1"
        ? [look, call("plan", { version: 1, observation: first?.observation, steps: [{ focus }, { type: text }] })]
        : [look, call("act", { action: "click", target: { element: focus } }), call("act", { action: "type", text })])[results.length];
    }
    const delta = next ? { tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }] }
      : { content: chart ? "I checked the chart." : `RESULT ${script.nonce} ${JSON.stringify(results)}` };
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, next ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const engine = process.env.OX_ENGINE === "webkit" ? engines.webkit : engines.chromium;
  const browser = await oneBrowser(engine);
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined, socket: WebSocket | undefined, streaming: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  try {
    const painter = await browser.newPage();
    const picture = async (label: string, color: string, width: number, height: number) => {
      await painter.setViewportSize({ width, height });
      await painter.setContent(`<body style="margin:0;background:${color};color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">${label}</body>`);
      return await painter.screenshot({ type: "jpeg", quality: 70 });
    };
    const editor = `<main style="font:22px system-ui;position:absolute;inset:0;background:#f4f1eb;color:#22372e;padding:32px">
      <strong>Quarterly</strong><div style="position:absolute;bottom:20%;right:8%;display:flex;align-items:flex-end;gap:12px">
      ${[95, 180, 120].map(height => `<div style="background:#227658;width:36px;height:${height}px"></div>`).join("")}</div>
      <label for="legend" style="position:absolute;left:30%;top:34%">Legend position</label>
      <input id="legend" value="Right" style="box-sizing:border-box;position:absolute;left:30%;top:45%;width:30%;height:10%;font:22px system-ui">
      </main>`;
    const pictures = new Map([[monitor, await picture("QA Monitor", "#2d5d8c", 960, 600)],
      [1, await picture(chart || extra.OPENOX_TALK_GUIDE === "1" ? editor : "Built-in", "#2f7d55", 640, 400)]]);
    if (chart) {
      chart.editor = painter;
      await painter.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>("#legend")!;
        input.value = "";
        const legend = document.createElement("strong");
        legend.id = "series";
        legend.textContent = "Series A";
        legend.style.cssText = "position:absolute;bottom:16px;left:24px";
        input.addEventListener("input", () => {
          if (input.value === "Right") { legend.style.left = "auto"; legend.style.right = "24px"; }
        });
        input.after(legend);
      });
      pictures.set(1, await painter.screenshot({ type: "jpeg" }));
    } else await painter.close();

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
    const as = (cookie: string, path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { origin, cookie, ...body === undefined ? {} : { "content-type": "application/json" } }, ...body === undefined ? {} : { body: JSON.stringify(body) } });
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
    const messages: { type: string; id?: string; op?: string; action?: string; element?: string; text?: string; checkVisibility?: boolean; on?: boolean; displays?: { id: number }[]; event?: { type: string; kind?: string; held?: string[] } }[] = [];
    let outline = 0;
    const holds = new Map<string, (() => void)[]>();
    bridge.addEventListener("message", event => {
      const message = JSON.parse(String(event.data)) as (typeof messages)[number];
      messages.push(message);
      if (message.type !== "command") return;
      const reply = async () => {
        if (chart) {
          const field = painter.locator("#legend");
          if (message.op === "observe") outline++;
          else if (message.op === "act" && message.action === "click" && message.element === `field${outline}`) await field.focus();
          else if (message.op === "act" && message.action === "type" && message.text && await field.evaluate(node => node === document.activeElement)) {
            chart.writes.push(message.text);
            await painter.keyboard.insertText(message.text);
            pictures.set(1, await painter.screenshot({ type: "jpeg" }));
          } else { bridge.send(JSON.stringify({ type: "result", id: message.id, ok: false, error: "element_gone" })); return; }
          const app = { name: "Chart editor", bundleID: "com.example.chart", pid: 131 };
          const control = { id: `field${outline}`, controlID: "legend", label: "Legend position", role: "AXTextField", enabled: true,
            ...message.checkVisibility ? { visible: await field.evaluate(node => {
              const box = node.getBoundingClientRect();
              return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
            }) } : {},
            focused: await field.evaluate(node => node === document.activeElement), value: await field.inputValue(), x: .3, y: .45, width: .3, height: .1 };
          bridge.send(JSON.stringify({ type: "result", id: message.id, ok: true, data: { app, window: { title: "Quarterly" }, windowID: "chart",
            display: hello.display, truncated: false, elements: [control], focused: control.focused ? { ...control, pid: app.pid } : null } }));
          return;
        }
        const answer = answerStep({ op: message.op ?? "" });
        bridge.send(JSON.stringify({ type: "result", id: message.id, ...answer,
          ...extra.OPENOX_TALK_GUIDE === "1" ? { data: { ...answer.data, windowID: "chart-window" } } : {} }));
      };
      const held = holds.get(message.op ?? "");
      if (held) held.push(reply); else reply();
    });
    await new Promise<void>((resolve, reject) => { bridge.addEventListener("open", () => resolve()); bridge.addEventListener("error", () => reject(new Error("bridge refused"))); });
    bridge.send(JSON.stringify({ ...hello, ...chart || extra.OPENOX_TALK_GUIDE === "1" ? { checkedPlan: 1 } : {} }));
    let framing = true;
    streaming = setInterval(() => {
      const capture = messages.filter(message => message.type === "capture").at(-1);
      if (framing && capture?.on) for (const { id } of capture.displays ?? []) bridge.send(framed(id, pictures.get(id)!));
    }, 150);
    for (let tries = 0; tries < 80 && !(opened.computer?.desktop.bridge && opened.computer.desktop.screen); tries++) await Bun.sleep(25);

    const open = async (cookie: string | null, width: number, options: OpenOptions = {}) => {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", hasTouch: options.touch, isMobile: options.touch,
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light",
        permissions: engine === engines.chromium ? ["clipboard-read", "clipboard-write"] : [],
        ...chart && shots && width === 390 && process.env.OPENOX_APP_SHELL_CAPTURE === "motion"
          ? { recordVideo: { dir: join(shots, "motion"), size: { width, height: 844 } } } : {} });
      if (cookie) {
        const [name, ...value] = cookie.split("=");
        await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      }
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
      await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
      if (options.native) await context.addInitScript(platform => {
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform, version: "0.1.0", showHosts() {}, fullControl() {}, haptic() {}, edgeToEdge() {},
          probe: () => Promise.resolve(null) }), writable: false, configurable: false });
      }, options.native);
      if (options.streams) await context.addInitScript(() => {
        const Native = EventSource, streams: EventSource[] = [];
        Object.assign(window, { streams, EventSource: class extends Native { constructor(url: string | URL, init?: EventSourceInit) { super(url, init); streams.push(this); } } });
      });
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const hold = options.hold;
      if (hold) await page.route("**/api/identity", async route => { await hold; await route.continue().catch(() => {}); });
      await page.goto(`${origin}/${options.hash ?? "#/main"}`);
      return page;
    };
    const chat = async (id: number, calls: Call[], answer: (prompt: Prompt) => Promise<string | null>) => {
      const nonce = crypto.randomUUID().slice(0, 8), script = Buffer.from(JSON.stringify({ nonce, calls })).toString("base64");
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text: `SCRIPT:${script}`,
        ...extra.OPENOX_VOICE_STEER === "1" ? {} : { requestId: crypto.randomUUID() } })).status).toBe(202);
      const seen = new Set<string>();
      for (const deadline = Date.now() + 90_000; Date.now() < deadline; await Bun.sleep(40)) {
        if (closed) return [];
        const view = await (await api(`/api/conversations/${id}`)).json() as View;
        if (closed) return [];
        const pending = view.pendingPrompt;
        if (pending && !seen.has(pending.id)) {
          seen.add(pending.id);
          const reply = await answer(pending);
          if (reply !== null) expect((await api(`/api/conversations/${id}/respond`, "POST", { promptId: pending.id, answer: reply })).status).toBe(200);
        } else if (!view.busy && !pending) {
          const reply = plain(view.messages.at(-1)?.content);
          if (reply.startsWith(`RESULT ${nonce} `)) return JSON.parse(reply.slice(`RESULT ${nonce} `.length)) as string[];
          if (view.error) throw new Error(`The turn failed: ${view.error}`);
        }
      }
      throw new Error("The chat turn did not finish");
    };
    await work({ host, origin, browser, mac, phone, api, as, pair, open, chat, send: message => bridge.send(JSON.stringify(message)), drop: () => { clearInterval(streaming); bridge.close(); },
      frames: on => { framing = on; }, inputs: () => messages.flatMap(message => message.type === "input" && message.event ? [message.event] : []),
      changePicture: () => bridge.send(framed(1, pictures.get(monitor)!)),
      commands: () => messages.flatMap(message => message.type === "command" && message.op ? [message.op] : []),
      holdThinking: () => { let done!: () => void; thinking = new Promise(resolve => { done = resolve; }); return () => { thinking = undefined; done(); }; },
      hold: op => { const queue: (() => void)[] = []; holds.set(op, queue); return () => { holds.delete(op); for (const reply of queue.splice(0)) reply(); }; } });
  } finally {
    closed = true;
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
const webkit = (page: Page) => page.context().browser()?.browserType().name() === "webkit";
const copyAddress = async (page: Page, button: Locator) => {
  if (!webkit(page)) {
    await button.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(phoneAddress);
    return;
  }
  const receipt = await page.evaluateHandle(() => {
    const clipboard = navigator.clipboard, write = clipboard.writeText;
    const result: { written?: Promise<string> } = {};
    clipboard.writeText = text => {
      clipboard.writeText = write;
      const pending = write.call(clipboard, text);
      result.written = pending.then(() => text);
      return pending;
    };
    return result;
  });
  try {
    await button.click();
    expect(await receipt.evaluate(result => result.written)).toBe(phoneAddress);
  } finally { await receipt.dispose(); }
};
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
    await copyAddress(page, page.getByTestId("computer-address-copy"));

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
/** Decision 0304: a chat lists its steps only once the person wants to see them. */
const showSteps = (api: Fixture["api"]) => api("/api/settings/show-activity", "PUT", { enabled: true });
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
    const asked: number[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname === "/api/settings/connections") asked.push(Date.now()); });
    await page.evaluate(() => { location.hash = "#/computer"; });
    await page.getByTestId("computer-error").waitFor({ timeout: 15_000 });
    // Decision 0105 (2a): with the change log, the page's first stream reads again what went unanswered; it's checked once its reads have settled.
    await until(() => asked.length > 0 && Date.now() - asked.at(-1)! > 1_000, "its reads settled");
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
        if (webkit(page)) {
          for (const type of ["pointerdown", "pointerup"]) for (const pointerId of [1, 2])
            await stage.dispatchEvent(type, { pointerType: "touch", pointerId, isPrimary: pointerId === 1, button: 0, clientX: x + (pointerId - 1) * 60, clientY: y });
        } else {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }, { x: x + 60, y }] });
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        }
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

test("Computer page FH-15 (decision 0305) that it is connecting, locked or used by the agent stands on the screen itself, which doesn't move for it; without a screen the line stands in the page", async () => {
  await fixture(true, async ({ phone, api, open, chat, send, frames, drop }) => {
    await nameAgent(api);
    const id = ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
    expect((await api(`/api/conversations/${id}`, "PATCH", { title: "Unlock the vault" })).status).toBe(200);
    const boxes = (page: Page) => page.evaluate(() => {
      const box = (id: string) => { const node = document.querySelector<HTMLElement>(`[data-testid="${id}"]`), at = node?.getBoundingClientRect(); return at?.height ? { left: at.left, top: Math.round(at.top), right: at.right, bottom: Math.round(at.bottom) } : null; };
      return { screen: box("desktop-stage")!, status: box("desktop-status"), agent: box("computer-agent-now"), hint: box("desktop-tap-hint"), after: box("computer-advanced")!.top };
    });
    type Boxes = Awaited<ReturnType<typeof boxes>>;
    const on = (line: Boxes["status"], { screen }: Boxes) => !!line && line.top >= screen.top && line.bottom <= screen.bottom && line.left >= screen.left && line.right <= screen.right;
    for (const [language, dark] of [["zh", false], ["en", true]] as const) {
      frames(false);
      const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true, language, dark });
      await page.getByTestId("desktop-stage").waitFor();
      const connecting = language === "zh" ? "正在连接屏幕…" : "Connecting to the screen…";
      expect(await says(page, "desktop-status", connecting)).toBe(connecting);
      await page.locator('[data-testid="computer-advanced"]:not([hidden])').waitFor();
      await page.waitForTimeout(500);
      const waiting = await boxes(page);
      expect({ language, on: on(waiting.status, waiting) }).toEqual({ language, on: true });
      await shot(page, `fh15-connecting-${language}${dark ? "-dark" : ""}`);
      frames(true); await live(page); await page.waitForTimeout(400);
      const shown = await boxes(page);
      expect({ language, status: shown.status, screen: shown.screen, after: shown.after }).toEqual({ language, status: null, screen: waiting.screen, after: waiting.after });
      let checked = false;
      await chat(id, [call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false }), call("act", { action: "type", target: { element: "v1" }, text: "x" })], async () => {
        await page.getByTestId("computer-agent-now").waitFor(); await page.waitForTimeout(400);
        const working = await boxes(page);
        expect({ language, on: on(working.agent, working), clear: working.agent!.bottom < working.hint!.top, screen: working.screen, after: working.after }).toEqual({ language, on: true, clear: true, screen: waiting.screen, after: waiting.after });
        await shot(page, `fh15-agent-${language}${dark ? "-dark" : ""}`);
        // Its button works; a tap on the words beside it goes to the screen, as anywhere on it.
        const hits = await page.evaluate(() => { const line = document.querySelector<HTMLElement>('[data-testid="computer-agent-now"]')!, words = line.querySelector("span")!.getBoundingClientRect(), button = line.querySelector("button")!.getBoundingClientRect();
          const at = (box: DOMRect) => document.elementFromPoint(box.left + 8, box.top + box.height / 2); return [!!at(words)?.closest('[data-testid="desktop-stage"]'), !!at(button)?.closest('[data-testid="computer-agent-now-activity"]')]; });
        expect(hits).toEqual([true, true]);
        checked = true;
        return "Done";
      });
      expect(checked).toBe(true);
      await page.getByTestId("computer-agent-now").waitFor({ state: "hidden" });
      send({ ...hello, type: "status", locked: true });
      await page.waitForFunction(text => document.querySelector<HTMLElement>('[data-testid="desktop-status"]')?.innerText.includes(text), language === "zh" ? "锁" : "locked", { timeout: 10_000 });
      await page.waitForTimeout(400);
      const shut = await boxes(page);
      // A locked screen is taller, for the field to unlock it (decision 0059).
      expect({ language, on: on(shut.status, shut), top: shut.screen.top }).toEqual({ language, on: true, top: waiting.screen.top });
      await shot(page, `fh15-locked-${language}${dark ? "-dark" : ""}`);
      send({ ...hello, type: "status" });
      await page.getByTestId("desktop-status").waitFor({ state: "hidden" });
      // The computer's app is gone: there's no screen to stand on, and what helps stands below the line again.
      if (language === "en") {
        drop();
        await page.getByTestId("desktop-stage").waitFor({ state: "hidden", timeout: 10_000 });
        await page.getByTestId("desktop-status").waitFor();
        expect(await page.getByTestId("desktop-status").evaluate(node => [!!node.closest(".desktop-over"), node.nextElementSibling?.getAttribute("data-testid")])).toEqual([false, "desktop-actions"]);
        await page.getByTestId("desktop-retry").waitFor();
      }
      await page.context().close();
    }
  }, true, { ...simpleGates, OPENOX_SAFE_SPACE: "1", OPENOX_UI_POLISH: "1" });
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
        await copyAddress(page, body.getByTestId("computer-address-copy"));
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

// Decision 0092 (TO-01–TO-11): taking over the computer from the agent, and the chat's computer icon, with the owner's gates.
// The owner's Host hands cards back without blocking the turn (decision 0076); the blocking way is checked too.
const takeOverGates = { ...simpleGates, OPENOX_COMPUTER_TAKE_OVER: "1", OPENOX_NONBLOCKING_HANDOFFS: "1" };
const talkGates = { ...takeOverGates, OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1",
  OPENOX_PROVIDER_SIGNIN: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_ROUTE_PIN: "1",
  OPENOX_VOICE_STEER: "1", OPENOX_VOICE_INPUT: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_FULL_COPY: "1", OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" };
const watchGates = { ...talkGates, OPENOX_LOCAL_SPEECH: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_NATIVE_WATCH_TALK: "1" };
const webCallGates = { ...watchGates, OPENOX_LIVE_TALK: "1", OPENOX_WEB_WATCH_TALK: "1" };
const screenStreams = (page: Page) => page.evaluate(() =>
  (Reflect.get(window, "streams") as EventSource[]).filter(s => s.url.includes("/screen/stream")).length);
const actionContrast = (button: Locator) => button.evaluate(element => {
  const style = getComputedStyle(element);
  const luminance = (color: string) => color.match(/\d+/g)!.slice(0, 3).map(Number).reduce((sum, value, i) =>
    sum + [.2126, .7152, .0722][i]! * (value <= 10 ? value / 3294.6 : ((value / 255 + .055) / 1.055) ** 2.4), 0);
  const text = luminance(style.color), background = luminance(style.backgroundColor);
  return (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
});

test("VT-19g a speech-only watch follows neither a replacement stream nor a changed display", async () => {
  await fixture(true, async ({ host, api, as, phone, open, hold, chat, inputs, send }) => {
    const id = await titled(api, "Quarterly"), page = await open(phone.cookie, 1280);
    const release = hold("observe");
    const run = chat(id, [look], async () => { throw Error("Unexpected card"); });
    const watch = () => page.evaluate(() => new Promise<{ viewer?: string; watchTalk?: { chat: number; task: string; viewer: string } }>((resolve, reject) => {
      const source = new EventSource("/api/computer/screen/stream?talk=bound");
      const timer = setTimeout(() => reject(Error("Missing watch status")), 5000);
      source.addEventListener("status", (event: MessageEvent) => { clearTimeout(timer); resolve(JSON.parse(event.data)); }, { once: true });
    }));
    try {
      await until(async () => (await agentOf(api))?.state === "working" && !!host.queueTarget(id), "running chart");
      const { summary, queueTarget } = await (await as(phone.cookie, `/api/conversations/${id}`)).json() as { summary: { model: object }; queueTarget: string };
      process.env.OPENOX_WEB_WATCH_TALK = "0";
      expect((await watch()).watchTalk).toBeUndefined();
      process.env.OPENOX_WEB_WATCH_TALK = "1";
      const original = await watch();
      expect(original.viewer).toBeUndefined();
      expect(original.watchTalk).toMatchObject({ chat: id, task: queueTarget });
      const start = (viewer: string) => page.evaluate(async ({ viewer, body }) => {
        const response = await fetch("/api/talk", { method: "POST", headers: {
          "content-type": "application/json", "x-openox-viewer": viewer, "x-openox-locked": "false" }, body: JSON.stringify(body) });
        return { status: response.status, data: await response.json() as { id: string; watched: boolean } };
      }, { viewer, body: { version: 6, chat: id, expectedModel: summary.model, task: queueTarget } });
      const first = original.watchTalk!.viewer;
      expect(await page.evaluate(async viewer => (await fetch("/api/computer/screen/control", {
        method: "PUT", headers: { "content-type": "application/json", "x-openox-viewer": viewer, "x-openox-locked": "false" },
        body: JSON.stringify({ on: true }),
      })).status, first)).toBe(409);
      const initial = await start(first);
      expect(initial.status).toBe(201);
      expect(initial.data.watched).toBe(true);
      const next = (await watch()).watchTalk!.viewer;
      expect(next).not.toBe(first);
      const status = async (turn: string) => (await as(phone.cookie, `/api/talk/${turn}`)).json();
      expect(await status(initial.data.id)).toMatchObject({ state: "review" });
      expect((await start(first)).status).toBe(409);
      const replacement = await start(next);
      expect(replacement.status).toBe(201);
      send({ ...hello, type: "status", displays: [displays[0]] });
      await until(async () => (await (await api("/api/computer")).json() as { displays: unknown[] }).displays.length === 1, "new display layout");
      expect(await status(replacement.data.id)).toMatchObject({ state: "review" });
      expect((await start(next)).status).toBe(409);
      expect(inputs()).toEqual([]);
    } finally { release(); await run; await page.context().close(); }
  }, true, webCallGates);
}, 85_000);

test("VT-16g the paired viewer asks about a different same-title chat, then steers its chart once", async () => {
  const chart: ChartJourney = { request: "Put the legend on the left.", correction: "Keep the bars. Put the legend on the right.", writes: [], nextCorrections: [] };
  await fixture(true, async ({ host, api, phone, mac, open, commands, hold, inputs }) => {
    const other = await titled(api, "Quarterly"), actual = await titled(api, "Quarterly");
    const author = await open(mac, 1200, { hash: `#/c/${actual}` });
    const release = hold("observe");
    const page = await open(phone.cookie, 375, { hash: `#/c/${other}`, touch: true, dark: true, language: "zh" });
    const editor = chart.editor!, turns: number[] = [];
    let streams = 0, phrases = 0;
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/screen/stream")) streams++;
      if (request.method() !== "POST") return;
      if (path === "/api/talk") turns.push(request.postDataJSON().version);
      if (/^\/api\/talk\/[^/]+$/.test(path)) phrases++;
    });
    try {
      await author.getByTestId("composer-input").fill(chart.request);
      await author.getByTestId("send").click();
      await until(() => commands().length === 1 && !!host.queueTarget(actual), "original chart task");
      await page.bringToFront();
      await duplex(page);
      await page.getByTestId("composer-input").fill("Typed on a different chat");
      await page.getByTestId("app-computer").tap();
      await live(page);
      await page.getByTestId("viewer-talk").tap();
      await page.locator('.talk-strip[data-state]').waitFor();
      const strip = page.getByTestId("talk-strip");
      expect(await strip.getAttribute("data-state")).toBe("confirm");
      expect(await strip.innerText()).toContain("Quarterly");
      expect(turns).toEqual([]);
      expect(await tracks(page)).toBe(0);
      await shot(page, "watch-choose-zh");
      expect(await actionContrast(page.getByTestId("talk-use-task"))).toBeGreaterThanOrEqual(4.5);
      await page.getByTestId("talk-cancel").tap();
      await page.getByTestId("viewer-talk").tap();
      await page.getByTestId("talk-use-task").tap();
      await page.getByTestId("talk-start").waitFor();
      expect(await strip.getAttribute("data-chat")).toBe(String(actual));
      expect(await strip.innerText()).toContain("自动发送");
      expect(await page.getByTestId("talk-stop-task").isVisible()).toBe(false);
      expect(await tracks(page)).toBe(0);
      await shot(page, "watch-ready-zh");
      const before = streams;
      await page.getByTestId("talk-handsfree").tap();
      const mute = page.getByTestId("talk-mute"), end = page.getByTestId("talk-end");
      await mute.waitFor();
      const positions = async () => Promise.all([mute, end].map(control => control.boundingBox()));
      const buttons = await positions();
      await hear(page, "现在的图例应当放在右边。".repeat(15), false);
      await strip.filter({ hasText: "图例" }).waitFor();
      expect(await positions()).toEqual(buttons);
      expect(await tracks(page)).toBe(1);
      expect(phrases).toBe(0);
      await shot(page, "watch-listening-zh");
      await page.getByTestId("desktop-stage").tap();
      await page.getByTestId("control-agent-hint").waitFor();
      expect(await positions()).toEqual(buttons);
      await page.evaluate(text => { const audio = Reflect.get(window, "__duplex"); audio.words(text, true, .99); audio.finish(); }, chart.correction);
      await page.getByTestId("talk-withdraw").waitFor();
      expect(await modeOf(page)).toBe("watching");
      expect(turns).toEqual([4, 6]);
      expect(phrases).toBe(1);
      expect(streams).toBe(before);
      expect(chart.writes).toEqual([]);
      await shot(page, "watch-waiting-zh");
      release();
      await until(() => !host.profile.busy(actual), "chart updated");
      expect(chart.nextCorrections).toEqual([1]);
      expect(chart.writes).toEqual(["Right"]);
      expect((await editor.locator("#series").boundingBox())!.x).toBeGreaterThan(480);
      expect(await editor.locator("main > div > div").evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().height))).toEqual([95, 180, 120]);
      await until(async () => await tracks(page) === 0, "capture released after the watch ends");
      expect(inputs()).toEqual([]);
      await shot(editor, "watch-effect");
      await endControl(page);
      await page.getByTestId("composer-input").waitFor();
      expect(await hash(page)).toBe(`#/c/${other}`);
      expect(await page.getByTestId("composer-input").inputValue()).toBe("Typed on a different chat");
      expect(phrases).toBe(1);
    } finally {
      release();
      await until(() => !host.profile.busy(actual), "chart task settled");
      await Promise.all([page.context().close(), author.context().close()]);
    }
  }, true, { ...webCallGates, OPENOX_UI_POLISH: "1" }, chart);
}, 90_000);

for (const compact of [true, false]) test(`VT-17g/18g/20g ${compact ? "same chat" : "computer page"} watch keeps review, withdrawal and exit separate`, async () => {
  await fixture(true, async ({ host, api, phone, open, hold, chat, inputs }) => {
    const id = await titled(api, "Plan the week");
    const release = hold("observe");
    const run = chat(id, [look, look], async () => { throw Error("Unexpected card"); });
    const page = await open(phone.cookie, compact ? 390 : 1280, { hash: compact ? `#/c/${id}` : "#/computer", touch: compact, streams: true });
    const name = compact ? "same" : "desktop", calls: number[] = [];
    let loseWatch = false;
    try {
      await duplex(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/api/talk", async route => {
        const version = Number(route.request().postDataJSON().version);
        calls.push(version);
        if (!loseWatch || version !== 6) return route.continue();
        const result = await route.fetch();
        await route.fulfill({ response: result, json: { ...await result.json(), watched: false } });
      });
      await until(async () => (await agentOf(api))?.state === "working" && !!host.queueTarget(id), "agent working");
      if (compact) await page.getByTestId("app-computer").tap();
      else { await live(page); await page.getByTestId("desktop-stage").click(); }
      await live(page);
      const enter = async () => {
        await page.getByTestId("viewer-talk").click();
        await page.locator('.talk-strip[data-state]').waitFor();
        if (!compact) {
          expect(await page.getByTestId("talk-use-task").count()).toBe(1);
          await page.getByTestId("talk-use-task").click();
        }
        await page.getByTestId("talk-start").waitFor();
        expect(await page.getByTestId("talk-handsfree").count()).toBe(1);
        expect(await tracks(page)).toBe(0);
        await page.getByTestId("talk-handsfree").click();
      };
      await enter();
      await page.getByTestId("talk-mute").waitFor();
      const count = await screenStreams(page);
      await hear(page, "Leave the chart alone.", true, .4);
      await until(async () => await tracks(page) === 0, "audio released for review");
      expect(await screenStreams(page)).toBe(count);
      await page.getByTestId("talk-send").waitFor();
      expect(calls).toEqual([4, 6, 4]);
      expect(host.queue.list(id)).toEqual([]);
      expect(await tracks(page)).toBe(0);
      expect(await page.getByTestId("talk-stop-task").isVisible()).toBe(false);
      await shot(page, `watch-review-${name}`);
      await page.getByTestId("talk-words").fill("One reviewed correction.");
      await page.getByTestId("talk-send").click();
      await page.getByTestId("talk-withdraw").click();
      await page.locator('.talk-strip[data-state="cancelled"]').waitFor();
      expect(host.queue.list(id)).toEqual([]);
      await page.getByTestId("talk-close").click();
      loseWatch = true;
      await enter();
      await page.locator('.talk-strip:is([data-state="live"],[data-state="unavailable"])').waitFor();
      expect(await tracks(page)).toBe(0);
      await page.getByTestId("talk-close").click();
      loseWatch = false;
      await enter();
      await page.getByTestId("talk-mute").waitFor();
      await shot(page, `watch-live-${name}`);
      expect(await actionContrast(page.getByTestId("talk-end"))).toBeGreaterThanOrEqual(4.5);
      await hear(page, "One unfinished", false);
      if (compact) await endControl(page);
      else await page.getByTestId("control-agent-action").click();
      await page.getByTestId("talk-strip").waitFor({ state: "detached" });
      await page.evaluate(() => Reflect.get(window, "__duplex").late());
      expect(await tracks(page)).toBe(0);
      expect(host.queue.list(id)).toEqual([]);
      expect(inputs()).toEqual([]);
      if (!compact) await until(async () => (await agentOf(api))?.state === "paused", "deliberate takeover");
      expect(host.profile.busy(id)).toBe(true);
    } finally {
      if ((await agentOf(api))?.state === "paused") await api("/api/computer/hand-back", "POST");
      release(); await run; await page.context().close();
    }
  }, true, webCallGates);
}, 100_000);

for (const largeText of [false, true]) test(largeText ? "VT-20j enlarged watch text keeps the missing route in view"
  : "VT-20h a short watch shows both choices, never opens the mic on a missing route and releases on resize", async () => {
  await fixture(true, async ({ host, api, phone, open, hold, chat, inputs }) => {
    const id = await titled(api, "Plan the week"), release = hold("observe");
    const run = chat(id, [look, look], async () => { throw Error("Unexpected card"); });
    const page = await open(phone.cookie, 844, { hash: "#/computer", touch: true, dark: true, native: "ios", streams: true });
    try {
      await page.setViewportSize(largeText ? { width: 402, height: 874 } : { width: 844, height: 375 });
      await until(async () => (await agentOf(api))?.state === "working" && !!host.queueTarget(id), "working");
      await live(page);
      await page.getByTestId("desktop-stage").tap();
      await simulatedSpeech(page);
      await page.getByTestId("viewer-talk").tap();
      await page.getByTestId("talk-use-task").tap();
      await page.locator('.talk-strip[data-state="unavailable"]').waitFor();
      expect(await page.evaluate(() => Reflect.get(window, "__speech").starts)).toBe(0);
      expect(await page.getByTestId("talk-service").count()).toBe(0);
      if (largeText) {
        const geometry = await page.getByTestId("talk-strip").evaluate(card => {
          card.style.fontSize = "48px";
          const status = card.querySelector<HTMLElement>('[role="status"]')!;
          const rows = (node: Element) => {
            const range = document.createRange();
            range.selectNodeContents(node.firstChild!);
            return Array.from(range.getClientRects()).filter(r => r.width > 0);
          };
          const lines = [...rows(card.querySelector(".talk-title")!), ...rows(card.querySelector(".talk-title span")!), ...rows(status)];
          const last = lines.at(-1)!.bottom;
          return { large: parseFloat(getComputedStyle(status).fontSize) >= 40, separated: lines.every((r, i) => !i || lines[i - 1]!.bottom <= r.top + 1),
            visible: last <= card.getBoundingClientRect().bottom,
            beforeBar: last < document.querySelector('[data-testid="control-done"]')!.getBoundingClientRect().top };
        });
        await shot(page, "watch-route-large");
        expect(geometry).toEqual({ large: true, separated: true, visible: true, beforeBar: true });
        await page.getByTestId("talk-close").tap();
        await endControl(page);
        expect(inputs()).toEqual([]);
        return;
      }
      await shot(page, "watch-unavailable-wide");
      const cancelled = page.waitForResponse(res => res.request().method() === "DELETE" && res.url().includes("/api/talk/"));
      await page.getByTestId("talk-close").tap();
      expect((await cancelled).ok()).toBeTrue();
      await duplex(page);
      await page.getByTestId("viewer-talk").tap();
      await page.getByTestId("talk-use-task").tap();
      await page.getByTestId("talk-handsfree").waitFor();
      await shot(page, "watch-ready-wide");
      const inView = (id: string) => page.getByTestId(id).evaluate(button => {
        const rect = button.getBoundingClientRect();
        return rect.height >= 44 && rect.width >= 44 && [rect.top + 4, rect.bottom - 4].every(y =>
          button.contains(document.elementFromPoint(rect.left + rect.width / 2, y)));
      });
      for (const id of ["talk-start", "talk-handsfree", "talk-close", "control-agent-action"]) expect([id, await inView(id)]).toEqual([id, true]);
      await page.getByTestId("talk-handsfree").tap();
      await page.getByTestId("talk-mute").waitFor();
      await hear(page, "Keep watching the same chart.", false);
      await shot(page, "watch-speaking-wide");
      for (const id of ["talk-mute", "talk-end"]) expect(await inView(id)).toBe(true);
      const before = await screenStreams(page);
      await page.setViewportSize({ width: 430, height: 932 });
      await until(async () => await screenStreams(page) > before, "larger stream requested");
      await until(async () => await tracks(page) === 0, "speech released on a replacement stream");
      await page.getByTestId("viewer-talk").waitFor();
      expect(await page.getByTestId("talk-strip").count()).toBe(0);
      expect(await page.evaluate(() => Reflect.get(window, "__duplex").openings)).toBe(1);
      expect(host.queue.list(id)).toEqual([]);
      expect(inputs()).toEqual([]);
    } finally { release(); await run; await page.context().close(); }
  }, true, webCallGates);
}, 70_000);

for (const live of [false, true]) test(`VT-37/38: a ${live ? "live" : "reviewed"} native correction cannot move to another viewer of the same task`, async () => {
  await fixture(true, async ({ host, phone, pair, open, api, as, hold, chat, inputs }) => {
    const other = await titled(api, "Chart"), actual = await titled(api, "Chart");
    const page = await open(phone.cookie, 390, { touch: true, native: "ios", hash: `#/c/${other}` });
    const second = await pair("Another watcher");
    const peer = await open(second.cookie, 1200, { hash: `#/c/${actual}` });
    const release = hold("observe");
    const run = chat(actual, [look, look], async () => { throw Error("Unexpected approval"); });
    const start = (client: Page, viewer: string, body: object) => client.evaluate(async ({ viewer, body }) => {
      const reply = await fetch("/api/talk", { method: "POST", body: JSON.stringify(body),
        headers: { "content-type": "application/json", "x-openox-viewer": viewer, "x-openox-locked": "false" } });
      return { status: reply.status, result: await reply.json() as { id: string; chat: number; checkedFor: string } };
    }, { viewer, body });
    const watch = (bound: boolean, client = page) => client.evaluate(bound => new Promise<{ viewer: string; watchTalk?: { chat: number; task: string } }>((resolve, reject) => {
      const stream = new EventSource("/api/computer/screen/stream" + (bound ? "?viewer=bound" : ""));
      Reflect.set(window, "testWatch", stream);
      const timer = setTimeout(() => reject(Error("No initial watch status")), 5000);
      stream.addEventListener("status", (event: MessageEvent) => { clearTimeout(timer); resolve(JSON.parse(event.data)); }, { once: true });
    }), bound);
    const close = async (client = page) => {
      await client.evaluate(() => Reflect.get(window, "testWatch").close());
      const caller = client === page ? phone : second;
      await until(async () => !(await (await as(caller.cookie, "/api/computer")).json() as { sessions: { you: boolean }[] }).sessions.some(s => s.you), "viewer disconnected");
    };
    try {
      await until(async () => (await agentOf(api))?.state === "working" && !!host.queueTarget(actual), "targeted task working");
      const shown = await (await as(phone.cookie, `/api/conversations/${actual}`)).json() as {
        queueTarget?: string; summary: { model: { connectionId: string } };
      };
      const task = shown.queueTarget, expectedModel = shown.summary.model;
      if (!task) throw Error("Missing task on the paired conversation");
      const body = { version: live ? 6 : 4, chat: actual, task, expectedModel };
      const phrase = (text: string) => live ? { version: 2, final: true, quality: "clear", text } : { version: 1, text };
      expect((await (await as(phone.cookie, "/api/computer")).json() as { watchTalk?: unknown }).watchTalk).toBeUndefined();
      expect((await watch(false)).watchTalk).toBeUndefined();
      await close();
      process.env.OPENOX_NATIVE_WATCH_TALK = "0";
      const prior = await watch(true);
      expect(prior.watchTalk).toBeUndefined();
      expect((await start(page, prior.viewer, body)).status).toBe(400);
      await close();
      process.env.OPENOX_NATIVE_WATCH_TALK = "1";
      const original = await watch(true);
      expect(original.watchTalk).toEqual({ chat: actual, task });
      expect((await as(phone.cookie, "/api/talk", "POST", body)).status).toBe(409);
      expect((await start(page, original.viewer, { ...body, task: undefined, activity: null })).status).toBe(400);
      expect((await start(page, prior.viewer, body)).status).toBe(409);
      expect((await start(peer, original.viewer, body)).status).toBe(409);
      expect((await start(page, original.viewer, { ...body, chat: other })).status).toBe(409);
      expect((await start(page, original.viewer, { ...body, task: crypto.randomUUID() })).status).toBe(409);
      expect((await start(page, original.viewer, { ...body, expectedModel: { ...expectedModel, connectionId: crypto.randomUUID() } })).status).toBe(409);
      const { status, result } = await start(page, original.viewer, body);
      expect(status).toBe(201);
      expect(result).toMatchObject({ chat: actual, checkedFor: task, state: "ready", target: "task" });
      await close();
      const replacement = await watch(true);
      expect(replacement.viewer).not.toBe(original.viewer);
      expect(replacement.watchTalk).toEqual(original.watchTalk);
      expect((await as(phone.cookie, `/api/talk/${result.id}`, "POST", phrase("Must stay unsent."))).status).toBe(409);
      expect(await (await as(phone.cookie, `/api/talk/${result.id}`)).json()).toMatchObject({ state: "review" });
      const interrupted = await start(page, replacement.viewer, body);
      expect(interrupted.status).toBe(201);
      await watch(false, peer);
      expect((await as(second.cookie, "/api/computer/screen/control", "PUT", { on: true })).status).toBe(200);
      expect((await agentOf(api))?.state).toBe("paused");
      expect((await as(second.cookie, "/api/computer/hand-back", "POST")).status).toBe(200);
      await close(peer);
      expect((await agentOf(api))?.state).toBe("working");
      expect((await as(phone.cookie, `/api/talk/${interrupted.result.id}`, "POST", phrase("Interrupted speech"))).status).toBe(409);
      await close();
      const fresh = await watch(true);
      const pending = await start(page, fresh.viewer, body);
      expect(pending.status).toBe(201);
      expect((await as(phone.cookie, `/api/talk/${pending.result.id}`, "POST", phrase("Late correction"))).status).toBe(202);
      await close();
      const last = await watch(true);
      expect(last.viewer).not.toBe(fresh.viewer);
      release();
      await run;
      expect(await (await as(phone.cookie, `/api/talk/${pending.result.id}`)).json()).toMatchObject({ state: "review" });
      const messages = await (await api(`/api/conversations/${actual}`)).json() as View;
      expect(JSON.stringify(messages.messages)).not.toMatch(/Must stay unsent|Interrupted speech|Late correction/);
      expect(host.queue.list(actual)).toEqual([]);
      expect(inputs()).toEqual([]);
    } finally {
      if ((await agentOf(api))?.state === "paused") await api("/api/computer/hand-back", "POST");
      release();
      await Promise.all([run, page.context().close(), peer.context().close()]);
    }
  }, true, { ...watchGates, OPENOX_LIVE_TALK: live ? "1" : "0" });
}, 95_000);

for (const scenario of ["VT-39", "VT-19c", "VT-18e"]) test.if(process.platform === "darwin")(`${scenario}: the Swift watch corrects only its own chart task, without viewer input`, async () => {
  const live = scenario !== "VT-39", foreground = scenario === "VT-18e";
  const capture = foreground ? "watch-call" : live ? "watch-live" : "watch";
  const work = await mkdtemp(join(tmpdir(), "native-watch-talk-"));
  const chart: ChartJourney = { request: "Put the legend on the left.", correction: "Keep the bars. Put the legend on the right.", writes: [], nextCorrections: [] };
  try {
    const executable = await workspaceCaller(work, "workspace-watch-talk");
    await fixture(true, async ({ host, phone, mac, api, open, hold, inputs, commands, origin }) => {
      const chat = await titled(api, "Quarterly"), editor = chart.editor!;
      const page = await open(mac, 1200, { hash: `#/c/${chat}`, native: "macos" });
      const release = hold("observe");
      const bars = () => editor.locator("main > div > div").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
      try {
        expect(await bars()).toEqual([95, 180, 120]);
        await page.getByTestId("composer-input").fill(chart.request);
        await page.getByTestId("send").click();
        await until(() => commands().length === 1 && !!host.queueTarget(chat), "agent observing the chart");
        const queued = join(work, "queued");
        const input = { origin, chat, cookie: phone.cookie, connection: host.settings.profile.id, words: chart.correction, queued, live, foreground };
        const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 40_000 });
        try {
          await until(() => child.exitCode !== null || Bun.file(queued).exists(), "native correction waiting");
          expect(await Bun.file(queued).exists()).toBeTrue();
          expect(chart.writes).toEqual([]);
          expect(inputs()).toEqual([]);
          await shot(editor, capture + "-before");
          release();
          const result = await new Response(child.stdout).text();
          expect(await child.exited).toBe(0);
          expect(result.trim()).toBe("read");
        } finally {
          if (child.exitCode === null) child.kill();
          await child.exited;
        }
        await until(() => !host.profile.busy(chat), "watched chart completed", 25_000);
        expect(chart.nextCorrections).toEqual([1]);
        expect(chart.writes).toEqual(["Right"]);
        expect((await editor.locator("#series").boundingBox())!.x).toBeGreaterThan(480);
        expect(await bars()).toEqual([95, 180, 120]);
        expect(host.queue.list(chat)).toEqual([]);
        expect(inputs()).toEqual([]);
        await shot(editor, capture + "-after");
      } finally { release(); await page.context().close(); }
    }, true, { ...watchGates, OPENOX_DESKTOP_SHELL: "1", OPENOX_LIVE_TALK: live ? "1" : "0" }, chart);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

for (const receipt of [false, true]) test(`${receipt ? "LAP-34" : "LAP-25a"} a paired instruction moves the actual legend once, with the same result on desktop`, async () => {
  const answer = receipt ? "I entered and verified the text." : "I checked the chart.";
  const capture = receipt ? "lap34" : "lap25a";
  const fieldTrial = { requests: 0, receipts: new Array<string>() };
  const chart: ChartJourney = { request: receipt ? "In Quarterly, set Legend position to Right." : "In Quarterly, set Legend position to Right. Keep the bars.",
    correction: "", writes: [], nextCorrections: [], fieldTrial };
  await fixture(true, async ({ mac, phone, api, open, inputs, commands }) => {
    const id = await titled(api, "Quarterly"), editor = chart.editor!;
    await showSteps(api);
    const desktop = await open(mac, 1200, { hash: `#/c/${id}`, native: "macos" });
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true, dark: true });
    try {
      const bars = () => editor.locator("main > div > div").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
      expect(await bars()).toEqual([95, 180, 120]);
      expect((await editor.locator("#series").boundingBox())!.x).toBeLessThan(100);
      await shot(editor, `${capture}-before`);
      await page.getByTestId("composer-input").fill(chart.request);
      await page.getByTestId("send").tap();
      await desktop.getByTestId("agent-message").filter({ hasText: answer }).waitFor({ timeout: 10_000 });
      if (receipt) await desktop.reload();
      await page.reload();
      for (const client of [desktop, page]) {
        const confirmation = client.getByTestId("agent-message").filter({ hasText: answer });
        await confirmation.waitFor({ timeout: 5_000 });
        expect(await confirmation.count()).toBe(1);
        expect(await client.getByTestId("user-message").filter({ hasText: chart.request }).count()).toBe(1);
        expect(await client.getByTestId("activity-toggle").count()).toBe(1);
      }
      expect(fieldTrial.requests).toBe(receipt ? 1 : 2);
      expect(fieldTrial.receipts.map(value => JSON.parse(value))).toEqual(receipt ? [] : [{ state: "verified", completed: 2 }]);
      expect(chart.writes).toEqual(["Right"]);
      expect(await editor.locator("#legend").inputValue()).toBe("Right");
      expect((await editor.locator("#series").boundingBox())!.x).toBeGreaterThan(480);
      expect(await bars()).toEqual([95, 180, 120]);
      expect(commands()).toEqual(["observe", "act", "observe", "act", "observe"]);
      expect(inputs()).toEqual([]);
      await shot(editor, `${capture}-result`);
      await shot(page, `${capture}-phone`);
      await shot(desktop, `${capture}-desktop`);
    } finally { await page.context().close(); await desktop.context().close(); }
  }, true, { ...talkGates, OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_PLANS: "1", OPENOX_COMPUTER_FAST_FIELDS: "1",
    OPENOX_COMPUTER_FIELD_RECEIPTS: receipt ? "1" : "0",
    OPENOX_FAST_COMPUTER_USE: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_RUN_LIMITS: "1", OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1", OPENOX_PROMPT_CLARITY: "1" }, chart);
}, 60_000);

for (const plan of [false, true]) for (const viewer of [false, true]) test(`VT-06/11 V4 the paired correction reaches the rendered chart once (${plan ? "checked" : "ordinary"}, ${viewer ? "viewer" : "chat"})`, async () => {
  const chart: ChartJourney = { request: "Put the legend on the left.", correction: "Keep the bars. Put the legend on the right.", writes: [], nextCorrections: [] };
  const capture = `vt06-${plan ? "checked" : "ordinary"}-${viewer ? "viewer" : "chat"}`;
  await fixture(true, async ({ host, mac, phone, api, open, inputs, hold, commands }) => {
    const id = await titled(api, "Quarterly"), editor = chart.editor!;
    await showSteps(api);
    expect((await api("/api/voice-input", "PUT", { engine: "browser" })).status).toBe(200);
    const desktop = await open(mac, 1200, { hash: `#/c/${id}`, native: "macos" });
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true, dark: true });
    await simulatedSpeech(page);
    const bars = () => editor.locator("main > div > div").evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
    expect(await bars()).toEqual([95, 180, 120]);
    expect((await editor.locator("#series").boundingBox())!.x).toBeLessThan(100);
    const release = hold("observe");
    try {
      await desktop.getByTestId("composer-input").fill(chart.request);
      await desktop.getByTestId("send").click();
      await until(() => commands().length === 1, "initial observation");
      if (viewer) {
        await page.getByTestId("app-computer").tap();
        await page.getByTestId("viewer-talk").tap();
      } else {
        await page.getByTestId("attach").tap();
        await page.getByTestId("plus-talk").tap();
      }
      await page.getByTestId("talk-start").tap();
      await page.getByTestId("talk-finish").waitFor();
      await page.evaluate(value => Reflect.get(window, "__speech").heard(value), chart.correction);
      await page.getByTestId("talk-finish").tap();
      await page.getByTestId("talk-send").tap();
      await page.locator('[data-testid="talk-strip"][data-state="waiting"]').waitFor();
      expect(chart.writes).toEqual([]);
      await shot(page, `${capture}-waiting`);
      release();
      await until(() => !host.profile.busy(id), "the chart request to finish", 25_000);
      expect(chart.nextCorrections).toEqual([1]);
      expect(chart.writes).toEqual(["Right"]);
      expect((await editor.locator("#series").boundingBox())!.x).toBeGreaterThan(480);
      expect(await bars()).toEqual([95, 180, 120]);
      expect(inputs()).toEqual([]);
      expect(commands()).toEqual(plan ? ["observe", "act", "observe", "act", "observe"] : ["observe", "act", "act"]);
      expect(host.queue.list(id)).toEqual([]);
      if (viewer) {
        await until(async () => page.locator(".control-view .desktop-frame").evaluateAll(images => images.some(image => {
          if (!(image instanceof HTMLImageElement) || !image.complete || image.naturalWidth !== 640) return false;
          const canvas = document.createElement("canvas");
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 480, 350, 160, 50, 0, 0, 160, 50);
          const pixels = context.getImageData(0, 0, 160, 50).data;
          return pixels.some((value, index) => index % 4 === 1 && value < 100);
        })), "the moved legend to appear on the watched display");
        await shot(page, `${capture}-updated`);
        await endControl(page);
      }
      await page.reload();
      for (const client of [desktop, page]) {
        const correction = client.getByTestId("user-message").filter({ hasText: chart.correction });
        await correction.getByTestId("steer-received").waitFor({ timeout: 5000 });
        await client.getByTestId("agent-message").filter({ hasText: "I checked the chart." }).waitFor({ timeout: 5000 });
        expect(await correction.count()).toBe(1);
        expect(await client.getByTestId("activity-toggle").count()).toBe(1);
      }
      await shot(editor, `${capture}-result`);
      await shot(page, `${capture}-returned`);
    } finally { release(); await page.context().close(); await desktop.context().close(); }
  }, true, { ...talkGates, OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_PLANS: plan ? "1" : "0",
    OPENOX_FAST_COMPUTER_USE: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_RUN_LIMITS: "1", OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1", OPENOX_PROMPT_CLARITY: "1" }, chart);
}, 120_000);

const nativeGuideGates = { ...watchGates, OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_TALK_GUIDE: "1", OPENOX_NATIVE_WATCH_GUIDE: "1" };

test("VT-41/43/19i: a control lookup belongs to its original direct viewer, task and picture", async () => {
  const label = "Legend position";
  stepWindow = chartWindow();
  try {
    await fixture(true, async ({ origin, phone, pair, api, as, open, chat, holdThinking, inputs, commands, frames, changePicture, send }) => {
      const id = await titled(api, "Quarterly");
      const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, touch: true });
      const client = await pair("Another phone");
      const observe = async () => page.evaluate(() => new Promise<void>((resolve, reject) => {
        const stream = new EventSource("/api/computer/screen/stream?viewer=bound");
        const timer = setTimeout(() => reject(Error("Missing first picture")), 4000);
        stream.addEventListener("status", (event: MessageEvent) => Reflect.set(window, "watched", JSON.parse(event.data)));
        stream.addEventListener("frame", () => { clearTimeout(timer); resolve(); }, { once: true });
        Reflect.set(window, "watchStream", stream);
      }));
      type State = { viewer: string; guide?: string; watchTalk?: { task: string }; watchGuide?: { display: number; reference: string; stamp: string } };
      const status = () => page.evaluate<State>(() => Reflect.get(window, "watched"));
      const end = async () => {
        await page.evaluate(() => Reflect.get(window, "watchStream").close());
        await until(async () => !(await (await api("/api/computer")).json() as { sessions: unknown[] }).sessions.length, "watch release");
      };
      await observe();
      const previous = await status();
      await end();
      process.env.OPENOX_NATIVE_WATCH_GUIDE = "0";
      await observe();
      const release = holdThinking();
      const run = chat(id, [look, look], async () => { throw Error("Unexpected approval"); });
      try {
        await until(async () => !!(await status()).guide, "first read-only outline", 3000);
        const off = await status();
        expect(off.watchGuide).toBeUndefined();
        expect((await as(phone.cookie, "/api/computer/screen/guide", "POST", {})).status).toBe(404);
        process.env.OPENOX_NATIVE_WATCH_GUIDE = "1";
        send({ ...hello, type: "status", checkedPlan: 1 });
        await until(async () => !!(await status()).watchGuide, "same verified picture on the current watch", 2000);
        const current = await status();
        expect(current.guide).toBe(off.guide);
        expect(current.watchGuide).toMatchObject({ display: 1, reference: current.guide });
        if (!current.watchGuide || !current.watchTalk) throw Error("Missing scoped control offer");
        const body = { ...current.watchGuide, task: current.watchTalk.task, label };
        const request = (viewer: string, extra: object = {}, cookie = phone.cookie) => fetch(`${origin}/api/computer/screen/guide`, {
          method: "POST", headers: { origin, cookie, "x-openox-viewer": viewer, "x-openox-locked": "false",
            "content-type": "application/json" }, body: JSON.stringify({ ...body, ...extra }),
        });
        expect((await request(previous.viewer)).status).toBe(409);
        expect((await request(current.viewer, {}, client.cookie)).status).toBe(409);
        for (const extra of [{ task: crypto.randomUUID() }, { stamp: crypto.randomUUID() }, { display: monitor },
          { reference: crypto.randomUUID() }, { label: "Series" }, { label: "Password" }, { label: "Covered field" }]) {
          expect((await request(current.viewer, extra)).status).toBe(409);
        }
        expect((await request(current.viewer, { extra: 1 })).status).toBe(400);
        expect((await request(current.viewer, { label: ["Legend position"] })).status).toBe(400);
        const result = await request(current.viewer);
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({ ...current.watchGuide, x: .3, y: .45, width: .3, height: .1 });
        const web = await open(client.cookie, 1280);
        try {
          const voice = await web.evaluate(() => new Promise<{ watchTalk?: { task: string }; watchGuide?: unknown }>((resolve, reject) => {
            const stream = new EventSource("/api/computer/screen/stream?talk=bound");
            const timer = setTimeout(() => reject(Error("No speech offer")), 3000);
            stream.addEventListener("status", (event: MessageEvent) => { clearTimeout(timer); resolve(JSON.parse(event.data)); }, { once: true });
          }));
          expect(voice.watchTalk?.task).toBe(current.watchTalk.task);
          expect(voice.watchGuide).toBeUndefined();
          expect((await as(client.cookie, "/api/computer/screen/guide", "POST", body)).status).toBe(409);
          expect((await request(current.viewer)).status).toBe(200);
        } finally { await web.context().close(); }
        frames(false);
        changePicture();
        await until(async () => !(await status()).watchGuide, "invalidation on picture change", 2000);
        expect((await request(current.viewer)).status).toBe(409);
        expect(inputs()).toEqual([]);
        expect(commands()).toEqual(["observe", "observe"]);
      } finally { release(); await run; await page.context().close(); }
    }, true, { ...nativeGuideGates, ...webCallGates });
  } finally { stepWindow = vaultWindow; }
}, 100_000);

test.if(process.platform === "darwin")("VT-42: a paired Swift viewer maps the verified control into its visible picture", async () => {
  const work = await mkdtemp(join(tmpdir(), "native-guide-"));
  try {
    const executable = await workspaceCaller(work, "workspace-guide");
    stepWindow = chartWindow();
    await fixture(true, async ({ phone, api, origin, chat, holdThinking, inputs, commands }) => {
      const id = await titled(api, "Quarterly");
      const ready = join(work, "watching");
      const input = { origin, cookie: phone.cookie, ready, chat: id };
      const child = Bun.spawn([executable], { stdin: new Blob([JSON.stringify(input)]), stdout: "pipe", stderr: "inherit", timeout: 30_000 });
      try {
        await until(() => child.exitCode !== null || Bun.file(ready).exists(), "Swift viewer attached");
        expect(await Bun.file(ready).exists()).toBeTrue();
        const release = holdThinking();
        const run = chat(id, [look, look], async () => { throw Error("Unexpected approval"); });
        try {
          const result = await new Response(child.stdout).text();
          expect(await child.exited).toBe(0);
          expect(result.trim()).toBe("matched");
          expect(inputs()).toEqual([]);
          expect(commands()).toEqual(["observe", "observe"]);
        } finally { release(); await run; }
      } finally {
        if (child.exitCode === null) child.kill();
        await child.exited;
      }
    }, true, nativeGuideGates);
  } finally { stepWindow = vaultWindow; await rm(work, { recursive: true, force: true }); }
}, 120_000);

function chartWindow() {
  const target = { id: "legend", controlID: "a", role: "AXTextField", label: "Legend position", enabled: true, visible: true, x: .3, y: .45, width: .3, height: .1 };
  return { app: { name: "Chart editor", bundleID: "com.example.chart", pid: 131 }, title: "Quarterly",
    elements: [target, { ...target, id: "secret", label: "Password", secure: true },
      { ...target, id: "first", label: "Series", controlID: "b" }, { ...target, id: "second", label: "Series", controlID: "c" },
      { ...target, id: "covered", label: "Covered field", controlID: "d", visible: false }] };
}

for (const change of ["picture", "policy", "displays"]) test(`VT-21a/22/23/24 only point at the unique current control in an unchanged watched frame (${change})`, async () => {
  stepWindow = chartWindow();
  try {
    await fixture(true, async ({ api, as, mac, phone, hold, chat, holdThinking, open, inputs, changePicture, commands, frames, send }) => {
      const id = await titled(api, "Quarterly");
      expect((await api("/api/voice-input", "PUT", { engine: "browser" })).status).toBe(200);
      const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true, dark: true });
      await simulatedSpeech(page);
      const release = hold("observe"), resume = holdThinking();
      const run = chat(id, [look, look], async () => { throw new Error("No card expected"); });
      try {
        await until(async () => (await agentOf(api))?.state === "working", "the chart editor");
        await page.getByTestId("app-computer").tap();
        await page.getByTestId("control-view").waitFor();
        await live(page);
        await until(async () => (await lineOf(page))?.state === "working", "watching");
        const before = inputs().length;
        release();
        await until(() => commands().length === 2, "second permitted outline");
        const guide = page.getByTestId("viewer-guide"), ring = page.getByTestId("guide-mark");
        await until(() => guide.isVisible(), "guide action on the active watch line", 2500);
        await guide.tap();
        const label = page.getByTestId("guide-label");
        if (change !== "picture") {
          const path = "/api/computer/guide", name = "Legend position";
          const reference = async () => (await (await as(phone.cookie, "/api/computer")).json() as { guide?: string }).guide;
          const prior = await reference();
          expect(prior).toBeTruthy();
          await label.fill(name);
          if (change === "policy") {
            await page.getByTestId("guide-find").tap();
            await ring.waitFor({ timeout: 2000 });
            expect((await as(mac, "/api/computer/agent/apps", "PUT", { mode: "all", rules: { "com.example.chart": "block" } })).status).toBe(200);
            await ring.waitFor({ state: "detached", timeout: 1200 });
          } else {
            const held = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
            await page.route(`**${path}`, async route => {
              const response = await route.fetch();
              ready.resolve();
              await held.promise;
              await route.fulfill({ response });
            });
            await page.getByTestId("guide-find").tap();
            await ready.promise;
            const reply = page.waitForResponse(response => response.url().endsWith(path));
            try {
              send({ ...hello, type: "status", checkedPlan: 1, displays: displays.map(display => ({ ...display, x: display.x - 120 })) });
              await guide.waitFor({ state: "detached", timeout: 1200 });
            } finally { held.resolve(); }
            expect((await reply).status()).toBe(200);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
          }
          expect(await reference()).toBeUndefined();
          expect((await as(phone.cookie, path, "POST", { reference: prior, label: name })).status).toBe(409);
          expect(await ring.count()).toBe(0);
          expect(inputs().length).toBe(before);
          expect(commands()).toEqual(["observe", "observe"]);
          return;
        }
        for (const name of ["Password", "Covered field", "Series", "Other"]) {
          await label.fill(name);
          const response = page.waitForResponse(reply => reply.url().endsWith("/api/computer/guide"));
          await page.getByTestId("guide-find").tap();
          expect((await response).status()).toBe(409);
          expect(await ring.count()).toBe(0);
        }
        await label.fill("Legend position");
        await page.getByTestId("guide-find").tap();
        await ring.waitFor({ timeout: 3000 });
        const geometry = await ring.evaluate(node => {
          const box = node.getBoundingClientRect();
          const main = [...document.querySelectorAll(".control-view .desktop-frame")].map(frame => frame.getBoundingClientRect()).sort((a, b) => a.left - b.left)[0]!;
          return { x: Math.abs(box.x + box.width / 2 - (main.x + main.width * .45)), y: Math.abs(box.y + box.height / 2 - (main.y + main.height * .5)),
            pointer: getComputedStyle(node).pointerEvents };
        });
        expect(geometry.x).toBeLessThan(2);
        expect(geometry.y).toBeLessThan(2);
        expect(geometry.pointer).toBe("none");
        await shot(page, "vt21-current-control");
        await page.getByTestId("guide-clear").tap();
        expect(await ring.count()).toBe(0);
        await guide.tap();
        await label.fill("Legend position");
        await page.getByTestId("guide-find").tap();
        await ring.waitFor({ timeout: 2000 });
        await page.setViewportSize({ width: 430, height: 852 });
        await ring.waitFor({ state: "detached", timeout: 1200 });
        await page.getByTestId("viewer-talk").tap();
        await page.getByTestId("talk-start").tap();
        await page.getByTestId("talk-finish").waitFor();
        await page.evaluate(() => Reflect.get(window, "__speech").heard("Legend position"));
        await page.getByTestId("talk-finish").tap();
        await page.getByTestId("talk-guide").tap();
        await ring.waitFor({ timeout: 3000 });
        await shot(page, "vt21-spoken-control");
        frames(false); changePicture();
        await ring.waitFor({ state: "detached", timeout: 1500 });
        expect(await modeOf(page)).toBe("watching");
        expect(inputs().length).toBe(before);
        expect(commands()).toEqual(["observe", "observe"]);
      } finally { release(); resume(); await run; await page.context().close(); }
    }, true, { ...talkGates, OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_TALK_GUIDE: "1" });
  } finally { stepWindow = vaultWindow; }
}, 90_000);

test("VT-11/12/14 watching targets the working chat only; editing the transcript sends no remote keys and Done ends capture", async () => {
  await fixture(true, async ({ host, api, open, phone, inputs, hold, chat }) => {
    expect((await api("/api/voice-input", "PUT", { engine: "browser" })).status).toBe(200);
    const another = await titled(api, "Chart"), current = await titled(api, "Chart");
    const page = await open(phone.cookie, 390, { hash: `#/c/${another}`, native: "ios", touch: true, dark: true });
    await simulatedSpeech(page);
    const release = hold("observe");
    const run = chat(current, [look, look], async () => { throw new Error("Unexpected card"); });
    try {
      await until(async () => (await agentOf(api))?.state === "working", "agent working");
      await page.getByTestId("app-computer").tap();
      await page.getByTestId("control-view").waitFor();
      await until(async () => (await lineOf(page))?.state === "working", "watch line");
      await live(page);
      expect(await page.getByTestId("viewer-talk").count()).toBe(1);
      const before = inputs().length;
      await page.getByTestId("viewer-talk").tap();
      const strip = page.getByTestId("talk-strip");
      await page.getByTestId("talk-start").waitFor();
      expect(await strip.getAttribute("data-chat")).toBe(String(current));
      expect(await strip.getAttribute("data-chat")).not.toBe(String(another));
      expect(await page.getByTestId("control-agent-action").isVisible()).toBe(true);
      await page.getByTestId("talk-start").tap();
      await page.getByTestId("talk-finish").waitFor();
      await page.evaluate(() => Reflect.get(window, "__speech").heard("Keep the bars."));
      await page.getByTestId("talk-finish").tap();
      await page.getByTestId("talk-words").pressSequentially(" Edit locally.");
      expect(await page.getByTestId("talk-words").inputValue()).toContain("Edit locally.");
      expect(inputs().length).toBe(before);
      expect(await modeOf(page)).toBe("watching");
      await shot(page, "vt11-viewer-review");
      const identity = strip.locator(".talk-title");
      expect(await identity.innerText()).toContain(hostName);
      expect(await identity.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
      await page.getByTestId("talk-close").tap();
      await page.getByTestId("viewer-talk").tap();
      await page.getByTestId("talk-start").tap();
      await page.getByTestId("talk-finish").waitFor();
      await endControl(page);
      await strip.waitFor({ state: "detached" });
      expect(await page.evaluate(() => Reflect.get(window, "__speech").aborts)).toBe(1);
      expect(inputs().length).toBe(before);
      expect(host.profile.busy(current)).toBe(true);
    } finally { release(); await run; await page.context().close(); }
  }, true, talkGates);
}, 135_000);
const takeOverModes = [["handoffs", takeOverGates], ["blocking", { ...simpleGates, OPENOX_COMPUTER_TAKE_OVER: "1" }]] as const;
/** The step the card paused: blocking, it waited for the answer and says paused; with handoffs (decision 0076) it handed the card off and the turn ended. */
const pausedStep = (way: (typeof takeOverModes)[number][0], result: string | undefined) => way === "blocking"
  ? expect(JSON.parse(result!)).toEqual({ paused: true })
  : expect(JSON.parse(result!)).toMatchObject({ card: "You're using the computer", status: "awaiting_user" });
const look = call("observe", { screenshot: false });
const until = async (check: () => Promise<boolean> | boolean, what: string, timeout = 15_000) => {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await Bun.sleep(50)) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
};
const titled = async (api: Fixture["api"], title: string) => {
  const id = ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
  expect((await api(`/api/conversations/${id}`, "PATCH", { title })).status).toBe(200);
  return id;
};
const agentOf = async (api: Fixture["api"]) => ((await (await api("/api/computer")).json()) as { agent?: { state: string; by?: string; chat?: string } | null }).agent ?? null;
const modeOf = (page: Page) => page.getByTestId("desktop-page").getAttribute("data-mode");
const lineOf = async (page: Page) => {
  const line = page.getByTestId("control-agent");
  return await line.isVisible() ? { state: await line.getAttribute("data-state"), text: await page.getByTestId("control-agent-text").innerText(),
    action: await page.getByTestId("control-agent-action").innerText() } : null;
};
const watchTraffic = (page: Page) => {
  const inputs: string[] = [], controls: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/computer/screen/input") inputs.push(request.postData() ?? "");
    if (path === "/api/computer/screen/control") controls.push(request.postData() ?? "");
  });
  return { inputs, controls };
};
const tapStage = async (page: Page) => {
  const box = (await page.getByTestId("desktop-stage").boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 3);
};

test("Computer page TO-01 (decision 0092) without OPENOX_COMPUTER_TAKE_OVER: no icon in the chat, and control opens at once while the agent works, with no line about it", async () => {
  await fixture(true, async ({ phone, api, open, chat, hold }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const run = chat(id, [look], async () => "Continue");
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    await page.getByTestId("app-header").waitFor();
    await page.waitForTimeout(600);
    expect(await page.getByTestId("app-computer").isVisible()).toBe(false);
    await page.evaluate(() => { location.hash = "#/computer"; });
    await live(page);
    await tapStage(page);
    await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached" });
    expect(await page.getByTestId("control-agent").isVisible()).toBe(false);
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused by control");
    await endControl(page);
    release();
    await run;
    await page.context().close();
  }, true, simpleGates);
}, 120_000);

test("Computer page RKI-05 Done restores the launch chat without a fragment, the selected side chat or Computer itself", async () => {
  await fixture(true, async ({ phone, open, api, inputs }) => {
    const side = await titled(api, "Afternoon walk");
    const page = await open(phone.cookie, 390, { hash: "", native: "ios", touch: true });
    const computer = page.getByTestId("app-computer");
    const draft = page.getByTestId("composer-input");
    await computer.waitFor();
    expect(new URL(page.url()).hash).toBe("");
    await page.evaluate(() => localStorage.setItem("ox.screen.tip", "seen"));
    for (const hash of ["#/main", `#/c/${side}`]) {
      if (hash !== "#/main") await page.evaluate(target => { location.hash = target; }, hash);
      await draft.fill(`Unsent ${hash}`);
      await computer.tap();
      await page.getByTestId("control-keyboard").tap();
      await page.getByTestId("control-done").tap();
      await page.getByTestId("control-view").waitFor({ state: "detached" });
      expect(new URL(page.url()).hash).toBe(hash);
      expect(await draft.inputValue()).toBe(`Unsent ${hash}`);
    }
    await page.evaluate(() => { location.hash = "#/computer"; });
    await live(page);
    await page.getByTestId("desktop-stage").tap();
    await page.getByTestId("control-done").tap();
    await page.getByTestId("control-view").waitFor({ state: "detached" });
    expect(new URL(page.url()).hash).toBe("#/computer");
    expect(inputs().filter(event => event.type !== "modifiers")).toEqual([]);
    await page.context().close();
  }, true, takeOverGates);
}, 60_000);

test("Computer page TO-02/03/04/05 (decision 0092) the chat's computer icon: on a paired phone's chats only; a tap opens control and Done comes back; it opens the Computer page when control isn't possible; a dot while the agent uses the computer", async () => {
  await fixture(true, async ({ host, phone, mac, pair, api, open, chat, hold, send }) => {
    await nameAgent(api);
    const side = await titled(api, "Plan the week");
    const laptop = await pair("QA laptop");
    // TO-02: where it shows.
    const page = await open(phone.cookie, 390, { hash: "#/main", native: "ios", touch: true });
    const icon = page.getByTestId("app-computer");
    await icon.waitFor();
    expect(await icon.getAttribute("aria-label")).toBe("Control the computer");
    const [menu, right] = await page.evaluate(() => ["app-menu-button", "app-computer"].map(id => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().left));
    expect(right! > menu! + 250).toBe(true);
    await shot(page, "to02-chat-icon-390");
    for (const [hash, shown] of [[`#/c/${side}`, true], ["#/feed", false], ["#/computer", false], ["#/main", true]] as const) {
      await page.evaluate(target => { location.hash = target; }, hash);
      await until(async () => await icon.isVisible() === shown, `the icon ${shown ? "on" : "off"} at ${hash}`);
    }
    for (const [cookie, width] of [[laptop.cookie, 1280], [mac, 390]] as const) {
      const other = await open(cookie, width, { hash: "#/main", touch: width < 600 });
      await other.getByTestId("app-header").waitFor();
      await other.waitForTimeout(800);
      expect([width, await other.getByTestId("app-computer").isVisible()]).toEqual([width, false]);
      await other.context().close();
    }
    // TO-03: a tap opens full-screen control; Done comes back to the chat.
    await icon.tap();
    await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor({ state: "attached" });
    await page.getByTestId("control-view").waitFor();
    expect(await page.getByTestId("control-agent").isVisible()).toBe(false);
    await endControl(page);
    await until(async () => await page.evaluate(() => location.hash) === "#/main", "back at Main chat");
    await icon.waitFor();
    // TO-04: when control isn't possible, the Computer page says why.
    const computerPage = async (what: string, meanwhile?: () => Promise<void>) => {
      await icon.tap();
      await until(async () => await page.evaluate(() => location.hash) === "#/computer", `the Computer page (${what})`);
      await page.waitForTimeout(700);
      expect([what, await page.getByTestId("control-view").count()]).toEqual([what, 0]);
      await meanwhile?.();
      await page.evaluate(() => { location.hash = "#/main"; });
      await icon.waitFor();
    };
    send({ ...hello, type: "status", accessibility: false });
    // Allowed again while the page is open, control doesn't open by itself: the tap asked for the page, not for control.
    await computerPage("Accessibility missing", async () => {
      send({ ...hello, type: "status" });
      await page.waitForTimeout(1_000);
      expect(await page.getByTestId("control-view").count()).toBe(0);
    });
    await host.updateSettings({ remoteControl: false });
    await computerPage("sharing off");
    await host.updateSettings({ remoteControl: true });
    // TO-05: the dot while the agent uses the computer.
    const dot = page.getByTestId("app-computer-dot");
    expect(await dot.isVisible()).toBe(false);
    const release = hold("observe");
    const run = chat(side, [look], async () => "Continue");
    await dot.waitFor({ timeout: 10_000 });
    expect(await icon.getAttribute("aria-description")).toBe("Juniper is using it now");
    await shot(page, "to05-chat-icon-dot-390");
    release();
    await run;
    await dot.waitFor({ state: "hidden", timeout: 10_000 });
    await page.context().close();
  }, true, takeOverGates);
}, 180_000);

test("NXC-02a a bound watch hands back only the paused task it was offered", async () => {
  await fixture(true, async ({ phone, api, open, chat, hold, inputs }) => {
    const id = await titled(api, "Check a test window"), release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    const run = chat(id, [look, look, look], async prompt => prompt.options[0]!);
    try {
      await until(async () => (await agentOf(api))?.state === "working", "the agent working");
      const outcomes = await page.evaluate(async () => {
        const base = "/api/computer/screen/", stream = new EventSource(base + "stream?viewer=bound");
        type Status = { viewer: string; control: boolean; handBack?: string; agent?: { state: string } };
        const next = (control: boolean) => new Promise<Status>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("No screen status")), 5000);
          const update = (event: MessageEvent) => {
            const status: Status = JSON.parse(event.data);
            if (status.control !== control) return;
            clearTimeout(timer);
            stream.removeEventListener("status", update);
            resolve(status);
          };
          stream.addEventListener("status", update);
        });
        const request = async (status: Status, action: string, body: object) => (await fetch(base + action, {
          method: action === "control" ? "PUT" : "POST", headers: { "content-type": "application/json",
            "x-openox-viewer": status.viewer, "x-openox-locked": "false" }, body: JSON.stringify(body),
        })).status;
        try {
          const before = await next(false), taking = next(true);
          const taken = await request(before, "control", { on: true });
          const paused = await taking;
          const stale = await request(paused, "hand-back", { reference: crypto.randomUUID() });
          const still = await (await fetch("/api/computer")).json();
          const returned = await request(paused, "hand-back", { reference: paused.handBack });
          const late = await request(paused, "input", { type: "key", key: "Space" });
          return [before.agent?.state, taken, paused.agent?.state, stale, still.agent?.state, returned, late];
        } finally { stream.close(); }
      });
      expect(outcomes).toEqual(["working", 200, "paused", 409, "paused", 200, 409]);
      expect((await agentOf(api))?.state).toBe("working");
      expect(inputs()).toEqual([]);
    } finally {
      if ((await agentOf(api))?.state === "paused") await api("/api/computer/hand-back", "POST");
      release();
      await run;
      await page.context().close();
    }
  }, true, takeOverGates);
}, 90_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-06/07/08 (decision 0092, ${way}) while the agent works, control watches first with Take over; taking over pauses it with a card; Hand back in control lets it go on, looking again first, and never takes control by itself`, async () => {
  await fixture(true, async ({ phone, api, open, chat, hold, inputs: bridged, holdThinking }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    const { inputs, controls } = watchTraffic(page);
    let card = "";
    const run = chat(id, [look, look, look], async prompt => {
      card = prompt.prompt;
      // TO-08: Hand back in full-screen control answers the card; the agent's next look is held, so it's seen working again.
      const again = hold("observe");
      const think = holdThinking();
      expect((await lineOf(page))?.action).toBe("Hand back to Juniper");
      await page.getByTestId("control-agent-action").click();
      await until(async () => (await lineOf(page))?.state === "working", "the agent working again");
      // With handoffs the answer's turn is still thinking before its first step: the agent stays at work in between, never seen as done.
      await page.waitForTimeout(1_200);
      expect([(await agentOf(api))?.state, (await lineOf(page))?.state]).toEqual(["working", "working"]);
      think();
      expect(await modeOf(page)).toBe("watching");
      expect(await page.getByTestId("control-view").isVisible()).toBe(true);
      again();
      return null;
    });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    // TO-06: watching first.
    await page.getByTestId("app-computer").tap();
    await page.getByTestId("control-view").waitFor();
    await until(async () => (await lineOf(page))?.state === "working", "the line about the agent");
    expect(await lineOf(page)).toEqual({ state: "working", text: "Juniper is using this computer for “Tidy the desktop”.", action: "Take over" });
    expect([await modeOf(page), await page.getByTestId("control-keyboard").isDisabled(), await page.getByTestId("control-tip").isVisible()]).toEqual(["watching", true, false]);
    await live(page);
    await shot(page, "to06-watching-390");
    const hint = page.getByTestId("control-agent-hint");
    await page.keyboard.press("a");
    await hint.waitFor();
    expect(await hint.innerText()).toBe("Tap Take over to use the computer.");
    await hint.waitFor({ state: "hidden", timeout: 5_000 });
    await tapStage(page);
    await hint.waitFor();
    await page.waitForTimeout(400);
    expect([presses(inputs), controls, (await agentOf(api))?.state]).toEqual([[], [], "working"]);
    // TO-07: Take over.
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    expect(await agentOf(api)).toMatchObject({ state: "paused", by: "control" });
    expect(controls.map(body => JSON.parse(body))).toEqual([{ on: true }]);
    await until(async () => (await lineOf(page))?.state === "yours", "the line in control");
    expect(await lineOf(page)).toEqual({ state: "yours", text: "You're in control. Juniper is waiting.", action: "Hand back to Juniper" });
    expect([await modeOf(page), await page.getByTestId("control-keyboard").isDisabled()]).toEqual(["control", false]);
    // The first time in control, how a finger works (0069): watching showed none, so it comes at Take over.
    expect(await page.getByTestId("control-tip").isVisible()).toBe(true);
    await shot(page, "to07-in-control-390");
    await page.getByTestId("control-tip-ok").click();
    await tapStage(page);
    await until(() => presses(inputs).length > 0, "a tap reaching the computer");
    release();
    const results = await run;
    expect(card).toBe("You're using the computer\n\nJuniper paused while you control Computer page fixture from QA phone. Hand it back when you're done; it looks at the screen again first.");
    expect(results.length).toBe(3);
    pausedStep(way, results[1]);
    expect(results[2]).not.toContain("paused");
    // The agent done while watching: it says so, with Take control; nothing took control by itself after the hand back.
    await until(async () => (await lineOf(page))?.state === "idle", "the line once the agent is done");
    expect(await lineOf(page)).toEqual({ state: "idle", text: "Juniper isn't using the computer right now.", action: "Take control" });
    expect([await modeOf(page), controls.map(body => JSON.parse(body))]).toEqual(["watching", [{ on: true }]]);
    // Take control: the Host takes nothing from input alone after a hand back, so a request for control that didn't get through goes again.
    let refused = false;
    await page.route("**/api/computer/screen/control", route => { if (refused) return route.continue(); refused = true; return route.abort(); });
    await page.getByTestId("control-agent-action").click();
    await until(async () => await modeOf(page) === "control" && (await lineOf(page)) === null, "control taken");
    await page.waitForTimeout(1_500);
    const pressed = bridged().length;
    await tapStage(page);
    await until(() => bridged().slice(pressed).some(event => event.kind === "down"), "a tap reaching the computer");
    expect(refused).toBe(true);
    // Done goes back to the chat it came from.
    await endControl(page);
    await until(async () => await page.evaluate(() => location.hash) === `#/c/${id}`, "back in the chat");
    await page.context().close();
  }, true, gates);
}, 180_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-08b (decision 0092, ${way}) handed back before the agent's card came, it goes on without a card, its next step saying paused so it looks again; input arriving late takes nothing back: a release still reaches the computer, a press or a key held doesn't`, async () => {
  await fixture(true, async ({ phone, api, open, chat, hold, inputs }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    let cards = 0;
    const run = chat(id, [look, look, look], async () => { cards++; return "Continue"; });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await page.getByTestId("app-computer").tap();
    await until(async () => (await lineOf(page))?.state === "working", "watching");
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    await until(async () => (await lineOf(page))?.state === "yours", "in control");
    // A tap while the hand back is on its way presses nothing.
    let handOver!: () => void;
    const handing = new Promise<void>(resolve => { handOver = resolve; });
    await page.route("**/api/computer/hand-back", async route => { await handing; await route.continue(); });
    const sent = inputs().length;
    await page.getByTestId("control-agent-action").click();
    await tapStage(page);
    await page.waitForTimeout(400);
    expect(inputs().slice(sent).filter(event => event.kind !== "up")).toEqual([]);
    handOver();
    await until(async () => (await agentOf(api))?.state === "working" && await modeOf(page) === "watching", "handed back, watching");
    // Input still on its way once control ended takes nothing back: a finger let go reaches the computer (nothing stays held); a press or a key held doesn't.
    const before = inputs().length;
    const late = (body: object) => page.evaluate(body => fetch("/api/computer/screen/input", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(body) }).then(response => response.status), body);
    expect([await late({ type: "mouse", kind: "up", x: 0.5, y: 0.5, button: "left", clicks: 1, modifiers: 0 }),
      await late({ type: "mouse", kind: "down", x: 0.5, y: 0.5, button: "left", clicks: 1, modifiers: 0 }),
      await late({ type: "modifiers", held: ["Meta"] })]).toEqual([200, 200, 200]);
    await page.waitForTimeout(400);
    expect(inputs().slice(before).map(event => event.kind ?? event.type)).toEqual(["up"]);
    expect(await agentOf(api)).toEqual({ chat: "Tidy the desktop", state: "working" });
    expect(await modeOf(page)).toBe("watching");
    release();
    const results = await run;
    expect([cards, JSON.parse(results[1]!)]).toEqual([0, { paused: true }]);
    expect(results[2]).not.toContain("paused");
    await page.context().close();
  }, true, gates);
}, 120_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-10b (decision 0092, ${way}) a device in control whose screen stream dropped while the agent was handed back elsewhere comes back watching it, without taking control again`, async () => {
  await fixture(true, async ({ phone, api, open, chat, hold }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true, streams: true });
    let cards = 0;
    const run = chat(id, [look, look, look], async () => { cards++; return "Continue"; });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await page.getByTestId("app-computer").tap();
    await until(async () => (await lineOf(page))?.state === "working", "watching");
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    await until(async () => (await lineOf(page))?.state === "yours", "in control");
    // The phone's screen stream drops (it reconnects 2 s later, still in control); the agent is handed back at the Mac meanwhile.
    await page.evaluate(() => {
      const streams = (window as unknown as { streams: EventSource[] }).streams.filter(stream => stream.url.includes("/api/computer/screen/stream") && stream.readyState !== 2);
      streams.at(-1)!.dispatchEvent(new Event("error"));
    });
    await until(async () => (await (await api("/api/computer")).json() as { sessions?: unknown[] }).sessions?.length === 0, "the stream gone at the Host");
    expect((await api("/api/computer/hand-back", "POST")).status).toBe(200);
    await until(async () => (await agentOf(api))?.state === "working", "handed back at the Mac");
    await until(async () => await modeOf(page) === "watching" && (await lineOf(page))?.state === "working", "back, watching the agent");
    await page.waitForTimeout(800);
    expect(await agentOf(api)).toEqual({ chat: "Tidy the desktop", state: "working" });
    release();
    const results = await run;
    expect([cards, JSON.parse(results[1]!)]).toEqual([0, { paused: true }]);
    await page.context().close();
  }, true, gates);
}, 120_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-12 (decision 0092, ${way}) the computer locked while the agent works: Take over still pauses it, Unlock from here works in control as before, and Hand back after unlocking lets it go on`, async () => {
  await fixture(true, async ({ phone, api, open, chat, hold, send }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: "#/computer", native: "ios", touch: true });
    let cards = 0;
    const run = chat(id, [look, look, look], async () => { cards++; return "Continue"; });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await live(page);
    await page.getByTestId("computer-agent-now").waitFor();
    // The Mac locks while the agent is in the middle of a step; a tap on its lock screen then opens watching, which says so under the line about the
    // agent, with Unlock from here.
    send({ ...hello, type: "status", locked: true });
    await page.getByTestId("desktop-bar-unlock").waitFor({ timeout: 10_000 });
    await tapStage(page);
    await until(async () => (await lineOf(page))?.state === "working", "watching");
    const bar = page.getByTestId("desktop-lock-bar");
    await bar.waitFor({ timeout: 10_000 });
    const under = async () => { const line = (await page.getByTestId("control-agent").boundingBox())!, below = (await bar.boundingBox())!; return below.y >= line.y + line.height; };
    expect([await page.getByTestId("desktop-lock-bar-text").innerText(), (await lineOf(page))?.state, await under()]).toEqual(["Locked.", "working", true]);
    await shot(page, "to12-locked-watching-390");
    // A touch while watching adds the hint under the line: the bar moves down with it.
    await tapStage(page);
    await page.getByTestId("control-agent-hint").waitFor();
    await page.waitForTimeout(150);
    expect(await under()).toBe(true);
    // Take over: in control, 0070's bar over the lock screen, still under the line.
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    await until(async () => (await lineOf(page))?.state === "yours", "in control");
    await page.waitForTimeout(300);
    expect([await page.getByTestId("desktop-lock-bar-text").innerText(), await under()]).toEqual(["Locked. Type its password on the lock screen.", true]);
    await shot(page, "to12-locked-in-control-390");
    // Unlock from here (0059): the password goes once to the Mac app, which unlocks the Mac; control and the waiting agent stay as they were.
    const typed = hold("unlock_with");
    await page.getByTestId("desktop-lock-bar-unlock").click();
    const dialog = page.getByTestId("unlock-here-dialog");
    await dialog.getByTestId("unlock-here-password").fill("correct horse");
    await dialog.getByTestId("dialog-confirm").click();
    await page.waitForTimeout(500);
    send({ ...hello, type: "status" });
    typed();
    await dialog.waitFor({ state: "hidden", timeout: 10_000 });
    await bar.waitFor({ state: "hidden", timeout: 10_000 });
    expect([await modeOf(page), (await lineOf(page))?.state, (await agentOf(api))?.state]).toEqual(["control", "yours", "paused"]);
    await shot(page, "to12-unlocked-in-control-390");
    // Hand back after unlocking: the agent goes on, looking again first.
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "working" && await modeOf(page) === "watching", "handed back, watching");
    release();
    const results = await run;
    expect([cards, JSON.parse(results[1]!)]).toEqual([0, { paused: true }]);
    expect(results[2]).not.toContain("paused");
    await page.context().close();
  }, true, gates);
}, 120_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-09 (decision 0092, ${way}) leaving control while the agent waits asks to hand back: Not yet leaves it waiting, with Hand back on the chat's card and the Computer page; the sheet's Hand back lets it go on`, async () => {
  await fixture(true, async ({ phone, api, open, chat, hold }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    let cards = 0;
    const sheet = page.getByTestId("hand-back-dialog");
    const run = chat(id, [look, look], async prompt => {
      cards++;
      // The device let go without handing back: the card still says it was taken over from that device.
      expect(prompt.prompt).toBe("You're using the computer\n\nJuniper paused while you control Computer page fixture from QA phone. Hand it back when you're done; it looks at the screen again first.");
      await page.getByTestId("desktop-done").waitFor();
      expect(await page.getByTestId("desktop-done").innerText()).toBe("Hand back to Juniper");
      expect(await page.locator('[data-testid="pending-desktop"] .request-title').innerText()).toBe("You're using the computer");
      await shot(page, "to09-card-390");
      // The Computer page says the agent waits, with Hand back.
      await page.evaluate(() => { location.hash = "#/computer"; });
      const line = page.getByTestId("computer-agent-now");
      await until(async () => (await line.innerText().catch(() => "")).startsWith("Juniper is waiting for you to hand back the computer."), "the waiting line");
      expect(await page.getByTestId("computer-agent-now-hand-back").innerText()).toBe("Hand back");
      await shot(page, "to09-computer-page-waiting-390");
      // Back in the chat, the icon opens control at once (the agent waits); leaving asks again, and Hand back lets it go on.
      await page.evaluate(target => { location.hash = target; }, `#/c/${id}`);
      await page.getByTestId("app-computer").tap();
      await until(async () => (await lineOf(page))?.state === "yours", "in control again");
      await endControl(page);
      await sheet.waitFor();
      await sheet.getByTestId("dialog-confirm").click();
      await until(async () => await page.evaluate(() => location.hash) === `#/c/${id}`, "back in the chat after handing back");
      return null;
    });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await page.getByTestId("app-computer").tap();
    await until(async () => (await lineOf(page))?.state === "working", "watching");
    await page.getByTestId("control-agent-action").click();
    await until(async () => (await lineOf(page))?.state === "yours", "in control");
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    await endControl(page);
    await sheet.waitFor();
    expect(await sheet.innerText()).toContain("Hand back to Juniper?");
    expect(await sheet.innerText()).toContain("Juniper looks at the screen again before going on.");
    expect(await sheet.getByTestId("dialog-cancel").innerText()).toBe("Not yet");
    await shot(page, "to09-sheet-390");
    await sheet.getByTestId("dialog-cancel").click();
    await until(async () => await page.evaluate(() => location.hash) === `#/c/${id}`, "back in the chat");
    expect(await agentOf(api)).toMatchObject({ state: "paused", by: "control" });
    release();
    const results = await run;
    expect([cards, results.length]).toEqual([1, 2]);
    pausedStep(way, results[1]);
    await page.context().close();
  }, true, gates);
}, 180_000);

for (const [way, gates] of takeOverModes) test(`Computer page TO-10/11 (decision 0092, ${way}) another device taking over is said as waiting; Hand back on the chat's card ends control on the device holding it, which goes back to watching; someone at the Mac is said the same way, with Hand back on the Computer page`, async () => {
  await fixture(true, async ({ phone, pair, api, open, chat, hold, send }) => {
    await nameAgent(api);
    const id = await titled(api, "Tidy the desktop");
    const other = await pair("QA tablet");
    // TO-10: the phone watches while the tablet takes over; Hand back on the chat's card.
    let release = hold("observe");
    const page = await open(phone.cookie, 390, { hash: `#/c/${id}`, native: "ios", touch: true });
    const tablet = await open(other.cookie, 390, { hash: "#/computer", touch: true, language: "zh", dark: true });
    const run = chat(id, [look, look, look], async prompt => {
      expect(prompt.prompt).toContain("from QA tablet");
      const again = hold("observe");
      const chatPage = await open(phone.cookie, 390, { hash: `#/c/${id}`, touch: true, language: "zh", dark: true });
      await chatPage.getByTestId("desktop-done").waitFor();
      expect(await chatPage.getByTestId("desktop-done").innerText()).toBe("交还给 Juniper");
      expect(await chatPage.locator('[data-testid="pending-desktop"] .request-prompt').innerText())
        .toBe("你正在用 QA tablet 控制 Computer page fixture，Juniper 已暂停。用完后交还给它，它会先重新看一遍屏幕。");
      await shot(chatPage, "to10-card-390-zh-dark");
      await chatPage.getByTestId("desktop-done").click();
      await until(async () => await modeOf(tablet) === "watching" && (await lineOf(tablet))?.state === "working", "the tablet back to watching");
      await until(async () => (await lineOf(page))?.state === "working", "the phone sees the agent working");
      await chatPage.context().close();
      again();
      return null;
    });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await page.getByTestId("app-computer").tap();
    await until(async () => (await lineOf(page))?.state === "working", "the phone watching");
    await live(tablet);
    // The tablet opened before the agent started: it taps once its page says the agent is at work.
    await tablet.getByTestId("computer-agent-now").waitFor();
    await tapStage(tablet);
    await until(async () => (await lineOf(tablet))?.state === "working", "the tablet watching");
    expect((await lineOf(tablet))?.text).toBe("Juniper 正在为“Tidy the desktop”使用这台电脑。");
    await shot(tablet, "to10-watching-390-zh-dark");
    await tablet.getByTestId("control-agent-action").click();
    await until(async () => (await agentOf(api))?.state === "paused", "the agent paused");
    await until(async () => (await lineOf(page))?.state === "waiting", "the phone told the agent waits");
    expect(await lineOf(page)).toEqual({ state: "waiting", text: "Juniper is waiting for you to hand back the computer.", action: "Hand back to Juniper" });
    release();
    pausedStep(way, (await run)[1]);
    await until(async () => (await lineOf(page))?.state === "idle", "the agent done");
    await endControl(page);
    await endControl(tablet);
    await tablet.context().close();
    // TO-11: someone at the Mac while the phone watches: a tap doesn't take control; Hand back on the Computer page.
    release = hold("observe");
    let card = "";
    const local = chat(id, [look, look, look], async prompt => {
      card = prompt.prompt;
      const again = hold("observe");
      expect(await lineOf(page)).toEqual({ state: "local", text: "Someone is using the Mac. Juniper is waiting.", action: "Hand back to Juniper" });
      await endControl(page);
      await until(async () => await page.evaluate(() => location.hash) === `#/c/${id}`, "back in the chat");
      await page.evaluate(() => { location.hash = "#/computer"; });
      await page.getByTestId("computer-agent-now-hand-back").click();
      await until(async () => (await agentOf(api))?.state === "working", "the agent working again");
      again();
      return null;
    });
    await until(async () => (await agentOf(api))?.state === "working", "the agent working");
    await page.getByTestId("app-computer").tap();
    await until(async () => (await lineOf(page))?.state === "working", "watching");
    send({ type: "local-input" });
    await until(async () => (await lineOf(page))?.state === "local", "the line about someone at the Mac");
    await shot(page, "to11-someone-at-the-mac-390");
    await tapStage(page);
    await page.waitForTimeout(500);
    expect([await modeOf(page), (await agentOf(api))?.by]).toEqual(["watching", "local"]);
    release();
    pausedStep(way, (await local)[1]);
    expect(card).toBe("You're using the computer\n\nSomeone is using the mouse or keyboard on Computer page fixture. Juniper is waiting; hand it back when you're done.");
    await page.context().close();
  }, true, gates);
}, 240_000);

// Decision 0093 (CT-08): the Permissions page's Computer group, on the Mac and on a paired phone. The bridge answers steps as QA Vault, so that's the app the agent used.
const trustGates = { ...simpleGates, OPENOX_COMPUTER_TRUST: "1" };
const fitsWidth = (page: Page) => page.evaluate(() => {
  const root = document.querySelector<HTMLElement>('[data-testid="permission-page"]')!;
  const outside = [...root.querySelectorAll<HTMLElement>("*")].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5);
  return document.documentElement.scrollWidth <= innerWidth && outside.length === 0;
});
const pickers = (page: Page) => page.locator('[data-testid="permission-page"] .permission-policy').allInnerTexts().then(texts => texts.map(text => text.trim()));
const permissionGroups = async (page: Page) => {
  const manage = page.getByTestId("permission-objects");
  await manage.locator(".permission-drill").first().waitFor({ timeout: 15_000 });
  return manage.evaluate(node => Array.from(node.querySelectorAll(".permission-drill"), control => control.getAttribute("data-testid")));
};

test("Computer page CT-08 (decision 0093) Settings › Permissions › Manage › Computer on the Mac at 1280 and a paired phone at 390, in English (light) and Chinese (dark): the steps with their defaults, the app the agent used, the notes; a change from the phone saves; Reset restores the defaults", async () => {
  await fixture(true, async ({ api, as, mac, phone, open, chat }) => {
    await nameAgent(api);
    const id = await titled(api, "Check the vault");
    await chat(id, [call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false })], async () => "Approve once");
    const words = {
      en: { group: "Computer", steps: "Steps on the computer", apps: "Apps", use: "Use QA Vault", allow: "Allow", ask: "Ask",
        labels: ["Run or stop something in a terminal", "Change a system setting", "Delete files for good", "Install software", "Move files to the Trash"],
        note: `Everything else Juniper does on the computer runs without asking. Final steps (send, pay, buy, book, order, subscribe, delete) ask, as in the browser; only messages in an app where you chose Always approve don’t. In a terminal, commands that only look and everyday work with files on this computer don’t ask, unless you choose Ask above. Passwords, codes and card details are always yours to type.`,
        appNote: "Ask: Juniper asks before each step in QA Vault. Deny: Juniper won't use QA Vault." },
      zh: { group: "电脑", steps: "在电脑上的操作", apps: "应用", use: "使用 QA Vault", allow: "允许", ask: "询问",
        labels: ["在终端里运行或停止程序", "更改系统设置", "彻底删除文件", "安装软件", "把文件移到废纸篓"],
        note: `Juniper 在电脑上的其他操作都会直接进行。发送、付款、购买、预订、下单、订阅、删除这类最后一步会先问你，和浏览器里一样；只有你选过“始终批准”的 App，发消息时不再问。在终端里，只查看的命令和处理本机文件的日常操作不会问，除非你在上面选了“询问”。密码、验证码和银行卡信息始终由你自己填写。`,
        appNote: "选“询问”：Juniper 在 QA Vault 里的每一步都会先问你。选“拒绝”：Juniper 不会使用 QA Vault。" },
    } as const;
    const policyOf = async (action: string) => ((await (await api("/api/permissions/@muse")).json()) as { objects: { computer: { actions: { id: string; policy: string | null }[] }[] } })
      .objects.computer[0]!.actions.find(row => row.id === action)!.policy;
    for (const [who, cookie, width] of [["mac", mac, 1280], ["phone", phone.cookie, 390]] as const) for (const [language, dark] of [["en", false], ["zh", true]] as const) {
      const say = words[language], name = `ct08-${who}-${language}`;
      const page = await open(cookie, width, { language, dark, touch: who === "phone" });
      await page.evaluate(() => { location.hash = "#/settings/permissions"; });
      // Computer comes last under Manage, with the steps and the one app.
      const groups = await permissionGroups(page);
      expect(groups.at(-1)).toBe("permission-group-computer");
      expect((await page.getByTestId("permission-group-computer").innerText()).split(/\n+/).map(text => text.trim()).filter(Boolean)).toEqual([say.group, "2"]);
      await page.getByTestId("permission-group-computer").click();
      await page.getByTestId("permission-object-@computer").waitFor();
      expect(await page.getByTestId("permission-object-@computer").innerText()).toContain(say.steps);
      const listed = await page.getByTestId("permission-page").innerText();
      for (const text of [say.apps, "QA Vault"]) expect(listed).toContain(text);
      expect(await fitsWidth(page)).toBe(true);
      await shot(page, `${name}-group`);
      // The steps: five pickers with their defaults, Reset and the note.
      await page.getByTestId("permission-object-@computer").click();
      await page.getByTestId("permission-policy-ox.computer.terminal").waitFor();
      const steps = await page.getByTestId("permission-page").innerText();
      expect(await page.locator("#settings-title:visible").innerText()).toBe(say.steps);
      for (const text of [...say.labels, say.note]) expect(steps).toContain(text);
      expect(steps).not.toContain(hostName);
      expect(await pickers(page)).toEqual([say.ask, say.ask, say.ask, say.ask, say.allow]);
      expect(await fitsWidth(page)).toBe(true);
      await shot(page, `${name}-steps`, who === "phone" ? 1100 : undefined);
      if (who === "phone" && language === "en") {
        // A change from the paired phone saves on the Host and shows Saved; Reset (after a question) puts the default back.
        await page.getByTestId("permission-policy-ox.computer.terminal").click();
        await page.getByTestId("permission-option-allow").click();
        await page.getByTestId("permission-policy-ox.computer.terminal").filter({ hasText: say.allow }).waitFor({ timeout: 10_000 });
        expect(await policyOf("ox.computer.terminal")).toBe("allow");
        await shot(page, `${name}-allowed`);
        await page.getByTestId("permission-reset-object").click();
        await page.getByTestId("dialog-confirm").click();
        await page.getByTestId("permission-policy-ox.computer.terminal").filter({ hasText: say.ask }).waitFor({ timeout: 10_000 });
        expect(await policyOf("ox.computer.terminal")).toBeNull();
      }
      // The app: one picker (Allow), Reset and its note.
      await page.locator('[data-testid="settings-back"]:visible').click();
      await page.getByTestId("permission-object-com.openox.qa.vault").click();
      await page.getByTestId("permission-policy-ox.computer.app:com.openox.qa.vault").waitFor();
      // The row's own label (the note mentions the app too).
      expect(await page.locator('[data-testid="permission-action"] .permission-row-title').allInnerTexts()).toEqual([say.use]);
      expect(await page.getByTestId("permission-page").innerText()).toContain(say.appNote);
      expect(await pickers(page)).toEqual([say.allow]);
      expect(await fitsWidth(page)).toBe(true);
      await shot(page, `${name}-app`);
      await page.context().close();
    }
    // An app the Mac's own rules block (set only at the Mac) shows Deny, which can't be changed here, and says why.
    expect((await as(mac, "/api/computer/agent/apps", "PUT", { mode: "all", rules: { "com.openox.qa.vault": "block" } })).status).toBe(200);
    const page = await open(phone.cookie, 390, { language: "zh", dark: true, touch: true });
    await page.evaluate(() => { location.hash = "#/settings/permissions"; });
    await page.getByTestId("permission-group-computer").click();
    await page.getByTestId("permission-object-com.openox.qa.vault").click();
    const picker = page.getByTestId("permission-policy-ox.computer.app:com.openox.qa.vault");
    await picker.waitFor();
    expect([(await picker.innerText()).trim(), await picker.isDisabled(), (await page.getByTestId("permission-page").innerText()).includes("这是在电脑上直接设置的。")])
      .toEqual(["拒绝", true, true]);
    await shot(page, "ct08-phone-zh-app-set-on-mac");
    await page.context().close();
  }, true, trustGates);
}, 240_000);

test("Computer page CT-09 (decision 0093) a step set to Ask: the card in the chat says what it runs (the whole command once the line is known, else its end), in Chinese on a phone and English on the Mac", async () => {
  stepWindow = { app: { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 }, title: "zsh",
    elements: [{ id: "t1", role: "AXTextArea", label: "Shell", x: 0, y: 0.05, width: 1, height: 0.9 }] };
  try {
    await fixture(true, async ({ api, mac, phone, open, chat }) => {
      await nameAgent(api);
      for (const [who, cookie, width, language, dark] of [["phone", phone.cookie, 390, "zh", true], ["mac", mac, 1280, "en", false]] as const) {
        const id = await titled(api, "Terminal");
        const page = await open(cookie, width, { language, dark, touch: who === "phone", hash: `#/c/${id}` });
        const words = language === "zh"
          ? [["在 Terminal 中确认", "运行命令", "git status", "批准这一次", "拒绝"], ["运行命令行里现有的内容", "…ls"]]
          : [["Confirm in Terminal", "Run a command", "git status", "Approve once", "Deny"], ["Run what's on the command line", "…ls"]];
        const cards: boolean[] = [];
        // In a new tab the line is known: the card shows the whole command. After a click it isn't: only what the agent typed at its end.
        await chat(id, [call("open_app", { app: "Terminal" }), call("observe", { screenshot: false }), call("act", { action: "press", key: "ControlOrMeta+t" }),
          call("act", { action: "type", text: "git status" }), call("act", { action: "press", key: "Enter" }), call("act", { action: "click", target: { element: "t1" } }),
          call("act", { action: "type", text: "ls\n" })], async () => {
          const expected = words[cards.length]!;
          const shown = await page.waitForFunction(texts => texts.every(text => document.body.innerText.includes(text)), expected, { timeout: 15_000 }).then(() => true, () => false);
          cards.push(shown);
          await shot(page, `ct09-${who}-${language}-${cards.length}`);
          return "Deny";
        });
        expect(cards).toEqual([true, true]);
        await page.context().close();
      }
    }, true, trustGates);
  } finally { stepWindow = vaultWindow; }
}, 180_000);

test("Computer page CT-08b (decision 0093) without OPENOX_COMPUTER_TRUST the Permissions page has no Computer group and its Manage list is as before", async () => {
  await fixture(true, async ({ phone, open }) => {
    const page = await open(phone.cookie, 390, { touch: true });
    await page.evaluate(() => { location.hash = "#/settings/permissions"; });
    expect(await permissionGroups(page))
      .toEqual(["permission-group-connectors", "permission-group-websites", "permission-group-spaces", "permission-group-scheduledTasks", "permission-group-protocols"]);
    await page.context().close();
  }, true, simpleGates);
}, 90_000);

import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Host } from "../../../../../apps/linux/src/host";
import type { Browser, Page, Response as PageResponse } from "../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./fixtures/one-browser";

// Decision 0082 (WR-29, WR-31, WR-36 in the page): the web workspace as This iPhone shows it, in Chromium at a phone's size: the Host with the iPhone app's own
// gates (read from PhoneCore.swift), the app's bridge as a stand-in that records what the page asks of it, and a scripted model. The app's own scheme and
// WebKit are the Simulator journey's.
const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;
const coreSource = await readFile(join(ROOT, "apps/native/iOS/Phone/PhoneCore.swift"), "utf8");
function coreGates(name: "gates" | "reviewGates") {
  const start = coreSource.indexOf(`static let ${name} = [`);
  const list = start < 0 ? "" : coreSource.slice(start, coreSource.indexOf("]", start));
  return [...list.matchAll(/"(OPENOX_[A-Z_]+)"/g)].map(match => match[1]!);
}
const phoneGates = coreGates("gates");
type Calls = { connect: number; setUp: number; model: number; deleted: number; hosts: number; combine: string[]; away: string[] };
/** `computers`: the app's paired computers (decision 0083, part 2); without it, the bridge is an app from before part 2. Decision 0105 (step 4, 4a-2):
 * `last`, when This iPhone last combined into it (ms), as an app with OX_COMBINE_DIFFERENCE says. */
type Computer = { id: string; name: string; last?: number | null };
type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; onboarded?: boolean; computers?: Computer[];
  /** Decision 0085: an app with the away chat (on its away page, only Wait and Back are asked of it). */
  away?: boolean };
type Phone = { host: Host; origin: string; browser: Browser; api(path: string, method?: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  open(options?: OpenOptions): Promise<Page> };

async function fixture(phone: boolean, work: (fixture: Phone) => Promise<void>, review = false, extra: Record<string, string> = {}) {
  const gates = review ? [...phoneGates, ...coreGates("reviewGates")] : phoneGates;
  const env: Record<string, string> = { ...Object.fromEntries(gates.map(key => [key, "1"])), OPENOX_PHONE_HOST: phone ? "1" : "0", OPENOX_PAIR_PAGE: "0",
    OPENOX_VERTEX_ADC: "0", OPENOX_TAILSCALE_CLI: "", OPENOX_MEDIA_URL: "http://local-media.invalid", ...extra };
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
    const body = await request.json() as { tools?: { function: { name: string } }[]; messages?: { role: string; content: unknown }[] };
    // Sourced work (OPENOX_EVIDENCE_ONLY): a capable model first says what kind of request it is.
    if (body.tools?.length === 1 && body.tools[0]!.function.name === "ox_evidence_route") return new Response(chunk({ role: "assistant", tool_calls: [{ index: 0,
      id: "route-1", type: "function", function: { name: "ox_evidence_route", arguments: JSON.stringify({ kind: "direct", language: "en" }) } }] }) + chunk({}, "tool_calls")
      + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    // "Answer slowly": the chat stays busy for a moment.
    if (JSON.stringify(body.messages?.findLast(message => message.role === "user")?.content ?? "").includes("Answer slowly")) await Bun.sleep(2_500);
    return new Response(chunk({ role: "assistant", content: "Done." }) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await oneBrowser(engines.chromium);
  let host: Host | undefined, server: { stop(force?: boolean): void; port?: number } | undefined;
  try {
    const { Host } = await import("../../../../../apps/linux/src/host");
    const { startServer } = await import("../../../../../apps/linux/src/server");
    host = await Host.open({ data, hostID: "this-iphone", version: "fixture", quiet: true });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const origin = `http://127.0.0.1:${server.port}`;
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => fetch(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"] });
    expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture" })).status).toBe(200);
    // This iPhone's own device, as the core opens it (pairing and the local workspace entry need a computer).
    const session = await host.devices.openWorkspace(host.devices.createWorkspaceGrant().grant, undefined as never, "This iPhone");
    const cookie = `${host.browserCookieName}=${session.token}`;
    const open = async (options: OpenOptions = {}) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light" });
      // The iPhone app's bridge on This iPhone: records each call.
      await context.addInitScript(({ computers, away }: { computers?: Computer[]; away: boolean }) => {
        const calls = { connect: 0, setUp: 0, model: 0, deleted: 0, hosts: 0, combine: [] as string[], away: [] as string[] };
        const state = { computer: "Percy's MacBook", on: true, model: true, active: false, waiting: false, offered: true, chat: true };
        const answer = (kind: string) => () => { calls.away.push(kind); return Promise.resolve({ ...state }); };
        Object.defineProperty(window, "__native", { value: calls });
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", showHosts() { calls.hosts++; }, haptic() {}, edgeToEdge() {},
          connectComputer() { calls.connect++; }, setUpComputer() { calls.setUp++; }, chooseModel() { calls.model++; }, deleteEverything() { calls.deleted++; },
          ...computers ? { combineTargets: async () => computers, combine: async (id: string) => { calls.combine.push(id); return true; } } : {},
          ...away ? { away: Object.freeze({ report: answer("report"), set: answer("set"), chat: async () => { calls.away.push("chat"); return { ok: true }; }, open: answer("open"),
            wait: answer("wait"), resume: answer("resume"), dismissOffer: answer("dismissOffer"), chooseModel: answer("chooseModel"), back: answer("back") }) } : {} }),
          writable: false, configurable: false });
      }, { computers: options.computers, away: options.away === true });
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
      if (options.onboarded !== false) await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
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
/** A finger held on the page (a long press). */
const holdAt = async (page: Page, x: number, y: number, hold: number) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(hold);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
/** From the to-do list, a new to-do's form with a time already past. */
const pastTime = async (page: Page) => {
  await page.getByTestId("todo-new").tap();
  await page.getByTestId("todo-has-time").check();
  await page.getByTestId("todo-due-at").fill("2020-01-06T09:00");
};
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
      // The tab bar: Computer is "Set up a computer" (12b); "+": no services; the sidebar: the line, no Connectors.
      expect(await page.getByTestId("app-tab-computer").count()).toBe(1);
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
      await expect(page.getByTestId("muse-advanced-host").textContent()).resolves.toBe(language === "en" ? "Where OpenOx runs" : "运行位置");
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
      // The to-do page's footnote: the reminders go off on this iPhone (no Host to keep awake).
      await page.goto(`${new URL(page.url()).origin}/#/todos`);
      await expect(page.getByTestId("todo-reminders-note").textContent()).resolves.toBe(language === "en" ? "Reminders go off on this iPhone, even with this page closed."
        : "提醒会在这台 iPhone 上响起，关掉这个页面也一样。");
      // And a time already past, in a new to-do's form, says its one reminder goes off on this iPhone.
      await pastTime(page);
      await expect(page.getByTestId("todo-time-preview").textContent()).resolves.toEndWith(language === "en"
        ? " Past due: the reminder goes off once on this iPhone when it processes this task." : " 这个时间已过，这台 iPhone 处理此事项时会响起一次提醒。");
      await page.context().close();
    }
  });
}, 120_000);

test("Phone pages WR-31 (decision 0082): Settings › Where OpenOx runs shows This iPhone ticked, with Set up a computer and Connect to a computer", async () => {
  await fixture(true, async ({ open }) => {
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh" });
      await openSettings(page);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").tap();
      await page.getByTestId("where-this-iphone").waitFor();
      await expect(page.getByTestId("where-this-iphone").textContent()).resolves.toBe(language === "en" ? "This iPhoneOn this iPhone · Works while the app is open"
        : "这台 iPhone在这台 iPhone 上 · 打开 App 时才工作");
      await expect(page.getByTestId("where-this-iphone-tick").getAttribute("aria-label")).resolves.toBe(language === "en" ? "In use" : "正在使用");
      await shot(page, `wr31-${language}-where`);
      await page.getByTestId("where-connect").tap();
      await page.getByTestId("native-hosts").tap();
      expect(await calls(page)).toMatchObject({ setUp: 0, connect: 1, hosts: 1 });
      // WR-27b (12b): Set up a computer closes Settings and opens the Computer tab's page.
      await page.getByTestId("where-set-up").tap();
      await page.getByTestId("phone-setup").waitFor();
      await page.getByTestId("where-this-iphone").waitFor({ state: "detached" });
      expect(new URL(page.url()).hash).toBe("#/computer");
      await page.context().close();
    }
  });
}, 60_000);

test("Phone pages WR-51/WR-63 (decision 0083, part 2): Where OpenOx runs offers Combine This iPhone into each paired computer, and the core has its package", async () => {
  await fixture(true, async ({ open, api }) => {
    // WR-63: the phone core runs with the app's gates, so its package routes answer.
    expect(phoneGates).toContain("OPENOX_COMBINE");
    const manifest = await api("/api/combine/package?name=Percy%27s%20iPhone&kind=iPhone");
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toMatchObject({ version: 1, device: { name: "Percy's iPhone", kind: "iPhone" } });
    const computers = [{ id: "3F2C7A9E-0000-4000-8000-000000000001", name: "Percy's MacBook Pro" }, { id: "3F2C7A9E-0000-4000-8000-000000000002", name: "Studio" }];
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh", computers });
      await openSettings(page);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").tap();
      await page.getByTestId("where-this-iphone").waitFor();
      // One row per computer, after Connect to a computer and before Switch.
      const rows = page.getByTestId("where-combine");
      await expect(rows.allTextContents()).resolves.toEqual(language === "en"
        ? ["Combine This iPhone into Percy's MacBook ProAdd this iPhone's chats, memory and plans to it. You'll see what happens first.",
          "Combine This iPhone into StudioAdd this iPhone's chats, memory and plans to it. You'll see what happens first."]
        : ["把这台 iPhone 合并到Percy's MacBook Pro把这台 iPhone 上的对话、记忆和计划加到那台电脑上。开始前会先告诉你具体会怎样。",
          "把这台 iPhone 合并到Studio把这台 iPhone 上的对话、记忆和计划加到那台电脑上。开始前会先告诉你具体会怎样。"]);
      expect(await page.locator(".setting-row").evaluateAll(found => found.map(row => row.getAttribute("data-testid")))).toEqual(
        ["where-this-iphone", "where-set-up", "where-connect", "where-combine", "where-combine", "native-hosts"]);
      await shot(page, `wr51-${language}-where`);
      // A tap closes Settings (the app's sheet takes over) and asks the app to join that computer.
      await rows.nth(1).tap();
      await page.getByTestId("where-this-iphone").waitFor({ state: "detached" });
      expect((await calls(page)).combine).toEqual([computers[1]!.id]);
      await page.context().close();
    }
    // No computer paired, and an app from before part 2: no Combine row.
    for (const options of [{ computers: [] }, {}]) {
      const page = await open(options);
      await openSettings(page);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").tap();
      await page.getByTestId("where-connect").waitFor();
      expect(await page.getByTestId("where-combine").count()).toBe(0);
      await page.context().close();
    }
  });
}, 90_000);

test("Phone pages OA-04 (decision 0105, step 4, 4a-2): Where OpenOx runs says when This iPhone last combined into each computer: the time when it was today, the date otherwise; a computer it never combined into keeps the row's own line", async () => {
  await fixture(true, async ({ open }) => {
    const earlier = Date.now() - 5 * 86_400_000, now = Date.now() - 60_000;
    const computers = [{ id: "3F2C7A9E-0000-4000-8000-000000000001", name: "Percy's MacBook Pro", last: earlier },
      { id: "3F2C7A9E-0000-4000-8000-000000000002", name: "Studio", last: now }, { id: "3F2C7A9E-0000-4000-8000-000000000003", name: "Old Mac", last: null }];
    for (const language of ["en", "zh"] as const) {
      const zh = language === "zh", page = await open({ language, dark: zh, computers });
      await openSettings(page);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").tap();
      await page.getByTestId("where-this-iphone").waitFor();
      // As the page's own Intl writes them, in its time zone.
      const [day, time, today] = await page.evaluate(([earlierAt, nowAt, chinese]) => [
        new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(new Date(earlierAt)),
        new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(nowAt)),
        new Date(nowAt).toDateString() === new Date().toDateString()] as const, [earlier, now, zh] as [number, number, boolean]);
      const todayDay = await page.evaluate(([at, chinese]) => new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(new Date(at)),
        [now, zh] as [number, boolean]);
      const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
      expect((await page.getByTestId("where-combine").locator(".setting-description").allTextContents()).map(plain)).toEqual(zh
        ? [`上次合并：${day}`, today ? plain(`上次合并：今天 ${time}`) : `上次合并：${todayDay}`, "把这台 iPhone 上的对话、记忆和计划加到那台电脑上。开始前会先告诉你具体会怎样。"]
        : [`Last combined ${day}`, today ? plain(`Last combined at ${time}`) : `Last combined ${todayDay}`, "Add this iPhone's chats, memory and plans to it. You'll see what happens first."]);
      await shot(page, `oa04-${language}-where`);
      await page.context().close();
    }
  });
}, 60_000);

test("Phone pages WR-67 (decision 0083, part 2b): This iPhone put away is read-only: each change is refused and nothing changes; reads, Export and the app's reminder actions work", async () => {
  await fixture(true, async ({ host, api }) => {
    const read = async (path: string, method = "GET", body?: unknown) => {
      const response = await api(path, method, body, method === "POST" && path === "/api/goals" ? { "idempotency-key": crypto.randomUUID() } : {});
      return { status: response.status, body: await response.json().catch(() => ({})) as any };
    };
    // This iPhone's data: a chat with a reply, a goal, memory and a skill of its own.
    const chat = (await read("/api/conversations", "POST", {})).body.id as number;
    expect((await read(`/api/conversations/${chat}/messages`, "POST", { text: "Hello from the iPhone", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    for (let tries = 0; (await read(`/api/conversations/${chat}`)).body.busy !== false && tries < 100; tries++) await Bun.sleep(100);
    expect((await read("/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" })).status).toBe(201);
    const review = (await read("/api/review")).body;
    expect((await read("/api/review/memory", "PUT", { text: "# Memory\n\n- Likes tea\n", expectedSourceRevision: review.memory.revision })).status).toBe(200);
    expect((await read("/api/skills", "POST", { name: "packing-list", description: "Use when packing for a trip.", instructions: "List what to pack." })).status).toBeLessThan(300);
    const before = { chats: (await read("/api/conversations")).body, chat: (await read(`/api/conversations/${chat}`)).body, goals: (await read("/api/goals")).body,
      memory: (await read("/api/review")).body.memory.text, skills: (await read("/api/skills")).body, model: (await read("/api/settings")).body.defaultModel };

    host.setReadOnly({ kind: "backup", until: "2026-12-15T17:42:00.000Z" });
    expect((await read("/api/session")).body.readOnly).toEqual({ kind: "backup", until: "2026-12-15T17:42:00.000Z" });
    const goal = before.goals.goals[0];
    const changes: [string, string, unknown][] = [
      [`/api/conversations/${chat}/messages`, "POST", { text: "Another one", attachments: [], requestId: crypto.randomUUID() }],
      ["/api/conversations", "POST", {}],
      [`/api/conversations/${chat}`, "PATCH", { title: "Renamed" }],
      [`/api/conversations/${chat}`, "DELETE", undefined],
      ["/api/goals", "POST", { title: "Run a 10k", outcome: "Finish one" }],
      [`/api/goals/${goal.id}`, "PATCH", { expectedRevision: goal.revision, notes: "Lessons on Tuesdays" }],
      ["/api/review/memory", "PUT", { text: "# Memory\n\n- Likes coffee\n", expectedSourceRevision: review.memory.revision }],
      ["/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture" }],
      ["/api/skills/packing-list/enabled", "PUT", { enabled: false }],
    ];
    for (const [path, method, body] of changes) {
      const answer = await read(path, method, body);
      expect([path, method, answer.status, answer.body.code]).toEqual([path, method, 403, "read_only"]);
      expect(answer.body.error).toBe("This iPhone's OpenOx is put away, so it can't be changed. Use it again to make changes.");
    }
    const upload = await api(`/api/conversations/${chat}/attachments?name=note.txt`, "POST", "A note");
    expect([upload.status, ((await upload.json()) as { code?: string }).code]).toEqual([403, "read_only"]);
    // Nothing changed, and every read still answers.
    const after = { chats: (await read("/api/conversations")).body, chat: (await read(`/api/conversations/${chat}`)).body, goals: (await read("/api/goals")).body,
      memory: (await read("/api/review")).body.memory.text, skills: (await read("/api/skills")).body, model: (await read("/api/settings")).body.defaultModel };
    expect(after).toEqual(before);
    expect(after.chat.messages.filter((message: { role: string }) => message.role === "user").length).toBe(1);
    // Export, and the app's reminder actions, still go through.
    const exported = await api("/api/data-controls/exports", "POST", {});
    expect([exported.status, exported.headers.get("content-type")]).toEqual([200, "application/vnd.openox.content+zip"]);
    await exported.arrayBuffer();
    expect((await read("/api/combine/package/reminders", "POST", { action: "release", ids: [] })).status).toBe(200);

    // The archive: no date, and still read-only.
    host.setReadOnly({ kind: "archive" });
    expect((await read("/api/session")).body.readOnly).toEqual({ kind: "archive" });
    expect((await read("/api/goals", "POST", { title: "Run a 10k", outcome: "Finish one" })).body.code).toBe("read_only");
    // Used again: changes work again.
    host.setReadOnly(null);
    expect((await read("/api/session")).body.readOnly).toBeUndefined();
    expect((await read("/api/goals", "POST", { title: "Run a 10k", outcome: "Finish one" })).status).toBe(201);
  });
}, 60_000);

test("Phone pages WR-68 (decision 0083, part 2b): This iPhone put away reads as it was, every page says it's read-only, and nothing sends, queues or changes", async () => {
  await fixture(true, async ({ host, api, open }) => {
    const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
    expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Hello from the iPhone", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    for (let tries = 0; tries < 100; tries++) {
      const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] };
      if (!view.busy && view.messages.at(-1)?.role === "assistant") break;
      await Bun.sleep(100);
    }
    await host.profile.phoneCard(id, { type: "memory", text: "Allergic to peanuts" });
    expect((await api("/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" }, { "idempotency-key": "sail" })).status).toBe(201);
    const messagesOf = async () => ((await (await api(`/api/conversations/${id}`)).json()) as { messages: unknown[] }).messages.length;
    const goalOf = async () => ((await (await api("/api/goals")).json()) as { goals: { id: string; title: string }[] }).goals[0]!;
    const goal = await goalOf();
    const before = await messagesOf();
    for (const [language, dark, kind] of [["en", false, "backup"], ["zh", true, "archive"]] as const) {
      host.setReadOnly(kind === "backup" ? { kind, until: "2026-12-15T17:42:00.000Z" } : { kind });
      const page = await open({ language, dark, hash: `#/c/${id}`, computers: [{ id: "studio", name: "Studio Mac" }] });
      // A notice waiting in the chat (as CS-16 has one): a read-only copy marks nothing read, and says nothing about it.
      let marked = 0;
      await page.route(`**/api/notifications?conversationId=${id}`, route => route.fulfill({ json: { available: true, conversationId: id, ids: [crypto.randomUUID()],
        unreadCount: 1, limit: 100 } }));
      await page.route("**/api/notifications/read", route => { marked++; return route.fulfill({ status: 500, json: {} }); });
      await page.reload();
      const { errors } = watch(page), refused: string[] = [];
      const onResponse = (response: PageResponse) => { if (response.status() === 403) refused.push(new URL(response.url()).pathname); };
      page.on("response", onResponse);
      const lines = { en: { backup: "Read-only · Backup", archive: "Read-only · Archived" }, zh: { backup: "只读 · 备份", archive: "只读 · 已归档" } };
      const line = lines[language][kind];
      const why = language === "en" ? "This is a read-only copy. To make changes, use it again from Hosts." : "这是只读副本。要修改，请在“主机”里重新使用。";
      // The chat reads as it was, under the line.
      const pill = page.getByTestId("read-only-pill");
      await pill.waitFor();
      await expect(pill.textContent()).resolves.toBe(line);
      await page.locator("text=Hello from the iPhone >> visible=true").first().waitFor();
      const box = page.getByTestId("composer-input");
      await expect(box.getAttribute("placeholder")).resolves.toBe(language === "en" ? "Read-only" : "只读");
      await expect(box.evaluate(element => (element as HTMLTextAreaElement).readOnly)).resolves.toBe(true);
      for (let tries = 0; tries < 6; tries++) { await page.evaluate(() => window.dispatchEvent(new Event("focus"))); await page.waitForTimeout(250); }
      expect([marked, await page.getByTestId("chat-notice-feedback").count()]).toEqual([0, 0]);
      await shot(page, `wr68-${language}-${kind}-chat`);
      // The message box, and a card's button: each says why, once, with Hosts.
      await box.tap();
      const toast = page.getByTestId("toast-info").filter({ hasText: why });
      await toast.waitFor();
      await shot(page, `wr68-${language}-${kind}-why`);
      await page.getByTestId("phone-card").getByRole("button").first().tap();
      await page.waitForTimeout(400);
      expect(await page.getByTestId("toast-info").filter({ hasText: why }).count()).toBe(1);
      // Enter in the box (no tap) doesn't send either: what's there stays, and nothing shows as sent.
      await box.evaluate(element => {
        (element as HTMLTextAreaElement).value = "Try this";
        // Watched from now on: a message drawn as sent, even for a moment, puts its words into the page.
        const seen = { sent: false };
        Object.defineProperty(window, "__sent", { value: seen, configurable: true });
        new MutationObserver(() => { if (document.body.textContent?.includes("Try this")) seen.sent = true; }).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await box.press("Enter");
      await page.waitForTimeout(500);
      await expect(box.inputValue()).resolves.toBe("Try this");
      expect(await page.evaluate(() => (window as unknown as { __sent: { sent: boolean } }).__sent.sent)).toBe(false);
      await box.evaluate(element => { (element as HTMLTextAreaElement).value = ""; });
      await toast.getByTestId("toast-action").tap();
      expect((await calls(page)).hosts).toBe(1);
      // The line opens the app's Hosts sheet too.
      await pill.tap();
      expect((await calls(page)).hosts).toBe(2);
      // A long press on the reply keeps Copy and Select; reactions and Reply say why.
      const reply = (await page.locator(".markdown", { hasText: "Done." }).first().boundingBox())!;
      await holdAt(page, reply.x + Math.min(30, reply.width / 2), reply.y + reply.height / 2, 700);
      await page.getByTestId("press-layer").waitFor();
      const enabled = await page.getByTestId("press-menu").locator(".press-item").evaluateAll(items => items.map(item => [item.textContent, !(item as HTMLButtonElement).disabled]));
      expect(enabled.filter(([, on]) => on).map(([label]) => label)).toEqual(language === "en" ? ["Copy", "Select"] : ["复制", "选择"]);
      expect(await page.getByTestId("press-reactions").locator("button").evaluateAll(buttons => buttons.every(button => (button as HTMLButtonElement).disabled))).toBe(true);
      await expect(page.getByTestId("press-away-note").innerText()).resolves.toBe(why);
      await shot(page, `wr68-${language}-${kind}-press`);
      await page.keyboard.press("Escape");
      await page.getByTestId("press-layer").waitFor({ state: "detached" });
      // Goals reads as it was, with the line.
      await page.goto(`${new URL(page.url()).origin}/#/goals`);
      await page.getByText("Learn to sail").first().waitFor();
      await expect(page.getByTestId("read-only-pill").textContent()).resolves.toBe(line);
      await shot(page, `wr68-${language}-${kind}-goals`);
      // Starting a goal, or ticking one off, says why instead: no dialog opens and the goal stays as it was.
      await page.getByTestId("goal-create-health").tap();
      await page.getByTestId("toast-info").filter({ hasText: why }).waitFor();
      expect(await page.locator("dialog[open]").count()).toBe(0);
      await page.locator('[data-testid^="goal-complete-"]').first().tap();
      await expect(page.locator('[data-testid^="goal-complete-"]').first().isChecked()).resolves.toBe(false);
      await page.waitForTimeout(4_500);
      await page.getByTestId(`goal-row-menu-${goal.id}`).tap();
      await page.getByTestId("goal-rename").tap();
      await page.getByTestId("dialog-input").fill("Learn to row");
      await page.getByTestId("dialog-confirm").tap();
      await page.getByTestId("toast-info").filter({ hasText: why }).waitFor();
      expect((await goalOf()).title).toBe("Learn to sail");
      // Where OpenOx runs: no Combine rows while put away.
      await openSettings(page);
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("muse-advanced-host").tap();
      await page.getByTestId("where-this-iphone").waitFor();
      await page.waitForTimeout(600);
      expect(await page.getByTestId("where-combine").count()).toBe(0);
      // Nothing was sent, queued or changed, and the page asked for no change the core had to refuse.
      expect(await messagesOf()).toBe(before);
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => /queue/i.test(key) && (localStorage.getItem(key) ?? "[]") !== "[]"))).toEqual([]);
      expect(refused).toEqual([]);
      expect(errors).toEqual([]);
      page.off("response", onResponse);
      await page.close();
      await page.context().close();
    }
    // In use again: no line, and the box sends.
    host.setReadOnly(null);
    const page = await open({ hash: `#/c/${id}` });
    await page.locator("text=Hello from the iPhone >> visible=true").first().waitFor();
    expect(await page.getByTestId("read-only-pill").count()).toBe(0);
    await expect(page.getByTestId("composer-input").getAttribute("placeholder")).resolves.not.toBe("Read-only");
    await page.context().close();
  });
}, 120_000);

test("Phone pages (decision 0082): This iPhone's agent panel shows its list (what's scheduled) without an error: watches, which need a computer, are none there", async () => {
  await fixture(true, async ({ api, open }) => {
    expect(await (await api("/api/watches")).json()).toEqual({ available: false });
    for (const language of ["en", "zh"] as const) {
      const page = await open({ language, dark: language === "zh" });
      await page.getByTestId("agent-presence-avatar").tap();
      await page.locator('[data-testid="muse-task-count"], [data-testid="muse-agent-error"]').first().waitFor();
      expect({ error: await page.getByTestId("muse-agent-error").count(), list: await page.getByTestId("muse-task-count").count() }).toEqual({ error: 0, list: 1 });
      expect(await page.getByTestId("muse-agent-body").textContent()).not.toContain(language === "en" ? "That didn't work" : "操作没有完成");
      await shot(page, `agent-panel-${language}`);
      await page.context().close();
    }
  });
}, 60_000);

test("Phone pages WR-27a/b/d (decision 0082, 12b): the Computer tab on This iPhone is Set up a computer, which the line opens and calls nothing on the Host", async () => {
  await fixture(true, async ({ open }) => {
    for (const [language, dark] of [["en", false], ["zh", true], ["en", true], ["zh", false]] as const) {
      const page = await open({ language, dark });
      const asked: string[] = [];
      page.on("request", request => { const path = new URL(request.url()).pathname; if (/^\/api\/(computer|devices)/.test(path)) asked.push(path); });
      await page.getByTestId("app-tab-computer").tap();
      await page.getByTestId("phone-setup").waitFor();
      expect(new URL(page.url()).hash).toBe("#/computer");
      const text = await page.getByTestId("phone-setup").innerText();
      for (const words of language === "en"
        ? ["Set up a computer", "OpenOx is running on this iPhone. It works while the app is open.", "What a computer adds", "Keeps working while you're away",
          "Works from all your devices", "How to connect one", "Get OpenOx on your computer", "Scan its code with this iPhone", "The Mac app can't be downloaded publicly yet."]
        : ["设置电脑", "OpenOx 现在运行在这台 iPhone 上，只在打开 App 时工作。", "电脑能多做什么", "你不在时也继续工作", "所有设备都能用", "怎么连接", "在电脑上安装 OpenOx",
          "用这台 iPhone 扫描它显示的二维码", "Mac App 暂时还不能公开下载。"]) expect(text).toContain(words);
      for (const missing of ["computer-overview", "computer-screen", "computer-devices", "computer-connection", "computer-agent"]) expect(await page.getByTestId(missing).count()).toBe(0);
      await shot(page, `wr27-${language}-${dark ? "dark" : "light"}-setup`);
      await page.getByTestId("phone-setup-scan").tap();
      expect((await calls(page)).connect).toBe(1);
      // I'll do it later: Main chat.
      await page.getByTestId("phone-setup-later").tap();
      await page.waitForFunction(() => location.hash === "#/main");
      // The line under the agent's name opens it too.
      await page.getByTestId("app-menu-button").tap();
      await page.getByTestId("app-sidebar-where").tap();
      await page.getByTestId("phone-setup").waitFor();
      expect(new URL(page.url()).hash).toBe("#/computer");
      expect(asked).toEqual([]);
      await page.context().close();
    }
  });
}, 120_000);

test("Phone pages WR-25h (decision 0082, 12b): This iPhone's cards after a reply, in English and Chinese, light and dark, and what their buttons do", async () => {
  await fixture(true, async ({ host, api, open }) => {
    const future = new Date(Date.now() + 3 * 86_400_000).toISOString(), zone = "America/Los_Angeles";
    const chat = async () => {
      const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Check the price of gold every morning", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
      for (let tries = 0; tries < 100; tries++) {
        const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] };
        if (!view.busy && view.messages.at(-1)?.role === "assistant") break;
        await Bun.sleep(100);
      }
      const add = (card: Parameters<Host["profile"]["phoneCard"]>[1]) => host.profile.phoneCard(id, card);
      await add({ type: "capability", kind: "scheduled", remindAt: future, timeZone: zone, reminder: "Check the price of gold" });
      await add({ type: "capability", kind: "website", url: "https://example.com/book" });
      await add({ type: "capability", kind: "folders" });
      await add({ type: "line", kind: "computer" });
      await add({ type: "memory", text: "Allergic to peanuts" });
      await add({ type: "reminder", text: "Pay the rent", dueAt: future, timeZone: zone });
      return id;
    };
    const fresh = await chat(), pressed = await chat();
    for (const [language, dark] of [["en", false], ["zh", true], ["en", true], ["zh", false]] as const) {
      const page = await open({ language, dark, hash: `#/c/${fresh}` });
      await page.getByTestId("phone-card").first().waitFor();
      const cards = page.getByTestId("phone-card");
      expect(await cards.count()).toBe(5);
      expect(await cards.evaluateAll(list => list.map(card => `${card.getAttribute("data-type")}:${card.getAttribute("data-kind") ?? ""}`)))
        .toEqual(["capability:scheduled", "capability:website", "capability:folders", "memory:", "reminder:"]);
      // After the reply, in the order the Host added them.
      const after = await page.evaluate(() => {
        const reply = [...document.querySelectorAll(".markdown")].find(element => element.textContent?.includes("Done."));
        const card = document.querySelector('[data-testid="phone-card"]');
        return !!reply && !!card && !!(reply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      expect(after).toBe(true);
      const scheduled = cards.nth(0);
      await expect(scheduled.innerText()).resolves.toContain(language === "en" ? "This needs a computer that stays on" : "这件事需要一台一直开着的电脑");
      await expect(scheduled.getByTestId("phone-card-remind").textContent()).resolves.toBe(language === "en" ? "Remind me instead" : "改为提醒我");
      await expect(cards.nth(1).getByTestId("phone-card-website").getAttribute("href")).resolves.toBe("https://example.com/book");
      await expect(cards.nth(1).getByTestId("phone-card-website").getAttribute("target")).resolves.toBe("_blank");
      expect(await cards.nth(2).getByTestId("phone-card-files").count()).toBe(1);
      await expect(page.getByTestId("phone-line").textContent()).resolves.toContain(language === "en" ? "I can't do this on this iPhone alone" : "只靠这台 iPhone 做不了");
      await expect(cards.nth(3).getByTestId("phone-card-fact").textContent()).resolves.toBe("Allergic to peanuts");
      await expect(cards.nth(4).getByTestId("phone-card-time").textContent()).resolves.not.toBe("");
      await page.evaluate(() => document.querySelector('[data-testid="phone-card"]')?.scrollIntoView({ block: "center" }));
      await shot(page, `wr25h-${language}-${dark ? "dark" : "light"}-cards`);
      await page.getByTestId("phone-card").nth(4).scrollIntoViewIfNeeded();
      await shot(page, `wr25h-${language}-${dark ? "dark" : "light"}-cards-end`);
      await page.context().close();
    }
    // The buttons, on the other chat.
    const page = await open({ hash: `#/c/${pressed}` });
    await page.getByTestId("phone-card").first().waitFor();
    const cards = page.getByTestId("phone-card");
    await cards.nth(0).getByTestId("phone-card-remind").tap();
    await page.waitForFunction(() => document.querySelector('[data-testid="phone-card"] [data-testid="phone-card-done"]')?.textContent?.includes("Reminder set for"));
    const todos = (await (await api("/api/todos")).json() as { todos: { id: string; title: string; dueAt: string; conversationId?: number }[] }).todos;
    expect(todos.filter(todo => todo.title === "Check the price of gold").map(todo => [Date.parse(todo.dueAt), todo.conversationId])).toEqual([[Date.parse(future), pressed]]);
    // A tap on its notification opens #/reminder/<todo>: the check is asked for in the chat, which opens. The chat is still working: a note says the
    // check comes when it's done.
    const [gold] = todos.filter(todo => todo.title === "Check the price of gold") as unknown as { id: string }[];
    expect((await api(`/api/conversations/${pressed}/messages`, "POST", { text: "Answer slowly please", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    for (let i = 0; i < 50 && !(await (await api(`/api/conversations/${pressed}`)).json() as { busy: boolean }).busy; i++) await Bun.sleep(50);
    await page.evaluate(id => { location.hash = `#/reminder/${id}`; }, (gold as unknown as { id: string }).id);
    await page.waitForFunction(id => location.hash === `#/c/${id}`, pressed);
    await page.getByText("This chat is still working. I'll check as soon as it's done.").waitFor();
    await shot(page, "wr25g-en-light-check-waits");
    await page.waitForFunction(() => [...document.querySelectorAll(".bubble, [data-testid='user-message'], .user-text")].some(element => element.textContent?.includes("Check the price of gold"))
      || document.body.innerText.split("Check the price of gold").length > 2);
    // ✕ on the website's card: gone, after a reload too.
    await cards.nth(1).getByTestId("phone-card-close").tap();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="phone-card"]').length === 4);
    // Add files opens the file picker (in the app, the iPhone's own).
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("phone-card-files").tap();
    await chooser;
    await page.locator('[data-testid="phone-card"][data-type="memory"] [data-testid="phone-card-confirm"]').tap();
    await page.waitForFunction(() => document.querySelector('[data-testid="phone-card"][data-type="memory"] [data-testid="phone-card-done"]')?.textContent === "Remembered");
    expect((await host.profile.memorySnapshot()).text).toContain("- Allergic to peanuts");
    await page.locator('[data-testid="phone-card"][data-type="reminder"] [data-testid="phone-card-dismiss"]').tap();
    await page.waitForFunction(() => document.querySelector('[data-testid="phone-card"][data-type="reminder"] [data-testid="phone-card-done"]')?.textContent === "Not set");
    await page.reload();
    await page.getByTestId("phone-card").first().waitFor();
    expect(await page.getByTestId("phone-card").count()).toBe(4);
    await shot(page, "wr25h-en-light-answered");
    await page.evaluate(() => document.querySelector('[data-testid="phone-card"]')?.scrollIntoView({ block: "center" }));
    await shot(page, "wr25h-en-light-answered-top");
    // Set up a computer: the Computer tab's page.
    await page.getByTestId("phone-card-set-up").first().tap();
    await page.getByTestId("phone-setup").waitFor();
    await page.context().close();
    const zh = await open({ language: "zh", dark: true, hash: `#/c/${pressed}` });
    await zh.getByTestId("phone-card").first().waitFor();
    await zh.getByTestId("phone-card").nth(3).scrollIntoViewIfNeeded();
    await shot(zh, "wr25h-zh-dark-answered");
    await zh.context().close();
  });
}, 180_000);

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

test("PUX-17 This iPhone can use the accessible transcript without inheriting the paired computer's capabilities", async () => {
  for (const review of [false, true]) await fixture(true, async ({ api, open }) => {
    const page = await open();
    await page.getByTestId("composer-input").fill("Say done");
    await page.getByTestId("send").tap();
    await page.getByText("Done.", { exact: true }).waitFor();
    expect(await page.locator('#transcript[role="log"]').count()).toBe(review ? 1 : 0);
    const settings = await (await api("/api/settings")).json() as { features: Record<string, boolean>; modelConnections?: boolean; proactiveMessages?: boolean };
    expect(settings.features.phone).toBe(true);
    expect(!!settings.features.promptClarity).toBe(review);
    expect(settings.modelConnections).toBeUndefined();
    expect(settings.proactiveMessages).toBeUndefined();
    for (const name of ["deviceContinuity", "voiceSteer", "computerUse", "remoteControl", "browserJobs", "folders", "connectors"]) {
      expect(settings.features[name]).toBeUndefined();
    }
    await shot(page, `pux17-${review ? "review" : "ordinary"}`);
    await page.context().close();
  }, review);
}, 60_000);

test("MCA-08a the phone core accepts the exact model and reasoning choice and refuses an unavailable replacement", async () => {
  const before = process.env.OPENOX_MODEL_CHOICE;
  process.env.OPENOX_MODEL_CHOICE = "1";
  try {
    await fixture(true, async ({ api }) => {
      expect((await api("/api/settings/providers/anthropic/key", "PUT", { key: "fixture-local-only" })).status).toBe(200);
      const settings = await (await api("/api/settings")).json() as {
        modelConnections?: boolean; providers: { id: string; models: { id: string; thinkingLevels?: string[] }[] }[];
      };
      expect(settings.modelConnections).toBeUndefined();
      const second = settings.providers.find(item => item.id === "anthropic")!.models.slice(1).find(item => item.thinkingLevels?.includes("high"))!;
      const chosen = { provider: "anthropic", modelId: second.id, thinkingLevel: "high" };
      const set = (choice: object) => api("/api/settings/default-model", "PUT", choice);
      expect((await set(chosen)).status).toBe(200);
      expect((await set({ ...chosen, modelId: "missing-on-this-phone" })).ok).toBe(false);
      expect((await set({ ...chosen, thinkingLevel: "invalid" })).ok).toBe(false);
      const chat = await (await api("/api/conversations", "POST", {})).json() as { id: number };
      expect(await (await api(`/api/conversations/${chat.id}`)).json()).toMatchObject({ summary: { model: chosen } });
    });
  } finally {
    if (before === undefined) delete process.env.OPENOX_MODEL_CHOICE; else process.env.OPENOX_MODEL_CHOICE = before;
  }
}, 60_000);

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
    await page.goto(`${new URL(page.url()).origin}/#/todos`);
    await expect(page.getByTestId("todo-reminders-note").textContent()).resolves.toBe("This Host handles reminders without a model. Keep it awake; closing a client page does not stop it.");
    await pastTime(page);
    await expect(page.getByTestId("todo-time-preview").textContent()).resolves.toEndWith(" Past due: the Host will queue one reminder when it processes this task.");
    await page.context().close();
  });
}, 60_000);

test("Phone pages WR-71 (decision 0085): the away chat's page is one chat: the line under the header, Back, the banner with Wait, no tab bar, \"+\" or first-run sheet; it answers, and its cards say the computer can do it once it's back", async () => {
  await fixture(true, async ({ host, api, open }) => {
    const since = new Date(Date.now() - 20 * 60_000).toISOString();
    host.setAway({ computer: "Percy's MacBook", machine: "mac", cause: "asleep", since });
    try {
      // As the app makes it: a titled chat with the first message, and a card or two from its replies.
      const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
      expect((await api(`/api/conversations/${id}`, "PATCH", { title: "While your Mac was asleep · Dec 8" })).status).toBe(200);
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "What should I cook tonight?", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
      for (let tries = 0; tries < 100; tries++) {
        const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] };
        if (!view.busy && view.messages.at(-1)?.role === "assistant") break;
        await Bun.sleep(100);
      }
      await host.profile.phoneCard(id, { type: "capability", kind: "website", url: "https://example.com/book" });
      await host.profile.phoneCard(id, { type: "capability", kind: "folders" });
      await host.profile.phoneCard(id, { type: "line", kind: "computer" });
      for (const [language, dark] of [["en", false], ["zh", true]] as const) {
        const zh = language === "zh", tag = zh ? "zh-dark" : "en-light";
        // Never onboarded here: the computer's own workspace introduced OpenOx.
        const page = await open({ language, dark, away: true, onboarded: false, hash: `#/c/${id}` });
        const { errors, refused } = watch(page);
        await page.getByTestId("away-line").waitFor();
        // Where it runs, and why on a second line (as the offline copy's pill says when it was saved).
        expect(await page.locator('[data-testid="away-line"] .connection-pill-lines > span').first().textContent()).toBe(zh ? "暂时在这台 iPhone 上" : "On this iPhone for now");
        expect(await page.getByTestId("away-line-why").textContent()).toBe(zh ? "Percy's MacBook 正在睡眠" : "Percy's MacBook is asleep");
        // Each line whole on a phone; with a name too long for it, the name is shortened and what's happening stays.
        const fit = await page.evaluate(() => {
          const line = document.querySelector('[data-testid="away-line"]')!, name = line.querySelector<HTMLElement>(".away-line-name")!;
          return name.scrollWidth <= name.clientWidth && line.getBoundingClientRect().right <= innerWidth;
        });
        expect(fit).toBe(true);
        await page.getByTestId("phone-card").first().waitFor();
        expect(await page.locator("dialog[open]").count()).toBe(0);
        // One chat: no tab bar or sidebar; ‹ goes back to the computer's page.
        expect(await page.evaluate(() => document.documentElement.hasAttribute("data-no-tabbar"))).toBe(true);
        const back = page.getByTestId("app-menu-button");
        expect(await back.getAttribute("aria-label")).toBe(zh ? "返回 Percy's MacBook" : "Back to Percy's MacBook");
        // No files: they wait for the computer.
        expect(await page.getByTestId("attach").isVisible()).toBe(false);
        const banner = page.getByTestId("away-banner");
        expect(await banner.getByTestId("away-banner-text").innerText()).toBe(zh ? "Mac 恢复后，这段对话会加到 Mac 上" : "Added to your Mac when it's back");
        expect(await banner.getByTestId("away-wait").innerText()).toBe(zh ? "等 Mac 恢复" : "Wait for your Mac");
        // Its cards: the computer can do it once it's back; nothing to set up, and no files from this iPhone.
        const cards = page.getByTestId("phone-card");
        expect(await cards.count()).toBe(2);
        expect(await cards.nth(0).locator(".phone-card-title").innerText()).toBe(zh ? "Percy's MacBook 恢复后就能做" : "Percy's MacBook can do this when it's back");
        expect(await page.getByTestId("phone-card-set-up").count()).toBe(0);
        expect(await page.getByTestId("phone-card-files").count()).toBe(0);
        expect(await cards.nth(0).getByTestId("phone-card-website").getAttribute("href")).toBe("https://example.com/book");
        expect(await page.getByTestId("phone-line").innerText()).toBe(zh ? "Percy's MacBook 恢复后就能做这件事。" : "Percy's MacBook can do this once it's back.");
        expect(await page.getByTestId("phone-line-set-up").count()).toBe(0);
        await shot(page, `wr71-away-page-${tag}`);
        // It answers here.
        await page.getByTestId("composer-input").fill(zh ? "那做番茄炒蛋吧" : "Then tomato and eggs");
        await page.getByTestId("send").tap();
        await page.waitForFunction(count => document.querySelectorAll(".markdown").length > count, await page.locator(".markdown").count(), { timeout: 15_000 });
        // Wait and ‹ are the app's.
        await page.getByTestId("away-wait").tap();
        await back.tap();
        await page.waitForFunction(() => (window as unknown as { __native: Calls }).__native.away.length >= 2);
        expect((await calls(page)).away).toEqual(["wait", "back"]);
        if (!zh) {
          // A name too long for the line: it's shortened, and "is asleep" stays whole.
          host.setAway({ computer: "Percy's MacBook Pro in the upstairs study", machine: "mac", cause: "asleep", since });
          await page.waitForFunction(() => document.querySelector('[data-testid="away-line-why"]')?.textContent?.includes("upstairs study"));
          const ends = await page.evaluate(() => {
            const line = document.querySelector('[data-testid="away-line"]')!, name = line.querySelector<HTMLElement>(".away-line-name")!;
            const last = line.querySelector(".away-line-text > .away-line-part:last-child")!;
            return { shortened: name.scrollWidth > name.clientWidth, whole: last.textContent, inside: last.getBoundingClientRect().right <= line.getBoundingClientRect().right };
          });
          expect(ends).toEqual({ shortened: true, whole: " is asleep", inside: true });
          await shot(page, `wr71-away-line-long-${tag}`);
          host.setAway({ computer: "Percy's MacBook", machine: "mac", cause: "asleep", since });
        }
        expect(errors).toEqual([]);
        expect(refused).toEqual([]);
        await page.context().close();
      }
    } finally { host.setAway(null); }
    // The same core as This iPhone again: its tabs, its sidebar, no line.
    const page = await open({ hash: "#/main" });
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.getByTestId("away-line").count()).toBe(0);
    expect(await page.getByTestId("app-menu-button").getAttribute("aria-label")).toBe("Open sidebar");
    await page.context().close();
  });
}, 120_000);

test("Phone pages FH-17 (decision 0305): with the floating header, what a put-away iPhone or one that stands in for the computer says about itself stands under the agent's name, on every page, and takes no room", async () => {
  await fixture(true, async ({ host, api, open }) => {
    const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
    expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Hello from the iPhone", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
    for (let tries = 0; tries < 100; tries++) {
      const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; messages: { role: string }[] };
      if (!view.busy && view.messages.at(-1)?.role === "assistant") break;
      await Bun.sleep(100);
    }
    const places = (page: Page, line: string) => page.evaluate(line => {
      const label = document.querySelector<HTMLElement>(`[data-testid="${line}"]`), name = document.querySelector(".app-name-pill")!.getBoundingClientRect(), at = label?.getBoundingClientRect(), list = document.querySelector(".chat-stage > .scroller")?.getBoundingClientRect();
      return { list: list ? [list.top, list.height].map(Math.round) : null, title: Math.round(document.querySelector(".main h1, .muse-workbench h1")?.getBoundingClientRect().top ?? 0), room: document.documentElement.hasAttribute("data-conn-pill"),
        label: at ? { inside: at.left >= name.left && at.right <= name.right && at.bottom <= name.bottom, pill: !!label!.closest(".app-name-pill"), fits: name.right <= innerWidth - 60 && name.left >= 60 } : null };
    }, line);
    const inside = { inside: true, pill: true, fits: true };
    for (const [language, dark] of [["en", false], ["zh", true]] as const) {
      const free: Record<string, Awaited<ReturnType<typeof places>>> = {};
      const calm = await open({ language, dark, hash: `#/c/${id}` });
      for (const hash of [`#/c/${id}`, "#/feed"]) { await calm.evaluate(value => { location.hash = value; }, hash); await calm.waitForTimeout(700); free[hash] = await places(calm, "read-only-pill"); }
      await calm.context().close();
      host.setReadOnly({ kind: "archive" });
      const kept = await open({ language, dark, hash: `#/c/${id}`, computers: [{ id: "studio", name: "Studio Mac" }] });
      await kept.getByTestId("read-only-pill").waitFor();
      for (const hash of [`#/c/${id}`, "#/feed"]) {
        await kept.evaluate(value => { location.hash = value; }, hash); await kept.waitForTimeout(700);
        expect({ hash, ...await places(kept, "read-only-pill") }).toEqual({ hash, ...free[hash]!, label: inside });
      }
      await shot(kept, `fh17-read-only-${language}`);
      await kept.getByTestId("read-only-pill").tap();
      expect((await calls(kept)).hosts).toBe(1);
      await kept.context().close();
      host.setReadOnly(null);
      host.setAway({ computer: "Ann's MacBook Pro in the upstairs study", machine: "mac", cause: "asleep", since: new Date().toISOString() });
      const away = await open({ language, dark, away: true, onboarded: false, hash: `#/c/${id}` });
      await away.getByTestId("away-line-why").waitFor(); await away.waitForTimeout(700);
      const shown = await places(away, "away-line");
      expect({ list: shown.list![0], room: shown.room, label: shown.label }).toEqual({ list: free[`#/c/${id}`]!.list![0]!, room: false, label: inside });
      // A long name is shortened, what's happening isn't.
      expect(await away.evaluate(() => { const name = document.querySelector<HTMLElement>(".away-line-name")!, last = document.querySelector(".away-line-text > .away-line-part:last-child")!; return [name.scrollWidth > name.clientWidth, last.getBoundingClientRect().right <= document.querySelector(".app-name-pill")!.getBoundingClientRect().right]; })).toEqual([true, true]);
      await shot(away, `fh17-stand-in-${language}`);
      await away.context().close();
      host.setAway(null);
    }
  }, false, { OPENOX_SAFE_SPACE: "1" });
}, 120_000);

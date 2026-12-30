import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import type { Browser, Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { browse, copilotModels, copilotToken, deviceCode, fakeProviders, form, github, google, granted, modelServer, native, openai, openrouter, pending, probes, tokens, type Handler } from "./fixtures/provider-fakes";
import { oneBrowser } from "./fixtures/one-browser";

// Decision 0089, Settings › Models in the browser (MS-19–MS-25): isolated Hosts in one process, fake provider endpoints, fake loopback model servers and no real browser sign-in page.
type SignIn = { session: string; provider: string; state: "waiting" | "signedIn" | "failed" | "cancelled"; authUrl: string | null; opened: boolean; needsCode: boolean };
type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; touch?: boolean };
type Fixture = {
  host: Host; origin: string; mac: string; phone: string; opened: string[]; hits: { url: string; method: string; body: string }[];
  on(url: string, handler: Handler): void;
  api(path: string, method?: string, body?: unknown): Promise<Response>;
  json<T = any>(path: string, method?: string, body?: unknown): Promise<T>;
  open(cookie: string, width: number, options?: OpenOptions): Promise<Page>;
  browse(link: string, extra?: Record<string, string>): Promise<Response>;
  until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T>;
  signedIn(provider: string): Promise<void>;
};

const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;

async function fixture(work: (fixture: Fixture) => Promise<void>, extra: Record<string, string> = {}) {
  const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), idle = spare.port;
  spare.stop(true);
  const env: Record<string, string> = { OPENOX_PROVIDER_SIGNIN: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_MUSE_APP_SHELL: "1",
    OPENOX_LOCAL_HOST_ENTRY: "1", OPENOX_VERTEX_ADC: "0", OPENOX_MEDIA_URL: "http://local-media.invalid", OPENOX_SIGNIN_RETRY_MS: "5",
    OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${idle}/v1` }), ...extra };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const fake = fakeProviders(), opened: string[] = [];
  const data = await mkdtemp(join(tmpdir(), "ox-model-doors-"));
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser: Browser = await oneBrowser(chromium);
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    host = await Host.open({ data, hostID: "Model doors fixture", version: "fixture", quiet: true });
    host.openURL = async url => { opened.push(url); };
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const origin = `http://127.0.0.1:${server.port}`;
    host.localWorkspaceOrigin = origin;
    host.localPort = server.port!;
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = async <T,>(path: string, method = "GET", body?: unknown) => {
      const response = await api(path, method, body);
      if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}: ${await response.text()}`);
      return await response.json() as T;
    };
    const post = (path: string, body: unknown) => native(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
    const mac = cookieOf(await post("/api/local-workspace", { grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" }));
    const { code } = await json<{ code: string }>("/api/devices/pairing", "POST");
    const phone = cookieOf(await post("/api/pair", { code, name: "QA phone" }));
    const until = async <T,>(read: () => Promise<T>, done: (value: T) => boolean) => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const value = await read();
        if (done(value) || Date.now() > deadline) return value;
        await Bun.sleep(25);
      }
    };
    const open = async (cookie: string, width: number, options: OpenOptions = {}) => {
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", hasTouch: options.touch, isMobile: options.touch,
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light", permissions: ["clipboard-read", "clipboard-write"] });
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
      await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
      const page = await context.newPage();
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(`${origin}/${options.hash ?? "#/main"}`);
      return page;
    };
    await work({ host, origin, mac, phone, opened, hits: fake.hits, on: fake.on, api, json, open, browse, until,
      signedIn: async provider => {
        const started = await json<SignIn>(`/api/settings/providers/${provider}/sign-in`, "POST", {});
        await browse(started.authUrl!);
        const done = await until(() => json<SignIn>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting");
        expect(done.state).toBe("signedIn");
      } });
  } finally {
    await browser.close();
    server?.stop(true); await host?.close(); fake.restore();
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const orKeys = (f: Fixture) => f.on(openrouter.keys, () => Response.json({ key: openrouter.key }));
const chatgpt = (f: Fixture, options: { expiresIn?: number; refuse?: boolean } = {}) => f.on(openai.token, hit => {
  const body = form(hit.body);
  if (body.grant_type === "refresh_token") return options.refuse ? Response.json({ error: "invalid_grant" }, { status: 401 }) : tokens("access-2", "refresh-2");
  return tokens("access-1", "refresh-1", options.expiresIn ?? 3600);
});
const ready = async (page: Page) => {
  await page.getByTestId("doors-add").waitFor();
  await page.waitForFunction(() => !!document.querySelector('[data-testid="door-computer"]') && !document.querySelector('[data-testid="local-looking"]'));
};
const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? "");
const shot = async (page: Page, name: string, height?: number) => {
  if (!shots) return;
  const viewport = page.viewportSize()!, body = page.getByTestId("settings-body");
  if (viewport.width >= 900 && await page.locator("dialog[open]").count() === 1 && await body.count()) {
    const [top, room, whole] = await body.evaluate(node => [node.scrollTop, node.clientHeight, node.scrollHeight] as const);
    for (let part = 1, at = 0; at < whole; part++, at += room - 60) {
      await body.evaluate((node, y) => { node.scrollTop = y; }, at);
      await page.locator("dialog[open]").screenshot({ path: join(shots, `${name}-${part}.png`), animations: "disabled" });
    }
    await body.evaluate((node, y) => { node.scrollTop = y; }, top);
    return;
  }
  if (height) await page.setViewportSize({ width: viewport.width, height });
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
  if (height) await page.setViewportSize(viewport);
};
const toast = (page: Page, text: string) => page.getByTestId("toast-info").filter({ hasText: text }).waitFor();
/** The info toast lingers for a moment and takes room in an open dialog; wait it out before a screenshot. */
const quiet = (page: Page) => page.getByTestId("toast-info").waitFor({ state: "detached" });
const noSideScroll = (page: Page) => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>('[data-testid="settings-body"]')!;
  const outside = [...body.querySelectorAll<HTMLElement>("*")].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5);
  return document.documentElement.scrollWidth <= innerWidth && body.scrollWidth <= body.clientWidth && outside.length === 0;
});
const lines = (page: Page) => page.getByTestId("settings-body").locator(".setting-description").evaluateAll(nodes => Math.max(...nodes.map(node =>
  Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)))));
const order = (page: Page, ids: string[]) => page.getByTestId("settings-body").locator(ids.map(id => `[data-testid="${id}"]`).join(", ")).evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));
const unnamed = (page: Page, root: string) => page.locator(root).evaluate(node => [...node.querySelectorAll<HTMLElement>("button, a[href], input, select, summary")]
  .filter(control => control.getClientRects().length > 0 && !(control.getAttribute("aria-label") ?? "").trim() && !(control.textContent ?? "").trim() && !(control as HTMLInputElement).labels?.length)
  .map(control => control.outerHTML.slice(0, 90)));

test("MS-19 with nothing connected Models opens with one line, Default model and Add a model in three ways, in that order, without sideways scroll; with the gate off the page is as before", async () => {
  await fixture(async f => {
    for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
      const english = language === "en", page = await f.open(f.mac, width, { language, dark, touch: width < 600, hash: "#/settings/models" });
      await ready(page);
      const body = page.getByTestId("settings-body");
      expect(await page.getByTestId("doors-start").innerText()).toBe(english ? "Choose how to connect a model" : "选择连接模型的方式");
      expect(await page.getByTestId("doors-add").innerText()).toBe(english ? "Add a model" : "添加模型");
      expect(await order(page, ["doors-start", "default-model-row", "doors-add", "door-account", "door-key", "door-computer", "models-scope"]))
        .toEqual(["doors-start", "default-model-row", "doors-add", "door-account", "door-key", "door-computer", "models-scope"]);
      expect(await body.locator(".settings-group-title").allInnerTexts()).toEqual(english
        ? ["Sign in with your account", "Use your own key", "Use a model on this computer", "On this computer"]
        : ["用你的账号登录", "使用你自己的密钥", "使用这台电脑上的模型", "这台电脑"]);
      expect(await page.getByTestId("door-account").locator(".setting-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-testid")))).toEqual(["door-account-openai", "door-account-openrouter"]);
      expect(await page.getByTestId("door-account-openai").innerText()).toContain(english ? "Uses your ChatGPT Plus or Pro plan" : "使用你的 ChatGPT Plus 或 Pro 订阅");
      expect(await page.getByTestId("door-sign-in-openai").innerText()).toBe(english ? "Sign in" : "登录");
      expect(await page.getByTestId("door-account-openai").locator(".setting-title").innerText()).toBe("ChatGPT");
      expect(await page.getByTestId("door-key").locator(".setting-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-testid")))).toEqual(["door-key-google", "door-key-openai", "door-key-anthropic", "door-more"]);
      expect(await page.getByTestId("door-gemini").innerText()).toBe(english ? "Get a free key" : "获取免费密钥");
      expect(await page.getByTestId("provider-add-openai").innerText()).toBe(english ? "Add key" : "添加密钥");
      expect(await page.getByTestId("door-more").innerText()).toContain(english ? "More AI services" : "更多 AI 服务");
      expect(await page.getByTestId("local-none").innerText()).toContain(english ? "No model server found" : "没有找到模型服务");
      expect(await page.getByTestId("local-get-ollama").getAttribute("href")).toBe("https://ollama.com/download");
      expect(await page.getByTestId("local-get-lmstudio").getAttribute("aria-label")).toBe(english ? "Get LM Studio" : "获取 LM Studio");
      expect(await page.getByTestId("machine-pair").evaluate(node => !!node.closest(".setting-row"))).toBe(true);
      expect(await body.locator(".setting-actions").count()).toBe(0);
      expect(await body.innerText()).not.toMatch(/Connected\n|已连接\n/);
      expect(await page.getByTestId("doors-start").evaluate(node => node.closest(".settings-group") === null)).toBe(true);
      expect(await lines(page)).toBeLessThanOrEqual(2);
      expect(await noSideScroll(page)).toBe(true);
      expect(await unnamed(page, '[data-testid="settings-body"]')).toEqual([]);
      await shot(page, `doors-empty-${language}-${width}`, 1700);
      await page.context().close();
    }
  });

  await fixture(async f => {
    const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await page.getByTestId("models-start").waitFor();
    await page.getByTestId("media-offline").waitFor();
    expect(await page.locator('[data-testid^="door-"], [data-testid="doors-add"], [data-testid="doors-start"]').count()).toBe(0);
    expect(await page.getByTestId("provider-add-openai").count()).toBe(1);
    expect((await f.json<any>("/api/settings")).providerSignIn).toBeUndefined();
    await page.context().close();
  }, { OPENOX_PROVIDER_SIGNIN: "0" });
}, 180_000);

test("MS-21/22 signing in with OpenRouter from the Mac and from a paired phone: the sheet's words fit each, waiting updates by itself, failures say so, Cancel and Escape leave nothing behind, and a Host that cannot open a browser takes the pasted address", async () => {
  await fixture(async f => {
    let exchanges = 0;
    f.on(openrouter.keys, () => { exchanges++; return exchanges === 1 ? Response.json({ error: { message: "Code already used" } }, { status: 401 }) : Response.json({ key: openrouter.key }); });
    const mac = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await ready(mac);
    await mac.getByTestId("door-sign-in-openrouter").click();
    const sheet = mac.getByTestId("signin-sheet");
    await sheet.waitFor();
    expect(await sheet.getAttribute("aria-label")).toBe("Sign in with OpenRouter");
    expect(await sheet.locator(".sheet-title").innerText()).toBe("Sign in with OpenRouter");
    expect(await mac.getByTestId("signin-uses").innerText()).toBe("This gets a key on your own OpenRouter account. Free models have limits; paid models use your credits.");
    expect(await mac.getByTestId("signin-continue").innerText()).toBe("Continue");
    expect(await mac.getByTestId("signin-close").getAttribute("aria-label")).toBe("Close");
    expect(await focused(mac)).toBe("signin-continue");
    await shot(mac, "doors-signin-before-en-1280");
    await mac.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect(f.opened).toEqual([]);
    expect(await focused(mac)).toBe("door-sign-in-openrouter");

    await mac.getByTestId("door-sign-in-openrouter").click();
    await mac.getByTestId("signin-continue").click();
    await mac.getByTestId("signin-waiting").waitFor();
    expect(f.opened).toHaveLength(1);
    expect(await mac.getByTestId("signin-waiting").innerText()).toBe("Finish signing in in the browser we opened. This page updates by itself.");
    expect(await focused(mac)).toBe("signin-cancel");
    expect(await mac.getByTestId("signin-trouble").evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    await mac.getByTestId("signin-trouble").locator("summary").click();
    expect(await mac.getByTestId("signin-link").inputValue()).toBe(f.opened[0]!);
    expect(await mac.getByTestId("signin-open-again").isVisible()).toBe(true);
    expect(await unnamed(mac, '[data-testid="signin-sheet"]')).toEqual([]);
    await shot(mac, "doors-signin-waiting-en-1280");
    await f.browse(f.opened[0]!);
    await mac.getByTestId("signin-error").waitFor();
    expect(await mac.getByTestId("signin-error").innerText()).toStartWith("Couldn't sign in.");
    expect(await mac.getByTestId("signin-continue").count()).toBe(0);
    expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openrouter")).toMatchObject({ configured: false });
    await shot(mac, "doors-signin-failed-en-1280");
    await mac.getByTestId("signin-retry").click();
    await mac.getByTestId("signin-waiting").waitFor();
    expect(f.opened).toHaveLength(2);
    await f.browse(f.opened[1]!);
    await sheet.waitFor({ state: "detached" });
    await toast(mac, "Signed in to OpenRouter");
    expect(await mac.getByTestId("provider-openrouter").innerText()).toContain("Signed in");
    expect(await mac.getByTestId("door-account-openrouter").count()).toBe(0);
    expect(await mac.getByTestId("provider-menu").first().getAttribute("aria-label")).toContain("OpenRouter");
    await mac.context().close();

    await f.json("/api/settings/providers/openrouter/account", "DELETE");
    const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
    await ready(phone);
    await phone.getByTestId("door-sign-in-openrouter").tap();
    await phone.getByTestId("signin-sheet").waitFor();
    expect(await phone.getByTestId("signin-continue").innerText()).toBe("在电脑上继续");
    expect(await phone.getByTestId("signin-continue").evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(32);
    await shot(phone, "doors-signin-before-zh-390");
    await phone.getByTestId("signin-continue").tap();
    await phone.getByTestId("signin-waiting").waitFor();
    expect(await phone.getByTestId("signin-waiting").innerText()).toBe("请在电脑上刚打开的浏览器里完成登录，这个页面会自动更新。");
    expect(f.opened).toHaveLength(3);
    expect(await phone.getByTestId("signin-open-again").count()).toBe(0);
    await phone.getByTestId("signin-trouble").locator("summary").tap();
    expect(await phone.getByTestId("signin-copy").isVisible()).toBe(true);
    await shot(phone, "doors-signin-waiting-zh-390");
    const first = new URL(f.opened[2]!).searchParams.get("callback_url")!;
    await phone.getByTestId("signin-cancel").tap();
    await phone.getByTestId("signin-sheet").waitFor({ state: "detached" });
    expect(await native(`${first}?code=OR-CODE`).then(() => "reached", () => "refused")).toBe("refused");
    expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openrouter")).toMatchObject({ configured: false });
    expect(await phone.getByTestId("door-account-openrouter").count()).toBe(1);

    f.host.openURL = async () => { throw new Error("no display"); };
    await phone.getByTestId("door-sign-in-openrouter").tap();
    await phone.getByTestId("signin-continue").tap();
    await phone.getByTestId("signin-waiting").waitFor();
    expect(await phone.getByTestId("signin-trouble").evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
    await phone.getByTestId("signin-paste").waitFor();
    const callback = new URL(await phone.getByTestId("signin-link").inputValue()).searchParams.get("callback_url")!;
    await phone.getByTestId("signin-finish").tap();
    await phone.getByTestId("signin-address-error").waitFor();
    expect(await phone.getByTestId("signin-address-error").innerText()).toBe("请粘贴登录页面最后跳转到的网址。");
    await phone.getByTestId("signin-address").fill(`${callback}?code=OR-CODE`);
    await phone.getByTestId("signin-finish").tap();
    await phone.getByTestId("signin-sheet").waitFor({ state: "detached" });
    await toast(phone, "已登录 OpenRouter");
    expect(await phone.getByTestId("provider-openrouter").innerText()).toContain("已登录");
    await phone.context().close();
  });
}, 180_000);

test("MS-20/23/24 connected accounts, keys and servers show one state each; menus, sign-out, a key over an account, More AI services and the default model all work", async () => {
  const ollama = modelServer(["llama3.2:latest", "qwen2.5:7b"]);
  try {
    await fixture(async f => {
      const revoked: string[] = [];
      orKeys(f); chatgpt(f);
      f.on(openai.configuration, () => Response.json({ revocation_endpoint: openai.revoke }));
      f.on(openai.revoke, hit => { revoked.push(hit.body); return new Response(null, { status: revoked.length === 1 ? 500 : 200 }); });
      await f.signedIn("openrouter");
      await f.signedIn("openai");
      expect((await f.api("/api/settings/providers/anthropic/key", "PUT", { key: "sk-ant-fixture" })).status).toBe(200);
      await f.json("/api/settings/machines", "POST", { address: `http://127.0.0.1:${ollama.port}/v1`, name: "Ollama" });
      f.host.providers.markSignInAgain("openai");

      const page = await f.open(f.mac, 1280, { hash: "#/settings/models" });
      await ready(page);
      const body = page.getByTestId("settings-body");
      expect(await body.locator(".settings-group-title").first().innerText()).toBe("Connected");
      expect(await page.getByTestId("doors-start").count()).toBe(0);
      expect(await page.getByTestId("provider-openrouter").innerText()).toMatch(/OpenRouter\s+Signed in/);
      expect(await page.getByTestId("provider-anthropic").innerText()).toMatch(/Anthropic\s+Key saved/);
      expect(await page.getByTestId("provider-openai").innerText()).toMatch(/ChatGPT\s+Sign in again/);
      expect(await page.getByTestId("account-sign-in-openai").innerText()).toBe("Sign in");
      expect(await page.getByTestId("machine-row").first().innerText()).toContain("Ollama");
      expect(await page.getByTestId("door-account").count()).toBe(0);
      expect(await page.getByTestId("door-key").locator(".setting-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-testid")))).toEqual(["door-key-google", "door-key-openai", "door-more"]);
      expect(await page.getByTestId("door-computer").locator("[data-testid=local-server]").count()).toBe(0);
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, "doors-connected-en-1280", 1900);

      await page.getByTestId("provider-anthropic").getByTestId("provider-menu").click();
      expect(await page.getByTestId("provider-key-replace").isVisible()).toBe(true);
      expect(await page.getByTestId("provider-key-remove").isVisible()).toBe(true);
      await page.keyboard.press("Escape");

      await page.getByTestId("account-sign-in-openai").click();
      await page.getByTestId("signin-sheet").waitFor();
      expect(await page.getByTestId("signin-replaces").count()).toBe(0);
      await page.keyboard.press("Escape");
      await page.getByTestId("signin-sheet").waitFor({ state: "detached" });
      expect(f.opened).toHaveLength(2);

      await page.getByTestId("provider-openai").getByTestId("provider-menu").click();
      await page.getByTestId("provider-sign-out").click();
      const confirm = page.getByTestId("signout-confirm");
      await confirm.waitFor();
      expect(await confirm.innerText()).toContain("Sign out of ChatGPT?");
      expect(await confirm.innerText()).toContain("asks OpenAI to end the sign-in");
      await shot(page, "doors-signout-en-1280");
      await page.getByTestId("dialog-confirm").click();
      await toast(page, "Signed out of ChatGPT. OpenAI is still being asked to end the sign-in.");
      await page.getByTestId("door-account-openai").waitFor();
      expect(await page.getByTestId("provider-openai").count()).toBe(0);
      await f.until(async () => revoked.length, count => count >= 2);
      expect(revoked.map(entry => new URLSearchParams(entry).get("token"))).toEqual(["refresh-1", "refresh-1"]);

      await page.getByTestId("provider-openrouter").getByTestId("provider-menu").click();
      await page.getByTestId("provider-sign-out").click();
      expect(await page.getByTestId("signout-keys-link").getAttribute("href")).toBe("https://openrouter.ai/settings/keys");
      await page.getByTestId("dialog-cancel").click();
      expect(await page.getByTestId("provider-openrouter").innerText()).toContain("Signed in");

      await page.getByTestId("door-more").click();
      const more = page.getByTestId("more-services-sheet");
      await more.waitFor();
      expect(await more.locator(".sheet-title").innerText()).toBe("More AI services");
      await shot(page, "doors-more-en-1280");
      expect(await more.getByTestId("provider-add-openrouter").count()).toBe(1);
      await more.getByTestId("provider-add-openrouter").click();
      await more.waitFor({ state: "detached" });
      const replace = page.getByTestId("key-replaces-confirm");
      await replace.waitFor();
      expect(await replace.innerText()).toContain("This replaces your OpenRouter sign-in.");
      await page.getByTestId("dialog-cancel").click();
      expect(await page.getByTestId("provider-openrouter").innerText()).toContain("Signed in");
      await page.getByTestId("door-more").click();
      await page.getByTestId("more-services-sheet").getByTestId("provider-add-openrouter").click();
      await page.getByTestId("dialog-confirm").click();
      await page.getByTestId("key-dialog").waitFor();
      await page.getByTestId("provider-key").fill("sk-or-v1-typed-by-hand");
      await page.getByTestId("dialog-confirm").click();
      await toast(page, "Key saved");
      expect(await page.getByTestId("provider-openrouter").innerText()).toMatch(/OpenRouter\s+Key saved/);
      expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openrouter")).toMatchObject({ configured: true });
      expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openrouter").account).toBeUndefined();
      await page.getByTestId("door-sign-in-openrouter").click();
      expect(await page.getByTestId("signin-replaces").innerText()).toBe("This replaces the OpenRouter key saved here.");
      await page.keyboard.press("Escape");
      await page.getByTestId("signin-sheet").waitFor({ state: "detached" });

      await page.getByTestId("door-more").click();
      const sheet = page.getByTestId("more-services-sheet");
      const target = (await sheet.locator('[data-testid^="provider-add-"]').first().getAttribute("data-testid"))!.replace("provider-add-", "");
      await sheet.getByTestId(`provider-add-${target}`).click();
      await page.getByTestId("key-dialog").waitFor();
      await page.getByTestId("provider-key").fill("sk-typed-by-hand");
      await page.getByTestId("dialog-confirm").click();
      await toast(page, "Key saved");
      expect(await page.getByTestId(`provider-${target}`).innerText()).toContain("Key saved");

      const settings = await f.json<any>("/api/settings");
      const model = settings.providers.find((entry: any) => entry.id === "anthropic").models[0];
      await page.getByTestId("default-model").selectOption(JSON.stringify(["anthropic", model.id]));
      await toast(page, "Saved");
      expect((await f.json<any>("/api/settings")).defaultModel).toMatchObject({ provider: "anthropic", modelId: model.id });
      await page.reload();
      await ready(page);
      expect(await page.getByTestId("default-model").inputValue()).toBe(JSON.stringify(["anthropic", model.id]));
      await page.context().close();

      const small = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
      await ready(small);
      expect(await small.getByTestId("provider-openrouter").innerText()).toMatch(/OpenRouter\s+已保存密钥/);
      expect(await small.getByTestId("provider-anthropic").innerText()).toMatch(/Anthropic\s+已保存密钥/);
      expect(await noSideScroll(small)).toBe(true);
      await shot(small, "doors-connected-zh-390", 1900);
      await small.context().close();
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${ollama.port}/v1` }) });
  } finally { ollama.stop(true); }
}, 240_000);

test("MS-13 the guided Gemini key: Open AI Studio opens Google's page, Paste fills the field, a refused key and an unreachable Google say so and save nothing, a good key is kept", async () => {
  await fixture(async f => {
    const checked: string[] = [];
    let unreachable = false;
    f.on(google, hit => {
      const key = hit.headers.get("x-goog-api-key")!;
      checked.push(key);
      if (unreachable) throw new Error("offline");
      return key === "AIzaValid" ? Response.json({ models: [] }) : Response.json({ error: { code: 400, message: "API key not valid" } }, { status: 400 });
    });
    for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
      const english = language === "en", page = await f.open(width === 1280 ? f.mac : f.phone, width, { language, dark, touch: width < 600, hash: "#/settings/models" });
      await ready(page);
      const tap = (id: string) => width < 600 ? page.getByTestId(id).tap() : page.getByTestId(id).click();
      await tap("door-gemini");
      const sheet = page.getByTestId("gemini-sheet");
      await sheet.waitFor();
      expect(await sheet.locator(".sheet-title").innerText()).toBe(english ? "Get a free Gemini key" : "获取免费的 Gemini 密钥");
      expect(await focused(page)).toBe("gemini-key");
      expect(await page.getByTestId("gemini-note").innerText()).toBe(english
        ? "On Google's free tier, Google may use your prompts and responses to improve its products." : "使用 Google 免费额度时，Google 可能会用你的提示和回复来改进其产品。");
      expect(await unnamed(page, '[data-testid="gemini-sheet"]')).toEqual([]);
      await shot(page, `doors-gemini-${language}-${width}`);
      await page.evaluate(() => { const seen: string[] = []; Object.assign(window, { seen }); window.open = (url?: string | URL) => { seen.push(String(url)); return null; }; });
      await tap("gemini-open");
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["https://aistudio.google.com/apikey"]);
      await page.evaluate(() => navigator.clipboard.writeText("AIzaWrong"));
      await tap("gemini-paste");
      await page.waitForFunction(() => (document.querySelector('[data-testid="gemini-key"]') as HTMLInputElement).value === "AIzaWrong");
      expect(await focused(page)).toBe("gemini-key");
      await tap("gemini-save");
      await page.getByTestId("gemini-error").waitFor();
      expect(await page.getByTestId("gemini-error").innerText()).toBe(english ? "That key wasn't accepted. Check it and try again." : "这个密钥没有被接受，请检查后重试。");
      await shot(page, `doors-gemini-rejected-${language}-${width}`);
      unreachable = true;
      await page.getByTestId("gemini-key").fill("AIzaValid");
      await tap("gemini-save");
      await page.getByTestId("gemini-error").filter({ hasText: english ? "Couldn't reach Google" : "连不上 Google" }).waitFor();
      expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "google")).toMatchObject({ configured: false });
      unreachable = false;
      await page.getByTestId("gemini-key").press("Enter");
      await sheet.waitFor({ state: "detached" });
      await toast(page, english ? "Key saved" : "密钥已保存");
      expect(await page.getByTestId("provider-google").innerText()).toContain(english ? "Key saved" : "已保存密钥");
      expect(await page.getByTestId("door-key-google").count()).toBe(0);
      await f.json("/api/settings/providers/google/key", "DELETE");
      await page.context().close();
    }
    expect(checked).toEqual(["AIzaWrong", "AIzaValid", "AIzaValid", "AIzaWrong", "AIzaValid", "AIzaValid"]);
  });
}, 180_000);

test("MS-14–17 the computer door lists what the Host found, Use connects it, a connected one moves to Connected, a device reads 'the computer', and Look again finds a server that started later", async () => {
  const ollama = modelServer(["llama3.2:latest", "qwen2.5:7b"]), studio = modelServer(["gemma-2-9b"]);
  const late = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), later = late.port;
  late.stop(true);
  let started: ReturnType<typeof modelServer> | undefined;
  try {
    await fixture(async f => {
      const mac = await f.open(f.mac, 1280, { hash: "#/settings/models" });
      await ready(mac);
      const rows = mac.getByTestId("door-computer").locator("[data-testid=local-server]");
      expect(await rows.count()).toBe(2);
      expect(await rows.first().innerText()).toContain("Ollama");
      expect(await rows.first().innerText()).toContain("Found on this computer · llama3.2:latest, qwen2.5:7b");
      expect(await rows.nth(1).innerText()).toContain("LM Studio");
      expect(await mac.getByTestId("local-none").count()).toBe(0);
      await shot(mac, "doors-computer-found-en-1280", 1700);
      await rows.first().getByTestId("local-use").click();
      await toast(mac, "Added Ollama: 2 models");
      expect(await mac.getByTestId("machine-row").first().innerText()).toContain("Ollama");
      expect(await mac.getByTestId("door-computer").locator("[data-testid=local-server]").count()).toBe(1);
      expect((await f.json<any>("/api/settings")).machines).toHaveLength(1);
      await mac.context().close();

      const phone = await f.open(f.phone, 390, { touch: true, hash: "#/settings/models" });
      await ready(phone);
      expect(await phone.getByTestId("door-computer").locator(".settings-group-title, h3").first().innerText()).toBe("Use a model on the computer");
      expect(await phone.getByTestId("door-computer").locator("[data-testid=local-server]").first().innerText()).toContain("Found on the computer · ");
      expect(await noSideScroll(phone)).toBe(true);
      await shot(phone, "doors-computer-found-en-390", 1700);
      await phone.context().close();
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${ollama.port}/v1`, lmstudio: `http://127.0.0.1:${studio.port}/v1` }) });

    await fixture(async f => {
      const page = await f.open(f.mac, 1280, { language: "zh", dark: true, hash: "#/settings/models" });
      await ready(page);
      expect(await page.getByTestId("local-none").innerText()).toContain("没有找到模型服务");
      expect(await page.getByTestId("local-none").innerText()).toContain("安装 Ollama 或 LM Studio");
      await shot(page, "doors-computer-none-zh-1280", 1700);
      started = Bun.serve({ hostname: "127.0.0.1", port: later, fetch: () => Response.json({ object: "list", data: [{ id: "phi-4", object: "model" }] }) });
      await page.getByTestId("local-look-again").click();
      await page.getByTestId("local-server").waitFor();
      expect(await page.getByTestId("local-server").innerText()).toContain("phi-4");
      expect(await page.getByTestId("local-none").count()).toBe(0);
      expect(await focused(page)).not.toBe("local-look-again");
      await page.context().close();
    }, { OPENOX_LOCAL_SERVER_PROBES: probes({ llamacpp: `http://127.0.0.1:${later}/v1` }) });
  } finally { ollama.stop(true); studio.stop(true); started?.stop(true); }
}, 180_000);

test("MS-25 when a signed-in account's refresh is refused, the chat's error says 'Sign in to ChatGPT again' with Open Models, in both languages, and nothing moves to another provider", async () => {
  await fixture(async f => {
    chatgpt(f, { expiresIn: 1, refuse: true });
    f.on(openai.responses, () => { throw new Error("The refused account must not be used"); });
    await f.signedIn("openai");
    const row = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openai");
    const model = row.models.find((entry: any) => entry.api === "openai-responses");
    const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider: "openai", modelId: model.id } });
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
    const done = await f.until(() => f.json<{ busy: boolean; error?: string | null }>(`/api/conversations/${id}`), value => !value.busy);
    expect(done.error).toBeTruthy();
    expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "openai").account).toBe("signInAgain");
    for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
      const english = language === "en", page = await f.open(width === 1280 ? f.mac : f.phone, width, { language, dark, touch: width < 600, hash: `#/c/${id}` });
      const title = page.getByTestId("run-error-title");
      await title.waitFor();
      expect(await title.innerText()).toBe(english ? "Sign in to ChatGPT again" : "请重新登录 ChatGPT");
      expect(await page.getByTestId("run-error").innerText()).toContain(english ? "Sign in again, or choose another model." : "请重新登录，或换一个模型。");
      expect(await page.getByTestId("run-error-models").innerText()).toBe(english ? "Open Models" : "打开模型设置");
      await shot(page, `doors-chat-error-${language}-${width}`);
      await page.getByTestId("run-error-models").click();
      await page.waitForFunction(() => location.hash === "#/settings/models");
      await ready(page);
      expect(await page.getByTestId("provider-openai").innerText()).toContain(english ? "Sign in again" : "需要重新登录");
      await page.context().close();
    }
    expect((await f.json<any>("/api/conversations/" + id)).summary.model).toMatchObject({ provider: "openai" });
  });
}, 180_000);

test("MS-33 GitHub Copilot from the Mac and from a paired phone: the code sheet reads plainly in both languages, Open GitHub and Copy code work, waiting updates by itself, failures say so, Cancel stops it, and sign-out says where to end it", async () => {
  await fixture(async f => {
    let approved = false, plan = true, polls = 0;
    f.on(github.device, () => deviceCode());
    f.on(github.token, () => { polls++; return approved ? granted() : pending(); });
    f.on(github.copilot, () => plan ? copilotToken() : Response.json({ message: "Not Found" }, { status: 404 }));
    f.on(`${github.api}/models`, () => copilotModels("gemini-3.8-flash", "gpt-5.6-luna", "claude-sonnet-5.5"));
    // The page asks the browser for GitHub's page; the test reads the request instead of letting a popup go out.
    const capture = (page: Page) => page.evaluate(() => { const seen: string[] = []; (window as any).__opened = seen; window.open = (url?: string | URL) => { seen.push(String(url)); return null; }; });
    const opened = (page: Page) => page.evaluate(() => (window as any).__opened as string[]);
    const rows = (page: Page) => page.getByTestId("door-account").locator(".setting-row").evaluateAll(nodes => nodes.map(node => node.getAttribute("data-testid")));
    const state = async () => (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "github-copilot");

    const mac = await f.open(f.mac, 1280, { hash: "#/settings/models" });
    await ready(mac);
    await capture(mac);
    expect(await rows(mac)).toEqual(["door-account-openai", "door-account-github-copilot", "door-account-openrouter"]);
    expect(await mac.getByTestId("door-account-github-copilot").locator(".setting-title").innerText()).toBe("GitHub Copilot");
    expect(await mac.getByTestId("door-account-github-copilot").innerText()).toContain("Uses your GitHub Copilot plan: Claude, GPT, Gemini and more");
    await shot(mac, "copilot-door-en-1280", 1700);
    await mac.getByTestId("door-more").click();
    await mac.getByTestId("more-services-sheet").waitFor();
    expect(await mac.getByTestId("more-github-copilot").count()).toBe(0);
    expect(await mac.getByTestId("more-openrouter").count()).toBe(1);
    await mac.keyboard.press("Escape");
    await mac.getByTestId("more-services-sheet").waitFor({ state: "detached" });

    await mac.getByTestId("door-sign-in-github-copilot").click();
    const sheet = mac.getByTestId("signin-sheet");
    await sheet.waitFor();
    expect(await sheet.getAttribute("aria-label")).toBe("Sign in with GitHub Copilot");
    expect(await mac.getByTestId("signin-uses").innerText()).toBe("This uses your GitHub Copilot plan (Pro, Pro+, Business or Enterprise). After you approve, GitHub asks you to turn on some models (such as Claude and Grok) once; signing in does that for you.");
    expect(await mac.getByTestId("signin-continue").innerText()).toBe("Continue");
    await shot(mac, "copilot-before-en-1280");
    await mac.getByTestId("signin-continue").click();
    await mac.getByTestId("signin-code").waitFor();
    expect(await mac.getByTestId("signin-code").innerText()).toBe(github.userCode);
    expect(await mac.getByTestId("signin-waiting").innerText()).toBe("Enter this code on GitHub");
    expect(await mac.getByTestId("signin-steps").innerText()).toBe("Sign in to GitHub if asked, enter the code, then approve. This page updates by itself.");
    expect(await mac.getByTestId("signin-lasts").innerText()).toBe("The code works for about 15 minutes.");
    expect(await mac.getByTestId("signin-open-github").innerText()).toBe("Open GitHub");
    expect(await mac.getByTestId("signin-copy-code").innerText()).toBe("Copy code");
    expect(await mac.getByTestId("signin-trouble").count()).toBe(0);
    expect(await focused(mac)).toBe("signin-open-github");
    expect(f.opened).toEqual([]);
    expect(await unnamed(mac, '[data-testid="signin-sheet"]')).toEqual([]);
    await shot(mac, "copilot-code-en-1280");
    await mac.getByTestId("signin-copy-code").click();
    await toast(mac, "Code copied");
    expect(await mac.evaluate(() => navigator.clipboard.readText())).toBe(github.userCode);
    await mac.getByTestId("signin-open-github").click();
    expect(await opened(mac)).toEqual([github.page]);
    await f.until(async () => polls, count => count >= 2);
    expect(await sheet.isVisible()).toBe(true);
    expect(await state()).toMatchObject({ configured: false });
    approved = true;
    await sheet.waitFor({ state: "detached" });
    await toast(mac, "Signed in to GitHub Copilot");
    expect(await mac.getByTestId("provider-github-copilot").innerText()).toMatch(/GitHub Copilot\s+Signed in/);
    expect(await mac.getByTestId("door-account-github-copilot").count()).toBe(0);
    expect(await state()).toMatchObject({ configured: true, account: "signedIn" });
    expect((await state()).models.map((model: { id: string }) => model.id).sort()).toEqual(["claude-sonnet-5.5", "gemini-3.8-flash", "gpt-5.6-luna"]);
    expect(f.opened).toEqual([]);
    await shot(mac, "copilot-connected-en-1280", 1700);

    await mac.getByTestId("provider-github-copilot").getByTestId("provider-menu").click();
    await mac.getByTestId("provider-sign-out").click();
    const confirm = mac.getByTestId("signout-confirm");
    await confirm.waitFor();
    expect(await confirm.innerText()).toContain("Sign out of GitHub Copilot?");
    expect(await confirm.innerText()).toContain("GitHub doesn't let this end it for good");
    expect(await mac.getByTestId("signout-apps-link").getAttribute("href")).toBe("https://github.com/settings/applications");
    expect(await mac.getByTestId("signout-apps-link").innerText()).toBe("Open GitHub apps");
    await quiet(mac);
    await shot(mac, "copilot-signout-en-1280");
    await mac.getByTestId("dialog-confirm").click();
    await toast(mac, "Signed out of GitHub Copilot");
    await mac.getByTestId("door-account-github-copilot").waitFor();
    expect(await state()).toMatchObject({ configured: false, models: [] });

    plan = false;
    await mac.getByTestId("door-sign-in-github-copilot").click();
    await mac.getByTestId("signin-continue").click();
    await mac.getByTestId("signin-error").waitFor();
    expect(await mac.getByTestId("signin-error").innerText()).toBe("This GitHub account doesn't have an active Copilot plan, or Copilot isn't turned on for it.");
    expect(await mac.getByTestId("signin-code").count()).toBe(0);
    expect(await state()).toMatchObject({ configured: false });
    await quiet(mac);
    await shot(mac, "copilot-failed-en-1280");
    plan = true;
    await mac.getByTestId("signin-retry").click();
    await sheet.waitFor({ state: "detached" });
    await toast(mac, "Signed in to GitHub Copilot");
    expect(await state()).toMatchObject({ configured: true, account: "signedIn" });
    await f.json("/api/settings/providers/github-copilot/account", "DELETE");

    approved = false;
    await mac.reload();
    await ready(mac);
    await capture(mac);
    await mac.getByTestId("door-sign-in-github-copilot").click();
    await mac.getByTestId("signin-continue").click();
    await mac.getByTestId("signin-code").waitFor();
    await f.until(async () => polls, count => count >= 1);
    await mac.getByTestId("signin-cancel").click();
    await sheet.waitFor({ state: "detached" });
    expect(await focused(mac)).toBe("door-sign-in-github-copilot");
    await Bun.sleep(300);
    const seen = polls;
    await Bun.sleep(2_200);
    expect(polls).toBe(seen);
    expect(await state()).toMatchObject({ configured: false });
    await mac.context().close();

    const phone = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/models" });
    await ready(phone);
    await capture(phone);
    expect(await rows(phone)).toEqual(["door-account-openai", "door-account-github-copilot", "door-account-openrouter"]);
    expect(await phone.getByTestId("door-account-github-copilot").innerText()).toContain("使用你的 GitHub Copilot 订阅：Claude、GPT、Gemini 等");
    await phone.getByTestId("door-sign-in-github-copilot").tap();
    await phone.getByTestId("signin-sheet").waitFor();
    expect(await phone.getByTestId("signin-uses").innerText()).toBe("这会使用你的 GitHub Copilot 订阅（Pro、Pro+、Business 或 Enterprise）。你批准后，GitHub 需要你一次性启用部分模型（如 Claude、Grok），登录时会替你完成。");
    expect(await phone.getByTestId("signin-continue").innerText()).toBe("继续");
    await shot(phone, "copilot-before-zh-390");
    await phone.getByTestId("signin-continue").tap();
    await phone.getByTestId("signin-code").waitFor();
    expect(await phone.getByTestId("signin-waiting").innerText()).toBe("在 GitHub 上输入这个代码");
    expect(await phone.getByTestId("signin-steps").innerText()).toBe("如有提示请先登录 GitHub，输入代码并批准。这个页面会自动更新。");
    expect(await phone.getByTestId("signin-lasts").innerText()).toBe("这个代码约 15 分钟内有效。");
    expect(await phone.getByTestId("signin-open-github").innerText()).toBe("打开 GitHub");
    expect(await phone.getByTestId("signin-copy-code").innerText()).toBe("复制代码");
    expect(await phone.getByTestId("signin-open-github").evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(32);
    expect(await phone.getByTestId("signin-code").evaluate(node => { const box = node.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })).toBe(true);
    expect(await unnamed(phone, '[data-testid="signin-sheet"]')).toEqual([]);
    await shot(phone, "copilot-code-zh-390");
    await phone.getByTestId("signin-copy-code").tap();
    await toast(phone, "代码已复制");
    await phone.getByTestId("signin-open-github").tap();
    expect(await opened(phone)).toEqual([github.page]);
    expect(f.opened).toEqual([]);
    approved = true;
    await phone.getByTestId("signin-sheet").waitFor({ state: "detached" });
    await toast(phone, "已登录 GitHub Copilot");
    expect(await phone.getByTestId("provider-github-copilot").innerText()).toMatch(/GitHub Copilot\s+已登录/);
    await phone.getByTestId("provider-github-copilot").getByTestId("provider-menu").tap();
    await phone.getByTestId("provider-sign-out").tap();
    expect(await phone.getByTestId("signout-confirm").innerText()).toContain("GitHub 不允许这里彻底结束它");
    expect(await phone.getByTestId("signout-apps-link").innerText()).toBe("打开 GitHub 应用页面");
    await quiet(phone);
    await shot(phone, "copilot-signout-zh-390");
    await phone.getByTestId("dialog-confirm").tap();
    await toast(phone, "已退出 GitHub Copilot");
    plan = false;
    await phone.getByTestId("door-sign-in-github-copilot").tap();
    await phone.getByTestId("signin-continue").tap();
    await phone.getByTestId("signin-error").waitFor();
    expect(await phone.getByTestId("signin-error").innerText()).toBe("这个 GitHub 账号没有可用的 Copilot 订阅，或还没有开启 Copilot。");
    await shot(phone, "copilot-failed-zh-390");
    await phone.context().close();
  }, { OPENOX_COPILOT_SIGNIN: "1" });
}, 240_000);

test("MS-34 when GitHub refuses a Copilot refresh, the chat's error says 'Sign in to GitHub Copilot again' with Open Models, in both languages, and nothing moves to another provider", async () => {
  await fixture(async f => {
    let refuse = false;
    f.on(github.device, () => deviceCode());
    f.on(github.token, () => granted());
    f.on(github.copilot, () => refuse ? Response.json({ message: "Bad credentials" }, { status: 401 }) : copilotToken(1, 60));
    f.on(`${github.api}/models`, () => copilotModels("gemini-3.8-flash"));
    f.on(`${github.api}/chat/completions`, () => { throw new Error("The refused account must not be used"); });
    const started = await f.json<SignIn>("/api/settings/providers/github-copilot/sign-in", "POST", {});
    expect((await f.until(() => f.json<SignIn>(`/api/settings/providers/sign-in/${started.session}`), value => value.state !== "waiting")).state).toBe("signedIn");
    refuse = true;
    const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: { provider: "github-copilot", modelId: "gemini-3.8-flash" } });
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "hello" });
    const done = await f.until(() => f.json<{ busy: boolean; error?: string | null }>(`/api/conversations/${id}`), value => !value.busy);
    expect(done.error).toBeTruthy();
    expect((await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "github-copilot").account).toBe("signInAgain");
    for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
      const english = language === "en", page = await f.open(width === 1280 ? f.mac : f.phone, width, { language, dark, touch: width < 600, hash: `#/c/${id}` });
      const title = page.getByTestId("run-error-title");
      await title.waitFor();
      expect(await title.innerText()).toBe(english ? "Sign in to GitHub Copilot again" : "请重新登录 GitHub Copilot");
      expect(await page.getByTestId("run-error").innerText()).toContain(english ? "Sign in again, or choose another model." : "请重新登录，或换一个模型。");
      expect(await page.getByTestId("run-error-models").innerText()).toBe(english ? "Open Models" : "打开模型设置");
      await shot(page, `copilot-chat-error-${language}-${width}`);
      await page.getByTestId("run-error-models").click();
      await page.waitForFunction(() => location.hash === "#/settings/models");
      await ready(page);
      expect(await page.getByTestId("provider-github-copilot").innerText()).toContain(english ? "Sign in again" : "需要重新登录");
      expect(await page.getByTestId("account-sign-in-github-copilot").innerText()).toBe(english ? "Sign in" : "登录");
      await page.context().close();
    }
    expect((await f.json<any>("/api/conversations/" + id)).summary.model).toMatchObject({ provider: "github-copilot" });
  }, { OPENOX_COPILOT_SIGNIN: "1" });
}, 180_000);

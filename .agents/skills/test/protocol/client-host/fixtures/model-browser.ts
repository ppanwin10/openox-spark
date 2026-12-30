import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";
import { Host } from "../../../../../../apps/linux/src/host";
import { machine } from "../../../../../../apps/linux/src/machine";
import { startServer } from "../../../../../../apps/linux/src/server";
import type { Browser, Page } from "../../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./one-browser";
import { browse, fakeProviders, native, probes, type Handler, type Hit } from "./provider-fakes";

/** Decisions 0089 and 0090: an isolated Host in one process with fake providers, the Mac browser's and a paired phone's cookies, and (unless told otherwise) Chromium. */
export type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; touch?: boolean };
export type Fixture = {
  host: Host; origin: string; mac: string; phone: string; opened: string[]; hits: Hit[];
  on(url: string, handler: Handler): void;
  api(path: string, method?: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  json<T = any>(path: string, method?: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  open(cookie: string, width: number, options?: OpenOptions): Promise<Page>;
  browse(link: string, extra?: Record<string, string>): Promise<Response>;
  until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T>;
  /** `between`: what changes in the saved data while the Host is closed. */
  restart(between?: () => Promise<void>): Promise<void>;
};

export const shots = process.env.OPENOX_TEST_ARTIFACTS;
/** However busy or full the computer is that runs the tests, theirs is fine, unless a test says otherwise (decision 0299). */
machine.read = async () => process.env.OX_TEST_MACHINE ? JSON.parse(await readFile(process.env.OX_TEST_MACHINE, "utf8")) : { free: 200e9, total: 500e9, load: 0.2, memory: "ok", heat: "ok" };
export async function duplex(page: Page, echo = true) {
  page.setDefaultTimeout(9_000);
  await page.evaluate(protectedTrack => {
    const audio = { openings: 0, active: 0, starts: 0, aborts: 0, cuts: 0, spoken: [] as string[], playing: false,
      begin: () => {}, words: (_text: string, _final: boolean, _confidence: number) => {}, finish: () => {}, late: () => {} };
    Reflect.set(window, "__duplex", audio);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getSupportedConstraints: () => ({ echoCancellation: true, noiseSuppression: true }),
      async getUserMedia() {
        audio.openings++; audio.active++;
        const track = { readyState: "live", enabled: true, kind: "audio",
          getSettings: () => ({ echoCancellation: protectedTrack, noiseSuppression: true }),
          stop() { if (track.readyState === "live") audio.active--; track.readyState = "ended"; } };
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    } });
    class LocalRecognition {
      declare processLocally: boolean;
      continuous = false;
      onstart?: () => void;
      onspeechstart() {}
      onspeechend() {}
      onresult?: (value: object) => void;
      static async available({ processLocally }: { processLocally: boolean }) { return processLocally ? "available" : "unavailable"; }
      start(track: MediaStreamTrack) {
        if (!this.processLocally || !this.continuous || !track?.getSettings().echoCancellation) throw new Error("Unqualified capture");
        audio.starts++;
        const sink = this.onresult;
        const result = (transcript: string, isFinal: boolean, confidence: number) =>
          ({ resultIndex: 0, results: [Object.assign([{ transcript, confidence }], { isFinal })] });
        audio.begin = () => this.onspeechstart?.();
        audio.words = (text, final, confidence) => this.onresult?.(result(text, final, confidence));
        audio.finish = () => this.onspeechend?.();
        audio.late = () => sink?.(result("A discarded final.", true, 1));
        this.onstart?.();
      }
      abort() { audio.aborts++; }
    }
    LocalRecognition.prototype.processLocally = false;
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: LocalRecognition });
    Object.defineProperty(window, "SpeechSynthesisUtterance", { configurable: true, value: class {
      readonly text: string;
      constructor(text: string) { this.text = text; }
    } });
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: {
      getVoices: () => ["en-US", "zh-CN"].map(lang => ({ lang, localService: true })),
      speak(line: SpeechSynthesisUtterance) {
        if (!line.voice?.localService) throw new Error("Non-local playback");
        audio.playing = true; audio.spoken.push(line.text);
      },
      cancel() { if (audio.playing) audio.cuts++; audio.playing = false; },
    } });
  }, echo);
}
export const hear = (page: Page, text: string, final = true, confidence = 0.98) => page.evaluate(({ text, final, confidence }) => {
  const audio = Reflect.get(window, "__duplex");
  audio.begin(); audio.words(text, final, confidence);
  if (final) audio.finish();
}, { text, final, confidence });
export const tracks = (page: Page) => page.evaluate(() => Reflect.get(window, "__duplex").active);

export const simulatedSpeech = (page: Page) => page.evaluate(() => {
  const state = { starts: 0, aborts: 0, denied: false, heard(_text: string, _final = true) {} };
  Reflect.set(window, "__speech", state);
  const ScriptedRecognition = class {
    onresult?: (event: object) => void;
    onerror?: (event: object) => void;
    onend?: () => void;
    start() {
      state.starts++;
      state.heard = (text, final = true) => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: text }], { isFinal: final })] });
      if (state.denied) { this.onerror?.({ error: "not-allowed" }); this.onend?.(); }
    }
    stop() { this.onend?.(); }
    abort() { state.aborts++; this.onend?.(); }
  };
  Object.defineProperty(window, "SpeechRecognition", { value: ScriptedRecognition, configurable: true });
});
export const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;

export async function fixture(work: (fixture: Fixture) => Promise<void>, extra: Record<string, string> = {}, options: { browser?: boolean; name?: string } = {}) {
  const spare = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }), idle = spare.port;
  spare.stop(true);
  const env: Record<string, string> = { OPENOX_PROVIDER_SIGNIN: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_RICH_ANSWERS: "1", OPENOX_ASSISTANT_VOICE: "1", OPENOX_MUSE_APP_SHELL: "1",
    OPENOX_LOCAL_HOST_ENTRY: "1", OPENOX_VERTEX_ADC: "0", OPENOX_MEDIA_URL: "http://local-media.invalid", OPENOX_SIGNIN_RETRY_MS: "5",
    OPENOX_LOCAL_SERVER_PROBES: probes({ ollama: `http://127.0.0.1:${idle}/v1` }), ...extra };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const fake = fakeProviders(), opened: string[] = [];
  const data = await mkdtemp(join(tmpdir(), `ox-${options.name ?? "models"}-`));
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../../apps/linux/node_modules/playwright-core");
  const engine = process.env.OX_ENGINE === "webkit" ? engines.webkit : engines.chromium;
  const browser: Browser | undefined = options.browser === false ? undefined : await oneBrowser(engine);
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    const start = async (port = 0) => {
      host = await Host.open({ data, hostID: "Models fixture", version: "fixture", quiet: true });
      host.openURL = async url => { opened.push(url); };
      server = await startServer(host, { hostname: "127.0.0.1", port });
      host.localWorkspaceOrigin = `http://127.0.0.1:${server.port}`;
      host.localPort = server.port!;
    };
    await start();
    const origin = `http://127.0.0.1:${server!.port}`;
    const { token } = await host!.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => native(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const json = async <T,>(path: string, method = "GET", body?: unknown, headers?: Record<string, string>) => {
      const response = await api(path, method, body, headers);
      if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}: ${await response.text()}`);
      return await response.json() as T;
    };
    const post = (path: string, body: unknown) => native(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
    const mac = cookieOf(await post("/api/local-workspace", { grant: host!.devices.createWorkspaceGrant().grant, name: "Mac browser" }));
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
    const open = async (cookie: string, width: number, openOptions: OpenOptions = {}) => {
      if (!browser) throw new Error("This fixture has no browser");
      const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", hasTouch: openOptions.touch, isMobile: openOptions.touch,
        locale: openOptions.language === "zh" ? "zh-CN" : "en-US", colorScheme: openOptions.dark ? "dark" : "light",
        permissions: engine === engines.chromium ? ["clipboard-read", "clipboard-write"] : [] });
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
      await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
      const page = await context.newPage();
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await page.goto(`${origin}/${openOptions.hash ?? "#/main"}`);
      return page;
    };
    const restart = async (between?: () => Promise<void>) => { const port = server!.port!; server?.stop(true); await host?.close(); await between?.(); await start(port); };
    await work({ get host() { return host!; }, origin, mac, phone, opened, hits: fake.hits, on: fake.on, api, json, open, browse, until, restart });
  } finally {
    await browser?.close();
    server?.stop(true); await host?.close(); fake.restore();
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

export const focused = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? "");
export const toast = (page: Page, text: string) => page.getByTestId("toast-info").filter({ hasText: text }).waitFor();
export const unnamed = (page: Page, root: string) => page.locator(root).evaluate(node => [...node.querySelectorAll<HTMLElement>("button, a[href], input, select, summary")]
  .filter(control => control.getClientRects().length > 0 && !(control.getAttribute("aria-label") ?? "").trim() && !(control.textContent ?? "").trim() && !(control as HTMLInputElement).labels?.length)
  .map(control => control.outerHTML.slice(0, 90)));
export const noSideScroll = (page: Page) => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>('[data-testid="settings-body"]')!;
  const outside = [...body.querySelectorAll<HTMLElement>("*")].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5);
  return document.documentElement.scrollWidth <= innerWidth && body.scrollWidth <= body.clientWidth && outside.length === 0;
});
export const shot = async (page: Page, name: string, height?: number) => {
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

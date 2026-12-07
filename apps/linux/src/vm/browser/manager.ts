import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type BrowserContext, type CDPSession, type ElementHandle, type Frame as PageFrame, type Page, type Route, type WebSocketRoute } from "playwright-core";
import { resolvesPublic } from "../net";
import { oneSignInEnabled } from "../../config";
import { EgressProxy } from "./proxy";
import { registrableSite } from "./site";
import { BrowserOwnership } from "./ownership";

export interface LivePage {
  readonly id: string;
  readonly owner: string;
  readonly label: string;
  readonly conversationId?: number;
  readonly page: Page;
  readonly createdAt: number;
  usedAt: number;
  view?: PageView;
  /** Opened by the person (the Browsers tab's "+") and not yet taken over by a step. */
  person?: boolean;
}
interface PageCast { session: CDPSession; latest?: Frame; rejected?: string; pendingSize?: { width: number; height: number }; crop?: string; cropSeen?: number }
interface PageView { session: Promise<CDPSession>; serial: Promise<unknown>; mobile: number; buttons: number; touching: boolean; points: Map<number, Contact>; clock: number; last: number;
  listeners: Set<(frame: Frame) => void>; cast?: PageCast; visible?: { width: number; height: number } }
export interface Contact { id: number; x: number; y: number }
export interface Gesture { kind: "start" | "move" | "end" | "cancel"; points: Contact[]; at: number }
export interface PageState { id: string; owner: string; label: string; conversationId: number | null; url: string; title: string; viewport: { width: number; height: number } }
export interface MouseInput { type: "mouse"; kind: "move" | "down" | "up" | "cancel"; x: number; y: number; button: "none" | "left" | "middle" | "right"; buttons: number; clicks: number; modifiers: number }
export type PageInput =
  | { type: "navigate"; url: string }
  | { type: "tap"; x: number; y: number }
  | MouseInput
  | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "touch"; events: Gesture[]; sentAt: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string }
  | { type: "back" } | { type: "forward" } | { type: "reload" };
export interface Frame { data: string; width: number; height: number; scrollX: number; scrollY: number; zoom: number }
export interface SignIn { username?: string; password?: string; code?: string }
export type SignInStatus = "submitted" | "form" | "code" | "none" | "moved";
const noPasskeys = `(() => {
  const unavailable = () => Promise.reject(new DOMException("Passkeys aren't available in this browser.", "NotAllowedError"));
  try {
    if (window.PublicKeyCredential) {
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
      if (PublicKeyCredential.isConditionalMediationAvailable) PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
    }
    const credentials = navigator.credentials;
    if (credentials) {
      const get = credentials.get.bind(credentials), create = credentials.create.bind(credentials);
      credentials.get = options => options && options.publicKey ? unavailable() : get(options);
      credentials.create = options => options && options.publicKey ? unavailable() : create(options);
    }
  } catch {}
})();`;
export interface BrowserOptions { userDataDir: string; onChange(): void; onWarning(message: string): void; headless?: boolean; maxPages?: number; ownedRecovery?: boolean; extensions?(): Promise<string[]> }

const allowedSchemes = new Set(["data:", "blob:", "about:"]);
const visible = (selectors: string[]) => selectors.map(selector => `${selector}:visible`).join(", ");
const codeMarks = ['[autocomplete="one-time-code" i]', ...["otp", "2fa", "mfa", "totp", "one-time", "onetime", "verif"].flatMap(word => [`[name*="${word}" i]`, `[id*="${word}" i]`])];
const codeFields = visible(codeMarks.map(mark => `input${mark}`));
const passwordFields = visible([`input[type="password" i]${codeMarks.map(mark => `:not(${mark})`).join("")}`]);
const site = (url: string) => { try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? registrableSite(parsed.hostname) : undefined; } catch { return undefined; } };
const fingers = (event: Gesture) => event.points.map(point => point.id).sort((a, b) => a - b).join(",");

function thin(events: Gesture[]) {
  const kept: Gesture[] = [];
  let anchor = 0, newest = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!, next = events[index + 1];
    if (event.kind !== "move" || next?.kind !== "move" || fingers(event) !== fingers(next)) { anchor = newest = event.at; kept.push(event); continue; }
    if (newest - event.at > 100 || anchor - event.at < 16) continue;
    anchor = event.at;
    kept.push(event);
  }
  return kept.reverse();
}
const keys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown", "Space"]);
export function isPageKey(key: string) {
  const parts = key.split("+"), base = parts.pop()!;
  return parts.length <= 2 && new Set(parts).size === parts.length && parts.every(part => ["Shift", "ControlOrMeta"].includes(part))
    && (parts.includes("ControlOrMeta") ? base === "a" : keys.has(base));
}
export const defaultViewport = { width: 1280, height: 800 };
const origin = (url: string) => { try { const parsed = new URL(url); return `${parsed.protocol}//${parsed.host}`; } catch { return url.slice(0, url.indexOf(":") + 1) || "invalid URL"; } };

function jpegSize(data: string) {
  const bytes = Buffer.from(data, "base64");
  for (let offset = 2; offset + 9 < bytes.length && bytes[offset] === 0xff; offset += 2 + bytes.readUInt16BE(offset + 2)) {
    if (bytes[offset + 1]! >= 0xc0 && bytes[offset + 1]! <= 0xc3) return { width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
  }
  throw new Error("The browser sent an unreadable JPEG frame");
}

// Host-made HTML in a tab a website had: navigate away first so the site's window, timers and scripts are gone and can't read what's shown next.
const freshContent = async (page: Page, html: string) => {
  await page.goto("about:blank", { timeout: 10_000 }).catch(() => {});
  await page.setContent(html, { waitUntil: "domcontentloaded", timeout: 10_000 }).catch(() => {});
};

export class BrowserManager {
  private options: BrowserOptions;
  private launching?: Promise<BrowserContext>;
  private userAgent?: string;
  private pages = new Map<string, LivePage>();
  private closed = false;
  private proxy: EgressProxy;
  private publicReads = new Set<BrowserContext>();
  private ownership?: BrowserOwnership;
  private permissionGuards = new Map<string, (url: string, page: Page | null) => Promise<boolean>>();

  constructor(options: BrowserOptions) {
    this.options = options;
    if (options.ownedRecovery) this.ownership = new BrowserOwnership(options.userDataDir, options.onWarning);
    this.proxy = new EgressProxy(target => options.onWarning(`blocked non-public connection ${origin(target.includes("://") ? target : `https://${target}`)}`));
  }

  async prepare() { await this.ownership?.prepare(); }
  publicEgressProxy() { return this.proxy.url(); }

  private async launch() {
    await mkdir(this.options.userDataDir, { recursive: true, mode: 0o700 });
    await this.markCleanExit();
    const extensions = await this.options.extensions?.() ?? [];
    const launchOptions = {
      channel: "chromium", headless: this.options.headless ?? true, chromiumSandbox: false, viewport: defaultViewport, acceptDownloads: false,
      serviceWorkers: "block" as const, locale: "en-US", ignoreDefaultArgs: ["--enable-automation", ...extensions.length ? ["--disable-extensions"] : []], proxy: { server: await this.proxy.url(), bypass: "<-loopback>" },
      args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check", "--disable-features=Translate,MediaRouter",
        "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--hide-crash-restore-bubble", "--disable-session-crashed-bubble", "--noerrdialogs",
        ...extensions.length ? [`--disable-extensions-except=${extensions.join(",")}`, `--load-extension=${extensions.join(",")}`] : []],
    };
    const launch = (options: typeof launchOptions & { userAgent?: string }) => this.ownership
      ? this.ownership.launch(options) : chromium.launchPersistentContext(this.options.userDataDir, options);
    let context = await launch(launchOptions);
    const probe = context.pages()[0] ?? await context.newPage();
    const agent = await probe.evaluate(() => navigator.userAgent);
    this.userAgent = agent.replace("HeadlessChrome", "Chrome");
    if (agent !== this.userAgent) {
      await context.close();
      context = await launch({ ...launchOptions, userAgent: this.userAgent });
    }
    for (const page of context.pages()) await page.close().catch(() => {});
    // Decision 0043: this browser has no passkeys. Say so up front (as a computer without Touch ID does) and refuse passkey requests at once,
    // so a site moves to its other ways instead of waiting on an invisible passkey dialog that blocks the page.
    if (oneSignInEnabled()) await context.addInitScript({ content: noPasskeys });
    await context.route("**/*", route => this.guard(route));
    await context.routeWebSocket(/.*/, socket => this.guardSocket(socket));
    context.on("close", () => {
      if (this.launching) this.launching = undefined;
      this.pages.clear();
      this.options.onChange();
    });
    context.on("page", page => this.adopt(page));
    return context;
  }

  private async markCleanExit() {
    // A Host restart can kill Chromium; without this its restore bar crops every later page.
    const path = join(this.options.userDataDir, "Default", "Preferences");
    try {
      const preferences = JSON.parse(await readFile(path, "utf8")) as { profile?: Record<string, unknown> };
      if (preferences.profile?.exit_type === "Normal" && preferences.profile?.exited_cleanly !== false) return;
      preferences.profile = { ...preferences.profile, exit_type: "Normal", exited_cleanly: true };
      await writeFile(path, JSON.stringify(preferences), { mode: 0o600 });
    } catch {}
  }

  private async guard(route: Route) {
    const url = route.request().url();
    const scheme = url.slice(0, url.indexOf(":") + 1).toLowerCase();
    if (this.permissionGuards.size && !allowedSchemes.has(scheme)) {
      try {
        const page = route.request().frame().page(), parent = await page.opener();
        const source = [...this.pages.values()].find(live => live.page === page) ?? [...this.pages.values()].find(live => live.page === parent);
        const guard = source && this.permissionGuards.get(source.owner.split("#")[0]!);
        if (guard && !await guard(url, page)) {
          this.options.onWarning(`blocked model Browser request ${origin(url)}`);
          return route.abort("blockedbyclient");
        }
      } catch {
        // A popup's first navigation has no frame yet; only a session that allows popups may admit it.
        let admitted = false;
        if (route.request().isNavigationRequest()) for (const guard of this.permissionGuards.values()) if (await guard(url, null).catch(() => false)) { admitted = true; break; }
        if (!admitted) {
          this.options.onWarning(`unverified Browser request ${origin(url)}`);
          return route.abort("blockedbyclient");
        }
      }
    }
    if (allowedSchemes.has(scheme) || await resolvesPublic(url)) return route.fallback();
    this.options.onWarning(`blocked non-public request ${origin(url)}`);
    return route.abort("blockedbyclient");
  }
  permissionGuard(owner: string, guard?: (url: string, page: Page | null) => Promise<boolean>) {
    if (guard) this.permissionGuards.set(owner, guard); else this.permissionGuards.delete(owner);
  }

  private async guardSocket(socket: WebSocketRoute) {
    if (await resolvesPublic(socket.url(), ["ws:", "wss:"])) { socket.connectToServer(); return; }
    this.options.onWarning(`blocked non-public WebSocket ${origin(socket.url())}`);
    await socket.close({ code: 1008, reason: "Blocked by Ox" });
  }

  private adopt(page: Page) {
    void page.opener().then(parent => {
      if (!parent || [...this.pages.values()].some(live => live.page === page)) return;
      const source = [...this.pages.values()].find(live => live.page === parent);
      if (!source) return;
      this.register(page, `${source.owner.split("#")[0]}#popup`, `${source.label} (popup)`, source.conversationId);
    }, () => {});
  }

  private register(page: Page, owner: string, label: string, conversationId?: number) {
    const live: LivePage = { id: crypto.randomUUID(), owner, label, ...(conversationId !== undefined ? { conversationId } : {}), page, createdAt: Date.now(), usedAt: Date.now() };
    this.pages.set(live.id, live);
    page.on("close", () => {
      if (this.pages.get(live.id)?.page === page) { this.pages.delete(live.id); this.options.onChange(); }
    });
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) this.options.onChange(); });
    page.on("dialog", dialog => { void (dialog.type() === "alert" || dialog.type() === "beforeunload" ? dialog.accept() : dialog.dismiss()).catch(() => {}); });
    page.on("crash", () => { this.options.onWarning(`page crashed owner=${owner}`); void page.close().catch(() => {}); });
    this.options.onChange();
    return live;
  }

  async context() {
    if (this.closed) throw new Error("The browser is shutting down");
    this.launching ??= this.launch().catch(error => { this.launching = undefined; throw error; });
    return this.launching;
  }

  async restart() {
    const launching = this.launching;
    this.launching = undefined;
    if (launching) await (await launching.catch(() => undefined))?.close().catch(() => {});
    this.pages.clear();
    this.options.onChange();
  }

  async open(owner: string, label: string, conversationId?: number) {
    const existing = this.byOwner(owner);
    if (existing && !existing.page.isClosed()) { existing.usedAt = Date.now(); return existing; }
    const context = await this.context();
    await this.trim();
    const page = await context.newPage();
    return this.register(page, owner, label, conversationId);
  }

  async withAnonymousPage<T>(url: string, domain: string, signal: AbortSignal, work: (page: Page) => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (!await resolvesPublic(url)) throw new Error("Anonymous research requires a public destination.");
    const source = new URL(url), browser = (await this.context()).browser();
    if (!browser) throw new Error("The Host browser cannot create an anonymous context.");
    const isolated = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, viewport: defaultViewport, locale: "en-US",
      ...(this.userAgent ? { userAgent: this.userAgent } : {}), proxy: { server: await this.proxy.url(), bypass: "<-loopback>" } });
    this.publicReads.add(isolated);
    const timeout = AbortSignal.timeout(20_000), stop = AbortSignal.any([signal, timeout]);
    let bytes = 0, requests = 0, oversized = false;
    const close = () => { void isolated.close().catch(error => this.options.onWarning(`anonymous research context close failed: ${String(error)}`)); };
    stop.addEventListener("abort", close, { once: true });
    try {
      const page = await isolated.newPage(), session = await isolated.newCDPSession(page);
      await session.send("Network.enable");
      const received = new Map<string, number>();
      const transferred = (id: string, total: number) => {
        const previous = received.get(id) ?? 0;
        if (total <= previous) return;
        received.set(id, total); bytes += total - previous;
        if (bytes > 4 * 1024 * 1024) { oversized = true; close(); }
      };
      session.on("Network.dataReceived", event => transferred(event.requestId, (received.get(event.requestId) ?? 0) + event.encodedDataLength));
      session.on("Network.loadingFinished", event => transferred(event.requestId, event.encodedDataLength));
      await isolated.route("**/*", route => {
        const request = route.request(), target = new URL(request.url());
        if (request.method() !== "GET" || target.hostname !== domain && !target.hostname.endsWith(`.${domain}`)
          || source.protocol === "https:" && target.protocol !== "https:" || ++requests > 64
          || ["image", "media", "font"].includes(request.resourceType())) return route.abort("blockedbyclient");
        return this.guard(route);
      });
      await isolated.routeWebSocket(/.*/, socket => socket.close({ code: 1008, reason: "Anonymous research does not open sockets" }));
      const value = await work(page);
      if (oversized) throw new Error("oversized");
      stop.throwIfAborted();
      return value;
    } catch (error) {
      if (oversized) throw new Error("Anonymous research exceeded its 4 MiB response limit.");
      if (timeout.aborted) throw new Error("Anonymous research did not finish within 20 seconds.");
      throw error;
    } finally {
      stop.removeEventListener("abort", close);
      await isolated.close();
      this.publicReads.delete(isolated);
    }
  }

  // Visible research (OPENOX_VISIBLE_RESEARCH): one view-only tab per chat in its own anonymous context (no cookies, no logins), following the
  // pages the assistant searches and reads so the chat's Computer screen shows them. The assistant's Browser functions never control it.
  private readers = new Map<number, { context: BrowserContext; live: LivePage; url: string }>();
  // Parallel reads share one reading tab per chat.
  private openingReaders = new Map<number, Promise<{ context: BrowserContext; live: LivePage; url: string } | undefined>>();
  /** Shows a page the Host made (a Google search's results) in the chat's view-only reading tab. */
  async showReadingContent(conversationId: number, title: string, html: string) {
    const reader = await this.reader(conversationId);
    if (!reader) return;
    reader.url = `content:${title}`; reader.live.usedAt = Date.now();
    await freshContent(reader.live.page, html);
  }

  async showReading(conversationId: number, url: string) {
    if (this.closed || !/^https?:/i.test(url) || !await resolvesPublic(url).catch(() => false)) return;
    const reader = await this.reader(conversationId);
    if (!reader) return;
    if (reader.url === url) return;
    reader.url = url; reader.live.usedAt = Date.now();
    const page = reader.live.page, response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 }).catch(() => null);
    // Sites that turn away an anonymous browser would otherwise show Chrome's error page; show what's being read instead.
    if (reader.url === url && !page.isClosed() && (!response || response.status() >= 400 || page.url().startsWith("chrome-error:"))) {
      const host = new URL(url).hostname.replace(/^www\./, ""), escape = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
      await freshContent(page, `<!doctype html><html><head><meta charset="utf-8"><title>${escape(host)}</title></head><body style="margin:0;height:100vh;display:grid;place-items:center;background:#f5f5f7;font:15px -apple-system,Helvetica,Arial,sans-serif;color:#1d1d1f"><div style="text-align:center;max-width:70%"><div style="font-size:22px;font-weight:600;margin-bottom:8px">Reading ${escape(host)}</div><div style="color:#6e6e73;overflow-wrap:anywhere">${escape(url.slice(0, 200))}</div></div></body></html>`).catch(() => {});
    }
  }

  private async reader(conversationId: number) {
    if (this.closed) return undefined;
    const existing = this.readers.get(conversationId);
    if (existing && !existing.live.page.isClosed()) return existing;
    let opening = this.openingReaders.get(conversationId);
    if (!opening) {
      opening = this.openReader(conversationId).finally(() => this.openingReaders.delete(conversationId));
      this.openingReaders.set(conversationId, opening);
    }
    return opening;
  }

  private async openReader(conversationId: number) {
    const stale = this.readers.get(conversationId);
    if (stale) { this.readers.delete(conversationId); this.publicReads.delete(stale.context); void stale.context.close().catch(() => {}); }
    {
      const browser = (await this.context()).browser();
      if (!browser) return;
      const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, viewport: defaultViewport, locale: "en-US",
        ...(this.userAgent ? { userAgent: this.userAgent } : {}), proxy: { server: await this.proxy.url(), bypass: "<-loopback>" } });
      await context.route("**/*", async route => {
        const request = route.request(), target = request.url(), scheme = target.slice(0, target.indexOf(":") + 1).toLowerCase();
        if (["data:", "blob:", "about:"].includes(scheme)) return route.fallback();
        if (request.method() !== "GET" || !["http:", "https:"].includes(scheme) || ["media", "font", "websocket"].includes(request.resourceType()) || !await resolvesPublic(target).catch(() => false))
          return route.abort("blockedbyclient");
        return route.fallback();
      });
      await context.routeWebSocket(/.*/, socket => socket.close({ code: 1008, reason: "View-only research tab" }));
      const page = await context.newPage();
      context.on("page", popup => { if (popup !== page) void popup.close().catch(() => {}); });
      const reader = { context, live: this.register(page, `browser:${conversationId}#reading`, "Reading", conversationId), url: "" };
      this.readers.set(conversationId, reader);
      this.publicReads.add(context);
      return reader;
    }
  }
  async closeReading(conversationId: number) {
    const reader = this.readers.get(conversationId);
    if (!reader) return;
    this.readers.delete(conversationId); this.publicReads.delete(reader.context);
    await reader.context.close().catch(() => {});
    this.pages.delete(reader.live.id); this.options.onChange();
  }

  async readPublic(url: string, selector: string | null, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!await resolvesPublic(url)) throw new Error("The watch URL must resolve to a public HTTP or HTTPS address.");
    const source = new URL(url), browser = (await this.context()).browser();
    if (!browser) throw new Error("The Host browser cannot create an anonymous context.");
    const isolated = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false,
      viewport: defaultViewport, proxy: { server: await this.proxy.url(), bypass: "<-loopback>" } });
    this.publicReads.add(isolated);
    const timeout = AbortSignal.timeout(20_000), stop = AbortSignal.any([signal, timeout]);
    let oversized = false, bytes = 0, documents = 0;
    const close = () => { void isolated.close().catch(error => this.options.onWarning(`public-page context close failed: ${String(error)}`)); };
    stop.addEventListener("abort", close, { once: true });
    try {
      stop.throwIfAborted();
      const page = await isolated.newPage(), session = await isolated.newCDPSession(page);
      await session.send("Network.enable");
      session.on("Network.dataReceived", event => { bytes += event.dataLength; if (bytes > 4 * 1024 * 1024) { oversized = true; close(); } });
      await isolated.route("**/*", route => {
        const request = route.request(), target = new URL(request.url());
        if (request.method() !== "GET" || !request.isNavigationRequest() || request.frame() !== page.mainFrame()
          || target.hostname !== source.hostname || source.protocol === "https:" && target.protocol !== "https:" || ++documents > 6) return route.abort("blockedbyclient");
        return this.guard(route);
      });
      await isolated.routeWebSocket(/.*/, socket => socket.close({ code: 1008, reason: "Public-page checks do not open sockets" }));
      const response = await page.goto(source.href, { waitUntil: "domcontentloaded", timeout: 20_000 });
      if (!response || !response.ok()) throw new Error(`The public page returned HTTP ${response?.status() ?? "unavailable"}.`);
      const mime = response.headers()["content-type"]?.split(";")[0]?.trim().toLowerCase();
      if (!["text/html", "text/plain", "application/xhtml+xml"].includes(mime ?? "")) throw new Error("Public-page checks support readable HTML or plain text only.");
      if (await page.locator('input[type="password"], meta[http-equiv="refresh" i]').count()) throw new Error("Sign-in and automatically refreshing pages are not supported by public-page checks.");
      const scope = page.locator(selector ?? "body");
      if (await scope.count() !== 1 || !await scope.isVisible()) throw new Error("The watch scope must match exactly one visible element.");
      const text = (await scope.innerText({ timeout: 2_000 })).replace(/\s+/g, " ").trim();
      if (!text) throw new Error("The selected public page has no readable text without JavaScript.");
      if (text.length > 120_000) throw new Error("The selected page text exceeds the 120,000-character watch limit.");
      return { text, sourceTitle: (await page.title()).slice(0, 240), resolvedUrl: page.url() };
    } catch (error) {
      if (oversized) throw new Error("The public-page response exceeded the 4 MiB limit.");
      if (timeout.aborted) throw new Error("The public-page check did not finish within 20 seconds.");
      throw error;
    } finally {
      stop.removeEventListener("abort", close);
      await isolated.close();
      this.publicReads.delete(isolated);
    }
  }

  private async trim() {
    const limit = this.options.maxPages ?? 12;
    const pages = [...this.pages.values()].sort((a, b) => a.usedAt - b.usedAt);
    while (pages.length >= limit) await pages.shift()!.page.close().catch(() => {});
  }

  byOwner(owner: string) { return [...this.pages.values()].find(live => live.owner === owner && !live.page.isClosed()); }
  find(id: string) { const live = this.pages.get(id); return live && !live.page.isClosed() ? live : undefined; }
  list() { return [...this.pages.values()].filter(live => !live.page.isClosed()); }
  related(id: string) {
    const live = this.find(id);
    if (!live) return [];
    const root = live.owner.split("#")[0]!;
    return this.list().filter(page => page.owner === root || page.owner.startsWith(`${root}#`));
  }

  async state(live: LivePage): Promise<PageState> {
    const viewport = live.page.viewportSize() ?? defaultViewport;
    const reading = live.owner.endsWith("#reading") && live.conversationId !== undefined ? this.readers.get(live.conversationId) : undefined;
    return { id: live.id, owner: live.owner, label: live.label, conversationId: live.conversationId ?? null, url: reading?.url || live.page.url(),
      title: await live.page.title().catch(() => ""), viewport };
  }

  async close(id: string) { await this.find(id)?.page.close().catch(() => {}); }
  /** Close the assistant's own tabs (main, named, extra and reading tabs) that have sat idle, unless their chat is working or someone is watching. The browser and its profile stay. */
  async closeIdle(idleMs: number, busy: (conversationId: number) => boolean) {
    const now = Date.now();
    for (const live of [...this.pages.values()]) {
      const match = /^browser:(\d+)(?::[a-z0-9-]+|(#reading))?$/.exec(live.owner);
      if (!match || live.page.isClosed() || now - live.usedAt < idleMs || (live.view?.listeners.size ?? 0) > 0 || busy(Number(match[1]))) continue;
      if (match[2]) await this.closeReading(Number(match[1]));
      else await live.page.close().catch(() => {});
    }
  }
  async closeOwner(prefix: string) {
    for (const live of this.list().filter(page => page.owner === prefix || page.owner.startsWith(`${prefix}#`) || page.owner.startsWith(`${prefix}:`))) await live.page.close().catch(() => {});
  }

  async resize(live: LivePage, size: { width: number; height: number }) {
    const width = Math.round(Math.min(Math.max(size.width, 320), 1600)), height = Math.round(Math.min(Math.max(size.height, 480), 1600));
    const set = async () => {
      const current = live.page.viewportSize();
      if (current?.width !== width || current?.height !== height) await live.page.setViewportSize({ width, height });
    };
    await this.chain(live, async (view, session) => {
      await set();
      if (view.mobile) await this.apply(live, view, session, view.mobile);
      else await this.visibleSize(live, session);
    });
  }

  private async visibleSize(live: LivePage, session: CDPSession, force = false) {
    const size = live.page.viewportSize() ?? defaultViewport;
    if (force) await session.send("Emulation.setVisibleSize", { width: size.width, height: size.height + 1 });
    await session.send("Emulation.setVisibleSize", size);
  }

  private view(live: LivePage) {
    live.view ??= { session: live.page.context().newCDPSession(live.page), serial: Promise.resolve(), mobile: 0, buttons: 0, touching: false, points: new Map(), clock: 0, last: 0, listeners: new Set() };
    return live.view;
  }

  private chain<T>(live: LivePage, work: (view: PageView, session: CDPSession) => Promise<T>) {
    const view = this.view(live);
    const next = view.serial.then(async () => await work(view, await view.session));
    view.serial = next.catch(() => {});
    return next;
  }

  private async apply(live: LivePage, view: PageView, session: CDPSession, was: number) {
    const size = live.page.viewportSize() ?? defaultViewport;
    if (view.mobile > 0) {
      const metrics = { width: size.width, height: size.height, deviceScaleFactor: 1, mobile: true, screenWidth: size.width, screenHeight: size.height, dontSetVisibleSize: true };
      if (!view.touching) { await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 10 }); view.touching = true; }
      await session.send("Emulation.setDeviceMetricsOverride", { ...metrics, screenWidth: size.width + 1 });
      await session.send("Emulation.setDeviceMetricsOverride", metrics);
      await this.visibleSize(live, session);
      return;
    }
    if (view.touching) {
      if (view.points.size) { await session.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }).catch(() => {}); view.points = new Map(); }
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      view.touching = false;
    }
    if (was > 0) {
      await session.send("Emulation.clearDeviceMetricsOverride");
      await live.page.setViewportSize({ width: size.width, height: size.height + 1 });
      await live.page.setViewportSize(size);
    }
    await this.visibleSize(live, session);
  }

  async snapshot(live: LivePage, options: { quality: number; scale?: "css" | "device"; timeout?: number }) {
    const session = await this.view(live).session;
    await this.chain(live, (_view, session) => this.visibleSize(live, session));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const shot = await Promise.race([session.send("Page.captureScreenshot", { format: "jpeg", quality: options.quality, captureBeyondViewport: false }) as Promise<{ data: string }>,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The page did not draw within 10 seconds")), options.timeout ?? 10_000); })])
      .finally(() => clearTimeout(timer));
    return Buffer.from(shot.data, "base64");
  }

  private async zoom(live: LivePage) {
    if (!live.view) return 1;
    const metrics = await (await live.view.session).send("Page.getLayoutMetrics") as { cssVisualViewport?: { scale?: number } };
    return metrics.cssVisualViewport?.scale || 1;
  }

  private async startCast(live: LivePage, view: PageView) {
    const session = await live.page.context().newCDPSession(live.page);
    const cast: PageCast = { session };
    view.cast = cast;
    session.on("Page.screencastFrame", event => {
      const { data, metadata, sessionId } = event as { data: string; sessionId: number;
        metadata: { deviceWidth: number; deviceHeight: number; scrollOffsetX: number; scrollOffsetY: number; pageScaleFactor: number } };
      void session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (view.cast !== cast) return;
      const size = live.page.viewportSize() ?? defaultViewport;
      let image: { width: number; height: number };
      try { image = jpegSize(data); } catch (error) { this.options.onWarning(error instanceof Error ? error.message : String(error)); return; }
      // Browser UI such as a restore bar can crop the visible page; deliver the visible part and map input to it.
      const cropped = Math.round(metadata.deviceWidth) === size.width && Math.round(metadata.deviceHeight) === size.height && image.width === size.width && image.height > 0 && image.height < size.height;
      if (!cropped && (Math.round(metadata.deviceWidth) !== size.width || Math.round(metadata.deviceHeight) !== size.height || image.width !== size.width || image.height !== size.height)) {
        const rejected = `screencast viewport owner=${live.owner} expected=${size.width}x${size.height} metadata=${metadata.deviceWidth}x${metadata.deviceHeight} image=${image.width}x${image.height} zoom=${metadata.pageScaleFactor}`;
        if (cast.rejected !== rejected) this.options.onWarning(rejected);
        cast.rejected = rejected;
        if ((Math.round(metadata.deviceWidth) !== size.width || Math.round(metadata.deviceHeight) !== size.height)
          && (cast.pendingSize?.width !== size.width || cast.pendingSize?.height !== size.height)) {
          const pending = cast.pendingSize = size;
          void this.chain(live, async (_view, session) => { await this.visibleSize(live, session, true); }).catch(error => {
            if (cast.pendingSize === pending) cast.pendingSize = undefined;
            this.options.onWarning(`capture resize failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        return;
      }
      if (cropped) {
        // A persistent crop (browser UI) repeats; a frame left over from a resize does not.
        const crop = `${size.width}x${size.height}:${image.height}`;
        if (cast.crop !== crop) { cast.crop = crop; cast.cropSeen = 1; return; }
        if ((cast.cropSeen = (cast.cropSeen ?? 0) + 1) === 3) this.options.onWarning(`screencast cropped owner=${live.owner} viewport=${size.width}x${size.height} visible=${image.width}x${image.height}`);
        if (cast.cropSeen < 3) return;
      } else cast.crop = undefined;
      cast.rejected = undefined;
      cast.pendingSize = undefined;
      view.visible = cropped ? { width: image.width, height: image.height } : undefined;
      cast.latest = { data, width: image.width, height: image.height, scrollX: Math.round(metadata.scrollOffsetX),
        scrollY: Math.round(metadata.scrollOffsetY), zoom: metadata.pageScaleFactor };
      for (const listener of view.listeners) listener(cast.latest);
    });
    try {
      await session.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1600, maxHeight: 1600, everyNthFrame: 1 });
    } catch (error) {
      await this.stopCast(view);
      throw error;
    }
  }

  // Chromium can start a cast on a page that has stopped drawing without sending a frame (its surface out of step with the viewport, under load),
  // and then sends none until the page draws again, which leaves the viewer on "Connecting". If no frame comes, make the page draw with the same
  // forced size step that corrects a mis-sized frame, at most three times.
  private awaitFrame(live: LivePage, view: PageView, deliver: (frame: Frame) => void, attempt = 0) {
    const cast = view.cast, seen = cast?.latest;
    if (!cast) return;
    const waiting = () => view.cast === cast && cast.latest === seen && view.listeners.has(deliver) && !live.page.isClosed();
    setTimeout(() => {
      if (!waiting()) return;
      void this.chain(live, async (_view, session) => { if (waiting()) await this.visibleSize(live, session, true); })
        .then(() => { if (attempt < 2 && waiting()) this.awaitFrame(live, view, deliver, attempt + 1); })
        .catch(error => this.options.onWarning(`first frame wait failed: ${error instanceof Error ? error.message : String(error)}`));
    }, 500 * (attempt + 1));
  }

  private async stopCast(view: PageView) {
    const cast = view.cast;
    view.cast = undefined;
    if (!cast) return;
    await cast.session.send("Page.stopScreencast").catch(() => {});
    await cast.session.detach().catch(() => {});
  }

  async stream(live: LivePage, onFrame: (frame: Frame) => void, options: { mobile?: boolean } = {}) {
    const deliver = (frame: Frame) => onFrame(frame);
    await this.chain(live, async (view, session) => {
      const was = view.mobile;
      view.listeners.add(deliver);
      if (options.mobile) view.mobile += 1;
      try {
        if (options.mobile) await this.apply(live, view, session, was);
        else await this.visibleSize(live, session);
        if (!view.cast) await this.startCast(live, view);
        const frame = view.cast?.latest, size = live.page.viewportSize() ?? defaultViewport;
        if (frame?.width === size.width && frame.height === size.height) deliver(frame);
        else this.awaitFrame(live, view, deliver);
      } catch (error) {
        view.listeners.delete(deliver);
        const failed = view.mobile;
        view.mobile = was;
        await this.apply(live, view, session, failed).catch(cleanup => this.options.onWarning(`stream reset failed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`));
        if (!view.listeners.size) await this.stopCast(view);
        throw error;
      }
    });
    return async () => {
      if (live.page.isClosed()) { this.view(live).listeners.delete(deliver); return; }
      await this.chain(live, async (view, session) => {
        if (!view.listeners.delete(deliver)) return;
        const was = view.mobile;
        if (options.mobile) view.mobile -= 1;
        if (options.mobile || (!view.listeners.size && view.touching)) await this.apply(live, view, session, was);
        if (!view.listeners.size) { await this.stopCast(view); await this.releaseMouse(view, session); }
      }).catch(error => this.options.onWarning(`stream close failed: ${error instanceof Error ? error.message : String(error)}`));
    };
  }

  private async releaseMouse(view: PageView, session: CDPSession) {
    if (!view.buttons) return;
    await session.send("Input.cancelDragging");
    await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1, button: "none", buttons: 0 });
    for (const [mask, button] of [[1, "left"], [2, "right"], [4, "middle"]] as const) {
      if (view.buttons & mask) await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: -1, y: -1, button, buttons: 0, clickCount: 0 });
    }
    view.buttons = 0;
  }

  private touch(live: LivePage, events: Gesture[], sentAt: number) {
    const offset = Date.now() - sentAt;
    return this.chain(live, async (view, session) => {
      if (!view.touching) { await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 10 }); view.touching = true; }
      const size = live.page.viewportSize() ?? defaultViewport;
      const dispatch = async (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", points: Contact[], at: number) => {
        const scale = points.length ? await this.zoom(live) : 1;
        const touchPoints = points.map(point => ({ id: point.id, x: Math.min(Math.max(point.x, 0), 1) * size.width / scale, y: Math.min(Math.max(point.y, 0), 1) * size.height / scale }));
        view.last = Math.max(at, view.last + 0.001);
        return await session.send("Input.dispatchTouchEvent", { type, touchPoints, timestamp: view.last });
      };
      for (const event of thin(events)) {
        if (!view.points.size) view.clock = Math.max(offset, view.last * 1000 - event.at + 1);
        const at = (event.at + view.clock) / 1000;
        const next = new Map(event.kind === "cancel" ? [] : event.points.map(point => [point.id, point] as const));
        try {
          if (event.kind === "cancel") { if (view.points.size) await dispatch("touchCancel", [], at); }
          else {
            const lifted = [...view.points.values()].filter(point => !next.has(point.id));
            const moved = [...next.values()].filter(point => view.points.has(point.id));
            const added = [...next.values()].filter(point => !view.points.has(point.id));
            if (lifted.length) await dispatch("touchEnd", lifted, at);
            if (moved.length) await dispatch("touchMove", moved, at);
            if (added.length) await dispatch("touchStart", added, at);
          }
        } catch (error) {
          this.options.onWarning(`touch sequence restarted owner=${live.owner}: ${error instanceof Error ? error.message : String(error)}`);
          await dispatch("touchCancel", [], at).catch(() => {});
          view.points = new Map();
          if (next.size) await dispatch("touchStart", [...next.values()], at);
        }
        view.points = next;
      }
    });
  }

  async signIn(live: LivePage, values: SignIn, shown?: string) {
    live.usedAt = Date.now();
    const page = live.page, filled: string[] = [], expected = shown === undefined ? site(page.url()) : site(`https://${shown}`);
    const moved = () => site(page.url()) !== expected;
    const frames = () => { const home = site(page.url()); return home ? page.frames().filter(frame => site(frame.url()) === home) : []; };
    const find = async (selector: string) => {
      for (const frame of frames()) {
        const handle = await frame.$(selector).catch(() => null);
        if (handle) return handle;
      }
      return undefined;
    };
    const fill = async (field: ElementHandle, name: keyof SignIn) => { await field.fill(values[name]!, { timeout: 5_000 }); filled.push(name); };
    const settle = async () => {
      await page.waitForEvent("framenavigated", { timeout: 2_000 }).catch(() => {});
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(300).catch(() => {});
    };
    const outcome = async (): Promise<SignInStatus> => {
      await settle();
      if (await find(passwordFields)) return "form";
      return await find(codeFields) ? "code" : "submitted";
    };
    const finish = (status: SignInStatus) => ({ status, filled });
    if (moved()) return finish("moved");
    if (values.code) {
      const field = await find(codeFields);
      if (!field) return finish("none");
      await fill(field, "code");
      await field.press("Enter", { timeout: 5_000 });
      return finish(await outcome());
    }
    let password = await find(passwordFields);
    if (!password) {
      const user = await this.loginField(frames());
      if (!user || !values.username) return finish("none");
      await fill(user, "username");
      await user.press("Enter", { timeout: 5_000 });
      for (let waited = 0; !password && waited < 15_000; waited += 250) {
        await page.waitForTimeout(250).catch(() => {});
        password = await find(passwordFields);
      }
      if (!password || !values.password) return finish(await outcome());
      if (moved()) return finish("moved");
    } else if (values.username) {
      const user = (await password.evaluateHandle(field => {
        const input = field as HTMLInputElement, scope = input.form ?? input.ownerDocument;
        const text = [...scope.querySelectorAll("input")].filter(candidate => ["text", "email", "tel"].includes(candidate.type) && candidate.getClientRects().length > 0
          && !candidate.disabled && !candidate.readOnly && candidate.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING);
        return text.at(-1) ?? null;
      })).asElement() as ElementHandle<HTMLInputElement> | null;
      if (user) await fill(user, "username");
    }
    if (!values.password) return finish("form");
    await fill(password, "password");
    await password.press("Enter", { timeout: 5_000 });
    return finish(await outcome());
  }

  private async loginField(frames: PageFrame[]) {
    for (const frame of frames) {
      const handle = await frame.evaluateHandle(() => {
        const label = (control: Element) => ((control as HTMLElement).innerText || (control as HTMLInputElement).value || "").trim();
        const signal = (form: HTMLFormElement | null) => !!form && (!!form.querySelector('input[type="password" i]')
          || [...form.querySelectorAll('button, input[type="submit" i], input[type="button" i]')].some(control => /sign\s*in|log\s*in|login|next|continue|登录|下一步|继续/i.test(label(control))));
        const inputs = [...document.querySelectorAll("input")].filter(input => ["text", "email", "tel"].includes(input.type) && input.getClientRects().length > 0 && !input.disabled && !input.readOnly);
        return inputs.find(input => input.autocomplete.split(/\s+/).includes("username"))
          ?? inputs.find(input => (input.type === "email" || /user|login|email|account|identifier/i.test(`${input.name} ${input.id}`)) && signal(input.form)) ?? null;
      }).catch(() => null);
      const element = handle?.asElement();
      if (element) return element as ElementHandle<HTMLInputElement>;
    }
    return undefined;
  }

  async input(live: LivePage, input: PageInput) {
    live.usedAt = Date.now();
    if (input.type === "touch") { await this.touch(live, input.events, input.sentAt); return; }
    const page = live.page, viewport = page.viewportSize() ?? defaultViewport, scale = ["tap", "scroll", "mouse"].includes(input.type) ? await this.zoom(live) : 1;
    const area = live.view?.visible ?? viewport;
    const point = (x: number, y: number) => ({ x: Math.min(Math.max(x, 0), 1) * area.width / scale, y: Math.min(Math.max(y, 0), 1) * area.height / scale });
    switch (input.type) {
      case "tap": { const { x, y } = point(input.x, input.y); await page.mouse.click(x, y); return; }
      case "mouse":
        await this.chain(live, async (view, session) => {
          if (input.kind === "cancel") { await this.releaseMouse(view, session); return; }
          await session.send("Input.dispatchMouseEvent", { type: ({ move: "mouseMoved", down: "mousePressed", up: "mouseReleased" } as const)[input.kind],
            ...point(input.x, input.y), button: input.button, buttons: input.buttons, clickCount: input.clicks, modifiers: input.modifiers });
          view.buttons = input.buttons;
          if (!view.listeners.size) await this.releaseMouse(view, session);
        });
        return;
      case "scroll": {
        const { x, y } = point(input.x, input.y);
        await page.mouse.move(x, y);
        await page.mouse.wheel(Math.max(Math.min(input.deltaX, 4_000), -4_000), Math.max(Math.min(input.deltaY, 4_000), -4_000));
        return;
      }
      case "text": if (input.text.length > 4_000) throw new Error("Type at most 4,000 characters at a time"); await page.keyboard.insertText(input.text); return;
      case "key": if (!isPageKey(input.key)) throw new Error("Unsupported key"); await page.keyboard.press(input.key); return;
      case "back": await page.goBack({ timeout: 15_000 }).catch(() => null); return;
      case "forward": await page.goForward({ timeout: 15_000 }).catch(() => null); return;
      case "reload": await page.reload({ timeout: 15_000 }).catch(() => null); return;
      case "navigate":
        // The owner typing an address into one of the agent's browsers (Browsers tab); public web addresses only.
        if (!await resolvesPublic(input.url).catch(() => false)) throw new Error("Only public web addresses can be opened");
        await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => null);
        return;
    }
  }
  /** Rich pages, several browsers: open a browser the owner starts for a chat (Browsers tab "+"); its agent can take it over by name. */
  async openForOwner(conversationId: number, url?: string) {
    if (url !== undefined && (!/^https?:/i.test(url) || !await resolvesPublic(url).catch(() => false))) throw new Error("Only public web addresses can be opened");
    const owners = [`browser:${conversationId}`, ...[2, 3, 4].map(n => `browser:${conversationId}:tab${n}`)];
    const owner = owners.find(candidate => !this.byOwner(candidate));
    if (!owner) throw new Error("This chat already has four browsers");
    const live = await this.open(owner, owner.includes(":tab") ? `Browser ${owner.split(":tab")[1]}` : "Browser", conversationId);
    live.person = true;
    if (url) await live.page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => null);
    return live;
  }

  async shutdown() {
    this.closed = true;
    for (const context of this.publicReads) await context.close().catch(error => this.options.onWarning(`public-page shutdown failed: ${String(error)}`));
    this.publicReads.clear();
    const launching = this.launching;
    this.launching = undefined;
    if (launching) await (await launching.catch(() => undefined))?.close().catch(() => {});
    await this.ownership?.close();
    await this.proxy.close();
  }
}

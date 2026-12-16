import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { ROOT } from "../../../../lib.ts";
import { Host } from "../../../../../apps/linux/src/host";
import { framePolicy, unavailablePage } from "../../../../../apps/linux/src/file-page";
import { startServer } from "../../../../../apps/linux/src/server";
import { ScheduleStore } from "../../../../../apps/linux/src/vm/schedules-store";
import type { Recurrence } from "../../../../../apps/linux/src/vm/schedules-recurrence";
import type { Browser, Page, Route } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0056, the Muse app shell (AS-01…): an in-process Host with the owner's gates, the scripted model, a synthetic two-display bridge,
// and seeded chats and Spaces in every placement.
const hostName = "App shell fixture";
const displays = [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true }];
const hello = { type: "hello", version: 1, display: { width: 1280, height: 800 }, displays, screen: true, accessibility: true, locked: false };
const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;
const ownerGates = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_AGENT_PRESENCE", "OPENOX_VOICE_INPUT",
  "OPENOX_COMPUTER_PAGE", "OPENOX_REMOTE_CONTROL", "OPENOX_COMPUTER_USE", "OPENOX_LOCAL_HOST_ENTRY", "OPENOX_NATIVE_APPS", "OPENOX_BROWSER_JOBS", "OPENOX_MULTI_BROWSER",
  "OPENOX_BROWSER_TRUST", "OPENOX_PROACTIVE_AGENT", "OPENOX_FOLDER_ACCESS", "OPENOX_SEARCH_ENGINES", "OPENOX_SHOPPING", "OPENOX_ONE_SIGN_IN"];
const replies: Record<string, string> = {
  "Book a tee time on Thursday for my trip.": "On it. I'll search golf courses near your hotel, find available tee times, and add them to your Trip planner.",
  "Plan a weekend in Big Sur": "Here's a relaxed two-day plan with a coastal drive, a short hike and dinner with a view.",
  "Find a birthday gift for Mia": "I found three ideas under $60. Want me to watch them for a price drop?",
  "Compare running shoes": "The Pegasus is lighter; the Ghost is softer. Both are on sale this week.",
};

type View = { busy: boolean; error?: string | null; messages: { role: string; content: unknown }[] };
type OpenOptions = { language?: "en" | "zh"; dark?: boolean; hash?: string; height?: number; native?: boolean; mac?: boolean; reducedMotion?: boolean; connectors?: boolean; phone?: boolean; touch?: boolean;
  /** Decision 0081: the page's service worker may run (it keeps the offline page). */
  serviceWorkers?: boolean;
  /** Decision 0107 (2b-2b): this browser hasn't answered whether to keep a full copy (other pages have said no, as they have seen the first run). */
  asked?: boolean;
  /** Decision 0105 (1c): the apps' bridge as their saved page has it: `opening` when `localStorage["ox-test.opening"]` is "1" as a document starts; what
   * the page tells the app is kept, across loads, in `localStorage["ox-test.calls"]`. */
  savedPageBridge?: boolean;
  /** The iPhone app's pickers (build 9): `window.__picks` holds what each pick returns; uploads go to the Host from the page, with progress events. */
  nativeFiles?: boolean;
  /** `window.__frames`: how often the shown screen pictures were decoded or drawn elsewhere, and the lock check's copies decoded (at most at once, in all). */
  watchFrames?: boolean;
  /** `window.__hold`: while `on`, decoding a picture that isn't shown waits until `release()`. */
  holdDecodes?: boolean;
  /** Decision 0085 (with `native`): the app's away chat, as a stand-in keeping the app's state (`window.__away`: its state, each call, and `set()` to change it as
   * the app would, which tells the page as the app does). */
  away?: boolean;
  /** Decision 0105 (2b-3b, with `native`): the app's `network()` (iPhone build 23): what it answers, from `window.__network` (changed in place; `asks` counts). */
  network?: { fill: boolean; network?: string };
  /** Decision 0107 (2d-2, with `native` or `mac`): the app's viewer of a kept Space page (iPhone build 24, Mac build 27), as a stand-in keeping what the page
   * hands it (`window.__kept`: the parts, each opening, what the Host's coming and going told it, the closings; `finish(reason)` closes it as Done or Show
   * live would; `refuse` makes the next opening refused). Decision 0107 (2d-3): and each line the page tells it (`lines`). */
  keptViewer?: boolean;
  /** Decision 0107 (2b-2b): what this browser has answered whether to keep a full copy (other pages: no). */
  answer?: "yes" };
type Fixture = { host: Host; origin: string; browser: Browser; mac: string; ids: { main: number; sides: number[]; spaces: Record<string, string> }; modelBase: string;
  api(path: string, method?: string, body?: unknown): Promise<Response>; open(width: number, options?: OpenOptions): Promise<Page>; say(id: number, text: string): Promise<void>;
  /** Decision 0064: what the Host sent the Mac app's bridge, and a message from the bridge to the Host. */
  bridgeMessages: Record<string, unknown>[]; bridgeSend(message: object): void;
  /** Decision 0070: what the synthetic bridge's screen shows: the desktop, a lock screen, or black (a secure screen saver). */
  bridgePicture(kind: "desktop" | "lock" | "black"): void;
  /** Each picture as the page gets it (the Host passes the JPEG on as base64), and one frame of any bytes sent to each screen being captured. */
  pictureData(kind: "desktop" | "lock" | "black"): string; bridgeFrame(jpeg: Uint8Array): void;
  /** Decision 0070: like the Mac app, the bridge sends a screen's picture only when it changes (instead of every 150 ms). */
  bridgeStill(on: boolean): void;
  /** Decision 0064: the Host stops answering (its server closes, as when OpenOx quits or the Mac sleeps), and comes back on the same address. */
  stopHost(): void; startHost(): Promise<void> };

const plain = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("") : JSON.stringify(content ?? "");
const framed = (id: number, jpeg: Uint8Array) => {
  const bytes = new Uint8Array(4 + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, id);
  bytes.set(jpeg, 4);
  return bytes;
};
const spacePage = (title: string, kicker: string, background: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>html,body{margin:0;min-height:100%}body{min-height:100vh;background:${background};color:#fff;font-family:-apple-system,system-ui,sans-serif;padding:150px 22px 140px;box-sizing:border-box}
.kicker{display:inline-block;padding:8px 14px;border-radius:999px;background:rgba(255,255,255,.18);font-size:14px;letter-spacing:.04em}h1{font:700 44px/1.05 Georgia,serif;margin:22px 0 14px}
p{font-size:18px;line-height:1.45;max-width:560px}.chips{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}.chips span{background:#fff;color:#111;border-radius:999px;padding:9px 14px;font-size:15px}</style></head>
<body><span class="kicker">${kicker}</span><h1>${title}</h1><p>Five days, three great links on the east coast, then the empty north and west. The good half, done properly.</p>
<div class="chips"><span>5 days</span><span>3 rounds</span><span>Best: May · June</span></div></body></html>`;

async function fixture(shell: boolean, work: (fixture: Fixture) => Promise<void>) {
  const env: Record<string, string> = { ...Object.fromEntries(ownerGates.map(key => [key, "1"])), OPENOX_MUSE_APP_SHELL: shell ? "1" : "0", OPENOX_PAIR_PAGE: "0",
    OPENOX_EVIDENCE_ONLY: "0", OPENOX_VERTEX_ADC: "0", OPENOX_TAILSCALE_CLI: "", OPENOX_MEDIA_URL: "http://local-media.invalid" };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    throw new Error(`Unplanned test request: ${url.href}`);
  }, { preconnect: native.preconnect });
  const data = await mkdtemp(join(tmpdir(), "ox-app-shell-"));
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[] };
    const last = plain(body.messages.findLast(message => message.role === "user")?.content);
    if (last.includes("Slow task")) await Bun.sleep(Number(/Slow task (\d+(?:\.\d+)?)/.exec(last)?.[1] ?? 2.5) * 1_000);
    const long = /Long reply (\d+)/.exec(last)?.[1], times = Number(/ x(\d+)/.exec(last)?.[1] ?? 4);
    // "Reply with: …": that line, as the reply (a photo in Markdown, CF-30b).
    const said = /Reply with: ([^\n]+)/.exec(last)?.[1];
    const content = said ?? (long ? `Reply ${long}. ${"This answer is long enough to fill a phone screen so the chat has to scroll. ".repeat(times)}${long === "6" ? "NEWEST LINE" : "End."}`
      : Object.entries(replies).find(([prompt]) => last.includes(prompt))?.[1] ?? "Done.");
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    // Decision 0105 (3c): "run:" and a script (base64), or words a test gave a script (`spokenScripts`): the model runs it, so a card it asks waits, then says
    // what it returned ("OUTPUT …"), or what the test gave it to say.
    const spoken = [...spokenScripts].find(([text]) => last.includes(text))?.[1], encoded = /run:([A-Za-z0-9+/=]+)/.exec(last)?.[1];
    const source = spoken?.source ?? (encoded ? Buffer.from(encoded, "base64").toString("utf8") : undefined);
    if (source) {
      const output = body.messages.at(-1)?.role === "tool" ? plain(body.messages.at(-1)!.content) : undefined;
      const events = output !== undefined ? chunk({ role: "assistant", content: spoken?.reply?.(output) ?? `OUTPUT ${output}` }, null) + chunk({}, "stop")
        : chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function",
          function: { name: "execute", arguments: JSON.stringify({ purpose: spoken ? "Ask" : "Card step", source }) } }] }, null) + chunk({}, "tool_calls");
      return new Response(events + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    // Decision 0061: a reply that streams in, a sentence at a time, as a real model's does ("Stream reply slow": a sentence every quarter second; "Stream reply
    // 100ms": 60 sentences, one every 100 ms).
    if (last.includes("Stream reply")) {
      const timed = /Stream reply (\d+)ms/.exec(last), encoder = new TextEncoder();
      const gap = timed ? Number(timed[1]) : last.includes("Stream reply slow") ? 250 : 60, parts = timed ? 60 : 40;
      return new Response(new ReadableStream({ async start(controller) {
        controller.enqueue(encoder.encode(chunk({ role: "assistant", content: "" }, null)));
        for (let part = 1; part <= parts; part++) { await Bun.sleep(gap); controller.enqueue(encoder.encode(chunk({ content: `Streamed sentence ${part} fills the phone screen bit by bit. ` }, null))); }
        controller.enqueue(encoder.encode(chunk({ content: "STREAM END" }, null) + chunk({}, "stop") + "data: [DONE]\n\n"));
        controller.close();
      } }), { headers: { "content-type": "text/event-stream" } });
    }
    return new Response(chunk({ role: "assistant", content }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  // OX_ENGINE=webkit runs the same cases in WebKit, the iPhone's engine (page errors are printed).
  const browser = await (process.env.OX_ENGINE === "webkit" ? engines.webkit : engines.chromium).launch({ headless: true });
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined, socket: WebSocket | undefined, streaming: ReturnType<typeof setInterval> | undefined;
  try {
    const painter = await browser.newPage({ viewport: { width: 640, height: 400 } });
    await painter.setContent(`<body style="margin:0;background:linear-gradient(135deg,#1d4e89,#3f8f6b);color:#fff;font:56px system-ui;display:grid;place-items:center;height:100vh">Desktop</body>`);
    const desktopPicture = await painter.screenshot({ type: "jpeg", quality: 70 });
    // Decision 0070: a lock screen (a dimmed wallpaper, the account's picture and its password field) and a black screen.
    await painter.setContent(`<body style="margin:0;background:linear-gradient(135deg,#283a5e,#4b5d4f);color:#fff;font:15px system-ui;display:grid;place-items:center;height:100vh">
      <div style="display:grid;justify-items:center;gap:10px"><div style="width:72px;height:72px;border-radius:50%;background:#c7c7cc"></div><b>Percy</b>
      <div style="width:180px;height:26px;border-radius:13px;background:rgba(255,255,255,.25);color:rgba(255,255,255,.7);display:grid;place-items:center">Enter Password</div></div></body>`);
    const lockPicture = await painter.screenshot({ type: "jpeg", quality: 70 });
    await painter.setContent(`<body style="margin:0;background:#000;height:100vh"></body>`);
    const blackPicture = await painter.screenshot({ type: "jpeg", quality: 70 });
    await painter.close();
    let picture = desktopPicture, still = false;
    const lastSent = new Map<number, Uint8Array>();

    host = await Host.open({ data, hostID: hostName, version: "fixture", quiet: true });
    await host.updateSettings({ remoteControl: true });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const port = server.port!, origin = `http://127.0.0.1:${port}`;
    host.localWorkspaceOrigin = origin;
    host.localPort = port;
    const { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(method === "POST" && (path === "/api/spaces" || path === "/api/schedules" || path === "/api/goals") ? { "idempotency-key": crypto.randomUUID() } : {}) },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
    const post = (path: string, body: unknown) => native(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const mac = (await post("/api/local-workspace", { grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" })).headers.get("set-cookie")!.split(";")[0]!;
    // A long model name, like the owner's, so the chat's capsule has to share the header with the avatar.
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["gemini-3.8-pro-preview-0925"], images: true });

    let capturing: { on?: boolean; displays?: { id: number }[] } = {};
    const bridgeMessages: Record<string, unknown>[] = [];
    // The Mac app's bridge (synthetic). Like the app's, it connects again whenever the Host starts again (the secret is new each start).
    let bridge!: WebSocket;
    const connectBridge = async () => {
      const { secret } = JSON.parse(await readFile(join(data, "computer-bridge.json"), "utf8")) as { secret: string };
      const next = new WebSocket(`ws://127.0.0.1:${port}/api/computer/bridge`, { headers: { authorization: `Bearer ${secret}` } } as unknown as string[]);
      capturing = {};
      next.addEventListener("message", event => {
        const message = JSON.parse(String(event.data)) as { type: string };
        bridgeMessages.push(message);
        if (message.type === "capture") capturing = message;
      });
      await new Promise<void>((resolve, reject) => { next.addEventListener("open", () => resolve()); next.addEventListener("error", () => reject(new Error("bridge refused"))); });
      next.send(JSON.stringify(hello));
      bridge = socket = next;
    };
    await connectBridge();
    streaming = setInterval(() => {
      if (!capturing.on || bridge.readyState !== WebSocket.OPEN) return;
      for (const { id } of capturing.displays ?? []) {
        if (still && lastSent.get(id) === picture) continue;
        lastSent.set(id, picture);
        bridge.send(framed(id, picture));
      }
    }, 150);

    const say = async (id: number, text: string) => {
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text, requestId: crypto.randomUUID() })).status).toBe(202);
      for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(40)) {
        const view = await (await api(`/api/conversations/${id}`)).json() as View;
        if (!view.busy && view.messages.at(-1)?.role === "assistant") return;
        if (view.error) throw new Error(view.error);
      }
      throw new Error("The chat turn did not finish");
    };
    const main = ((await (await api("/api/conversations/main", "POST", {})).json()) as { id: number }).id;
    await say(main, "Book a tee time on Thursday for my trip.");
    const sides: number[] = [];
    for (const [prompt, title] of [["Find a birthday gift for Mia", "Birthday gift for Mia"], ["Compare running shoes", "Running shoes"], ["Plan a weekend in Big Sur", "Big Sur weekend"]] as const) {
      const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
      await say(id, prompt);
      expect((await api(`/api/conversations/${id}`, "PATCH", { title })).status).toBe(200);
      sides.push(id);
    }
    const spaces: Record<string, string> = {};
    for (const [order, [name, placement, background]] of ([["Trip planner", "main", "linear-gradient(160deg,#27496d 0%,#4f7a5a 55%,#a3b18a 100%)"],
      ["Finance tracker", "sidebar", "linear-gradient(160deg,#141e46 0%,#2747a8 100%)"], ["Running plan", "sidebar", "linear-gradient(160deg,#ff8a3d,#c2410c)"],
      ["Recipe box", "hidden", "linear-gradient(160deg,#7c2d12,#f59e0b)"]] as const).entries()) {
      const file = `artifacts/${name.toLowerCase().replace(/ /g, "-")}.html`;
      expect((await api(`/api/files/content?path=${encodeURIComponent(file)}&overwrite=1`, "PUT", spacePage(name, name.toUpperCase(), background))).status).toBe(201);
      const created = await api("/api/spaces", "POST", { name, entryPath: file, placement, order });
      expect(created.status).toBe(201);
      spaces[name] = ((await created.json()) as { space: { id: string } }).space.id;
    }

    const open = async (width: number, options: OpenOptions = {}) => {
      const context = await browser.newContext({ viewport: { width, height: options.height ?? (width < 600 ? 844 : width < 1100 ? 768 : 860) }, serviceWorkers: options.serviceWorkers ? "allow" : "block",
        locale: options.language === "zh" ? "zh-CN" : "en-US", colorScheme: options.dark ? "dark" : "light", hasTouch: options.touch ?? width < 1100, isMobile: width < 600,
        reducedMotion: options.reducedMotion ? "reduce" : "no-preference" });
      if (process.env.OX_ENGINE) context.on("page", page => { page.on("pageerror", error => console.error("PAGEERROR", error.stack ?? error.message)); page.on("console", message => { if (message.type() === "error") console.error("CONSOLE-ERROR", message.text()); }); });
      // Decision 0107 (2d-2): the apps' viewer of a kept Space page, for the bridge below.
      if (options.keptViewer) await context.addInitScript(() => {
        type Opened = { id: string; page: string; name: string; policy: string; back: boolean; reads: { slot: string; value: unknown }[];
          sources: { arguments: Record<string, unknown>; value: unknown }[]; text: Record<string, string> };
        const kept = { parts: [] as { id: string; index: number; count: number; length: number }[], building: "", opens: [] as Opened[], backs: [] as boolean[], closes: 0,
          lines: [] as string[], refuse: false, pending: null as ((reason: string) => void) | null,
          finish(reason: string) { const pending = kept.pending; kept.pending = null; pending?.(reason); } };
        Object.defineProperty(window, "__kept", { value: kept });
        Object.defineProperty(window, "__keptViewer", { value: Object.freeze({
          part(id: string, index: number, count: number, text: string) {
            kept.parts.push({ id, index, count, length: text.length });
            kept.building = index === 0 ? text : kept.building + text;
            return Promise.resolve(true);
          },
          open(id: string, details: Omit<Opened, "id" | "page">) {
            kept.opens.push({ ...structuredClone(details), id, page: kept.building });
            if (kept.refuse) { kept.refuse = false; return Promise.reject(new Error("refused")); }
            kept.finish("closed");
            return new Promise<string>(resolve => { kept.pending = resolve; });
          },
          back(on: boolean) { kept.backs.push(on); return Promise.resolve(true); },
          close() { kept.closes++; kept.finish("closed"); return Promise.resolve(true); },
          line(id: string, text: string) { if (kept.opens.at(-1)?.id === id) kept.lines.push(text); return Promise.resolve(true); } }) });
      });
      // The iPhone app's bridge (build 7): record what the page asks of it.
      if (options.native) await context.addInitScript(({ files, withAway, network }) => {
        const calls = { haptics: [] as string[], edge: [] as boolean[], picks: [] as string[], uploads: [] as string[], discards: [] as string[] };
        const awayBridge = withAway ? (() => {
          const state = { computer: "Percy's MacBook", on: false, model: true, active: false, waiting: false, offered: false, chat: false };
          // What the app knows besides: the page's last phase, and whether this iPhone is offline with a model that needs the internet.
          // `chatStops`: a message that waited for the chat's last reply doesn't go (Wait was tapped meanwhile); `chatFails`: it didn't go for another reason.
          const flags: Record<string, unknown> = { phase: "connected", offlineModel: false, chatStops: false, chatFails: false };
          const log: unknown[][] = [];
          const now = () => { state.active = state.on && state.model && !state.waiting && flags.phase === "unreachable" && flags.offlineModel !== true; return Promise.resolve({ ...state }); };
          Object.defineProperty(window, "__away", { value: { state, flags, calls: log, set(patch: Record<string, unknown>) {
            for (const [key, value] of Object.entries(patch)) { if (key in flags) flags[key] = value; else (state as Record<string, unknown>)[key] = value; }
            dispatchEvent(new Event("openox-away"));
          } } });
          return { away: Object.freeze({
            report(report: { phase: string; cause: string | null; machine: string; agent: string }) {
              log.push(["report", report.phase, report.cause, report.machine, report.agent]);
              flags.phase = report.phase;
              // Back: Wait lasted until now.
              if (report.phase === "connected" || report.phase === "back") state.waiting = false;
              return now();
            },
            set(on: boolean) { log.push(["set", on]); state.on = on; state.offered = true; return now(); },
            chat(text: string) {
              log.push(["chat", text]);
              if (flags.chatStops === true) { state.waiting = true; return Promise.resolve({ ok: false, stopped: true }); }
              if (flags.chatFails === true) return Promise.resolve({ ok: false });
              state.chat = true;
              return Promise.resolve({ ok: true });
            },
            open() { log.push(["open"]); return now(); },
            wait() { log.push(["wait"]); state.waiting = true; return now(); },
            resume() { log.push(["resume"]); state.waiting = false; return now(); },
            dismissOffer() { log.push(["dismissOffer"]); state.offered = true; return now(); },
            chooseModel() { log.push(["chooseModel"]); return now(); },
            back() { log.push(["back"]); return now(); } }) };
        })() : {};
        Object.defineProperty(window, "__native", { value: calls });
        const queue = (window as unknown as { __picks: ({ id: string; name: string; size: number; type: string; text?: string }[] | null)[] }).__picks = [];
        const known = new Map<string, string>();
        const picker = files ? {
          pick(kind: string) {
            calls.picks.push(kind);
            const next = queue.length ? queue.shift()! : [];
            for (const file of next ?? []) known.set(file.id, file.text ?? "");
            return Promise.resolve(next && next.map(({ text: _, ...file }) => file));
          },
          async upload(id: string, path: string, headers: Record<string, string>) {
            calls.uploads.push(id);
            const send = (sent: number) => dispatchEvent(new CustomEvent("openox-native-upload", { detail: { id, sent, total: 100 } }));
            send(40);
            await new Promise(resolve => setTimeout(resolve, 600));
            const response = await fetch(path, { method: "POST", headers, body: known.get(id) ?? "" });
            send(100);
            return { status: response.status, body: await response.text() };
          },
          discard(id: string) { calls.discards.push(id); return Promise.resolve(true); },
        } : {};
        // Decision 0064 (build 11): the app's own check of why the Host can't be reached; `window.__probe` holds what it finds.
        const probe = () => Promise.resolve((window as unknown as { __probe?: string }).__probe ? { kind: (window as unknown as { __probe: string }).__probe } : null);
        // Decision 0105 (2b-3b, build 23): whether the page fills its copy now.
        const networkNow = network ? { asks: 0, ...network } : null;
        if (networkNow) Object.defineProperty(window, "__network", { value: networkNow });
        const networkBridge = networkNow ? { network() { networkNow.asks++; return Promise.resolve({ fill: networkNow.fill, network: networkNow.network ?? "wifi", expensive: false,
          constrained: false, charging: false, lowPower: false }); } } : {};
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", showHosts() { (calls as { hosts?: number }).hosts = ((calls as { hosts?: number }).hosts ?? 0) + 1; }, fullControl() {},
          haptic(kind: string) { calls.haptics.push(kind); }, edgeToEdge(on: boolean) { calls.edge.push(on); }, probe, ...picker, ...awayBridge, ...networkBridge,
          ...(window as unknown as { __keptViewer?: object }).__keptViewer ? { keptViewer: (window as unknown as { __keptViewer: object }).__keptViewer } : {} }),
          writable: false, configurable: false });
      }, { files: options.nativeFiles === true, withAway: options.away === true, network: options.network ?? null });
      // Decision 0105 (1c): the apps' bridge for their saved page.
      if (options.savedPageBridge) await context.addInitScript(() => {
        Object.defineProperty(window, "__documentId", { value: crypto.randomUUID() });
        const record = (...call: unknown[]) => {
          const calls = JSON.parse(localStorage.getItem("ox-test.calls") ?? "[]") as unknown[];
          calls.push(call);
          localStorage.setItem("ox-test.calls", JSON.stringify(calls));
        };
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", opening: localStorage.getItem("ox-test.opening") === "1",
          showHosts() {}, fullControl() {}, haptic() {}, edgeToEdge() {}, probe: () => Promise.resolve(null), retry() { record("retry"); },
          offlineCopy(exists: boolean) { record("offlineCopy", exists); }, fastOpen(on: boolean, build: string) { record("fastOpen", on); localStorage.setItem("ox-test.build", String(build)); }, openingFailed() { record("openingFailed"); },
          openLive() { record("openLive"); },
          // Decision 0085's away chat (the phases a computer's page reports to the app), with which page reported, so a page that's going (its stream
          // closing as it unloads) can't be mistaken for the next.
          away: Object.freeze((() => {
            const state = () => Promise.resolve({ computer: "Percy's MacBook", on: false, model: true, active: false, waiting: false, offered: true, chat: false });
            const report = (phase: string) => {
              const list = JSON.parse(localStorage.getItem("ox-test.away") ?? "[]") as [string, string][];
              list.push([phase, (window as unknown as { __documentId: string }).__documentId]);
              localStorage.setItem("ox-test.away", JSON.stringify(list));
            };
            return { report(sent: { phase: string }) { report(sent.phase); return state(); }, set: state, chat: () => Promise.resolve({ ok: false }), open: state,
              wait: state, resume: state, dismissOffer: state, chooseModel: state, back: state };
          })()) }), writable: false, configurable: false });
      });
      // Decision 0063: the Mac app's bridge, which also takes the app shell's request not to zoom the app.
      if (options.mac) await context.addInitScript(() => {
        const calls = { haptics: [] as string[], edge: [] as boolean[], zoom: [] as boolean[], themes: [] as string[], rails: [] as boolean[], hosts: 0 };
        Object.defineProperty(window, "__native", { value: calls });
        Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "macos", version: "0.1.0", showHosts() { calls.hosts++; }, fullControl() {},
          haptic(kind: string) { calls.haptics.push(kind); }, edgeToEdge(on: boolean) { calls.edge.push(on); }, appZoom(on: boolean) { calls.zoom.push(on); },
          workspaceTheme(theme: string) { calls.themes.push(theme); },
          desktopLayout(on: boolean) { calls.rails.push(on); },
          ...(window as unknown as { __keptViewer?: object }).__keptViewer ? { keptViewer: (window as unknown as { __keptViewer: object }).__keptViewer } : {} }),
          writable: false, configurable: false });
      });
      if (options.holdDecodes) await context.addInitScript(() => {
        const hold = { on: false, queued: [] as (() => void)[], release() { for (const run of hold.queued.splice(0)) run(); } };
        Object.defineProperty(window, "__hold", { value: hold });
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function (this: HTMLImageElement) {
          if (!hold.on || this.isConnected) return decode.call(this);
          return new Promise<void>((resolve, reject) => { hold.queued.push(() => { decode.call(this).then(resolve, reject); }); });
        };
      });
      if (options.watchFrames) await context.addInitScript(() => {
        const frames = { shownTouched: 0, copies: 0, active: 0, most: 0, holding: false, held: [] as (() => void)[], release() { frames.holding = false; for (const run of frames.held.splice(0)) run(); } };
        Object.defineProperty(window, "__frames", { value: frames });
        const shown = (image: unknown) => image instanceof HTMLImageElement && image.isConnected && image.classList.contains("desktop-frame");
        const decode = HTMLImageElement.prototype.decode;
        HTMLImageElement.prototype.decode = function (this: HTMLImageElement) {
          if (shown(this)) { frames.shownTouched++; return decode.call(this); }
          // The screen's own next picture (decoded before it's shown) isn't the check's copy.
          if (this.classList.contains("desktop-frame")) return decode.call(this);
          frames.copies++; frames.active++; frames.most = Math.max(frames.most, frames.active);
          const run = () => decode.call(this).finally(() => { frames.active--; });
          return frames.holding ? new Promise<void>((resolve, reject) => { frames.held.push(() => { run().then(resolve, reject); }); }) : run();
        };
        const draw = CanvasRenderingContext2D.prototype.drawImage as (...args: unknown[]) => void;
        CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
          if (shown(args[0])) frames.shownTouched++;
          return draw.apply(this, args);
        } as typeof CanvasRenderingContext2D.prototype.drawImage;
      });
      // A paired phone sees the Mac's screen on the Computer page; the Mac's own browser sees its local preview.
      const cookie = options.phone ? await (async () => {
        const { code } = await (await api("/api/devices/pairing", "POST")).json() as { code: string };
        return (await post("/api/pair", { code, name: "QA phone" })).headers.get("set-cookie")!.split(";")[0]!;
      })() : mac;
      const [name, ...value] = cookie.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy). Unless `asked`, or `answer`.
      await context.addInitScript(({ release, asked, answer, origin }) => {
        if (window !== window.top || location.origin !== origin) return;
        localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release);
        if (!asked && localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", answer ?? "no");
      }, { release: latestRelease, asked: options.asked === true, answer: options.answer ?? null, origin });
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      // Two connectors, Gmail connected, in the directory's own shape.
      const stubbed = (domain: string, name: string, connected: boolean) => ({ id: `stub-${domain}`, domain, kind: "builtin", repository: "bundled", provenance: "bundled", revision: 1,
        name, description: `${name} for this check`, available: true, reason: null, category: "productivity", featured: false, faviconUrl: null, saved: false, attached: 0,
        status: { state: connected ? "authorized" : "disconnected", connected, verifiedAt: null } });
      if (options.connectors) await page.route(`${origin}/api/connectors`, route => route.fulfill({ json: { available: true, coverage: "complete", total: 2,
        categories: [{ id: "productivity", count: 2 }], connectors: [stubbed("gmail.com", "Gmail", true), stubbed("calendar.google.com", "Google Calendar", false)] } }));
      await page.goto(`${origin}/${options.hash ?? "#/main"}`);
      return page;
    };
    const running = host;
    await work({ host, origin, browser, mac, ids: { main, sides, spaces }, modelBase: `http://127.0.0.1:${model.port}/v1`, api, open, say,
      bridgeMessages, bridgeSend: message => bridge.send(JSON.stringify(message)),
      bridgePicture: kind => { picture = kind === "lock" ? lockPicture : kind === "black" ? blackPicture : desktopPicture; },
      pictureData: kind => Buffer.from(kind === "lock" ? lockPicture : kind === "black" ? blackPicture : desktopPicture).toString("base64"),
      bridgeFrame: jpeg => { for (const { id } of capturing.displays ?? []) bridge.send(framed(id, jpeg)); },
      bridgeStill: on => { still = on; lastSent.clear(); },
      stopHost: () => { server?.stop(true); server = undefined; },
      startHost: async () => { server = await startServer(running, { hostname: "127.0.0.1", port }); await connectBridge(); } });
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

const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
};

// Not a check: OPENOX_APP_SHELL_CAPTURE=video records a phone walk through the tabs, the sidebar and a Space (motion review).
test.skipIf(process.env.OPENOX_APP_SHELL_CAPTURE !== "video" || !shots)("App shell capture: a phone walk-through recording", async () => {
  await fixture(true, async ({ browser, ids, mac, origin }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
      recordVideo: { dir: join(shots!, "video"), size: { width: 390, height: 844 } } });
    const [name, ...value] = mac.split("=");
    await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
    // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
    await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
    const page = await context.newPage();
    await page.goto(`${origin}/#/main`);
    await page.getByTestId("app-tabbar").waitFor();
    await page.waitForTimeout(1_200);
    for (const tab of ["feed", "ideas", "goals", "computer", "chat"]) { await page.getByTestId(`app-tab-${tab}`).tap(); await page.waitForTimeout(1_100); }
    await page.getByTestId("app-menu-button").tap(); await page.waitForTimeout(1_400);
    await page.getByTestId(`app-row-space-${ids.spaces["Finance tracker"]}`).tap(); await page.waitForTimeout(1_600);
    await page.getByTestId("app-menu-button").tap(); await page.waitForTimeout(1_200);
    await page.mouse.click(372, 420); await page.waitForTimeout(1_000);
    await page.getByTestId("app-tab-goals").tap(); await page.waitForTimeout(1_400);
    await page.getByTestId("app-tab-chat").tap(); await page.waitForTimeout(1_200);
    await context.close();
  });
}, 120_000);

// Not a check: OPENOX_APP_SHELL_CAPTURE=before|after saves the main pages at phone, iPad and desktop widths for design review.
test.skipIf(!["before", "after"].includes(process.env.OPENOX_APP_SHELL_CAPTURE ?? ""))("App shell capture: every page at 390, 1024 and 1280", async () => {
  const after = process.env.OPENOX_APP_SHELL_CAPTURE === "after";
  await fixture(after, async ({ ids, open }) => {
    const label = after ? "after" : "before";
    for (const [width, size] of [[390, "phone"], [1024, "ipad"], [1280, "desktop"]] as const) {
      for (const dark of [false, true]) {
        const page = await open(width, { dark });
        await page.getByText("On it. I'll search golf courses").first().waitFor();
        const theme = dark ? "dark" : "light";
        await shot(page, `${label}-${size}-${theme}-main`);
        if (dark) { await page.context().close(); continue; }
        for (const [hash, name] of [["#/feed", "feed"], ["#/ideas", "ideas"], ["#/goals", "goals"], ["#/computer", "computer"], ["#/library/spaces", "library"],
          [`#/spaces/${ids.spaces["Trip planner"]}`, "space"], [`#/c/${ids.sides[0]}`, "side"], ["#/todos", "todos"], ["#/activity", "activity"], ["#/memory", "memory"], ["#/files", "files"]] as const) {
          await page.evaluate(next => { location.hash = next; }, hash);
          await page.waitForTimeout(900);
          await shot(page, `${label}-${size}-${theme}-${name}`);
        }
        await page.evaluate(() => { location.hash = "#/main"; });
        await page.waitForTimeout(600);
        const opener = page.locator('[data-testid="app-menu-button"], [data-testid="tab-menu"], [data-testid="muse-chat-menu"]').first();
        if (width < 600 && await opener.count()) { await opener.click(); await shot(page, `${label}-${size}-${theme}-menu`); await page.keyboard.press("Escape"); }
        if (after) {
          await page.waitForTimeout(500);
          await page.getByTestId("agent-presence-avatar").click();
          await page.getByTestId("muse-agent").waitFor();
          await shot(page, `${label}-${size}-${theme}-agent`);
          await page.keyboard.press("Escape");
          await page.evaluate(() => { location.hash = "#/main"; });
          await page.waitForTimeout(500);
          if (width >= 900) { await page.getByTestId("app-menu-button").click(); await shot(page, `${label}-${size}-${theme}-collapsed`); await page.getByTestId("app-menu-button").click(); }
          else { await page.getByTestId("app-menu-button").click(); await page.waitForTimeout(500); await page.getByTestId("app-search").click(); await shot(page, `${label}-${size}-${theme}-search`); await page.keyboard.press("Escape"); }
          await page.evaluate(() => { location.hash = "#/library/spaces"; });
          await page.waitForTimeout(800);
          if (width < 600) { await page.getByTestId("app-menu-button").click(); await page.waitForTimeout(500); }
          await page.getByTestId("app-create-space").click();
          await page.waitForTimeout(900);
          await shot(page, `${label}-${size}-${theme}-create`);
          await page.evaluate(() => { location.hash = "#/settings/general"; });
          await page.waitForTimeout(800);
          await shot(page, `${label}-${size}-${theme}-settings`);
        }
        await page.context().close();
      }
    }
  });
}, 300_000);

type Native = { haptics: string[]; edge: boolean[] };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __native: Native & { picks: string[]; uploads: string[]; discards: string[] } }).__native);
const texts = (page: Page, selector: string) => page.locator(selector).evaluateAll(list => list.map(element => element.textContent?.trim() ?? ""));
const drawer = (page: Page) => page.evaluate(() => document.querySelector(".shell")?.getAttribute("data-drawer"));
const settle = (page: Page) => page.waitForTimeout(550);
/** After a send, the chat pins the new message near the top; it must settle below the glass header's avatar and name pill. */
const clearOfHeader = (page: Page) => page.evaluate(() => {
  const bubble = [...document.querySelectorAll<HTMLElement>(".turn.user .bubble")].at(-1)!.getBoundingClientRect();
  const presence = document.querySelector<HTMLElement>(".app-presence")!.getBoundingClientRect();
  return { bubble: Math.round(bubble.top), header: Math.round(presence.bottom), clear: bubble.top >= presence.bottom };
});
async function until(check: () => Promise<boolean>, what: string, ms = 10_000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(50)) if (await check()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

test("App shell AS-01 with the gate off, the rail, the phone tab bar with ≡ and the side-chats column are unchanged, and the Host doesn't offer appShell", async () => {
  await fixture(false, async ({ api, open }) => {
    const settings = await (await api("/api/settings")).json() as { features?: Record<string, unknown> };
    expect(settings.features?.museParity).toBe(true);
    expect(settings.features?.appShell).toBeUndefined();
    const phone = await open(390);
    await phone.getByTestId("muse-tabbar").waitFor();
    expect(await phone.getByTestId("tab-menu").isVisible()).toBe(true);
    expect(await phone.locator("html").getAttribute("data-app-shell")).toBeNull();
    expect(await phone.locator('[data-testid="app-tabbar"], [data-testid="app-header"]').count()).toBe(0);
    await phone.context().close();
    const desktop = await open(1280);
    await desktop.getByTestId("muse-rail").waitFor();
    expect(await desktop.getByTestId("muse-search-open").isVisible()).toBe(true);
    expect(await desktop.getByTestId("muse-main-chat").isVisible()).toBe(true);
    expect(await desktop.locator('[data-testid="app-tabbar"], [data-testid="app-header"]').count()).toBe(0);
    if (shots) {
      await desktop.getByTestId("composer-input").fill("Draft only");
      for (const width of [1280, 1024, 768]) {
        await desktop.setViewportSize({ width, height: 820 });
        await shot(desktop, `mw01-legacy-${width}`);
        expect(await desktop.getByTestId("composer-input").inputValue()).toBe("Draft only");
      }
    }
    await desktop.context().close();
  });
}, 120_000);

test("App shell AS-02/03/04/09/10 on a phone: the tab bar holds Main chat, Feed, Ideas, Goals and Computer; ≡ opens the sidebar's sections; rows and the bottom bar go where they say and close it; the name pill shows the step; the iPhone app gets haptics and edge to edge", async () => {
  await fixture(true, async ({ api, ids, open }) => {
    expect(((await (await api("/api/settings")).json()) as { features?: Record<string, unknown> }).features?.appShell).toBe(true);
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.locator("html").getAttribute("data-app-shell")).toBe("");
    expect((await calls(page)).edge).toEqual([true]);
    expect(await page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(list => list.map(tab => tab.getAttribute("aria-label"))))
      .toEqual(["Main chat", "Feed", "Ideas", "Goals", "Computer"]);
    expect(await page.getByTestId("app-tab-chat").getAttribute("aria-current")).toBe("page");
    expect(await page.locator('[data-testid="muse-search-open"], [data-testid="tab-menu"], [data-testid="muse-rail"], [data-testid="muse-main-space-tabs"]').count()).toBe(0);

    await page.getByTestId("app-tab-feed").click();
    await page.waitForFunction(() => location.hash === "#/feed");
    await settle(page);
    expect(await page.getByTestId("app-tab-feed").getAttribute("aria-current")).toBe("page");
    expect(await page.getByTestId("app-tab-chat").getAttribute("aria-current")).toBeNull();
    const [capsule, feed] = await Promise.all([page.locator(".app-tab-indicator").boundingBox(), page.getByTestId("app-tab-feed").boundingBox()]);
    expect(Math.abs(capsule!.x - feed!.x)).toBeLessThan(2);
    expect(Math.abs(capsule!.width - feed!.width)).toBeLessThan(2);
    expect((await calls(page)).haptics).toEqual(["selection"]);

    await page.getByTestId("app-menu-button").click();
    await until(async () => await drawer(page) === "open", "the sidebar");
    expect((await calls(page)).haptics.at(-1)).toBe("light");
    expect(await page.getByTestId("app-sidebar-title").textContent()).toBe("OpenOx");
    expect(await texts(page, '[data-testid="app-section-tabs"] .app-row-label')).toEqual(["Main chat", "Feed", "Ideas", "Goals", "Computer"]);
    // Decision 0062: Tabs hold five; Trip planner, placed in Tabs, waits at the top of the rest.
    // Decision 0063: Connectors is a page above Library, and there's no Connectors section.
    expect(await texts(page, '[data-testid="app-section-spaces"] .app-row-label')).toEqual(["Trip planner", "Connectors", "Library", "Finance tracker", "Running plan", "Create a space"]);
    expect(await texts(page, '[data-testid="app-section-side"] .row-title')).toEqual(["Big Sur weekend", "Running shoes", "Birthday gift for Mia"]);
    expect(await texts(page, ".app-section-label")).toEqual(["Tabs", "Side chats"]);
    expect(await page.getByTestId("app-row-feed").getAttribute("aria-current")).toBe("page");
    expect(await page.locator(".shell > main.main").getAttribute("inert")).toBe("");
    expect(await page.getByTestId("app-sidebar-bar").locator("button").evaluateAll(list => list.map(button => button.getAttribute("aria-label")))).toEqual(["Settings", "Search", "New chat"]);
    await settle(page);
    const card = await page.locator(".shell > main.main").boundingBox();
    expect(card!.x).toBeGreaterThan(300);

    await page.getByTestId(`conversation-${ids.sides[0]}`).click();
    await page.waitForFunction(id => location.hash === `#/c/${id}`, ids.sides[0]);
    expect(await drawer(page)).toBe("closed");
    expect(await page.locator(".shell > main.main").getAttribute("inert")).toBeNull();

    await page.getByTestId("app-menu-button").click();
    await settle(page);
    await page.mouse.click(372, 420);
    await until(async () => await drawer(page) === "closed", "the card to close the sidebar");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid)).toBe("app-menu-button");
    await page.getByTestId("app-menu-button").click();
    await page.keyboard.press("Escape");
    await until(async () => await drawer(page) === "closed", "Esc to close the sidebar");

    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("nav-settings").click();
    await page.getByTestId("settings").waitFor();
    expect(await page.evaluate(() => location.hash.startsWith("#/settings"))).toBe(true);
    await page.evaluate(() => { location.hash = "#/main"; });
    await until(async () => !(await page.getByTestId("settings").isVisible()), "Settings to close");
    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("app-search").click();
    await page.getByTestId("muse-search").waitFor();
    expect(await drawer(page)).toBe("closed");
    await page.keyboard.press("Escape");
    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("app-new-chat").click();
    await page.waitForFunction(() => location.hash === "#/side");

    await page.evaluate(() => { location.hash = "#/main"; });
    await page.getByTestId("composer-input").fill("Slow task: check the tee times");
    await page.getByTestId("send").click();
    await page.waitForTimeout(700);
    expect((await clearOfHeader(page)).clear).toBe(true);
    const status = page.getByTestId("agent-presence-status");
    await status.waitFor();
    expect(await status.textContent()).toBe("Thinking");
    expect((await calls(page)).haptics.at(-1)).toBe("light");
    await status.waitFor({ state: "hidden", timeout: 20_000 });
    expect(await page.getByTestId("agent-presence-name").textContent()).toBe("OpenOx");
    const composer = await page.getByTestId("composer").boundingBox(), bar = await page.getByTestId("app-tabbar").boundingBox();
    expect(composer!.y + composer!.height).toBeLessThanOrEqual(bar!.y);
    await page.evaluate(() => document.documentElement.setAttribute("data-keyboard", ""));
    await until(async () => await page.getByTestId("app-tabbar").evaluate(element => getComputedStyle(element).opacity === "0"), "the tab bar to step aside for the keyboard");
    await page.evaluate(() => document.documentElement.removeAttribute("data-keyboard"));
    await page.context().close();

    const browser = await open(390);
    await browser.getByTestId("app-tabbar").waitFor();
    await browser.getByTestId("app-tab-goals").click();
    await browser.getByTestId("app-menu-button").click();
    await until(async () => await drawer(browser) === "open", "the sidebar without the app's bridge");
    await browser.context().close();
  });
}, 180_000);

test("App shell AS-05/64 with a mouse or keyboard, a row's menu moves it: Move to Tabs (into full Tabs, the last tab moves out), Remove from Tabs, up and down, and Hide; the arrangement and the Spaces' placement are kept on the Host", async () => {
  await fixture(true, async ({ api, ids, open }) => {
    const placement = async (name: string) => {
      const nav = await (await api("/api/spaces/navigation")).json() as { sidebar: { name: string }[]; main: { name: string }[] };
      return nav.main.some(space => space.name === name) ? "main" : nav.sidebar.some(space => space.name === name) ? "sidebar" : "hidden";
    };
    const page = await open(1280);
    await page.getByTestId("app-section-spaces").waitFor();
    const options = async (id: string) => {
      await page.getByTestId(`app-row-${id}`).hover();
      await page.getByTestId(`app-row-more-${id}`).click();
      await page.getByTestId("menu").waitFor();
    };
    const tabs = () => texts(page, '[data-testid="app-section-tabs"] .app-row-label'), more = () => texts(page, '[data-testid="app-section-spaces"] .app-row-label');
    const space = (name: string) => `space:${ids.spaces[name]}`, finance = `space-${ids.spaces["Finance tracker"]}`, running = `space-${ids.spaces["Running plan"]}`;
    expect(await tabs()).toEqual(["Main chat", "Feed", "Ideas", "Goals", "Computer"]);
    expect(await more()).toEqual(["Trip planner", "Connectors", "Library", "Finance tracker", "Running plan", "Create a space"]);
    // A mouse press let go just off its row (moved less than a drag) ends there; the sidebar keeps redrawing.
    const last = (await page.getByTestId(`app-row-${running}`).boundingBox())!;
    await page.mouse.move(last.x + 40, last.y + last.height - 1);
    await page.mouse.down();
    await page.mouse.move(last.x + 40, last.y + last.height + 2);
    await page.mouse.up();
    expect(await page.getByTestId("muse-sidebar").getAttribute("data-pressing")).toBeNull();
    // N7: with a mouse a row drags after a small move, no hold: Library to Ideas' place; Computer moves out; a click after it doesn't open Library.
    const library = (await page.getByTestId("app-row-library").boundingBox())!, ideasRow = (await page.getByTestId("app-row-ideas").boundingBox())!;
    await page.mouse.move(library.x + 60, library.y + library.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) await page.mouse.move(library.x + 60, library.y + library.height / 2 + (ideasRow.y - library.y) * step / 10);
    await page.waitForTimeout(250);
    await page.mouse.up();
    await until(async () => (await tabs()).join() === "Main chat,Feed,Library,Ideas,Goals", "Library dragged into Tabs with the mouse");
    expect(await more()).toEqual(["Computer", "Trip planner", "Connectors", "Finance tracker", "Running plan", "Create a space"]);
    expect(await page.evaluate(() => location.hash)).not.toContain("library");
    // Back as it was for the menu's cases.
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["feed", "ideas", "goals", "computer"],
      others: [space("Trip planner"), "connectors", "library", space("Finance tracker"), space("Running plan")] })).status).toBe(200);
    await until(async () => (await tabs()).join() === "Main chat,Feed,Ideas,Goals,Computer", "the arrangement back");

    // N8, N3: into full Tabs at the end; the last tab moves to the top of the rest, and the Host keeps it all.
    await options(finance);
    expect(await texts(page, '[data-testid="menu"] .menu-item')).toEqual(["Move to Tabs", "Move up", "Move down", "Hide"]);
    await page.getByTestId("app-move-tabs").click();
    await until(async () => (await tabs()).join() === "Main chat,Feed,Ideas,Goals,Finance tracker", "Finance tracker in Tabs");
    expect(await more()).toEqual(["Computer", "Trip planner", "Connectors", "Library", "Running plan", "Create a space"]);
    await until(async () => await placement("Finance tracker") === "main" && await placement("Trip planner") === "sidebar", "the Spaces' own placement");
    expect(((await (await api("/api/settings")).json()) as { appNavigation: unknown }).appNavigation)
      .toEqual({ tabs: ["feed", "ideas", "goals", space("Finance tracker")], others: ["computer", space("Trip planner"), "connectors", "library", space("Running plan")] });
    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(list => list.map(tab => tab.getAttribute("aria-label"))))
      .toEqual(["Main chat", "Feed", "Ideas", "Goals", "Finance tracker"]);
    await page.getByTestId("app-menu-button").click();

    await options("feed");
    expect(await texts(page, '[data-testid="menu"] .menu-item')).toEqual(["Remove from Tabs", "Move down"]);
    await page.getByTestId("app-move-spaces").click();
    await until(async () => (await tabs()).join() === "Main chat,Ideas,Goals,Finance tracker", "Feed to leave Tabs");
    expect(await more()).toEqual(["Feed", "Computer", "Trip planner", "Connectors", "Library", "Running plan", "Create a space"]);

    await options(running);
    expect(await texts(page, '[data-testid="menu"] .menu-item')).toEqual(["Move to Tabs", "Move up", "Hide"]);
    await page.getByTestId("app-move-up").click();
    await until(async () => (await more()).join() === "Feed,Computer,Trip planner,Connectors,Running plan,Library,Create a space", "Running plan to move up");
    // N8 by keyboard: Tab reaches the row's ⋯; Enter opens the same menu.
    await page.getByTestId(`app-row-${running}`).focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe(`app-row-more-${running}`);
    await page.keyboard.press("Enter");
    await page.getByTestId("menu").waitFor();
    await page.getByTestId("app-hide").click();
    await page.getByText("Hidden. You can still open it from Library.").waitFor();
    await until(async () => await placement("Running plan") === "hidden", "Running plan hidden");
    await until(async () => !(await more()).includes("Running plan"), "Running plan to leave the sidebar");

    await page.reload();
    await page.getByTestId("app-section-spaces").waitFor();
    await until(async () => (await more()).join() === "Feed,Computer,Trip planner,Connectors,Library,Create a space", "the arrangement after a reload");
    expect(await tabs()).toEqual(["Main chat", "Ideas", "Goals", "Finance tracker"]);
    await page.context().close();
  });
}, 180_000);

test("App shell AS-06 a Space opens full-bleed under the glass header and tab bar, as the selected tab when it's placed there, with Edit in chat and the moves in its ⋯", async () => {
  await fixture(true, async ({ ids, open, api }) => {
    const id = ids.spaces["Trip planner"]!;
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: [`space:${id}`, "feed", "ideas", "goals"],
      others: ["computer", "library", `space:${ids.spaces["Finance tracker"]}`, `space:${ids.spaces["Running plan"]}`] })).status).toBe(200);
    const page = await open(390, { hash: `#/spaces/${id}` });
    const tab = page.getByTestId(`app-tab-space-${id}`);
    await tab.waitFor();
    await page.getByTestId("space-canvas").locator("iframe").waitFor();
    expect(await tab.getAttribute("aria-current")).toBe("page");
    expect(await page.getByTestId("space-canvas").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    expect(await page.locator(".app-name-pill").isVisible()).toBe(false);
    expect((await page.getByTestId("app-menu-button").boundingBox())!.y).toBeLessThan(40);
    await page.getByTestId("space-menu").click();
    const items = await texts(page, '[data-testid="menu"] .menu-item');
    expect(items.slice(0, 3)).toEqual(["Edit in chat", "Remove from Tabs", "Move down"]);
    expect(items).toContain("Hide");
    expect(items).toContain("Manage space");
    await page.getByTestId("space-edit-chat").click();
    await page.getByTestId("space-context-chat").waitFor();
    await page.context().close();
  });
}, 120_000);

test("App shell AS-07 on wide screens the sidebar is a column with no rail; ≡ hides it, the tab bar appears, and the choice survives a reload; the agent's own name and a sent message clear the header", async () => {
  await fixture(true, async ({ api, open }) => {
    const identity = await (await api("/api/identity")).json() as { agent: { revision: number } };
    expect((await api("/api/identity", "PATCH", { expectedRevision: identity.agent.revision, name: "Juniper" })).status).toBe(200);
    for (const width of [1280, 1024]) {
      const page = await open(width);
      const sidebar = page.getByTestId("muse-sidebar");
      await sidebar.getByTestId("app-section-tabs").waitFor();
      await until(async () => await page.getByTestId("app-sidebar-title").textContent() === "Juniper" && await page.getByTestId("agent-presence-name").textContent() === "Juniper",
        "the agent's name in the sidebar and header");
      await page.getByTestId("composer-input").fill("Plan a weekend in Big Sur");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(700);
      expect({ width, ...(await clearOfHeader(page)) }).toMatchObject({ width, clear: true });
      expect(await sidebar.boundingBox()).toMatchObject({ x: 0, y: 0, width: 288 });
      expect(await page.getByTestId("muse-rail").count()).toBe(0);
      expect(await page.getByTestId("app-tabbar").isVisible()).toBe(false);
      expect(await page.getByTestId("app-menu-button").getAttribute("aria-label")).toBe("Hide sidebar");
      await page.getByTestId("app-menu-button").click();
      await page.getByTestId("app-tabbar").waitFor();
      await until(async () => !(await sidebar.isVisible()), "the sidebar to hide");
      expect(await page.getByTestId("app-menu-button").getAttribute("aria-label")).toBe("Show sidebar");
      await page.reload();
      await page.getByTestId("app-tabbar").waitFor();
      expect(await page.getByTestId("muse-sidebar").isVisible()).toBe(false);
      await page.getByTestId("app-menu-button").click();
      await until(async () => await page.getByTestId("muse-sidebar").isVisible(), "the sidebar to show");
      expect(await page.getByTestId("app-tabbar").isVisible()).toBe(false);
      await page.getByTestId("agent-presence-avatar").click();
      await page.getByTestId("muse-agent").waitFor();
      await page.context().close();
    }
  });
}, 120_000);

test("App shell AS-08 every page keeps the header and its own content, with titles below it and no sideways scrolling at 320, 390, 1024 and 1280", async () => {
  await fixture(true, async ({ ids, open }) => {
    for (const width of [320, 390, 1024, 1280]) {
      const page = await open(width);
      await page.getByTestId("app-header").waitFor();
      for (const hash of ["#/main", "#/feed", "#/ideas", "#/goals", "#/computer", "#/library/spaces", `#/c/${ids.sides[0]}`, `#/spaces/${ids.spaces["Running plan"]}`,
        "#/todos", "#/activity", "#/memory", "#/files"]) {
        await page.evaluate(next => { location.hash = next; }, hash);
        await settle(page);
        const layout = await page.evaluate(() => {
          const header = document.querySelector(".app-avatar")!.getBoundingClientRect();
          const pill = document.querySelector<HTMLElement>(".app-name-pill")!;
          const bottom = pill.offsetParent ? pill.getBoundingClientRect().bottom : header.bottom;
          const title = [...document.querySelectorAll<HTMLElement>(".shell > .main h1, .shell > .main .library-phone-title")]
            .find(element => element.getBoundingClientRect().width > 10 && getComputedStyle(element).display !== "none");
          const actions = document.querySelector<HTMLElement>(".muse-chat-header > .topbar-actions, .space-bar > [data-testid='space-menu']")?.getBoundingClientRect();
          const avatar = document.querySelector<HTMLElement>(".app-avatar")!.getBoundingClientRect();
          return { overflow: document.documentElement.scrollWidth - innerWidth, avatar: header.width, menu: document.querySelector(".app-menu-button")!.getBoundingClientRect().width,
            gap: title ? title.getBoundingClientRect().top - bottom : null, clash: !!actions && actions.width > 0 && actions.left < avatar.right + 4 && actions.right > avatar.left };
        });
        expect({ hash, width, overflow: layout.overflow, clash: layout.clash }).toEqual({ hash, width, overflow: 0, clash: false });
        expect(layout.avatar).toBe(52);
        expect(layout.menu).toBe(44);
        if (layout.gap !== null) expect({ hash, width, gap: layout.gap >= 0 }).toEqual({ hash, width, gap: true });
      }
      await page.context().close();
    }
  });
}, 180_000);

test("App shell AS-05b on a touch screen a swipe from the left edge opens the sidebar and a swipe on the page card closes it; in a Space's side chat it does nothing", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: "#/feed" });
    await page.getByTestId("app-tabbar").waitFor();
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (from: number, to: number, y = 420) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
      for (let step = 1; step <= 8; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from + (to - from) * step / 8, y }] }); await page.waitForTimeout(16); }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settle(page);
    };
    await swipe(6, 226);
    expect(await drawer(page)).toBe("open");
    await swipe(250, 40);
    expect(await drawer(page)).toBe("closed");
    await swipe(360, 140, 300);
    expect(await drawer(page)).toBe("closed");
    await page.getByTestId("app-menu-button").click();
    await settle(page);
    await swipe(370, 120);
    expect(await drawer(page)).toBe("closed");

    await page.evaluate(next => { location.hash = next; }, `#/spaces/${ids.spaces["Trip planner"]}`);
    await page.getByTestId("space-menu").click();
    await page.getByTestId("space-edit-chat").click();
    await page.getByTestId("space-context-chat").waitFor();
    await swipe(6, 226);
    expect(await drawer(page)).toBe("closed");
    expect(await page.evaluate(() => [...document.querySelectorAll(".shell > [inert]")].length)).toBe(0);
    await page.context().close();
  });
}, 120_000);

const desktopGates = { OPENOX_DESKTOP_SHELL: "1", OPENOX_UI_POLISH: "1" };
test("MW-03 the Mac bridge knows when the desktop rail can reserve the window controls and Hosts remains accessible", async () => {
  await gatesOn(desktopGates, () => fixture(true, async ({ open }) => {
    const page = await open(1280, { mac: true });
    await page.getByTestId("desktop-rail").waitFor();
    const rail = () => page.evaluate(() => Reflect.get(window, "__native").rails.at(-1));
    expect(await rail()).toBe(true);
    await page.getByTestId("desktop-switch-host").click();
    await page.getByTestId("muse-menu").click();
    await page.getByTestId("desktop-hosts").click();
    expect(await page.evaluate(() => Reflect.get(window, "__native").hosts)).toBe(2);
    await page.setViewportSize({ width: 767, height: 660 });
    await page.getByTestId("app-tabbar").waitFor();
    expect(await rail()).toBe(false);
    await page.context().close();
  }));
}, 90_000);

test("MW-04/05/06/07 the desktop rail respects saved tabs and keeps the same draft across the two breakpoints", async () => {
  await gatesOn(desktopGates, () => fixture(true, async ({ open, ids, api }) => {
    const space = ids.spaces["Trip planner"];
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["goals", "feed", `space:${space}`, "ideas"],
      others: ["computer", "connectors", "library", `space:${ids.spaces["Finance tracker"]}`, `space:${ids.spaces["Running plan"]}`] })).status).toBe(200);
    const page = await open(1280, { dark: true, height: 820 });
    const rail = page.getByTestId("desktop-rail"), sidebar = page.getByTestId("muse-sidebar");
    const input = page.getByTestId("composer-input"), toggle = page.getByTestId("app-menu-button");
    await input.fill("Still editing the April plan");
    expect(await rail.isVisible()).toBe(true);
    await rail.getByTestId(`desktop-space-${space}`).waitFor();
    expect(await rail.locator("a").evaluateAll(links => links.map(link => link.getAttribute("href")).slice(0, 5)))
      .toEqual(["#/main", "#/goals", "#/feed", `#/spaces/${space}`, "#/ideas"]);
    const search = rail.getByTestId("muse-search-open");
    await search.hover();
    const tip = rail.getByRole("tooltip");
    await tip.waitFor({ timeout: 1500 });
    expect(await tip.innerText()).toContain("Search");
    expect(await tip.evaluate(node => getComputedStyle(node).transform)).toBe("none");
    await shot(page, "mw05-hint");
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
    await rail.getByTestId("desktop-chat").focus();
    await page.keyboard.press(process.env.OX_ENGINE === "webkit" ? "Alt+Tab" : "Tab");
    expect(await search.evaluate(node => document.activeElement === node)).toBe(true);
    await tip.waitFor();
    await page.keyboard.press("Escape");
    await page.mouse.move(550, 460);
    for (const width of [1280, 1024, 1023, 900, 899, 768, 767, 1280]) {
      await page.setViewportSize({ width, height: 820 });
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect({ width, rail: await rail.isVisible(), list: await sidebar.isVisible(), tabs: await page.getByTestId("app-tabbar").isVisible() })
        .toEqual({ width, rail: width >= 768, list: width >= 1024, tabs: width < 768 });
      if (width >= 768) expect(await rail.boundingBox()).toMatchObject({ x: 0, width: 78 });
      if (width >= 1024) expect(await sidebar.boundingBox()).toMatchObject({ x: 78, width: 238 });
      if (width === 768 || width === 1023) {
        expect(await toggle.innerText()).toContain("Chats");
        await toggle.click();
        expect(await sidebar.isVisible()).toBe(true);
        expect(await sidebar.evaluate(node => node.hasAttribute("inert"))).toBe(false);
        await page.keyboard.press("Escape");
        expect(await sidebar.isVisible()).toBe(false);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await input.inputValue()).toBe("Still editing the April plan");
      if ([1280, 1023, 768, 767].includes(width)) await shot(page, `mw06-${width}`);
    }
    await rail.getByTestId("desktop-feed").click();
    await page.getByTestId("feed-prompt").waitFor();
    await shot(page, "mw04-feed");
    await rail.getByTestId("desktop-chat").click();
    expect(await input.inputValue()).toBe("Still editing the April plan");
    await page.context().close();
    for (const width of [390, 1024]) {
      const touch = await open(width, { touch: true, language: "zh" });
      await touch.getByTestId("app-header").waitFor();
      expect(await touch.getByTestId("desktop-rail").count()).toBe(0);
      expect(await touch.getByTestId("app-tabbar").isVisible()).toBe(width === 390);
      expect((await touch.getByTestId("app-menu-button").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await touch.context().close();
    }
  }));
}, 150_000);

test("MW-08/09 desktop density, enabled and empty send states, Stop and the agent panel fit the chat", async () => {
  await gatesOn(desktopGates, () => fixture(true, async ({ open, ids }) => {
    const page = await open(1280, { dark: true, height: 820 });
    const input = page.getByTestId("composer-input"), send = page.getByTestId("send"), box = page.getByTestId("composer");
    await page.getByTestId(`conversation-${ids.sides[0]}`).waitFor();
    expect(await send.isVisible()).toBe(true);
    expect(await send.isDisabled()).toBe(true);
    expect(await send.boundingBox()).toMatchObject({ width: 32, height: 32 });
    expect(await page.getByTestId(`conversation-${ids.sides[0]}`).boundingBox()).toMatchObject({ height: 36 });
    expect(await box.boundingBox()).toMatchObject({ width: 768, height: 58, x: 414, y: 746 });
    await shot(page, "mw08-composer");
    await input.fill("Slow task 5");
    expect(await send.isEnabled()).toBe(true);
    await send.click();
    await page.locator('[data-testid="send"][data-state="stop"]').waitFor();
    await shot(page, "mw09-stop");
    await send.click();
    await page.locator('[data-testid="send"][data-state="send"]').waitFor();
    await page.getByTestId("agent-presence-avatar").click();
    const panel = page.getByTestId("muse-agent");
    await panel.waitFor();
    expect(await panel.boundingBox()).toMatchObject({ width: 359, x: 921 });
    const reduced = (await box.boundingBox())!;
    expect(reduced.x).toBeCloseTo(332, 0);
    expect(reduced.x + reduced.width).toBeCloseTo(905, 0);
    await shot(page, "mw09-panel");
    await page.getByTestId("muse-agent-close").click();
    await page.context().close();
  }));
}, 90_000);

test("MW-12 the desktop Library uses the existing sections, narrowing switches back to the title menu", async () => {
  await gatesOn(desktopGates, () => fixture(true, async ({ open }) => {
    const page = await open(1280, { language: "zh", dark: true, hash: "#/library/spaces" });
    const library = page.getByTestId("library-sidebar"), choose = page.getByTestId("library-phone-title");
    await page.getByTestId("library-page").waitFor();
    expect(await library.isVisible()).toBe(true);
    expect(await library.boundingBox()).toMatchObject({ x: 78, width: 239 });
    expect(await choose.isVisible()).toBe(false);
    await shot(page, "mw12-library");
    const categories = await library.locator("a").evaluateAll(items => items.map(link => link.getAttribute("href")!));
    expect(categories).toHaveLength(6);
    for (const hash of categories.slice(1)) {
      await library.locator(`a[href="${hash}"]`).click();
      await library.locator(`a[aria-current="page"][href="${hash}"]`).waitFor();
      expect(new URL(page.url()).hash).toBe(hash);
    }
    await page.setViewportSize({ width: 860, height: 680 });
    await choose.click();
    await page.getByTestId("library-section-spaces").click();
    await page.waitForURL("**/#/library/spaces");
    expect(await choose.locator("span").evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shot(page, "mw12-narrow");
    await page.context().close();
  }));
}, 120_000);

const edgePage = (aware: boolean) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
  <style>body{margin:0;background:#173d37;color:white;font:16px system-ui}main{box-sizing:border-box;height:100dvh;display:flex;flex-direction:column;
  justify-content:space-between;padding:var(--top,0) 0 var(--bottom,0)}button{min-height:44px;color:inherit;background:#285950;border:0}</style></head>
  <body><main><button id="first">Lesson 1 · 24 points · Sound</button><button id="last">Next lesson</button></main>
  <script>for(const button of document.querySelectorAll("button"))button.onclick=()=>button.dataset.pressed="1";
  ${aware ? `addEventListener("message",e=>{if(e.source===parent&&e.data?.type==="ox-viewport"){
    for(const side of ["top","bottom"])document.body.style.setProperty("--"+side,e.data[side]+"px");}});
    parent.postMessage({type:"ox-page",viewport:"insets"},"*");` : ""}</script></body></html>`;

test("PUX-09/10 all four edges of a live or kept Space remain usable after a resize, with and without page insets", async () => {
  await gatesOn({ OPENOX_SAFE_SPACE: "1", OPENOX_DESKTOP_SHELL: "0" }, () => keptPagesFixture(async ({ host, api, open, stopHost }) => {
    const legacy = await readingSpace(host, api, "Edge controls", "", edgePage(false));
    const aware = await readingSpace(host, api, "Inset controls", "", edgePage(true));
    const path = (id: string) => `#/spaces/${id}`;
    const page = await keepingBrowser(open, path(legacy.id), 390);
    await page.addStyleTag({ content: ":root[data-app-shell]{--safe-top:59px;--safe-bottom:34px}" });
    const testEdges = async (kept: boolean, fills: boolean, width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const frame = page.locator(kept ? keptFrame : anyFrame).first();
      const first = frame.contentFrame().locator("#first"), last = frame.contentFrame().locator("#last");
      await first.waitFor();
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const edges = await page.evaluate(() => {
        const edge = (selector: string) => [...document.querySelectorAll(selector)].map(node => node.getBoundingClientRect()).filter(box => box.height);
        const upper = edge(".app-menu-button, .app-avatar, .space-bar, .connection-pill, .kept-line"), lower = edge(".app-tabbar");
        return { start: Math.max(...upper.map(rect => rect.bottom)), end: Math.min(innerHeight, ...lower.map(rect => rect.top)) };
      });
      const top = (await first.boundingBox())!, bottom = (await last.boundingBox())!;
      await shot(page, `pux09-${kept ? "kept" : "live"}-${fills ? "aware" : "plain"}-${width}`);
      expect(top.y).toBeGreaterThanOrEqual(edges.start - 1);
      expect(top.y - edges.start).toBeLessThan(20);
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(edges.end + 1);
      if (!kept && fills) expect((await frame.boundingBox())!.y).toBe(0);
      for (const [control, box] of [[first, top], [last, bottom]] as const) {
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        expect(await control.getAttribute("data-pressed")).toBe("1");
        await control.evaluate(element => element.removeAttribute("data-pressed"));
      }
    };
    await testEdges(false, false, 390, 844);
    await testEdges(false, false, 844, 390);
    await until(() => keptHere(page, legacy), "legacy page saved", 30_000);
    await visit(page, [path(aware.id)]);
    await testEdges(false, true, 320, 568);
    await testEdges(false, true, 430, 900);
    await until(() => keptHere(page, aware), "inset page saved", 30_000);
    stopHost();
    await until(() => hostAwayNow(page), "Host away", 20_000);
    for (const space of [legacy, aware]) {
      await visit(page, ["#/main", path(space.id)]);
      await testEdges(true, space === aware, 390, 844);
    }
    await page.context().close();
  }));
}, 180_000);

test("MG-01/03 the sidebar row stays fixed on hover and search and Library show keyboard focus", async () => {
  await gatesOn({ OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "0" }, () => fixture(true, async ({ open, ids }) => {
    const page = await open(1280, { dark: true });
    const row = page.getByTestId(`conversation-${ids.sides[0]}`);
    await page.getByTestId(`app-row-space-${ids.spaces["Trip planner"]}`).waitFor();
    await page.getByTestId("composer-input").waitFor();
    const label = row.locator(".row-title");
    const width = () => label.evaluate(element => element.getBoundingClientRect().width);
    const before = await width();
    expect(before).toBeGreaterThan(0);
    await row.hover();
    const after = await width();
    await page.getByTestId("app-search").press("Enter");
    await page.getByTestId("muse-search-input").waitFor();
    const search = await page.locator(".muse-search-head").evaluate(element => {
      const style = getComputedStyle(element);
      return { width: style.outlineWidth, inside: parseFloat(style.outlineOffset) <= -parseFloat(style.outlineWidth) };
    });
    await shot(page, "mg01-search");
    await page.keyboard.press("Escape");
    await page.getByTestId("app-row-library").press("Enter");
    const title = page.getByTestId("library-phone-title");
    await title.press("Enter");
    await page.getByTestId("library-section-spaces").waitFor();
    await page.keyboard.press("ArrowDown");
    const menu = await page.locator(".menu-item:focus").evaluate(element => getComputedStyle(element).outlineWidth);
    await shot(page, "mg01-library-menu");
    await page.keyboard.press("Escape");
    expect(await title.evaluate(element => document.activeElement === element)).toBe(true);
    expect({ width: after, search, menu }).toEqual({ width: before, search: { width: "2px", inside: true }, menu: "2px" });
    expect(await page.pageErrors()).toEqual([]);
    await page.context().close();
  }));
}, 90_000);

test("MW-10/11 pointer presses keep their size and the next page does not start transparent; touch retains feedback", async () => {
  for (const enabled of [false, true]) {
    await gatesOn({ OPENOX_UI_POLISH: enabled ? "1" : "0", OPENOX_DESKTOP_SHELL: "0" }, () =>
      fixture(true, async ({ open }) => {
        for (const width of [1280, 390]) {
          const phone = width === 390;
          const page = await open(width, { dark: phone, language: phone ? "zh" : "en" });
          const toggle = page.getByTestId("app-menu-button");
          await toggle.waitFor();
          await toggle.hover();
          const before = await toggle.boundingBox();
          await page.mouse.down();
          const scale = await toggle.evaluate(async element => {
            await Promise.all(element.getAnimations().map(animation => animation.finished));
            const transform = getComputedStyle(element).transform;
            return transform === "none" ? 1 : new DOMMatrix(transform).a;
          });
          await page.mouse.move(width - 10, 220);
          await page.mouse.up();
          expect(await toggle.getAttribute("aria-expanded")).toBe(phone ? "false" : "true");
          expect(before!.height).toBeGreaterThanOrEqual(44);
          expect(scale).toBeCloseTo(enabled ? phone ? 0.97 : 1 : 0.9, 2);
          await page.evaluate(() => {
            document.addEventListener("animationstart", event => {
              if (event.animationName === "app-page-in") document.body.dataset.pageEntered = "true";
            });
          });
          await page.getByTestId(phone ? "app-tab-feed" : "app-row-feed").click();
          await page.getByTestId("feed-prompt").waitFor();
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          expect(await page.evaluate(() => document.body.dataset.pageEntered === "true")).toBe(!enabled || phone);
          await shot(page, `mw10-${width}-${enabled ? "on" : "off"}`);
          await page.context().close();
        }
      }));
  }
}, 120_000);

test("App shell AS-11 with reduced motion the sidebar, tabs and pages change without transitions or animations", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { reducedMotion: true });
    await page.getByTestId("app-tabbar").waitFor();
    const durations = await page.evaluate(() => [".shell > .main", ".app-header", ".app-tabbar", ".app-tab-indicator", ".shell > .sidebar", ".app-tab"]
      .map(selector => getComputedStyle(document.querySelector(selector)!).transitionDuration));
    expect(durations.every(value => value.split(",").every(part => parseFloat(part) === 0))).toBe(true);
    await page.getByTestId("app-tab-goals").click();
    await page.waitForFunction(() => location.hash === "#/goals");
    expect(await page.evaluate(() => document.querySelector(".shell > .main")!.classList.contains("app-enter"))).toBe(false);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-12 in Chinese and dark the labels follow the language; Connectors opens its page, where connected connectors are listed; Help & support has Report an issue", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { language: "zh", dark: true, connectors: true });
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(list => list.map(tab => tab.getAttribute("aria-label"))))
      .toEqual(["主对话", "动态", "灵感", "目标", "电脑"]);
    await page.getByTestId("app-menu-button").click();
    await until(async () => await drawer(page) === "open", "the sidebar");
    expect(await texts(page, ".app-section-label")).toEqual(["标签页", "分支对话"]);
    expect(await page.getByTestId("app-section-spaces").getAttribute("aria-label")).toBe("页面和空间");
    expect(await page.getByTestId("app-row-connectors").innerText()).toBe("连接器");
    expect(await page.getByTestId("app-sidebar-bar").locator("button").evaluateAll(list => list.map(button => button.getAttribute("aria-label")))).toEqual(["设置", "搜索", "新对话"]);
    await shot(page, "as12-zh-dark-sidebar");
    await page.getByTestId("app-row-connectors").click();
    await page.waitForFunction(() => location.hash === "#/connectors");
    await page.getByTestId("connector-tab-connected").click();
    await until(async () => (await page.getByTestId("connector-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-domain")))).join() === "gmail.com", "Gmail under Connected");
    expect(await page.getByTestId("connectors-title").innerText()).toBe("连接器");
    await page.evaluate(() => { location.hash = "#/settings/help"; });
    await page.getByTestId("muse-report").waitFor();
    await page.getByTestId("muse-report").click();
    await page.getByTestId("muse-report-unavailable").waitFor();
    await page.context().close();
    for (const [width, language, dark] of [[390, "en", false], [390, "zh", true], [1280, "en", false], [1280, "zh", true]] as const) {
      const view = await open(width, { language, dark, connectors: true });
      await view.getByTestId("app-header").waitFor();
      const label = `as12-${width}-${language}-${dark ? "dark" : "light"}`;
      for (const [hash, name] of [["#/main", "main"], ["#/feed", "feed"], ["#/goals", "goals"], ["#/computer", "computer"], ["#/connectors", "connectors"], [`#/spaces/${ids.spaces["Trip planner"]}`, "space"]] as const) {
        await view.evaluate(next => { location.hash = next; }, hash);
        await settle(view);
        await shot(view, `${label}-${name}`);
      }
      if (width < 600) { await view.getByTestId("app-menu-button").click(); await settle(view); await shot(view, `${label}-sidebar`); }
      await view.context().close();
    }
  });
}, 240_000);

test("PUX-01 stalled workspace reads show recovery until the requested chat renders", async () => {
  const previous = process.env.OPENOX_PHONE_RECOVERY;
  process.env.OPENOX_PHONE_RECOVERY = "1";
  try {
    await fixture(true, async ({ open, ids }) => {
      for (const [width, language, dark] of [[390, "zh", true], [1280, "en", false]] as const) {
        const page = await open(width, { language, dark, phone: width === 390, hash: `#/c/${ids.main}` });
        await page.getByTestId("composer-input").waitFor();
        const sent: string[] = [];
        page.on("request", request => { if (request.method() === "POST" && /\/messages$/.test(request.url())) sent.push(request.url()); });
        for (const path of ["session", "settings", "conversations", "conversations/main"]) {
          let release!: () => void;
          const held = new Promise<void>(resolve => { release = resolve; });
          const request = page.waitForRequest(`**/api/${path}`, { timeout: 5_000 });
          await page.route(`**/api/${path}`, async route => { await held; await route.continue(); }, { times: 1 });
          try {
            await page.reload();
            await request;
            const opening = page.getByTestId("workspace-opening");
            await opening.waitFor({ timeout: 500 });
            expect(await opening.innerText()).toContain(language === "zh" ? "正在打开工作区" : "Opening your workspace");
            if (path === "session") {
              await page.getByTestId("workspace-opening-retry").waitFor({ timeout: 5_000 });
              expect(await page.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, document.documentElement.scrollHeight <= innerHeight])).toEqual([true, true]);
              await shot(page, `pux01-stalled-${width}`);
            }
          } finally { release(); }
          await page.getByTestId("composer-input").waitFor({ timeout: 10_000 });
          expect(await page.getByTestId("workspace-opening").count()).toBe(0);
          expect(new URL(page.url()).hash).toBe(`#/c/${ids.main}`);
        }
        expect(sent).toEqual([]);
        await shot(page, `pux01-ready-${width}`);
        await page.context().close();
      }
    });
  } finally {
    if (previous === undefined) delete process.env.OPENOX_PHONE_RECOVERY; else process.env.OPENOX_PHONE_RECOVERY = previous;
  }
}, 90_000);

test("PUX-01 a missing module leaves a working same-page retry; recovery is opt-in", async () => {
  const previous = process.env.OPENOX_PHONE_RECOVERY;
  try {
    for (const on of [false, true]) {
      process.env.OPENOX_PHONE_RECOVERY = on ? "1" : "0";
      await fixture(true, async ({ open, ids }) => {
        const page = await open(390, { phone: true, hash: `#/c/${ids.main}` });
        await page.getByTestId("composer-input").waitFor();
        await page.route("**/*.js", route => route.abort(), { times: 1 });
        await page.reload();
        if (on) {
          await page.getByTestId("workspace-opening-retry").click({ timeout: 5_000 });
          await page.getByTestId("composer-input").waitFor({ timeout: 10_000 });
          expect(new URL(page.url()).hash).toBe(`#/c/${ids.main}`);
        } else expect(await page.getByTestId("workspace-opening").count()).toBe(0);
        await page.context().close();
      });
    }
  } finally {
    if (previous === undefined) delete process.env.OPENOX_PHONE_RECOVERY; else process.env.OPENOX_PHONE_RECOVERY = previous;
  }
}, 60_000);

test.skipIf(process.env.OPENOX_APP_SHELL_CAPTURE !== "review" || !shots)("App shell capture: a review of every page, sheet, dialog and menu", async () => {
  await fixture(true, async ({ ids, open }) => {
    const problems: string[] = [];
    for (const [width, language, dark] of [[390, "en", false], [390, "zh", true], [1024, "en", false], [1280, "en", false]] as const) {
      const page = await open(width, { language, dark, connectors: true });
      await page.getByTestId("app-header").waitFor();
      const phone = width < 600, prefix = `${width}-${language}-${dark ? "dark" : "light"}`;
      let index = 0;
      const snap = async (name: string) => { await page.waitForTimeout(450); await page.screenshot({ path: join(shots!, "review", `${prefix}-${String(++index).padStart(2, "0")}-${name}.png`) }); };
      const step = async (name: string, run: () => Promise<void>) => {
        try { await closed(); await run(); } catch (error) { problems.push(`${prefix} ${name}: ${String(error).split("\n")[0]}`); await snap(`${name}-FAILED`); }
      };
      const go = async (hash: string) => { await page.evaluate(next => { location.hash = next; }, hash); await page.waitForTimeout(700); };
      const tap = async (testID: string) => { const target = page.getByTestId(testID).first(); if (phone) await target.tap({ timeout: 5_000 }); else await target.click({ timeout: 5_000 }); };
      const escape = async () => { await page.keyboard.press("Escape"); await page.waitForTimeout(300); };
      // Opens the sidebar if it's closed; `closed()` puts a phone back on the page (Esc), since the page card is inert while the sidebar is open.
      const sidebar = async () => { if (await page.getByTestId("app-menu-button").getAttribute("aria-expanded") === "false") { await tap("app-menu-button"); await page.waitForTimeout(500); } };
      const closed = async () => { if (phone && await page.evaluate(() => document.querySelector(".shell")?.getAttribute("data-drawer")) === "open") await escape(); };
      // The phone keyboard, as iOS reports it: the visible area shrinks by 336 px while the composer has focus.
      const keyboard = async (up: boolean) => page.evaluate(up => {
        const view = window.visualViewport!;
        if (up) Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - 336 }); else delete (view as unknown as Record<string, unknown>).height;
        view.dispatchEvent(new Event("resize"));
      }, up);

      await step("main", async () => { await go("#/main"); await snap("main"); });
      if (phone) await step("keyboard", async () => {
        await page.getByTestId("composer-input").focus(); await keyboard(true); await snap("keyboard-up");
        await keyboard(false); await page.getByTestId("composer-input").blur(); await snap("keyboard-down");
      });
      await step("sidebar", async () => { await sidebar(); await snap("sidebar"); });
      await step("settings", async () => {
        await sidebar(); await tap("nav-settings"); await page.getByTestId("settings").waitFor(); await snap("settings");
        if (phone) { await tap("settings-tab-general"); await snap("settings-general"); await tap("settings-back"); await snap("settings-back"); }
        await tap("settings-tab-services"); await page.waitForTimeout(800); await snap("settings-connectors");
        if (phone) await tap("settings-back");
        await tap("settings-tab-help"); await snap("settings-help");
        if (phone) { await tap("settings-back"); await tap("muse-settings-list-close"); } else await escape();
        await page.getByTestId("settings").waitFor({ state: "hidden", timeout: 5_000 }); await snap("settings-closed");
      });
      await step("search", async () => { await sidebar(); await tap("app-search"); await page.getByTestId("muse-search").waitFor(); await snap("search");
        await page.getByTestId("muse-search-input").fill("golf");
        await page.getByTestId("muse-search").getByRole("option").filter({ hasText: /golf/i }).first().waitFor({ timeout: 5_000 });
        await snap("search-results"); await escape(); });
      await step("agent", async () => {
        await go("#/main"); await tap("agent-presence-avatar"); await page.getByTestId("muse-agent").waitFor(); await snap("agent-activity");
        for (const tab of ["approvals", "desktop", "identity"]) if (await page.getByTestId(`muse-agent-${tab}`).count()) { await tap(`muse-agent-${tab}`); await snap(`agent-${tab}`); }
        await escape(); await snap("agent-closed");
      });
      await step("chat-menu", async () => {
        await sidebar();
        const row = page.getByTestId(`conversation-${ids.sides[0]}`);
        if (phone) { const box = (await row.boundingBox())!; await touchAt(page, box.x + 60, box.y + box.height / 2, 650); } else await row.click({ button: "right" });
        await page.getByTestId("row-menu").waitFor(); await snap("chat-menu"); await escape(); if (phone) await escape();
      });
      await step("side-chat", async () => { await go(`#/c/${ids.sides[0]}`); await snap("side-chat"); });
      await step("new-chat", async () => { await sidebar(); await tap("app-new-chat"); await snap("new-chat"); });
      await step("feed", async () => {
        await go("#/feed"); await snap("feed"); await tap("discovery-menu"); await snap("feed-menu"); await escape();
        await page.getByRole("button", { name: language === "zh" ? "编辑" : "Edit" }).first().click(); await page.getByTestId("feed-prompt-editor").waitFor(); await snap("feed-prompt"); await escape();
      });
      await step("ideas", async () => { await go("#/ideas"); await snap("ideas"); });
      await step("goals", async () => {
        await go("#/goals"); await snap("goals"); await tap("goals-menu"); await snap("goals-menu"); await escape();
        await tap("goal-create-health"); await page.waitForTimeout(400); await snap("goal-create"); await escape();
      });
      await step("computer", async () => {
        await go("#/computer"); await page.getByTestId("computer-page").waitFor(); await page.waitForTimeout(1_200); await snap("computer");
        await page.getByTestId("computer-page").evaluate(element => element.scrollBy(0, 600)); await snap("computer-scrolled");
        await page.getByTestId("computer-page").evaluate(element => element.scrollTo(0, 0));
        await tap("computer-pair"); await page.getByTestId("pairing-dialog").waitFor(); await snap("pairing"); await escape();
      });
      await step("library", async () => {
        await go("#/library/spaces"); await snap("library");
        if (phone) { await tap("library-phone-title"); await snap("library-sections"); await escape(); }
        await tap(`library-space-menu-${ids.spaces["Finance tracker"]}`);
        await page.getByTestId("menu").waitFor({ timeout: 5_000 }); await snap("library-card-menu"); await escape();
      });
      await step("space", async () => {
        await go(`#/spaces/${ids.spaces["Finance tracker"]}`); await page.waitForTimeout(800); await snap("space");
        await tap("space-menu"); await snap("space-menu");
        await page.getByTestId("space-manage").click(); await page.waitForTimeout(900); await snap("space-settings"); await escape();
      });
      await step("create-space", async () => { await sidebar(); await tap("app-create-space"); await page.waitForTimeout(900); await snap("create-space"); await go("#/main"); });
      await step("row-menu", async () => {
        await sidebar();
        if (phone) {
          // Decision 0062: a long press lifts the row to drag it.
          const row = (await page.getByTestId("app-row-ideas").boundingBox())!, cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: row.x + 60, y: row.y + row.height / 2 }] });
          await page.waitForTimeout(650); await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: row.x + 60, y: row.y + row.height / 2 + 30 }] });
          await page.waitForTimeout(300); await snap("row-lift");
          await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] }); await escape();
        } else {
          const row = page.getByTestId("app-row-ideas");
          if (await page.evaluate(() => matchMedia("(hover: hover)").matches)) { await row.hover(); await tap("app-row-more-ideas"); }
          else await row.click({ button: "right" });
          await page.getByTestId("menu").waitFor({ timeout: 5_000 }); await snap("row-menu"); await escape();
        }
      });
      for (const [hash, name] of [["#/todos", "tasks"], ["#/activity", "activity"], ["#/memory", "memory"], ["#/files", "files"]] as const) await step(name, async () => { await go(hash); await snap(name); });
      await page.context().close();
    }
    expect(problems).toEqual([]);
  });
}, 600_000);


/** iPhone safe areas in a browser: the shell's CSS reads them from --safe-top and --safe-bottom, as env() gives them in the iPhone app. */
const iphoneInsets = (page: Page) => page.evaluate(() => { document.documentElement.style.setProperty("--safe-top", "59px"); document.documentElement.style.setProperty("--safe-bottom", "34px"); });
const box = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => { const rect = element.getBoundingClientRect(); return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: Math.round(rect.height) }; });

test("App shell AS-16 with an iPhone's safe areas, Settings, cards and bottom sheets keep their headers below the status bar and their ends above the home indicator", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390);
    await page.getByTestId("app-header").waitFor();
    await iphoneInsets(page);
    await page.evaluate(() => { location.hash = "#/settings"; });
    await page.getByTestId("settings-tab-general").waitFor();
    // The Settings sheet slides up first (AS-28).
    await page.waitForTimeout(600);
    const list = await page.locator('[data-testid="settings"] .settings-nav-head').evaluate(element => element.getBoundingClientRect().top);
    expect(list).toBeGreaterThanOrEqual(59);
    const logout = await box(page, '[data-testid="muse-settings-logout"]');
    expect(logout.bottom).toBeLessThanOrEqual(844 - 34);
    await page.getByTestId("settings-tab-general").tap();
    for (const selector of ['[data-testid="settings-back"]', '[data-testid="settings"] .muse-settings-close']) expect((await box(page, selector)).top).toBeGreaterThanOrEqual(59);
    await page.getByTestId("settings-back").tap();
    await page.getByTestId("muse-settings-list-close").tap();
    await page.getByTestId("settings").waitFor({ state: "hidden" });

    await page.evaluate(() => { location.hash = "#/computer"; });
    await page.getByTestId("computer-pair").tap();
    await page.getByTestId("pairing-dialog").waitFor();
    const pairing = await box(page, '[data-testid="pairing-dialog"]');
    expect(pairing.top).toBeGreaterThanOrEqual(59);
    expect(pairing.bottom).toBeLessThanOrEqual(844 - 34);
    await page.keyboard.press("Escape");

    await page.evaluate(() => { location.hash = "#/feed"; });
    await page.getByRole("button", { name: "Edit" }).first().tap();
    await page.getByTestId("feed-prompt-editor").waitFor();
    expect((await box(page, '[data-testid="feed-prompt-editor"]')).top).toBeGreaterThanOrEqual(59);
    await page.keyboard.press("Escape");

    await page.evaluate(next => { location.hash = next; }, `#/spaces/${ids.spaces["Finance tracker"]}`);
    await page.getByTestId("space-menu").tap();
    expect(await page.getByTestId("space-menu-pin").count()).toBe(0);
    expect(await page.getByTestId("app-move-tabs").count()).toBe(1);
    await page.getByTestId("space-manage").tap();
    const manage = page.locator("dialog[open]").last();
    await manage.waitFor();
    expect(await manage.evaluate(element => Math.round(element.getBoundingClientRect().top))).toBeGreaterThanOrEqual(59);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-17 the Computer page's Screen sharing card has no page padding inside it; watching, a swipe on the screen scrolls the page and two fingers still zoom it", async () => {
  await fixture(true, async ({ open }) => {
    for (const [width, phone] of [[390, false], [1280, false], [390, true]] as const) {
      const page = await open(width, { hash: "#/computer", phone });
      await page.getByTestId("computer-screen").waitFor();
      if (phone) await page.getByTestId("desktop-stage").waitFor();
      await page.waitForTimeout(800);
      const gap = await page.getByTestId("computer-screen").evaluate(card => {
        const head = card.querySelector(".computer-card-head, header")!.getBoundingClientRect();
        const inner = card.querySelector<HTMLElement>(".muse-desktop-page")!;
        const first = [...inner.children].find(child => child.getBoundingClientRect().height > 0)!.getBoundingClientRect();
        return { gap: Math.round(first.top - head.bottom), padding: parseFloat(getComputedStyle(inner).paddingTop) };
      });
      expect({ width, phone, ...gap, ok: gap.gap <= 24 && gap.padding < 30 }).toMatchObject({ width, phone, ok: true });
      if (phone) {
        // Watching, a vertical swipe that starts on the Mac's screen scrolls the page (it used to be swallowed by the screen).
        const stage = (await page.getByTestId("desktop-stage").boundingBox())!;
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Input.synthesizeScrollGesture", { x: stage.x + stage.width / 2, y: Math.min(stage.y + stage.height - 10, 700), yDistance: -260, gestureSourceType: "touch", speed: 600 });
        await page.waitForTimeout(500);
        expect(await page.getByTestId("computer-page").evaluate(element => element.scrollTop)).toBeGreaterThan(40);
        // Two fingers on the screen still zoom it, even when only one moves (down the page): the page doesn't scroll. The screen is brought to the middle first,
        // clear of the floating tab bar (cards above it can make it start low on the page).
        const at = await page.getByTestId("computer-page").evaluate(element => {
          element.scrollTop = 0;
          document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" });
          return element.scrollTop;
        });
        await page.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
        await page.waitForTimeout(300);
        // Each new picture takes the place of the image element once it's decoded, so its box is read in one step.
        const image = await page.evaluate(() => { const rect = document.querySelector('[data-testid="desktop-stage"] img.desktop-frame')!.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; });
        const cx = image.x + image.width / 2, cy = image.y + image.height / 2;
        const fingers = (spread: number) => [{ x: cx, y: cy - 20, id: 0 }, { x: cx, y: cy + 20 + spread, id: 1 }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(0) });
        for (let step = 1; step <= 6; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(step * 20) }); await page.waitForTimeout(16); }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(500);
        expect({ zoomed: await page.getByTestId("desktop-stage").evaluate(element => element.hasAttribute("data-zoomed")),
          scrolled: await page.getByTestId("computer-page").evaluate(element => element.scrollTop) }).toEqual({ zoomed: true, scrolled: at });
      }
      await page.context().close();
    }
  });
}, 120_000);

test("App shell AS-18/19 the message box and tab bar float over the chat; the newest message stays above them when the keyboard opens; scrolled up, the keyboard keeps the place; Jump to bottom keeps the keyboard", async () => {
  await fixture(true, async ({ api, open, say }) => {
    const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    for (let turn = 1; turn <= 6; turn++) await say(id, `Long reply ${turn}`);
    const page = await open(390, { hash: `#/c/${id}` });
    await page.getByText("NEWEST LINE").waitFor();
    await page.waitForTimeout(600);
    const layout = () => page.evaluate(() => {
      const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, newest = [...document.querySelectorAll(".turn.agent")].at(-1)!.getBoundingClientRect();
      return { scrollerBottom: Math.round(rect(".chat-stage > .scroller").bottom), mainBottom: Math.round(rect(".shell > .main").bottom), composerTop: Math.round(rect(".composer").top),
        newestBottom: Math.round(newest.bottom), scrollTop: Math.round(scroller.scrollTop), end: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
        focused: document.activeElement === document.querySelector(".composer-input"), tabbarTop: Math.round(rect(".app-tabbar").top) };
    });
    const keyboard = (up: boolean) => page.evaluate(up => {
      const view = window.visualViewport!;
      if (up) Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - 336 }); else delete (view as unknown as Record<string, unknown>).height;
      view.dispatchEvent(new Event("resize"));
    }, up);
    let now = await layout();
    expect(now.scrollerBottom).toBe(now.mainBottom);
    expect(now.newestBottom).toBeLessThanOrEqual(now.composerTop);
    expect(now.newestBottom).toBeGreaterThan(now.composerTop - 80);

    await page.getByTestId("composer-input").focus();
    await keyboard(true);
    await page.waitForTimeout(500);
    now = await layout();
    expect(now.newestBottom).toBeLessThanOrEqual(now.composerTop);
    expect(now.newestBottom).toBeGreaterThan(now.composerTop - 80);
    await keyboard(false);
    await page.getByTestId("composer-input").blur();
    await page.waitForTimeout(400);

    await page.locator(".chat-stage > .scroller").evaluate(element => { element.scrollTop = 0; });
    await page.waitForTimeout(300);
    await page.getByTestId("composer-input").focus();
    await keyboard(true);
    await page.waitForTimeout(500);
    expect((await layout()).scrollTop).toBe(0);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 360 }] });
    for (let step = 1; step <= 6; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y: 360 - step * 30 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    now = await layout();
    expect(now.scrollTop).toBeGreaterThan(0);
    expect(now.focused).toBe(true);
    await page.getByTestId("scroll-bottom").tap();
    await page.waitForTimeout(900);
    now = await layout();
    expect(now.end).toBeLessThanOrEqual(2);
    expect(now.focused).toBe(true);
    await page.context().close();
  });
}, 180_000);


test("App shell AS-22 the agent sheet on a phone: a tap on the dimmed page only closes it, a quick flick of the handle closes it, and so does a drag the browser cancels; it slides away from where it is", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/main" });
    const sheet = page.getByTestId("muse-agent"), avatar = page.getByTestId("agent-presence-avatar");
    const cdp = await page.context().newCDPSession(page);
    const openSheet = async () => { await avatar.tap(); await sheet.waitFor(); await settle(page); };
    const handle = async () => { const rect = (await page.getByTestId("muse-agent-handle").boundingBox())!; return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; };

    // The avatar is under the dimmed page: a tap there closes the sheet and doesn't open it again. Decision 0061: the dim is a layer of its own over the header too
    // (the iPhone drew the glass header over a spread shadow), so the finger lands on the dim.
    await openSheet();
    const spot = (await avatar.boundingBox())!, x = spot.x + spot.width / 2, y = spot.y + spot.height / 2;
    expect(await page.evaluate(([x, y]) => { const hit = document.elementFromPoint(x!, y!) as HTMLElement | null;
      return !!hit?.classList.contains("scrim") && getComputedStyle(hit).backgroundColor === "rgba(0, 0, 0, 0.32)"; }, [x, y])).toBe(true);
    const openTop = (await sheet.boundingBox())!.y;
    await page.touchscreen.tap(x, y);
    // It slides away, out of reach, rather than vanishing.
    await page.waitForTimeout(120);
    expect(await sheet.evaluate(element => ({ closing: element.hasAttribute("data-closing"), inert: (element as HTMLElement).inert }))).toEqual({ closing: true, inert: true });
    expect((await sheet.boundingBox())!.y).toBeGreaterThan(openTop + 20);
    await page.waitForTimeout(700);
    expect(await sheet.count()).toBe(0);

    // A quick flick: 45 px in three fast moves.
    await openSheet();
    let at = await handle();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    for (let step = 1; step <= 3; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y + step * 15 }] });
    const released = (await sheet.boundingBox())!.y;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    // It goes on down from where the finger left it.
    await page.waitForTimeout(60);
    expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(released);
    await page.waitForTimeout(500);
    expect(await sheet.count()).toBe(0);

    // A slow 120 px drag that the browser then cancels counts from where the finger was.
    await openSheet();
    at = await handle();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    for (let step = 1; step <= 6; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y + step * 20 }] }); await page.waitForTimeout(60); }
    await page.waitForTimeout(200);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await page.waitForTimeout(500);
    expect(await sheet.count()).toBe(0);

    // Toasts float above the dim: a tap on a toast's button still runs it.
    await openSheet();
    await page.evaluate(() => {
      const toasts = Object.assign(document.createElement("div"), { className: "toasts" });
      toasts.style.cssText = "position:fixed;top:120px;left:16px;right:16px;z-index:70";
      const fix = Object.assign(document.createElement("button"), { type: "button", textContent: "Fix it" });
      fix.dataset.testid = "toast-fix";
      fix.addEventListener("click", () => { (window as unknown as { fixed: boolean }).fixed = true; });
      toasts.append(fix);
      document.body.append(toasts);
    });
    await page.getByTestId("toast-fix").tap();
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { fixed?: boolean }).fixed === true)).toBe(true);
    await page.evaluate(() => document.querySelector(".toasts")?.remove());

    // A short slow drag still lets the sheet settle back.
    await openSheet();
    at = await handle();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
    for (let step = 1; step <= 4; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: at.y + step * 10 }] }); await page.waitForTimeout(80); }
    await page.waitForTimeout(200);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(500);
    expect(await sheet.count()).toBe(1);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-22b the agent sheet on a phone: the agent's name under its picture shows whole above it, dimmed with the page; while the Host is away the connection pill dims with the page under it too (a finger on its middle reaches the dim, not the pill), so the sheet's tabs stay clear, and it's on top again once the sheet closes; with no copy on this device Activity says it isn't available, as before; on a wide window the panel's connection line says what the header's name chip does, at every change: Offline with its grey dot while the Host is away (never a red Disconnected), and Connected once it's back", async () => {
  // With no copy (OPENOX_OFFLINE_COPY unset, whatever the environment sets): the pill's part needs no gate; OE-18 tests Activity with one.
  await gatesOff(["OPENOX_OFFLINE_COPY"], () => fixture(true, async ({ open, stopHost, startHost }) => {
    const page = await open(390, { hash: "#/main" });
    const sheet = page.getByTestId("muse-agent");
    await page.getByTestId("composer-input").waitFor();
    await iphoneInsets(page);
    const openSheet = async () => { await page.getByTestId("agent-presence-avatar").click(); await sheet.waitFor(); await settle(page); };
    // The Host there: the agent's name whole above the sheet, under its dim.
    await openSheet();
    expect(await chipAboveSheet(page)).toEqual({ whole: true, dimmed: true });
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    // A wide window with the agent panel open: its line says Connected, with the green dot.
    const wide = await open(1280, { hash: "#/main" });
    await wide.getByTestId("agent-presence-avatar").click();
    await wide.getByTestId("muse-agent-connection").waitFor();
    const connected = await panelConnection(wide);
    expect(connected).toEqual(["Connected", ["rgb(0, 181, 40) 1 14px"]]);
    // From here on, at the end of every change, the panel's line and the header's chip agree on whether the Host can be reached (as the Host goes and as
    // it comes back, before the stream is up again).
    await wide.evaluate(() => {
      const disagreed: string[] = [];
      Object.defineProperty(window, "__disagreed", { value: disagreed });
      new MutationObserver(() => {
        const line = document.querySelector('[data-testid="muse-agent-connection"]'), chip = document.querySelector('[data-testid="agent-presence-status"]');
        if (line && chip && line.hasAttribute("data-away") !== chip.hasAttribute("data-away")) disagreed.push(`${line.textContent?.trim()} | ${chip.textContent?.trim() || "-"}`);
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-away"] });
    });
    stopHost();
    await until(async () => await hostAwayNow(page) && await hostAwayNow(wide), "the Host away", 20_000);
    // Away: the panel says what the header's name chip does, with the same grey dot.
    await until(async () => (await panelConnection(wide))[0] === "Offline", "the panel's line offline");
    const header = await headerPresence(wide);
    expect([await panelConnection(wide), header[0]]).toEqual([header, "Offline"]);
    await openSheet();
    const clear = await tabsClear(page);
    await page.getByTestId("muse-agent-error").waitFor();
    expect([clear.length > 1, clear.every(Boolean), await page.getByTestId("muse-attention-away").count(), await chipAboveSheet(page),
      await page.getByTestId("connection-pill").count(), await pillOnTop(page)]).toEqual([true, true, 0, { whole: true, dimmed: true }, 1, false]);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    await settle(page);
    expect(await pillOnTop(page)).toBe(true);
    // Back: Connected again, as before, and never apart from the header on the way.
    await startHost();
    await until(async () => JSON.stringify(await panelConnection(wide)) === JSON.stringify(connected), "the panel's line connected again", 30_000);
    expect(await wide.evaluate(() => (window as unknown as { __disagreed: string[] }).__disagreed)).toEqual([]);
    await wide.context().close();
    await page.context().close();
  }));
}, 150_000);

test("App shell AS-23 menus divide their groups with a hairline", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/spaces/${ids.spaces["Finance tracker"]}` });
    await page.getByTestId("space-menu").tap();
    const rule = await page.locator('[data-testid="menu"] > hr').first().evaluate(element => {
      const style = getComputedStyle(element);
      return { style: style.borderTopStyle, top: parseFloat(style.borderTopWidth), bottom: parseFloat(style.borderBottomWidth), height: element.getBoundingClientRect().height };
    });
    expect(rule).toMatchObject({ style: "solid", bottom: 0 });
    expect(rule.top).toBeLessThanOrEqual(1);
    expect(rule.height).toBeLessThanOrEqual(1);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-24 after a tap, what script focuses (a dialog's button, a menu's first item) shows no focus ring; after Tab, rings show", async () => {
  await fixture(true, async ({ open, ids }) => {
    const page = await open(390, { hash: "#/goals" });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    // Forced :focus-visible, as WebKit on the iPhone sets it after a tap.
    const ring = async (selector: string) => {
      const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["focus", "focus-visible"] });
      return page.locator(selector).first().evaluate(element => ({ outline: getComputedStyle(element).outlineColor, background: getComputedStyle(element).backgroundColor }));
    };
    const clear = "rgba(0, 0, 0, 0)";
    await page.getByTestId("goal-create-health").tap();
    await page.getByTestId("goal-create-dialog").waitFor();
    const button = '[data-testid="goal-create-dialog"] [data-testid="dialog-confirm"]';
    expect((await ring(button)).outline).toBe(clear);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.documentElement.dataset.input ?? null)).toBeNull();
    expect((await ring(button)).outline).not.toBe(clear);
    await page.getByTestId("dialog-cancel").tap();

    await page.evaluate(next => { location.hash = next; }, `#/spaces/${ids.spaces["Finance tracker"]}`);
    await page.getByTestId("space-menu").tap();
    await page.getByTestId("menu").waitFor();
    const item = '[data-testid="menu"] > .menu-item';
    expect((await ring(item)).background).toBe(clear);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-25 Settings on a phone push a page in from the right and slide the list back from the left; opening and reduced motion don't animate", async () => {
  await fixture(true, async ({ open }) => {
    for (const reducedMotion of [false, true]) {
      const page = await open(390, { hash: "#/main", reducedMotion });
      const state = () => page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>('[data-testid="settings"]')!;
        const shown = [...dialog.querySelectorAll<HTMLElement>(":scope > .settings-main, :scope > .settings-nav")].find(element => element.getClientRects().length)!;
        return { move: dialog.dataset.move ?? "", view: dialog.dataset.view, animations: shown.getAnimations().flatMap(animation => animation instanceof CSSAnimation && animation.animationName.startsWith("app-") ? [animation.animationName] : []) };
      });
      // As a person opens it: ≡, then Settings in the sidebar's bottom bar.
      await page.getByTestId("app-menu-button").tap();
      await settle(page);
      await page.getByTestId("nav-settings").tap();
      await page.getByTestId("settings-tab-general").waitFor();
      expect(await state()).toEqual({ move: "", view: "list", animations: [] });
      await page.getByTestId("settings-tab-general").tap();
      await page.getByTestId("settings-back").waitFor();
      expect(await state()).toEqual({ move: "push", view: "tab", animations: reducedMotion ? [] : ["app-push"] });
      await page.waitForTimeout(500);
      await page.getByTestId("settings-back").tap();
      await page.getByTestId("settings-tab-general").waitFor();
      expect(await state()).toEqual({ move: "pop", view: "list", animations: reducedMotion ? [] : ["app-pop"] });
      await page.context().close();
    }
  });
}, 120_000);

test("App shell AS-16b with an iPhone's safe areas, the full-screen file and diagram viewers, the image lightbox and the side product panel keep their full size", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/file/artifacts/finance-tracker.html" });
    await page.getByTestId("file-viewer").waitFor();
    await iphoneInsets(page);
    await page.waitForTimeout(300);
    const full = (selector: string) => page.locator(selector).last().evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), height: innerHeight, scrolls: element.scrollHeight > element.clientHeight + 1 };
    });
    expect(await full('[data-testid="file-viewer"]')).toMatchObject({ top: 0, bottom: 844 });
    await page.keyboard.press("Escape");
    // Like the app's own: a diagram viewer and an image lightbox opened the way the app opens them.
    await page.evaluate(() => {
      const diagram = Object.assign(document.createElement("dialog"), { className: "dialog sheet diagram-viewer" });
      const lightbox = Object.assign(document.createElement("dialog"), { className: "dialog feed-image-viewer" });
      lightbox.append(Object.assign(document.createElement("img"), { width: 400, height: 1600, style: "background:#888" }));
      document.body.append(diagram, lightbox);
      diagram.showModal();
    });
    expect(await full("dialog.diagram-viewer")).toMatchObject({ top: 0, bottom: 844 });
    await page.evaluate(() => { document.querySelector<HTMLDialogElement>("dialog.diagram-viewer")!.close(); document.querySelector<HTMLDialogElement>("dialog.feed-image-viewer")!.showModal(); });
    expect((await full("dialog.feed-image-viewer")).scrolls).toBe(false);
    await page.setViewportSize({ width: 800, height: 1000 });
    await page.evaluate(() => {
      document.querySelector<HTMLDialogElement>("dialog.feed-image-viewer")!.close();
      const panel = Object.assign(document.createElement("dialog"), { className: "dialog sheet product-panel" });
      document.body.append(panel);
      panel.showModal();
    });
    expect(await full("dialog.product-panel")).toMatchObject({ top: 0, bottom: 1000 });
    await page.context().close();
  });
}, 120_000);

// Decision 0056, fourth round: "the settings page should be the bottom sheet, not the whole page".
const openSettingsSheet = async (page: Page) => {
  await page.getByTestId("app-menu-button").tap();
  await settle(page);
  await page.getByTestId("nav-settings").tap();
  await page.getByTestId("settings-tab-general").waitFor();
  await page.waitForTimeout(600);
};

test("App shell AS-27 Settings on a phone is a sheet below the status bar, with rounded top corners over the dimmed page; its list starts at its top and clears the home indicator; wide screens and the gate off are unchanged", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/main" });
    await iphoneInsets(page);
    await openSettingsSheet(page);
    const sheet = await page.getByTestId("settings").evaluate(element => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      const title = element.querySelector(".settings-nav-head h2")!.getBoundingClientRect(), logout = element.querySelector('[data-testid="muse-settings-logout"]')!.getBoundingClientRect();
      return { top: Math.round(rect.top), bottom: Math.round(rect.bottom), left: Math.round(rect.left), width: Math.round(rect.width), radius: style.borderTopLeftRadius, bottomRadius: style.borderBottomLeftRadius,
        title: Math.round(title.top - rect.top), logout: Math.round(logout.bottom), dim: getComputedStyle(element, "::backdrop").backgroundColor, grip: !!element.querySelector('[data-testid="settings-grip"]') };
    });
    expect(sheet).toMatchObject({ top: 69, bottom: 844, left: 0, width: 390, radius: "24px", bottomRadius: "0px", grip: true });
    expect(sheet.title).toBeLessThan(60);
    expect(sheet.logout).toBeLessThanOrEqual(844 - 34);
    expect(sheet.dim).not.toBe("rgba(0, 0, 0, 0)");
    // A page keeps its Back, title and Close inside the sheet's top.
    await page.getByTestId("settings-tab-general").tap();
    const head = await page.locator('[data-testid="settings"] .settings-head').evaluate(element => Math.round(element.getBoundingClientRect().top));
    expect(head).toBeGreaterThanOrEqual(69);
    expect((await box(page, '[data-testid="settings-back"]')).top).toBeLessThan(69 + 60);
    await page.context().close();

    const wide = await open(1280, { hash: "#/settings/general" });
    await wide.getByTestId("settings-back").waitFor({ state: "attached" });
    const window = await wide.getByTestId("settings").evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { centred: Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 2 && rect.top > 0 && rect.bottom < innerHeight, radius: getComputedStyle(element).borderBottomLeftRadius, grip: !!element.querySelector('[data-testid="settings-grip"]') };
    });
    expect(window).toEqual({ centred: true, radius: "24px", grip: false });
    await wide.context().close();
  });
  await fixture(false, async ({ open }) => {
    const page = await open(390, { hash: "#/settings" });
    await page.getByTestId("settings").waitFor();
    expect(await page.getByTestId("settings").evaluate(element => { const rect = element.getBoundingClientRect(); return { top: Math.round(rect.top), height: Math.round(rect.height) }; })).toEqual({ top: 0, height: 844 });
    await page.context().close();
  });
}, 180_000);

test("App shell AS-28 the Settings sheet slides up on opening and down on closing; with reduced motion it appears and goes at once", async () => {
  await fixture(true, async ({ open }) => {
    for (const reducedMotion of [false, true]) {
      const page = await open(390, { hash: "#/main", reducedMotion });
      await page.getByTestId("app-menu-button").tap();
      await settle(page);
      await page.getByTestId("nav-settings").tap();
      await page.getByTestId("settings").waitFor();
      const names = await page.getByTestId("settings").evaluate(element => element.getAnimations().flatMap(animation => animation instanceof CSSAnimation ? [animation.animationName] : []));
      expect(names.includes("app-sheet-up")).toBe(!reducedMotion);
      await page.waitForTimeout(600);
      const openTop = (await page.getByTestId("settings").boundingBox())!.y;
      await page.getByTestId("muse-settings-list-close").tap();
      if (!reducedMotion) {
        await page.waitForTimeout(120);
        const closing = await page.locator('dialog[data-testid="settings"]').evaluate(element => ({ closing: element.hasAttribute("data-closing"), top: Math.round(element.getBoundingClientRect().top) }));
        expect(closing.closing).toBe(true);
        expect(closing.top).toBeGreaterThan(openTop + 20);
      }
      await page.waitForTimeout(500);
      expect(await page.locator('dialog[data-testid="settings"]').count()).toBe(0);
      await page.context().close();
    }
  });
}, 120_000);

test("App shell AS-29 dragging the Settings sheet's grip or header down closes it; a short slow drag settles back; Back and Close still work with a tap", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/main" });
    const cdp = await page.context().newCDPSession(page);
    const sheet = page.locator('dialog[data-testid="settings"]');
    const centre = async (selector: string) => { const rect = (await page.locator(selector).first().boundingBox())!; return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }; };
    const drag = async (from: { x: number; y: number }, distance: number, steps: number, pause: number) => {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [from] });
      for (let step = 1; step <= steps; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + distance * step / steps }] });
        if (pause) await page.waitForTimeout(pause);
      }
    };
    const lift = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });

    await openSettingsSheet(page);
    await drag(await centre('[data-testid="settings-grip"]'), 120, 6, 30);
    expect((await sheet.boundingBox())!.y).toBeGreaterThan(60);
    await lift();
    await page.waitForTimeout(600);
    expect(await sheet.count()).toBe(0);

    await openSettingsSheet(page);
    await drag(await centre('[data-testid="settings"] .settings-nav-head h2'), 45, 3, 0);
    await lift();
    await page.waitForTimeout(600);
    expect(await sheet.count()).toBe(0);

    await openSettingsSheet(page);
    const before = (await sheet.boundingBox())!.y;
    await drag(await centre('[data-testid="settings"] .settings-nav-head h2'), 30, 3, 90);
    await page.waitForTimeout(200);
    await lift();
    await page.waitForTimeout(600);
    expect(await sheet.count()).toBe(1);
    expect(Math.round((await sheet.boundingBox())!.y)).toBe(Math.round(before));

    await page.getByTestId("settings-tab-general").tap();
    await page.getByTestId("settings-back").tap();
    await page.getByTestId("muse-settings-list-close").waitFor();
    await page.getByTestId("muse-settings-list-close").tap();
    await page.waitForTimeout(600);
    expect(await sheet.count()).toBe(0);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-29b closing the Settings sheet hands the page back at once: a second Escape doesn't go back further, focus moves straight away, and a second finger doesn't strand a drag", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("app-header").waitFor();
    await page.evaluate(() => { location.hash = "#/main"; });
    await page.waitForTimeout(800);
    await openSettingsSheet(page);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => location.hash)).toBe("#/main");

    await openSettingsSheet(page);
    await page.getByTestId("muse-settings-list-close").tap();
    // Straight away, while the sheet is still sliding: the page takes focus, and keeps it.
    expect(await page.evaluate(() => { const input = document.querySelector<HTMLElement>('[data-testid="composer-input"]')!; input.focus(); return document.activeElement === input; })).toBe(true);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => document.activeElement === document.querySelector('[data-testid="composer-input"]'))).toBe(true);

    await openSettingsSheet(page);
    const sheet = page.locator('dialog[data-testid="settings"]'), top = (await sheet.boundingBox())!.y;
    const grip = (await page.getByTestId("settings-grip").boundingBox())!, x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0 }] });
    for (let step = 1; step <= 4; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + step * 15, id: 0 }] }); await page.waitForTimeout(60); }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y + 60, id: 0 }, { x: 200, y: 500, id: 1 }] });
    await page.waitForTimeout(100);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(800);
    expect(await sheet.count()).toBe(1);
    expect(Math.round((await sheet.boundingBox())!.y)).toBe(Math.round(top));
    await page.context().close();
  });
}, 120_000);

// Round 5 (AS-31–AS-34): Muse's "+" sheet, a long press on a message, and no bump while typing.
const activeTestID = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName ?? null);
const touchAt = async (page: Page, x: number, y: number, hold: number) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(hold);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
const dragBy = async (page: Page, x: number, from: number, to: number) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
  for (let step = 1; step <= 6; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: from + (to - from) * step / 6 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};

test("App shell AS-31/32 on a phone \"+\" opens the kit's bottom sheet (Library tiles, then rows), attached to the bottom edge (decision 0061), and lowers the keyboard; a tap outside, a drag down or Escape closes it and gives the message box its focus back; a choice closes it and opens the file chooser at once; wide screens keep the menu", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true });
    await page.getByTestId("composer-input").waitFor();
    await iphoneInsets(page);
    const sheet = page.getByTestId("plus-sheet"), plus = page.getByTestId("attach");
    const openSheet = async () => { await page.getByTestId("composer-input").focus(); await plus.tap(); await sheet.waitFor(); await page.waitForTimeout(500); };
    await openSheet();
    expect(await activeTestID(page)).not.toBe("composer-input");
    const geometry = await sheet.evaluate(element => {
      const rect = element.getBoundingClientRect(), rows = element.querySelector(".plus-rows")!.getBoundingClientRect();
      return { left: Math.round(rect.left), right: Math.round(innerWidth - rect.right), bottom: Math.round(innerHeight - rect.bottom), radius: getComputedStyle(element).borderTopLeftRadius,
        bottomRadius: getComputedStyle(element).borderBottomLeftRadius, grip: getComputedStyle(element, "::before").width, rowsClearHome: rows.bottom <= innerHeight - 34 };
    });
    // Decision 0061 (S1): edge to edge on the bottom edge, 24 pt top corners and the grip; its rows end above the home indicator.
    expect(geometry).toEqual({ left: 0, right: 0, bottom: 0, radius: "24px", bottomRadius: "0px", grip: "36px", rowsClearHome: true });
    expect(await sheet.locator(".plus-label").innerText()).toBe("Library");
    expect(await sheet.locator(".plus-tile").evaluateAll(list => list.map(element => element.getAttribute("data-testid")))).toEqual(["plus-camera", "plus-photos"]);
    expect(await sheet.locator(".plus-row > span:first-of-type").allInnerTexts()).toEqual(["Add files", "Add videos", "Services", "Model"]);
    // Decision 0062 (P1): the model, named.
    expect(await sheet.locator('[data-testid="plus-model"] .plus-row-detail').innerText()).toBe("gemini-3.8-pro-preview-0925");
    await shot(page, "as31-plus-sheet-390");
    // A tap outside closes it and the message box has its focus back (the keyboard returns).
    await page.touchscreen.tap(195, 160);
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    // So do Escape and a drag down.
    await openSheet();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    await openSheet();
    const top = (await sheet.boundingBox())!.y;
    await dragBy(page, 195, top + 40, top + 240);
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    // A choice closes it and opens the chooser in the same tap; afterwards the file is attached and the message box has its focus back.
    await openSheet();
    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("plus-files").tap();
    const files = await chooser;
    expect(files.isMultiple()).toBe(true);
    await files.setFiles({ name: "packing-list.txt", mimeType: "text/plain", buffer: Buffer.from("Passport, charger") });
    await page.locator(".attachment-chips").getByText("packing-list.txt").waitFor();
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    await openSheet();
    const videos = page.waitForEvent("filechooser");
    await page.getByTestId("plus-videos").tap();
    expect(await (await videos).element().getAttribute("accept")).toBe("video/*");
    await sheet.waitFor({ state: "detached" });
    // Opening (light) each time, the drag that closed it (light), and each choice (selection).
    expect((await calls(page)).haptics.filter(kind => kind === "light" || kind === "selection")).toEqual(["light", "light", "light", "light", "light", "selection", "light", "selection"]);
    await page.context().close();
    // Wide screens keep the menu.
    const wide = await open(1280, { hash: `#/c/${ids.sides[0]}` });
    await wide.getByTestId("attach").click();
    await wide.locator(".attach-menu").waitFor();
    expect(await wide.getByTestId("plus-sheet").count()).toBe(0);
    await wide.context().close();
  });
}, 180_000);

test("App shell AS-33 a long press on a message (a right-click on a desktop) lifts it over the dimmed page, the reactions above and its actions below; a reaction, an action or a tap outside closes it", async () => {
  await fixture(true, async ({ ids, open, api }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true });
    const reply = page.locator(".message-part > .message-text").first(), bubble = page.locator(".turn.user .bubble").first();
    await reply.waitFor(); await bubble.waitFor();
    await page.waitForTimeout(400);
    const layer = page.getByTestId("press-layer");
    const press = async (target: typeof reply) => { const box = (await target.boundingBox())!; await touchAt(page, box.x + Math.min(60, box.width / 2), box.y + Math.min(20, box.height / 2), 700); };
    const geometry = () => page.evaluate(() => {
      const rect = (selector: string) => { const value = document.querySelector(selector)!.getBoundingClientRect(); return { top: value.top, bottom: value.bottom, left: value.left, right: value.right }; };
      return { reactions: rect(".press-reactions"), lift: rect(".press-lift"), menu: rect(".press-menu") };
    });
    await press(reply);
    await layer.waitFor();
    // Lifting the finger that opened it doesn't close it.
    await page.waitForTimeout(400);
    expect(await layer.count()).toBe(1);
    let at = await geometry();
    expect(at.reactions.bottom).toBeLessThanOrEqual(at.lift.top);
    expect(at.menu.top).toBeGreaterThanOrEqual(at.lift.bottom);
    expect(Math.round(at.menu.left)).toBe(Math.round(at.lift.left));
    expect(await page.getByTestId("press-reactions").locator("button").allInnerTexts()).toEqual(["👍", "❤️", "😂", "🎉", "😮", "🙏"]);
    expect((await page.getByTestId("press-menu").locator(".press-item").allInnerTexts()).slice(0, 3)).toEqual(["Reply", "Copy", "Select"]);
    expect(await reply.evaluate(element => element.style.visibility)).toBe("hidden");
    expect((await calls(page)).haptics).toContain("medium");
    await shot(page, "as33-press-reply-390");
    // A reaction is saved and closes it.
    const source = await reply.evaluate(element => element.closest<HTMLElement>(".message-part")!.querySelector<HTMLElement>("[data-message-actions]")!.dataset.messageActions!);
    await page.getByTestId("press-reaction-1").tap();
    await layer.waitFor({ state: "detached" });
    expect(await reply.evaluate(element => element.style.visibility)).toBe("");
    await until(async () => ((await (await api(`/api/conversations/${ids.sides[0]}`)).json()) as { messageActions?: { targets: Record<string, { emoji: string | null }> } })
      .messageActions?.targets[source]?.emoji === "❤️", "the reaction saved");
    // Your own message: the reactions and the menu sit on its right; a tap outside closes it.
    await press(bubble);
    await layer.waitFor();
    at = await geometry();
    expect(Math.round(at.menu.right)).toBe(Math.round(at.lift.right));
    expect(Math.round(at.reactions.right)).toBe(Math.round(at.lift.right));
    await shot(page, "as33-press-mine-390");
    await page.touchscreen.tap(30, 120);
    await layer.waitFor({ state: "detached" });
    // Select shows the text to select, with Copy.
    await press(bubble);
    await page.getByTestId("press-select").tap();
    await page.getByTestId("select-text-dialog").waitFor();
    expect(await page.getByTestId("select-text").innerText()).toBe("Find a birthday gift for Mia");
    await page.keyboard.press("Escape");
    await page.context().close();
    // A desktop: a right-click on a reply opens the same menu; Escape closes it.
    const wide = await open(1280, { hash: `#/c/${ids.sides[0]}` });
    const text = wide.locator(".message-part > .message-text").first();
    await text.waitFor();
    await text.click({ button: "right" });
    await wide.getByTestId("press-layer").waitFor();
    await shot(wide, "as33-press-1280");
    await wide.keyboard.press("Escape");
    await wide.getByTestId("press-layer").waitFor({ state: "detached" });
    await wide.context().close();
  });
  // With the gate off a long press does nothing new.
  await fixture(false, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    const reply = page.locator(".message-part > .message-text").first();
    await reply.waitFor();
    const box = (await reply.boundingBox())!;
    await touchAt(page, box.x + 40, box.y + 12, 700);
    await page.waitForTimeout(300);
    expect(await page.getByTestId("press-layer").count()).toBe(0);
    await page.context().close();
  });
}, 240_000);

test("App shell AS-34 with the keyboard up, a drag past the end of the chat doesn't move the page (no bump); scrolling up still works, and with the keyboard down nothing changes", async () => {
  await fixture(true, async ({ api, open, say }) => {
    const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    for (let turn = 1; turn <= 6; turn++) await say(id, `Long reply ${turn}`);
    const page = await open(390, { hash: `#/c/${id}` });
    await page.getByText("NEWEST LINE").waitFor();
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      const record = window as unknown as { __prevented: boolean[] };
      record.__prevented = [];
      // Read once the event has reached every listener (the guard's is added when the keyboard opens, after this one).
      addEventListener("touchmove", event => { setTimeout(() => record.__prevented.push(event.defaultPrevented)); }, { passive: true });
    });
    const prevented = async () => page.evaluate(() => { const record = window as unknown as { __prevented: boolean[] }; const list = record.__prevented; record.__prevented = []; return list; });
    const scroll = () => page.locator(".chat-stage > .scroller").evaluate(element => ({ top: Math.round(element.scrollTop), end: Math.round(element.scrollHeight - element.clientHeight - element.scrollTop) }));
    const keyboard = (up: boolean) => page.evaluate(up => {
      const view = window.visualViewport!;
      if (up) Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - 336 }); else delete (view as unknown as Record<string, unknown>).height;
      view.dispatchEvent(new Event("resize"));
    }, up);
    await page.getByTestId("composer-input").focus();
    await keyboard(true);
    await page.waitForTimeout(500);
    expect((await scroll()).end).toBeLessThanOrEqual(2);
    // Past the end: stopped there.
    await dragBy(page, 200, 400, 200);
    await page.waitForTimeout(300);
    const atEnd = await prevented();
    expect(atEnd.length).toBeGreaterThan(0);
    expect(atEnd.every(Boolean)).toBe(true);
    expect((await scroll()).end).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => [scrollY, Math.round(window.visualViewport!.offsetTop)])).toEqual([0, 0]);
    // Back up the chat: it scrolls.
    const before = (await scroll()).top;
    await dragBy(page, 200, 200, 400);
    await page.waitForTimeout(400);
    expect((await prevented()).some(Boolean)).toBe(false);
    expect((await scroll()).top).toBeLessThan(before);
    expect(await activeTestID(page)).toBe("composer-input");
    // A slow drag in mid-chat, whose first moves are a pixel or none (as iOS reports them), still scrolls: it's judged once it has moved a few pixels.
    const middle = (await scroll()).top;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 300 }] });
    for (const y of [300, 300, 301, 302, 330, 360, 390]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    expect((await prevented()).some(Boolean)).toBe(false);
    expect((await scroll()).top).toBeLessThan(middle);
    // At the newest message, a finger that first jitters a pixel the wrong way and then drags up the chat still scrolls it (Chromium drops moves inside its
    // touch slop, so the jitter itself is checked in the iPhone journey, where WebKit sends every sample).
    await page.getByTestId("scroll-bottom").tap();
    await page.waitForTimeout(900);
    expect((await scroll()).end).toBeLessThanOrEqual(2);
    const bottom = (await scroll()).top;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 300 }] });
    for (const y of [299, 300, 330, 360, 390]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
    expect((await prevented()).some(Boolean)).toBe(false);
    expect((await scroll()).top).toBeLessThan(bottom);
    // Keyboard down: untouched.
    await keyboard(false);
    await page.getByTestId("composer-input").blur();
    await page.waitForTimeout(400);
    await page.getByTestId("scroll-bottom").tap().catch(() => {});
    await page.waitForTimeout(800);
    await dragBy(page, 200, 400, 200);
    await page.waitForTimeout(300);
    expect((await prevented()).some(Boolean)).toBe(false);
    await page.context().close();
  });
}, 180_000);

test("App shell AS-35f attaching a file shows its name and upload progress, then the attachment; over 1 GiB is refused before it uploads, with the limit named, in English and Chinese; the gate off keeps Uploading…", async () => {
  const { truncate, writeFile } = await import("node:fs/promises");
  const folder = await mkdtemp(join(tmpdir(), "ox-uploads-")), large = join(folder, "Long recording.mov");
  await writeFile(large, "");
  await truncate(large, 1024 ** 3 + 1);
  try {
    for (const shell of [true, false]) await fixture(shell, async ({ ids, open }) => {
      for (const language of shell ? ["en", "zh"] as const : ["en"] as const) {
        const page = await open(390, { hash: `#/c/${ids.sides[language === "zh" ? 1 : 0]}`, language, dark: language === "zh" });
        const uploads: string[] = [];
        page.on("request", request => { if (request.url().includes("/attachments?")) uploads.push(request.method()); });
        await page.getByTestId("composer-input").waitFor();
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: 1024 * 1024 });
        await page.getByTestId("attach-input").setInputFiles({ name: "Screen Recording.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(4 * 1024 * 1024, 7) });
        if (shell) {
          const chip = page.getByTestId("upload-chip");
          await page.waitForFunction(() => {
            const value = Number(document.querySelector('[data-testid="upload-chip"]')?.getAttribute("aria-valuenow"));
            return value >= 20 && value < 100;
          });
          expect(await chip.getAttribute("aria-label")).toBe(language === "zh" ? "正在上传“Screen Recording.mov”" : "Uploading “Screen Recording.mov”");
          expect(await chip.textContent()).toMatch(/^Screen Recording\.mov\d{1,2}%$/);
          expect(await chip.evaluate(element => getComputedStyle(element, "::after").backgroundSize)).toMatch(/^\d+(\.\d+)?% 100%/);
          expect(await page.locator(".attachment-chips .chip.muted").count()).toBe(0);
          await shot(page, `as35-upload-progress-${language}`);
          await page.getByTestId("attachment-chip").filter({ hasText: "Screen Recording.mov" }).waitFor();
          expect(await chip.count()).toBe(0);
          await page.getByTestId("attach-input").setInputFiles(large);
          await page.getByTestId("toast-error").filter({ hasText: language === "zh" ? "文件大小不能超过 1 GiB" : "Files are limited to 1 GiB" }).waitFor();
          await shot(page, `as35-upload-refused-${language}`);
          expect(await chip.count()).toBe(0);
        } else {
          await page.locator(".attachment-chips .chip.muted").filter({ hasText: "Uploading…" }).waitFor();
          expect(await page.getByTestId("upload-chip").count()).toBe(0);
          await page.getByTestId("attachment-chip").filter({ hasText: "Screen Recording.mov" }).waitFor();
        }
        expect(uploads).toEqual(["POST"]);
        await page.context().close();
      }
    });
  } finally { await rm(folder, { recursive: true, force: true }); }
}, 180_000);

test("App shell AS-36 in the iPhone app (build 9) the \"+\" sheet's choices open the app's own pickers, not a file chooser; picked files upload from the app with progress and attach; too big is refused and let go; no camera says so", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true, nativeFiles: true });
    await page.getByTestId("composer-input").waitFor();
    const sheet = page.getByTestId("plus-sheet");
    const choose = async (testID: string) => {
      await page.getByTestId("composer-input").focus(); await page.getByTestId("attach").tap(); await sheet.waitFor(); await page.getByTestId(testID).tap();
      await sheet.waitFor({ state: "detached" });
    };
    let choosers = 0;
    page.on("filechooser", () => { choosers++; });
    await page.evaluate(() => (window as unknown as { __picks: unknown[] }).__picks.push(
      [{ id: "p1", name: "IMG_0001.jpg", size: 2_048, type: "image/jpeg", text: "a photo" }, { id: "p2", name: "Recording.mov", size: 1024 ** 3 + 1, type: "video/quicktime" }]));
    await choose("plus-photos");
    const progress = page.getByTestId("upload-chip");
    await progress.waitFor();
    expect(await progress.innerText()).toContain("IMG_0001.jpg");
    await page.locator(".attachment-chips").getByText("IMG_0001.jpg").waitFor();
    await progress.waitFor({ state: "detached" });
    expect(await page.getByText("Files are limited to 1 GiB").count()).toBeGreaterThan(0);
    let native = await calls(page);
    expect([native.picks, native.uploads, native.discards]).toEqual([["photos"], ["p1"], ["p2"]]);
    expect(await activeTestID(page)).toBe("composer-input");
    // Add videos and Add files ask for their own kinds; a camera this device lacks says so.
    // No camera: WebKit turns an app's bare nil reply into undefined; null and undefined both say so.
    await page.evaluate(() => (window as unknown as { __picks: unknown[] }).__picks.push([], [], undefined));
    await choose("plus-videos");
    await choose("plus-files");
    await choose("plus-camera");
    await page.getByText("The camera isn't available on this device.").waitFor();
    native = await calls(page);
    expect(native.picks).toEqual(["photos", "videos", "files", "camera"]);
    expect(choosers).toBe(0);
    await page.context().close();
  });
}, 120_000);

// Decision 0061: the overlay kit and the chat rules (plans/personal-agent/app-shell-interaction-rules.md in the business repo).
const twoModels = (host: Host, modelBase: string) => host.setCustomProvider({ name: "Fixture", baseUrl: modelBase, models: ["gemini-3.8-pro-preview-0925", "fixture-small"], images: true });
const kitShape = (page: Page, testID: string) => page.getByTestId(testID).evaluate(element => {
  const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
  return { kit: element.getAttribute("data-kit"), left: Math.round(rect.left), right: Math.round(innerWidth - rect.right), bottom: Math.round(innerHeight - rect.bottom),
    radius: style.borderTopLeftRadius, grip: getComputedStyle(element, "::before").width, dim: getComputedStyle(element, "::backdrop").backgroundColor };
});
const sheetShape = { kit: "sheet", left: 0, right: 0, bottom: 0, radius: "24px", grip: "36px", dim: "rgba(0, 0, 0, 0.32)" };

test("App shell AS-38/39/40/50 on a phone every sheet is the kit's: on the bottom edge, full width, 24 pt corners, the grip and one dim; the dim, a drag, Escape or a choice closes it and a tap on the dim reaches nothing; the keyboard is down while a sheet or menu is open and comes back after closing without a choice or a choice that goes on typing", async () => {
  await fixture(true, async ({ ids, open, host, modelBase, api }) => {
    await twoModels(host, modelBase);
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true });
    const box = page.getByTestId("composer-input"), sheet = page.getByTestId("plus-model-sheet");
    await box.waitFor();
    await iphoneInsets(page);
    // Decision 0062 (P1): the model sheet opens from "+" › Model, which names the current model.
    const openSheet = async () => {
      await box.focus(); await page.getByTestId("attach").tap(); await page.getByTestId("plus-sheet").waitFor();
      await page.getByTestId("plus-model").tap(); await sheet.waitFor(); await settle(page);
    };
    expect(await page.locator('[data-testid="model-picker"], [data-testid="conversation-menu"]').count()).toBe(0);

    // S1–S3 and K6: the model sheet, with the keyboard down while it's open.
    await openSheet();
    expect(await kitShape(page, "plus-model-sheet")).toEqual(sheetShape);
    expect(await activeTestID(page)).not.toBe("composer-input");
    expect(await sheet.locator(".kit-row").allInnerTexts()).toEqual(["gemini-3.8-pro-preview-0925", "fixture-small"]);
    expect(await sheet.locator(".kit-row[aria-pressed=true]").innerText()).toBe("gemini-3.8-pro-preview-0925");
    await shot(page, "as38-model-sheet-390");
    // S5, K7: a tap on the dim over the header's ≡ closes the sheet, opens nothing, and the message box has its focus back.
    const menuButton = (await page.getByTestId("app-menu-button").boundingBox())!;
    await page.touchscreen.tap(menuButton.x + menuButton.width / 2, menuButton.y + menuButton.height / 2);
    await sheet.waitFor({ state: "detached" });
    expect(await drawer(page)).not.toBe("open");
    expect(await activeTestID(page)).toBe("composer-input");
    // S4: a drag down from the grip's strip, and Escape, close it too.
    await openSheet();
    const top = (await sheet.boundingBox())!.y;
    await dragBy(page, 195, top + 10, top + 220);
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    await openSheet();
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    // K8: choosing a model goes on with typing: the sheet closes, "+" names it, the Host has it, and the message box has its focus back.
    await openSheet();
    await sheet.locator('[data-testid$="-fixture-small"]').tap();
    await sheet.waitFor({ state: "detached" });
    expect(await activeTestID(page)).toBe("composer-input");
    expect(((await (await api(`/api/conversations/${ids.sides[0]}`)).json()) as { summary: { model: { modelId: string } } }).summary.model.modelId).toBe("fixture-small");
    await page.getByTestId("attach").tap();
    await page.getByTestId("plus-model").locator(".plus-row-detail").filter({ hasText: "fixture-small" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
    // Haptics: light as each sheet opens and for the drag that closed one, a selection for each choice ("+" › Model, then the model).
    const opening = ["light", "selection", "light"];
    expect((await calls(page)).haptics.filter(kind => kind === "light" || kind === "selection"))
      .toEqual([...opening, ...opening, "light", ...opening, ...opening, "selection", "light"]);

    // M1–M3 for a menu (Feed's ⋯): a tap outside closes it and passes nothing on; a drag outside closes it and the next tap still works; Escape closes it.
    await page.evaluate(() => { location.hash = "#/feed"; });
    await page.getByTestId("discovery-menu").tap();
    await page.getByTestId("menu").waitFor();
    expect(await page.getByTestId("menu").getAttribute("data-kit")).toBe("menu");
    await page.touchscreen.tap(195, 600);
    await page.getByTestId("menu").waitFor({ state: "detached" });
    expect(await page.evaluate(() => location.hash)).toBe("#/feed");
    await page.getByTestId("discovery-menu").tap();
    await page.getByTestId("menu").waitFor();
    await dragBy(page, 195, 500, 300);
    await page.getByTestId("menu").waitFor({ state: "detached" });
    await page.getByTestId("discovery-menu").tap();
    await page.getByTestId("menu").waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("menu").waitFor({ state: "detached" });
    // D: the side chat menu's Rename is the kit's dialog, with its field focused.
    await page.evaluate(next => { location.hash = next; }, `#/c/${ids.sides[0]}`);
    await page.getByTestId("app-menu-button").tap();
    await until(async () => await drawer(page) === "open", "the sidebar");
    // The bar floats over the end of the list (since 0063 Side chats start lower); the row is scrolled clear of it first.
    await page.getByTestId(`conversation-${ids.sides[1]}`).evaluate(element => element.scrollIntoView({ block: "center" }));
    await settle(page);
    const chatRow = (await page.getByTestId(`conversation-${ids.sides[1]}`).boundingBox())!;
    await touchAt(page, chatRow.x + 60, chatRow.y + chatRow.height / 2, 700);
    await page.getByTestId("chat-rename").tap();
    const rename = page.getByTestId("dialog");
    await rename.waitFor();
    expect(await rename.getAttribute("data-kit")).toBe("dialog");
    expect(await activeTestID(page)).toBe("dialog-input");
    await page.getByTestId("dialog-cancel").tap();
    await rename.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");

    // AS-50: the "+" sheet, Settings, the agent sheet and a page's dialog are the kit's too.
    await box.focus();
    await page.getByTestId("attach").tap();
    await page.getByTestId("plus-sheet").waitFor();
    await settle(page);
    expect(await kitShape(page, "plus-sheet")).toEqual(sheetShape);
    await page.keyboard.press("Escape");
    await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
    await page.getByTestId("agent-presence-avatar").tap();
    await page.getByTestId("muse-agent").waitFor();
    expect(await page.getByTestId("muse-agent").getAttribute("data-kit")).toBe("sheet");
    await page.keyboard.press("Escape");
    await page.getByTestId("muse-agent").waitFor({ state: "detached" });
    // D2: a page's question (Goals › Something else) is the kit's centred dialog over the same dim, 16 pt or more from the sides.
    await page.evaluate(() => { location.hash = "#/goals"; });
    await page.getByTestId("goal-create-else").tap();
    const question = page.getByTestId("goal-create-dialog");
    await question.waitFor();
    await settle(page);
    expect(await question.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { kit: element.getAttribute("data-kit"), centred: Math.abs(rect.left - (innerWidth - rect.right)) <= 1, margin: rect.left >= 16, dim: getComputedStyle(element, "::backdrop").backgroundColor };
    })).toEqual({ kit: "dialog", centred: true, margin: true, dim: "rgba(0, 0, 0, 0.32)" });
    await shot(page, "as50-goal-question-390");
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "detached" });
    await page.evaluate(() => { location.hash = "#/settings"; });
    await page.getByTestId("settings").waitFor();
    expect(await page.getByTestId("settings").getAttribute("data-kit")).toBe("sheet");
    expect(await page.getByTestId("settings").evaluate(element => getComputedStyle(element, "::backdrop").backgroundColor)).toBe("rgba(0, 0, 0, 0.32)");
    await page.context().close();

    // Chinese, dark: the same shape, the dim a shade deeper.
    const dark = await open(390, { hash: `#/c/${ids.sides[0]}`, language: "zh", dark: true });
    await iphoneInsets(dark);
    await dark.getByTestId("attach").tap();
    await dark.getByTestId("plus-model").tap();
    await dark.getByTestId("plus-model-sheet").waitFor();
    await settle(dark);
    expect(await kitShape(dark, "plus-model-sheet")).toEqual({ ...sheetShape, dim: "rgba(0, 0, 0, 0.5)" });
    expect(await dark.getByTestId("plus-model-sheet").locator(".kit-sheet-title").innerText()).toBe("模型");
    await shot(dark, "as38-model-sheet-390-zh-dark");
    await dark.context().close();
  });
}, 240_000);

test("App shell AS-41/42/54/55 the model is chosen from \"+\": on a phone \"+\" › Model opens the sheet, which while a reply runs still opens, says why, and can't be chosen; with a mouse it's a menu of the models; the header has no chip or ⋯", async () => {
  await fixture(true, async ({ api, ids, open, host, modelBase }) => {
    await twoModels(host, modelBase);
    const page = await open(390, { hash: `#/c/${ids.sides[1]}` });
    const box = page.getByTestId("composer-input"), sheet = page.getByTestId("plus-model-sheet");
    await box.waitFor();
    expect(await page.locator('[data-testid="model-picker"], [data-testid="conversation-menu"]').count()).toBe(0);
    const openModel = async () => { await page.getByTestId("attach").tap(); await page.getByTestId("plus-sheet").waitFor(); await page.getByTestId("plus-model").tap(); await sheet.waitFor(); };
    // P1: "+" names the current model.
    await page.getByTestId("attach").tap();
    expect([await page.getByTestId("plus-model").locator("span").first().innerText(), await page.getByTestId("plus-model").locator(".plus-row-detail").innerText()])
      .toEqual(["Model", "gemini-3.8-pro-preview-0925"]);
    await shot(page, "as54-plus-model-390");
    await page.keyboard.press("Escape");
    await page.getByTestId("plus-sheet").waitFor({ state: "detached" });
    await box.fill("Slow task 6");
    await page.getByTestId("send").tap();
    await page.locator('[data-testid="send"][data-state="stop"]').waitFor();
    const patches: string[] = [];
    page.on("request", request => { if (request.method() === "PATCH") patches.push(request.url()); });
    await openModel();
    await settle(page);
    expect(await page.getByTestId("plus-model-sheet-note").innerText()).toBe("You can change the model when this reply finishes.");
    expect(await sheet.locator(".kit-row:disabled").count()).toBe(2);
    await shot(page, "as42-model-sheet-busy-390");
    await sheet.locator('[data-testid$="-fixture-small"]').click({ force: true });
    await page.waitForTimeout(300);
    expect([await sheet.isVisible(), patches]).toEqual([true, []]);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    // Once the reply is in, the same sheet has no note and its rows work.
    await page.locator('[data-testid="send"][data-state="send"]').waitFor({ state: "attached", timeout: 15_000 });
    await openModel();
    expect(await page.getByTestId("plus-model-sheet-note").count()).toBe(0);
    expect(await sheet.locator(".kit-row:disabled").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.context().close();

    // AS-55: with a mouse, "+" › Model is a menu of the models with the current one ticked.
    const wide = await open(1280, { hash: `#/c/${ids.sides[1]}` });
    await wide.getByTestId("composer-input").waitFor();
    expect(await wide.locator('[data-testid="model-picker"], [data-testid="conversation-menu"]').count()).toBe(0);
    await wide.getByTestId("attach").click();
    expect(await wide.getByTestId("attach-model").innerText()).toBe("Model · gemini-3.8-pro-preview-0925");
    await wide.getByTestId("attach-model").click();
    const models = wide.getByTestId("menu");
    await models.waitFor();
    expect(await models.locator(".menu-item").allInnerTexts()).toEqual(["gemini-3.8-pro-preview-0925", "fixture-small"]);
    expect(await models.locator('.menu-item[aria-checked="true"]').innerText()).toBe("gemini-3.8-pro-preview-0925");
    await models.locator('[data-testid$="-fixture-small"]').click();
    await until(async () => ((await (await api(`/api/conversations/${ids.sides[1]}`)).json()) as { summary: { model: { modelId: string } } }).summary.model.modelId === "fixture-small",
      "the chat's model on the Host");
    await wide.context().close();
  });
}, 120_000);

test("App shell AS-43/48 the reconnecting pill's text is centred, and a toast floats above the message box and tab bar without moving them", async () => {
  await fixture(true, async ({ ids, open }) => {
    for (const language of ["en", "zh"] as const) {
      const page = await open(language === "zh" ? 320 : 390, { hash: `#/c/${ids.sides[0]}`, language });
      const box = page.getByTestId("composer-input");
      await box.waitFor();
      const places = () => page.evaluate(() => [".composer-wrap > .composer", ".app-tabbar"].map(selector => Math.round(document.querySelector(selector)!.getBoundingClientRect().top)));
      const before = await places();
      // T1: a toast (copying a reply from its long-press menu) floats above both.
      const reply = page.locator(".message-part > .message-text").first();
      await reply.waitFor();
      await page.waitForTimeout(400);
      const replyBox = (await reply.boundingBox())!;
      await touchAt(page, replyBox.x + Math.min(60, replyBox.width / 2), replyBox.y + Math.min(20, replyBox.height / 2), 700);
      await page.getByTestId("press-copy").tap();
      const toast = page.locator("body > .toasts > *").first();
      await toast.waitFor();
      await settle(page);
      expect(await places()).toEqual(before);
      expect((await toast.boundingBox())!.y + (await toast.boundingBox())!.height).toBeLessThanOrEqual(Math.min(...before) - 4);
      await shot(page, `as48-toast-${language}`);
      // T2: the pill (decision 0064: the one connection pill took the banner's place).
      await page.context().setOffline(true);
      await page.evaluate(() => dispatchEvent(new Event("offline")));
      const pill = page.getByTestId("connection-pill");
      await pill.waitFor();
      const layout = await pill.evaluate(element => {
        const rect = element.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect(), chip = document.querySelector('[data-testid="app-menu-button"]')!.getBoundingClientRect();
        return { align: getComputedStyle(element).textAlign, centred: Math.abs(rect.left - (innerWidth - rect.right)) <= 1, textCentred: Math.abs((text.left - rect.left) - (rect.right - text.right)) <= 2,
          oneLine: rect.height <= 44, belowHeader: rect.top >= chip.bottom };
      });
      expect(layout).toEqual({ align: "center", centred: true, textCentred: true, oneLine: true, belowHeader: true });
      await shot(page, `as43-pill-${language}`);
      // Side chats opened over the chat: the pill goes aside with the main column, off the drawer's tabs; closed again, it's back in the middle.
      await openSidebar(page);
      expect(await pill.evaluate(element => element.getBoundingClientRect().left >= document.querySelector(".app-sidebar")!.getBoundingClientRect().right - 1)).toBe(true);
      await shot(page, `as43-pill-drawer-${language}`);
      await page.keyboard.press("Escape");
      await until(async () => await drawer(page) === "closed", "Esc to close the sidebar");
      await settle(page);
      expect(await pill.evaluate(element => { const rect = element.getBoundingClientRect(); return Math.abs(rect.left - (innerWidth - rect.right)) <= 1; })).toBe(true);
      await page.context().setOffline(false);
      await page.context().close();
    }
  });
}, 120_000);

test("App shell AS-44/45/46/47 the chat has no blank space to scroll into; a long reply is followed until the question reaches the top; scrolled up, a reply doesn't move the list; ↓ keeps the keyboard; a tap on the list puts the keyboard away and a drag doesn't", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[2]}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await iphoneInsets(page);
    const send = async (text: string) => { await box.fill(text); await page.getByTestId("send").tap(); };
    const idle = () => page.locator('[data-testid="send"][data-state="send"], [data-testid="send"][hidden]').first().waitFor({ state: "attached", timeout: 15_000 });
    // How far the list can scroll past its newest message: the gap between the last thing in it and the message box, scrolled to the end.
    const blank = () => page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, transcript = scroller.firstElementChild as HTMLElement;
      scroller.scrollTop = scroller.scrollHeight;
      const last = [...transcript.children].filter(child => (child as HTMLElement).offsetHeight > 0 && !child.classList.contains("turn-spacer")).at(-1)!;
      const composer = document.querySelector(".composer-wrap > .composer")!.getBoundingClientRect();
      return { gap: Math.round(composer.top - last.getBoundingClientRect().bottom), spacer: (transcript.querySelector(".turn-spacer") as HTMLElement | null)?.offsetHeight ?? 0 };
    });
    // L1, L3: while it thinks and after the answer, the newest message stops just above the box.
    await send("Slow task");
    await page.getByTestId("working").waitFor();
    await settle(page);
    let measured = await blank();
    expect(measured.spacer).toBe(0);
    expect(measured.gap).toBeGreaterThanOrEqual(0);
    expect(measured.gap).toBeLessThanOrEqual(32);
    await shot(page, "as44-thinking-390");
    await idle();
    await settle(page);
    measured = await blank();
    expect([measured.spacer, measured.gap >= 0 && measured.gap <= 32]).toEqual([0, true]);
    // L5: a long reply is followed until the question reaches the top, then the list stops there and ↓ shows; ↓ goes to the end.
    await send("Long reply 7 x40");
    await page.getByText("Reply 7.", { exact: false }).waitFor();
    await idle();
    await settle(page);
    const question = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, bubbles = scroller.querySelectorAll('[data-testid="user-message"]');
      const top = bubbles[bubbles.length - 1]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      return { top: Math.round(top), atEnd: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2 };
    });
    expect(question.atEnd).toBe(false);
    expect(question.top).toBeGreaterThan(40);
    expect(question.top).toBeLessThan(200);
    await page.getByTestId("scroll-bottom").and(page.locator(".visible")).waitFor();
    await shot(page, "as45-long-reply-390");
    // L6: scrolled up, a reply arriving doesn't move the list.
    await send("Slow task");
    await page.waitForTimeout(700);
    await page.evaluate(() => { document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop = 0; });
    await idle();
    await settle(page);
    expect(await page.evaluate(() => document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop)).toBe(0);
    // L8: ↓ with the message box focused goes to the newest message and keeps the focus (the keyboard).
    await box.focus();
    await page.getByTestId("scroll-bottom").tap();
    await page.waitForFunction(() => { const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!; return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2; });
    expect(await activeTestID(page)).toBe("composer-input");
    // K3: a drag on the list keeps the keyboard; K4: a tap on it puts it away.
    await dragBy(page, 195, 500, 300);
    expect(await activeTestID(page)).toBe("composer-input");
    // As on the iPhone, where a tap on text doesn't take the focus from a field (Chromium's own blur is held back), only OpenOx puts the keyboard away.
    await page.evaluate(() => document.addEventListener("mousedown", event => event.preventDefault(), { capture: true }));
    const bubble = (await page.locator('[data-testid="user-message"]').last().boundingBox())!;
    await page.touchscreen.tap(30, bubble.y + bubble.height / 2);
    expect(await activeTestID(page)).not.toBe("composer-input");
    await page.context().close();
  });
}, 180_000);

test("App shell AS-46b a reply that arrives while the list is still moving to the newest message is followed to its end, and the keyboard rising then keeps the newest message above the box", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.main}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    for (let turn = 0; turn < 3; turn++) {
      // Far up the chat, so the move to the newest message is long; the reply comes back at once and lands while it's moving.
      await page.evaluate(() => { document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop = 0; });
      await box.fill(`Quick question ${turn}`);
      await page.getByTestId("send").tap();
      await page.locator('[data-testid="send"][data-state="send"]').waitFor({ state: "attached", timeout: 15_000 });
      await settle(page);
      const state = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
        return { end: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) };
      });
      expect(state.end).toBeLessThanOrEqual(2);
      // K1: the keyboard rises; the newest message stays just above the box.
      await box.focus();
      await page.evaluate(() => {
        const view = window.visualViewport!;
        Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - 336 });
        view.dispatchEvent(new Event("resize"));
      });
      await page.waitForTimeout(500);
      const up = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, transcript = scroller.firstElementChild as HTMLElement;
        const last = [...transcript.children].filter(child => (child as HTMLElement).offsetHeight > 0 && !child.classList.contains("turn-spacer")).at(-1)!;
        return { end: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop), newest: Math.round(last.getBoundingClientRect().bottom),
          box: Math.round(document.querySelector(".composer-wrap > .composer")!.getBoundingClientRect().top) };
      });
      expect(up.end).toBeLessThanOrEqual(2);
      expect(up.newest).toBeLessThanOrEqual(up.box);
      await page.evaluate(() => { delete (window.visualViewport as unknown as Record<string, unknown>).height; window.visualViewport!.dispatchEvent(new Event("resize")); });
      await box.blur();
      await page.waitForTimeout(300);
    }
    await page.context().close();
  });
}, 120_000);


test("App shell AS-45s a reply streaming in is followed until the question reaches the top, then the list stops there", async () => {
  await fixture(true, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[1]}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await box.fill("Stream reply please");
    await page.getByTestId("send").tap();
    // Mid-stream: the list has moved with the reply (the question is no longer where it was sent, above the box).
    await page.getByText("Streamed sentence 12", { exact: false }).waitFor({ timeout: 15_000 });
    const where = () => page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, bubbles = scroller.querySelectorAll('[data-testid="user-message"]');
      return { question: Math.round(bubbles[bubbles.length - 1]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top),
        box: Math.round(document.querySelector(".composer-wrap > .composer")!.getBoundingClientRect().top), end: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) };
    });
    const middle = await where();
    expect(middle.question).toBeLessThan(middle.box - 200);
    await page.getByText("STREAM END", { exact: false }).waitFor({ timeout: 15_000 });
    await page.locator('[data-testid="send"][data-state="send"]').waitFor({ state: "attached", timeout: 15_000 });
    await settle(page);
    const done = await where();
    expect(done.question).toBeGreaterThan(40);
    expect(done.question).toBeLessThan(200);
    expect(done.end).toBeGreaterThan(48);
    // Scrolled far up first (the list is the person's): a send still takes it to the newest message, and the reply streaming in while it's on its way there is
    // followed too, until the question reaches the top.
    await page.evaluate(() => { document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop = 0; });
    await page.waitForTimeout(300);
    await box.fill("Stream reply again");
    await page.getByTestId("send").tap();
    await page.waitForFunction(() => document.body.innerText.split("STREAM END").length > 2, undefined, { timeout: 15_000 });
    await page.locator('[data-testid="send"][data-state="send"]').waitFor({ state: "attached", timeout: 15_000 });
    await settle(page);
    const again = await where();
    expect(again.question).toBeGreaterThan(40);
    expect(again.question).toBeLessThan(200);
    // L8: ↓ while a reply is still streaming in goes to its end and follows it from there (no stop at the question).
    const jump = page.getByTestId("scroll-bottom").and(page.locator(".visible"));
    await box.fill("Stream reply 100ms");
    await page.getByTestId("send").tap();
    await jump.waitFor({ state: "detached" });
    await jump.waitFor({ timeout: 20_000 });
    await page.getByTestId("scroll-bottom").tap();
    await page.waitForTimeout(1_000);
    const caught = await where();
    await page.waitForTimeout(1_000);
    const following = await where();
    // (Still streaming when measured: only the two earlier replies had ended.)
    expect(await page.evaluate(() => document.body.innerText.split("STREAM END").length)).toBe(3);
    expect([caught.end, following.end].every(end => end <= 48)).toBe(true);
    await page.context().close();
  });
}, 150_000);

test("App shell AS-45t a view asked for before the Host had the message (a refresh still on its way as the person sends) doesn't end the stop at the question", async () => {
  await fixture(true, async ({ ids, open, api }) => {
    const chat = ids.sides[1]!;
    const page = await open(390, { hash: `#/c/${chat}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await page.getByTestId("user-message").first().waitFor();
    // The chat's next view is asked for before the send and comes back late, mid-reply, saying the chat isn't busy (as it was when asked).
    let hold = false, asked: () => void = () => {};
    const askedFor = new Promise<void>(resolve => { asked = resolve; });
    await page.route(url => url.pathname === `/api/conversations/${chat}`, async route => {
      if (!hold || route.request().method() !== "GET") { await route.continue(); return; }
      hold = false;
      const response = await route.fetch();
      asked();
      await new Promise(resolve => setTimeout(resolve, 600));
      await route.fulfill({ response });
    });
    // Another device renames the chat, so this one asks for it again.
    hold = true;
    expect((await api(`/api/conversations/${chat}`, "PATCH", { title: "Running shoes again" })).status).toBe(200);
    await askedFor;
    await box.fill("Stream reply please");
    await page.getByTestId("send").tap();
    await page.getByText("STREAM END", { exact: false }).waitFor({ timeout: 15_000 });
    await page.locator('[data-testid="send"][data-state="send"]').waitFor({ state: "attached", timeout: 15_000 });
    await settle(page);
    const question = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, bubbles = scroller.querySelectorAll('[data-testid="user-message"]');
      return Math.round(bubbles[bubbles.length - 1]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
    });
    expect(question).toBeGreaterThan(40);
    expect(question).toBeLessThan(200);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-46d while a reply streams in, the list stays where the person puts it: under a resting finger, after a drag up in small steps, after a short scroll by the scroll bar or keys, and after small wheel steps; back at the newest message it follows again", async () => {
  await fixture(true, async ({ ids, open, say }) => {
    // A chat taller than the window: long answers, then short ones.
    for (let turn = 1; turn <= 4; turn++) await say(ids.main, `Long reply ${turn} x12`);
    for (let turn = 1; turn <= 10; turn++) await say(ids.main, `Long reply ${turn} x1`);
    const where = (page: Page) => page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
      return { top: Math.round(scroller.scrollTop), away: Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop) };
    });
    // The person scrolls back to the end (with the scroll bar, say).
    const toEnd = (page: Page) => page.evaluate(() => { const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!; scroller.scrollTop = scroller.scrollHeight; });
    const streaming = async (page: Page, send: () => Promise<void>) => {
      const box = page.getByTestId("composer-input");
      await box.waitFor();
      await box.fill("Stream reply slow");
      await send();
      await page.getByText("Streamed sentence 2 ", { exact: false }).waitFor({ timeout: 15_000 });
      // The list follows the reply.
      await page.waitForFunction(() => { const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
        return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4; }, undefined, { timeout: 5_000 });
    };

    // A phone.
    const phone = await open(390, { hash: `#/c/${ids.main}` });
    // L9: at the newest message of a long chat, turning the phone and back keeps the newest message there (the list reflows, and the browser moves it to keep
    // what's on screen in place; that isn't the person scrolling).
    await phone.getByTestId("composer-input").waitFor();
    await phone.waitForTimeout(600);
    for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(size);
      await phone.waitForTimeout(600);
      expect((await where(phone)).away).toBeLessThanOrEqual(2);
    }
    // L10: reading older messages, turning the phone and back keeps the place: a message read near the top stays there (the long answers above it reflow).
    const offset = () => phone.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, kids = scroller.querySelectorAll(".transcript > .turn");
      return Math.round(kids[kids.length - 12]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
    });
    await phone.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, kids = scroller.querySelectorAll(".transcript > .turn");
      scroller.scrollTop += kids[kids.length - 12]!.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
    });
    await phone.waitForTimeout(300);
    const reading = await offset();
    expect([reading, (await where(phone)).away > 48]).toEqual([40, true]);
    for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await phone.setViewportSize(size);
      await phone.waitForTimeout(600);
      expect(Math.abs(await offset() - reading)).toBeLessThanOrEqual(24);
    }
    // K5, L9: the keyboard going down at the newest message makes the list taller and the browser pulls it back; a redraw that adds to the chat before that
    // move's own scroll event comes still keeps the newest message above the box (it isn't the person scrolling).
    await toEnd(phone);
    const typing = phone.getByTestId("composer-input");
    await typing.focus();
    await phone.evaluate(() => { const view = window.visualViewport!; Object.defineProperty(view, "height", { configurable: true, get: () => innerHeight - 336 }); view.dispatchEvent(new Event("resize")); });
    await phone.waitForTimeout(500);
    expect((await where(phone)).away).toBeLessThanOrEqual(2);
    const lowered = await phone.evaluate(() => {
      document.documentElement.style.removeProperty("--app-height");
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
      void scroller.scrollTop;
      const extra = Object.assign(document.createElement("div"), { className: "test-growth" });
      extra.style.height = "60px";
      scroller.querySelector(".transcript")!.append(extra);
      document.dispatchEvent(new Event("content-change"));
      const away = Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
      extra.remove();
      return away;
    });
    await phone.evaluate(() => { delete (window.visualViewport as unknown as Record<string, unknown>).height; window.visualViewport!.dispatchEvent(new Event("resize")); });
    await typing.blur();
    await phone.waitForTimeout(400);
    expect(lowered).toBeLessThanOrEqual(2);
    await streaming(phone, () => phone.getByTestId("send").tap());
    const cdp = await phone.context().newCDPSession(phone);
    // A finger resting on the list (short of a long press, and clear of the sidebar's edge strip): the list doesn't move under it, though the reply grows.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 24, y: 360 }] });
    const rest = await where(phone);
    await phone.waitForTimeout(400);
    const rested = await where(phone);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(Math.abs(rested.top - rest.top)).toBeLessThanOrEqual(1);
    expect(rested.away).toBeGreaterThan(rest.away);
    // Back at the newest message, the list follows the reply again.
    await toEnd(phone);
    await phone.waitForTimeout(600);
    expect((await where(phone)).away).toBeLessThanOrEqual(48);
    // With only a finger, a move up without one isn't the person's (the iPhone reports earlier positions after OpenOx moves the list): the list keeps following.
    await phone.evaluate(() => { document.querySelector<HTMLElement>(".chat-stage > .scroller")!.scrollTop -= 30; });
    await phone.waitForTimeout(600);
    expect((await where(phone)).away).toBeLessThanOrEqual(48);
    // A quick flick up: the finger lifts at once and the list moves on after it; that's the person's, and isn't undone.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 24, y: 300 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 24, y: 360 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 24, y: 480 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await phone.waitForTimeout(700);
    const flicked = await where(phone);
    await phone.waitForTimeout(500);
    expect(flicked.away).toBeGreaterThan(100);
    expect(Math.abs((await where(phone)).top - flicked.top)).toBeLessThanOrEqual(4);
    await toEnd(phone);
    await phone.waitForTimeout(600);
    expect((await where(phone)).away).toBeLessThanOrEqual(48);
    // A drag up, 12 points at a time; the finger rests, then lets go: the list stays where it was left as the reply goes on.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 24, y: 300 }] });
    for (let step = 1; step <= 25; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 24, y: 300 + step * 12 }] }); await phone.waitForTimeout(16); }
    await phone.waitForTimeout(300);
    const held = await where(phone);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await phone.waitForTimeout(400);
    expect(held.away).toBeGreaterThan(150);
    expect(Math.abs((await where(phone)).top - held.top)).toBeLessThanOrEqual(2);
    await phone.getByText("STREAM END", { exact: false }).waitFor({ timeout: 20_000 });
    await settle(phone);
    expect(Math.abs((await where(phone)).top - held.top)).toBeLessThanOrEqual(2);
    await phone.context().close();

    // A wide window, with no touch.
    const wide = await open(1280, { hash: `#/c/${ids.main}` });
    await streaming(wide, () => wide.getByTestId("composer-input").press("Enter"));
    // 30 points up with the scroll bar or keys (within the "about two lines" the list allows itself) aren't undone by the reply's next words.
    const moved = await wide.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!, from = scroller.scrollTop;
      scroller.scrollBy(0, -30);
      return { by: Math.round(from - scroller.scrollTop), top: Math.round(scroller.scrollTop) };
    });
    await wide.waitForTimeout(500);
    const after = await where(wide);
    expect(moved.by).toBe(30);
    // (A line growing under it can shift the list a point or two; going back to the end would be 30 or more.)
    expect(Math.abs(after.top - moved.top)).toBeLessThanOrEqual(4);
    expect(after.away).toBeGreaterThan(30);
    // The same move with a redraw before its own scroll event comes (a diagram finishing at that moment): still the person's.
    await toEnd(wide);
    await wide.waitForTimeout(400);
    const raced = await wide.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
      scroller.scrollBy(0, -30);
      document.dispatchEvent(new Event("content-change"));
      return Math.round(scroller.scrollTop);
    });
    await wide.waitForTimeout(500);
    expect(Math.abs((await where(wide)).top - raced)).toBeLessThanOrEqual(4);
    // Back at the newest message it follows again; wheel steps of 12 points up aren't undone either.
    await toEnd(wide);
    await wide.waitForTimeout(400);
    expect((await where(wide)).away).toBeLessThanOrEqual(48);
    const area = (await wide.locator(".chat-stage > .scroller").boundingBox())!;
    await wide.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    for (let step = 0; step < 25; step++) { await wide.mouse.wheel(0, -12); await wide.waitForTimeout(16); }
    await wide.waitForTimeout(300);
    const wheeled = await where(wide);
    await wide.waitForTimeout(500);
    expect(wheeled.away).toBeGreaterThan(150);
    expect(Math.abs((await where(wide)).top - wheeled.top)).toBeLessThanOrEqual(4);
    // Wheeled back down to the end, it follows the reply again.
    await wide.mouse.wheel(0, 5_000);
    await wide.waitForTimeout(500);
    expect((await where(wide)).away).toBeLessThanOrEqual(48);
    await wide.getByText("STREAM END", { exact: false }).waitFor({ timeout: 20_000 });
    await wide.context().close();
  });
}, 150_000);

test("App shell AS-46c on a wide window a wheel scroll up right after sending isn't undone when the reply arrives", async () => {
  await fixture(true, async ({ ids, open, say }) => {
    // A chat taller than the window.
    for (let turn = 1; turn <= 4; turn++) await say(ids.main, `Long reply ${turn} x12`);
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    // The reply comes back about half a second later, while the list would still count as on its way to the newest message.
    await box.fill("Slow task 0.4");
    await box.press("Enter");
    await page.waitForTimeout(150);
    const scroller = page.locator(".chat-stage > .scroller");
    const area = (await scroller.boundingBox())!;
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.wheel(0, -2_000);
    await page.waitForTimeout(200);
    const away = () => scroller.evaluate(element => Math.round(element.scrollHeight - element.clientHeight - element.scrollTop));
    const scrolled = await away();
    expect(scrolled).toBeGreaterThan(300);
    await page.getByText("Done.", { exact: true }).last().waitFor({ timeout: 15_000 });
    await settle(page);
    expect(await away()).toBeGreaterThan(300);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-52 on a phone the message box is a pill while it's empty or one line and a card from a second line (the text on top; +, the microphone and send under it) until it's emptied; the change grows from the bottom edge, the text glides and the chat follows; the gate off is unchanged", async () => {
  await fixture(true, async ({ ids, open }) => {
    const shape = (page: Page) => page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element || element.offsetParent === null) return null;
        const box = element.getBoundingClientRect();
        return { top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right), height: Math.round(box.height) };
      };
      const composer = document.querySelector<HTMLElement>(".composer")!, scroller = document.querySelector<HTMLElement>(".chat-stage > .scroller")!;
      const last = [...scroller.firstElementChild!.children].filter(child => (child as HTMLElement).offsetHeight > 0 && !child.classList.contains("turn-spacer")).at(-1)!;
      return { card: composer.hasAttribute("data-expanded"), composer: rect(".composer")!, text: rect('[data-testid="composer-input"]')!, plus: rect('[data-testid="attach"]')!,
        mic: rect('[data-testid="dictate"]'), send: rect('[data-testid="send"]'), gap: Math.round(composer.getBoundingClientRect().top - last.getBoundingClientRect().bottom),
        moving: { composer: composer.getAnimations().length, text: document.querySelector('[data-testid="composer-input"]')!.getAnimations().length,
          mic: document.querySelector('[data-testid="dictate"]')?.getAnimations().length ?? 0 } };
    });
    const sameRow = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => a.top < b.bottom && a.bottom > b.top;
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await box.focus();
    // B1: empty, a pill: the placeholder beside +, no send button.
    let now = await shape(page);
    expect([now.card, sameRow(now.text, now.plus), now.send]).toEqual([false, true, null]);
    await shot(page, "as52-pill-empty");
    // B2: the first character: the send button grows in.
    await box.pressSequentially("Plan my week");
    expect(await page.getByTestId("send").evaluate(element => getComputedStyle(element).animationName)).toBe("app-send-in");
    await settle(page);
    const pill = await shape(page);
    expect([pill.card, sameRow(pill.text, pill.plus), !!pill.send]).toEqual([false, true, true]);
    await shot(page, "as52-pill-text");
    // B3: Return: a card, growing upward from its bottom edge while the text glides to the top left; +, the microphone and send stay in place.
    await box.press("Enter");
    const moving = await shape(page);
    expect(moving.card).toBe(true);
    expect(moving.moving.composer).toBeGreaterThan(0);
    expect(moving.moving.text).toBeGreaterThan(0);
    await shot(page, "as52-card-growing");
    await box.pressSequentially("and the weekend");
    await settle(page);
    const card = await shape(page);
    expect(card.card).toBe(true);
    expect(Math.abs(card.composer.bottom - pill.composer.bottom)).toBeLessThanOrEqual(1);
    expect(card.composer.top).toBeLessThan(pill.composer.top - 30);
    expect(card.text.bottom).toBeLessThanOrEqual(card.plus.top + 4);
    expect(Math.abs(card.text.left - card.plus.left)).toBeLessThanOrEqual(12);
    expect([card.plus, card.mic, card.send].map((rect, index) => Math.abs(rect!.top - [pill.plus, pill.mic, pill.send][index]!.top) <= 3 && Math.abs(rect!.left - [pill.plus, pill.mic, pill.send][index]!.left) <= 3))
      .toEqual([true, true, true]);
    // L9: the chat rose with it: its newest message is still just above the box.
    expect(card.gap).toBeGreaterThanOrEqual(0);
    expect(card.gap).toBeLessThanOrEqual(32);
    await shot(page, "as52-card");
    // Dictating in a card: the recording strip takes the row, as in a pill (the controls are hidden while it records).
    expect(await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".composer-row")!;
      row.classList.add("recording");
      const display = getComputedStyle(row.querySelector(".composer-controls")!).display;
      row.classList.remove("recording");
      return display;
    })).toBe("none");
    // B5: deleting back to one line keeps the card.
    for (let key = 0; key <= "and the weekend".length; key++) await box.press("Backspace");
    await settle(page);
    now = await shape(page);
    expect([now.card, now.text.bottom <= now.plus.top + 4]).toEqual([true, true]);
    await shot(page, "as52-card-one-line");
    // B6: emptied: a pill again; the send button goes and the microphone slides into its place.
    await box.press("ControlOrMeta+a");
    await box.press("Backspace");
    now = await shape(page);
    expect([now.card, now.moving.composer > 0, now.moving.mic > 0]).toEqual([false, true, true]);
    await settle(page);
    now = await shape(page);
    expect([now.card, sameRow(now.text, now.plus), now.send, now.gap >= 0 && now.gap <= 32]).toEqual([false, true, null, true]);
    // B3: a line that wraps makes a card too.
    await box.pressSequentially("Find a quiet restaurant near the hotel for Friday night");
    await settle(page);
    expect((await shape(page)).card).toBe(true);
    await shot(page, "as52-card-wrapped");
    await page.context().close();
    // B7: with reduced motion the shape changes at once.
    const still = await open(390, { hash: `#/c/${ids.sides[0]}`, reducedMotion: true });
    const stillBox = still.getByTestId("composer-input");
    await stillBox.waitFor();
    await stillBox.focus();
    await stillBox.fill("");
    await stillBox.pressSequentially("Plan");
    await stillBox.press("Enter");
    now = await shape(still);
    expect([now.card, now.moving.composer, now.moving.text]).toEqual([true, 0, 0]);
    await still.context().close();
  });
  // The gate off: the message box grows as before, with no card.
  await fixture(false, async ({ ids, open }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await box.pressSequentially("Plan");
    await box.press("Enter");
    await box.pressSequentially("more");
    expect(await page.locator(".composer").evaluate(element => element.hasAttribute("data-expanded"))).toBe(false);
    await page.context().close();
  });
}, 180_000);

// Decision 0062: Muse's sidebar (tabs arranged by dragging, a side chat's long-press menu), the model under "+", and no page zoom.
const viewportBase = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content";
const sideTitles = (page: Page) => texts(page, '[data-testid="app-section-side"] .row-title');
const tabLabels = (page: Page) => page.getByTestId("app-tabbar").locator(".app-tab").evaluateAll(list => list.map(tab => tab.getAttribute("aria-label")));
const sectionRows = (page: Page, section: "tabs" | "spaces") => texts(page, `[data-testid="app-section-${section}"] .app-row-wrap[data-move] .app-row-label`);
const saved = async (api: Fixture["api"]) => ((await (await api("/api/settings")).json()) as { appNavigation?: unknown }).appNavigation;
const center = async (page: Page, testID: string) => { const box = (await page.getByTestId(testID).boundingBox())!; return { x: box.x + Math.min(80, box.width / 2), y: box.y + box.height / 2 }; };
/** A finger held on `from`, then moved through each y in small steps; let go (or the system cancels it) at the end unless `release` is "none". */
async function fingerDrag(page: Page, from: { x: number; y: number }, ys: number[], options: { hold?: number; release?: "end" | "cancel" | "none" } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
  await page.waitForTimeout(options.hold ?? 480);
  let y = from.y;
  for (const target of ys) {
    for (let step = 1; step <= 8; step++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: y + (target - y) * step / 8 }] }); await page.waitForTimeout(16); }
    y = target;
    await page.waitForTimeout(260);
  }
  if ((options.release ?? "end") === "end") await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  else if (options.release === "cancel") await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
  return cdp;
}
const openSidebar = async (page: Page) => {
  await page.getByTestId("app-menu-button").tap();
  await until(async () => await drawer(page) === "open", "the sidebar");
  await settle(page);
};

test("App shell AS-56 the app doesn't zoom: the page's zoom is limited and a pinch is refused on a phone; a Feed photo opens full screen and zooms like a file", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/main" });
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.locator('meta[name="viewport"]').getAttribute("content")).toBe(`${viewportBase}, maximum-scale=1, user-scalable=no`);
    expect(await page.evaluate(() => { const event = new Event("gesturestart", { cancelable: true, bubbles: true }); document.body.dispatchEvent(event); return event.defaultPrevented; })).toBe(true);
    // Z2: a Feed photo (one post with a picture added to the Host's Feed) opens full screen, zooms with a double tap, and closes with ✕.
    const photo = await (async () => {
      const painter = await page.context().newPage();
      await painter.setViewportSize({ width: 600, height: 400 });
      await painter.setContent(`<body style="margin:0;background:linear-gradient(135deg,#0f766e,#f59e0b);height:100vh"></body>`);
      const bytes = await painter.screenshot({ type: "png" });
      await painter.close();
      return bytes;
    })();
    await page.route(/\/api\/product-image\?/, route => route.fulfill({ body: photo, contentType: "image/png" }));
    await page.route(/\/api\/feed\?/, async route => {
      const response = await route.fetch(), listing = await response.json() as { items: unknown[] }, now = new Date().toISOString();
      listing.items = [{ id: "5b6f2c1e-8a4d-4c3b-9e2f-1a2b3c4d5e6f", kind: "feed", name: "Big Sur at noon", body: "The fog lifts by noon, so the coast drive is best after lunch.", icon: "🗂️",
        sources: [{ name: "Example", url: "https://example.com/big-sur" }], action: null, imagePath: null, imageMissing: false, provenance: "modelProvided", revision: 1,
        loved: false, hidden: false, createdAt: now, updatedAt: now, modified: Date.now(), images: ["https://example.com/big-sur.png"], actionKind: "discuss" }, ...listing.items];
      await route.fulfill({ response, json: listing });
    });
    await page.evaluate(() => { location.hash = "#/feed"; });
    await page.locator(".feed-post-image").first().tap();
    const viewer = page.getByTestId("feed-image-viewer"), stage = page.getByTestId("feed-image-stage");
    await stage.locator("img").waitFor();
    await until(async () => await stage.getAttribute("data-zoomed") === "false", "the photo's zoom stage");
    expect(await viewer.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await shot(page, "as56-feed-photo-390");
    await touchAt(page, 195, 422, 40);
    await page.waitForTimeout(90);
    await touchAt(page, 195, 422, 40);
    await until(async () => await stage.getAttribute("data-zoomed") === "true", "a double tap to zoom the photo");
    await page.getByTestId("feed-image-close").tap();
    await viewer.waitFor({ state: "detached" });
    await page.context().close();
    // Z2 on the iPhone: watching, one finger may pan the page (touch-action pan-y), but two fingers on the screen are its pinch, so their moves aren't the page's.
    const phone = await open(390, { hash: "#/computer", phone: true });
    await phone.getByTestId("desktop-stage").waitFor();
    expect(await phone.getByTestId("desktop-stage").evaluate(stage => [1, 2].map(count => {
      const box = stage.getBoundingClientRect(), touches = Array.from({ length: count }, (_, index) =>
        new Touch({ identifier: index, target: stage, clientX: box.left + 60 + index * 80, clientY: box.top + 40 }));
      const event = new TouchEvent("touchmove", { touches, targetTouches: touches, changedTouches: touches, cancelable: true, bubbles: true });
      stage.dispatchEvent(event);
      return event.defaultPrevented;
    }))).toEqual([false, true]);
    await phone.context().close();
  });
}, 120_000);

test("App shell AS-57/58 a side chat's long press lifts it over the dim with Muse's menu (Rename, Pin, Archive, Delete); outside and Escape close it; Main chat has none; a right-click or the hover ⋯ opens it with a mouse; Rename and Pin work", async () => {
  await fixture(true, async ({ api, ids, open }) => {
    const [gift, shoes, bigSur] = ids.sides as [number, number, number];
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    await openSidebar(page);
    const row = (id: number) => page.getByTestId(`conversation-${id}`);
    // The sidebar's bottom bar floats over the end of the list: the row goes to the middle first.
    const hold = async (id: number) => {
      await row(id).evaluate(element => element.scrollIntoView({ block: "center" }));
      await settle(page);
      const box = (await row(id).boundingBox())!;
      await touchAt(page, box.x + 60, box.y + box.height / 2, 700);
      await page.getByTestId("row-menu").waitFor();
      return box;
    };
    expect(await sideTitles(page)).toEqual(["Big Sur weekend", "Running shoes", "Birthday gift for Mia"]);
    // N11: the row lifts in place, the rest dims, and the menu sits above it (there's room).
    const before = await hold(shoes);
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => { const value = document.querySelector(selector)!.getBoundingClientRect(); return { top: value.top, bottom: value.bottom, left: value.left, width: value.width, height: value.height }; };
      return { lift: rect(".row-lift"), menu: rect(".row-menu"), side: (document.querySelector(".row-menu") as HTMLElement).dataset.side, kit: document.querySelector(".press-layer")?.getAttribute("data-kit"),
        dim: getComputedStyle(document.querySelector(".press-dim")!).backgroundColor, title: document.querySelector(".row-lift")!.textContent };
    });
    expect(layout.kit).toBe("press");
    expect(layout.title).toBe("Running shoes");
    expect(Math.abs(layout.lift.top - before.y)).toBeLessThan(2);
    expect(Math.abs(layout.lift.height - before.height)).toBeLessThan(2);
    expect(layout.side).toBe("top");
    expect(layout.menu.bottom).toBeLessThanOrEqual(layout.lift.top - 4);
    expect(await page.getByTestId("row-menu").evaluate(element => (element as HTMLElement).offsetWidth)).toBe(250);
    expect(layout.dim).toBe("rgba(0, 0, 0, 0.32)");
    expect(await row(shoes).evaluate(element => getComputedStyle(element).visibility)).toBe("hidden");
    expect(await texts(page, '[data-testid="row-menu"] .press-item')).toEqual(["Rename", "Pin", "Archive", "Delete"]);
    expect(await page.getByTestId("chat-delete").evaluate(element => element.classList.contains("danger"))).toBe(true);
    expect((await calls(page)).haptics.at(-1)).toBe("medium");
    await shot(page, "as57-chat-menu-390");
    // A tap on the dim closes it and nothing else: the sidebar stays and no chat opens.
    await page.touchscreen.tap(330, 120);
    await page.getByTestId("press-layer").waitFor({ state: "detached" });
    expect([await drawer(page), await page.evaluate(() => location.hash)]).toEqual(["open", "#/main"]);
    expect(await row(shoes).evaluate(element => getComputedStyle(element).visibility)).toBe("visible");
    await hold(shoes);
    await page.keyboard.press("Escape");
    await page.getByTestId("press-layer").waitFor({ state: "detached" });
    // N16 (Main chat): no menu.
    const main = await center(page, "app-row-chat");
    await touchAt(page, main.x, main.y, 700);
    await page.waitForTimeout(300);
    expect(await page.locator('[data-testid="row-menu"], [data-testid="menu"]').count()).toBe(0);
    if (await drawer(page) !== "open") await openSidebar(page);

    // N12: Rename.
    await hold(bigSur);
    await page.getByTestId("chat-rename").tap();
    const rename = page.getByTestId("dialog");
    await rename.waitFor();
    expect(await rename.locator("h2").first().innerText()).toBe("Rename chat");
    expect(await page.getByTestId("dialog-input").inputValue()).toBe("Big Sur weekend");
    await page.getByTestId("dialog-input").fill("Big Sur in May");
    await page.getByTestId("dialog-confirm").tap();
    await until(async () => (await sideTitles(page)).includes("Big Sur in May"), "the new title in Side chats");
    expect(((await (await api(`/api/conversations/${bigSur}`)).json()) as { summary: { title: string } }).summary.title).toBe("Big Sur in May");
    // N13: Pin puts it first with a pin mark (the Host lists it first too); Unpin puts it back.
    await hold(gift);
    await page.getByTestId("chat-pin").tap();
    await until(async () => (await sideTitles(page)).join() === "Birthday gift for Mia,Big Sur in May,Running shoes", "the pinned chat first");
    await page.getByTestId(`chat-pinned-${gift}`).waitFor();
    const listed = ((await (await api("/api/conversations")).json()) as { items: { id: number; favorite: boolean }[] }).items.filter(item => item.id !== ids.main);
    expect(listed.slice(0, 1)).toEqual([expect.objectContaining({ id: gift, favorite: true })]);
    await shot(page, "as58-pinned-390");
    await hold(gift);
    expect(await texts(page, '[data-testid="row-menu"] .press-item')).toEqual(["Rename", "Unpin", "Archive", "Delete"]);
    await page.getByTestId("chat-pin").tap();
    await until(async () => (await sideTitles(page)).join() === "Big Sur in May,Running shoes,Birthday gift for Mia", "the chat back in its place");
    expect(await page.getByTestId(`chat-pinned-${gift}`).count()).toBe(0);
    await page.context().close();

    // With a mouse: a right-click lifts the row with the same menu; the row's ⋯ (on hover) opens it anchored.
    const wide = await open(1280);
    await wide.getByTestId(`conversation-${shoes}`).waitFor();
    await wide.getByTestId(`conversation-${shoes}`).click({ button: "right" });
    await wide.getByTestId("row-menu").waitFor();
    expect(await texts(wide, '[data-testid="row-menu"] .press-item')).toEqual(["Rename", "Pin", "Archive", "Delete"]);
    await wide.keyboard.press("Tab");
    await wide.keyboard.press("Enter");
    await wide.getByTestId("dialog").waitFor();
    await wide.getByTestId("dialog-cancel").click();
    await wide.getByTestId(`conversation-${shoes}`).click({ button: "right" });
    await wide.getByTestId("row-menu").waitFor();
    await wide.keyboard.press("Escape");
    await wide.getByTestId("press-layer").waitFor({ state: "detached" });
    await wide.getByTestId(`conversation-${shoes}`).hover();
    await wide.getByTestId(`chat-more-${shoes}`).click();
    await wide.getByTestId("menu").waitFor();
    expect(await texts(wide, '[data-testid="menu"] .menu-item')).toEqual(["Rename", "Pin", "Archive", "Delete"]);
    await wide.keyboard.press("Escape");
    expect(await wide.locator('[data-testid="model-picker"], [data-testid="conversation-menu"]').count()).toBe(0);
    await wide.context().close();
  });
}, 150_000);

test("App shell AS-59b archiving a chat moves only its recurring tasks to Main chat", async () => {
  const state = await mkdtemp(join(tmpdir(), "ox-archive-schedules-"));
  try {
    const store = new ScheduleStore(state, () => {});
    await store.load();
    const now = Date.now(), zone = "America/Los_Angeles";
    const rows: [string, number, Recurrence, boolean][] = [["Daily ATP check", 7, { type: "daily", hour: 9, minute: 0, timeZone: zone }, true],
      ["Weekly fares", 7, { type: "weekly", weekday: 2, hour: 8, minute: 30, timeZone: zone }, true], ["Hourly price", 7, { type: "interval", seconds: 3_600 }, false],
      ["Reminder at 5", 7, { type: "once", fireAt: now + 3_600_000 }, true], ["Another chat's check", 8, { type: "daily", hour: 7, minute: 0, timeZone: zone }, true]];
    for (const [name, chat, recurrence, enabled] of rows) {
      await store.create({ name, prompt: `Do ${name}`, services: [], condition: null, deadline: null, conversationId: chat, recurrence }, now,
        { key: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), enabled });
    }
    // Main chat is asked for only when there's something to move; with none to move to, nothing moves.
    let asked = 0;
    const main = (id: number | null) => async () => { asked++; return id; };
    expect(await store.moveRecurring(9, main(1))).toBe(0);
    expect(asked).toBe(0);
    await expect(store.moveRecurring(7, main(null))).rejects.toThrow("Add a model in Settings first");
    expect(await store.moveRecurring(7, main(1))).toBe(3);
    expect(Object.fromEntries(store.list().map(schedule => [schedule.name, schedule.conversationId]))).toEqual({ "Daily ATP check": 1, "Weekly fares": 1, "Hourly price": 1,
      "Reminder at 5": 7, "Another chat's check": 8 });
    expect(await store.moveRecurring(7, main(1))).toBe(0);
  } finally { await rm(state, { recursive: true, force: true }); }
});

test("App shell AS-59/60 Archive asks Muse's question, moves the chat's recurring tasks to Main chat and lists it under Data controls › Archived chats (open, unarchive, delete); Delete asks and removes it; an open chat goes to Main chat", async () => {
  await fixture(true, async ({ api, host, ids, open }) => {
    const [gift, shoes, bigSur] = ids.sides as [number, number, number];
    type Archived = (id: number, main: () => Promise<number | null>) => Promise<void>;
    const functions = (host as unknown as { vm: { functions: { conversationArchived?: Archived } } }).vm.functions;
    // Each archive is recorded with the Main chat its recurring tasks would move to.
    const moved: [number, number | null][] = [], original = functions.conversationArchived!.bind(functions);
    functions.conversationArchived = async (id, main) => { moved.push([id, await main()]); await original(id, main); };
    const page = await open(390, { hash: `#/c/${gift}`, native: true });
    await page.getByTestId("composer-input").waitFor();
    await openSidebar(page);
    const hold = async (id: number) => {
      const row = page.getByTestId(`conversation-${id}`);
      await row.evaluate(element => element.scrollIntoView({ block: "center" })); await settle(page);
      const box = (await row.boundingBox())!;
      await touchAt(page, box.x + 60, box.y + box.height / 2, 700);
      await page.getByTestId("row-menu").waitFor();
    };
    const dialog = page.getByTestId("dialog");
    // N14: the question; Cancel changes nothing.
    await hold(gift);
    await page.getByTestId("chat-archive").tap();
    await dialog.waitFor();
    expect([await dialog.locator("h2").first().innerText(), await dialog.locator("p").first().innerText()]).toEqual(["Archive this chat?", "Any recurring tasks will move to Main chat."]);
    expect(await texts(page, '[data-testid="dialog"] button')).toEqual(["Cancel", "Archive"]);
    await shot(page, "as59-archive-question-390");
    await page.getByTestId("dialog-cancel").tap();
    await dialog.waitFor({ state: "detached" });
    expect(await sideTitles(page)).toContain("Birthday gift for Mia");
    await hold(gift);
    await page.getByTestId("chat-archive").tap();
    await page.getByTestId("dialog-confirm").tap();
    await page.getByText("Side chat archived").waitFor();
    // As in Muse, the sidebar stays open (Main chat opens behind it), and the toast sits on its bottom bar, short and centred in the sidebar.
    await page.waitForFunction(() => location.hash === "#/main");
    expect(await page.locator(".shell").getAttribute("data-drawer")).toBe("open");
    await until(async () => await page.evaluate(() => {
      const [toast, bar, side] = [".toast.info", ".app-sidebar-bar", ".shell.app-shell > .app-sidebar"].map(selector => document.querySelector(selector)?.getBoundingClientRect());
      return !!toast && !!bar && !!side && Math.abs(toast.top + toast.height / 2 - (bar.top + bar.height / 2)) < 1.5
        && Math.abs(toast.left + toast.width / 2 - (side.left + side.width / 2)) < 1.5 && toast.left >= side.left + 8 && toast.right <= side.right - 8;
    }), "the toast on the sidebar's bottom bar");
    await shot(page, "as59-archived-toast-390");
    // Closing the sidebar takes the toast back above the message box.
    await page.keyboard.press("Escape");
    await until(async () => await page.evaluate(() => !document.querySelector("body > .toasts")!.hasAttribute("data-over-sidebar")
      && document.querySelector(".toast.info")!.getBoundingClientRect().bottom <= document.querySelector(".composer-wrap > .composer")!.getBoundingClientRect().top), "the toast back above the box");
    await until(async () => !(await sideTitles(page)).includes("Birthday gift for Mia"), "the chat to leave Side chats");
    await page.waitForFunction(() => location.hash === "#/main");
    expect(moved).toEqual([[gift, ids.main]]);
    expect(((await (await api(`/api/conversations/${gift}`)).json()) as { summary: { archived?: boolean } }).summary.archived).toBe(true);
    // The Host still lists it (marked archived); loaded afresh, Side chats leave it out.
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await openSidebar(page);
    await page.getByTestId(`conversation-${shoes}`).waitFor();
    expect(await sideTitles(page)).not.toContain("Birthday gift for Mia");
    // Main chat can't be archived.
    expect((await api(`/api/conversations/${ids.main}`, "PATCH", { archived: true })).status).toBe(400);
    // N16: Data controls › Archived chats: open it, unarchive it.
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await page.getByTestId("muse-data-archived").tap();
    await page.getByTestId(`archived-${gift}`).waitFor();
    expect(await page.getByTestId("archived-list").locator(".setting-title").allInnerTexts()).toEqual(["Birthday gift for Mia"]);
    await shot(page, "as59-archived-list-390");
    await page.getByTestId(`archived-open-${gift}`).tap();
    await page.waitForFunction(id => location.hash === `#/c/${id}`, gift);
    await page.locator(".message-part > .message-text").first().waitFor();
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await page.getByTestId("muse-data-archived").tap();
    await page.getByTestId(`archived-unarchive-${gift}`).tap();
    await page.getByText("Chat unarchived").waitFor();
    await page.getByTestId("archived-empty").waitFor();
    expect(await page.getByTestId("archived-empty").innerText()).toBe("No archived chats");
    expect(((await (await api(`/api/conversations/${gift}`)).json()) as { summary: { archived?: boolean } }).summary.archived).toBeUndefined();
    // Delete from the list asks first.
    expect((await api(`/api/conversations/${shoes}`, "PATCH", { archived: true })).status).toBe(200);
    await page.evaluate(() => { location.hash = "#/main"; });
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await page.getByTestId("muse-data-archived").tap();
    await page.getByTestId(`archived-delete-${shoes}`).tap();
    await dialog.waitFor();
    expect(await dialog.locator("h2").first().innerText()).toBe("Delete this side chat?");
    await page.getByTestId("dialog-confirm").tap();
    await page.getByTestId("archived-empty").waitFor();
    expect((await api(`/api/conversations/${shoes}`)).status).toBe(404);
    // N15: Delete from the menu, the chat open.
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, bigSur);
    await page.getByTestId("composer-input").waitFor();
    await openSidebar(page);
    await until(async () => (await sideTitles(page)).join() === "Big Sur weekend,Birthday gift for Mia", "Side chats after the unarchive and delete");
    // The earlier delete's toast goes first, so the next delete shows its own.
    await page.getByText("Side chat deleted").waitFor({ state: "detached", timeout: 15_000 });
    await hold(bigSur);
    await page.getByTestId("chat-delete").tap();
    await dialog.waitFor();
    expect([await dialog.locator("h2").first().innerText(), await dialog.locator("p").first().innerText()])
      .toEqual(["Delete this side chat?", "This permanently deletes the chat, its messages and its files. This can't be undone."]);
    expect(await page.getByTestId("dialog-confirm").evaluate(element => element.classList.contains("danger"))).toBe(true);
    await shot(page, "as60-delete-question-390");
    await page.getByTestId("dialog-confirm").tap();
    await page.getByText("Side chat deleted").waitFor();
    await page.waitForFunction(() => location.hash === "#/main");
    expect((await api(`/api/conversations/${bigSur}`)).status).toBe(404);
    await page.context().close();
    // With no Main chat yet, Main chat is started for the chat's recurring tasks (here the recorder asks for it, as moving tasks would).
    expect((await api(`/api/conversations/${ids.main}`, "DELETE")).status).toBe(200);
    expect((await api(`/api/conversations/${gift}`, "PATCH", { archived: true })).status).toBe(200);
    const started = ((await (await api("/api/conversations/main")).json()) as { id: number | null }).id;
    expect([started !== null && started !== ids.main, moved.at(-1)]).toEqual([true, [gift, started]]);
    // With nothing to move, archiving doesn't start Main chat.
    expect((await api(`/api/conversations/${started}`, "DELETE")).status).toBe(200);
    functions.conversationArchived = original;
    expect((await api(`/api/conversations/${gift}`, "PATCH", { archived: false })).status).toBe(200);
    expect((await api(`/api/conversations/${gift}`, "PATCH", { archived: true })).status).toBe(200);
    expect(((await (await api("/api/conversations/main")).json()) as { id: number | null }).id).toBeNull();
  });
}, 180_000);

test("App shell AS-61/62/63 a long press lifts a page or Space row to drag it: the others slide aside; into full Tabs the last tab moves out, and back if the row leaves; it stops after Main chat and before Create a space; Escape or a cancel undoes it; the tab bar follows, across devices, and goes with only Main chat", async () => {
  await fixture(true, async ({ api, ids, open }) => {
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    await openSidebar(page);
    expect(await sectionRows(page, "tabs")).toEqual(["Feed", "Ideas", "Goals", "Computer"]);
    expect(await sectionRows(page, "spaces")).toEqual(["Trip planner", "Connectors", "Library", "Finance tracker", "Running plan"]);
    const top = async (testID: string) => (await page.getByTestId(testID).boundingBox())!.y;
    const rule = async () => page.locator(".app-more-rule").evaluate(element => element.getBoundingClientRect().top);
    const computerAt = await top("app-row-computer"), ideas = await center(page, "app-row-ideas");

    // N1–N3: Library into full Tabs, at Ideas: Computer slides below the divider as it enters; let go, Library is a tab and Computer leads the rest.
    const library = await center(page, "app-row-library");
    const drag = await fingerDrag(page, library, [ideas.y], { release: "none" });
    expect(await page.locator('.app-row-wrap[data-move="library"]').getAttribute("data-lifted")).toBe("");
    expect((await calls(page)).haptics.at(-1)).toBe("medium");
    await settle(page);
    expect(await top("app-row-computer")).toBeGreaterThan(await rule());
    await shot(page, "as61-drag-pushes-390");
    await drag.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await until(async () => (await sectionRows(page, "tabs")).join() === "Feed,Library,Ideas,Goals", "Library in Tabs");
    expect(await sectionRows(page, "spaces")).toEqual(["Computer", "Trip planner", "Connectors", "Finance tracker", "Running plan"]);
    expect((await calls(page)).haptics.at(-1)).toBe("selection");
    expect(await saved(api)).toEqual({ tabs: ["feed", "library", "ideas", "goals"], others: ["computer", `space:${ids.spaces["Trip planner"]}`, "connectors",
      `space:${ids.spaces["Finance tracker"]}`, `space:${ids.spaces["Running plan"]}`] });
    expect(await tabLabels(page)).toEqual(["Main chat", "Feed", "Library", "Ideas", "Goals"]);

    // Ideas below the divider; Finance tracker into Tabs after Goals (room now, nothing moves out).
    await fingerDrag(page, await center(page, "app-row-ideas"), [(await center(page, "app-row-computer")).y]);
    await until(async () => (await sectionRows(page, "tabs")).join() === "Feed,Library,Goals", "Ideas out of Tabs");
    // Where the finger let go: Computer slid up into the space Ideas left above the divider.
    expect(await sectionRows(page, "spaces")).toEqual(["Computer", "Ideas", "Trip planner", "Connectors", "Finance tracker", "Running plan"]);
    const finance = `space-${ids.spaces["Finance tracker"]}`, goals = await center(page, "app-row-goals");
    await fingerDrag(page, await center(page, `app-row-${finance}`), [goals.y + 40]);
    await until(async () => (await sectionRows(page, "tabs")).join() === "Feed,Library,Goals,Finance tracker", "Finance tracker in Tabs");
    expect(await tabLabels(page)).toEqual(["Main chat", "Feed", "Library", "Goals", "Finance tracker"]);
    await page.getByTestId(`app-tab-${finance}`).locator(".space-icon, svg, img").first().waitFor({ state: "attached" });
    const nav = await (await api("/api/spaces/navigation")).json() as { main: { name: string }[]; sidebar: { name: string }[] };
    expect([nav.main.map(space => space.name), nav.sidebar.map(space => space.name)]).toEqual([["Finance tracker"], ["Trip planner", "Running plan"]]);

    // A second drag pressed before the first one has settled waits: the first drop stands (Finance tracker out, Feed still a tab).
    const quick = await center(page, `app-row-${finance}`), feedAt = await center(page, "app-row-feed"), computerY = (await center(page, "app-row-computer")).y;
    await fingerDrag(page, quick, [quick.y + 200]);
    await fingerDrag(page, feedAt, [computerY]);
    await settle(page);
    await until(async () => !((await saved(api)) as { tabs: string[] }).tabs.includes(`space:${ids.spaces["Finance tracker"]}`), "the first drop saved");
    await page.waitForTimeout(600);
    expect(((await saved(api)) as { tabs: string[] }).tabs).toEqual(["feed", "library", "goals"]);
    // Put Finance tracker back in Tabs for what follows.
    if (!(await sectionRows(page, "tabs")).includes("Finance tracker")) {
      await fingerDrag(page, await center(page, `app-row-${finance}`), [(await center(page, "app-row-goals")).y + 40]);
      await until(async () => (await sectionRows(page, "tabs")).join() === "Feed,Library,Goals,Finance tracker", "Finance tracker back in Tabs");
    }
    // Nothing in the sidebar starts the browser's own drag of a link or a picture.
    expect(await page.evaluate(() => {
      const row = document.querySelector('[data-testid="app-row-feed"]')!, event = new DragEvent("dragstart", { cancelable: true, bubbles: true });
      row.querySelector("svg")!.dispatchEvent(event);
      return [event.defaultPrevented, getComputedStyle(row).getPropertyValue("-webkit-user-drag")];
    })).toEqual([true, "none"]);

    // N3, the other way: into full Tabs and out again in one drag puts the moved-out tab back.
    const financeTop = await top(`app-row-${finance}`), running = await center(page, `app-row-space-${ids.spaces["Running plan"]}`);
    const start = await center(page, "app-row-ideas"), goalsY = (await center(page, "app-row-goals")).y;
    const back = await fingerDrag(page, start, [goalsY], { release: "none" });
    await settle(page);
    expect(await top(`app-row-${finance}`)).toBeGreaterThan(await rule());
    for (let step = 1; step <= 8; step++) {
      await back.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: start.x, y: goalsY + (running.y - goalsY) * step / 8 }] });
      await page.waitForTimeout(16);
    }
    await settle(page);
    expect(Math.abs(await top(`app-row-${finance}`) - financeTop)).toBeLessThan(1);
    await back.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(page);
    expect(await sectionRows(page, "tabs")).toEqual(["Feed", "Library", "Goals", "Finance tracker"]);

    // N5: it stops after Main chat and before "Create a space".
    const trip = `space-${ids.spaces["Trip planner"]}`;
    await fingerDrag(page, await center(page, `app-row-${trip}`), [(await center(page, "app-create-space")).y + 160]);
    await until(async () => (await sectionRows(page, "spaces")).at(-1) === "Trip planner", "Trip planner at the end of the rest");
    await fingerDrag(page, await center(page, "app-row-goals"), [(await center(page, "app-row-chat")).y - 30]);
    await until(async () => (await sectionRows(page, "tabs"))[0] === "Goals", "Goals right after Main chat");
    expect((await texts(page, '[data-testid="app-section-tabs"] .app-row-label'))[0]).toBe("Main chat");

    // N6: Escape during a drag, then a cancelled touch: nothing changes.
    const was = await saved(api);
    const escape = await fingerDrag(page, await center(page, "app-row-feed"), [(await center(page, "app-row-computer")).y], { release: "none" });
    await page.keyboard.press("Escape");
    await escape.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await settle(page);
    await fingerDrag(page, await center(page, "app-row-feed"), [(await center(page, "app-row-computer")).y], { release: "cancel" });
    await settle(page);
    expect(await saved(api)).toEqual(was);
    expect(await page.locator(".app-row-wrap[data-move]").evaluateAll(list => list.filter(item => (item as HTMLElement).style.transform || item.hasAttribute("data-lifted")).length)).toBe(0);

    // N10: a reload and another device show the same tabs.
    const tabsNow = await tabLabels(page);
    await page.reload();
    await page.getByTestId("app-tabbar").waitFor();
    expect(await tabLabels(page)).toEqual(tabsNow);
    const other = await open(390, { phone: true });
    await other.getByTestId("app-tabbar").waitFor();
    expect(await tabLabels(other)).toEqual(tabsNow);

    // N9: with only Main chat in Tabs there's no tab bar and the message box drops to the bottom; one page dragged back brings it back (on the other device too).
    const boxBottom = async () => (await page.getByTestId("composer").boundingBox())!.y + (await page.getByTestId("composer").boundingBox())!.height;
    const withBar = await boxBottom();
    const everything = await saved(api) as { tabs: string[]; others: string[] };
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: [], others: [...everything.tabs, ...everything.others] })).status).toBe(200);
    await until(async () => await page.locator("html[data-no-tabbar]").count() === 1, "no tab bar");
    expect(await page.getByTestId("app-tabbar").isVisible()).toBe(false);
    await settle(page);
    expect(await boxBottom() - withBar).toBe(68);
    await shot(page, "as63-no-tabbar-390");
    await until(async () => await other.locator("html[data-no-tabbar]").count() === 1, "no tab bar on the other device");
    await openSidebar(page);
    await fingerDrag(page, await center(page, "app-row-goals"), [(await center(page, "app-row-chat")).y + 30]);
    await until(async () => await page.locator("html[data-no-tabbar]").count() === 0, "the tab bar back");
    expect(await tabLabels(page)).toEqual(["Main chat", "Goals"]);
    await other.context().close();
    await page.context().close();
  });
}, 240_000);

test("App shell AS-65 with the gate off nothing changes (the header's model and ⋯, zoom, no Pin, Archive or arrangement); with it on, a device's own earlier arrangement is carried over to the Host once", async () => {
  await fixture(false, async ({ api, ids, open }) => {
    expect((await api(`/api/conversations/${ids.sides[0]}`, "PATCH", { favorite: true })).status).toBe(400);
    expect((await api(`/api/conversations/${ids.sides[0]}`, "PATCH", { archived: true })).status).toBe(400);
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: [], others: [] })).status).toBe(404);
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["connectors"], others: [] })).status).toBe(404);
    expect(Object.keys((await (await api("/api/settings")).json()) as object)).not.toContain("appNavigation");
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    expect(await page.locator('meta[name="viewport"]').getAttribute("content")).toBe(viewportBase);
    expect(await page.getByTestId(`conversation-${ids.sides[0]}`).evaluate(link => [link.getAttribute("draggable"), link.getAttribute("data-chat")])).toEqual([null, null]);
    expect(await page.getByTestId("conversation-menu").count()).toBe(1);
    expect(await page.getByTestId("model-picker").count()).toBe(1);
    // Decision 0063: no Connectors page with the gate off.
    await page.evaluate(() => { location.hash = "#/connectors"; });
    await page.waitForTimeout(500);
    expect(await page.getByTestId("connectors-page").count()).toBe(0);
    await page.context().close();
  });
  await fixture(true, async ({ api, host, ids, open }) => {
    expect((await api("/api/settings/app-navigation", "PUT", null)).status).toBe(400);
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["feed", "ideas", "goals", "computer", "library"], others: [] })).status).toBe(400);
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["feed", "feed"], others: [] })).status).toBe(400);
    const page = await open(390);
    await page.getByTestId("app-tabbar").waitFor();
    expect(await saved(api)).toBeNull();
    await page.evaluate(() => localStorage.setItem("ox.appNav", JSON.stringify({ tabs: ["ideas", "feed"], spaces: ["goals", "computer", "library"] })));
    await page.reload();
    // Decision 0063 (N21): Connectors, new to that device's arrangement, joins the top of the rest.
    await until(async () => JSON.stringify(await saved(api)) === JSON.stringify({ tabs: ["ideas", "feed"], others: ["connectors", "goals", "computer", "library"] }), "the carried-over arrangement");
    await until(async () => (await tabLabels(page)).join() === "Main chat,Ideas,Feed,Trip planner", "the tab bar");
    // Two arrangements at once (quick moves, two devices): both are taken, one after the other, each Space placed on its current revision.
    const [trip, finance, running] = ["Trip planner", "Finance tracker", "Running plan"].map(name => `space:${ids.spaces[name]}`) as [string, string, string];
    const one = { tabs: ["feed", trip, finance], others: ["ideas", "goals", "computer", "library", running] };
    const two = { tabs: ["feed", running], others: ["ideas", "goals", "computer", "library", trip, finance] };
    expect((await Promise.all([api("/api/settings/app-navigation", "PUT", one), api("/api/settings/app-navigation", "PUT", two)])).map(response => response.status)).toEqual([200, 200]);
    const nav = await (await api("/api/spaces/navigation")).json() as { main: { name: string }[]; sidebar: { name: string }[] };
    expect([await saved(api), nav.main.map(space => space.name), nav.sidebar.map(space => space.name)]).toEqual([two, ["Running plan"], ["Trip planner", "Finance tracker"]]);
    // Arrangements that overlap on the Host are taken in the order they came, each after the last: the later one is saved and its Spaces placed.
    await Promise.all([host.arrangeNavigation(one), host.arrangeNavigation(two)]);
    const after = await (await api("/api/spaces/navigation")).json() as { main: { name: string }[]; sidebar: { name: string }[] };
    expect([await saved(api), after.main.map(space => space.name), after.sidebar.map(space => space.name)]).toEqual([two, ["Running plan"], ["Trip planner", "Finance tracker"]]);
    await page.context().close();
  });
}, 150_000);

const gridPath = "M4 3h5v6H3V4a1 1 0 011-1zM15 3h5a1 1 0 011 1v5h-6zM3 15h6v6H4a1 1 0 01-1-1zM15 15h6v5a1 1 0 01-1 1h-5z";
const glyph = (page: Page, testID: string) => page.getByTestId(testID).locator("svg path").first().getAttribute("d");

test("App shell AS-67 Connectors is a page row above Library with the grid icon (no Connectors section); its page is the connectors directory with its title and ‹, as Settings › Connectors shows", async () => {
  await fixture(true, async ({ api, open }) => {
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    await openSidebar(page);
    // N19: Trip planner (a tab that didn't fit) comes first, then Connectors above Library; no Connectors section or Add a connector.
    expect(await sectionRows(page, "spaces")).toEqual(["Trip planner", "Connectors", "Library", "Finance tracker", "Running plan"]);
    expect(await texts(page, ".app-section-label")).toEqual(["Tabs", "Side chats"]);
    expect(await page.locator('[data-testid="app-add-connector"], [data-testid="app-section-connectors"]').count()).toBe(0);
    expect(await glyph(page, "app-row-connectors")).toBe(gridPath);
    await shot(page, "as67-sidebar-390");
    await page.getByTestId("app-row-connectors").tap();
    await page.waitForFunction(() => location.hash === "#/connectors");
    await until(async () => await drawer(page) === "closed", "the sidebar to close");
    // N20: the directory, titled Connectors, with no ‹ at its top level.
    await page.getByTestId("connector-tabs").waitFor();
    expect(await page.getByTestId("connectors-title").innerText()).toBe("Connectors");
    expect(await page.getByTestId("connectors-back").isVisible()).toBe(false);
    // It fits the phone's width once it has slid in; the featured connectors scroll sideways on their own.
    await settle(page);
    expect(await page.evaluate(() => {
      const view = document.querySelector<HTMLElement>(".muse-connectors-page")!, tabs = document.querySelector('[data-testid="connector-tabs"]')!.getBoundingClientRect();
      return [view.scrollWidth <= view.clientWidth, tabs.right <= innerWidth];
    })).toEqual([true, true]);
    await shot(page, "as67-page-390");
    // A category opened from low on the page starts at the top with its name and ‹; ‹ from low in the category goes back to the directory, at the top too.
    // (Clicked where they are, without scrolling to them first; both lists run longer than the screen.)
    const scrolled = () => page.locator(".muse-connectors-page").evaluate(view => view.scrollTop);
    const toBottom = () => page.locator(".muse-connectors-page").evaluate(view => { view.scrollTop = view.scrollHeight; return view.scrollTop; });
    expect(await toBottom()).toBeGreaterThan(200);
    await page.getByTestId("connector-see-all-productivity").evaluate(button => (button as HTMLElement).click());
    await until(async () => await page.getByTestId("connectors-title").innerText() === "Productivity", "the category's title");
    expect(await page.getByTestId("connectors-back").isVisible()).toBe(true);
    expect(await scrolled()).toBe(0);
    expect(await toBottom()).toBeGreaterThan(200);
    await page.getByTestId("connectors-back").evaluate(button => (button as HTMLElement).click());
    await until(async () => await page.getByTestId("connectors-title").innerText() === "Connectors", "back to the directory");
    expect(await page.getByTestId("connectors-back").isVisible()).toBe(false);
    expect(await scrolled()).toBe(0);
    // A connector's own page, then back.
    await page.locator('[data-testid=connector-row][data-domain="github.com"] [data-testid=connector-open]').first().tap();
    await page.getByTestId("connector-detail").waitFor();
    expect(await page.getByTestId("connectors-title").innerText()).toBe("GitHub");
    expect(await page.getByTestId("connectors-back").isVisible()).toBe(true);
    await shot(page, "as67-connector-390");
    // Coming back to the app (or a reconnect) reads the page again without rebuilding it: the connector's page stays open.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1_500);
    expect([await page.getByTestId("connector-detail").count(), await page.getByTestId("connectors-title").innerText()]).toEqual([1, "GitHub"]);
    await page.getByTestId("connectors-back").tap();
    await page.getByTestId("connector-tabs").waitFor();
    expect(await page.getByTestId("connectors-title").innerText()).toBe("Connectors");
    // Search and Connected, as in Settings.
    await page.getByTestId("connector-search").fill("git");
    await until(async () => (await page.getByTestId("connector-row").evaluateAll(rows => rows.map(row => row.getAttribute("data-domain")))).includes("github.com"), "the search");
    await page.getByTestId("connector-tab-connected").tap();
    expect(await page.getByTestId("connector-tab-connected").getAttribute("aria-selected")).toBe("true");
    // A change on the Host (here: remembered approvals cleared, which Settings › Connectors follows too) reads the directory again.
    let reads = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === "/api/connectors") reads++; });
    expect((await api("/api/approvals", "DELETE")).status).toBe(200);
    await until(async () => reads > 0, "the directory read again");
    // The sidebar marks Connectors as the open page.
    await openSidebar(page);
    expect(await page.getByTestId("app-row-connectors").getAttribute("aria-current")).toBe("page");
    await page.keyboard.press("Escape");
    // Settings › Connectors still shows the same directory.
    await page.evaluate(() => { location.hash = "#/settings/services"; });
    await page.getByTestId("settings").getByTestId("connector-tabs").waitFor();
    await page.context().close();
  });
}, 120_000);

test("App shell AS-67b a connection being set up on the Connectors page belongs to it: Settings › Connectors opened over it and a refresh leave it alone; leaving the page cancels it, as before", async () => {
  await fixture(true, async ({ api, open, origin }) => {
    const settings = await (await api("/api/settings")).json() as { host: { id: string }; profile: { id: string } };
    const request = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d", key = `ox.connectors.request.${settings.host.id}.${settings.profile.id}`;
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    const deletes: string[] = [], reads: string[] = [];
    await page.route(`${origin}/api/connectors/requests/${request}`, route => {
      if (route.request().method() === "DELETE") { deletes.push(route.request().url()); return route.fulfill({ json: { requestId: request, state: "cancelled" } }); }
      reads.push(route.request().method());
      return route.fulfill({ json: { requestId: request, state: "authorizing" } });
    });
    // A connection the page was setting up (kept for recovery, as a sign-in in Safari leaves it).
    await page.evaluate(([name, id]) => sessionStorage.setItem(name!, JSON.stringify({ requestId: id, domain: "github.com" })), [key, request]);
    await page.evaluate(() => { location.hash = "#/connectors"; });
    await until(async () => reads.length > 0, "the page to pick the connection up");
    // Settings › Connectors over the page, then closed: it neither picks the connection up nor cancels it.
    await page.evaluate(() => { location.hash = "#/settings/services"; });
    await page.getByTestId("settings").getByTestId("connector-tabs").waitFor();
    await page.evaluate(() => { location.hash = "#/connectors"; });
    await page.getByTestId("settings").waitFor({ state: "detached" });
    // Coming back to the app reads the page again without rebuilding it.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1_500);
    expect(deletes).toEqual([]);
    expect(await page.getByTestId("connectors-page").count()).toBe(1);
    // Leaving the page cancels the connection it was setting up, as Settings › Connectors does.
    await page.evaluate(() => { location.hash = "#/main"; });
    await until(async () => deletes.length === 1, "the page's own cancel");
    await page.context().close();
  });
}, 120_000);

test("App shell AS-68 Connectors moves like any page: dragged into full Tabs the last tab moves out, the tab bar shows its grid icon and selects it on its page, the Host keeps it, and Remove from Tabs puts it at the top of the rest", async () => {
  await fixture(true, async ({ api, ids, open }) => {
    const [trip, finance, running] = ["Trip planner", "Finance tracker", "Running plan"].map(name => `space:${ids.spaces[name]}`) as [string, string, string];
    const page = await open(390, { native: true });
    await page.getByTestId("app-tabbar").waitFor();
    await openSidebar(page);
    await fingerDrag(page, await center(page, "app-row-connectors"), [(await center(page, "app-row-ideas")).y]);
    await until(async () => (await sectionRows(page, "tabs")).join() === "Feed,Connectors,Ideas,Goals", "Connectors in Tabs");
    expect(await sectionRows(page, "spaces")).toEqual(["Computer", "Trip planner", "Library", "Finance tracker", "Running plan"]);
    // The drop shows at once; the Host has it once its save lands.
    await until(async () => JSON.stringify(await saved(api)) === JSON.stringify({ tabs: ["feed", "connectors", "ideas", "goals"], others: ["computer", trip, "library", finance, running] }),
      "the Host keeps Connectors in Tabs");
    expect(await tabLabels(page)).toEqual(["Main chat", "Feed", "Connectors", "Ideas", "Goals"]);
    expect(await glyph(page, "app-tab-connectors")).toBe(gridPath);
    await page.keyboard.press("Escape");
    await until(async () => await drawer(page) === "closed", "the sidebar to close");
    await page.getByTestId("app-tab-connectors").tap();
    await page.waitForFunction(() => location.hash === "#/connectors");
    await page.getByTestId("connector-tabs").waitFor();
    await until(async () => await page.getByTestId("app-tab-connectors").getAttribute("aria-current") === "page", "its tab selected");
    await shot(page, "as68-tab-390");
    await page.reload();
    await page.getByTestId("connector-tabs").waitFor();
    expect(await tabLabels(page)).toEqual(["Main chat", "Feed", "Connectors", "Ideas", "Goals"]);
    expect(await page.getByTestId("app-tab-connectors").getAttribute("aria-current")).toBe("page");
    await page.context().close();
    // At 1280 its Move menu takes it out of Tabs, to the top of the rest.
    const wide = await open(1280);
    await wide.getByTestId("app-row-connectors").click({ button: "right" });
    await wide.getByTestId("app-move-spaces").click();
    await until(async () => JSON.stringify(await saved(api)) === JSON.stringify({ tabs: ["feed", "ideas", "goals"], others: ["connectors", "computer", trip, "library", finance, running] }),
      "Connectors out of Tabs");
    await wide.context().close();
  });
}, 120_000);

test("App shell AS-69 a Host arranged before Connectors puts it at the top of the rest; a Host without connectors shows no row or tab, and #/connectors opens Main chat", async () => {
  await fixture(true, async ({ api, ids, open, origin }) => {
    const [trip, finance, running] = ["Trip planner", "Finance tracker", "Running plan"].map(name => `space:${ids.spaces[name]}`) as [string, string, string];
    expect((await api("/api/settings/app-navigation", "PUT", { tabs: ["feed", "ideas", "goals", trip], others: ["computer", "library", finance, running] })).status).toBe(200);
    const page = await open(390);
    await page.getByTestId("app-tabbar").waitFor();
    await openSidebar(page);
    // N21: a page new to the arrangement joins the top of the rest.
    expect(await sectionRows(page, "spaces")).toEqual(["Connectors", "Computer", "Library", "Finance tracker", "Running plan"]);
    await page.context().close();
    // A Host that doesn't offer connectors.
    const bare = await open(390);
    await bare.route(`${origin}/api/settings`, async route => {
      const response = await route.fetch(), json = await response.json() as { features?: Record<string, unknown> };
      if (json.features) json.features.connectors = false;
      await route.fulfill({ response, json });
    });
    await bare.reload();
    await bare.getByTestId("app-tabbar").waitFor();
    await openSidebar(bare);
    expect(await sectionRows(bare, "spaces")).toEqual(["Computer", "Library", "Finance tracker", "Running plan"]);
    expect(await bare.getByTestId("app-row-connectors").count()).toBe(0);
    await bare.keyboard.press("Escape");
    await bare.evaluate(() => { location.hash = "#/connectors"; });
    await bare.waitForFunction(() => location.hash === "#/main");
    expect(await bare.getByTestId("connectors-page").count()).toBe(0);
    await bare.context().close();
  });
}, 120_000);

test("MW-02 the selected theme follows the Mac workspace through changes and reload, without changing older clients", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(1280, { mac: true });
    const last = () => page.evaluate(() => Reflect.get(window, "__native").themes.at(-1));
    await page.getByTestId("nav-settings").click();
    await page.getByTestId("muse-theme-dark").click();
    expect(await last()).toBe("dark");
    await page.reload();
    await page.getByTestId("muse-theme-light").waitFor();
    expect(await last()).toBe("dark");
    await shot(page, "mw02-dark");
    for (const value of ["light", "system"]) {
      await page.getByTestId(`muse-theme-${value}`).click();
      expect(await last()).toBe(value);
    }
    await shot(page, "mw02-system");
    await page.context().close();
    const phone = await open(390, { native: true, hash: "#/settings/general" });
    await phone.getByTestId("muse-theme-dark").tap();
    expect(await phone.locator("html").getAttribute("data-theme")).toBe("dark");
    expect(await phone.pageErrors()).toEqual([]);
    await phone.context().close();
  });
}, 90_000);

test("App shell AS-71 each load asks the Mac app not to zoom the app itself; with the gate off it's never asked, and the iPhone app's bridge (no such call) is left alone", async () => {
  const zoom = (page: Page) => page.evaluate(() => (window as unknown as { __native: { zoom: boolean[] } }).__native.zoom);
  await fixture(true, async ({ open }) => {
    const page = await open(1280, { mac: true });
    await page.getByTestId("app-header").waitFor();
    await until(async () => (await zoom(page)).join() === "false", "the request");
    await page.reload();
    await page.getByTestId("app-header").waitFor();
    await until(async () => (await zoom(page)).join() === "false", "the request after a reload");
    await page.context().close();
    const errors: string[] = [], phone = await open(390, { native: true });
    phone.on("pageerror", error => errors.push(error.message));
    await phone.getByTestId("app-tabbar").waitFor();
    await phone.reload();
    await phone.getByTestId("app-tabbar").waitFor();
    expect(errors).toEqual([]);
    await phone.context().close();
  });
  await fixture(false, async ({ open }) => {
    const page = await open(1280, { mac: true });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(800);
    expect(await zoom(page)).toEqual([]);
    await page.context().close();
  });
}, 120_000);

test("App shell AS-75 Activity names the chat of each update the chat list leaves out: Main chat before it has a message, and opens it, also on a page open since before Main chat was started again (whose own id for it is the old one: by the Host's word); a temporary chat, as one; only an update from a chat deleted since says it's unavailable", async () => {
  await fixture(true, async ({ host, api, ids, open }) => {
    // A page open from before Main chat is started again (it learnt Main chat's id as it started).
    const early = await open(390, { hash: "#/goals" });
    await early.getByTestId("agent-presence-avatar").waitFor();
    // Main chat started again, with no message yet; a reminder goes off in it, as the agent's own reminders do.
    expect((await api(`/api/conversations/${ids.main}`, "DELETE")).status).toBe(200);
    const main = ((await (await api("/api/conversations/main", "POST", {})).json()) as { id: number }).id;
    const todo = (await host.profile.todos.create({ title: "Water the plants", dueAt: new Date(Date.now() - 60_000).toISOString(), timeZone: "UTC" }, crypto.randomUUID(),
      { conversationId: main })).todo;
    // Changed through its route, so the Host looks at its reminders again: this one goes off at once.
    expect((await api(`/api/todos/${todo.id}`, "PATCH", { notes: "Water them well.", expectedRevision: todo.revision })).status).toBe(200);
    await until(async () => (await host.profile.todos.get(todo.id)).reminder === "queued", "the reminder gone off", 15_000);
    type Notice = { id: string; tag: string; targetUrl: string };
    const notices = async () => ((await (await api("/api/notifications")).json()) as { notifications: Notice[] }).notifications;
    const reminder = (await notices()).find(notice => notice.tag === `todo-${todo.id}`)!;
    // An update from a side chat, which is then deleted.
    const [, , bigSur] = ids.sides as [number, number, number];
    const reply = (await notices()).find(notice => notice.targetUrl === `/#/c/${bigSur}`);
    // A temporary chat whose card waits: its update says so. (Its message goes without an identity: message actions don't take a temporary chat.)
    const temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
    expect((await api(`/api/conversations/${temporary}/messages`, "POST", { text: `run:${Buffer.from(scheduleAsk("Check the stove")).toString("base64")}` })).status).toBe(202);
    await until(async () => (await notices()).some(notice => notice.targetUrl === `/#/c/${temporary}`), "the temporary chat's card asking", 30_000);
    const asking = (await notices()).find(notice => notice.targetUrl === `/#/c/${temporary}`)!;
    const listed = ((await (await api("/api/conversations")).json()) as { items: { id: number }[] }).items.map(item => item.id);
    expect([reminder.targetUrl, reply !== undefined, listed.includes(main), listed.includes(temporary)]).toEqual([`/#/c/${main}`, true, false, false]);
    expect((await api(`/api/conversations/${bigSur}`, "DELETE")).status).toBe(200);
    const page = await open(390, { hash: "#/goals" });
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId(`muse-attention-${reminder.id}`).waitFor();
    const said = async (notice: Notice) => (await page.getByTestId(`muse-attention-open-${notice.id}`).innerText()).replace(/\s+/g, " ");
    await page.getByTestId(`muse-attention-${asking.id}`).waitFor();
    expect([(await said(reminder)).includes("Main chat ·"), (await said(reminder)).includes("Original chat unavailable"), (await said(asking)).includes("Temporary conversation ·"),
      (await said(asking)).includes("Original chat unavailable"), (await said(reply!)).includes("Original chat unavailable")]).toEqual([true, false, true, false, true]);
    await shot(page, "as75-activity-main-chat-390");
    await page.getByTestId(`muse-attention-open-${reminder.id}`).click();
    await page.waitForFunction(id => location.hash === `#/c/${id}` || location.hash === "#/main", main);
    // The page open from before: Main chat by the Host's word (its reminder's alert put away first, so it doesn't lie over the avatar).
    for (let n = 0; n < 5 && await early.getByTestId("proactive-alert-dismiss").count(); n++) await early.getByTestId("proactive-alert-dismiss").first().click();
    await early.getByTestId("agent-presence-avatar").click();
    await early.getByTestId(`muse-attention-${reminder.id}`).waitFor();
    expect((await early.getByTestId(`muse-attention-open-${reminder.id}`).innerText()).replace(/\s+/g, " ")).toContain("Main chat ·");
    await early.context().close();
    await page.context().close();
  });
}, 120_000);

// Decision 0064, round 9: one connection status, offline use and trackpad zoom (CS-01…, Z4-01).
const hostAwayOn = (page: Page, timeout = 8_000) => page.waitForFunction(() => document.documentElement.hasAttribute("data-host-away"), null, { timeout });
const pillText = (page: Page) => page.evaluate(() => document.querySelector('[data-testid="connection-pill"]')?.textContent ?? null);
const userTexts = async (api: Fixture["api"], id: number) =>
  ((await (await api(`/api/conversations/${id}`)).json()) as View).messages.filter(message => message.role === "user").map(message => plain(message.content));

test("App shell CS-00 the connection model: quiet for 4 s, reconnecting, then a cause at 10 s; a certain cause at once; Connected for 2 s; a quiet stream counts as gone; which errors are the connection's", async () => {
  const { ConnectionMonitor, HostAwayError, isNetworkError } = await import("../../../../../apps/linux/web/connection");
  let now = 1_000_000, online = true, next = 0;
  const timers: { at: number; run: () => void; id: number }[] = [];
  const monitor = new ConnectionMonitor({ now: () => now, online: () => online,
    later: (run, ms) => { const id = ++next; timers.push({ at: now + ms, run, id }); return id; },
    cancel: id => { const index = timers.findIndex(timer => timer.id === id); if (index >= 0) timers.splice(index, 1); } });
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const due = timers[0];
      if (!due || due.at > until) break;
      timers.shift(); now = due.at; due.run();
    }
    now = until;
  };
  const phases: string[] = [];
  monitor.subscribe(snapshot => phases.push(snapshot.phase));
  const phase = () => monitor.snapshot().phase;
  monitor.found();
  // C1: nothing under 4 s, reconnecting until 10 s, then a cause.
  monitor.lost();
  expect([phase(), monitor.away, monitor.troubled]).toEqual(["waiting", false, true]);
  advance(3_999); expect(phase()).toBe("waiting");
  advance(1); expect([phase(), monitor.away]).toEqual(["reconnecting", true]);
  advance(6_000); expect(monitor.snapshot()).toMatchObject({ phase: "unreachable", cause: "unknown" });
  monitor.probed("refused"); expect(monitor.snapshot().cause).toBe("refused");
  const lostAt = monitor.snapshot().since!;
  advance(5_000); monitor.found();
  expect(monitor.snapshot()).toMatchObject({ phase: "back", interruption: { from: lostAt, to: now, cause: "refused" } });
  advance(2_000); expect(phase()).toBe("connected");
  // A short drop says nothing at all.
  phases.length = 0;
  monitor.lost(); advance(1_500); monitor.found();
  expect(phases).toEqual(["waiting", "connected"]);
  // C13: the Mac's own notice makes the cause certain at once; it's forgotten once the Host is back.
  monitor.hostEvent({ power: { sleeping: true, since: "2026-12-05T19:23:00.000Z", reason: "lid", onPower: false } });
  expect(phase()).toBe("connected");
  monitor.lost();
  expect(monitor.snapshot()).toMatchObject({ phase: "unreachable", cause: "asleep" });
  monitor.found();
  expect(monitor.snapshot()).toMatchObject({ phase: "back", interruption: { cause: "asleep", reason: "lid" }, power: { sleeping: false } });
  advance(2_000);
  // This device offline beats everything, at once; back online, the cause is open again until the Host answers.
  online = false; monitor.network(false);
  expect(monitor.snapshot()).toMatchObject({ phase: "unreachable", cause: "offline" });
  online = true; monitor.network(true);
  expect(monitor.snapshot()).toMatchObject({ phase: "unreachable", cause: "unknown" });
  monitor.found(); advance(2_000);
  // Closing, Tailscale and a refusal are certain too.
  for (const [cause, act] of [["closed", () => monitor.hostEvent({ closing: true })], ["tailnet", () => monitor.probed("tailnet")]] as const) {
    monitor.lost(); act();
    expect(monitor.snapshot()).toMatchObject({ phase: "unreachable", cause });
    monitor.found(); advance(2_000);
  }
  // A stream quiet for 50 s is gone; a sleep notice followed by 15 s of pings was a sleep that didn't happen.
  advance(50_001); monitor.watch(); expect(phase()).toBe("waiting");
  monitor.found();
  monitor.hostEvent({ power: { sleeping: true, since: "2026-12-05T19:23:00.000Z", reason: "idle" } });
  advance(16_000); monitor.heard();
  expect(monitor.snapshot().power?.sleeping).toBe(false);
  // Signed out: a fresh start, nothing remembered.
  monitor.hostEvent({ power: { sleeping: true, since: "2026-12-05T19:23:00.000Z", reason: "lid" } });
  monitor.lost(); expect(monitor.away).toBe(true);
  monitor.reset();
  expect(monitor.snapshot()).toMatchObject({ phase: "connected", cause: null, since: null, power: null, interruption: null, probe: null, lastError: null });
  advance(20_000); expect(phase()).toBe("connected");
  // C4: what counts as the connection's own failure.
  for (const error of [new TypeError("Load failed"), new Error("Fetch is aborted"), new DOMException("x", "AbortError"), new DOMException("x", "TimeoutError"),
    Object.assign(new Error("Bad gateway"), { status: 502 }), new HostAwayError(), "The network connection was lost."]) expect(isNetworkError(error)).toBe(true);
  for (const error of [Object.assign(new Error("Not found"), { status: 404 }), new Error("Your API key was rejected"), Object.assign(new TypeError("x"), { status: 400 })])
    expect(isNetworkError(error)).toBe(false);
});

test("App shell CS-01 a Mac that goes to sleep: one amber pill names it at once, with no toasts, raw errors or read-receipt card; the chat says Offline; the pill opens the Computer tab's Connection card (reason, steps, details); the screen is paused; back, it says Connected and the tab keeps a line about it", async () => {
  await fixture(true, async ({ open, ids, bridgeSend, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_000);
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
    await page.waitForTimeout(500);
    // A notice alone, while the Host still answers, says nothing.
    expect(await page.getByTestId("connection-pill").count()).toBe(0);
    stopHost();
    const pill = page.getByTestId("connection-pill");
    await pill.waitFor({ timeout: 4_000 });
    expect([await pill.getAttribute("data-tone"), await pill.getAttribute("data-cause")]).toEqual(["away", "asleep"]);
    expect(await pill.innerText()).toMatch(/^Your (Mac|computer) is asleep$/);
    // C4, C5: what fails meanwhile (a refresh coming back into view, read receipts) stays quiet.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1_500);
    expect(await page.locator('[data-testid^="toast-"], .offline, [data-testid="chat-notice-feedback"]').count()).toBe(0);
    expect(await page.getByTestId("connection-pill").count()).toBe(1);
    // C6, C7: the header says Offline; the button stays Send.
    expect(await page.getByTestId("agent-presence-status").innerText()).toBe("Offline");
    await page.getByTestId("composer-input").fill("Hello");
    expect(await page.getByTestId("send").getAttribute("data-state")).toBe("send");
    await page.getByTestId("composer-input").fill("");
    await shot(page, "cs01-asleep-chat");
    // C3: the pill opens the Computer tab with the Connection card first.
    await pill.tap();
    await page.waitForFunction(() => location.hash === "#/computer");
    await page.getByTestId("connection-card").waitFor();
    expect(await page.getByTestId("connection-title").innerText()).toMatch(/is asleep$/);
    expect(await page.getByTestId("connection-since").innerText()).toMatch(/^Since .+ · lid closed · on battery$/);
    expect(await page.getByTestId("connection-steps").locator("li").count()).toBeGreaterThanOrEqual(2);
    await page.getByTestId("connection-next-time").waitFor();
    expect(await page.getByTestId("connection-details").isVisible()).toBe(false);
    await page.getByTestId("connection-details-toggle").tap();
    expect(await page.getByTestId("connection-details").innerText()).toContain("127.0.0.1");
    // C10, C11: the rest of the page keeps what it showed; the screen says it's paused.
    expect(await page.getByTestId("computer-error").count()).toBe(0);
    await page.waitForFunction(() => /^Paused: your (Mac|computer) is asleep$/.test(document.querySelector('[data-testid="desktop-status"]')?.textContent ?? ""), null, { timeout: 4_000 });
    await shot(page, "cs01-asleep-card");
    // C12: back, "Connected" for a moment, the card goes and the tab keeps a line about it.
    await startHost();
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.textContent === "Connected", null, { timeout: 15_000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="connection-pill"]'), null, { timeout: 5_000 });
    expect(await page.getByTestId("connection-card").count()).toBe(0);
    await page.getByTestId("computer-last-away").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("computer-last-away").innerText()).toMatch(/^Your (Mac|computer) was asleep .+–.+ \(lid closed\)\.$/);
    expect(await page.locator('[data-testid^="toast-"]').count()).toBe(0);
    await shot(page, "cs01-back");
    expect(errors).toEqual([]);
    await page.context().close();
  });
}, 120_000);

test("App shell CS-02 mid-reply, the Host goes away: the header says Offline and the button is Send; messages written meanwhile wait on this device with Cancel (kept in its store), wait for the reply to finish, and go once each, in order, when it's back", async () => {
  await fixture(true, async ({ open, ids, api, stopHost, startHost }) => {
    const id = ids.sides[1];
    const page = await open(390, { hash: `#/c/${id}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await page.waitForTimeout(1_000);
    // A reply that takes a while is going on when the Host stops answering.
    expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Slow task 8", requestId: crypto.randomUUID() })).status).toBe(202);
    await page.waitForFunction(() => document.querySelector('[data-testid="send"]')?.getAttribute("data-state") === "stop", null, { timeout: 8_000 });
    stopHost();
    await hostAwayOn(page);
    // C6, C7: Offline, never Thinking; Send, not Stop (Stop needs the Host).
    expect(await page.getByTestId("agent-presence-status").innerText()).toBe("Offline");
    await box.fill("First while away");
    expect(await page.getByTestId("send").getAttribute("data-state")).toBe("send");
    await box.fill("");
    for (const text of ["First while away", "Second while away", "Third while away"]) { await box.fill(text); await page.getByTestId("send").tap(); }
    await until(async () => await page.getByTestId("queued-message").count() === 3, "three waiting messages");
    for (const line of await page.getByTestId("queued-status").allInnerTexts()) expect(line).toMatch(/^Waiting to send\s*Cancel$/);
    expect(await page.getByTestId("queued-message").locator(".bubble").allInnerTexts()).toEqual(["First while away", "Second while away", "Third while away"]);
    // Cancel gives the words back to the box.
    await page.getByTestId("queued-message").nth(2).getByTestId("queued-cancel").tap();
    await until(async () => await page.getByTestId("queued-message").count() === 2, "two waiting messages");
    expect(await box.inputValue()).toBe("Third while away");
    await box.fill("");
    const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("ox.queue.")).flatMap(([, value]) => (JSON.parse(value) as { text: string }[]).map(item => item.text)));
    expect(await stored()).toEqual(["First while away", "Second while away"]);
    expect(await page.locator('[data-testid^="toast-"]').count()).toBe(0);
    await shot(page, "cs02-waiting");
    await startHost();
    for (const deadline = Date.now() + 40_000; Date.now() < deadline; await Bun.sleep(200)) {
      const texts = await userTexts(api, id);
      if (texts.includes("First while away") && texts.includes("Second while away")) break;
    }
    const texts = await userTexts(api, id);
    expect(texts.filter(text => text === "First while away").length).toBe(1);
    expect(texts.filter(text => text === "Second while away").length).toBe(1);
    expect(texts.indexOf("Slow task 8")).toBeLessThan(texts.indexOf("First while away"));
    expect(texts.indexOf("First while away")).toBeLessThan(texts.indexOf("Second while away"));
    expect(texts).not.toContain("Third while away");
    await until(async () => (await stored()).length === 0, "an empty store");
    await until(async () => await page.getByTestId("queued-status").count() === 0, "no waiting lines");
    await page.context().close();
  });
}, 150_000);

test("App shell CS-03 while the Host is away: \"+\" shows its choices greyed with one line, a long press keeps Copy and Select only, a change elsewhere says once why it can't happen, and pages stay readable", async () => {
  // Decision 0105 (step 3, 3d): with OPENOX_OFFLINE_EDITS a side chat's pin waits on the device instead, so this example of a change that says why it
  // can't be made runs without it (OE-15 covers what still waits for the Host with it on).
  await gatesOff(["OPENOX_OFFLINE_EDITS"], () => fixture(true, async ({ open, ids, stopHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true });
    const reply = page.locator(".message-part > .message-text").first();
    await reply.waitFor();
    await page.waitForTimeout(1_000);
    stopHost();
    await hostAwayOn(page);
    // C8
    await page.getByTestId("attach").tap();
    const sheet = page.getByTestId("plus-sheet");
    await sheet.waitFor();
    // Decision 0081 (with its gate): photos and files wait with the message, so only what needs the Host is greyed (Services, the model).
    const keeping = process.env.OPENOX_OFFLINE_COPY === "1";
    expect(await page.getByTestId("plus-note").innerText()).toMatch(keeping ? /^Photos and files wait with your message until your (Mac|computer) is back\.$/ : /^Available when your (Mac|computer) is back$/);
    const greyed = await sheet.locator(".plus-tile, .plus-row").evaluateAll(buttons => buttons.map(button => (button as HTMLButtonElement).disabled));
    expect([greyed.every(Boolean), greyed.some(Boolean)]).toEqual([!keeping, true]);
    await shot(page, "cs03-plus");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    // C9
    const box = (await reply.boundingBox())!;
    await touchAt(page, box.x + Math.min(60, box.width / 2), box.y + Math.min(20, box.height / 2), 700);
    await page.getByTestId("press-layer").waitFor();
    const enabled = await page.getByTestId("press-menu").locator(".press-item").evaluateAll(items => items.map(item => [item.textContent, !(item as HTMLButtonElement).disabled]));
    expect(enabled.filter(([, on]) => on).map(([label]) => label)).toEqual(["Copy", "Select"]);
    expect(await page.getByTestId("press-reactions").locator("button").evaluateAll(buttons => buttons.every(button => (button as HTMLButtonElement).disabled))).toBe(true);
    expect(await page.getByTestId("press-away-note").innerText()).toMatch(/back$/);
    await shot(page, "cs03-press");
    await page.keyboard.press("Escape");
    await page.getByTestId("press-layer").waitFor({ state: "detached" });
    // C10: a change asked for says so once, with a way to the Computer tab; pages already seen stay readable.
    await page.getByTestId("app-tab-goals").tap();
    await page.waitForTimeout(800);
    await page.getByTestId("app-tab-chat").tap();
    await page.waitForTimeout(500);
    expect(await page.locator('[data-testid="toast-error"]').count()).toBe(0);
    await openSidebar(page);
    const row = page.getByTestId(`conversation-${ids.sides[1]}`);
    await row.evaluate(element => element.scrollIntoView({ block: "center" }));
    await settle(page);
    const rect = (await row.boundingBox())!;
    await touchAt(page, rect.x + 60, rect.y + rect.height / 2, 700);
    await page.getByTestId("row-menu").waitFor();
    await page.locator('[data-testid="row-menu"] .press-item', { hasText: /^Pin$/ }).tap();
    const toast = page.getByTestId("toast-info");
    await toast.waitFor();
    expect(await toast.innerText()).toMatch(/Can't do that right now: your (Mac|computer) can't be reached\.|Can't do that while your (Mac|computer) is asleep\./);
    expect(await page.locator('[data-testid="toast-error"]').count()).toBe(0);
    await page.context().close();
  }));
}, 120_000);

test("App shell CS-04 each cause gets its own pill: this device offline, Tailscale off (the iPhone app's check), OpenOx closing, and otherwise reconnecting then can't reach; Try again and Switch Host are on the card", async () => {
  await fixture(true, async ({ open, ids, host, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, native: true });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_000);
    const back = async () => {
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
      await page.waitForFunction(() => !document.querySelector('[data-testid="connection-pill"]'), null, { timeout: 8_000 });
    };
    // This device offline: at once.
    await page.context().setOffline(true);
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-cause") === "offline", null, { timeout: 4_000 });
    expect(await pillText(page)).toBe("You're offline");
    await page.context().setOffline(false);
    await back();
    // Tailscale off: the iPhone app's own check names it.
    await page.evaluate(() => { (window as unknown as { __probe: string }).__probe = "tailnet"; });
    stopHost();
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-cause") === "tailnet", null, { timeout: 8_000 });
    expect(await pillText(page)).toBe("Tailscale is off on this iPhone");
    await page.getByTestId("connection-pill").tap();
    await page.getByTestId("connection-card").waitFor();
    expect(await page.getByTestId("connection-steps").innerText()).toContain("Tailscale");
    await page.getByTestId("connection-switch-host").tap();
    expect(await page.evaluate(() => (window as unknown as { __native: { hosts?: number } }).__native.hosts)).toBe(1);
    await page.getByTestId("connection-retry").tap();
    await page.waitForTimeout(600);
    expect(await page.getByTestId("connection-card").count()).toBe(1);
    await shot(page, "cs04-tailnet-card");
    await page.evaluate(() => { delete (window as unknown as { __probe?: string }).__probe; });
    await startHost();
    await back();
    // OpenOx closing says so at once.
    host.emit({ type: "host", closing: true });
    await page.waitForTimeout(300);
    stopHost();
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-cause") === "closed", null, { timeout: 4_000 });
    expect(await pillText(page)).toMatch(/^OpenOx isn't running on your (Mac|computer)$/);
    await startHost();
    await back();
    // No cause known: nothing for 4 s, then grey "Reconnecting…", then "Can't reach" from 10 s.
    stopHost();
    const started = Date.now();
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-tone") === "reconnecting", null, { timeout: 8_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(3_500);
    expect(await pillText(page)).toBe("Reconnecting…");
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-tone") === "away", null, { timeout: 10_000 });
    expect(await pillText(page)).toMatch(/^Can't reach your (Mac|computer)$/);
    expect(await page.locator('[data-testid^="toast-"]').count()).toBe(0);
    await startHost();
    await back();
    await page.context().close();
  });
}, 180_000);

test("App shell CS-05 with the gate off a lost Host shows the old banner and no pill", async () => {
  await fixture(false, async ({ open, ids, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(800);
    stopHost();
    await page.locator(".offline").waitFor({ timeout: 8_000 });
    await page.waitForTimeout(4_500);
    expect(await page.getByTestId("connection-pill").count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(false);
    await startHost();
    await page.locator(".offline").waitFor({ state: "detached", timeout: 15_000 });
    await page.context().close();
  });
}, 90_000);

test("App shell CS-06 the Mac app's sleep and wake reach every device as host events, the Host logs them and keeps the last sleep; Keep awake is saved and passed to the Mac app; the gate off has neither", async () => {
  await fixture(true, async ({ api, bridgeSend, bridgeMessages, host }) => {
    const stream = await api("/api/events");
    const reader = stream.body!.getReader(), decoder = new TextDecoder();
    let text = "";
    const heard = async (pattern: RegExp) => {
      for (const deadline = Date.now() + 5_000; Date.now() < deadline;) {
        if (pattern.test(text)) return;
        const chunk = await Promise.race([reader.read(), Bun.sleep(500).then(() => null)]);
        if (chunk?.value) text += decoder.decode(chunk.value);
      }
      throw new Error(`No ${pattern} in ${text}`);
    };
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
    // The power object, then the event ends (or, with 0080's gate, the readiness follows).
    await heard(/event: host\ndata: \{"type":"host","power":\{"sleeping":true,"since":"[^"]+","reason":"lid","onPower":false\}[,}]/);
    bridgeSend({ type: "power", state: "awake", onPower: true });
    await heard(/"sleeping":false.*"lastSleep":\{"from":"[^"]+","to":"[^"]+","reason":"lid"\}/);
    await reader.cancel();
    const logged = host.logs.page({ category: "computer" }).logs.map(row => row.message);
    expect(logged).toContain("host sleeping reason=lid power=battery");
    expect(logged.some(message => /^host awake after=\d+s$/.test(message))).toBe(true);
    const status = await (await api("/api/computer")).json() as { power: { sleeping: boolean; lastSleep?: { reason?: string } }; keepAwake: boolean };
    expect(status.power).toMatchObject({ sleeping: false, lastSleep: { reason: "lid" } });
    expect(status.keepAwake).toBe(false);
    expect((await api("/api/computer/keep-awake", "PUT", { on: "yes" })).status).toBe(400);
    const turned = await api("/api/computer/keep-awake", "PUT", { on: true });
    expect(turned.status).toBe(200);
    expect(((await turned.json()) as { keepAwake: boolean }).keepAwake).toBe(true);
    expect(host.settings.keepAwakeOnPower).toBe(true);
    await until(async () => bridgeMessages.some(message => message.type === "keep-awake" && message.on === true), "keep-awake on at the bridge");
    expect((await api("/api/computer/keep-awake", "PUT", { on: false })).status).toBe(200);
    await until(async () => bridgeMessages.filter(message => message.type === "keep-awake").at(-1)?.on === false, "keep-awake off at the bridge");
  });
  await fixture(false, async ({ api, bridgeMessages }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(404);
    const status = await (await api("/api/computer")).json() as Record<string, unknown>;
    expect("power" in status || "keepAwake" in status).toBe(false);
    await Bun.sleep(300);
    expect(bridgeMessages.some(message => message.type === "keep-awake")).toBe(false);
  });
}, 90_000);

// Decision 0080 (WR, 0068's round 10): where OpenOx runs and whether it keeps working while the person is away.
const ready = (overrides: Record<string, unknown> = {}) => ({ type: "readiness", laptop: false, onPower: true, lid: null, externalDisplays: 1, loginItem: "enabled",
  autoStart: true, keepAwakeHeld: true, ...overrides });
type ReadinessView = { computer: string; kind: string | null; label: string; reason?: string; rows: { id: string; ok: boolean; approval?: boolean }[]; keepAwake: boolean };
async function alwaysOnFixture(on: boolean, work: (fixture: Fixture) => Promise<void>, extra: Record<string, string> = {}) {
  const keys = ["OPENOX_ALWAYS_ON", ...Object.keys(extra)], prior = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  if (on) process.env.OPENOX_ALWAYS_ON = "1"; else delete process.env.OPENOX_ALWAYS_ON;
  Object.assign(process.env, extra);
  try { await fixture(true, work); }
  finally { for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
const readinessOf = async (api: Fixture["api"]) => await (await api("/api/computer/readiness")).json() as ReadinessView;
const whereText = (page: Page) => page.getByTestId("app-sidebar-where").innerText().then(text => text.replace(/\s+/g, " ").trim());

test("App shell WR-01 (decision 0080) without OPENOX_ALWAYS_ON nothing new: no readiness, no line under the agent's name, no Always-on card, no Runs on, and Keep awake as before", async () => {
  await alwaysOnFixture(false, async ({ api, open, bridgeSend }) => {
    bridgeSend(ready());
    expect((await api("/api/computer/readiness")).status).toBe(404);
    expect((await api("/api/computer/login-item", "PUT", { on: true })).status).toBe(404);
    expect("readiness" in await (await api("/api/computer")).json()).toBe(false);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.alwaysOn).toBeUndefined();
    const page = await open(1280, { hash: "#/computer" });
    await page.getByTestId("computer-keep-awake-row").waitFor();
    expect(await page.getByTestId("app-sidebar-where").count()).toBe(0);
    expect(await page.getByTestId("computer-always-on").count()).toBe(0);
    // The empty Always-on slot takes no row (and no second gap) in the page's grid.
    const [between, gap] = await page.evaluate(() => {
      const slot = document.querySelector(".computer-always-on-slot")!, before = slot.previousElementSibling!.getBoundingClientRect(), after = slot.nextElementSibling!.getBoundingClientRect();
      return [after.top - before.bottom, parseFloat(getComputedStyle(slot.parentElement!).rowGap)];
    });
    expect(between).toBe(gap);
  });
}, 90_000);

test("App shell WR-02/04/08 (decision 0080) the Host turns the Mac app's readings into one label and a checklist, measured: a desktop with everything on is Always on; no Mac app is Not checked; readings that don't change or don't parse send nothing", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, host, stopHost, startHost }) => {
    // WR-04: before the Mac app reports, nothing is claimed.
    const unknown = await readinessOf(api);
    expect(unknown).toMatchObject({ computer: "App shell fixture", kind: null, label: "notChecked", rows: [] });
    // Its routes answer without screen sharing and computer use too (they route the rest of /api/computer).
    const others = ["OPENOX_REMOTE_CONTROL", "OPENOX_COMPUTER_USE"];
    for (const key of others) process.env[key] = "0";
    try { expect([(await api("/api/computer/readiness")).status, (await api("/api/computer/login-item", "PUT", { on: true })).status]).toEqual([200, 403]); }
    finally { for (const key of others) process.env[key] = "1"; }
    const page = await open(1280, { hash: "#/computer" });
    await page.getByTestId("computer-always-on").waitFor();
    expect(await whereText(page)).toBe("On App shell fixture");
    expect(await page.getByTestId("computer-always-on-label").innerText()).toBe("Not checked");
    expect(await page.getByTestId("computer-always-on-line").innerText()).toBe("Open the OpenOx app on this computer to check.");
    // Keep awake stays switchable while nothing is measured (an older Mac app sends no readings), where 0064 put it.
    await page.getByTestId("computer-keep-awake-row").waitFor();
    // WR-08: one host event per change; a repeat or an invalid reading sends nothing.
    const events: string[] = [];
    const emit = host.emit.bind(host);
    host.emit = event => { if (event.type === "host" && event.readiness) events.push(JSON.stringify(event.readiness)); emit(event); };
    bridgeSend(ready({ keepAwakeHeld: false }));
    bridgeSend(ready({ keepAwakeHeld: false }));
    bridgeSend({ ...ready(), loginItem: "maybe" });
    bridgeSend({ ...ready(), externalDisplays: -1 });
    await until(async () => (await readinessOf(api)).kind === "desktop", "the desktop's readings");
    await Bun.sleep(300);
    expect(events).toHaveLength(1);
    // Keep awake off: the Mac may sleep.
    expect(await readinessOf(api)).toMatchObject({ label: "pauses", reason: "keepAwakeOff" });
    // WR-02: Keep awake on, but not yet held while on power: still not Always on (a request isn't the effective state).
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    expect(await readinessOf(api)).toMatchObject({ label: "pauses", reason: "keepAwakeNotHeld", keepAwake: true });
    await until(async () => (await page.getByTestId("always-on-row-awake").innerText().catch(() => "")).includes("Keeping it awake hasn't taken effect yet."), "the awake row's fix");
    bridgeSend(ready());
    await until(async () => (await readinessOf(api)).label === "alwaysOn", "always on");
    const on = await readinessOf(api);
    expect(on.rows.map(row => [row.id, row.ok])).toEqual([["login", true], ["awake", true], ["away", false]]);
    await until(async () => await whereText(page) === "On App shell fixture · Always on", "the line says Always on");
    expect(await page.getByTestId("computer-always-on-label").innerText()).toBe("Always on");
    // Now Keep awake is one of the card's rows, and only there.
    expect([await page.getByTestId("computer-keep-awake-row").count(), await page.getByTestId("always-on-keep-awake").count()]).toEqual([0, 1]);
    // Reachable away from home doesn't change the label; the line says so.
    expect(await page.getByTestId("computer-always-on-line").innerText()).toBe("Only reachable at home.");
    expect(await texts(page, '[data-testid="always-on-rows"] .always-on-title')).toEqual(["Opens when you log in", "Stays awake while plugged in", "Reachable away from home"]);
    expect(await page.getByTestId("always-on-row-away").getAttribute("data-ok")).toBe("false");
    await page.getByTestId("always-on-tailscale").waitFor();
    // An empty reading changes nothing.
    bridgeSend({ type: "readiness" });
    expect((await readinessOf(api)).label).toBe("alwaysOn");
    // The Mac app's bridge goes (here with its Host): nothing is claimed until the app reports again.
    stopHost();
    await startHost();
    expect(await readinessOf(api)).toMatchObject({ label: "notChecked", rows: [] });
  });
}, 120_000);

test("App shell WR-02b (decision 0080) the line on any page: read when the page opens, then live as the Mac app's readings and Keep awake change, in each state's words (Chinese keeps spaces around the name); a tap opens the Computer tab; the card says when the Mac last slept", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, ids, host }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    bridgeSend(ready({ laptop: true, onPower: false, keepAwakeHeld: false, lid: "open", externalDisplays: 0 }));
    await until(async () => (await readinessOf(api)).label === "pauses", "a laptop on battery");
    // Read when the page opens: a chat, not the Computer tab (which reads it for its card).
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    const line = async (target = page) => await whereText(target).catch(() => "");
    await until(async () => await line() === "On App shell fixture · Pauses when it sleeps", "Pauses when it sleeps, from the start");
    // Then live, from the Host's readiness alone.
    bridgeSend(ready({ loginItem: "notRegistered" }));
    await until(async () => await line() === "On App shell fixture · Stops if it restarts", "Stops if it restarts");
    bridgeSend(ready());
    await until(async () => await line() === "On App shell fixture · Always on", "Always on");
    // On a page that isn't a chat or the Computer tab (where nothing else redraws the sidebar), the same.
    const feed = await open(1280, { hash: "#/feed" });
    await until(async () => await line(feed) === "On App shell fixture · Always on", "Always on, on the Feed");
    bridgeSend(ready({ loginItem: "notRegistered" }));
    await until(async () => await line(feed) === "On App shell fixture · Stops if it restarts", "Stops if it restarts, on the Feed");
    bridgeSend(ready());
    await until(async () => await line(feed) === "On App shell fixture · Always on" && await line() === "On App shell fixture · Always on", "Always on again");
    await feed.context().close();
    // Keep awake turned off from another device: this one says so too.
    expect((await api("/api/computer/keep-awake", "PUT", { on: false })).status).toBe(200);
    await until(async () => await line() === "On App shell fixture · Pauses when it sleeps", "Pauses, once Keep awake is off elsewhere");
    // Chinese keeps a space between its words and the Latin name (as written: innerText would put breaks between the line's parts anyway).
    const zh = await open(1280, { hash: `#/c/${ids.main}`, language: "zh" });
    const written = async () => ((await zh.getByTestId("app-sidebar-where").textContent().catch(() => "")) ?? "").trim();
    await until(async () => await written() === "在 App shell fixture 上 · 睡眠时暂停", "the Chinese line");
    await zh.context().close();
    // A tap opens the Computer tab's card.
    await page.getByTestId("app-sidebar-where").click();
    await page.waitForFunction(() => location.hash === "#/computer");
    await page.getByTestId("computer-always-on").waitFor();
    // Always on and reachable away from home; the Mac sleeps and wakes: the card says when it last slept, live.
    host.publicOrigin = "https://qa-mac.example.ts.net";
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    await until(async () => (await readinessOf(api)).rows.every(row => row.ok), "every row passes");
    expect(await page.getByTestId("computer-always-on-line").count()).toBe(0);
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: true });
    bridgeSend({ type: "power", state: "awake", onPower: true });
    await until(async () => /^Last asleep \d{1,2}:\d{2}\s?(AM|PM)–\d{1,2}:\d{2}\s?(AM|PM) · lid closed$/.test(await page.getByTestId("computer-always-on-line").innerText().catch(() => "")), "Last asleep, live");
  });
}, 90_000);

test("App shell WR-02c (decision 0080) a read of the readiness answered after a newer change came on the stream doesn't put the older state back", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, ids }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    bridgeSend(ready());
    await until(async () => (await readinessOf(api)).label === "alwaysOn", "Always on");
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    const line = async () => await whereText(page).catch(() => "");
    await until(async () => await line() === "On App shell fixture · Always on", "Always on, read at the start");
    // The page's next reads are answered with what the Host said before the change, but only after the change has come on the stream.
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/computer/readiness", async route => { const response = await route.fetch(); await held; await route.fulfill({ response }).catch(() => {}); });
    await page.reload();
    await Bun.sleep(1_500);
    bridgeSend(ready({ loginItem: "notRegistered" }));
    await until(async () => await line() === "On App shell fixture · Stops if it restarts", "the change, from the stream");
    release();
    await Bun.sleep(1_500);
    expect(await line()).toBe("On App shell fixture · Stops if it restarts");
  });
}, 90_000);

test("App shell WR-03 (decision 0080) a laptop is Always on only when every check passes: on battery, Keep awake off, Open at Login waiting for approval or off, and closed-display mode, each with its fix; switches only where they work", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, bridgeMessages }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    const laptop = (overrides: Record<string, unknown>) => ready({ laptop: true, lid: "open", externalDisplays: 0, ...overrides });
    const page = await open(1280, { hash: "#/computer" }), phone = await open(390, { hash: "#/computer", phone: true });
    const states: [Record<string, unknown>, string, string | undefined, string][] = [
      [{ onPower: false, keepAwakeHeld: false }, "pauses", "battery", "It's on battery."],
      [{ loginItem: "requiresApproval" }, "wontRestart", "approval", "macOS still needs your OK for Open at Login."],
      [{ loginItem: "notRegistered" }, "wontRestart", "loginItem", "OpenOx doesn't open when you log in."],
      [{ autoStart: false }, "wontRestart", "autoStart", "OpenOx opens when you log in, but doesn't start its Host by itself."],
      [{ lid: "closed", externalDisplays: 0 }, "pauses", "lid", "The lid is closed with no display connected."],
      [{ lid: "closed", externalDisplays: 1 }, "alwaysOn", undefined, "Only reachable at home."],
    ];
    for (const [overrides, label, reason, line] of states) {
      bridgeSend(laptop(overrides));
      await until(async () => { const now = await readinessOf(api); return now.label === label && now.reason === reason; }, `${label} ${reason ?? ""}`);
      const now = await readinessOf(api);
      expect(now.rows.map(row => row.id)).toEqual(["login", "power", "awake", "lid", "away"]);
      // Keep awake is on, and it holds only on power: on battery its row still passes.
      if (overrides.onPower === false) expect(now.rows.find(row => row.id === "awake")?.ok).toBe(true);
      // Never Always on while a row that matters fails.
      if (label === "alwaysOn") expect(now.rows.filter(row => row.id !== "away").every(row => row.ok)).toBe(true);
      else expect(now.rows.filter(row => row.id !== "away").some(row => !row.ok)).toBe(true);
      await until(async () => await page.getByTestId("computer-always-on-line").innerText().catch(() => "") === line, `the card says "${line}"`);
      await until(async () => await phone.getByTestId("computer-always-on-line").innerText().catch(() => "") === line, `the phone says "${line}"`);
      // A failing row says how to fix it.
      if (reason === "battery") expect(await page.getByTestId("always-on-row-power").innerText()).toContain("Plug in your Mac.");
      if (reason === "lid") expect(await page.getByTestId("always-on-row-lid").innerText()).toContain("Keep the lid open, or connect a display, keyboard and mouse.");
    }
    // The Mac's own browser has the Open at Login switch; a phone says where to change it.
    bridgeSend(laptop({ loginItem: "requiresApproval" }));
    await until(async () => await page.getByTestId("always-on-login-settings").count() === 1, "the approval fix");
    expect(await phone.getByTestId("always-on-login").count()).toBe(0);
    expect(await phone.getByTestId("always-on-row-login").innerText()).toContain("On App shell fixture, open System Settings › General › Login Items and turn on OpenOx.");
    await page.getByTestId("always-on-login-settings").click();
    await until(async () => bridgeMessages.some(message => message.type === "login-item-settings"), "System Settings asked of the Mac app");
    bridgeSend(laptop({ loginItem: "notRegistered" }));
    await until(async () => await page.getByTestId("always-on-login").count() === 1 && !(await page.getByTestId("always-on-login").isChecked()), "the login switch, off");
    const answered = page.waitForResponse(response => response.url().endsWith("/api/computer/login-item") && response.request().method() === "PUT");
    await page.getByTestId("always-on-login").click();
    await until(async () => bridgeMessages.some(message => message.type === "login-item" && message.on === true), "Open at Login asked of the Mac app");
    // macOS changed nothing: the Mac app answers with the same readings. The Host replies as soon as it does (not at its 5-second limit), and the switch goes back off.
    const sent = Date.now();
    bridgeSend(laptop({ loginItem: "notRegistered" }));
    const response = await answered;
    expect([response.status(), Date.now() - sent < 2_000]).toEqual([200, true]);
    await until(async () => await page.getByTestId("always-on-login").count() === 1 && !(await page.getByTestId("always-on-login").isChecked()), "the login switch, back off");
    // This time macOS registers it: the switch stays on and the row passes.
    await page.getByTestId("always-on-login").click();
    await until(async () => bridgeMessages.filter(message => message.type === "login-item" && message.on === true).length === 2, "Open at Login asked again");
    bridgeSend(laptop({ loginItem: "enabled" }));
    await until(async () => await page.getByTestId("always-on-row-login").getAttribute("data-ok") === "true" && await page.getByTestId("always-on-login").isChecked(), "the login switch, on");
    expect((await api("/api/computer/login-item", "PUT", { on: true })).status).toBe(403);
    // Keep awake works from any device, as 0064 built it.
    await phone.getByTestId("always-on-keep-awake").click();
    await until(async () => (await readinessOf(api)).keepAwake === false, "keep awake off from the phone");
    await until(async () => bridgeMessages.filter(message => message.type === "keep-awake").at(-1)?.on === false, "keep awake off at the bridge");
    // On battery with Keep awake off, plugging in comes first.
    bridgeSend(laptop({ onPower: false, keepAwakeHeld: false }));
    await until(async () => (await readinessOf(api)).reason === "battery", "on battery, said first");
    // The Mac app's "Keep OpenOx running?" turns Keep awake on through its Host.
    bridgeSend({ type: "keep-awake-set", on: true });
    await until(async () => (await readinessOf(api)).keepAwake === true, "keep awake on from the Mac app");
    await shot(page, "wr03-laptop-1280");
    await shot(phone, "wr03-laptop-390");
  });
}, 150_000);

test("App shell WR-05/06 (decision 0080) scheduled work says where it runs, with Make it always on while the Mac may sleep; a run that fell due while the Mac slept says so", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, ids, host }) => {
    const response = await api("/api/schedules", "POST", { name: "Morning digest", prompt: "Summarize my morning.",
      recurrence: { type: "daily", hour: 7, minute: 0, timeZone: "UTC" }, enabled: true });
    const created = await response.json() as { schedule: { id: string } };
    expect([response.status, JSON.stringify(created).slice(0, 300)]).toEqual([201, expect.stringContaining("Morning digest")]);
    bridgeSend(ready({ laptop: true, onPower: false, keepAwakeHeld: false, lid: "open", externalDisplays: 0 }));
    await until(async () => (await readinessOf(api)).label === "pauses", "a laptop on battery");
    // WR-06: the Mac sleeps; a run that falls due then (here, asked for while it sleeps) runs late, and its row says so.
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
    await Bun.sleep(50);
    expect((await api(`/api/schedules/${created.schedule.id}/run`, "POST")).status).toBe(200);
    type Row = { id: string; runs: { at: number; asleepAt?: number }[] };
    await until(async () => ((await (await api("/api/schedules")).json()) as { schedules: Row[] }).schedules
      .find(row => row.id === created.schedule.id)?.runs[0]?.asleepAt !== undefined, "the run's due time while asleep");
    // With the gate off again, the run's row says nothing about the Mac's sleep.
    process.env.OPENOX_ALWAYS_ON = "0";
    try {
      const rows = ((await (await api("/api/schedules")).json()) as { schedules: Row[] }).schedules;
      expect(rows.find(row => row.id === created.schedule.id)!.runs.map(run => "asleepAt" in run)).toEqual([false]);
    } finally { process.env.OPENOX_ALWAYS_ON = "1"; }
    // A run that starts on time isn't said to have waited, even with the Mac's sleep notice in (it ran, so the Host was up).
    process.env.OX_LATE_RUN_MS = "600000";
    try {
      expect((await api(`/api/schedules/${created.schedule.id}/run`, "POST")).status).toBe(200);
      const runs = async () => ((await (await api("/api/schedules")).json()) as { schedules: Row[] }).schedules.find(row => row.id === created.schedule.id)!.runs;
      await until(async () => (await runs()).length === 2, "the second run");
      expect((await runs()).map(run => run.asleepAt === undefined)).toEqual([true, false]);
    } finally { process.env.OX_LATE_RUN_MS = "0"; }
    bridgeSend({ type: "power", state: "awake", onPower: false });
    // Awake again, the last sleep still covers the run's due time (how a run that fell due overnight is told, when it runs at waking), and now isn't asleep.
    const due = ((await (await api("/api/schedules")).json()) as { schedules: Row[] }).schedules.find(row => row.id === created.schedule.id)!.runs.find(run => run.asleepAt !== undefined)!.asleepAt!;
    await until(async () => !!host.computer?.asleepAt(due) && !host.computer.asleepAt(Date.now()), "the last sleep covers the run's due time");
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId("muse-agent").waitFor();
    const count = page.getByTestId("muse-task-count");
    if (await count.getAttribute("aria-expanded") !== "true") await count.click();
    expect(await page.locator("#muse-task-list [data-testid=task-runs-on]").innerText()).toContain("Runs on App shell fixture · pauses while it sleeps");
    await page.getByTestId(`muse-task-${created.schedule.id}`).click();
    const dialog = page.getByTestId("task-dialog");
    await dialog.waitFor();
    expect(await dialog.getByTestId("task-runs-on").innerText()).toMatch(/^Runs on App shell fixture · pauses while it sleeps\s*Make it always on$/);
    await dialog.getByTestId("task-history").click();
    expect(await dialog.getByTestId("task-runs").innerText()).toMatch(/Ran at .+ — the Mac was asleep at .+/);
    await shot(page, "wr05-task-dialog");
    // Make it always on opens the Computer tab's card.
    await dialog.getByTestId("task-always-on").click();
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => location.hash === "#/computer");
    await page.getByTestId("computer-always-on").waitFor();
    // Once it's always on, scheduled work just says where it runs.
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    bridgeSend(ready());
    await until(async () => (await readinessOf(api)).label === "alwaysOn", "always on");
    await page.goto(page.url().replace(/#.*$/, `#/c/${ids.main}`));
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId("muse-agent").waitFor();
    if (await page.getByTestId("muse-task-count").getAttribute("aria-expanded") !== "true") await page.getByTestId("muse-task-count").click();
    await until(async () => (await page.locator("#muse-task-list [data-testid=task-runs-on]").innerText()).trim() === "Runs on App shell fixture", "Runs on, without the pause");
    // Won't start again after a restart: Make it always on comes back, live in the open panel. With more than three tasks, See all says where they run too.
    bridgeSend(ready({ loginItem: "notRegistered" }));
    await until(async () => /^Runs on App shell fixture\s*Make it always on$/.test((await page.locator("#muse-task-list [data-testid=task-runs-on]").innerText().catch(() => "")).trim()), "Make it always on, live");
    for (const name of ["Evening digest", "Weekly review", "Price check"]) {
      expect((await api("/api/schedules", "POST", { name, prompt: `Do ${name}.`, recurrence: { type: "daily", hour: 9, minute: 0, timeZone: "UTC" }, enabled: true })).status).toBe(201);
    }
    await page.goto(page.url().replace(/#.*$/, `#/c/${ids.main}`));
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId("muse-agent").waitFor();
    if (await page.getByTestId("muse-task-count").getAttribute("aria-expanded") !== "true") await page.getByTestId("muse-task-count").click();
    await until(async () => /^Runs on App shell fixture\s*Make it always on$/.test((await page.locator("#muse-task-list [data-testid=task-runs-on]").innerText().catch(() => "")).trim()), "Runs on, with Make it always on");
    await page.getByTestId("muse-tasks-all").click();
    const all = page.getByTestId("tasks-all-dialog");
    await all.waitFor();
    expect((await all.getByTestId("task-runs-on").innerText()).trim()).toMatch(/^Runs on App shell fixture\s*Make it always on$/);
  }, { OX_LATE_RUN_MS: "0" });
}, 120_000);

test("App shell WR-06b (decision 0080) a stored run's asleep time is checked when schedules load: never after the run itself", async () => {
  const state = await mkdtemp(join(tmpdir(), "ox-asleep-runs-"));
  try {
    const store = new ScheduleStore(state, () => {});
    await store.load();
    const now = Date.now();
    await store.create({ name: "Morning digest", prompt: "Summarize my morning.", services: [], condition: null, deadline: null, conversationId: 7,
      recurrence: { type: "daily", hour: 7, minute: 0, timeZone: "UTC" } }, now, { key: "digest", enabled: true });
    const file = join(state, "schedules.json"), saved = JSON.parse(await readFile(file, "utf8")) as { schedules: { runs?: unknown[] }[] };
    const loads = async (asleepAt: number) => {
      saved.schedules[0]!.runs = [{ at: now, outcome: "succeeded", asleepAt }];
      await Bun.write(file, JSON.stringify(saved));
      return await new ScheduleStore(state, () => {}).load().then(() => true, () => false);
    };
    expect([await loads(now - 60_000), await loads(now + 60_000)]).toEqual([true, false]);
  } finally { await rm(state, { recursive: true, force: true }); }
});

test("App shell WR-09 (decision 0080) screens in English light and Chinese dark, at 390 and 1280: the line (a long computer name is shortened, never the state) and the card in each state, with nothing clipped", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, ids, host }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    const states: [string, Record<string, unknown>][] = [
      ["pauses", { laptop: true, onPower: false, keepAwakeHeld: false, lid: "open", externalDisplays: 0 }],
      ["restart", { laptop: true, lid: "open", externalDisplays: 0, loginItem: "requiresApproval" }],
      ["always", {}],
    ];
    for (const [language, dark] of [["en", false], ["zh", true]] as const) for (const width of [390, 1280]) {
      const page = await open(width, { hash: "#/computer", language, dark, phone: width < 600 });
      for (const [name, overrides] of states) {
        bridgeSend(ready(overrides));
        const label = name === "pauses" ? "pauses" : name === "restart" ? "wontRestart" : "alwaysOn";
        await until(async () => await page.getByTestId("computer-always-on").getAttribute("data-label").catch(() => null) === label, `${name} on the card`);
        // Nothing in the card is cut off.
        expect(await page.locator('[data-testid="computer-always-on"] *:not(.visually-hidden)').evaluateAll(list => list.filter(element => element.scrollWidth > element.clientWidth + 1
          && getComputedStyle(element).overflow !== "visible").map(element => element.className))).toEqual([]);
        await shot(page, `wr09-${language}-${width}-${name}`);
      }
      if (width < 600) await page.getByTestId("app-menu-button").click();
      await until(async () => await page.getByTestId("app-sidebar-where").isVisible().catch(() => false), "the line");
      await shot(page, `wr09-${language}-${width}-line`);
      await page.context().close();
    }
    // A long computer name: the name is shortened, the state stays whole.
    (host as unknown as { hostID: string }).hostID = "Percy's MacBook Pro with a very long name for testing";
    bridgeSend(ready({ autoStart: false }));
    bridgeSend(ready());
    const narrow = await open(390, { hash: `#/c/${ids.main}`, phone: true });
    await narrow.getByTestId("app-menu-button").click();
    await until(async () => /Percy's MacBook Pro/.test(await narrow.getByTestId("app-sidebar-where").innerText().catch(() => "")), "the long name");
    const fit = await narrow.evaluate(() => {
      const name = document.querySelector<HTMLElement>(".where-computer")!, state = document.querySelector<HTMLElement>(".where-state")!, line = document.querySelector<HTMLElement>(".app-sidebar-where")!;
      return { nameShortened: name.scrollWidth > name.clientWidth, stateWhole: state.scrollWidth <= state.clientWidth + 1, inside: line.getBoundingClientRect().right <= document.querySelector<HTMLElement>(".app-sidebar")!.getBoundingClientRect().right + 1 };
    });
    expect(fit).toEqual({ nameShortened: true, stateWhole: true, inside: true });
    await shot(narrow, "wr09-long-name-390");
  });
}, 180_000);

test("App shell WR-07 (decision 0080) the line follows the connection: an asleep Mac is \"Asleep since\" its time, a Host that can't be reached is \"Can't reach it\"; the pill still leads to the Connection card", async () => {
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, stopHost }) => {
    expect((await api("/api/computer/keep-awake", "PUT", { on: true })).status).toBe(200);
    bridgeSend(ready());
    const page = await open(1280, { hash: "#/computer" });
    await until(async () => await whereText(page) === "On App shell fixture · Always on", "Always on");
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: true });
    await page.waitForTimeout(300);
    stopHost();
    await until(async () => /^On App shell fixture · Asleep since \d{1,2}:\d{2}\s?(AM|PM)$/.test(await whereText(page).catch(() => "")), "Asleep since");
    expect(await page.getByTestId("app-sidebar-where").getAttribute("data-state")).toBe("asleep");
    await page.getByTestId("connection-pill").waitFor();
    // The card keeps its checklist but doesn't vouch for Always on while the Mac sleeps.
    await until(async () => await page.getByTestId("computer-always-on-label").innerText().catch(() => "") === "Offline", "the card's chip says Offline");
    await shot(page, "wr07-asleep-1280");
  });
  await alwaysOnFixture(true, async ({ api, open, bridgeSend, stopHost }) => {
    bridgeSend(ready());
    const page = await open(390, { hash: "#/computer", phone: true });
    await page.getByTestId("computer-always-on").waitFor();
    stopHost();
    await page.getByTestId("connection-pill").waitFor({ timeout: 25_000 });
    await page.getByTestId("app-menu-button").click();
    await until(async () => await whereText(page).catch(() => "") === "On App shell fixture · Can't reach it", "Can't reach it");
  });
}, 150_000);

test("App shell Z4-01 a trackpad or mouse zooms the shared screen: a pinch (Ctrl with the wheel, or WebKit's gestures) zooms around the pointer and never reaches the Mac; watching, a scroll moves a zoomed screen and scrolls the page at the whole screen; controlling, a scroll goes to the Mac and ⌥ moves around; the bar and ⌘0 go back; a lost Host closes control and pauses the screen (C11)", async () => {
  await fixture(true, async ({ open, bridgeMessages, stopHost }) => {
    const page = await open(1280, { hash: "#/computer", phone: true, height: 760 });
    const stage = page.getByTestId("desktop-stage");
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
    const centre = async () => { const box = (await stage.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
    const wheel = (options: { deltaX?: number; deltaY?: number; ctrlKey?: boolean; altKey?: boolean }) => stage.evaluate((element, init) => {
      const box = element.getBoundingClientRect();
      return element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, ...init }));
    }, options);
    const level = () => page.getByTestId("desktop-zoom-level").innerText();
    const zoomed = () => stage.evaluate(element => element.hasAttribute("data-zoomed"));
    const scrollTop = () => page.evaluate(() => document.querySelector<HTMLElement>(".computer-page")!.scrollTop);
    const scrolls = () => bridgeMessages.filter(message => message.type === "input" && (message.event as { type: string }).type === "scroll").length;
    // Watching at the whole screen, a scroll is the page's (the screen is brought into view first, with room left to scroll).
    await page.evaluate(() => { document.querySelector<HTMLElement>(".computer-page")!.scrollTop = 400; });
    const { x, y } = await centre();
    expect(y).toBeLessThan(700);
    await page.mouse.move(x, y);
    const before = await scrollTop();
    await page.mouse.wheel(0, 240);
    await until(async () => await scrollTop() > before, "the page scrolled");
    // A pinch (Ctrl with the wheel) zooms; the bar shows the percent.
    expect(await wheel({ deltaY: -60, ctrlKey: true })).toBe(false);
    expect(await zoomed()).toBe(true);
    expect(Number((await level()).replace("%", ""))).toBeGreaterThan(150);
    // Zoomed, a scroll moves around the screen, not the page.
    const pageAt = await scrollTop(), left = () => page.locator(".desktop-stage .desktop-frame").first().evaluate(image => (image as HTMLElement).style.left);
    const start = await left();
    expect(await wheel({ deltaX: 80, deltaY: 0 })).toBe(false);
    expect(await left()).not.toBe(start);
    expect(await scrollTop()).toBe(pageAt);
    await shot(page, "z4-zoomed");
    // ⌘0 (or Ctrl+0) goes back to the whole screen; WebKit's gestures zoom too.
    await stage.focus();
    await page.keyboard.press("ControlOrMeta+0");
    await until(async () => !(await zoomed()), "the whole screen again");
    await stage.evaluate(element => {
      const box = element.getBoundingClientRect(), at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      element.dispatchEvent(Object.assign(new Event("gesturestart", { bubbles: true, cancelable: true }), at, { scale: 1 }));
      element.dispatchEvent(Object.assign(new Event("gesturechange", { bubbles: true, cancelable: true }), at, { scale: 2 }));
      element.dispatchEvent(Object.assign(new Event("gestureend", { bubbles: true, cancelable: true }), at, { scale: 2 }));
    });
    expect(await level()).toBe("200%");
    await page.getByTestId("desktop-zoom-in").click();
    expect(await level()).toBe("250%");
    await page.getByTestId("desktop-zoom-level").click();
    expect(await zoomed()).toBe(false);
    expect(await page.getByTestId("desktop-zoom").isVisible()).toBe(false);
    // Controlling: a scroll goes to the Mac; a pinch and ⌥ with a scroll don't.
    await page.getByTestId("desktop-control").click();
    await page.getByTestId("control-view").waitFor();
    await page.waitForTimeout(400);
    const sent = scrolls();
    await wheel({ deltaY: 120 });
    await until(async () => scrolls() > sent, "a scroll at the Mac");
    const after = scrolls();
    await wheel({ deltaY: -80, ctrlKey: true });
    expect(await zoomed()).toBe(true);
    await wheel({ deltaX: 60, deltaY: 60, altKey: true });
    await page.waitForTimeout(600);
    expect(scrolls()).toBe(after);
    await shot(page, "z4-control-zoomed");
    // C11: the Host going away closes full-screen control, and the screen says it's paused.
    stopHost();
    await page.getByTestId("control-view").waitFor({ state: "detached", timeout: 8_000 });
    await page.getByTestId("desktop-paused").waitFor();
    expect(await page.getByTestId("desktop-paused-note").innerText()).toMatch(/^Paused: your (Mac|computer) can't be reached$/);
    await shot(page, "cs-screen-paused");
    await page.context().close();
  });
}, 120_000);

test("App shell CS-09 a device signed out while it watched gets the pairing page with nothing \"away\": after the 10 s a lost Host would take, pairing again goes straight through", async () => {
  await fixture(true, async ({ api, open }) => {
    const page = await open(390, { phone: true });
    await page.getByTestId("app-tabbar").waitFor();
    await page.waitForTimeout(800);
    const { devices } = await (await api("/api/devices")).json() as { devices: { id: string; name: string }[] };
    const phone = devices.find(device => device.name === "QA phone")!;
    expect((await api(`/api/devices/${encodeURIComponent(phone.id)}`, "DELETE")).status).toBe(200);
    await page.getByTestId("pair-code").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(11_000);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(false);
    expect(await page.getByTestId("connection-pill").count()).toBe(0);
    const { code } = await (await api("/api/devices/pairing", "POST")).json() as { code: string };
    await page.getByTestId("pair-code").fill(code);
    await page.getByTestId("pair-submit").tap();
    await page.getByTestId("app-tabbar").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("pair-error").count()).toBe(0);
    await page.context().close();
  });
}, 90_000);

test("App shell CS-10 as the queue goes: a message on its way says Sending… with no Cancel, one cancelled meanwhile (in another, idle chat) stays unsent, and one the Host couldn't take for a moment (503) is tried again and sent once", async () => {
  await fixture(true, async ({ open, ids, api, origin, stopHost, startHost }) => {
    const [x, y] = [ids.sides[2]!, ids.sides[1]!];
    const page = await open(390, { hash: `#/c/${y}` });
    const box = page.getByTestId("composer-input");
    const visit = async (id: number) => {
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, id);
      await page.waitForFunction(id => location.hash === `#/c/${id}` && !!document.querySelector('[data-testid="composer-input"]'), id);
      await page.waitForTimeout(600);
    };
    await box.waitFor();
    await page.waitForTimeout(800);
    await visit(x);
    stopHost();
    await hostAwayOn(page);
    const queue = async (text: string) => { await box.fill(text); await page.getByTestId("send").tap(); await page.locator('[data-testid="queued-message"]', { hasText: text }).waitFor(); };
    // In order: Alpha (this chat, slow to arrive), Gamma (the other chat, cancelled while Alpha is on its way), Beta (this chat, refused once).
    await queue("Alpha while away");
    await visit(y);
    await queue("Gamma while away");
    await visit(x);
    await queue("Beta while away");
    let refused = false, alphaArrived = false;
    await page.route(`${origin}/api/conversations/*/messages`, async route => {
      const text = (JSON.parse(route.request().postData() ?? "{}") as { text?: string }).text;
      if (text === "Alpha while away") { alphaArrived = true; await Bun.sleep(4_000); await route.continue(); return; }
      if (text === "Beta while away" && !refused) { refused = true; await route.fulfill({ status: 503, json: { error: "Original submission admission is unconfirmed." } }); return; }
      await route.continue();
    });
    await startHost();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="queued-status"]')].some(line => line.textContent === "Sending…"), null, { timeout: 20_000 });
    // The line can say Sending… a moment before the request reaches the route (under load), so wait for it rather than assume it.
    await until(async () => alphaArrived, "Alpha reached the Host");
    expect(await page.locator('[data-testid="queued-message"]', { hasText: "Alpha while away" }).getByTestId("queued-cancel").count()).toBe(0);
    await visit(y);
    await page.locator('[data-testid="queued-message"]', { hasText: "Gamma while away" }).getByTestId("queued-cancel").tap();
    for (const deadline = Date.now() + 40_000; Date.now() < deadline; await Bun.sleep(300)) {
      const texts = await userTexts(api, x);
      if (texts.includes("Alpha while away") && texts.includes("Beta while away")) break;
    }
    await page.waitForTimeout(1_500);
    const texts = await userTexts(api, x);
    expect(texts.filter(text => text === "Alpha while away").length).toBe(1);
    expect(texts.filter(text => text === "Beta while away").length).toBe(1);
    expect(await userTexts(api, y)).not.toContain("Gamma while away");
    expect(refused).toBe(true);
    await page.context().close();
  });
}, 150_000);

test("App shell CS-11 messages waiting from before the workspace was reset are dropped, never sent into the new one", async () => {
  await fixture(true, async ({ open, ids, api }) => {
    const id = ids.sides[0];
    const settings = await (await api("/api/settings")).json() as { host: { id: string }; profile: { id: string }; contentEpoch: number };
    const page = await open(390, { hash: `#/c/${id}` });
    await page.getByTestId("composer-input").waitFor();
    const key = `ox.queue.${settings.host.id}.${settings.profile.id}`;
    await page.evaluate(([key, id, epoch]) => localStorage.setItem(key as string, JSON.stringify([{ id: crypto.randomUUID(), chat: id, text: "From the old workspace", files: [],
      at: Date.now(), state: "waiting", epoch: (epoch as number) + 1 }])), [key, id, settings.contentEpoch] as const);
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(2_500);
    expect(await userTexts(api, id)).not.toContain("From the old workspace");
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await page.context().close();
  });
}, 90_000);

test("App shell CS-12 a message sent just after the Host is back, while older ones still wait, waits behind them and goes after them", async () => {
  await fixture(true, async ({ open, ids, api, origin, stopHost, startHost }) => {
    const id = ids.sides[0];
    const page = await open(390, { hash: `#/c/${id}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await page.waitForTimeout(1_000);
    stopHost();
    await hostAwayOn(page);
    for (const text of ["One while away", "Two while away"]) { await box.fill(text); await page.getByTestId("send").tap(); }
    await until(async () => await page.getByTestId("queued-message").count() === 2, "two waiting messages");
    // The first takes a while to arrive, so the queue is still going when the next message is written.
    await page.route(`${origin}/api/conversations/${id}/messages`, async route => {
      if ((JSON.parse(route.request().postData() ?? "{}") as { text?: string }).text === "One while away") await Bun.sleep(2_500);
      await route.continue();
    });
    await startHost();
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
    await box.fill("Three right after");
    await page.getByTestId("send").tap();
    await page.locator('[data-testid="queued-message"]', { hasText: "Three right after" }).waitFor();
    for (const deadline = Date.now() + 60_000; Date.now() < deadline; await Bun.sleep(300)) {
      if ((await userTexts(api, id)).includes("Three right after")) break;
    }
    const texts = await userTexts(api, id);
    const order = ["One while away", "Two while away", "Three right after"].map(text => texts.indexOf(text));
    expect(order.every(index => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(texts.filter(text => text === "Three right after").length).toBe(1);
    await page.context().close();
  });
}, 150_000);

const noRawErrors = async (page: Page) => !/Failed to fetch|Load failed|Fetch is aborted|NetworkError|The operation was aborted/.test(await page.evaluate(() => document.body.innerText));

test("App shell CS-13 the pill covers no page title on the Computer tab, Feed or Goals while the Host is away, and with reduced motion it doesn't animate", async () => {
  await fixture(true, async ({ open, stopHost }) => {
    const page = await open(390, { hash: "#/computer", reducedMotion: true });
    await page.getByTestId("computer-page").waitFor();
    await page.waitForTimeout(1_200);
    stopHost();
    await hostAwayOn(page);
    await page.getByTestId("connection-pill").waitFor();
    expect(await page.getByTestId("connection-pill").evaluate(element => getComputedStyle(element).animationName)).toBe("none");
    for (const [tab, title] of [["computer", ".computer-page h1"], ["feed", ".muse-discovery-page h1, .page h1, main h1"], ["goals", ".muse-goals-page h1, .page h1, main h1"]] as const) {
      await page.getByTestId(`app-tab-${tab}`).tap();
      await page.waitForTimeout(900);
      const clear = await page.evaluate(selector => {
        const pill = document.querySelector('[data-testid="connection-pill"]')!.getBoundingClientRect();
        const heading = [...document.querySelectorAll<HTMLElement>(selector)].find(element => element.getBoundingClientRect().height > 0);
        return heading ? { clear: heading.getBoundingClientRect().top >= pill.bottom - 1, title: heading.textContent } : { clear: true, title: null };
      }, title);
      expect({ tab, ...clear }).toMatchObject({ tab, clear: true });
      await shot(page, `cs13-${tab}`);
    }
    await page.context().close();
  });
}, 90_000);

test("App shell CS-14 without a Computer page the pill opens a sheet with the same card, which closes by itself when the Host is back", async () => {
  await fixture(true, async ({ open, origin, stopHost, startHost }) => {
    const page = await open(390);
    await page.route(`${origin}/api/settings`, async route => {
      const response = await route.fetch(), json = await response.json() as { features?: Record<string, unknown> };
      // No Computer page, and no Desktop page in its place (that comes with remote control).
      if (json.features) { json.features.computerPage = false; json.features.remoteControl = false; }
      await route.fulfill({ response, json });
    });
    await page.reload();
    await page.getByTestId("app-tabbar").waitFor();
    expect(await page.getByTestId("app-tab-computer").count()).toBe(0);
    await page.waitForTimeout(1_000);
    stopHost();
    await hostAwayOn(page);
    await page.getByTestId("connection-pill").tap();
    const sheet = page.getByTestId("connection-sheet");
    await sheet.waitFor();
    expect(await sheet.getByTestId("connection-card").count()).toBe(1);
    expect(await page.evaluate(() => location.hash)).not.toBe("#/computer");
    await shot(page, "cs14-sheet");
    await startHost();
    await sheet.waitFor({ state: "detached", timeout: 20_000 });
    await page.context().close();
  });
}, 90_000);

test("App shell CS-15 connected, a change that fails on the way says it didn't go through and a failed read says nothing; away, a change says once why, with Details to the Computer tab, and no page shows raw error text", async () => {
  // Decision 0105 (step 3, 3d): with OPENOX_OFFLINE_EDITS a side chat's pin waits on the device instead, so this example of a change that says why it
  // can't be made runs without it (OE-15 covers what still waits for the Host with it on).
  await gatesOff(["OPENOX_OFFLINE_EDITS"], () => fixture(true, async ({ open, ids, origin, host, stopHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_000);
    const pin = async () => {
      await openSidebar(page);
      const row = page.getByTestId(`conversation-${ids.sides[1]}`);
      await row.evaluate(element => element.scrollIntoView({ block: "center" }));
      await settle(page);
      const rect = (await row.boundingBox())!;
      await touchAt(page, rect.x + 60, rect.y + rect.height / 2, 700);
      await page.getByTestId("row-menu").waitFor();
      await page.locator('[data-testid="row-menu"] .press-item', { hasText: /^(Pin|Unpin)$/ }).tap();
    };
    // A change lost on the way while the Host answers: one plain line.
    let dropped = 0;
    await page.route(`${origin}/api/conversations/${ids.sides[1]}`, async route => {
      if (route.request().method() === "PATCH" && !dropped++) { await route.abort("failed"); return; }
      await route.continue();
    });
    await pin();
    const blip = page.getByTestId("toast-error");
    await blip.waitFor({ timeout: 8_000 });
    expect(await blip.innerText()).toContain("That didn't go through. Try again.");
    expect(await noRawErrors(page)).toBe(true);
    await page.getByTestId("toast-dismiss").tap();
    await page.keyboard.press("Escape");
    // A read lost the same way: nothing.
    let settingsDropped = 0;
    await page.route(`${origin}/api/settings`, async route => { if (!settingsDropped++) { await route.abort("failed"); return; } await route.continue(); });
    // (The settings read again after a change to them: with a change log, coming back into view no longer reads them, decision 0105.)
    host.emit({ type: "settings" });
    await page.waitForTimeout(2_500);
    expect(settingsDropped).toBeGreaterThan(0);
    expect(await page.locator('[data-testid^="toast-"]').count()).toBe(0);
    // Away: once why, with Details.
    stopHost();
    await hostAwayOn(page);
    await pin();
    const info = page.getByTestId("toast-info");
    await info.waitFor();
    expect(await info.innerText()).toMatch(/Can't do that right now: your (Mac|computer) can't be reached\./);
    await info.getByTestId("toast-action").tap();
    await page.waitForFunction(() => location.hash === "#/computer");
    await page.getByTestId("connection-card").waitFor();
    // A page opened now shows no raw error text.
    // Pages never opened before say, calmly, that they'll be there when the Mac is back (C10).
    for (const tab of ["ideas", "feed", "goals"]) {
      await page.getByTestId(`app-tab-${tab}`).tap();
      await page.waitForTimeout(1_200);
      const text = await page.evaluate(() => document.body.innerText);
      expect({ tab, clean: await noRawErrors(page), later: /It'll be here when your (Mac|computer) is back/.test(text) }).toEqual({ tab, clean: true, later: true });
    }
    expect(await page.locator('[data-testid="toast-error"]').count()).toBe(0);
    await shot(page, "cs15-ideas-away");
    await page.context().close();
  }));
}, 120_000);

test("App shell CS-16 a read receipt that can't reach the Host leaves no card in the chat (it goes again later)", async () => {
  await fixture(true, async ({ open, ids, origin }) => {
    const id = ids.sides[0], notice = crypto.randomUUID();
    const page = await open(390, { hash: `#/c/${id}` });
    await page.getByTestId("composer-input").waitFor();
    let tried = 0;
    await page.route(`${origin}/api/notifications?conversationId=${id}`, route => route.fulfill({ json: { available: true, conversationId: id, ids: [notice], unreadCount: 1, limit: 100 } }));
    await page.route(`${origin}/api/notifications/read`, async route => { tried++; await route.abort("failed"); });
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    for (const deadline = Date.now() + 10_000; Date.now() < deadline && !tried; await Bun.sleep(200)) await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(tried).toBeGreaterThan(0);
    await page.waitForTimeout(1_500);
    expect(await page.getByTestId("chat-notice-feedback").count()).toBe(0);
    expect(await page.locator('[data-testid^="toast-"]').count()).toBe(0);
    await page.context().close();
  });
}, 60_000);

test("App shell CS-17 away, what can't wait in the queue says why once and keeps what was written: a skill, a new chat, an edit and a reply", async () => {
  await fixture(true, async ({ open, ids, host, api, stopHost }) => {
    // The person's own skill (built-in ones aren't started with a slash).
    await host.profile.writeFile("skills/away-notes/SKILL.md", "---\nname: away-notes\ndescription: Tidy the notes.\n---\nTidy the notes.");
    const skills = await (await api("/api/skills")).json() as { skills: { name: string; enabled: boolean; builtIn: boolean }[] };
    expect(skills.skills.find(skill => skill.name === "away-notes")).toMatchObject({ enabled: true, builtIn: false });
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await page.waitForTimeout(1_200);
    // A reply started while the Host answers.
    const reply = page.locator(".message-part").first();
    await reply.hover();
    await reply.getByTestId("message-reply").click();
    await page.getByTestId("reply-draft").waitFor();
    stopHost();
    await hostAwayOn(page);
    const toastSays = async (pattern: RegExp) => {
      const toast = page.getByTestId("toast-info").last();
      await toast.waitFor();
      expect(await toast.innerText()).toMatch(pattern);
      await page.evaluate(() => document.querySelectorAll(".toast").forEach(element => element.remove()));
    };
    const cantNow = /Can't do that right now: your (Mac|computer) can't be reached\.|Can't do that while your (Mac|computer) is asleep\./;
    await box.fill("A reply while away");
    await page.getByTestId("send").click();
    await toastSays(cantNow);
    expect(await box.inputValue()).toBe("A reply while away");
    expect(await page.getByTestId("reply-draft").isVisible()).toBe(true);
    await page.getByTestId("reply-cancel").click();
    await page.getByTestId("reply-draft").waitFor({ state: "hidden" });
    // A skill, chosen from the list and typed with what it's for.
    await box.fill("/away");
    await page.getByTestId("skill-option").filter({ hasText: "/away-notes" }).click();
    await toastSays(cantNow);
    expect(await box.inputValue()).toBe("/away-notes");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await box.fill("/away-notes tidy up");
    await page.getByTestId("send").click();
    await toastSays(cantNow);
    expect(await box.inputValue()).toBe("/away-notes tidy up");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await box.fill("");
    // An edit.
    const mine = page.locator(".turn.user").last();
    await mine.hover();
    await mine.getByTestId("message-more").click();
    await page.getByTestId("edit-message").click();
    await box.fill("An edit while away");
    await page.getByTestId("send").click();
    await toastSays(cantNow);
    expect(await box.inputValue()).toBe("An edit while away");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await page.keyboard.press("Escape");
    // A new chat.
    await page.evaluate(() => { location.hash = "#/side"; });
    await page.waitForFunction(() => location.hash === "#/side");
    await box.waitFor();
    await box.fill("A new chat while away");
    await page.getByTestId("send").click();
    await toastSays(/^Start new chats when your (Mac|computer) is back/);
    expect(await box.inputValue()).toBe("A new chat while away");
    expect(await page.getByTestId("queued-message").count()).toBe(0);
    await page.context().close();
  });
}, 120_000);

test("App shell CS-18 a message the Host refuses (400) says Not sent with Retry, and Retry sends it once; a waiting message in the store goes on the next start; a file attached before goes with its message", async () => {
  await fixture(true, async ({ open, ids, api, origin, stopHost, startHost }) => {
    const id = ids.sides[1];
    const settings = await (await api("/api/settings")).json() as { host: { id: string }; profile: { id: string }; contentEpoch: number };
    const page = await open(390, { hash: `#/c/${id}` });
    const box = page.getByTestId("composer-input");
    await box.waitFor();
    await page.waitForTimeout(1_000);
    // A file attached while the Host answers.
    await page.getByTestId("attach-input").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("A small note") });
    await page.getByTestId("attachment-chip").waitFor({ timeout: 10_000 });
    stopHost();
    await hostAwayOn(page);
    await box.fill("With the note");
    await page.getByTestId("send").tap();
    await box.fill("Refused once");
    await page.getByTestId("send").tap();
    await until(async () => await page.getByTestId("queued-message").count() === 2, "two waiting messages");
    expect(await page.locator('[data-testid="queued-message"]', { hasText: "With the note" }).locator(".file-chip, .chip, a").count()).toBeGreaterThan(0);
    const bodies: { text?: string; attachments?: string[] }[] = [];
    let refused = false;
    await page.route(`${origin}/api/conversations/${id}/messages`, async route => {
      const body = JSON.parse(route.request().postData() ?? "{}") as { text?: string; attachments?: string[] };
      bodies.push(body);
      if (body.text === "Refused once" && !refused) { refused = true; await route.fulfill({ status: 400, json: { error: "Write a message or attach a file" } }); return; }
      await route.continue();
    });
    await startHost();
    const failed = page.locator('[data-testid="queued-message"][data-queued="failed"]', { hasText: "Refused once" });
    await failed.waitFor({ timeout: 30_000 });
    expect(await failed.getByTestId("queued-status").innerText()).toMatch(/^Not sent\s*Retry\s*Cancel$/);
    await shot(page, "cs18-not-sent");
    await failed.getByTestId("queued-retry").tap();
    for (const deadline = Date.now() + 40_000; Date.now() < deadline; await Bun.sleep(300)) if ((await userTexts(api, id)).includes("Refused once")) break;
    const texts = await userTexts(api, id);
    expect(texts.filter(text => text === "Refused once").length).toBe(1);
    expect(texts.filter(text => text.startsWith("With the note")).length).toBe(1);
    expect(bodies.find(body => body.text === "With the note")?.attachments?.length).toBe(1);
    // A waiting message already in the store goes when the page starts.
    const key = `ox.queue.${settings.host.id}.${settings.profile.id}`;
    await page.evaluate(([key, id, epoch]) => localStorage.setItem(key as string, JSON.stringify([{ id: crypto.randomUUID(), chat: id, text: "Kept from before", files: [],
      at: Date.now(), state: "waiting", epoch }])), [key, id, settings.contentEpoch] as const);
    await page.unroute(`${origin}/api/conversations/${id}/messages`);
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(300)) if ((await userTexts(api, id)).includes("Kept from before")) break;
    expect((await userTexts(api, id)).filter(text => text === "Kept from before").length).toBe(1);
    await until(async () => (await page.evaluate(key => localStorage.getItem(key), key)) === null, "an empty store");
    await page.context().close();
  });
}, 150_000);

test("App shell CS-19 away, \"+\", reactions, Reply and the microphone say why instead of acting (1280), and a card's buttons and Try again wait, with the card saying so; its info button still opens; each says why with the connection pill's warning, never a success's check", async () => {
  await fixture(true, async ({ open, ids, stopHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_200);
    // A card and a Try again with the chat's own test IDs, outside the list (the chat redraws its list as the Host goes away).
    await page.evaluate(() => {
      const transcript = Object.assign(document.createElement("div"), { className: "cs19-cards" });
      transcript.style.cssText = "position:fixed;z-index:60;left:420px;top:140px;width:320px;padding:12px;background:var(--surface);border-radius:16px";
      document.body.append(transcript);
      const card = Object.assign(document.createElement("div"), { className: "request-card" });
      card.dataset.testid = "pending-approval";
      card.innerHTML = '<p class="request-prompt">Send the email?</p><button type="button" data-testid="card-approve">Approve</button><button type="button" class="request-info" data-testid="card-info">i</button>';
      const retry = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
      retry.dataset.testid = "retry-reply";
      const pressed = (window as unknown as { __pressed: string[] }).__pressed = [];
      for (const button of [...card.querySelectorAll("button"), retry]) button.addEventListener("click", () => pressed.push((button as HTMLElement).dataset.testid!));
      transcript.append(card, retry);
    });
    stopHost();
    await hostAwayOn(page);
    const pressed = () => page.evaluate(() => (window as unknown as { __pressed: string[] }).__pressed);
    // Each says why with the connection pill's warning, amber as the pill is while the Host is away, not a success's check.
    const toast = async (pattern: RegExp) => {
      const element = page.getByTestId("toast-info").last();
      await element.waitFor();
      expect(await element.innerText()).toMatch(pattern);
      expect([await element.getAttribute("data-icon"), await element.locator("svg").first().evaluate(svg => getComputedStyle(svg).color)]).toEqual(["warning", "rgb(178, 106, 0)"]);
      await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
    };
    const cantNow = /Can't do that right now: your (Mac|computer) can't be reached\.|Can't do that while your (Mac|computer) is asleep\./;
    await page.getByTestId("card-approve").click();
    await toast(/^Answer when your (Mac|computer) is back/);
    expect(await page.getByTestId("pending-approval").evaluate(element => getComputedStyle(element, "::after").content)).toMatch(/Answer when your (Mac|computer) is back/);
    await page.getByTestId("retry-reply").click();
    await toast(cantNow);
    await page.getByTestId("card-info").click();
    expect(await pressed()).toEqual(["card-info"]);
    await shot(page, "cs19-card-away");
    // "+": once why, and no menu (decision 0081, with its gate: the menu, as photos and files wait with the message).
    await page.getByTestId("attach").click();
    if (process.env.OPENOX_OFFLINE_COPY === "1") {
      await page.locator(".attach-menu").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".attach-menu").waitFor({ state: "detached" });
    } else {
      await toast(cantNow);
      expect(await page.locator(".attach-menu").count()).toBe(0);
    }
    // Reactions and Reply on hover.
    const reply = page.locator(".message-part").first();
    await reply.hover();
    await reply.getByTestId("message-react").click();
    await toast(cantNow);
    expect(await page.locator(".menu, [data-testid=\"reaction-picker\"]").count()).toBe(0);
    await reply.hover();
    await reply.getByTestId("message-reply").click();
    await toast(cantNow);
    expect(await page.getByTestId("reply-draft").isVisible()).toBe(false);
    // The microphone, where this browser offers it.
    if (await page.getByTestId("dictate").count()) {
      await page.getByTestId("dictate").click();
      await toast(cantNow);
      expect(await page.locator('[data-testid="dictation-cancel"], [data-testid="dictation-stop"]').count()).toBe(0);
    }
    await page.context().close();
  });
}, 90_000);

test("App shell CS-20 the Computer tab while the Host is away: Offline, Keep awake greyed, the screen paused; back, Connected and all usable; opened for the first time while away, it says when it'll be there; Goals keeps what it showed", async () => {
  await fixture(true, async ({ open, stopHost, startHost }) => {
    const page = await open(390, { hash: "#/computer", phone: true });
    const chip = page.getByTestId("computer-overview-chip");
    await chip.waitFor();
    await page.getByTestId("computer-keep-awake").waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
    expect(await chip.innerText()).toBe("Connected");
    stopHost();
    await hostAwayOn(page);
    await page.getByTestId("connection-card").waitFor();
    expect(await chip.innerText()).toBe("Offline");
    expect(await page.getByTestId("computer-keep-awake").isDisabled()).toBe(true);
    await page.getByTestId("desktop-paused").waitFor();
    await shot(page, "cs20-away");
    await startHost();
    await page.waitForFunction(() => document.querySelector('[data-testid="computer-overview-chip"]')?.textContent === "Connected", null, { timeout: 20_000 });
    await page.waitForFunction(() => !(document.querySelector('[data-testid="computer-keep-awake"]') as HTMLInputElement | null)?.disabled, null, { timeout: 10_000 });
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 20_000 });
    await shot(page, "cs20-back");
    await page.context().close();
    // Opened for the first time while away; Goals seen before keeps what it showed.
    const fresh = await open(390);
    await fresh.getByTestId("app-tabbar").waitFor();
    await fresh.getByTestId("app-tab-goals").tap();
    await fresh.waitForTimeout(1_200);
    const goals = (await fresh.locator("main").innerText()).trim();
    await fresh.getByTestId("app-tab-chat").tap();
    await fresh.waitForTimeout(800);
    stopHost();
    await hostAwayOn(fresh);
    await fresh.getByTestId("app-tab-computer").tap();
    await fresh.getByTestId("computer-later").waitFor();
    expect(await fresh.getByTestId("computer-later").innerText()).toMatch(/^Available when your (Mac|computer) is back$/);
    expect(await fresh.getByTestId("computer-overview").innerText()).not.toContain("Loading");
    await shot(fresh, "cs20-first-open-away");
    await fresh.getByTestId("app-tab-goals").tap();
    await fresh.waitForTimeout(1_200);
    expect((await fresh.locator("main").innerText()).trim()).toBe(goals);
    expect(await noRawErrors(fresh)).toBe(true);
    await fresh.context().close();
  });
}, 150_000);

test("App shell CS-21 a health check still waiting when the Host comes back doesn't bring the pill back, and the tab keeps \"was asleep (lid closed)\"", async () => {
  await fixture(true, async ({ open, ids, origin, bridgeSend, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_000);
    let waiting = 0;
    // Health checks hang until the page gives up on them (4 s).
    await page.route(`${origin}/api/health`, async route => { waiting = Date.now(); await Bun.sleep(6_000); await route.abort("failed").catch(() => {}); });
    bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
    await page.waitForTimeout(500);
    stopHost();
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.getAttribute("data-cause") === "asleep", null, { timeout: 6_000 });
    await until(async () => waiting > 0 && Date.now() - waiting < 1_500, "a health check on its way");
    await startHost();
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await page.waitForFunction(() => document.querySelector('[data-testid="connection-pill"]')?.textContent === "Connected", null, { timeout: 15_000 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="connection-pill"]'), null, { timeout: 6_000 });
    await page.waitForTimeout(7_000);
    expect(await page.getByTestId("connection-pill").count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(false);
    await page.getByTestId("app-tab-computer").tap();
    await page.getByTestId("computer-last-away").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("computer-last-away").innerText()).toMatch(/was asleep .+\(lid closed\)\.$/);
    await page.context().close();
  });
}, 90_000);

test("App shell Z4-05 watching, ⌘+ and ⌘− zoom; controlling a zoomed screen, the view follows the pointer at the edges, ⌘+ stays the Mac's, and the bar's clicks never reach the Mac", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const page = await open(1280, { hash: "#/computer", phone: true, height: 760 });
    const stage = page.getByTestId("desktop-stage");
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
    await page.evaluate(() => { document.querySelector<HTMLElement>(".computer-page")!.scrollTop = 400; });
    const level = async () => Number((await page.getByTestId("desktop-zoom-level").innerText()).replace("%", ""));
    await stage.focus();
    await page.keyboard.press("ControlOrMeta+Equal");
    const zoomedIn = await level();
    expect(zoomedIn).toBeGreaterThan(100);
    await page.keyboard.press("ControlOrMeta+Minus");
    expect(await stage.evaluate(element => element.hasAttribute("data-zoomed")) ? await level() : 100).toBeLessThan(zoomedIn);
    await page.keyboard.press("ControlOrMeta+0");
    // Controlling, zoomed.
    await page.getByTestId("desktop-control").click();
    await page.getByTestId("control-view").waitFor();
    await page.waitForTimeout(400);
    await stage.evaluate(element => { const box = element.getBoundingClientRect(); element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120,
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })); });
    const before = await level();
    expect(before).toBeGreaterThan(100);
    const left = () => page.locator(".desktop-stage .desktop-frame").first().evaluate(image => parseFloat((image as HTMLElement).style.left));
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const start = await left();
    for (let step = 0; step < 8; step++) await page.mouse.move(box.x + 4, box.y + box.height / 2, { steps: 2 });
    expect(await left()).toBeGreaterThan(start);
    // ⌘+ while controlling is the Mac's.
    await stage.focus();
    await page.keyboard.press("ControlOrMeta+Equal");
    expect(await level()).toBe(before);
    // The bar's own clicks don't reach the Mac.
    const downs = () => bridgeMessages.filter(message => message.type === "input" && (message.event as { type: string; kind?: string }).type === "mouse"
      && (message.event as { kind?: string }).kind === "down").length;
    await page.waitForTimeout(400);
    const pressed = downs();
    // Decision 0069: in control the bar's Zoom stands for the floating pill; it goes back to the whole screen.
    expect(await page.getByTestId("desktop-zoom").isVisible()).toBe(false);
    await page.getByTestId("control-zoom").click();
    await page.waitForTimeout(600);
    expect(await stage.evaluate(element => element.hasAttribute("data-zoomed"))).toBe(false);
    expect(downs()).toBe(pressed);
    await shot(page, "z4-05-control");
    await page.context().close();
  });
}, 90_000);

test("App shell Z4-04 with the gate off, Ctrl with the wheel on the shared screen doesn't zoom it and there's no zoom bar", async () => {
  await fixture(false, async ({ open }) => {
    const page = await open(1280, { hash: "#/computer", phone: true, height: 760 });
    const stage = page.getByTestId("desktop-stage");
    await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
    await stage.evaluate(element => { const box = element.getBoundingClientRect(); element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -120,
      clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 })); });
    await page.waitForTimeout(300);
    expect(await stage.evaluate(element => element.hasAttribute("data-zoomed"))).toBe(false);
    expect(await page.getByTestId("desktop-zoom").count()).toBe(0);
    await page.context().close();
  });
}, 60_000);

// Decision 0069 (SS-01…): screen sharing on a touch screen: Trackpad or Touch, a pointer you can see, and one bar with words.
type Sent = { type: string; kind?: string; x?: number; y?: number; button?: string; clicks?: number; display?: number; deltaX?: number; deltaY?: number; key?: string; text?: string; held?: string[] };
const inputs = (messages: Record<string, unknown>[], from = 0) => messages.slice(from).filter(message => message.type === "input").map(message => message.event as Sent);
/** Opens the Computer tab as a paired device and takes control; the first control's tip is put away unless `tip`. */
async function takeControl(page: Page, tip = false) {
  await page.getByTestId("desktop-stage").waitFor();
  await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
  await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
  if (!tip) await page.evaluate(() => localStorage.setItem("ox.screen.tip", "seen"));
  await page.getByTestId("desktop-control").click();
  await page.getByTestId("control-view").waitFor();
  await page.waitForTimeout(400);
}
/** Fingers on the page, through Chromium's touch input. */
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  type At = { x: number; y: number };
  const send = (type: string, points: At[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })) });
  const along = (from: At, to: At, part: number) => ({ x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part });
  return {
    async tap(at: At, hold = 40) { await send("touchStart", [at]); await page.waitForTimeout(hold); await send("touchEnd", []); },
    async slide(from: At, to: At, options: { steps?: number; gap?: number; hold?: number } = {}) {
      const steps = options.steps ?? 10;
      await send("touchStart", [from]);
      if (options.hold) await page.waitForTimeout(options.hold);
      for (let step = 1; step <= steps; step++) { await send("touchMove", [along(from, to, step / steps)]); await page.waitForTimeout(options.gap ?? 16); }
      await send("touchEnd", []);
    },
    /** Two fingers: they land, move together by `by` (or spread by `spread` points each), and lift. */
    async two(a: At, b: At, options: { by?: At; spread?: number; steps?: number; hold?: number } = {}) {
      const steps = options.steps ?? 0, by = options.by ?? { x: 0, y: 0 }, spread = options.spread ?? 0;
      await send("touchStart", [a, b]);
      for (let step = 1; step <= steps; step++) {
        const part = step / steps;
        await send("touchMove", [{ x: a.x + by.x * part - spread * part, y: a.y + by.y * part }, { x: b.x + by.x * part + spread * part, y: b.y + by.y * part }]);
        await page.waitForTimeout(16);
      }
      if (options.hold) await page.waitForTimeout(options.hold);
      await send("touchEnd", []);
    },
    down: (at: At) => send("touchStart", [at]),
    downTwo: (a: At, b: At) => send("touchStart", [a, b]),
    moveTwo: (a: At, b: At) => send("touchMove", [a, b]),
    move: (at: At) => send("touchMove", [at]),
    up: () => send("touchEnd", []),
  };
}
const pointerAt = (page: Page) => page.getByTestId("control-pointer").evaluate(element => { const box = element.getBoundingClientRect(); return { x: box.left + 2, y: box.top + 2 }; });
/** Where a place on the Mac's screen (0–1) shows on the page. */
const placeOf = (page: Page, x: number, y: number, index = 0) => page.evaluate(([x, y, index]) => {
  const image = document.querySelectorAll<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')[index]!;
  const box = image.getBoundingClientRect(), scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
  const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
  return { x: box.left + (box.width - width) / 2 + x * width, y: box.top + (box.height - height) / 2 + y * height };
}, [x, y, index] as const);
const stageBox = async (page: Page) => (await page.getByTestId("desktop-stage").boundingBox())!;

test("App shell SS-01/02/14 full-screen control has one bar with words (Done set apart, Trackpad or Touch, Keyboard, Zoom, Mac) on a phone, in landscape and in Chinese, no Trackpad or Touch with a mouse; the first control shows its tip once; switching says how and is kept; the bar never reaches the Mac; with the gate off, 0055's toolbar", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const order = ["control-done", "control-way", "control-keyboard", "control-zoom", "control-mac"];
    const check = async (page: Page, words: string[]) => {
      const items = await page.getByTestId("control-bar").evaluate(bar => [...bar.querySelectorAll<HTMLElement>("button")].filter(button => !button.hidden).map(button => {
        const box = button.getBoundingClientRect(), label = button.querySelector<HTMLElement>(".control-item-label")!;
        return { id: button.dataset.testid, word: label.innerText, fits: label.scrollWidth <= label.clientWidth + 1, height: box.height, inside: box.left >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5, left: box.left, right: box.right };
      }));
      expect(items.map(item => item.id)).toEqual(order.filter(id => words.length === 5 || id !== "control-way"));
      expect(items.map(item => item.word)).toEqual(words);
      for (const item of items) expect({ id: item.id, fits: item.fits, tall: item.height >= 44, inside: item.inside }).toEqual({ id: item.id, fits: true, tall: true, inside: true });
      // Done is set apart from the rest.
      expect(items[1]!.left - items[0]!.right).toBeGreaterThan(12);
      for (const old of ["control-end", "control-space-left", "control-mission", "control-space-right", "control-keys", "control-more"]) expect(await page.getByTestId(old).count()).toBe(0);
    };
    // A phone: the first control shows the Trackpad tip with Got it, once.
    const phone = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(phone, true);
    await check(phone, ["Done", "Trackpad", "Keyboard", "Zoom", "Mac"]);
    expect(await phone.getByTestId("control-tip-text").innerText()).toMatch(/^Trackpad: slide one finger to move the pointer/);
    await phone.getByTestId("control-tip-ok").click();
    expect(await phone.getByTestId("control-tip").isVisible()).toBe(false);
    await phone.getByTestId("control-done").click();
    await phone.getByTestId("control-view").waitFor({ state: "detached" });
    await phone.getByTestId("desktop-control").click();
    await phone.getByTestId("control-view").waitFor();
    await phone.waitForTimeout(300);
    expect(await phone.getByTestId("control-tip").isVisible()).toBe(false);
    // Switching says how the other way works, for a few seconds, and is kept on this device. Nothing in the bar reaches the Mac.
    const before = bridgeMessages.length;
    await phone.getByTestId("control-way").click();
    expect(await phone.getByTestId("control-way").innerText()).toBe("Touch");
    expect(await phone.getByTestId("control-tip-text").innerText()).toMatch(/^Touch: tap where you want to click/);
    expect(await phone.getByTestId("control-tip-ok").isVisible()).toBe(false);
    await phone.getByTestId("control-zoom").click();
    await phone.getByTestId("control-zoom").click();
    await phone.getByTestId("control-keyboard").click();
    await phone.getByTestId("control-keyboard").click();
    await phone.waitForTimeout(4_300);
    expect(await phone.getByTestId("control-tip").isVisible()).toBe(false);
    expect(inputs(bridgeMessages, before).filter(event => ["mouse", "scroll", "key", "text"].includes(event.type))).toEqual([]);
    await phone.reload();
    await takeControl(phone);
    expect(await phone.getByTestId("control-way").innerText()).toBe("Touch");
    await phone.getByTestId("control-way").click();
    expect(await phone.getByTestId("control-way").innerText()).toBe("Trackpad");
    await shot(phone, "ss-01-phone");
    await phone.context().close();
    // Landscape: one row, every word whole.
    const landscape = await open(844, { hash: "#/computer", phone: true, native: true, height: 390 });
    await takeControl(landscape);
    await check(landscape, ["Done", "Trackpad", "Keyboard", "Zoom", "Mac"]);
    expect(new Set(await landscape.getByTestId("control-bar").evaluate(bar => [...bar.querySelectorAll("button")].map(button => Math.round(button.getBoundingClientRect().top)))).size).toBe(1);
    await landscape.context().close();
    // 320 points in Chinese.
    const narrow = await open(320, { hash: "#/computer", phone: true, native: true, language: "zh" });
    await takeControl(narrow);
    await check(narrow, ["完成", "触控板", "键盘", "缩放", "Mac"]);
    await shot(narrow, "ss-01-zh-320");
    await narrow.context().close();
    // A mouse: no Trackpad or Touch.
    const desk = await open(1280, { hash: "#/computer", phone: true, height: 800 });
    await takeControl(desk);
    await check(desk, ["Done", "Keyboard", "Zoom", "Mac"]);
    expect(await desk.getByTestId("control-tip").isVisible()).toBe(false);
    await desk.context().close();
  });
  // The gate off: 0055's toolbar, and touches go to the Host as they are (a one-finger slide drags there).
  await fixture(false, async ({ open, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true });
    await takeControl(page);
    expect(await page.getByTestId("control-space-left").isVisible()).toBe(true);
    expect(await page.getByTestId("control-bar").count()).toBe(0);
    expect(await page.getByTestId("control-way").count()).toBe(0);
    const touch = await fingers(page), box = await stageBox(page), centre = await placeOf(page, 0.5, 0.5);
    const mark = bridgeMessages.length;
    await touch.slide(centre, { x: centre.x + 60, y: centre.y }, { steps: 10, gap: 16 });
    await page.waitForTimeout(400);
    expect(box.height).toBeGreaterThan(0);
    expect(inputs(bridgeMessages, mark).some(event => event.type === "mouse" && event.kind === "down" && event.button === "left")).toBe(true);
    expect(await page.getByTestId("control-pointer").count()).toBe(0);
    await page.context().close();
  });
}, 180_000);

test("App shell SS-03/04/05/06/07 Trackpad: one finger moves a drawn pointer from wherever it lands (further when quick, never past the screen, fading at rest); a tap clicks at the pointer, a double tap double-clicks, a two-finger tap right-clicks, a resting finger does nothing; tap-then-slide drags; two fingers scroll and a pinch only zooms; zoomed, the view follows the pointer", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    const touch = await fingers(page), box = await stageBox(page);
    const centre = await placeOf(page, 0.5, 0.5);
    let at = await pointerAt(page);
    expect(Math.abs(at.x - centre.x) < 3 && Math.abs(at.y - centre.y) < 3).toBe(true);
    // A slow slide of 60 points from the lower left moves the pointer about 60 points, from where it was.
    let mark = bridgeMessages.length;
    await touch.slide({ x: 40, y: box.y + box.height - 60 }, { x: 100, y: box.y + box.height - 60 }, { steps: 15, gap: 40 });
    let next = await pointerAt(page);
    expect(next.x - at.x).toBeGreaterThan(50);
    expect(next.x - at.x).toBeLessThan(75);
    expect(Math.abs(next.y - at.y)).toBeLessThan(3);
    const moves = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every(event => event.kind === "move" && event.button === "none")).toBe(true);
    // The same 60 points, quickly, goes further.
    at = next;
    await touch.slide({ x: 40, y: box.y + box.height - 60 }, { x: 100, y: box.y + box.height - 60 }, { steps: 2, gap: 8 });
    next = await pointerAt(page);
    expect(next.x - at.x).toBeGreaterThan(80);
    // Never past the screen's edge.
    mark = bridgeMessages.length;
    for (let round = 0; round < 3; round++) await touch.slide({ x: 20, y: box.y + box.height - 60 }, { x: 370, y: box.y + box.height - 60 }, { steps: 3, gap: 8 });
    const edge = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    expect(Math.max(...edge.map(event => event.x!))).toBe(1);
    // At rest, the drawn pointer fades; it shows again on the next move.
    await page.waitForTimeout(1_800);
    expect(await page.getByTestId("control-pointer").evaluate(element => element.classList.contains("resting"))).toBe(true);
    await touch.slide({ x: 300, y: box.y + box.height - 60 }, { x: 200, y: box.y + box.height - 60 }, { steps: 10, gap: 16 });
    expect(await page.getByTestId("control-pointer").evaluate(element => element.classList.contains("resting"))).toBe(false);
    const pointer = inputs(bridgeMessages).filter(event => event.type === "mouse").at(-1)!;
    // A tap clicks at the pointer, not under the finger.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.tap({ x: 30, y: box.y + 30 });
    await page.waitForTimeout(300);
    let got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    expect(got.map(event => [event.kind, event.button, event.clicks])).toEqual([["move", "none", 0], ["down", "left", 1], ["up", "left", 1]]);
    expect(got.every(event => event.x === pointer.x && event.y === pointer.y)).toBe(true);
    // A double tap double-clicks; two taps 0.6 s apart are two clicks.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(120);
    await touch.tap({ x: 205, y: box.y + 205 });
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.kind === "down").map(event => event.clicks)).toEqual([1, 2]);
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(600);
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.kind === "down").map(event => event.clicks)).toEqual([1, 1]);
    // A two-finger tap right-clicks at the pointer.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.two({ x: 150, y: box.y + 150 }, { x: 220, y: box.y + 150 }, { hold: 60 });
    await page.waitForTimeout(300);
    got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind !== "move");
    expect(got.map(event => [event.kind, event.button])).toEqual([["down", "right"], ["up", "right"]]);
    // A finger that rests and lifts does nothing.
    mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 220 }, 1_000);
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse")).toEqual([]);
    // Tap, then touch again and slide: a drag from the pointer, let go on lift, with a light haptic.
    await page.waitForTimeout(500);
    const haptics = await page.evaluate(() => (window as unknown as { __native: { haptics: string[] } }).__native.haptics.length);
    mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(120);
    await touch.slide({ x: 200, y: box.y + 200 }, { x: 280, y: box.y + 200 }, { steps: 10, gap: 20 });
    await page.waitForTimeout(300);
    got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    const press = got.findIndex(event => event.kind === "down" && event.clicks === 1 && got.indexOf(event) > 2);
    expect(press).toBeGreaterThan(0);
    const dragged = got.slice(press + 1);
    expect(dragged.filter(event => event.kind === "move").every(event => event.button === "left")).toBe(true);
    expect(dragged.at(-1)).toMatchObject({ kind: "up", button: "left" });
    expect(dragged.at(-1)!.x!).toBeGreaterThan(got[press]!.x!);
    expect(await page.evaluate(() => (window as unknown as { __native: { haptics: string[] } }).__native.haptics.slice(-3))).toContain("light");
    expect(await page.evaluate(() => (window as unknown as { __native: { haptics: string[] } }).__native.haptics.length)).toBeGreaterThan(haptics);
    // Two fingers moving up together scroll at the pointer (the content follows the fingers); no press.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.two({ x: 150, y: box.y + 300 }, { x: 220, y: box.y + 300 }, { by: { x: 0, y: -120 }, steps: 8 });
    await page.waitForTimeout(400);
    got = inputs(bridgeMessages, mark);
    expect(got.some(event => event.type === "scroll" && event.deltaY! > 0)).toBe(true);
    expect(got.some(event => event.type === "mouse" && event.kind === "down")).toBe(false);
    // A pinch zooms the view and sends nothing.
    mark = bridgeMessages.length;
    await touch.two({ x: 170, y: box.y + box.height / 2 }, { x: 220, y: box.y + box.height / 2 }, { spread: 70, steps: 8 });
    await page.waitForTimeout(400);
    expect(await page.getByTestId("desktop-stage").evaluate(element => element.hasAttribute("data-zoomed"))).toBe(true);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse" || event.type === "scroll")).toEqual([]);
    // Zoomed: moving the pointer toward the right edge brings the view along, and the pointer stays inside it.
    const left = () => page.locator(".desktop-stage .desktop-frame").first().evaluate(image => parseFloat((image as HTMLElement).style.left));
    const start = await left();
    for (let round = 0; round < 4; round++) await touch.slide({ x: 60, y: box.y + box.height - 80 }, { x: 330, y: box.y + box.height - 80 }, { steps: 12, gap: 20 });
    expect(await left()).toBeLessThan(start);
    at = await pointerAt(page);
    expect(at.x).toBeLessThanOrEqual(box.x + box.width);
    expect(at.x).toBeGreaterThan(box.x + box.width * 0.5);
    await shot(page, "ss-03-zoomed");
    await page.context().close();
  });
}, 120_000);

test("App shell SS-05b a drag under way when control ends is let go on the Mac (its button isn't left pressed)", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    const touch = await fingers(page), box = await stageBox(page);
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(120);
    const mark = bridgeMessages.length;
    await touch.down({ x: 200, y: box.y + 200 });
    for (let step = 1; step <= 6; step++) { await touch.move({ x: 200 + step * 12, y: box.y + 200 }); await page.waitForTimeout(20); }
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).some(event => event.type === "mouse" && event.kind === "down")).toBe(true);
    await page.getByTestId("control-done").click();
    await page.getByTestId("control-view").waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse").at(-1)).toMatchObject({ kind: "up", button: "left" });
    await touch.up();
    await page.context().close();
  });
}, 60_000);

test("App shell SS-05c on a slow link, Done right after a tap or a ⌘-click still lets the Mac's button and ⌘ go: what's queued to release is sent, in order, after control ends", async () => {
  await fixture(true, async ({ open, origin, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    // Each input takes 300 ms to reach the Host.
    await page.route(`${origin}/api/computer/screen/input`, async route => { await Bun.sleep(300); await route.continue(); });
    const touch = await fingers(page), box = await stageBox(page);
    // The press is on its way (its move has gone) when Done comes: its release still follows.
    let mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(420);
    await page.getByTestId("control-done").click();
    await page.getByTestId("control-view").waitFor({ state: "detached" });
    await until(async () => inputs(bridgeMessages, mark).some(event => event.type === "mouse" && event.kind === "up"), "the tap's release");
    await page.waitForTimeout(700);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind !== "move").map(event => event.kind)).toEqual(["down", "up"]);
    // ⌘ for one click, then Done at once: ⌘ is let go after the click.
    await page.getByTestId("desktop-control").click();
    await page.getByTestId("control-view").waitFor();
    await page.waitForTimeout(300);
    await page.getByTestId("control-keyboard").click();
    await page.waitForTimeout(1_500);
    mark = bridgeMessages.length;
    await page.getByTestId("control-key-Meta").click();
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.getByTestId("control-done").click();
    await until(async () => inputs(bridgeMessages, mark).some(event => event.type === "modifiers" && !event.held!.length), "⌘ let go");
    await page.waitForTimeout(1_000);
    // Whatever reached the Mac, nothing is left pressed: ⌘ is let go last, and every press has its release.
    const after = inputs(bridgeMessages, mark);
    expect(after.filter(event => event.type === "modifiers").at(-1)!.held).toEqual([]);
    const presses = after.filter(event => event.type === "mouse" && event.kind === "down").length, lets = after.filter(event => event.type === "mouse" && event.kind === "up").length;
    expect(lets).toBeGreaterThanOrEqual(presses);
    await page.context().close();
  });
}, 60_000);

test("App shell SS-06b on an iPhone, WebKit's own gesture events during a two-finger touch neither zoom the view a second time nor leave it zoomed after a scroll", async () => {
  await fixture(true, async ({ open }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    const touch = await fingers(page), box = await stageBox(page);
    const gesture = (type: string, scale: number) => page.getByTestId("desktop-stage").evaluate((element, [type, scale]) => {
      const rect = element.getBoundingClientRect();
      element.dispatchEvent(Object.assign(new Event(type as string, { bubbles: true, cancelable: true }), { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, scale }));
    }, [type, scale] as const);
    // Two fingers scroll (they don't spread), while WebKit reports a slight scale: the view stays whole.
    const a = { x: 150, y: box.y + 300 }, b = { x: 230, y: box.y + 300 };
    await touch.downTwo(a, b);
    await gesture("gesturestart", 1);
    for (let step = 1; step <= 6; step++) { await touch.moveTwo({ x: a.x, y: a.y - step * 15 }, { x: b.x, y: b.y - step * 15 }); await gesture("gesturechange", 1 + step * 0.015); await page.waitForTimeout(16); }
    await gesture("gestureend", 1.09);
    await touch.up();
    await page.waitForTimeout(300);
    expect(await page.getByTestId("desktop-stage").evaluate(element => element.hasAttribute("data-zoomed"))).toBe(false);
    // A pinch to 3× with WebKit's gesture saying 3× too: zoomed once.
    await touch.downTwo({ x: 170, y: box.y + box.height / 2 }, { x: 220, y: box.y + box.height / 2 });
    await gesture("gesturestart", 1);
    for (let step = 1; step <= 8; step++) {
      await touch.moveTwo({ x: 170 - step * 6.25, y: box.y + box.height / 2 }, { x: 220 + step * 6.25, y: box.y + box.height / 2 });
      await gesture("gesturechange", (50 + step * 12.5) / 50);
      await page.waitForTimeout(16);
    }
    await gesture("gestureend", 3);
    await touch.up();
    await page.waitForTimeout(300);
    // The fingers spread to three times their distance: about 300%, not the 600% cap both would reach.
    const percent = Number((await page.getByTestId("control-zoom").innerText()).replace("%", ""));
    expect(percent).toBeGreaterThan(250);
    expect(percent).toBeLessThan(350);
    await page.context().close();
  });
}, 60_000);

test("App shell SS-13c with two displays, a display picked on a phone in portrait doesn't hold the pointer or the taps once the layout shows both (landscape), picking one brings the Trackpad pointer onto it, and a wide view offers no Screens", async () => {
  await fixture(true, async ({ open, bridgeMessages, bridgeSend }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    bridgeSend({ type: "status", version: 1, display: { width: 1280, height: 800 }, screen: true, accessibility: true, locked: false,
      displays: [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true }, { id: 2, name: "Studio Display", x: 1280, y: 0, width: 1280, height: 800, main: false }] });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')].filter(image => image.naturalWidth > 0).length === 2, null, { timeout: 10_000 });
    await page.waitForTimeout(400);
    // Picking display 2 brings the pointer onto it: a tap clicks there.
    await page.getByTestId("control-mac").click();
    await page.getByTestId("control-mac-screen-2").click();
    await page.getByTestId("control-mac-sheet").waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    const touch = await fingers(page);
    let box = await stageBox(page), mark = bridgeMessages.length;
    await touch.tap({ x: 200, y: box.y + 200 });
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind === "down").map(event => event.display)).toEqual([2]);
    // Turned to landscape both displays show; on Touch a tap on display 1 clicks display 1.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForTimeout(600);
    await page.getByTestId("control-way").click();
    await page.waitForTimeout(300);
    const first = await placeOf(page, 0.5, 0.5, 0);
    mark = bridgeMessages.length;
    await touch.tap(first);
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind === "down").map(event => event.display)).toEqual([1]);
    // In landscape the Mac sheet has no Screens (the layout shows them all).
    await page.getByTestId("control-mac").click();
    await page.getByTestId("control-mac-sheet").waitFor();
    expect(await page.getByTestId("control-mac-mission").isVisible()).toBe(true);
    expect(await page.getByTestId("control-mac-screen-all").count()).toBe(0);
    await page.keyboard.press("Escape");
    box = await stageBox(page);
    expect(box.width).toBeGreaterThan(600);
    await page.context().close();
  });
}, 60_000);

test("App shell SS-08/09/10 Touch: a tap clicks where it lands, a double tap double-clicks, a two-finger tap right-clicks between the fingers, a held finger shows a ring and right-clicks on lift or drags when it moves; one finger scrolls (or moves a zoomed view) and never drags; Zoom goes to 200% around the pointer or the middle and back, and control has no floating pill", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    const touch = await fingers(page), box = await stageBox(page);
    // Zoom first, on Trackpad: 200% around the pointer, which stays where it was on the screen; again, the whole screen.
    await touch.slide({ x: 100, y: box.y + box.height - 60 }, { x: 160, y: box.y + box.height - 90 }, { steps: 10, gap: 30 });
    await page.waitForTimeout(300);
    const pointer = await pointerAt(page);
    await page.getByTestId("control-zoom").click();
    expect(await page.getByTestId("control-zoom").innerText()).toBe("200%");
    expect(await page.getByTestId("desktop-stage").evaluate(element => element.hasAttribute("data-zoomed"))).toBe(true);
    // Across, the pointer stays where it was; down, a screen still shorter than the view is centred, with the pointer inside it.
    const after = await pointerAt(page);
    expect(Math.abs(after.x - pointer.x)).toBeLessThan(3);
    expect(after.y > box.y && after.y < box.y + box.height).toBe(true);
    expect(await page.getByTestId("desktop-zoom").isVisible()).toBe(false);
    await page.getByTestId("control-zoom").click();
    expect(await page.getByTestId("control-zoom").innerText()).toBe("Zoom");
    expect(await page.getByTestId("desktop-stage").evaluate(element => element.hasAttribute("data-zoomed"))).toBe(false);
    // Touch: no drawn pointer.
    await page.getByTestId("control-way").click();
    await page.waitForTimeout(200);
    expect(await page.getByTestId("control-pointer").count()).toBe(0);
    const frameOf = async (x: number, y: number) => page.evaluate(([x, y]) => {
      const image = document.querySelector<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')!;
      const rect = image.getBoundingClientRect(), scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
      const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
      return { x: (x - rect.left - (rect.width - width) / 2) / width, y: (y - rect.top - (rect.height - height) / 2) / height };
    }, [x, y] as const);
    const spot = await placeOf(page, 0.3, 0.4), expected = await frameOf(spot.x, spot.y);
    // A tap clicks where it lands.
    let mark = bridgeMessages.length;
    await touch.tap(spot);
    await page.waitForTimeout(300);
    let got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    expect(got.map(event => [event.kind, event.button, event.clicks])).toEqual([["move", "none", 0], ["down", "left", 1], ["up", "left", 1]]);
    expect(Math.abs(got[1]!.x! - expected.x) < 0.01 && Math.abs(got[1]!.y! - expected.y) < 0.01).toBe(true);
    // A double tap double-clicks there.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.tap(spot);
    await page.waitForTimeout(100);
    await touch.tap({ x: spot.x + 3, y: spot.y + 2 });
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).filter(event => event.kind === "down").map(event => event.clicks)).toEqual([1, 2]);
    // A two-finger tap right-clicks between the fingers.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    const a = await placeOf(page, 0.4, 0.5), b = await placeOf(page, 0.6, 0.5), middle = await frameOf((a.x + b.x) / 2, (a.y + b.y) / 2);
    await touch.two(a, b, { hold: 60 });
    await page.waitForTimeout(300);
    got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind !== "move");
    expect(got.map(event => [event.kind, event.button])).toEqual([["down", "right"], ["up", "right"]]);
    expect(Math.abs(got[0]!.x! - middle.x)).toBeLessThan(0.01);
    // Held still for 0.5 s: a ring and a haptic; lifting right-clicks there, with no left press.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.down(spot);
    await page.waitForTimeout(650);
    expect(await page.getByTestId("control-ring").isVisible()).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __native: { haptics: string[] } }).__native.haptics.at(-1))).toBe("medium");
    await touch.up();
    await page.waitForTimeout(300);
    expect(await page.getByTestId("control-ring").isVisible()).toBe(false);
    got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse" && event.kind !== "move");
    expect(got.map(event => [event.kind, event.button])).toEqual([["down", "right"], ["up", "right"]]);
    // Held, then moved: a drag from where it was held.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.slide(spot, { x: spot.x + 80, y: spot.y }, { hold: 650, steps: 10, gap: 20 });
    await page.waitForTimeout(300);
    got = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    const down = got.find(event => event.kind === "down")!;
    expect(down).toMatchObject({ button: "left", clicks: 1 });
    expect(Math.abs(down.x! - expected.x)).toBeLessThan(0.01);
    expect(got.at(-1)).toMatchObject({ kind: "up", button: "left" });
    expect(got.at(-1)!.x!).toBeGreaterThan(down.x! + 0.1);
    // One finger at the whole screen scrolls where it started, and never presses.
    await page.waitForTimeout(500);
    mark = bridgeMessages.length;
    await touch.slide({ x: spot.x, y: spot.y + 40 }, { x: spot.x, y: spot.y - 80 }, { steps: 10, gap: 16 });
    await page.waitForTimeout(300);
    got = inputs(bridgeMessages, mark);
    expect(got.some(event => event.type === "scroll" && event.deltaY! > 0)).toBe(true);
    expect(got.some(event => event.type === "mouse")).toBe(false);
    // Zoom on Touch goes around the middle; one finger then moves the view and sends nothing.
    const centre = await frameOf(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByTestId("control-zoom").click();
    const zoomedCentre = await frameOf(box.x + box.width / 2, box.y + box.height / 2);
    expect(Math.abs(zoomedCentre.x - centre.x) < 0.01 && Math.abs(zoomedCentre.y - centre.y) < 0.01).toBe(true);
    const left = () => page.locator(".desktop-stage .desktop-frame").first().evaluate(image => parseFloat((image as HTMLElement).style.left));
    const start = await left();
    mark = bridgeMessages.length;
    await touch.slide({ x: 300, y: box.y + box.height / 2 }, { x: 150, y: box.y + box.height / 2 }, { steps: 10, gap: 16 });
    await page.waitForTimeout(300);
    expect(await left()).toBeLessThan(start);
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse" || event.type === "scroll")).toEqual([]);
    // Two fingers still scroll the Mac, under the fingers.
    mark = bridgeMessages.length;
    await touch.two({ x: 150, y: box.y + 300 }, { x: 220, y: box.y + 300 }, { by: { x: 0, y: -100 }, steps: 8 });
    await page.waitForTimeout(300);
    expect(inputs(bridgeMessages, mark).some(event => event.type === "scroll")).toBe(true);
    // A pinch shows its percent in the bar.
    await touch.two({ x: 170, y: box.y + box.height / 2 }, { x: 220, y: box.y + box.height / 2 }, { spread: 40, steps: 6 });
    await page.waitForTimeout(300);
    expect(Number((await page.getByTestId("control-zoom").innerText()).replace("%", ""))).toBeGreaterThan(200);
    expect(await page.getByTestId("desktop-zoom").isVisible()).toBe(false);
    await shot(page, "ss-08-touch-zoomed");
    await page.context().close();
  });
}, 120_000);

test("App shell SS-11/12 Keyboard brings up the device's keyboard with one keys row (esc, tab, ⌘ ⌥ ⌃ ⇧, arrows, fn), all on a phone's width, and puts both away; a computer gets only the row; a modifier tapped once goes with the next key or click, double-tapped it stays until tapped again; fn swaps in F1–F12", async () => {
  await fixture(true, async ({ open, bridgeMessages }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    await page.getByTestId("control-keyboard").click();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("control-typing");
    expect(await page.getByTestId("control-row").isVisible()).toBe(true);
    expect(await page.getByTestId("control-keyboard").getAttribute("aria-pressed")).toBe("true");
    const keys = await page.getByTestId("control-row-main").evaluate(row => {
      const outer = row.getBoundingClientRect();
      return [...row.querySelectorAll<HTMLElement>("button")].map(key => { const box = key.getBoundingClientRect(); return { cap: key.textContent, inside: box.left >= outer.left - 0.5 && box.right <= outer.right + 0.5 }; });
    });
    expect(keys.map(key => key.cap)).toEqual(["esc", "tab", "⌘", "⌥", "⌃", "⇧", "←", "↑", "↓", "→", "fn"]);
    expect(keys.every(key => key.inside)).toBe(true);
    await shot(page, "ss-11-row");
    const typed = (from: number) => inputs(bridgeMessages, from).filter(event => ["key", "text", "modifiers"].includes(event.type))
      .map(event => event.type === "modifiers" ? `held:${event.held!.join("+")}` : event.type === "key" ? `key:${event.key}` : `text:${event.text}`);
    // ⌘ once, then "c": ⌘C, and ⌘ lets go; "d" is then plain text.
    let mark = bridgeMessages.length;
    await page.getByTestId("control-key-Meta").click();
    await page.keyboard.insertText("c");
    await page.waitForTimeout(200);
    await page.keyboard.insertText("d");
    await page.waitForTimeout(300);
    expect(typed(mark)).toEqual(["held:Meta", "key:c", "held:", "text:d"]);
    expect(await page.getByTestId("control-key-Meta").getAttribute("aria-pressed")).toBe("false");
    // ⇧ once, then plain text: it goes with the text, then lets go.
    mark = bridgeMessages.length;
    await page.getByTestId("control-key-Shift").click();
    await page.keyboard.insertText("a");
    await page.waitForTimeout(300);
    expect(typed(mark)).toEqual(["held:Shift", "text:a", "held:"]);
    // ⌘ once, then a tap on the screen: a ⌘-click, and ⌘ lets go.
    mark = bridgeMessages.length;
    await page.getByTestId("control-key-Meta").click();
    const touch = await fingers(page), box = await stageBox(page);
    await touch.tap({ x: box.x + 100, y: box.y + 100 });
    await page.waitForTimeout(400);
    const clickEvents = inputs(bridgeMessages, mark).map(event => event.type === "modifiers" ? `held:${event.held!.join("+")}` : event.type === "mouse" ? event.kind : event.type);
    expect(clickEvents).toEqual(["held:Meta", "move", "down", "up", "held:"]);
    // Double-tapped, ⌘ stays (with a dot) across two arrows, until tapped again.
    mark = bridgeMessages.length;
    await page.getByTestId("control-key-Meta").dblclick();
    expect(await page.getByTestId("control-key-Meta").evaluate(element => element.hasAttribute("data-locked"))).toBe(true);
    await page.getByTestId("control-key-ArrowLeft").click();
    await page.getByTestId("control-key-ArrowLeft").click();
    await page.getByTestId("control-key-Meta").click();
    await page.waitForTimeout(300);
    expect(typed(mark)).toEqual(["held:Meta", "key:ArrowLeft", "key:ArrowLeft", "held:"]);
    expect(await page.getByTestId("control-key-Meta").evaluate(element => element.hasAttribute("data-locked"))).toBe(false);
    // fn: F1–F12 and forward delete, then back.
    await page.getByTestId("control-key-fn").click();
    expect(await page.getByTestId("control-row-fn").isVisible()).toBe(true);
    expect(await page.getByTestId("control-row-main").isVisible()).toBe(false);
    mark = bridgeMessages.length;
    await page.getByTestId("control-key-F5").click();
    await page.waitForTimeout(200);
    expect(typed(mark)).toEqual(["key:F5"]);
    await shot(page, "ss-12-fn");
    await page.getByTestId("control-key-fn-back").click();
    expect(await page.getByTestId("control-row-main").isVisible()).toBe(true);
    // Keyboard again puts both away.
    await page.getByTestId("control-keyboard").click();
    expect(await page.getByTestId("control-row").isVisible()).toBe(false);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))).not.toBe("control-typing");
    expect(await page.getByTestId("control-keyboard").getAttribute("aria-pressed")).toBe("false");
    await page.context().close();
    // A computer: only the row; ⌘ tapped once goes with a mouse click too, then lets go.
    const desk = await open(1280, { hash: "#/computer", phone: true, height: 800 });
    await takeControl(desk);
    await desk.getByTestId("control-keyboard").click();
    expect(await desk.getByTestId("control-row").isVisible()).toBe(true);
    expect(await desk.evaluate(() => document.activeElement?.getAttribute("data-testid"))).not.toBe("control-typing");
    mark = bridgeMessages.length;
    await desk.getByTestId("control-key-Meta").click();
    const deskBox = await stageBox(desk);
    await desk.mouse.click(deskBox.x + deskBox.width / 2, deskBox.y + deskBox.height / 2);
    await desk.waitForTimeout(400);
    const deskEvents = inputs(bridgeMessages, mark).filter(event => event.type === "modifiers" || event.type === "mouse" && event.kind !== "move")
      .map(event => event.type === "modifiers" ? `held:${event.held!.join("+")}` : event.kind);
    expect(deskEvents).toEqual(["held:Meta", "down", "up", "held:"]);
    await desk.context().close();
  });
}, 120_000);

test("App shell SS-13/03b the Mac sheet lists the Mac's moves with their shortcuts and sends them, Switch app holds ⌘ with the keys row, Gestures shows both ways (the current first), two displays add Screens and the pointer crosses between them; with a mouse it's a menu without Gestures", async () => {
  await fixture(true, async ({ open, bridgeMessages, bridgeSend }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    await page.getByTestId("control-mac").click();
    const sheet = page.getByTestId("control-mac-sheet");
    await sheet.waitFor();
    const rows = await sheet.locator("button.kit-row").evaluateAll(buttons => buttons.map(button => [button.getAttribute("data-testid"),
      button.querySelector(".kit-row-label")?.textContent, button.querySelector(".kit-row-detail")?.textContent ?? ""]));
    expect(rows).toEqual([["control-mac-mission", "Mission Control", "⌃↑"], ["control-mac-previous", "Previous desktop", "⌃←"], ["control-mac-next", "Next desktop", "⌃→"],
      ["control-mac-switch-app", "Switch app", "⌘Tab"], ["control-mac-spotlight", "Spotlight", "⌘Space"], ["control-mac-show-desktop", "Show Desktop", "F11"],
      ["control-mac-leave-full-screen", "Leave full screen", "⌃⌘F"], ["control-mac-gestures", "Gestures", ""]]);
    await shot(page, "ss-13-mac");
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
    const keys = (from: number) => inputs(bridgeMessages, from).filter(event => event.type === "key" || event.type === "modifiers")
      .map(event => event.type === "key" ? event.key : `held:${event.held!.join("+")}`);
    for (const [id, key] of [["mission", "Control+ArrowUp"], ["previous", "Control+ArrowLeft"], ["next", "Control+ArrowRight"], ["spotlight", "ControlOrMeta+Space"],
      ["show-desktop", "F11"], ["leave-full-screen", "Control+ControlOrMeta+f"]] as const) {
      const mark = bridgeMessages.length;
      await page.getByTestId("control-mac").click();
      await page.getByTestId(`control-mac-${id}`).click();
      await sheet.waitFor({ state: "detached" });
      await page.waitForTimeout(250);
      expect(keys(mark)).toEqual([key]);
    }
    // Switch app: ⌘ held (kept) with Tab, and the keys row open so Tab moves along and ⌘ switches.
    let mark = bridgeMessages.length;
    await page.getByTestId("control-mac").click();
    await page.getByTestId("control-mac-switch-app").click();
    await page.waitForTimeout(300);
    expect(keys(mark)).toEqual(["held:Meta", "Tab"]);
    expect(await page.getByTestId("control-row").isVisible()).toBe(true);
    expect(await page.getByTestId("control-key-Meta").evaluate(element => element.hasAttribute("data-locked"))).toBe(true);
    await page.getByTestId("control-key-Tab").click();
    await page.getByTestId("control-key-Meta").click();
    await page.waitForTimeout(300);
    expect(keys(mark)).toEqual(["held:Meta", "Tab", "Tab", "held:"]);
    // Gestures: both ways, the current one (Trackpad) first; Got it closes it.
    await page.getByTestId("control-mac").click();
    await page.getByTestId("control-mac-gestures").click();
    const gestures = page.getByTestId("control-gestures");
    await gestures.waitFor();
    expect(await gestures.locator("section").evaluateAll(sections => sections.map(section => section.getAttribute("data-testid")))).toEqual(["control-gestures-trackpad", "control-gestures-touch"]);
    expect(await gestures.getByTestId("control-gestures-trackpad").innerText()).toContain("Tap with two fingers");
    await shot(page, "ss-13-gestures");
    await page.getByTestId("control-gestures-done").click();
    await gestures.waitFor({ state: "detached" });
    // Two displays side by side: Screens in the sheet, and the pointer crosses onto the second.
    bridgeSend({ type: "status", version: 1, display: { width: 1280, height: 800 }, screen: true, accessibility: true, locked: false,
      displays: [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true }, { id: 2, name: "Studio Display", x: 1280, y: 0, width: 1280, height: 800, main: false }] });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="desktop-stage"] img.desktop-frame').length === 2, null, { timeout: 10_000 });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')].every(image => image.naturalWidth > 0), null, { timeout: 10_000 });
    await page.waitForTimeout(400);
    const touch = await fingers(page), box = await stageBox(page);
    mark = bridgeMessages.length;
    for (let round = 0; round < 3; round++) await touch.slide({ x: 40, y: box.y + box.height - 60 }, { x: 300, y: box.y + box.height - 60 }, { steps: 10, gap: 20 });
    await page.waitForTimeout(300);
    const moves = inputs(bridgeMessages, mark).filter(event => event.type === "mouse");
    expect(moves.at(-1)!.display).toBe(2);
    await page.getByTestId("control-mac").click();
    expect(await page.getByTestId("control-mac-screen-all").getAttribute("aria-pressed")).toBe("true");
    await page.getByTestId("control-mac-screen-2").click();
    await sheet.waitFor({ state: "detached" });
    await page.waitForTimeout(300);
    // Display 2 fills the view; display 1 is off to its left.
    const places = await page.locator('[data-testid="desktop-stage"] img.desktop-frame').evaluateAll(images => images.map(image => { const rect = image.getBoundingClientRect(); return { left: rect.left, right: rect.right }; }));
    expect(Math.abs(places[1]!.left - box.x)).toBeLessThan(2);
    expect(places[0]!.right).toBeLessThanOrEqual(box.x + 1);
    await page.getByTestId("control-mac").click();
    expect(await page.getByTestId("control-mac-screen-2").getAttribute("aria-pressed")).toBe("true");
    await page.keyboard.press("Escape");
    await page.context().close();
    // A mouse: a menu with the moves and no Gestures.
    const desk = await open(1280, { hash: "#/computer", phone: true, height: 800 });
    await takeControl(desk);
    await desk.getByTestId("control-mac").click();
    const menu = desk.getByTestId("menu");
    await menu.waitFor();
    expect(await menu.getByTestId("control-mac-mission").isVisible()).toBe(true);
    expect(await menu.getByTestId("control-mac-gestures").count()).toBe(0);
    await desk.context().close();
  });
}, 150_000);

// Decision 0070 (LS-01…): a locked Mac keeps its picture; the person types at its own lock screen; 0059's panel only when it's black.
async function withMacUnlock(run: () => Promise<void>) {
  const before = process.env.OPENOX_MAC_UNLOCK;
  process.env.OPENOX_MAC_UNLOCK = "1";
  try { await run(); } finally { if (before === undefined) delete process.env.OPENOX_MAC_UNLOCK; else process.env.OPENOX_MAC_UNLOCK = before; }
}
const lockedStatus = (extra: object = {}) => ({ ...hello, type: "status", locked: true, ...extra });

test("App shell SS-16 (owner's recording, 12-06) a new frame takes the shown picture's place only once it's decoded, so the screen is never blank between two (on the iPhone, WebKit painted an undecoded picture as nothing); frames that come meanwhile wait, the newest only, and the newest is the one left, also across a rearrangement, while a display that left and came back drops its old one; one that can't be decoded is skipped; one decoded after the Mac locked never shows, and doesn't hold back the frames after it", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture, bridgeStill, bridgeFrame, pictureData }) => {
      const page = await open(390, { hash: "#/computer", phone: true, holdDecodes: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      type Hold = { on: boolean; queued: unknown[]; release(): void };
      const src = (kind: "desktop" | "lock" | "black") => `data:image/jpeg;base64,${pictureData(kind)}`;
      const shown = () => page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')].map(image => image.getAttribute("src") ?? ""));
      const showing = (expected: string) => page.waitForFunction(value => document.querySelector('[data-testid="desktop-stage"] img.desktop-frame')?.getAttribute("src") === value, expected, { timeout: 5_000 });
      const hold = (on: boolean) => page.evaluate(value => { (window as unknown as { __hold: Hold }).__hold.on = value; }, on);
      const queued = () => page.evaluate(() => (window as unknown as { __hold: Hold }).__hold.queued.length);
      const release = () => page.evaluate(() => { const held = (window as unknown as { __hold: Hold }).__hold; held.on = false; held.release(); });
      const watch = () => page.evaluate(() => {
        const seen: string[] = (window as unknown as { __seen: string[] }).__seen = [];
        new MutationObserver(records => { for (const record of records) for (const node of [record.target, ...record.addedNodes])
          if (node instanceof HTMLImageElement && node.classList.contains("desktop-frame") && node.isConnected) seen.push(node.getAttribute("src") ?? ""); })
          .observe(document.querySelector('[data-testid="desktop-stage"]')!, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
      });
      const seen = () => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
      expect(await shown()).toEqual([src("desktop")]);
      // Its next picture can't be decoded yet: the last one stays, and of the frames that keep coming only one is decoded at a time. (The screen is still
      // first, so no picture of the desktop is on its way when decoding stops.)
      bridgeStill(true);
      await page.waitForTimeout(500);
      await hold(true);
      bridgeStill(false);
      bridgePicture("lock");
      await page.waitForTimeout(900);
      expect(await shown()).toEqual([src("desktop")]);
      expect(await queued()).toBe(1);
      // Then the screen goes still on another picture, sent once: decoded, the held one shows and the newest follows; it's the one left, and the lock
      // screen frames in between were skipped.
      bridgeStill(true);
      bridgePicture("black");
      await page.waitForTimeout(500);
      expect(await queued()).toBe(1);
      await watch();
      await release();
      await showing(src("black"));
      await page.waitForTimeout(400);
      expect(await seen()).toEqual([src("lock"), src("black")]);
      expect(await page.locator('[data-testid="desktop-stage"] img.desktop-frame').count()).toBe(1);
      // A frame the Mac sent that can't be decoded (its header and no picture) is skipped: the last picture stays.
      bridgeFrame(new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x84, 0x05, 0xa0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]));
      await page.waitForTimeout(800);
      expect(await shown()).toEqual([src("black")]);
      expect(await page.evaluate(() => document.querySelector<HTMLImageElement>('[data-testid="desktop-stage"] img.desktop-frame')!.naturalWidth)).toBeGreaterThan(0);
      // The displays are rearranged (here, renamed) while one picture is decoded and a newer one waits: the display keeps both, and the newest shows.
      const page1 = new Uint8Array(await page.screenshot({ type: "jpeg", quality: 60 }));
      await hold(true);
      bridgePicture("lock");
      await page.waitForFunction(() => (window as unknown as { __hold: Hold }).__hold.queued.length === 1, null, { timeout: 5_000 });
      bridgeFrame(page1);
      await page.waitForTimeout(300);
      bridgeSend({ ...hello, type: "status", displays: displays.map(display => ({ ...display, name: `${display.name} (renamed)` })) });
      await page.waitForTimeout(500);
      await release();
      await showing(`data:image/jpeg;base64,${Buffer.from(page1).toString("base64")}`);
      // Its display leaves the arrangement and comes back (macOS reconfiguring its displays) while a picture of it is decoded: that picture is from
      // before, so it's dropped, and the first one since stays.
      const page3 = new Uint8Array(await page.screenshot({ type: "jpeg", quality: 50 }));
      await hold(true);
      bridgePicture("desktop");
      await page.waitForFunction(() => (window as unknown as { __hold: Hold }).__hold.queued.length === 1, null, { timeout: 5_000 });
      bridgeSend({ ...hello, type: "status", displays: [] });
      await page.waitForTimeout(400);
      bridgeSend({ ...hello, type: "status" });
      await page.waitForTimeout(400);
      bridgeFrame(page3);
      await showing(`data:image/jpeg;base64,${Buffer.from(page3).toString("base64")}`);
      await release();
      await page.waitForTimeout(600);
      expect(await shown()).toEqual([`data:image/jpeg;base64,${Buffer.from(page3).toString("base64")}`]);
      bridgePicture("lock");
      await showing(src("lock"));
      // A picture of its desktop still being decoded as the Mac locks never shows: the screen is cleared, its lock screen comes, and the desktop's picture,
      // decoded only then, is dropped.
      bridgeStill(false);
      await hold(true);
      bridgePicture("desktop");
      await page.waitForFunction(() => (window as unknown as { __hold: Hold }).__hold.queued.length > 0, null, { timeout: 5_000 });
      await watch();
      bridgeSend(lockedStatus());
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-stage"] img.desktop-frame')].every(image => !image.getAttribute("src")), null, { timeout: 700 });
      bridgeStill(true);
      bridgePicture("lock");
      await page.getByTestId("desktop-bar-unlock").waitFor({ timeout: 5_000 });
      await showing(src("lock"));
      expect(await queued()).toBeGreaterThan(0);
      // One more picture comes while the desktop's is still being decoded: it isn't lost behind it.
      const page2 = new Uint8Array(await page.screenshot({ type: "jpeg", quality: 60 }));
      bridgeFrame(page2);
      await page.waitForTimeout(400);
      await release();
      await showing(`data:image/jpeg;base64,${Buffer.from(page2).toString("base64")}`);
      await page.waitForTimeout(500);
      expect((await seen()).filter(value => value === src("desktop"))).toEqual([]);
      await page.context().close();
    });
  });
}, 60_000);

test("App shell LS-01/02/09 with the gate on, a locked Mac keeps its picture for the devices watching it, and one whose displays sleep is woken for them, at most every 20 s; with the gate off its picture stops and the panel shows, as before", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeMessages, bridgeSend, bridgePicture }) => {
      const page = await open(390, { hash: "#/computer", phone: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      let mark = bridgeMessages.length;
      bridgePicture("lock");
      bridgeSend(lockedStatus());
      await page.waitForTimeout(1_000);
      expect(bridgeMessages.slice(mark).filter(message => message.type === "capture" && message.on === false)).toEqual([]);
      // Its displays fall asleep: the Mac app is asked to wake them, once within 20 s.
      mark = bridgeMessages.length;
      bridgeSend(lockedStatus({ displays: [] }));
      await until(async () => bridgeMessages.slice(mark).some(message => message.type === "wake"), "a wake for the viewers");
      bridgeSend(lockedStatus({ displays: [], display: { width: 1279, height: 800 } }));
      await page.waitForTimeout(700);
      expect(bridgeMessages.slice(mark).filter(message => message.type === "wake").length).toBe(1);
      await page.context().close();
    });
    // With the gate off: the picture stops as the Mac locks, there's no wake, and the panel shows.
    await fixture(false, async ({ open, bridgeMessages, bridgeSend }) => {
      const page = await open(390, { hash: "#/computer", phone: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      const mark = bridgeMessages.length;
      bridgeSend(lockedStatus({ displays: [] }));
      await until(async () => bridgeMessages.slice(mark).some(message => message.type === "capture" && message.on === false), "capture stopped");
      await page.getByTestId("desktop-lock").waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("desktop-lock-bar").count()).toBe(0);
      expect(bridgeMessages.slice(mark).some(message => message.type === "wake")).toBe(false);
      await page.context().close();
    });
  });
  // The app shell without Mac unlock (whose panel, guards and private-connection rule 0070 relies on): as before, no picture while locked, no wake, and
  // text typed then isn't marked for the lock screen (which ignores it).
  await fixture(true, async ({ open, bridgeMessages, bridgeSend }) => {
    const page = await open(390, { hash: "#/computer", phone: true, native: true });
    await takeControl(page);
    const mark = bridgeMessages.length;
    bridgeSend(lockedStatus({ displays: [] }));
    await until(async () => bridgeMessages.slice(mark).some(message => message.type === "capture" && message.on === false), "capture stopped");
    await page.getByTestId("control-keyboard").click();
    await page.keyboard.insertText("abc");
    await until(async () => inputs(bridgeMessages, mark).some(event => event.type === "text"), "the text at the Host");
    expect(inputs(bridgeMessages, mark).filter(event => event.type === "text")).toEqual([{ type: "text", text: "abc" }]);
    expect(bridgeMessages.slice(mark).some(message => message.type === "wake")).toBe(false);
    await page.context().close();
  });
}, 120_000);

test("App shell LS-03/04/06 watching a locked Mac shows its own lock screen (no panel, nothing over it), a line saying how to type at it and Unlock from here beside Control; 3 s of black brings 0059's panel, in its words for a dark screen; the lock screen brings the picture back; unlocking clears both", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture }) => {
      const page = await open(390, { hash: "#/computer", phone: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      // As it locks, its old screen goes, and frames still on their way (its desktop, here) aren't shown.
      const blank = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="desktop-stage"] img.desktop-frame')].every(image => !image.getAttribute("src")));
      bridgeSend(lockedStatus());
      const lockedAt = Date.now();
      await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-stage"] img.desktop-frame')].every(image => !image.getAttribute("src")), null, { timeout: 700 });
      await page.waitForTimeout(450);
      expect(await blank()).toBe(true);
      bridgePicture("lock");
      const unlock = page.getByTestId("desktop-bar-unlock"), status = page.getByTestId("desktop-status");
      await unlock.waitFor({ timeout: 5_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]:not([data-locked])'), null, { timeout: 5_000 });
      expect(await status.innerText()).toBe("App shell fixture is locked. Take control to type its password on its lock screen, or unlock it from here.");
      expect(await unlock.innerText()).toBe("Unlock from here");
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await page.getByTestId("desktop-lock-bar").isVisible()).toBe(false);
      expect(await page.locator('[data-testid="desktop-stage"] img.desktop-frame').first().getAttribute("src")).toBeTruthy();
      await shot(page, "ls-03-lock-screen");
      // Only black for 3 s (counted from when it went black, not from the lock): the panel, saying the screen is dark; its field takes the place of the button.
      await page.waitForTimeout(Math.max(0, 3_300 - (Date.now() - lockedAt)));
      bridgePicture("black");
      await page.waitForTimeout(1_500);
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      await page.getByTestId("desktop-lock").waitFor({ timeout: 7_000 });
      expect(await unlock.isVisible()).toBe(false);
      expect(await status.isVisible()).toBe(false);
      expect(await page.getByTestId("desktop-lock-body").innerText()).toMatch(/^Its screen is dark right now/);
      await shot(page, "ls-04-dark-panel");
      // Its lock screen again: the picture, the line and the button.
      bridgePicture("lock");
      await unlock.waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await status.innerText()).toMatch(/Take control to type its password/);
      // Unlocked: neither.
      bridgePicture("desktop");
      bridgeSend({ ...hello, type: "status" });
      await unlock.waitFor({ state: "hidden", timeout: 5_000 });
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await status.innerText()).toBe("Watching App shell fixture");
      await page.context().close();
    });
  });
}, 60_000);

test("App shell LS-03c like the Mac app, the lock screen is sent once (it doesn't change): arriving in the first 800 ms it's held back, then shown, not the dark panel; a page opened on the locked Mac shows it too", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture, bridgeStill }) => {
      const watch = async (page: Page) => {
        await page.getByTestId("desktop-stage").waitFor();
        await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      };
      const page = await open(390, { hash: "#/computer", phone: true });
      await watch(page);
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      bridgeStill(true);
      await page.waitForTimeout(400);
      bridgePicture("lock");
      bridgeSend(lockedStatus());
      await page.getByTestId("desktop-bar-unlock").waitFor({ timeout: 5_000 });
      await page.waitForTimeout(4_000);
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await page.getByTestId("desktop-bar-unlock").isVisible()).toBe(true);
      // Another device opens its screen now: the Host sends the lock screen it has; nothing more comes, and it stays.
      const other = await open(390, { hash: "#/computer", phone: true });
      await watch(other);
      await other.getByTestId("desktop-bar-unlock").waitFor({ timeout: 5_000 });
      await other.waitForTimeout(4_000);
      expect(await other.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await other.locator('[data-testid="desktop-stage"] img.desktop-frame').first().getAttribute("src")).toBeTruthy();
      await other.context().close();
      // Unlocked, then locked with no new picture yet: the Host drops the desktop it had, so a device opening the screen now isn't shown what was on it.
      bridgePicture("desktop");
      bridgeSend({ ...hello, type: "status" });
      await page.getByTestId("desktop-bar-unlock").waitFor({ state: "hidden", timeout: 5_000 });
      await page.waitForTimeout(600);
      bridgeSend(lockedStatus());
      await page.waitForTimeout(300);
      const third = await open(390, { hash: "#/computer", phone: true });
      await watch(third);
      await third.waitForTimeout(1_800);
      expect(await third.locator('[data-testid="desktop-stage"] img.desktop-frame').evaluateAll(images => images.every(image => !image.getAttribute("src")))).toBe(true);
      await third.context().close();
      await page.context().close();
    });
  });
}, 90_000);

test("App shell LS-16 (owner's recording, 12-06) while a locked Mac's lock screen streams, the check for a lit or black picture reads its own copy of the newest frame, never the picture shown (on the iPhone that made WebKit paint it blank with every frame), one check at a time; 3 s of black still brings the panel, and the lock screen the picture", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture, bridgeStill }) => {
      const page = await open(390, { hash: "#/computer", phone: true, watchFrames: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      type Frames = { shownTouched: number; copies: number; active: number; most: number; holding: boolean; release(): void };
      const frames = () => page.evaluate(() => { const { shownTouched, copies, active, most } = (window as unknown as { __frames: Frames }).__frames; return { shownTouched, copies, active, most }; });
      // Locked, its lock screen keeps coming (a moving wallpaper sends a frame every 150 ms here): the picture shows, and stays untouched.
      bridgeSend(lockedStatus());
      bridgePicture("lock");
      const unlock = page.getByTestId("desktop-bar-unlock");
      await unlock.waitFor({ timeout: 5_000 });
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]:not([data-locked])'), null, { timeout: 5_000 });
      await page.waitForTimeout(2_000);
      const lit = await frames();
      expect(lit.shownTouched).toBe(0);
      // At most every half second: a few in 2 s, not one per frame (13 came).
      expect(lit.copies).toBeGreaterThanOrEqual(3);
      expect(lit.copies).toBeLessThanOrEqual(6);
      expect(lit.most).toBe(1);
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await page.locator('[data-testid="desktop-stage"] img.desktop-frame').first().getAttribute("src")).toBeTruthy();
      // A check that takes long (its copy decoding slowly) holds the next ones back: one at a time.
      await page.evaluate(() => { (window as unknown as { __frames: Frames }).__frames.holding = true; });
      await page.waitForTimeout(1_500);
      expect(await frames()).toMatchObject({ active: 1, most: 1 });
      await page.evaluate(() => { (window as unknown as { __frames: Frames }).__frames.release(); });
      await page.waitForTimeout(300);
      // Black for 3 s: the copies say so, and the panel comes; the lock screen again brings the picture back.
      bridgePicture("black");
      await page.getByTestId("desktop-lock").waitFor({ timeout: 7_000 });
      expect(await page.getByTestId("desktop-lock-body").innerText()).toMatch(/^Its screen is dark right now/);
      // The screen goes still on its lock screen, sent once, within half a second of the last check: it's checked when its turn comes.
      bridgeStill(true);
      bridgePicture("lock");
      await unlock.waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      // Black again, and the lock screen sent once while a check is still running: it's checked next.
      bridgeStill(false);
      bridgePicture("black");
      await page.getByTestId("desktop-lock").waitFor({ timeout: 7_000 });
      await page.evaluate(() => { (window as unknown as { __frames: Frames }).__frames.holding = true; });
      await page.waitForFunction(() => (window as unknown as { __frames: Frames }).__frames.active === 1, null, { timeout: 3_000 });
      bridgeStill(true);
      bridgePicture("lock");
      await page.waitForTimeout(400);
      await page.evaluate(() => { (window as unknown as { __frames: Frames }).__frames.release(); });
      await unlock.waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      bridgeStill(false);
      const after = await frames();
      expect(after.shownTouched).toBe(0);
      expect(after.most).toBe(1);
      // Unlocked, nothing is checked.
      bridgePicture("desktop");
      bridgeSend({ ...hello, type: "status" });
      await unlock.waitFor({ state: "hidden", timeout: 5_000 });
      const unlocked = await frames();
      await page.waitForTimeout(1_000);
      expect((await frames()).copies).toBe(unlocked.copies);
      await page.context().close();
    });
  });
}, 60_000);

test("App shell LS-13 a Mac that locks and sleeps at once (its lid closed): the screen says it's paused, and no lock panel, Control or \"locked\" line comes while the Host is away", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture, stopHost }) => {
      const page = await open(390, { hash: "#/computer", phone: true });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
      bridgePicture("black");
      bridgeSend(lockedStatus());
      bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
      await page.waitForTimeout(300);
      stopHost();
      await page.getByTestId("desktop-paused").waitFor({ timeout: 2_500 });
      await page.waitForTimeout(4_000);
      expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
      expect(await page.getByTestId("desktop-bar").isVisible()).toBe(false);
      expect(await page.getByTestId("desktop-status").innerText()).toBe("Paused: your Mac is asleep");
      await page.context().close();
    });
  });
}, 60_000);

test("App shell LS-05/07 in control, the lock screen takes the person's keys and taps (Return included); behind the dark panel nothing goes; Unlock from here and the panel's field have Show and Hide", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeMessages, bridgeSend, bridgePicture }) => {
      const page = await open(390, { hash: "#/computer", phone: true, native: true });
      await takeControl(page);
      // Unlocked, text goes as before.
      await page.getByTestId("control-keyboard").click();
      let mark = bridgeMessages.length;
      await page.keyboard.insertText("q");
      await until(async () => inputs(bridgeMessages, mark).some(event => event.type === "text"), "the text at the Host");
      expect(inputs(bridgeMessages, mark).filter(event => event.type === "text")).toEqual([{ type: "text", text: "q" }]);
      // ⌘ held in the keys row as the Mac locks is let go, so it doesn't join the password typed next.
      await page.getByTestId("control-key-Meta").click();
      await until(async () => JSON.stringify(inputs(bridgeMessages, mark).filter(event => event.type === "modifiers").at(-1)?.held) === JSON.stringify(["Meta"]), "⌘ held at the Host");
      await page.getByTestId("control-keyboard").click();
      bridgePicture("lock");
      bridgeSend(lockedStatus());
      await page.getByTestId("desktop-lock-bar").waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("control-key-Meta").getAttribute("aria-pressed")).toBe("false");
      expect(await page.getByTestId("desktop-lock-bar-text").innerText()).toBe("Locked. Type its password on the lock screen.");
      await shot(page, "ls-05-control-lock-screen");
      // Typed on the device's keyboard, the password and Return reach the Mac; the text is marked for its lock screen (typed with its layout's keys).
      await page.getByTestId("control-keyboard").click();
      mark = bridgeMessages.length;
      await page.keyboard.insertText("abc");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(400);
      const typed = inputs(bridgeMessages, mark).filter(event => event.type === "text" || event.type === "key").map(event => event.type === "text" ? `text:${event.text}` : `key:${event.key}`);
      expect(typed).toEqual(["text:abc", "key:Enter"]);
      expect(inputs(bridgeMessages, mark).find(event => event.type === "text")).toEqual({ type: "text", text: "abc", lockScreen: true });
      // A tap reaches it as a click.
      await page.getByTestId("control-keyboard").click();
      const touch = await fingers(page), box = await stageBox(page);
      mark = bridgeMessages.length;
      await touch.tap({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
      await page.waitForTimeout(400);
      expect(inputs(bridgeMessages, mark).filter(event => event.type === "mouse").map(event => event.kind)).toEqual(["move", "down", "up"]);
      // Unlock from here, from the bar: Show displays what was typed, Hide hides it.
      await page.getByTestId("desktop-lock-bar-unlock").click();
      const field = page.getByTestId("unlock-here-password");
      await field.waitFor();
      await field.fill("secret");
      await page.getByTestId("unlock-here-password-reveal").click();
      expect(await field.getAttribute("type")).toBe("text");
      expect(await page.getByTestId("unlock-here-password-reveal").innerText()).toBe("Hide");
      await shot(page, "ls-07-unlock-show");
      // LS-07b: with a phone's keyboard up (the visible area shrunk to 400 px above it, as the page measures it), the dialog sits there: its buttons aren't
      // behind the keyboard (rule D3).
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport!, "height", { configurable: true, get: () => 400 });
        window.visualViewport!.dispatchEvent(new Event("resize"));
      });
      await page.waitForFunction(() => document.documentElement.hasAttribute("data-keyboard"), null, { timeout: 3_000 });
      await page.waitForTimeout(150);
      const [dialogBox, confirmBox] = [(await page.getByTestId("unlock-here-dialog").boundingBox())!, (await page.getByTestId("dialog-confirm").boundingBox())!];
      expect(confirmBox.y + confirmBox.height).toBeLessThanOrEqual(400);
      expect(dialogBox.y).toBeGreaterThanOrEqual(0);
      await shot(page, "ls-07-unlock-keyboard");
      await page.evaluate(() => { delete (window.visualViewport as unknown as { height?: number }).height; window.visualViewport!.dispatchEvent(new Event("resize")); });
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-keyboard"), null, { timeout: 3_000 });
      await page.getByTestId("unlock-here-password-reveal").click();
      expect(await field.getAttribute("type")).toBe("password");
      await page.getByTestId("dialog-cancel").click();
      // Black: the panel, its field with Show, and nothing goes to the Mac.
      bridgePicture("black");
      await page.getByTestId("desktop-lock").waitFor({ timeout: 7_000 });
      await page.getByTestId("desktop-lock-password").fill("secret");
      await page.getByTestId("desktop-lock-reveal").click();
      expect(await page.getByTestId("desktop-lock-password").getAttribute("type")).toBe("text");
      mark = bridgeMessages.length;
      await page.getByTestId("control-keyboard").click();
      await page.keyboard.insertText("xyz");
      await page.waitForTimeout(400);
      expect(inputs(bridgeMessages, mark).filter(event => event.type === "text" || event.type === "mouse")).toEqual([]);
      // Its lock screen again, and Done: the page's line still says it's locked (not "Watching"), with Unlock from here beside Control.
      bridgePicture("lock");
      await page.getByTestId("desktop-lock-bar").waitFor({ timeout: 5_000 });
      await page.getByTestId("control-done").click();
      await page.getByTestId("desktop-bar-unlock").waitFor({ timeout: 5_000 });
      expect(await page.getByTestId("desktop-status").innerText()).toMatch(/is locked\. Take control to type its password/);
      expect(await page.getByTestId("desktop-lock-bar").isVisible()).toBe(false);
      // The panel again (black): what was shown before is hidden again, and the field is empty.
      bridgePicture("black");
      await page.getByTestId("desktop-lock").waitFor({ timeout: 7_000 });
      expect(await page.getByTestId("desktop-lock-password").getAttribute("type")).toBe("password");
      expect(await page.getByTestId("desktop-lock-password").inputValue()).toBe("");
      expect(await page.getByTestId("desktop-lock-reveal").innerText()).toBe("Show");
      await page.context().close();
    });
  });
}, 90_000);

test("App shell LS-09b with the gate off and Mac unlock off, ending control of a locked Mac says \"Watching\", as before", async () => {
  await fixture(false, async ({ open, bridgeSend }) => {
    const page = await open(390, { hash: "#/computer", phone: true });
    await takeControl(page);
    bridgeSend(lockedStatus());
    await page.waitForTimeout(1_000);
    await page.getByTestId("control-end").click();
    await page.getByTestId("control-view").waitFor({ state: "detached", timeout: 5_000 });
    expect(await page.getByTestId("desktop-status").innerText()).toBe("Watching App shell fixture");
    await page.context().close();
  });
}, 60_000);

test("App shell LS-12 the lock screen's bar in a landscape phone (Chinese, dark) and a paired laptop (English): one line, clear of the control bar, with Unlock from here", async () => {
  await withMacUnlock(async () => {
    await fixture(true, async ({ open, bridgeSend, bridgePicture }) => {
      const check = async (page: Page, name: string, text: string) => {
        await takeControl(page);
        bridgePicture("lock");
        bridgeSend(lockedStatus());
        const bar = page.getByTestId("desktop-lock-bar");
        await bar.waitFor({ timeout: 5_000 });
        expect(await page.getByTestId("desktop-lock-bar-text").innerText()).toBe(text);
        const [box, controls] = [(await bar.boundingBox())!, (await page.getByTestId("control-view").locator(".control-bar").first().boundingBox())];
        expect(box.height).toBeLessThanOrEqual(46);
        if (controls) expect(box.y + box.height).toBeLessThan(controls.y);
        await shot(page, name);
        bridgePicture("desktop");
        bridgeSend({ ...hello, type: "status" });
        await bar.waitFor({ state: "hidden", timeout: 5_000 });
        await page.context().close();
      };
      await check(await open(844, { hash: "#/computer", phone: true, native: true, height: 390, language: "zh", dark: true }), "ls-12-landscape-zh-dark", "已锁定。直接在锁屏上输入密码即可。");
      await check(await open(1280, { hash: "#/computer", phone: true }), "ls-12-laptop-en", "Locked. Type its password on the lock screen.");
    });
  });
}, 90_000);

// The screen sharing review (12-05, 19:02 PT): the screens as they are, for the redesign's before-and-after.
test.skipIf(process.env.OPENOX_APP_SHELL_CAPTURE !== "screen" || !shots)("App shell capture: screen sharing on a phone, in landscape and on a desktop", async () => {
  await fixture(true, async ({ open }) => {
    const live = (page: Page) => page.waitForFunction(() => document.querySelector('[data-testid="desktop-stage"]')?.hasAttribute("data-live"), null, { timeout: 15_000 });
    const pinch = (page: Page, deltaY: number) => page.getByTestId("desktop-stage").evaluate((element, deltaY) => {
      const box = element.getBoundingClientRect();
      element.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: box.left + box.width * 0.3, clientY: box.top + box.height * 0.3, deltaY, ctrlKey: true }));
    }, deltaY);
    for (const [name, width, height] of [["phone", 390, 844], ["landscape", 844, 390], ["desktop", 1280, 800]] as const) {
      const page = await open(width, { hash: "#/computer", height, phone: true, native: name !== "desktop" });
      await page.getByTestId("desktop-stage").waitFor();
      await page.evaluate(() => document.querySelector('[data-testid="desktop-stage"]')!.scrollIntoView({ block: "center" }));
      await live(page);
      await page.waitForTimeout(600);
      await shot(page, `ss-${name}-watch`);
      await page.getByTestId("desktop-control").click();
      await page.getByTestId("control-view").waitFor();
      await page.waitForTimeout(800);
      await shot(page, `ss-${name}-control`);
      if (await page.getByTestId("control-tip-ok").isVisible()) await page.getByTestId("control-tip-ok").click();
      await page.getByTestId("control-keyboard").click();
      await page.waitForTimeout(300);
      await shot(page, `ss-${name}-keys`);
      await page.getByTestId("control-key-fn").click();
      await page.waitForTimeout(200);
      await shot(page, `ss-${name}-fn`);
      await page.getByTestId("control-keyboard").click();
      await page.getByTestId("control-mac").click();
      await page.waitForTimeout(500);
      await shot(page, `ss-${name}-mac`);
      if (await page.getByTestId("control-mac-gestures").isVisible()) {
        await page.getByTestId("control-mac-gestures").click();
        await page.waitForTimeout(600);
        await shot(page, `ss-${name}-gestures`);
        await page.getByTestId("control-gestures-done").click();
      }
      await page.waitForTimeout(400);
      if (name !== "desktop") {
        await page.getByTestId("control-way").click();
        await page.waitForTimeout(300);
        await shot(page, `ss-${name}-touch`);
        await page.getByTestId("control-way").click();
      }
      await page.getByTestId("control-zoom").click();
      await page.waitForTimeout(500);
      await shot(page, `ss-${name}-zoomed`);
      await page.context().close();
    }
  });
}, 180_000);

// Decision 0081: an offline copy on each device and a queue kept across restarts.
async function offlineFixture(on: boolean, work: (fixture: Fixture) => Promise<void>) {
  const prior = process.env.OPENOX_OFFLINE_COPY;
  if (on) process.env.OPENOX_OFFLINE_COPY = "1"; else delete process.env.OPENOX_OFFLINE_COPY;
  try { await fixture(true, work); }
  finally { if (prior === undefined) delete process.env.OPENOX_OFFLINE_COPY; else process.env.OPENOX_OFFLINE_COPY = prior; }
}
/** The copy as the page keeps it, read with the page's own key (which can't be exported); null when nothing of it is stored. `look`: is this text in it,
 * and in the bytes stored? Decision 0105 (2b-1): `format`, the store of reads and its index or 0081's `single` record; `records`, where each read is
 * stored, with a mark of its sealed bytes (new each time it's written); `missing`, reads the index lists that aren't stored; `orphans`, stored reads it
 * doesn't list. */
const storedCopy = (page: Page, look = "") => page.evaluate(async look => {
  if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer; at?: number; bytes?: number };
    const all = (store: string) => !db.objectStoreNames.contains(store) ? Promise.resolve([] as [string, unknown][]) : new Promise<[string, unknown][]>((resolve, reject) => {
      const transaction = db.transaction(store), keys = transaction.objectStore(store).getAllKeys(), values = transaction.objectStore(store).getAll();
      transaction.oncomplete = () => resolve(keys.result.map((key, at) => [String(key), values.result[at]]));
      transaction.onerror = () => reject(transaction.error);
    });
    const keys = new Map(await all("keys")), data = new Map(await all("data")), records = new Map(await all("entries") as [string, Sealed][]);
    const key = keys.get("copy") as CryptoKey | undefined, index = data.get("index") as Sealed | undefined, single = data.get("copy") as Sealed | undefined, box = index ?? single;
    // Decision 0107 (2c): files kept count too (see `storedFiles`), without their parts being read.
    const parts = !db.objectStoreNames.contains("parts") ? 0 : await new Promise<number>((resolve, reject) => {
      const request = db.transaction("parts").objectStore("parts").count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (!box && !records.size && !data.has("files") && !parts) return null;
    const open = async (sealed: Sealed) => new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key!, sealed.data));
    const texts: string[] = [], entries: [string, { body: { blocks?: unknown[] } | null }][] = [], placed: Record<string, { id: string; mark: string; bytes: number }> = {}, missing: string[] = [];
    // Decision 0105 (2b-3a): each kept read's change number.
    const numbers: Record<string, number | undefined> = {};
    const listed = new Set<string>();
    // Decision 0107 (2b-4): when a page last reached the Host, and whether the copy goes after 30 days without.
    let reached: number | undefined, expires: number | undefined;
    if (key && index) {
      const text = await open(index);
      texts.push(text);
      const parsed = JSON.parse(text) as { entries: [string, { id: string; n?: number }][]; reached?: number; expires?: number };
      reached = parsed.reached;
      expires = parsed.expires;
      for (const [path, meta] of parsed.entries) {
        listed.add(meta.id);
        numbers[path] = meta.n;
        const record = records.get(meta.id);
        if (!record) { missing.push(path); continue; }
        const body = await open(record);
        texts.push(body);
        entries.push([path, { body: JSON.parse(body) as { blocks?: unknown[] } | null }]);
        placed[path] = { id: meta.id, mark: [...record.iv].map(byte => byte.toString(16).padStart(2, "0")).join(""), bytes: record.data.byteLength };
      }
    } else if (key && single) {
      const text = await open(single);
      texts.push(text);
      entries.push(...(JSON.parse(text) as { entries: [string, { body: { blocks?: unknown[] } | null }][] }).entries);
    }
    const raw = (sealed: Sealed) => new TextDecoder("utf-8", { fatal: false }).decode(sealed.data);
    const stored = (box?.data.byteLength ?? 0) + Object.values(placed).reduce((sum, { id }) => sum + records.get(id)!.data.byteLength, 0);
    return { format: index ? "index" : single ? "single" : "none", single: !!single, paths: entries.map(([path]) => path), stored,
      blocks: Object.fromEntries(entries.filter(([, entry]) => Array.isArray(entry.body?.blocks)).map(([path, entry]) => [path, entry.body!.blocks!.length])) as Record<string, number>,
      records: placed, missing, orphans: [...records.keys()].filter(id => !listed.has(id)),
      exportable: key ? await crypto.subtle.exportKey("raw", key).then(() => true, () => false) : false, extractable: key?.extractable ?? false,
      inPlain: look ? texts.some(text => text.includes(look)) : false, inStored: look ? [box, ...records.values()].some(sealed => !!sealed && raw(sealed).includes(look)) : false,
      bytes: box?.bytes ?? box?.data.byteLength ?? 0, at: box?.at ?? 0, numbers, reached, expires,
      /** The kept reads whose answers hold `look`. */ found: look ? entries.filter(([, entry]) => JSON.stringify(entry.body).includes(look)).map(([path]) => path) : [] };
  } finally { db.close(); }
}, look);
/** The page goes to the background, as a phone app does, which writes its copy out at once. */
const background = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  delete (document as { visibilityState?: string }).visibilityState;
  document.dispatchEvent(new Event("visibilitychange"));
});
/** Hidden, so the page writes its copy, and left hidden (coming back into view reads the Host's settings again); `show` brings it back. */
const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
});
const show = (page: Page) => page.evaluate(() => {
  delete (document as { visibilityState?: string }).visibilityState;
  document.dispatchEvent(new Event("visibilitychange"));
});
const copyAllowed = [/^\/api\/session$/, /^\/api\/settings$/, /^\/api\/identity$/, /^\/api\/conversations$/, /^\/api\/conversations\/main$/, /^\/api\/conversations\/\d+$/,
  /^\/api\/(?:feed|ideas)(?:\?[^#]*)?$/, /^\/api\/goals$/, /^\/api\/goals\/[A-Za-z0-9_-]+$/, /^\/api\/spaces(?:\?[^#]*)?$/, /^\/api\/spaces\/navigation$/, /^\/api\/library(?:\?[^#]*)?$/,
  /^\/api\/connectors$/, /^\/api\/computer$/, /^\/api\/computer\/readiness$/, /^\/api\/schedules(?:\?summary=1)?$/, /^\/api\/todos\?summary=1$/];
const offlinePage = (page: Page) => page.evaluate(() => !!document.querySelector('meta[name="openox-offline"]')).catch(() => false);

/** Every toast a page shows from its next load on, in order (they go by themselves, so they're recorded as they come). */
async function recordToasts(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = (window as unknown as { toastsSeen: string[] }).toastsSeen = [];
    new MutationObserver(() => {
      for (const toast of document.querySelectorAll<HTMLElement>(".toast")) if (!toast.dataset.seen) { toast.dataset.seen = "1"; seen.push(toast.innerText.replace(/\s+/g, " ").replace(/ ?Details$/, "").trim()); }
    }).observe(document, { childList: true, subtree: true });
  });
}
const toastsSeen = (page: Page) => page.evaluate(() => (window as unknown as { toastsSeen?: string[] }).toastsSeen ?? []);

test("App shell OC-01 (decision 0081) without OPENOX_OFFLINE_COPY nothing is kept: no one-file page, no copy, no offline worker, no Data controls row", async () => {
  await offlineFixture(false, async ({ api, open, origin, ids }) => {
    expect((await fetch(`${origin}/offline.html`)).status).toBe(404);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineCopy).toBeUndefined();
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await background(page);
    await Bun.sleep(2_500);
    expect(await page.evaluate(async () => ({ copy: (await indexedDB.databases()).some(db => db.name === "ox-offline"), marker: localStorage.getItem("ox.offlineCopy"),
      worker: localStorage.getItem("ox.offlineWorker"), registrations: (await navigator.serviceWorker.getRegistrations()).length }))).toEqual({ copy: false, marker: null, worker: null, registrations: 0 });
    await page.goto(page.url().replace(/#.*$/, "#/settings/data"));
    await page.getByTestId("muse-data-privacy").waitFor();
    expect(await page.getByTestId("data-device-copy").count()).toBe(0);
  });
}, 90_000);

test("App shell OC-12/02/03 (decision 0081) the Host's one-file page; the copy keeps only the allowed reads, encrypted with a key that can't be exported", async () => {
  await offlineFixture(true, async ({ api, open, origin, ids }) => {
    // OC-12: one file, its script inside, allowed by hash; no cookie needed, and no user data in it.
    const response = await fetch(`${origin}/offline.html`);
    const html = await response.text(), policy = response.headers.get("content-security-policy") ?? "", script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
    expect([response.status, response.headers.get("cache-control"), /^[0-9a-f]{16}$/.test(response.headers.get("x-openox-build") ?? "")]).toEqual([200, "no-store", true]);
    expect([html.includes('<meta name="openox-offline" content="1">'), /<script[^>]+src=/.test(html), html.includes('rel="stylesheet"'), script.length > 100_000,
      policy.includes(`'sha256-${new Bun.CryptoHasher("sha256").update(script).digest("base64")}'`), html.includes("coastal drive")]).toEqual([true, false, false, true, true, false]);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.offlineCopy).toBe(true);
    // OC-02: what this device read is kept, and nothing else.
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    for (const hash of [`#/c/${ids.sides[0]}`, "#/feed", "#/ideas", "#/goals", "#/library", "#/computer"]) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await Bun.sleep(700);
    }
    await background(page);
    // A sentence from the main chat, to look for in the copy and in the bytes stored.
    const sentence = /"text":"([^"\\]{24,80})"/.exec(await (await api(`/api/conversations/${ids.main}`)).text())?.[1] ?? "";
    expect(sentence.length).toBeGreaterThan(23);
    let copy: Awaited<ReturnType<typeof storedCopy>> = null;
    const has = (start: string) => !!copy && copy.paths.some(path => path === start || path.startsWith(`${start}?`));
    await until(async () => { copy = await storedCopy(page, sentence); return has("/api/feed") && has("/api/ideas") && has(`/api/conversations/${ids.sides[0]}`); }, "the copy");
    const kept = copy!;
    for (const path of ["/api/session", "/api/settings", "/api/conversations", "/api/conversations/main", `/api/conversations/${ids.main}`, `/api/conversations/${ids.sides[0]}`,
      "/api/feed", "/api/ideas", "/api/goals", "/api/computer", "/api/identity"]) expect([path, has(path)]).toEqual([path, true]);
    expect(kept.paths.filter(path => !copyAllowed.some(pattern => pattern.test(path)))).toEqual([]);
    // Hiding the page saves at once what was read since (the next timed save is 30 s after the last).
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.sides[1]}`);
    await page.getByTestId("composer-input").waitFor();
    await Bun.sleep(1_000);
    await background(page);
    await until(async () => (await storedCopy(page))?.paths.includes(`/api/conversations/${ids.sides[1]}`) === true, "saved when hidden", 5_000);
    // OC-03: only ciphertext is stored, and the key can't be read out.
    expect([kept.inPlain, kept.inStored, kept.exportable, kept.extractable]).toEqual([true, false, false, false]);
    expect(await page.evaluate(() => localStorage.getItem("ox.offlineCopy"))).toBe("1");
  });
}, 120_000);

// Decision 0105, step 1, slice 1a (FO-05): the page asks for a chat's view without the messages list it never reads, so less is sent; the chat looks the
// same, and the device's copy (0081) still keeps it under the same name.
test("App shell FO-05 (decision 0105) with OPENOX_FAST_OPEN the page asks for chat views without their messages list; the chat looks the same at 1280 and 390, and the copy keeps it", async () => {
  const seen: Record<string, string> = {};
  const prior = process.env.OPENOX_FAST_OPEN;
  try {
    for (const on of [false, true]) {
      if (on) process.env.OPENOX_FAST_OPEN = "1"; else delete process.env.OPENOX_FAST_OPEN;
      await offlineFixture(true, async ({ open, ids }) => {
        for (const [width, language, dark] of [[1280, "en", false], [390, "zh", true]] as const) {
          const page = await open(width, { hash: `#/c/${ids.main}`, language, dark });
          const asked: { view: string | null; messages: boolean }[] = [];
          page.on("response", response => {
            const url = new URL(response.url());
            if (!/^\/api\/conversations\/\d+$/.test(url.pathname) || response.request().method() !== "GET") return;
            void response.json().then(body => asked.push({ view: response.request().headers()["x-openox-view"] ?? null, messages: "messages" in (body as object) }), () => {});
          });
          await page.reload();
          await page.getByTestId("user-message").first().waitFor();
          await until(async () => asked.length > 0, "the chat's view");
          await Bun.sleep(500);
          expect(asked.every(item => item.view === (on ? "page" : null) && item.messages === !on)).toBe(true);
          seen[`${on} ${width}`] = await page.getByTestId("transcript").innerText();
          await shot(page, `fo05-${width}-${language}${dark ? "-dark" : ""}-${on ? "on" : "off"}`);
          if (on) {
            // The copy keeps the chat (its blocks) under the same name as before.
            await background(page);
            await until(async () => ((await storedCopy(page))?.blocks[`/api/conversations/${ids.main}`] ?? 0) > 0, "the chat in the copy");
          }
          await page.context().close();
        }
      });
    }
  } finally { if (prior === undefined) delete process.env.OPENOX_FAST_OPEN; else process.env.OPENOX_FAST_OPEN = prior; }
  expect(seen["true 1280"]!.length).toBeGreaterThan(40);
  expect(seen["true 1280"]).toBe(seen["false 1280"]);
  expect(seen["true 390"]).toBe(seen["false 390"]);
}, 180_000);

// Decision 0105, step 1, slice 1b (FO-10…FO-14): with fast opening, a page with this device's copy shows it at once ("Updating…" after half a second), changes wait,
// and the Host's state replaces it in place when its stream answers; without the Host for 10 s the connection status speaks; a removed device keeps nothing.
async function fastOpenFixture(work: (fixture: Fixture) => Promise<void>, { fast = true, copy = true } = {}) {
  const prior = process.env.OPENOX_FAST_OPEN;
  if (fast) process.env.OPENOX_FAST_OPEN = "1"; else delete process.env.OPENOX_FAST_OPEN;
  try { await offlineFixture(copy, work); }
  finally { if (prior === undefined) delete process.env.OPENOX_FAST_OPEN; else process.env.OPENOX_FAST_OPEN = prior; }
}
/** A chat read once (so this device's copy holds it, with the settings), then (`hold`): everything the page asks of the Host held back until `release()`, as
 * a slow Host's answers are; and when the page asked the Host for the chat's view. */
async function keptChat(page: Page, id: number, { hold = true } = {}) {
  await page.getByTestId("user-message").first().waitFor();
  await background(page);
  // The copy written, and its marker set just after (a page that goes at once could otherwise leave the copy without it).
  await until(async () => { const copy = await storedCopy(page); return !!copy && (copy.blocks[`/api/conversations/${id}`] ?? 0) > 0 && copy.paths.includes("/api/settings")
    && await page.evaluate(() => localStorage.getItem("ox.offlineCopy") === "1"); }, "the copy");
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  // The media read is dropped while held (as a request can be), so only the one made when the Host answers offers the microphone.
  let released = false;
  void held.then(() => { released = true; });
  if (hold) await page.route("**/api/**", async route => {
    if (!released && new URL(route.request().url()).pathname === "/api/media") { await route.abort().catch(() => {}); return; }
    await held;
    await route.continue().catch(() => {});
  });
  const asked: number[] = [];
  page.on("request", request => { if (request.method() === "GET" && new URL(request.url()).pathname === `/api/conversations/${id}`) asked.push(Date.now()); });
  return { release, asked };
}
const pillNow = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('[data-testid="connection-pill"]')?.innerText.trim() ?? "");

test("App shell FO-10/11 (decision 0105) with OPENOX_FAST_OPEN a page with this device's copy shows it at once with Updating…, changes wait (what needs the Host, tapped, says to wait a moment with the pill's Updating sign), and the Host's state replaces it in place", async () => {
  await fastOpenFixture(async ({ api, open, ids, say }) => {
    for (const [width, language, dark] of [[390, "en", false], [1280, "zh", true]] as const) {
      const page = await open(width, { hash: `#/c/${ids.main}`, language, dark });
      const { release, asked } = await keptChat(page, ids.main);
      const before = (await page.getByTestId("transcript").innerText()).trim();
      // The page that was read may still be finishing a read of its own.
      await Bun.sleep(300);
      asked.length = 0;
      const started = Date.now();
      await page.reload();
      // At once, from the copy: the chat as it was, with nothing asked of the Host for it.
      await page.getByTestId("user-message").first().waitFor();
      const shown = Date.now() - started;
      expect((await page.getByTestId("transcript").innerText()).trim()).toBe(before);
      expect(asked).toEqual([]);
      expect(shown).toBeLessThan(3_000);
      await until(async () => (await pillNow(page)) === (language === "zh" ? "正在更新…" : "Updating…"), "Updating…", 3_000);
      // FO-11: changes wait, with the reason, and a message sent now goes once the page is live.
      expect(await page.evaluate(() => [document.documentElement.hasAttribute("data-host-away"),
        JSON.parse(getComputedStyle(document.documentElement).getPropertyValue("--conn-answer-later"))])).toEqual([true, language === "zh" ? "稍等，正在更新。" : "Wait a moment: updating."]);
      // What needs the Host, tapped, says the same, with the pill's own Updating sign, not a success's check.
      await page.evaluate(() => {
        const retry = Object.assign(document.createElement("button"), { type: "button", textContent: "Try again" });
        retry.dataset.testid = "retry-reply";
        retry.style.cssText = "position:fixed;z-index:60;left:24px;top:50%";
        document.body.append(retry);
      });
      await page.getByTestId("retry-reply").click();
      const said = page.getByTestId("toast-info").filter({ hasText: language === "zh" ? "稍等，正在更新。" : "Wait a moment: updating." });
      await said.waitFor();
      const sign = (svg: SVGElement | HTMLElement) => [svg.querySelector("path")?.getAttribute("d"), getComputedStyle(svg).color];
      expect([await said.getAttribute("data-icon"), await said.locator("svg").first().evaluate(sign)])
        .toEqual(["reload", await page.getByTestId("connection-pill").locator("svg").first().evaluate(sign)]);
      await page.evaluate(() => { document.querySelector('[data-testid="retry-reply"]')?.remove(); document.querySelectorAll(".toast").forEach(item => item.remove()); });
      await shot(page, `fo10-${width}-${language}${dark ? "-dark" : ""}-updating`);
      const text = `Sent while updating ${width}`;
      await page.getByTestId("composer-input").fill(text);
      await page.getByTestId("send").click();
      // It waits on this device, and the Host doesn't have it yet.
      await page.getByTestId("queued-status").first().waitFor({ timeout: 3_000 });
      expect(((await (await api(`/api/conversations/${ids.main}`)).json()) as View).messages.some(message => plain(message.content) === text)).toBe(false);
      // Meanwhile the Host goes on: another request is answered there.
      const answer = `Reply ${width}.`;
      await say(ids.main, `Long reply ${width} x1`);
      expect(await page.getByText(answer).count()).toBe(0);
      release();
      // The Host's state, in place: its new answer, the message sent once, the pill gone.
      await page.getByText(answer).first().waitFor({ timeout: 15_000 });
      await until(async () => (await pillNow(page)) === "", "no pill", 10_000);
      expect(asked.length).toBeGreaterThan(0);
      await until(async () => {
        const view = await (await api(`/api/conversations/${ids.main}`)).json() as View;
        return view.messages.filter(message => message.role === "user" && plain(message.content) === text).length === 1 && !view.busy;
      }, "the message sent once", 20_000);
      await page.getByText(text).first().waitFor();
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(false);
      // The microphone, from the media read once the box was drawn.
      await page.getByTestId("dictate").waitFor({ timeout: 5_000 });
      await shot(page, `fo10-${width}-${language}${dark ? "-dark" : ""}-live`);
      await page.context().close();
    }
  });
}, 180_000);

test("App shell FO-12 (decision 0105) with the Host out of reach, the copy shows with Updating…; after 10 s changes still wait, and the connection status takes over", async () => {
  await fastOpenFixture(async ({ open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.main}` });
    await keptChat(page, ids.main, { hold: false });
    const savedAt = (await storedCopy(page))!.at;
    // Nothing the page asks of the Host is ever answered (a Mac that just slept, a network that drops everything).
    await page.route("**/api/**", () => {});
    const reloaded = Date.now();
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => (await pillNow(page)) === "Updating…", "Updating…", 3_000);
    // A copy only read back isn't saved again as if it were new.
    await Bun.sleep(3_000);
    expect((await storedCopy(page))!.at).toBe(savedAt);
    // Past 10 s: still holding changes back, with something said.
    await Bun.sleep(7_800);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(true);
    expect(await pillNow(page)).not.toBe("");
    // The check starts at 10 s (the stream's own watchdog would only say so later).
    await until(async () => { const text = await pillNow(page); return text !== "" && text !== "Updating…"; }, "the connection status", Math.max(1_000, 17_000 - (Date.now() - reloaded)));
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(true);
    expect(await page.getByTestId("user-message").count()).toBeGreaterThan(0);
    await page.context().close();
  });
}, 120_000);

test("App shell FO-13 (decision 0105) without OPENOX_FAST_OPEN, or without a copy, the page opens as before: from the Host, with no Updating…", async () => {
  for (const options of [{ fast: false, copy: true }, { fast: true, copy: false }]) {
    await fastOpenFixture(async ({ open, ids }) => {
      const page = await open(390, { hash: `#/c/${ids.main}` });
      await page.getByTestId("user-message").first().waitFor();
      if (options.copy) await background(page);
      await Bun.sleep(1_000);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route("**/api/events*", async route => { await held; await route.continue().catch(() => {}); });
      const asked: number[] = [];
      page.on("request", request => { if (request.method() === "GET" && new URL(request.url()).pathname === `/api/conversations/${ids.main}`) asked.push(Date.now()); });
      await page.reload();
      await page.getByTestId("user-message").first().waitFor();
      expect([JSON.stringify(options), asked.length > 0]).toEqual([JSON.stringify(options), true]);
      await Bun.sleep(1_000);
      expect(await pillNow(page)).not.toBe("Updating…");
      release();
      await page.context().close();
    }, options);
  }
}, 150_000);

test("App shell FO-14 (decision 0105) a device removed on the Host: the copy shows a moment, then pairing, and the copy is gone", async () => {
  await fastOpenFixture(async ({ api, open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, phone: true });
    await keptChat(page, ids.main, { hold: false });
    // Whether the copy's chat was shown at all, however briefly.
    await page.addInitScript(() => {
      new MutationObserver(() => { if (document.querySelector('[data-testid="user-message"]')) (window as unknown as { sawCopy: boolean }).sawCopy = true; })
        .observe(document, { childList: true, subtree: true });
    });
    const url = page.url();
    // The phone is away (closed) while it's removed on the Host.
    await page.goto("about:blank");
    const { devices } = await (await api("/api/devices")).json() as { devices: { id: string; name: string }[] };
    const phone = devices.find(device => device.name === "QA phone")!;
    expect((await api(`/api/devices/${encodeURIComponent(phone.id)}`, "DELETE")).status).toBe(200);
    const opened = Date.now();
    await page.goto(url);
    await page.getByTestId("pair-code").waitFor({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { sawCopy?: boolean }).sawCopy === true)).toBe(true);
    expect(await page.getByTestId("user-message").count()).toBe(0);
    await until(async () => (await storedCopy(page)) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null
      && await page.evaluate(() => localStorage.getItem("ox.fastOpen")) === null, "the copy gone", 10_000);
    // The opening is over: past its 10 s nothing draws the pairing form again, so a code being typed stays.
    await page.getByTestId("pair-code").fill("123456");
    await Bun.sleep(Math.max(0, 12_000 - (Date.now() - opened)));
    expect(await page.getByTestId("pair-code").inputValue()).toBe("123456");
    await page.context().close();
  });
}, 120_000);

test("App shell FO-14b (decision 0105) opening from the copy, the Host's session is asked before anything is read again: told this device is no longer paired, the copy goes and isn't written back", async () => {
  await fastOpenFixture(async ({ open, ids }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await keptChat(page, ids.main, { hold: false });
    // As 0081's OC-11d: the Host's session says this device isn't paired (a 200), while its stream still opens.
    await page.route("**/api/session", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paired: false, device: null }) }));
    await page.reload();
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy gone");
    await page.getByTestId("pair-code").waitFor();
    await background(page);
    await Bun.sleep(2_500);
    expect(await storedCopy(page)).toBe(null);
    await page.context().close();
  });
}, 120_000);

// Decision 0105, slice 1c (FO-17): the apps open their saved page at once. Told it's opening, the page shows the copy and goes live in place; it says whether its
// Host has fast opening on; without a copy it hands back to the app; a newer Host build asks the app for the live page (a reload would open the saved one again).
async function savedOpeningFixture(work: (fixture: Fixture) => Promise<void>, { fast = true, refresh = true } = {}) {
  const prior = process.env.OPENOX_CLIENT_REFRESH;
  if (refresh) process.env.OPENOX_CLIENT_REFRESH = "1"; else delete process.env.OPENOX_CLIENT_REFRESH;
  try { await fastOpenFixture(work, { fast }); }
  finally { if (prior === undefined) delete process.env.OPENOX_CLIENT_REFRESH; else process.env.OPENOX_CLIENT_REFRESH = prior; }
}
/** What the page told the app's bridge (the saved page's stand-in), in order, other than its copy marker. */
const bridgeCalls = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("ox-test.calls") ?? "[]") as unknown[][]).filter(call => call[0] !== "offlineCopy" && call[0] !== "away"));
/** The phases the page reported to the app's away chat (decision 0085), in order. */
const awayReports = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("ox-test.away") ?? "[]") as [string, string][])
  .filter(([, page]) => page === (window as unknown as { __documentId: string }).__documentId).map(([phase]) => phase));
/** The Host's address answers with the one-file page (`body()`), as the apps open it from the device, without the Host's headers; with null, the Host's page. */
const serveSaved = (page: Page, origin: string, body: () => string | null) => page.route(url => url.origin === origin && url.pathname === "/", route => {
  const saved = route.request().resourceType() === "document" ? body() : null;
  return saved === null ? route.continue() : route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: saved });
});
const sameDocument = (page: Page, mark = false) => page.evaluate(mark => {
  if (mark) (window as unknown as { sameDocument: boolean }).sameDocument = true;
  return (window as unknown as { sameDocument?: boolean }).sameDocument === true;
}, mark);

test("App shell FO-17 (decision 0105, 1c) the app's saved page, opening: the copy at once with Updating…, then live in place in the same page; fast opening reported; a newer Host build asks the app for the live page; without a copy it hands back; not opening, 0081's offline start", async () => {
  await savedOpeningFixture(async ({ origin, open, ids, say }) => {
    for (const [width, language, dark] of [[390, "en", false], [1280, "zh", true]] as const) {
      const page = await open(width, { hash: width === 390 ? "#/main" : `#/c/${ids.main}`, language, dark, savedPageBridge: true });
      // The live page says fast opening is on: its Host has it, it keeps a copy, and it knows its build, which goes with it.
      await until(async () => JSON.stringify(await bridgeCalls(page)) === '[["fastOpen",true]]', "fast opening reported");
      expect(await page.evaluate(() => [localStorage.getItem("ox-test.build"), document.querySelector('meta[name="openox-web"]')?.getAttribute("content")]))
        .toEqual([expect.stringMatching(/^[0-9a-f]{16}$/), expect.stringMatching(/^[0-9a-f]{16}$/)]);
      const [reported, own] = await page.evaluate(() => [localStorage.getItem("ox-test.build"), document.querySelector('meta[name="openox-web"]')?.getAttribute("content")]);
      expect(reported).toBe(own!);
      await keptChat(page, ids.main, { hold: false });
      // A slow Host: everything the page asks is held back, nothing dropped (so nothing tells the page the Host is away; only its answer says it's there).
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route("**/api/**", async route => { await held; await route.continue().catch(() => {}); });
      const before = (await page.getByTestId("transcript").innerText()).trim();
      const shell = await (await fetch(`${origin}/offline.html`)).text();
      expect(shell).toMatch(/<meta name="openox-web" content="[0-9a-f]{16}">/);
      let body = shell;
      await serveSaved(page, origin, () => body);
      await page.evaluate(() => { localStorage.setItem("ox-test.opening", "1"); localStorage.setItem("ox-test.calls", "[]"); });
      await page.reload();
      // At once: the saved page, with the copy's chat as it was.
      await page.getByTestId("user-message").first().waitFor();
      expect(await offlinePage(page)).toBe(true);
      expect((await page.getByTestId("transcript").innerText()).trim()).toBe(before);
      await until(async () => (await pillNow(page)) === (language === "zh" ? "正在更新…" : "Updating…"), "Updating…", 3_000);
      await sameDocument(page, true);
      // The copy isn't the computer's state: nothing is told to the away chat yet.
      expect(await awayReports(page)).toEqual([]);
      await shot(page, `fo17-${width}-${language}${dark ? "-dark" : ""}-opening`);
      const typed = `Typed while opening ${width}`;
      await page.getByTestId("composer-input").fill(typed);
      // The Host goes on meanwhile.
      const answer = `Reply ${width}.`;
      await say(ids.main, `Long reply ${width} x1`);
      release();
      // Live in place: the Host's answer, no pill, the same (saved) document, and what was typed still there.
      await page.getByText(answer).first().waitFor({ timeout: 15_000 });
      await until(async () => (await pillNow(page)) === "", "no pill", 10_000);
      expect([await sameDocument(page), await offlinePage(page), await page.getByTestId("composer-input").inputValue()]).toEqual([true, true, typed]);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-host-away"))).toBe(false);
      expect(await bridgeCalls(page)).toEqual([["fastOpen", true]]);
      expect([...new Set(await awayReports(page))]).toEqual(["connected"]);
      await shot(page, `fo17-${width}-${language}${dark ? "-dark" : ""}-live`);
      if (width === 390) {
        // Not opening (the app opened it because the Host couldn't be reached): 0081's offline start, which leaves going live to the app.
        await page.getByTestId("composer-input").fill("");
        await page.evaluate(() => { localStorage.setItem("ox-test.opening", "0"); localStorage.setItem("ox-test.calls", "[]"); });
        await page.reload();
        await page.getByTestId("user-message").first().waitFor();
        await until(async () => (await bridgeCalls(page)).some(call => call[0] === "retry"), "0081's going live, by the app", 15_000);
        // (The app takes the first one and opens the live page; the stand-in doesn't, so the page may ask again.)
        expect([await offlinePage(page), [...new Set((await bridgeCalls(page)).map(call => JSON.stringify(call)))]]).toEqual([true, ['["retry"]']]);
        // A Host whose build is newer than the saved page's: once it answers, the page asks the app for the live page rather than reloading itself.
        body = shell.replace(/(<meta name="openox-web" content=")[0-9a-f]{16}/, "$10000000000000000");
        await page.evaluate(() => { localStorage.setItem("ox-test.opening", "1"); localStorage.setItem("ox-test.calls", "[]"); });
        // Going to the live page, this one reads nothing more of the Host's (its chat comes from the copy until then).
        const viewReads: string[] = [];
        const watchViews = (request: { method(): string; url(): string }) => { if (request.method() === "GET" && /^\/api\/conversations\/\d+$/.test(new URL(request.url()).pathname)) viewReads.push(request.url()); };
        page.on("request", watchViews);
        await page.reload();
        await page.getByTestId("user-message").first().waitFor();
        await sameDocument(page, true);
        await until(async () => (await bridgeCalls(page)).some(call => call[0] === "openLive"), "the live page asked for", 15_000);
        await Bun.sleep(1_500);
        page.off("request", watchViews);
        expect([await sameDocument(page), await bridgeCalls(page), viewReads]).toEqual([true, [["fastOpen", true], ["openLive"]], []]);
        // Without a copy (wiped while the app was closed): the page hands back to the app and reads nothing.
        body = "<!doctype html><title>blank</title>";
        await page.reload();
        await page.evaluate(async () => {
          localStorage.removeItem("ox.offlineCopy");
          await new Promise<void>(resolve => { const request = indexedDB.deleteDatabase("ox-offline"); request.onsuccess = request.onerror = request.onblocked = () => resolve(); });
          localStorage.setItem("ox-test.calls", "[]");
        });
        body = shell;
        const asked: string[] = [];
        page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/")) asked.push(path); });
        await page.reload();
        await until(async () => (await bridgeCalls(page)).length > 0, "handed back to the app", 10_000);
        await Bun.sleep(1_500);
        expect([await bridgeCalls(page), asked, await page.getByTestId("user-message").count()]).toEqual([[["openingFailed"]], [], 0]);
      }
      await page.context().close();
    }
  });
}, 240_000);

test("App shell FO-17b (decision 0105, 1c) without OPENOX_FAST_OPEN, or without the build named (OPENOX_CLIENT_REFRESH), the page tells the app not to open it first; opened so anyway, it hands back", async () => {
  for (const options of [{ fast: false, refresh: true }, { fast: true, refresh: false }]) {
    await savedOpeningFixture(async ({ origin, open, ids }) => {
      const page = await open(390, { hash: `#/c/${ids.main}`, savedPageBridge: true });
      await keptChat(page, ids.main, { hold: false });
      expect([JSON.stringify(options), await bridgeCalls(page)]).toEqual([JSON.stringify(options), [["fastOpen", false]]]);
      const shell = await (await fetch(`${origin}/offline.html`)).text();
      await serveSaved(page, origin, () => shell);
      await page.evaluate(() => { localStorage.setItem("ox-test.opening", "1"); localStorage.setItem("ox-test.calls", "[]"); });
      await page.reload();
      await until(async () => (await bridgeCalls(page)).length > 0, "handed back to the app", 10_000);
      expect([JSON.stringify(options), await bridgeCalls(page), await page.getByTestId("user-message").count()]).toEqual([JSON.stringify(options), [["openingFailed"]], 0]);
      await page.context().close();
    }, options);
  }
}, 150_000);

test("App shell FO-17d (decision 0105) a pairing link with this device's copy of an earlier workspace at the address: the app's saved page hands back; a browser shows no copy and keeps the code", async () => {
  await savedOpeningFixture(async ({ api, origin, open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, phone: true, savedPageBridge: true });
    await keptChat(page, ids.main, { hold: false });
    // The phone is away (closed) while the workspace at this address stops knowing it (reset, or reinstalled) and gives new pairing links.
    await page.goto("about:blank");
    const { devices } = await (await api("/api/devices")).json() as { devices: { id: string; name: string }[] };
    expect((await api(`/api/devices/${encodeURIComponent(devices.find(device => device.name === "QA phone")!.id)}`, "DELETE")).status).toBe(200);
    const code = async () => ((await (await api("/api/devices/pairing", "POST")).json()) as { code: string }).code;
    const [first, second] = [await code(), await code()];
    // The app's saved page, opening at the link: it hands back without showing the copy (the app opens the live page there).
    const shell = await (await fetch(`${origin}/offline.html`)).text();
    // A blank page at the address (nothing of the app runs) says what the app's bridge will.
    let body: string | null = "<!doctype html><title>blank</title>";
    await serveSaved(page, origin, () => body);
    await page.goto(`${origin}/`);
    await page.evaluate(() => { localStorage.setItem("ox-test.opening", "1"); localStorage.setItem("ox-test.calls", "[]"); });
    body = shell;
    await page.goto("about:blank");
    await page.addInitScript(() => {
      new MutationObserver(() => { if (document.querySelector('[data-testid="user-message"]')) (window as unknown as { sawCopy: boolean }).sawCopy = true; })
        .observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${origin}/#/pair/${first}`);
    await until(async () => (await bridgeCalls(page)).length > 0, "handed back to the app", 10_000);
    expect([await bridgeCalls(page), await page.evaluate(() => (window as unknown as { sawCopy?: boolean }).sawCopy === true)]).toEqual([[["openingFailed"]], false]);
    // A browser at the link: no copy shown, and the pairing form has the code.
    body = null;
    await page.evaluate(() => localStorage.setItem("ox-test.opening", "0"));
    await page.goto("about:blank");
    await page.goto(`${origin}/#/pair/${second}`);
    await page.getByTestId("pair-code").waitFor({ timeout: 15_000 });
    expect([await page.getByTestId("pair-code").inputValue(), await page.evaluate(() => (window as unknown as { sawCopy?: boolean }).sawCopy === true)]).toEqual([second.toUpperCase(), false]);
    await page.context().close();
  });
}, 120_000);

test("App shell FO-17e (decision 0105) the opening's end tells the app's away chat: the cause once it stops waiting for a Host that doesn't answer, and connected when the Host answers, even if a read then fails", async () => {
  await savedOpeningFixture(async ({ open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, savedPageBridge: true });
    await keptChat(page, ids.main, { hold: false });
    // A proxy in front of a Host that isn't running: a 502 for everything, so the connection settles on its cause while the copy shows.
    let refusing = true;
    await page.route("**/api/**", route => refusing ? route.fulfill({ status: 502, contentType: "text/plain", body: "Bad Gateway" }) : route.continue());
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(8_000);
    expect(await awayReports(page)).toEqual([]);
    await until(async () => (await awayReports(page)).length > 0, "told once the opening stops waiting", 8_000);
    const told = await awayReports(page);
    expect(["waiting", "reconnecting", "unreachable"]).toContain(told.at(-1)!);
    // The Host answers (everything held a moment, nothing dropped), and the settings read after it fails once: the away chat still hears it's connected.
    refusing = false;
    await page.unrouteAll({ behavior: "ignoreErrors" });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let failSettings = true;
    await page.route("**/api/**", async route => {
      await held;
      if (failSettings && new URL(route.request().url()).pathname === "/api/settings") { failSettings = false; await route.fulfill({ status: 500, json: { error: "Settings failed" } }); return; }
      await route.continue().catch(() => {});
    });
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_000);
    expect(await awayReports(page)).toEqual([]);
    release();
    await until(async () => (await awayReports(page)).length > 0, "told connected once the Host answers", 10_000);
    // (Told again when the agent's name is known: the same phase.)
    expect([...new Set(await awayReports(page))]).toEqual(["connected"]);
    await page.context().close();
  });
}, 150_000);

test("App shell FO-17c (decision 0105, 1c) the app leaving the foreground: openoxKeepCopy() writes what the copy doesn't have yet at once, with fast opening; without it, nothing", async () => {
  for (const fast of [true, false]) {
    await savedOpeningFixture(async ({ open, ids, say }) => {
      const page = await open(390, { hash: `#/c/${ids.main}` });
      await keptChat(page, ids.main, { hold: false });
      // A reply the page has read, which its next timed write (every 30 s) would keep.
      const text = `Reply ${fast ? 31 : 32}.`;
      await say(ids.main, `Long reply ${fast ? 31 : 32} x1`);
      await page.getByText(text).first().waitFor({ timeout: 15_000 });
      await Bun.sleep(500);
      expect((await storedCopy(page, text))!.inPlain).toBe(false);
      const kept = await page.evaluate(() => (window as unknown as { openoxKeepCopy(): Promise<boolean> }).openoxKeepCopy());
      expect([fast, kept, (await storedCopy(page, text))!.inPlain]).toEqual([fast, fast, fast]);
      await page.context().close();
    }, { fast });
  }
}, 150_000);

test("App shell OC-04 (decision 0081) the copy keeps the chats opened last, each with its newest messages; over the size cap the chats go first", async () => {
  await offlineFixture(true, async ({ open, ids }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ chats: 2, messages: 1, every: 0 })));
    await page.reload();
    await page.getByTestId("app-sidebar-title").waitFor();
    for (const id of [ids.sides[0], ids.sides[1], ids.main]) { await page.evaluate(id => { location.hash = `#/c/${id}`; }, id); await Bun.sleep(700); }
    await background(page);
    await until(async () => { const copy = await storedCopy(page); return !!copy && copy.paths.includes(`/api/conversations/${ids.main}`); }, "the copy");
    const copy = (await storedCopy(page))!;
    expect(copy.paths.filter(path => /^\/api\/conversations\/\d+$/.test(path))).toEqual([`/api/conversations/${ids.sides[1]}`, `/api/conversations/${ids.main}`]);
    expect(Object.values(copy.blocks).every(count => count <= 1)).toBe(true);
    // Decision 0105 (2b-1): what's trimmed goes from storage too.
    expect([copy.missing, copy.orphans]).toEqual([[], []]);
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ bytes: 1, every: 0 })));
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, ids.sides[0]);
    await Bun.sleep(700);
    await background(page);
    await until(async () => { const copy = await storedCopy(page); return !!copy && !copy.paths.some(path => /^\/api\/conversations\/\d+$/.test(path)); }, "every chat gone over the cap");
    expect((await storedCopy(page))!.paths).toContain("/api/settings");
    expect([(await storedCopy(page))!.missing, (await storedCopy(page))!.orphans]).toEqual([[], []]);
  });
}, 90_000);

test("App shell OC-05/06 (decision 0081) the Host away: a reload opens the one-file page from the service worker with this device's copy, read-only; once the Host is back the live workspace opens by itself", async () => {
  await offlineFixture(true, async ({ api, open, ids, stopHost, startHost }) => {
    const identity = await (await api("/api/identity")).json() as { agent: { revision: number } };
    expect((await api("/api/identity", "PATCH", { expectedRevision: identity.agent.revision, name: "Juniper" })).status).toBe(200);
    const page = await open(390, { hash: `#/c/${ids.main}`, serviceWorkers: true, phone: true });
    await page.getByTestId("app-menu-button").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    for (const hash of [`#/c/${ids.sides[0]}`, "#/feed", `#/c/${ids.main}`]) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(800); }
    await background(page);
    const has = (copy: Awaited<ReturnType<typeof storedCopy>>, start: string) => !!copy && copy.paths.some(path => path === start || path.startsWith(`${start}?`));
    await until(async () => { const copy = await storedCopy(page); return has(copy, "/api/feed") && has(copy, `/api/conversations/${ids.sides[0]}`); }, "the copy");
    const sentence = /"text":"([^"\\]{24,80})"/.exec(await (await api(`/api/conversations/${ids.main}`)).text())?.[1] ?? "";
    await recordToasts(page);
    // The app's own check answers slowly (a sleeping Mac makes it wait); the pill doesn't wait for it. It's held back for the whole offline start, so going
    // live below is the stream's doing.
    await page.route("**/api/health", async route => { await Bun.sleep(5_000); await route.abort().catch(() => {}); });
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the one-file page");
    await until(async () => (await page.locator("main").innerText().catch(() => "")).includes(sentence.slice(0, 20)), "the main chat from the copy");
    // The Host couldn't be reached at launch, so the pill says so (with the copy's time) as soon as the copy shows, before the app's slow check answers and
    // without 0064's "Reconnecting…" first.
    const pill = (await page.getByTestId("connection-pill").innerText().catch(() => "")).replace(/\s+/g, " ");
    expect(pill).toMatch(/^Can't reach your Mac Showing the copy from \d{1,2}:\d{2}\s?(AM|PM)$/);
    // The agent's own name, from the copy (its identity document isn't kept).
    await until(async () => (await page.getByTestId("agent-presence-name").innerText().catch(() => "")) === "Juniper", "the agent's name offline");
    expect(await page.getByTestId("muse-identity-status").isVisible().catch(() => false)).toBe(false);
    await shot(page, "oc05-offline-main-390");
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, ids.sides[1]);
    await Bun.sleep(1_500);
    // A chat this device never read waits for the Host, calmly.
    await page.getByTestId("conversation-needs-host").waitFor();
    expect([await page.getByTestId("conversation-needs-host").innerText(), await page.getByTestId("conversation-load-error").count()]).toEqual(["Available when your Mac is back", 0]);
    await shot(page, "oc05-offline-unopened-390");
    await page.evaluate(() => { location.hash = "#/feed"; });
    await Bun.sleep(1_500);
    expect(await page.getByTestId("discovery-prompt").isVisible().catch(() => false) || (await page.locator("main").innerText()).includes("YOUR FEED PROMPT")).toBe(true);
    // The pill's second line (the copy's time) covers no page title either (0064, CS-13).
    expect(await page.evaluate(() => {
      const pill = document.querySelector('[data-testid="connection-pill"]')!.getBoundingClientRect();
      const heading = [...document.querySelectorAll<HTMLElement>(".muse-discovery-page h1, .page h1, main h1")].find(element => element.getBoundingClientRect().height > 0);
      return !!heading && heading.getBoundingClientRect().top >= pill.bottom - 1;
    })).toBe(true);
    await shot(page, "oc05-offline-feed-390");
    await page.getByTestId("connection-pill").click();
    await until(async () => (await page.getByTestId("connection-still-works").innerText().catch(() => "")).includes("copy kept on this"), "the card says it's the copy");
    await shot(page, "oc05-offline-card-390");
    // No toasts: what the copy doesn't have, and what's put off till the Host is back, are the pill's to say.
    expect(await toastsSeen(page)).toEqual([]);
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await page.getByTestId("app-menu-button").waitFor();
  });
}, 150_000);

test("App shell OC-10/11 (decision 0081) Data controls shows this device's copy and clears it (then an offline start has nothing to show); signing out wipes it too", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
    const saved = async (page: Page) => { await background(page); await until(async () => !!(await storedCopy(page)), "a copy"); };
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await saved(page);
    // OC-10: the size and when, then Clear (asked first).
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await page.getByTestId("data-device-copy").waitFor();
    await until(async () => /^\d+(\.\d)? (KB|MB) · updated /.test(await page.getByTestId("data-copy-meta").innerText().catch(() => "")), "its size and time");
    await shot(page, "oc10-data-controls-1280");
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy cleared");
    await until(async () => await page.getByTestId("data-copy-meta").innerText() === "Nothing kept yet", "nothing kept");
    expect(await page.getByTestId("data-copy-clear").isVisible()).toBe(false);
    // Clearing isn't turning it off: what the page reads from then on is kept again (as the dialog says).
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, ids.sides[0]);
    await page.getByTestId("composer-input").waitFor();
    await until(async () => { await background(page); return (await storedCopy(page))?.paths.includes(`/api/conversations/${ids.sides[0]}`) === true; }, "kept again after Clear");
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(page) === null, "cleared again");
    // With nothing kept, an offline start says so, instead of an empty workspace.
    stopHost();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    expect(await storedCopy(page)).toBe(null);
    await page.reload();
    await page.getByTestId("offline-no-copy").waitFor();
    expect(await page.getByTestId("offline-no-copy").innerText()).toContain("Nothing from it is kept on this device yet.");
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    // OC-11: signing out wipes it.
    await page.getByTestId("app-sidebar-title").waitFor();
    await saved(page);
    await page.evaluate(() => { location.hash = "#/settings/general"; });
    await page.getByTestId("muse-settings-logout").click();
    await page.getByTestId("dialog").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(page) === null, "the copy gone after signing out");
  });
}, 150_000);

test("App shell OC-11b (decision 0081) a device the Host revokes keeps nothing of it: the copy goes at its next request", async () => {
  await offlineFixture(true, async ({ open, ids }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    await background(page);
    await until(async () => !!(await storedCopy(page)), "a copy");
    // The browser here is this computer's own entry, which can't be revoked; its next read answers as a revoked device's would.
    await page.route(`**/api/conversations/${ids.sides[0]}`, route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Device revoked" }) }));
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, ids.sides[0]);
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy gone once revoked");
  });
}, 90_000);

test("App shell OC-07/08/09 (decision 0081) while the Host is away, photos and files wait with a message across reloads and an offline start (25 MB in all); once it's back each file is sent once, then the message, once", async () => {
  await offlineFixture(true, async ({ api, open, ids, stopHost, startHost }) => {
    const chat = ids.sides[0];
    const page = await open(1280, { hash: `#/c/${chat}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await background(page);
    await until(async () => (await storedCopy(page))?.paths.includes(`/api/conversations/${chat}`) === true, "the copy");
    await recordToasts(page);
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("composer").waitFor();
    await Bun.sleep(1_500);
    expect(await toastsSeen(page)).toEqual([]);
    // With the sidebar open, the pill is centred under the chat's header, over the main column.
    const centres = await page.evaluate(() => [".connection-pill", ".shell.app-shell > .main"].map(selector => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return Math.round(box.left + box.width / 2);
    }));
    expect(Math.abs(centres[0]! - centres[1]!)).toBeLessThanOrEqual(1);
    // OC-08: over 25 MB in all is refused, and nothing is kept.
    await page.getByTestId("attach-input").setInputFiles({ name: "big.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(26 * 1024 * 1024, 1) });
    await until(async () => (await page.locator(".toast").allInnerTexts().catch(() => [] as string[])).some(text => text.includes("limited to 25 MB in all")), "the limit");
    expect(await page.getByTestId("attachment-chip").count()).toBe(0);
    // OC-07: a photo and a PDF wait with the message, across reloads.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("attach-input").setInputFiles([{ name: "beach.png", mimeType: "image/png", buffer: png }, { name: "plan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%offline test\n") }]);
    await until(async () => await page.getByTestId("attachment-chip").count() === 2, "two files kept");
    const words = `Waiting with files ${Date.now()}`;
    await page.getByTestId("composer-input").fill(words);
    await page.getByTestId("send").click();
    const queued = page.getByTestId("queued-message");
    await until(async () => await queued.count() === 1 && await queued.getByTestId("kept-file").count() === 2, "the message waits with its files");
    expect(await queued.getByTestId("queued-status").innerText()).toContain("Waiting to send");
    await shot(page, "oc07-waiting-with-files-1280");
    expect(await toastsSeen(page)).toEqual(["Files waiting to be sent are limited to 25 MB in all. With these they'd come to 26.0 MB."]);
    for (let reload = 0; reload < 2; reload++) {
      await page.reload();
      await until(async () => await offlinePage(page) && await queued.count() === 1 && await queued.getByTestId("kept-file").count() === 2, "still waiting after a reload");
    }
    // OC-09: the files go, then the send fails once (the Host goes again for a moment): the files aren't sent twice.
    const uploads: string[] = [];
    page.on("request", request => { if (request.method() === "POST" && request.url().includes("/attachments?name=")) uploads.push(decodeURIComponent(request.url().split("name=")[1]!)); });
    let failedOnce = false;
    await page.route(`**/api/conversations/${chat}/messages`, route => { if (!failedOnce && route.request().method() === "POST") { failedOnce = true; return route.abort("failed"); } return route.continue(); });
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    const view = async () => await (await api(`/api/conversations/${chat}`)).text();
    for (const end = Date.now() + 60_000; Date.now() < end && !(await view()).includes(words); await Bun.sleep(500)) {}
    const sent = await view();
    expect([failedOnce, sent.split(words).length - 1 >= 1, sent.includes("beach.png"), sent.includes("plan.pdf")]).toEqual([true, true, true, true]);
    expect(uploads.sort()).toEqual(["beach.png", "plan.pdf"]);
    await until(async () => await page.getByTestId("queued-message").count() === 0, "nothing waiting");
    // What was sent from the queue isn't carried back into the message box.
    expect([await page.getByTestId("composer-input").inputValue(), await page.getByTestId("attachment-chip").count()]).toEqual(["", 0]);
    // Nothing kept is left behind.
    expect(await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return db.objectStoreNames.contains("files") ? await new Promise<number>((resolve, reject) => { const request = db.transaction("files").objectStore("files").count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }) : 0; }
      finally { db.close(); }
    })).toBe(0);
  });
}, 180_000);

test("App shell OC-07b (decision 0081) a waiting file is deleted when it's removed; Cancel brings back the message with the files still kept; a file that's gone says so (no Retry); kept files nothing will send are deleted", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
    const chat = ids.sides[0];
    const page = await open(390, { hash: `#/c/${chat}`, serviceWorkers: true, phone: true });
    await page.getByTestId("app-menu-button").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await background(page);
    await until(async () => (await storedCopy(page))?.paths.includes(`/api/conversations/${chat}`) === true, "the copy");
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("composer-input").waitFor();
    const keptIds = () => page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return await new Promise<string[]>((resolve, reject) => { const request = db.transaction("files").objectStore("files").getAllKeys(); request.onsuccess = () => resolve(request.result.map(String)); request.onerror = () => reject(request.error); }); }
      finally { db.close(); }
    });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const attach = async (name: string) => {
      await page.getByTestId("attach-input").setInputFiles({ name, mimeType: "image/png", buffer: png });
      await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes(name)), `${name} kept`);
    };
    // Removed from the message box: deleted from this device.
    await attach("first.png");
    expect((await keptIds()).length).toBe(1);
    await page.getByTestId("remove-attachment").click();
    await until(async () => (await keptIds()).length === 0, "the removed file deleted");
    // Cancel: the words and the file come back to the message box.
    await attach("second.png");
    const words = `Cancelled with a file ${Date.now()}`;
    await page.getByTestId("composer-input").fill(words);
    await page.getByTestId("send").click();
    const queued = page.getByTestId("queued-message");
    await until(async () => await queued.count() === 1 && await queued.getByTestId("kept-file").count() === 1, "waiting with its file");
    await queued.getByTestId("queued-cancel").click();
    await until(async () => await page.getByTestId("composer-input").inputValue() === words && await page.getByTestId("attachment-chip").count() === 1, "the message back in the box");
    expect([await queued.count(), (await keptIds()).length]).toEqual([0, 1]);
    // Sent again, but its file is gone from this device by the time the Host is back: it says so, and offers no Retry.
    await page.getByTestId("send").click();
    await until(async () => await queued.count() === 1, "waiting again");
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { await new Promise<void>((resolve, reject) => { const transaction = db.transaction("files", "readwrite"); transaction.objectStore("files").clear(); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); }); }
      finally { db.close(); }
    });
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await until(async () => (await queued.getByTestId("queued-status").innerText().catch(() => "")).includes("no longer on this device"), "the reason", 30_000);
    expect([await queued.getByTestId("queued-status").innerText(), await queued.getByTestId("queued-retry").count()])
      .toEqual(["A file of this message is no longer on this device. Cancel the message, then add the file again.\nCancel", 0]);
    await shot(page, "oc07b-file-gone-390");
    await queued.getByTestId("queued-cancel").click();
    await until(async () => await page.getByTestId("composer-input").inputValue() === words, "the words back");
    await Bun.sleep(500);
    expect(await page.getByTestId("attachment-chip").count()).toBe(0);
    // Kept files nothing names are deleted at the next start, once they're 10 minutes old (another tab may be holding a newer one).
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction("files", "readwrite"), store = transaction.objectStore("files");
          for (const [id, at] of [[`${Date.now() - 11 * 60_000}-${crypto.randomUUID()}`, Date.now() - 11 * 60_000], [`${Date.now()}-${crypto.randomUUID()}`, Date.now()]] as const)
            store.put({ iv: new Uint8Array(12), data: new ArrayBuffer(8), name: "orphan.png", type: "image/png", size: 8, at }, id);
          transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error);
        });
      } finally { db.close(); }
    });
    expect((await keptIds()).length).toBe(2);
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await until(async () => (await keptIds()).length === 1, "the old one deleted");
    expect(Date.now() - Number((await keptIds())[0]!.split("-")[0])).toBeLessThan(5 * 60_000);
  });
}, 180_000);

test("App shell OC-11c (decision 0081) a workspace reset (here from another device) wipes this device's copy of the old workspace", async () => {
  await offlineFixture(true, async ({ api, open, ids }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    const sentence = /"text":"([^"\\]{24,80})"/.exec(await (await api(`/api/conversations/${ids.main}`)).text())?.[1] ?? "";
    expect(sentence.length).toBeGreaterThan(23);
    await background(page);
    await until(async () => (await storedCopy(page, sentence))?.inPlain === true, "a copy with the main chat");
    const reloaded = page.waitForEvent("load", { timeout: 30_000 }).then(() => true, () => false);
    // A Host still busy with something just started (409) is asked again, as a person would.
    let preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    for (const end = Date.now() + 15_000; preparing.status === 409 && Date.now() < end;) {
      await Bun.sleep(500);
      preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    }
    expect(preparing.status).toBe(201);
    const prepared = await preparing.json() as { requestId: string; confirmationId: string; inventory: unknown; profileId: string; epoch: number };
    const reset = await api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId, inventory: prepared.inventory,
      profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect(reset.status).toBe(200);
    // The page hears of the new workspace, deletes the copy and reloads (into Data controls); what it keeps from then on is the new workspace's.
    expect(await reloaded).toBe(true);
    // Before the new page saves anything (2 s after its first read at the soonest), the old copy is already gone.
    const right = await storedCopy(page, sentence);
    expect(right === null || right.inPlain === false).toBe(true);
    await page.getByTestId("data-device-copy").waitFor();
    expect(await page.evaluate(() => location.hash)).toBe("#/settings/data");
    await background(page);
    await Bun.sleep(1_000);
    const after = await storedCopy(page, sentence);
    expect(after === null || after.inPlain === false).toBe(true);
  });
}, 90_000);

test("App shell OC-05b (decision 0081) in an offline start, every page and Settings section this device never read says it's there when the Mac is back: no raw error, no toast", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, serviceWorkers: true, phone: true });
    await page.getByTestId("app-menu-button").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await background(page);
    await until(async () => !!(await storedCopy(page)), "the copy");
    await recordToasts(page);
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the one-file page");
    const raw = /Not in this device|can't be reached right now|Failed to fetch|Load failed|NetworkError|HostAway|NotCopied/;
    const seen: [string, string][] = [];
    for (const hash of ["#/library", "#/goals", "#/ideas", "#/connectors", "#/feed", "#/settings/general", "#/settings/models", "#/settings/permissions",
      "#/settings/profile", "#/settings/secrets", "#/settings/services", "#/settings/connectors", "#/settings/connections", "#/settings/data"]) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await Bun.sleep(1_500);
      const text = (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ");
      seen.push([hash, raw.exec(text)?.[0] ?? "ok"]);
      if (["#/connectors", "#/settings/permissions"].includes(hash)) await shot(page, `oc05b-${hash.slice(2).replace("/", "-")}-390`);
    }
    expect(seen.filter(([, found]) => found !== "ok")).toEqual([]);
    expect(await page.locator("body").innerText()).toContain("Not available right now. It'll be here when your Mac is back.");
    expect(await toastsSeen(page)).toEqual([]);
  });
}, 120_000);

test("App shell OC-11d (decision 0081) a device the Host no longer knows keeps nothing: told on opening (revoked while closed) or by its stream (signed out elsewhere), the copy goes and nothing more is kept", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    await background(page);
    await until(async () => !!(await storedCopy(page)), "a copy");
    // Revoked while closed: the next live start hears "not paired" from /api/session (a 200, not a 401).
    const unpaired = (route: import("../../../../../apps/linux/node_modules/playwright-core").Route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paired: false, device: null }) });
    await page.evaluate(() => { localStorage.setItem("ox.live-carry", "{}"); localStorage.setItem("ox.queue.host.profile", "[]"); });
    await page.route("**/api/session", unpaired);
    await page.reload();
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy gone at the start");
    // Messages waiting to be sent and what was being written offline go with it.
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("ox.queue.") || key === "ox.live-carry"))).toEqual([]);
    await background(page);
    await Bun.sleep(2_500);
    expect(await storedCopy(page)).toBe(null);
    // Signed out while open: the stream drops, the session says so, and the copy goes (and isn't written back from what the page still holds).
    await page.unroute("**/api/session");
    await page.reload();
    await page.getByTestId("app-sidebar-title").waitFor();
    await background(page);
    await until(async () => !!(await storedCopy(page)), "a copy again");
    await page.route("**/api/session", unpaired);
    stopHost();
    await startHost();
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy gone once the stream says so", 30_000);
    await background(page);
    await Bun.sleep(2_500);
    expect(await storedCopy(page)).toBe(null);
  });
}, 150_000);

test("App shell OC-11e (decision 0081) an offline start of a device revoked meanwhile: its stream is refused, the app's check reaches the Host, and the live page finds out and keeps nothing", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "a copy");
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    // Revoked meanwhile: the stream is refused (no "ready"), and the session says so.
    await page.route("**/api/events*", route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Device revoked" }) }));
    await page.route("**/api/session", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paired: false, device: null }) }));
    await startHost();
    for (const end = Date.now() + 30_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await until(async () => await storedCopy(page) === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy gone on the live page", 20_000);
  });
}, 150_000);

test("App shell OC-07c (decision 0081) files kept while the Host was away go with a message sent after it's back; going live from an offline start keeps the message box; two tabs upload a kept file once", async () => {
  await offlineFixture(true, async ({ api, open, ids, stopHost, startHost }) => {
    const chat = ids.sides[0];
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const page = await open(1280, { hash: `#/c/${chat}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await background(page);
    await until(async () => (await storedCopy(page))?.paths.includes(`/api/conversations/${chat}`) === true, "the copy");
    const view = async () => await (await api(`/api/conversations/${chat}`)).text();
    // Away in a live page: a photo kept; back before Send: Send uploads it, then the message goes at once.
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    await page.getByTestId("attach-input").setInputFiles({ name: "kept-then-back.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("kept-then-back.png")), "the photo kept");
    await startHost();
    for (const end = Date.now() + 20_000; Date.now() < end && await page.getByTestId("connection-pill").count(); await Bun.sleep(300)) {}
    const words = `Sent once it was back ${Date.now()}`;
    await page.getByTestId("composer-input").fill(words);
    await page.getByTestId("send").click();
    for (const end = Date.now() + 10_000; Date.now() < end && !(await view()).includes(words); await Bun.sleep(300)) {}
    const sent = await view();
    expect([sent.includes(words), sent.includes("kept-then-back.png"), await page.getByTestId("queued-message").count()]).toEqual([true, true, 0]);
    // A reply too: started while the Host answers, a photo kept while it's away, sent once it's back: the photo reaches the Host first, never a kept path.
    const part = page.locator(".message-part").first();
    await part.hover();
    await part.getByTestId("message-reply").click();
    await page.getByTestId("reply-draft").waitFor();
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    await page.getByTestId("attach-input").setInputFiles({ name: "reply-photo.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("reply-photo.png")), "the reply's photo kept");
    await startHost();
    for (const end = Date.now() + 20_000; Date.now() < end && await page.getByTestId("connection-pill").count(); await Bun.sleep(300)) {}
    const replyWords = `A reply with a photo ${Date.now()}`;
    await page.getByTestId("composer-input").fill(replyWords);
    await page.getByTestId("send").click();
    for (const end = Date.now() + 10_000; Date.now() < end && !(await view()).includes(replyWords); await Bun.sleep(300)) {}
    const replied = await view();
    expect([replied.includes(replyWords), replied.includes("reply-photo.png"), replied.includes("kept:")]).toEqual([true, true, false]);
    // An offline start: what's being written (and a kept photo) is in the live page's message box once the Host is back.
    await background(page);
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    const draft = `Still writing ${Date.now()}`;
    await page.getByTestId("composer-input").fill(draft);
    await page.getByTestId("attach-input").setInputFiles({ name: "carried.png", mimeType: "image/png", buffer: png });
    await until(async () => await page.getByTestId("attachment-chip").count() === 1, "the photo kept offline");
    await Bun.sleep(2_500);
    await startHost();
    for (const end = Date.now() + 30_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await until(async () => await page.getByTestId("composer-input").inputValue().catch(() => "") === draft
      && (await page.getByTestId("attachment-chip").allInnerTexts().catch(() => [] as string[])).some(text => text.includes("carried.png")), "the message box carried over");
    await page.getByTestId("send").click();
    for (const end = Date.now() + 10_000; Date.now() < end && !(await view()).includes(draft); await Bun.sleep(300)) {}
    expect([(await view()).includes(draft), (await view()).includes("carried.png")]).toEqual([true, true]);
    // Two tabs of one browser: the queue and kept files are shared, and only one tab sends them.
    const other = await page.context().newPage();
    await other.goto(page.url());
    await other.getByTestId("app-sidebar-title").waitFor();
    const uploads: string[] = [];
    for (const tab of [page, other]) tab.on("request", request => { if (request.method() === "POST" && request.url().includes("/attachments?name=")) uploads.push(decodeURIComponent(request.url().split("name=")[1]!)); });
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    await page.getByTestId("attach-input").setInputFiles({ name: "two-tabs.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("two-tabs.png")), "kept");
    const queuedWords = `Two tabs ${Date.now()}`;
    await page.getByTestId("composer-input").fill(queuedWords);
    await page.getByTestId("send").click();
    await until(async () => await page.getByTestId("queued-message").count() === 1, "waiting");
    await startHost();
    for (const end = Date.now() + 40_000; Date.now() < end && !(await view()).includes(queuedWords); await Bun.sleep(400)) {}
    await Bun.sleep(3_000);
    const final = await view();
    expect([(await userTexts(api, chat)).filter(text => text.includes(queuedWords)).length, uploads.filter(name => name === "two-tabs.png").length,
      final.includes("two-tabs (2).png")]).toEqual([1, 1, false]);
  });
}, 240_000);

test("App shell OC-02b (decision 0081) the copy shows the agent's name offline; a temporary chat isn't kept, and a chat deleted on the Host goes from the copy", async () => {
  await offlineFixture(true, async ({ api, open, ids }) => {
    const identity = await (await api("/api/identity")).json() as { agent: { revision: number }; soul: { revision: string } };
    expect((await api("/api/identity", "PATCH", { expectedRevision: identity.agent.revision, name: "Juniper" })).status).toBe(200);
    // The agent's identity document is never kept on a device (0081 point 1).
    const soul = "Juniper keeps a quiet lighthouse journal every evening.";
    expect((await api("/api/identity/soul", "PUT", { expectedSourceRevision: identity.soul.revision, text: soul })).status).toBe(200);
    const temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
    const page = await open(1280, { hash: `#/c/${ids.sides[1]}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    const has = async (path: string) => (await storedCopy(page))?.paths.includes(path) === true;
    // A temporary chat read, with the chats list not read again meanwhile (that would leave it out anyway): it isn't kept.
    await page.route(/\/api\/conversations$/, route => route.request().method() === "GET" ? route.abort() : route.continue());
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${temporary}`);
    await until(async () => (await page.locator("main").innerText().catch(() => "")).length > 0 && await page.getByTestId("composer-input").count() > 0, "the temporary chat");
    await Bun.sleep(400);
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "saved");
    expect(await has(`/api/conversations/${temporary}`)).toBe(false);
    await page.unroute(/\/api\/conversations$/);
    for (const hash of [`#/c/${ids.sides[2]}`, `#/c/${ids.main}`]) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(900); }
    await background(page);
    await until(async () => await has(`/api/conversations/${ids.sides[1]}`) && await has(`/api/conversations/${ids.sides[2]}`) && await has("/api/identity"), "the copy");
    expect(await has(`/api/conversations/${temporary}`)).toBe(false);
    expect((await storedCopy(page, soul))?.inPlain).toBe(false);
    // Deleted on the Host (from another device): read again here (with the chats list not read meanwhile), it's gone from the copy too.
    expect((await api(`/api/conversations/${ids.sides[1]}`, "DELETE")).status).toBeLessThan(300);
    await page.route(/\/api\/conversations$/, route => route.request().method() === "GET" ? route.abort() : route.continue());
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.sides[1]}`);
    await Bun.sleep(1_200);
    await until(async () => { await background(page); return !(await has(`/api/conversations/${ids.sides[1]}`)); }, "the deleted chat gone from the copy");
    await page.unroute(/\/api\/conversations$/);
    // Deleted on another device and not opened here again: it goes once the chats list is read.
    expect((await api(`/api/conversations/${ids.sides[2]}`, "DELETE")).status).toBeLessThan(300);
    await until(async () => !(await page.locator('[data-testid="app-section-side"] .row-title').allInnerTexts()).includes("Big Sur weekend"), "the list without it");
    await background(page);
    await until(async () => !(await has(`/api/conversations/${ids.sides[2]}`)), "the chat deleted elsewhere gone from the copy");
  });
}, 120_000);

test("App shell OC-10b (decision 0081) Clear deletes the copy but not the files of messages still waiting: once the Host is back the message goes with them", async () => {
  await offlineFixture(true, async ({ api, open, ids, stopHost, startHost }) => {
    const chat = ids.sides[0];
    const page = await open(1280, { hash: `#/c/${chat}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "a copy");
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("attach-input").setInputFiles({ name: "kept-through-clear.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("kept-through-clear.png")), "kept");
    const words = `Through Clear ${Date.now()}`;
    await page.getByTestId("composer-input").fill(words);
    await page.getByTestId("send").click();
    await until(async () => await page.getByTestId("queued-message").count() === 1, "waiting");
    await page.evaluate(() => { location.hash = "#/settings/data"; });
    // While the Host is away, this device's copy can still be seen and cleared (it's this device's own).
    await page.getByTestId("data-copy-clear").waitFor();
    await shot(page, "oc10b-data-controls-away-1280");
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(page) === null, "the copy cleared");
    expect(await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return await new Promise<number>((resolve, reject) => { const request = db.transaction("files").objectStore("files").count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
      finally { db.close(); }
    })).toBe(1);
    await page.evaluate(id => { location.hash = `#/c/${id}`; }, chat);
    await startHost();
    const view = async () => await (await api(`/api/conversations/${chat}`)).text();
    for (const end = Date.now() + 40_000; Date.now() < end && !(await view()).includes(words); await Bun.sleep(400)) {}
    const sent = await view();
    expect([sent.includes(words), sent.includes("kept-through-clear.png"), (await userTexts(api, chat)).filter(text => text.includes(words)).length]).toEqual([true, true, 1]);
  });
}, 120_000);

test("App shell OC-01b (decision 0081) the gate turned off: the copy and kept files no message names go at once, a waiting message still goes with its file, then nothing is left", async () => {
  await offlineFixture(true, async ({ api, open, ids, stopHost, startHost }) => {
    const chat = ids.sides[0];
    const page = await open(1280, { hash: `#/c/${chat}` });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "a copy");
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("attach-input").setInputFiles({ name: "gate-off.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("gate-off.png")), "kept");
    const words = `Sent after the gate went off ${Date.now()}`;
    await page.getByTestId("composer-input").fill(words);
    await page.getByTestId("send").click();
    await until(async () => await page.getByTestId("queued-message").count() === 1, "waiting");
    const keys = () => page.evaluate(async () => {
      if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return null;
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return await new Promise<string[]>((resolve, reject) => { const request = db.transaction("files").objectStore("files").getAllKeys(); request.onsuccess = () => resolve(request.result.map(String)); request.onerror = () => reject(request.error); }); }
      finally { db.close(); }
    });
    // A file kept long ago that no message names (its page closed before sending).
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { await new Promise<void>((resolve, reject) => { const transaction = db.transaction("files", "readwrite"); transaction.objectStore("files").put({ iv: new Uint8Array(12), data: new ArrayBuffer(8), name: "orphan.png", type: "image/png", size: 8, at: Date.now() }, `${Date.now()}-orphan`); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); }); }
      finally { db.close(); }
    });
    expect((await keys())?.length).toBe(2);
    process.env.OPENOX_OFFLINE_COPY = "0";
    await startHost();
    const view = async () => await (await api(`/api/conversations/${chat}`)).text();
    for (const end = Date.now() + 40_000; Date.now() < end && !(await view()).includes(words); await Bun.sleep(400)) {}
    expect([(await view()).includes(words), (await view()).includes("gate-off.png")]).toEqual([true, true]);
    await until(async () => await storedCopy(page) === null || !(await storedCopy(page))?.paths.length, "the copy gone");
    expect(await keys()).toEqual([]);
    await page.reload();
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await keys() === null && await page.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "nothing left");
  });
}, 150_000);

test("App shell OC-05c (decisions 0064 and 0081) while the Host is away, Settings sections never read say what the pages say, not the browser's own error", async () => {
  await fixture(true, async ({ open, stopHost }) => {
    const page = await open(1280, { hash: "#/main" });
    await page.getByTestId("app-sidebar-title").waitFor();
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    for (const [hash, where] of [["#/connectors", "main"], ["#/settings/permissions", '[data-testid="permission-page"]']] as const) {
      await page.evaluate(hash => { location.hash = hash; }, hash);
      await until(async () => (await page.locator(where).first().innerText().catch(() => "")).includes("Not available right now. It'll be here when your Mac is back."), `${hash} says it`, 12_000);
    }
    // The chats already shown stay in the sidebar without a second error: the pill says why.
    expect([await page.getByTestId("conversation-list-error").count(), await page.locator('[data-testid="app-section-side"] .row-title').count() > 0]).toEqual([0, true]);
  });
}, 90_000);

test("App shell OC-07d (decision 0081) a file just kept in another tab's message box isn't swept by this tab's start", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "a copy");
    stopHost();
    for (const end = Date.now() + 20_000; Date.now() < end && !/Can't reach|isn't running/.test(await page.getByTestId("connection-pill").innerText().catch(() => "")); await Bun.sleep(300)) {}
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("attach-input").setInputFiles({ name: "held-in-tab-a.png", mimeType: "image/png", buffer: png });
    await until(async () => (await page.getByTestId("attachment-chip").allInnerTexts()).some(text => text.includes("held-in-tab-a.png")), "kept in tab A");
    const count = (tab: Page) => tab.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return await new Promise<number>((resolve, reject) => { const request = db.transaction("files").objectStore("files").count(); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
      finally { db.close(); }
    });
    expect(await count(page)).toBe(1);
    // Tab B opens (an offline start, which sweeps once its settings are read): tab A's photo, kept a moment ago, stays.
    const other = await page.context().newPage();
    await other.goto(page.url());
    await until(async () => await offlinePage(other), "tab B's offline start");
    await other.getByTestId("composer-input").waitFor();
    await Bun.sleep(2_000);
    expect(await count(page)).toBe(1);
  });
}, 120_000);

// Decision 0085 (round 14 of 0068): the phone's agent while the computer is away, on a computer's page in the iPhone app with the away chat. The app's side is a
// stand-in here (`away: true`); the app itself is the Simulator journey's.
test("App shell WR-71b (decision 0085): the computer's page tells the app its agent's name once it has read it, never the default's before", async () => {
  await offlineFixture(true, async ({ api, open, ids }) => {
    const identity = await (await api("/api/identity")).json() as { agent: { revision: number } };
    expect((await api("/api/identity", "PATCH", { expectedRevision: identity.agent.revision, name: "Juniper" })).status).toBe(200);
    const page = await open(390, { native: true, away: true, hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    const reports = async () => (await page.evaluate(() => (window as unknown as { __away: { calls: unknown[][] } }).__away.calls)).filter(call => call[0] === "report");
    // Loaded again with the identity held back: the page reports its connection without a name, then the name once it has read it.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/identity", async route => { await held; await route.continue().catch(() => {}); });
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await until(async () => (await reports()).some(call => call[1] === "connected"), "the page reported its connection");
    await page.waitForTimeout(500);
    expect([...new Set((await reports()).map(call => call[4]))]).toEqual([""]);
    release();
    await until(async () => (await reports()).some(call => call[4] === "Juniper"), "the agent's name once read");
    expect((await reports()).some(call => call[4] === "OpenOx")).toBe(false);
    await page.context().close();
  });
}, 120_000);

test("App shell WR-76b (decision 0085): without a Computer tab, the pill's sheet has the offer, and follows the app's answer while it's open", async () => {
  await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
    process.env.OPENOX_COMPUTER_PAGE = "0";
    try {
      const page = await open(390, { native: true, away: true, hash: `#/c/${ids.sides[0]}` });
      await page.getByTestId("composer-input").waitFor();
      await page.waitForTimeout(1_500);
      stopHost();
      await page.getByTestId("connection-pill").waitFor({ timeout: 25_000 });
      await page.getByTestId("connection-pill").tap();
      await page.getByTestId("connection-sheet").waitFor();
      await page.getByTestId("away-offer").waitFor();
      // Answered in the app meanwhile (turned on in Settings, say): the open sheet says so at once.
      await page.evaluate(() => (window as unknown as { __away: { set(patch: object): void } }).__away.set({ on: true, offered: true }));
      await page.waitForFunction(() => !document.querySelector('[data-testid="away-offer"]'), undefined, { timeout: 1_500 });
      expect(await page.getByTestId("connection-sheet").count()).toBe(1);
      await startHost();
      await page.context().close();
    } finally { process.env.OPENOX_COMPUTER_PAGE = "1"; }
  });
}, 120_000);

test("App shell WR-70/71/73/74/76/77 (decision 0085): a computer's page in the iPhone app reports its connection; asleep with the switch on, a banner above the message box sends text to the chat on this iPhone while files and Wait queue; the Connection card offers the switch, a model or chatting here again; Settings has the switch", async () => {
  await offlineFixture(true, async ({ api, open, ids, bridgeSend, stopHost, startHost }) => {
    type Away = { calls: unknown[][]; state: Record<string, unknown> };
    // The agent has a name of its own: the app hears that name, never the default's said before the page read it.
    const identity = await (await api("/api/identity")).json() as { agent: { revision: number } };
    expect((await api("/api/identity", "PATCH", { expectedRevision: identity.agent.revision, name: "Juniper" })).status).toBe(200);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    for (const look of [{ language: "en" as const, dark: false }, { language: "zh" as const, dark: true }]) {
      const zh = look.language === "zh", tag = zh ? "zh-dark" : "en-light", chat = ids.sides[zh ? 1 : 0]!;
      const page = await open(390, { ...look, native: true, away: true, hash: "#/settings/connections" });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const calls = async (kind: string) => (await page.evaluate(() => (window as unknown as { __away: Away }).__away.calls)).filter(call => call[0] === kind);
      const setAway = (patch: Record<string, unknown>) => page.evaluate(value => (window as unknown as { __away: { set(patch: object): void } }).__away.set(value), patch);
      const called = (kind: string, count: number) => until(async () => (await calls(kind)).length === count, `${count} ${kind}`);
      const toChat = async () => {
        await page.evaluate(hash => { location.hash = hash; }, `#/c/${chat}`);
        await page.waitForFunction(() => !document.querySelector("dialog[open]"));
        await page.getByTestId("composer-input").waitFor();
      };
      // WR-76: Settings › Host and connections has the switch, off at first.
      const row = page.getByTestId("away-row");
      await row.waitFor();
      expect(await row.locator(".setting-title").innerText()).toBe(zh ? "Percy's MacBook 不在线时，继续在这台 iPhone 上聊天" : "Keep chatting on this iPhone while Percy's MacBook is away");
      expect(await row.getByTestId("away-switch").isChecked()).toBe(false);
      expect(await row.locator(".setting-description").innerText()).toBe(zh ? "连不上 Percy's MacBook 时，你的消息会先留着，等它恢复后再发出。"
        : "While Percy's MacBook can't be reached, your messages wait and go when it's back.");
      await row.scrollIntoViewIfNeeded();
      await shot(page, `wr76-settings-off-${tag}`);
      // WR-74: without a model on this iPhone, it's greyed, with Choose a model.
      await setAway({ model: false });
      await page.getByTestId("away-choose-model").waitFor();
      expect(await row.getByTestId("away-switch").isDisabled()).toBe(true);
      expect(await row.locator(".setting-description").innerText()).toBe(zh ? "请先为这台 iPhone 选一个模型。 选择模型" : "Choose a model for this iPhone first. Choose a model");
      await shot(page, `wr74-settings-no-model-${tag}`);
      await page.getByTestId("away-choose-model").tap();
      await called("chooseModel", 1);
      await setAway({ model: true });
      await page.waitForFunction(() => (document.querySelector('[data-testid="away-switch"]') as HTMLInputElement | null)?.disabled === false);
      // In English it's turned on here; in Chinese, from the Connection card's offer.
      if (!zh) {
        await row.getByTestId("away-switch").tap();
        await page.waitForFunction(() => (document.querySelector('[data-testid="away-switch"]') as HTMLInputElement | null)?.checked === true);
        expect(await calls("set")).toEqual([["set", true]]);
        await page.waitForFunction(() => document.querySelector('[data-testid="away-row"] .setting-description')?.textContent
          === "While Percy's MacBook can't be reached, your messages go to a chat on this iPhone, which is added to Percy's MacBook when it's back.");
        await shot(page, `wr76-settings-on-${tag}`);
      }
      await toChat();
      // The page told the app it's connected; nothing shows.
      const first = (await calls("report")).at(-1)!;
      expect(first[1]).toBe("connected");
      expect(["mac", "computer"]).toContain(first[3] as string);
      // The agent's name, once the page has read it (never the default's before that).
      await until(async () => (await calls("report")).some(call => call[4] === "Juniper"), "the agent's name reported");
      expect([...new Set((await calls("report")).map(call => call[4]).filter(name => name !== ""))]).toEqual(["Juniper"]);
      expect(await page.getByTestId("away-banner").count()).toBe(0);
      // The Mac goes to sleep.
      bridgeSend({ type: "power", state: "sleeping", reason: "lid", onPower: false });
      await page.waitForTimeout(500);
      stopHost();
      await page.getByTestId("connection-pill").waitFor({ timeout: 6_000 });
      await until(async () => (await calls("report")).some(call => call[1] === "unreachable" && call[2] === "asleep"), "the page reported the Mac asleep");
      if (zh) {
        // WR-70: the switch off: nothing above the message box, and a message waits in the queue.
        expect(await page.getByTestId("away-banner").count()).toBe(0);
        await page.getByTestId("composer-input").fill("先排队的消息");
        await page.getByTestId("send").tap();
        await page.getByTestId("queued-message").waitFor();
        expect(await calls("chat")).toEqual([]);
        // The Connection card offers the switch.
        await page.getByTestId("connection-pill").tap();
        const offer = page.getByTestId("away-offer");
        await offer.waitFor();
        expect(await offer.locator("h3").innerText()).toBe("在这台 iPhone 上继续聊天");
        expect(await offer.locator("p").first().innerText()).toBe("Percy's MacBook 不在线时，你的消息可以发到这台 iPhone 上的一个对话里，等它恢复后再加到它那里。");
        await page.evaluate(() => document.querySelector('[data-testid="away-offer"]')?.scrollIntoView({ block: "center" }));
        await shot(page, `wr76-offer-${tag}`);
        await page.getByTestId("away-offer-on").tap();
        await page.waitForFunction(() => !document.querySelector('[data-testid="away-offer"]'));
        expect(await calls("set")).toEqual([["set", true]]);
        await toChat();
      }
      // WR-71: the banner above the message box, with Wait.
      const banner = page.getByTestId("away-banner");
      await banner.waitFor();
      // The pill above says why; the banner, where messages go now. The computer as the pill names it.
      expect(await banner.getByTestId("away-banner-text").innerText()).toBe(zh ? "正在这台 iPhone 上聊天" : "Chatting on this iPhone");
      expect(await banner.getByTestId("away-wait").innerText()).toMatch(zh ? /^等( Mac |电脑)恢复$/ : /^Wait for your (Mac|computer)$/);
      // One row on a phone.
      expect(await page.evaluate(() => document.querySelector('[data-testid="away-banner"]')!.getBoundingClientRect().height)).toBeLessThan(60);
      expect(await page.evaluate(() => document.querySelector('[data-testid="away-banner"]')!.getBoundingClientRect().bottom
        <= document.querySelector('[data-testid="composer"]')!.getBoundingClientRect().top + 1)).toBe(true);
      expect(await page.locator('[data-testid="away-banner"]').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await shot(page, `wr71-banner-${tag}`);
      // A text message goes to the chat on this iPhone (the app opens it); the box is empty again and nothing more waits here.
      const queued = page.getByTestId("queued-message"), before = await queued.count();
      const words = zh ? "Mac 睡着的时候，帮我想想今晚做什么菜" : "While the Mac sleeps, what should I cook tonight?";
      await page.getByTestId("composer-input").fill(words);
      await page.getByTestId("send").tap();
      await called("chat", 1);
      expect(await calls("chat")).toEqual([["chat", words]]);
      expect(await page.getByTestId("composer-input").inputValue()).toBe("");
      expect(await queued.count()).toBe(before);
      // With a chat there, the banner's words open it.
      await page.getByTestId("away-banner-open").waitFor();
      await page.getByTestId("away-banner-open").tap();
      await called("open", 1);
      await shot(page, `wr71-banner-chat-${tag}`);
      // WR-77: a message with a file waits in the queue: files need the computer.
      await page.getByTestId("attach-input").setInputFiles({ name: "beach.png", mimeType: "image/png", buffer: png });
      await until(async () => await page.getByTestId("attachment-chip").count() === 1, "the photo kept");
      await page.getByTestId("composer-input").fill(zh ? "带照片的消息" : "A message with a photo");
      await page.getByTestId("send").tap();
      await until(async () => await queued.count() === before + 1, "the message with its photo waits");
      expect(await queued.nth(before).getByTestId("kept-file").count()).toBe(1);
      expect(await calls("chat")).toHaveLength(1);
      // WR-73: Wait: the banner goes, and the next message waits for the computer.
      await page.getByTestId("away-wait").tap();
      await page.waitForFunction(() => !document.querySelector('[data-testid="away-banner"]'));
      await called("wait", 1);
      await page.getByTestId("composer-input").fill(zh ? "等它回来再发" : "Send this when the Mac is back");
      await page.getByTestId("send").tap();
      await until(async () => await queued.count() === before + 2, "the next message waits");
      expect(await calls("chat")).toHaveLength(1);
      // The Connection card says so, and offers chatting here again.
      await page.getByTestId("connection-pill").tap();
      const waiting = page.getByTestId("away-waiting");
      await waiting.waitFor();
      expect(await waiting.locator("p").innerText()).toBe(zh ? "你的消息会等 Percy's MacBook 恢复后再发出。" : "Your messages wait for Percy's MacBook.");
      await page.evaluate(() => document.querySelector('[data-testid="away-waiting"]')?.scrollIntoView({ block: "center" }));
      await shot(page, `wr73-waiting-card-${tag}`);
      await page.getByTestId("away-resume").tap();
      await page.waitForFunction(() => !document.querySelector('[data-testid="away-waiting"]'));
      await called("resume", 1);
      if (!zh) {
        // A message that waited for the chat on this iPhone's last reply, with Wait tapped meanwhile: it goes nowhere and stays in the box, with no error;
        // the banner goes.
        await toChat();
        await page.getByTestId("away-banner").waitFor();
        await setAway({ chatStops: true });
        await page.getByTestId("composer-input").fill("Stopped on the way");
        await page.getByTestId("send").tap();
        await called("chat", 2);
        await page.waitForFunction(() => !document.querySelector('[data-testid="away-banner"]'));
        expect(await page.getByTestId("composer-input").inputValue()).toBe("Stopped on the way");
        expect(await page.locator(".toast").count()).toBe(0);
        // It didn't go for another reason: the page says so, and the message stays.
        await setAway({ chatStops: false, waiting: false, chatFails: true });
        await page.getByTestId("away-banner").waitFor();
        await page.getByTestId("send").tap();
        await called("chat", 3);
        await page.locator(".toast", { hasText: "The chat on this iPhone didn't open. Your message is still here." }).waitFor();
        expect(await page.getByTestId("composer-input").inputValue()).toBe("Stopped on the way");
        await setAway({ chatFails: false });
        await page.getByTestId("composer-input").fill("");
        await page.getByTestId("connection-pill").tap();
        await page.getByTestId("connection-card").waitFor();
        // This iPhone offline too, with a model that needs the internet: the card says why messages wait.
        await setAway({ offlineModel: true });
        await page.getByTestId("away-offline").waitFor();
        expect(await page.getByTestId("away-offline").innerText()).toBe("This iPhone is offline too, and its model needs the internet, so your messages wait for Percy's MacBook.");
        await setAway({ offlineModel: false });
        // The switch off and the offer not answered: Not now hides it for good.
        await setAway({ on: false, offered: false });
        await page.getByTestId("away-offer").waitFor();
        await page.getByTestId("away-offer-not-now").tap();
        await page.waitForFunction(() => !document.querySelector('[data-testid="away-offer"]'));
        await called("dismissOffer", 1);
        // No model: the offer says so, with Choose a model.
        await setAway({ offered: false, model: false });
        await page.getByTestId("away-offer-model").waitFor();
        expect(await page.getByTestId("away-offer-on").count()).toBe(0);
        await page.getByTestId("away-offer-choose").tap();
        await called("chooseModel", 2);
        await shot(page, `wr74-offer-no-model-${tag}`);
      }
      // Back: the page says so, and the banner and the card's block go.
      await startHost();
      await until(async () => (await calls("report")).at(-1)?.[1] !== "unreachable", "the page reported the Mac back", 25_000);
      expect(await page.locator('[data-testid="away-offer"], [data-testid="away-waiting"], [data-testid="away-banner"]').count()).toBe(0);
      expect(errors).toEqual([]);
      await page.context().close();
    }
    // An app without the away chat (and a browser): no row, no offer, no banner; messages wait as before.
    const page = await open(390, { native: true, hash: "#/settings/connections" });
    await page.getByTestId("native-hosts").waitFor();
    expect(await page.getByTestId("away-row").count()).toBe(0);
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.sides[0]}`);
    await page.getByTestId("composer-input").waitFor();
    // The chat is read before the Host goes (a chat never read here has nothing to show the waiting message in).
    await page.waitForTimeout(1_500);
    stopHost();
    await page.getByTestId("connection-pill").waitFor({ timeout: 25_000 });
    await page.getByTestId("composer-input").fill("Plain queue");
    await page.getByTestId("send").tap();
    await until(async () => await page.getByTestId("queued-message").count() >= 1, "the message waits");
    expect(await page.getByTestId("away-banner").count()).toBe(0);
    await page.getByTestId("connection-pill").tap();
    await page.getByTestId("connection-card").waitFor();
    expect(await page.getByTestId("away-offer").count()).toBe(0);
    await startHost();
    await page.context().close();
  });
}, 240_000);

// Decision 0105, step 2 (2a): the change log, so a page that lost its stream reads again only what changed.
async function changeFeedFixture(on: boolean, work: (fixture: Fixture) => Promise<void>) {
  const prior = process.env.OPENOX_CHANGE_FEED;
  if (on) process.env.OPENOX_CHANGE_FEED = "1"; else delete process.env.OPENOX_CHANGE_FEED;
  try { await fixture(true, work); }
  finally { if (prior === undefined) delete process.env.OPENOX_CHANGE_FEED; else process.env.OPENOX_CHANGE_FEED = prior; }
}
type Dropped = { reads: string[]; streams: string[] };
/** The page's stream dropped (the browser offline) while `meanwhile` changes the Host, then back: the reads the page made once back, and the number each
 * new stream asked what changed since ("" without one). */
async function dropAndReturn(page: Page, meanwhile: () => Promise<void>, { offline = 1_000, after = 3_000 } = {}): Promise<Dropped> {
  await page.context().setOffline(true);
  await page.waitForTimeout(offline);
  await meanwhile();
  const reads: string[] = [], streams: string[] = [];
  const listen = (request: { url(): string; method(): string }) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/events") streams.push(url.searchParams.get("since") ?? "");
    else if (url.pathname.startsWith("/api/") && request.method() === "GET") reads.push(`${url.pathname}${url.search}`);
  };
  page.on("request", listen);
  await page.context().setOffline(false);
  for (const deadline = Date.now() + 15_000; !streams.length && Date.now() < deadline;) await page.waitForTimeout(100);
  await page.waitForTimeout(after);
  page.off("request", listen);
  return { reads, streams };
}

const pathOf = (read: string) => read.split("?")[0]!;
/** What `refresh()` reads that a page catching up doesn't need unless it changed. */
const wholeSet = ["/api/settings", "/api/conversations", "/api/conversations/main", "/api/skills"];

test("App shell CF-06/07/10 (decision 0105, 2a) after a drop the page reads again only what changed, and its open chat: when nothing did, that chat and the Host's build; after a reply and a rename, the list too, not settings, Main chat or skills; with the gate off, refresh()'s whole set each time; what's typed stays", async () => {
  const runs: Record<"on" | "off", Dropped[]> = { on: [], off: [] }, minuteDuringBusy = { on: false, off: false };
  let opened = 0;
  for (const on of [true, false]) await changeFeedFixture(on, async ({ open, say, api, ids }) => {
    const [chat, other] = ids.sides as [number, number];
    opened = chat;
    const page = await open(390, { hash: `#/c/${chat}` });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    await page.getByTestId("composer-input").fill("Typed before the drop");
    const quiet = await dropAndReturn(page, async () => {});
    const busyFrom = Date.now();
    const busy = await dropAndReturn(page, async () => {
      await say(chat, "A reply while the phone was away");
      expect((await api(`/api/conversations/${other}`, "PATCH", { title: "Renamed while away" })).status).toBe(200);
    });
    // The Spaces in the sidebar are read again at each minute of the clock.
    if (Math.floor(busyFrom / 60_000) !== Math.floor(Date.now() / 60_000)) minuteDuringBusy[on ? "on" : "off"] = true;
    runs[on ? "on" : "off"] = [quiet, busy];
    // Both ways the page ends up current, with what was being typed still there.
    await page.getByText("A reply while the phone was away").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("composer-input").inputValue()).toBe("Typed before the drop");
    await page.getByTestId("app-menu-button").click();
    await page.getByText("Renamed while away").first().waitFor({ timeout: 10_000 });
    await page.context().close();
  });
  const [quietOn, busyOn] = runs.on as [Dropped, Dropped], [quietOff, busyOff] = runs.off as [Dropped, Dropped];
  // The stream asks what changed since the page's number; without the gate it has none.
  expect([...quietOn.streams, ...busyOn.streams].every(since => /^[0-9a-f-]{36}\.\d+$/.test(since))).toBe(true);
  expect([...quietOff.streams, ...busyOff.streams].every(since => since === "")).toBe(true);
  // CF-06: nothing changed, nothing read but the open chat, the Host's build and what the connection's return reads with the gate off too.
  // (The Spaces in the sidebar are read again if their read went unanswered during the drop.)
  expect(quietOn.reads.map(pathOf).filter(path => !["/api/health", "/api/identity", "/api/notifications", "/api/spaces/navigation", `/api/conversations/${opened}`].includes(path))).toEqual([]);
  for (const path of wholeSet) expect([path, quietOff.reads.map(pathOf).includes(path)]).toEqual([path, true]);
  // CF-07: the changed chat and the list, nothing of refresh()'s that didn't change.
  const busyPaths = busyOn.reads.map(pathOf);
  expect(busyPaths).toEqual(expect.arrayContaining([`/api/conversations/${opened}`, "/api/conversations"]));
  for (const path of ["/api/settings", "/api/conversations/main", "/api/skills", ...minuteDuringBusy.on ? [] : ["/api/spaces/navigation"]]) expect([path, busyPaths.includes(path)]).toEqual([path, false]);
  // CF-10: fewer reads both times than refresh()'s.
  expect([quietOn.reads.length < quietOff.reads.length, busyOn.reads.length < busyOff.reads.length]).toEqual([true, true]);
}, 240_000);

test("App shell CF-07b (decision 0105, 2a) a page left on Goals or the Computer page reads its own page again after a drop, and the other only when that one is open", async () => {
  await changeFeedFixture(true, async ({ open, host }) => {
    const page = await open(390, { hash: "#/goals" });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.waitForTimeout(2_000);
    const quiet = await dropAndReturn(page, async () => {});
    expect(quiet.reads.map(pathOf).some(path => path.startsWith("/api/goals"))).toBe(true);
    expect(quiet.reads.map(pathOf).filter(path => path.startsWith("/api/computer") || wholeSet.includes(path))).toEqual([]);
    await page.evaluate(() => { location.hash = "#/computer"; });
    await page.waitForTimeout(2_000);
    // Goals changed, but its page isn't open: only the open page is read.
    const computer = await dropAndReturn(page, async () => { host.emit({ type: "goals" }); host.emit({ type: "computer" }); });
    expect(computer.reads.map(pathOf).some(path => path.startsWith("/api/computer"))).toBe(true);
    expect(computer.reads.map(pathOf).filter(path => path.startsWith("/api/goals") || wholeSet.includes(path))).toEqual([]);
  });
}, 180_000);

test("App shell CF-08 (decision 0105, 2a) a drop again before the number settles asks with the earlier number, so the change is read again; once settled it moves on", async () => {
  await changeFeedFixture(true, async ({ open, say, ids }) => {
    const chat = ids.sides[0]!;
    const page = await open(390, { hash: `#/c/${chat}` });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "3000"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(4_000);
    const first = await dropAndReturn(page, async () => { await say(chat, "Said during the first drop"); }, { after: 400 });
    // Away longer than the wait: a number not yet settled when the stream dropped never settles.
    const again = await dropAndReturn(page, async () => {}, { offline: 4_000, after: 2_000 });
    // The number didn't move: the same changes come again (the chat's, so the list is read again).
    expect(again.streams[0]).toBe(first.streams[0]);
    expect(again.reads.map(pathOf)).toContain("/api/conversations");
    await page.getByText("Said during the first drop").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(5_000);
    const settled = await dropAndReturn(page, async () => {});
    const seq = (since: string) => Number(since.split(".")[1]);
    expect(seq(settled.streams[0]!)).toBeGreaterThan(seq(first.streams[0]!));
    expect(settled.reads.map(pathOf)).not.toContain("/api/conversations");
    // A read the catch-up makes that the Host doesn't answer keeps the number too: the next return asks with it again.
    let unanswered = false;
    await page.route(url => new URL(url).pathname === "/api/conversations", route => {
      if (!unanswered) { unanswered = true; return route.abort("failed"); }
      return route.continue();
    });
    const failing = await dropAndReturn(page, async () => { await say(chat, "Said while the list fails"); }, { after: 4_000 });
    expect(unanswered).toBe(true);
    const retried = await dropAndReturn(page, async () => {});
    expect(retried.streams[0]).toBe(failing.streams[0]);
    expect(retried.reads.map(pathOf)).toContain("/api/conversations");
    // So does one the Host turns away while a content operation (an export) holds the workspace.
    await page.waitForTimeout(5_000);
    let held = false;
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await page.route(url => new URL(url).pathname === "/api/conversations", route => {
      if (!held) { held = true; return route.fulfill({ status: 409, json: { error: "A content operation holds this workspace." } }); }
      return route.continue();
    });
    const holding = await dropAndReturn(page, async () => { await say(chat, "Said during an export"); }, { after: 4_000 });
    expect(held).toBe(true);
    const after = await dropAndReturn(page, async () => {});
    expect(after.streams[0]).toBe(holding.streams[0]);
    expect(after.reads.map(pathOf)).toContain("/api/conversations");
  });
}, 180_000);

test("App shell CF-09 (decision 0105, 2a) a log that can't vouch for the page's number (the Host started a new one) reads everything, as without the gate", async () => {
  await changeFeedFixture(true, async ({ open, host, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    const restarted = await dropAndReturn(page, async () => { host.changeLog!.reset(); });
    for (const path of wholeSet) expect([path, restarted.reads.map(pathOf).includes(path)]).toEqual([path, true]);
    // The number from the new log is settled for the next drop.
    await page.waitForTimeout(1_000);
    const next = await dropAndReturn(page, async () => {});
    expect(next.streams[0]!.split(".")[0]).toBe(host.changeLog!.current.log);
  });
}, 180_000);

test("App shell CF-11 (decision 0105, 2a) a reply between the start's reads and its stream connecting shows once the stream connects; a stream that replaces one the page still thought was up hears what changed, or reads everything when the log can't say", async () => {
  await changeFeedFixture(true, async ({ open, say, ids, host }) => {
    const chat = ids.sides[0]!;
    const page = await open(390, { hash: `#/c/${chat}` });
    // Nothing settles in this test: each stream asks with the start's number.
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "600000"));
    let release = () => {}, held = false;
    await page.route("**/api/events*", async route => {
      if (!held) { held = true; await new Promise<void>(resolve => { release = resolve; }); }
      await route.continue().catch(() => {});
    });
    await page.reload();
    for (const deadline = Date.now() + 15_000; !held && Date.now() < deadline;) await page.waitForTimeout(50);
    expect(held).toBe(true);
    // The start has read the chat; its stream isn't connected yet when a reply comes.
    await say(chat, "Said before the stream connected");
    const first: string[] = [];
    const listen = (request: { url(): string; method(): string }) => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/") && request.method() === "GET") first.push(url.pathname); };
    page.on("request", listen);
    release();
    await page.getByText("Said before the stream connected").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1_000);
    page.off("request", listen);
    // By difference: the chat, not everything.
    for (const path of ["/api/settings", "/api/conversations/main", "/api/skills"]) expect([path, first.includes(path)]).toEqual([path, false]);
    // A new stream while the page still thinks the old one is up (as when it comes back into view after a long time): what changed since the number.
    const reads: string[] = [];
    page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/") && url.pathname !== "/api/events" && request.method() === "GET") reads.push(url.pathname); });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(2_500);
    expect(reads).toContain(`/api/conversations/${chat}`);
    for (const path of wholeSet.filter(path => path !== "/api/conversations")) expect([path, reads.includes(path)]).toEqual([path, false]);
    // The log started again (the Host died meanwhile): everything is read.
    reads.length = 0;
    host.changeLog!.reset();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(2_500);
    for (const path of wholeSet) expect([path, reads.includes(path)]).toEqual([path, true]);
  });
}, 180_000);

test("App shell CF-12 (decision 0105, 2a) a chat opened while the Host was away is read once it's back, even with nothing changed; a start whose read went unanswered reads everything on its first stream, a clean start only what changed", async () => {
  // A start that opens from the copy (fast opening) reads nothing from the Host at first; this is about one that does.
  const fast = process.env.OPENOX_FAST_OPEN;
  delete process.env.OPENOX_FAST_OPEN;
  try {
    await changeFeedFixture(true, async ({ open, api, ids }) => {
      const [chatA, chatB] = ids.sides as [number, number];
      const page = await open(390, { hash: `#/c/${chatA}` });
      await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
      await page.reload();
      await page.getByTestId("composer-input").waitFor();
      // The other chat, read once, then renamed while this one is open (nothing unread): the page's number moves past it, and the other chat's view it
      // keeps is older.
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, chatB);
      await page.getByTestId("composer-input").waitFor();
      await page.waitForTimeout(800);
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, chatA);
      await page.waitForTimeout(800);
      expect((await api(`/api/conversations/${chatB}`, "PATCH", { title: "Renamed while connected" })).status).toBe(200);
      await page.waitForTimeout(1_500);
      // Opened while away, it shows what was kept; once back it's read again, though nothing changed while away.
      const back = await dropAndReturn(page, async () => {
        await page.evaluate(id => { location.hash = `#/c/${id}`; }, chatB);
        await page.waitForTimeout(1_000);
      });
      expect(back.reads.map(pathOf)).toContain(`/api/conversations/${chatB}`);
      // Starts: the settings read once by a clean one, and again by one whose chat list went unanswered.
      for (const fail of [false, true]) {
        let failed = false;
        await page.unrouteAll({ behavior: "ignoreErrors" });
        await page.route(url => new URL(url).pathname === "/api/conversations", route => {
          if (fail && !failed) { failed = true; return route.abort("failed"); }
          return route.continue();
        });
        const settings: string[] = [];
        const listen = (request: { url(): string }) => { if (new URL(request.url()).pathname === "/api/settings") settings.push(request.url()); };
        page.on("request", listen);
        await page.reload();
        await page.getByTestId("composer-input").waitFor();
        await page.waitForTimeout(3_000);
        page.off("request", listen);
        expect([fail, failed, settings.length]).toEqual([fail, fail, fail ? 2 : 1]);
      }
    });
  } finally { if (fast !== undefined) process.env.OPENOX_FAST_OPEN = fast; }
}, 180_000);


test("App shell CF-13 (decision 0105, 2a) an unanswered read the page has a loader for is read again on return without reading everything, any other makes the return read everything; coming back into view reads nothing with the change log, refresh() without it", async () => {
  await changeFeedFixture(true, async ({ open, ids }) => {
    const chat = ids.sides[0]!;
    const page = await open(390, { hash: `#/c/${chat}` });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    // The sidebar's Spaces, read again as the page comes back into view, go unanswered once (no change behind it: only its loader reads it again).
    let turnedAway = false;
    await page.route(url => new URL(url).pathname === "/api/spaces/navigation", route => {
      if (!turnedAway) { turnedAway = true; return route.fulfill({ status: 503, json: { error: "Unavailable" } }); }
      return route.continue();
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    for (const deadline = Date.now() + 5_000; !turnedAway && Date.now() < deadline;) await page.waitForTimeout(50);
    expect(turnedAway).toBe(true);
    const known = await dropAndReturn(page, async () => {});
    expect(known.reads.map(pathOf)).toContain("/api/spaces/navigation");
    expect(known.reads.map(pathOf).filter(path => wholeSet.includes(path))).toEqual([]);
    // A page opened while away (Goals) has no loader of its own here: the return reads everything.
    await page.waitForTimeout(1_000);
    const unknown = await dropAndReturn(page, async () => { await page.evaluate(() => { location.hash = "#/goals"; }); await page.waitForTimeout(800); });
    for (const path of wholeSet) expect([path, unknown.reads.map(pathOf).includes(path)]).toEqual([path, true]);
  });
  // Coming back into view: with the change log, only what depends on being in view (alerts held back, the Spaces); refresh() as before without it.
  for (const on of [true, false]) await changeFeedFixture(on, async ({ open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    const reads: string[] = [];
    page.on("request", request => { const url = new URL(request.url()); if (url.pathname.startsWith("/api/") && request.method() === "GET") reads.push(url.pathname); });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForTimeout(1_500);
    expect([on, reads.includes("/api/settings"), reads.includes("/api/notifications"), reads.includes("/api/spaces/navigation")]).toEqual([on, !on, true, true]);
  });
}, 240_000);

test("App shell CF-14 (decision 0105, 2a) catching up after a drop reads the computer's readiness again (it isn't a numbered change)", async () => {
  await alwaysOnFixture(true, async ({ open, ids }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}`, phone: true });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    const back = await dropAndReturn(page, async () => {});
    expect(back.streams.every(since => /^[0-9a-f-]{36}\.\d+$/.test(since))).toBe(true);
    expect(back.reads.map(pathOf)).toContain("/api/computer/readiness");
    expect(back.reads.map(pathOf).filter(path => ["/api/settings", "/api/conversations/main", "/api/skills"].includes(path))).toEqual([]);
  }, { OPENOX_CHANGE_FEED: "1" });
}, 120_000);

test("App shell CF-15 (decision 0105, 2a) a Host that stops and starts again: the stream errors and the session check goes unanswered (only a check), and the return still catches up by difference; what changed meanwhile is read by the listener its event would have run", async () => {
  await changeFeedFixture(true, async ({ open, ids, host, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.sides[0]}` });
    await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
    await page.reload();
    await page.getByTestId("composer-input").waitFor();
    await page.waitForTimeout(1_500);
    const asked: string[] = [], reads: string[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/api/session") asked.push(url.pathname);
      if (url.pathname.startsWith("/api/") && url.pathname !== "/api/events" && request.method() === "GET") reads.push(url.pathname);
    });
    stopHost();
    for (const deadline = Date.now() + 15_000; !asked.length && Date.now() < deadline;) await page.waitForTimeout(100);
    expect(asked.length).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    // Changed while the Host's server is down (the browser's offline mode keeps a stream it already has, this doesn't): skills, which nothing else reads on
    // return.
    host.emit({ type: "skills" });
    reads.length = 0;
    await startHost();
    await page.getByTestId("composer-input").waitFor();
    for (const deadline = Date.now() + 20_000; !reads.length && Date.now() < deadline;) await page.waitForTimeout(100);
    await page.waitForTimeout(3_000);
    expect(reads.filter(path => ["/api/settings", "/api/conversations/main"].includes(path))).toEqual([]);
    expect(reads).toContain("/api/skills");
  });
}, 120_000);

// Decision 0105, step 2 (2b-1): the copy's store. Each kept read is sealed on its own with a sealed index of them; nothing changes on screen, and 0081's limits
// hold as before (OC-04).
const keeps = (copy: Awaited<ReturnType<typeof storedCopy>>, start: string) => !!copy && copy.paths.some(path => path === start || path.startsWith(`${start}?`));
/** What the page stored in its database, by store (null without one): each store's keys, and for `entries` how many there are. */
const storedKeys = (page: Page) => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    const keys = (store: string) => !db.objectStoreNames.contains(store) ? Promise.resolve([] as string[]) : new Promise<string[]>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAllKeys();
      request.onsuccess = () => resolve(request.result.map(String));
      request.onerror = () => reject(request.error);
    });
    return { keys: await keys("keys"), data: await keys("data"), entries: (await keys("entries")).length, files: await keys("files") };
  } finally { db.close(); }
});
const transcriptOf = (page: Page) => page.locator("main").innerText().catch(() => "");

test("App shell CF-16 (decision 0105, 2b-1) each kept read is stored on its own; a write seals again only what was read again, and the index; the same reads come back from storage in a fast opening, with the Host away and in an offline start", async () => {
  await fastOpenFixture(async ({ open, ids, say, stopHost, startHost }) => {
    const side = ids.sides[0], sideChat = `/api/conversations/${side}`, mainChat = `/api/conversations/${ids.main}`;
    const page = await open(390, { hash: `#/c/${side}`, serviceWorkers: true, phone: true });
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    for (const hash of ["#/feed", `#/c/${ids.main}`]) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(800); }
    await page.getByTestId("user-message").first().waitFor();
    await background(page);
    await until(async () => { const copy = await storedCopy(page); return keeps(copy, "/api/feed") && keeps(copy, sideChat) && keeps(copy, mainChat); }, "the copy");
    const first = (await storedCopy(page))!;
    // Each read on its own, under an ID of its own; the index lists only what's stored, and everything stored is listed.
    expect([first.format, first.single, first.missing, first.orphans]).toEqual(["index", false, [], []]);
    expect(Object.keys(first.records).sort()).toEqual([...first.paths].sort());
    expect(new Set(Object.values(first.records).map(record => record.id)).size).toBe(first.paths.length);
    // Its size, for Data controls, is everything stored: the index and each read.
    expect(first.bytes).toBe(first.stored);
    // A reply in the open chat: what the page reads again is sealed again in place; the side chat and the Feed, not read again, keep their bytes.
    await say(ids.main, "Long reply 51 x1");
    await page.getByText("Reply 51.").first().waitFor({ timeout: 15_000 });
    await Bun.sleep(500);
    await until(async () => { await background(page); return (await storedCopy(page, "Reply 51."))?.inPlain === true; }, "the reply kept");
    const second = (await storedCopy(page))!, feed = second.paths.find(path => pathOf(path) === "/api/feed")!;
    expect(second.at).toBeGreaterThan(first.at);
    expect([second.records[mainChat]!.id === first.records[mainChat]!.id, second.records[mainChat]!.mark === first.records[mainChat]!.mark]).toEqual([true, false]);
    expect([second.records[sideChat], second.records[feed]]).toEqual([first.records[sideChat], first.records[feed]]);
    expect([second.missing, second.orphans, second.bytes]).toEqual([[], [], second.stored]);
    // A fast opening with nothing answered by the Host: the main chat at once (read with the index), then the side chat, read from storage when it's shown.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/**", async route => { await held; await route.continue().catch(() => {}); });
    await page.reload();
    await until(async () => (await transcriptOf(page)).includes("Reply 51."), "the main chat from the copy");
    await until(async () => (await pillNow(page)) === "Updating…", "Updating…", 3_000);
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${side}`);
    await until(async () => (await transcriptOf(page)).includes("Find a birthday gift for Mia"), "the side chat from the copy");
    release();
    await until(async () => (await pillNow(page)) === "", "live", 15_000);
    await page.unroute("**/api/**");
    await background(page);
    await until(async () => keeps(await storedCopy(page), sideChat) && (await storedCopy(page))!.at > second.at, "written once live");
    // The Host away with this page open: the Feed, not read since the page opened, comes from storage.
    stopHost();
    const asked: string[] = [];
    page.on("request", request => { if (request.method() === "GET") asked.push(new URL(request.url()).pathname); });
    await page.evaluate(() => { location.hash = "#/feed"; });
    await until(async () => await page.getByTestId("discovery-prompt").isVisible().catch(() => false) || (await transcriptOf(page)).includes("YOUR FEED PROMPT"), "the Feed with the Host away");
    expect(asked).toContain("/api/feed");
    await Bun.sleep(800);
    expect(await page.getByTestId("discovery-read-error").count()).toBe(0);
    // An offline start: the index, then each read as it's shown.
    await page.reload();
    await until(async () => await offlinePage(page), "the one-file page");
    await until(async () => (await transcriptOf(page)).includes("YOUR FEED PROMPT") || await page.getByTestId("discovery-prompt").isVisible().catch(() => false), "the Feed offline");
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${side}`);
    await until(async () => (await transcriptOf(page)).includes("Find a birthday gift for Mia"), "the side chat offline");
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.main}`);
    await until(async () => (await transcriptOf(page)).includes("Reply 51."), "the main chat offline");
    expect((await storedCopy(page))!.missing).toEqual([]);
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await page.context().close();
  });
}, 180_000);

test("App shell CF-16b (decision 0105, 2b-1) two tabs: a write that finds reads it lists gone (the other tab's write let go of them) writes nothing; with the Host away such a read fails as one never kept; then those it never read back go, the others are sealed again, and its next write lands by itself; the index never lists a read that isn't stored", async () => {
  await fastOpenFixture(async ({ open, ids, stopHost, startHost }) => {
    const side = ids.sides[0], sideChat = `/api/conversations/${side}`, page = await open(1280, { hash: `#/c/${side}` });
    await page.getByTestId("user-message").first().waitFor();
    for (const hash of ["#/feed", `#/c/${ids.main}`]) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(800); }
    await page.getByTestId("user-message").first().waitFor();
    await background(page);
    await until(async () => { const copy = await storedCopy(page); return keeps(copy, "/api/feed") && keeps(copy, sideChat)
      && await page.evaluate(() => localStorage.getItem("ox.offlineCopy") === "1" && localStorage.getItem("ox.fastOpen") === "1"); }, "the copy");
    // This tab opens from the copy: the side chat and the Feed are held only in storage.
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => (await pillNow(page)) === "", "live", 15_000);
    const opened = (await storedCopy(page))!.at;
    await until(async () => { await background(page); return (await storedCopy(page))!.at > opened; }, "written once live");
    expect(keeps(await storedCopy(page), sideChat)).toBe(true);
    // Another tab that doesn't open from the copy: its write holds only what it read, so the side chat and the Feed go, with this tab's records.
    await page.evaluate(() => localStorage.removeItem("ox.fastOpen"));
    const other = await page.context().newPage();
    await other.goto(page.url().replace(/#.*$/, `#/c/${ids.main}`));
    await other.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(other); const copy = await storedCopy(other); return !!copy && keeps(copy, `/api/conversations/${ids.main}`) && !keeps(copy, sideChat) && !keeps(copy, "/api/feed"); }, "the other tab's copy");
    await other.close();
    const others = (await storedCopy(page))!.at;
    // With the Host away, the side chat (this tab holds it only in storage, and the other tab let it go) fails as a chat never kept does: the same error,
    // not an empty answer or another error.
    stopHost();
    const chatError = async (id: number) => {
      await page.evaluate(() => document.querySelectorAll('[data-testid="conversation-load-error"]').forEach(element => element.setAttribute("data-seen", "")));
      await page.evaluate(id => { location.hash = `#/c/${id}`; }, id);
      const error = page.locator('[data-testid="conversation-load-error"]:not([data-seen])');
      await error.waitFor({ timeout: 10_000 });
      return (await error.textContent() ?? "").trim();
    };
    const never = await chatError(ids.sides[2]);
    expect([await chatError(side), never.length > 0]).toEqual([never, true]);
    // The Host back: this tab's next timed write (up to 30 s after its last) finds what it lists gone and writes nothing; it lets go of what it never read
    // back, seals again what it holds, and writes again by itself 2 s later (here every write is 2 s apart), though the page has nothing more to read.
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ every: 0 })));
    await startHost();
    await until(async () => { const copy = await storedCopy(page); return !!copy && copy.at > others && !copy.missing.length; }, "this tab's write lands by itself", 45_000);
    const copy = (await storedCopy(page))!;
    expect([copy.missing, copy.orphans, keeps(copy, "/api/feed")]).toEqual([[], [], false]);
    expect([keeps(copy, "/api/session"), keeps(copy, "/api/settings"), keeps(copy, "/api/conversations/main")]).toEqual([true, true, true]);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-17 (decision 0105, 2b-1) a copy kept by the previous build (0081's single record) shows in an offline start; opening with the Host moves it to the new store, and the single record goes", async () => {
  await fastOpenFixture(async ({ open, ids, origin, stopHost, startHost }) => {
    const side = ids.sides[0], page = await open(390, { hash: `#/c/${side}`, serviceWorkers: true, phone: true });
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    for (const hash of ["#/feed", `#/c/${ids.main}`]) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(800); }
    await page.getByTestId("user-message").first().waitFor();
    await background(page);
    await until(async () => { const copy = await storedCopy(page); return keeps(copy, "/api/feed") && keeps(copy, `/api/conversations/${side}`)
      && await page.evaluate(() => localStorage.getItem("ox.offlineCopy") === "1" && localStorage.getItem("ox.fastOpen") === "1"); }, "the copy");
    const kept = (await storedCopy(page))!.paths;
    await Bun.sleep(500);
    // The same reads as the previous build kept them: one sealed record, with its own key, in its database (version 2, before the store of reads).
    await page.goto(`${origin}/api/health`);
    await page.evaluate(async () => {
      type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
      const opened = (version?: number) => new Promise<IDBDatabase>((resolve, reject) => {
        const request = version ? indexedDB.open("ox-offline", version) : indexedDB.open("ox-offline");
        request.onupgradeneeded = () => { for (const store of ["keys", "data", "files"]) request.result.createObjectStore(store); };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const get = <T,>(db: IDBDatabase, store: string, key: string) => new Promise<T>((resolve, reject) => { const request = db.transaction(store).objectStore(store).get(key); request.onsuccess = () => resolve(request.result as T); request.onerror = () => reject(request.error); });
      const put = (db: IDBDatabase, store: string, key: string, value: unknown) => new Promise<void>((resolve, reject) => { const transaction = db.transaction(store, "readwrite"); transaction.objectStore(store).put(value, key); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); });
      let db = await opened();
      const key = await get<CryptoKey>(db, "keys", "copy");
      const read = async (sealed: Sealed) => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data))) as unknown;
      const index = await read(await get<Sealed>(db, "data", "index")) as { savedAt: number; entries: [string, { id: string; at: number }][]; avatar?: string };
      const entries: [string, { at: number; body: unknown }][] = [];
      for (const [path, meta] of index.entries) entries.push([path, { at: meta.at, body: await read(await get<Sealed>(db, "entries", meta.id)) }]);
      db.close();
      await new Promise<void>(resolve => { const request = indexedDB.deleteDatabase("ox-offline"); request.onsuccess = request.onerror = request.onblocked = () => resolve(); });
      db = await opened(2);
      const older = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]), iv = crypto.getRandomValues(new Uint8Array(12));
      const saved = { version: 1, savedAt: index.savedAt, entries, ...index.avatar ? { avatar: index.avatar } : {} };
      await put(db, "keys", "copy", older);
      await put(db, "data", "copy", { iv, data: await crypto.subtle.encrypt({ name: "AES-GCM", iv }, older, new TextEncoder().encode(JSON.stringify(saved))), at: index.savedAt });
      db.close();
    });
    const before = (await storedCopy(page))!;
    expect([before.format, before.paths]).toEqual(["single", kept]);
    // An offline start shows it, and writes nothing.
    stopHost();
    await page.goto(`${origin}/#/c/${side}`);
    await until(async () => await offlinePage(page), "the one-file page");
    await until(async () => (await transcriptOf(page)).includes("Find a birthday gift for Mia"), "the side chat offline");
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.main}`);
    await until(async () => (await transcriptOf(page)).includes("Book a tee time on Thursday"), "the main chat offline");
    expect((await storedCopy(page))!.format).toBe("single");
    // With the Host: the page opens from the copy and moves it over: every read it had, each on its own, and the single record gone.
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await page.getByTestId("app-menu-button").waitFor();
    await until(async () => { await background(page); return (await storedCopy(page))?.format === "index"; }, "moved over");
    const moved = (await storedCopy(page))!;
    expect([moved.single, moved.missing, moved.orphans]).toEqual([false, [], []]);
    expect(kept.filter(path => !moved.paths.includes(path))).toEqual([]);
    // Version 4 since 2c (the kept files' parts), 5 since step 3, 3a (the changes made without the Host).
    expect(await page.evaluate(async () => (await indexedDB.databases()).find(db => db.name === "ox-offline")?.version)).toBe(5);
    await page.context().close();
  });
}, 150_000);

test("App shell CF-18 (decision 0105, 2b-1) nothing the copy keeps is stored in the clear: no chat's title or text, and no read's path", async () => {
  await offlineFixture(true, async ({ api, open, ids, say }) => {
    const side = ids.sides[1], title = "Quokka lighthouse itinerary", text = "Zephyr marmalade 7731";
    expect((await api(`/api/conversations/${side}`, "PATCH", { title })).status).toBe(200);
    await say(side, text);
    const page = await open(1280, { hash: `#/c/${side}` });
    await page.getByText(text).first().waitFor();
    await page.evaluate(() => { location.hash = "#/feed"; });
    await Bun.sleep(800);
    await background(page);
    // Kept, as the page reads it with its key.
    await until(async () => (await storedCopy(page, text))?.inPlain === true && (await storedCopy(page, title))?.inPlain === true && keeps(await storedCopy(page), "/api/feed"), "the chat kept");
    // Everything the page stored, every store, key and value as bytes and text.
    const dump = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const parts: string[] = [];
      const bytes = (view: Uint8Array) => { parts.push(new TextDecoder("utf-8", { fatal: false }).decode(view), String.fromCharCode(...view)); };
      const write = (value: unknown): void => {
        if (value instanceof ArrayBuffer) bytes(new Uint8Array(value));
        else if (ArrayBuffer.isView(value)) bytes(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
        else if (value instanceof CryptoKey) parts.push(`key ${value.type} ${value.extractable}`);
        else if (value && typeof value === "object") for (const [name, inner] of Object.entries(value)) { parts.push(name); write(inner); }
        else parts.push(String(value));
      };
      const stores = [...db.objectStoreNames];
      let records = 0;
      try {
        for (const store of stores) await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(store), keys = transaction.objectStore(store).getAllKeys(), values = transaction.objectStore(store).getAll();
          transaction.oncomplete = () => { keys.result.forEach((key, at) => { parts.push(String(key)); write(values.result[at]); }); if (store === "entries") records = keys.result.length; resolve(); };
          transaction.onerror = () => reject(transaction.error);
        });
      } finally { db.close(); }
      return { stores: stores.sort(), records, text: parts.join("\n") };
    });
    expect(dump.stores).toEqual(["data", "entries", "files", "keys", "outbox", "parts"]);
    expect(dump.records).toBeGreaterThan(4);
    for (const secret of [title, text, "/api/", "conversations", "feed", "Birthday gift for Mia", "Book a tee time"]) expect([secret, dump.text.includes(secret)]).toEqual([secret, false]);
    await page.context().close();
  });
}, 90_000);

test("App shell CF-19 (decision 0105, 2b-1) every stored read goes with the copy: Clear (the key stays for what's kept next), and the gate off (a waiting message's file stays); with the change feed too (a Host started with the gate off numbers a settings change, so the page hears it); signing out, revoking and a reset delete the whole database (OC-10/11, OC-11b–e)", async () => {
  const prior = process.env.OPENOX_CHANGE_FEED;
  try {
    for (const feed of [false, true]) {
      if (feed) process.env.OPENOX_CHANGE_FEED = "1"; else delete process.env.OPENOX_CHANGE_FEED;
      await offlineFixture(true, async ({ open, ids, stopHost, startHost }) => {
        const kept = async (page: Page) => {
          await until(async () => { await background(page); return ((await storedKeys(page))?.entries ?? 0) > 1 && !!(await storedCopy(page)); }, "a copy");
          expect((await storedKeys(page))!.data).toEqual(["index"]);
        };
        // Clear, in Data controls.
        const page = await open(1280, { hash: `#/c/${ids.main}` });
        await page.getByTestId("app-sidebar-title").waitFor();
        await kept(page);
        // Opened anew, before this page writes anything (2 s after its first read), Data controls has the size from storage.
        await page.evaluate(() => { location.hash = "#/settings/data"; });
        await page.reload();
        await page.getByTestId("data-copy-meta").waitFor();
        await until(async () => /^\d+(\.\d)? (KB|MB) · updated /.test(await page.getByTestId("data-copy-meta").innerText().catch(() => "")), "the size from storage", 1_000);
        await page.getByTestId("data-copy-clear").click();
        await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
        await until(async () => { const now = await storedKeys(page); return !!now && now.entries === 0 && now.data.length === 0; }, "every read cleared");
        expect([(await storedKeys(page))!.keys, await storedCopy(page)]).toEqual([["copy"], null]);
        await page.evaluate(id => { location.hash = `#/c/${id}`; }, ids.sides[0]);
        await page.getByTestId("composer-input").waitFor();
        await kept(page);
        await page.context().close();
        // The gate off, with a message waiting with a file: every read goes, and the file stays for the message.
        const other = await open(1280, { hash: `#/c/${ids.main}` });
        await other.getByTestId("app-sidebar-title").waitFor();
        await kept(other);
        const file = `${Date.now()}-waiting`;
        await other.evaluate(async file => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
          try { await new Promise<void>((resolve, reject) => { const transaction = db.transaction("files", "readwrite"); transaction.objectStore("files").put({ iv: new Uint8Array(12), data: new ArrayBuffer(8), name: "waiting.png", type: "image/png", size: 8, at: Date.now() }, file); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); }); }
          finally { db.close(); }
          localStorage.setItem("ox.queue.cf19", JSON.stringify([{ text: "Waiting", files: [`kept:${file}/waiting.png`] }]));
        }, file);
        process.env.OPENOX_OFFLINE_COPY = "0";
        stopHost();
        // Started again with the gate off. With the change log, the Host's settings say something else as it serves again: a settings change the page
        // catches up with.
        await startHost();
        await until(async () => { const now = await storedKeys(other); return !!now && now.entries === 0 && now.data.length === 0; }, "every read gone with the gate off", 30_000);
        expect([(await storedKeys(other))!.files, await storedCopy(other)]).toEqual([[file], null]);
        await other.context().close();
      });
    }
  } finally { if (prior === undefined) delete process.env.OPENOX_CHANGE_FEED; else process.env.OPENOX_CHANGE_FEED = prior; }
}, 240_000);

// Decision 0107 (0105, step 2, 2b-2a): in the apps, with OPENOX_FULL_COPY, the copy keeps everything a person can open, but what carries a credential.
async function fullCopyFixture(work: (fixture: Fixture) => Promise<void>, { fast = false } = {}) {
  const prior = { full: process.env.OPENOX_FULL_COPY, fast: process.env.OPENOX_FAST_OPEN };
  process.env.OPENOX_FULL_COPY = "1";
  if (fast) process.env.OPENOX_FAST_OPEN = "1"; else delete process.env.OPENOX_FAST_OPEN;
  try { await offlineFixture(true, work); }
  finally {
    if (prior.full === undefined) delete process.env.OPENOX_FULL_COPY; else process.env.OPENOX_FULL_COPY = prior.full;
    if (prior.fast === undefined) delete process.env.OPENOX_FAST_OPEN; else process.env.OPENOX_FAST_OPEN = prior.fast;
  }
}
const chatPath = /^\/api\/conversations\/\d+$/;
/** The page goes to each address in turn, reading what it shows. */
const visit = async (page: Page, hashes: string[], wait = 700) => { for (const hash of hashes) { await page.evaluate(hash => { location.hash = hash; }, hash); await Bun.sleep(wait); } };
/** The agent's panel, its identity tab: SOUL and MEMORY, each with its first line. */
async function identityCards(page: Page) {
  if (!await page.getByTestId("muse-agent").isVisible().catch(() => false)) await page.getByTestId("agent-presence-avatar").click();
  await page.getByTestId("muse-agent-identity").click();
  await page.getByTestId("muse-soul").waitFor();
  return { soul: (await page.getByTestId("muse-soul").innerText()).trim(), memory: (await page.getByTestId("muse-memory").innerText()).trim() };
}

test("App shell CF-21 (decision 0107, 2b-2a) in the app a full copy keeps nothing that carries a credential: no model key, device token, pairing code, saved password or secure-store value, and no read that's never kept", async () => {
  await fullCopyFixture(async ({ api, host, open, ids }) => {
    const secrets = { key: `sk-cf21-${crypto.randomUUID()}`, store: `cf21-store-${crypto.randomUUID()}`, password: `cf21-password-${crypto.randomUUID()}` };
    await host.providers.setKey("openai", secrets.key);
    const { token } = await host.devices.add("CF-21 phone", "browser");
    const { code } = await (await api("/api/devices/pairing", "POST")).json() as { code: string };
    const stored = await api("/api/secrets", "POST", { key: "cf21-store", fields: { token: secrets.store } });
    const saved = await api("/api/passwords", "POST", { id: crypto.randomUUID(), requestId: crypto.randomUUID(), url: "https://example.com/cf21", username: "cf21-user", password: secrets.password });
    expect([stored.status, [200, 201].includes(saved.status)]).toEqual([201, true]);
    const soul = `CF-21 identity line ${crypto.randomUUID()}`, identity = await (await api("/api/identity")).json() as { soul: { revision: string } };
    expect((await api("/api/identity/soul", "PUT", { expectedSourceRevision: identity.soul.revision, text: soul })).status).toBe(200);
    const page = await open(1280, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await identityCards(page);
    await visit(page, ["#/feed", "#/ideas", "#/goals", "#/library", "#/library/spaces", "#/memory", "#/todos", "#/schedules", "#/computer", `#/c/${ids.sides[0]}`,
      ...["general", "browser", "services", "secrets", "permissions", "security", "data", "voice", "help", "legal", "models", "profile", "connections"].map(tab => `#/settings/${tab}`)]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/review") && keeps(copy, "/api/todos") && (await storedCopy(page, soul))?.inPlain === true; }, "the full copy", 30_000);
    // A full copy (the identity with its document, memory, every to-do), with none of the secrets and no read that's never kept.
    for (const secret of [secrets.key, secrets.store, secrets.password, token, code]) expect([secret.slice(0, 10), (await storedCopy(page, secret))!.inPlain]).toEqual([secret.slice(0, 10), false]);
    const never = [/^\/api\/(?:devices|passwords|secrets|data-controls|browser-data)(?:[/?#]|$)/, /^\/api\/settings\/(?:providers|connections)(?:[/?#]|$)/, /^\/api\/connectors\/requests/, /\/changes(?:[/?#]|$)/];
    expect((await storedCopy(page))!.paths.filter(path => never.some(pattern => pattern.test(path)))).toEqual([]);
    await page.context().close();
  });
}, 150_000);

test("App shell CF-22 (decision 0107, 2b-2a) in the app a full copy keeps every chat opened, each with all its messages (0081's limits don't apply), and over a lowered cap the chats read least recently go first; in a browser 0081's limits still apply", async () => {
  await fullCopyFixture(async ({ open, ids }) => {
    const chats = [ids.main, ...ids.sides];
    for (const native of [true, false]) {
      const page = await open(1280, { hash: `#/c/${ids.main}`, native });
      await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ chats: 2, messages: 1, every: 0 })));
      await page.reload();
      await page.getByTestId("app-sidebar-title").waitFor();
      await visit(page, chats.map(id => `#/c/${id}`));
      const last = `/api/conversations/${chats.at(-1)}`;
      await until(async () => { await background(page); return keeps(await storedCopy(page), last); }, "the copy");
      const copy = (await storedCopy(page))!, kept = copy.paths.filter(path => chatPath.test(path));
      if (!native) {
        expect([kept, Object.values(copy.blocks).every(count => count <= 1)]).toEqual([chats.slice(-2).map(id => `/api/conversations/${id}`), true]);
        // Nor what only a full copy keeps.
        await visit(page, ["#/todos"]);
        await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/todos?summary=1") || (await storedCopy(page))!.at > copy.at; }, "written again");
        expect(keeps(await storedCopy(page), "/api/todos")).toBe(false);
        await page.context().close();
        continue;
      }
      expect(kept.sort()).toEqual(chats.map(id => `/api/conversations/${id}`).sort());
      expect(Object.values(copy.blocks).some(count => count > 1)).toBe(true);
      // Over a cap about the newest chat's size (with what isn't a chat), chats go, the least recently read first: those kept are the ones read last.
      const order = chats.map(id => `/api/conversations/${id}`), sizes = order.map(path => copy.records[path]!.bytes);
      const cap = copy.stored - sizes.reduce((sum, size) => sum + size, 0) + sizes.at(-1)! + Math.floor(Math.min(...sizes) / 2);
      await page.evaluate(cap => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ bytes: cap, every: 0 })), cap);
      await visit(page, ["#/feed"]);
      await until(async () => { await background(page); return (await storedCopy(page))!.paths.filter(path => chatPath.test(path)).length < chats.length; }, "over the cap");
      const left = (await storedCopy(page))!.paths.filter(path => chatPath.test(path));
      expect([left.length > 0, left.sort()]).toEqual([true, order.slice(order.length - left.length).sort()]);
      await page.context().close();
    }
  });
}, 150_000);

test("App shell CF-23 (decision 0107, 2b-2a) in the app, with the Host away, what a full copy kept shows its last state: the identity with its document, memory, to-dos and schedules, and none says it's there when the Mac is back", async () => {
  await fullCopyFixture(async ({ api, open, ids, stopHost }) => {
    const soul = `CF-23 identity line ${crypto.randomUUID()}`, memory = `CF-23 memory line ${crypto.randomUUID()}`;
    const identity = await (await api("/api/identity")).json() as { soul: { revision: string } };
    expect((await api("/api/identity/soul", "PUT", { expectedSourceRevision: identity.soul.revision, text: soul })).status).toBe(200);
    const review = await (await api("/api/review")).json() as { memory: { revision: string } };
    expect((await api("/api/review/memory", "PUT", { expectedSourceRevision: review.memory.revision, text: memory })).status).toBe(200);
    const page = await open(1280, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    expect(await identityCards(page)).toEqual({ soul: expect.stringContaining(soul.slice(0, 30)), memory: expect.stringContaining(memory.slice(0, 30)) });
    await visit(page, ["#/todos", "#/schedules", "#/settings/voice"]);
    await page.getByTestId("voice-input-engine").waitFor();
    const engine = (await page.getByTestId("voice-input-engine").innerText()).trim();
    await visit(page, [`#/c/${ids.main}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/review") && keeps(copy, "/api/todos") && keeps(copy, "/api/schedules") && keeps(copy, "/api/voice-input"); }, "the full copy");
    // Opened again (nothing the page itself held), then the Host away: what wasn't read since comes from the copy.
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_000);
    stopHost();
    const cards = await identityCards(page);
    expect([cards.soul.includes(soul.slice(0, 30)), cards.memory.includes(memory.slice(0, 30))]).toEqual([true, true]);
    for (const hash of ["#/todos", "#/schedules"]) {
      await visit(page, [hash], 1_500);
      const text = await page.locator("main").innerText();
      expect([hash, text.includes("when your Mac is back"), await page.locator('[role="alert"]').allInnerTexts()]).toEqual([hash, false, []]);
    }
    // A Settings section a full copy keeps (voice input), not a page's read: from the copy too.
    await visit(page, ["#/settings/voice"]);
    await page.getByTestId("voice-input-engine").waitFor({ timeout: 5_000 });
    expect((await page.getByTestId("voice-input-engine").innerText()).trim()).toBe(engine);
    await page.context().close();
  });
}, 150_000);

test("App shell CF-23b (decision 0107, 2b-2a) in the app without fast opening, what earlier sessions kept stays: a start adds to the copy rather than replacing it; with the gate off, the next write keeps only 0081's reads: what only the full copy kept and the identity's document go, a start's reads and short chats stay", async () => {
  await fullCopyFixture(async ({ api, open, ids, stopHost, startHost }) => {
    const [first, second, third] = ids.sides.map(id => `/api/conversations/${id}`) as [string, string, string];
    const soul = `CF-23b identity line ${crypto.randomUUID()}`, identity = await (await api("/api/identity")).json() as { soul: { revision: string } };
    expect((await api("/api/identity/soul", "PUT", { expectedSourceRevision: identity.soul.revision, text: soul })).status).toBe(200);
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, ["#/todos", `#/c/${ids.sides[1]}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, first) && keeps(copy, second) && keeps(copy, "/api/todos") && (await storedCopy(page, soul))?.inPlain === true; }, "the copy");
    const before = (await storedCopy(page))!;
    // A later start (not opened from the copy) reads one chat: what was kept before stays, and what it reads again keeps its place in storage.
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${ids.sides[2]}`);
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, third) && keeps(copy, first) && keeps(copy, second) && keeps(copy, "/api/todos"); }, "added to", 15_000);
    const after = (await storedCopy(page))!;
    expect([after.missing, after.orphans, after.records["/api/settings"]!.id]).toEqual([[], [], before.records["/api/settings"]!.id]);
    // The gate off (the Host started again without it): what only the full copy kept goes, and the identity without its document; what a start needs and
    // the chats (none longer than 0081 keeps) stay, so the copy still opens.
    process.env.OPENOX_FULL_COPY = "0";
    stopHost();
    await startHost();
    await until(async () => { await background(page); const copy = await storedCopy(page); return !!copy && !keeps(copy, "/api/todos") && (await storedCopy(page, soul))?.inPlain === false; }, "only 0081's", 30_000);
    const off = (await storedCopy(page))!;
    const stays = ["/api/session", "/api/settings", "/api/conversations", "/api/conversations/main", first, second, third];
    expect(stays.map(path => [path, off.paths.includes(path)])).toEqual(stays.map(path => [path, true]));
    await page.context().close();
  });
}, 150_000);

test("App shell CF-23d (decision 0107, 2b-2a) in the app, a start that doesn't open from the copy reads in what's stored and leaves out a chat deleted on another device meanwhile", async () => {
  await fullCopyFixture(async ({ api, open, ids }) => {
    const [first, second] = [ids.sides[0], ids.sides[1]].map(id => `/api/conversations/${id}`) as [string, string];
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, [`#/c/${ids.sides[1]}`, `#/c/${ids.main}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, first) && keeps(copy, second); }, "the copy");
    const url = page.url();
    // Closed; meanwhile the second chat is deleted on another device.
    await page.goto("about:blank");
    expect((await api(`/api/conversations/${ids.sides[1]}`, "DELETE")).status).toBeLessThan(300);
    // The settings answer after the chats list, so the list is in before what's stored is read in, and it isn't read again; the Main chat's id comes later
    // still: what's read in (with the Main chat's id read with the index) is what has to leave the deleted chat out.
    let held = false, heldMain = false, lists = 0;
    await page.route(/\/api\/settings$/, async route => { if (!held && route.request().method() === "GET") { held = true; await Bun.sleep(1_500); } await route.continue().catch(() => {}); });
    await page.route(/\/api\/conversations\/main$/, async route => { if (!heldMain && route.request().method() === "GET") { heldMain = true; await Bun.sleep(3_000); } await route.continue().catch(() => {}); });
    await page.route(/\/api\/conversations$/, async route => { if (route.request().method() === "GET" && lists++ > 0) { await route.abort().catch(() => {}); return; } await route.continue().catch(() => {}); });
    await page.goto(url);
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); const copy = await storedCopy(page); return !!copy && keeps(copy, first) && !keeps(copy, second); }, "the deleted chat gone, the rest kept", 15_000);
    await page.context().close();
  });
}, 90_000);

test("App shell CF-23f (decision 0107, 2b-2a) a workspace reset while the app was closed: its next start (without fast opening) doesn't read the old workspace's copy back in; the first write replaces it", async () => {
  await fullCopyFixture(async ({ api, open, ids }) => {
    const memory = `CF-23f old memory ${crypto.randomUUID()}`, review = await (await api("/api/review")).json() as { memory: { revision: string } };
    expect((await api("/api/review/memory", "PUT", { expectedSourceRevision: review.memory.revision, text: memory })).status).toBe(200);
    const page = await open(1280, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await identityCards(page);
    await visit(page, ["#/todos", `#/c/${ids.main}`]);
    await until(async () => { await background(page); return (await storedCopy(page, memory))?.inPlain === true && keeps(await storedCopy(page), "/api/todos"); }, "the old workspace's copy");
    const url = page.url();
    // Closed; meanwhile the workspace is reset (from another device).
    await page.goto("about:blank");
    let preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    for (const end = Date.now() + 15_000; preparing.status === 409 && Date.now() < end;) {
      await Bun.sleep(500);
      preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    }
    expect(preparing.status).toBe(201);
    const prepared = await preparing.json() as { requestId: string; confirmationId: string; inventory: unknown; profileId: string; epoch: number };
    expect((await api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId, inventory: prepared.inventory,
      profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" })).status).toBe(200);
    // Opened again: the new workspace is kept, and nothing of the old one is read back in.
    await page.goto(url);
    await until(async () => { await background(page); const copy = await storedCopy(page, memory); return !!copy && copy.inPlain === false && !keeps(copy, "/api/todos") && copy.paths.length > 0; }, "the old copy replaced", 20_000);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-23e (decision 0107, 2b-2a) with the run card, a full copy keeps a chat's card with the chat, and never a temporary chat's", async () => {
  const gates = { OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1" };
  const prior = Object.entries(gates).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, gates);
  try {
    await fullCopyFixture(async ({ api, open, ids }) => {
      const temporary = ((await (await api("/api/conversations", "POST", { temporary: true })).json()) as { id: number }).id;
      const page = await open(1280, { hash: `#/c/${ids.sides[0]}`, native: true });
      await page.getByTestId("user-message").first().waitFor();
      const asked: string[] = [];
      page.on("request", request => { const path = new URL(request.url()).pathname; if (path.endsWith("/commands")) asked.push(path); });
      await visit(page, [`#/c/${temporary}`, `#/c/${ids.sides[1]}`], 1_000);
      const card = `/api/conversations/${ids.sides[1]}/commands`;
      await until(async () => { await background(page); return keeps(await storedCopy(page), card); }, "a chat's card");
      // The temporary chat's card was read, and kept nowhere, like its chat.
      expect(asked).toContain(`/api/conversations/${temporary}/commands`);
      const copy = (await storedCopy(page))!;
      expect([keeps(copy, `/api/conversations/${temporary}`), keeps(copy, `/api/conversations/${temporary}/commands`)]).toEqual([false, false]);
      await page.context().close();
    });
  } finally { for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}, 90_000);

test("App shell CF-23c (decision 0107, 2b-2a) a full copy lets go of what it has written once the page no longer holds it: such a chat is read from storage (deleted from it here, so with the Host away it isn't shown)", async () => {
  await fullCopyFixture(async ({ api, open, ids, say, stopHost }) => {
    // Thirty more chats, each with a message (a chat with none isn't listed, so the copy lets it go when the list is read).
    const others: number[] = [];
    for (let i = 0; i < 30; i++) { const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id; await say(id, `Chat ${i}`); others.push(id); }
    const target = `/api/conversations/${ids.sides[0]}`;
    const page = await open(1280, { hash: `#/c/${ids.sides[0]}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ every: 0 })));
    // Thirty more chats: the page keeps thirty, so it lets the first go.
    await visit(page, others.map(id => `#/c/${id}`), 300);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, target) && keeps(copy, `/api/conversations/${others.at(-1)}`); }, "the copy", 20_000);
    // More than 0081's 20 chats.
    expect((await storedCopy(page))!.paths.filter(path => chatPath.test(path)).length).toBeGreaterThan(30);
    await Bun.sleep(500);
    stopHost();
    await page.evaluate(async path => {
      type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const get = <T,>(store: string, key: string) => new Promise<T>((resolve, reject) => { const request = db.transaction(store).objectStore(store).get(key); request.onsuccess = () => resolve(request.result as T); request.onerror = () => reject(request.error); });
      try {
        const key = await get<CryptoKey>("keys", "copy"), box = await get<Sealed>("data", "index");
        const index = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv }, key, box.data))) as { entries: [string, { id: string }][] };
        const id = index.entries.find(([kept]) => kept === path)![1].id;
        await new Promise<void>((resolve, reject) => { const transaction = db.transaction("entries", "readwrite"); transaction.objectStore("entries").delete(id); transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); });
      } finally { db.close(); }
    }, target);
    await visit(page, [`#/c/${ids.sides[0]}`], 300);
    await page.getByTestId("conversation-load-error").waitFor({ timeout: 10_000 });
    expect((await page.locator("main").innerText()).includes("Find a birthday gift for Mia")).toBe(false);
    await page.context().close();
  });
}, 150_000);

// Decision 0107 (0105, step 2, 2b-2b): a browser the Host offers a full copy is asked once; Data controls shows the answer and changes it. The apps don't ask.
test("App shell CF-20 (decision 0107, 2b-2b) a browser is asked once, after the page has opened, whether to keep a full copy: closed unanswered it's asked again (not in an offline start); Keep a full copy keeps everything, Not on this browser 0081's copy; Data controls shows the answer and changes it; the apps never ask", async () => {
  await fullCopyFixture(async ({ open, ids, stopHost, startHost }) => {
    const question = (page: Page) => page.getByTestId("full-copy-question");
    // English, light, phone size: closed without an answer, then (not in an offline start) asked again once live, and kept.
    const page = await open(390, { hash: `#/c/${ids.main}`, serviceWorkers: true, phone: true, asked: true });
    await question(page).waitFor({ timeout: 10_000 });
    expect([(await question(page).innerText()).includes("Keep a full copy on this browser?"), /when your (Mac|computer) can't be reached/.test(await question(page).innerText())]).toEqual([true, true]);
    expect([await page.getByTestId("dialog-action-yes").getAttribute("class"), await page.getByTestId("dialog-cancel").count()]).toEqual([expect.stringContaining("primary"), 0]);
    await shot(page, "cf20-question-390-en");
    await page.keyboard.press("Escape");
    await until(async () => await question(page).count() === 0, "closed");
    // Until it's answered, 0081's copy, and Data controls shows Only what you open.
    await visit(page, ["#/todos", "#/settings/data"]);
    await page.getByTestId("data-copy-mode").waitFor();
    expect([await page.getByTestId("data-copy-mode-yes").locator("input").isChecked(), await page.getByTestId("data-copy-mode-no").locator("input").isChecked()]).toEqual([false, true]);
    await visit(page, [`#/c/${ids.main}`]);
    await background(page);
    await Bun.sleep(2_500);
    await background(page);
    await until(async () => !!(await storedCopy(page)), "a copy");
    expect(keeps(await storedCopy(page), "/api/todos")).toBe(false);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await background(page);
    await until(async () => !!(await storedCopy(page)), "a copy");
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the one-file page");
    await Bun.sleep(2_000);
    expect(await question(page).count()).toBe(0);
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    await question(page).waitFor({ timeout: 10_000 });
    await page.getByTestId("dialog-action-yes").click();
    await visit(page, ["#/todos"]);
    await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/todos"); }, "a full copy");
    // Data controls shows it, and changes it: only what's opened, so the next write keeps 0081's reads.
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-mode").waitFor();
    expect([await page.getByTestId("data-copy-mode-yes").locator("input").isChecked(), await page.getByTestId("data-copy-mode-no").locator("input").isChecked()]).toEqual([true, false]);
    await page.getByTestId("data-copy-mode").scrollIntoViewIfNeeded();
    await shot(page, "cf20-data-controls-390-en");
    await page.getByTestId("data-copy-mode-no").click();
    await visit(page, [`#/c/${ids.main}`]);
    await until(async () => { await background(page); return !keeps(await storedCopy(page), "/api/todos"); }, "only what's opened");
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_500);
    expect(await question(page).count()).toBe(0);
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-mode").waitFor();
    // Signed out (the Host no longer knows this device): nothing is asked while it pairs, and the answer goes with the copy. Paired again on Settings, it isn't
    // asked over it; the next start on a chat asks.
    await page.route("**/api/session", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paired: false, device: null }) }));
    await page.reload();
    await until(async () => await page.evaluate(() => localStorage.getItem("ox.fullCopy")) === null, "the answer forgotten");
    await Bun.sleep(1_500);
    expect(await question(page).count()).toBe(0);
    await page.unroute("**/api/session");
    await page.reload();
    await page.getByTestId("data-copy-mode").waitFor();
    await Bun.sleep(1_500);
    expect(await question(page).count()).toBe(0);
    await visit(page, [`#/c/${ids.main}`]);
    await page.reload();
    await question(page).waitFor({ timeout: 10_000 });
    await page.context().close();
    // Chinese, dark, wide: Not on this browser keeps 0081's copy, and Data controls says so.
    const zh = await open(1280, { hash: `#/c/${ids.main}`, language: "zh", dark: true, asked: true });
    await question(zh).waitFor({ timeout: 10_000 });
    expect((await question(zh).innerText()).includes("在这个浏览器上保存完整副本？")).toBe(true);
    await shot(zh, "cf20-question-1280-zh-dark");
    await zh.getByTestId("dialog-action-no").click();
    await visit(zh, ["#/todos", `#/c/${ids.main}`]);
    await until(async () => { await background(zh); const copy = await storedCopy(zh); return keeps(copy, `/api/conversations/${ids.main}`) && (copy?.at ?? 0) > 0; }, "the copy");
    await Bun.sleep(2_500);
    await background(zh);
    expect(keeps(await storedCopy(zh), "/api/todos")).toBe(false);
    await visit(zh, ["#/settings/data"]);
    await zh.getByTestId("data-copy-mode").waitFor();
    expect(await zh.getByTestId("data-copy-mode-no").locator("input").isChecked()).toBe(true);
    await zh.getByTestId("data-copy-mode").scrollIntoViewIfNeeded();
    await shot(zh, "cf20-data-controls-1280-zh-dark");
    // Clear empties the copy, not the answer: not asked again.
    await zh.getByTestId("data-copy-clear").click();
    await zh.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(zh) === null, "the copy cleared");
    await visit(zh, [`#/c/${ids.main}`]);
    await zh.reload();
    await zh.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_500);
    expect(await question(zh).count()).toBe(0);
    await zh.context().close();
    // In the app: never asked; Data controls says everything is kept.
    const app = await open(390, { hash: `#/c/${ids.main}`, native: true, asked: true });
    await app.getByTestId("user-message").first().waitFor();
    await Bun.sleep(2_000);
    expect(await question(app).count()).toBe(0);
    await visit(app, ["#/settings/data"]);
    await app.getByTestId("data-copy-full").waitFor();
    expect([(await app.getByTestId("data-copy-full").innerText()).trim(), await app.getByTestId("data-copy-mode").count()]).toEqual(["Everything you can open is kept on this iPhone, encrypted.", 0]);
    await shot(app, "cf20-data-controls-app-390");
    await app.context().close();
  });
}, 180_000);

test("App shell CF-20b (decision 0107, 2b-2b) opening from the copy a browser is asked only once the Host has said it's paired (never over pairing); pairing closes a question left open, unanswered; a browser that can't keep a copy isn't asked, nor offered the choice", async () => {
  await fullCopyFixture(async ({ open, ids, stopHost, startHost }) => {
    const question = (page: Page) => page.getByTestId("full-copy-question");
    const unpaired = (route: import("../../../../../apps/linux/node_modules/playwright-core").Route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ paired: false, device: null }) });
    const page = await open(1280, { hash: `#/c/${ids.main}`, asked: true });
    await question(page).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await keptChat(page, ids.main, { hold: false });
    // Opening from the copy, the Host's session answers late: the copy shows without the question, which comes once the Host has answered.
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/session", async route => { await held; await route.continue().catch(() => {}); });
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(2_000);
    expect(await question(page).count()).toBe(0);
    release();
    await question(page).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await page.unroute("**/api/session");
    // Opening from the copy of a device no longer paired: pairing, with no question over it.
    await page.route("**/api/session", unpaired);
    await page.reload();
    await page.getByTestId("pair-code").waitFor({ timeout: 15_000 });
    await Bun.sleep(1_500);
    expect(await question(page).count()).toBe(0);
    await page.unroute("**/api/session");
    // Asked on a live start, and signed out while the question is open: pairing closes it, unanswered.
    await page.reload();
    await question(page).waitFor({ timeout: 10_000 });
    await page.route("**/api/session", unpaired);
    stopHost();
    await startHost();
    await page.getByTestId("pair-code").waitFor({ timeout: 30_000 });
    expect([await question(page).count(), await page.evaluate(() => localStorage.getItem("ox.fullCopy"))]).toEqual([0, null]);
    await page.context().close();
    // A browser that can't keep a copy (not a secure context: a plain-HTTP address other than this machine's): not asked, and Data controls has no choice.
    const plain = await open(390, { hash: `#/c/${ids.main}`, phone: true, asked: true });
    await plain.addInitScript(() => Object.defineProperty(window, "isSecureContext", { value: false }));
    await plain.reload();
    await plain.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_500);
    expect(await question(plain).count()).toBe(0);
    await visit(plain, ["#/settings/data"]);
    await plain.getByTestId("data-device-copy").waitFor();
    expect(await plain.getByTestId("data-copy-mode").count()).toBe(0);
    await plain.context().close();
    // Without the Host's full copy (its gate read with each settings answer): nothing asked, and no choice in Data controls.
    delete process.env.OPENOX_FULL_COPY;
    const off = await open(1280, { hash: `#/c/${ids.main}`, asked: true });
    await off.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_500);
    expect(await off.getByTestId("full-copy-question").count()).toBe(0);
    await visit(off, ["#/settings/data"]);
    await off.getByTestId("data-device-copy").waitFor();
    expect(await off.getByTestId("data-copy-mode").count()).toBe(0);
    process.env.OPENOX_FULL_COPY = "1";
    await off.context().close();
  }, { fast: true });
}, 180_000);

test("App shell CF-20c (decision 0107, 2b-2b) two tabs of a browser keeping a full copy: answered in one, it keeps one at once and the other follows; each adds to the copy what the other wrote, in turn or at once, after Clear too; of two answers to a read the newer stays, either way; a chat deleted on the Host goes at the next write", async () => {
  await fullCopyFixture(async ({ open, ids, origin, api, say }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, asked: true });
    await page.getByTestId("full-copy-question").waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    const other = await page.context().newPage();
    await other.goto(`${origin}/#/c/${ids.main}`);
    await other.getByTestId("full-copy-question").waitFor({ timeout: 10_000 });
    await other.keyboard.press("Escape");
    // Answered in one tab, it keeps a full copy at once, and the other tab follows (neither brought back into view, which reads the settings again).
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-mode-yes").click();
    await visit(page, ["#/memory"]);
    await visit(other, ["#/todos"]);
    await hide(page);
    await until(async () => keeps(await storedCopy(page), "/api/review"), "this tab's full copy, at once");
    await hide(other);
    await until(async () => keeps(await storedCopy(other), "/api/todos"), "the other tab's, following");
    await Promise.all([show(page), show(other)]);
    // Each adds to the copy: what one wrote stays when the other writes what it read since.
    await visit(page, [`#/c/${ids.sides[0]}`]);
    await until(async () => { await background(page); return keeps(await storedCopy(page), `/api/conversations/${ids.sides[0]}`); }, "this tab's chat");
    await visit(other, [`#/c/${ids.sides[1]}`]);
    await until(async () => { await background(other); return keeps(await storedCopy(other), `/api/conversations/${ids.sides[1]}`); }, "the other tab's chat");
    const both = await storedCopy(page);
    expect([keeps(both, "/api/review"), keeps(both, "/api/todos"), keeps(both, `/api/conversations/${ids.sides[0]}`), both?.missing, both?.orphans]).toEqual([true, true, true, [], []]);
    // Of two answers to a read the newer stays. This tab reads a chat (not written yet), it changes on the Host and the other tab reads it again and writes;
    // this tab's write keeps the other's answer.
    const blocks = async (id: number) => (await storedCopy(page))?.blocks[`/api/conversations/${id}`] ?? 0;
    const before = await blocks(ids.sides[1]);
    await visit(page, [`#/c/${ids.sides[1]}`, "#/feed"]);
    await say(ids.sides[1], "One more thing");
    await visit(other, ["#/ideas", `#/c/${ids.sides[1]}`]);
    await until(async () => { await background(other); return await blocks(ids.sides[1]) > before; }, "the other tab's newer answer");
    await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/feed"); }, "this tab's write");
    expect(await blocks(ids.sides[1])).toBeGreaterThan(before);
    // And the other way round: this tab writes its older answer after the other tab read a newer one; the other tab's write keeps its own.
    const mark = async (id: number) => (await storedCopy(page))?.records[`/api/conversations/${id}`]?.mark;
    const [before0, mark0] = [await blocks(ids.sides[0]), await mark(ids.sides[0])];
    await visit(page, [`#/c/${ids.sides[0]}`, "#/goals"]);
    await say(ids.sides[0], "And another");
    await visit(other, [`#/c/${ids.sides[0]}`]);
    await hide(page);
    await until(async () => await mark(ids.sides[0]) !== mark0, "this tab's older answer written");
    expect(await blocks(ids.sides[0])).toBe(before0);
    await hide(other);
    await until(async () => await blocks(ids.sides[0]) > before0, "the other tab's newer answer kept");
    await Promise.all([show(page), show(other)]);
    // After Clear (from either tab), each still adds what the other wrote (neither has read the settings again since).
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await storedCopy(page) === null, "the copy cleared");
    await visit(other, ["#/todos"]);
    await hide(other);
    await until(async () => keeps(await storedCopy(other), "/api/todos"), "the other tab's read after Clear");
    await visit(page, [`#/c/${ids.sides[0]}`]);
    await hide(page);
    await until(async () => keeps(await storedCopy(page), `/api/conversations/${ids.sides[0]}`), "this tab's read after Clear");
    expect(keeps(await storedCopy(page), "/api/todos")).toBe(true);
    await Promise.all([show(page), show(other)]);
    // Both writing at once: they take turns, and what each read is kept.
    await visit(page, [`#/c/${ids.sides[2]}`]);
    await visit(other, ["#/library"]);
    await Promise.all([background(page), background(other)]);
    await until(async () => { const copy = await storedCopy(page); return keeps(copy, `/api/conversations/${ids.sides[2]}`) && keeps(copy, "/api/spaces"); }, "both tabs' reads");
    const now = await storedCopy(page);
    expect([now?.missing, now?.orphans]).toEqual([[], []]);
    await other.close();
    // A chat this tab wrote, deleted on the Host: gone at this tab's next write (what it let go of isn't added back as another tab's).
    await visit(page, [`#/c/${ids.main}`]);
    expect((await api(`/api/conversations/${ids.sides[2]}`, "DELETE")).status).toBeLessThan(300);
    await until(async () => !(await page.locator('[data-testid="app-section-side"] .row-title').allInnerTexts()).includes("Big Sur weekend"), "the list without it");
    const at = (await storedCopy(page))?.at;
    await hide(page);
    await until(async () => (await storedCopy(page))?.at !== at, "this tab's next write");
    expect(keeps(await storedCopy(page), `/api/conversations/${ids.sides[2]}`)).toBe(false);
    await page.context().close();
  });
}, 240_000);

// Decision 0105 (step 2, 2b-3a): a full copy kept current with the change log.
async function keptCurrentFixture(work: (fixture: Fixture) => Promise<void>, { fast = false } = {}) {
  const prior = process.env.OPENOX_CHANGE_FEED;
  process.env.OPENOX_CHANGE_FEED = "1";
  try { await fullCopyFixture(work, { fast }); }
  finally { if (prior === undefined) delete process.env.OPENOX_CHANGE_FEED; else process.env.OPENOX_CHANGE_FEED = prior; }
}
/** `work` with these gates set, whatever the environment says. */
async function gatesOn(gates: Record<string, string>, work: () => Promise<void>) {
  const prior = Object.keys(gates).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, gates);
  try { await work(); }
  finally { for (const [name, value] of prior) if (value === undefined) delete process.env[name]; else process.env[name] = value; }
}
/** `work` with these gates off, whatever the environment says (a regression runs with the owner's gates on). */
async function gatesOff(names: string[], work: () => Promise<void>) {
  const prior = names.map(name => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  try { await work(); }
  finally { for (const [name, value] of prior) if (value === undefined) delete process.env[name]; else process.env[name] = value; }
}
const chatRead = (id: number) => `/api/conversations/${id}`;
/** The page's GET reads from now on (path and query), other than its stream. */
const readsOf = (page: Page) => {
  const reads: string[] = [];
  page.on("request", request => { const url = new URL(request.url()); if (request.method() === "GET" && url.pathname.startsWith("/api/") && url.pathname !== "/api/events") reads.push(url.pathname + url.search); });
  return reads;
};

test("App shell CF-24b (decision 0105, 2b-3a) with a full copy and the change log, what changes on the Host is read again into the copy in the background, shown or not: a message in a kept chat that isn't open, a memory edit in Settings; a kept chat deleted on the Host leaves it; a kept chat that didn't change isn't read again", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, [...ids.sides.map(id => `#/c/${id}`), "#/memory", `#/c/${ids.main}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return !!copy && ids.sides.every(id => keeps(copy, chatRead(id))) && keeps(copy, "/api/review"); }, "the copy");
    const before = (await storedCopy(page))!.blocks[chatRead(ids.sides[0]!)] ?? 0;
    await Bun.sleep(1_500);
    const reads = readsOf(page);
    await say(ids.sides[0]!, "CF-24b: a change elsewhere");
    expect((await api("/api/settings/memory", "PUT", { text: "CF-24b: memory edited on the computer" })).status).toBe(200);
    expect((await api(chatRead(ids.sides[2]!), "DELETE")).status).toBeLessThan(300);
    await until(async () => { await background(page); const copy = await storedCopy(page, "CF-24b: memory edited on the computer");
      return (copy?.blocks[chatRead(ids.sides[0]!)] ?? 0) > before && copy?.inPlain === true && !keeps(copy, chatRead(ids.sides[2]!)); }, "the copy current", 20_000);
    expect([reads.includes(chatRead(ids.sides[0]!)), reads.includes(chatRead(ids.sides[1]!))]).toEqual([true, false]);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-24c (decision 0105, 2b-3a) a kept read begun before a change and ending after it is still old, and read again; an answer from before the one kept doesn't replace it", async () => {
  await keptCurrentFixture(async ({ open, ids, api, host }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, ["#/goals", `#/c/${ids.main}`]);
    await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/goals"); }, "the goals kept");
    const stale = await (await api("/api/goals")).json();
    // The next read of the goals (the copy's own, in the background: they aren't shown) is held, and answers what they were before the change.
    let release!: () => void, asked = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/goals", async route => {
      if (asked || route.request().method() !== "GET") return route.continue();
      asked = true;
      await held;
      await route.fulfill({ json: stale });
    });
    host.emit({ type: "goals" });
    await until(async () => asked, "the copy reading the goals again", 15_000);
    expect((await api("/api/goals", "POST", { title: "CF-24c: a goal set meanwhile", outcome: "Read again" })).status).toBe(201);
    await Bun.sleep(500);
    release();
    await until(async () => { await background(page); return (await storedCopy(page, "CF-24c: a goal set meanwhile"))?.found.includes("/api/goals") === true; }, "the goals read again", 20_000);
    await page.unroute("**/api/goals");
    // A read the page began for the screen before a change, which ends after the copy has read the newer answer (the page left meanwhile, so nothing reads
    // it again after), doesn't replace it.
    const before = await (await api("/api/goals")).json();
    let releaseOld!: () => void, askedOld = false;
    const heldOld = new Promise<void>(resolve => { releaseOld = resolve; });
    await page.route("**/api/goals", async route => {
      if (askedOld || route.request().method() !== "GET") return route.continue();
      askedOld = true;
      await heldOld;
      await route.fulfill({ json: before });
    });
    await visit(page, ["#/goals"]);
    await until(async () => askedOld, "the page reading the goals", 15_000);
    await visit(page, [`#/c/${ids.main}`]);
    expect((await api("/api/goals", "POST", { title: "CF-24c: a second goal", outcome: "Kept" })).status).toBe(201);
    await until(async () => { await background(page); return (await storedCopy(page, "CF-24c: a second goal"))?.found.includes("/api/goals") === true; }, "the newer answer kept", 20_000);
    releaseOld();
    await Bun.sleep(1_500);
    await background(page);
    await Bun.sleep(2_500);
    await background(page);
    expect((await storedCopy(page, "CF-24c: a second goal"))?.found).toContain("/api/goals");
    await page.context().close();
  });
}, 120_000);

test("App shell CF-24d (decision 0105, 2b-3a) without a full copy (a browser that said no) the change log reads again only what's shown, as before: a kept chat changed elsewhere isn't read in the background", async () => {
  await keptCurrentFixture(async ({ open, ids, say }) => {
    const page = await open(390, { hash: `#/c/${ids.main}` });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, [`#/c/${ids.sides[0]}`, `#/c/${ids.main}`]);
    await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(ids.sides[0]!)); }, "the copy");
    await Bun.sleep(1_500);
    const reads = readsOf(page);
    await say(ids.sides[0]!, "CF-24d: a change elsewhere");
    await Bun.sleep(5_000);
    expect(reads.filter(path => path === chatRead(ids.sides[0]!))).toEqual([]);
    await page.context().close();
  });
}, 90_000);

test("App shell CF-24 (decision 0105, 2b-3a) opening from a full copy with the change log, the copy catches up by difference: what changed while the page was closed (a chat not open, memory) is read again, and a kept read that didn't change since isn't", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    // A change to a chat the page reads after it: its kept read is current for it.
    await say(ids.sides[1]!, "CF-24: changed before it was read");
    await visit(page, [`#/c/${ids.sides[0]}`, `#/c/${ids.sides[1]}`, "#/memory", `#/c/${ids.main}`]);
    await keptChat(page, ids.main, { hold: false });
    await until(async () => { await background(page); const copy = await storedCopy(page); return !!copy && keeps(copy, chatRead(ids.sides[0]!)) && keeps(copy, chatRead(ids.sides[1]!)) && keeps(copy, "/api/review"); }, "the copy");
    const kept = (await storedCopy(page))!, before = kept.blocks[chatRead(ids.sides[0]!)] ?? 0, number = kept.numbers[chatRead(ids.sides[1]!)], url = page.url();
    expect(number).toEqual(expect.any(Number));
    await page.goto("about:blank");
    await say(ids.sides[0]!, "CF-24: changed while the page was closed");
    expect((await api("/api/settings/memory", "PUT", { text: "CF-24: memory edited while the page was closed" })).status).toBe(200);
    const reads = readsOf(page);
    await page.goto(url);
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); const copy = await storedCopy(page, "CF-24: memory edited while the page was closed");
      return (copy?.blocks[chatRead(ids.sides[0]!)] ?? 0) > before && copy?.inPlain === true; }, "what changed read again", 20_000);
    // Not read again: the kept chat that didn't change, though a change to it came before it was read (the page reads again only what it shows); its
    // number moves on, so the next catch-up asks from there.
    expect(reads.filter(path => path === chatRead(ids.sides[1]!))).toEqual([]);
    await until(async () => { await background(page); return ((await storedCopy(page))?.numbers[chatRead(ids.sides[1]!)] ?? 0) > number!; }, "its number moved on");
    await page.context().close();
  }, { fast: true });
}, 150_000);

test("App shell CF-24e (decision 0105, 2b-3a) a kept chat that keeps changing isn't read again into the copy until its changes have stopped for 2 s, and doesn't hold up another changed once meanwhile", async () => {
  await keptCurrentFixture(async ({ open, ids, host }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true });
    await page.getByTestId("user-message").first().waitFor();
    await visit(page, [`#/c/${ids.sides[0]}`, `#/c/${ids.sides[1]}`, `#/c/${ids.main}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, chatRead(ids.sides[0]!)) && keeps(copy, chatRead(ids.sides[1]!)); }, "the copy");
    await Bun.sleep(1_500);
    const reads = readsOf(page), count = (id: number) => reads.filter(path => path === chatRead(id)).length;
    // One chat changes once; the other every 300 ms for about 5 s.
    host.emit({ type: "conversation", id: ids.sides[0] });
    for (let turn = 0; turn < 16; turn++) { host.emit({ type: "conversation", id: ids.sides[1] }); await Bun.sleep(300); }
    const during = [count(ids.sides[0]!), count(ids.sides[1]!)];
    await until(async () => count(ids.sides[1]!) > 0, "the changing chat read once it settled", 8_000);
    await Bun.sleep(2_500);
    expect([during, count(ids.sides[1]!)]).toEqual([[1, 0], 1]);
    await page.context().close();
  });
}, 90_000);

test("App shell CF-24f (decision 0105, 2b-3a) a kept read the Host itself can't answer (a 503 while it's reachable) fails, loses its number and doesn't stop the copy reading the others again", async () => {
  await keptCurrentFixture(async ({ open, ids, host }) => {
    const page = await open(390, { hash: "#/memory", native: true });
    await page.getByTestId("app-sidebar-title").or(page.getByTestId("composer-input")).first().waitFor().catch(() => {});
    await Bun.sleep(1_000);
    await visit(page, [`#/c/${ids.sides[0]}`, `#/c/${ids.sides[1]}`, `#/c/${ids.main}`]);
    await until(async () => { await background(page); const copy = await storedCopy(page);
      return keeps(copy, "/api/review") && keeps(copy, chatRead(ids.sides[0]!)) && keeps(copy, chatRead(ids.sides[1]!)); }, "the copy");
    await Bun.sleep(1_500);
    // Memory, read first (so its number is the oldest, and it's read again first), answers the Host's own 503.
    await page.route("**/api/review", route => route.request().method() === "GET" ? route.fulfill({ status: 503, json: { error: "Memory is unavailable on this Host." } }) : route.continue());
    const reads = readsOf(page);
    host.emit({ type: "review" });
    host.emit({ type: "conversation", id: ids.sides[0] });
    host.emit({ type: "conversation", id: ids.sides[1] });
    await until(async () => reads.includes(chatRead(ids.sides[0]!)) && reads.includes(chatRead(ids.sides[1]!)), "both chats read again", 10_000);
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/review") && copy?.numbers["/api/review"] === undefined; }, "memory without a number", 10_000);
    await page.context().close();
  });
}, 90_000);

test("App shell CF-24g (decision 0107, point 2, from the OE-16 journey) with a full copy and the change log, Activity's updates are kept and kept current: an update arriving and one read on another device are read again into the copy in the background; with the Host away Activity shows them from the copy, the one read elsewhere as read; what opens an update's details (which marks it read) is greyed and says why when tapped, and nothing is asked of the Host; an update from a chat opens it. A browser that keeps only what's opened says its updates are there when the Mac is back. A device that fills has them though it never opened Activity: on a Host without the proactive agent, whose pages don't read them for their alerts, filling reads them in, and Activity shows them from the copy with the Host away", async () => {
  await keptCurrentFixture(async ({ host, api, ids, open, stopHost, startHost }) => {
    type Notice = { id: string; tag: string; targetUrl: string; readAt: string | null };
    const notices = async () => ((await (await api("/api/notifications")).json()) as { notifications: Notice[] }).notifications;
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true }), other = await open(390, { hash: `#/c/${ids.main}` });
    // Activity read once on each with the Host there.
    for (const each of [page, other]) {
      await each.getByTestId("user-message").first().waitFor();
      await each.getByTestId("agent-presence-avatar").click();
      await each.getByTestId("muse-attention-list").waitFor();
      await each.keyboard.press("Escape");
      await each.getByTestId("muse-agent").waitFor({ state: "detached" });
    }
    await until(async () => { await background(page); await background(other); const [mine, theirs] = [await storedCopy(page), await storedCopy(other)];
      return !!mine?.paths.includes("/api/notifications") && keeps(theirs, "/api/schedules"); }, "the copies");
    expect((await storedCopy(other))!.paths.includes("/api/notifications")).toBe(false);
    const fromMain = (await notices()).find(notice => notice.targetUrl === `/#/c/${ids.main}`)!;
    const gift = (await notices()).find(notice => notice.targetUrl === `/#/c/${ids.sides[0]}` && notice.readAt === null)!;
    expect([fromMain !== undefined, gift !== undefined]).toEqual([true, true]);
    // In the background (hidden, as the app is: in view, the proactive page reads its updates for its alerts itself), one update is read on another device and
    // a reminder goes off (changed through its route, so the Host looks again): the copy reads its updates again by itself.
    await hide(page);
    await Bun.sleep(1_500);
    const reads = readsOf(page), title = `CF-24g water the plants ${crypto.randomUUID().slice(0, 8)}`;
    expect((await api(`/api/notifications/${gift.id}/read`, "PUT", {})).status).toBe(200);
    const todo = (await host.profile.todos.create({ title, dueAt: new Date(Date.now() - 60_000).toISOString(), timeZone: "UTC" }, crypto.randomUUID())).todo;
    expect((await api(`/api/todos/${todo.id}`, "PATCH", { notes: "Water them well.", expectedRevision: todo.revision })).status).toBe(200);
    await until(async () => (await notices()).some(notice => notice.tag === `todo-${todo.id}`), "the reminder gone off", 15_000);
    const reminder = (await notices()).find(notice => notice.tag === `todo-${todo.id}`)!;
    // Hidden still, the page writes what it has (a hidden page writes at once).
    await until(async () => { await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      return !!(await storedCopy(page, title))?.found.includes("/api/notifications"); }, "the copy current in the background", 20_000);
    expect([reads.includes("/api/notifications"), await page.evaluate(() => document.visibilityState)]).toEqual([true, "hidden"]);
    await show(page);
    stopHost();
    await until(async () => await hostAwayNow(page) && await hostAwayNow(other), "the Host away", 20_000);
    const asked: string[] = [];
    page.on("request", request => { const path = new URL(request.url()).pathname; if (path.startsWith("/api/notifications/")) asked.push(`${request.method()} ${path}`); });
    // Away, in another chat (the sheet opens over a chat): Activity from the copy, the reminder unread, the update read elsewhere read.
    await visit(page, [`#/c/${ids.sides[1]}`]);
    await page.getByTestId("agent-presence-avatar").click();
    await page.getByTestId(`muse-attention-${reminder.id}`).waitFor();
    const unread = (notice: Notice, on = page) => on.getByTestId(`muse-attention-${notice.id}`).locator(".dot.unread").count();
    expect([await page.getByTestId("muse-attention-away").count(), await page.getByTestId("muse-agent-error").count(), await page.getByTestId(`muse-attention-${gift.id}`).count(),
      await unread(reminder), await unread(gift)]).toEqual([0, 0, 1, 1, 0]);
    // Its details (which would mark it read) wait for the Mac: greyed, and a tap, on them or on the update that opens them, says why.
    const details = page.getByTestId(`muse-attention-detail-${reminder.id}`);
    expect(Number(await details.evaluate(button => getComputedStyle(button).opacity))).toBeLessThan(0.5);
    const said = page.getByTestId("toast-info").filter({ hasText: /Can't do that right now: your (Mac|computer) can't be reached\./ });
    await details.click();
    await said.waitFor();
    // Gone before the next tap, which would otherwise only keep it longer.
    await said.waitFor({ state: "hidden", timeout: 10_000 });
    await page.getByTestId(`muse-attention-open-${reminder.id}`).click();
    await said.waitFor();
    expect([await page.getByTestId("muse-notice-detail").count(), asked, await unread(reminder)]).toEqual([0, [], 1]);
    await shot(page, "cf24g-activity-away-390");
    // An update from a chat opens it, from the copy.
    await page.getByTestId(`muse-attention-open-${fromMain.id}`).click();
    await page.waitForFunction(id => location.hash === `#/c/${id}` || location.hash === "#/main", ids.main);
    await page.getByTestId("user-message").filter({ hasText: "Book a tee time" }).first().waitFor({ timeout: 5_000 });
    // A browser that keeps only what's opened: its updates are there when the Mac is back.
    await other.getByTestId("agent-presence-avatar").click();
    await other.getByTestId("muse-attention-away").waitFor();
    expect([await other.getByTestId("muse-attention-list").count(), await other.getByTestId("muse-agent-error").count()]).toEqual([0, 0]);
    await other.context().close();
    await page.context().close();
    // A device that fills (the iPhone app on Wi-Fi) and never opened Activity. With the proactive agent every page in view reads the updates itself, for its
    // alerts (so CF-28 has them either way); without it, only filling reads them in.
    await startHost();
    await gatesOff(["OPENOX_PROACTIVE_AGENT"], async () => {
      const filling = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: true } });
      await filling.getByTestId("user-message").first().waitFor();
      expect(await filling.evaluate(() => document.documentElement.hasAttribute("data-proactive"))).toBe(false);
      await until(async () => { await background(filling); return !!(await storedCopy(filling))?.paths.includes("/api/notifications"); }, "the updates read in", 30_000);
      stopHost();
      await until(async () => await hostAwayNow(filling), "the Host away again", 20_000);
      await filling.getByTestId("agent-presence-avatar").click();
      await filling.getByTestId(`muse-attention-${reminder.id}`).waitFor();
      expect([await filling.getByTestId("muse-attention-away").count(), await filling.getByTestId("muse-agent-error").count(),
        await filling.getByTestId(`muse-attention-${gift.id}`).count(), await unread(reminder, filling), await unread(gift, filling)]).toEqual([0, 0, 1, 1, 0]);
      await filling.context().close();
    });
  });
}, 180_000);

// Decision 0105 (step 2, 2b-3b): a full copy is filled with what wasn't read here yet, where the device fills.
/** Chats made on the Host (each with a message), never opened on the page. */
async function chatsMade(api: Fixture["api"], say: Fixture["say"], count: number, label: string) {
  const made: number[] = [];
  for (let n = 1; n <= count; n++) {
    const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(id, `${label} chat ${n}`);
    made.push(id);
  }
  return made;
}
/** The pages filling reads in, where the Host answers them (one it doesn't answer isn't kept). */
async function fillablePages(api: Fixture["api"]) {
  const answered: string[] = [];
  for (const path of ["/api/review", "/api/todos", "/api/watches", "/api/schedules", "/api/goals", "/api/feed?limit=60&includeHidden=false", "/api/ideas?limit=60&includeHidden=false",
    "/api/skills", "/api/connectors", "/api/settings/models", "/api/settings/usage?period=week", "/api/voice-input", "/api/notifications"]) if ((await api(path)).status === 200) answered.push(path);
  return answered;
}
/** Every page read filling makes (app.ts), whether or not the Host answers it here. */
const fillOrder = ["/api/review", "/api/review?summary=1", "/api/identity", "/api/todos", "/api/todos?summary=1", "/api/watches", "/api/watches?summary=1", "/api/schedules",
  "/api/schedules?summary=1", "/api/goals", "/api/feed?limit=60&includeHidden=false", "/api/ideas?limit=60&includeHidden=false", "/api/skills", "/api/connectors",
  "/api/settings/models", "/api/settings/usage?period=week", "/api/settings/usage?period=all", "/api/settings/usage?period=today", "/api/voice-input", "/api/media/voices", "/api/run-limit",
  "/api/notifications"];
/** What the app's `network()` answers from now on, and how often the page has asked. */
const network = (page: Page, now: { fill: boolean; network?: string }) => page.evaluate(now => { Object.assign((window as unknown as { __network: object }).__network, now); }, now);
const asks = (page: Page) => page.evaluate(() => (window as unknown as { __network: { asks: number } }).__network.asks);

test("App shell CF-28/28b (decision 0105, 2b-3b) in the iPhone app with a full copy and the change log, what wasn't read here (every chat, the pages) is read into the copy while the app says it fills, never more than two at once; nothing while it says not, and filling stops when its answer changes; then, the Host away, each opens from the copy", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say, stopHost }) => {
    const made = await chatsMade(api, say, 6, "CF-28"), chats = [...ids.sides, ...made], pages = await fillablePages(api);
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: false, network: "cellular" } });
    const reads = readsOf(page), filled = () => chats.filter(id => reads.includes(chatRead(id))).length;
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ again: 400 })));
    await page.getByTestId("user-message").first().waitFor();
    // On cellular: asked, and asked again; nothing read in.
    await until(async () => await asks(page) > 1, "the app asked, and again", 15_000);
    expect(filled()).toBe(0);
    // On Wi-Fi, with each chat's read held a moment to show how many go at once. The answer changes (Low Data Mode) once two are in: at most the pair already
    // asked for follows.
    let flying = 0, most = 0;
    const chatRoute = (url: URL) => chatPath.test(url.pathname);
    const counting = async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      flying++; most = Math.max(most, flying);
      await Bun.sleep(300);
      await route.continue().catch(() => {});
      flying--;
    };
    await page.route(chatRoute, counting);
    await network(page, { fill: true, network: "wifi" });
    await until(async () => filled() >= 2, "filling begun", 15_000);
    await network(page, { fill: false });
    const stopped = filled();
    await Bun.sleep(3_000);
    expect([filled() <= stopped + 2, filled() < chats.length]).toEqual([true, true]);
    // Wi-Fi again: every chat and page.
    await network(page, { fill: true });
    // Activity's updates among them (decision 0107, point 2): the list itself, not only its count.
    await until(async () => { await background(page); const copy = await storedCopy(page); return chats.every(id => keeps(copy, chatRead(id)))
      && pages.every(path => path === "/api/notifications" ? !!copy?.paths.includes(path) : keeps(copy, path)); }, "everything read in", 60_000);
    expect(most).toBeLessThanOrEqual(2);
    // Filling ends: nothing it read (or failed to) is read again by it.
    const done = reads.length;
    await Bun.sleep(3_000);
    expect(reads.slice(done).filter(path => chats.some(id => path === chatRead(id)) || fillOrder.includes(path))).toEqual([]);
    await page.unroute(chatRoute, counting);
    // CF-28b: opened again (nothing held in the page), the Host away: each chat never opened here, and each page, from the copy.
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_000);
    stopHost();
    for (const [index, id] of made.entries()) {
      await visit(page, [`#/c/${id}`], 1_000);
      await page.getByTestId("user-message").filter({ hasText: `CF-28 chat ${index + 1}` }).first().waitFor({ timeout: 5_000 });
    }
    for (const hash of ["#/memory", "#/todos", "#/goals", "#/feed", "#/ideas", "#/schedules"]) {
      await visit(page, [hash], 1_500);
      const text = await page.locator("main").innerText();
      // An alert that says something (the pages keep hidden, empty ones for their editors).
      const alerts = (await page.locator('[role="alert"]').allInnerTexts()).filter(said => said.trim());
      expect([hash, text.includes("when your Mac is back"), alerts]).toEqual([hash, false, []]);
    }
    await page.context().close();
  });
}, 240_000);

test("App shell CF-28c (decision 0105, 2b-3b) a computer's browser that keeps everything and the Mac app fill the copy; a phone's browser and the Host's own computer don't; filling stops at 80% of a lowered cap, keeping what was read", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const made = await chatsMade(api, say, 3, "CF-28c"), chats = [...ids.sides, ...made];
    const cases = [["a computer's browser", 1280, { phone: true, answer: "yes" }, true], ["the Mac app", 1280, { phone: true, mac: true }, true],
      ["a phone's browser", 390, { phone: true, answer: "yes" }, false], ["the Host's own computer", 1280, { answer: "yes" }, false]] as const;
    for (const [what, width, options, fills] of cases) {
      const page = await open(width, { hash: `#/c/${ids.main}`, ...options });
      await page.getByTestId("user-message").first().waitFor();
      if (fills) await until(async () => { await background(page); const copy = await storedCopy(page); return chats.every(id => keeps(copy, chatRead(id))); }, `${what} filled`, 40_000);
      else {
        await Bun.sleep(8_000);
        await until(async () => { await background(page); return !!(await storedCopy(page)); }, `${what}'s copy`);
        const copy = await storedCopy(page);
        expect([what, chats.filter(id => keeps(copy, chatRead(id)))]).toEqual([what, []]);
      }
      await page.context().close();
    }
    // A computer's browser that said no, then yes in another tab: it fills without its stream connecting again.
    {
      const page = await open(1280, { hash: `#/c/${ids.main}`, phone: true });
      await page.getByTestId("user-message").first().waitFor();
      await Bun.sleep(4_000);
      const other = await page.context().newPage();
      await other.goto("about:blank");
      await other.goto(page.url().replace(/#.*$/, "#/settings/data"));
      await other.evaluate(() => localStorage.setItem("ox.fullCopy", "yes"));
      await until(async () => { await background(page); const copy = await storedCopy(page); return chats.every(id => keeps(copy, chatRead(id))); }, "filled once answered yes", 40_000);
      await page.context().close();
    }
    // A lowered cap: filling stops at 80% of it, and what was read stays (nothing over the cap goes). A long Main chat makes the 20% left over the cap hold the
    // pair of chats filling may read past the line.
    await say(ids.main, "Long reply 9 x600");
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: false } });
    const reads = readsOf(page);
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the start's copy");
    await Bun.sleep(1_000);
    await background(page);
    const start = (await storedCopy(page))!, cap = Math.round((start.stored + 1_500) / 0.8);
    await page.evaluate(cap => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ bytes: cap, again: 400 })), cap);
    await network(page, { fill: true });
    await until(async () => { await background(page); const copy = await storedCopy(page); return chats.some(id => keeps(copy, chatRead(id))); }, "filling begun", 15_000);
    await Bun.sleep(5_000);
    await background(page);
    await Bun.sleep(1_000);
    const copy = (await storedCopy(page))!, read = chats.filter(id => keeps(copy, chatRead(id)));
    expect([read.length < chats.length, read, start.paths.every(path => keeps(copy, path))]).toEqual([true, chats.filter(id => reads.includes(chatRead(id))), true]);
    await page.context().close();
  });
}, 240_000);

test("App shell CF-28d (decision 0105, 2b-3b) without the change log, or without a full copy (a browser that said no), nothing is filled", async () => {
  await gatesOff(["OPENOX_CHANGE_FEED"], () => fullCopyFixture(async ({ open, ids, api, say }) => {
    const made = await chatsMade(api, say, 2, "CF-28d"), chats = [...ids.sides, ...made];
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: true } });
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(8_000);
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the copy");
    const copy = await storedCopy(page);
    expect([chats.filter(id => keeps(copy, chatRead(id))), await asks(page)]).toEqual([[], 0]);
    await page.context().close();
  }));
  await keptCurrentFixture(async ({ open, ids }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, phone: true });
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(8_000);
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the copy");
    const copy = await storedCopy(page);
    expect(ids.sides.filter(id => keeps(copy, chatRead(id)))).toEqual([]);
    await page.context().close();
  });
}, 180_000);

test("App shell CF-28e (decision 0105, 2b-3b) a chat that changes while filling reads it in is read again into the copy", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const target = (await chatsMade(api, say, 2, "CF-28e")).at(-1)!;
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: false } });
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ again: 400 })));
    await page.getByTestId("user-message").first().waitFor();
    // Filling's read of the chat is held while the chat changes, then answers what it was before.
    const stale = await page.evaluate(async path => await (await fetch(path, { credentials: "same-origin" })).json() as unknown, chatRead(target));
    let release!: () => void, asked = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    const targeted = (url: URL) => url.pathname === chatRead(target);
    const holding = async (route: Route) => {
      if (asked || route.request().method() !== "GET") return route.continue();
      asked = true;
      await held;
      await route.fulfill({ json: stale });
    };
    await page.route(targeted, holding);
    await network(page, { fill: true });
    await until(async () => asked, "filling reading the chat in", 15_000);
    await say(target, "CF-28e: changed while read in");
    await Bun.sleep(500);
    release();
    await until(async () => { await background(page); return (await storedCopy(page, "CF-28e: changed while read in"))?.found.includes(chatRead(target)) === true; }, "read again", 20_000);
    await page.unroute(targeted, holding);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-28f (decision 0105, 2b-3b) over the cap, the chats filling read in go first, the oldest first; the chats the person opened stay, one opened after it was filled too, and across a reload", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const made = await chatsMade(api, say, 4, "CF-28f"), chats = [...ids.sides, ...made], opened = ids.sides[1]!;
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: false } });
    await page.getByTestId("user-message").first().waitFor();
    // The person opens a chat before anything is filled (so its read is older than every filled one).
    await visit(page, [`#/c/${opened}`, `#/c/${ids.main}`]);
    await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(opened)); }, "the opened chat kept");
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ again: 400 })));
    await network(page, { fill: true });
    await until(async () => { await background(page); const copy = await storedCopy(page); return chats.every(id => keeps(copy, chatRead(id))); }, "everything filled", 40_000);
    // The person opens the oldest filled chat: it's theirs now. Then the page opens again (what filling read in is known from the copy).
    const reopened = ids.sides[0]!;
    await visit(page, [`#/c/${reopened}`, `#/c/${ids.main}`]);
    await background(page);
    await Bun.sleep(1_000);
    await background(page);
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_500);
    // A cap a little under what's kept: a chat or two must go at the next write.
    // (The cap counts the reads kept, not the index.)
    const before = (await storedCopy(page))!, kept = Object.values(before.records).reduce((sum, record) => sum + record.bytes, 0);
    const cap = kept - Math.round((before.records[chatRead(made[0]!)]?.bytes ?? 2_000) * 1.5);
    await page.evaluate(cap => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ bytes: cap, again: 400, every: 0 })), cap);
    await until(async () => { await background(page); const copy = await storedCopy(page); return chats.some(id => !keeps(copy, chatRead(id))); }, "trimmed to the cap", 15_000);
    const copy = (await storedCopy(page))!, gone = chats.filter(id => !keeps(copy, chatRead(id)));
    expect([keeps(copy, chatRead(opened)), keeps(copy, chatRead(reopened)), keeps(copy, chatRead(ids.main)), gone])
      .toEqual([true, true, true, chats.filter(id => id !== opened && id !== reopened).slice(0, gone.length)]);
    await page.context().close();
  });
}, 150_000);

test("App shell CF-28g (decision 0105, 2b-3b) while the copy can't be written (a full device), filling stops; it goes on once writes work again", async () => {
  await keptCurrentFixture(async ({ open, ids, api, say }) => {
    const made = await chatsMade(api, say, 6, "CF-28g"), chats = [...ids.sides, ...made];
    const page = await open(390, { hash: `#/c/${ids.main}`, native: true, phone: true, network: { fill: false } });
    const reads = readsOf(page), filled = () => chats.filter(id => reads.includes(chatRead(id))).length;
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the start's copy");
    // What's read in is written at once (a step of one byte), and writing a read fails, as on a device that's full.
    await page.evaluate(() => {
      sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ again: 400, step: 1 }));
      const put = IDBObjectStore.prototype.put;
      Object.defineProperty(window, "__put", { value: put, configurable: true });
      IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
        if (this.name === "entries") throw new DOMException("The device is full.", "QuotaExceededError");
        return put.apply(this, args);
      };
    });
    await network(page, { fill: true });
    await until(async () => filled() >= 1, "filling begun", 15_000);
    await Bun.sleep(3_000);
    expect(filled()).toBeLessThanOrEqual(2);
    // Writes work again: filling goes on, and everything is read in.
    await page.evaluate(() => { IDBObjectStore.prototype.put = (window as unknown as { __put: IDBObjectStore["put"] }).__put; });
    await until(async () => { await background(page); const copy = await storedCopy(page); return chats.every(id => keeps(copy, chatRead(id))); }, "everything read in", 40_000);
    await page.context().close();
  });
}, 150_000);

// Decision 0107 (0105, step 2, 2b-4): a copy that hasn't reached its Host for 30 days goes before anything shows.
const day = 24 * 60 * 60 * 1000;
/** The full copy, with fast opening and the apps' saved page. */
async function expiringFixture(work: (fixture: Fixture) => Promise<void>) {
  const prior = process.env.OPENOX_FULL_COPY;
  process.env.OPENOX_FULL_COPY = "1";
  try { await savedOpeningFixture(work); }
  finally { if (prior === undefined) delete process.env.OPENOX_FULL_COPY; else process.env.OPENOX_FULL_COPY = prior; }
}
/** Whether anything of the copy (a chat's message) shows in the page at any point, from its next load on. */
const watchCopyShown = (page: Page) => page.addInitScript(() => {
  new MutationObserver(() => { if (document.querySelector('[data-testid="user-message"]')) (window as unknown as { sawCopy: boolean }).sawCopy = true; })
    .observe(document, { childList: true, subtree: true });
});
const copyShown = (page: Page) => page.evaluate(() => (window as unknown as { sawCopy?: boolean }).sawCopy === true);
/** The messages waiting to be sent, by queue. */
const waiting = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("ox.queue.") && localStorage.getItem(key) !== "[]"));
const hostAwayNow = (page: Page) => page.evaluate(() => document.documentElement.hasAttribute("data-host-away"));
/** The copy's index without its reach time or mark, as a copy kept before 2b-4 has it (sealed again with the page's own key). */
const forgetReach = (page: Page) => page.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    const get = <T>(store: string, key: string) => new Promise<T>((resolve, reject) => { const request = db.transaction(store).objectStore(store).get(key); request.onsuccess = () => resolve(request.result as T); request.onerror = () => reject(request.error); });
    const key = await get<CryptoKey>("keys", "copy"), box = await get<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>("data", "index");
    const index = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv }, key, box.data))) as Record<string, unknown>;
    delete index.reached; delete index.expires;
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(index)));
    await new Promise<void>((resolve, reject) => { const transaction = db.transaction("data", "readwrite"); transaction.objectStore("data").put({ ...box, iv, data }, "index");
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); });
  } finally { db.close(); }
});
const wipedAt = (page: Page) => page.evaluate(() => (JSON.parse(localStorage.getItem("ox.offlineCopy.wiped") ?? "{}") as { at?: number }).at ?? 0);

test("App shell CF-25 (decision 0107, 2b-4) a copy that hasn't reached its Host for 30 days isn't shown: the app's saved page, opening, hands back without showing it; with the Host there the usual start keeps it and sends what waits; with the Host away the app's offline start wipes it all, the waiting messages too, and the app is told; back, a usual start keeps again", async () => {
  await expiringFixture(async ({ api, origin, open, ids, stopHost, startHost }) => {
    const page = await open(390, { hash: `#/c/${ids.main}`, savedPageBridge: true });
    await keptChat(page, ids.main, { hold: false });
    const kept = (await storedCopy(page))!;
    expect([kept.expires, (kept.reached ?? 0) > Date.now() - 60_000]).toEqual([1, true]);
    const shell = await (await fetch(`${origin}/offline.html`)).text();
    let body: string | null = shell;
    await serveSaved(page, origin, () => body);
    await watchCopyShown(page);
    /** A message left waiting (the Host away), then the page closed. */
    const leaveWaiting = async (text: string) => {
      stopHost();
      await until(async () => await hostAwayNow(page), "the Host away", 20_000);
      await page.getByTestId("composer-input").fill(text);
      await page.getByTestId("send").click();
      await until(async () => (await waiting(page)).length === 1, "the message waits");
      await page.goto("about:blank");
    };
    /** What the app's bridge says next (`opening`), set from a blank page at the address, where nothing of the app runs. */
    const setOpening = async (opening: boolean) => {
      body = "<!doctype html><title>blank</title>";
      await page.goto("about:blank");
      await page.goto(`${origin}/`);
      await page.evaluate(opening => { localStorage.setItem("ox-test.opening", opening ? "1" : "0"); localStorage.setItem("ox-test.calls", "[]"); }, opening);
      await page.goto("about:blank");
    };
    /** The app opens its saved page (`opening`: at once, as fast opening does; or as 0081's offline start, the Host not answering). */
    const openSaved = async (opening: boolean) => {
      await setOpening(opening);
      body = shell;
      await page.goto(`${origin}/#/c/${ids.main}`);
    };
    /** The app opens the Host's own page (it answered). */
    const openLive = async () => {
      await setOpening(false);
      body = null;
      await page.goto(`${origin}/#/c/${ids.main}`);
      await page.getByTestId("user-message").first().waitFor();
    };
    // 31 days on, the Host there: the saved page hands back without showing the copy, and doesn't wipe it; the usual start sends what waits and keeps it.
    await leaveWaiting("CF-25 waiting with the Host there");
    await startHost();
    await page.clock.install({ time: Date.now() + 31 * day });
    await openSaved(true);
    await until(async () => (await bridgeCalls(page)).length > 0, "handed back to the app", 15_000);
    expect([await bridgeCalls(page), await copyShown(page), !!(await storedCopy(page))]).toEqual([[["openingFailed"]], false, true]);
    await openLive();
    await until(async () => JSON.stringify(await (await api(chatRead(ids.main))).json()).includes("CF-25 waiting with the Host there"), "the waiting message sent", 20_000);
    await until(async () => { await background(page); return ((await storedCopy(page))?.reached ?? 0) > Date.now() + 30 * day; }, "kept, reached now", 20_000);
    expect(await wipedAt(page)).toBe(0);
    // 31 days after that, the Host away: the saved page hands back without showing the copy; the app's offline start then wipes it, before anything shows.
    await leaveWaiting("CF-25 waiting with the Host away");
    await page.clock.setSystemTime(Date.now() + 62 * day);
    await openSaved(true);
    await until(async () => (await bridgeCalls(page)).length > 0, "handed back to the app", 15_000);
    expect([await bridgeCalls(page), await copyShown(page)]).toEqual([[["openingFailed"]], false]);
    await openSaved(false);
    await page.getByTestId("offline-no-copy").waitFor({ timeout: 15_000 });
    const calls = await page.evaluate(() => JSON.parse(localStorage.getItem("ox-test.calls") ?? "[]") as unknown[][]);
    expect([calls.some(call => call[0] === "offlineCopy" && call[1] === false), await copyShown(page), await storedCopy(page), await waiting(page)]).toEqual([true, false, null, []]);
    // The Host back: a usual start keeps again, and nothing that waited is sent.
    await startHost();
    await openLive();
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, chatRead(ids.main)) && (copy?.reached ?? 0) > Date.now() + 61 * day; }, "kept again", 20_000);
    expect(JSON.stringify(await (await api(chatRead(ids.main))).json())).not.toContain("CF-25 waiting with the Host away");
    await page.context().close();
  });
}, 180_000);

test("App shell CF-25b (decision 0107, 2b-4) the copy's reach time moves on while the page stays connected without a read: when its stream comes back, the time is written, and the copy counts from it, not from its reads", async () => {
  await keptCurrentFixture(async ({ open, ids, stopHost, startHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true, answer: "yes" });
    await page.clock.install();
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return !!(await storedCopy(page))?.reached; }, "the copy with its reach time");
    // Every read refused from now on but the stream's (what's on its way lands first), then 29 days on: without a read, nothing moves the time yet.
    const refused = (url: URL) => url.pathname.startsWith("/api/") && url.pathname !== "/api/events";
    await page.route(refused, route => route.abort());
    await Bun.sleep(1_000);
    await background(page);
    const before = (await storedCopy(page))!.reached!, hours = 29 * day;
    await page.clock.setSystemTime(Date.now() + hours);
    await Bun.sleep(1_500);
    await background(page);
    expect(((await storedCopy(page))?.reached ?? 0) < before + hours).toBe(true);
    // The stream comes back: the time is written.
    stopHost();
    await Bun.sleep(1_500);
    await startHost();
    await until(async () => { await background(page); return ((await storedCopy(page))?.reached ?? 0) >= before + hours; }, "the reach time written", 30_000);
    // An offline start 31 days after its reads (two after the Host was last reached): the copy opens.
    await page.unroute(refused);
    stopHost();
    await page.clock.setSystemTime(before + 31 * day);
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("user-message").first().waitFor({ timeout: 15_000 });
    expect(await wipedAt(page)).toBe(0);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-25c (decision 0107, 2b-4) a browser's offline start: at 29 days without the Host the copy opens; at 31 it goes before anything shows, with a message waiting and its photo, and the page says nothing is kept; the Host back, it keeps again", async () => {
  await fullCopyFixture(async ({ open, ids, stopHost, startHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true, answer: "yes" });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return (await storedCopy(page))?.expires === 1; }, "the copy");
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("composer").waitFor();
    // A message waiting, with a photo.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    await page.getByTestId("attach-input").setInputFiles({ name: "beach.png", mimeType: "image/png", buffer: png });
    await until(async () => await page.getByTestId("attachment-chip").count() === 1, "the photo kept");
    await page.getByTestId("composer-input").fill("CF-25c waiting");
    await page.getByTestId("send").click();
    await until(async () => await page.getByTestId("queued-message").count() === 1, "the message waits");
    // 29 days on: the copy opens.
    await page.clock.install({ time: Date.now() + 29 * day });
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start at 29 days");
    await page.getByTestId("user-message").first().waitFor();
    // 31 days on: it goes before anything shows.
    await page.clock.setSystemTime(Date.now() + 31 * day);
    await watchCopyShown(page);
    await page.reload();
    await page.getByTestId("offline-no-copy").waitFor({ timeout: 15_000 });
    // (The browser's answer stays: read on this page, as the fixture sets it again on every load.)
    expect([await copyShown(page), await storedCopy(page), await waiting(page), (await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))).includes("ox-offline"),
      await page.evaluate(() => localStorage.getItem("ox.fullCopy"))]).toEqual([false, null, [], false, "yes"]);
    // The Host back: the page goes live and keeps again.
    await startHost();
    for (const end = Date.now() + 25_000; Date.now() < end && await offlinePage(page); await Bun.sleep(300)) {}
    expect(await offlinePage(page)).toBe(false);
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => { await background(page); return ((await storedCopy(page))?.reached ?? 0) > Date.now() + 30 * day; }, "kept again", 20_000);
    // The browser's answer stays (it isn't asked again).
    expect(await page.evaluate(() => localStorage.getItem("ox.fullCopy"))).toBe("yes");
    await page.context().close();
  });
}, 150_000);

test("App shell CF-25d (decision 0107, 2b-4) a page the Host itself serves 31 days on has reached it: the copy stays, with what was kept, and the message left waiting is sent; an offline start wipes a copy kept before 2b-4 31 days after its newest read; with the gate off, nothing is wiped", async () => {
  await fullCopyFixture(async ({ api, origin, open, ids, stopHost, startHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true, answer: "yes" });
    await page.getByTestId("app-sidebar-title").waitFor();
    await visit(page, [`#/c/${ids.sides[0]}`, `#/c/${ids.main}`]);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); const copy = await storedCopy(page); return copy?.expires === 1 && keeps(copy, chatRead(ids.sides[0]!)); }, "the copy");
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId("composer-input").fill("CF-25d waiting");
    await page.getByTestId("send").click();
    await until(async () => (await waiting(page)).length === 1, "the message waits");
    await page.goto("about:blank");
    await startHost();
    // 31 days on, the page served by the Host: nothing wiped, what was kept stays (read in, not replaced), and the waiting message is sent.
    await page.clock.install({ time: Date.now() + 31 * day });
    await page.goto(`${origin}/#/c/${ids.main}`);
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => JSON.stringify(await (await api(chatRead(ids.main))).json()).includes("CF-25d waiting"), "the waiting message sent", 20_000);
    await until(async () => { await background(page); const copy = await storedCopy(page); return (copy?.reached ?? 0) > Date.now() + 30 * day && keeps(copy, chatRead(ids.sides[0]!)); }, "kept, with what was kept", 20_000);
    expect([await wipedAt(page), await waiting(page)]).toEqual([0, []]);
    // A copy kept before 2b-4 (no reach time of its own; what only a full copy keeps in it) counts from its newest read: an offline start 31 days after it wipes it.
    const home = (url: URL) => url.origin === origin && url.pathname === "/";
    const blank = (route: Route) => route.request().resourceType() === "document"
      ? route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>blank</title>" }) : route.continue();
    // From a blank page at the address (nothing of the app runs, so nothing writes meanwhile).
    await page.route(home, blank);
    await page.goto("about:blank");
    await page.goto(`${origin}/`);
    await forgetReach(page);
    expect((await storedCopy(page))?.reached).toBeUndefined();
    await page.unroute(home, blank);
    stopHost();
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 31 * day);
    await page.goto("about:blank");
    await page.goto(`${origin}/#/c/${ids.main}`);
    await page.getByTestId("offline-no-copy").waitFor({ timeout: 15_000 });
    expect(await storedCopy(page)).toBeNull();
    await page.context().close();
  });
  // The gate off (0081's copy only): an offline start 31 days on opens the copy.
  await gatesOff(["OPENOX_FULL_COPY"], () => offlineFixture(true, async ({ open, ids, stopHost }) => {
    const page = await open(1280, { hash: `#/c/${ids.main}`, serviceWorkers: true });
    await page.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the copy");
    expect((await storedCopy(page))?.expires).toBeUndefined();
    stopHost();
    await page.clock.install({ time: Date.now() + 31 * day });
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("user-message").first().waitFor({ timeout: 15_000 });
    expect(await wipedAt(page)).toBe(0);
    await page.context().close();
  }));
}, 180_000);

// Decision 0107 (0105, step 2, 2c): the files opened on a device, kept with a full copy.
/** A PNG of noise (from `seed`), `width` by `height`: about as large as its pixels, as noise doesn't compress. */
function noisePNG(width: number, height: number, seed: number) {
  const row = width * 3 + 1, raw = Buffer.alloc(row * height);
  let state = seed >>> 0;
  for (let at = 0; at < raw.length; at++) if (at % row) { state = (Math.imul(state, 1103515245) + 12345) >>> 0; raw[at] = state >>> 24; }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "latin1");
    tail.writeUInt32BE(Bun.hash.crc32(Buffer.concat([head.subarray(4), data])) >>> 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/** A WAV of `bytes`: a quiet tone (`pitch` tells one from another), 8 kHz mono. */
function toneWAV(bytes: number, pitch = 4) {
  const samples = bytes - 44, wav = Buffer.alloc(bytes);
  wav.write("RIFF", 0); wav.writeUInt32LE(bytes - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(8_000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(samples, 40);
  for (let at = 0; at < samples; at++) wav[44 + at] = 128 + Math.round(20 * Math.sin(at / pitch));
  return wav;
}
/** A video the page plays: a second of colour recorded on it (WebM), padded to `bytes` with an EBML Void element, which players skip. */
async function paddedWebM(page: Page, bytes: number) {
  const recorded = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 120;
    const context = canvas.getContext("2d")!, recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: "video/webm;codecs=vp8" }), chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    let frame = 0;
    const painting = setInterval(() => { context.fillStyle = `hsl(${frame++ * 20}, 70%, 50%)`; context.fillRect(0, 0, 160, 120); }, 40);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    await new Promise(resolve => setTimeout(resolve, 1_200));
    recorder.stop();
    await stopped;
    clearInterval(painting);
    let text = "";
    for (const byte of new Uint8Array(await new Blob(chunks).arrayBuffer())) text += String.fromCharCode(byte);
    return btoa(text);
  }), "base64");
  const padding = bytes - recorded.length - 9, head = Buffer.alloc(9);
  head[0] = 0xec;
  head[1] = 0x01;
  head.writeUIntBE(padding, 3, 6);
  return Buffer.concat([recorded, head, Buffer.alloc(padding)]);
}
const sha256 = (bytes: Uint8Array | string) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
/** The files the copy keeps, read with the page's own key (null when nothing of them is stored): each file's size, the Host's time for it, its type, when it
 * was kept and last opened, what it takes stored, its parts and whether each is stored, and the stored parts no file names. Only the list is decrypted;
 * `digest` decrypts that one file, for its SHA-256. */
/** The kept files alone, sorted: with `OPENOX_KEPT_PAGES` the copy keeps Space pages in the same list (`page:` entries, 2d). */
const filesOnly = (paths: Iterable<string>) => [...paths].filter(path => !path.startsWith("page:")).sort();
const storedFiles = (page: Page, digest = "") => page.evaluate(async digest => {
  if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
    type Kept = { size: number; modified: number; type: string; kept: number; opened: number; bytes: number; parts: string[] };
    const keys = (store: string) => !db.objectStoreNames.contains(store) ? Promise.resolve([] as string[]) : new Promise<string[]>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAllKeys();
      request.onsuccess = () => resolve(request.result.map(String));
      request.onerror = () => reject(request.error);
    });
    const get = <T>(store: string, key: string) => !db.objectStoreNames.contains(store) ? Promise.resolve(undefined) : new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
    const key = await get<CryptoKey>("keys", "copy"), box = await get<Sealed>("data", "files"), parts = await keys("parts");
    if (!box && !parts.length) return null;
    const open = async (sealed: Sealed) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key!, sealed.data));
    const list = key && box ? (JSON.parse(new TextDecoder().decode(await open(box))) as { files: [string, Kept][] }).files : [];
    const stored = new Set(parts), named = new Set(list.flatMap(([, file]) => file.parts));
    let found: string | undefined;
    const asked = list.find(([path]) => path === digest)?.[1], lengths: number[] = [];
    if (asked) {
      const plain: Uint8Array<ArrayBuffer>[] = [];
      for (const id of asked.parts) { const part = await get<Sealed>("parts", id); if (part) { lengths.push(part.data.byteLength); plain.push(await open(part)); } }
      if (plain.length === asked.parts.length) found = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await new Blob(plain).slice(0, asked.size).arrayBuffer()))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    }
    return { paths: list.map(([path]) => path), orphans: parts.filter(id => !named.has(id)).length, digest: found, lengths, listKeys: box ? Object.keys(box).sort() : [],
      files: Object.fromEntries(list.map(([path, file]) => [path, { size: file.size, modified: file.modified, type: file.type, kept: file.kept, opened: file.opened, bytes: file.bytes,
        parts: file.parts.length, whole: file.parts.every(id => stored.has(id)) }])) as Record<string, { size: number; modified: number; type: string; kept: number; opened: number;
          bytes: number; parts: number; whole: boolean }> };
  } finally { db.close(); }
}, digest);
/** Which of `needles` (plain ASCII) the page's database holds in the clear: a store's name, a key, a field's name or value, or the bytes of any value. */
const inTheClear = (page: Page, needles: string[]) => page.evaluate(async needles => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const found = new Set<string>(), bytes = new TextDecoder("windows-1252");
  const look = (text: string) => { for (const needle of needles) if (text.includes(needle)) found.add(needle); };
  const scan = (value: unknown): void => {
    if (value instanceof ArrayBuffer) look(bytes.decode(new Uint8Array(value)));
    else if (ArrayBuffer.isView(value)) look(bytes.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
    else if (value instanceof CryptoKey) return;
    else if (value && typeof value === "object") for (const [name, inner] of Object.entries(value)) { look(name); scan(inner); }
    else look(String(value));
  };
  try {
    for (const store of [...db.objectStoreNames]) {
      look(store);
      await new Promise<void>((resolve, reject) => {
        const request = db.transaction(store).objectStore(store).openCursor();
        request.onsuccess = () => { const cursor = request.result; if (!cursor) { resolve(); return; } look(String(cursor.key)); scan(cursor.value); cursor.continue(); };
        request.onerror = () => reject(request.error);
      });
    }
  } finally { db.close(); }
  return [...found];
}, needles);
/** The page's asks about the files it keeps (`POST /api/files/stat`) from now on, each with the paths it named. */
const statsOf = (page: Page) => {
  const asked: string[][] = [];
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/files/stat") asked.push((request.postDataJSON() as { paths?: string[] } | null)?.paths ?? []); });
  return asked;
};
/** A file opened in the viewer from its folder's list on the Files page (read from the Host, or with it away from what was kept). */
async function viewFile(page: Page, path: string) {
  const at = path.lastIndexOf("/");
  await page.getByTestId("file-viewer").waitFor({ state: "detached" });
  await visit(page, [`#/files/${path.slice(0, at).split("/").map(encodeURIComponent).join("/")}`], 300);
  await page.getByTestId("file-row").filter({ hasText: path.slice(at + 1) }).first().click();
  await page.getByTestId("file-viewer").waitFor();
}
async function closeFile(page: Page) {
  await page.getByTestId("file-close").click();
  await page.getByTestId("file-viewer").waitFor({ state: "detached" });
}
/** Whether the viewer's player plays what it shows, and where it's from (`blob`: what was kept). */
const playing = (page: Page, testID: string) => page.getByTestId(testID).evaluate(async (media: HTMLMediaElement) => {
  media.muted = true;
  await media.play().catch(() => {});
  for (let waited = 0; waited < 5_000 && !(media.currentTime > 0); waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
  return { from: media.currentSrc.split(":")[0], plays: media.currentTime > 0, error: media.error?.code ?? null };
});
/** Whether an image shows, and where it's from. */
const imageShown = (page: Page, selector: string) => page.locator(selector).first().evaluate((image: HTMLImageElement) =>
  ({ from: image.currentSrc.split(":")[0], shown: image.complete && image.naturalWidth > 0 })).catch(() => ({ from: "", shown: false }));
const awayLine = "Available when your Mac is back";
/** Padmé (at least 64 KB): what a kept file of this size takes, padded as a whole. */
const padme = (length: number) => {
  if (length <= 65_536) return 65_536;
  const exponent = Math.floor(Math.log2(length)), step = 2 ** (exponent - Math.floor(Math.log2(exponent)) - 1);
  return Math.ceil(length / step) * step;
};

test("App shell CF-30b (decision 0107, 2c) in the iPhone app a full copy keeps the files opened on it (a photo shown in a chat; an image, a 40 MB video, audio and a Markdown file opened in the viewer; a PDF downloaded) with nothing about them in the clear; with the Host away each shows from the copy (the video plays, the download saves the same bytes), Files lists its folders as last seen, a file never opened says it's there when the Mac is back, a photo never shown is a quiet tile that says so, and so does a Space's frame", async () => {
  await keptCurrentFixture(async ({ host, open, ids, api, say, stopHost, startHost }) => {
    const folder = "artifacts/cf30b", at = (name: string) => `${folder}/${name}`, unseenPhoto = "artifacts/cf30b-elsewhere/harbour.png";
    const notes = "# CF-30b notes\n\nZephyr lighthouse marmalade 3307.\n";
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n% CF-30b guide\n"), Buffer.alloc(300_000, 7), Buffer.from("\n%%EOF\n")]);
    const made: Record<string, string | Buffer> = { [at("beach.png")]: noisePNG(160, 120, 1), [unseenPhoto]: noisePNG(160, 120, 2), [at("dunes.png")]: noisePNG(200, 150, 3),
      [at("tone.wav")]: toneWAV(120_000), [at("notes.md")]: notes, [at("guide.pdf")]: pdf, [at("never-opened.txt")]: "CF-30b: never opened here" };
    for (const [path, bytes] of Object.entries(made)) await host.profile.writeFile(path, bytes);
    const chat = async (line: string) => { const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id; await say(id, `Reply with: ${line}`); return id; };
    const shown = await chat(`The beach. ![Beach](${at("beach.png")})`), unseen = await chat(`The harbour. ![Harbour](${unseenPhoto})`);
    const page = await open(390, { hash: `#/c/${shown}`, native: true, phone: true, network: { fill: true } });
    await until(async () => (await imageShown(page, ".inline-image img")).shown, "the photo shown", 15_000);
    const clip = await paddedWebM(page, 40 * 1024 * 1024);
    // As an upload writes it (a single write is limited to 32 MB).
    await host.profile.writeFileStream(at("clip.webm"), (async function* () { for (let offset = 0; offset < clip.length; offset += 1024 * 1024) yield clip.subarray(offset, offset + 1024 * 1024); })(), 1024 ** 3);
    // Opened in the viewer: an image, the video, audio and a Markdown file; the PDF downloaded.
    await viewFile(page, at("dunes.png"));
    await until(async () => (await imageShown(page, '[data-testid="file-image"]')).shown, "the image");
    await closeFile(page);
    for (const [name, testID] of [["clip.webm", "file-video"], ["tone.wav", "file-audio"], ["notes.md", "file-markdown"]] as const) {
      await viewFile(page, at(name));
      await page.getByTestId(testID).waitFor();
      await closeFile(page);
    }
    await viewFile(page, at("guide.pdf"));
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("file-card-download").click()]);
    expect(sha256(await readFile((await download.path())!))).toBe(sha256(pdf));
    await closeFile(page);
    // Files' lists, and a Space.
    const trip = ids.spaces["Trip planner"]!;
    await visit(page, ["#/files", "#/files/artifacts", `#/spaces/${trip}`], 1_000);
    await page.getByTestId("canvas-frame").waitFor();
    const kept = ["beach.png", "dunes.png", "clip.webm", "tone.wav", "notes.md", "guide.pdf"].map(at).sort();
    await until(async () => { await background(page); const stored = await storedFiles(page), copy = await storedCopy(page);
      return kept.every(path => stored?.files[path]?.whole === true) && keeps(copy, `/api/files?path=${encodeURIComponent(folder)}`) && keeps(copy, chatRead(unseen)); }, "the files kept", 60_000);
    const stored = (await storedFiles(page, at("clip.webm")))!;
    expect([filesOnly(stored.paths), stored.files[at("clip.webm")]!.parts, stored.orphans, stored.digest]).toEqual([kept, 10, 0, sha256(clip)]);
    // Padded as a whole: what its parts hold is a whole number of Padmé's steps for its size (1 MiB for 32 to 64 MiB), not its size.
    const inParts = stored.lengths.reduce((sum, length) => sum + length - 16, 0);
    expect([inParts % 1_048_576, inParts >= clip.length]).toEqual([0, true]);
    // Nothing about a file in the clear: no path, name, type or text.
    expect(await inTheClear(page, ["cf30b", "beach", "dunes", "clip.webm", "notes.md", "guide.pdf", "Zephyr lighthouse", "image/png", "video/webm", "audio/wav", "application/pdf",
      "/api/files", "%PDF"])).toEqual([]);
    // Nor its size or time: the list is stored as its seal only, and a file's last part is padded (the beach photo, in one part).
    const beach = (await storedFiles(page, at("beach.png")))!, photo = beach.files[at("beach.png")]!;
    expect([beach.listKeys, photo.parts, beach.lengths.includes(photo.size + 16), (beach.lengths[0] ?? 0) >= 65_536 + 16]).toEqual([["data", "iv"], 1, false, true]);
    // Opened again (nothing held in the page), then the Host away.
    await page.evaluate(() => { location.hash = "#/main"; });
    await page.reload();
    await page.getByTestId("user-message").first().waitFor();
    await Bun.sleep(1_000);
    stopHost();
    // The photo shown before, from the copy: its chat opened at once, before the page knows the Host is away, so the photo fails first and is put right once
    // it knows. One never shown is a quiet tile that says when it will be.
    await visit(page, [`#/c/${shown}`], 300);
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await until(async () => JSON.stringify(await imageShown(page, ".inline-image img")) === JSON.stringify({ from: "blob", shown: true }), "the photo from the copy", 15_000);
    await visit(page, [`#/c/${unseen}`], 1_000);
    await page.getByTestId("image-needs-host").waitFor({ timeout: 15_000 });
    expect(await page.getByTestId("image-needs-host").innerText()).toBe(awayLine);
    // Files as last seen, and each file from the copy.
    await visit(page, ["#/files/artifacts"], 1_000);
    await page.getByTestId("file-row").filter({ hasText: "cf30b" }).first().waitFor({ timeout: 10_000 });
    await viewFile(page, at("dunes.png"));
    await until(async () => JSON.stringify(await imageShown(page, '[data-testid="file-image"]')) === JSON.stringify({ from: "blob", shown: true }), "the image from the copy");
    await closeFile(page);
    for (const [name, testID] of [["clip.webm", "file-video"], ["tone.wav", "file-audio"]] as const) {
      await viewFile(page, at(name));
      expect([name, await playing(page, testID)]).toEqual([name, { from: "blob", plays: true, error: null }]);
      await closeFile(page);
    }
    await viewFile(page, at("notes.md"));
    expect(await page.getByTestId("file-markdown").innerText()).toContain("Zephyr lighthouse marmalade 3307.");
    await closeFile(page);
    await viewFile(page, at("guide.pdf"));
    const [saved] = await Promise.all([page.waitForEvent("download"), page.getByTestId("file-card-download").click()]);
    expect(sha256(await readFile((await saved.path())!))).toBe(sha256(pdf));
    await closeFile(page);
    // A file never opened here says when it will be.
    await viewFile(page, at("never-opened.txt"));
    expect((await page.getByTestId("file-needs-host").innerText()).trim()).toBe(awayLine);
    await closeFile(page);
    // A Space says so in its frame, at once: no page is asked for while the Host is away.
    const framed: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname === "/api/files/frame") framed.push(request.url()); });
    await visit(page, [`#/spaces/${trip}`], 1_000);
    await until(async () => (await page.getByTestId("canvas-surface").innerText().catch(() => "")).includes(awayLine), "the Space's line", 15_000);
    expect(framed).toEqual([]);
    // A Markdown file shown from the copy can't be edited there; once the Host is back, the viewer shows it from the Host, with Edit.
    await viewFile(page, at("notes.md"));
    await page.getByTestId("file-markdown").waitFor();
    expect(await page.getByTestId("file-edit").count()).toBe(0);
    await startHost();
    await page.getByTestId("file-edit").waitFor({ timeout: 30_000 });
    await closeFile(page);
    // A page shown in a chat (its card kept as the chat is drawn again), asked for just before the Host went away and failing once it's away, waits for it,
    // and loads again once it's back.
    await host.profile.writeFile(at("plan.html"), "<!doctype html><title>Plan</title><p>CF-30b plan</p>");
    const planned = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(planned, `Reply with: A plan. ![Plan](${at("plan.html")})`);
    const frames = (url: URL) => url.pathname === "/api/files/frame", held: Route[] = [], hold = (route: Route) => { held.push(route); };
    await page.route(frames, hold);
    await visit(page, [`#/c/${planned}`], 500);
    await until(async () => held.length > 0, "the page asked for");
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away again", 20_000);
    await page.unroute(frames, hold);
    for (const route of held) await route.abort().catch(() => {});
    const surface = () => page.getByTestId("canvas-surface").first().innerText().catch(() => "");
    await until(async () => (await surface()).includes(awayLine), "the frame waits for the Host", 15_000);
    await startHost();
    await until(async () => await page.getByTestId("canvas-frame").count() > 0 && !(await surface()).includes(awayLine), "the frame again", 30_000);
    // A page the agent wrote after its folder was listed here (nothing names the change): without the Host, the copy's list doesn't name it, which isn't its
    // being deleted.
    const late = at("late.html"), lateChat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(lateChat, `Reply with: A late page. ![Late](${late})`);
    await visit(page, [`#/c/${lateChat}`], 1_000);
    await page.getByTestId("embed-removed").waitFor({ timeout: 15_000 });
    await host.profile.writeFile(late, "<!doctype html><title>Late</title><p>CF-30b late</p>");
    await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(lateChat)); }, "the late chat kept");
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away once more", 20_000);
    await visit(page, ["#/main", `#/c/${lateChat}`], 1_000);
    await until(async () => (await surface()).includes(awayLine), "the late page waits for the Host", 15_000);
    expect(await page.getByTestId("embed-removed").count()).toBe(0);
    await page.context().close();
  });
}, 420_000);

test("App shell CF-30c (decision 0107, 2c) a file larger than a read at once (2 MB) is kept only where the device fills: of a 1 MB and a 10 MB file opened, a phone's browser keeps the first, and so does the iPhone app on cellular, until it's on Wi-Fi, when it keeps the second too", async () => {
  await fullCopyFixture(async ({ host, open }) => {
    const small = "artifacts/cf30c/small.wav", large = "artifacts/cf30c/large.wav", made = { [small]: toneWAV(1024 * 1024, 3), [large]: toneWAV(10_300_000, 5) };
    for (const [path, bytes] of Object.entries(made)) await host.profile.writeFile(path, bytes);
    const openBoth = async (page: Page) => { for (const path of [small, large]) { await viewFile(page, path); await page.getByTestId("file-audio").waitFor(); await closeFile(page); } };
    // A phone's browser (touch) that keeps everything.
    const browser = await open(390, { phone: true, answer: "yes" });
    await browser.getByTestId("user-message").first().waitFor();
    await openBoth(browser);
    await until(async () => (await storedFiles(browser))?.files[small]?.whole === true, "the 1 MB file kept");
    await Bun.sleep(3_000);
    expect((await storedFiles(browser))!.paths).toEqual([small]);
    await browser.context().close();
    // The iPhone app on cellular, then on Wi-Fi.
    const app = await open(390, { native: true, phone: true, network: { fill: false, network: "cellular" } });
    await app.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ again: 400 })));
    await app.getByTestId("user-message").first().waitFor();
    await openBoth(app);
    await until(async () => (await storedFiles(app))?.files[small]?.whole === true, "the 1 MB file kept in the app");
    await Bun.sleep(3_000);
    expect((await storedFiles(app))!.paths).toEqual([small]);
    await network(app, { fill: true, network: "wifi" });
    await until(async () => (await storedFiles(app))?.files[large]?.whole === true, "the 10 MB file kept on Wi-Fi", 20_000);
    const kept = (await storedFiles(app, large))!;
    // Stored padded as a whole (Padmé on its size), not part by part.
    expect([kept.digest, kept.lengths.reduce((sum, length) => sum + length - 16, 0)]).toEqual([sha256(made[large]!), padme(made[large]!.length)]);
    await app.context().close();
  });
}, 150_000);

test("App shell CF-30d (decision 0107, 2c) kept files are kept current: when the stream comes back, one read asks the Host about them; a file a command changed (nothing numbered) is read again while the app may fill, and leaves the copy while it may not; a file removed leaves it", async () => {
  await fullCopyFixture(async ({ host, open, stopHost, startHost }) => {
    const [a, b, c] = ["a", "b", "c"].map(name => `artifacts/cf30d/${name}.md`) as [string, string, string];
    for (const path of [a, b, c]) await host.profile.writeFile(path, `CF-30d: ${path} as first written`);
    const page = await open(390, { native: true, phone: true, network: { fill: true } });
    // Each file here counts as larger than a read at once, so whether a changed one is read again is the app's to say.
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ fileOnce: 8 })));
    await page.getByTestId("user-message").first().waitFor();
    for (const path of [a, b, c]) { await viewFile(page, path); await page.getByTestId("file-markdown").waitFor(); await closeFile(page); }
    await until(async () => { const stored = await storedFiles(page); return [a, b, c].every(path => stored?.files[path]?.whole === true); }, "three files kept");
    await Bun.sleep(2_000);
    const asked = statsOf(page);
    /** The stream drops (the Host's server stops), files change on the Host with nothing numbered, and it comes back. */
    const meanwhile = async (change: () => Promise<unknown>) => { stopHost(); await Bun.sleep(1_500); await change(); await startHost(); };
    const changed = "CF-30d: a, changed by a command";
    await meanwhile(async () => { await host.profile.writeFile(a, changed); await host.profile.removeFile(c); });
    await until(async () => { const stored = await storedFiles(page); return !!stored && !stored.paths.includes(c) && (await storedFiles(page, a))?.digest === sha256(changed); },
      "the changed file read again and the removed one gone", 30_000);
    await Bun.sleep(3_000);
    // With OPENOX_KEPT_PAGES the same read also asks about the Spaces' kept pages (2d).
    expect(asked.map(paths => [...paths].filter(path => path.startsWith("artifacts/cf30d/")).sort())).toEqual([[a, b, c].sort()]);
    // The app on cellular: a file changed meanwhile leaves the copy.
    await network(page, { fill: false, network: "cellular" });
    await meanwhile(() => host.profile.writeFile(b, "CF-30d: b, changed by a command"));
    await until(async () => !(await storedFiles(page))?.paths.includes(b), "the changed file gone", 30_000);
    expect(filesOnly((await storedFiles(page))!.paths)).toEqual([a]);
    // Back on Wi-Fi, a kept file that grew past the limit for one file leaves the copy, rather than staying as it was.
    await network(page, { fill: true });
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ fileOnce: 8, fileMost: 4_000 })));
    await meanwhile(() => host.profile.writeFile(a, "CF-30d: a, grown. ".repeat(400)));
    await until(async () => !(await storedFiles(page))?.paths.includes(a), "the grown file gone", 30_000);
    await page.context().close();
  });
}, 150_000);

test("App shell CF-30e (decision 0107, 2c) over the files' own cap the file opened least recently goes first, and no kept read goes", async () => {
  await fullCopyFixture(async ({ host, open }) => {
    const paths = [1, 2, 3, 4].map(n => `artifacts/cf30e/tone-${n}.wav`) as [string, string, string, string];
    for (const [index, path] of paths.entries()) await host.profile.writeFile(path, toneWAV(100_000, index + 2));
    const page = await open(390, { native: true, phone: true, network: { fill: true } });
    await page.getByTestId("user-message").first().waitFor();
    const opened = async (path: string) => { await viewFile(page, path); await page.getByTestId("file-audio").waitFor(); await closeFile(page); };
    for (const path of paths.slice(0, 3)) { await opened(path); await until(async () => (await storedFiles(page))?.files[path]?.whole === true, `${path} kept`); }
    // A cap the three fit in, and not a fourth.
    // Kept pages (2d) go first over the cap, so the cap counts the files alone.
    const three = (await storedFiles(page))!, cap = Object.entries(three.files).filter(([path]) => !path.startsWith("page:")).reduce((sum, [, file]) => sum + file.bytes, 0) + 50_000;
    await page.evaluate(cap => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ files: cap, mark: 0 })), cap);
    // The first opened again: the second is now the one opened least recently.
    await Bun.sleep(50);
    await opened(paths[0]);
    await until(async () => ((await storedFiles(page))?.files[paths[0]]?.opened ?? 0) > three.files[paths[0]]!.opened, "opened again");
    await background(page);
    const reads = (await storedCopy(page))!.paths;
    await opened(paths[3]);
    await until(async () => (await storedFiles(page))?.files[paths[3]]?.whole === true, "the fourth kept");
    const after = (await storedFiles(page))!;
    expect([filesOnly(after.paths), after.orphans]).toEqual([[paths[0], paths[2], paths[3]].sort(), 0]);
    await background(page);
    const now = (await storedCopy(page))!.paths;
    expect(reads.filter(path => !now.includes(path))).toEqual([]);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-30f (decision 0107, 2c) the files go with the copy each time it goes (Clear, the copy's gate off, the full copy's gate off, signing out, 30 days without the Host), and a file over the limit for one file is never kept", async () => {
  await fullCopyFixture(async ({ host, open, ids, stopHost, startHost }) => {
    const small = "artifacts/cf30f/small.wav", large = "artifacts/cf30f/large.wav";
    await host.profile.writeFile(small, toneWAV(60_000, 3));
    await host.profile.writeFile(large, toneWAV(400_000, 5));
    /** The small file opened, and kept. */
    const keep = async (page: Page, when: string) => {
      await viewFile(page, small);
      await page.getByTestId("file-audio").waitFor();
      await closeFile(page);
      await until(async () => (await storedFiles(page))?.files[small]?.whole === true, `the file kept ${when}`, 15_000);
    };
    const gone = (page: Page, what: string) => until(async () => !(await storedFiles(page))?.paths.length, `the files gone: ${what}`, 30_000);
    /** The Host started again with a gate as given. */
    const restart = async (gate: string, value: string) => { process.env[gate] = value; stopHost(); await Bun.sleep(500); await startHost(); };
    const page = await open(1280, { phone: true, answer: "yes", hash: `#/c/${ids.main}` });
    await page.evaluate(() => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ fileMost: 300_000 })));
    await page.getByTestId("app-sidebar-title").waitFor();
    // Over the limit for one file: never kept.
    await viewFile(page, large);
    await page.getByTestId("file-audio").waitFor();
    await closeFile(page);
    await keep(page, "at first");
    await Bun.sleep(2_000);
    expect(filesOnly((await storedFiles(page))!.paths)).toEqual([small]);
    // Data controls counts the files with the reads; then Clear.
    await visit(page, ["#/settings/data"]);
    const reads = (await storedCopy(page))!.bytes, files = Object.values((await storedFiles(page))!.files).reduce((sum, file) => sum + file.bytes, 0);
    const shownKB = async () => { const [, amount = "0", unit] = /^(\d+(?:\.\d)?) (KB|MB)/.exec(await page.getByTestId("data-copy-meta").innerText().catch(() => "")) ?? []; return Number(amount) * (unit === "MB" ? 1024 : 1); };
    await until(async () => await shownKB() >= Math.floor((reads + files) / 1024), "the copy's size with its files");
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await gone(page, "Clear");
    await page.keyboard.press("Escape");
    // The copy's gate off, and the full copy's (each on again once the page has heard so: its copy written in full again).
    for (const gate of ["OPENOX_OFFLINE_COPY", "OPENOX_FULL_COPY"]) {
      await keep(page, `before ${gate} off`);
      await restart(gate, "0");
      await gone(page, gate);
      await restart(gate, "1");
      await until(async () => { await background(page); return (await storedCopy(page))?.expires === 1; }, `the full copy again after ${gate}`, 30_000);
    }
    // Signing out.
    await keep(page, "before signing out");
    await visit(page, ["#/settings/general"]);
    await page.getByTestId("muse-settings-logout").click();
    await page.getByTestId("dialog").locator('button[type="submit"]').click();
    await until(async () => await storedFiles(page) === null, "everything gone after signing out");
    await page.context().close();
    // 30 days without the Host: an offline start wipes the copy, files and all.
    const other = await open(1280, { phone: true, answer: "yes", serviceWorkers: true, hash: `#/c/${ids.main}` });
    await other.getByTestId("app-sidebar-title").waitFor();
    await until(async () => await other.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await keep(other, "in a browser with its offline page");
    await until(async () => { await background(other); return (await storedCopy(other))?.expires === 1; }, "the copy");
    stopHost();
    await other.clock.install({ time: Date.now() + 31 * day });
    await other.reload();
    await other.getByTestId("offline-no-copy").waitFor({ timeout: 15_000 });
    expect(await storedFiles(other)).toBeNull();
    await other.context().close();
  });
}, 300_000);

test("App shell CF-30i (decision 0107, 2c) a Clear while files are being read in keeps none of them: those asked for before it aren't read in after it, nor written", async () => {
  await fullCopyFixture(async ({ host, open, api, say }) => {
    const photos = [1, 2, 3].map(n => `artifacts/cf30i/photo-${n}.png`);
    for (const [index, path] of photos.entries()) await host.profile.writeFile(path, noisePNG(160, 120, index + 11));
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: Three photos. ${photos.map((path, index) => `![Photo ${index + 1}](${path})`).join(" ")}`);
    const page = await open(390, { native: true, phone: true, network: { fill: true } });
    await page.getByTestId("user-message").first().waitFor();
    await until(async () => { await background(page); return !!(await storedCopy(page)); }, "the copy");
    // The copy's own reads of the photos are held (the page's images load theirs): the three are asked for together, and the first is being read in when the
    // copy is cleared.
    const contents = (url: URL) => url.pathname === "/api/files/content", held: Route[] = [];
    const hold = (route: Route) => { if (route.request().resourceType() === "fetch") held.push(route); else void route.continue(); };
    await page.route(contents, hold);
    await visit(page, [`#/c/${chat}`], 500);
    await until(async () => held.length > 0, "a photo being read in");
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await page.keyboard.press("Escape");
    await Bun.sleep(1_000);
    await page.unroute(contents, hold);
    for (const route of held) await route.continue().catch(() => {});
    await Bun.sleep(4_000);
    await background(page);
    expect((await storedFiles(page))?.paths ?? []).toEqual([]);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-30j (decision 0107, 2c) an offline start in a browser that keeps everything: a page in a chat that was written after its folder was listed here waits for the Host; the copy's list not naming it isn't its being deleted", async () => {
  await fullCopyFixture(async ({ host, open, api, say, stopHost }) => {
    const folder = "artifacts/cf30j", late = `${folder}/late.html`;
    await host.profile.writeFile(`${folder}/other.md`, "# CF-30j\n");
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: A late page. ![Late](${late})`);
    const page = await open(1280, { phone: true, serviceWorkers: true, answer: "yes", hash: `#/c/${chat}` });
    // Not written yet: its folder's list from the Host doesn't name it. Then the agent writes it (nothing numbered).
    await page.getByTestId("embed-removed").waitFor({ timeout: 15_000 });
    await host.profile.writeFile(late, "<!doctype html><title>Late</title><p>CF-30j late</p>");
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, chatRead(chat)) && keeps(copy, `/api/files?path=${encodeURIComponent(folder)}`); },
      "the chat and its folder's list kept");
    stopHost();
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await visit(page, [`#/c/${chat}`], 1_000);
    await until(async () => (await page.getByTestId("canvas-surface").first().innerText().catch(() => "")).includes(awayLine), "the page waits for the Host", 15_000);
    expect(await page.getByTestId("embed-removed").count()).toBe(0);
    await page.context().close();
  });
}, 120_000);

test("App shell CF-30g (decision 0107, 2c) a browser that keeps only what's opened (it said no) keeps no files, as before, nor does the Host's own computer with a full copy; with the Host away a file opened before says it's there when the Mac is back, in the viewer, and a photo is a quiet tile that says so", async () => {
  await fullCopyFixture(async ({ host, open, api, say, stopHost }) => {
    const photo = "artifacts/cf30g/photo.png", notes = "artifacts/cf30g/notes.md";
    await host.profile.writeFile(photo, noisePNG(160, 120, 7));
    await host.profile.writeFile(notes, "# CF-30g notes\n");
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: A photo. ![Photo](${photo})`);
    // The Host's own computer keeps no files, even with a full copy: its page reads the Host where it is.
    const own = await open(1280, { answer: "yes", hash: `#/c/${chat}` }), ownAsked = statsOf(own);
    await until(async () => (await imageShown(own, ".inline-image img")).shown, "the photo shown on the Host's computer", 15_000);
    await viewFile(own, notes);
    await own.getByTestId("file-markdown").waitFor();
    await closeFile(own);
    await until(async () => { await background(own); return keeps(await storedCopy(own), "/api/files"); }, "its full copy");
    await Bun.sleep(2_000);
    expect([(await storedFiles(own))?.paths ?? [], ownAsked]).toEqual([[], []]);
    await own.context().close();
    const page = await open(1280, { phone: true, serviceWorkers: true, hash: `#/c/${chat}` }), asked = statsOf(page);
    await until(async () => (await imageShown(page, ".inline-image img")).shown, "the photo shown", 15_000);
    await viewFile(page, notes);
    await page.getByTestId("file-markdown").waitFor();
    await closeFile(page);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(chat)); }, "the chat kept");
    await Bun.sleep(3_000);
    await background(page);
    // As before: no files, no Files list, and nothing asked about files.
    expect([(await storedFiles(page))?.paths ?? [], keeps(await storedCopy(page), "/api/files"), asked]).toEqual([[], false, []]);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await viewFile(page, notes);
    expect((await page.getByTestId("file-needs-host").innerText()).trim()).toBe(awayLine);
    await closeFile(page);
    // An offline start: the chat from the copy, its photo a quiet tile.
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await visit(page, [`#/c/${chat}`], 1_000);
    await page.getByTestId("image-needs-host").waitFor({ timeout: 15_000 });
    expect(await page.getByTestId("image-needs-host").innerText()).toBe(awayLine);
    await page.context().close();
  });
  // The full copy's gate off: nothing changes with the Host away. A photo that can't load stays an image, and a file opened says what it said before.
  const prior = process.env.OPENOX_FULL_COPY;
  delete process.env.OPENOX_FULL_COPY;
  try {
    await offlineFixture(true, async ({ host, open, api, say, stopHost }) => {
      const photo = "artifacts/cf30g/off.png", notes = "artifacts/cf30g/off.md";
      await host.profile.writeFile(photo, noisePNG(160, 120, 9));
      await host.profile.writeFile(notes, "# CF-30g off\n");
      const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
      await say(chat, `Reply with: A photo. ![Photo](${photo}) [Notes](${notes})`);
      const page = await open(1280, { phone: true, serviceWorkers: true, hash: `#/c/${chat}` });
      await until(async () => (await imageShown(page, ".inline-image img")).shown, "the photo shown", 15_000);
      await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
      await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(chat)); }, "the chat kept");
      stopHost();
      await page.reload();
      await until(async () => await offlinePage(page), "the offline start");
      await visit(page, [`#/c/${chat}`], 1_000);
      await until(async () => await page.locator(".inline-image img").first().evaluate((image: HTMLImageElement) => image.complete).catch(() => false), "the photo tried", 15_000);
      expect([await page.getByTestId("image-needs-host").count(), (await imageShown(page, ".inline-image img")).shown]).toEqual([0, false]);
      await page.getByRole("link", { name: "Notes" }).first().click();
      await page.getByTestId("file-unavailable").waitFor({ timeout: 15_000 });
      expect(await page.getByTestId("file-needs-host").count()).toBe(0);
      await page.context().close();
    });
  } finally { if (prior === undefined) delete process.env.OPENOX_FULL_COPY; else process.env.OPENOX_FULL_COPY = prior; }
}, 150_000);

// Decision 0107 (0105, step 2, 2d-1): Space pages kept with a full copy (OPENOX_KEPT_PAGES): a browser that keeps everything shows a Space's page without the
// Host, in place, running from the copy with its data as last read; previews are tiles; the apps show a tile until their own viewer (2d-2).
async function keptPagesFixture(work: (fixture: Fixture) => Promise<void>, { pages = true } = {}) {
  const prior = process.env.OPENOX_KEPT_PAGES;
  if (pages) process.env.OPENOX_KEPT_PAGES = "1"; else delete process.env.OPENOX_KEPT_PAGES;
  try { await keptCurrentFixture(work); }
  finally { if (prior === undefined) delete process.env.OPENOX_KEPT_PAGES; else process.env.OPENOX_KEPT_PAGES = prior; }
}
const noRequest = "00000000-0000-4000-8000-000000000000";
/** What the probe page's write (on a revision the slot never had) is told without the Host: that it needs the Host; decision 0107 (2d-3): with kept writes
 * (and step 3's changes), the Host's conflict, as a save made here is checked as the Host would check it. */
const awayWrite = () => process.env.OPENOX_KEPT_WRITES === "1" && process.env.OPENOX_OFFLINE_EDITS === "1" ? "conflict" : "needs_host";
/** A Space page that reads its slot `notes` and shows it, and says what it can reach: its origin, storage and a fetch; Try writes the slot and asks for a proof. */
const probePage = (title: string, extra = "") => `<!doctype html><html><head><title>${title}</title><style>body{margin:8px;font:16px system-ui}main{min-height:240px}</style></head>
<body><main><h1>${title}</h1><p id="notes">waiting</p><p id="origin"></p><p id="storage"></p><p id="fetch"></p><p id="write"></p><p id="proof"></p>
<button id="try" type="button">Try</button>${extra}</main><script>
const show = (id, text) => { document.getElementById(id).textContent = text; };
ox.space.data.read({ purpose: "Show the notes", slot: "notes" }).then(snapshot => show("notes", snapshot.data.notes), error => show("notes", "error " + error.code));
show("origin", String(self.origin));
try { localStorage.getItem("probe"); show("storage", "open"); } catch { show("storage", "blocked"); }
fetch("/api/session").then(() => show("fetch", "reached"), () => show("fetch", "failed"));
document.getElementById("try").addEventListener("click", () => {
  ox.space.data.write({ purpose: "Try a write", slot: "notes", sourceRevision: "${"0".repeat(64)}", requestId: "${noRequest}", data: { notes: "Written away", items: [] } })
    .then(() => show("write", "wrote"), error => show("write", error.code));
  ox.space.data.proof({ purpose: "Try a proof", slot: "notes", requestId: "${noRequest}" }).then(() => show("proof", "proved"), error => show("proof", error.code));
});
</script></body></html>`;
type KeptSpace = { id: string; entry: string; slot: string; data: string };
/** A Space's mark: a small SVG, or (`pad`) one made larger. */
const spaceMark = (fill: string, pad = 0) => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${fill}"/>`
  + `${pad ? `<desc>${"m".repeat(pad)}</desc>` : ""}</svg>`;
/** A Space in the sidebar with this page (and `mark`, its mark), its slot `notes` granted (holding `notes`; or, `shared`, granted the data file of that Space),
 * and its page's reads of it allowed (its bridge and Space data reads ask no more), so the Host lists the slot as readable. */
async function readingSpace(host: Host, api: Fixture["api"], name: string, notes: string, html = probePage(name), mark?: string, shared?: KeptSpace): Promise<KeptSpace> {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), entry = `artifacts/${slug}.html`, data = shared?.data ?? `artifacts/${slug}-notes.json`;
  const icon = `artifacts/${slug}-mark.svg`;
  await host.profile.writeFile(entry, html);
  if (!shared) await host.profile.writeFile(data, JSON.stringify({ version: 1, revision: 0, data: { notes, items: [] }, receipts: [], updatedAt: null, source: null }));
  // Text over 200 KB is written as bytes (the Host keeps such text as a file of bytes).
  if (mark) await host.profile.writeFile(icon, mark.length > 200_000 ? new TextEncoder().encode(mark) : mark);
  const created = await api("/api/spaces", "POST", { name, entryPath: entry, placement: "sidebar", ...mark ? { iconPath: icon } : {} });
  expect(created.status).toBe(201);
  const space = (await created.json() as { space: { id: string; revision: number } }).space;
  const entrySha256 = (await (await api(`/api/spaces/${space.id}/resources`)).json() as { entry: { sha256: string } }).entry.sha256;
  const file = (await (await api(`/api/library?category=documents&q=${encodeURIComponent(data.slice("artifacts/".length, -".json".length))}`)).json() as { items: { id: string; path: string; sha256: string }[] })
    .items.find(item => item.path === data)!;
  expect((await api(`/api/spaces/${space.id}/data/notes`, "PUT", { expectedRevision: space.revision, fileId: file.id, sourceRevision: file.sha256, entrySha256,
    access: "readWrite", confirm: true })).status).toBe(200);
  for (const id of [`ox.space.bridge:${space.id}`, "ox.space.data.read"]) expect((await api("/api/permissions", "PUT", { scope: "action", id, policy: "allow" })).status).toBe(200);
  return { id: space.id, entry, slot: `/api/spaces/${space.id}/data/notes/read`, data };
}
/** A Space's page as the copy keeps it, read with the page's own key (null when it isn't kept): its text, and what's kept with it (of its mark, its revision,
 * type, size, what it takes stored, how many parts it's stored in and whether it was left out for room). */
const storedPage = (page: Page, path: string) => page.evaluate(async path => {
  if (!(await indexedDB.databases()).some(db => db.name === "ox-offline")) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
    type Mark = { revision: string; type: string; size: number; bytes: number; parts: string[]; room?: true };
    type Kept = { size: number; kept: number; parts: string[]; page?: { space: string; policy: string; bridge: string; mark?: Mark } };
    const get = <T>(store: string, key: string) => !db.objectStoreNames.contains(store) ? Promise.resolve(undefined) : new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
    const key = await get<CryptoKey>("keys", "copy"), box = await get<Sealed>("data", "files");
    if (!key || !box) return null;
    const open = async (sealed: Sealed) => new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data));
    const kept = new Map((JSON.parse(new TextDecoder().decode(await open(box))) as { files: [string, Kept][] }).files).get(`page:${path}`);
    if (!kept?.page) return null;
    const parts = await Promise.all(kept.parts.map(id => get<Sealed>("parts", id)));
    if (parts.some(part => !part)) return null;
    const plain = await Promise.all(parts.map(part => open(part!)));
    const { mark, ...rest } = kept.page;
    return { text: new TextDecoder().decode(await new Blob(plain).slice(0, kept.size).arrayBuffer()), kept: kept.kept, ...rest,
      mark: mark ? { revision: mark.revision, type: mark.type, size: mark.size, bytes: mark.bytes, parts: mark.parts.length, room: mark.room === true } : null };
  } finally { db.close(); }
}, path);
/** Seeds what's kept with a Space's page (its policy, its bridge's version; sealed again with the page's own key), as if the copy said so. */
const seedKept = (page: Page, path: string, change: { policy?: string; bridge?: string }) => page.evaluate(async ({ path, change }) => {
  const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
    const get = <T>(store: string, key: string) => new Promise<T>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error);
    });
    const key = await get<CryptoKey>("keys", "copy"), box = await get<Sealed>("data", "files");
    const list = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv }, key, box.data))) as { files: [string, { page: object }][] };
    Object.assign(list.files.find(([name]) => name === `page:${path}`)![1].page, change);
    const iv = crypto.getRandomValues(new Uint8Array(12)), data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(list)));
    await new Promise<void>((resolve, reject) => { const transaction = db.transaction("data", "readwrite"); transaction.objectStore("data").put({ iv, data }, "files");
      transaction.oncomplete = () => resolve(); transaction.onerror = () => reject(transaction.error); });
  } finally { db.close(); }
}, { path, change });
/** Kept here: the Space's page, and (`slot`) the slot its page reads. */
const keptHere = async (page: Page, space: KeptSpace, slot = true) => { await background(page); return !!(await storedPage(page, space.entry)) && (!slot || keeps(await storedCopy(page), space.slot)); };
/** A browser (a paired device, not the Host's own computer) that said yes to a full copy, with its worker (the offline page's, which holds kept pages too): on a
 * computer (1280, a mouse), or on a phone (390, touch); `options`, its language and theme. */
async function keepingBrowser(open: Fixture["open"], hash: string, width = 1280, options: OpenOptions = {}) {
  const page = await open(width, { phone: true, answer: "yes", serviceWorkers: true, hash, ...options });
  await until(async () => await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.includes("kept=1") === true).catch(() => false), "the worker that holds kept pages", 20_000);
  return page;
}
const keptFrame = '[data-testid="canvas-frame"][data-kept]', anyFrame = '[data-testid="canvas-frame"]';
/** What the probe page in this frame says. */
const probed = (page: Page, frame: string, id: string) => page.frameLocator(frame).first().locator(`#${id}`).innerText({ timeout: 2_000 }).catch(() => "");
/** Every frame made without the sandbox attribute from now on, by its address (`unsandboxed` takes them). */
const watchFrames = () => {
  const made: string[] = (window as unknown as { unsandboxed: string[] }).unsandboxed = [];
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) for (const frame of node instanceof Element ? [node, ...node.querySelectorAll("iframe")] : [])
      if (frame instanceof HTMLIFrameElement && !frame.hasAttribute("sandbox")) made.push(frame.getAttribute("src") ?? "");
  }).observe(document, { childList: true, subtree: true });
};
const unsandboxed = (page: Page) => page.evaluate(() => (window as unknown as { unsandboxed: string[] }).unsandboxed.splice(0));
/** The worker handed a page under a new token, as the page hands one: whether it says it holds it, and its answers at that address, twice. */
const workerAnswers = (page: Page, body: string, policy: string) => page.evaluate(async ({ body, policy }) => {
  const worker = (await navigator.serviceWorker.getRegistration("/"))!.active!, token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const held = await new Promise<boolean>(resolve => { const channel = new MessageChannel(); channel.port1.onmessage = event => resolve(event.data?.held === true);
    worker.postMessage({ type: "kept-page", token, body, policy }, [channel.port2]); setTimeout(() => resolve(false), 3_000); });
  const read = async () => { const response = await fetch(`/kept/frame/${token}`); return { body: await response.text(), policy: response.headers.get("content-security-policy") }; };
  return { held, first: await read(), again: await read() };
}, { body, policy });
/** What a /kept/ address answers that the worker doesn't hold: the fixed page under the frame policy. */
const fixed = { body: unavailablePage("kept"), policy: framePolicy };
/** The worker handed these pages under a new token each, as each frame's page hands its own, all before any is asked for: whether it says it holds each, and
 * each address's answers, first and then again. */
const workerHolds = (page: Page, bodies: string[], policy: string) => page.evaluate(async ({ bodies, policy }) => {
  const worker = (await navigator.serviceWorker.getRegistration("/"))!.active!;
  const hold = (body: string) => new Promise<string | null>(resolve => {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join(""), channel = new MessageChannel();
    channel.port1.onmessage = event => resolve(event.data?.held === true ? token : null);
    worker.postMessage({ type: "kept-page", token, body, policy }, [channel.port2]);
    setTimeout(() => resolve(null), 5_000);
  });
  const tokens = await Promise.all(bodies.map(hold));
  const read = (token: string | null) => token ? fetch(`/kept/frame/${token}`).then(response => response.text()) : Promise.resolve(null);
  const first = await Promise.all(tokens.map(read)), again = await Promise.all(tokens.map(read));
  return { held: tokens.map(token => token !== null), first, again };
}, { bodies, policy });
/** A request's frame's address, or "" (a worker's own request has none). */
const frameOf = (request: { frame(): { url(): string } }) => { try { return request.frame().url(); } catch { return ""; } };

test("App shell CF-34 (decision 0107, 2d-1) a browser that keeps everything shows a Space's page without the Host, in place, running from the copy with its slot as last read and the line above it: its frame has no sandbox attribute and a /kept/ address, its origin is opaque with no storage, a fetch fails and nothing reaches the network, a write and a proof get needs_host (with kept writes, the write the Host's conflict for its revision); so does a chat showing the same page, at its height, and the viewer it opens, which Escape in the page closes", async () => {
  await keptPagesFixture(async ({ host, open, api, say, stopHost }) => {
    const notes = `CF-34 notes ${crypto.randomUUID().slice(0, 8)}`, space = await readingSpace(host, api, "CF-34 planner", notes);
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: The planner. ![Planner](${space.entry})`);
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    // Shown once with the Host: its own frame, sandboxed, reading the slot.
    await until(async () => await probed(page, anyFrame, "notes") === notes, "the slot shown with the Host", 20_000);
    expect(await page.locator(anyFrame).first().getAttribute("sandbox")).toBe("allow-scripts allow-popups allow-popups-to-escape-sandbox");
    await until(() => keptHere(page, space), "the page and its slot kept", 30_000);
    // The chat showing it, with the Host: the page's height.
    await visit(page, [`#/c/${chat}`], 1_000);
    await until(async () => await probed(page, anyFrame, "notes") === notes, "the slot in the chat", 20_000);
    const surface = page.getByTestId("canvas-surface").first(), height = () => surface.evaluate(element => (element as HTMLElement).style.height).catch(() => "");
    await until(async () => /^\d+px$/.test(await height()), "the page's height");
    const live = await height();
    await visit(page, ["#/main"], 500);
    const asked: string[] = [];
    page.on("request", request => { if (frameOf(request).includes("/kept/") && !request.isNavigationRequest()) asked.push(request.url()); });
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    // The Space, from the copy, in place, with the line.
    await visit(page, [`#/spaces/${space.id}`], 500);
    await page.locator(keptFrame).waitFor({ timeout: 15_000 });
    expect([await page.locator(keptFrame).getAttribute("sandbox"), (await page.locator(keptFrame).getAttribute("src"))?.startsWith("/kept/frame/")]).toEqual([null, true]);
    await until(async () => await probed(page, keptFrame, "notes") === notes, "the slot as last read", 15_000);
    expect(await page.getByTestId("kept-line").innerText()).toMatch(/^Kept on this device · updated .+ · Changes need your Mac$/);
    expect([await probed(page, keptFrame, "origin"), await probed(page, keptFrame, "storage")]).toEqual(["null", "blocked"]);
    await until(async () => await probed(page, keptFrame, "fetch") === "failed", "the fetch refused");
    await page.frameLocator(keptFrame).locator("#try").click();
    await until(async () => await probed(page, keptFrame, "write") === awayWrite() && await probed(page, keptFrame, "proof") === "needs_host", "a write and a proof need the Host");
    // The chat showing the same page: from the copy too, at the same height.
    await visit(page, [`#/c/${chat}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === notes, "the chat's page from the copy", 15_000);
    await until(async () => await height() === live, "the page's height as with the Host");
    // Opened from its name, the viewer runs it from the copy too; Escape in the page closes it.
    await page.getByTestId("canvas-name").first().click();
    const inViewer = `[data-testid="file-viewer"] ${keptFrame}`;
    await until(async () => await probed(page, inViewer, "notes") === notes, "the viewer's page from the copy", 15_000);
    await page.frameLocator(inViewer).locator("#try").press("Escape");
    await page.getByTestId("file-viewer").waitFor({ state: "detached" });
    expect(asked).toEqual([]);
    await page.context().close();
  });
}, 240_000);

test("App shell CF-34b (decision 0107, 2d-1) a chat showing ten kept pages (nine Spaces', the first twice) runs every one from the copy without the Host, none as its tile: the worker holds a page until each frame it's handed for asks for it (ten handed before any is asked for are each answered once, with its own page), one copy of it for all those frames", async () => {
  await keptPagesFixture(async ({ host, open, api, say, stopHost }) => {
    const spaces: KeptSpace[] = [];
    for (let index = 1; index <= 9; index++) spaces.push(await readingSpace(host, api, `CF-34b page ${index}`, `CF-34b notes ${index}`));
    const shown = [...spaces, spaces[0]!], notes = shown.map(space => `CF-34b notes ${spaces.indexOf(space) + 1}`).join("|");
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: The pages. ${shown.map((space, index) => `![Page ${index + 1}](${space.entry})`).join(" ")}`);
    const page = await keepingBrowser(open, `#/c/${chat}`);
    const read = async (frame: string) => {
      // A chat's frames from the Host load as they come near the screen: each is brought into view first.
      for (let index = 0; index < shown.length; index++) await page.locator(frame).nth(index).scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => {});
      return (await Promise.all(shown.map((_, index) => page.frameLocator(frame).nth(index).locator("#notes").innerText({ timeout: 2_000 }).catch(() => "")))).join("|");
    };
    // Shown with the Host: ten frames, each reading its slot; each page and its slot kept.
    await until(async () => await page.locator(anyFrame).count() === shown.length && await read(anyFrame) === notes, "the ten pages with the Host", 60_000);
    for (const space of spaces) await until(() => keptHere(page, space), `${space.entry} kept`, 60_000);
    // The worker handed ten pages before any is asked for (nine, then the first again): each held, and answered once, with its own page.
    const bodies = [...Array.from({ length: 9 }, (_, index) => `<p>CF-34b held ${index + 1}</p>`), "<p>CF-34b held 1</p>"];
    expect(await workerHolds(page, bodies, framePolicy)).toEqual({ held: bodies.map(() => true), first: bodies, again: bodies.map(() => fixed.body) });
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    // The chat without the Host: every page from the copy, in place, with its slot as last read; none as its tile.
    await visit(page, ["#/main", `#/c/${chat}`], 500);
    await until(async () => await page.locator(keptFrame).count() === shown.length && await read(keptFrame) === notes, "the ten pages from the copy", 60_000);
    expect(await page.getByTestId("kept-tile").count()).toBe(0);
    await page.context().close();
  });
}, 300_000);

test("App shell CF-35 (decision 0107, 2d-1) the Host back while a kept page shows, in its Space and in a chat: the line says your Mac is back, with Show live; the page isn't swapped by itself (what was done in it stays); Show live shows the live frame from the Host, sandboxed", async () => {
  await keptPagesFixture(async ({ host, open, api, say, stopHost, startHost }) => {
    const notes = "CF-35 notes", space = await readingSpace(host, api, "CF-35 planner", notes);
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: The planner. ![Planner](${space.entry})`);
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    await until(async () => await probed(page, anyFrame, "notes") === notes, "the slot shown with the Host", 20_000);
    await until(() => keptHere(page, space), "kept", 30_000);
    // The chat shown with the Host too, so it opens without it.
    await visit(page, [`#/c/${chat}`], 1_000);
    await until(async () => await probed(page, anyFrame, "notes") === notes, "the chat's page with the Host", 20_000);
    for (const where of [`#/spaces/${space.id}`, `#/c/${chat}`]) {
      stopHost();
      await until(async () => await hostAwayNow(page), "the Host away", 20_000);
      await visit(page, ["#/main", where], 500);
      await until(async () => await probed(page, keptFrame, "notes") === notes, `${where} from the copy`, 20_000);
      await page.frameLocator(keptFrame).locator("#try").click();
      await until(async () => await probed(page, keptFrame, "write") === awayWrite(), `${where}: the page used`);
      await startHost();
      await until(async () => (await page.getByTestId("kept-line").innerText().catch(() => "")).startsWith("Your Mac is back"), `${where}: the line says the Mac is back`, 30_000);
      await page.getByTestId("kept-show-live").waitFor();
      await Bun.sleep(3_000);
      expect([where, await page.locator(keptFrame).count(), await probed(page, keptFrame, "write")]).toEqual([where, 1, awayWrite()]);
      await page.getByTestId("kept-show-live").click();
      const liveFrame = page.locator(`${anyFrame}:not([data-kept])`);
      await liveFrame.waitFor({ timeout: 15_000 });
      expect([where, await liveFrame.getAttribute("sandbox"), (await liveFrame.getAttribute("src"))?.startsWith("/api/files/frame?")])
        .toEqual([where, "allow-scripts allow-popups allow-popups-to-escape-sandbox", true]);
      await until(async () => await probed(page, anyFrame, "notes") === notes && await probed(page, anyFrame, "write") === "", `${where}: the live page`, 20_000);
      expect([where, await page.locator(keptFrame).count(), await page.getByTestId("kept-line").count()]).toEqual([where, 0, 0]);
    }
    await page.context().close();
  });
}, 300_000);

test("App shell CF-36 (decision 0107, 2d-1) kept pages stay current: a page changed on the Host and a slot written on another device are read again in the background, only that Space's (and another's granted the same data file); a permission that decides what pages read without asking changed on the Host makes the copy read its Spaces again, and a slot no longer read so leaves it at once; a page kept with another version of the Host's bridge is read again when shown and by filling; filling reads in a Space never shown here, its page and readable slot, and without the Host it runs from the copy; a slot whose read asks isn't kept, and its read gets needs_host", async () => {
  await keptPagesFixture(async ({ host, open, api, stopHost }) => {
    const shown = await readingSpace(host, api, "CF-36 shown", "CF-36 shown notes"), filled = await readingSpace(host, api, "CF-36 filled", "CF-36 filled notes");
    const asking = await readingSpace(host, api, "CF-36 asking", "CF-36 asking notes");
    // Another Space, with its own page, whose slot is granted the shown one's data file.
    const sharing = await readingSpace(host, api, "CF-36 sharing", "CF-36 shown notes", probePage("CF-36 sharing"), undefined, shown);
    expect((await api("/api/permissions", "PUT", { scope: "action", id: `ox.space.bridge:${asking.id}`, policy: "ask" })).status).toBe(200);
    const page = await keepingBrowser(open, `#/spaces/${shown.id}`);
    await until(() => keptHere(page, shown), "the shown Space kept", 30_000);
    // Shown once with the Host, a Space whose page's reads ask: its page is kept, its slot isn't.
    await visit(page, [`#/spaces/${asking.id}`], 1_000);
    await until(async () => { await background(page); return !!(await storedPage(page, asking.entry)); }, "the asking Space's page kept", 30_000);
    await visit(page, ["#/main"], 500);
    // Filling reads in the Space never shown here (and the others in the sidebar and tabs).
    await until(() => keptHere(page, filled), "the Space never shown here filled in", 90_000);
    await until(() => keptHere(page, sharing), "the Space sharing the shown one's data file filled in", 60_000);
    for (const name of ["trip-planner", "finance-tracker", "running-plan"]) await until(async () => !!(await storedPage(page, `artifacts/${name}.html`)), `${name} filled in`, 60_000);
    expect(keeps(await storedCopy(page), asking.slot)).toBe(false);
    await Bun.sleep(3_000);
    const reads = readsOf(page), ours = [shown.entry, filled.entry, asking.entry, sharing.entry];
    // The pages read into the copy (`kept=1`), of these Spaces.
    const framesRead = (list: string[]) => list.filter(read => read.startsWith("/api/files/frame?")).map(read => new URL(read, "http://x").searchParams)
      .filter(query => query.get("kept") === "1" && ours.includes(query.get("path")!)).map(query => query.get("path"));
    // Another device writes its slot: that Space's slot is read again, and the slot of the other Space granted the same data file, not the others', and no page.
    const before = reads.length, snapshot = await (await api(shown.slot)).json() as { sourceRevision: string };
    expect((await api(`/api/spaces/${shown.id}/data/notes/write`, "POST", { sourceRevision: snapshot.sourceRevision, requestId: crypto.randomUUID(),
      data: { notes: "CF-36 written elsewhere", items: [] }, confirm: true })).status).toBe(200);
    await until(async () => {
      await background(page);
      const found = (await storedCopy(page, "CF-36 written elsewhere"))?.found ?? [];
      return found.includes(shown.slot) && found.includes(sharing.slot);
    }, "the written slot read again, in both Spaces granted its data file", 30_000);
    await Bun.sleep(3_000);
    const after = reads.slice(before);
    expect([after.includes(shown.slot), after.includes(sharing.slot), after.includes(filled.slot), framesRead(after)]).toEqual([true, true, false, []]);
    // A permission that decides what pages read without asking changes on the Host: the copy reads its Spaces again, and a slot their pages no longer read so
    // leaves it at once (one Space's bridge, then Space data reads for all); allowed again, it's kept again.
    const slotsKept = async () => { await background(page); const copy = await storedCopy(page); return `${keeps(copy, shown.slot)},${keeps(copy, filled.slot)}`; };
    const permit = async (id: string, policy: "allow" | "ask") => expect((await api("/api/permissions", "PUT", { scope: "action", id, policy })).status).toBe(200);
    await permit(`ox.space.bridge:${shown.id}`, "ask");
    await until(async () => await slotsKept() === "false,true", "the shown Space's slot gone, the other's kept", 20_000);
    await permit(`ox.space.bridge:${shown.id}`, "allow");
    await until(async () => await slotsKept() === "true,true", "kept again", 30_000);
    await permit("ox.space.data.read", "ask");
    await until(async () => await slotsKept() === "false,false", "every slot gone", 20_000);
    await permit("ox.space.data.read", "allow");
    await until(async () => await slotsKept() === "true,true", "every slot kept again", 30_000);
    // A page kept with another version of the Host's bridge: read again when shown, and by filling after a start; no other page.
    const bridge = ((await (await api("/api/settings")).json()) as { pageBridge: string }).pageBridge, stale = "0".repeat(64);
    await seedKept(page, shown.entry, { bridge: stale });
    let from = reads.length;
    await visit(page, [`#/spaces/${shown.id}`], 1_000);
    await until(async () => (await storedPage(page, shown.entry))?.bridge === bridge, "the shown page read again", 30_000);
    await visit(page, ["#/main"], 500);
    await Bun.sleep(3_000);
    expect(framesRead(reads.slice(from))).toEqual([shown.entry]);
    await seedKept(page, filled.entry, { bridge: stale });
    from = reads.length;
    await page.reload();
    await until(async () => (await storedPage(page, filled.entry))?.bridge === bridge, "the filled page read again", 30_000);
    await Bun.sleep(3_000);
    expect(framesRead(reads.slice(from))).toEqual([filled.entry]);
    // The shown Space's page changes on the Host: read again in the background, and no other page; its slot leaves the copy (its grant was for the page
    // before, so the Space no longer lists it).
    from = reads.length;
    expect((await api(`/api/files/content?path=${encodeURIComponent(shown.entry)}&overwrite=1`, "PUT", probePage("CF-36 shown", "<p>CF-36 changed on the Host</p>"))).status).toBe(201);
    await until(async () => (await storedPage(page, shown.entry))?.text.includes("CF-36 changed on the Host") === true, "the changed page read again", 30_000);
    await until(async () => await slotsKept() === "false,true", "the changed page's slot gone", 20_000);
    await Bun.sleep(3_000);
    expect(framesRead(reads.slice(from))).toEqual([shown.entry]);
    // Without the Host: the Space never shown here runs from the copy; the asking one's read needs the Host; the shown one as changed, its slot's read needing
    // the Host too.
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await visit(page, [`#/spaces/${filled.id}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === "CF-36 filled notes", "the filled Space from the copy", 20_000);
    await visit(page, [`#/spaces/${sharing.id}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === "CF-36 written elsewhere", "the Space sharing the data file, as written elsewhere", 20_000);
    await visit(page, [`#/spaces/${asking.id}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === "error needs_host", "the asking slot's read needs the Host", 20_000);
    await visit(page, [`#/spaces/${shown.id}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === "error needs_host"
      && (await page.frameLocator(keptFrame).first().locator("main").innerText().catch(() => "")).includes("CF-36 changed on the Host"), "the shown Space as changed", 20_000);
    await page.context().close();
  });
}, 300_000);

test("App shell CF-37 (decision 0107, 2d-1) nothing of a kept page or its data is stored in the clear, and it goes each time the copy does (Clear, which takes a kept page shown away off the screen at once; the gate off, signing out, a revoked device, 30 days without the Host, a reset); a phone's browser doesn't keep a 3 MB page, which says when it will be available; a browser that said no keeps nothing", async () => {
  await keptPagesFixture(async ({ host, open, api, ids, stopHost, startHost }) => {
    const marker = `CF-37 zephyr ${crypto.randomUUID().slice(0, 8)}`, notes = `CF-37 notes ${crypto.randomUUID().slice(0, 8)}`;
    const space = await readingSpace(host, api, "CF-37 private", notes, probePage("CF-37 private", `<p>${marker}</p>`));
    // A page of 3 MB as the Host frames it: its picture inlined.
    await host.profile.writeFile("artifacts/cf-37-big-photo.png", new Uint8Array(3 * 1024 * 1024).fill(7));
    const big = await readingSpace(host, api, "CF-37 big", "CF-37 big notes", probePage("CF-37 big", `<img src="cf-37-big-photo.png" alt="">`));
    const away = async (page: Page) => { stopHost(); await until(async () => await hostAwayNow(page), "the Host away", 20_000); };
    const waitsForHost = async (page: Page, id: string) => {
      await visit(page, ["#/main", `#/spaces/${id}`], 1_000);
      await until(async () => (await page.getByTestId("canvas-surface").innerText().catch(() => "")).includes(awayLine), "the page says when it will be available", 15_000);
      expect([await page.locator(keptFrame).count(), await page.getByTestId("kept-tile").count(), await page.getByTestId("kept-line").count()]).toEqual([0, 0, 0]);
    };
    // A phone's browser (touch) that keeps everything: a 3 MB page isn't kept (more than it reads at once), and without the Host it says so.
    const phone = await keepingBrowser(open, `#/spaces/${big.id}`, 390);
    await until(async () => await probed(phone, anyFrame, "notes") === "CF-37 big notes", "the big page shown", 20_000);
    await Bun.sleep(5_000);
    await background(phone);
    expect([await storedPage(phone, big.entry), keeps(await storedCopy(phone), big.slot)]).toEqual([null, false]);
    // A browser that said no: nothing of a page kept.
    const declined = await open(1280, { phone: true, serviceWorkers: true, hash: `#/spaces/${space.id}` });
    await until(async () => await probed(declined, anyFrame, "notes") === notes, "the page shown where the browser said no", 20_000);
    await Bun.sleep(5_000);
    await background(declined);
    expect([await storedPage(declined, space.entry), keeps(await storedCopy(declined), space.slot)]).toEqual([null, false]);
    await away(phone);
    await waitsForHost(phone, big.id);
    await until(async () => await hostAwayNow(declined), "the Host away for the browser that said no", 20_000);
    await waitsForHost(declined, space.id);
    await phone.context().close();
    await declined.context().close();
    await startHost();
    // Kept: nothing of the page or its data in the clear.
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    const keep = async (when: string, on = page) => {
      await visit(on, ["#/main", `#/spaces/${space.id}`], 1_000);
      await until(() => keptHere(on, space), `kept ${when}`, 30_000);
    };
    const gone = (when: string, on = page) => until(async () => { await background(on); return !(await storedPage(on, space.entry)) && !keeps(await storedCopy(on), space.slot); }, `gone: ${when}`, 30_000);
    await until(() => keptHere(page, space), "kept", 30_000);
    expect(await inTheClear(page, [marker, notes, "cf-37", "page:", "text/html", "allow-scripts", "frame-ancestors", "oxKept", "/api/spaces", "/data/notes"])).toEqual([]);
    // Clear, with the page shown away from the copy (Data controls over it): it leaves the screen at once, the Space saying when it will be available.
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await visit(page, ["#/main", `#/spaces/${space.id}`], 1_000);
    await until(async () => await probed(page, keptFrame, "notes") === notes, "the kept page shown away", 20_000);
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-clear").click({ timeout: 15_000 });
    await page.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => await page.locator(keptFrame).count() === 0 && (await page.getByTestId("canvas-surface").innerText().catch(() => "")).includes(awayLine),
      "the kept page off the screen at once", 5_000);
    await gone("Clear");
    await page.keyboard.press("Escape");
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 30_000);
    // The gate off (the full copy stays), then on again.
    await keep("before the gate off");
    const restart = async (value: string) => { process.env.OPENOX_KEPT_PAGES = value; stopHost(); await Bun.sleep(500); await startHost(); };
    await restart("0");
    await gone("the gate off");
    expect(keeps(await storedCopy(page), `/api/conversations/${ids.main}`) || keeps(await storedCopy(page), "/api/settings")).toBe(true);
    await restart("1");
    // Signing out.
    await keep("before signing out");
    await visit(page, ["#/settings/general"]);
    await page.getByTestId("muse-settings-logout").click();
    await page.getByTestId("dialog").locator('button[type="submit"]').click();
    await until(async () => await storedFiles(page) === null && await storedCopy(page) === null, "everything gone after signing out");
    await page.context().close();
    // A device the Host no longer knows: its next read is refused, and everything goes.
    const revoked = await keepingBrowser(open, `#/spaces/${space.id}`);
    await keep("before the device is revoked", revoked);
    await revoked.route(`**/api/conversations/${ids.sides[0]}`, route => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "Device revoked" }) }));
    await visit(revoked, [`#/c/${ids.sides[0]}`], 500);
    await until(async () => await storedFiles(revoked) === null && await storedCopy(revoked) === null, "everything gone once revoked");
    await revoked.context().close();
    // 30 days without the Host: an offline start wipes it all, the page and its data too.
    const later = await keepingBrowser(open, `#/spaces/${space.id}`);
    await keep("before 30 days", later);
    await until(async () => await later.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the offline page");
    stopHost();
    await later.clock.install({ time: Date.now() + 31 * day });
    await later.reload();
    await later.getByTestId("offline-no-copy").waitFor({ timeout: 15_000 });
    expect([await storedFiles(later), await storedCopy(later)]).toEqual([null, null]);
    await later.context().close();
    await startHost();
    // A reset of the workspace (here from another device), with this page still open on the Host, as are those the browsers above left there.
    const reset = await keepingBrowser(open, `#/spaces/${space.id}`);
    await keep("before a reset", reset);
    const reloaded = reset.waitForEvent("load", { timeout: 30_000 }).then(() => true, () => false);
    let preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    for (const end = Date.now() + 15_000; preparing.status === 409 && Date.now() < end;) {
      await Bun.sleep(500);
      preparing = await api("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    }
    expect(preparing.status).toBe(201);
    const prepared = await preparing.json() as { requestId: string; confirmationId: string; inventory: unknown; profileId: string; epoch: number };
    const confirmed = await api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId, inventory: prepared.inventory,
      profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect([confirmed.status, confirmed.status === 200 ? "" : await confirmed.text()]).toEqual([200, ""]);
    expect(await reloaded).toBe(true);
    expect(await storedPage(reset, space.entry)).toBeNull();
    await reset.context().close();
  });
}, 480_000);

test("App shell CF-38 (decision 0107, 2d-1) a frame without the sandbox attribute is made only at a /kept/ address the worker holds: the worker answers its fixed page for a policy without sandbox, one with allow-same-origin, a stale token and an unknown one, and such a page shows the Space's tile; with the worker gone before opening, and in the iPhone app (no worker), no such frame is made and the Space shows its tile (its mark as kept, its name), saying it's there when the Mac is back", async () => {
  await keptPagesFixture(async ({ host, open, api, stopHost }) => {
    const space = await readingSpace(host, api, "CF-38 planner", "CF-38 notes", probePage("CF-38 planner"), spaceMark("#2f7d5b"));
    // The iPhone app keeps it (it keeps everything), though until its own viewer it can't run it.
    const app = await open(390, { native: true, phone: true, network: { fill: true }, hash: `#/spaces/${space.id}` });
    await until(async () => await probed(app, anyFrame, "notes") === "CF-38 notes", "shown in the app", 20_000);
    await until(async () => await keptHere(app, space) && (await storedPage(app, space.entry))?.mark?.parts === 1, "kept in the app, with its mark", 30_000);
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    await until(() => keptHere(page, space), "kept in the browser", 30_000);
    for (const each of [app, page]) await each.evaluate(watchFrames);
    const safe = (await storedPage(page, space.entry))!.policy;
    expect(safe).toBe(framePolicy);
    stopHost();
    await until(async () => await hostAwayNow(page) && await hostAwayNow(app), "the Host away", 20_000);
    // The app: its tile, and no frame without the attribute.
    await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
    const tile = (on: Page) => on.getByTestId("kept-tile").first();
    await tile(app).waitFor({ timeout: 15_000 });
    expect([await tile(app).innerText(), await unsandboxed(app)]).toEqual([expect.stringContaining(awayLine), []]);
    expect(await tile(app).innerText()).toContain("CF-38 planner");
    const art = tile(app).locator("img.kept-tile-art");
    await until(async () => await art.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0 && image.src.startsWith("blob:")).catch(() => false), "the mark as kept");
    await app.context().close();
    // The worker's own answers (nothing else answers now): what it holds once, then its fixed page; its fixed page for each unsafe policy and an unknown token.
    expect(await workerAnswers(page, "<p>held</p>", safe)).toEqual({ held: true, first: { body: "<p>held</p>", policy: safe }, again: fixed });
    const unsafe = ["default-src 'none'; script-src 'unsafe-inline'", safe.replace("sandbox allow-scripts", "sandbox allow-scripts allow-same-origin")];
    for (const policy of unsafe) expect([policy, await workerAnswers(page, "<p>unsafe</p>", policy)]).toEqual([policy, { held: true, first: fixed, again: fixed }]);
    expect(await page.evaluate(async () => { const response = await fetch("/kept/frame/0123456789abcdef0123456789abcdef"); return { body: await response.text(), policy: response.headers.get("content-security-policy") }; })).toEqual(fixed);
    // A kept policy without sandbox, and one with allow-same-origin (seeded): neither runs (the page doesn't hand it on, and the worker would answer its fixed
    // page), so the Space shows its tile.
    for (const policy of unsafe) {
      await seedKept(page, space.entry, { policy });
      await visit(page, ["#/main", `#/spaces/${space.id}`], 1_000);
      await tile(page).waitFor({ timeout: 15_000 });
      expect([policy, await tile(page).innerText(), await unsandboxed(page)]).toEqual([policy, expect.stringContaining(awayLine), []]);
    }
    // The page as kept runs again; then the worker gone before opening: no frame without the attribute, and the tile.
    await seedKept(page, space.entry, { policy: safe });
    await visit(page, ["#/main", `#/spaces/${space.id}`], 1_000);
    await until(async () => await probed(page, keptFrame, "notes") === "CF-38 notes", "run from the copy", 15_000);
    await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration("/"))?.unregister(); });
    await visit(page, ["#/main"], 500);
    await unsandboxed(page);
    await visit(page, [`#/spaces/${space.id}`], 1_000);
    await tile(page).waitFor({ timeout: 15_000 });
    expect([await tile(page).innerText(), await unsandboxed(page), await page.locator(keptFrame).count()]).toEqual([expect.stringContaining(awayLine), [], 0]);
    await page.context().close();
  });
}, 240_000);

test("App shell CF-39 (decision 0107, 2d-1) without the Host, the Library's Space previews are tiles on every client: each with its mark (as kept with its page; a globe without one, or for one over 256 KB) and name, and the kept time for a Space kept here, or that it's there when the Mac is back; nothing runs in a preview; with the Host back the previews show again", async () => {
  await keptPagesFixture(async ({ host, open, api, ids, stopHost, startHost }) => {
    const trip = ids.spaces["Trip planner"]!;
    // Two Spaces with marks: a small one, kept with the page; one over 256 KB, which isn't.
    const marked = await readingSpace(host, api, "CF-39 marked", "CF-39 notes", probePage("CF-39 marked"), spaceMark("#b0462c"));
    const large = await readingSpace(host, api, "CF-39 large mark", "CF-39 notes", probePage("CF-39 large mark"), spaceMark("#3a5fb0", 300 * 1024));
    const browser = await keepingBrowser(open, `#/spaces/${trip}`), app = await open(390, { native: true, phone: true, network: { fill: true }, hash: `#/spaces/${trip}` });
    for (const page of [browser, app]) {
      await until(async () => { await background(page); return !!(await storedPage(page, "artifacts/trip-planner.html")); }, "a Space kept", 30_000);
      for (const space of [marked, large]) await visit(page, [`#/spaces/${space.id}`], 1_000);
      await until(async () => { await background(page); return (await storedPage(page, marked.entry))?.mark?.parts === 1 && (await storedPage(page, large.entry))?.mark?.parts === 0; },
        "the small mark kept with its page, the large one not", 30_000);
      await visit(page, ["#/library/spaces"], 1_500);
      await page.locator(".library-space-frame").first().waitFor();
      await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/spaces"); }, "the Spaces list kept");
    }
    // Only the Space shown counts as kept here (filling may read in others: they're kept too, and say so).
    stopHost();
    for (const page of [browser, app]) {
      await until(async () => await hostAwayNow(page), "the Host away", 20_000);
      await visit(page, ["#/main", "#/library/spaces"], 1_500);
      for (const [name, id] of Object.entries(ids.spaces)) {
        const tile = page.getByTestId(`library-space-${id}`).first().getByTestId("kept-tile");
        await tile.waitFor({ timeout: 15_000 });
        const kept = !!(await storedPage(page, `artifacts/${name.toLowerCase().replace(/ /g, "-")}.html`));
        await until(async () => { const text = await tile.innerText(); return text.includes(name) && (kept ? /Kept on this (device|iPhone) · updated /.test(text) : text.includes(awayLine)); },
          `${name}'s tile`, 10_000);
        expect(await tile.locator("svg, img").count()).toBeGreaterThan(0);
      }
      expect((await page.getByTestId(`library-space-${trip}`).first().getByTestId("kept-tile").innerText())).toMatch(/Kept on this (device|iPhone) · updated /);
      const preview = (space: KeptSpace) => page.getByTestId(`library-space-${space.id}`).first().getByTestId("kept-tile");
      await until(async () => await preview(marked).locator("img.kept-tile-art").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0
        && image.src.startsWith("blob:")).catch(() => false), "the mark kept with its page", 10_000);
      await until(async () => /Kept on this (device|iPhone) · updated /.test(await preview(large).innerText()), "the large mark's Space kept");
      expect([await preview(large).locator("img").count(), await preview(large).locator("svg").count()]).toEqual([0, 1]);
      expect(await page.locator(".library-space-thumb iframe").count()).toBe(0);
    }
    await startHost();
    for (const page of [browser, app]) await until(async () => await page.locator(".library-space-thumb iframe").count() > 0, "the previews again", 30_000);
    await browser.context().close();
    await app.context().close();
  });
}, 240_000);

test("App shell CF-40 (decision 0107, 2d-1) with OPENOX_KEPT_PAGES off and the full copy on, or the full copy off, nothing of a page is kept, as before: without the Host a Space's frame says it waits for the Host, every frame has the sandbox attribute, and nothing asks for a /kept/ address", async () => {
  const runs: [string, (work: (fixture: Fixture) => Promise<void>) => Promise<void>][] = [
    ["kept pages off", work => keptPagesFixture(work, { pages: false })],
    ["the full copy off", async work => {
      const prior = { pages: process.env.OPENOX_KEPT_PAGES, full: process.env.OPENOX_FULL_COPY };
      process.env.OPENOX_KEPT_PAGES = "1";
      delete process.env.OPENOX_FULL_COPY;
      try { await offlineFixture(true, work); }
      finally {
        if (prior.pages === undefined) delete process.env.OPENOX_KEPT_PAGES; else process.env.OPENOX_KEPT_PAGES = prior.pages;
        if (prior.full === undefined) delete process.env.OPENOX_FULL_COPY; else process.env.OPENOX_FULL_COPY = prior.full;
      }
    }]];
  for (const [label, run] of runs) await run(async ({ host, origin, open, api, ids, stopHost }) => {
    expect([label, ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features.keptPages]).toEqual([label, undefined]);
    const space = await readingSpace(host, api, "CF-40 planner", "CF-40 notes");
    expect([label, "readable" in (await (await api(`/api/spaces/${space.id}`)).json() as object)]).toEqual([label, false]);
    expect((await (await fetch(`${origin}/kept/frame/x`)).text()).includes('<script type="module"')).toBe(true);
    const page = await open(1280, { phone: true, answer: "yes", serviceWorkers: true, hash: `#/spaces/${space.id}` });
    await page.addInitScript(watchFrames);
    await page.reload();
    const asked: string[] = [];
    page.on("request", request => { if (new URL(request.url()).pathname.startsWith("/kept/")) asked.push(request.url()); });
    await until(async () => await probed(page, anyFrame, "notes") === "CF-40 notes", "shown with the Host", 20_000);
    await visit(page, [`#/library/spaces`], 1_500);
    await page.locator(".library-space-frame").first().waitFor();
    await visit(page, [`#/c/${ids.main}`, `#/spaces/${space.id}`], 1_000);
    await Bun.sleep(4_000);
    await background(page);
    expect([label, await storedPage(page, space.entry), keeps(await storedCopy(page), space.slot)]).toEqual([label, null, false]);
    stopHost();
    await until(async () => await hostAwayNow(page) || await page.getByTestId("canvas-placeholder").count() > 0, "the Host away", 20_000);
    await visit(page, ["#/main", `#/spaces/${space.id}`], 1_000);
    await page.getByTestId("canvas-placeholder").waitFor({ timeout: 15_000 });
    if (label === "kept pages off") expect(await page.getByTestId("canvas-surface").innerText()).toContain(awayLine);
    await visit(page, ["#/library/spaces"], 1_500);
    expect([label, await page.getByTestId("kept-tile").count(), await page.getByTestId("kept-line").count(), await unsandboxed(page), asked])
      .toEqual([label, 0, 0, [], []]);
    await page.context().close();
  });
}, 300_000);

test("App shell CF-44 (decision 0107, 2d-1) over the files' cap, a Space page filling read in goes first: kept as never opened, it goes before the files opened here, and of two with room for one, the one read in last drops itself; neither is read in again as their Spaces are read again in the background; a page shown counts as opened then, also when it's read again for another version of the Host's bridge; a mark that would push out a page filling read in is left out for room, and kept once its Space is shown", async () => {
  await keptPagesFixture(async ({ host, open, api, ids }) => {
    // The fixture's Spaces out of the sidebar and tabs: filling reads in only this test's.
    for (const id of Object.values(ids.spaces)) {
      const { revision } = await (await api(`/api/spaces/${id}`)).json() as { revision: number };
      expect((await api(`/api/spaces/${id}`, "PATCH", { expectedRevision: revision, placement: "hidden" })).status).toBe(200);
    }
    const shown = await readingSpace(host, api, "CF-44 shown", "CF-44 shown notes"), [one, two] = ["artifacts/cf44/one.md", "artifacts/cf44/two.md"] as const;
    for (const path of [one, two]) await host.profile.writeFile(path, `# ${path}\n`);
    const page = await keepingBrowser(open, "#/main"), reads = readsOf(page);
    const key = (space: KeptSpace) => `page:${space.entry}`, pagesIn = (stored: { paths: string[] }) => stored.paths.filter(path => path.startsWith("page:")).sort();
    /** How often, since `from`, this Space's page was read into the copy (`kept=1`). */
    const readIn = (space: KeptSpace, from = 0) => reads.slice(from).filter(read => read.startsWith("/api/files/frame?")).map(read => new URL(read, "http://x").searchParams)
      .filter(query => query.get("kept") === "1" && query.get("path") === space.entry).length;
    // Filling reads in the Space never shown here: kept as never opened.
    await until(async () => (await storedFiles(page))?.files[key(shown)]?.whole === true, "the Space filled in", 90_000);
    const filled = (await storedFiles(page))!;
    expect([filesOnly(filled.paths), pagesIn(filled), filled.files[key(shown)]!.opened]).toEqual([[], [key(shown)], 0]);
    // Two files opened here.
    for (const path of [one, two]) {
      await viewFile(page, path);
      await page.getByTestId("file-markdown").waitFor();
      await closeFile(page);
      await until(async () => (await storedFiles(page))?.files[path]?.whole === true, `${path} kept`);
    }
    // The Space shown, its page kept with another version of the Host's bridge: read again, and opened as it's kept again (not left as never opened).
    const bridge = ((await (await api("/api/settings")).json()) as { pageBridge: string }).pageBridge;
    await seedKept(page, shown.entry, { bridge: "0".repeat(64) });
    await visit(page, [`#/spaces/${shown.id}`], 1_000);
    await until(async () => (await storedPage(page, shown.entry))?.bridge === bridge, "the shown page read again", 30_000);
    await visit(page, ["#/main"], 500);
    const opened = (await storedFiles(page))!, again = opened.files[key(shown)]!;
    expect([filesOnly(opened.paths), pagesIn(opened), again.kept > filled.files[key(shown)]!.kept, again.opened]).toEqual([[one, two], [key(shown)], true, again.kept]);
    // A cap with room for these and one more page, not two, nor a page and its picture (each takes 64 KB stored, padded).
    const room = opened.files[one]!.bytes + opened.files[two]!.bytes + 2 * again.bytes + 50_000;
    await page.evaluate(room => sessionStorage.setItem("ox.offlineCopy.limits", JSON.stringify({ files: room })), room);
    // A Space with a mark filled in: its page fits and stays, never opened; its picture would push the page out, so it's left out for room (0 bytes).
    const first = await readingSpace(host, api, "CF-44 first", "CF-44 first notes", probePage("CF-44 first"), spaceMark("#6b4fb0"));
    const revision = ((await (await api(`/api/spaces/${first.id}`)).json()) as { iconRevision: string }).iconRevision;
    await until(async () => !!(await storedPage(page, first.entry))?.mark, "the Space with a mark filled in", 60_000);
    const marked = (await storedFiles(page))!;
    expect([(await storedPage(page, first.entry))!.mark, marked.files[key(first)]!.opened, filesOnly(marked.paths), pagesIn(marked)])
      .toEqual([{ revision, type: "", size: 0, bytes: 0, parts: 0, room: true }, 0, [one, two], [key(first), key(shown)].sort()]);
    // Another Space filled in after it, granted its data file: of the two pages filling read in, with room for one, the one read in last drops itself (the
    // first and the files stay).
    const later = await readingSpace(host, api, "CF-44 later", "CF-44 first notes", probePage("CF-44 later"), undefined, first);
    await until(async () => readIn(later) > 0, "the later Space's page read in", 60_000);
    await Bun.sleep(3_000);
    const tie = (await storedFiles(page))!;
    expect([readIn(later), filesOnly(tie.paths), pagesIn(tie)]).toEqual([1, [one, two], [key(first), key(shown)].sort()]);
    // The data file written twice on another device: each time both Spaces are read again in the background, and neither page is read in again.
    const from = reads.length;
    for (const round of [1, 2]) {
      const at = reads.length, snapshot = await (await api(first.slot)).json() as { sourceRevision: string };
      expect((await api(`/api/spaces/${first.id}/data/notes/write`, "POST", { sourceRevision: snapshot.sourceRevision, requestId: crypto.randomUUID(),
        data: { notes: `CF-44 written ${round}`, items: [] }, confirm: true })).status).toBe(200);
      await until(async () => [first, later].every(space => reads.slice(at).includes(`/api/spaces/${space.id}`)), `both Spaces read again (${round})`, 30_000);
      await Bun.sleep(2_000);
    }
    const since = reads.slice(from), times = (space: KeptSpace) => since.filter(read => read === `/api/spaces/${space.id}`).length, settled = (await storedFiles(page))!;
    expect([times(first) >= 2, times(later) >= 2, readIn(first, from), readIn(later, from), filesOnly(settled.paths), pagesIn(settled)])
      .toEqual([true, true, 0, 0, [one, two], [key(first), key(shown)].sort()]);
    // The Space with the mark shown: opened here now, its picture is read and kept, and the file opened least recently goes for it.
    const shownFrom = reads.length;
    await visit(page, [`#/spaces/${first.id}`], 1_000);
    await until(async () => (await storedPage(page, first.entry))?.mark?.parts === 1, "the picture kept once its Space is shown", 30_000);
    const picture = (await storedPage(page, first.entry))!.mark!, last = (await storedFiles(page))!;
    expect([picture.revision, picture.type, picture.bytes > 0, picture.room, readIn(first, shownFrom), filesOnly(last.paths), pagesIn(last)])
      .toEqual([revision, "image/svg+xml", true, false, 0, [two], [key(first), key(shown)].sort()]);
    await page.context().close();
  });
}, 240_000);

// Decision 0107 (0105, step 2, 2d-2): the apps open a kept Space page in a viewer of their own (iPhone build 24, Mac build 27); here their bridge is a stand-in
// (`keptViewer`), so these are the page's side: the tile with Open, what Open hands the app, and what the page tells it as the Host comes and goes and the copy goes.
type KeptOpened = { id: string; page: { length: number; sha256: string }; name: string; policy: string; back: boolean; reads: { slot: string; value: unknown }[];
  sources: { arguments: Record<string, unknown>; value: unknown }[]; text: Record<string, string> };
/** What the page handed the app's viewer (each opening's page as its length and hash), and what it told it since. */
const keptCalls = (page: Page) => page.evaluate(async () => {
  const kept = (window as unknown as { __kept: { parts: { id: string; index: number; count: number; length: number }[]; opens: (Omit<KeptOpened, "page"> & { page: string })[];
    backs: boolean[]; closes: number; lines: string[] } }).__kept;
  const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), byte => byte.toString(16).padStart(2, "0")).join("");
  return { parts: kept.parts, backs: kept.backs, closes: kept.closes, lines: kept.lines,
    opens: await Promise.all(kept.opens.map(async opened => ({ ...opened, page: { length: opened.page.length, sha256: await hash(opened.page) } }))) as KeptOpened[] };
});
/** Closes the app's viewer as Done ("done") or Show live ("live") would. */
const finishViewer = (page: Page, reason: "done" | "live") => page.evaluate(reason => (window as unknown as { __kept: { finish(reason: string): void } }).__kept.finish(reason), reason);
const appTile = (page: Page) => page.getByTestId("kept-tile").first();

test("App shell CF-41a (decision 0107, 2d-2) in the iPhone and Mac apps (their bridge a stand-in), a kept Space page without the Host is its tile with Open: its mark, its name and when it was kept here; Open hands the app's viewer the page as kept, in parts of 4 MB at most, with the policy kept with it, the slot its page reads as last read and the viewer's words, and Done leaves the tile; a chat showing the page and the file viewer offer the same; an app without the viewer says when it will be available, with no Open", async () => {
  await keptPagesFixture(async ({ host, open, api, say, stopHost }) => {
    // A page of over 4 MB as the Host frames it (its picture inlined), so it goes to the app in two parts.
    await host.profile.writeFile("artifacts/cf-41-photo.png", new Uint8Array(3 * 1024 * 1024).fill(7));
    const space = await readingSpace(host, api, "CF-41 planner", "CF-41 notes", probePage("CF-41 planner", `<img src="cf-41-photo.png" alt="">`), spaceMark("#2f7d5b"));
    const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
    await say(chat, `Reply with: The planner. ![Planner](${space.entry})`);
    const apps = [["the iPhone app", "iPhone", await open(390, { native: true, phone: true, network: { fill: true }, keptViewer: true, hash: `#/spaces/${space.id}` })],
      ["the Mac app", "Mac", await open(1280, { mac: true, phone: true, keptViewer: true, hash: `#/spaces/${space.id}` })]] as const;
    const older = await open(390, { native: true, phone: true, network: { fill: true }, hash: `#/spaces/${space.id}` });
    for (const [label, , app] of [...apps, ["an app without the viewer", "", older] as const]) {
      await until(async () => await probed(app, anyFrame, "notes") === "CF-41 notes", `${label}: shown with the Host`, 20_000);
      await until(async () => await keptHere(app, space) && (await storedPage(app, space.entry))?.mark?.parts === 1, `${label}: kept, with its mark`, 60_000);
      await visit(app, [`#/c/${chat}`], 1_000);
      await until(async () => await probed(app, anyFrame, "notes") === "CF-41 notes", `${label}: the chat shown with the Host`, 20_000);
      await app.evaluate(watchFrames);
    }
    const kept = (await storedPage(apps[0][2], space.entry))!;
    stopHost();
    for (const [label, , app] of [...apps, ["an app without the viewer", "", older] as const]) await until(() => hostAwayNow(app), `${label}: the Host away`, 20_000);
    for (const [label, device, app] of apps) {
      // The Space: its tile, with its mark, its name, when it was kept here and Open; nothing runs in the app's own page.
      await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
      await appTile(app).getByTestId("kept-open").waitFor({ timeout: 15_000 });
      expect([label, await appTile(app).innerText()]).toEqual([label, expect.stringMatching(new RegExp(`CF-41 planner\\s+Kept on this ${device} · updated .+\\s+Open`))]);
      await until(async () => await appTile(app).locator("img.kept-tile-art").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0).catch(() => false),
        `${label}: the mark as kept`);
      expect([label, await app.locator(anyFrame).count(), await unsandboxed(app)]).toEqual([label, 0, []]);
      // Open: the page as kept, in two parts, with the policy kept with it, the slot as last read and the viewer's words.
      await appTile(app).getByTestId("kept-open").click();
      await until(async () => (await keptCalls(app)).opens.length === 1, `${label}: given to the viewer`);
      const calls = await keptCalls(app), opened = calls.opens[0]!;
      expect(Reflect.get(opened, "safeSpace") === true).toBe(process.env.OPENOX_SAFE_SPACE === "1");
      expect([label, calls.parts.map(part => [part.id === opened.id, part.index, part.count]), calls.parts.every(part => part.length <= 4 * 1024 * 1024)])
        .toEqual([label, [[true, 0, 2], [true, 1, 2]], true]);
      expect([label, opened.page, opened.policy, opened.name, opened.back]).toEqual([label, { length: kept.text.length, sha256: sha256(kept.text) }, framePolicy, "CF-41 planner", false]);
      expect([label, opened.reads.map(read => [read.slot, (read.value as { data?: { notes?: string } }).data?.notes]), opened.sources]).toEqual([label, [["notes", "CF-41 notes"]], []]);
      expect([label, opened.text]).toEqual([label, { done: "Done", showLive: "Show live", line: expect.stringMatching(new RegExp(`^Kept on this ${device} · updated .+ · Changes need your Mac$`)),
        back: "Your Mac is back", needsHost: "This needs your Mac. It isn't reachable now.", startupError: expect.stringContaining("didn’t finish loading") }]);
      // Done: the tile stays, and nothing was told of the Host.
      await finishViewer(app, "done");
      await Bun.sleep(1_000);
      expect([label, await appTile(app).getByTestId("kept-open").count(), await app.locator(anyFrame).count(), (await keptCalls(app)).backs]).toEqual([label, 1, 0, []]);
      // The chat showing the page, and the file viewer opened from its name: the same tile, and Open hands it over again.
      await visit(app, [`#/c/${chat}`], 1_000);
      await appTile(app).getByTestId("kept-open").click();
      await until(async () => (await keptCalls(app)).opens.length === 2, `${label}: the chat's page given to the viewer`);
      await finishViewer(app, "done");
      await app.getByTestId("canvas-name").first().click();
      await app.locator('[data-testid="file-viewer"] [data-testid="kept-tile"] [data-testid="kept-open"]').click();
      await until(async () => (await keptCalls(app)).opens.length === 3, `${label}: the file viewer's page given to the viewer`);
      expect([label, (await keptCalls(app)).opens.map(each => each.page.sha256 === sha256(kept.text))]).toEqual([label, [true, true, true]]);
      await finishViewer(app, "done");
      await app.keyboard.press("Escape");
      expect([label, await unsandboxed(app)]).toEqual([label, []]);
    }
    // An app without the viewer (before build 24): the tile says when it will be available, with no Open.
    await visit(older, ["#/main", `#/spaces/${space.id}`], 1_000);
    await appTile(older).waitFor({ timeout: 15_000 });
    expect([await appTile(older).innerText(), await appTile(older).getByTestId("kept-open").count()]).toEqual([expect.stringContaining(awayLine), 0]);
    await older.context().close();
    for (const [, , app] of apps) await app.context().close();
  });
}, 360_000);

test("App shell CF-41b (decision 0107, 2d-2) while the app's viewer (a stand-in) shows a kept page: the Host back tells it, so its line offers Show live, and the Space behind goes live; Show live leaves the live page; the Host away again tells it too; the copy cleared closes it; a page the app refuses, one kept with another version of the Host's bridge and one under a kept policy that doesn't sandbox it say when they will be available, with no Open", async () => {
  await keptPagesFixture(async ({ host, open, api, stopHost, startHost }) => {
    const space = await readingSpace(host, api, "CF-41b planner", "CF-41b notes", probePage("CF-41b planner"), spaceMark("#7d2f5b"));
    const app = await open(390, { native: true, phone: true, network: { fill: true }, keptViewer: true, hash: `#/spaces/${space.id}` });
    await until(async () => await probed(app, anyFrame, "notes") === "CF-41b notes", "shown with the Host", 20_000);
    await until(() => keptHere(app, space), "kept", 60_000);
    const away = async () => { stopHost(); await until(() => hostAwayNow(app), "the Host away", 20_000); };
    const back = async () => { await startHost(); await until(async () => !await hostAwayNow(app), "the Host back", 30_000); };
    const openKept = async (count: number) => {
      await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
      await appTile(app).getByTestId("kept-open").click({ timeout: 15_000 });
      await until(async () => (await keptCalls(app)).opens.length === count, `opened (${count})`);
    };
    await away();
    await openKept(1);
    // The Host back: the app is told, and the Space behind it goes live.
    await back();
    await until(async () => (await keptCalls(app)).backs.join() === "true", "the viewer told the Host is back", 20_000);
    await until(async () => await app.locator(`${anyFrame}:not([data-kept])`).count() === 1 && await probed(app, anyFrame, "notes") === "CF-41b notes", "the live page behind it", 30_000);
    expect(await app.getByTestId("kept-tile").count()).toBe(0);
    // Show live: the live page stays (it isn't loaded again).
    const loads: string[] = [];
    app.on("request", request => { if (new URL(request.url()).pathname === "/api/files/frame") loads.push(request.url()); });
    await finishViewer(app, "live");
    await Bun.sleep(2_000);
    expect([loads, await probed(app, anyFrame, "notes")]).toEqual([[], "CF-41b notes"]);
    // Away again with it open, then back: told each time.
    await away();
    await openKept(2);
    await back();
    await away();
    await until(async () => (await keptCalls(app)).backs.join() === "true,true,false", "the viewer told of each change", 20_000);
    // The copy cleared while it's open (the Host back meanwhile): the app closes it.
    await back();
    await until(async () => (await keptCalls(app)).backs.join() === "true,true,false,true", "the viewer told the Host is back again", 20_000);
    await visit(app, ["#/settings/data"], 1_000);
    await app.getByTestId("data-copy-clear").click();
    await app.getByTestId("data-copy-clear-confirm").locator('button[type="submit"]').click();
    await until(async () => (await keptCalls(app)).closes === 1, "the viewer closed with the copy", 15_000);
    await app.keyboard.press("Escape");
    // Kept again, then a page the app refuses (its policy, or no room): when it will be available.
    await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
    await until(() => keptHere(app, space), "kept again", 60_000);
    await away();
    await app.evaluate(() => { (window as unknown as { __kept: { refuse: boolean } }).__kept.refuse = true; });
    await openKept(3);
    await until(async () => (await appTile(app).innerText().catch(() => "")).includes(awayLine), "refused: when it will be available", 15_000);
    expect(await appTile(app).getByTestId("kept-open").count()).toBe(0);
    // A page kept with another version of the Host's bridge (its calls wouldn't reach the viewer), then under a kept policy that doesn't sandbox it: no Open,
    // and nothing handed over.
    const kept = (await storedPage(app, space.entry))!;
    for (const change of [{ bridge: "0".repeat(64) }, { policy: "default-src 'none'; script-src 'unsafe-inline'" }]) {
      await seedKept(app, space.entry, { bridge: kept.bridge, policy: kept.policy, ...change });
      await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
      await until(async () => (await appTile(app).innerText().catch(() => "")).includes(awayLine), `${Object.keys(change)[0]}: when it will be available`, 15_000);
      expect([change, await appTile(app).getByTestId("kept-open").count(), (await keptCalls(app)).opens.length]).toEqual([change, 0, 3]);
    }
    await app.context().close();
  });
}, 360_000);

// Decision 0107 (0105, step 2, 2d-3): a kept Space page's save made while the Host can't be reached waits with this device's changes (OPENOX_KEPT_WRITES, with
// OPENOX_OFFLINE_EDITS) and goes when it's back, one change per slot; the Host may ask about it, and the person answers in the workspace, at the Space.
async function keptWritesFixture(work: (fixture: Fixture) => Promise<void>, { writes = true } = {}) {
  const prior = ["OPENOX_OFFLINE_EDITS", "OPENOX_KEPT_WRITES"].map(key => [key, process.env[key]] as const);
  process.env.OPENOX_OFFLINE_EDITS = "1";
  if (writes) process.env.OPENOX_KEPT_WRITES = "1"; else delete process.env.OPENOX_KEPT_WRITES;
  try { await keptPagesFixture(work); }
  finally { for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
}
/** A Space page that reads its slot `notes` and shows it, and saves it: on the revision it read last (Save), on the first it read (Stale), as its last save
 * again (Again), or that request with other notes (Other); Read reads it again. Each call's answer is `#result`, after a count. */
const writerPage = (title: string, items: { id: string; text: string; checked: boolean }[] = []) => `<!doctype html><html><head><title>${title}</title><style>body{margin:8px;font:16px system-ui}main{min-height:240px}</style></head>
<body><main><h1>${title}</h1><p id="notes">waiting</p><p id="result">0</p><input id="text" aria-label="Notes">
<button id="save" type="button">Save</button><button id="stale" type="button">Stale</button><button id="again" type="button">Again</button><button id="other" type="button">Other</button>
<button id="read" type="button">Read</button></main><script>
const show = (id, text) => { document.getElementById(id).textContent = text; };
const uuid = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
let results = 0, first = "", revision = "", last = null;
const result = text => show("result", ++results + " " + text);
const failed = error => result("error " + error.code + " " + error.message);
const read = asked => ox.space.data.read({ purpose: "Show the notes", slot: "notes" }).then(snapshot => {
  first = first || snapshot.sourceRevision; revision = snapshot.sourceRevision; show("notes", snapshot.data.notes);
  if (asked) result(JSON.stringify({ notes: snapshot.data.notes, revision: snapshot.sourceRevision, pending: snapshot.pending === true }));
}, error => { show("notes", "error " + error.code); if (asked) failed(error); });
const save = (sourceRevision, requestId, notes) => {
  last = { sourceRevision, requestId, notes };
  return ox.space.data.write({ purpose: "Save the notes", slot: "notes", sourceRevision, requestId, data: { notes, items: ${JSON.stringify(items)} } }).then(answer => {
    revision = answer.snapshot.sourceRevision;
    result(JSON.stringify({ keys: Object.keys(answer).sort(), inputApplied: answer.inputApplied, historical: answer.historical, pending: answer.snapshot.pending === true,
      revision: answer.snapshot.sourceRevision, notes: answer.snapshot.data.notes }));
  }, failed);
};
const typed = () => document.getElementById("text").value;
read(false);
document.getElementById("save").addEventListener("click", () => save(revision, uuid(), typed()));
document.getElementById("stale").addEventListener("click", () => save(first, uuid(), typed()));
document.getElementById("again").addEventListener("click", () => { if (last) save(last.sourceRevision, last.requestId, last.notes); });
document.getElementById("other").addEventListener("click", () => { if (last) save(last.sourceRevision, last.requestId, typed()); });
document.getElementById("read").addEventListener("click", () => read(true));
</script></body></html>`;
type WriterAnswer = { keys?: string[]; inputApplied?: boolean; historical?: boolean; pending?: boolean; revision?: string; notes?: string; error?: string };
/** Presses one of the writer page's buttons in this frame (after typing `notes`), and what its call answered (`error`: its code and message). */
async function pressWriter(page: Page, frame: string, button: "save" | "stale" | "again" | "other" | "read", notes?: string): Promise<WriterAnswer> {
  const inside = page.frameLocator(frame).first(), count = (text: string) => Number(text.split(" ")[0] || 0);
  const before = count(await inside.locator("#result").innerText({ timeout: 10_000 }));
  if (notes !== undefined) await inside.locator("#text").fill(notes);
  await inside.locator(`#${button}`).click();
  let text = "";
  await until(async () => count(text = await inside.locator("#result").innerText({ timeout: 2_000 }).catch(() => "")) > before, `${button} answered`, 15_000);
  const answer = text.slice(text.indexOf(" ") + 1);
  return answer.startsWith("error ") ? { error: answer.slice("error ".length) } : JSON.parse(answer) as WriterAnswer;
}
/** The Space's slot written at the computer while this device can't reach it (its server stopped), as the Space's settings write it. */
async function writeAtComputer(host: Host, space: KeptSpace, notes: string, requestId: string = crypto.randomUUID()) {
  const binding = await host.profile.spaceBinding(space.id, "notes"), now = (await host.profile.spaceData(binding)).snapshot;
  await host.profile.spaceData(binding, { sourceRevision: now.sourceRevision, requestId, data: { notes, items: [] } }, async () => {},
    { kind: "owner", submissionId: requestId });
  host.emit({ type: "library", space: space.id });
}
/** The slot as the Host has it. */
const slotThere = async (host: Host, space: KeptSpace) => (await host.profile.spaceData(await host.profile.spaceBinding(space.id, "notes"))).snapshot.data.notes;
/** This device's kept pages' changes waiting, as stored (decrypted with the page's own key). */
const keptWaiting = async (page: Page) => ((await storedPlainly(page)).waiting ?? []).filter(edit => edit.kind === "space.write") as
  { id: string; item: string; sent?: boolean; asks?: Record<string, unknown>; fields: { slot: string; base: string; data: { notes: string }; allow?: string } }[];
/** The rule for the kept page's saves on the Host. */
const writeRule = (api: Fixture["api"], policy: "allow" | "ask" | "block" | null) => api("/api/permissions", "PUT", { scope: "action", id: "ox.space.data.write", policy });
/** The app's viewer calls the page that opened it, as the app does for its page's data reads and saves (`openoxKeptCall`, with the viewer's id). */
const viewerCall = (page: Page, viewer: string, name: string, args: Record<string, unknown>) => page.evaluate(async ({ viewer, name, args }) =>
  await (window as unknown as { openoxKeptCall?(call: unknown): Promise<unknown> }).openoxKeptCall?.({ viewer, function: name, arguments: args }) ?? null, { viewer, name, args }) as
  Promise<{ ok: true; value: Record<string, unknown> & { sourceRevision: string; data: { notes: string }; pending?: boolean; snapshot?: { sourceRevision: string; pending?: boolean; data: { notes: string } } } }
    | { ok: false; error: { code: string; message: string } } | null>;

test("App shell CF-46 (decision 0107, 2d-3) a browser that keeps everything: a kept Space page saves twice without the Host, answered in the Host's shape with its own revisions and pending, the last save's request repeated answered the same and with other data refused; a second tab of it saving on the revision it read is refused as the Host would; one change waits, made on the Host's revision before the first save, the line and the pill saying so, across a reload; the Host back, it goes once and the slot is kept before the change goes, so a read right after shows the new data, as does the page after a reload; and a save in the kept page then needs the Host", async () => {
  await keptWritesFixture(async ({ host, open, api, stopHost, startHost }) => {
    const space = await readingSpace(host, api, "CF-46 planner", "CF-46 notes", writerPage("CF-46 planner"));
    expect((await writeRule(api, "allow")).status).toBe(200);
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    await until(async () => await probed(page, anyFrame, "notes") === "CF-46 notes", "the slot shown with the Host", 20_000);
    await until(() => keptHere(page, space), "the page and its slot kept", 30_000);
    const other = await page.context().newPage();
    await other.goto(page.url());
    await until(async () => await probed(other, anyFrame, "notes") === "CF-46 notes", "the second tab shown with the Host", 20_000);
    const sent = changesSent(page);
    stopHost();
    for (const tab of [page, other]) {
      await until(() => hostAwayNow(tab), "the Host away", 20_000);
      await visit(tab, ["#/main", `#/spaces/${space.id}`], 500);
      await until(async () => await probed(tab, keptFrame, "notes") === "CF-46 notes", "the slot as last read, from the copy", 15_000);
    }
    const first = await pressWriter(page, keptFrame, "read");
    expect([first.notes, first.pending, /^[a-f0-9]{64}$/.test(first.revision ?? "")]).toEqual(["CF-46 notes", false, true]);
    // Two saves: the Host's shape, each with a revision of this device's, pending.
    const one = await pressWriter(page, keptFrame, "save", "CF-46 first away"), two = await pressWriter(page, keptFrame, "save", "CF-46 second away");
    expect([one.keys, one.inputApplied, one.historical, one.pending, one.notes]).toEqual([["historical", "inputApplied", "snapshot"], true, false, true, "CF-46 first away"]);
    expect([two.inputApplied, two.pending, two.notes, /^pending:/.test(one.revision ?? ""), /^pending:/.test(two.revision ?? ""), one.revision === two.revision])
      .toEqual([true, true, "CF-46 second away", true, true, false]);
    // The last save's request again: the same; with other notes: refused, as the Host refuses another input for a request.
    const again = await pressWriter(page, keptFrame, "again");
    expect([again.inputApplied, again.historical, again.revision, again.notes]).toEqual([true, true, two.revision, "CF-46 second away"]);
    expect((await pressWriter(page, keptFrame, "other", "CF-46 other input")).error).toMatch(/^conflict /);
    // The second tab saves on the revision it read: the Host's conflict.
    expect((await pressWriter(other, keptFrame, "save", "CF-46 stale")).error).toMatch(/^conflict The original Space data changed/);
    // One change waits, on the Host's revision before the first save; the page reads what it saved; the line and the pill say it waits.
    const waiting = await keptWaiting(page);
    expect(waiting.map(edit => [edit.item, edit.fields.slot, edit.fields.base, edit.fields.data.notes])).toEqual([[space.id, "notes", first.revision!, "CF-46 second away"]]);
    const shown = await pressWriter(page, keptFrame, "read");
    expect([shown.notes, shown.pending, shown.revision]).toEqual(["CF-46 second away", true, two.revision]);
    expect([await page.getByTestId("kept-line").innerText(), await waitingLine(page)]).toEqual(["Kept on this device · 1 change waits for your Mac", "1 change waits for your Mac"]);
    await shot(page, "cf46-waiting-1280");
    // Across a reload (the page from the worker, the Host still away).
    await other.reload();
    await visit(other, ["#/main", `#/spaces/${space.id}`], 500);
    await until(async () => await probed(other, keptFrame, "notes") === "CF-46 second away", "what it saved, after a reload", 30_000);
    expect(await other.getByTestId("kept-line").innerText()).toBe("Kept on this device · 1 change waits for your Mac");
    await other.close();
    expect(sent).toEqual([]);
    // The Host back: it goes once; the slot is kept before the change and what it showed go.
    await startHost();
    await until(async () => (await page.getByTestId("kept-line").innerText().catch(() => "")).startsWith("Your Mac is back"), "the line says the Mac is back", 30_000);
    await until(async () => !(await keptWaiting(page)).length, "the change answered", 60_000);
    expect((await storedCopy(page, "CF-46 second away"))?.found).toContain(space.slot);
    const after = await pressWriter(page, keptFrame, "read");
    expect([after.notes, after.pending, /^[a-f0-9]{64}$/.test(after.revision ?? "")]).toEqual(["CF-46 second away", false, true]);
    const went = [...new Map(sent.filter(change => change.kind === "space.write").map(change => [change.id, change])).values()];
    expect([await slotThere(host, space), went.map(change => [change.item, change.fields.base, (change.fields.data as { notes: string }).notes])])
      .toEqual(["CF-46 second away", [[space.id, first.revision, "CF-46 second away"]]]);
    // With the Host back, the kept page's save needs it (the live page saves directly).
    expect((await pressWriter(page, keptFrame, "save", "CF-46 after")).error).toMatch(/^needs_host /);
    await page.reload();
    await until(async () => await probed(page, anyFrame, "notes") === "CF-46 second away", "the page after a reload", 30_000);
    await page.context().close();
  });
}, 300_000);

test("App shell CF-47 (decision 0107, 2d-3) the Host's questions about a kept page's save, in the Space (390 English light, 1280 Chinese dark): the slot changed at the computer meanwhile, Use this change saves it on the Mac's data and Keep my Mac's drops it (the slot kept as the Mac had it, tapped with the Mac away again, which isn't reaching it); the rules asking, Allow saves only that change (the next asks again) and Don't drops it; both, Allow then Use this change saves it, asking nothing more; the Host gone again while a sent change waits for its answer, a save on that slot needs the Host, across a reload; that change's answer lost and the slot written at the computer before it's sent again, it settles with the Mac's data, asking nothing; with OPENOX_KEPT_WRITES off, a save needs the Host as before", async () => {
  await keptWritesFixture(async ({ host, open, api, stopHost, startHost }) => {
    const space = await readingSpace(host, api, "CF-47 planner", "CF-47 notes", writerPage("CF-47 planner"));
    expect((await writeRule(api, "allow")).status).toBe(200);
    const asks = (page: Page) => page.getByTestId("space-asks-notes");
    const away = async (page: Page) => {
      stopHost();
      await until(() => hostAwayNow(page), "the Host away", 20_000);
      if (!await page.locator(keptFrame).count()) await visit(page, ["#/main", `#/spaces/${space.id}`], 500);
      await page.locator(keptFrame).waitFor({ timeout: 15_000 });
      await pressWriter(page, keptFrame, "read");
    };
    const back = async (page: Page) => { await startHost(); await until(async () => !await hostAwayNow(page), "the Host back", 30_000); };
    // The slot changed at the computer meanwhile (390, English light).
    const phone = await keepingBrowser(open, `#/spaces/${space.id}`, 390);
    await until(async () => await probed(phone, anyFrame, "notes") === "CF-47 notes", "shown with the Host", 20_000);
    await until(() => keptHere(phone, space), "kept", 30_000);
    for (const [round, choice] of [[1, "use"], [2, "keep"]] as const) {
      await away(phone);
      expect(await pressWriter(phone, keptFrame, "save", `CF-47 away ${round}`)).toMatchObject({ pending: true });
      await writeAtComputer(host, space, `CF-47 at the Mac ${round}`);
      await back(phone);
      await asks(phone).waitFor({ timeout: 60_000 });
      expect(await asks(phone).innerText()).toContain("“CF-47 planner” changed on your Mac since. Use this change, or keep your Mac's?");
      if (round === 1) await shot(phone, "cf47-changed-390-en-light");
      // Keep my Mac's is tapped once the Mac is away again: the slot as the Mac had it when it asked is kept, which isn't reaching it (the copy's 30 days
      // without it go on from when it last answered).
      if (choice === "keep") { stopHost(); await until(() => hostAwayNow(phone), "the Host away again", 20_000); }
      const tapped = Date.now();
      await asks(phone).getByTestId(choice === "use" ? "space-asks-use" : "space-asks-keep").click();
      await until(async () => !(await keptWaiting(phone)).length, `${choice}: settled`, 60_000);
      expect([choice, await slotThere(host, space), await asks(phone).count()]).toEqual([choice, choice === "use" ? "CF-47 away 1" : "CF-47 at the Mac 2", 0]);
      if (choice === "keep") {
        const kept = await storedCopy(phone, "CF-47 at the Mac 2");
        expect([kept?.found.includes(space.slot), (kept?.reached ?? Infinity) < tapped]).toEqual([true, true]);
        expect((await pressWriter(phone, keptFrame, "read")).notes).toBe("CF-47 at the Mac 2");
        await back(phone);
      }
    }
    await phone.context().close();
    // The rules ask before the page saves (1280, Chinese dark): Allow saves that change only; the next asks again, and Don't drops it.
    expect((await writeRule(api, null)).status).toBe(200);
    const desk = await keepingBrowser(open, `#/spaces/${space.id}`, 1280, { language: "zh", dark: true });
    await until(async () => await probed(desk, anyFrame, "notes") === "CF-47 at the Mac 2", "shown with the Host", 20_000);
    await until(() => keptHere(desk, space), "kept", 30_000);
    for (const [round, choice] of [[1, "allow"], [2, "deny"]] as const) {
      await away(desk);
      expect(await pressWriter(desk, keptFrame, "save", `CF-47 离开时 ${round}`)).toMatchObject({ pending: true });
      await back(desk);
      await asks(desk).waitFor({ timeout: 60_000 });
      expect(await asks(desk).innerText()).toContain("要让“CF-47 planner”保存你在 Mac 连不上时做的改动吗？");
      if (round === 1) await shot(desk, "cf47-permission-1280-zh-dark");
      await asks(desk).getByTestId(choice === "allow" ? "space-asks-allow" : "space-asks-deny").click();
      await until(async () => !(await keptWaiting(desk)).length, `${choice}: settled`, 60_000);
      expect([choice, await slotThere(host, space)]).toEqual([choice, "CF-47 离开时 1"]);
    }
    // Both: the rules ask and the slot changed at the computer meanwhile. Allow, then Use this change: saved on the Mac's data, nothing asked again.
    await away(desk);
    expect(await pressWriter(desk, keptFrame, "save", "CF-47 离开时 3")).toMatchObject({ pending: true });
    await writeAtComputer(host, space, "CF-47 在 Mac 上 3");
    await back(desk);
    await asks(desk).getByTestId("space-asks-allow").click({ timeout: 60_000 });
    await asks(desk).getByTestId("space-asks-use").waitFor({ timeout: 60_000 });
    expect(await asks(desk).innerText()).toContain("“CF-47 planner”在你的 Mac 上已经改过了。用这次的改动，还是保留 Mac 上的？");
    await asks(desk).getByTestId("space-asks-use").click();
    await until(async () => !(await keptWaiting(desk)).length, "allowed, then used: settled", 60_000);
    expect([await slotThere(host, space), await asks(desk).count()]).toEqual(["CF-47 离开时 3", 0]);
    // The Host gone again while a sent change waits for its answer (taken, its answer lost): a save on that slot needs the Host, across a reload.
    expect((await writeRule(api, "allow")).status).toBe(200);
    await away(desk);
    expect(await pressWriter(desk, keptFrame, "save", "CF-47 answer lost")).toMatchObject({ pending: true });
    let lose = true;
    await desk.route("**/api/changes/apply", async route => {
      if (!lose) { await route.continue(); return; }
      lose = false;
      await route.fetch().catch(() => undefined);
      stopHost();
      await route.abort("failed");
    });
    await startHost();
    await until(async () => !lose && await hostAwayNow(desk) && (await keptWaiting(desk)).some(edit => edit.sent === true), "taken, its answer lost, and the Host away again", 60_000);
    expect(await slotThere(host, space)).toBe("CF-47 answer lost");
    const earlier = /^needs_host 这里之前的更改还在等你的 Mac$/;
    await pressWriter(desk, keptFrame, "read");
    expect((await pressWriter(desk, keptFrame, "save", "CF-47 a later save")).error).toMatch(earlier);
    await desk.reload();
    await visit(desk, ["#/main", `#/spaces/${space.id}`], 500);
    await until(async () => await probed(desk, keptFrame, "notes") === "CF-47 answer lost", "what waits, after a reload", 30_000);
    expect((await pressWriter(desk, keptFrame, "save", "CF-47 a later save")).error).toMatch(earlier);
    // The slot written at the computer before the change is sent again: its receipt answers it, with the Mac's data now, asking nothing.
    await writeAtComputer(host, space, "CF-47 at the Mac after it was taken");
    await desk.unroute("**/api/changes/apply");
    await startHost();
    await until(async () => !(await keptWaiting(desk).catch(() => [{}])).length, "settled", 90_000);
    expect([await slotThere(host, space), (await storedCopy(desk, "CF-47 at the Mac after it was taken"))?.found.includes(space.slot), await asks(desk).count()])
      .toEqual(["CF-47 at the Mac after it was taken", true, 0]);
    await desk.context().close();
  });
  // With OPENOX_KEPT_WRITES off: a save in the kept page needs the Host, as before, and nothing waits.
  await keptWritesFixture(async ({ host, open, api, stopHost }) => {
    const space = await readingSpace(host, api, "CF-47 off", "CF-47 off notes", writerPage("CF-47 off"));
    expect((await writeRule(api, "allow")).status).toBe(200);
    const page = await keepingBrowser(open, `#/spaces/${space.id}`);
    await until(async () => await probed(page, anyFrame, "notes") === "CF-47 off notes", "shown with the Host", 20_000);
    await until(() => keptHere(page, space), "kept", 30_000);
    stopHost();
    await until(() => hostAwayNow(page), "the Host away", 20_000);
    await visit(page, ["#/main", `#/spaces/${space.id}`], 500);
    await until(async () => await probed(page, keptFrame, "notes") === "CF-47 off notes", "from the copy", 15_000);
    await pressWriter(page, keptFrame, "read");
    expect((await pressWriter(page, keptFrame, "save", "CF-47 off away")).error).toBe("needs_host This needs your Mac. It isn't reachable now.");
    // Nothing of kept writes in the Space: no place for the Host's questions.
    expect(await page.getByTestId("space-asks").count()).toBe(0);
    expect([await keptWaiting(page), await page.getByTestId("kept-line").innerText()]).toEqual([[], expect.stringMatching(/^Kept on this device · updated .+ · Changes need your Mac$/)]);
    await page.context().close();
  }, { writes: false });
}, 600_000);

test("App shell PUX-15b / CF-47: a conflicting save stays reviewable across reload without retrying or blocking a to-do; only the user can submit a fresh change or discard it", async () => {
  await keptWritesFixture(async ({ host, api, open, stopHost, startHost }) => {
    const items = [{ id: crypto.randomUUID(), text: "Bring tickets", checked: true }];
    const space = await readingSpace(host, api, "Weekend", "Initial plan", writerPage("Weekend", items));
    const route = `#/spaces/${space.id}`;
    for (const width of [390, 1280]) {
      const retry = width === 390, draft = `Visit the museum ${width}`, other = `Different plan ${width}`;
      const todo = (await host.profile.todos.create({ title: `Confirm train ${width}` }, crypto.randomUUID())).todo;
      expect((await writeRule(api, "allow")).status).toBe(200);
      const page = await keepingBrowser(open, "#/todos", width, retry ? {} : { language: "zh", dark: true });
      const sent = changesSent(page);
      await todoRow(page, todo.title).waitFor();
      expect(await page.pageErrors()).toEqual([]);
      await visit(page, [route]);
      await until(() => keptHere(page, space), "the Space and slot kept", 30_000);
      stopHost();
      await until(() => hostAwayNow(page), "Host away", 20_000);
      await visit(page, ["#/main", route], 500);
      await pressWriter(page, keptFrame, "read");
      expect((await pressWriter(page, keptFrame, "save", draft)).pending).toBe(true);
      const [pending] = await keptWaiting(page);
      await writeAtComputer(host, space, other, pending!.id);
      await visit(page, ["#/todos"]);
      await page.getByTestId(`todo-toggle-${todo.id}`).click();
      await until(async () => (await storedPlainly(page)).waiting?.length === 2, "both edits waiting");
      const conflict = page.waitForResponse(response => response.url().endsWith("/api/changes/apply") && response.status() === 409, { timeout: 45_000 });
      await startHost();
      expect((await (await conflict).json()).code).toBe("conflict");
      await until(async () => sent.length >= 2, "the next change", 20_000);
      expect(sent.map(change => change.kind)).toEqual(["space.write", "todo.update"]);
      await until(async () => (await host.profile.todos.get(todo.id)).completed && (await storedPlainly(page)).waiting?.length === 1, "only the conflict left");
      expect((await storedPlainly(page)).stored.join(" ")).not.toContain(draft);
      const notice = page.getByTestId("toast-info").filter({ hasText: "Weekend" });
      const review = page.getByTestId("space-asks-review"), dialog = page.getByTestId("space-draft");
      await notice.waitFor();
      if (retry) {
        expect((await writeRule(api, "ask")).status).toBe(200);
        await notice.getByTestId("toast-action").click();
        await dialog.getByTestId("dialog-action-resend").click();
        await until(async () => sent.length >= 3, "user-initiated save");
        expect(new URL(page.url()).hash).toBe(route);
        await page.getByTestId("space-asks-deny").click();
      } else await visit(page, [route]);
      await review.waitFor();
      expect(await notice.count()).toBe(0);
      await shot(page, `pux15b-conflict-${width}`);
      await review.click();
      expect(await dialog.getByTestId("space-draft-text").inputValue()).toContain(draft);
      await dialog.getByTestId("dialog-cancel").click();
      await page.reload();
      await review.click();
      expect(await dialog.getByTestId("space-draft-text").inputValue()).toContain("[x] Bring tickets");
      expect((await keptWaiting(page))[0]?.fields.data.notes).toBe(draft);
      expect([await slotThere(host, space), sent.length]).toEqual([other, retry ? 3 : 2]);
      await shot(page, `pux15b-review-${width}`);
      if (retry) {
        await dialog.getByTestId("dialog-action-resend").click();
        await page.getByTestId("space-asks-allow").click();
        await page.getByTestId("space-asks-use").click();
      } else {
        await dialog.getByTestId("dialog-action-discard").click();
        await page.getByTestId("dialog-confirm").click();
      }
      await until(async () => !(await keptWaiting(page)).length, "choice settled");
      const saved = await host.profile.spaceData(await host.profile.spaceBinding(space.id, "notes"));
      expect(saved.snapshot.data).toEqual(retry ? { notes: draft, items } : { notes: other, items: [] });
      expect(sent.filter(change => change.id === pending!.id)).toHaveLength(1);
      expect(new Set(sent.slice(2).map(change => change.id)).size).toBe(retry ? 2 : 0);
      expect(await page.pageErrors()).toEqual([]);
      await page.context().close();
    }
  });
}, 180_000);

test("App shell CF-48 (decision 0107, 2d-3) in the apps' viewer (a stand-in): its page's data reads and saves come through the app to the page that opened it, which answers from its copy and what waits (a read after a save sees it), and tells the viewer its line; the Host back while it's open, nothing is sent and a save in it needs the Host; after Show live the change goes, and the Host's question shows in the workspace, at the Space", async () => {
  await keptWritesFixture(async ({ host, open, api, stopHost, startHost }) => {
    const space = await readingSpace(host, api, "CF-48 planner", "CF-48 notes", writerPage("CF-48 planner"));
    const app = await open(390, { native: true, phone: true, network: { fill: true }, keptViewer: true, hash: `#/spaces/${space.id}` });
    await until(async () => await probed(app, anyFrame, "notes") === "CF-48 notes", "shown with the Host", 20_000);
    await until(() => keptHere(app, space), "kept", 60_000);
    const sent = changesSent(app);
    stopHost();
    await until(() => hostAwayNow(app), "the Host away", 20_000);
    await visit(app, ["#/main", `#/spaces/${space.id}`], 1_000);
    await appTile(app).getByTestId("kept-open").click({ timeout: 15_000 });
    await until(async () => (await keptCalls(app)).opens.length === 1, "given to the viewer");
    const viewer = (await keptCalls(app)).opens[0]!.id, slot = { purpose: "Show the notes", slot: "notes" };
    const read = await viewerCall(app, viewer, "ox.space.data.read", slot);
    expect(read?.ok && read.value.data.notes).toBe("CF-48 notes");
    if (!read?.ok) return;
    const wrote = await viewerCall(app, viewer, "ox.space.data.write", { purpose: "Save the notes", slot: "notes", sourceRevision: read.value.sourceRevision,
      requestId: crypto.randomUUID(), data: { notes: "CF-48 saved in the viewer", items: [] } });
    expect(wrote?.ok).toBe(true);
    if (!wrote?.ok) return;
    expect([wrote.value.inputApplied, wrote.value.historical, wrote.value.snapshot?.pending, /^pending:/.test(wrote.value.snapshot?.sourceRevision ?? ""), wrote.value.snapshot?.data.notes])
      .toEqual([true, false, true, true, "CF-48 saved in the viewer"]);
    const after = await viewerCall(app, viewer, "ox.space.data.read", slot);
    expect(after?.ok && [after.value.data.notes, after.value.pending, after.value.sourceRevision]).toEqual(["CF-48 saved in the viewer", true, wrote.value.snapshot?.sourceRevision]);
    // Another viewer's call isn't answered here (the app answers it from what it was handed).
    expect(await viewerCall(app, crypto.randomUUID(), "ox.space.data.read", slot)).toBeNull();
    await until(async () => (await keptCalls(app)).lines.at(-1) === "Kept on this iPhone · 1 change waits for your Mac", "the viewer's line");
    // The Host back with the viewer open: it's told, nothing is sent, and a save in it needs the Host.
    await startHost();
    await until(async () => (await keptCalls(app)).backs.join() === "true", "the viewer told the Host is back", 30_000);
    await Bun.sleep(5_000);
    expect(sent.filter(change => change.kind === "space.write")).toEqual([]);
    const late = await viewerCall(app, viewer, "ox.space.data.write", { purpose: "Save the notes", slot: "notes", sourceRevision: wrote.value.snapshot?.sourceRevision,
      requestId: crypto.randomUUID(), data: { notes: "CF-48 saved with the Host back", items: [] } });
    expect(late?.ok === false && late.error.code).toBe("needs_host");
    // Show live: it goes; the rules ask before a page saves, so the Host's question shows at the Space.
    await finishViewer(app, "live");
    await until(async () => sent.some(change => change.kind === "space.write"), "sent once the viewer closed", 30_000);
    await app.getByTestId("space-asks-notes").waitFor({ timeout: 30_000 });
    expect(await app.getByTestId("space-asks-notes").innerText()).toContain("Let “CF-48 planner” save the change you made while your Mac was away?");
    await shot(app, "cf48-asks-after-show-live-390");
    expect(await slotThere(host, space)).toBe("CF-48 notes");
    await app.context().close();
  });
}, 300_000);

// Decision 0105 (step 3, 3a): changes made without the Host go back as operations (OPENOX_OFFLINE_EDITS): to-dos and goals, here with a full copy.
async function editsFixture(work: (fixture: Fixture) => Promise<void>) {
  const prior = process.env.OPENOX_OFFLINE_EDITS;
  process.env.OPENOX_OFFLINE_EDITS = "1";
  try { await fullCopyFixture(work); }
  finally { if (prior === undefined) delete process.env.OPENOX_OFFLINE_EDITS; else process.env.OPENOX_OFFLINE_EDITS = prior; }
}
const continuityGates = { OPENOX_MODEL_CONNECTIONS: "1", OPENOX_PROVIDER_SIGNIN: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_ROUTE_PIN: "1",
  OPENOX_DEVICE_CONTINUITY: "1", OPENOX_SAFE_SPACE: "1" };

test("PUX-13a the selected Host route and this device's saved data are not an independent model grant", async () => {
  await gatesOn(continuityGates, () => editsFixture(async ({ open }) => {
    for (const phone of [false, true]) {
      const page = await open(phone ? 390 : 1280, { hash: "#/settings/models", phone: true, native: phone, language: phone ? "zh" : "en", dark: phone, answer: "yes" });
      await page.getByTestId("default-model-row").waitFor();
      const route = page.getByTestId("device-model-readiness");
      expect(await route.count()).toBe(1);
      expect(await route.innerText()).toContain("Fixture");
      expect(await route.innerText()).toContain(phone ? "尚未验证" : "not verified");
      await shot(page, `pux13-model-${phone ? "phone" : "browser"}`);
      await page.evaluate(() => { location.hash = "#/settings/security"; });
      await page.getByTestId("device-copy-readiness").waitFor();
      expect(await page.getByTestId("device-copy-readiness").innerText()).toContain(phone ? "待同步" : "pending");
      await shot(page, `pux13-saved-${phone ? "phone" : "browser"}`);
      await page.context().close();
    }
  }));
}, 120_000);

test("PUX-14a encrypted offline text waits for the original model through reload, with a different phone choice and a route change", async () => {
  await gatesOn(continuityGates, () => editsFixture(async ({ host, origin, open, ids, api, modelBase, stopHost, startHost }) => {
    const one = host.defaultModel()!;
    expect(one.connectionId).toBeDefined();
    await host.saveMachine("custom", { name: "Fixture", baseUrl: modelBase, models: [one.modelId, "alternate"] }, undefined, one.connectionId);
    const chat = ids.sides[0]!, route = `#/c/${chat}`, text = "Private offline note " + crypto.randomUUID();
    const page = await open(390, { hash: route, native: true, phone: true, away: true });
    await page.getByTestId("user-message").first().waitFor();
    await page.evaluate(() => Reflect.get(window, "__away").set({ on: true, model: true, offered: true }));
    await until(async () => { await background(page); return keeps(await storedCopy(page), `/api/conversations/${chat}`); }, "chat saved", 20_000);
    const saved = await (await fetch(`${origin}/offline.html`)).text();
    stopHost();
    await until(() => hostAwayNow(page), "Host away", 20_000);
    await until(() => page.evaluate(() => Reflect.get(window, "__away").state.active === true), "separate phone route offered", 20_000);
    const input = page.getByTestId("composer-input");
    await input.fill(text);
    await page.getByTestId("send").tap();
    await until(async () => await page.getByTestId("queued-message").count() === 1 || await page.evaluate(() => Reflect.get(window, "__away").calls.some((entry: string[]) => entry[0] === "chat")), "message disposition");
    expect(await page.evaluate(() => Reflect.get(window, "__away").calls.some((entry: string[]) => entry[0] === "chat"))).toBe(false);
    expect((await storedPlainly(page)).stored.some(value => value.includes(text))).toBe(false);
    await page.route(`${origin}/`, request => request.fulfill({ contentType: "text/html", body: saved }), { times: 1 });
    await page.reload();
    await page.getByTestId("queued-message").filter({ hasText: text }).waitFor();
    await host.updateChat(chat, { model: { ...one, modelId: "alternate" } });
    await startHost();
    await page.reload();
    await page.locator('[data-testid="queued-message"][data-queued="failed"]').waitFor({ timeout: 45_000 });
    expect(await page.getByTestId("queued-status").innerText()).toContain("model");
    expect(await page.getByTestId("queued-retry").count()).toBe(0);
    expect(await userTexts(api, chat)).not.toContain(text);
    await shot(page, "pux14-review");
    await page.getByTestId("queued-cancel").tap();
    await until(async () => await input.inputValue() === text, "original text returned to the editor");
    expect(await userTexts(api, chat)).not.toContain(text);
    await page.context().close();
  }));
}, 150_000);

test("PUX-14a a matching route delivers once through a lost acknowledgement and a subsequent model change", async () => {
  await gatesOn(continuityGates, () => editsFixture(async ({ open, ids, host, modelBase, api, stopHost, startHost }) => {
    const choice = host.defaultModel()!, chat = ids.sides[1]!;
    await host.saveMachine("custom", { name: "Fixture", baseUrl: modelBase, models: [choice.modelId, "alternate"] }, undefined, choice.connectionId);
    const text = "Waiting for the first connection " + crypto.randomUUID();
    const page = await open(1280, { phone: true, answer: "yes", hash: `#/c/${chat}` });
    await page.getByTestId("user-message").first().waitFor();
    let taken = false;
    const submissions: string[] = [];
    await page.route(`**/api/conversations/${chat}/messages`, async route => {
      const body = route.request().postDataJSON();
      if (body.text !== text) return route.continue();
      submissions.push(body.requestId);
      if (taken) return route.continue();
      const result = await route.fetch();
      if (!result.ok()) return route.fulfill({ response: result });
      stopHost();
      taken = true;
      await route.abort();
    });
    stopHost();
    await until(() => hostAwayNow(page), "unreachable", 20_000);
    await page.getByTestId("composer-input").fill(text);
    await page.getByTestId("send").click();
    await page.getByTestId("queued-message").waitFor();
    expect((await storedPlainly(page)).stored.some(value => value.includes(text))).toBe(false);
    await startHost();
    await until(async () => taken && !host.profile.busy(chat), "accepted before the reply was lost", 40_000);
    await host.updateChat(chat, { model: { ...choice, modelId: "alternate" } });
    await startHost();
    await page.getByTestId("queued-message").waitFor({ state: "detached", timeout: 55_000 });
    expect(submissions.length).toBeGreaterThanOrEqual(2);
    expect(new Set(submissions).size).toBe(1);
    expect((await userTexts(api, chat)).filter(value => value === text)).toHaveLength(1);
    await page.context().close();
  }));
}, 150_000);

type SentChange = { id: string; kind: string; item?: string; revision?: number; at: number; fields: Record<string, unknown> };
/** Every change the page sends the Host to apply, as it's sent. */
const changesSent = (page: Page) => {
  const sent: SentChange[] = [];
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/changes/apply") sent.push(request.postDataJSON() as SentChange); });
  return sent;
};
/** The pill's line counting the changes that wait for the Host ("" without one). */
const waitingLine = (page: Page) => page.getByTestId("connection-pill-waiting").innerText().then(text => text.trim(), () => "");
/** A to-do's row on the To-dos page. */
const todoRow = (page: Page, title: string) => page.locator('[data-testid="todo-row"]', { hasText: title });
/** Which of these elements (by selector) the connection pill covers. */
const underPill = (page: Page, selectors: string[]) => page.evaluate(selectors => {
  const pill = document.querySelector('[data-testid="connection-pill"]')!.getBoundingClientRect();
  return selectors.filter(selector => [...document.querySelectorAll(selector)].some(element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.left < pill.right && box.right > pill.left && box.top < pill.bottom && box.bottom > pill.top;
  }));
}, selectors);
/** What the page stores on this device, as stored: each IndexedDB record's store, key and value (bytes as text), and local and session storage; and the
 * changes waiting (`waiting`), read with the page's own key (null without their store). */
const storedPlainly = (page: Page) => page.evaluate(async () => {
  const text = (value: unknown): string => value instanceof ArrayBuffer ? new TextDecoder("latin1").decode(value)
    : ArrayBuffer.isView(value) ? new TextDecoder("latin1").decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    : value && typeof value === "object" && !(value instanceof CryptoKey) ? Object.entries(value).map(([key, inner]) => `${key}:${text(inner)}`).join(" ") : String(value);
  const stored: string[] = [];
  let waiting: Record<string, unknown>[] | null = null;
  if ((await indexedDB.databases()).some(db => db.name === "ox-offline")) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ox-offline"); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
    try {
      const all = (name: string) => new Promise<[IDBValidKey, unknown][]>((resolve, reject) => {
        const transaction = db.transaction(name), keys = transaction.objectStore(name).getAllKeys(), values = transaction.objectStore(name).getAll();
        transaction.oncomplete = () => resolve(keys.result.map((key, at) => [key, values.result[at]]));
        transaction.onerror = () => reject(transaction.error);
      });
      for (const name of db.objectStoreNames) for (const [key, value] of await all(name)) stored.push(`${name}/${String(key)}=${text(value)}`);
      if (db.objectStoreNames.contains("outbox")) {
        const key = (await all("keys")).find(([name]) => name === "copy")?.[1] as CryptoKey | undefined;
        waiting = [];
        for (const [, value] of await all("outbox")) {
          const sealed = value as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };
          const plain = key ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.iv }, key, sealed.data))) as { edits?: Record<string, unknown>[] } : {};
          waiting.push(...plain.edits ?? []);
        }
      }
    } finally { db.close(); }
  }
  for (const storage of [localStorage, sessionStorage]) for (const key of Object.keys(storage)) stored.push(`${key}=${storage.getItem(key)}`);
  return { stored, waiting };
});
/** Renames a goal from its row's menu on the Goals page, and waits for the new title. */
async function renameGoal(page: Page, id: string, title: string) {
  await page.getByTestId(`goal-row-menu-${id}`).click();
  await page.getByTestId("goal-rename").click();
  await page.getByTestId("dialog-input").fill(title);
  await page.getByTestId("dialog-confirm").click();
  await until(async () => (await page.getByTestId(`goal-row-${id}`).innerText().catch(() => "")).includes(title), `${title} shown`);
}
/** Holds the page's changes on their way to the Host until `release()`. */
async function holdChanges(page: Page) {
  const held: Route[] = [];
  const hold = (route: Route) => { held.push(route); };
  await page.route("**/api/changes/apply", hold);
  return { held, release: async () => { await page.unroute("**/api/changes/apply", hold); for (const route of held.splice(0)) await route.continue(); } };
}
const awayNote = "Changes go to your Mac when it's back";

test("App shell OE-01 (decision 0105, step 3, 3a) without the Host a to-do ticked, one renamed and one added (and ticked) show at once, each marked Waiting to sync, the pill counting them, across a reload; the Host back, they go in order, each once, and the marks go", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const rent = (await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID())).todo;
    const plants = (await host.profile.todos.create({ title: "Water the plants" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", serviceWorkers: true, hash: "#/todos" });
    const sent = changesSent(page);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/todos"); }, "the to-dos kept");
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${rent.id}`).click();
    await until(async () => await page.getByTestId(`todo-toggle-${rent.id}`).getAttribute("aria-checked") === "true", "ticked at once");
    await page.getByTestId(`todo-open-${plants.id}`).click();
    await page.getByTestId("todo-edit").click();
    await page.getByTestId("todo-title").fill("Water the ferns");
    await page.getByTestId("todo-save").click();
    await until(async () => (await page.getByTestId("todo-detail").innerText().catch(() => "")).includes("Water the ferns"), "renamed at once");
    await page.getByTestId("todos-back").click();
    await page.getByTestId("todo-new").click();
    await page.getByTestId("todo-title").fill("Buy stamps");
    await page.getByTestId("todo-save").click();
    await todoRow(page, "Buy stamps").waitFor();
    await todoRow(page, "Buy stamps").locator('[data-testid^="todo-toggle-"]').click();
    await until(async () => await todoRow(page, "Buy stamps").locator('[data-testid^="todo-toggle-"]').getAttribute("aria-checked") === "true", "the new one ticked at once");
    const marks = () => Promise.all(["Pay rent", "Water the ferns", "Buy stamps"].map(title => todoRow(page, title).getByTestId("todo-waiting").innerText().catch(() => "")));
    expect(await marks()).toEqual(["Waiting to sync", "Waiting to sync", "Waiting to sync"]);
    expect([await waitingLine(page), (await page.getByTestId("todo-edits-later").innerText()).trim(), sent]).toEqual(["4 changes wait for your Mac", awayNote, []]);
    // The count is the pill's second line, and the page makes room for it: it covers neither the To-dos' title nor New task.
    expect(await underPill(page, ['[data-testid="todo-new"]', ".topbar-title"])).toEqual([]);
    await shot(page, "oe01-todos-waiting-390");
    // Kept across a reload: the offline start shows them the same.
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await page.getByTestId("todo-filter-all").click();
    await until(async () => (await marks()).every(mark => mark === "Waiting to sync") && await waitingLine(page) === "4 changes wait for your Mac", "the changes shown again", 15_000);
    // Back: in order, one at a time, each once; the new to-do's tick goes to the to-do the Host made.
    await startHost();
    await until(async () => sent.length === 4 && !await offlinePage(page) && await page.getByTestId("todo-waiting").count() === 0 && await waitingLine(page) === "", "everything sent", 60_000);
    const todos = await host.profile.todos.list(), stamps = todos.filter(todo => todo.title === "Buy stamps");
    expect(sent.map(change => [change.kind, change.item ?? null, change.fields])).toEqual([["todo.update", rent.id, { completed: true }], ["todo.update", plants.id, { title: "Water the ferns" }],
      ["todo.create", null, { title: "Buy stamps" }], ["todo.update", stamps[0]?.id ?? "", { completed: true }]]);
    expect(new Set(sent.map(change => change.id)).size).toBe(4);
    expect([todos.find(todo => todo.id === rent.id)?.completed, todos.find(todo => todo.id === plants.id)?.title, stamps.length, stamps[0]?.completed]).toEqual([true, "Water the ferns", 1, true]);
    await page.getByTestId("todo-filter-all").click();
    await until(async () => await todoRow(page, "Water the ferns").count() === 1 && await todoRow(page, "Buy stamps").count() === 1, "the Host's to-dos shown");
    await page.context().close();
  });
}, 240_000);

test("App shell OE-01b (decision 0105, 3a) a change the Host couldn't make doesn't go silently: a to-do deleted on another device meanwhile, ticked and renamed here, is named once (by the name it showed here) and takes its other change with it; two the Host refuses for one to-do are named once, even if the first was closed meanwhile; nothing is left waiting", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const stamps = (await host.profile.todos.create({ title: "Buy stamps" }, crypto.randomUUID())).todo;
    const rent = (await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await recordToasts(page);
    await page.reload();
    const sent = changesSent(page);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${stamps.id}`).click();
    await page.getByTestId(`todo-open-${stamps.id}`).click();
    await page.getByTestId("todo-edit").click();
    await page.getByTestId("todo-title").fill("Buy stamps and envelopes");
    await page.getByTestId("todo-save").click();
    await until(async () => (await page.getByTestId("todo-detail").innerText().catch(() => "")).includes("Buy stamps and envelopes"), "renamed at once");
    await page.getByTestId("todos-back").click();
    await page.getByTestId(`todo-toggle-${rent.id}`).click();
    await page.getByTestId(`todo-open-${rent.id}`).click();
    await page.getByTestId("todo-edit").click();
    await page.getByTestId("todo-title").fill("Pay the rent");
    await page.getByTestId("todo-save").click();
    await until(async () => (await page.getByTestId("todo-detail").innerText().catch(() => "")).includes("Pay the rent"), "renamed at once");
    await page.getByTestId("todos-back").click();
    await until(async () => await waitingLine(page) === "4 changes wait for your Mac", "four waiting");
    // Meanwhile another device deletes it, and the Host won't take either of Pay rent's changes; the second's answer comes once the first was said.
    await host.profile.todos.delete(stamps.id, stamps.revision);
    let refusals = 0, release = () => {};
    const said = new Promise<void>(resolve => { release = resolve; });
    const refuse = async (route: Route) => {
      const change = route.request().postDataJSON() as SentChange;
      if (change.item !== rent.id) { await route.continue(); return; }
      if (++refusals === 2) await said;
      await route.fulfill({ json: { id: change.id, result: "refused", reason: "Not taken" } });
    };
    await page.route("**/api/changes/apply", refuse);
    await startHost();
    // Named by the name it shows here; closed before the second refusal comes, it isn't said again.
    const refused = page.getByTestId("toast-error").filter({ hasText: "Your change to “Pay the rent” couldn't be made." });
    await refused.waitFor({ timeout: 60_000 });
    await refused.getByTestId("toast-dismiss").click();
    await refused.waitFor({ state: "detached" });
    release();
    await until(async () => await waitingLine(page) === "" && await page.getByTestId("todo-waiting").count() === 0 && refusals === 2, "everything answered", 60_000);
    await page.getByTestId("todo-filter-all").click();
    await until(async () => await todoRow(page, "Buy stamps").count() === 0, "the deleted one gone");
    await Bun.sleep(2_000);
    // (Saved, for each rename kept here, isn't what's checked.)
    expect([sent.map(change => [change.item, change.fields]), (await toastsSeen(page)).filter(text => text !== "Saved")]).toEqual([
      [[stamps.id, { completed: true }], [rent.id, { completed: true }], [rent.id, { title: "Pay the rent" }]],
      ["“Buy stamps and envelopes” was deleted on another device, so your change to it wasn't made.", "Your change to “Pay the rent” couldn't be made."]]);
    expect([(await storedPlainly(page)).waiting, await page.getByTestId(`todo-toggle-${rent.id}`).getAttribute("aria-checked"), await todoRow(page, "Pay rent").count()])
      .toEqual([[], "false", 1]);
    await shot(page, "oe01b-not-made-390");
    // Said once: not again on the next load.
    await page.reload();
    await todoRow(page, "Pay rent").waitFor();
    await Bun.sleep(1_500);
    expect(await toastsSeen(page)).toEqual([]);
    await page.context().close();
  });
}, 180_000);

test("App shell OE-02/03 (decision 0105, 3a) two devices change goals without the Host: a title on one and done on the other are both kept; the same title changed on both keeps the later change, whichever device comes back first", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const goal = async (title: string) => (await host.profile.goals.create({ title, outcome: `${title} by summer` }, crypto.randomUUID())).goal;
    const trip = await goal("Plan the trip"), spanish = await goal("Learn Spanish"), piano = await goal("Practise piano");
    const a = await open(1280, { hash: "#/goals" }), b = await open(1280, { hash: "#/goals", phone: true });
    for (const page of [a, b]) await page.getByTestId(`goal-row-${piano.id}`).waitFor();
    const away = async () => { stopHost(); await until(async () => await hostAwayNow(a) && await hostAwayNow(b), "both away", 20_000); };
    const settled = (page: Page, what: string) => until(async () => await waitingLine(page) === "" && await page.getByTestId("goal-waiting").count() === 0, what, 30_000);
    const now = (id: string) => host.profile.goals.get(id);
    // Round 1 (OE-02 and OE-03): B comes back first.
    await away();
    // With goals listed, the page says where what's changed goes (an empty Goals page, with nothing to change, doesn't: CS-20 with the gates on).
    await until(async () => (await a.getByTestId("goal-edits-later").innerText().catch(() => "")).trim() === awayNote, "the Goals page's line");
    await renameGoal(a, trip.id, "Plan the Japan trip");
    await b.getByTestId(`goal-complete-${trip.id}`).click();
    await renameGoal(b, spanish.id, "Learn Spanish with B");
    await Bun.sleep(1_500);
    await renameGoal(a, spanish.id, "Learn Spanish with A");
    expect([await waitingLine(a), await waitingLine(b), (await a.getByTestId(`goal-row-${spanish.id}`).getByTestId("goal-waiting").innerText()).trim()])
      .toEqual(["2 changes wait for your Mac", "2 changes wait for your Mac", "Waiting to sync"]);
    await shot(a, "oe02-goals-waiting-1280");
    const heldA = await holdChanges(a);
    await startHost();
    await settled(b, "B's changes in");
    await heldA.release();
    await settled(a, "A's changes in");
    expect([(await now(trip.id)).title, (await now(trip.id)).completed, (await now(spanish.id)).title]).toEqual(["Plan the Japan trip", true, "Learn Spanish with A"]);
    // Round 2 (OE-03): A comes back first.
    await away();
    await renameGoal(b, piano.id, "Practise piano with B");
    await Bun.sleep(1_500);
    await renameGoal(a, piano.id, "Practise piano with A");
    const heldB = await holdChanges(b);
    await startHost();
    await settled(a, "A's change in");
    await heldB.release();
    await settled(b, "B's change in");
    expect((await now(piano.id)).title).toBe("Practise piano with A");
    for (const page of [a, b]) await until(async () => (await page.getByTestId(`goal-row-${piano.id}`).innerText().catch(() => "")).includes("Practise piano with A"), "the result shown");
  });
}, 240_000);

test("App shell OE-04 (decision 0105, 3a) a device whose clock is 10 minutes fast dates its change by the Host's clock, so a change made after it on another device still wins", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const dentist = (await host.profile.goals.create({ title: "Book the dentist", outcome: "Booked before June" }, crypto.randomUUID())).goal;
    const fast = await open(1280, { hash: "#/goals" });
    await fast.clock.install({ time: Date.now() + 10 * 60_000 });
    await fast.reload();
    const other = await open(1280, { hash: "#/goals", phone: true });
    for (const page of [fast, other]) await page.getByTestId(`goal-row-${dentist.id}`).waitFor();
    expect(await fast.evaluate(() => Date.now()) - Date.now()).toBeGreaterThan(9 * 60_000);
    const sent = changesSent(fast);
    stopHost();
    await until(async () => await hostAwayNow(fast) && await hostAwayNow(other), "both away", 20_000);
    const made = Date.now();
    await renameGoal(fast, dentist.id, "Book the dentist (fast clock)");
    await Bun.sleep(2_000);
    await renameGoal(other, dentist.id, "Book the dentist (two seconds later)");
    // The fast device comes back first; its change counts from when it was made, so the later one still wins.
    const held = await holdChanges(other);
    await startHost();
    await until(async () => sent.length === 1 && await waitingLine(fast) === "", "the fast device's change in", 30_000);
    await held.release();
    await until(async () => await waitingLine(other) === "", "the other's change in", 30_000);
    expect(Math.abs(sent[0]!.at - made)).toBeLessThan(5_000);
    expect((await host.profile.goals.get(dentist.id)).title).toBe("Book the dentist (two seconds later)");
  });
}, 180_000);

test("App shell OE-05 (decision 0105, 3a) a change whose answer is lost (the connection drops once the Host has applied it) is sent again and applied once", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const passport = (await host.profile.todos.create({ title: "Renew passport" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Renew passport").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${passport.id}`).click();
    await page.getByTestId("todo-new").click();
    await page.getByTestId("todo-title").fill("Post the letter");
    await page.getByTestId("todo-save").click();
    await until(async () => await waitingLine(page) === "2 changes wait for your Mac", "both waiting");
    // The Host takes each change the first time it's sent, but its answer doesn't come back.
    const sent: string[] = [], lost = new Set<string>();
    const drop = async (route: Route) => {
      const { id } = route.request().postDataJSON() as { id: string };
      sent.push(id);
      if (lost.has(id)) { await route.continue(); return; }
      lost.add(id);
      await route.fetch();
      await route.abort("connectionreset");
    };
    await page.route("**/api/changes/apply", drop);
    await startHost();
    await until(async () => await waitingLine(page) === "" && await page.getByTestId("todo-waiting").count() === 0, "both in", 60_000);
    expect([sent.length, sent[0] === sent[1], sent[2] === sent[3], sent[0] !== sent[2]]).toEqual([4, true, true, true]);
    const todos = await host.profile.todos.list(), renewed = todos.find(todo => todo.id === passport.id);
    expect([renewed?.revision, renewed?.completed, todos.filter(todo => todo.title === "Post the letter").length]).toEqual([2, true, 1]);
  });
}, 180_000);

test("App shell OE-05b (decision 0105, 3a) a change goes only on the Host's own word about it: answered 503, 403, a 400 that doesn't say it can't be read, or a 200 that doesn't name it, it stays waiting, unsaid, and is then applied once; one the Host says it can't read (400, invalid_change) goes, said once", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const passport = (await host.profile.todos.create({ title: "Renew passport" }, crypto.randomUUID())).todo;
    const visa = (await host.profile.todos.create({ title: "Apply for a visa" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await recordToasts(page);
    await page.reload();
    const sent = changesSent(page);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Apply for a visa").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${passport.id}`).click();
    await page.getByTestId(`todo-toggle-${visa.id}`).click();
    await until(async () => await waitingLine(page) === "2 changes wait for your Mac", "both waiting");
    // The first is answered 503 (the Host busy), 403 (a relay or proxy that won't take it), 400 without saying it can't be read (a proxy's), and a 200 that
    // isn't about it, then reaches the Host; the second is one the Host says it can't read.
    const replies: [string, number, unknown][] = [["503", 503, { error: "Not now" }], ["403", 403, { error: "Not available from here" }], ["400", 400, { error: "Bad request" }],
      ["200 {}", 200, {}]];
    const answered: string[] = [];
    const answer = async (route: Route) => {
      const reply = (route.request().postDataJSON() as SentChange).item === passport.id ? replies.shift()
        : ["400 invalid_change", 400, { error: "Send one change", code: "invalid_change" }] as [string, number, unknown];
      answered.push(reply?.[0] ?? "200");
      if (!reply) await route.continue();
      else await route.fulfill({ status: reply[1], json: reply[2] });
    };
    await page.route("**/api/changes/apply", answer);
    await startHost();
    await until(async () => answered.length >= 4, "answered 503, 403, 400 and a 200 not about it", 60_000);
    // Still waiting: its row says so, it's kept, and nothing is said.
    expect([answered, await todoRow(page, "Renew passport").getByTestId("todo-waiting").count(), (await storedPlainly(page)).waiting?.length, await toastsSeen(page)])
      .toEqual([["503", "403", "400", "200 {}"], 1, 2, []]);
    await until(async () => (await storedPlainly(page)).waiting?.length === 0, "both answered", 90_000);
    await Bun.sleep(1_000);
    const [renewed, applied] = [await host.profile.todos.get(passport.id), await host.profile.todos.get(visa.id)];
    expect([answered, new Set(sent.filter(change => change.item === passport.id).map(change => change.id)).size, renewed.revision, renewed.completed, applied.revision,
      applied.completed, await toastsSeen(page)]).toEqual([["503", "403", "400", "200 {}", "200", "400 invalid_change"], 1, 2, true, 1, false,
      ["Your change to “Apply for a visa” couldn't be made."]]);
    await page.context().close();
  });
}, 240_000);

test("App shell OE-05c (decision 0105, 3a) a page opened while changes wait, with the Host there, sends them once it has read them, without a reconnect, even when reading them is slow", async () => {
  await editsFixture(async ({ host, origin, open, stopHost, startHost }) => {
    const letter = (await host.profile.todos.create({ title: "Post the letter" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Post the letter").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${letter.id}`).click();
    await until(async () => await waitingLine(page) === "1 change waits for your Mac" && (await storedPlainly(page)).waiting?.length === 1, "the change kept");
    // The page closes and the Host comes back; the page opens again, this device's database answering it 2.5 seconds late each time it's opened.
    const context = page.context();
    await page.close();
    await startHost();
    const again = await context.newPage();
    await again.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await again.addInitScript(() => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (this: IDBFactory, ...args: Parameters<IDBFactory["open"]>) {
        const request = open.apply(this, args);
        let success: ((this: IDBRequest, event: Event) => unknown) | null = null;
        Object.defineProperty(request, "onsuccess", { configurable: true, get: () => success, set: (value: typeof success) => { success = value; } });
        request.addEventListener("success", event => { setTimeout(() => success?.call(request, event), 2_500); });
        return request;
      };
    });
    const sent = changesSent(again), streams: string[] = [];
    again.on("request", request => { if (new URL(request.url()).pathname === "/api/events") streams.push(request.url()); });
    await again.goto(`${origin}/#/todos`);
    await until(async () => sent.length === 1 && (await host.profile.todos.get(letter.id)).completed, "the change sent", 20_000);
    await again.getByTestId("todo-filter-all").click();
    await until(async () => await todoRow(again, "Post the letter").count() === 1 && await todoRow(again, "Post the letter").getByTestId("todo-waiting").count() === 0, "its mark gone");
    expect([sent.map(change => [change.item, change.fields]), streams.length]).toEqual([[[letter.id, { completed: true }]], 1]);
    await context.close();
  });
}, 180_000);

/** Decision 0105 (3b): memory as the Host has it, and changed as at the computer. */
const memoryText = async (host: Host) => (await host.profile.memorySnapshot()).text;
const setMemoryText = async (host: Host, text: string) => { await host.profile.writeFile("MEMORY.md", text, await memoryText(host)); };
/** The Memory page's current memory, as it shows it. */
const memoryShown = (page: Page) => page.getByTestId("review-memory-text").innerText().then(text => text.trim(), () => "");
/** Edits memory in its sheet from the Memory page and saves it; answers the text the sheet started from. */
async function editMemoryText(page: Page, text: string) {
  await page.getByTestId("review-memory-edit").click();
  const input = page.getByTestId("review-memory-input");
  await input.waitFor();
  const started = await input.inputValue();
  await input.fill(text);
  await page.getByTestId("review-memory-save").click();
  await page.getByTestId("review-memory-editor").waitFor({ state: "detached" });
  return started;
}
/** Opens the Memory page and waits for this device's copy to keep it (so it can change without the Host). */
async function memoryKept(page: Page) {
  await visit(page, ["#/memory"]);
  await page.getByTestId("review-memory").waitFor();
  await until(async () => { await background(page); return keeps(await storedCopy(page), "/api/review"); }, "memory kept in the copy");
}
const keptNote = "Your Mac's memory changed too, so your edits are in Review.";

test("App shell OE-07 (decision 0105, 3b) memory edited without the Host shows at once, marked Waiting to sync and counted by the pill, across a reload; another edit starts from it and joins it; once the Host is back it goes once and the mark goes", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const start = "- Likes tea\n- Lives in Leeds\n", first = "- Likes green tea\n- Lives in Leeds\n- Walks to work\n", second = `${first}- Swims on Fridays\n`;
    await setMemoryText(host, start);
    const page = await open(390, { answer: "yes", serviceWorkers: true, hash: "#/todos" });
    const sent = changesSent(page);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await memoryKept(page);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    // Saved without the Host, it shows at once: marked, the page saying where it goes, the pill counting it.
    expect(await editMemoryText(page, first)).toBe(start);
    await page.getByTestId("toast-info").filter({ hasText: "Saved" }).waitFor();
    await until(async () => await memoryShown(page) === "- Likes green tea - Lives in Leeds - Walks to work", "the edit shown at once");
    expect([(await page.getByTestId("memory-waiting").innerText()).trim(), (await page.getByTestId("memory-edits-later").innerText()).trim(), await waitingLine(page), sent])
      .toEqual(["Waiting to sync", awayNote, "1 change waits for your Mac", []]);
    // Edited again, it starts from what waits, and joins it (nothing of it has gone yet).
    expect(await editMemoryText(page, second)).toBe(first);
    await until(async () => await memoryShown(page) === "- Likes green tea - Lives in Leeds - Walks to work - Swims on Fridays", "the second edit shown");
    expect([await waitingLine(page), (await storedPlainly(page)).waiting?.map(change => change.fields)]).toEqual(["1 change waits for your Mac", [{ base: start, text: second }]]);
    expect(await underPill(page, ['[data-testid="review-memory-edit"]', ".topbar-title"])).toEqual([]);
    await shot(page, "oe07-memory-waiting-390");
    // The agent's panel shows it too.
    const cards = await identityCards(page);
    expect([cards.memory.includes("- Likes green tea"), (await page.getByTestId("muse-memory-waiting").innerText()).trim()]).toEqual([true, "Waiting to sync"]);
    // Kept across a reload: the offline start shows it the same.
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await visit(page, ["#/memory"]);
    await until(async () => await memoryShown(page) === "- Likes green tea - Lives in Leeds - Walks to work - Swims on Fridays" && await page.getByTestId("memory-waiting").count() === 1
      && await waitingLine(page) === "1 change waits for your Mac", "the edit shown again", 15_000);
    // Back: once; the Host's memory is the last saved, nothing goes to Review, and the mark goes.
    await startHost();
    await until(async () => sent.length === 1 && !await offlinePage(page) && await page.getByTestId("memory-waiting").count() === 0 && await waitingLine(page) === "", "sent", 60_000);
    await Bun.sleep(1_000);
    expect([sent.map(change => [change.kind, change.item ?? null, change.fields]), await memoryText(host), (await host.profile.review.list()).candidates])
      .toEqual([[["memory.text", null, { base: start, text: second }]], second, []]);
    await until(async () => await memoryShown(page) === "- Likes green tea - Lives in Leeds - Walks to work - Swims on Fridays", "the Host's memory shown");
    await page.context().close();
  });
}, 240_000);

test("App shell OE-06 (decision 0105, 3b) memory changed at the Mac while a phone changed it without the Host: the Mac's text stays, the phone's lines go to Review naming the phone (in each viewer's language), it's told once, and nothing is lost; with only lines removed, it says they're still there", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const start = "- Likes tea\n- Lives in Leeds\n", atMac = `${start}- Plays chess on Sundays\n`;
    const onPhone = "- Likes green tea\n- Lives in Leeds\n- Walks to work\n- Swims on Fridays\n";
    await setMemoryText(host, start);
    const phone = await open(390, { answer: "yes", phone: true, hash: "#/todos" });
    await recordToasts(phone);
    await phone.reload();
    const sent = changesSent(phone);
    await memoryKept(phone);
    stopHost();
    await until(async () => await hostAwayNow(phone), "the Host away", 20_000);
    await editMemoryText(phone, onPhone);
    await until(async () => await waitingLine(phone) === "1 change waits for your Mac", "the phone's change waiting");
    // Meanwhile, at the Mac.
    await setMemoryText(host, atMac);
    await startHost();
    await phone.getByTestId("toast-info").filter({ hasText: keptNote }).waitFor({ timeout: 60_000 });
    await until(async () => sent.length === 1 && (await storedPlainly(phone)).waiting?.length === 0 && await phone.getByTestId("memory-waiting").count() === 0, "answered", 60_000);
    // The Mac's text stays, and shows; the phone's lines wait in Review, each saying where it came from.
    await until(async () => await memoryShown(phone) === "- Likes tea - Lives in Leeds - Plays chess on Sundays", "the Mac's memory shown");
    const suggestions = (await host.profile.review.list()).candidates.map(candidate => [candidate.data.type === "memory" ? candidate.data.text : "", candidate.reason, candidate.status]);
    expect([await memoryText(host), suggestions.toSorted()]).toEqual([atMac, ["Likes green tea", "Swims on Fridays", "Walks to work"]
      .map(line => [line, "Changed on QA phone while away", "pending"])]);
    await visit(phone, ["#/memory/suggestions"]);
    await until(async () => await phone.locator('[data-testid^="review-reason-"]').count() === 3, "three suggestions listed");
    expect(await phone.locator('[data-testid^="review-reason-"]').allInnerTexts()).toEqual(Array(3).fill("Changed on QA phone while away"));
    await shot(phone, "oe06-review-from-phone-390");
    // Said once.
    await Bun.sleep(1_500);
    expect((await toastsSeen(phone)).filter(text => text.startsWith(keptNote))).toHaveLength(1);
    // A viewer in Chinese reads where they came from in Chinese.
    const zh = await open(1280, { language: "zh", dark: true, hash: "#/memory/suggestions" });
    await until(async () => await zh.locator('[data-testid^="review-reason-"]').count() === 3, "listed in Chinese");
    expect(await zh.locator('[data-testid^="review-reason-"]').allInnerTexts()).toEqual(Array(3).fill("在 QA phone 上离线时修改"));
    await zh.context().close();
    // Nothing lost: accepted, each line joins the Mac's.
    for (const candidate of (await host.profile.review.list()).candidates) {
      const accepted = await phone.evaluate(async ({ id, revision }) => (await fetch(`/api/review/${id}/accept`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedRevision: revision, expectedSourceRevision: (await (await fetch("/api/review")).json()).memory.revision }) })).status, { id: candidate.id, revision: candidate.revision });
      expect(accepted).toBe(200);
    }
    expect((await memoryText(host)).split("\n").filter(Boolean).toSorted())
      .toEqual(["- Likes green tea", "- Likes tea", "- Lives in Leeds", "- Plays chess on Sundays", "- Swims on Fridays", "- Walks to work"]);
    // Only lines removed, while the Mac changed memory too: nothing for Review, and the phone says those lines are still there.
    await visit(phone, ["#/memory"]);
    await until(async () => (await memoryShown(phone)).includes("Swims on Fridays"), "the accepted lines shown");
    const before = await memoryText(host), reviewed = (await host.profile.review.list()).candidates.length;
    stopHost();
    await until(async () => await hostAwayNow(phone), "the Host away again", 20_000);
    await editMemoryText(phone, before.replace("- Plays chess on Sundays\n", ""));
    await setMemoryText(host, `${before}- Bakes bread on Saturdays\n`);
    await startHost();
    const removedNote = "Your Mac's memory changed too, so the lines you removed are still there.";
    await phone.getByTestId("toast-info").filter({ hasText: removedNote }).waitFor({ timeout: 60_000 });
    expect([await memoryText(host), (await host.profile.review.list()).candidates.length]).toEqual([`${before}- Bakes bread on Saturdays\n`, reviewed]);
    await Bun.sleep(1_500);
    expect([(await toastsSeen(phone)).filter(text => text.startsWith(removedNote)).length, (await toastsSeen(phone)).filter(text => text.startsWith(keptNote)).length]).toEqual([1, 1]);
    await phone.context().close();
  });
}, 300_000);

/** Counts the Host's writes to MEMORY.md from now on. */
function memoryWritesOf(host: Host) {
  const writes: string[] = [], write = host.profile.writeFile.bind(host.profile);
  host.profile.writeFile = async (path, ...rest) => { if (path === "MEMORY.md") writes.push(String(rest[0])); return write(path, ...rest); };
  return writes;
}

test("App shell OE-06c (decision 0105, 3b) memory saved again before its change goes joins it: a line corrected while away reaches Review only as corrected, MEMORY.md is written once, as last saved, and a save back to where it started leaves nothing to send; a change that may have gone isn't joined, so the next save follows it, and two kept answers are said once", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const start = "- Likes tea\n", atMac = `${start}- Plays chess\n`;
    await setMemoryText(host, start);
    const phone = await open(390, { answer: "yes", phone: true, hash: "#/todos" });
    await recordToasts(phone);
    await phone.reload();
    const sent = changesSent(phone);
    await memoryKept(phone);
    const away = async () => { stopHost(); await until(async () => await hostAwayNow(phone), "the Host away", 20_000); };
    const waiting = async () => (await storedPlainly(phone)).waiting ?? [];
    // The Mac adds a line while the phone adds one, corrects it and adds another: one change goes (it's not marked as gone until the Host is back), and Review
    // holds only the corrected line and the other, never the first.
    await away();
    const york = `${start}- Lives in York\n`, third = `${york}- Walks to work\n`;
    await editMemoryText(phone, `${start}- Lives in Leeds\n`);
    expect(await editMemoryText(phone, york)).toBe(`${start}- Lives in Leeds\n`);
    expect(await editMemoryText(phone, third)).toBe(york);
    expect([await waitingLine(phone), (await waiting()).map(change => [change.sent ?? false, change.fields])]).toEqual(["1 change waits for your Mac", [[false, { base: start, text: third }]]]);
    await setMemoryText(host, atMac);
    await startHost();
    await phone.getByTestId("toast-info").filter({ hasText: keptNote }).waitFor({ timeout: 60_000 });
    await until(async () => (await waiting()).length === 0, "answered", 30_000);
    expect([sent.length, await memoryText(host), (await host.profile.review.list()).candidates.flatMap(candidate => candidate.data.type === "memory" ? [candidate.data.text] : []).toSorted()])
      .toEqual([1, atMac, ["Lives in York", "Walks to work"]]);
    // The Host unchanged: saved twice it's written once, as last saved; saved back to where it started, nothing waits.
    await visit(phone, ["#/memory"]);
    await until(async () => await memoryShown(phone) === "- Likes tea - Plays chess", "the Mac's memory shown");
    const writes = memoryWritesOf(host);
    await away();
    await editMemoryText(phone, `${atMac}- Rides a bike\n`);
    await editMemoryText(phone, atMac);
    expect([await waitingLine(phone), await waiting(), await phone.getByTestId("memory-waiting").count()]).toEqual(["", [], 0]);
    await editMemoryText(phone, `${atMac}- Rides a red bike\n`);
    await editMemoryText(phone, `${atMac}- Rides a red bike\n- Bakes bread\n`);
    expect((await waiting()).map(change => change.fields)).toEqual([{ base: atMac, text: `${atMac}- Rides a red bike\n- Bakes bread\n` }]);
    await startHost();
    await until(async () => sent.length === 2 && (await waiting()).length === 0, "sent", 30_000);
    const final = `${atMac}- Rides a red bike\n- Bakes bread\n`;
    expect([await memoryText(host), writes]).toEqual([final, [final]]);
    // A change on its way when the Host went again (its answer lost) may have reached it: the next save doesn't join it but follows it.
    await visit(phone, ["#/memory"]);
    await until(async () => (await memoryShown(phone)).endsWith("- Bakes bread"), "the Host's memory shown");
    await away();
    const grown = `${final}- Grows tomatoes\n`, sung = `${grown}- Sings in a choir\n`;
    await editMemoryText(phone, grown);
    const held: Route[] = [], hold = (route: Route) => { held.push(route); };
    await phone.route("**/api/changes/apply", hold);
    await startHost();
    await until(async () => held.length === 1, "on its way", 30_000);
    expect((await waiting()).map(change => [change.sent ?? false, change.fields])).toEqual([[true, { base: final, text: grown }]]);
    await away();
    for (const route of held.splice(0)) await route.abort("connectionreset");
    await phone.unroute("**/api/changes/apply", hold);
    expect(await editMemoryText(phone, sung)).toBe(grown);
    expect([await waitingLine(phone), (await waiting()).map(change => [change.sent ?? false, change.fields])])
      .toEqual(["2 changes wait for your Mac", [[true, { base: final, text: grown }], [false, { base: grown, text: sung }]]]);
    // The Mac changes memory meanwhile: both are kept, each with its own lines, and it's said once (the second answer comes once the first was said and gone).
    await setMemoryText(host, `${final}- Paints on Mondays\n`);
    let release = () => {};
    const said = new Promise<void>(resolve => { release = resolve; });
    let answered = 0;
    await phone.route("**/api/changes/apply", async route => { if ((route.request().postDataJSON() as SentChange).kind === "memory.text" && ++answered === 2) await said; await route.continue(); });
    await startHost();
    const told = phone.getByTestId("toast-info").filter({ hasText: keptNote });
    await told.waitFor({ timeout: 60_000 });
    await told.waitFor({ state: "detached", timeout: 20_000 });
    release();
    await until(async () => (await waiting()).length === 0, "both answered", 60_000);
    await Bun.sleep(1_500);
    expect([(await host.profile.review.list()).candidates.flatMap(candidate => candidate.data.type === "memory" ? [candidate.data.text] : []).toSorted(),
      (await toastsSeen(phone)).filter(text => text.startsWith(keptNote)).length]).toEqual([["Grows tomatoes", "Lives in York", "Sings in a choir", "Walks to work"], 2]);
    await phone.context().close();
  });
}, 300_000);

test("App shell OE-06b (decision 0105, 3b) with Review full, a memory edit kept beside the Mac's goes whole to a file: said once with the file's name, Open shows it, and a to-do's tick waiting alongside is applied", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const bills = (await host.profile.todos.create({ title: "Pay the bills" }, crypto.randomUUID())).todo;
    const edited = "- Likes tea\n- Rides a bike\n";
    await setMemoryText(host, "- Likes tea\n");
    for (let at = 0; at < 200; at++) await host.profile.review.create({ data: { type: "memory", text: `Fact ${at}`, classification: "explicit" }, reason: "Entered by the owner." },
      `fill-${at}`, { kind: "manual", conversationId: null });
    const page = await open(390, { answer: "yes", phone: true, hash: "#/todos" });
    await recordToasts(page);
    await page.reload();
    const sent = changesSent(page);
    await memoryKept(page);
    await visit(page, ["#/todos"]);
    await todoRow(page, "Pay the bills").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await visit(page, ["#/memory"]);
    await editMemoryText(page, edited);
    await visit(page, ["#/todos"]);
    await page.getByTestId(`todo-toggle-${bills.id}`).click();
    await until(async () => await waitingLine(page) === "2 changes wait for your Mac", "both waiting");
    // Meanwhile at the Mac.
    await setMemoryText(host, "- Likes tea\n- Plays chess\n");
    await startHost();
    const fileNote = page.getByTestId("toast-info").filter({ hasText: "Review was full, so your memory edits are saved as a file: “Memory from QA phone, " });
    await fileNote.waitFor({ timeout: 60_000 });
    await until(async () => sent.length === 2 && (await storedPlainly(page)).waiting?.length === 0, "both answered", 30_000);
    const name = (await host.profile.listFiles("")).map(entry => entry.name).find(entry => entry.startsWith("Memory from QA phone, "));
    expect([name?.endsWith(".md"), (await host.profile.textSnapshot(name!)).text, await memoryText(host), (await host.profile.todos.get(bills.id)).completed,
      (await host.profile.review.list()).candidates.length]).toEqual([true, edited, "- Likes tea\n- Plays chess\n", true, 200]);
    expect((await fileNote.innerText()).replace(/\s+/g, " ")).toContain(`saved as a file: “${name}”.`);
    await shot(page, "oe06b-memory-file-390");
    // Open shows the file.
    await fileNote.getByTestId("toast-action").click();
    await page.getByTestId("file-viewer").waitFor();
    expect(await page.getByTestId("file-title").innerText()).toBe(name!);
    await page.keyboard.press("Escape");
    // Said once.
    await Bun.sleep(1_500);
    expect((await toastsSeen(page)).filter(text => text.startsWith("Review was full")).length).toBe(1);
    // Kept in parts (memory longer than a file takes), it says how many, naming the first.
    await visit(page, ["#/memory"]);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away again", 20_000);
    await editMemoryText(page, `${edited}- Grows tomatoes\n`);
    await page.route("**/api/changes/apply", async route => {
      const change = route.request().postDataJSON() as SentChange;
      await route.fulfill({ json: { id: change.id, result: "kept", review: 0, removed: 0, cut: 0, file: "Memory from QA phone, 12-12 15.40.md", parts: 2 } });
    });
    await startHost();
    await page.getByTestId("toast-info").filter({ hasText: "Review was full, so your memory edits are saved as 2 files, starting with “Memory from QA phone, 12-12 15.40.md”." })
      .waitFor({ timeout: 60_000 });
    await page.context().close();
  });
}, 300_000);

test("App shell PUX-15b / OE-06: a shortened memory suggestion names the complete file without claiming Review was full", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    for (const width of [390, 1280]) {
      const zh = width === 1280, start = `- Trip ${width}\n`, edited = `${start}- ${"Detailed plan ".repeat(100)}Last stop\n`;
      await setMemoryText(host, start);
      const page = await open(width, { phone: true, answer: "yes", language: zh ? "zh" : "en", dark: zh, hash: "#/todos" });
      await memoryKept(page);
      stopHost();
      await until(() => hostAwayNow(page), "Host away", 20_000);
      expect(await editMemoryText(page, edited)).toBe(start);
      await setMemoryText(host, `${start}- Other plans\n`);
      await startHost();
      const notice = page.getByTestId("toast-info").filter({ hasText: "Memory from QA phone" });
      await notice.waitFor({ timeout: 45_000 });
      expect(await notice.innerText()).toContain(zh ? "完整内容" : "The full text");
      expect(await notice.innerText()).not.toContain(zh ? "已满" : "was full");
      await shot(page, `pux15b-memory-${width}`);
      await notice.getByTestId("toast-action").click();
      const name = await page.getByTestId("file-title").innerText();
      expect((await host.profile.textSnapshot(name)).text).toBe(edited);
      expect(await page.pageErrors()).toEqual([]);
      await page.context().close();
    }
  });
}, 180_000);

test("App shell OE-06d (decision 0105, 3b) while a memory change waits for its answer, memory saved and cleared with the Host there go the same way: the save follows it, the clear joins the save, nothing is sent with a revision the Host never gave (no 409), and they go once it's answered", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const start = "- Likes tea\n", first = `${start}- Rides a bike\n`, second = `${first}- Plays golf\n`;
    await setMemoryText(host, start);
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page), puts: string[] = [], conflicts: string[] = [];
    page.on("request", request => { if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/review/memory") puts.push(request.url()); });
    page.on("response", response => { if (response.status() === 409) conflicts.push(response.url()); });
    await memoryKept(page);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await editMemoryText(page, first);
    // Back, its answer held: the Host is there, the change on its way.
    const held = await holdChanges(page);
    await startHost();
    await until(async () => held.held.length === 1 && !await hostAwayNow(page), "the change on its way, the Host there", 30_000);
    const waiting = async () => ((await storedPlainly(page)).waiting ?? []).map(change => [change.sent ?? false, change.fields]);
    // Saved again from what shows: it follows the change on its way.
    expect(await editMemoryText(page, second)).toBe(first);
    expect(await waiting()).toEqual([[true, { base: start, text: first }], [false, { base: first, text: second }]]);
    // Cleared: it joins the save that waits.
    await page.getByTestId("review-memory-clear").click();
    await page.getByTestId("dialog").locator('button[type="submit"]').click();
    await until(async () => JSON.stringify(await waiting()) === JSON.stringify([[true, { base: start, text: first }], [false, { base: first, text: "" }]]), "the clear joined");
    expect([puts, conflicts]).toEqual([[], []]);
    // Answered: in order, each once.
    await held.release();
    await until(async () => sent.length === 2 && (await storedPlainly(page)).waiting?.length === 0, "both sent", 30_000);
    expect([sent.map(change => change.fields), await memoryText(host), (await host.profile.review.list()).candidates, puts, conflicts])
      .toEqual([[{ base: start, text: first }, { base: first, text: "" }], "", [], [], []]);
    await page.context().close();
  });
}, 180_000);

// Decision 0105 (step 3, 3c): a card in a chat answered without the Host. The fixture's model runs a script ("run:…") whose card waits.
type CardChatView = { busy: boolean; pendingPrompt?: { id: string }; messages: { role: string; content: unknown }[] };
/** Words the fixture's model takes as a script (and what it says once the script returns), so a chat reads as a person's would. */
const spokenScripts = new Map<string, { source: string; reply?: (output: string) => string }>();
/** A chat whose request waits on the card its script asks (sent as `said`, when given). */
async function cardWaiting(api: Fixture["api"], source: string, said?: { text: string; reply?: (output: string) => string }) {
  const chat = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
  if (said) spokenScripts.set(said.text, { source, ...said.reply ? { reply: said.reply } : {} });
  expect((await api(`/api/conversations/${chat}/messages`, "POST", { text: said?.text ?? `run:${Buffer.from(source).toString("base64")}`, requestId: crypto.randomUUID() })).status).toBe(202);
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(100)) {
    const view = await (await api(`/api/conversations/${chat}`)).json() as CardChatView;
    if (view.pendingPrompt) return { chat, card: view.pendingPrompt.id };
  }
  throw new Error("The card never waited");
}
/** What the fixture's model says once a schedule's card was answered. */
const scheduled = (output: string) => output.includes("permission_denied") ? "Okay, I won't set that up." : "Done. I'll remind you tomorrow evening.";
const scheduleAsk = (name: string) => `return await ox.schedule.create({ purpose: "Schedule", name: ${JSON.stringify(name)}, frequency: "once", fireAt: ${JSON.stringify(new Date(Date.now() + 86_400_000).toISOString())}, prompt: "Water the plants" });`;
const scheduleNames = async (api: Fixture["api"]) => ((await (await api("/api/schedules")).json()) as { schedules: { name: string }[] }).schedules.map(schedule => schedule.name);
/** A card asked in a chat as a step asks it (a form with nothing secret, a hand-off), with nothing behind it but its answer. */
function askedCard(host: Host, chat: number, request: object) {
  const answer = (host.profile as unknown as { ask(id: number, request: object, signal: AbortSignal, clock: { pause(): void; resume(): void }, step: object, publish: () => Promise<void>): Promise<unknown> })
    .ask(chat, request, new AbortController().signal, { pause() {}, resume() {} }, { name: "fixture.card", purpose: "", status: "running" }, async () => {});
  answer.catch(() => {});
  return answer;
}
/** The chat shown with its card waiting, and kept in the copy as shown. */
async function chatKept(page: Page, chat: number, card = "pending-approval") {
  await visit(page, [`#/c/${chat}`]);
  await page.getByTestId(card).waitFor({ timeout: 15_000 });
  await until(async () => { await background(page); return keeps(await storedCopy(page), chatRead(chat)); }, "the chat kept in the copy");
}
const chatDone = async (host: Host, chat: number) => {
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(100)) {
    const view = await host.profile.view(chat);
    if (!view.busy && !view.pendingPrompt) return view;
  }
  throw new Error("The chat's request never ended");
};
const answerWaits = "Your answer goes when your Mac is back";

/** OE-08's flow. `clear`: with clear status (decision 0074), where a card answered in a request is one of its steps once the request is done. OE-08 and
 * OE-09 run with OPENOX_CLEAR_STATUS unset, so there the card stays one of its own whatever the environment sets. */
const cardAnsweredAway = (clear: boolean) => editsFixture(async ({ host, api, open, stopHost, startHost }) => {
  const { chat, card } = await cardWaiting(api, scheduleAsk("Water plants"), { text: "Remind me to water the plants tomorrow evening.", reply: scheduled });
  const page = await open(390, { answer: "yes", serviceWorkers: true, hash: "#/todos" });
  const sent = changesSent(page);
  await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
  await chatKept(page, chat);
  stopHost();
  await until(async () => await hostAwayNow(page), "the Host away", 20_000);
  // The answers that may wait are live, and the card says where they go; Always approve waits for the Mac, as before.
  const buttons = await page.locator('[data-testid="pending-approval"] .request-options button').evaluateAll(list => list.map(button => [(button as HTMLElement).dataset.testid, button.hasAttribute("data-keeps")]));
  expect(buttons).toEqual([["approval-approve", true], ["approval-approve-for-this-task", false], ["approval-always-approve", false], ["approval-deny", true]]);
  expect(await page.getByTestId("pending-approval").evaluate(element => getComputedStyle(element, "::after").content)).toBe(JSON.stringify(answerWaits));
  await page.getByTestId("approval-always-approve").click();
  await page.getByTestId("toast-info").filter({ hasText: "Answer when your Mac is back" }).waitFor();
  expect([await page.getByTestId("pending-approval").count(), await waitingLine(page)]).toEqual([1, ""]);
  // Approve: answered at once, marked, counted; nothing sent.
  await page.getByTestId("approval-approve").click();
  const resolved = page.getByTestId("resolved-approval");
  await resolved.waitFor();
  expect([(await resolved.locator(".request-result").innerText()).trim(), (await resolved.getByTestId("card-answer-waits").innerText()).trim(), await page.getByTestId("pending-approval").count(),
    await waitingLine(page), sent]).toEqual(["Approved", answerWaits, 0, "1 change waits for your Mac", []]);
  expect(await underPill(page, ['[data-testid="resolved-approval"]'])).toEqual([]);
  await shot(page, clear ? "oe08b-card-answered-390" : "oe08-card-answered-390");
  // Kept across a reload (an offline start).
  await page.reload();
  await until(async () => await offlinePage(page), "the offline start");
  await visit(page, [`#/c/${chat}`]);
  await until(async () => await page.getByTestId("card-answer-waits").count() === 1 && await page.getByTestId("pending-approval").count() === 0
    && await waitingLine(page) === "1 change waits for your Mac", "the answer shown again", 15_000);
  // Back: given once; the request goes on (its schedule made, its reply written); the mark goes.
  await startHost();
  await until(async () => sent.length === 1 && !await offlinePage(page) && await page.getByTestId("card-answer-waits").count() === 0 && await waitingLine(page) === "", "given", 60_000);
  const done = await chatDone(host, chat);
  expect([sent.map(change => [change.kind, change.fields]), await scheduleNames(api), plain(done.messages.at(-1)?.content)])
    .toEqual([[["card.answer", { chat, card, answer: "Approve" }]], ["Water plants"], "Done. I'll remind you tomorrow evening."]);
  await until(async () => (await cardGiven(page, clear)).includes("Approved"), "the card as the Host has it");
  await page.context().close();
});
/** The card the Host gave, once its request is done: a card of its own, or with clear status a step in its request's steps row (opened to read it). */
async function cardGiven(page: Page, clear: boolean) {
  if (!clear) return (await page.getByTestId("resolved-approval").innerText().catch(() => "")).trim();
  const toggle = page.getByTestId("activity-toggle").last();
  if (await toggle.count() === 0) return "";
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
  return (await page.locator(".activity-steps [data-testid=activity-card]").allInnerTexts()).join(" ");
}

test("App shell OE-08 (decision 0105, step 3, 3c) a card answered without the Host shows its answer at once, marked as going when the Mac is back, and the pill counts it, across a reload; Always approve still waits for the Mac; once back the answer is given once, the request goes on and the mark goes", () => gatesOff(["OPENOX_CLEAR_STATUS"], () => cardAnsweredAway(false)), 240_000);

test("App shell OE-08b (decision 0105, 3c) with clear status (OPENOX_CLEAR_STATUS) a card answered without the Host shows as answered, with its line, until the Host gives it, across a reload; then it's one of its request's steps", () =>
  gatesOn({ OPENOX_CLEAR_STATUS: "1" }, () => cardAnsweredAway(true)), 240_000);

/** OE-09's flow; `clear` as in OE-08's. */
const answeredAtTheMac = (clear: boolean) => editsFixture(async ({ host, api, open, stopHost, startHost }) => {
  const { chat, card } = await cardWaiting(api, scheduleAsk("Call the bank"), { text: "Remind me to call the bank on Monday.", reply: scheduled });
  const page = await open(390, { answer: "yes", hash: "#/todos" });
  const sent = changesSent(page);
  await chatKept(page, chat);
  stopHost();
  await until(async () => await hostAwayNow(page), "the Host away", 20_000);
  await page.getByTestId("approval-approve").click();
  await page.getByTestId("card-answer-waits").waitFor();
  // At the Mac meanwhile: Deny.
  host.profile.respond(chat, card, "Deny");
  await chatDone(host, chat);
  await startHost();
  const note = page.getByTestId("card-answer-note");
  await until(async () => sent.length === 1 && await note.count() === 1 && await waitingLine(page) === "", "said", 60_000);
  expect([(await note.innerText()).trim(), (await page.getByTestId("resolved-approval").locator(".request-result").innerText()).trim(), await page.getByTestId("card-answer-waits").count(),
    await scheduleNames(api)]).toEqual(["This was already answered: Denied.", "Denied", 0, []]);
  await shot(page, clear ? "oe09d-already-answered-390" : "oe09-already-answered-390");
  // Once: drawn again it's still one; the chat left and opened again, it's said.
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await Bun.sleep(500);
  expect(await note.count()).toBe(1);
  await visit(page, ["#/todos", `#/c/${chat}`]);
  await until(async () => (await cardGiven(page, clear)).includes("Denied"), "the card as the Host has it");
  await Bun.sleep(1_000);
  expect(await note.count()).toBe(0);
  await page.context().close();
});

test("App shell OE-09 (decision 0105, 3c) a card answered without the Host and at the Mac meanwhile: the phone's answer isn't given, and the card says it was already answered, with the Mac's answer, once", () => gatesOff(["OPENOX_CLEAR_STATUS"], () => answeredAtTheMac(false)), 240_000);

test("App shell OE-09d (decision 0105, 3c) with clear status (OPENOX_CLEAR_STATUS) a card answered without the Host and at the Mac meanwhile says it was already answered, once, as a card; then it's one of its request's steps", () =>
  gatesOn({ OPENOX_CLEAR_STATUS: "1" }, () => answeredAtTheMac(true)), 240_000);

test("App shell OE-09b (decision 0105, 3c) a card answered without the Host whose request was stopped at the Mac meanwhile: nothing is given, and the card says it had ended, when the chat is next opened (the person elsewhere as the Mac came back)", async () => {
  await editsFixture(async ({ host, api, open, stopHost, startHost }) => {
    const { chat } = await cardWaiting(api, scheduleAsk("Pay rent"), { text: "Remind me to pay the rent on the 1st.", reply: scheduled });
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page);
    await chatKept(page, chat);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("card-answer-waits").waitFor();
    await host.profile.stop(chat);
    await chatDone(host, chat);
    await visit(page, ["#/todos"]);
    await startHost();
    await until(async () => sent.length === 1 && await waitingLine(page) === "", "sent", 60_000);
    // The chat's read again while the person is elsewhere; it's said once they open it.
    await background(page);
    await visit(page, ["#/goals", `#/c/${chat}`]);
    const note = page.getByTestId("card-answer-note");
    await until(async () => await note.count() === 1, "said at the card");
    expect([(await note.innerText()).trim(), await page.getByTestId("card-answer-waits").count(), await scheduleNames(api)]).toEqual(["This had ended.", 0, []]);
    await shot(page, "oe09b-had-ended-390");
    await page.context().close();
  });
}, 240_000);

// With clear status the card answered at the end is one of its request's steps (OE-08b and OE-09d test that), so this runs without it.
test("App shell OE-09c (decision 0105, 3c) a card's answer the Host refuses is said once, naming the chat, and the card waits again as the Host has it, to be answered now", async () => {
  await gatesOff(["OPENOX_CLEAR_STATUS"], () => editsFixture(async ({ api, origin, open, stopHost, startHost }) => {
    const { chat } = await cardWaiting(api, scheduleAsk("Check the boiler"), { text: "Remind me to check the boiler.", reply: scheduled });
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await chatKept(page, chat);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("card-answer-waits").waitFor();
    await page.route(`${origin}/api/changes/apply`, route => route.fulfill({ json: { id: (route.request().postDataJSON() as { id: string }).id, result: "refused", reason: "Not now." } }), { times: 1 });
    await startHost();
    await page.getByTestId("toast-error").filter({ hasText: "Your answer in “Remind me to check the boiler.” couldn't be given." }).waitFor({ timeout: 60_000 });
    await until(async () => await page.getByTestId("pending-approval").count() === 1 && await page.getByTestId("card-answer-waits").count() === 0 && await waitingLine(page) === "",
      "the card waiting again");
    expect(await page.getByTestId("toast-error").count()).toBe(1);
    // Answered now, with the Host there.
    await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
    await page.getByTestId("approval-deny").click();
    await until(async () => (await page.getByTestId("resolved-approval").innerText().catch(() => "")).includes("Denied"), "answered");
    expect(await scheduleNames(api)).toEqual([]);
    await page.context().close();
  }));
}, 240_000);

// Decision 0105 (step 3, 3d): a chat's title, pin, archive and recall changed without the Host.
/** A side chat's menu item (decision 0062): on a phone a long press on its row in the sidebar, with a mouse its row's ⋯. */
async function sideChatMenu(page: Page, id: number, item: "chat-rename" | "chat-pin" | "chat-archive" | "chat-delete") {
  const row = page.getByTestId(`conversation-${id}`);
  if ((page.viewportSize()?.width ?? 0) >= 600) {
    await row.hover();
    await page.getByTestId(`chat-more-${id}`).click();
    await page.getByTestId("menu").waitFor();
    await page.getByTestId(item).click();
    return;
  }
  if (await drawer(page) !== "open") await openSidebar(page);
  await row.evaluate(element => element.scrollIntoView({ block: "center" }));
  await settle(page);
  const box = (await row.boundingBox())!;
  // WebKit has no CDP touch: there the menu opens as with a mouse, on a right click (the list's contextmenu).
  if (process.env.OX_ENGINE === "webkit") await row.click({ button: "right", position: { x: 60, y: box.height / 2 } });
  else await touchAt(page, box.x + 60, box.y + box.height / 2, 700);
  await page.getByTestId("row-menu").waitFor();
  await page.getByTestId(item).tap();
}
/** Renames a side chat from its menu, and waits for its row to show the new title. */
async function renameSideChat(page: Page, id: number, title: string) {
  await sideChatMenu(page, id, "chat-rename");
  await page.getByTestId("dialog-input").fill(title);
  await page.getByTestId("dialog-confirm").click();
  await until(async () => (await texts(page, `[data-testid="conversation-${id}"] .row-title`))[0] === title, `${title} in Side chats`);
}
/** A side chat renamed while the Host is away and its change can't wait: the page says so, and its row keeps its title. */
async function chatCantRename(page: Page, id: number) {
  const before = (await texts(page, `[data-testid="conversation-${id}"] .row-title`))[0];
  await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
  await sideChatMenu(page, id, "chat-rename");
  await page.getByTestId("dialog-input").fill("Renamed while away");
  await page.getByTestId("dialog-confirm").click();
  await page.getByTestId("toast-info").filter({ hasText: "Can't do that right now: your Mac can't be reached." }).waitFor();
  expect((await texts(page, `[data-testid="conversation-${id}"] .row-title`))[0]).toBe(before);
}
/** A side chat's second line while its change waits ("" without one). */
const chatMark = (page: Page, id: number) => texts(page, `[data-testid="chat-waiting-${id}"]`).then(list => list[0] ?? "");
const chatHeader = (page: Page) => texts(page, ".muse-chat-title").then(list => list[0] ?? "");
/** The side chats as listed and these chats, kept in the copy as shown. */
async function chatsKept(page: Page, chats: number[]) {
  await visit(page, chats.map(chat => `#/c/${chat}`));
  await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/conversations") && chats.every(chat => keeps(copy, chatRead(chat))); },
    "the chats kept in the copy");
}
const dailyAsk = (name: string) => `return await ox.schedule.create({ purpose: "Schedule", name: ${JSON.stringify(name)}, frequency: "daily", hour: 8, minute: 0, conversation: "current", prompt: ${JSON.stringify(name)} });`;
/** The chat a scheduled task runs in, as the Host lists it. */
const taskChat = async (api: Fixture["api"], name: string) => ((await (await api("/api/schedules")).json()) as { schedules: { name: string; conversationId: number | null }[] }).schedules
  .find(schedule => schedule.name === name)?.conversationId;

test("App shell OE-10 (decision 0105, step 3, 3d) without the Host a side chat renamed, another pinned and the open one archived show at once: the new title in its row and its chat's header, the pinned one first, the archived one gone from Side chats with Main chat open; each marked Waiting to sync and counted, across a reload; the Host back, they go in order, each once, the marks go (what the Host answered showing over the reads made before it, the old title never back), and the archived chat's daily task is in Main chat", async () => {
  await editsFixture(async ({ host, api, ids, open, stopHost, startHost }) => {
    const [gift, shoes, bigSur] = ids.sides as [number, number, number];
    const asked = await cardWaiting(api, dailyAsk("Water the plants"), { text: "Remind me every morning to water the plants.", reply: scheduled });
    expect((await api(`/api/conversations/${asked.chat}/respond`, "POST", { promptId: asked.card, answer: "Approve" })).status).toBe(200);
    await chatDone(host, asked.chat);
    const plants = asked.chat;
    expect(await taskChat(api, "Water the plants")).toBe(plants);
    const page = await open(390, { answer: "yes", serviceWorkers: true, hash: "#/main" });
    const sent = changesSent(page);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await chatsKept(page, [gift, plants]);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await renameSideChat(page, gift, "Mia's birthday present");
    await sideChatMenu(page, shoes, "chat-pin");
    await sideChatMenu(page, plants, "chat-archive");
    await page.getByTestId("dialog-confirm").click();
    await page.getByText("Side chat archived").waitFor();
    await page.waitForFunction(() => location.hash === "#/main");
    if (await drawer(page) !== "open") await openSidebar(page);
    // At once, with nothing sent: the pinned one first, the archived one gone, each change marked and counted.
    const shownNow = async () => [await sideTitles(page), await chatMark(page, gift), await chatMark(page, shoes), await page.getByTestId(`chat-pinned-${shoes}`).count(),
      await waitingLine(page)];
    const expected = [["Running shoes", "Big Sur weekend", "Mia's birthday present"], "Waiting to sync", "Waiting to sync", 1, "3 changes wait for your Mac"];
    await until(async () => JSON.stringify(await shownNow()) === JSON.stringify(expected), "the changes shown");
    expect([await page.getByTestId(`conversation-${plants}`).count(), await page.getByTestId(`chat-waiting-${bigSur}`).count(), sent]).toEqual([0, 0, []]);
    await shot(page, "oe10-chats-waiting-390");
    // The renamed chat's header.
    await visit(page, [`#/c/${gift}`]);
    await until(async () => await chatHeader(page) === "Mia's birthday present", "the new title in the chat's header");
    await shot(page, "oe10-header-renamed-390");
    // Kept across a reload: the offline start shows them the same.
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    await until(async () => await chatHeader(page) === "Mia's birthday present", "the header again", 15_000);
    await openSidebar(page);
    await until(async () => JSON.stringify(await shownNow()) === JSON.stringify(expected), "the changes shown again", 15_000);
    // Back: in order, each once; the marks go; the task moved with the archive. What the Host answered of each change shows at once over the reads made
    // before it: with the page's reads of the chat list and the renamed chat held from the first change sent, the renamed chat's row has its new title,
    // unmarked, and never its old one; then the reads come, and it stays.
    await page.addInitScript(id => {
      const seen = window as unknown as { giftTitles: string[]; recordTitles(): void };
      seen.giftTitles = [];
      const note = () => { const title = document.querySelector(`[data-testid="conversation-${id}"] .row-title`)?.textContent?.trim() ?? ""; if (seen.giftTitles.at(-1) !== title) seen.giftTitles.push(title); };
      seen.recordTitles = () => { note(); new MutationObserver(note).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); };
    }, gift);
    const titlesSeen = async () => [...new Set(await page.evaluate(() => (window as unknown as { giftTitles: string[] }).giftTitles.filter(Boolean)))];
    const held: Route[] = [];
    let holding = false;
    const reads = (url: URL) => url.pathname === "/api/conversations" || url.pathname === `/api/conversations/${gift}`;
    const hold = async (route: Route) => { if (holding && route.request().method() === "GET") held.push(route); else await route.continue().catch(() => {}); };
    await page.route(reads, hold);
    await page.route("**/api/changes/apply", async route => {
      if (!holding) { await page.evaluate(() => (window as unknown as { recordTitles(): void }).recordTitles()).catch(() => {}); holding = true; }
      await route.continue().catch(() => {});
    });
    await startHost();
    await until(async () => sent.length === 3 && !await offlinePage(page) && await page.locator('[data-testid^="chat-waiting-"]').count() === 0 && await waitingLine(page) === "",
      "everything sent", 60_000);
    await Bun.sleep(1_500);
    expect([(await sideTitles(page)).includes("Mia's birthday present"), await chatMark(page, gift)]).toEqual([true, ""]);
    // The hold is checked in Chromium: in WebKit page.route sees none of these requests, so nothing can be held there.
    if (process.env.OX_ENGINE !== "webkit") expect([held.length > 0, await titlesSeen()]).toEqual([true, ["Mia's birthday present"]]);
    await page.unroute(reads, hold);
    for (const route of held.splice(0)) await route.continue().catch(() => {});
    expect(sent.map(change => [change.kind, change.item, change.fields])).toEqual([["chat.update", String(gift), { title: "Mia's birthday present" }],
      ["chat.update", String(shoes), { favorite: true }], ["chat.update", String(plants), { archived: true }]]);
    expect(new Set(sent.map(change => change.id)).size).toBe(3);
    const now = async (id: number) => await host.profile.summary(id);
    expect([(await now(gift)).title, (await now(shoes)).favorite, (await now(plants)).archived, await taskChat(api, "Water the plants")])
      .toEqual(["Mia's birthday present", true, true, ids.main]);
    await until(async () => (await sideTitles(page)).join() === "Running shoes,Big Sur weekend,Mia's birthday present", "the Host's chats shown");
    if (process.env.OX_ENGINE !== "webkit") expect(await titlesSeen()).toEqual(["Mia's birthday present"]);
    await page.context().close();
  });
}, 240_000);

test("App shell OE-10b (decision 0105, 3d) two devices change one chat without the Host: both rename it, A later, and B pins it; A's title and B's pin are kept, whichever device comes back first; a rename at the Mac after shows on both, also when they draw their changes again", async () => {
  await editsFixture(async ({ host, api, ids, open, stopHost, startHost }) => {
    const [gift, shoes] = ids.sides as [number, number, number];
    const a = await open(1280, { hash: "#/main" }), b = await open(1280, { hash: "#/main", phone: true });
    for (const page of [a, b]) await chatsKept(page, []);
    const away = async () => { stopHost(); await until(async () => await hostAwayNow(a) && await hostAwayNow(b), "both away", 20_000); };
    const settled = (page: Page, what: string) => until(async () => await waitingLine(page) === "" && await page.locator('[data-testid^="chat-waiting-"]').count() === 0, what, 30_000);
    const now = async (id: number) => { const summary = await host.profile.summary(id); return [summary.title, summary.favorite]; };
    // Round 1: B comes back first.
    await away();
    await renameSideChat(b, gift, "Gift from B");
    await Bun.sleep(1_500);
    await renameSideChat(a, gift, "Gift from A");
    await sideChatMenu(b, gift, "chat-pin");
    await until(async () => await waitingLine(b) === "2 changes wait for your Mac" && (await sideTitles(b))[0] === "Gift from B", "B's pin shown");
    expect([await waitingLine(a), await waitingLine(b), await chatMark(a, gift), await chatMark(b, gift), (await sideTitles(b))[0]])
      .toEqual(["1 change waits for your Mac", "2 changes wait for your Mac", "Waiting to sync", "Waiting to sync", "Gift from B"]);
    await shot(b, "oe10b-renamed-and-pinned-1280");
    const heldA = await holdChanges(a);
    await startHost();
    await settled(b, "B's changes in");
    await heldA.release();
    await settled(a, "A's change in");
    expect(await now(gift)).toEqual(["Gift from A", true]);
    // Renamed at the Mac after: what each device heard from the Host before doesn't cover it.
    expect((await api(`/api/conversations/${gift}`, "PATCH", { title: "Gift from the Mac" })).status).toBe(200);
    for (const page of [a, b]) await until(async () => (await sideTitles(page)).includes("Gift from the Mac"), "the Mac's later title shown");
    // Round 2: A comes back first. Drawn again with these changes, the Mac's title stays.
    await away();
    await renameSideChat(b, shoes, "Shoes from B");
    await Bun.sleep(1_500);
    await renameSideChat(a, shoes, "Shoes from A");
    await sideChatMenu(b, shoes, "chat-pin");
    await until(async () => await waitingLine(b) === "2 changes wait for your Mac", "B's pin waiting");
    for (const page of [a, b]) expect((await sideTitles(page)).filter(title => title.startsWith("Gift"))).toEqual(["Gift from the Mac"]);
    const heldB = await holdChanges(b);
    await startHost();
    await settled(a, "A's change in");
    await heldB.release();
    await settled(b, "B's changes in");
    expect(await now(shoes)).toEqual(["Shoes from A", true]);
    for (const page of [a, b]) await until(async () => { const titles = await sideTitles(page); return titles.includes("Gift from the Mac") && titles.includes("Shoes from A"); }, "the result shown");
  });
}, 240_000);

test("App shell OE-10c (decision 0105, 3d) a chat changed without the Host and deleted at the Mac meanwhile: said once, by the title it showed here, that it isn't on the Mac any more, and nothing waits", async () => {
  await editsFixture(async ({ host, ids, open, stopHost, startHost }) => {
    const [gift] = ids.sides as [number];
    const page = await open(390, { answer: "yes", hash: "#/main" });
    await recordToasts(page);
    await page.reload();
    const sent = changesSent(page);
    await chatsKept(page, []);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await renameSideChat(page, gift, "Mia's present");
    await sideChatMenu(page, gift, "chat-pin");
    await until(async () => await waitingLine(page) === "2 changes wait for your Mac", "two waiting");
    await host.profile.remove(gift);
    await startHost();
    const gone = "“Mia's present” isn't on your Mac any more, so your change to it didn't go.";
    await page.getByTestId("toast-error").filter({ hasText: gone }).waitFor({ timeout: 60_000 });
    await until(async () => await waitingLine(page) === "" && !(await sideTitles(page)).includes("Mia's present"), "nothing waiting, the chat gone", 30_000);
    await Bun.sleep(1_500);
    expect([sent.map(change => change.fields), (await storedPlainly(page)).waiting, (await toastsSeen(page)).filter(text => text.includes("any more"))])
      .toEqual([[{ title: "Mia's present" }], [], [gone]]);
    await shot(page, "oe10c-deleted-on-mac-390");
    // Said once: not again on the next load.
    await page.reload();
    await page.getByTestId("app-tabbar").waitFor();
    await Bun.sleep(1_500);
    expect(await toastsSeen(page)).toEqual([]);
    await page.context().close();
  });
}, 180_000);

test("App shell OE-10d (decision 0105, 3d) a card answered and its chat renamed without the Host, then Clear while still away: at once, with nothing read, the card waits again and the old title is back in the chat's header and its row; with the chat no longer in the copy nothing done to it can wait (the card's buttons wait for the Mac and a tap keeps and sends nothing; a rename, a pin and an archive say the Mac can't be reached) until it's read again, and Clear with nothing waiting takes that at once too; back, the card is answered as usual", async () => {
  await editsFixture(async ({ api, open, stopHost, startHost }) => {
    const { chat } = await cardWaiting(api, scheduleAsk("Book the dentist"), { text: "Remind me to book the dentist.", reply: scheduled });
    const page = await open(1280, { answer: "yes", hash: "#/main" });
    await chatKept(page, chat);
    await chatsKept(page, [chat]);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("card-answer-waits").waitFor();
    await renameSideChat(page, chat, "Dentist");
    await until(async () => await chatHeader(page) === "Dentist" && await chatMark(page, chat) === "Waiting to sync" && await waitingLine(page) === "2 changes wait for your Mac",
      "both shown, marked and counted");
    // Clear, from Data controls over the open chat: nothing of it is read again.
    await visit(page, ["#/settings/data"]);
    const reads: string[] = [];
    page.on("request", request => { if (request.method() === "GET") reads.push(new URL(request.url()).pathname); });
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").getByTestId("dialog-confirm").click();
    await until(async () => await waitingLine(page) === "", "the changes cleared with the copy");
    await page.keyboard.press("Escape");
    await until(async () => await page.getByTestId("pending-approval").count() === 1 && await page.getByTestId("card-answer-waits").count() === 0
      && await chatHeader(page) === "Remind me to book the dentist." && (await texts(page, `[data-testid="conversation-${chat}"] .row-title`))[0] === "Remind me to book the dentist."
      && await page.locator('[data-testid^="chat-waiting-"]').count() === 0, "as last read, at once", 5_000);
    expect(reads.filter(path => /^\/api\/conversations(?:\/\d+)?$/.test(path))).toEqual([]);
    // The copy holds nothing of the chat now, so nothing done to it can wait here: the card's buttons wait for the Mac like any other card's, and a tap
    // keeps and sends nothing; a rename, a pin and an archive say the Mac can't be reached, and the chat stays as it was.
    const writes: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== "GET" && /^\/api\/(?:changes\/apply|conversations\/\d+(?:\/respond)?)$/.test(path)) writes.push(`${request.method()} ${path}`);
    });
    const cardLine = () => page.getByTestId("pending-approval").evaluate(element => getComputedStyle(element, "::after").content);
    expect([await page.locator("[data-keeps]").count(), await cardLine()]).toEqual([0, '"Answer when your Mac is back"']);
    await shot(page, "oe10d-cleared-away-1280");
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("toast-info").filter({ hasText: "Answer when your Mac is back" }).waitFor();
    await chatCantRename(page, chat);
    await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
    await sideChatMenu(page, chat, "chat-pin");
    await page.getByTestId("toast-info").filter({ hasText: "Can't do that right now: your Mac can't be reached." }).waitFor();
    await sideChatMenu(page, chat, "chat-archive");
    await page.getByTestId("dialog-confirm").click();
    await page.getByTestId("dialog-error").waitFor();
    const refusal = (await page.getByTestId("dialog-error").innerText()).trim();
    await page.getByTestId("dialog-cancel").click();
    expect([refusal, await page.getByTestId("pending-approval").count(), await page.getByTestId("card-answer-waits").count(), await page.getByTestId(`chat-pinned-${chat}`).count(),
      (await texts(page, `[data-testid="conversation-${chat}"] .row-title`))[0], await waitingLine(page), (await storedPlainly(page)).waiting ?? [], writes])
      .toEqual(["The Host can't be reached right now.", 1, 0, 0, "Remind me to book the dentist.", "", [], []]);
    // Back, the chat read again is in the copy again, so away once more its card's answer can wait. Clear in another tab then, with nothing waiting, takes
    // that at once here, the chat still open.
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    await visit(page, ["#/main"]);
    await chatKept(page, chat);
    const other = await page.context().newPage();
    await other.goto(page.url().replace(/#.*$/, "#/settings/data"));
    await other.getByTestId("data-copy-clear").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away again", 20_000);
    expect([await page.getByTestId("approval-approve").getAttribute("data-keeps"), await cardLine()]).toEqual(["", JSON.stringify(answerWaits)]);
    await other.getByTestId("data-copy-clear").click();
    await other.getByTestId("data-copy-clear-confirm").getByTestId("dialog-confirm").click();
    await until(async () => await page.getByTestId("pending-approval").count() === 1 && await page.locator("[data-keeps]").count() === 0
      && await cardLine() === '"Answer when your Mac is back"', "the card waiting for the Mac at once, here", 5_000);
    await other.close();
    // Back again: answered as usual, the request goes on.
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back again", 20_000);
    await page.getByTestId("approval-approve").click();
    await until(async () => (await scheduleNames(api)).includes("Book the dentist") && await page.getByTestId("pending-approval").count() === 0, "answered as usual", 30_000);
    expect([writes, await waitingLine(page)]).toEqual([[`POST /api/conversations/${chat}/respond`], ""]);
  });
}, 240_000);

// Decision 0105 (step 3, 3e): a to-do, a goal or a side chat deleted without the Host.
const awayDelete = "It goes from here now, and from your Mac when it's back, with its messages and files. If it changed there meanwhile, you'll be asked first.";
/** Deletes a to-do from its row, confirming. */
async function deleteTodoRow(page: Page, id: string) {
  await page.getByTestId(`todo-delete-${id}`).click();
  await page.getByTestId("dialog-confirm").click();
}
const gone = async (read: () => Promise<unknown>) => await read().then(() => false, () => true);
/** A to-do's and a side chat's delete while the Host is away, where they can't wait: the to-do says so and stays; the chat's question is the usual one, and
 * its delete can't be made (Cancel then). */
async function deleteCant(page: Page, todo: string, title: string, chat: number) {
  await visit(page, ["#/todos"]);
  await page.getByTestId("todo-filter-all").click();
  await todoRow(page, title).waitFor();
  await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
  await deleteTodoRow(page, todo);
  await page.getByTestId("toast-info").filter({ hasText: "Can't do that right now: your Mac can't be reached." }).waitFor();
  await sideChatMenu(page, chat, "chat-delete");
  const asked = (await page.getByTestId("dialog").innerText()).replace(/\s+/g, " ");
  await page.getByTestId("dialog-confirm").click();
  await page.getByTestId("dialog-error").waitFor();
  await page.getByTestId("dialog-cancel").click();
  expect([asked.includes(awayDelete), asked.includes("This permanently deletes the chat"), await todoRow(page, title).count(), await page.getByTestId(`conversation-${chat}`).count()])
    .toEqual([false, true, 1, 1]);
}

test("App shell OE-11 (decision 0105, step 3, 3e) without the Host a to-do (its tick waiting going with it), a goal and a side chat deleted go at once and are counted, across a reload, the chat's question saying where its delete goes; the Host back, each is deleted once, in order", async () => {
  await editsFixture(async ({ host, ids, open, stopHost, startHost }) => {
    const [gift] = ids.sides as [number];
    const rent = (await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID())).todo;
    const spanish = (await host.profile.goals.create({ title: "Learn Spanish", outcome: "Hold a conversation" }, crypto.randomUUID())).goal;
    const page = await open(390, { answer: "yes", serviceWorkers: true, hash: "#/goals" });
    const sent = changesSent(page);
    await until(async () => await page.evaluate(async () => !!(await (await caches.open("ox-offline")).match("/offline.html"))).catch(() => false), "the worker keeps the page");
    await page.getByTestId(`goal-row-${spanish.id}`).waitFor();
    await chatsKept(page, [gift]);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/todos") && keeps(copy, "/api/goals"); }, "the to-dos and goals kept");
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    // Ticked, then deleted: its own change goes with it, and only the delete waits.
    await page.getByTestId(`todo-toggle-${rent.id}`).click();
    await until(async () => await waitingLine(page) === "1 change waits for your Mac" && await todoRow(page, "Pay rent").getByTestId("todo-waiting").count() === 1, "the tick waiting");
    await deleteTodoRow(page, rent.id);
    await until(async () => await todoRow(page, "Pay rent").count() === 0 && await waitingLine(page) === "1 change waits for your Mac", "the to-do gone at once");
    expect((await storedPlainly(page)).waiting?.map(change => change.kind)).toEqual(["todo.delete"]);
    await visit(page, ["#/goals"]);
    await page.getByTestId(`goal-row-menu-${spanish.id}`).click();
    await page.getByTestId("goal-delete-menu").click();
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await page.getByTestId(`goal-row-${spanish.id}`).count() === 0 && await waitingLine(page) === "2 changes wait for your Mac", "the goal gone at once");
    // The side chat, from its menu: its question says where the delete goes.
    await sideChatMenu(page, gift, "chat-delete");
    expect((await page.getByTestId("dialog").innerText()).replace(/\s+/g, " ")).toContain(awayDelete);
    await shot(page, "oe11-chat-delete-away-390");
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await page.getByTestId(`conversation-${gift}`).count() === 0 && await waitingLine(page) === "3 changes wait for your Mac", "the chat gone at once");
    expect(sent).toEqual([]);
    await shot(page, "oe11-deleted-away-390");
    // Kept across a reload (an offline start): still gone, still counted.
    await page.reload();
    await until(async () => await offlinePage(page), "the offline start");
    const allGone = async () => {
      await visit(page, ["#/todos"]);
      await page.getByTestId("todo-filter-all").click();
      return await todoRow(page, "Pay rent").count() === 0 && await page.getByTestId(`conversation-${gift}`).count() === 0 && await waitingLine(page) === "3 changes wait for your Mac";
    };
    await until(allGone, "still gone after the reload", 15_000);
    await visit(page, ["#/goals"]);
    await until(async () => await page.getByTestId("goals-page").getAttribute("data-loaded") === "true" && await page.getByTestId(`goal-row-${spanish.id}`).count() === 0, "the goal still gone");
    // Back: each deleted once, in order.
    await startHost();
    await until(async () => sent.length === 3 && !await offlinePage(page) && await waitingLine(page) === "", "everything sent", 60_000);
    expect(sent.map(change => [change.kind, change.item, change.revision ?? null])).toEqual([["todo.delete", rent.id, 1], ["goal.delete", spanish.id, 1], ["chat.delete", String(gift), null]]);
    expect(new Set(sent.map(change => change.id)).size).toBe(3);
    expect([await gone(() => host.profile.todos.get(rent.id)), await gone(() => host.profile.goals.get(spanish.id)), await gone(() => host.profile.summary(gift))]).toEqual([true, true, true]);
    await Bun.sleep(1_500);
    expect([await page.getByTestId(`conversation-${gift}`).count(), (await storedPlainly(page)).waiting]).toEqual([0, []]);
    await page.context().close();
  });
}, 240_000);

test("App shell OE-11b (decision 0105, 3e) a to-do and a side chat deleted without the Host and changed at the Mac meanwhile come back with the Host's question, counted apart while the Host is away again; Keep leaves the to-do as the Mac has it, Delete deletes the chat; nothing waits", async () => {
  await editsFixture(async ({ host, ids, open, stopHost, startHost }) => {
    const [gift] = ids.sides as [number];
    const rent = (await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page);
    await chatsKept(page, [gift]);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    const away = async () => { stopHost(); await until(async () => await hostAwayNow(page), "the Host away", 20_000); };
    await away();
    await deleteTodoRow(page, rent.id);
    await sideChatMenu(page, gift, "chat-delete");
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await todoRow(page, "Pay rent").count() === 0 && await page.getByTestId(`conversation-${gift}`).count() === 0
      && await waitingLine(page) === "2 changes wait for your Mac", "both gone at once");
    // Meanwhile, at the Mac: the to-do renamed, the chat renamed.
    await host.profile.todos.update(rent.id, { title: "Pay the rent", expectedRevision: rent.revision });
    await host.updateChat(gift, { title: "Mia's birthday" });
    await startHost();
    // Both come back, as the Mac has them, with the question.
    await until(async () => sent.length === 2 && await todoRow(page, "Pay the rent").count() === 1 && await page.getByTestId(`todo-asks-${rent.id}`).count() === 1
      && await page.getByTestId(`chat-asks-${gift}`).count() === 1 && (await texts(page, `[data-testid="conversation-${gift}"] .row-title`))[0] === "Mia's birthday",
      "both back with the question", 60_000);
    const question = "Changed on your Mac since. Delete it anyway?";
    expect([(await page.getByTestId(`todo-asks-${rent.id}`).innerText()).includes(question), (await page.getByTestId(`chat-asks-${gift}`).innerText()).includes(question),
      await todoRow(page, "Pay the rent").getByTestId("todo-waiting").count(), await waitingLine(page)]).toEqual([true, true, 0, ""]);
    if (await drawer(page) === "open") { await page.keyboard.press("Escape"); await until(async () => await drawer(page) === "closed", "Side chats closed"); }
    await shot(page, "oe11b-todo-question-390");
    await openSidebar(page);
    await shot(page, "oe11b-chat-question-390");
    // The Host away again: the pill counts them apart.
    await away();
    await until(async () => await waitingLine(page) === "2 changes need your answer", "counted apart");
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    // Delete the chat anyway: deleted. Keep the to-do: it stays as the Mac has it.
    await page.getByTestId(`chat-asks-delete-${gift}`).click();
    await until(async () => sent.length === 3 && await page.getByTestId(`conversation-${gift}`).count() === 0, "the chat deleted", 30_000);
    await page.keyboard.press("Escape");
    await page.getByTestId(`todo-asks-keep-${rent.id}`).click();
    await until(async () => await page.getByTestId(`todo-asks-${rent.id}`).count() === 0 && await todoRow(page, "Pay the rent").count() === 1, "the to-do kept");
    await Bun.sleep(1_500);
    expect(sent.map(change => [change.kind, change.item, (change.fields.confirmed as { title?: string } | undefined)?.title ?? null]))
      .toEqual([["todo.delete", rent.id, null], ["chat.delete", String(gift), null], ["chat.delete", String(gift), "Mia's birthday"]]);
    expect([(await host.profile.todos.get(rent.id)).title, await gone(() => host.profile.summary(gift)), (await storedPlainly(page)).waiting, await waitingLine(page)])
      .toEqual(["Pay the rent", true, [], ""]);
    await page.context().close();
  });
}, 240_000);

test("App shell OE-11c (decision 0105, 3e) a to-do added, ticked and deleted without the Host goes with nothing sent: nothing waits, and it never reaches the Mac; one whose add reached the Mac with its answer lost isn't taken back: deleted away, its add goes again and the delete follows, to the to-do the Mac made, which is deleted", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID());
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId("todo-new").click();
    await page.getByTestId("todo-title").fill("Buy stamps");
    await page.getByTestId("todo-save").click();
    await todoRow(page, "Buy stamps").waitFor();
    await todoRow(page, "Buy stamps").locator('[data-testid^="todo-toggle-"]').click();
    await until(async () => await waitingLine(page) === "2 changes wait for your Mac", "added and ticked");
    await todoRow(page, "Buy stamps").locator('[data-testid^="todo-delete-"]').click();
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await todoRow(page, "Buy stamps").count() === 0 && await waitingLine(page) === "", "gone, with nothing waiting");
    expect((await storedPlainly(page)).waiting).toEqual([]);
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    await Bun.sleep(3_000);
    expect([sent, (await host.profile.todos.list()).map(todo => todo.title), await todoRow(page, "Buy stamps").count()]).toEqual([[], ["Pay rent"], 0]);
    // An add that reached the Mac with its answer lost, so it may be there: marked as maybe sent before it first went. The page's reads of the to-dos are
    // held meanwhile, so it still shows the add as made here.
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away again", 20_000);
    await page.getByTestId("todo-new").click();
    await page.getByTestId("todo-title").fill("Buy envelopes");
    await page.getByTestId("todo-save").click();
    await todoRow(page, "Buy envelopes").waitFor();
    const held: Route[] = [];
    const todos = (url: URL) => url.pathname === "/api/todos";
    const hold = async (route: Route) => { if (route.request().method() === "GET") held.push(route); else await route.continue().catch(() => {}); };
    const lose = async (route: Route) => { await route.fetch(); await route.abort("connectionreset"); };
    await page.route(todos, hold);
    await page.route("**/api/changes/apply", lose);
    await startHost();
    await until(async () => (await host.profile.todos.list()).some(todo => todo.title === "Buy envelopes"), "the add taken on the Mac, its answer lost", 30_000);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away once more", 20_000);
    await page.unroute("**/api/changes/apply", lose);
    await page.unroute(todos, hold);
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    await until(async () => await todoRow(page, "Buy envelopes").count() === 1, "the add shown once, as made here");
    expect((await storedPlainly(page)).waiting?.map(change => [change.kind, change.sent ?? null])).toEqual([["todo.create", true]]);
    // Deleted away: the add stays and the delete follows it; back, the add is answered and the delete goes to the to-do the Mac made.
    await todoRow(page, "Buy envelopes").locator('[data-testid^="todo-delete-"]').click();
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await todoRow(page, "Buy envelopes").count() === 0 && await waitingLine(page) === "2 changes wait for your Mac", "gone at once, the add and its delete waiting");
    await startHost();
    await until(async () => (await storedPlainly(page)).waiting?.length === 0 && !(await host.profile.todos.list()).some(todo => todo.title === "Buy envelopes"), "deleted on the Mac", 60_000);
    const adds = sent.filter(change => change.kind === "todo.create"), deletes = sent.filter(change => change.kind === "todo.delete");
    expect([new Set(adds.map(change => change.id)).size, deletes.length, deletes[0]?.item !== adds[0]?.id, deletes[0]?.revision, (await host.profile.todos.list()).map(todo => todo.title)])
      .toEqual([1, 1, true, 1, ["Pay rent"]]);
    await page.context().close();
  });
}, 240_000);

test("App shell OE-11d (decision 0105, 3e) a to-do deleted without the Host right after its tick was answered, before the page read the to-dos again, is made on the revision the tick made, shown as the Host answered: it's deleted, with no question", async () => {
  await editsFixture(async ({ host, open, stopHost, startHost }) => {
    const rent = (await host.profile.todos.create({ title: "Pay rent" }, crypto.randomUUID())).todo;
    const page = await open(1280, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Pay rent").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${rent.id}`).click();
    await until(async () => await waitingLine(page) === "1 change waits for your Mac", "the tick waiting");
    // Back: the tick is answered, while the page's reads of the to-dos are held, so it can't read them again.
    const held: Route[] = [];
    const todos = (url: URL) => url.pathname === "/api/todos";
    const hold = async (route: Route) => { if (route.request().method() === "GET") held.push(route); else await route.continue().catch(() => {}); };
    await page.route(todos, hold);
    await startHost();
    await until(async () => sent.length === 1 && (await host.profile.todos.get(rent.id)).revision === 2 && (await storedPlainly(page)).waiting?.length === 0, "the tick answered", 30_000);
    // Away again before the to-dos are read: it shows as the Host answered (ticked), and deleting it is made on that revision.
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away again", 20_000);
    await page.unroute(todos, hold);
    for (const route of held.splice(0)) await route.abort().catch(() => {});
    await until(async () => await page.getByTestId(`todo-toggle-${rent.id}`).getAttribute("aria-checked") === "true", "shown as the Host answered");
    await deleteTodoRow(page, rent.id);
    await until(async () => await todoRow(page, "Pay rent").count() === 0 && await waitingLine(page) === "1 change waits for your Mac", "the delete waiting");
    await startHost();
    await until(async () => sent.length === 2 && !await hostAwayNow(page) && (await storedPlainly(page)).waiting?.length === 0, "the delete sent", 30_000);
    await Bun.sleep(1_500);
    expect([sent.map(change => [change.kind, change.revision]), await gone(() => host.profile.todos.get(rent.id)), await page.getByTestId(`todo-asks-${rent.id}`).count(),
      await todoRow(page, "Pay rent").count()]).toEqual([[["todo.update", 1], ["todo.delete", 2]], true, 0, 0]);
    await page.context().close();
  });
}, 180_000);

test("App shell OE-11e (decision 0105, 3e) a side chat deleted without the Host and archived at the Mac meanwhile isn't deleted: back, it's said once, by the title it showed here, that it's in Archived chats; it stays out of Side chats and nothing waits", async () => {
  await editsFixture(async ({ host, ids, open, stopHost, startHost }) => {
    const [gift, shoes] = ids.sides as [number, number];
    const page = await open(1280, { answer: "yes", hash: "#/main" });
    await recordToasts(page);
    await page.reload();
    const sent = changesSent(page);
    await chatsKept(page, [gift]);
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await sideChatMenu(page, gift, "chat-delete");
    await page.getByTestId("dialog-confirm").click();
    await until(async () => await page.getByTestId(`conversation-${gift}`).count() === 0 && await waitingLine(page) === "1 change waits for your Mac", "gone at once");
    await host.updateChat(gift, { archived: true });
    await startHost();
    const said = "“Birthday gift for Mia” was archived on your Mac, so it wasn't deleted. It's in Archived chats.";
    await page.getByTestId("toast-error").filter({ hasText: said }).waitFor({ timeout: 60_000 });
    await until(async () => sent.length === 1 && (await storedPlainly(page)).waiting?.length === 0, "answered", 30_000);
    await Bun.sleep(1_500);
    expect([await page.getByTestId(`conversation-${gift}`).count(), (await host.profile.summary(gift)).archived, (await toastsSeen(page)).filter(text => text.includes("archived"))])
      .toEqual([0, true, [said]]);
    await shot(page, "oe11e-archived-on-mac-1280");
    // Said once: not again on the next load.
    await page.reload();
    await page.getByTestId(`conversation-${shoes}`).waitFor();
    await Bun.sleep(1_500);
    expect(await toastsSeen(page)).toEqual([]);
    await page.context().close();
  });
}, 180_000);

// Follow-ups from the OE-16 journey (decision 0105): the agent's sheet without the Host.
/** Whether each of the agent sheet's tabs is what a finger on its middle reaches (not the connection pill over it). */
const tabsClear = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".muse-agent-tabs button")].map(button => {
  const box = button.getBoundingClientRect();
  return !!document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(".muse-agent-tabs");
}));
/** The agent's name chip under its picture: whole above the agent's sheet, and under the page's dim (a finger on its middle doesn't reach it). */
const chipAboveSheet = (page: Page) => page.evaluate(() => {
  const chip = document.querySelector<HTMLElement>(".app-name-pill")!.getBoundingClientRect(), sheet = document.querySelector<HTMLElement>('[data-testid="muse-agent"]')!.getBoundingClientRect();
  return { whole: chip.bottom <= sheet.top, dimmed: !document.elementFromPoint(chip.left + chip.width / 2, chip.top + chip.height / 2)?.closest(".app-name-pill") };
});
/** The agent panel's line under the agent's name: what it says, and each dot it draws (its own `::before`, as the header's away, and the green one in it), by
 * colour, opacity and size. */
const panelConnection = (page: Page) => page.getByTestId("muse-agent-connection").evaluate(line => {
  const drawn = (style: CSSStyleDeclaration) => `${style.backgroundColor} ${style.opacity} ${style.width}`, before = getComputedStyle(line, "::before");
  return [line.textContent?.trim(), [...["none", "normal"].includes(before.content) ? [] : [drawn(before)], ...[...line.querySelectorAll(".muse-connection-dot")].map(dot => drawn(getComputedStyle(dot)))]];
});
/** The header's line in the agent's name chip (Offline while the Host is away), the same way. */
const headerPresence = (page: Page) => page.getByTestId("agent-presence-status").evaluate(line => {
  const before = getComputedStyle(line, "::before");
  return [line.textContent?.trim(), ["none", "normal"].includes(before.content) ? [] : [`${before.backgroundColor} ${before.opacity} ${before.width}`]];
});
/** Whether the connection pill is what a finger on its middle reaches. */
const pillOnTop = (page: Page) => page.evaluate(() => {
  const pill = document.querySelector<HTMLElement>('[data-testid="connection-pill"]'), box = pill?.getBoundingClientRect();
  return !!box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest('[data-testid="connection-pill"]') === pill;
});

test("App shell OE-18 (decision 0105, from the OE-16 journey) without the Host, on a phone the agent's sheet dims the connection pill with the page, so its tabs stay clear; Activity shows the scheduled work and the updates this device's full copy keeps, with no error, as the Host goes and opened again; a browser that said no to the full copy (0081's copy) says of the tasks and the updates it doesn't keep that they're there when the Mac is back, with no error and never \"No scheduled tasks\"; back, they show", async () => {
  await editsFixture(async ({ host, api, open, stopHost, startHost }) => {
    const created = ((await (await api("/api/schedules", "POST", { name: "Evening digest", prompt: "Do the evening digest.",
      recurrence: { type: "daily", hour: 18, minute: 0, timeZone: "UTC" }, enabled: true })).json()) as { schedule: { id: string } }).schedule;
    const rent = (await host.profile.todos.create({ title: "Pay rent", dueAt: new Date(Date.now() + 86_400_000).toISOString(), timeZone: "UTC" }, crypto.randomUUID())).todo;
    const page = await open(390, { answer: "yes", hash: "#/main" });
    // A browser that said no to the full copy: 0081's copy, which keeps what's opened but not the to-dos or the updates. Activity isn't opened on it while
    // the Host is there.
    const smaller = await open(390, { hash: "#/main" });
    await smaller.getByTestId("composer-input").waitFor();
    await iphoneInsets(page);
    const sheet = page.getByTestId("muse-agent");
    const openSheet = async () => { await page.getByTestId("agent-presence-avatar").click(); await sheet.waitFor(); await settle(page); };
    const closeSheet = async () => { await page.keyboard.press("Escape"); await sheet.waitFor({ state: "detached" }); await settle(page); };
    // Read once with the Host there, so the copy keeps the schedules, the to-dos and the updates; the Host goes with the sheet open, which shows the copy's
    // (drawn again: a list that wasn't there before).
    await openSheet();
    await page.getByTestId("muse-attention-list").waitFor();
    await until(async () => { await background(page); const copy = await storedCopy(page); return keeps(copy, "/api/schedules") && keeps(copy, "/api/todos") && !!copy?.paths.includes("/api/notifications"); },
      "the scheduled work and the updates kept");
    await until(async () => { await background(smaller); return keeps(await storedCopy(smaller), "/api/settings"); }, "the browser's copy");
    const smallerCopy = (await storedCopy(smaller))!;
    expect([smallerCopy.paths.includes("/api/todos"), smallerCopy.paths.includes("/api/notifications")]).toEqual([false, false]);
    await page.getByTestId("muse-attention-list").evaluate(list => list.setAttribute("data-before", ""));
    stopHost();
    await until(async () => await hostAwayNow(page) && await page.locator('[data-testid="muse-attention-list"]:not([data-before])').count() === 1, "the Host away, the sheet showing the copy's", 20_000);
    // Opened again while away, the same.
    await closeSheet();
    await openSheet();
    const clear = await tabsClear(page);
    expect([clear.length > 1, clear.every(Boolean)]).toEqual([true, true]);
    const count = page.getByTestId("muse-task-count");
    await count.waitFor();
    if (await count.getAttribute("aria-expanded") !== "true") await count.click();
    expect([await page.getByTestId("muse-agent-error").count(), await page.getByTestId(`muse-task-${created.id}`).count(), await page.getByTestId(`muse-reminder-${rent.id}`).count(),
      await page.getByTestId("muse-attention-away").count(), await page.getByTestId("muse-attention-list").locator(".muse-attention-row").count() > 0]).toEqual([0, 1, 1, 0, true]);
    await shot(page, "oe18-agent-sheet-away-390");
    // The browser with 0081's copy, its Activity opened for the first time away: the tasks and the updates it doesn't keep are there when the Mac is back,
    // with no error, and the tasks aren't "No scheduled tasks".
    await until(async () => await hostAwayNow(smaller), "the Host away in the browser", 20_000);
    await smaller.getByTestId("agent-presence-avatar").click();
    await smaller.locator('[data-testid="muse-task-count"], [data-testid="muse-agent-error"]').first().waitFor();
    expect(await smaller.evaluate(() => ["muse-agent-error", "muse-tasks-empty", "muse-tasks-away", "muse-attention-away"]
      .map(id => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? null)))
      .toEqual([null, null, "Available when your Mac is back", "Available when your Mac is back"]);
    await smaller.context().close();
    // Closed, the pill is on top again.
    await closeSheet();
    expect(await pillOnTop(page)).toBe(true);
    // Back: its updates show.
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    await openSheet();
    await page.getByTestId("muse-attention-list").waitFor({ timeout: 15_000 });
    expect(await page.getByTestId("muse-attention-away").count()).toBe(0);
    await page.context().close();
  });
}, 180_000);

test("App shell OE-12 (decision 0105, 3a, 3b, 3c, 3d, 3e) with OPENOX_OFFLINE_EDITS off a change without the Host waits as before: it can't be made, nothing is kept and nothing is sent; memory's sheet, a card's buttons, a chat's menu and a delete say so as before, as they do with the gate on when the Host's settings don't offer memory, cards, chats or deletes", async () => {
  await gatesOff(["OPENOX_OFFLINE_EDITS"], () => fullCopyFixture(async ({ host, api, ids, open, stopHost, startHost }) => {
    const features = ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features;
    expect([features.offlineEdits, features.offlineMemory, features.offlineCards, features.offlineChats]).toEqual([undefined, undefined, undefined, undefined]);
    const [gift] = ids.sides as [number];
    const call = (await host.profile.todos.create({ title: "Call grandma" }, crypto.randomUUID())).todo;
    await setMemoryText(host, "- Likes tea\n");
    const asked = await cardWaiting(api, scheduleAsk("Gate off"));
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    const sent = changesSent(page);
    await memoryKept(page);
    await chatKept(page, asked.chat);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Call grandma").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${call.id}`).click();
    await page.getByTestId("toast-info").filter({ hasText: "Can't do that right now: your Mac can't be reached." }).waitFor();
    expect([await page.getByTestId(`todo-toggle-${call.id}`).getAttribute("aria-checked"), await page.getByTestId("todo-waiting").count(),
      await page.getByTestId("todo-edits-later").count(), await waitingLine(page), (await storedPlainly(page)).waiting ?? []]).toEqual(["false", 0, 0, "", []]);
    // A card (3c): its buttons wait, and say so, as before.
    await visit(page, [`#/c/${asked.chat}`]);
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("toast-info").filter({ hasText: "Answer when your Mac is back" }).waitFor();
    expect([await page.getByTestId("pending-approval").count(), await page.locator("[data-keeps]").count(), await page.getByTestId("card-answer-waits").count(), await waitingLine(page),
      (await storedPlainly(page)).waiting ?? []]).toEqual([1, 0, 0, "", []]);
    // A chat (3d): renaming it can't be done, as before.
    await chatCantRename(page, gift);
    expect([await page.locator('[data-testid^="chat-waiting-"]').count(), await waitingLine(page), (await storedPlainly(page)).waiting ?? []]).toEqual([0, "", []]);
    // Deletes (3e): a to-do's says it can't be done, a side chat's question is as before and it can't be done either; nothing goes.
    await deleteCant(page, call.id, "Call grandma", gift);
    expect([await waitingLine(page), (await storedPlainly(page)).waiting ?? []]).toEqual(["", []]);
    // Memory: the sheet can't save, says why, and stays open with the edit; nothing waits.
    await visit(page, ["#/memory"]);
    await page.getByTestId("review-memory-edit").click();
    await page.getByTestId("review-memory-input").fill("- Likes coffee\n");
    await page.getByTestId("review-memory-save").click();
    await page.getByTestId("review-memory-error").waitFor();
    expect([(await page.getByTestId("review-memory-error").innerText()).trim(), await page.getByTestId("review-memory-input").inputValue(), await page.getByTestId("memory-waiting").count(),
      await page.getByTestId("memory-edits-later").count(), await waitingLine(page), (await storedPlainly(page)).waiting ?? []])
      .toEqual(["The Host can't be reached right now.", "- Likes coffee\n", 0, 0, "", []]);
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    await Bun.sleep(3_000);
    expect([sent, (await host.profile.todos.get(call.id)).revision, await memoryText(host), (await host.profile.view(asked.chat)).pendingPrompt?.id, (await host.profile.summary(gift)).title])
      .toEqual([[], 1, "- Likes tea\n", asked.card, "Birthday gift for Mia"]);
  }));
  // The gate on, with a Host whose settings offer neither memory, cards nor chats (one before 3b): memory's sheet, a card's buttons and a chat's menu say so
  // as before, while a to-do's change waits.
  await editsFixture(async ({ host, api, ids, origin, open, stopHost, startHost }) => {
    const [gift] = ids.sides as [number];
    const call = (await host.profile.todos.create({ title: "Call grandpa" }, crypto.randomUUID())).todo;
    await setMemoryText(host, "- Likes tea\n");
    const asked = await cardWaiting(api, scheduleAsk("Older Host"));
    const page = await open(390, { answer: "yes", hash: "#/todos" });
    await page.route(`${origin}/api/settings`, async route => {
      try {
        const response = await route.fetch(), json = await response.json() as { features?: Record<string, unknown> };
        if (json.features) { delete json.features.offlineMemory; delete json.features.offlineCards; delete json.features.offlineChats; delete json.features.offlineDeletes; }
        await route.fulfill({ response, json });
      } catch { await route.abort().catch(() => {}); }
    });
    await page.reload();
    const sent = changesSent(page);
    await memoryKept(page);
    await chatKept(page, asked.chat);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Call grandpa").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${call.id}`).click();
    await until(async () => await waitingLine(page) === "1 change waits for your Mac", "the to-do's change waiting");
    await visit(page, [`#/c/${asked.chat}`]);
    await page.getByTestId("approval-approve").click();
    await page.getByTestId("toast-info").filter({ hasText: "Answer when your Mac is back" }).waitFor();
    expect([await page.getByTestId("pending-approval").count(), await page.locator("[data-keeps]").count(), (await storedPlainly(page)).waiting?.map(change => change.kind)])
      .toEqual([1, 0, ["todo.update"]]);
    await chatCantRename(page, gift);
    expect([await page.locator('[data-testid^="chat-waiting-"]').count(), (await storedPlainly(page)).waiting?.map(change => change.kind)]).toEqual([0, ["todo.update"]]);
    await deleteCant(page, call.id, "Call grandpa", gift);
    expect((await storedPlainly(page)).waiting?.map(change => change.kind)).toEqual(["todo.update"]);
    await visit(page, ["#/memory"]);
    await page.getByTestId("review-memory-edit").click();
    await page.getByTestId("review-memory-input").fill("- Likes coffee\n");
    await page.getByTestId("review-memory-save").click();
    await page.getByTestId("review-memory-error").waitFor();
    expect([(await page.getByTestId("review-memory-error").innerText()).trim(), await page.getByTestId("memory-waiting").count(), await page.getByTestId("memory-edits-later").count(),
      await waitingLine(page), (await storedPlainly(page)).waiting?.map(change => change.kind)]).toEqual(["The Host can't be reached right now.", 0, 0, "1 change waits for your Mac", ["todo.update"]]);
    await startHost();
    await until(async () => sent.length === 1 && await waitingLine(page) === "", "the to-do's change sent", 60_000);
    expect([sent.map(change => change.kind), (await host.profile.todos.get(call.id)).completed, await memoryText(host), (await host.profile.view(asked.chat)).pendingPrompt?.id,
      (await host.profile.summary(gift)).title]).toEqual([["todo.update"], true, "- Likes tea\n", asked.card, "Birthday gift for Mia"]);
  });
}, 240_000);

test("App shell OE-12b (decision 0105, 3a, 3b) with the gate on, To-dos, Goals and Memory still catch up by difference after a quiet drop: the line saying where changes go shows and goes in place, reading nothing while the Host is away", async () => {
  const prior = process.env.OPENOX_CHANGE_FEED;
  process.env.OPENOX_CHANGE_FEED = "1";
  try {
    await editsFixture(async ({ host, open }) => {
      await host.profile.todos.create({ title: "Water the plants" }, crypto.randomUUID());
      await host.profile.goals.create({ title: "Learn Spanish", outcome: "Hold an everyday conversation" }, crypto.randomUUID());
      for (const [hash, line] of [["#/goals", "goal-edits-later"], ["#/todos", "todo-edits-later"], ["#/memory", "memory-edits-later"]] as const) {
        const page = await open(390, { hash });
        await page.evaluate(() => sessionStorage.setItem("ox.feedSettle", "300"));
        await page.reload();
        await (hash === "#/goals" ? page.getByText("Learn Spanish") : hash === "#/memory" ? page.getByTestId("review-memory") : todoRow(page, "Water the plants")).waitFor();
        await page.waitForTimeout(2_000);
        let shown = "";
        // Long enough for the page to know the Host is away (it says where changes go), then back.
        const quiet = await dropAndReturn(page, async () => {
          await until(async () => await hostAwayNow(page), "the Host away", 20_000);
          shown = await page.getByTestId(line).isVisible() ? (await page.getByTestId(line).innerText()).trim() : "";
        });
        // Once back it's hidden again (its attribute: an emptied line would look hidden too).
        expect([hash, shown, quiet.reads.map(pathOf).filter(path => wholeSet.includes(path)), await page.getByTestId(line).getAttribute("hidden")])
          .toEqual([hash, awayNote, [], ""]);
        await page.context().close();
      }
    });
  } finally { if (prior === undefined) delete process.env.OPENOX_CHANGE_FEED; else process.env.OPENOX_CHANGE_FEED = prior; }
}, 180_000);

test("App shell OE-13 (decision 0105, 3a, 3b, 3c, 3d, 3e) what waits goes with the copy: Clear asks first (Cancel keeps it); a device the Host no longer knows keeps nothing; signing out takes it even on its way; cleared in another tab while an answer is on its way, this tab's open chat shows its card waiting again; with the gate turned off nothing waits (a chat left open on a card answered here shows it waiting again), and the copy stays", async () => {
  await editsFixture(async ({ host, api, ids, open, stopHost, startHost }) => {
    const table = (await host.profile.todos.create({ title: "Book a table" }, crypto.randomUUID())).todo;
    const bank = (await host.profile.todos.create({ title: "Call the bank" }, crypto.randomUUID())).todo;
    const asked = await cardWaiting(api, scheduleAsk("Cleared with the copy"));
    const [gift] = ids.sides as [number];
    const stored = async (page: Page) => (await storedPlainly(page)).waiting?.length ?? 0;
    const tickAway = async (page: Page) => {
      stopHost();
      await until(async () => await hostAwayNow(page), "the Host away", 20_000);
      await page.getByTestId(`todo-toggle-${table.id}`).click();
      await until(async () => await waitingLine(page) === "1 change waits for your Mac" && await stored(page) === 1, "one change waiting");
    };
    const opened = async (phone = false) => {
      const page = await open(1280, { answer: "yes", phone, hash: "#/todos" });
      await page.getByTestId("todo-filter-all").click();
      await todoRow(page, "Book a table").waitFor();
      return page;
    };
    // Clear asks first: Cancel keeps the changes (a to-do's, memory's (3b), a card's answer (3c), a chat's title (3d) and a to-do's delete (3e)), Clear takes them
    // with the copy.
    await setMemoryText(host, "- Likes tea\n");
    const page = await opened(), sent = changesSent(page);
    await memoryKept(page);
    await chatKept(page, asked.chat);
    await visit(page, ["#/todos"]);
    await todoRow(page, "Book a table").waitFor();
    await tickAway(page);
    await deleteTodoRow(page, bank.id);
    await until(async () => await todoRow(page, "Call the bank").count() === 0, "the to-do gone at once");
    await visit(page, ["#/memory"]);
    await editMemoryText(page, "- Likes tea\n- Books a table on Fridays\n");
    await visit(page, [`#/c/${asked.chat}`]);
    await page.getByTestId("approval-approve").click();
    await renameSideChat(page, gift, "Mia's present");
    await until(async () => await waitingLine(page) === "5 changes wait for your Mac" && await stored(page) === 5, "five changes waiting");
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-clear").click();
    const question = page.getByTestId("data-copy-clear-confirm");
    expect(await question.innerText()).toContain("5 changes haven't reached your Mac. Clear them too?");
    await shot(page, "oe13-clear-question-1280");
    await question.getByTestId("dialog-cancel").click();
    expect([await waitingLine(page), await stored(page)]).toEqual(["5 changes wait for your Mac", 5]);
    await page.getByTestId("data-copy-clear").click();
    await page.getByTestId("data-copy-clear-confirm").getByTestId("dialog-confirm").click();
    await until(async () => await waitingLine(page) === "" && await stored(page) === 0, "the changes cleared with the copy");
    await page.keyboard.press("Escape");
    // The chat's title is back at once, as last read; so is the to-do deleted here (3e).
    expect([(await texts(page, `[data-testid="conversation-${gift}"] .row-title`))[0], await page.locator('[data-testid^="chat-waiting-"]').count()]).toEqual(["Birthday gift for Mia", 0]);
    await visit(page, ["#/todos"]);
    await todoRow(page, "Call the bank").waitFor();
    await startHost();
    await until(async () => !await hostAwayNow(page), "the Host back", 20_000);
    await Bun.sleep(2_000);
    expect([sent, (await host.profile.todos.get(table.id)).completed, await memoryText(host), (await host.profile.review.list()).candidates, (await host.profile.view(asked.chat)).pendingPrompt?.id,
      (await host.profile.summary(gift)).title, (await host.profile.todos.get(bank.id)).title]).toEqual([[], false, "- Likes tea\n", [], asked.card, "Birthday gift for Mia", "Call the bank"]);
    // The card shows waiting again, as the Host has it.
    await visit(page, [`#/c/${asked.chat}`]);
    await until(async () => await page.getByTestId("pending-approval").count() === 1 && await page.getByTestId("card-answer-waits").count() === 0, "the card waiting again");
    await page.context().close();
    // A device the Host no longer knows (revoked while the Host was away): its change goes with the copy, unsent.
    const phone = await opened(true), phoneSent = changesSent(phone);
    const device = (await phone.evaluate(() => fetch("/api/session").then(response => response.json())) as { device: { id: string } }).device.id;
    await tickAway(phone);
    host.devices.revoke(device);
    await startHost();
    await until(async () => await storedCopy(phone) === null && await phone.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "the copy and the change gone", 30_000);
    await Bun.sleep(2_000);
    expect([(await storedPlainly(phone)).waiting, await phone.evaluate(() => localStorage.getItem("ox.offlineCopy"))]).toEqual([null, null]);
    expect([phoneSent, (await host.profile.todos.get(table.id)).completed]).toEqual([[], false]);
    await phone.context().close();
    // Signing out while the change is on its way: it goes with everything else, and nothing is written back after.
    const out = await opened(true), held = await holdChanges(out);
    await tickAway(out);
    await startHost();
    await until(async () => held.held.length === 1, "the change on its way", 30_000);
    await visit(out, ["#/settings/general"]);
    await out.getByTestId("muse-settings-logout").click();
    await out.getByTestId("dialog").locator('button[type="submit"]').click();
    await until(async () => (await storedPlainly(out)).waiting === null && await out.evaluate(() => localStorage.getItem("ox.offlineCopy")) === null, "everything gone after signing out", 30_000);
    for (const route of held.held.splice(0)) await route.abort();
    await Bun.sleep(2_000);
    expect([(await storedPlainly(out)).waiting, (await host.profile.todos.get(table.id)).completed]).toEqual([null, false]);
    await out.context().close();
    // Cleared in another tab while an answer is on its way, the Host back: this tab's open chat is read again and shows the card waiting, as the Host has it (3c).
    const cleared = await cardWaiting(api, scheduleAsk("Cleared in another tab"));
    const left = await opened();
    await chatKept(left, cleared.chat);
    stopHost();
    await until(async () => await hostAwayNow(left), "the Host away", 20_000);
    await left.getByTestId("approval-approve").click();
    await until(async () => await left.getByTestId("card-answer-waits").count() === 1 && await stored(left) === 1, "the answer kept");
    const onItsWay = await holdChanges(left);
    await startHost();
    await until(async () => onItsWay.held.length === 1 && !await hostAwayNow(left) && await left.getByTestId("card-answer-waits").count() === 1, "the answer on its way", 30_000);
    const right = await left.context().newPage(), alsoHeld = await holdChanges(right);
    await right.goto(left.url().replace(/#.*$/, "#/settings/data"));
    await right.getByTestId("data-copy-clear").click();
    await right.getByTestId("data-copy-clear-confirm").getByTestId("dialog-confirm").click();
    await until(async () => await left.getByTestId("pending-approval").count() === 1 && await left.getByTestId("card-answer-waits").count() === 0 && await waitingLine(left) === "",
      "the card waiting again in the other tab", 15_000);
    for (const route of [...onItsWay.held.splice(0), ...alsoHeld.held.splice(0)]) await route.abort();
    await Bun.sleep(2_000);
    expect([(await host.profile.view(cleared.chat)).pendingPrompt?.id, await left.getByTestId("pending-approval").count(), await stored(left)]).toEqual([cleared.card, 1, 0]);
    await left.context().close();
    // The gate turned off: the changes waiting go, the copy stays; a chat left open on a card answered here shows it waiting again, as the Host has it (3c).
    const later = await cardWaiting(api, scheduleAsk("Asked before the gate went off"));
    const other = await opened(), otherSent = changesSent(other);
    await chatKept(other, later.chat);
    await visit(other, ["#/todos"]);
    await todoRow(other, "Book a table").waitFor();
    await tickAway(other);
    await visit(other, [`#/c/${later.chat}`]);
    await other.getByTestId("approval-approve").click();
    await until(async () => await other.getByTestId("card-answer-waits").count() === 1 && await waitingLine(other) === "2 changes wait for your Mac" && await stored(other) === 2,
      "the card answered here");
    process.env.OPENOX_OFFLINE_EDITS = "0";
    await startHost();
    await until(async () => !await hostAwayNow(other) && await waitingLine(other) === "" && await stored(other) === 0 && await other.getByTestId("pending-approval").count() === 1
      && await other.getByTestId("card-answer-waits").count() === 0, "nothing waiting with the gate off, and the card waiting again", 30_000);
    await visit(other, ["#/todos"]);
    await todoRow(other, "Book a table").waitFor();
    expect(await other.getByTestId("todo-waiting").count()).toBe(0);
    await Bun.sleep(2_000);
    await background(other);
    expect([otherSent, (await host.profile.todos.get(table.id)).completed, keeps(await storedCopy(other), "/api/todos"), (await host.profile.view(later.chat)).pendingPrompt?.id])
      .toEqual([[], false, true, later.card]);
  });
}, 240_000);

test("App shell OE-14 (decision 0105, 3a, 3b, 3c, 3d, 3e) nothing about a change waiting is stored in the clear: not its to-do, goal, memory, card (a choice's own answer) or chat (its new title), a delete (the to-do's id and title, the chat as it was seen), its fields, its id or its time", async () => {
  await editsFixture(async ({ host, api, ids, open, stopHost }) => {
    const secret = `oe14-${crypto.randomUUID().slice(0, 8)}`;
    const taxes = (await host.profile.todos.create({ title: "File taxes" }, crypto.randomUUID())).todo;
    const doomed = (await host.profile.todos.create({ title: `Doomed ${secret}-todo` }, crypto.randomUUID())).todo, shoes = ids.sides[1]!;
    await host.updateChat(shoes, { title: `Shoes ${secret}-seen` });
    const lisbon = (await host.profile.goals.create({ title: "Visit Lisbon", outcome: "Booked by May" }, crypto.randomUUID())).goal;
    await setMemoryText(host, "- Likes tea\n");
    const asked = await cardWaiting(api, `return await ox.user.choose({ purpose: "Ask", body: "Which one?", options: ["Tea", "Coffee"] });`);
    const page = await open(1280, { answer: "yes", hash: "#/goals" });
    await page.getByTestId(`goal-row-${lisbon.id}`).waitFor();
    await memoryKept(page);
    await chatKept(page, asked.chat, "pending-choice");
    await chatsKept(page, [shoes]);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "File taxes").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${taxes.id}`).click();
    await deleteTodoRow(page, doomed.id);
    await sideChatMenu(page, shoes, "chat-delete");
    await page.getByTestId("dialog-confirm").click();
    await page.getByTestId("todo-new").click();
    await page.getByTestId("todo-title").fill(`Ask about ${secret}`);
    await page.getByTestId("todo-save").click();
    await visit(page, ["#/goals"]);
    await renameGoal(page, lisbon.id, `Lisbon ${secret}`);
    await visit(page, ["#/memory"]);
    await editMemoryText(page, `- Likes tea\n- Memory ${secret}-memo\n`);
    await visit(page, [`#/c/${asked.chat}`]);
    await page.getByTestId("choice-custom").fill(`Choice ${secret}-card`);
    await page.locator('[data-testid="pending-choice"] .request-custom button[type="submit"]').click();
    await renameSideChat(page, ids.sides[0]!, `Chat ${secret}-chat`);
    await until(async () => await waitingLine(page) === "8 changes wait for your Mac", "eight waiting");
    await background(page);
    const { stored, waiting } = await storedPlainly(page);
    const sealed = JSON.stringify(waiting);
    const needles = [secret, `${secret}-memo`, `${secret}-card`, `${secret}-chat`, `${secret}-todo`, `${secret}-seen`, "Likes tea", taxes.id, doomed.id, lisbon.id, asked.card, "todo.update",
      "todo.create", "todo.delete", "goal.update", "memory.text", "card.answer", "chat.update", "chat.delete", ...(waiting ?? []).flatMap(edit => [String(edit.id), String(edit.at)])];
    // Sealed, they're all there.
    expect([waiting?.length, needles.filter(needle => !sealed.includes(needle))]).toEqual([8, []]);
    // In the clear, none: not in IndexedDB's keys or bytes, nor in local or session storage.
    expect(needles.filter(needle => stored.some(entry => entry.includes(needle)))).toEqual([]);
  });
}, 120_000);

// With OPENOX_IMPLICIT_PLANNING (and the proactive agent) a goal's follow-through in a chat the person started takes no card, so this runs without it.
test("App shell OE-15 (decision 0105, 3a, 3c, 3d, 3e) with changes waiting, what never changes without the Host still waits for it: devices and sign-ins, the secure store, permissions and Data controls say they're there when the Mac is back; a card's Always approve, a hand-off, a form asking for a secret, an approval that writes a permission (a goal's daily follow-through) and one from an action not on the list (a model provider's delete) say to answer then; a chat's model isn't offered; a side chat with a message waiting to be sent from here can't be deleted", async () => {
  await gatesOff(["OPENOX_IMPLICIT_PLANNING"], () => editsFixture(async ({ host, api, ids, say, open, stopHost }) => {
    const insurance = (await host.profile.todos.create({ title: "Renew insurance" }, crypto.randomUUID())).todo;
    const approval = await cardWaiting(api, scheduleAsk("Never without the Mac"));
    const goal = (await host.profile.goals.create({ title: "Follow public tennis news", outcome: "Hear about new articles" }, crypto.randomUUID())).goal;
    const standing = await cardWaiting(api, `return await ox.schedule.create({ purpose: "Check public news daily", name: "Tennis watch", prompt: "Check public tennis news",
  frequency: "interval", intervalSeconds: 86400, timeZone: "America/Los_Angeles", goalId: ${JSON.stringify(goal.id)} });`);
    const unlisted = await cardWaiting(api, `return await ox.provider.delete({ purpose: "Remove the provider", id: "custom" });`);
    const newChat = async () => {
      const id = ((await (await api("/api/conversations", "POST", {})).json()) as { id: number }).id;
      await say(id, "Hello");
      return id;
    };
    const handoff = await newChat(), secret = await newChat();
    askedCard(host, handoff, { kind: "page", title: "Browser", body: "Take over, then hand back.", page: "page-1", done: "Hand back" });
    askedCard(host, secret, { kind: "form", title: "Add Secret", body: "Save the secret.", fields: [{ name: "value", label: "Secret value", secret: true }] });
    const page = await open(1280, { answer: "yes", hash: "#/todos" });
    await chatKept(page, approval.chat);
    await chatKept(page, standing.chat);
    await chatKept(page, unlisted.chat);
    await chatKept(page, handoff, "pending-page");
    await chatKept(page, secret, "pending-form");
    await chatsKept(page, [ids.sides[1]!]);
    await visit(page, ["#/todos"]);
    await page.getByTestId("todo-filter-all").click();
    await todoRow(page, "Renew insurance").waitFor();
    stopHost();
    await until(async () => await hostAwayNow(page), "the Host away", 20_000);
    await page.getByTestId(`todo-toggle-${insurance.id}`).click();
    await until(async () => await waitingLine(page) === "1 change waits for your Mac", "one change waiting");
    for (const hash of ["#/settings/security", "#/settings/secrets", "#/settings/permissions", "#/settings/connections"]) {
      await visit(page, [hash]);
      await until(async () => (await page.getByTestId("settings-body").innerText().catch(() => "")).includes("Not available right now. It'll be here when your Mac is back."), `${hash} waits for the Mac`, 12_000);
    }
    // Data controls: only this device's copy; nothing of the Host's (import, export, reset).
    await visit(page, ["#/settings/data"]);
    await page.getByTestId("data-copy-clear").waitFor();
    expect([await page.getByTestId("muse-data-import").count(), await page.getByTestId("muse-data-export").count(), await page.getByTestId("muse-data-reset").count(),
      await waitingLine(page)]).toEqual([0, 0, 0, "1 change waits for your Mac"]);
    await page.keyboard.press("Escape");
    // Cards (3c): Always approve, a hand-off's buttons and a secret form's say to answer when the Mac is back, and nothing more waits.
    const later = async (chat: number, button: string, card: string) => {
      await visit(page, [`#/c/${chat}`]);
      await page.getByTestId(button).click();
      await page.getByTestId("toast-info").filter({ hasText: "Answer when your Mac is back" }).waitFor();
      await page.evaluate(() => document.querySelectorAll(".toast").forEach(item => item.remove()));
      expect([button, await page.getByTestId(card).count(), await page.getByTestId(button).getAttribute("data-keeps")]).toEqual([button, 1, null]);
    };
    await later(approval.chat, "approval-always-approve", "pending-approval");
    await later(standing.chat, "approval-approve", "pending-approval");
    await later(standing.chat, "approval-deny", "pending-approval");
    await later(unlisted.chat, "approval-approve", "pending-approval");
    // A hand-off, a form asking for a secret, the goal's follow-through and the provider's delete: nothing of theirs waits here, and they say so.
    for (const [chat, card] of [[handoff, "pending-page"], [secret, "pending-form"], [standing.chat, "pending-approval"], [unlisted.chat, "pending-approval"]] as const) {
      await visit(page, [`#/c/${chat}`]);
      await page.getByTestId(card).waitFor();
      expect([card, await page.locator("[data-keeps]").count(), await page.getByTestId(card).evaluate(element => getComputedStyle(element, "::after").content)])
        .toEqual([card, 0, '"Answer when your Mac is back"']);
    }
    await later(handoff, "page-done", "pending-page");
    await later(handoff, "page-cancel", "pending-page");
    await later(secret, "form-submit", "pending-form");
    await later(secret, "form-cancel", "pending-form");
    // A chat's model (3d) names one of the Host's providers: "+" doesn't offer it until the Mac is back (what can wait, files, still can).
    await visit(page, [`#/c/${approval.chat}`]);
    await page.getByTestId("attach").click();
    await page.getByTestId("menu").waitFor();
    expect([await page.getByTestId("attach-model").count(), await page.getByTestId("attach-files").count()]).toEqual([0, 1]);
    await page.keyboard.press("Escape");
    // A side chat with a message waiting to be sent from here (3e): its delete waits for the Mac; its question is the usual one, and it can't be made.
    const shoes = ids.sides[1]!;
    await visit(page, [`#/c/${shoes}`]);
    await page.getByTestId("composer-input").fill("Remind me about the running shoes");
    await page.getByTestId("send").click();
    await page.getByText("Waiting to send").first().waitFor();
    await sideChatMenu(page, shoes, "chat-delete");
    const asked = (await page.getByTestId("dialog").innerText()).replace(/\s+/g, " ");
    await page.getByTestId("dialog-confirm").click();
    await page.getByTestId("dialog-error").waitFor();
    await page.getByTestId("dialog-cancel").click();
    expect([asked.includes(awayDelete), await page.getByTestId(`conversation-${shoes}`).count()]).toEqual([false, 1]);
    expect([await waitingLine(page), (await storedPlainly(page)).waiting?.map(change => change.kind)]).toEqual(["1 change waits for your Mac", ["todo.update"]]);
  }));
}, 150_000);

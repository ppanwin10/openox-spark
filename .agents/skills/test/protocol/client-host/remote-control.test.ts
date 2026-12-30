import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";
import { answered } from "./fixtures/answered";
import { workspaceCaller } from "./fixtures/workspace-caller";

// Decision 0049, remote control (RC-01–RC-10): an in-process Host with a synthetic bridge that speaks the Mac app's protocol.
const frame = Buffer.from("/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAQKADAAQAAAABAAAAKAAAAAD/wAARCAAoAEADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4eHh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/9sAQwELDAwSERIfEREfSzMqM0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tL/90ABAAE/9oADAMBAAIRAxEAPwD3Csq41e3hbYgLkenSrV+StnIRwdtcTXiZpmE8O1CnuzuwuHjUvKR0P9u/9Mv1/wDrUf27/wBMv1/+tUT6KyRGTzAcLnGKw68yvjsdRsqrtf0OqnQoT+H9Tof7d/6Zfr/9aj+3f+mX6/8A1q56txNFZ4hJ5gGVzjFFDHY6tdUne3oFShQh8X6mhb6vbzNscFCfXpWrXn1dtYEtZxk8nbXp5XmE8Q3CpujlxWHjTtKJ/9D2TUP+PKT6VxVdvfKWtJFUZO2uIr5TPV+9j6HrYD4WSebKRtLNj0ya6WZLX7MxFsQdp52jjiuWrUfV7p4zGQuCMHj/AOvXFgsTTgpqq99tLm9enKTjymrClr9mUm2JO0c7RzxXNebKBtDNj0ya0E1e6SMRgLgDA4/+vWXRjcTTmoKk9t9LBQpyi5cwV2un/wDHlH9K4qu3sVK2kasMHbXbkS/ey9DDH/Cj/9H3Gsu40m1nbeuUJ9On5VqUVjWoU6q5akblwnKDvFmD/YSf89D+X/16P7CT/nofy/8Ar1vUVyf2Xhf5Pxf+Zt9aq/zGD/YSf89D+X/16P7CT/nofy/+vW9RR/ZeF/k/F/5h9aq/zGXb6TawNvbLkevT8q1KKK66NCnSXLTjYxnOU3eTP//Z", "base64");
const saved = { remote: process.env.OPENOX_REMOTE_CONTROL, local: process.env.OPENOX_LOCAL_HOST_ENTRY };
afterAll(() => {
  if (saved.remote === undefined) delete process.env.OPENOX_REMOTE_CONTROL; else process.env.OPENOX_REMOTE_CONTROL = saved.remote;
  if (saved.local === undefined) delete process.env.OPENOX_LOCAL_HOST_ENTRY; else process.env.OPENOX_LOCAL_HOST_ENTRY = saved.local;
});

type Bridge = { messages: any[]; next(predicate: (message: any) => boolean, timeout?: number): Promise<any>; send(value: unknown): void; close(): Promise<void> };
type Fixture = { host: Host; origin: string; data: string; mac: string; phone: string; phoneID: string; secret: string;
  api(path: string, cookie: string, init?: RequestInit & { json?: unknown }): Promise<Response>; bridge(secret?: string): Promise<Bridge> };

async function fixture(remote: boolean, work: (fixture: Fixture) => Promise<void>) {
  if (remote) process.env.OPENOX_REMOTE_CONTROL = "1"; else delete process.env.OPENOX_REMOTE_CONTROL;
  process.env.OPENOX_LOCAL_HOST_ENTRY = "1";
  const data = await mkdtemp(join(tmpdir(), "ox-remote-control-"));
  // A secret left from an earlier start with the gate on: gone without the gate, replaced with it.
  await writeFile(join(data, "computer-bridge.json"), `${JSON.stringify({ version: 1, secret: "0".repeat(64) })}\n`);
  const host = await Host.open({ data, hostID: "Remote control fixture", version: "fixture", quiet: true });
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const origin = `http://127.0.0.1:${server.port}`;
  host.localWorkspaceOrigin = origin;
  const bridges: Bridge[] = [];
  try {
    const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
    const post = (path: string, body: unknown) => fetch(`${origin}${path}`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
    const mac = cookieOf(await post("/api/local-workspace", { grant: host.devices.createWorkspaceGrant().grant, name: "Mac browser" }));
    const paired = await post("/api/pair", { code: (await host.devices.createPairingCode()).code, name: "QA phone" });
    const phone = cookieOf(paired), phoneID = ((await paired.json()) as { device: { id: string } }).device.id;
    const secret = remote ? (JSON.parse(await readFile(join(data, "computer-bridge.json"), "utf8")) as { secret: string }).secret : "";
    const api = (path: string, cookie: string, init: RequestInit & { json?: unknown } = {}) => fetch(`${origin}${path}`, { ...init,
      headers: { origin, cookie, ...(init.json !== undefined ? { "content-type": "application/json" } : {}), ...init.headers as Record<string, string> },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
    const bridge = async (key = secret) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/api/computer/bridge`, { headers: { authorization: `Bearer ${key}` } } as unknown as string[]);
      const messages: any[] = [], waiters = new Set<() => void>();
      socket.addEventListener("message", event => { messages.push(JSON.parse(String(event.data))); for (const wake of [...waiters]) wake(); });
      await new Promise<void>((resolve, reject) => { socket.addEventListener("open", () => resolve()); socket.addEventListener("error", () => reject(new Error("bridge refused"))); });
      const made: Bridge = { messages,
        next: (predicate, timeout = 3_000) => new Promise((resolve, reject) => {
          const check = () => { const found = messages.find(predicate); if (found) { waiters.delete(check); clearTimeout(timer); resolve(found); } };
          const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`bridge message not received: ${JSON.stringify(messages)}`)); }, timeout);
          waiters.add(check); check();
        }),
        send: value => socket.send(value instanceof Uint8Array ? Uint8Array.from(value) : JSON.stringify(value)),
        close: () => new Promise(resolve => { if (socket.readyState === WebSocket.CLOSED) return resolve(); socket.addEventListener("close", () => resolve()); socket.close(); }) };
      bridges.push(made);
      return made;
    };
    await work({ host, origin, data, mac, phone, phoneID, secret, api, bridge });
  } finally {
    for (const item of bridges) await item.close().catch(() => {});
    server.stop(true);
    await host.close();
    await rm(data, { recursive: true, force: true });
  }
}

/** Reads server-sent events from a screen stream. */
function events(response: Response) {
  const reader = response.body!.getReader(), decoder = new TextDecoder(), queue: { event: string; data: any }[] = [];
  let buffer = "", done = false, reading: Promise<void> | undefined;
  const fill = () => reading ??= reader.read().then(chunk => {
    reading = undefined;
    if (chunk.done) { done = true; return; }
    buffer += decoder.decode(chunk.value, { stream: true });
    let index: number;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index); buffer = buffer.slice(index + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data) queue.push({ event, data: JSON.parse(data) });
    }
  }, () => { reading = undefined; done = true; });
  return {
    async next(name: string, timeout = 3_000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const index = queue.findIndex(item => item.event === name);
        if (index >= 0) return queue.splice(index, 1)[0]!.data;
        if (done) break;
        await Promise.race([fill(), Bun.sleep(100)]);
      }
      throw new Error(`no ${name} event; saw ${JSON.stringify(queue.map(item => item.event))}`);
    },
    cancel: () => reader.cancel().catch(() => {}),
  };
}
const ready = { type: "hello", version: 1, display: { width: 1280, height: 800 }, screen: true, accessibility: true, locked: false };
// Decision 0052: a built-in display and, up and to its right, a larger monitor whose ID uses all four header bytes.
const monitor = 69_733_382;
const displays = [{ id: 1, name: "Built-in Retina Display", x: 0, y: 0, width: 1280, height: 800, main: true },
  { id: monitor, name: "QA Monitor", x: 1280, y: -200, width: 1920, height: 1200, main: false }];
const twoDisplays = { ...ready, displays };
/** A frame as the bridge sends it for one display: the display ID in four big-endian bytes, then the JPEG. */
const framed = (id: number, jpeg: Uint8Array = frame) => {
  const bytes = new Uint8Array(4 + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, id);
  bytes.set(jpeg, 4);
  return bytes;
};

async function nativeViewer(work: (fixture: Fixture) => Promise<void>) {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_COMPUTER_USE",
    "OPENOX_NATIVE_APPS", "OPENOX_COMPUTER_PAGE", "OPENOX_MUSE_APP_SHELL", "OPENOX_COMPUTER_TAKE_OVER"];
  const prior = new Map(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of keys) process.env[key] = "1";
    await fixture(true, work);
  } finally {
    for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

test("NXC-01/02/05 native control belongs to the exact direct watch and lock state", () => nativeViewer(async ({ api, mac, phone, host, bridge }) => {
  const screen = "/api/computer/screen/", client = await bridge();
  client.send(twoDisplays);
  expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
  expect(await (await api("/api/computer", phone)).json()).toMatchObject({ sessions: [] });
  const start = () => api(screen + "stream?viewer=bound&width=800&height=600", phone);
  process.env.OPENOX_NATIVE_APPS = "0";
  const unsupported = await start();
  await unsupported.body?.cancel();
  expect(unsupported.status).toBe(404);
  process.env.OPENOX_NATIVE_APPS = "1";
  expect((await api(screen + "stream?viewer=bound", mac)).status).toBe(403);
  const watch = events(await start());
  const seen = await watch.next("status");
  expect(seen.control).toBe(false);
  expect(seen.viewer).toBeString();
  expect((await start()).status).toBe(409);
  const send = (viewer: string, locked = false) => api(screen + "input", phone, { method: "POST", json: { type: "key", key: "ArrowUp" },
    headers: { "x-openox-viewer": viewer, "x-openox-locked": String(locked) } });
  const control = (viewer: string) => api(screen + "control", phone,
    { method: "PUT", json: { on: true }, headers: { "x-openox-viewer": viewer, "x-openox-locked": "false" } });
  expect((await send(seen.viewer)).status).toBe(409);
  expect((await control(crypto.randomUUID())).status).toBe(409);
  expect(client.messages.some(item => item.type === "input")).toBeFalse();
  expect((await control(seen.viewer)).status).toBe(200);
  expect((await send(seen.viewer, true)).status).toBe(409);
  expect((await api(screen + "input", phone, { method: "POST", json: { type: "key", key: "ArrowUp" } })).status).toBe(409);
  expect((await send(seen.viewer)).status).toBe(200);
  await client.next(item => item.type === "input" && item.event.key === "ArrowUp");
  host.computer!.endControl();
  expect(await watch.next("control")).toEqual({ on: false });
  expect((await send(seen.viewer)).status).toBe(409);
  await watch.cancel();
  for (let i = 0; i < 60 && (await (await api("/api/computer", phone)).json() as { sessions: unknown[] }).sessions.length; i++) await Bun.sleep(20);
  const next = events(await start());
  expect((await next.next("status")).viewer).not.toBe(seen.viewer);
  expect((await control(seen.viewer)).status).toBe(409);
  expect(client.messages.filter(item => item.type === "input")).toHaveLength(1);
  await next.cancel();
}), 60_000);

test("NXC-05a control releases keys at a permission or display change, and never replays across a lock", () => nativeViewer(async ({ api, phone, mac, bridge }) => {
  const client = await bridge(), path = "/api/computer/screen/";
  client.send(twoDisplays);
  expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
  const watch = events(await api(path + "stream?viewer=bound", phone));
  const control = (viewer: string) => api(path + "control", phone, { method: "PUT", json: { on: true },
    headers: { "x-openox-viewer": viewer, "x-openox-locked": "false" } });
  const first = await watch.next("status");
  expect((await control(first.viewer)).status).toBe(200);
  const state = await watch.next("status");
  expect(state.control).toBeTrue();
  expect((await api(path + "input", phone, { method: "POST", json: { type: "modifiers", held: ["Meta"] },
    headers: { "x-openox-viewer": state.viewer, "x-openox-locked": "false" } })).status).toBe(200);
  await client.next(m => m.type === "input" && m.event.held?.includes("Meta"));
  client.send({ ...twoDisplays, type: "status", accessibility: false });
  expect(await watch.next("status")).toMatchObject({ control: false, accessibility: false });
  await client.next(m => m.type === "input" && m.event.held?.length === 0);
  const updated = async (change: Partial<typeof twoDisplays>, matches: (status: typeof twoDisplays) => boolean) => {
    client.send({ ...twoDisplays, ...change, type: "status" });
    for (let i = 0; i < 5; i++) {
      const next = await watch.next("status");
      if (matches(next)) return next;
    }
    throw new Error("No matching status");
  };
  const available = await updated({}, item => item.accessibility);
  expect(available.viewer).not.toBe(state.viewer);
  expect((await control(state.viewer)).status).toBe(409);
  expect((await control(available.viewer)).status).toBe(200);
  const single = await updated({ displays: displays.slice(0, 1) }, item => item.displays.length === 1);
  expect(single.control).toBeFalse();
  expect((await control(available.viewer)).status).toBe(409);
  const locked = await updated({ locked: true }, item => item.locked);
  expect(locked.control).toBeFalse();
  expect((await control(single.viewer)).status).toBe(409);
  const unlocked = await updated({ locked: false }, item => !item.locked);
  expect(unlocked.viewer).not.toBe(locked.viewer);
  expect((await control(single.viewer)).status).toBe(409);
  expect(client.messages.filter(m => m.type === "input").map(m => m.event.held)).toEqual([["Meta"], []]);
  await watch.cancel();
}), 30_000);

test.if(process.platform === "darwin")("NXC-03/04 real Swift screen client decodes a frame and sends ordered input to the synthetic display", () => nativeViewer(async f => {
  const path = await mkdtemp(join(tmpdir(), "screen-client-"));
  try {
    const executable = await workspaceCaller(path, "workspace-screen");
    const client = await f.bridge();
    client.send(twoDisplays);
    expect((await f.api("/api/computer/remote", f.mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    const viewer = Bun.spawn([executable], { stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.phone, display: monitor })]),
      stdout: "pipe", stderr: "inherit", timeout: 20_000 });
    await client.next(item => item.type === "capture" && item.on, 10_000);
    client.send(framed(monitor));
    expect(await viewer.exited).toBe(0);
    const received = client.messages.filter(item => item.type === "input").map(item => item.event);
    expect(received.slice(0, 3)).toMatchObject(["move", "down", "up"].map(kind => ({ type: "mouse", kind, x: 0.25, y: 0.5, display: monitor })));
    expect(received.slice(3, 9)).toEqual([...["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ControlOrMeta+k"].map(key => ({ type: "key", key })),
      { type: "text", text: "Hello 你好" }]);
    expect(received.slice(9)).toMatchObject([
      { type: "modifiers", held: ["Shift"] },
      ...["move", "down", "up"].map(kind => ({ type: "mouse", kind, x: 0.25, y: 0.5, display: monitor, clicks: kind === "move" ? 0 : 2 })),
      { type: "modifiers", held: [] },
      ...["move", "down", "move", "up"].map(kind => ({ type: "mouse", kind, display: monitor })),
      ...["move", "down", "up"].map(kind => ({ type: "mouse", kind, button: kind === "move" ? "none" : "right", display: monitor })),
      { type: "scroll", deltaX: 30, deltaY: -60, display: monitor },
    ]);
  } finally { await rm(path, { recursive: true, force: true }); }
}), 100_000);

test("NQU-01–04: only the controlling paired phone can request a saved unlock for the current lock", async () => {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_COMPUTER_USE",
    "OPENOX_MAC_UNLOCK", "OPENOX_NATIVE_APPS", "OPENOX_COMPUTER_PAGE", "OPENOX_MUSE_APP_SHELL", "OPENOX_QUICK_UNLOCK", "OPENOX_FOLLOW_THROUGH"];
  const prior = new Map(keys.map(key => [key, process.env[key]]));
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  try {
    await fixture(true, async ({ mac, phone, origin, api, bridge }) => {
      const request = (reference: string) => api("/api/computer/screen/unlock", phone, { method: "POST", json: { reference } });
      process.env.OPENOX_QUICK_UNLOCK = "0";
      expect((await request(crypto.randomUUID())).status).toBe(404);
      process.env.OPENOX_QUICK_UNLOCK = "1";
      const link = await bridge(), one = { ...ready, displays: [displays[0]] };
      const change = (locked: boolean, unlockSaved: boolean) => link.send({ ...one, type: "status", locked, unlockSaved });
      link.send({ ...one, locked: true });
      expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
      expect((await request(crypto.randomUUID())).status).toBe(409);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", hasTouch: true, isMobile: true });
      const [name, value] = phone.split("=");
      await context.addCookies([{ name: name!, value: value!, url: origin }]);
      await context.addInitScript(() => {
        localStorage.setItem("ox.onboarded", "1");
        Object.assign(window, { openoxNative: { platform: "ios", version: "fixture", showHosts() {}, fullControl() {} } });
      });
      const page = await context.newPage();
      const image = await browser.newPage({ viewport: { width: 480, height: 300 } });
      await image.setContent('<body style="background:#314A68">Locked test display</body>');
      const picture = framed(displays[0]!.id, await image.screenshot({ type: "jpeg" }));
      await image.close();
      const commands = () => link.messages.filter(message => message.type === "command" && message.op === "unlock");
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        await page.goto(`${origin}/#/computer`);
        await page.getByTestId("desktop-stage").waitFor({ timeout: 10_000 });
        if (await page.getByTestId("whats-new").isVisible()) await page.getByTestId("whats-new-done").click();
        await page.waitForTimeout(3_300);
        expect(await page.getByTestId("desktop-lock").isVisible()).toBe(false);
        expect(await page.getByTestId("desktop-lock-password").isVisible()).toBe(false);
        timer = setInterval(() => link.send(picture), 100);
        await page.getByTestId("desktop-control").click({ timeout: 5_000 });
        const action = page.getByTestId("desktop-lock-bar-unlock");
        await page.getByTestId("desktop-lock-bar").waitFor({ timeout: 5_000 });
        expect(await action.isVisible()).toBe(false);
        change(true, true);
        await action.waitFor({ timeout: 5_000 });
        expect(await action.innerText()).toBe("Unlock Mac");
        expect(commands()).toHaveLength(0);
        const sent = page.waitForRequest(r => r.url().endsWith("/api/computer/screen/unlock"), { timeout: 5_000 });
        const received = page.waitForResponse(r => r.url().endsWith("/api/computer/screen/unlock"), { timeout: 8_000 });
        await action.tap();
        const body = (await sent).postDataJSON();
        expect(Object.keys(body)).toEqual(["reference"]);
        const asked = await link.next(message => message.type === "command" && message.op === "unlock");
        expect(asked.password).toBeUndefined();
        expect((await request(body.reference)).status).toBe(409);
        link.send({ type: "result", id: asked.id, ok: true });
        await page.waitForTimeout(120);
        expect(await page.getByTestId("desktop-lock-bar").isVisible()).toBe(true);
        change(false, true);
        expect(await (await received).json()).toEqual({ unlocked: true });
        await page.getByTestId("desktop-lock-bar").waitFor({ state: "hidden", timeout: 5_000 });
        change(true, true);
        await action.waitFor({ timeout: 5_000 });
        expect((await request(body.reference)).status).toBe(409);
        change(true, false);
        await action.waitFor({ state: "hidden", timeout: 5_000 });
        expect(commands()).toHaveLength(1);
        expect(link.messages.filter(message => message.op === "lock" || message.op === "unlock_with" ||
          message.type === "input" && message.event.type !== "modifiers")).toEqual([]);
        // Decision 0309: it is on record as theirs, also where the phone was gone before the Mac had answered.
        const unlocks = async () => (await (await api("/api/computer/agent/unlocks", mac)).json()).unlocks.map((row: Record<string, unknown>) => ({ ...row, at: typeof row.at }));
        const entry = { at: "string", for: "device", name: "QA phone", saw: [], end: "kept" };
        expect(await unlocks()).toEqual([entry]);
        change(true, true);
        await action.waitFor({ timeout: 5_000 });
        const from = link.messages.length;
        await action.tap();
        await link.next(message => message.type === "command" && message.op === "unlock" && link.messages.indexOf(message) >= from);
        await page.goto("about:blank");
        await Bun.sleep(300);
        link.send({ type: "result", id: link.messages.findLast(message => message.op === "unlock")!.id, ok: true });
        change(false, true);
        await Bun.sleep(300);
        expect(await unlocks()).toEqual([entry, entry]);
      } finally {
        clearInterval(timer);
        await context.close();
      }
    });
  } finally {
    await browser.close();
    for (const [key, value] of prior) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}, 40_000);

test("Remote control RC-01/02/03/09 without the gate nothing exists; with it, the bridge needs this computer's secret, one at a time, and nothing streams until This Mac turns it on", async () => {
  await fixture(false, async ({ origin, phone, api, data }) => {
    expect((await api("/api/computer", phone)).status).toBe(404);
    expect((await fetch(`${origin}/api/computer/bridge`, { headers: { upgrade: "websocket" } })).status).toBe(404);
    expect(await stat(join(data, "computer-bridge.json")).catch(() => null)).toBeNull();
  });
  await fixture(true, async ({ host, mac, phone, api, bridge, data, secret }) => {
    expect((await stat(join(data, "computer-bridge.json"))).mode & 0o777).toBe(0o600);
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ enabled: false, bridge: false, local: false });
    expect((await api("/api/computer/screen/stream", phone)).status).toBe(409);
    await expect(bridge("0".repeat(64))).rejects.toThrow();
    await expect(bridge("not-a-secret")).rejects.toThrow();
    expect(host.computer!.admit(new Request("http://x/", { headers: { authorization: `Bearer ${secret}` } }), "10.0.0.5")).toBe(403);
    const first = await bridge();
    await expect(bridge()).rejects.toThrow();
    await first.next(message => message.type === "enabled" && message.on === false);
    first.send(ready);
    await Bun.sleep(50);
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ enabled: false, bridge: true, screen: true });
    expect((await api("/api/computer/screen/stream", phone)).status).toBe(409);
    expect((await api("/api/computer/screen/input", phone, { method: "POST", json: { type: "text", text: "hi" } })).status).toBe(409);
    expect((await api("/api/computer/remote", phone, { method: "PUT", json: { enabled: true } })).status).toBe(403);
    expect((await api("/api/computer/permissions", phone, { method: "POST" })).status).toBe(403);
    expect(first.messages.some(message => message.type === "capture" && message.on)).toBe(false);
    expect((await api("/api/computer/permissions", mac, { method: "POST" })).status).toBe(202);
    await first.next(message => message.type === "permissions");
    const on = await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ enabled: true, local: true });
    await first.next(message => message.type === "enabled" && message.on === true);
    expect((JSON.parse(await readFile(host.paths.settings, "utf8")) as { remoteControl?: boolean }).remoteControl).toBe(true);
  });
}, 60_000);

test("Remote control RC-04/05 a paired device watches and controls the screen: capture follows viewers, frames arrive, and mouse, keys, text, scroll and touch become desktop input", async () => {
  await fixture(true, async ({ host, mac, phone, phoneID, api, bridge }) => {
    const mac0 = await bridge();
    mac0.send(ready);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    const response = await api("/api/computer/screen/stream?width=900&height=600", phone);
    expect(response.status).toBe(200);
    const stream = events(response);
    expect(await stream.next("status")).toMatchObject({ enabled: true, sessions: [{ device: "QA phone", you: true }] });
    expect(await mac0.next(message => message.type === "capture" && message.on)).toMatchObject({ maxWidth: 900, maxHeight: 600, fps: 10 });
    expect(await mac0.next(message => message.type === "sessions" && message.devices.length === 1)).toMatchObject({ devices: ["QA phone"] });
    mac0.send(new Uint8Array(frame));
    expect(await stream.next("frame")).toMatchObject({ width: 64, height: 40, data: frame.toString("base64") });
    // A second viewer joining a still screen gets the newest frame at once.
    const second = events(await api("/api/computer/screen/stream", mac));
    expect(await second.next("frame")).toMatchObject({ width: 64, height: 40 });
    second.cancel();
    const send = async (body: unknown) => expect((await api("/api/computer/screen/input", phone, { method: "POST", json: body })).status).toBe(200);
    const inputs = () => mac0.messages.filter(message => message.type === "input").map(message => message.event);
    await send({ type: "mouse", kind: "down", x: 0.25, y: 0.5, button: "left", buttons: 1, clicks: 2, modifiers: 4 });
    await send({ type: "mouse", kind: "cancel", x: 0.3, y: 0.5, button: "left", buttons: 0, clicks: 2, modifiers: 0 });
    await send({ type: "key", key: "ControlOrMeta+c" });
    await send({ type: "key", key: "Alt+Shift+ArrowLeft" });
    await send({ type: "text", text: "héllo 你好" });
    await send({ type: "scroll", x: 0.5, y: 0.5, deltaX: 0, deltaY: 32 });
    await send({ type: "touch", sentAt: 1, events: [{ kind: "start", at: 0, points: [{ id: 0, x: 0.1, y: 0.1 }] }, { kind: "end", at: 80, points: [] }] });
    await send({ type: "touch", sentAt: 1, events: [{ kind: "start", at: 0, points: [{ id: 0, x: 0.2, y: 0.2 }] }, { kind: "end", at: 900, points: [] }] });
    await send({ type: "touch", sentAt: 1, events: [{ kind: "start", at: 0, points: [{ id: 0, x: 0.1, y: 0.1 }] }, { kind: "move", at: 20, points: [{ id: 0, x: 0.3, y: 0.3 }] },
      { kind: "end", at: 40, points: [] }] });
    await send({ type: "touch", sentAt: 1, events: [{ kind: "start", at: 0, points: [{ id: 0, x: 0.5, y: 0.5 }] }, { kind: "start", at: 5, points: [{ id: 0, x: 0.5, y: 0.5 }, { id: 1, x: 0.5, y: 0.7 }] },
      { kind: "move", at: 20, points: [{ id: 0, x: 0.5, y: 0.4 }, { id: 1, x: 0.5, y: 0.6 }] }, { kind: "end", at: 40, points: [] }] });
    await Bun.sleep(100);
    const move = (x: number, y: number, button = "none", clicks = 0) => ({ type: "mouse", kind: "move", x, y, button, clicks, modifiers: 0 });
    const press = (kind: "down" | "up", x: number, y: number, button = "left") => ({ type: "mouse", kind, x, y, button, clicks: 1, modifiers: 0 });
    expect(inputs()).toEqual([
      { type: "mouse", kind: "down", x: 0.25, y: 0.5, button: "left", clicks: 2, modifiers: 4 },
      { type: "mouse", kind: "up", x: 0.3, y: 0.5, button: "left", clicks: 2, modifiers: 0 },
      { type: "key", key: "ControlOrMeta+c" }, { type: "key", key: "Alt+Shift+ArrowLeft" }, { type: "text", text: "héllo 你好" },
      // Scroll deltas arrive in frame pixels and are scaled to the display: 32 × 1280 / 64.
      { type: "scroll", x: 0.5, y: 0.5, deltaX: 0, deltaY: 640 },
      move(0.1, 0.1), press("down", 0.1, 0.1), press("up", 0.1, 0.1),
      move(0.2, 0.2), press("down", 0.2, 0.2, "right"), press("up", 0.2, 0.2, "right"),
      move(0.1, 0.1), press("down", 0.1, 0.1), move(0.3, 0.3, "left"), press("up", 0.3, 0.3),
      { type: "scroll", x: 0.5, y: 0.5, deltaX: 0, deltaY: 80 },
    ]);
    for (const bad of [{ type: "key", key: "ControlOrMeta+Hyper+q" }, { type: "mouse", kind: "down", x: 2, y: 0, button: "left", buttons: 1, clicks: 1, modifiers: 0 },
      { type: "text", text: "" }, { type: "navigate", url: "https://example.com" }])
      expect((await api("/api/computer/screen/input", phone, { method: "POST", json: bad })).status).toBe(400);
    stream.cancel();
    await mac0.next(message => message.type === "capture" && message.on === false);
    let log = "";
    for (let tries = 0; tries < 40 && !log.includes(`remote session ended device=${phoneID}`); tries++) {
      await Bun.sleep(50);
      log = await readFile(join(host.paths.logs, "host.jsonl"), "utf8").catch(() => "");
    }
    expect(log).toContain(`remote session started device=${phoneID}`);
    expect(log).toContain(`remote session ended device=${phoneID}`);
  });
}, 60_000);

test("Remote control RC-06/07/08/10 sessions end on revoke, Turn off, Stop at the Mac and a lost bridge; a locked Mac or missing permission stops capture and input", async () => {
  await fixture(true, async ({ host, mac, phone, phoneID, api, bridge }) => {
    const mac0 = await bridge();
    mac0.send(ready);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    const open = async () => { const response = await api("/api/computer/screen/stream", phone); expect(response.status).toBe(200); const stream = events(response); await stream.next("status"); return stream; };

    let stream = await open();
    await mac0.next(message => message.type === "capture" && message.on);
    mac0.send({ ...ready, locked: true });
    expect(await stream.next("status")).toMatchObject({ locked: true });
    await mac0.next(message => message.type === "capture" && message.on === false);
    mac0.send({ ...ready, accessibility: false });
    await Bun.sleep(50);
    expect((await api("/api/computer/screen/input", phone, { method: "POST", json: { type: "text", text: "x" } })).status).toBe(409);
    mac0.send(ready);
    mac0.send({ type: "stop" });
    expect(await stream.next("end")).toEqual({ reason: "stopped" });

    stream = await open();
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: false } })).status).toBe(200);
    expect(await stream.next("end")).toEqual({ reason: "off" });
    expect((await api("/api/computer/screen/stream", phone)).status).toBe(409);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);

    stream = await open();
    await mac0.close();
    expect(await stream.next("end")).toEqual({ reason: "bridge" });
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ bridge: false });
    const mac1 = await bridge();
    mac1.send(ready);
    await Bun.sleep(50);
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ bridge: true, enabled: true });

    stream = await open();
    expect(await host.devices.revoke(phoneID)).toBe(true);
    host.emit({ type: "devices" });
    expect(await stream.next("end")).toEqual({ reason: "revoked" });
    expect((await api("/api/computer/screen/input", phone, { method: "POST", json: { type: "text", text: "x" } })).status).toBe(401);
    mac1.send({ ...ready, screen: false });
    await Bun.sleep(50);
    expect((await api("/api/computer/screen/stream", mac)).status).toBe(409);
  });
}, 60_000);

test("Remote control RC-16 every display: the bridge's displays are listed, capture asks for each at its share of the viewer's stage, frames carry their display and input targets one; a bridge without displays streams as before", async () => {
  await fixture(true, async ({ mac, phone, api, bridge }) => {
    const mac0 = await bridge();
    mac0.send(twoDisplays);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ display: { width: 1280, height: 800 }, displays });
    let stream = events(await api("/api/computer/screen/stream?width=1600&height=700", phone));
    expect(await stream.next("status")).toMatchObject({ displays, sessions: [{ device: "QA phone" }] });
    // The arrangement spans 3200×1200 points, so a 1600×700 stage shows it at half size.
    expect(await mac0.next(message => message.type === "capture" && message.on)).toEqual({ type: "capture", on: true, fps: 10,
      displays: [{ id: 1, maxWidth: 640, maxHeight: 400 }, { id: monitor, maxWidth: 960, maxHeight: 600 }] });
    mac0.send(framed(monitor));
    expect(await stream.next("frame")).toEqual({ display: monitor, width: 64, height: 40, data: frame.toString("base64") });
    // A frame without the header is the main display's, as an older bridge sends it.
    mac0.send(new Uint8Array(frame));
    expect(await stream.next("frame")).toMatchObject({ display: 1, width: 64, height: 40 });
    mac0.send(framed(7));
    mac0.send(framed(1));
    expect(await stream.next("frame")).toMatchObject({ display: 1 });
    const second = events(await api("/api/computer/screen/stream", mac));
    expect([(await second.next("frame")).display, (await second.next("frame")).display].sort()).toEqual([1, monitor]);
    second.cancel();

    const send = (body: unknown) => api("/api/computer/screen/input", phone, { method: "POST", json: body });
    const inputs = () => mac0.messages.filter(message => message.type === "input").map(message => message.event);
    const move = { type: "mouse", kind: "move", x: 0.1, y: 0.1, button: "none", buttons: 0, clicks: 0, modifiers: 0 };
    expect((await send({ type: "mouse", kind: "down", x: 0.5, y: 0.25, button: "left", buttons: 1, clicks: 1, modifiers: 0, display: monitor })).status).toBe(200);
    expect((await send({ type: "scroll", x: 0.5, y: 0.5, deltaX: 0, deltaY: 32, display: monitor })).status).toBe(200);
    expect((await send({ type: "touch", sentAt: 1, display: 1, events: [{ kind: "start", at: 0, points: [{ id: 0, x: 0.2, y: 0.3 }] }, { kind: "end", at: 80, points: [] }] })).status).toBe(200);
    expect((await send({ type: "text", text: "hi" })).status).toBe(200);
    expect((await send(move)).status).toBe(200);
    for (const display of [7, "1", 1.5, null]) expect((await send({ ...move, display })).status).toBe(400);
    await Bun.sleep(100);
    const press = (kind: "down" | "up", display: number) => ({ type: "mouse", kind, x: 0.2, y: 0.3, button: "left", clicks: 1, modifiers: 0, display });
    expect(inputs()).toEqual([
      { type: "mouse", kind: "down", x: 0.5, y: 0.25, button: "left", clicks: 1, modifiers: 0, display: monitor },
      // 32 frame pixels on the monitor's 64-pixel frame of 1920 points.
      { type: "scroll", x: 0.5, y: 0.5, deltaX: 0, deltaY: 960, display: monitor },
      { type: "mouse", kind: "move", x: 0.2, y: 0.3, button: "none", clicks: 0, modifiers: 0, display: 1 }, press("down", 1), press("up", 1),
      { type: "text", text: "hi" },
      { type: "mouse", kind: "move", x: 0.1, y: 0.1, button: "none", clicks: 0, modifiers: 0 },
    ]);

    // The monitor is unplugged: capture, the viewer and input follow.
    mac0.send({ ...twoDisplays, type: "status", displays: [displays[0]] });
    expect(await stream.next("status")).toMatchObject({ displays: [displays[0]] });
    expect(await mac0.next(message => message.type === "capture" && message.on && message.displays.length === 1)).toEqual({ type: "capture", on: true, fps: 10,
      displays: [{ id: 1, maxWidth: 1120, maxHeight: 700 }] });
    expect((await send({ ...move, display: monitor })).status).toBe(400);
    await mac0.close();
    expect(await stream.next("end")).toEqual({ reason: "bridge" });

    const older = await bridge();
    older.send(ready);
    await Bun.sleep(50);
    expect(await (await api("/api/computer", phone)).json()).toMatchObject({ display: { width: 1280, height: 800 }, displays: [] });
    stream = events(await api("/api/computer/screen/stream?width=900&height=600", phone));
    expect(await stream.next("status")).toMatchObject({ displays: [] });
    expect(await older.next(message => message.type === "capture" && message.on)).toEqual({ type: "capture", on: true, maxWidth: 900, maxHeight: 600, fps: 10 });
    older.send(new Uint8Array(frame));
    expect(await stream.next("frame")).toEqual({ width: 64, height: 40, data: frame.toString("base64") });
    expect((await send({ ...move, display: 1 })).status).toBe(400);
    expect((await send(move)).status).toBe(200);
    await older.next(message => message.type === "input" && message.event.kind === "move");
    expect(older.messages.filter(message => message.type === "input").map(message => message.event))
      .toEqual([{ type: "mouse", kind: "move", x: 0.1, y: 0.1, button: "none", clicks: 0, modifiers: 0 }]);
    stream.cancel();
  });
}, 60_000);

test("Remote control RC-17 This Mac previews its own screens about once a second per display, without a session, the notice or input; a paired device can't preview", async () => {
  await fixture(true, async ({ mac, phone, api, bridge }) => {
    const mac0 = await bridge();
    mac0.send(twoDisplays);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    expect((await api("/api/computer/screen/stream?width=800&height=300&preview=1", phone)).status).toBe(403);
    const response = await api("/api/computer/screen/stream?width=800&height=300&preview=1", mac);
    expect(response.status).toBe(200);
    const preview = events(response);
    expect(await preview.next("status")).toMatchObject({ local: true, displays, sessions: [] });
    // With only the preview watching, the bridge needs no more than a frame a second.
    expect(await mac0.next(message => message.type === "capture" && message.on)).toEqual({ type: "capture", on: true, fps: 1,
      displays: [{ id: 1, maxWidth: 320, maxHeight: 200 }, { id: monitor, maxWidth: 480, maxHeight: 300 }] });

    const numbered = (display: number, count: number) => framed(display, Buffer.concat([frame, Buffer.from([count])]));
    const data = (display: number, count: number) => Buffer.from(numbered(display, count).subarray(4)).toString("base64");
    const sentAt = Date.now();
    for (let count = 0; count < 8; count++) { mac0.send(numbered(1, count)); await Bun.sleep(60); }
    mac0.send(numbered(monitor, 0));
    expect(await preview.next("frame")).toMatchObject({ display: 1, data: data(1, 0) });
    expect(await preview.next("frame")).toMatchObject({ display: monitor, data: data(monitor, 0) });
    expect(await preview.next("frame", 2_000)).toMatchObject({ display: 1, data: data(1, 7) });
    expect(Date.now() - sentAt).toBeGreaterThanOrEqual(950);
    await expect(preview.next("frame", 600)).rejects.toThrow();

    expect((await api("/api/computer/screen/input", mac, { method: "POST", json: { type: "key", key: "Enter" } })).status).toBe(409);
    expect((await api("/api/computer/screen/input", mac, { method: "POST", json: { type: "mouse", kind: "move", x: 0.5, y: 0.5, button: "none", buttons: 0, clicks: 0, modifiers: 0, display: 1 } })).status).toBe(409);
    expect(await (await api("/api/computer", mac)).json()).toMatchObject({ sessions: [] });

    // A paired device joins: it is the only session, and capture returns to ten frames a second.
    const watcher = events(await api("/api/computer/screen/stream?width=800&height=300", phone));
    expect(await watcher.next("status")).toMatchObject({ sessions: [{ device: "QA phone", you: true }] });
    await mac0.next(message => message.type === "capture" && message.on && message.fps === 10);
    await mac0.next(message => message.type === "sessions" && message.devices.length === 1);
    // Stop at the Mac ends the phone's session; the Mac's own preview stays.
    mac0.send({ type: "stop" });
    expect(await watcher.next("end")).toEqual({ reason: "stopped" });
    const sessions = () => mac0.messages.filter(message => message.type === "sessions").map(message => message.devices);
    for (let tries = 0; tries < 40 && sessions().length < 3; tries++) await Bun.sleep(50);
    expect(sessions()).toEqual([[], ["QA phone"], []]);
    expect(mac0.messages.filter(message => message.type === "capture").at(-1)).toMatchObject({ on: true, fps: 1 });
    mac0.send(numbered(monitor, 1));
    expect(await preview.next("frame", 2_000)).toMatchObject({ display: monitor, data: data(monitor, 1) });

    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: false } })).status).toBe(200);
    expect(await preview.next("end")).toEqual({ reason: "off" });
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    mac0.send({ ...twoDisplays, type: "status", screen: false });
    await Bun.sleep(50);
    expect((await api("/api/computer/screen/stream?preview=1", mac)).status).toBe(409);
  });
}, 60_000);

test("Remote control RC-15 on the Mac itself, the Desktop page and the Settings row name only the macOS permission that's still missing", async () => {
  // The Remote control row is part of the rich Settings pages.
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS"] as const;
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  try {
    await fixture(true, async ({ origin, mac, api, bridge }) => {
      await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
      const link = await bridge();
      const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, serviceWorkers: "block", locale: "en-US" });
      const [name, ...value] = mac.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      const page = await context.newPage();
      const report = async (screen: boolean, accessibility: boolean) => {
        link.send({ type: "status", version: 1, display: { width: 1280, height: 800 }, screen, accessibility, locked: false });
        await page.goto(`${origin}/#/desktop`); await page.reload();
        const start = page.getByTestId("onboarding-start");
        if (await start.waitFor({ timeout: 2_000 }).then(() => true, () => false)) await start.click();
        await page.getByTestId("desktop-turn-off").waitFor();
        return `${await page.getByTestId("desktop-status").innerText()} | ${await page.getByTestId("desktop-actions").innerText()}`;
      };
      const watchOnly = await report(true, false);
      expect(watchOnly).toContain("can see this Mac, but can't control it yet");
      expect(watchOnly).toContain("Allow Accessibility for OpenOx in System Settings so your devices can control this Mac.");
      expect(watchOnly).not.toContain("Screen Recording");
      expect(watchOnly).toContain("Open System Settings");
      expect(await report(false, false)).toContain("Allow Screen Recording and Accessibility for OpenOx");
      expect(await report(false, true)).toContain("Allow Screen Recording for OpenOx in System Settings so your devices can see this Mac.");
      const ready = await report(true, true);
      expect(ready).toContain("can see and control this Mac");
      expect(ready).not.toContain("Open System Settings");
      link.send({ type: "status", version: 1, display: { width: 1280, height: 800 }, screen: true, accessibility: false, locked: false });
      await page.goto(`${origin}/#/settings/connections`); await page.reload();
      expect(await page.getByTestId("connection-remote").innerText()).toContain("On · needs Accessibility to control");
      await context.close();
    });
  } finally {
    await browser.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
}, 90_000);

test("Remote control RC-18 every display in the browser: a laptop sees both displays in their arrangement and controls either, a phone zooms with the display strip, and This Mac previews its screens without Control, in English and Chinese", async () => {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS"] as const;
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const artifacts = process.env.OPENOX_TEST_ARTIFACTS;
  let streaming: ReturnType<typeof setInterval> | undefined;
  try {
    await fixture(true, async ({ origin, mac, phone, api, bridge }) => {
      await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
      const painter = await browser.newPage();
      const picture = async (label: string, color: string, width: number, height: number) => {
        await painter.setViewportSize({ width, height });
        await painter.setContent(`<body style="margin:0;background:${color};color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">${label}</body>`);
        return await painter.screenshot({ type: "jpeg", quality: 70 });
      };
      const pictures = new Map([[1, await picture("Built-in", "#2f7d55", 640, 400)], [monitor, await picture("QA Monitor", "#2d5d8c", 960, 600)]]);
      await painter.close();
      const link = await bridge();
      link.send(twoDisplays);
      streaming = setInterval(() => {
        const capture = link.messages.filter(message => message.type === "capture").at(-1);
        if (capture?.on) for (const { id } of capture.displays ?? []) link.send(framed(id, pictures.get(id)!));
      }, 150);
      const open = async (cookie: string, width: number, locale = "en-US") => {
        const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", locale,
          colorScheme: locale === "en-US" ? "light" : "dark" });
        const [name, ...value] = cookie.split("=");
        await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
        const page = await context.newPage();
        await page.goto(`${origin}/#/desktop`); await page.reload();
        const start = page.getByTestId("onboarding-start");
        if (await start.waitFor({ timeout: 2_000 }).then(() => true, () => false)) { await start.click(); await page.goto(`${origin}/#/desktop`); await page.reload(); }
        return page;
      };
      const shot = async (page: Awaited<ReturnType<typeof open>>, name: string) => { if (artifacts) await page.screenshot({ path: join(artifacts, `rc18-${name}.png`), animations: "disabled" }); };
      const boxes = (page: Awaited<ReturnType<typeof open>>, scope: string) => page.locator(`[data-testid="${scope}"] img.desktop-frame`).evaluateAll(images => images.map(image => {
        const rect = image.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, src: !!image.getAttribute("src") };
      }));
      const inputs = () => link.messages.filter(message => message.type === "input").map(message => message.event);
      const pressed = async (count: number) => {
        for (let tries = 0; tries < 60 && inputs().filter(event => event.kind === "up").length < count; tries++) await Bun.sleep(50);
        return inputs().filter(event => event.type === "mouse" && event.kind !== "move");
      };

      const laptop = await open(phone, 1280);
      await laptop.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
      await laptop.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-stage"] img')].every(image => image.getAttribute("src")));
      const [built, external] = await boxes(laptop, "desktop-stage");
      expect([built!.src, external!.src]).toEqual([true, true]);
      // The monitor sits to the right, at 1.5 times the size and 200 points higher.
      expect(Math.abs(external!.x - (built!.x + built!.width))).toBeLessThan(1.5);
      expect(external!.width / built!.width).toBeCloseTo(1.5, 1);
      expect((built!.y - external!.y) / built!.height).toBeCloseTo(0.25, 1);
      expect(await laptop.getByTestId("desktop-displays").isVisible()).toBe(false);
      await shot(laptop, "laptop");
      // Typing only reaches the Host in control: the keyboard is in the full-screen control view, which End closes (decision 0055).
      expect(await laptop.getByTestId("control-keyboard").count()).toBe(0);
      await laptop.getByTestId("desktop-control").click();
      await laptop.getByTestId("control-keyboard").waitFor();
      await laptop.getByTestId("control-end").click();
      expect(await laptop.getByTestId("control-view").count()).toBe(0);
      await laptop.getByTestId("desktop-control").click();
      await laptop.getByTestId("control-view").waitFor();
      // The control view lays the displays out at its own size, keeping their arrangement.
      await Bun.sleep(400);
      // Both have their picture by then, also on a busy computer.
      for (const end = Date.now() + 10_000; Date.now() < end && !(await boxes(laptop, "control-view")).every(box => box.width > 0 && box.src);) await Bun.sleep(100);
      const [builtFull, externalFull] = await boxes(laptop, "control-view");
      expect(externalFull!.width / builtFull!.width).toBeCloseTo(1.5, 1);
      await laptop.mouse.click(externalFull!.x + externalFull!.width * 0.25, externalFull!.y + externalFull!.height * 0.75);
      await laptop.mouse.click(builtFull!.x + builtFull!.width * 0.5, builtFull!.y + builtFull!.height * 0.5);
      const clicks = await pressed(2);
      expect(clicks.map(event => [event.kind, event.display])).toEqual([["down", monitor], ["up", monitor], ["down", 1], ["up", 1]]);
      expect(clicks[0].x).toBeCloseTo(0.25, 1);
      expect(clicks[0].y).toBeCloseTo(0.75, 1);
      // With every display asleep the viewer says so, rather than "Connecting…" forever.
      link.send({ ...twoDisplays, displays: [], type: "status" });
      await laptop.waitForFunction(() => document.querySelector('[data-testid="desktop-status"]')?.textContent?.includes("asleep"), undefined, { timeout: 10_000 });
      expect(await laptop.getByTestId("desktop-status").innerText()).toBe("Remote control fixture's display is asleep. Its screens appear here when it wakes.");
      link.send({ ...twoDisplays, type: "status" });
      await laptop.context().close();

      const small = await open(phone, 390);
      await small.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
      const strip = small.getByTestId("desktop-displays");
      expect(await strip.locator("button").allInnerTexts()).toEqual(["All", "1", "2"]);
      expect(await small.getByTestId("desktop-display-2").getAttribute("aria-label")).toBe("Display 2, QA Monitor");
      expect(await small.getByTestId("desktop-display-all").getAttribute("aria-pressed")).toBe("true");
      const stage = (await small.getByTestId("desktop-stage").boundingBox())!;
      // The phone asks for the displays at the size a zoomed display fills the stage.
      let capture: any;
      for (let tries = 0; tries < 60; tries++) {
        capture = link.messages.filter(message => message.type === "capture").at(-1);
        if (Math.abs(capture.displays[0].maxWidth - stage.width) <= 2) break;
        await Bun.sleep(50);
      }
      expect(Math.abs(capture.displays[0].maxWidth - stage.width)).toBeLessThanOrEqual(2);
      await shot(small, "phone-all");
      await small.getByTestId("desktop-display-2").click();
      expect(await small.getByTestId("desktop-display-2").getAttribute("aria-pressed")).toBe("true");
      await small.waitForFunction(() => {
        const stage = document.querySelector('[data-testid="desktop-stage"]')!.getBoundingClientRect(), image = document.querySelectorAll('[data-testid="desktop-stage"] img')[1]!.getBoundingClientRect();
        return Math.abs(image.left - stage.left) < 1 && Math.abs(image.width - stage.width) < 1 && Math.abs(image.height - stage.height) < 1;
      });
      await shot(small, "phone-zoomed");
      await small.getByTestId("desktop-control").click();
      const zoomed = (await boxes(small, "desktop-stage"))[1]!;
      await small.mouse.click(zoomed.x + zoomed.width / 2, zoomed.y + zoomed.height / 2);
      expect((await pressed(3)).slice(-2).map(event => [event.kind, event.display])).toEqual([["down", monitor], ["up", monitor]]);
      // In control, the toolbar's Screens menu replaces the page's display strip.
      await small.getByTestId("control-screens").click();
      expect(await small.getByTestId("control-screen-2").getAttribute("aria-checked")).toBe("true");
      await small.getByTestId("control-screen-all").click();
      await small.waitForFunction(() => document.querySelectorAll('[data-testid="desktop-stage"] img')[1]!.getBoundingClientRect().width
        < document.querySelector('[data-testid="desktop-stage"]')!.getBoundingClientRect().width * 0.8);
      await small.context().close();

      const local = await open(mac, 1280);
      await local.getByTestId("desktop-turn-off").waitFor();
      const preview = local.getByTestId("desktop-preview");
      await preview.waitFor();
      expect(await preview.locator("h2").innerText()).toBe("Preview of your screens");
      await local.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-preview"] img')].filter(image => image.getAttribute("src")).length === 2);
      const [first, second] = await boxes(local, "desktop-preview");
      expect(second!.width / first!.width).toBeCloseTo(1.5, 1);
      expect(await local.getByTestId("desktop-control").isVisible()).toBe(false);
      expect(await local.getByTestId("desktop-stage").isVisible()).toBe(false);
      expect(await local.getByTestId("desktop-status").innerText()).toContain("No device is connected.");
      await shot(local, "mac-preview");
      link.send({ ...twoDisplays, type: "status", screen: false });
      await local.getByTestId("desktop-preview-note").waitFor();
      expect(await preview.innerText()).toContain("Your screens appear here once Screen Recording is allowed.");
      expect(await local.getByTestId("desktop-preview-screens").isVisible()).toBe(false);
      await shot(local, "mac-no-screen");
      // A locked Mac, or one whose displays are all asleep, explains the empty preview instead of showing a blank box.
      link.send({ ...twoDisplays, type: "status", screen: true, locked: true });
      await local.waitForFunction(() => document.querySelector('[data-testid="desktop-preview-note"]')?.textContent?.includes("locked"), undefined, { timeout: 10_000 });
      expect(await preview.innerText()).toContain("This Mac is locked. Your screens appear here when it's unlocked.");
      expect(await local.getByTestId("desktop-preview-screens").isVisible()).toBe(false);
      link.send({ ...twoDisplays, displays: [], type: "status", screen: true, locked: false });
      await local.waitForFunction(() => document.querySelector('[data-testid="desktop-preview-note"]')?.textContent?.includes("asleep"), undefined, { timeout: 10_000 });
      expect(await preview.innerText()).toContain("The display is asleep. Your screens appear here when it wakes.");
      link.send({ ...twoDisplays, type: "status", screen: true });
      await local.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-preview"] img')].filter(image => image.getAttribute("src")).length === 2, undefined, { timeout: 10_000 });
      await local.context().close();
      expect(link.messages.filter(message => message.type === "sessions").flatMap(message => message.devices).every(device => device === "QA phone")).toBe(true);

      const zhLocal = await open(mac, 1280, "zh-CN");
      await zhLocal.getByTestId("desktop-preview").waitFor();
      expect(await zhLocal.getByTestId("desktop-preview").locator("h2").innerText()).toBe("屏幕预览");
      await zhLocal.waitForFunction(() => [...document.querySelectorAll('[data-testid="desktop-preview"] img')].filter(image => image.getAttribute("src")).length === 2);
      await shot(zhLocal, "mac-preview-zh");
      await zhLocal.context().close();
      const zhPhone = await open(phone, 390, "zh-CN");
      await zhPhone.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
      expect(await zhPhone.getByTestId("desktop-displays").locator("button").allInnerTexts()).toEqual(["全部", "1", "2"]);
      expect(await zhPhone.getByTestId("desktop-display-2").getAttribute("aria-label")).toBe("显示器 2：QA Monitor");
      await shot(zhPhone, "phone-zh");
      await zhPhone.context().close();

      // With one display the page is as before: one image filling the stage, and no strip.
      link.send({ ...twoDisplays, type: "status", displays: [displays[0]] });
      const one = await open(phone, 390);
      await one.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
      expect(await one.locator('[data-testid="desktop-stage"] img').count()).toBe(1);
      expect(await one.locator('[data-testid="desktop-stage"] img').getAttribute("style")).toBeNull();
      expect(await one.getByTestId("desktop-displays").isVisible()).toBe(false);
      await shot(one, "phone-one");
      await one.context().close();
      const localOne = await open(mac, 1280);
      await localOne.waitForFunction(() => document.querySelectorAll('[data-testid="desktop-preview"] img[src]').length === 1);
      await shot(localOne, "mac-preview-one");
      await localOne.context().close();
    });
  } finally {
    clearInterval(streaming);
    await browser.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
}, 120_000);

test("Remote control RC-20 held modifier keys reach the bridge as one set, the union of every viewer's; bad sets are refused, and ending a session or revoking its device releases its keys", async () => {
  await fixture(true, async ({ mac, phone, phoneID, api, bridge }) => {
    const mac0 = await bridge();
    mac0.send(ready);
    expect((await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } })).status).toBe(200);
    const send = (cookie: string, body: unknown) => api("/api/computer/screen/input", cookie, { method: "POST", json: body });
    const held = () => mac0.messages.filter(message => message.type === "input" && message.event.type === "modifiers").map(message => message.event.held);
    const settled = async (count: number) => { for (let tries = 0; tries < 60 && held().length < count; tries++) await Bun.sleep(25); return held(); };
    const phoneStream = events(await api("/api/computer/screen/stream?width=900&height=600", phone));
    await phoneStream.next("status");
    expect((await send(phone, { type: "modifiers", held: ["Meta"] })).status).toBe(200);
    expect((await send(phone, { type: "key", key: "Tab" })).status).toBe(200);
    expect((await send(phone, { type: "key", key: "Tab" })).status).toBe(200);
    // The same set again changes nothing at the bridge.
    expect((await send(phone, { type: "modifiers", held: ["Meta"] })).status).toBe(200);
    // This Mac's own browser holds Shift as well: the bridge holds both.
    const macStream = events(await api("/api/computer/screen/stream", mac));
    await macStream.next("status");
    expect((await send(mac, { type: "modifiers", held: ["Shift", "Shift"] })).status).toBe(200);
    expect(await settled(2)).toEqual([["Meta"], ["Meta", "Shift"]]);
    expect(mac0.messages.filter(message => message.type === "input").map(message => message.event).slice(0, 3))
      .toEqual([{ type: "modifiers", held: ["Meta"] }, { type: "key", key: "Tab" }, { type: "key", key: "Tab" }]);
    expect((await send(mac, { type: "modifiers", held: [] })).status).toBe(200);
    for (const bad of [{ type: "modifiers", held: ["Hyper"] }, { type: "modifiers", held: "Meta" }, { type: "modifiers", held: ["Meta", "Alt", "Shift", "Control", "Meta"] }, { type: "modifiers" }])
      expect((await send(phone, bad)).status).toBe(400);
    // The phone's session ends: its Command key is released.
    phoneStream.cancel();
    expect(await settled(4)).toEqual([["Meta"], ["Meta", "Shift"], ["Meta"], []]);
    // Revoking a device that holds keys releases them too; a device without a session can't hold any.
    macStream.cancel();
    await Bun.sleep(100);
    expect((await send(mac, { type: "modifiers", held: ["Alt"] })).status).toBe(409);
    const again = events(await api("/api/computer/screen/stream", phone));
    await again.next("status");
    expect((await send(phone, { type: "modifiers", held: ["Alt"] })).status).toBe(200);
    expect(await settled(5)).toEqual([["Meta"], ["Meta", "Shift"], ["Meta"], [], ["Alt"]]);
    expect((await api(`/api/devices/${phoneID}`, mac, { method: "DELETE" })).status).toBe(200);
    expect(await settled(6)).toEqual([["Meta"], ["Meta", "Shift"], ["Meta"], [], ["Alt"], []]);
    again.cancel();
  });
}, 60_000);

test("Remote control RC-21–25 Control opens full screen with a toolbar for Spaces, Mission Control and switching apps, a keys panel whose modifiers stay held, typing that goes as it's typed, and hardware keys passed through; End lets go of everything", async () => {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS"] as const;
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const artifacts = process.env.OPENOX_TEST_ARTIFACTS;
  let streaming: ReturnType<typeof setInterval> | undefined;
  try {
    await fixture(true, async ({ origin, mac, phone, api, bridge }) => {
      await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
      const painter = await browser.newPage();
      const picture = async (label: string, color: string, width: number, height: number) => {
        await painter.setViewportSize({ width, height });
        await painter.setContent(`<body style="margin:0;background:${color};color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">${label}</body>`);
        return await painter.screenshot({ type: "jpeg", quality: 70 });
      };
      const pictures = new Map([[1, await picture("Built-in", "#2f7d55", 640, 400)], [monitor, await picture("QA Monitor", "#2d5d8c", 960, 600)]]);
      await painter.close();
      const link = await bridge();
      link.send(twoDisplays);
      streaming = setInterval(() => {
        const capture = link.messages.filter(message => message.type === "capture").at(-1);
        if (capture?.on) for (const { id } of capture.displays ?? []) link.send(framed(id, pictures.get(id)!));
      }, 150);
      const open = async (width: number, locale = "en-US") => {
        const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 860 }, serviceWorkers: "block", locale,
          colorScheme: locale === "en-US" ? "light" : "dark", hasTouch: width < 600 });
        const [name, ...value] = phone.split("=");
        await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
        const page = await context.newPage();
        await page.goto(`${origin}/#/desktop`); await page.reload();
        const start = page.getByTestId("onboarding-start");
        if (await start.waitFor({ timeout: 2_000 }).then(() => true, () => false)) { await start.click(); await page.goto(`${origin}/#/desktop`); await page.reload(); }
        await page.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
        return page;
      };
      const shot = async (page: Awaited<ReturnType<typeof open>>, name: string) => { if (artifacts) await page.screenshot({ path: join(artifacts, `rc21-${name}.png`), animations: "disabled" }); };
      const inputs = () => link.messages.filter(message => message.type === "input").map(message => message.event);
      // The bridge's inputs since a mark, once there are as many as expected.
      const since = async (mark: number, count: number) => {
        for (let tries = 0; tries < 80 && inputs().length - mark < count; tries++) await Bun.sleep(25);
        await Bun.sleep(60);
        return inputs().slice(mark);
      };
      const key = (name: string) => ({ type: "key", key: name }), held = (...names: string[]) => ({ type: "modifiers", held: names });

      // RC-21: the phone's Control opens the full-screen view, over the page's own bars.
      const small = await open(390);
      await small.getByTestId("desktop-control").click();
      const view = small.getByTestId("control-view");
      await view.waitFor();
      expect(await view.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      expect(await small.evaluate(() => !!document.elementFromPoint(195, 830)?.closest('[data-testid="control-view"]'))).toBe(true);
      for (const id of ["control-end", "control-space-left", "control-mission", "control-space-right", "control-keys", "control-keyboard", "control-screens", "control-more"])
        expect(await small.getByTestId(id).isVisible()).toBe(true);
      expect(await view.getByTestId("desktop-stage").isVisible()).toBe(true);
      expect(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await small.waitForFunction(() => [...document.querySelectorAll('[data-testid="control-view"] img.desktop-frame')].every(image => image.getAttribute("src")));
      await shot(small, "phone-control-en-light");

      // RC-22: the ways around the Mac.
      let mark = inputs().length;
      await small.getByTestId("control-space-left").click();
      await small.getByTestId("control-mission").click();
      await small.getByTestId("control-space-right").click();
      for (const item of ["control-show-desktop", "control-spotlight", "control-leave-full-screen"]) { await small.getByTestId("control-more").click(); await small.getByTestId(item).click(); }
      expect(await since(mark, 6)).toEqual([key("Control+ArrowLeft"), key("Control+ArrowUp"), key("Control+ArrowRight"), key("F11"), key("ControlOrMeta+Space"), key("Control+ControlOrMeta+f")]);
      mark = inputs().length;
      await small.getByTestId("control-more").click();
      await small.getByTestId("control-switch-app").click();
      await small.getByTestId("control-keys-panel").waitFor();
      expect(await small.getByTestId("control-hint").innerText()).toBe("Tap Tab to move to the next app, then tap ⌘ to switch.");
      expect(await small.getByTestId("control-key-Meta").getAttribute("aria-pressed")).toBe("true");
      await shot(small, "phone-switch-app-en-light");
      await small.getByTestId("control-key-Tab").click();
      await small.getByTestId("control-key-Meta").click();
      expect(await since(mark, 4)).toEqual([held("Meta"), key("Tab"), key("Tab"), held()]);
      expect(await small.getByTestId("control-hint").isVisible()).toBe(false);

      // RC-23: the keys panel.
      mark = inputs().length;
      for (const name of ["Escape", "Tab", "Space", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight", "F5"]) await small.getByTestId(`control-key-${name}`).click();
      expect(await since(mark, 11)).toEqual(["Escape", "Tab", "Space", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowUp", "ArrowDown", "ArrowRight", "F5"].map(key));
      mark = inputs().length;
      await small.getByTestId("control-key-Shift").click();
      const stage = (await view.getByTestId("desktop-stage").boundingBox())!;
      await small.mouse.click(stage.x + stage.width / 2, stage.y + stage.height / 2);
      await small.getByTestId("control-key-Shift").click();
      const clicked = await since(mark, 5);
      expect(clicked[0]).toEqual(held("Shift"));
      expect(clicked.filter(event => event.type === "mouse" && event.kind !== "move").map(event => event.kind)).toEqual(["down", "up"]);
      expect(clicked.at(-1)).toEqual(held());

      // RC-24: the device keyboard types straight to the Mac; ⌘ held turns a letter into a shortcut.
      expect(await small.getByTestId("desktop-send-text").count()).toBe(0);
      mark = inputs().length;
      await small.getByTestId("control-keyboard").click();
      expect(await small.evaluate(() => document.activeElement?.getAttribute("data-testid"))).toBe("control-typing");
      expect(await small.getByTestId("control-keyboard").getAttribute("aria-pressed")).toBe("true");
      await small.keyboard.type("Hi ");
      await Bun.sleep(120);
      await small.keyboard.insertText("你好");
      await Bun.sleep(120);
      await small.keyboard.press("Backspace");
      await small.keyboard.press("Enter");
      // An input method's word goes once, when it's chosen.
      await small.evaluate(() => {
        const field = document.querySelector<HTMLTextAreaElement>('[data-testid="control-typing"]')!;
        field.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
        field.value = "\u200bni";
        field.dispatchEvent(new InputEvent("input", { inputType: "insertCompositionText", data: "ni", isComposing: true }));
        field.dispatchEvent(new CompositionEvent("compositionend", { data: "你" }));
        field.dispatchEvent(new InputEvent("input", { inputType: "insertFromComposition", data: "你", isComposing: false }));
      });
      await Bun.sleep(120);
      await small.getByTestId("control-key-Meta").click();
      await small.keyboard.type("c");
      await small.getByTestId("control-key-Meta").click();
      const typed = await since(mark, 9);
      // Space goes as the Space key, as from a keyboard (with ⌘ held it would be Spotlight).
      expect(typed).toEqual([{ type: "text", text: "Hi" }, key("Space"), { type: "text", text: "你好" }, key("Backspace"), key("Enter"), { type: "text", text: "你" },
        held("Meta"), key("c"), held()]);

      // End leaves control: the page is back, with nothing held.
      mark = inputs().length;
      await small.getByTestId("control-key-Alt").click();
      await small.getByTestId("control-end").click();
      await view.waitFor({ state: "detached" });
      expect(await small.getByTestId("desktop-control").innerText()).toBe("Control");
      expect(await small.getByTestId("desktop-stage").isVisible()).toBe(true);
      expect(await since(mark, 2)).toEqual([held("Alt"), held()]);
      await small.context().close();

      // RC-25: a laptop's own keyboard and mouse, in Chinese and dark.
      const laptop = await open(1280, "zh-CN");
      await laptop.getByTestId("desktop-control").click();
      const wide = laptop.getByTestId("control-view");
      await wide.waitFor();
      expect(await laptop.getByTestId("control-end").innerText()).toBe("结束");
      mark = inputs().length;
      await laptop.keyboard.down("Meta");
      await laptop.keyboard.press("Tab");
      await laptop.keyboard.press("Tab");
      await laptop.keyboard.up("Meta");
      expect(await since(mark, 4)).toEqual([held("Meta"), key("ControlOrMeta+Tab"), key("ControlOrMeta+Tab"), held()]);
      mark = inputs().length;
      const area = (await wide.getByTestId("desktop-stage").boundingBox())!;
      await laptop.keyboard.down("Shift");
      await laptop.mouse.move(area.x + area.width * 0.2, area.y + area.height * 0.5);
      await laptop.mouse.down();
      await laptop.mouse.move(area.x + area.width * 0.3, area.y + area.height * 0.5, { steps: 4 });
      await laptop.mouse.up();
      await laptop.keyboard.up("Shift");
      const dragged = await since(mark, 4);
      expect(dragged[0]).toEqual(held("Shift"));
      expect(dragged.some(event => event.type === "mouse" && event.kind === "down" && event.modifiers === 8)).toBe(true);
      expect(dragged.at(-1)).toEqual(held());
      // Leaving the browser's full screen keeps control, in the window.
      await laptop.evaluate(async () => { if (document.fullscreenElement) await document.exitFullscreen(); });
      await Bun.sleep(200);
      expect(await wide.isVisible()).toBe(true);
      await laptop.getByTestId("control-keys").click();
      await laptop.getByTestId("control-key-Meta").click();
      // A new size reconnects the stream without a gap: the picture stays and ⌘ stays held.
      mark = inputs().length;
      await laptop.setViewportSize({ width: 900, height: 640 });
      await Bun.sleep(1_500);
      expect(inputs().slice(mark).filter(event => event.type === "modifiers")).toEqual([]);
      expect(await laptop.evaluate(() => [...document.querySelectorAll('[data-testid="control-view"] img.desktop-frame')].every(image => image.getAttribute("src")))).toBe(true);
      await laptop.setViewportSize({ width: 1280, height: 860 });
      await Bun.sleep(900);
      await shot(laptop, "laptop-keys-zh-dark");
      mark = inputs().length;
      await laptop.getByTestId("control-end").click();
      await wide.waitFor({ state: "detached" });
      expect(await since(mark, 1)).toEqual([held()]);
      await laptop.context().close();
    });
  } finally {
    clearInterval(streaming);
    await browser.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
}, 120_000);

test("Remote control RC-27 on a phone, two fingers pinch to zoom the screens without touching the Mac; once zoomed, one finger moves the view, a tap still clicks where it lands, holding then moving drags, and two fingers moving together still scroll", async () => {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS"] as const;
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await answered(chromium).launch({ headless: true });
  const artifacts = process.env.OPENOX_TEST_ARTIFACTS;
  let streaming: ReturnType<typeof setInterval> | undefined;
  try {
    await fixture(true, async ({ origin, mac, phone, api, bridge }) => {
      await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
      const painter = await browser.newPage();
      await painter.setViewportSize({ width: 1280, height: 800 });
      await painter.setContent('<body style="margin:0;background:#2f7d55;color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">Built-in</body>');
      const picture = await painter.screenshot({ type: "jpeg", quality: 70 });
      await painter.close();
      const link = await bridge();
      link.send(ready);
      streaming = setInterval(() => { if (link.messages.filter(message => message.type === "capture").at(-1)?.on) link.send(new Uint8Array(picture)); }, 150);
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", locale: "en-US", hasTouch: true, isMobile: true });
      const [name, ...value] = phone.split("=");
      await context.addCookies([{ name: name!, value: value.join("="), url: origin }]);
      const page = await context.newPage();
      await page.goto(`${origin}/#/desktop`); await page.reload();
      const start = page.getByTestId("onboarding-start");
      if (await start.waitFor({ timeout: 2_000 }).then(() => true, () => false)) { await start.click(); await page.goto(`${origin}/#/desktop`); await page.reload(); }
      await page.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor();
      await page.getByTestId("desktop-control").click();
      await page.getByTestId("control-view").waitFor();
      await Bun.sleep(500);
      const cdp = await context.newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", points: [number, number][]) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
      // Each new picture takes the place of the image element once it's decoded, so its box is read in one step.
      const image = async () => page.evaluate(() => { const rect = document.querySelector('[data-testid="control-view"] img.desktop-frame')!.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; });
      const inputs = () => link.messages.filter(message => message.type === "input").map(message => message.event);
      const quiet = async (mark: number) => { await Bun.sleep(300); return inputs().slice(mark).filter(event => event.type !== "modifiers"); };
      const shot = async (label: string) => { if (artifacts) await page.screenshot({ path: join(artifacts, `rc27-${label}.png`), animations: "disabled" }); };
      const before = await image();
      const middle = { x: before.x + before.width / 2, y: before.y + before.height / 2 };

      // Pinch out around the middle, from 60 to 240 pixels apart: the view zooms four times and nothing reaches the Mac.
      let mark = inputs().length;
      await touch("touchStart", [[middle.x - 30, middle.y], [middle.x + 30, middle.y]]);
      for (let step = 1; step <= 6; step++) await touch("touchMove", [[middle.x - 30 - step * 15, middle.y], [middle.x + 30 + step * 15, middle.y]]);
      await touch("touchEnd", []);
      const zoomed = await image();
      expect(zoomed.width / before.width).toBeGreaterThan(3.7);
      expect(zoomed.width / before.width).toBeLessThan(4.3);
      // The point under the fingers stays put.
      expect(Math.abs((middle.x - zoomed.x) / zoomed.width - 0.5)).toBeLessThan(0.03);
      expect(await quiet(mark)).toEqual([]);
      await shot("zoomed");

      // One finger moves the view, without touching the Mac.
      mark = inputs().length;
      await touch("touchStart", [[250, middle.y]]);
      for (let step = 1; step <= 5; step++) await touch("touchMove", [[250 - step * 20, middle.y]]);
      await touch("touchEnd", []);
      const panned = await image();
      expect(Math.abs(panned.x - zoomed.x + 100)).toBeLessThan(4);
      expect(await quiet(mark)).toEqual([]);

      // A tap still clicks, where it lands on the zoomed screen.
      mark = inputs().length;
      const target = { x: panned.x + panned.width * 0.6, y: panned.y + panned.height * 0.5 };
      await touch("touchStart", [[target.x, target.y]]);
      await touch("touchEnd", []);
      const clicked = (await quiet(mark)).filter(event => event.type === "mouse" && event.kind !== "move");
      expect(clicked.map(event => event.kind)).toEqual(["down", "up"]);
      expect(clicked[0].x).toBeCloseTo(0.6, 1);
      expect(clicked[0].y).toBeCloseTo(0.5, 1);

      // Holding, then moving, drags on the Mac.
      mark = inputs().length;
      await touch("touchStart", [[target.x, target.y]]);
      await Bun.sleep(450);
      for (let step = 1; step <= 4; step++) await touch("touchMove", [[target.x + step * 12, target.y]]);
      await touch("touchEnd", []);
      const dragged = await quiet(mark);
      expect(dragged.filter(event => event.type === "mouse" && event.kind !== "move").map(event => event.kind)).toEqual(["down", "up"]);
      expect(dragged.some(event => event.type === "mouse" && event.kind === "move" && event.button === "left")).toBe(true);
      expect(Math.abs((await image()).x - panned.x)).toBeLessThan(1);

      // Two fingers moving together still scroll the Mac, and the view keeps its zoom.
      mark = inputs().length;
      await touch("touchStart", [[middle.x - 40, middle.y], [middle.x + 40, middle.y]]);
      for (let step = 1; step <= 5; step++) await touch("touchMove", [[middle.x - 40, middle.y - step * 16], [middle.x + 40, middle.y - step * 16]]);
      await touch("touchEnd", []);
      const scrolled = await quiet(mark);
      expect(scrolled.length).toBeGreaterThan(0);
      expect(scrolled.every(event => event.type === "scroll")).toBe(true);
      expect(Math.abs((await image()).width - panned.width)).toBeLessThan(1);

      // Pinching back in returns to the whole screen.
      await touch("touchStart", [[middle.x - 150, middle.y], [middle.x + 150, middle.y]]);
      for (let step = 1; step <= 8; step++) await touch("touchMove", [[middle.x - 150 + step * 16, middle.y], [middle.x + 150 - step * 16, middle.y]]);
      await touch("touchEnd", []);
      const whole = await image();
      expect(Math.abs(whole.width - before.width)).toBeLessThan(2);
      expect(Math.abs(whole.x - before.x)).toBeLessThan(2);
      await context.close();
    });
  } finally {
    clearInterval(streaming);
    await browser.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
}, 90_000);

test("Remote control MU-29 (decision 0059) a locked Mac shows a lock panel over its screen instead of black, on the Computer page and in full-screen control, with a field that unlocks it from here; nothing typed there reaches the Mac as input, and a page that isn't secure explains instead", async () => {
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_COMPUTER_USE", "OPENOX_MAC_UNLOCK",
    "OPENOX_COMPUTER_PAGE", "OPENOX_MUSE_APP_SHELL"] as const;
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const { chromium } = await import(Bun.resolveSync("playwright-core", join(import.meta.dir, "../../../../../apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  // openox-lan.test stands for the Host's address on a local network over plain HTTP.
  const browser = await answered(chromium).launch({ headless: true, args: ["--host-resolver-rules=MAP openox-lan.test 127.0.0.1"] });
  const artifacts = process.env.OPENOX_TEST_ARTIFACTS;
  const timers: ReturnType<typeof setInterval>[] = [];
  try {
    await fixture(true, async ({ origin, mac, phone, api, bridge }) => {
      await api("/api/computer/remote", mac, { method: "PUT", json: { enabled: true } });
      const painter = await browser.newPage();
      await painter.setViewportSize({ width: 640, height: 400 });
      await painter.setContent(`<body style="margin:0;background:#2f7d55;color:#fff;font:64px system-ui;display:grid;place-items:center;height:100vh">Desktop</body>`);
      const picture = await painter.screenshot({ type: "jpeg", quality: 70 });
      // Decision 0070: with the app shell, a locked Mac goes on sending frames. Black here (a secure screen saver), so 0059's panel follows after 3 s;
      // a lit lock screen for the plain-HTTP page at the end.
      await painter.setContent(`<body style="margin:0;background:#000;height:100vh"></body>`);
      const black = await painter.screenshot({ type: "jpeg", quality: 70 });
      await painter.setContent(`<body style="margin:0;background:linear-gradient(135deg,#283a5e,#4b5d4f);color:#fff;font:20px system-ui;display:grid;place-items:center;height:100vh">Enter Password</body>`);
      const lockScreen = await painter.screenshot({ type: "jpeg", quality: 70 });
      await painter.close();
      let lockedPicture = black, lockedNow = true;
      const one = { ...ready, displays: [displays[0]] };
      const link = await bridge();
      const lock = () => { lockedNow = true; link.send({ ...one, type: "status", locked: true }); };
      link.send({ ...one, locked: true });
      const answered = new Set<string>();
      // The Mac app: frames while capture is on; `unlock_with` checks the password and unlocks.
      timers.push(setInterval(() => {
        const capture = link.messages.filter(message => message.type === "capture").at(-1);
        if (capture?.on) for (const { id } of capture.displays ?? []) link.send(framed(id, lockedNow ? lockedPicture : picture));
        for (const message of link.messages) {
          if (message.type !== "command" || answered.has(message.id)) continue;
          answered.add(message.id);
          if (message.op !== "unlock_with") link.send({ type: "result", id: message.id, ok: false, error: "unsupported" });
          else if (message.password !== "correct horse") link.send({ type: "result", id: message.id, ok: false, error: "wrong_password" });
          else { link.send({ type: "result", id: message.id, ok: true }); lockedNow = false; link.send({ ...one, type: "status", locked: false }); }
        }
      }, 100));
      const inputs = () => link.messages.filter(message => message.type === "input");
      const open = async (width: number, language: "en" | "zh-Hans", at = origin, height = width < 600 ? 844 : 860) => {
        const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block",
          colorScheme: language === "en" ? "light" : "dark", ...width < 600 ? { hasTouch: true, isMobile: true } : {} });
        const [name, ...value] = phone.split("=");
        await context.addCookies([{ name: name!, value: value.join("="), url: at }]);
        const page = await context.newPage();
        await page.goto(`${at}/#/computer`); await page.evaluate(lang => localStorage.setItem("ox.language", lang), language); await page.reload();
        const start = page.getByTestId("onboarding-start");
        if (await start.waitFor({ timeout: 2_000 }).then(() => true, () => false)) { await start.click(); await page.goto(`${at}/#/computer`); await page.reload(); }
        return { context, page };
      };
      const shot = async (page: { screenshot(options: object): Promise<unknown> }, name: string) => {
        if (artifacts) await page.screenshot({ path: join(artifacts, `mu29-${name}.png`), animations: "disabled" });
      };

      // The Computer page on a phone: the lock panel fills the screen's box, with the password field.
      const small = await open(390, "en");
      const page = small.page;
      const panel = page.getByTestId("desktop-lock");
      await panel.waitFor({ timeout: 15_000 });
      expect(await page.getByTestId("desktop-lock-title").innerText()).toBe("Remote control fixture is locked");
      expect(await panel.innerText()).toContain("Its screen is dark right now.");
      expect(await page.getByTestId("desktop-lock-password").getAttribute("type")).toBe("password");
      const [stage, cover] = [await page.getByTestId("desktop-stage").boundingBox(), await panel.boundingBox()];
      expect(cover).toEqual(stage);
      expect(stage!.height).toBeGreaterThanOrEqual(280);
      // The panel says it's locked; the line above it doesn't repeat it.
      expect(await page.getByTestId("desktop-status").isVisible()).toBe(false);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await shot(page, "page-390-en-light");

      // Control opens full screen with the panel over the black screen. Keys typed in its field never reach the Mac as input;
      // a wrong password is said there, the right one unlocks it and the screen appears.
      await page.getByTestId("desktop-control").click();
      const view = page.getByTestId("control-view");
      await view.waitFor();
      expect(await view.getByTestId("desktop-lock").isVisible()).toBe(true);
      const field = view.getByTestId("desktop-lock-password");
      await field.tap();
      await page.keyboard.type("wrong pass");
      await page.keyboard.press("Enter");
      await view.getByTestId("desktop-lock-status").filter({ hasText: "That isn't the password for this Mac's account." }).waitFor({ timeout: 15_000 });
      await view.getByTestId("desktop-lock").tap({ position: { x: 20, y: 20 } });
      expect(inputs()).toEqual([]);
      await shot(page, "control-wrong-390-en-light");
      await field.fill("correct horse");
      await field.press("Enter");
      await view.getByTestId("desktop-lock").waitFor({ state: "hidden", timeout: 15_000 });
      await page.locator('[data-testid="desktop-stage"][data-live="true"]').waitFor({ timeout: 15_000 });
      expect(inputs()).toEqual([]);
      expect(link.messages.filter(message => message.type === "command").map(message => message.op)).toEqual(["unlock_with", "unlock_with"]);
      // Decision 0070: with the app shell, the Mac app waits for the lock screen, clears its field and tries twice.
      expect(link.messages.filter(message => message.type === "command").every(message => message.careful === true)).toBe(true);
      await shot(page, "control-unlocked-390-en-light");
      // Held keys are let go as the Mac locks: the Mac app releases them, and the keys panel no longer shows them held.
      const modifiers = () => link.messages.filter(message => message.type === "input" && message.event?.type === "modifiers").map(message => message.event.held);
      // Decision 0069: with the app shell, the keys row comes with Keyboard.
      await view.getByTestId("control-keyboard").tap();
      await view.getByTestId("control-key-Meta").tap();
      for (let tries = 0; tries < 60 && JSON.stringify(modifiers().at(-1)) !== JSON.stringify(["Meta"]); tries++) await Bun.sleep(50);
      expect(modifiers().at(-1)).toEqual(["Meta"]);
      lock();
      await view.getByTestId("desktop-lock").waitFor({ timeout: 15_000 });
      // MU-33 (decision 0060): the last screen image goes as the Mac locks, so nothing shows through the panel; with decision 0070 only the locked Mac's
      // own black frames are behind it.
      await page.waitForTimeout(600);
      expect(await view.locator("img.desktop-frame").evaluateAll(images => images.every(image => {
        if (!image.getAttribute("src")) return true;
        const canvas = document.createElement("canvas");
        canvas.width = 8; canvas.height = 5;
        const context = canvas.getContext("2d")!;
        context.drawImage(image as HTMLImageElement, 0, 0, 8, 5);
        return context.getImageData(0, 0, 8, 5).data.every((value, index) => index % 4 === 3 || value < 24);
      }))).toBe(true);
      for (let tries = 0; tries < 60 && modifiers().at(-1)?.length; tries++) await Bun.sleep(50);
      expect(modifiers().at(-1)).toEqual([]);
      expect(await view.getByTestId("control-key-Meta").getAttribute("aria-pressed")).toBe("false");
      await small.context.close();

      // A short phone screen opening the Computer page on a locked Mac: the panel's field is brought into view, clear of the tab bar (decision 0060).
      lock();
      const { context: short, page: shortPage } = await open(390, "en", origin, 680);
      await shortPage.getByTestId("desktop-lock").waitFor({ timeout: 15_000 });
      await shortPage.waitForTimeout(900);
      expect(await shortPage.evaluate(() => {
        const field = document.querySelector('[data-testid="desktop-lock-password"]')!.getBoundingClientRect();
        return !!document.elementFromPoint(field.left + field.width / 2, field.top + field.height / 2)?.closest('[data-testid="desktop-lock-password"]');
      })).toBe(true);
      await shot(shortPage, "page-390x680-opening");
      await short.close();

      // Locked again: a laptop in Chinese, dark.
      lock();
      const wide = await open(1280, "zh-Hans");
      await wide.page.getByTestId("desktop-lock").waitFor({ timeout: 15_000 });
      expect(await wide.page.getByTestId("desktop-lock-title").innerText()).toBe("Remote control fixture 已锁定");
      expect(await wide.page.getByTestId("desktop-lock-unlock").innerText()).toBe("解锁");
      await shot(wide.page, "page-1280-zh-dark");
      await wide.context.close();

      // A plain-HTTP page from another address explains instead of asking. LS-11 (decision 0070): even with its lock screen lit, it shows the panel, not the
      // lock screen, and nothing typed in control reaches the Mac, so its password is never sent over the connection.
      lockedPicture = lockScreen;
      const lan = await open(390, "en", origin.replace("127.0.0.1", "openox-lan.test"));
      await lan.page.getByTestId("desktop-lock").waitFor({ timeout: 15_000 });
      expect(await lan.page.getByTestId("desktop-lock-insecure").innerText()).toBe("To unlock it from here, open OpenOx at its https:// address, such as your Tailscale address.");
      expect(await lan.page.getByTestId("desktop-lock-body").innerText()).toBe("OpenOx doesn't send the Mac's password over a connection that isn't secure, so its lock screen isn't shown here. The screen appears once the Mac is unlocked.");
      expect(await lan.page.getByTestId("desktop-lock-password").isVisible()).toBe(false);
      expect(await lan.page.getByTestId("desktop-lock-unlock").isVisible()).toBe(false);
      // Its explanation is brought into view, clear of the tab bar.
      await lan.page.waitForTimeout(900);
      expect(await lan.page.evaluate(() => {
        const note = document.querySelector('[data-testid="desktop-lock-insecure"]')!.getBoundingClientRect();
        return !!document.elementFromPoint(note.left + note.width / 2, note.bottom - 4)?.closest('[data-testid="desktop-lock-insecure"]');
      })).toBe(true);
      await shot(lan.page, "insecure-390-en-light");
      await lan.page.waitForTimeout(300);
      expect(await lan.page.getByTestId("desktop-lock").isVisible()).toBe(true);
      expect(await lan.page.getByTestId("desktop-lock-bar").count() + await lan.page.getByTestId("desktop-bar-unlock").filter({ visible: true }).count()).toBe(0);
      expect(await lan.page.locator("img.desktop-frame").evaluateAll(images => images.every(image => !image.getAttribute("src")))).toBe(true);
      const typedBefore = inputs().length;
      await lan.page.getByTestId("desktop-control").click();
      const lanView = lan.page.getByTestId("control-view");
      await lanView.waitFor();
      await lanView.getByTestId("control-keyboard").tap();
      await lan.page.keyboard.insertText("secret");
      await lan.page.keyboard.press("Enter");
      await lan.page.waitForTimeout(500);
      expect(inputs().slice(typedBefore).filter(message => message.event?.type !== "modifiers")).toEqual([]);
      await lan.context.close();
    });
  } finally {
    for (const timer of timers) clearInterval(timer);
    await browser.close();
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
  }
}, 180_000);

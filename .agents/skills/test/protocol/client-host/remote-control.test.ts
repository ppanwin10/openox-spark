import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Host } from "../../../../../apps/linux/src/host";
import { startServer } from "../../../../../apps/linux/src/server";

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
  const browser = await chromium.launch({ headless: true });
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

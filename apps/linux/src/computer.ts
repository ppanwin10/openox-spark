import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { localDeviceID, requestToken, type DeviceInfo } from "./auth";
import { remoteControlEnabled } from "./config";
import type { Host } from "./host";
import { HTTPError, json, payload } from "./http";

/** Decision 0049: remote control of the Host computer's whole screen, and the agent's computer use, through the OpenOx Mac app's computer bridge. */

export type BridgeSocket = { kind: "bridge" };
type Display = { width: number; height: number };
type Frame = { data: string; width: number; height: number };
type EndReason = "stopped" | "off" | "revoked" | "bridge";
type Point = { x: number; y: number };
export type DesktopInput =
  | { type: "mouse"; kind: "move" | "down" | "up"; x: number; y: number; button: "none" | "left" | "middle" | "right"; clicks: number; modifiers: number }
  | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string };
type Touch = { pending: (Point & { at: number }) | null; dragging: boolean; last: Point | null; pair: Point | null };
export type CommandResult = { ok: true; data: unknown } | { ok: false; error: string; message?: string };
type Viewer = { id: string; device: DeviceInfo; token: string | undefined; since: number; width: number; height: number; touch: Touch;
  frame(frame: Frame): void; notice(event: string, data: unknown): void; end(reason: EndReason): void };

const encoder = new TextEncoder();
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const unit = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown", "Space"]);
const keyModifiers = new Set(["ControlOrMeta", "Control", "Alt", "Shift"]);
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const holdForRightClick = 600, dragStart = 0.012;

/** Keys a viewer may send: special keys, letters, digits, punctuation and F1–F12, with Command/Control/Option/Shift. */
export function isDesktopKey(key: string) {
  const parts = key.split("+"), base = parts.pop()!;
  if (parts.length > 4 || new Set(parts).size !== parts.length || !parts.every(part => keyModifiers.has(part))) return false;
  return specialKeys.has(base) || /^[a-z0-9]$/.test(base) || /^F([1-9]|1[0-2])$/.test(base) || /^[-=[\];',./`\\]$/.test(base);
}

function jpegSize(bytes: Uint8Array) {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.length < 4 || view[0] !== 0xff || view[1] !== 0xd8) return null;
  for (let offset = 2; offset + 9 < view.length && view[offset] === 0xff; offset += 2 + view.readUInt16BE(offset + 2)) {
    const marker = view[offset + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) return { width: view.readUInt16BE(offset + 7), height: view.readUInt16BE(offset + 5) };
  }
  return null;
}

export class Computer {
  private readonly host: Host;
  private readonly secret: Buffer;
  private bridge: ServerWebSocket<BridgeSocket> | null = null;
  private state = { display: null as Display | null, screen: false, accessibility: false, locked: false };
  private readonly viewers = new Map<string, Viewer>();
  private lastFrame: Display | null = null;
  /** The newest frame, for a viewer that joins while nothing on the screen changes (the bridge sends frames only on change). */
  private latest: Frame | null = null;
  private sent = { capture: "", sessions: "", enabled: "" };
  private readonly pending = new Map<string, (result: CommandResult) => void>();
  private commands = 0;

  private constructor(host: Host, secret: Buffer) {
    this.host = host;
    this.secret = secret;
    host.subscribe(event => { if (event.type === "devices") void this.recheck(); });
  }

  /** Writes a fresh secret that only the OpenOx app on this computer (same OS user) can read; it changes at every Host start. */
  static async open(host: Host, data: string) {
    const secret = randomBytes(32), path = join(data, "computer-bridge.json");
    await Computer.close(data);
    await writeFile(path, `${JSON.stringify({ version: 1, secret: secret.toString("hex") })}\n`, { mode: 0o600 });
    await chmod(path, 0o600);
    return new Computer(host, secret);
  }

  /** With the gate off, a secret left from an earlier start would keep the Mac app trying to connect. */
  static async close(data: string) {
    await rm(join(data, "computer-bridge.json"), { force: true });
  }

  get enabled() { return remoteControlEnabled() && this.host.settings.remoteControl === true; }

  get desktop() { return { bridge: !!this.bridge, ...this.state }; }

  /** Computer use: one request to the bridge and its reply; a lost bridge or no reply in time answers "bridge". */
  command(op: string, args: Record<string, unknown> = {}, timeoutMs = 15_000) {
    const bridge = this.bridge;
    if (!bridge) return Promise.resolve<CommandResult>({ ok: false, error: "bridge" });
    const id = `c${++this.commands}`;
    return new Promise<CommandResult>(resolve => {
      const timer = setTimeout(() => settle({ ok: false, error: "bridge", message: "The computer bridge didn't answer in time." }), timeoutMs);
      const settle = (result: CommandResult) => { clearTimeout(timer); this.pending.delete(id); resolve(result); };
      this.pending.set(id, settle);
      bridge.send(JSON.stringify({ ...args, type: "command", id, op }));
    });
  }

  /** 0 when the bridge may connect, else the HTTP status to refuse it with. */
  admit(request: Request, address: string | undefined) {
    if (!address || !loopback.has(address)) return 403;
    const header = request.headers.get("authorization") ?? "";
    const given = /^Bearer [a-f0-9]{64}$/.test(header) ? Buffer.from(header.slice(7), "hex") : Buffer.alloc(0);
    if (given.length !== this.secret.length || !timingSafeEqual(given, this.secret)) return 401;
    return this.bridge ? 409 : 0;
  }

  opened(socket: ServerWebSocket<BridgeSocket>) {
    if (this.bridge) { socket.close(4409, "Another bridge is connected"); return; }
    this.bridge = socket;
    this.sent = { capture: "", sessions: "", enabled: "" };
    this.host.logs.info("computer", "bridge connected");
    this.sync();
  }

  closed(socket: ServerWebSocket<BridgeSocket>) {
    if (this.bridge !== socket) return;
    this.bridge = null;
    this.state = { display: null, screen: false, accessibility: false, locked: false };
    this.lastFrame = null;
    this.latest = null;
    for (const settle of [...this.pending.values()]) settle({ ok: false, error: "bridge", message: "The computer bridge disconnected." });
    this.host.logs.info("computer", "bridge disconnected");
    this.broadcast();
  }

  message(socket: ServerWebSocket<BridgeSocket>, message: string | Buffer) {
    if (this.bridge !== socket) return;
    if (typeof message !== "string") { this.frame(new Uint8Array(message)); return; }
    let value: unknown;
    try { value = JSON.parse(message); } catch { return; }
    if (!isObject(value)) return;
    if (value.type === "hello" || value.type === "status") {
      const display = isObject(value.display) && finite(value.display.width) && finite(value.display.height) && value.display.width > 0 && value.display.height > 0
        ? { width: Math.round(value.display.width), height: Math.round(value.display.height) } : null;
      this.state = { display, screen: value.screen === true, accessibility: value.accessibility === true, locked: value.locked === true };
      this.broadcast();
      this.sync();
    } else if (value.type === "stop") {
      this.host.logs.info("computer", "remote sessions stopped at the Host computer");
      this.endAll("stopped");
    } else if (value.type === "result" && typeof value.id === "string") {
      this.pending.get(value.id)?.(value.ok === true ? { ok: true, data: value.data ?? null }
        : { ok: false, error: typeof value.error === "string" && value.error ? value.error : "failed", ...(typeof value.message === "string" ? { message: value.message } : {}) });
    }
  }

  status(device: DeviceInfo) {
    return { name: this.host.hostID, enabled: this.enabled, bridge: !!this.bridge, screen: this.state.screen, accessibility: this.state.accessibility, locked: this.state.locked,
      display: this.state.display, local: device.id === localDeviceID,
      sessions: [...this.viewers.values()].map(viewer => ({ device: viewer.device.name, since: new Date(viewer.since).toISOString(), you: viewer.device.id === device.id })) };
  }

  async route(request: Request, url: URL, parts: string[], device: DeviceInfo) {
    const [action, sub, ...rest] = parts;
    if (rest.length) throw new HTTPError(404, "Not found");
    if (!action && request.method === "GET") return json(this.status(device));
    if (action === "remote" && !sub && request.method === "PUT") {
      if (device.id !== localDeviceID) throw new HTTPError(403, "Turn remote control on or off at the Host computer.");
      const body = await payload<{ enabled?: unknown }>(request);
      if (typeof body.enabled !== "boolean") throw new HTTPError(400, "Send whether remote control is on.");
      await this.host.updateSettings({ remoteControl: body.enabled });
      this.host.logs.info("computer", `remote control turned ${body.enabled ? "on" : "off"}`);
      if (!body.enabled) this.endAll("off");
      this.broadcast();
      this.sync();
      return json(this.status(device));
    }
    if (action === "permissions" && !sub && request.method === "POST") {
      if (device.id !== localDeviceID) throw new HTTPError(403, "Allow the permissions at the Host computer.");
      if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on this computer.");
      this.bridge.send(JSON.stringify({ type: "permissions" }));
      return json({ requested: true }, { status: 202 });
    }
    if (action === "screen" && sub === "stream" && request.method === "GET") return this.stream(request, url, device);
    if (action === "screen" && sub === "input" && request.method === "POST") return await this.input(request, device);
    throw new HTTPError(404, "Not found");
  }

  private ready() {
    if (!this.enabled) throw new HTTPError(409, "Remote control is off. Turn it on at the Host computer.");
    if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on the Host computer.");
    if (!this.state.screen) throw new HTTPError(409, "Allow Screen Recording for OpenOx on the Host computer.");
  }

  private stream(request: Request, url: URL, device: DeviceInfo) {
    this.ready();
    const width = clamp(Math.round(Number(url.searchParams.get("width")) || 1280), 320, 3840), height = clamp(Math.round(Number(url.searchParams.get("height")) || 800), 240, 2400);
    let latest: Frame | undefined, wake: (() => void) | undefined, stopped = false, ending: EndReason | undefined;
    const notices: { event: string; data: unknown }[] = [];
    const viewer: Viewer = { id: crypto.randomUUID(), device, token: requestToken(request, this.host.browserCookieName), since: Date.now(), width, height,
      touch: { pending: null, dragging: false, last: null, pair: null },
      frame: frame => { latest = frame; wake?.(); },
      notice: (event, data) => { notices.push({ event, data }); wake?.(); },
      end: reason => { ending ??= reason; wake?.(); } };
    const finish = () => {
      if (stopped) return;
      stopped = true;
      request.signal.removeEventListener("abort", finish);
      if (this.viewers.delete(viewer.id)) {
        this.host.logs.info("computer", `remote session ended device=${device.id} reason=${ending ?? "closed"}`);
        this.sync();
      }
      wake?.();
    };
    request.signal.addEventListener("abort", finish, { once: true });
    this.viewers.set(viewer.id, viewer);
    this.host.logs.info("computer", `remote session started device=${device.id}`);
    this.sync();
    if (this.latest) viewer.frame(this.latest);
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) =>
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        controller.enqueue(encoder.encode("retry: 2000\n\n"));
        send(controller, "status", this.status(device));
      },
      pull: async controller => {
        if (!latest && !notices.length && !ending && !stopped) await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 15_000);
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = undefined;
        if (stopped) { try { controller.close(); } catch {} return; }
        for (const notice of notices.splice(0)) send(controller, notice.event, notice.data);
        if (ending) { send(controller, "end", { reason: ending }); finish(); try { controller.close(); } catch {} return; }
        if (latest) { const frame = latest; latest = undefined; send(controller, "frame", frame); return; }
        controller.enqueue(encoder.encode(": keep-alive\n\n"));
      },
      cancel: () => finish(),
    }, { highWaterMark: 1 });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  private async input(request: Request, device: DeviceInfo) {
    const body = await payload<Record<string, unknown>>(request);
    const viewer = [...this.viewers.values()].filter(item => item.device.id === device.id).at(-1);
    if (!viewer || !this.bridge || !this.enabled) throw new HTTPError(409, "Open the Desktop page to control this computer.");
    if (!this.state.accessibility) throw new HTTPError(409, "Allow Accessibility for OpenOx on the Host computer.");
    for (const event of this.translate(viewer, body)) this.bridge.send(JSON.stringify({ type: "input", event }));
    return json({ ok: true });
  }

  /** The viewer's input in the browser viewer's shapes, as mouse, scroll, text and key events in 0–1 screen coordinates. */
  private translate(viewer: Viewer, body: Record<string, unknown>): DesktopInput[] {
    const display = this.state.display, frame = this.lastFrame;
    const scale = display && frame && frame.width > 0 ? display.width / frame.width : 1;
    const mouse = (kind: "move" | "down" | "up", point: Point, button: "none" | "left" | "right" = "none", clicks = 0): DesktopInput =>
      ({ type: "mouse", kind, x: point.x, y: point.y, button, clicks, modifiers: 0 });
    const click = (point: Point, button: "left" | "right"): DesktopInput[] => [mouse("move", point), mouse("down", point, button, 1), mouse("up", point, button, 1)];
    switch (body.type) {
      case "mouse": {
        const kinds = { move: "move", down: "down", up: "up", cancel: "up" } as const;
        const kind = kinds[body.kind as keyof typeof kinds];
        if (kind && unit(body.x) && unit(body.y) && ["none", "left", "middle", "right"].includes(body.button as string)
          && Number.isInteger(body.clicks) && (body.clicks as number) >= 0 && (body.clicks as number) <= 3
          && Number.isInteger(body.modifiers) && (body.modifiers as number) >= 0 && (body.modifiers as number) <= 15)
          return [{ type: "mouse", kind, x: body.x, y: body.y, button: body.button as "none" | "left" | "middle" | "right", clicks: body.clicks as number, modifiers: body.modifiers as number }];
        break;
      }
      case "tap": if (unit(body.x) && unit(body.y)) return click({ x: body.x, y: body.y }, "left"); break;
      case "scroll":
        if (unit(body.x) && unit(body.y) && finite(body.deltaX) && finite(body.deltaY))
          return [{ type: "scroll", x: body.x, y: body.y, deltaX: Math.round(clamp(body.deltaX * scale, -5_000, 5_000)), deltaY: Math.round(clamp(body.deltaY * scale, -5_000, 5_000)) }];
        break;
      case "text": if (typeof body.text === "string" && body.text && body.text.length <= 4_000) return [{ type: "text", text: body.text }]; break;
      case "key": if (typeof body.key === "string" && isDesktopKey(body.key)) return [{ type: "key", key: body.key }]; break;
      case "touch": {
        const events = Array.isArray(body.events) ? body.events : [];
        const valid = events.length > 0 && events.length <= 240 && events.every(event => isObject(event) && ["start", "move", "end", "cancel"].includes(event.kind as string)
          && finite(event.at) && Array.isArray(event.points) && event.points.length <= 10 && event.points.every(point => isObject(point) && unit(point.x) && unit(point.y)));
        if (!valid) break;
        const out: DesktopInput[] = [], touch = viewer.touch, height = display?.height ?? frame?.height ?? 800, width = display?.width ?? frame?.width ?? 1280;
        for (const event of events as { kind: string; at: number; points: Point[] }[]) {
          const points = event.points;
          if (points.length >= 2) {
            // Two fingers scroll: the gesture is not a click or drag any more.
            if (touch.dragging && touch.last) out.push(mouse("up", touch.last, "left", 1));
            touch.pending = null; touch.dragging = false;
            const center = { x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length };
            if (touch.pair && event.kind === "move") out.push({ type: "scroll", x: center.x, y: center.y,
              deltaX: Math.round(clamp((touch.pair.x - center.x) * width, -5_000, 5_000)), deltaY: Math.round(clamp((touch.pair.y - center.y) * height, -5_000, 5_000)) });
            touch.pair = event.kind === "end" || event.kind === "cancel" ? null : center;
            continue;
          }
          const point = points[0];
          if (event.kind === "start" && point && !touch.pair) { touch.pending = { ...point, at: event.at }; touch.dragging = false; touch.last = point; continue; }
          if (event.kind === "move" && point) {
            if (touch.pending && Math.hypot(point.x - touch.pending.x, point.y - touch.pending.y) > dragStart) {
              out.push(mouse("move", touch.pending), mouse("down", touch.pending, "left", 1));
              touch.pending = null; touch.dragging = true;
            }
            if (touch.dragging) out.push(mouse("move", point, "left"));
            touch.last = point;
            continue;
          }
          if (event.kind === "end" || event.kind === "cancel") {
            if (touch.pending && event.kind === "end") out.push(...click(touch.pending, event.at - touch.pending.at >= holdForRightClick ? "right" : "left"));
            else if (touch.dragging && touch.last) out.push(mouse("up", touch.last, "left", 1));
            if (!points.length) { touch.pending = null; touch.dragging = false; touch.pair = null; }
            else { touch.pending = null; touch.dragging = false; }
          }
        }
        return out;
      }
    }
    throw new HTTPError(400, "Unsupported desktop input");
  }

  private frame(bytes: Uint8Array) {
    if (!this.viewers.size || bytes.length > 8 * 1024 * 1024) return;
    const size = jpegSize(bytes);
    if (!size) return;
    this.lastFrame = size;
    const frame = this.latest = { data: Buffer.from(bytes).toString("base64"), ...size };
    for (const viewer of this.viewers.values()) viewer.frame(frame);
  }

  private endAll(reason: EndReason) {
    for (const viewer of [...this.viewers.values()]) viewer.end(reason);
  }

  private async recheck() {
    for (const viewer of [...this.viewers.values()]) {
      if (!await this.host.devices.authenticate(viewer.token).catch(() => null)) viewer.end("revoked");
    }
  }

  /** Viewers hear about the bridge, lock and permission state; the bridge hears what to capture and who is watching. */
  private broadcast() {
    for (const viewer of this.viewers.values()) viewer.notice("status", this.status(viewer.device));
    if (!this.bridge) this.endAll("bridge");
  }

  private sync() {
    if (!this.bridge) return;
    const viewers = [...this.viewers.values()];
    const capturing = this.enabled && this.state.screen && !this.state.locked && viewers.length > 0;
    if (!capturing) this.latest = null;
    const capture = JSON.stringify(capturing ? { type: "capture", on: true, maxWidth: clamp(Math.max(...viewers.map(item => item.width)), 320, 1920),
      maxHeight: clamp(Math.max(...viewers.map(item => item.height)), 240, 1200), fps: 10 } : { type: "capture", on: false });
    const sessions = JSON.stringify({ type: "sessions", devices: [...new Set(viewers.map(item => item.device.name))] });
    const enabled = JSON.stringify({ type: "enabled", on: this.enabled });
    for (const [key, value] of [["enabled", enabled], ["capture", capture], ["sessions", sessions]] as const) {
      if (this.sent[key] !== value) { this.sent[key] = value; this.bridge.send(value); }
    }
  }
}

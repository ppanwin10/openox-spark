import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { encryptedTransport, localDeviceID, requestChannels, requestToken, sameOrigin, type DeviceInfo } from "./auth";
import { awayMs, computerOrderEnabled, lockRetryMs, lockUnusedMs, lockWaitMs, nativeAppsEnabled, nativeWatchGuideEnabled, nativeWatchTalkEnabled, quickUnlockEnabled, talkGuideEnabled, webWatchTalkEnabled } from "./config";
import { alwaysOnEnabled, appShellEnabled, computerTakeOverEnabled, computerUseEnabled, followThroughEnabled, macUnlockEnabled, unlockRecordEnabled, remoteControlEnabled, type AppPolicy, type AppRule } from "./config";
import type { UnlockedFor, UnlockEnd } from "./unlocks";
import type { Theirs } from "./vm/looks";
import type { Host, HostPower } from "./host";
import { HTTPError, json, payload } from "./http";

/** Decisions 0049 and 0052: remote control of every display of the Host computer, and the agent's computer use, through the OpenOx Mac app's computer bridge. */

export type BridgeSocket = { kind: "bridge" };
type Size = { width: number; height: number };
/** One of the Host computer's displays, in global points with a top-left origin. */
type Display = Size & { id: number; name: string; x: number; y: number; main: boolean };
/** A JPEG; `display` is absent from a bridge that reports no displays. */
type Frame = Size & { data: string; display?: number; stamp?: string };
type GuideFrame = { display: number; stamp: string; epoch: number };
type Guide = GuideFrame & { reference: string; task: AgentTask; expires: number; timer: ReturnType<typeof setTimeout>;
  resolve(label: string): Promise<(Point & Size) | undefined> };
type EndReason = "stopped" | "off" | "revoked" | "bridge";
type Point = { x: number; y: number };
export type DesktopInput =
  | { type: "mouse"; kind: "move" | "down" | "up"; x: number; y: number; button: "none" | "left" | "middle" | "right"; clicks: number; modifiers: number; display?: number }
  | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number; display?: number }
  | { type: "text"; text: string }
  | { type: "key"; key: string }
  | { type: "modifiers"; held: Modifier[] };
/** Decision 0055: the modifier keys a viewer holds down, as on a keyboard; the bridge presses and releases the real keys. */
type Modifier = "Meta" | "Control" | "Alt" | "Shift";
type Touch = { pending: (Point & { at: number }) | null; dragging: boolean; last: Point | null; pair: Point | null; display: number | undefined };
export type CommandResult = { ok: true; data: unknown } | { ok: false; error: string; message?: string };
/** Decision 0080: what the Mac app measures about staying on. */
export type Readings = { laptop: boolean; onPower: boolean; lid: "open" | "closed" | null; externalDisplays: number;
  loginItem: "enabled" | "requiresApproval" | "notRegistered" | "notFound"; autoStart: boolean; keepAwakeHeld: boolean };
export type ReadinessRow = { id: "login" | "power" | "awake" | "lid" | "away"; ok: boolean; approval?: true };
/** The label is the first that applies: Not checked, Pauses when your Mac sleeps, Won't start again after a restart, Always on. */
export type Readiness = { computer: string; kind: "laptop" | "desktop" | null; label: "notChecked" | "pauses" | "wontRestart" | "alwaysOn";
  reason?: "battery" | "keepAwakeOff" | "keepAwakeNotHeld" | "lid" | "approval" | "loginItem" | "autoStart"; rows: ReadinessRow[]; keepAwake: boolean;
  lastSleep?: NonNullable<HostPower["lastSleep"]> };
const loginItems = ["enabled", "requiresApproval", "notRegistered", "notFound"] as const;
export function readingsOf(value: Record<string, unknown>): Readings | null {
  const loginItem = loginItems.find(item => item === value.loginItem), displays = value.externalDisplays;
  if (typeof value.laptop !== "boolean" || typeof value.onPower !== "boolean" || !(value.lid === null || value.lid === "open" || value.lid === "closed")
    || typeof displays !== "number" || !Number.isSafeInteger(displays) || displays < 0 || displays > 32 || !loginItem
    || typeof value.autoStart !== "boolean" || typeof value.keepAwakeHeld !== "boolean") return null;
  return { laptop: value.laptop, onPower: value.onPower, lid: value.lid, externalDisplays: displays, loginItem, autoStart: value.autoStart, keepAwakeHeld: value.keepAwakeHeld };
}
/** Decision 0080: "Always on" only when every check passes, as measured; being reachable away from home never changes the label. */
export function readinessOf(computer: string, readings: Readings | null, keepAwake: boolean, away: boolean, lastSleep?: HostPower["lastSleep"]): Readiness {
  if (!readings) return { computer, kind: null, label: "notChecked", rows: [], keepAwake };
  const login = readings.loginItem === "enabled" && readings.autoStart, held = !readings.onPower || readings.keepAwakeHeld;
  const lid = readings.lid !== "closed" || readings.externalDisplays > 0;
  const rows: ReadinessRow[] = [
    { id: "login", ok: login, ...readings.loginItem === "requiresApproval" ? { approval: true as const } : {} },
    ...readings.laptop ? [{ id: "power" as const, ok: readings.onPower }] : [],
    { id: "awake", ok: keepAwake && held },
    ...readings.laptop ? [{ id: "lid" as const, ok: lid }] : [],
    { id: "away", ok: away },
  ];
  const reason: Readiness["reason"] = readings.laptop && !readings.onPower ? "battery" : !keepAwake ? "keepAwakeOff" : !held ? "keepAwakeNotHeld"
    : readings.laptop && !lid ? "lid" : readings.loginItem === "requiresApproval" ? "approval" : readings.loginItem !== "enabled" ? "loginItem"
    : !readings.autoStart ? "autoStart" : undefined;
  const label = reason === undefined ? "alwaysOn" : ["approval", "loginItem", "autoStart"].includes(reason) ? "wontRestart" : "pauses";
  return { computer, kind: readings.laptop ? "laptop" : "desktop", label, ...reason ? { reason } : {}, rows, keepAwake, ...lastSleep ? { lastSleep } : {} };
}
/** A preview is the Host computer's own view of its screens: no session, no input, about a frame a second. */
const boundViewerEnabled = () => nativeAppsEnabled() && appShellEnabled() && remoteControlEnabled() && computerUseEnabled();
type Viewer = { id: string; device: DeviceInfo; token: string | undefined; since: number; width: number; height: number; preview: boolean; touch: Touch; control: boolean;
  binding?: string; speechBinding?: string; discardFrames?(): void; handoff?: { pause: AgentState; reference: string };
  phoneControl?: boolean; unlockReference?: string;
  held: Modifier[];
  /** Decision 0092: the Host ended this device's control (handed back): until it asks for control again, input still on its way takes nothing. */
  handedBack?: boolean;
  frame(frame: Frame): void; notice(event: string, data: unknown): void; end(reason: EndReason): void };
/** `device` (decision 0092): the device that took control, still named once it has let go. `locked` (decision 0306): OpenOx had it unlocked, and has locked it for whoever touched it. */
/** How soon work beside a chat looks again whether the request it waits for is done. */
export const servingRetryMs = 3_000;
type AgentState = { kind: "working" } | { kind: "paused"; by: "local" | "control"; device?: string; locked?: true } | { kind: "stopped"; by: "mac" | "off" | "person" };
/** `home` (decision 0307): the chat that a hidden one works for, which is where its steps lead. */
export type ChatLabel = { chat: string; mainChat: boolean; home?: number };
export interface AgentTask extends ChatLabel { readonly conversation: number; readonly stopped: AbortSignal; state: AgentState; asking: number; quietUntil: number;
  /** Decision 0306: when the agent last began or went on with a step here, since when the person has been asked something, and whether that card goes by itself in a minute and needs the screen as it is. */ usedAt: number; askedAt?: number; brief?: boolean;
  /** Decision 0306: the person has had the card about the Mac that was locked under the agent's hands. */ told?: boolean;
  /** Decision 0092: the card the agent waits on while the person has the computer, and the answer that hands it back. */ waitingCard?: { id: string; answer: string };
  /** Decision 0092: handed back before its card came: its next step says paused, so it looks again first. */ handedBack?: boolean;
  /** Decision 0092: when its card, left waiting on its own (0076), was answered: the turn the answer starts goes on with this task. */ resuming?: number }
type AgentApp = { name: string; bundleID: string };
type AgentAction = { at: string; conversation: number; chat: string; mainChat?: true; app: AgentApp | null; action: string };
const labelOf = (task: ChatLabel) => ({ chat: task.chat, ...task.mainChat ? { mainChat: true as const } : {} });
/** Decision 0092: a mouse button or a touch let go takes nothing (it may arrive after control ended), as a release of every modifier already doesn't. */
const releaseOnly = (body: Record<string, unknown>) => body.type === "mouse" ? body.kind === "up" || body.kind === "cancel"
  : body.type === "touch" && Array.isArray(body.events) && body.events.every(event => isObject(event) && (event.kind === "end" || event.kind === "cancel"));
/** Decision 0092: what the agent waits for while paused: a device in control, or someone at the Host computer itself. */
const waitingOf = (task: AgentTask) => computerTakeOverEnabled() && task.state.kind === "paused" ? { by: task.state.by, ...task.state.locked ? { touched: true as const } : {} } : {};

const encoder = new TextEncoder();
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const unit = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown", "Space"]);
const keyModifiers = new Set(["ControlOrMeta", "Control", "Alt", "Shift"]);
const heldModifiers: ReadonlySet<string> = new Set<Modifier>(["Meta", "Control", "Alt", "Shift"]);
/** A viewer's held modifier keys: at most the four, each once, in a stable order. */
function heldOf(value: unknown) {
  if (!Array.isArray(value) || value.length > 4 || !value.every(item => typeof item === "string" && heldModifiers.has(item))) return null;
  return [...new Set(value as Modifier[])].sort();
}
const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const holdForRightClick = 600, dragStart = 0.012, previewInterval = 1_000;
/** Decision 0058: how long after the agent's task the Mac waits before OpenOx locks it again, so the next step of the same work needn't unlock it again. */
const relockGrace = 2_000;
/** `already`: someone else unlocked it first; `failed`: it didn't unlock this time; `rejected`: the saved password no longer works;
 * `controlled`: a device took control meanwhile, so it's locked again. */
type UnlockOutcome = "unlocked" | "already" | "failed" | "rejected" | "controlled" | "unavailable";
/** Decision 0059: a paired device unlocking the Mac with a password typed there. `wrong`: not the account's password (nothing typed);
 * `limited`: too many wrong ones in a row; `failed`: typed, but the Mac didn't unlock. */
type DeviceUnlock = "unlocked" | "already" | "wrong" | "limited" | "failed" | "unavailable";
const appRules: ReadonlySet<string> = new Set<AppRule>(["allow", "ask", "block"]);
const bundleID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/;

function appPolicy(value: unknown): AppPolicy | null {
  if (!isObject(value) || (value.mode !== "all" && value.mode !== "allowlist") || !isObject(value.rules)) return null;
  const rules = Object.entries(value.rules);
  if (rules.length > 500 || !rules.every(([id, rule]) => bundleID.test(id) && typeof rule === "string" && appRules.has(rule))) return null;
  return { mode: value.mode, rules: Object.fromEntries(rules) as Record<string, AppRule> };
}

/** Keys a viewer may send: special keys, letters, digits, punctuation and F1–F12, with Command/Control/Option/Shift. */
export function isDesktopKey(key: string) {
  const parts = key.split("+"), base = parts.pop()!;
  if (parts.length > 4 || new Set(parts).size !== parts.length || !parts.every(part => keyModifiers.has(part))) return false;
  return specialKeys.has(base) || /^[a-z0-9]$/.test(base) || /^F([1-9]|1[0-2])$/.test(base) || /^[-=[\];',./`\\]$/.test(base);
}

/** The displays a bridge reports: at most 16, each with a unique 32-bit ID and a size. */
function displaysOf(value: unknown): Display[] {
  const displays: Display[] = [];
  for (const item of Array.isArray(value) ? value.slice(0, 16) : []) {
    if (!isObject(item) || !Number.isInteger(item.id) || (item.id as number) < 0 || (item.id as number) > 0xffff_ffff || displays.some(display => display.id === item.id)
      || !finite(item.x) || !finite(item.y) || !finite(item.width) || !finite(item.height) || item.width < 1 || item.height < 1) continue;
    displays.push({ id: item.id as number, name: typeof item.name === "string" ? item.name.slice(0, 120) : "", x: Math.round(item.x), y: Math.round(item.y),
      width: Math.round(item.width), height: Math.round(item.height), main: item.main === true });
  }
  return displays;
}

function arrangement(displays: Display[]) {
  const left = Math.min(...displays.map(item => item.x)), top = Math.min(...displays.map(item => item.y));
  return { width: Math.max(...displays.map(item => item.x + item.width)) - left, height: Math.max(...displays.map(item => item.y + item.height)) - top };
}

/** Passes on each display's newest frame at most once per interval. */
function throttled(deliver: (frame: Frame) => void, interval: number) {
  const slots = new Map<number | undefined, { at: number; next?: Frame; timer?: ReturnType<typeof setTimeout> }>();
  const release = (slot: { at: number; next?: Frame; timer?: ReturnType<typeof setTimeout> }) => {
    slot.timer = undefined;
    if (!slot.next) return;
    deliver(slot.next);
    slot.next = undefined;
    slot.at = Date.now();
  };
  return {
    push(frame: Frame) {
      const slot = slots.get(frame.display) ?? { at: -Infinity };
      slots.set(frame.display, slot);
      slot.next = frame;
      if (slot.timer) return;
      const wait = slot.at + interval - Date.now();
      if (wait <= 0) release(slot); else slot.timer = setTimeout(() => release(slot), wait);
    },
    stop() { for (const slot of slots.values()) clearTimeout(slot.timer); },
  };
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
  private state = { display: null as Size | null, displays: [] as Display[], screen: false, accessibility: false, locked: false, unlockSaved: false };
  /** Decision 0070: when the bridge was last asked to wake a locked Mac's display for its viewers. */
  private woken = 0;
  /** Decision 0064: the Mac's own word on sleeping and waking (from the Mac app), passed on to devices; it outlives the bridge, which goes with the sleep. */
  private power: HostPower | null = null;
  /** Decision 0080: the Mac app's last readings, while its bridge is connected. */
  private readings: Readings | null = null;
  /** Decision 0080: requests to change Open at Login, waiting for the Mac app's next readings (true), or for its bridge to go (false). */
  private readonly readingsAnswers = new Set<(answered: boolean) => void>();
  /** Decision 0058: OpenOx unlocked the Mac, so it locks it again once nothing of the agent's needs it. */
  private unlockedByOx = false;
  private relockTimer?: ReturnType<typeof setTimeout>;
  private relockTries = 0;
  /** Decision 0306: the Mac app locks the Mac by itself for whoever touches it while OpenOx has it open. */
  private guards = false;
  /** Decision 0306: the chat it was last unlocked for or used by, for what the person has to hear about it. */
  private openedFor?: number;
  /** Someone has touched it since, for the record (decision 0309). */
  private touched = false;
  /** Decision 0306: it has to be locked whatever the agent is doing there: someone touched it, or a device took control. */
  private mustLock = false;
  /** Decision 0306: after a lock that failed: when it is tried again, and whether the person has heard of it. */
  private relockAt = 0;
  private saidOpen = false;
  /** Steps deciding whether to unlock and about to start their task: no relock meanwhile. */
  private claims = 0;
  /** A lock sent to the Mac app and not yet confirmed. */
  private locking?: Promise<void>;
  /** Wrong Mac passwords in a row, and until when no more are checked. */
  private passwordFailures = { count: 0, until: 0 };
  private passwordChecks: Promise<unknown> = Promise.resolve();
  private readonly viewers = new Map<string, Viewer>();
  private readonly frameSizes = new Map<number | undefined, Size>();
  /** Each display's newest frame, for a viewer that joins while nothing on the screen changes (the bridge sends frames only on change). */
  private readonly latest = new Map<number | undefined, Frame>();
  private guide?: Guide;
  private sent = { capture: "", sessions: "", enabled: "", agent: "", held: "", awake: "", keepAwake: "" };
  /** Decision 0057: a follow-through that uses this Mac is waiting, so the Mac app keeps the display awake. */
  private awake = false;
  private readonly desktopListeners = new Set<() => void>();
  private readonly pending = new Map<string, (result: CommandResult) => void>();
  private commands = 0;
  private task: (AgentTask & { readonly stop: AbortController }) | null = null;
  private readonly stoppedChats = new Map<number, AgentTask>();
  private readonly actions: AgentAction[] = [];
  private watching?: ReturnType<typeof setInterval>;
  private announcing?: ReturnType<typeof setTimeout>;

  private constructor(host: Host, secret: Buffer) {
    this.host = host;
    this.secret = secret;
    host.subscribe(event => {
      if (event.type === "devices") void this.recheck();
      if (event.type === "settings") this.desktopChanged();
    });
  }

  /** Called when the Mac becomes usable or unusable for the agent: locked, the bridge, a permission or the switch. */
  watchDesktop(listener: () => void) {
    this.desktopListeners.add(listener);
    return () => { this.desktopListeners.delete(listener); };
  }

  keepAwake(on: boolean) {
    if (this.awake === on) return;
    this.awake = on;
    this.host.logs.info("computer", `keep awake ${on ? "on" : "off"}`);
    this.sync();
  }

  /** Decision 0058: the Mac app types the saved password at the lock screen; this waits for the Mac to report it unlocked.
   * One at a time: two chats needing the Mac share the same attempt, so their keystrokes never mix. */
  private unlocking?: Promise<UnlockOutcome>;
  private phoneUnlocking = false;
  private confirmedUnlocked = false;
  unlock(chat?: number, asked = false, what?: UnlockedFor) {
    this.unlocking ??= this.atLockScreen(() => this.unlockOnce("agent", chat, asked, what)).finally(() => { this.unlocking = undefined; });
    return this.unlocking;
  }
  /** Decision 0059: the saved password and a device's are typed at the lock screen one at a time, so their keys never mix. */
  private typing: Promise<unknown> = Promise.resolve();
  private atLockScreen<T>(work: () => Promise<T>): Promise<T> {
    const next = this.typing.then(work, work);
    this.typing = next.catch(() => {});
    return next;
  }
  private async unlockOnce(owner: "agent" | "person", chat?: number, asked = false, what?: UnlockedFor): Promise<UnlockOutcome> {
    if (!this.state.locked) return "already";
    // Decision 0070: with the app shell, the Mac app waits for the lock screen, clears its field and tries twice, which can take longer.
    // Decision 0306: `guarded`: the Mac app locks it for whoever touches it. One the person asked for is theirs.
    const result = await this.command("unlock", { ...appShellEnabled() ? { careful: true } : {}, ...this.guards && owner === "agent" && !asked ? { guarded: true } : {} }, appShellEnabled() ? 30_000 : 20_000);
    // Someone unlocked it (Touch ID, a Watch or the password) before or while the Mac app typed, and it stopped typing at once: theirs, not OpenOx's.
    const theirs = !result.ok && result.error === "already_unlocked";
    if (!result.ok && !theirs) {
      this.host.logs.info("computer", `unlock error=${result.error}`);
      // The saved password isn't the account's anymore (changed since), or none is saved; a miss this time keeps it.
      return result.error === "wrong_password" || result.error === "no_password" ? "rejected" : result.error === "not_unlocked" ? "failed" : "unavailable";
    }
    // The Mac app's status follows its reply.
    for (let tries = 0; tries < 50 && this.state.locked; tries++) await Bun.sleep(100);
    if (this.state.locked) { this.host.logs.info("computer", "unlock error=still_locked"); return "failed"; }
    if (owner === "person") return this.bridge && this.confirmedUnlocked ? "unlocked" : "unavailable";
    if (theirs) { this.host.logs.info("computer", "unlocked by the person"); return "already"; }
    this.leaveLock();
    this.unlockedByOx = true;
    this.openedFor = chat;
    if (what) this.host.unlocks?.begin(what);
    if (this.task) this.task.usedAt = Date.now();
    this.host.logs.info("computer", "unlocked by OpenOx");
    // A device took control while the Mac app typed: it may not know the password, so the Mac locks again at once, as when control is taken later.
    if ([...this.viewers.values()].some(viewer => viewer.control && viewer.device.id !== localDeviceID)) {
      this.host.logs.info("computer", "locking: a device took control while OpenOx unlocked the Mac");
      this.mustLock = true;
      void this.lockNow(true);
      return "controlled";
    }
    // Decision 0306: whatever becomes of the step that wanted it, it doesn't stay open.
    this.relock(lockWaitMs());
    return "unlocked";
  }

  /** The Mac app checks the password against this Mac's account and keeps it in its Keychain; it never comes back.
   * One check at a time, and after five wrong passwords in a row the next waits (30 seconds, doubling up to 15 minutes), so nobody can guess with it. */
  savePassword(password: string): Promise<"saved" | "wrong" | "limited" | "unavailable"> {
    const next = this.passwordChecks.then(() => this.checkPassword(password));
    this.passwordChecks = next.catch(() => {});
    return next;
  }
  private async checkPassword(password: string): Promise<"saved" | "wrong" | "limited" | "unavailable"> {
    if (this.passwordWait()) return "limited";
    const result = await this.command("unlock_save", { password }, 15_000);
    this.host.logs.info("computer", `unlock password ${result.ok ? "saved" : `not saved error=${result.error}`}`);
    if (result.ok) { this.passwordFailures = { count: 0, until: 0 }; return "saved"; }
    if (result.error !== "wrong_password") return "unavailable";
    this.countWrong();
    return "wrong";
  }
  private countWrong() {
    const count = this.passwordFailures.count + 1;
    this.passwordFailures = { count, until: count >= 5 ? Date.now() + Math.min(30_000 * 2 ** (count - 5), 15 * 60_000) : 0 };
  }
  /** Minutes until another Mac password is checked (0: now). */
  passwordWait() { return Math.max(0, Math.ceil((this.passwordFailures.until - Date.now()) / 60_000)); }

  /** Decision 0059: a paired device unlocks the Mac with the password typed there. The Mac app checks it against the account, types it once
   * and keeps nothing. It's the person's unlock, so OpenOx doesn't lock it again. One check at a time, sharing the limit on wrong passwords. */
  unlockWith(password: string): Promise<DeviceUnlock> {
    const next = this.passwordChecks.then(() => this.atLockScreen(() => this.typeOnce(password)));
    this.passwordChecks = next.catch(() => {});
    return next;
  }
  private async typeOnce(password: string): Promise<DeviceUnlock> {
    if (this.passwordWait()) return "limited";
    if (!this.state.locked) return "already";
    const result = await this.command("unlock_with", { password, ...appShellEnabled() ? { careful: true } : {} }, appShellEnabled() ? 30_000 : 25_000);
    const theirs = !result.ok && result.error === "already_unlocked";
    if (!result.ok && !theirs) {
      this.host.logs.info("computer", `unlock from a device error=${result.error}`);
      if (result.error === "wrong_password") { this.countWrong(); return "wrong"; }
      return result.error === "not_unlocked" ? "failed" : "unavailable";
    }
    if (result.ok) this.passwordFailures = { count: 0, until: 0 };
    for (let tries = 0; tries < 50 && this.state.locked; tries++) await Bun.sleep(100);
    if (this.state.locked) { this.host.logs.info("computer", "unlock from a device error=still_locked"); return "failed"; }
    this.host.logs.info("computer", theirs ? "unlocked by the person" : "unlocked from a device");
    return theirs ? "already" : "unlocked";
  }

  /** Decision 0059: the person asked for the Mac unlocked, so it's theirs: OpenOx doesn't lock it again, nor when they take control from a device. */
  keepUnlocked(what: UnlockedFor) {
    if (!this.unlockedByOx) return;
    this.usedFor(what);
    this.leaveLock("kept");
    this.workedAt = Date.now();
    // Nor does the Mac app when they touch it (decision 0306).
    if (this.guards) void this.command("unlock_keep", {}, 5_000);
    this.host.logs.info("computer", "unlocked for the person: no relock");
  }

  async forgetPassword() {
    const result = await this.command("unlock_forget", {}, 10_000);
    this.host.logs.info("computer", `unlock password ${result.ok ? "forgotten" : `not forgotten error=${result.error}`}`);
    return result.ok;
  }

  /** A step is about to use the Mac: until it releases, OpenOx doesn't lock it again. Releasing re-arms the relock if no task started (the step failed). */
  claim() {
    this.claims++;
    clearTimeout(this.relockTimer);
    // Nor is it left open for one that never comes to use it.
    const late = setTimeout(() => { if (!this.task) void this.lockNow(true); }, lockUnusedMs());
    late.unref?.();
    let released = false;
    /** `wait`: how long it may still stand open. Once released it can be shut sooner. */
    return (wait?: number) => {
      if (!released) this.claims--;
      else if (wait === undefined) return;
      released = true;
      clearTimeout(late);
      // Work beside a chat that has it and only waits on its card doesn't use it.
      if (wait === 0 && this.free && !this.claims) void this.lockNow(true); else this.relock(wait);
    };
  }
  /** Waits for a lock on its way, so a step sees the Mac as it will be. */
  async settled() { await this.locking; }

  /** Once the agent's task is over, lock the Mac again if OpenOx unlocked it, even while a follow-through waits (its next check unlocks it again).
   * A short grace lets the next step of the same work start without a lock in between. The Mac app confirms the lock, and refuses if someone used the Mac since. */
  private relock(delay = relockGrace) {
    clearTimeout(this.relockTimer);
    if (!this.unlockedByOx || this.state.locked || !this.mustLock && (this.task || this.claims)) return;
    this.relockTimer = setTimeout(() => void this.lockNow(this.mustLock), delay);
    this.relockTimer.unref?.();
  }
  /** Nothing of OpenOx's is left to lock: it is locked, or someone else's now. */
  private leaveLock(how?: UnlockEnd) {
    clearTimeout(this.relockTimer);
    if (how) this.host.unlocks?.end(how === "locked" && this.touched ? "touched" : how);
    this.unlockedByOx = this.mustLock = this.saidOpen = this.touched = false;
    this.relockTries = this.relockAt = 0;
  }
  /** Decision 0306: while a task goes on, what OpenOx unlocked isn't left open for nothing: a card may wait for hours, and the agent may be busy elsewhere. The next step there unlocks it again.
   * A device that watches the screen may be there because of the card, so then it stays open as long as for an agent that does nothing there. */
  private lockUnused(task: AgentTask) {
    if (!this.unlockedByOx || this.state.locked || this.locking || this.pending.size || Date.now() < this.relockAt) return;
    task.askedAt = this.host.profile.pendingPrompt(task.conversation) ? task.askedAt ?? Date.now() : undefined;
    const soon = task.askedAt !== undefined && !task.brief && ![...this.viewers.values()].some(viewer => !viewer.preview);
    if (Date.now() < (soon ? Math.max(task.askedAt!, task.usedAt) + lockWaitMs() : task.usedAt + lockUnusedMs())) return;
    this.host.logs.info("computer", `locking: ${soon ? "the person is being asked" : "nothing is done there"} conversation=${task.conversation}`);
    void this.lockNow(true);
  }
  /** `now`: even while a task is running: a device took control, someone touched the Mac, or nothing is done there (decision 0306). */
  private lockNow(now = false) {
    if (!this.locking && this.unlockedByOx && !this.state.locked && (now || !this.task && !this.claims))
      this.locking = this.lockOnce().finally(() => { this.locking = undefined; });
    return this.locking;
  }
  private async lockOnce() {
    this.host.logs.info("computer", "locking again after OpenOx unlocked it");
    const result = await this.command("lock", {}, 8_000);
    // The Mac app's status follows its reply.
    if (result.ok) for (let tries = 0; tries < 50 && !this.state.locked; tries++) await Bun.sleep(100);
    if (!this.unlockedByOx) return;
    if (result.ok || this.state.locked) return this.leaveLock("locked");
    if (result.error === "in_use") { this.leaveLock("theirs"); this.host.logs.info("computer", "no relock: someone is using the Mac"); return; }
    this.host.logs.warning("computer", `relock error=${result.error}`);
    // Decision 0306: once more after a second, after ten, and then every minute until it is locked. Failed for the third time, the person hears of it; a Mac app that is gone may only be starting again, so it gets that minute.
    const wait = ([1, 10][this.relockTries++] ?? 60) * lockRetryMs();
    if (!this.saidOpen && this.relockTries >= (result.error === "bridge" ? 4 : 3) && this.openedFor !== undefined) { this.saidOpen = true; this.host.unlocks?.end("open"); this.warn?.(this.openedFor, "stillOpen"); }
    this.relockAt = Date.now() + wait;
    this.relock(wait);
  }
  /** Decision 0306: what the person hears in that chat: someone touched the Mac while OpenOx had it open, or it doesn't lock. The computer-use module says it. */
  warn?: (chat: number, what: "touched" | "stillOpen") => void;

  private desktopChanged() {
    for (const listener of this.desktopListeners) {
      try { listener(); } catch (error) { this.host.logs.warning("computer", String(error)); }
    }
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

  get agentEnabled() { return computerUseEnabled() && this.host.settings.computerUse === true; }

  get agentTask(): AgentTask | null { return this.task; }
  /** Decision 0309: whether work beside the chats may unlock this Mac by itself. */
  get unlocksAlone() { return !unlockRecordEnabled() || this.host.settings.unlockAlone !== false; }
  /** A device shows this Mac's lock screen, so the person may be about to use it. */
  get lockWatched() { return unlockRecordEnabled() && this.state.locked && [...this.viewers.values()].some(viewer => !viewer.preview); }
  /** What was used there while OpenOx had it open, and for what. `what`: only if that is what it is open for. */
  usedOpen(app: AgentApp | null, window?: string, what?: UnlockedFor) { if (this.unlockedByOx && app) this.host.unlocks?.saw(app.name, window, what); }
  /** When something other than a look last had the computer. */
  workedAt = 0;
  /** OpenOx has it open, and nobody has touched it since. */
  get standsOpen() { return this.unlockedByOx && !this.mustLock; }
  /** OpenOx has it open, or is about to. */
  get openByOx() { return this.unlockedByOx || !!this.unlocking; }
  chatMoved(from: number, to: number) { this.host.unlocks?.moved(from, to); }
  /** The record as the person reads it: a chat goes by the name it has now, and one they have deleted by none. */
  private async unlockRecord() {
    const names = new Map<number, Promise<string | undefined>>(), nameOf = (chat: number) => { const known = names.get(chat) ?? this.host.profile.summary(chat).then(found => found.title, () => undefined); names.set(chat, known); return known; };
    return await Promise.all(this.host.unlocks!.list().map(async ({ chat, ...entry }) => { if (chat === undefined) return entry; const name = await nameOf(chat); return name === undefined ? { ...entry, gone: true } : { ...entry, name }; }));
  }
  usedFor(what: UnlockedFor) { if (this.unlockedByOx) this.host.unlocks?.goesOn(what); }
  /** The person unlocked it from a device of theirs. */
  private unlockedFrom(device: DeviceInfo) { this.host.unlocks?.begin({ for: "device", name: device.name }); this.host.unlocks?.end("kept"); }
  guideFrame() {
    const epoch = this.planEpoch;
    if (!talkGuideEnabled() || epoch === undefined || ![...this.viewers.values()].some(viewer => !viewer.preview && !viewer.control)) return;
    const main = this.state.displays.find(display => display.main);
    const frame = main && this.latest.get(main.id);
    if (main && frame?.stamp) return { display: main.id, stamp: frame.stamp, epoch };
  }
  offerGuide(task: AgentTask, frame: GuideFrame, resolve: Guide["resolve"]) {
    if (this.task !== task || frame.epoch !== this.planEpoch || this.guideFrame()?.stamp !== frame.stamp) return;
    const lifetime = 6_000;
    clearTimeout(this.guide?.timer);
    const timer = setTimeout(() => this.clearGuide(), lifetime);
    timer.unref?.();
    this.guide = { ...frame, task, reference: crypto.randomUUID(), expires: performance.now() + lifetime, timer, resolve };
    this.agentChanged();
  }
  private currentGuide(owner: string) {
    const mark = this.guide;
    return mark && mark.expires > performance.now() && mark.epoch === this.planEpoch && this.watchedTask(owner) === mark.task &&
      this.guideFrame()?.stamp === mark.stamp && !this.host.profile.pendingPrompt(mark.task.conversation) ? mark : undefined;
  }
  private clearGuide(announce = true) {
    if (!this.guide) return;
    clearTimeout(this.guide.timer);
    this.guide = undefined;
    if (announce) this.broadcast();
  }
  private talkReference(viewer?: Viewer) {
    return viewer?.binding ?? (viewer?.speechBinding && webWatchTalkEnabled() ? viewer.speechBinding : undefined);
  }

  watchedTask(owner: string, binding?: string) {
    return computerTakeOverEnabled() && this.bridge && this.agentEnabled && this.enabled && !this.state.locked && this.state.screen &&
      this.task?.state.kind === "working" && !this.controllers.length &&
      (binding === undefined || nativeWatchTalkEnabled() && this.confirmedUnlocked && !this.task.asking && !this.host.profile.waitingOnPerson(this.task.conversation)) &&
      [...this.viewers.values()].some(viewer => viewer.device.id === owner && !viewer.preview && !viewer.control &&
        (binding === undefined || this.talkReference(viewer) === binding)) ? this.task : undefined;
  }

  talkBinding(request: Request, device: DeviceInfo) {
    const viewer = this.inputViewer(request, device, "talk");
    if (viewer && !viewer.control) return this.talkReference(viewer);
  }

  private watchTalk(viewer?: Viewer) {
    const binding = this.talkReference(viewer);
    if (!viewer || !binding || !nativeWatchTalkEnabled()) return;
    const chat = this.watchedTask(viewer.device.id, binding)?.conversation;
    if (chat === undefined) return;
    const task = this.host.queueTarget(chat);
    if (task) return { chat, task, ...viewer.speechBinding ? { viewer: binding } : {} };
  }
  private checkedVersion = 0;
  private checkedEpoch = 0;
  private checkedEvents = false;
  get planEvents() { return this.planEpoch !== undefined && this.checkedEvents; }
  get planEpoch() {
    return this.checkedVersion === 1 && this.agentEnabled && this.bridge && this.state.accessibility && this.state.screen && !this.state.locked
      && !this.controllers.length ? this.checkedEpoch : undefined;
  }

  get appPolicy(): AppPolicy { return this.host.settings.computerUseApps ?? { mode: "all", rules: {} }; }

  get controllers() { return [...new Set([...this.viewers.values()].filter(viewer => viewer.control).map(viewer => viewer.device.name))]; }
  /** The conversation whose agent task is using the Mac. */
  get agentConversation() { return this.task?.conversation; }
  private usedApp?: string;
  /** Decision 0308: the app that task has used last; undefined for a chat that doesn't have the computer. */
  atScreen(conversation: number) { return this.task?.conversation === conversation ? this.usedApp ?? "" : undefined; }

  stoppedTask(conversation: number): AgentTask | null { return this.stoppedChats.get(conversation) ?? null; }

  /** Another chat whose work has the computer; work that is over lets go of it first. */
  heldFrom(conversation: number): number | undefined {
    if (this.task && this.task.conversation !== conversation && !this.running(this.task.conversation)) this.endAgent();
    return this.task && this.task.conversation !== conversation ? this.task.conversation : undefined;
  }

  /** `chat`: where the person sees what it does; a quiet look has a conversation of its own. */
  beginAgent(conversation: number, label: ChatLabel, chat = conversation): AgentTask | null {
    const elsewhere = this.heldFrom(conversation) !== undefined;
    if (elsewhere) return null;
    if (this.unlockedByOx) this.openedFor = chat;
    if (this.task) {
      this.task.usedAt = Date.now();
      if (this.task.chat !== label.chat || this.task.mainChat !== label.mainChat || this.task.home !== label.home) {
        Object.assign(this.task, label);
        this.sync();
        this.agentChanged();
      }
      return this.task;
    }
    const stop = new AbortController();
    this.usedApp = undefined;
    clearTimeout(this.relockTimer);
    this.task = { conversation, ...label, stopped: stop.signal, stop, state: { kind: "working" }, asking: 0, quietUntil: 0, usedAt: Date.now() };
    this.watching = setInterval(() => { if (!this.task) return; if (this.running(this.task.conversation)) this.lockUnused(this.task); else this.endAgent(); }, 500);
    this.watching.unref?.();
    this.host.logs.info("computer", `agent started conversation=${conversation}`);
    this.sync();
    this.agentChanged();
    return this.task;
  }

  /** Decision 0308: work beside the chats is over. Its own chat may take a moment to go, which keeps nobody from the computer. */
  over(conversation: number) { if (this.task?.conversation === conversation) this.endAgent(); }

  turnStarted(conversation: number, byPerson: boolean) {
    if (byPerson) this.stoppedChats.delete(conversation);
    if (this.task?.conversation === conversation && !this.running(conversation)) this.endAgent();
  }

  stopAgent(by: "mac" | "off") {
    const task = this.task;
    if (!task) return;
    task.state = { kind: "stopped", by };
    this.host.logs.info("computer", `agent stopped ${by === "mac" ? "at the Mac" : "as computer use was turned off"} conversation=${task.conversation}`);
    // Decision 0098: a stop at the Mac leaves the run to finish on its own, but nothing waiting for the chat starts after it.
    if (by === "mac") this.host.holdQueue(task.conversation);
    this.stoppedChats.delete(task.conversation);
    this.stoppedChats.set(task.conversation, task);
    if (this.stoppedChats.size > 20) this.stoppedChats.delete(this.stoppedChats.keys().next().value!);
    clearInterval(this.watching);
    this.task = null;
    task.stop.abort(by);
    this.clearGuide();
    this.sync();
    this.agentChanged();
    this.relock();
  }

  /** Decision 0093: the apps the agent used here lately, newest first, for the Permissions page. */
  recentApps(): AgentApp[] {
    const seen = new Map<string, AgentApp>();
    for (const item of [...this.actions].reverse()) if (item.app && !seen.has(item.app.bundleID)) seen.set(item.app.bundleID, item.app);
    return [...seen.values()];
  }

  /** Decision 0296: whether a chat's work at the computer is in the background, so it gives way to the person at once. The computer-use module says. */
  background?: (conversation: number) => boolean;
  /** The Mac app can read an app's window without bringing it forward, and says how long ago the person last used the Mac. */
  readsInBackground = false;
  /** Decision 0303: the Mac app checks, at the moment of a key or a click, that a message box holds only what it is told. */
  checksDrafts = false;
  /** Decision 0300: the Mac app finds one window or tab by its name, and whether macOS lets it read Terminal's tabs (`closed`: Terminal isn't open, so macOS doesn't say). */
  readsPlaces = false;
  terminalTabs: "allowed" | "ask" | "denied" | "closed" = "closed";
  /** When a device last let go of the computer: what it did there reaches the Mac as OpenOx's own input. */
  private controlledAt = 0;
  /** Milliseconds since anyone last used the computer, at its keys or from a device in control, OpenOx's own work left out; undefined when the Mac app can't say. */
  async idle(): Promise<number | undefined> {
    if (this.controllers.length) return 0;
    if (!this.readsInBackground) return undefined;
    const result = await this.command("idle", {}, 3_000), data = result.ok && isObject(result.data) ? result.data : {};
    // Someone watching something, or presenting, touches nothing. Nobody watches a Mac that is locked, or that OpenOx has opened.
    return data.watching === true && !(unlockRecordEnabled() && (this.state.locked || this.unlockedByOx)) ? 0 : finite(data.seconds) && data.seconds >= 0 ? Math.min(data.seconds * 1_000, Date.now() - this.controlledAt) : undefined;
  }
  /** Decision 0308: whether anyone has used this app at the computer since then. An older Mac app only says when they used the computer, and a device in control may have been anywhere. */
  async usedSince(app: string, since: number) {
    if (this.controllers.length || this.controlledAt > since) return true;
    const result = await this.command("idle", { app }, 3_000), data = result.ok && isObject(result.data) ? result.data : {}, seconds = finite(data.app) ? data.app : data.seconds;
    return !finite(seconds) || Date.now() - seconds * 1_000 > since;
  }
  /** 0 when nobody has used the computer for long enough, else how long until that may be so. */
  async awayIn(): Promise<number> {
    if (!this.bridge) return 0;
    // Work that has just ended uses it no longer, though its notice may still show for a moment.
    if (this.task && !this.running(this.task.conversation)) this.endAgent();
    if (this.task && !this.free && !this.background?.(this.task.conversation)) return awayMs();
    if (this.serving) return servingRetryMs;
    if (this.lockWatched) return awayMs();
    const idle = await this.idle();
    return idle === undefined ? awayMs() : Math.max(0, awayMs() - idle);
  }
  /** Decision 0308: a request of the person's is being worked on, which comes before what runs beside it. */
  get serving() { return computerOrderEnabled() && this.host.profile.servingPerson().length > 0; }
  /** Decision 0309: what of the person's own keeps work beside the chats from the computer, if anything does. */
  get theirs(): Theirs | undefined { return this.serving ? "works" : computerOrderEnabled() && this.asks && !this.beside?.(this.task!.conversation) ? "asks" : undefined; }
  /** Work that runs beside the chats, whether or not the person has let a step of its go on. */
  beside?: (conversation: number) => boolean;
  /** Whoever has the computer waits for the person's answer, on a card about the computer or about anything else. */
  get asks() { return !!this.task && (this.task.asking > 0 || !!this.host.profile.pendingPrompt(this.task.conversation)); }
  /** Nobody has the computer, or only work beside a chat that waits for an answer. */
  get free() { return !this.task || computerOrderEnabled() && this.asks && this.beside?.(this.task.conversation) === true; }
  /** A key, a click or a look is on its way to the computer. */
  get acting() { return this.pending.size > 0; }
  /** Decision 0308: what runs beside the chats lets go of the computer for what the person has asked for. */
  makeRoom(conversation: number) { if (this.task?.conversation === conversation) this.giveBack(this.task, "agent"); }
  /** Decision 0296: the step under way is cancelled, OpenOx's notice goes and no card asks for the computer. */
  private giveBack(task: AgentTask & { stop: AbortController }, to: "person" | "agent" = "person") {
    task.state = { kind: "stopped", by: "person" };
    this.host.logs.info("computer", `background work gave the computer back conversation=${task.conversation} to=${to}`);
    clearInterval(this.watching);
    this.task = null;
    task.stop.abort(to);
    this.clearGuide();
    this.sync();
    this.agentChanged();
    // Decision 0308: nobody may take it for a while. What OpenOx unlocked doesn't stand open meanwhile.
    if (to === "agent") this.relock();
  }

  recordAgent(conversation: number, app: AgentApp | null, action: string, label?: ChatLabel) {
    const task = label ?? (this.task?.conversation === conversation ? this.task : this.stoppedChats.get(conversation));
    if (!task) return;
    if (app && this.task?.conversation === conversation) this.usedApp = app.name;
    this.actions.push({ at: new Date().toISOString(), conversation: task.home ?? conversation, ...labelOf(task), app: app && { name: app.name, bundleID: app.bundleID }, action });
    if (this.actions.length > 50) this.actions.shift();
    this.agentChanged();
  }

  private running(conversation: number) {
    try {
      // Decision 0076: a card waiting for the person on its own still has the Mac (the step goes on once they answer).
      if (this.host.profile.busy(conversation) || this.host.profile.waitingOnPerson(conversation)) return true;
      if (!computerTakeOverEnabled()) return false;
      // Decision 0092: handed back on such a card, the agent goes on in the turn its answer starts, so the task lasts while that turn waits or runs, and in
      // the moment before it's queued (the step finishing first): devices keep watching it at work, never seeing it done in between.
      const task = this.task?.conversation === conversation ? this.task : undefined;
      if (this.host.answersWaiting(conversation)) { if (task) task.resuming = undefined; return true; }
      return task?.resuming !== undefined && Date.now() - task.resuming < 5_000;
    } catch { return false; }
  }

  private endAgent() {
    clearInterval(this.watching);
    const task = this.task;
    this.task = null;
    this.clearGuide();
    if (task) this.host.logs.info("computer", `agent ended conversation=${task.conversation}`);
    // Decision 0306: it did nothing more there, so no card has said that someone touched the Mac.
    if (task?.state.kind === "paused" && task.state.locked && !task.told && this.openedFor !== undefined) this.warn?.(this.openedFor, "touched");
    this.sync();
    this.agentChanged();
    this.relock();
  }

  /** Decision 0093: goes up whenever the person uses the computer (at the Mac, or a device's control starting or ending): what the agent knew of a
   * terminal's line or the focus may have changed. */
  personEpoch = 0;

  private interrupt(by: "local" | "control", device?: string) {
    this.personEpoch++;
    this.clearGuide();
    // Decision 0306: OpenOx can't tell who touched the Mac it unlocked, so they get the lock screen, at once: the Mac app has begun to lock it. One from before can't, and leaves it to them. A device that takes control has it locked as well: it may not know the password.
    const locks = by === "local" && this.unlockedByOx && this.guards, first = locks && !this.mustLock, task = this.task;
    if (locks) {
      this.host.logs.info("computer", "locking: someone touched a Mac OpenOx unlocked");
      this.mustLock = this.touched = true;
      void this.lockNow(true);
    } else if (by === "local" && this.unlockedByOx) { this.leaveLock("theirs"); this.host.logs.info("computer", "no relock: someone is using the Mac"); }
    // While its card waits nothing is done at the computer, and the card is for them to answer.
    const gives = !!task && !task.asking && this.background?.(task.conversation) === true;
    const pauses = !!task && !gives && task.state.kind === "working" && !task.asking && (locks || Date.now() >= task.quietUntil);
    // The card with which it pauses says so; otherwise the chat does, once, however long someone moves the mouse.
    if (first && !pauses && this.openedFor !== undefined) this.warn?.(this.openedFor, "touched");
    if (gives) return this.giveBack(task);
    if (!pauses) return;
    if (locks) task.told = false;
    task.state = { kind: "paused", by, ...device ? { device } : {}, ...locks ? { locked: true as const } : {} };
    this.host.logs.info("computer", `agent paused conversation=${task.conversation} by=${by}`);
    this.agentChanged();
  }

  private agentChanged() {
    if (!computerUseEnabled()) return;
    clearTimeout(this.announcing);
    this.announcing = setTimeout(() => {
      this.host.emit({ type: "computer" });
      for (const viewer of this.viewers.values()) viewer.notice("status", this.status(viewer.device, viewer));
    }, 200);
    this.announcing.unref?.();
  }

  private agentStatus(device: DeviceInfo) {
    return { name: this.host.hostID, enabled: this.agentEnabled, bridge: !!this.bridge, screen: this.state.screen, accessibility: this.state.accessibility, locked: this.state.locked,
      local: device.id === localDeviceID, task: this.task && { conversation: this.task.home ?? this.task.conversation, ...labelOf(this.task), state: this.task.state.kind, ...waitingOf(this.task) }, actions: [...this.actions].reverse(),
      ...macUnlockEnabled() ? { unlock: { saved: this.state.unlockSaved, choice: this.state.unlockSaved ? "saved" : this.host.settings.macUnlock ?? null, ...this.host.unlocks ? { alone: this.unlocksAlone, last: this.host.unlocks.list()[0] ?? null } : {} } } : {},
      ...this.readsPlaces ? { terminalTabs: this.terminalTabs } : {} };
  }

  /** Computer use: one request to the bridge and its reply; a lost bridge or no reply in time answers "bridge". */
  command(op: string, args: Record<string, unknown> = {}, timeoutMs = 15_000, signal?: AbortSignal) {
    this.clearGuide();
    const bridge = this.bridge;
    if (!bridge) return Promise.resolve<CommandResult>({ ok: false, error: "bridge" });
    if (signal?.aborted) return Promise.resolve<CommandResult>({ ok: false, error: "cancelled" });
    const id = `c${++this.commands}`;
    return new Promise<CommandResult>(resolve => {
      const timer = setTimeout(() => settle({ ok: false, error: "bridge", message: "The computer bridge didn't answer in time." }), timeoutMs);
      const cancel = () => {
        if (this.bridge === bridge) bridge.send(JSON.stringify({ type: "cancel", id }));
        settle({ ok: false, error: "cancelled" });
      };
      const settle = (result: CommandResult) => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); this.pending.delete(id); resolve(result); };
      this.pending.set(id, settle);
      signal?.addEventListener("abort", cancel, { once: true });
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
    this.sent = { capture: "", sessions: "", enabled: "", agent: "", held: "", awake: "", keepAwake: "" };
    this.host.logs.info("computer", "bridge connected");
    this.sync();
  }

  closed(socket: ServerWebSocket<BridgeSocket>) {
    if (this.bridge !== socket) return;
    this.checkedVersion = 0;
    this.checkedEvents = false;
    this.readsInBackground = false;
    this.checksDrafts = false;
    this.guards = false;
    this.readsPlaces = false;
    this.terminalTabs = "closed";
    this.checkedEpoch++;
    this.clearGuide(false);
    this.bridge = null;
    this.host.unlocks?.away();
    this.confirmedUnlocked = false;
    this.state = { display: null, displays: [], screen: false, accessibility: false, locked: false, unlockSaved: false };
    this.frameSizes.clear();
    this.latest.clear();
    for (const settle of [...this.pending.values()]) settle({ ok: false, error: "bridge", message: "The computer bridge disconnected." });
    this.host.logs.info("computer", "bridge disconnected");
    if (this.readings) { this.readings = null; this.readinessChanged(); }
    for (const answer of [...this.readingsAnswers]) answer(false);
    this.broadcast();
    this.desktopChanged();
  }

  message(socket: ServerWebSocket<BridgeSocket>, message: string | Buffer) {
    if (this.bridge !== socket) return;
    if (typeof message !== "string") { this.frame(new Uint8Array(message)); return; }
    let value: unknown;
    try { value = JSON.parse(message); } catch { return; }
    if (!isObject(value)) return;
    if (value.type === "hello" || value.type === "status") {
      const displays = displaysOf(value.displays), main = displays.find(item => item.main);
      const display = isObject(value.display) && finite(value.display.width) && finite(value.display.height) && value.display.width > 0 && value.display.height > 0
        ? { width: Math.round(value.display.width), height: Math.round(value.display.height) } : main ? { width: main.width, height: main.height } : null;
      const before = this.state;
      this.confirmedUnlocked = value.locked === false;
      const checkedVersion = value.checkedPlan === 1 ? 1 : 0;
      if (checkedVersion !== this.checkedVersion || value.locked === true || value.accessibility !== true || value.screen !== true ||
        checkedVersion === 1 && (before.display?.width !== display?.width || before.display?.height !== display?.height ||
          JSON.stringify(before.displays) !== JSON.stringify(displays))) {
        this.checkedEpoch++;
        this.clearGuide(false);
      }
      this.checkedVersion = checkedVersion;
      this.checkedEvents = value.checkedEvents === true;
      this.readsInBackground = value.background === 1;
      this.checksDrafts = value.drafts === 1;
      this.guards = value.guards === 1;
      const tabs = this.terminalTabs;
      this.readsPlaces = value.places === 1;
      this.terminalTabs = this.readsPlaces ? (["allowed", "ask", "denied"] as const).find(state => state === value.terminalTabs) ?? "closed" : "closed";
      this.state = { display, displays, screen: value.screen === true, accessibility: value.accessibility === true, locked: value.locked === true, unlockSaved: value.unlockSaved === true };
      const changedDisplay = before.display?.width !== display?.width || before.display?.height !== display?.height ||
        JSON.stringify(before.displays) !== JSON.stringify(displays);
      if (changedDisplay || before.locked !== this.state.locked || before.screen !== this.state.screen || before.accessibility !== this.state.accessibility) {
        for (const viewer of this.viewers.values()) {
          if (viewer.speechBinding) viewer.speechBinding = crypto.randomUUID();
          if (!viewer.binding) continue;
          viewer.discardFrames?.();
          if (viewer.control && (changedDisplay || !this.state.accessibility || !this.state.screen || this.state.locked && !this.lockScreenShared())) {
            this.take(viewer, false);
          } else this.refreshBinding(viewer);
        }
      }
      // Locked again, by the person or by OpenOx: nothing of OpenOx's is left to lock.
      if (value.type === "hello") this.host.unlocks?.back(!this.state.locked && (value.opened ?? this.unlockedByOx) === true);
      if (this.state.locked) this.leaveLock("locked");
      // Decision 0306: the Mac app is back and finds it open. Only the app knows by whom: it, or this Host, may have ended in between. OpenOx's is locked now, unless the agent is using it.
      else if (value.type === "hello" && (this.unlockedByOx || value.opened === true)) {
        if (value.opened === false) this.leaveLock();
        else { this.unlockedByOx = true; this.relockAt = 0; this.relock(0); }
      }
      // Decision 0059: a locked Mac takes no input from devices but releases, so it lets go of the keys devices held; nothing stays held once it's unlocked.
      if (this.state.locked && !before.locked && macUnlockEnabled() && [...this.viewers.values()].some(viewer => viewer.held.length)) {
        for (const viewer of this.viewers.values()) viewer.held = [];
        this.sendHeld();
      }
      // Decision 0070: as it locks, its last picture (the desktop) goes, so a device opening its screen gets its lock screen, not what was on it.
      if (this.state.locked && !before.locked && this.lockScreenShared()) this.latest.clear();
      for (const id of this.latest.keys()) if (id !== undefined && !displays.some(item => item.id === id)) this.latest.delete(id);
      this.broadcast();
      this.sync();
      if (value.type === "hello" || before.locked !== this.state.locked || before.screen !== this.state.screen || before.accessibility !== this.state.accessibility
        || before.unlockSaved !== this.state.unlockSaved || tabs !== this.terminalTabs) this.desktopChanged();
      // Decision 0059: clients show "Save my Mac password" only while none is saved.
      if (before.unlockSaved !== this.state.unlockSaved || tabs !== this.terminalTabs) this.agentChanged();
    } else if (value.type === "power" && appShellEnabled()) {
      this.powerNotice(value);
    } else if (value.type === "readiness" && alwaysOnEnabled()) {
      const readings = readingsOf(value);
      if (readings && JSON.stringify(readings) !== JSON.stringify(this.readings)) { this.readings = readings; this.readinessChanged(); }
      for (const answer of [...this.readingsAnswers]) answer(true);
    } else if (value.type === "keep-awake-set" && alwaysOnEnabled() && typeof value.on === "boolean") {
      // Decision 0080: the Mac app's "Keep OpenOx running?" turns keep-awake on through its Host, which keeps the setting.
      void this.setKeepAwake(value.on, "the Mac app").catch(error => this.host.logs.warning("computer", `keep awake from the Mac app failed: ${(error as Error).message}`));
    } else if (value.type === "stop") {
      this.host.logs.info("computer", "remote sessions stopped at the Host computer");
      this.endAll("stopped");
    } else if (value.type === "agent-stop") {
      this.stopAgent("mac");
    } else if (value.type === "local-input") {
      this.interrupt("local");
    } else if (value.type === "result" && typeof value.id === "string") {
      this.pending.get(value.id)?.(value.ok === true ? { ok: true, data: value.data ?? null }
        : { ok: false, error: typeof value.error === "string" && value.error ? value.error : "failed", ...(typeof value.message === "string" ? { message: value.message } : {}) });
    }
  }

  /** Decision 0064: the Mac app says the Mac is going to sleep (with the reason and whether it's on power) or is awake again. Devices hear it at once, so they
   * can say "Your Mac is asleep" instead of guessing; the last sleep stays for the Computer tab. */
  private powerNotice(value: Record<string, unknown>) {
    const reasons = ["lid", "idle", "user", "battery"] as const, now = new Date().toISOString();
    const reason = reasons.find(item => item === value.reason), onPower = typeof value.onPower === "boolean" ? value.onPower : undefined;
    if (value.state === "sleeping") {
      this.power = { sleeping: true, since: now, ...reason ? { reason } : {}, ...onPower === undefined ? {} : { onPower },
        ...this.power?.lastSleep ? { lastSleep: this.power.lastSleep } : {} };
      this.host.logs.info("computer", `host sleeping reason=${reason ?? "unknown"} power=${onPower === undefined ? "unknown" : onPower ? "ac" : "battery"}`);
    } else if (value.state === "awake") {
      const slept = this.power?.sleeping ? this.power : null;
      this.power = { sleeping: false, since: now, ...onPower === undefined ? {} : { onPower },
        ...slept ? { lastSleep: { from: slept.since, to: now, ...slept.reason ? { reason: slept.reason } : {} } } : this.power?.lastSleep ? { lastSleep: this.power.lastSleep } : {} };
      this.host.logs.info("computer", `host awake${slept ? ` after=${Math.round((Date.parse(now) - Date.parse(slept.since)) / 1000)}s` : ""}`);
    } else return;
    this.host.emit({ type: "host", power: this.power, ...alwaysOnEnabled() ? { readiness: this.readiness() } : {} });
  }

  /** Decision 0080: where OpenOx runs and whether it keeps working while the person is away. */
  readiness(): Readiness {
    return readinessOf(this.host.hostID, this.bridge ? this.readings : null, this.keepAwakeOnPower, !!this.host.publicOrigin, this.power?.lastSleep);
  }

  private readinessChanged() {
    if (alwaysOnEnabled()) this.host.emit({ type: "host", readiness: this.readiness() });
  }

  /** Decision 0080: whether the Mac was asleep at this time, by its last sleep notices (for a scheduled run that fell due then). */
  asleepAt(time: number) {
    const power = this.power;
    if (!power) return false;
    if (power.sleeping && Date.parse(power.since) <= time) return true;
    return !!power.lastSleep && Date.parse(power.lastSleep.from) <= time && time <= Date.parse(power.lastSleep.to);
  }

  private async setKeepAwake(on: boolean, by: string) {
    await this.host.updateSettings({ keepAwakeOnPower: on });
    this.host.logs.info("computer", `keep awake on power turned ${on ? "on" : "off"}${by === "a device" ? "" : ` by ${by}`}`);
    this.sync();
    this.broadcast();
    this.host.emit({ type: "computer" });
    this.readinessChanged();
  }

  /** Decision 0064: keep the Mac from idle sleep while it's on power (the Mac app holds the assertion). */
  get keepAwakeOnPower() { return appShellEnabled() && this.host.settings.keepAwakeOnPower === true; }

  private canUnlock(viewer: Viewer) {
    return quickUnlockEnabled() && viewer.phoneControl && viewer.control && this.enabled
      && this.bridge && this.state.screen && this.state.accessibility && this.state.locked && this.state.unlockSaved && !this.phoneUnlocking;
  }

  status(device: DeviceInfo, viewer?: Viewer) {
    const guide = this.currentGuide(device.id);
    const watchTalk = this.watchTalk(viewer);
    if (viewer) {
      if (this.canUnlock(viewer)) viewer.unlockReference ??= crypto.randomUUID();
      else viewer.unlockReference = undefined;
      if (viewer.binding && viewer.control && computerTakeOverEnabled() && this.task?.state.kind === "paused") {
        if (viewer.handoff?.pause !== this.task.state) viewer.handoff = { pause: this.task.state, reference: crypto.randomUUID() };
      } else viewer.handoff = undefined;
    }
    return { name: this.host.hostID, enabled: this.enabled, bridge: !!this.bridge, screen: this.state.screen, accessibility: this.state.accessibility, locked: this.state.locked,
      ...viewer?.binding ? { viewer: viewer.binding, control: viewer.control } : {},
      ...watchTalk ? { watchTalk } : {},
      ...viewer?.handoff ? { handBack: viewer.handoff.reference } : {},
      ...guide ? { guide: guide.reference } : {},
      ...guide && viewer?.binding && watchTalk && nativeWatchGuideEnabled() ? {
        watchGuide: { reference: guide.reference, display: guide.display, stamp: guide.stamp },
      } : {},
      display: this.state.display, displays: this.state.displays, local: device.id === localDeviceID,
      sessions: [...this.viewers.values()].filter(viewer => !viewer.preview)
        .map(viewer => ({ device: viewer.device.name, since: new Date(viewer.since).toISOString(), you: viewer.device.id === device.id })),
      ...computerUseEnabled() ? { agent: this.task && { ...labelOf(this.task), state: this.task.state.kind, ...waitingOf(this.task) } } : {},
      // Decision 0059: a locked Mac can be unlocked from the screen's lock panel.
      ...macUnlockEnabled() ? { unlock: true } : {},
      ...quickUnlockEnabled() && device.kind === "browser" ? { quickUnlock: viewer?.unlockReference ?? null } : {},
      // Decision 0064: the last sleep and the keep-awake switch, for the Computer tab.
      ...appShellEnabled() ? { power: this.power, keepAwake: this.keepAwakeOnPower } : {},
      ...alwaysOnEnabled() ? { readiness: this.readiness() } : {} };
  }

  async route(request: Request, url: URL, parts: string[], device: DeviceInfo) {
    const [action, sub, ...rest] = parts;
    if (action === "agent" && sub === "unlock" && rest.length === 1 && rest[0] === "password" && macUnlockEnabled()) return await this.passwordRoute(request, device);
    if (rest.length) throw new HTTPError(404, "Not found");
    const boundGuide = action === "screen" && sub === "guide" && nativeWatchGuideEnabled();
    if ((boundGuide || action === "guide" && !sub) && request.method === "POST" && talkGuideEnabled()) {
      if (requestChannels.has(request) || !sameOrigin(request)) throw new HTTPError(403, "Use the direct watch-only viewer.");
      const body = await payload<{ label?: unknown; reference?: unknown; task?: unknown; display?: unknown; stamp?: unknown }>(request, 2048);
      if (!body || typeof body.label !== "string" || body.label.length > 160 || !body.label.trim() || typeof body.reference !== "string"
        || Object.keys(body).length !== (boundGuide ? 5 : 2)) throw new HTTPError(400, "Choose a control by its exact name.");
      const guide = this.currentGuide(device.id);
      const matches = () => {
        if (!guide || this.currentGuide(device.id) !== guide || guide.reference !== body.reference) return false;
        if (!boundGuide) return true;
        const viewer = this.inputViewer(request, device);
        if (!viewer?.binding) return false;
        const target = this.watchTalk(viewer);
        return nativeWatchGuideEnabled() && target?.chat === guide.task.conversation && target.task === body.task &&
          guide.stamp === body.stamp && guide.display === body.display;
      };
      const box = guide && matches() ? await guide.resolve(body.label.trim()) : undefined;
      if (!box || !guide || !matches()) throw new HTTPError(409, "No current verified control.", "guide_unavailable");
      return json({ ...box, display: guide.display, stamp: guide.stamp, remaining: Math.max(0, guide.expires - performance.now()),
        ...boundGuide ? { reference: guide.reference, task: body.task } : {} });
    }
    if (action === "unlock" && !sub && request.method === "POST" && macUnlockEnabled()) return await this.unlockRoute(request, device);
    if (action === "screen" && sub === "unlock" && request.method === "POST" && quickUnlockEnabled()) return await this.phoneUnlock(request, device);
    if (action === "agent" && computerUseEnabled()) return await this.agentRoute(request, sub, device);
    // Decision 0299: the one button of a line about the computer, from any of the person's devices.
    if (action === "health" && !sub && this.host.health && request.method === "POST") {
      const body = await payload<{ id?: unknown; language?: unknown }>(request, 256);
      if (typeof body.id !== "string") throw new HTTPError(400, "Say which line was answered.");
      await this.host.health.press(body.id, body.language === "zh-Hans" ? "zh-Hans" : "en");
      return json({ done: true });
    }
    if (!action && request.method === "GET") return json({ ...this.status(device),
      ...boundViewerEnabled() && this.directViewer(request, device) ? { boundViewer: true } : {} });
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
    // Decision 0064: any paired device may keep the Mac awake while it's on power (it changes nothing about who sees or controls it).
    if (action === "keep-awake" && !sub && request.method === "PUT" && appShellEnabled()) {
      const body = await payload<{ on?: unknown }>(request);
      if (typeof body.on !== "boolean") throw new HTTPError(400, "Send whether to keep the Mac awake while it's plugged in.");
      await this.setKeepAwake(body.on, "a device");
      return json(this.status(device));
    }
    if (action === "readiness" && !sub && request.method === "GET" && alwaysOnEnabled()) return json(this.readiness());
    // Decision 0080: Open at Login is changed only in the Mac app (on the Host computer); other devices say where.
    if (action === "login-item" && alwaysOnEnabled() && (!sub && request.method === "PUT" || sub === "settings" && request.method === "POST")) {
      if (device.id !== localDeviceID) throw new HTTPError(403, "Change Open at Login in the OpenOx app on the Host computer.");
      if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on this computer.");
      if (sub === "settings") { this.bridge.send(JSON.stringify({ type: "login-item-settings" })); return json({ requested: true }, { status: 202 }); }
      const body = await payload<{ on?: unknown }>(request);
      if (typeof body.on !== "boolean") throw new HTTPError(400, "Send whether OpenOx opens when you log in.");
      // What macOS did: the Mac app answers with its readings, the same ones when macOS changed nothing (202 when it doesn't answer in time).
      const answered = new Promise<boolean>(resolve => {
        const answer = (value: boolean) => { clearTimeout(timer); this.readingsAnswers.delete(answer); resolve(value); };
        const timer = setTimeout(() => answer(false), 5_000);
        this.readingsAnswers.add(answer);
      });
      this.bridge.send(JSON.stringify({ type: "login-item", on: body.on }));
      this.host.logs.info("computer", `open at login asked ${body.on ? "on" : "off"}`);
      const status = await answered ? 200 : 202;
      return json(this.readiness(), { status });
    }
    if (action === "permissions" && !sub && request.method === "POST") {
      if (device.id !== localDeviceID) throw new HTTPError(403, "Allow the permissions at the Host computer.");
      if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on this computer.");
      // Decision 0300: macOS's question about Terminal's tabs comes only when someone at the Mac presses for it.
      const body = await payload<{ terminalTabs?: unknown }>(request, 256);
      if (body.terminalTabs === true && !this.readsPlaces) throw new HTTPError(409, "OpenOx on this computer is too old for this.");
      this.bridge.send(JSON.stringify({ type: "permissions", ...body.terminalTabs === true ? { terminalTabs: true } : {} }));
      return json({ requested: true }, { status: 202 });
    }
    if (action === "screen" && sub === "stream" && request.method === "GET") return this.stream(request, url, device);
    if (action === "screen" && sub === "input" && request.method === "POST") return await this.input(request, device);
    if (action === "screen" && sub === "control" && request.method === "PUT" && computerUseEnabled()) return await this.control(request, device);
    if (action === "screen" && sub === "hand-back" && request.method === "POST" && boundViewerEnabled() && computerTakeOverEnabled()) {
      const body = await payload<{ reference?: unknown }>(request, 256);
      const viewer = this.inputViewer(request, device);
      if (!viewer?.binding || !viewer.control || !viewer.handoff || viewer.handoff.reference !== body?.reference ||
          viewer.handoff.pause !== this.task?.state || this.task.state.kind !== "paused") {
        throw new HTTPError(409, "This task is no longer waiting for this viewer.");
      }
      this.handBack(device, requestChannels.has(request));
      return json({ ok: true });
    }
    if (action === "hand-back" && !sub && request.method === "POST" && computerUseEnabled() && computerTakeOverEnabled()) {
      this.handBack(device, requestChannels.has(request));
      return json(this.status(device));
    }
    throw new HTTPError(404, "Not found");
  }

  private async agentRoute(request: Request, sub: string | undefined, device: DeviceInfo) {
    const local = device.id === localDeviceID;
    if (!sub && request.method === "GET") return json(this.agentStatus(device));
    if (!sub && request.method === "PUT") {
      if (!local) throw new HTTPError(403, "Turn computer use on or off at the Host computer.");
      const body = await payload<{ enabled?: unknown }>(request);
      if (typeof body.enabled !== "boolean") throw new HTTPError(400, "Send whether computer use is on.");
      await this.host.updateSettings({ computerUse: body.enabled });
      this.host.logs.info("computer", `computer use turned ${body.enabled ? "on" : "off"}`);
      if (!body.enabled) this.stopAgent("off");
      this.agentChanged();
      return json(this.agentStatus(device));
    }
    if (sub === "unlock" && request.method === "PUT" && macUnlockEnabled()) {
      const body = await payload<{ choice?: unknown; alone?: unknown }>(request);
      if (typeof body.alone === "boolean" && unlockRecordEnabled()) {
        await this.host.updateSettings({ unlockAlone: body.alone ? undefined : false });
        this.sync();
        this.host.logs.info("computer", `unlock by itself ${body.alone ? "on" : "off"}`);
        return json(this.agentStatus(device));
      }
      if (body.choice !== "manual" && body.choice !== null) throw new HTTPError(400, "Send choice manual, or null to be asked again.");
      await this.host.updateSettings({ macUnlock: body.choice === "manual" ? "manual" : undefined });
      this.host.logs.info("computer", `unlock choice ${body.choice ?? "unset"}`);
      return json(this.agentStatus(device));
    }
    if (sub === "unlocks" && request.method === "GET" && this.host.unlocks) return json({ unlocks: await this.unlockRecord() });
    if (sub === "apps" && request.method === "GET") return json(this.appPolicy);
    if (sub === "apps" && request.method === "PUT") {
      if (!local) throw new HTTPError(403, "Change which apps the assistant may use at the Host computer.");
      const policy = appPolicy(await payload(request));
      if (!policy) throw new HTTPError(400, "Send a mode (all or allowlist) and rules that map app bundle IDs to allow, ask or block.");
      await this.host.updateSettings({ computerUseApps: policy });
      this.checkedEpoch++;
      this.clearGuide();
      this.host.logs.info("computer", `app policy mode=${policy.mode} rules=${Object.keys(policy.rules).length}`);
      return json(policy);
    }
    throw new HTTPError(404, "Not found");
  }

  /** Decision 0058: the Mac password goes straight to the Mac app (never kept here), only over this Mac's own or an encrypted connection. */
  private async passwordRoute(request: Request, device: DeviceInfo) {
    if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on the Host computer.");
    // Removing it sends nothing secret, so any device may.
    if (request.method === "DELETE") {
      if (!await this.forgetPassword()) throw new HTTPError(503, "The Mac app couldn't remove the saved password.");
      return json(this.agentStatus(device));
    }
    if (request.method !== "POST") throw new HTTPError(404, "Not found");
    if (!encryptedTransport(request)) throw new HTTPError(403, "Send the Mac password only from this Mac or over an encrypted connection.");
    const body = await payload<{ password?: unknown }>(request);
    if (typeof body.password !== "string" || !body.password || body.password.length > 1_024) throw new HTTPError(400, "Enter the Mac password.");
    const saved = await this.savePassword(body.password);
    if (saved === "wrong") throw new HTTPError(400, `That isn't the password for this Mac's account.`);
    if (saved === "limited") throw new HTTPError(429, `Too many wrong passwords. Try again in ${this.passwordWait()} min.`);
    if (saved !== "saved") throw new HTTPError(503, "The Mac app couldn't keep the password.");
    if (this.host.settings.macUnlock) await this.host.updateSettings({ macUnlock: undefined });
    for (let tries = 0; tries < 30 && !this.state.unlockSaved; tries++) await Bun.sleep(50);
    return json({ saved: true });
  }

  /** Decision 0059: a device unlocks the Mac with a password typed there: only over this Mac's own or an encrypted connection,
   * and only while remote control or computer use is on. The password goes to the Mac app and nowhere else. */
  private async unlockRoute(request: Request, device: DeviceInfo) {
    if (!this.enabled && !this.agentEnabled) throw new HTTPError(409, "Turn on remote control or computer use at the Host computer to unlock it from another device.");
    if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on the Host computer.");
    if (!encryptedTransport(request)) throw new HTTPError(403, "Send the Mac password only from this Mac or over an encrypted connection.");
    const body = await payload<{ password?: unknown }>(request);
    if (typeof body.password !== "string" || !body.password || body.password.length > 1_024) throw new HTTPError(400, "Enter the Mac password.");
    this.host.logs.info("computer", `unlock from device=${device.id}`);
    const outcome = await this.unlockWith(body.password);
    if (outcome === "wrong") throw new HTTPError(400, "That isn't the password for this Mac's account.");
    if (outcome === "limited") throw new HTTPError(429, `Too many wrong passwords. Try again in ${this.passwordWait()} min.`);
    if (outcome === "failed") throw new HTTPError(503, "The Mac didn't unlock. Try again, or unlock it at the Mac.");
    if (outcome === "unavailable") throw new HTTPError(503, "The OpenOx app on the Mac couldn't type the password. Check that it's open and allowed Accessibility.");
    if (outcome === "unlocked") this.unlockedFrom(device);
    return json({ unlocked: true, ...outcome === "already" ? { already: true } : {} });
  }

  private async phoneUnlock(request: Request, device: DeviceInfo) {
    if (requestChannels.has(request) || !encryptedTransport(request) || !request.headers.has("origin") || !sameOrigin(request) || device.kind !== "browser") {
      throw new HTTPError(403, "Use the direct, paired screen control.");
    }
    const body = await payload<{ reference?: unknown }>(request, 256);
    if (!body || typeof body.reference !== "string" || Object.keys(body).length !== 1) throw new HTTPError(400, "Choose the current lock.");
    const token = requestToken(request, this.host.browserCookieName);
    const viewer = [...this.viewers.values()].find(item => item.token === token && item.device.id === device.id && item.unlockReference === body.reference);
    const stale = () => new HTTPError(409, "This lock is no longer available. Check the current screen.");
    if (!viewer || !this.canUnlock(viewer) || viewer.binding && this.inputViewer(request, device) !== viewer) throw stale();
    return this.atLockScreen(async () => {
      const active = await this.host.devices.authenticate(token);
      if (request.signal.aborted || active?.id !== device.id || this.viewers.get(viewer.id) !== viewer ||
        viewer.unlockReference !== body.reference || !this.canUnlock(viewer)) throw stale();
      this.phoneUnlocking = true;
      this.broadcast();
      try {
        const result = await this.unlockOnce("person");
        if (result === "unlocked") this.unlockedFrom(device);
        if (result !== "unlocked" || !viewer.control || !this.enabled || !this.viewers.has(viewer.id)) throw stale();
        this.host.logs.info("computer", `unlock confirmed from control device=${device.id}`);
        return json({ unlocked: true });
      } finally {
        this.phoneUnlocking = false;
        this.broadcast();
      }
    });
  }

  private ready() {
    if (!this.enabled) throw new HTTPError(409, "Remote control is off. Turn it on at the Host computer.");
    if (!this.bridge) throw new HTTPError(409, "OpenOx isn't running on the Host computer.");
    if (!this.state.screen) throw new HTTPError(409, "Allow Screen Recording for OpenOx on the Host computer.");
  }

  private directViewer(request: Request, device: DeviceInfo) {
    return device.kind === "browser" && device.id !== localDeviceID && !requestChannels.has(request) && encryptedTransport(request) && sameOrigin(request);
  }

  private refreshBinding(viewer: Viewer) {
    viewer.binding = crypto.randomUUID();
    viewer.unlockReference = undefined;
    viewer.handoff = undefined;
    if (viewer.held.length) {
      viewer.held = [];
      this.sendHeld();
    }
  }

  private inputViewer(request: Request, device: DeviceInfo, purpose: "control" | "talk" = "control") {
    const viewer = [...this.viewers.values()].filter(item => item.device.id === device.id && !item.preview).at(-1);
    const binding = request.headers.get("x-openox-viewer");
    const expected = purpose === "talk" ? this.talkReference(viewer) : viewer?.binding;
    if (binding === null && expected === undefined) return viewer;
    if (!binding || !viewer || expected !== binding || !boundViewerEnabled() || !this.directViewer(request, device) ||
      !request.headers.has("origin") || viewer.token !== requestToken(request, this.host.browserCookieName) ||
      request.headers.get("x-openox-locked") !== String(this.state.locked) || request.signal.aborted) {
      throw new HTTPError(409, "The screen session changed. Open the current viewer.");
    }
    this.ready();
    return viewer;
  }

  private stream(request: Request, url: URL, device: DeviceInfo) {
    const preview = url.searchParams.get("preview") === "1";
    const bound = url.searchParams.get("viewer") === "bound";
    const speech = !preview && !bound && url.searchParams.get("talk") === "bound" && webWatchTalkEnabled() && this.directViewer(request, device);
    if (bound && !boundViewerEnabled()) throw new HTTPError(404, "Not found");
    if (bound && (preview || !this.directViewer(request, device))) throw new HTTPError(403, "Use the direct, paired viewer.");
    if (preview && device.id !== localDeviceID) throw new HTTPError(403, "Only the Host computer previews its own screens.");
    this.ready();
    if (!preview && [...this.viewers.values()].some(item => item.device.id === device.id && !item.preview && (bound || item.binding !== undefined))) {
      throw new HTTPError(409, "Close the current screen viewer on this device first.");
    }
    const width = clamp(Math.round(Number(url.searchParams.get("width")) || 1280), 320, 3840), height = clamp(Math.round(Number(url.searchParams.get("height")) || 800), 240, 2400);
    let wake: (() => void) | undefined, stopped = false, ending: EndReason | undefined;
    const frames = new Map<number | undefined, Frame>(), notices: { event: string; data: unknown }[] = [];
    const deliver = (frame: Frame) => { frames.set(frame.display, frame); wake?.(); };
    const limit = preview ? throttled(deliver, previewInterval) : undefined;
    const viewer: Viewer = { id: crypto.randomUUID(), device, token: requestToken(request, this.host.browserCookieName), since: Date.now(), width, height, preview,
      ...bound ? { binding: crypto.randomUUID(), discardFrames: () => frames.clear() } : {},
      ...speech ? { speechBinding: crypto.randomUUID() } : {},
      phoneControl: quickUnlockEnabled() && !preview && device.kind === "browser" && url.searchParams.get("control") === "ios"
        && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request),
      touch: { pending: null, dragging: false, last: null, pair: null, display: undefined }, control: false, held: [],
      frame: limit?.push ?? deliver,
      notice: (event, data) => { notices.push({ event, data }); wake?.(); },
      end: reason => { viewer.phoneControl = false; viewer.unlockReference = undefined; viewer.speechBinding = undefined; if (bound) viewer.binding = ""; ending ??= reason; wake?.(); } };
    const kind = preview ? "screen preview" : "remote session";
    const finish = () => {
      if (stopped) return;
      stopped = true;
      limit?.stop();
      request.signal.removeEventListener("abort", finish);
      if (this.viewers.delete(viewer.id)) {
        this.host.logs.info("computer", `${kind} ended device=${device.id} reason=${ending ?? "closed"}`);
        this.sync();
        if (viewer.held.length) this.sendHeld();
        if (viewer.control) { this.controlledAt = Date.now(); this.agentChanged(); }
      }
      wake?.();
    };
    request.signal.addEventListener("abort", finish, { once: true });
    if (!preview) for (const prior of this.viewers.values()) {
      if (prior.device.id !== device.id || !prior.speechBinding) continue;
      prior.speechBinding = undefined;
      prior.notice("status", this.status(prior.device, prior));
    }
    this.viewers.set(viewer.id, viewer);
    this.host.logs.info("computer", `${kind} started device=${device.id}`);
    this.sync();
    if (!bound) for (const frame of this.latest.values()) viewer.frame(frame);
    const send = (controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) =>
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        controller.enqueue(encoder.encode("retry: 2000\n\n"));
        send(controller, "status", this.status(device, viewer));
      },
      pull: async controller => {
        if (!frames.size && !notices.length && !ending && !stopped) await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 15_000);
          wake = () => { clearTimeout(timer); resolve(); };
        });
        wake = undefined;
        if (stopped) { try { controller.close(); } catch {} return; }
        for (const notice of notices.splice(0)) send(controller, notice.event, notice.data);
        if (ending) { send(controller, "end", { reason: ending }); finish(); try { controller.close(); } catch {} return; }
        if (frames.size) { for (const frame of frames.values()) send(controller, "frame", frame); frames.clear(); return; }
        controller.enqueue(encoder.encode(": keep-alive\n\n"));
      },
      cancel: () => finish(),
    }, { highWaterMark: 1 });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  private async input(request: Request, device: DeviceInfo) {
    const body = await payload<Record<string, unknown>>(request);
    const viewer = this.inputViewer(request, device);
    if (!viewer || !this.bridge || !this.enabled) throw new HTTPError(409, "Open the Desktop page to control this computer.");
    if (viewer.binding && (!viewer.control || this.state.locked && !this.lockScreenShared())) throw new HTTPError(409, "Start control in the current viewer first.");
    if (this.phoneUnlocking && !releaseOnly(body)) throw new HTTPError(409, "Wait for the Mac to finish unlocking.");
    if (!this.state.accessibility) throw new HTTPError(409, "Allow Accessibility for OpenOx on the Host computer.");
    // Decision 0092: after a hand back only releases go through, so nothing stays held; the rest would take control back from the agent.
    const handedBack = computerTakeOverEnabled() && viewer.handedBack === true && !viewer.control;
    if (body.type === "modifiers") {
      const held = heldOf(body.held);
      if (!held) throw new HTTPError(400, "Send the modifier keys held down: any of Meta, Control, Alt and Shift.");
      if (handedBack && held.length) return json({ ok: true });
      viewer.held = held;
      if (held.length) this.take(viewer, true);
      this.sendHeld();
      return json({ ok: true });
    }
    if (handedBack && !releaseOnly(body)) return json({ ok: true });
    const events = this.translate(viewer, body);
    if (!computerTakeOverEnabled() || !releaseOnly(body)) this.take(viewer, true);
    // Decision 0070: text for a locked Mac's own lock screen is marked so, and the Mac app types it with the keys of its layout (its password field takes
    // nothing else); only over an encrypted connection, as with its password (0059). Otherwise it goes as before, which the lock screen ignores.
    const lockScreen = this.state.locked && this.lockScreenShared() && encryptedTransport(request);
    for (const event of events) this.bridge.send(JSON.stringify({ type: "input", event: lockScreen && event.type === "text" ? { ...event, lockScreen: true } : event }));
    return json({ ok: true });
  }

  /** Decision 0055: the bridge holds every modifier key any viewer holds, and an empty set releases them all. */
  private sendHeld() {
    const held = [...new Set([...this.viewers.values()].flatMap(viewer => viewer.held))].sort(), key = held.join("+");
    if (key === this.sent.held) return;
    this.sent.held = key;
    this.bridge?.send(JSON.stringify({ type: "input", event: { type: "modifiers", held } }));
  }

  private async control(request: Request, device: DeviceInfo) {
    const body = await payload<{ on?: unknown }>(request);
    if (typeof body.on !== "boolean") throw new HTTPError(400, "Send whether this device is in control.");
    const viewer = this.inputViewer(request, device);
    if (!viewer) throw new HTTPError(409, "Open the Desktop page to control this computer.");
    if (viewer.binding && body.on && (!this.state.accessibility || this.state.locked && !this.lockScreenShared())) {
      throw new HTTPError(409, "This screen is currently watch-only.");
    }
    this.take(viewer, body.on);
    return json({ ok: true });
  }

  private take(viewer: Viewer, on: boolean) {
    if (viewer.control === on || !computerUseEnabled()) return;
    viewer.control = on;
    if (!on && viewer.binding) this.refreshBinding(viewer);
    if (viewer.speechBinding) viewer.speechBinding = crypto.randomUUID();
    viewer.unlockReference = undefined;
    if (!on) { this.personEpoch++; this.controlledAt = Date.now(); }
    this.host.logs.info("computer", `remote control ${on ? "taken" : "ended"} device=${viewer.device.id}`);
    if (on) this.interrupt("control", viewer.device.name);
    // Decision 0058: the device may not know the Mac's password, so a Mac OpenOx unlocked is locked at once; the agent unlocks it again to go on, once control ends.
    if (on && viewer.device.id !== localDeviceID && this.unlockedByOx) {
      this.host.logs.info("computer", "locking: a device took control of a Mac OpenOx unlocked");
      this.mustLock = true;
      void this.lockNow(true);
    }
    this.agentChanged();
  }

  /** Decision 0092: the person gives the computer back to the agent: no device keeps control, and the agent goes on, answering the card it waits on
   * (or, before its card came, its next step says paused, so it looks again first). */
  handBack(device: DeviceInfo, relayed = false) {
    this.endControl();
    const task = this.task;
    // What goes on after that is asked for from outside, as with the answer to its card.
    if (relayed && task) this.host.relayChats.add(task.conversation);
    if (!task || task.state.kind !== "paused") { this.agentChanged(); return; }
    this.host.logs.info("computer", `agent handed back conversation=${task.conversation} device=${device.id}`);
    const card = task.waitingCard;
    if (card) {
      try { this.host.profile.respond(task.conversation, card.id, card.answer); return; } catch (error) {
        this.host.logs.warning("computer", `hand back couldn't answer the card: ${(error as Error).message}`);
      }
    }
    task.state = { kind: "working" };
    task.handedBack = true;
    this.agentChanged();
  }

  /** Decision 0092: control ends on every device holding it; each hears so and goes back to watching. */
  endControl() {
    let held = false;
    for (const viewer of this.viewers.values()) {
      if (!viewer.control) continue;
      this.take(viewer, false);
      viewer.handedBack = true;
      if (viewer.held.length) { viewer.held = []; held = true; }
      viewer.notice("control", { on: false });
    }
    if (held) this.sendHeld();
  }

  /** The display that pointer input targets: none means the main display, and an ID must be one the bridge reported. */
  private target(id: unknown) {
    if (id === undefined) return undefined;
    const display = this.state.displays.find(item => item.id === id);
    if (!display) throw new HTTPError(400, "That display isn't connected to the Host computer.");
    return display;
  }

  /** The viewer's input in the browser viewer's shapes, as mouse, scroll, text and key events in 0–1 coordinates of a display. */
  private translate(viewer: Viewer, body: Record<string, unknown>): DesktopInput[] {
    const target = ["mouse", "tap", "scroll", "touch"].includes(body.type as string) ? this.target(body.display) : undefined;
    const main = this.state.displays.find(item => item.main);
    const display = target ?? main ?? this.state.display, frame = this.frameSizes.get(target?.id ?? main?.id);
    const scale = display && frame && frame.width > 0 ? display.width / frame.width : 1;
    const on = (id: number | undefined) => id === undefined ? {} : { display: id };
    const mouse = (kind: "move" | "down" | "up", point: Point, button: "none" | "left" | "right" = "none", clicks = 0, at = on(target?.id)): DesktopInput =>
      ({ type: "mouse", kind, x: point.x, y: point.y, button, clicks, modifiers: 0, ...at });
    const click = (point: Point, button: "left" | "right", clicks = 1): DesktopInput[] =>
      [mouse("move", point), mouse("down", point, button, clicks), mouse("up", point, button, clicks)];
    switch (body.type) {
      case "mouse": {
        if (viewer.binding && body.kind !== "move") break;
        const kinds = { move: "move", down: "down", up: "up", cancel: "up" } as const;
        const kind = kinds[body.kind as keyof typeof kinds];
        if (kind && unit(body.x) && unit(body.y) && ["none", "left", "middle", "right"].includes(body.button as string)
          && Number.isInteger(body.clicks) && (body.clicks as number) >= 0 && (body.clicks as number) <= 3
          && Number.isInteger(body.modifiers) && (body.modifiers as number) >= 0 && (body.modifiers as number) <= 15)
          return [{ type: "mouse", kind, x: body.x, y: body.y, button: body.button as "none" | "left" | "middle" | "right", clicks: body.clicks as number, modifiers: body.modifiers as number, ...on(target?.id) }];
        break;
      }
      case "tap": if (unit(body.x) && unit(body.y)) return click({ x: body.x, y: body.y }, "left", viewer.binding && body.clicks === 2 ? 2 : 1); break;
      case "scroll":
        if (unit(body.x) && unit(body.y) && finite(body.deltaX) && finite(body.deltaY))
          return [{ type: "scroll", x: body.x, y: body.y, deltaX: Math.round(clamp(body.deltaX * scale, -5_000, 5_000)), deltaY: Math.round(clamp(body.deltaY * scale, -5_000, 5_000)), ...on(target?.id) }];
        break;
      case "text": if (typeof body.text === "string" && body.text && body.text.length <= 4_000) return [{ type: "text", text: body.text }]; break;
      case "key": if (typeof body.key === "string" && isDesktopKey(body.key)) return [{ type: "key", key: body.key }]; break;
      case "touch": {
        const events = Array.isArray(body.events) ? body.events : [];
        if (viewer.binding && (events[0]?.kind !== "start" || events.at(-1)?.kind !== "end" || events.at(-1)?.points?.length !== 0)) break;
        const valid = events.length > 0 && events.length <= 240 && events.every(event => isObject(event) && ["start", "move", "end", "cancel"].includes(event.kind as string)
          && finite(event.at) && Array.isArray(event.points) && event.points.length <= 10 && event.points.every(point => isObject(point) && unit(point.x) && unit(point.y)));
        if (!valid) break;
        const out: DesktopInput[] = [], touch = viewer.touch, height = display?.height ?? frame?.height ?? 800, width = display?.width ?? frame?.width ?? 1280;
        if (touch.display !== target?.id) {
          if (touch.dragging && touch.last) out.push(mouse("up", touch.last, "left", 1, on(touch.display)));
          Object.assign(touch, { pending: null, dragging: false, last: null, pair: null, display: target?.id });
        }
        for (const event of events as { kind: string; at: number; points: Point[] }[]) {
          const points = event.points;
          if (points.length >= 2) {
            // Two fingers scroll: the gesture is not a click or drag any more.
            if (touch.dragging && touch.last) out.push(mouse("up", touch.last, "left", 1));
            touch.pending = null; touch.dragging = false;
            const center = { x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length };
            if (touch.pair && event.kind === "move") out.push({ type: "scroll", x: center.x, y: center.y,
              deltaX: Math.round(clamp((touch.pair.x - center.x) * width, -5_000, 5_000)), deltaY: Math.round(clamp((touch.pair.y - center.y) * height, -5_000, 5_000)), ...on(target?.id) });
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

  /** A JPEG, or a display's ID in four big-endian bytes and then its JPEG; a bare JPEG is the main display's. */
  private frame(bytes: Uint8Array) {
    if (!this.viewers.size || bytes.length > 8 * 1024 * 1024) return;
    const displays = this.state.displays, bare = bytes[0] === 0xff && bytes[1] === 0xd8;
    const id = bare ? (displays.find(item => item.main) ?? displays[0])?.id : bytes.length > 4 ? new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0) : undefined;
    if (!bare && !displays.some(item => item.id === id)) return;
    const jpeg = bare ? bytes : bytes.subarray(4), size = jpegSize(jpeg);
    if (!size) return;
    this.frameSizes.set(id, size);
    const frame: Frame = { data: Buffer.from(jpeg).toString("base64"), ...size, ...id === undefined ? {} : { display: id } };
    if (talkGuideEnabled() && id !== undefined && displays.some(item => item.main && item.id === id)) {
      const previous = this.latest.get(id);
      frame.stamp = previous?.stamp && previous.data === frame.data ? previous.stamp : crypto.randomUUID();
    }
    this.latest.set(id, frame);
    if (this.guide && this.guide.display === id && this.guide.stamp !== frame.stamp) this.clearGuide();
    for (const viewer of this.viewers.values()) viewer.frame(frame);
  }

  /** Stop at the Host computer ends remote sessions; its own preview stays. */
  private endAll(reason: EndReason) {
    for (const viewer of [...this.viewers.values()]) if (reason !== "stopped" || !viewer.preview) viewer.end(reason);
  }

  private async recheck() {
    for (const viewer of [...this.viewers.values()]) {
      if (!await this.host.devices.authenticate(viewer.token).catch(() => null)) viewer.end("revoked");
    }
  }

  /** Viewers hear about the bridge, lock and permission state; the bridge hears what to capture and who is watching. */
  private broadcast() {
    for (const viewer of this.viewers.values()) viewer.notice("status", this.status(viewer.device, viewer));
    if (!this.bridge) this.endAll("bridge");
  }

  /** Decision 0070: devices see a locked Mac's own lock screen and type its password there (the app shell, with Mac unlock's protections on). */
  private lockScreenShared() { return appShellEnabled() && macUnlockEnabled(); }

  private sync() {
    if (!this.bridge) return;
    const viewers = [...this.viewers.values()], watchers = viewers.filter(item => !item.preview);
    // Decision 0070: a locked Mac keeps its picture, so the person sees its own lock screen and types the password on it.
    const capturing = this.enabled && this.state.screen && (!this.state.locked || this.lockScreenShared()) && viewers.length > 0;
    // A locked Mac whose displays sleep is woken for the devices watching it, so its lock screen shows (at most every 20 s).
    if (this.lockScreenShared() && this.enabled && this.state.locked && watchers.length && !this.state.displays.length && Date.now() - this.woken > 20_000) {
      this.woken = Date.now();
      this.bridge.send(JSON.stringify({ type: "wake" }));
    }
    if (!capturing) this.latest.clear();
    const capture = JSON.stringify(capturing ? this.capture(viewers, watchers.length ? 10 : 1) : { type: "capture", on: false });
    const sessions = JSON.stringify({ type: "sessions", devices: [...new Set(watchers.map(item => item.device.name))] });
    const enabled = JSON.stringify({ type: "enabled", on: this.enabled });
    const agent = computerUseEnabled() ? JSON.stringify(this.task ? { type: "agent", on: true, ...labelOf(this.task), ...this.background?.(this.task.conversation) ? { background: true } : {} } : { type: "agent", on: false }) : "";
    // Decision 0058: with a saved password the display may sleep while a follow-through waits, so the person's own auto-lock applies; OpenOx unlocks it when needed.
    const awake = followThroughEnabled() ? JSON.stringify({ type: "awake", on: this.awake, ...macUnlockEnabled() && this.state.unlockSaved && this.unlocksAlone ? { displaySleep: true } : {} }) : "";
    const keepAwake = appShellEnabled() ? JSON.stringify({ type: "keep-awake", on: this.keepAwakeOnPower }) : "";
    for (const [key, value] of [["enabled", enabled], ["capture", capture], ["sessions", sessions], ["agent", agent], ["awake", awake], ["keepAwake", keepAwake]] as const) {
      if (value && this.sent[key] !== value) { this.sent[key] = value; this.bridge.send(value); }
    }
  }

  /** Each display at its share of the largest viewer's stage; a bridge that reports no displays captures its main display to fit the stage. */
  private capture(viewers: Viewer[], fps: number) {
    const displays = this.state.displays;
    if (!displays.length) return { type: "capture", on: true, maxWidth: clamp(Math.max(...viewers.map(item => item.width)), 320, 1920),
      maxHeight: clamp(Math.max(...viewers.map(item => item.height)), 240, 1200), fps };
    const box = arrangement(displays), scale = Math.max(...viewers.map(item => Math.min(item.width / box.width, item.height / box.height)));
    return { type: "capture", on: true, fps, displays: displays.map(display => ({ id: display.id,
      maxWidth: clamp(Math.round(display.width * scale), 64, 1920), maxHeight: clamp(Math.round(display.height * scale), 64, 1200) })) };
  }
}

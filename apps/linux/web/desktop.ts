import { api, APIError, failed, formDialog, nativeShell, privateConnection, revealButton, toast } from "./client";
import { ControlView, type AgentLine, type ControlInput } from "./control-view";
import type { PageHost } from "./capabilities";
import { callout, cardChip, cardHead, setChip } from "./computer-card";
import { DesktopDisplays } from "./desktop-displays";
import { h, icon } from "./dom";
import { hostText, spacedLatin, t, type StringKey } from "./i18n";
import { explain, sentence } from "./explain";
import { appShellOn } from "./overlay-kit";
import { haptic } from "./overlay-kit";
import { TouchReader, type PointerWay } from "./screen-gestures";
import { bindPointer, type PointerInput, type Zoom } from "./stage-input";

/** Decisions 0049 and 0052: the L1 Desktop page. A paired device sees and controls every display of the Host computer; on the Host computer itself
 * the page turns it on or off and previews its screens. */
export type DesktopDisplay = { id: number; name: string; x: number; y: number; width: number; height: number; main: boolean };
export type DesktopStatus = { name: string; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; locked: boolean;
  guide?: string;
  watchTalk?: { chat: number; task: string; viewer?: string };
  display: { width: number; height: number } | null; displays?: DesktopDisplay[]; local: boolean; sessions: { device: string; since: string; you: boolean }[];
  /** `by` (decision 0092): what a paused agent waits for: a device in control, or someone at the computer itself. */
  agent?: { chat: string; mainChat?: true; state: "working" | "paused" | "stopped"; by?: "control" | "local"; touched?: true } | null;
  /** Decision 0059: a locked Mac can be unlocked from the screen's lock panel. */
  unlock?: boolean; quickUnlock?: string | null };
export type DesktopFrame = { data: string; width: number; height: number; display?: number; stamp?: string };
export type ComputerUseStatus = { name: string; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; locked: boolean; local: boolean;
  /** Decision 0058: how the Mac gets past its lock screen when the agent needs it. */
  /** Decision 0309: `alone`: whether work beside the chats may unlock it by itself; `last`: its newest entry in the record. */
  unlock?: { saved: boolean; choice: "saved" | "manual" | null; alone?: boolean; last?: Unlock | null };
  /** Decision 0300: whether macOS lets OpenOx read Terminal's tabs; missing where the Mac app can't. */
  terminalTabs?: "allowed" | "ask" | "denied" | "closed" };
/** macOS asks at the Mac, once; after a no it opens the setting instead. */
export const askTerminalTabs = () => api("/api/computer/permissions", { method: "POST", json: { terminalTabs: true } });
type Input = PointerInput | ControlInput;
type Ended = "stopped" | "off" | "revoked" | "bridge";

const gestureLimit = 200;
const releases = (input: Input) => input.type === "modifiers" ? !input.held.length : input.type === "mouse" ? input.kind === "up" || input.kind === "cancel"
  : input.type === "touch" && input.events.every(event => event.kind === "end" || event.kind === "cancel");

let view: DesktopView | undefined;
export function closeDesktopView() { view?.close(); view = undefined; }
/** Decision 0064 (C11): while the Host can't be reached the screen says it's paused and why, and full-screen control closes; null when it's back. */
let awayNote: string | null = null;
export function desktopAway(note: string | null) { awayNote = note; view?.away(note); }
/** control: open straight into control, as from the Browsers tab's Desktop card. section: the Computer page's screen sharing (decision 0054),
 * which shows the title and what OpenOx is doing on the Mac itself. */
/** Decision 0088: the Computer page's screen, where the page is from the device's point of view: the agent's name for the lines under it, and its Activity. */
export type SimpleScreen = { agent(): string; openActivity(): void };
/** Decision 0092: taking over from the agent: its name, the kind of computer, and where Done goes when control was opened from a chat. */
export type TakeOver = { agent(): string; mac: boolean; leave?(): void; webWatchTalk?: boolean; fromChat?: number };
export function renderDesktop(context: PageHost, control = false, section?: HTMLElement, simple?: SimpleScreen, takeOver?: TakeOver) {
  closeDesktopView();
  view = new DesktopView(context, control && !awayNote, section, simple, takeOver);
  // Opened while the Host can't be reached, it starts paused (and loads once it's back).
  if (awayNote) view.away(awayNote);
  else void view.start();
}

/** Decision 0088: the agent's name came in; the line under the screen says it. */
export function refreshDesktopAgent() { view?.refreshAgent(); }

/** Turns remote control on or off from the Host computer itself, after a confirmation; on, it asks the Mac app for the macOS permissions it lacks. */
export async function setRemoteControl(enabled: boolean): Promise<DesktopStatus | null> {
  const confirmed = await formDialog({ title: t(enabled ? "desktopTurnOnTitle" : "desktopTurnOffTitle"), message: t(enabled ? "desktopTurnOnBody" : "desktopTurnOffBody"),
    confirm: t(enabled ? "desktopTurnOn" : "desktopTurnOff"), destructive: !enabled, testID: enabled ? "desktop-turn-on-dialog" : "desktop-turn-off-dialog" });
  if (!confirmed) return null;
  try {
    const status = await api<DesktopStatus>("/api/computer/remote", { method: "PUT", json: { enabled } });
    if (enabled && status.bridge && (!status.screen || !status.accessibility)) await api("/api/computer/permissions", { method: "POST" }).catch(() => {});
    return status;
  } catch (error) { failed(error); return null; }
}

/** Decision 0058: the Mac password goes straight to the Mac app, which checks it and keeps it in its Keychain. */
export async function saveMacPassword(name: string) {
  if (!privateConnection()) {
    await formDialog({ title: t("unlockInsecureTitle"), message: t("unlockInsecureBody", { host: name }), confirm: t("ok"), cancel: false, testID: "unlock-insecure-dialog" });
    return false;
  }
  const saved = await formDialog({ title: t("unlockSaveTitle"), message: t("unlockSaveBody"), testID: "unlock-dialog", confirm: t("unlockSaveConfirm"),
    fields: [{ name: "password", label: t("unlockPasswordLabel"), kind: "password", testID: "unlock-password", reveal: appShellOn() }],
    submit: async values => {
      try { await api("/api/computer/agent/unlock/password", { method: "POST", json: { password: String(values.password ?? "") } }); }
      catch (error) { throw error instanceof APIError ? new Error(hostText(error.message)) : error; }
    } }).catch(error => { failed(error); return false; });
  if (saved) toast(t("unlockSavedToast", { host: name }));
  return saved;
}
/** Decision 0309: one time OpenOx unlocked the Mac: for what, what was used there, for how long it was open, and how that ended. */
export interface Unlock { at: string; for: "look" | "step" | "request" | "asked" | "device"; name: string; mainChat?: boolean; temporary?: boolean; gone?: boolean; saw: { app: string; title?: string }[]; more?: boolean; seconds?: number; end?: "locked" | "touched" | "kept" | "theirs" | "open" | "passed" }

/** Decision 0059: unlocks the Mac once with its password, typed here. The Mac app checks it, types it at the lock screen and keeps nothing. */
export async function unlockFromHere(name: string) {
  if (!privateConnection()) {
    await formDialog({ title: t("unlockInsecureTitle"), message: t("unlockHereInsecure", { host: name }), confirm: t("ok"), cancel: false, testID: "unlock-insecure-dialog" });
    return false;
  }
  const done = await formDialog({ title: t("unlockHereTitle", { host: name }), message: t("unlockHereBody"), testID: "unlock-here-dialog", confirm: t("unlockHereConfirm"),
    fields: [{ name: "password", label: t("unlockPasswordLabel"), kind: "password", testID: "unlock-here-password", reveal: appShellOn() }],
    submit: async values => { await sendUnlock(String(values.password ?? "")); } }).catch(error => { failed(error); return false; });
  if (done) toast(t("unlockHereToast", { host: name }));
  return done;
}
async function sendUnlock(password: string) {
  try { await api("/api/computer/unlock", { method: "POST", json: { password } }); }
  catch (error) { throw error instanceof APIError ? Object.assign(new Error(hostText(error.message)), { status: error.status }) : error; }
}
export async function removeMacPassword(name: string) {
  try { await api("/api/computer/agent/unlock/password", { method: "DELETE" }); toast(t("unlockRemovedToast", { host: name })); return true; }
  catch (error) { failed(error); return false; }
}

export async function setComputerUse(enabled: boolean): Promise<ComputerUseStatus | null> {
  const confirmed = await formDialog({ title: t(enabled ? "connAgentOnTitle" : "connAgentOffTitle"), message: t(enabled ? "connAgentOnBody" : "connAgentOffBody"),
    confirm: t(enabled ? "desktopTurnOn" : "desktopTurnOff"), destructive: !enabled, testID: enabled ? "computer-use-on-dialog" : "computer-use-off-dialog" });
  if (!confirmed) return null;
  try {
    const status = await api<ComputerUseStatus>("/api/computer/agent", { method: "PUT", json: { enabled } });
    if (enabled && status.bridge && (!status.screen || !status.accessibility)) await api("/api/computer/permissions", { method: "POST" }).catch(() => {});
    return status;
  } catch (error) { failed(error); return null; }
}

/** Decision 0088: on a paired device the simple page says "the computer" and what to do there, never the Host's name. */
const plainLines: Partial<Record<StringKey, StringKey>> = { desktopOffRemote: "computerSharingOff", desktopNoBridge: "computerNoApp",
  desktopNoScreen: "computerNoScreenPermission", desktopNoAccessibility: "computerNoControlPermission", desktopAsleep: "computerScreenAsleep",
  desktopConnecting: "computerConnectingScreen", desktopLocked: "computerLockedNow", desktopLockedScreen: "computerLockedScreenNow", desktopLockTitle: "computerLockTitleNow",
  desktopStopped: "computerStoppedThere", desktopTurnedOff: "computerTurnedOffThere", desktopScreen: "computerTheScreen" };
const coarsePointer = () => matchMedia("(pointer: coarse)").matches;

class DesktopView {
  private readonly context: PageHost;
  private readonly page: HTMLElement;
  private readonly host: HTMLElement;
  private readonly status: HTMLElement;
  private readonly agent: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly screens: DesktopDisplays;
  private readonly strip: HTMLElement;
  private readonly preview: HTMLElement;
  private readonly previewScreens: DesktopDisplays;
  private readonly previewNote: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly controlButton: HTMLButtonElement;
  private readonly controlView: ControlView;
  // The Computer page's Screen sharing card (decision 0054): a header chip, a one-line lead and callouts for what needs the person.
  private readonly cards: boolean;
  // Decision 0088: the simple page's screen on a paired device: a tap opens control, a hint says so, and the agent's task sits under it.
  private readonly simple?: SimpleScreen;
  private readonly takeOver?: TakeOver;
  /** Decision 0092: full-screen control is open but the agent has the computer: nothing is sent until Take over. */
  private watchingAgent = false;
  /** Decision 0092: the line's take action while watching (Take over, or Take control once the agent isn't using the computer). */
  private watchAction?: string;
  /** Decision 0092: a Hand back on its way: nothing but releases goes to the computer meanwhile. */
  private handingBack = false;
  private leaveTo?: () => void;
  private readonly section?: HTMLElement;
  private readonly tapHint: HTMLElement;
  private readonly agentNow: HTMLElement;
  /** Decision 0305: over the screen: that it's connecting, that it's locked, and what the agent is doing. */
  private readonly over = h("div", { className: "desktop-over", "data-testid": "desktop-over" });
  private tap?: { id: number; x: number; y: number; at: number; extra: boolean };
  private actionsHome?: HTMLElement | null;
  private agentShown = "";
  private readonly pointers = new Set<number>();
  private readonly chip: HTMLElement;
  private readonly lead: HTMLElement;
  private readonly notes: HTMLElement;
  // Decision 0059: a locked Mac shows this over its screen instead of black, with a field to unlock it from here.
  private readonly lock: HTMLElement;
  private readonly lockTitle: HTMLElement;
  private readonly lockBody: HTMLElement;
  private readonly lockForm: HTMLFormElement;
  private readonly lockPassword: HTMLInputElement;
  private readonly lockButton: HTMLButtonElement;
  private readonly lockStatus: HTMLElement;
  private readonly lockInsecure: HTMLElement;
  private unlocking = false;
  private rendered = false;
  // Decision 0070 (app shell, on a private connection): a locked Mac keeps its picture. "waiting" right after it locks, "picture" while its lock screen
  // shows (the latest frame isn't black), "panel" after 3 s of black or nothing (0059's panel). The screen sends a frame only when it changes, so a still
  // lock screen stays lit.
  private lockView: "none" | "waiting" | "picture" | "panel" = "none";
  private lockedAt = 0;
  private lockFrame: "none" | "lit" | "dark" = "none";
  private darkSince = 0;
  private lockTimer?: ReturnType<typeof setInterval>;
  // Frames in the first 800 ms after the lock may still be its desktop: the newest of each screen is held back, then shown (a still lock screen sends one).
  private readonly held = new Map<number, DesktopFrame>();
  private holdTimer?: ReturnType<typeof setTimeout>;
  // The newest frame of each screen while it's locked, for the lit-or-black check, which reads these copies and never the pictures shown: on the iPhone,
  // decoding a shown picture or drawing it elsewhere made WebKit paint it blank until it was decoded again, so a moving lock screen flashed black with every
  // frame (the owner's recording of 12-06). Each check decodes a whole picture, so one runs at a time and at most every half second (enough for 3 s of
  // black); frames that come meanwhile are checked next.
  private readonly lockCopies = new Map<number, string>();
  private checking = false;
  private recheck = false;
  private lastCheck = 0;
  private checkTimer?: ReturnType<typeof setTimeout>;
  private readonly lockBar: HTMLElement;
  private readonly barUnlock: HTMLButtonElement;
  private readonly lockReveal: HTMLButtonElement & { reset(): void };
  private readonly paused = h("div", { className: "desktop-paused", role: "status", hidden: true, "data-testid": "desktop-paused" },
    h("span", { className: "desktop-lock-icon", "aria-hidden": "true" }, icon("pause", 22)), h("p", { className: "desktop-lock-title", "data-testid": "desktop-paused-note" }));
  private pausedNote: string | null = null;
  // Decision 0064 (Z4): while the screen is zoomed, − / percent / + over its corner; the percent goes back to the whole screen.
  private readonly zoomLevel = h("button", { type: "button", className: "desktop-zoom-level", "data-testid": "desktop-zoom-level", "aria-label": t("desktopZoomFit"),
    title: t("desktopZoomFit"), onclick: () => this.zoomReset() });
  private readonly zoomBar = h("div", { className: "desktop-zoom", role: "toolbar", "aria-label": t("desktopZoom"), hidden: true, "data-testid": "desktop-zoom" },
    h("button", { type: "button", className: "desktop-zoom-tool", "data-testid": "desktop-zoom-out", "aria-label": t("desktopZoomOut"), title: t("desktopZoomOut"),
      onclick: () => this.zoomStep(0.8) }, icon("minus", 16)),
    this.zoomLevel,
    h("button", { type: "button", className: "desktop-zoom-tool", "data-testid": "desktop-zoom-in", "aria-label": t("desktopZoomIn"), title: t("desktopZoomIn"),
      onclick: () => this.zoomStep(1.25) }, icon("plus", 16)));
  private events?: EventSource;
  private watchFrame = false;
  private current?: DesktopStatus;
  private control = false;
  // Decision 0069: in the app shell, touches while controlling are read as Trackpad or Touch.
  private readonly reader?: TouchReader;
  private told = false;
  private wantControl: boolean;
  private closed = false;
  private outbox: Input[] = [];
  private pumping = false;
  private retry?: ReturnType<typeof setTimeout>;
  private resizing?: ReturnType<typeof setTimeout>;
  private readonly onVisibility = () => { if (document.visibilityState === "hidden") this.disconnect(); else void this.start(); };
  // A new size reconnects only when it asks for noticeably larger or smaller frames, and then without a gap (connect's handover).
  private readonly onResize = () => {
    clearTimeout(this.resizing);
    this.resizing = setTimeout(() => {
      if (this.events && this.resized()) this.connect(true);
      else if (this.takeOver?.webWatchTalk) this.renderTakeOver();
    }, 400);
  };
  private requested?: { width: number; height: number };

  constructor(context: PageHost, control: boolean, section?: HTMLElement, simple?: SimpleScreen, takeOver?: TakeOver) {
    this.context = context;
    this.wantControl = control;
    this.takeOver = takeOver;
    this.leaveTo = takeOver?.leave;
    this.cards = !!section;
    this.simple = section ? simple : undefined;
    this.section = section;
    this.tapHint = h("button", { type: "button", className: "desktop-tap-hint", hidden: true, "data-testid": "desktop-tap-hint" });
    this.agentNow = h("p", { className: "desktop-agent-now", role: "status", hidden: true, "data-testid": "computer-agent-now" });
    this.chip = cardChip("computer-screen-chip");
    this.lead = h("p", { className: "computer-card-lead", "data-testid": "computer-screen-lead" });
    this.notes = h("div", { className: "computer-card-notes", "data-testid": "computer-screen-notes" });
    this.stage = h("div", { className: "desktop-stage", tabindex: 0, hidden: true, "data-testid": "desktop-stage" });
    this.screens = new DesktopDisplays(this.stage);
    this.lockTitle = h("p", { className: "desktop-lock-title", "data-testid": "desktop-lock-title" });
    this.lockPassword = h("input", { type: "password", className: "desktop-lock-input", name: "password", autocomplete: "current-password", autocapitalize: "off",
      spellcheck: "false", enterkeyhint: "go", "aria-label": t("unlockPasswordLabel"), placeholder: t("unlockPasswordLabel"), "data-testid": "desktop-lock-password" }) as HTMLInputElement;
    this.lockButton = h("button", { type: "submit", className: "button primary small", "data-testid": "desktop-lock-unlock" }, t("unlockHereConfirm")) as HTMLButtonElement;
    // Decision 0070: Show and Hide, so a slip on a phone's keyboard can be seen before it's sent.
    this.lockReveal = revealButton(this.lockPassword, "desktop-lock-reveal");
    this.lockForm = h("form", { className: "desktop-lock-form", onsubmit: (event: Event) => { event.preventDefault(); void this.unlock(); } },
      appShellOn() ? h("span", { className: "desktop-lock-field" }, this.lockPassword, this.lockReveal) : this.lockPassword, this.lockButton) as HTMLFormElement;
    this.lockStatus = h("p", { className: "desktop-lock-status", role: "status", "data-testid": "desktop-lock-status" });
    this.lockInsecure = h("p", { className: "desktop-lock-body", "data-testid": "desktop-lock-insecure", hidden: true });
    this.lockBody = h("p", { className: "desktop-lock-body", "data-testid": "desktop-lock-body" });
    this.lock = h("div", { className: "desktop-lock", role: "group", hidden: true, "data-testid": "desktop-lock" },
      h("span", { className: "desktop-lock-icon", "aria-hidden": "true" }, icon("lock", 22)), this.lockTitle, this.lockBody, this.lockForm, this.lockInsecure, this.lockStatus);
    // Decision 0070: over the Mac's own lock screen, a slim bar says it's locked, with Unlock from here.
    this.lockBar = h("div", { className: "desktop-lock-bar", role: "status", hidden: true, "data-testid": "desktop-lock-bar" },
      h("span", { className: "desktop-lock-bar-icon", "aria-hidden": "true" }, icon("lock", 15)), h("span", { className: "desktop-lock-bar-text", "data-testid": "desktop-lock-bar-text" }),
      h("button", { type: "button", className: "desktop-lock-bar-unlock", "data-testid": "desktop-lock-bar-unlock",
        onclick: (event: Event) => {
          if (!this.phoneLock()) void unlockFromHere(this.current?.name ?? "");
          else if (event.isTrusted) void this.unlockFromControl();
        } }, t("lockBarUnlock")));
    // Nothing in the panel or the bar reaches the stage, so a tap or a key there never becomes the Mac's input or takes focus from the field.
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "wheel", "contextmenu", "click", "dblclick",
      "keydown", "keyup", "keypress", "beforeinput", "input", "paste", "compositionstart", "compositionend"])
      for (const part of [this.lock, this.lockBar]) part.addEventListener(type, event => event.stopPropagation());
    this.strip = h("div", { className: "personal-tabs desktop-displays", role: "group", "aria-label": t("desktopDisplays"), hidden: true, "data-testid": "desktop-displays" });
    this.previewScreens = new DesktopDisplays(h("div", { className: "desktop-preview-screens", "data-testid": "desktop-preview-screens" }));
    this.previewNote = h("p", { className: "desktop-preview-note muted", "data-testid": "desktop-preview-note" }, t("desktopPreviewNoScreen"));
    this.preview = h("section", { className: "desktop-preview", hidden: true, "aria-labelledby": "desktop-preview-title", "data-testid": "desktop-preview" },
      h(section ? "h3" : "h2", { className: "desktop-preview-title", id: "desktop-preview-title" }, t("desktopPreview")), this.previewScreens.element, this.previewNote);
    this.host = h("p", { className: "desktop-host muted", "data-testid": "desktop-host" });
    this.status = h("p", { className: "desktop-status", role: "status", "data-testid": "desktop-status" }, t("personalLoading"));
    this.agent = h("p", { className: "desktop-agent muted", role: "status", hidden: true, "data-testid": "desktop-agent" });
    this.actions = h("div", { className: section ? "computer-card-action" : "desktop-actions", "data-testid": "desktop-actions" });
    this.controlButton = h("button", { type: "button", className: "button primary", "data-testid": "desktop-control", onclick: () => this.setControl(!this.control) }, t("desktopControl"));
    // Decision 0055: Control opens the full-screen view, which has the keys, the keyboard and the ways around the Mac.
    this.controlView = new ControlView({ name: () => this.current?.name ?? "", locked: () => this.current?.locked !== false, stage: this.stage, displays: () => this.screens.displays,
      zoomed: () => this.screens.zoom, zoom: id => this.zoom(id), send: input => this.send(input), release: () => this.release(), end: () => void this.leaveControl(),
      zoomLevel: () => this.screens.magnification, zoomToggle: () => this.zoomToggle(), wayChanged: way => this.wayChanged(way), pickScreens: () => this.screens.pickable,
      touched: () => this.noteWatching() });
    // Decision 0070: watching a locked Mac, Unlock from here sits beside Control; in control, it's on the bar over the lock screen.
    this.barUnlock = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "desktop-bar-unlock",
      onclick: () => void unlockFromHere(this.current?.name ?? "") }, t("lockBarUnlock")) as HTMLButtonElement;
    this.bar = h("div", { className: "desktop-bar", hidden: true, "data-testid": "desktop-bar" }, this.controlButton, this.barUnlock);
    this.page = h("div", { className: "muse-desktop-page", "data-testid": "desktop-page", "data-mode": "watch" },
      section ? null : h("header", { className: "muse-desktop-head" }, h("h1", {}, t("museDesktop")), this.host),
      section ? this.lead : null, section ? this.notes : null,
      this.status, section ? null : this.agent, section ? null : this.actions, this.preview, this.strip,
      this.simple ? h("div", { className: "desktop-stage-wrap" }, this.stage, this.over, this.tapHint) : this.stage, this.simple ? this.agentNow : null, this.bar);
    if (section) section.replaceChildren(cardHead("computer-screen", "monitor", t("computerScreenSharing"), this.chip, this.actions), this.page);
    else context.main.replaceChildren(this.page);
    this.actionsHome = this.actions.parentElement;
    // Zooming asks for sharper frames once it settles (a reconnect without a gap).
    const zoom: Zoom = { scale: () => this.screens.magnification, zoomBy: (factor, x, y) => { this.screens.zoomBy(factor, x, y); this.markZoom(); },
      panBy: (dx, dy) => this.screens.panBy(dx, dy), settle: () => { this.screens.settle(); this.markZoom(); this.onResize(); }, reset: () => this.zoomReset() };
    if (appShellOn()) {
      this.reader = new TouchReader({ stage: this.stage, layer: () => this.controlView.open ? this.controlView.element : null, way: () => this.controlView.way,
        point: (x, y, clamp, display) => this.screens.point(x, y, clamp, display), client: spot => this.screens.clientPoint(spot.display, spot.x, spot.y),
        only: () => this.screens.alone, send: input => this.send(input), zoom, clicked: () => this.controlView.clicked(), haptic });
      // The drawn pointer stays on its place of the Mac's screen through zooms, moves of the view and new sizes.
      this.screens.onLayout = () => { this.reader?.redraw(); this.controlView.clearPoint(); };
    }
    if (this.simple) this.bindTap();
    bindPointer(this.stage, { point: (x, y, clamp, display) => this.screens.point(x, y, clamp, display), frameHeight: () => this.screens.frameHeight,
      send: input => this.send(input), beforeInput: () => this.controlView.flush(), controlling: () => this.control, zoom,
      reader: () => this.reader && this.control && this.controlView.open ? this.reader : undefined });
    // The bar is the viewer's own: nothing on it reaches the stage, so it never becomes the Mac's input.
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "touchstart", "touchmove", "wheel", "contextmenu", "click", "dblclick", "keydown", "keyup",
      "gesturestart", "gesturechange", "gestureend"])
      this.zoomBar.addEventListener(type, event => event.stopPropagation());
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("resize", this.onResize);
  }

  away(note: string | null) {
    if (this.closed) return;
    const was = this.pausedNote;
    this.pausedNote = note;
    this.stage.toggleAttribute("data-paused", !!note);
    if (!note) {
      this.paused.hidden = true;
      this.renderTap();
      if (was) void this.start();
      return;
    }
    if (!was) { clearTimeout(this.retry); this.setControl(false); this.disconnect(); }
    // Nothing here can be done until the Host is back: no Try again or Control, and the chip doesn't say it's on.
    this.actions.replaceChildren();
    this.bar.hidden = true;
    if (this.cards) setChip(this.chip, t("connPresenceOffline"), "off");
    this.paused.querySelector("p")!.textContent = note;
    if (this.paused.parentElement !== this.stage) this.stage.append(this.paused);
    this.paused.hidden = false;
    this.status.textContent = note;
    // Over the screen it would say it a second time.
    this.status.hidden = this.status.parentElement === this.over;
    this.renderTap();
  }

  /** Decision 0305: while the screen shows, its lines float on it, so it doesn't move when one comes or goes. Without a screen they stand in the page. */
  private placeLines() {
    if (!this.simple || !document.documentElement.hasAttribute("data-safe-space")) return;
    const over = this.client() && !this.stage.hidden, there = this.status.parentElement === this.over;
    if (over && !there) this.over.append(this.status, this.agentNow);
    else if (!over && there) { this.preview.before(this.status); this.over.parentElement!.after(this.agentNow); }
  }

  close() {
    clearInterval(this.lockTimer);
    clearTimeout(this.holdTimer);
    clearTimeout(this.checkTimer);
    const release = this.reader?.reset();
    if (release) this.send(release);
    this.controlView.hide();
    this.closed = true;
    this.disconnect();
    clearTimeout(this.retry); clearTimeout(this.resizing);
    this.screens.close(); this.previewScreens.close();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("resize", this.onResize);
  }

  async start() {
    if (this.closed || document.visibilityState === "hidden") return;
    clearTimeout(this.retry);
    if (this.pausedNote) return;
    try {
      this.current = await api<DesktopStatus>("/api/computer");
    } catch (error) {
      if (this.closed || this.pausedNote) return;
      // Decision 0064: in the app shell no raw error text; elsewhere the Host's own words, as before.
      this.status.textContent = appShellOn() ? sentence(explain(error)) : hostText(error instanceof Error ? error.message : String(error));
      this.actions.replaceChildren(this.retryButton());
      return;
    }
    if (this.closed || this.pausedNote) return;
    this.render(this.current);
    if (!this.current.local && this.watchable(this.current) && !this.events) this.connect();
  }

  private watchable(status: DesktopStatus) { return status.enabled && status.bridge && status.screen; }

  /** Decision 0088: the simple page on a paired device (not the Host computer itself). */
  private client() { return !!this.simple && this.current?.local === false; }

  /** A line about the computer: its name, or on the simple page of a paired device, "the computer". */
  private say(key: StringKey, name: string) {
    const plain = this.client() ? key === "desktopLockedScreen" && !coarsePointer() ? "computerLockedScreenNowMouse" : plainLines[key] : undefined;
    return plain ? t(plain) : t(key, { name });
  }

  /** A tap, a click, or Enter or Space opens control: only while the screen shows (not the lock panel, where control could send nothing), can be
   * controlled and isn't being controlled. */
  private tappable() {
    return this.client() && !this.control && !this.controlView.open && !this.stage.hidden && this.lock.hidden && !this.pausedNote && this.current?.accessibility === true
      && !this.unlocking;
  }

  private bindTap() {
    // A tap is one pointer, put down and lifted within 600 ms and 10 px; a second finger (a pinch) or a drag isn't.
    this.stage.addEventListener("pointerdown", event => {
      this.pointers.add(event.pointerId);
      if (this.pointers.size > 1) { if (this.tap) this.tap.extra = true; return; }
      this.tap = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, extra: false };
    });
    const lifted = (event: PointerEvent) => {
      this.pointers.delete(event.pointerId);
      const tap = this.tap;
      if (!tap || tap.id !== event.pointerId) return;
      this.tap = undefined;
      if (event.type !== "pointerup" || tap.extra || event.timeStamp - tap.at > 600 || Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) return;
      if (event.button > 0 || !this.tappable()) return;
      this.openControl();
    };
    this.stage.addEventListener("pointerup", lifted);
    this.stage.addEventListener("pointercancel", lifted);
    // Enter or Space on the screen or on its Tap to control button; a click on the button (a tap there, VoiceOver's activation) opens it too.
    const byKey = (event: KeyboardEvent) => {
      if ((event.key !== "Enter" && event.key !== " ") || event.repeat || event.metaKey || event.ctrlKey || event.altKey || !this.tappable()) return;
      event.preventDefault();
      event.stopPropagation();
      this.holdKey(event.key);
      this.openControl();
    };
    this.stage.addEventListener("keydown", byKey);
    this.tapHint.addEventListener("keydown", byKey);
    this.tapHint.addEventListener("click", () => { if (this.tappable()) this.openControl(); });
  }

  /** The key that opened control is held while full-screen control takes the focus: its repeats and its key-up are dropped, never the computer's. */
  private holdKey(key: string) {
    const drop = (event: KeyboardEvent) => {
      if (event.key !== key) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === "keyup") done();
    };
    const done = () => { removeEventListener("keydown", drop, true); removeEventListener("keyup", drop, true); removeEventListener("blur", done); };
    addEventListener("keydown", drop, true);
    addEventListener("keyup", drop, true);
    addEventListener("blur", done);
  }

  /** After the event that asked for it has gone by, so none of it reaches the computer. */
  private openControl() {
    haptic("selection");
    setTimeout(() => { if (this.tappable()) this.setControl(true); }, 0);
  }

  /** "Tap to control" on the screen ("Click" with a mouse): the button that opens control, beside a tap anywhere on the screen. */
  private renderTap() {
    if (!this.simple) return;
    const tappable = this.tappable();
    this.tapHint.hidden = !tappable;
    this.stage.parentElement?.toggleAttribute("data-tappable", tappable);
    this.tapHint.textContent = t(coarsePointer() ? "computerTapToControl" : "computerClickToControl");
    // No Control button on a paired device: the screen is the control. The bar stays for Unlock from here, but not while the computer can't be reached.
    if (this.client()) { this.controlButton.hidden = true; this.syncBar(); }
  }

  private syncBar() { this.bar.hidden = this.stage.hidden || this.barUnlock.hidden || !!this.pausedNote; }

  refreshAgent() { if (this.client() && this.current) this.renderAgentNow(this.current.agent?.state === "stopped" ? null : this.current.agent); }

  /** Decision 0088: "{agent} is using it now for “{chat}”." with See activity, under a paired device's screen. */
  private renderAgentNow(agent: DesktopStatus["agent"] | null) {
    const chat = agent ? agent.mainChat ? t("museMainChat") : agent.chat || t("untitled") : "";
    // Drawn again only when what it says changes: the Host's updates come every step, and the button must stay put under a finger or the focus.
    const key = agent ? JSON.stringify([agent.state, chat, this.simple!.agent(), !!this.takeOver]) : "";
    if (key === this.agentShown) return;
    this.agentShown = key;
    this.agentNow.hidden = !agent;
    if (!agent) { this.agentNow.replaceChildren(); return; }
    // Decision 0092: a paused agent waits for the computer to be handed back, here as anywhere.
    if (this.takeOver && agent.state === "paused") {
      this.agentNow.replaceChildren(h("span", {}, spacedLatin(t("computerAgentWaiting", { agent: this.simple!.agent() }))), " ",
        h("button", { type: "button", className: "link-button", "data-testid": "computer-agent-now-hand-back", onclick: () => void this.handBack() }, t("takeOverHandBack")));
      return;
    }
    this.agentNow.replaceChildren(h("span", {}, spacedLatin(t(agent.state === "paused" ? "computerAgentPausedNow" : "computerAgentUsing", { agent: this.simple!.agent(), chat }))), " ",
      h("button", { type: "button", className: "link-button", "data-testid": "computer-agent-now-activity", onclick: () => this.simple!.openActivity() }, t("computerSeeActivity")));
  }

  private retryButton() {
    return h("button", { type: "button", className: `button secondary${this.cards ? " small" : ""}`, "data-testid": "desktop-retry", onclick: () => void this.start() }, t("museRetry"));
  }

  private render(status: DesktopStatus, ended?: Ended) {
    const name = status.name;
    if (status.display) this.page.style.setProperty("--desktop-aspect", `${status.display.width} / ${status.display.height}`);
    if (status.local) this.previewScreens.update(status);
    else if (this.screens.update(status)) { this.renderStrip(); this.controlView.refresh(); this.markZoom(); }
    const agent = status.agent?.state === "stopped" ? null : status.agent;
    if (this.simple) {
      this.section!.dataset.view = status.local ? "host" : "client";
      this.renderAgentNow(status.local ? null : agent);
      if (status.local) { if (this.actionsHome && this.actions.parentElement !== this.actionsHome) this.actionsHome.append(this.actions); }
      else if (this.status.parentElement !== this.over && this.status.nextElementSibling !== this.actions) this.status.after(this.actions);
    }
    this.agent.hidden = !agent;
    if (agent) this.agent.textContent = t(agent.state === "paused" ? "desktopAgentPaused" : "desktopAgentWorking", { chat: agent.mainChat ? t("museMainChat") : agent.chat || t("untitled") });
    this.host.textContent = name;
    this.stage.setAttribute("aria-label", this.say("desktopScreen", name));
    this.page.dataset.state = ended ? `ended-${ended}` : status.local ? "local" : !status.enabled ? "off" : !status.bridge ? "no-bridge" : !status.screen ? "no-screen" : status.locked ? "locked" : "ready";
    const showStage = !ended && !status.local && this.watchable(status);
    this.stage.hidden = !showStage;
    this.placeLines();
    this.bar.hidden = !showStage;
    this.renderLock(status, showStage && status.locked && status.unlock === true, !this.rendered);
    this.rendered = true;
    this.strip.hidden = !showStage || this.screens.displays.length < 2;
    if (!status.local) this.preview.hidden = true;
    if (!showStage) this.setControl(false);
    this.renderTap();
    this.renderTakeOver();
    if (this.cards) this.renderCard(status, ended);
    if (ended) {
      this.status.textContent = this.say(ended === "stopped" ? "desktopStopped" : ended === "off" ? "desktopTurnedOff" : ended === "revoked" ? "desktopRevoked" : "desktopNoBridge", name);
      this.actions.replaceChildren(ended === "revoked" ? h("span") : this.retryButton());
      return;
    }
    if (status.local) { this.renderLocal(status); return; }
    if (!status.enabled) { this.status.textContent = this.say("desktopOffRemote", name); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.bridge) { this.status.textContent = this.say("desktopNoBridge", name); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.screen) { this.status.textContent = this.say("desktopNoScreen", name); this.actions.replaceChildren(this.retryButton()); return; }
    if (this.client()) this.actions.replaceChildren();
    else if (this.cards) {
      this.actions.replaceChildren();
      this.notes.replaceChildren(...status.accessibility ? [] : [callout(t("desktopNoAccessibility", { name }), "desktop-no-accessibility")]);
    } else this.actions.replaceChildren(...status.accessibility ? [] : [h("p", { className: "muted", "data-testid": "desktop-no-accessibility" }, t("desktopNoAccessibility", { name }))]);
    this.controlButton.disabled = !status.accessibility;
    if (!status.accessibility) this.setControl(false);
    else if (this.wantControl) { this.wantControl = false; this.setControl(true); }
    const asleep = status.displays !== undefined && status.displays.length === 0;
    this.status.textContent = status.locked ? this.lockedLine(status) : asleep ? this.say("desktopAsleep", name) : !this.screens.live ? this.say("desktopConnecting", name)
      : this.client() && !status.accessibility ? this.say("desktopNoAccessibility", name) : t(this.control ? "desktopInControl" : "desktopWatching", { name });
    // The lock panel says it all (decision 0059). Decision 0088: a paired device's simple page says nothing while the screen just shows.
    this.status.hidden = !this.lock.hidden || this.client() && !status.locked && !asleep && this.screens.live && status.accessibility;
    this.renderTap();
  }

  /** Decision 0070: with its lock screen showing (or about to), the line says how to type at it; otherwise 0059's line. */
  private lockedLine(status: DesktopStatus) {
    if (this.phoneLock()) return this.say("desktopLockTitle", status.name);
    if (this.lockView !== "waiting" && this.lockView !== "picture") return this.say("desktopLocked", status.name);
    return this.say(status.accessibility ? "desktopLockedScreen" : "desktopLockTitle", status.name);
  }

  /** Decision 0070: in control, the bar over the lock screen; watching, Unlock from here beside Control (the line above says how to type at it).
   * Decision 0092: watching the agent in full-screen control, the bar says it's locked, with Unlock from here (typing at it needs control). */
  private syncLock() {
    const watching = this.watchingAgent && this.controlView.open;
    const action = this.lockBar.querySelector<HTMLButtonElement>(".desktop-lock-bar-unlock")!;
    const phone = this.phoneLock();
    this.lockBar.toggleAttribute("data-phone-control", phone);
    action.hidden = phone && (!this.control || !this.current?.quickUnlock || !this.events || !!this.pausedNote);
    action.disabled = phone && this.unlocking;
    action.textContent = t(phone ? "quickUnlockMac" : "lockBarUnlock");
    this.lockBar.hidden = !(this.control || watching) || this.lockView !== "picture";
    if (phone && this.control && this.lockView === "panel") this.lockBar.hidden = false;
    this.lockBar.querySelector(".desktop-lock-bar-text")!.textContent = t(phone && this.unlocking ? "desktopLockUnlocking" :
      phone && this.lockView === "panel" ? "quickUnlockNoPicture" : watching ? "lockBarWatching" : "lockBarText");
    this.barUnlock.hidden = phone || this.control || (this.lockView !== "waiting" && this.lockView !== "picture") || !this.current?.accessibility;
    if (this.client()) this.syncBar();
  }

  private phoneLock() { return this.current?.quickUnlock !== undefined && nativeShell()?.platform === "ios"; }

  private async unlockFromControl() {
    const reference = this.current?.quickUnlock, stream = this.events;
    if (!reference || !stream || this.closed || this.pausedNote || !this.control || !this.current?.locked ||
      !this.ownLockScreen() || document.hidden || this.unlocking) return;
    this.unlocking = true;
    this.syncLock();
    try {
      const reply = await api<{ unlocked: boolean }>("/api/computer/screen/unlock", { method: "POST", json: { reference } });
      if (reply.unlocked !== true) throw new Error(t("quickUnlockUnconfirmed"));
    } catch (error) {
      if (!this.closed && stream === this.events) failed(error);
    } finally {
      this.unlocking = false;
      if (!this.closed) this.syncLock();
    }
  }

  /** Decision 0070: a Mac's own lock screen is shown, and typed at, only in the app shell and on a private connection, as its password is (0059). */
  private ownLockScreen() { return appShellOn() && privateConnection(); }

  /** The card's chip says whether sharing is on and whether something needs the person; the lead says what the section is for. */
  private renderCard(status: DesktopStatus, ended?: Ended) {
    this.lead.textContent = t(status.local ? "computerScreenLeadLocal" : "computerScreenLeadRemote", { name: status.name });
    this.notes.replaceChildren();
    this.status.hidden = false;
    const missing = status.bridge && (!status.screen || !status.accessibility);
    if (!status.enabled || ended === "off" || ended === "revoked") setChip(this.chip, t("computerOff"), "off");
    else if (!status.bridge || ended === "bridge") setChip(this.chip, t("computerNeedsApp"), "attention");
    else if (status.local ? missing : !status.screen) setChip(this.chip, t("computerNeedsPermission"), "attention");
    else if (!status.local && status.locked) setChip(this.chip, t("computerLocked"), "off");
    else setChip(this.chip, t("computerOn"), "on");
  }

  /** Decision 0059: a locked Mac shows this panel over its screen, in the page and in full-screen control, with a field to unlock it from here (only on a
   * secure connection). The displays redraw the stage's contents, so the panel is put back each time. Decision 0070 (app shell, a private connection): its
   * own lock screen shows instead, and the panel only when the picture is black. */
  private renderLock(status: DesktopStatus, locked: boolean, opening = false) {
    if (this.ownLockScreen()) {
      if (!locked) {
        this.lockView = "none";
        clearInterval(this.lockTimer);
        this.lockTimer = undefined;
        clearTimeout(this.holdTimer);
        this.held.clear();
        this.lockCopies.clear();
        this.recheck = false;
        clearTimeout(this.checkTimer);
        this.checkTimer = undefined;
        this.syncLock();
      } else {
        if (this.lockView === "none") {
          // It just locked: held keys go, the old screen goes, and its own lock screen is waited for (3 s) before the panel.
          this.lockView = "waiting";
          this.lockedAt = Date.now();
          this.lockFrame = "none";
          this.lockCopies.clear();
          this.controlView.letGo();
          this.screens.clear();
          clearInterval(this.lockTimer);
          this.lockTimer = setInterval(() => this.decideLock(), 1_000);
          this.held.clear();
          clearTimeout(this.holdTimer);
          this.holdTimer = setTimeout(() => this.showHeld(), 800);
          // Decision 0060's way: a Computer page that opens on a locked Mac brings Control and Unlock from here into view, clear of the tab bar, and with
          // them the screen above (and the panel, if it comes).
          if (opening && this.cards) for (const delay of [0, 400]) setTimeout(() => { if (this.lockView === "waiting" || this.lockView === "picture") this.bar.scrollIntoView({ block: "nearest" }); }, delay);
        }
        if (this.lockBar.parentElement !== this.stage) this.stage.append(this.lockBar);
        this.syncLock();
        // The lock screen takes input like the Mac's own; waiting or behind the panel, nothing goes.
        this.stage.toggleAttribute("data-locked", this.lockView !== "picture");
        if (this.lockView !== "panel") {
          if (!this.lock.hidden) {
            this.lock.hidden = true; this.lockPassword.value = ""; this.lockReveal.reset(); this.lockStatus.textContent = ""; delete this.lockStatus.dataset.error;
          }
          return;
        }
      }
    }
    this.stage.toggleAttribute("data-locked", locked);
    if (this.phoneLock() && locked) {
      this.lock.hidden = true;
      this.syncLock();
      return;
    }
    if (!locked) {
      if (!this.lock.hidden) {
        this.lock.hidden = true;
        this.lockPassword.value = "";
        this.lockReveal.reset();
        this.lockStatus.textContent = "";
        delete this.lockStatus.dataset.error;
      }
      return;
    }
    if (this.lock.parentElement !== this.stage) this.stage.append(this.lock);
    // Held keys are let go as the Mac locks, so the keys panel doesn't show them held; its last screen image goes (decision 0060), so nothing shows through.
    if (this.lock.hidden) { this.controlView.letGo(); this.screens.clear(); }
    this.lock.hidden = false;
    // Decision 0060: a Computer page that opens on a locked Mac brings the panel into view, clear of the tab bar (again once the cards above have drawn).
    // With the app shell, a page that can't send the password (no field) brings the whole panel, so its explanation can be read.
    if (opening && this.cards) for (const delay of [0, 400])
      setTimeout(() => { if (!this.lock.hidden) (appShellOn() && this.lockForm.hidden ? this.lock : this.lockForm).scrollIntoView({ block: "nearest" }); }, delay);
    this.lockTitle.textContent = this.say("desktopLockTitle", status.name);
    const secure = privateConnection();
    this.lockBody.textContent = t(this.ownLockScreen() ? "desktopLockBodyDark" : appShellOn() ? "desktopLockBodyNotPrivate" : secure ? "desktopLockBody" : "desktopLockBodyInsecure");
    this.lockForm.hidden = !secure;
    this.lockInsecure.hidden = secure;
    this.lockInsecure.textContent = secure ? "" : t("desktopLockInsecure");
  }

  /** Decision 0070: whether the newest frames are the lock screen or black (a secure screen saver, a display still asleep), from tiny copies of them. */
  private checkLock() {
    if (this.checking) { this.recheck = true; return; }
    const wait = this.lastCheck + 500 - Date.now();
    if (wait > 0) {
      this.checkTimer ??= setTimeout(() => { this.checkTimer = undefined; if (this.lockView !== "none" && !this.closed) this.checkLock(); }, wait);
      return;
    }
    this.lastCheck = Date.now();
    // A check still running when the Mac unlocks, or locks again, says nothing about the new lock.
    const session = this.lockedAt;
    const screens = new Set(this.screens.displays.map(display => display.id ?? -1));
    const copies = [...this.lockCopies].filter(([display]) => screens.has(display)).map(([, data]) => {
      const copy = new Image();
      copy.src = `data:image/jpeg;base64,${data}`;
      return copy;
    });
    this.checking = true;
    void Promise.all(copies.map(copy => copy.decode().then(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 16; canvas.height = 10;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      // Where its pixels can't be read, it can't be told from black: it shows, as the Mac sends it.
      if (!context) return true;
      context.drawImage(copy, 0, 0, 16, 10);
      let pixels: Uint8ClampedArray;
      try { pixels = context.getImageData(0, 0, 16, 10).data; } catch { return true; }
      let light = 0;
      for (let index = 0; index < pixels.length; index += 4) light += 0.2126 * pixels[index]! + 0.7152 * pixels[index + 1]! + 0.0722 * pixels[index + 2]!;
      return light / (pixels.length / 4) > 8;
    }, () => false))).then(lit => {
      this.checking = false;
      if (this.lockView !== "none" && this.lockedAt === session) {
        if (lit.some(Boolean)) this.lockFrame = "lit";
        else if (this.lockFrame !== "dark") { this.lockFrame = "dark"; this.darkSince = Date.now(); }
        this.decideLock();
      }
      if (this.recheck) { this.recheck = false; if (this.lockView !== "none") this.checkLock(); }
    });
  }

  /** Decision 0070: the frames held back as the Mac locked, the newest of each screen, are shown once that moment has passed. */
  private showHeld() {
    if (this.closed || this.pausedNote || this.lockView === "none" || !this.held.size) { this.held.clear(); return; }
    const first = !this.screens.live;
    for (const frame of this.held.values()) { this.screens.show(frame); this.lockCopies.set(frame.display ?? -1, frame.data); }
    this.held.clear();
    this.checkLock();
    if (first && this.current) this.render(this.current);
  }

  /** The picture while its lock screen shows; the panel after 3 s with nothing or black (3 s after it went black, if it had shown); waiting until then.
   * Nothing changes while the Host is away (decision 0064's pause says so). */
  private decideLock() {
    if (this.closed || this.pausedNote || !this.current?.locked || this.lockView === "none") return;
    const since = this.lockFrame === "dark" ? Math.max(this.darkSince, this.lockedAt) : this.lockedAt;
    const next = this.lockFrame === "lit" ? "picture" : Date.now() - since >= 3_000 ? "panel" : this.lockView === "picture" ? "picture" : "waiting";
    if (next === this.lockView) return;
    this.lockView = next;
    this.render(this.current);
  }

  private async unlock() {
    const password = this.lockPassword.value;
    if (!password || this.unlocking) return;
    this.unlocking = true;
    this.lockButton.disabled = this.lockPassword.disabled = true;
    delete this.lockStatus.dataset.error;
    this.lockStatus.textContent = t("desktopLockUnlocking");
    try {
      await sendUnlock(password);
      this.lockPassword.value = "";
      this.lockStatus.textContent = t("desktopLockUnlocked");
      // The stream's status hides the panel; a fresh look covers a status that went missing.
      if (!this.closed) setTimeout(() => { if (!this.closed && this.current?.locked) void this.start(); }, 1_500);
    } catch (error) {
      this.lockStatus.dataset.error = "";
      this.lockStatus.textContent = error instanceof Error ? error.message : String(error);
      // As at the Mac's own lock screen, a wrong password is cleared (decision 0060).
      if ((error as { status?: number }).status === 400) this.lockPassword.value = "";
    } finally {
      this.unlocking = false;
      this.lockButton.disabled = this.lockPassword.disabled = false;
    }
  }

  /** Phones: "All", then a button per display that zooms the stage to it. */
  private renderStrip() {
    const displays = this.screens.displays, zoom = this.screens.zoom;
    const button = (id: number | undefined, label: string, testID: string, name?: string) => h("button", { type: "button", className: "personal-tab",
      "aria-pressed": String(zoom === id), "aria-label": name, "data-display": id ?? "all", "data-testid": testID, onclick: () => this.zoom(id) }, label);
    this.strip.replaceChildren(...displays.length < 2 ? [] : [button(undefined, t("desktopAllDisplays"), "desktop-display-all"),
      ...displays.map(({ id, name }, index) => button(id, String(index + 1), `desktop-display-${index + 1}`,
        name ? t("desktopDisplayNamed", { number: index + 1, name }) : t("desktopDisplay", { number: index + 1 })))]);
  }

  /** Decision 0056: while watching an unzoomed screen, a vertical swipe on it scrolls the page (the app shell's CSS reads this mark). */
  private markZoom() {
    const scale = this.screens.magnification, zoomed = scale > 1.01;
    this.stage.toggleAttribute("data-zoomed", zoomed);
    if (!document.documentElement.hasAttribute("data-app-shell")) return;
    this.zoomLevel.textContent = `${Math.round(scale * 100)}%`;
    // Decision 0069: in full-screen control the bar's Zoom shows the percent instead of the floating pill.
    const inControl = this.controlView.open && !!this.reader;
    this.controlView.zoomed(scale);
    this.zoomBar.hidden = !zoomed || inControl;
    // The displays redraw the stage's contents, so the bar is put back each time.
    if (zoomed && !inControl && this.zoomBar.parentElement !== this.stage) this.stage.append(this.zoomBar);
  }
  /** Decision 0069 (S11): the bar's Zoom: 2× around the pointer (Trackpad) or the middle (Touch), or back to the whole screen. */
  private zoomToggle() {
    if (this.screens.magnification > 1.01) this.screens.unzoom();
    else {
      const rect = this.stage.getBoundingClientRect(), at = this.reader?.zoomCentre() ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      this.screens.zoomBy(2, at.x, at.y);
    }
    this.markZoom();
    this.onResize();
  }
  private wayChanged(way: PointerWay) {
    if (way === "trackpad" && !this.reader?.pointer) this.reader?.centre();
    else this.reader?.redraw(way === "trackpad");
  }
  private zoomStep(factor: number) {
    const rect = this.stage.getBoundingClientRect();
    this.screens.zoomBy(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
    this.screens.settle();
    this.markZoom();
    this.onResize();
  }
  private zoomReset() {
    this.screens.unzoom();
    this.markZoom();
    this.onResize();
    this.stage.focus({ preventScroll: true });
  }

  private zoom(id: number | undefined) {
    this.screens.zoomTo(id);
    // Decision 0069: the Trackpad pointer comes to the display now shown.
    if (this.reader && this.controlView.open && this.controlView.way === "trackpad") this.reader.centre();
    this.markZoom();
    for (const button of this.strip.querySelectorAll<HTMLElement>("button")) button.setAttribute("aria-pressed", String(button.dataset.display === String(id ?? "all")));
  }

  /** On the Host computer the page follows who is connected; only a real change redraws it, so focus stays put. */
  private follow() {
    clearTimeout(this.retry);
    this.retry = setTimeout(async () => {
      if (this.closed || document.visibilityState === "hidden") return;
      const before = JSON.stringify(this.current);
      try {
        const status = await api<DesktopStatus>("/api/computer");
        if (this.closed) return;
        if (JSON.stringify(status) !== before) { this.current = status; this.render(status); return; }
      } catch {}
      this.follow();
    }, 3_000);
  }

  private renderLocal(status: DesktopStatus) {
    this.follow();
    this.renderPreview(status);
    const change = (enabled: boolean) => async () => {
      const status = await setRemoteControl(enabled);
      if (status && !this.closed) { this.current = status; this.render(status); }
    };
    const permissions = h("button", { type: "button", className: "button secondary", "data-testid": "desktop-permissions", onclick: async () => {
      try { await api("/api/computer/permissions", { method: "POST" }); } catch (error) { failed(error); }
    } }, t("desktopOpenSettings"));
    if (!status.enabled) {
      this.status.textContent = t("desktopOffLocal");
      this.status.hidden = this.cards;
      this.actions.replaceChildren(h("button", { type: "button", className: `button primary${this.cards ? " small" : ""}`, "data-testid": "desktop-turn-on", onclick: change(true) }, t("desktopTurnOn")));
      return;
    }
    if (this.cards) {
      // The chip carries the state; the body names what's missing, with its fix, and who's connected.
      const missing = status.bridge && (!status.screen || !status.accessibility);
      this.notes.replaceChildren(...!status.bridge ? [callout(t("desktopNoBridgeLocal"), "computer-screen-callout")]
        : missing ? [callout(t(!status.screen && !status.accessibility ? "desktopPermissionsLocal" : status.screen ? "desktopAccessibilityLocal" : "desktopScreenLocal"),
          "computer-screen-callout", h("button", { type: "button", className: "button secondary small", "data-testid": "desktop-permissions", onclick: async () => {
            try { await api("/api/computer/permissions", { method: "POST" }); } catch (error) { failed(error); }
          } }, t("desktopOpenSettings")))] : []);
      this.status.hidden = !status.bridge;
      this.status.replaceChildren(h("span", { className: "desktop-status-line" }, status.sessions.length
        ? t("desktopControlledFrom", { devices: [...new Set(status.sessions.map(session => session.device))].join(", ") }) : t("desktopNoSessions")));
      this.actions.replaceChildren(h("button", { type: "button", className: "button secondary small", "data-testid": "desktop-turn-off", onclick: change(false) }, t("desktopTurnOff")));
      return;
    }
    // Name only the permission still missing, and what it unlocks, so each grant visibly moves the setup forward.
    const missing = status.bridge && (!status.screen || !status.accessibility);
    const lines = [t(!status.bridge || !missing ? "desktopOnLocal" : status.screen ? "desktopOnWatchLocal" : "desktopOnWaitingLocal"),
      !status.bridge ? t("desktopNoBridgeLocal")
        : missing ? t(!status.screen && !status.accessibility ? "desktopPermissionsLocal" : status.screen ? "desktopAccessibilityLocal" : "desktopScreenLocal")
        : status.sessions.length ? t("desktopControlledFrom", { devices: [...new Set(status.sessions.map(session => session.device))].join(", ") }) : t("desktopNoSessions")];
    this.status.replaceChildren(...lines.map(line => h("span", { className: "desktop-status-line" }, line)));
    this.actions.replaceChildren(...missing ? [permissions] : [],
      h("button", { type: "button", className: "button secondary", "data-testid": "desktop-turn-off", onclick: change(false) }, t("desktopTurnOff")));
  }

  /** The Mac's own screens, view-only at about a frame a second, while remote control is on and OpenOx is running; it starts no session. */
  private renderPreview(status: DesktopStatus) {
    // A locked Mac stops capture, and a bridge leaves sleeping displays out; say so rather than show an empty box.
    const asleep = status.displays !== undefined && status.displays.length === 0;
    const previewing = this.watchable(status) && !status.locked && !asleep;
    this.preview.hidden = !status.enabled || !status.bridge;
    this.previewScreens.element.hidden = !previewing;
    this.previewNote.hidden = previewing;
    this.previewNote.textContent = t(!status.screen ? "desktopPreviewNoScreen" : status.locked ? "desktopPreviewLocked" : "desktopPreviewAsleep");
    if (previewing && !this.events) this.connect();
    else if (!previewing && this.events) this.disconnect();
  }

  /** The frame size to ask the Host for: the stage's size on this screen. */
  private wanted() {
    const screens = this.current?.local === true ? this.previewScreens : this.screens;
    const ratio = Math.min(devicePixelRatio || 1, 2), rect = screens.element.getBoundingClientRect();
    const size = screens.request(Math.round(Math.max(rect.width, 320) * ratio), Math.round(Math.max(rect.height, 240) * ratio));
    return { width: Math.round(size.width), height: Math.round(size.height) };
  }

  private resized() {
    const want = this.wanted(), have = this.requested;
    return !have || Math.abs(want.width - have.width) > have.width * 0.2 || Math.abs(want.height - have.height) > have.height * 0.2;
  }

  /** Opens the screen stream. With `handover`, the current stream stays until the new one is up and the keys still held have gone to its session,
   * so the picture, the Mac's notice and held keys carry on without a gap (decision 0055). */
  private connect(handover = false) {
    const previous = handover ? this.events : undefined;
    if (previous) { this.events = undefined; this.told = false; } else this.disconnect();
    const local = this.current?.local === true, screens = local ? this.previewScreens : this.screens;
    const size = this.wanted();
    this.requested = size;
    const speech = !local && this.takeOver?.webWatchTalk ? "&talk=bound" : "";
    const events = new EventSource(`/api/computer/screen/stream?width=${size.width}&height=${size.height}${local ? "&preview=1" : this.phoneLock() ? "&control=ios" : ""}${speech}`);
    this.events = events;
    this.watchFrame = false;
    if (speech && previous) this.renderTakeOver();
    let first = true;
    events.addEventListener("status", event => {
      if (this.events !== events) return;
      const previousWatch = this.current?.watchTalk;
      this.current = JSON.parse((event as MessageEvent).data) as DesktopStatus;
      if (previousWatch?.viewer !== this.current.watchTalk?.viewer || previousWatch?.task !== this.current.watchTalk?.task)
        this.watchFrame = false;
      // Decision 0092: back after being away (hidden, or the stream dropped) once the agent was handed back elsewhere: watching, not control again,
      // which would pause it. The agent at work means no device is in control.
      if (first && !previous && this.takeOver && this.control && this.current.agent?.state === "working") this.controlEnded();
      this.render(this.current);
      this.tellControl();
      if (!first) return;
      first = false;
      // A new session starts with nothing held at the Host; keys still held in the control view go again, before the old session ends.
      if (this.control) this.controlView.resync();
      if (previous) void this.settled().then(() => previous.close());
    });
    events.addEventListener("frame", event => {
      // Decision 0060: a frame still on its way as the Mac locks doesn't repaint the old screen behind the lock panel. Decision 0070 (app shell, a private
      // connection): those of the first 800 ms are held back, the newest of each screen shown after; from then on a locked Mac's frames are its lock screen.
      const locked = !!this.current?.unlock && !!this.current.locked;
      if (this.events !== events || locked && (!this.ownLockScreen() || local)) return;
      const frame = JSON.parse((event as MessageEvent).data) as DesktopFrame;
      if (locked) {
        if (Date.now() - this.lockedAt < 800) { this.held.set(frame.display ?? -1, frame); return; }
        this.held.delete(frame.display ?? -1);
      }
      const first = !screens.live;
      if (screens === this.screens) this.controlView.checkPoint(frame.display, frame.stamp);
      screens.show(frame);
      if (locked) { this.lockCopies.set(frame.display ?? -1, frame.data); this.checkLock(); }
      const watchReady = speech && this.current?.watchTalk?.viewer && !this.watchFrame && !this.current.locked && screens.live;
      if (watchReady) this.watchFrame = true;
      if (first && !local && this.current) this.render(this.current);
      else if (watchReady) this.renderTakeOver();
    });
    events.addEventListener("control", event => {
      if (this.events !== events) return;
      if ((JSON.parse((event as MessageEvent).data) as { on?: boolean }).on === false) this.controlEnded();
    });
    events.addEventListener("end", event => {
      if (this.events !== events) return;
      const { reason } = JSON.parse((event as MessageEvent).data) as { reason: Ended };
      this.disconnect();
      if (local) void this.start();
      else if (this.current) this.render(this.current, reason);
    });
    events.onerror = () => {
      if (this.events !== events) return;
      this.disconnect();
      if (!this.pausedNote) this.retry = setTimeout(() => void this.start(), 2_000);
    };
  }

  private disconnect() {
    this.controlView.letGo();
    this.watchFrame = false;
    this.controlView.agentLine(null);
    this.events?.close();
    this.events = undefined;
    if (this.phoneLock()) this.syncLock();
    this.requested = undefined;
    this.told = false;
    this.screens.clear();
    this.previewScreens.clear();
  }

  /** Resolves once the input already queued has reached the Host. */
  private async settled() {
    for (let tries = 0; tries < 100 && (this.pumping || this.outbox.length); tries++) await new Promise(resolve => setTimeout(resolve, 20));
  }

  /** `watchFirst` (decision 0092): opening control while the agent works watches it instead; Take over takes control. */
  private setControl(control: boolean, watchFirst = true) {
    if (control && watchFirst && !this.control && this.takeOver && this.current?.agent?.state === "working") { this.watchAgent(); return; }
    const wasWatching = this.watchingAgent;
    this.watchingAgent = false;
    this.controlView.watching(false);
    const changed = control !== this.control || control !== this.controlView.open || wasWatching;
    // Decision 0069: a drag under way when control ends is let go, behind whatever is already on its way.
    const release = control ? undefined : this.reader?.reset();
    if (release) this.send(release);
    if (!control) this.controlView.hide();
    this.control = control;
    this.syncLock();
    this.tellControl();
    this.page.dataset.mode = control ? "control" : "watch";
    this.controlButton.textContent = t(control ? "desktopEnd" : "desktopControl");
    this.controlButton.classList.toggle("primary", !control);
    this.controlButton.classList.toggle("secondary", control);
    if (this.current && !this.current.local && this.screens.live)
      this.status.textContent = this.lockView !== "none" ? this.lockedLine(this.current) : t(control ? "desktopInControl" : "desktopWatching", { name: this.current.name });
    this.renderTap();
    if (control) { this.controlView.show(); if (wasWatching) this.controlView.firstTip(); if (this.reader && this.controlView.way === "trackpad") this.reader.centre(); }
    // With the gate on, releases already queued still go (a tap's up, a modifier let go); everything else is dropped.
    else this.outbox = this.reader ? this.outbox.filter(releases) : [];
    if (changed && this.reader) this.markZoom();
    // The screens change size with the view, so the stream asks for frames at the new size.
    if (changed) this.onResize();
    this.renderTakeOver();
  }

  /** Decision 0092: full-screen control while the agent has the computer: the screens, and the line with Take over; nothing goes to the computer. */
  private watchAgent() {
    const opening = !this.controlView.open;
    this.watchingAgent = true;
    this.controlView.show(true);
    this.controlView.watching(true);
    this.page.dataset.mode = "watching";
    this.syncLock();
    this.renderTap();
    this.renderTakeOver();
    if (opening) { if (this.reader) this.markZoom(); this.onResize(); }
  }

  /** Decision 0092: the line at the top of full-screen control while the agent has a computer task. */
  private renderTakeOver() {
    const takeOver = this.takeOver;
    if (!takeOver || !this.controlView.open) return;
    const agent = this.current?.agent, name = takeOver.agent();
    if (!agent || agent.state === "stopped") {
      // Watching, the agent isn't using the computer now (done, or between its turns): control is the person's choice, never taken by itself, as the
      // agent may come back to it at once.
      this.watchAction = this.watchingAgent ? t("takeOverTakeControl") : undefined;
      this.controlView.agentLine(this.watchingAgent ? { state: "idle", text: spacedLatin(t("takeOverIdle", { agent: name })), action: this.watchAction!,
        run: () => this.setControl(true, false) } : null);
      return;
    }
    const chat = agent.mainChat ? t("museMainChat") : agent.chat || t("untitled");
    const handBack = { action: spacedLatin(t("takeOverHandBackTo", { agent: name })), run: () => void this.handBack() };
    const line: AgentLine = this.control ? { state: "yours", text: spacedLatin(t("takeOverYours", { agent: name })), ...handBack }
      : agent.state === "working" ? { state: "working", text: spacedLatin(t("takeOverWorking", { agent: name, chat })), action: t("takeOverTake"), run: () => this.setControl(true, false) }
      : agent.by === "local" ? { state: "local", text: spacedLatin(t(!takeOver.mac ? "takeOverSomeoneComputer" : agent.touched ? "takeOverTouchedMac" : "takeOverSomeoneMac", { agent: name })), ...handBack }
      : { state: "waiting", text: spacedLatin(t("computerAgentWaiting", { agent: name })), ...handBack };
    this.watchAction = !this.control && line.state === "working" ? line.action : undefined;
    const watching = this.watchingAgent && line.state === "working" && !!this.current?.bridge && !this.current.locked && this.current.screen;
    let talk: AgentLine["talk"] = watching;
    if (takeOver.webWatchTalk) {
      const offer = this.current?.watchTalk;
      talk = watching && this.watchFrame && this.screens.live && offer?.viewer && this.current && !this.resized() &&
        Number.isSafeInteger(offer.chat) && offer.chat > 0 && offer.task ? { chat: offer.chat, task: offer.task, viewer: offer.viewer,
          title: chat, host: this.current.name, confirm: takeOver.fromChat !== offer.chat } : false;
    }
    this.controlView.agentLine({ ...line, talk, ...watching && this.current?.guide ? {
      guide: { reference: this.current.guide, point: (display, x, y, stamp) => this.screens.clientPoint(display, x, y, stamp) },
    } : {} });
  }

  /** Decision 0092: gives the computer back to the agent: control ends on every device and the agent goes on (it looks at the screen again first). */
  private async handBack() {
    this.handingBack = true;
    try { this.current = await api<DesktopStatus>("/api/computer/hand-back", { method: "POST" }); } catch (error) { failed(error); return; }
    finally { this.handingBack = false; }
    haptic("success");
    this.controlEnded();
    if (this.current) this.render(this.current);
  }

  /** Decision 0092: the Host ended this device's control (handed back here or elsewhere): full-screen control stays, watching the agent. */
  private controlEnded() {
    if (!this.control) return;
    const release = this.reader?.reset();
    if (release) this.send(release);
    this.control = false;
    this.told = false;
    this.outbox = this.reader ? this.outbox.filter(releases) : [];
    this.syncLock();
    if (this.controlView.open) this.watchAgent();
    else { this.page.dataset.mode = "watch"; this.renderTap(); }
  }

  /** Done in full-screen control. Decision 0092: leaving while the agent waits on this device asks to hand back first; then back where it was opened. */
  private async leaveControl() {
    const agent = this.current?.agent, takeOver = this.takeOver;
    // Taking control pauses a working agent; its paused status may still be on its way.
    if (takeOver && this.control && agent && agent.state !== "stopped") {
      const name = takeOver.agent();
      const back = await formDialog({ title: spacedLatin(t("takeOverAskTitle", { agent: name })), message: spacedLatin(t("takeOverAskBody", { agent: name })),
        confirm: t("takeOverHandBack"), cancelLabel: t("takeOverNotYet"), testID: "hand-back-dialog" });
      if (back) await this.handBack();
    }
    this.setControl(false);
    const leave = this.leaveTo;
    this.leaveTo = undefined;
    leave?.();
  }

  /** Decision 0092: a touch or a key while watching the agent work says to take over first (waiting, the line offers Hand back instead). */
  private noteWatching() {
    if (this.watchingAgent && this.watchAction) this.controlView.agentNote(t(coarsePointer() ? "takeOverHintTap" : "takeOverHintClick", { action: this.watchAction }));
  }

  /** Decision 0055: lets go of held keys at the Host even after control has ended. */
  private release() {
    if (this.reader) { this.send({ type: "modifiers", held: [] }); return; }
    void api("/api/computer/screen/input", { method: "POST", json: { type: "modifiers", held: [] } }).catch(() => {});
  }

  private tellControl() {
    if (!this.events || this.current?.agent === undefined || this.told === this.control) return;
    const on = this.control;
    this.told = on;
    // Decision 0092: after a hand back the Host takes nothing from input alone, so a request that didn't get through is asked again.
    void api("/api/computer/screen/control", { method: "PUT", json: { on } }).catch(() => {
      if (!this.takeOver || this.told !== on) return;
      this.told = !on;
      setTimeout(() => this.tellControl(), 1_000);
    });
  }

  private send(input: Input) {
    if (this.phoneLock() && this.unlocking && !releases(input)) return;
    if (!this.control && this.watchingAgent && !releases(input)) { this.noteWatching(); return; }
    if (this.handingBack && !releases(input)) return;
    // Decision 0059: nothing goes to a locked Mac's lock screen from the stage or the keys (its panel unlocks it), except releases, so nothing stays held.
    if (!this.control || this.closed || this.current?.unlock && this.current.locked && this.lockView !== "picture" && !releases(input)) return;
    const tail = this.outbox.at(-1);
    if (tail?.type === "touch" && input.type === "touch" && tail.display === input.display && tail.events.length + input.events.length <= gestureLimit) tail.events.push(...input.events);
    else if (tail?.type === "scroll" && input.type === "scroll" && tail.display === input.display)
      Object.assign(tail, { x: input.x, y: input.y, deltaX: tail.deltaX + input.deltaX, deltaY: tail.deltaY + input.deltaY });
    else if (tail?.type === "mouse" && input.type === "mouse" && tail.kind === "move" && input.kind === "move" && tail.buttons === input.buttons && tail.modifiers === input.modifiers)
      Object.assign(tail, input);
    else this.outbox.push(input);
    // Decision 0069 (S13): any click (a mouse's too) lets go of a modifier held for one click, after the click.
    if (input.type === "mouse" && (input.kind === "up" || input.kind === "cancel") ||
      input.type === "touch" && input.events.some(event => event.kind === "cancel" || event.kind === "end" && !event.points.length)) this.controlView.clicked();
    void this.pump();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.outbox.length && (this.control && !this.closed || !!this.reader && releases(this.outbox[0]!))) {
        const input = this.outbox.shift()!;
        await api("/api/computer/screen/input", { method: "POST", json: input.type === "touch" ? { ...input, sentAt: performance.now() } : input }).catch(error => {
          if (input.type === "modifiers") {
            this.outbox = [];
            this.setControl(false);
            this.disconnect();
            failed(error);
            void this.start();
          } else if (error instanceof APIError && error.status === 409) { this.outbox = []; void this.start(); } else failed(error);
        });
      }
    } finally { this.pumping = false; }
  }
}

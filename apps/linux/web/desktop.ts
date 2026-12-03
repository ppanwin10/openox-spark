import { api, APIError, failed, formDialog } from "./client";
import type { PageHost } from "./capabilities";
import { callout, cardChip, cardHead, setChip } from "./computer-card";
import { DesktopDisplays } from "./desktop-displays";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";
import { bindPointer, type PointerInput } from "./stage-input";

/** Decisions 0049 and 0052: the L1 Desktop page. A paired device sees and controls every display of the Host computer; on the Host computer itself
 * the page turns it on or off and previews its screens. */
export type DesktopDisplay = { id: number; name: string; x: number; y: number; width: number; height: number; main: boolean };
export type DesktopStatus = { name: string; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; locked: boolean;
  display: { width: number; height: number } | null; displays?: DesktopDisplay[]; local: boolean; sessions: { device: string; since: string; you: boolean }[];
  agent?: { chat: string; mainChat?: true; state: "working" | "paused" | "stopped" } | null };
export type DesktopFrame = { data: string; width: number; height: number; display?: number };
export type ComputerUseStatus = { name: string; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; locked: boolean; local: boolean };
type Input = PointerInput | { type: "text"; text: string } | { type: "key"; key: string };
type Ended = "stopped" | "off" | "revoked" | "bridge";

const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown"]);
const codeKeys: Record<string, string> = { Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`", Backslash: "\\" };
const macViewer = /Mac|iPhone|iPad/.test(navigator.platform);
const gestureLimit = 200;

let view: DesktopView | undefined;
export function closeDesktopView() { view?.close(); view = undefined; }
/** control: open straight into control, as from the Browsers tab's Desktop card. section: the Computer page's screen sharing (decision 0054),
 * which shows the title and what OpenOx is doing on the Mac itself. */
export function renderDesktop(context: PageHost, control = false, section?: HTMLElement) {
  closeDesktopView();
  view = new DesktopView(context, control, section);
  void view.start();
}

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

/** The key a viewer pressed with Command, Control or Option, as the Host's desktop key name; undefined for plain typing. */
function desktopKey(event: KeyboardEvent) {
  const code = event.code;
  const base = specialKeys.has(event.key) ? event.key : event.key === " " ? "Space" : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase()
    : /^Digit[0-9]$/.test(code) ? code.slice(5) : codeKeys[code] ?? (/^F([1-9]|1[0-2])$/.test(event.key) ? event.key : undefined);
  if (!base) return undefined;
  const parts = [event.metaKey || (event.ctrlKey && !macViewer) ? "ControlOrMeta" : null, event.ctrlKey && macViewer ? "Control" : null,
    event.altKey ? "Alt" : null, event.shiftKey ? "Shift" : null].filter((part): part is string => !!part);
  if (!specialKeys.has(base) && base !== "Space" && !/^F\d/.test(base) && !parts.some(part => part !== "Shift")) return undefined;
  return [...parts, base].join("+");
}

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
  private readonly keyboardButton: HTMLButtonElement;
  private readonly keys: HTMLFormElement;
  // The Computer page's Screen sharing card (decision 0054): a header chip, a one-line lead and callouts for what needs the person.
  private readonly cards: boolean;
  private readonly chip: HTMLElement;
  private readonly lead: HTMLElement;
  private readonly notes: HTMLElement;
  private events?: EventSource;
  private current?: DesktopStatus;
  private control = false;
  private told = false;
  private wantControl: boolean;
  private closed = false;
  private outbox: Input[] = [];
  private pumping = false;
  private typed = "";
  private typing?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private resizing?: ReturnType<typeof setTimeout>;
  private readonly onVisibility = () => { if (document.visibilityState === "hidden") this.disconnect(); else void this.start(); };
  private readonly onResize = () => { clearTimeout(this.resizing); this.resizing = setTimeout(() => { if (this.events) this.connect(); }, 400); };

  constructor(context: PageHost, control: boolean, section?: HTMLElement) {
    this.context = context;
    this.wantControl = control;
    this.cards = !!section;
    this.chip = cardChip("computer-screen-chip");
    this.lead = h("p", { className: "computer-card-lead", "data-testid": "computer-screen-lead" });
    this.notes = h("div", { className: "computer-card-notes", "data-testid": "computer-screen-notes" });
    this.stage = h("div", { className: "desktop-stage", tabindex: 0, hidden: true, "data-testid": "desktop-stage" });
    this.screens = new DesktopDisplays(this.stage);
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
    const text = h("input", { className: "field", placeholder: t("desktopTypeHere"), "aria-label": t("desktopTypeHere"), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "desktop-text" });
    this.keys = h("form", { className: "viewer-keys desktop-keys", hidden: true, onsubmit: (event: Event) => {
      event.preventDefault();
      if (text.value) { this.send({ type: "text", text: text.value }); text.value = ""; }
    } }, text,
      h("button", { type: "submit", className: "button primary small", "data-testid": "desktop-send-text" }, t("sendText")),
      h("button", { type: "button", className: "icon-button", "aria-label": t("enterKey"), title: t("enterKey"), onclick: () => this.send({ type: "key", key: "Enter" }) }, icon("enter", 18)),
      h("button", { type: "button", className: "icon-button", "aria-label": t("eraseKey"), title: t("eraseKey"), onclick: () => this.send({ type: "key", key: "Backspace" }) }, icon("erase", 18)));
    // Typing only reaches the Host while in control, so the keyboard appears with Control.
    this.keyboardButton = h("button", { type: "button", className: "icon-button", hidden: true, "aria-label": t("keyboard"), title: t("keyboard"), "data-testid": "desktop-keyboard", onclick: () => {
      this.keys.hidden = !this.keys.hidden;
      if (!this.keys.hidden) text.focus();
    } }, icon("keyboard", 20));
    this.bar = h("div", { className: "desktop-bar", hidden: true, "data-testid": "desktop-bar" }, this.controlButton, this.keyboardButton);
    this.page = h("div", { className: "muse-desktop-page", "data-testid": "desktop-page", "data-mode": "watch" },
      section ? null : h("header", { className: "muse-desktop-head" }, h("h1", {}, t("museDesktop")), this.host),
      section ? this.lead : null, section ? this.notes : null,
      this.status, section ? null : this.agent, section ? null : this.actions, this.preview, this.strip, this.stage, this.bar, this.keys);
    if (section) section.replaceChildren(cardHead("computer-screen", "monitor", t("computerScreenSharing"), this.chip, this.actions), this.page);
    else context.main.replaceChildren(this.page);
    bindPointer(this.stage, { point: (x, y, clamp, display) => this.screens.point(x, y, clamp, display), frameHeight: () => this.screens.frameHeight,
      send: input => this.send(input), beforeInput: () => this.flushText() });
    this.stage.addEventListener("keydown", event => {
      if (!this.control || event.isComposing) return;
      // Command/Control+V pastes the viewer's own clipboard as text, below.
      if ((event.metaKey || event.ctrlKey) && event.code === "KeyV") return;
      const key = desktopKey(event);
      if (key) { event.preventDefault(); this.flushText(); this.send({ type: "key", key }); return; }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        this.typed += event.key;
        clearTimeout(this.typing);
        this.typing = setTimeout(() => this.flushText(), 40);
      }
    });
    this.stage.addEventListener("paste", event => {
      const value = event.clipboardData?.getData("text/plain");
      if (value && this.control) { event.preventDefault(); this.flushText(); this.send({ type: "text", text: value.slice(0, 4_000) }); }
    });
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("resize", this.onResize);
  }

  close() {
    this.closed = true;
    this.disconnect();
    clearTimeout(this.retry); clearTimeout(this.typing); clearTimeout(this.resizing);
    this.screens.close(); this.previewScreens.close();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("resize", this.onResize);
  }

  async start() {
    if (this.closed || document.visibilityState === "hidden") return;
    clearTimeout(this.retry);
    try {
      this.current = await api<DesktopStatus>("/api/computer");
    } catch (error) {
      if (this.closed) return;
      this.status.textContent = hostText(error instanceof Error ? error.message : String(error));
      this.actions.replaceChildren(this.retryButton());
      return;
    }
    if (this.closed) return;
    this.render(this.current);
    if (!this.current.local && this.watchable(this.current) && !this.events) this.connect();
  }

  private watchable(status: DesktopStatus) { return status.enabled && status.bridge && status.screen; }

  private retryButton() {
    return h("button", { type: "button", className: `button secondary${this.cards ? " small" : ""}`, "data-testid": "desktop-retry", onclick: () => void this.start() }, t("museRetry"));
  }

  private render(status: DesktopStatus, ended?: Ended) {
    const name = status.name;
    if (status.display) this.page.style.setProperty("--desktop-aspect", `${status.display.width} / ${status.display.height}`);
    if (status.local) this.previewScreens.update(status);
    else if (this.screens.update(status)) this.renderStrip();
    const agent = status.agent?.state === "stopped" ? null : status.agent;
    this.agent.hidden = !agent;
    if (agent) this.agent.textContent = t(agent.state === "paused" ? "desktopAgentPaused" : "desktopAgentWorking", { chat: agent.mainChat ? t("museMainChat") : agent.chat || t("untitled") });
    this.host.textContent = name;
    this.stage.setAttribute("aria-label", t("desktopScreen", { name }));
    this.page.dataset.state = ended ? `ended-${ended}` : status.local ? "local" : !status.enabled ? "off" : !status.bridge ? "no-bridge" : !status.screen ? "no-screen" : status.locked ? "locked" : "ready";
    const showStage = !ended && !status.local && this.watchable(status);
    this.stage.hidden = !showStage;
    this.bar.hidden = !showStage;
    this.strip.hidden = !showStage || this.screens.displays.length < 2;
    if (!status.local) this.preview.hidden = true;
    if (!showStage) { this.keys.hidden = true; this.setControl(false); }
    if (this.cards) this.renderCard(status, ended);
    if (ended) {
      this.status.textContent = t(ended === "stopped" ? "desktopStopped" : ended === "off" ? "desktopTurnedOff" : ended === "revoked" ? "desktopRevoked" : "desktopNoBridge", { name });
      this.actions.replaceChildren(ended === "revoked" ? h("span") : this.retryButton());
      return;
    }
    if (status.local) { this.renderLocal(status); return; }
    if (!status.enabled) { this.status.textContent = t("desktopOffRemote", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.bridge) { this.status.textContent = t("desktopNoBridge", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.screen) { this.status.textContent = t("desktopNoScreen", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    if (this.cards) {
      this.actions.replaceChildren();
      this.notes.replaceChildren(...status.accessibility ? [] : [callout(t("desktopNoAccessibility", { name }), "desktop-no-accessibility")]);
    } else this.actions.replaceChildren(...status.accessibility ? [] : [h("p", { className: "muted", "data-testid": "desktop-no-accessibility" }, t("desktopNoAccessibility", { name }))]);
    this.controlButton.disabled = !status.accessibility;
    if (!status.accessibility) this.setControl(false);
    else if (this.wantControl) { this.wantControl = false; this.setControl(true); }
    const asleep = status.displays !== undefined && status.displays.length === 0;
    this.status.textContent = status.locked ? t("desktopLocked", { name }) : asleep ? t("desktopAsleep", { name }) : !this.screens.live ? t("desktopConnecting", { name })
      : t(this.control ? "desktopInControl" : "desktopWatching", { name });
  }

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

  /** Phones: "All", then a button per display that zooms the stage to it. */
  private renderStrip() {
    const displays = this.screens.displays, zoom = this.screens.zoom;
    const button = (id: number | undefined, label: string, testID: string, name?: string) => h("button", { type: "button", className: "personal-tab",
      "aria-pressed": String(zoom === id), "aria-label": name, "data-display": id ?? "all", "data-testid": testID, onclick: () => this.zoom(id) }, label);
    this.strip.replaceChildren(...displays.length < 2 ? [] : [button(undefined, t("desktopAllDisplays"), "desktop-display-all"),
      ...displays.map(({ id, name }, index) => button(id, String(index + 1), `desktop-display-${index + 1}`,
        name ? t("desktopDisplayNamed", { number: index + 1, name }) : t("desktopDisplay", { number: index + 1 })))]);
  }

  private zoom(id: number | undefined) {
    this.screens.zoomTo(id);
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

  private connect() {
    this.disconnect();
    const local = this.current?.local === true, screens = local ? this.previewScreens : this.screens;
    const ratio = Math.min(devicePixelRatio || 1, 2), rect = screens.element.getBoundingClientRect();
    const size = screens.request(Math.round(Math.max(rect.width, 320) * ratio), Math.round(Math.max(rect.height, 240) * ratio));
    const events = new EventSource(`/api/computer/screen/stream?width=${Math.round(size.width)}&height=${Math.round(size.height)}${local ? "&preview=1" : ""}`);
    this.events = events;
    events.addEventListener("status", event => {
      if (this.events !== events) return;
      this.current = JSON.parse((event as MessageEvent).data) as DesktopStatus;
      this.render(this.current);
      this.tellControl();
    });
    events.addEventListener("frame", event => {
      if (this.events !== events) return;
      const first = !screens.live;
      screens.show(JSON.parse((event as MessageEvent).data) as DesktopFrame);
      if (first && !local && this.current) this.render(this.current);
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
      this.retry = setTimeout(() => void this.start(), 2_000);
    };
  }

  private disconnect() {
    this.events?.close();
    this.events = undefined;
    this.told = false;
    this.screens.clear();
    this.previewScreens.clear();
  }

  private setControl(control: boolean) {
    this.control = control;
    this.tellControl();
    this.page.dataset.mode = control ? "control" : "watch";
    this.controlButton.textContent = t(control ? "desktopEnd" : "desktopControl");
    this.controlButton.classList.toggle("primary", !control);
    this.controlButton.classList.toggle("secondary", control);
    this.keyboardButton.hidden = !control;
    if (!control) this.keys.hidden = true;
    if (this.current && !this.current.local && this.screens.live) this.status.textContent = t(control ? "desktopInControl" : "desktopWatching", { name: this.current.name });
    if (control) this.stage.focus({ preventScroll: true });
    else { this.outbox = []; this.typed = ""; }
  }

  private tellControl() {
    if (!this.events || this.current?.agent === undefined || this.told === this.control) return;
    this.told = this.control;
    void api("/api/computer/screen/control", { method: "PUT", json: { on: this.control } }).catch(() => {});
  }

  private flushText() {
    clearTimeout(this.typing);
    if (this.typed) { const text = this.typed; this.typed = ""; this.send({ type: "text", text }); }
  }

  private send(input: Input) {
    if (!this.control || this.closed) return;
    const tail = this.outbox.at(-1);
    if (tail?.type === "touch" && input.type === "touch" && tail.display === input.display && tail.events.length + input.events.length <= gestureLimit) tail.events.push(...input.events);
    else if (tail?.type === "scroll" && input.type === "scroll" && tail.display === input.display)
      Object.assign(tail, { x: input.x, y: input.y, deltaX: tail.deltaX + input.deltaX, deltaY: tail.deltaY + input.deltaY });
    else if (tail?.type === "mouse" && input.type === "mouse" && tail.kind === "move" && input.kind === "move" && tail.buttons === input.buttons && tail.modifiers === input.modifiers)
      Object.assign(tail, input);
    else this.outbox.push(input);
    void this.pump();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.outbox.length && this.control && !this.closed) {
        const input = this.outbox.shift()!;
        await api("/api/computer/screen/input", { method: "POST", json: input.type === "touch" ? { ...input, sentAt: performance.now() } : input }).catch(error => {
          if (error instanceof APIError && error.status === 409) { this.outbox = []; void this.start(); } else failed(error);
        });
      }
    } finally { this.pumping = false; }
  }
}

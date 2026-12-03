import { api, APIError, failed, formDialog } from "./client";
import type { PageHost } from "./capabilities";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";
import { bindPointer, framePoint, type PointerInput } from "./stage-input";

/** Decision 0049: the L1 Desktop page. A paired device sees and controls the Host computer's whole screen; on the Host computer itself the page turns it on or off. */
export type DesktopStatus = { name: string; enabled: boolean; bridge: boolean; screen: boolean; accessibility: boolean; locked: boolean;
  display: { width: number; height: number } | null; local: boolean; sessions: { device: string; since: string; you: boolean }[] };
type Input = PointerInput | { type: "text"; text: string } | { type: "key"; key: string };
type Ended = "stopped" | "off" | "revoked" | "bridge";

const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown"]);
const codeKeys: Record<string, string> = { Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`", Backslash: "\\" };
const macViewer = /Mac|iPhone|iPad/.test(navigator.platform);
const gestureLimit = 200;

let view: DesktopView | undefined;
export function closeDesktopView() { view?.close(); view = undefined; }
/** control: open straight into control, as from the Browsers tab's Desktop card. */
export function renderDesktop(context: PageHost, control = false) {
  closeDesktopView();
  view = new DesktopView(context, control);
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
  private readonly actions: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly image: HTMLImageElement;
  private readonly bar: HTMLElement;
  private readonly controlButton: HTMLButtonElement;
  private readonly keys: HTMLFormElement;
  private events?: EventSource;
  private frame = { width: 0, height: 0 };
  private current?: DesktopStatus;
  private control = false;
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

  constructor(context: PageHost, control: boolean) {
    this.context = context;
    this.wantControl = control;
    this.image = h("img", { className: "desktop-frame", alt: "", draggable: "false" });
    this.stage = h("div", { className: "desktop-stage", tabindex: 0, hidden: true, "data-testid": "desktop-stage" }, this.image);
    this.host = h("p", { className: "desktop-host muted", "data-testid": "desktop-host" });
    this.status = h("p", { className: "desktop-status", role: "status", "data-testid": "desktop-status" }, t("personalLoading"));
    this.actions = h("div", { className: "desktop-actions", "data-testid": "desktop-actions" });
    this.controlButton = h("button", { type: "button", className: "button primary", "data-testid": "desktop-control", onclick: () => this.setControl(!this.control) }, t("desktopControl"));
    const text = h("input", { className: "field", placeholder: t("desktopTypeHere"), "aria-label": t("desktopTypeHere"), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "desktop-text" });
    this.keys = h("form", { className: "viewer-keys desktop-keys", hidden: true, onsubmit: (event: Event) => {
      event.preventDefault();
      if (text.value) { this.send({ type: "text", text: text.value }); text.value = ""; }
    } }, text,
      h("button", { type: "submit", className: "button primary small", "data-testid": "desktop-send-text" }, t("sendText")),
      h("button", { type: "button", className: "icon-button", "aria-label": t("enterKey"), title: t("enterKey"), onclick: () => this.send({ type: "key", key: "Enter" }) }, icon("enter", 18)),
      h("button", { type: "button", className: "icon-button", "aria-label": t("eraseKey"), title: t("eraseKey"), onclick: () => this.send({ type: "key", key: "Backspace" }) }, icon("erase", 18)));
    this.bar = h("div", { className: "desktop-bar", hidden: true, "data-testid": "desktop-bar" }, this.controlButton,
      h("button", { type: "button", className: "icon-button", "aria-label": t("keyboard"), title: t("keyboard"), "data-testid": "desktop-keyboard", onclick: () => {
        this.keys.hidden = !this.keys.hidden;
        if (!this.keys.hidden) text.focus();
      } }, icon("keyboard", 20)));
    this.page = h("div", { className: "muse-desktop-page", "data-testid": "desktop-page", "data-mode": "watch" },
      h("header", { className: "muse-desktop-head" }, h("h1", {}, t("museDesktop")), this.host),
      this.status, this.actions, this.stage, this.bar, this.keys);
    context.main.replaceChildren(this.page);
    bindPointer(this.stage, { point: (x, y, clamp) => framePoint(this.image, this.frame, x, y, clamp), frameHeight: () => this.frame.height,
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
    if (this.watchable(this.current) && !this.events) this.connect();
  }

  private watchable(status: DesktopStatus) { return !status.local && status.enabled && status.bridge && status.screen; }

  private retryButton() {
    return h("button", { type: "button", className: "button secondary", "data-testid": "desktop-retry", onclick: () => void this.start() }, t("museRetry"));
  }

  private render(status: DesktopStatus, ended?: Ended) {
    const name = status.name;
    if (status.display) this.page.style.setProperty("--desktop-aspect", `${status.display.width} / ${status.display.height}`);
    this.host.textContent = name;
    this.stage.setAttribute("aria-label", t("desktopScreen", { name }));
    this.page.dataset.state = ended ? `ended-${ended}` : status.local ? "local" : !status.enabled ? "off" : !status.bridge ? "no-bridge" : !status.screen ? "no-screen" : status.locked ? "locked" : "ready";
    const showStage = !ended && this.watchable(status);
    this.stage.hidden = !showStage;
    this.bar.hidden = !showStage;
    if (!showStage) { this.keys.hidden = true; this.setControl(false); }
    if (ended) {
      this.status.textContent = t(ended === "stopped" ? "desktopStopped" : ended === "off" ? "desktopTurnedOff" : ended === "revoked" ? "desktopRevoked" : "desktopNoBridge", { name });
      this.actions.replaceChildren(ended === "revoked" ? h("span") : this.retryButton());
      return;
    }
    if (status.local) { this.renderLocal(status); return; }
    if (!status.enabled) { this.status.textContent = t("desktopOffRemote", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.bridge) { this.status.textContent = t("desktopNoBridge", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    if (!status.screen) { this.status.textContent = t("desktopNoScreen", { name }); this.actions.replaceChildren(this.retryButton()); return; }
    this.actions.replaceChildren(...status.accessibility ? [] : [h("p", { className: "muted", "data-testid": "desktop-no-accessibility" }, t("desktopNoAccessibility", { name }))]);
    this.controlButton.disabled = !status.accessibility;
    if (!status.accessibility) this.setControl(false);
    else if (this.wantControl) { this.wantControl = false; this.setControl(true); }
    this.status.textContent = status.locked ? t("desktopLocked", { name }) : !this.frame.width ? t("desktopConnecting", { name })
      : t(this.control ? "desktopInControl" : "desktopWatching", { name });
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
    const change = (enabled: boolean) => async () => {
      const status = await setRemoteControl(enabled);
      if (status && !this.closed) { this.current = status; this.render(status); }
    };
    const permissions = h("button", { type: "button", className: "button secondary", "data-testid": "desktop-permissions", onclick: async () => {
      try { await api("/api/computer/permissions", { method: "POST" }); } catch (error) { failed(error); }
    } }, t("desktopOpenSettings"));
    if (!status.enabled) {
      this.status.textContent = t("desktopOffLocal");
      this.actions.replaceChildren(h("button", { type: "button", className: "button primary", "data-testid": "desktop-turn-on", onclick: change(true) }, t("desktopTurnOn")));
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

  private connect() {
    this.disconnect();
    const ratio = Math.min(devicePixelRatio || 1, 2), rect = this.stage.getBoundingClientRect();
    const width = Math.round(Math.max(rect.width, 320) * ratio), height = Math.round(Math.max(rect.height, 240) * ratio);
    const events = new EventSource(`/api/computer/screen/stream?width=${width}&height=${height}`);
    this.events = events;
    events.addEventListener("status", event => {
      if (this.events !== events) return;
      this.current = JSON.parse((event as MessageEvent).data) as DesktopStatus;
      this.render(this.current);
    });
    events.addEventListener("frame", event => {
      if (this.events !== events) return;
      const frame = JSON.parse((event as MessageEvent).data) as { data: string; width: number; height: number };
      const first = !this.frame.width;
      this.frame = { width: frame.width, height: frame.height };
      this.image.src = `data:image/jpeg;base64,${frame.data}`;
      this.stage.dataset.live = "true";
      if (first && this.current) this.render(this.current);
    });
    events.addEventListener("end", event => {
      if (this.events !== events) return;
      const { reason } = JSON.parse((event as MessageEvent).data) as { reason: Ended };
      this.disconnect();
      if (this.current) this.render(this.current, reason);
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
    this.frame = { width: 0, height: 0 };
    this.image.removeAttribute("src");
    delete this.stage.dataset.live;
  }

  private setControl(control: boolean) {
    this.control = control;
    this.page.dataset.mode = control ? "control" : "watch";
    this.controlButton.textContent = t(control ? "desktopEnd" : "desktopControl");
    this.controlButton.classList.toggle("primary", !control);
    this.controlButton.classList.toggle("secondary", control);
    if (this.current && !this.current.local && this.frame.width) this.status.textContent = t(control ? "desktopInControl" : "desktopWatching", { name: this.current.name });
    if (control) this.stage.focus({ preventScroll: true });
    else { this.outbox = []; this.typed = ""; }
  }

  private flushText() {
    clearTimeout(this.typing);
    if (this.typed) { const text = this.typed; this.typed = ""; this.send({ type: "text", text }); }
  }

  private send(input: Input) {
    if (!this.control || this.closed) return;
    const tail = this.outbox.at(-1);
    if (tail?.type === "touch" && input.type === "touch" && tail.events.length + input.events.length <= gestureLimit) tail.events.push(...input.events);
    else if (tail?.type === "scroll" && input.type === "scroll") Object.assign(tail, { x: input.x, y: input.y, deltaX: tail.deltaX + input.deltaX, deltaY: tail.deltaY + input.deltaY });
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

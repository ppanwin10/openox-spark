import { actionSheet, api, menu, nativeShell, sheet } from "./client";
import { h, icon, type IconName } from "./dom";
import { t, type StringKey } from "./i18n";
import { appShellOn, haptic, phoneKit } from "./overlay-kit";
import { closeTalk, openTalk, talkAvailable, type WatchTalk } from "./talk";
import type { PointerWay } from "./screen-gestures";

/** Decision 0055: control opens full screen, with a toolbar for moving around the Mac, a keys panel whose modifiers stay held, typing that reaches the
 * Mac as it's typed, and a hardware keyboard that works as if attached to the Mac. The page keeps its state underneath. */
export type Modifier = "Meta" | "Control" | "Alt" | "Shift";
export type ControlInput = { type: "key"; key: string } | { type: "text"; text: string } | { type: "modifiers"; held: Modifier[] };
type Options = {
  name(): string;
  locked(): boolean;
  stage: HTMLElement;
  displays(): { id: number | undefined; name: string }[];
  zoomed(): number | undefined;
  zoom(id: number | undefined): void;
  send(input: ControlInput): void;
  /** Sends the release of every held key even after control ends. */
  release(): void;
  end(): void;
  /** Decision 0069 (app shell): the view's magnification, and the bar's Zoom (2× around the pointer or the middle, or back to the whole screen). */
  zoomLevel?(): number;
  zoomToggle?(): void;
  /** The way a finger works changed (the pointer shows or goes). */
  wayChanged?(way: PointerWay): void;
  /** Whether one of several displays can be shown alone here (a phone); the Mac sheet offers Screens only then. */
  pickScreens?(): boolean;
  /** Decision 0092: a touch on the screens (watching while the agent works, a touch says to take over first). */
  touched?(): void;
};

/** Decision 0092: the line at the top while the agent has a computer task: what's happening, and the one thing to do (Take over, or Hand back). */
type Guide = { reference: string; point(display: number, x: number, y: number, stamp: string): { x: number; y: number } | undefined };
type Mark = { stamp: string; display: number; x: number; y: number; width: number; height: number; remaining: number };
export type AgentLine = { state: "working" | "idle" | "yours" | "local" | "waiting"; text: string; action: string; talk?: boolean | WatchTalk; guide?: Guide; run(): void };

const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown"]);
const codeKeys: Record<string, string> = { Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`", Backslash: "\\" };
const macViewer = /Mac|iPhone|iPad/.test(navigator.platform);
const modifiers: Modifier[] = ["Meta", "Alt", "Control", "Shift"];
const symbols: Record<Modifier, string> = { Meta: "⌘", Alt: "⌥", Control: "⌃", Shift: "⇧" };
const modifierNames: Record<Modifier, string> = { Meta: "Command", Alt: "Option", Control: "Control", Shift: "Shift" };
// The keys a phone keyboard lacks: the cap, the Host's key name and the name read aloud.
const editingKeys: [string, string, string][] = [["esc", "Escape", "Escape"], ["tab", "Tab", "Tab"], ["space", "Space", "Space"], ["return", "Enter", "Return"],
  ["delete", "Backspace", "Delete"], ["⌦", "Delete", "Forward Delete"]];
const arrowKeys: [string, string, string][] = [["←", "ArrowLeft", "Left Arrow"], ["↑", "ArrowUp", "Up Arrow"], ["↓", "ArrowDown", "Down Arrow"], ["→", "ArrowRight", "Right Arrow"]];
// Held so the input field never runs empty: Delete then always reaches the page as an input event.
const sentinel = "\u200b";
// Decision 0069: the way a finger works is kept on each device; the first control on a touch screen shows its tip once.
const wayKey = "ox.screen.way", tipKey = "ox.screen.tip";
const touchScreen = () => matchMedia("(any-pointer: coarse)").matches;
const readWay = (): PointerWay => { try { return localStorage.getItem(wayKey) === "touch" ? "touch" : "trackpad"; } catch { return "trackpad"; } };
// Each way's gestures, for the Gestures sheet: what you do, and what the Mac gets.
const gestures: Record<PointerWay, [StringKey, StringKey][]> = {
  trackpad: [["gestureSlideOne", "gestureMovePointer"], ["gestureTap", "gestureClick"], ["gestureDoubleTap", "gestureDoubleClick"], ["gestureTwoTap", "gestureRightClick"],
    ["gestureTapSlide", "gestureDrag"], ["gestureSlideTwo", "gestureScroll"], ["gesturePinch", "gestureZoomFollow"]],
  touch: [["gestureTap", "gestureClickThere"], ["gestureDoubleTap", "gestureDoubleClickThere"], ["gestureHoldLift", "gestureRightClickThere"], ["gestureHoldSlide", "gestureDragThere"],
    ["gestureTwoTap", "gestureRightClick"], ["gestureSlideOne", "gestureScrollOrMove"], ["gestureSlideTwo", "gestureScroll"], ["gesturePinch", "gestureZoom"]],
};

/** The key a viewer pressed with Command, Control or Option, as the Host's desktop key name; undefined for plain typing. */
export function desktopKey(event: KeyboardEvent) {
  const code = event.code;
  const base = specialKeys.has(event.key) ? event.key : event.key === " " ? "Space" : /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase()
    : /^Digit[0-9]$/.test(code) ? code.slice(5) : codeKeys[code] ?? (/^F([1-9]|1[0-2])$/.test(event.key) ? event.key : undefined);
  if (!base) return undefined;
  const parts = [event.metaKey || (event.ctrlKey && !macViewer) ? "ControlOrMeta" : null, event.ctrlKey && macViewer ? "Control" : null,
    event.altKey ? "Alt" : null, event.shiftKey ? "Shift" : null].filter((part): part is string => !!part);
  if (!specialKeys.has(base) && base !== "Space" && !/^F\d/.test(base) && !parts.some(part => part !== "Shift")) return undefined;
  return [...parts, base].join("+");
}

/** A typed character as a key while ⌘, ⌃ or ⌥ is held (⌘C rather than "c"); null for a character no key has, which goes as text. */
function shortcutKey(character: string) {
  if (/^[a-z0-9]$/.test(character) || /^[-=[\];',./`\\]$/.test(character)) return character;
  if (/^[A-Z]$/.test(character)) return `Shift+${character.toLowerCase()}`;
  return character === " " ? "Space" : null;
}

/** A hardware modifier key as the Mac's; on other computers Control acts as Command, as it does for shortcuts. */
function modifierOf(event: KeyboardEvent): Modifier | null {
  switch (event.key) {
    case "Meta": return "Meta";
    case "Control": return macViewer ? "Control" : "Meta";
    case "Alt": return "Alt";
    case "Shift": return "Shift";
    default: return null;
  }
}

export class ControlView {
  readonly element: HTMLElement;
  private readonly options: Options;
  private readonly area: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly typing: HTMLTextAreaElement;
  private readonly spelling = h("div", { className: "control-spelling", "data-testid": "control-spelling", hidden: true, "aria-hidden": "true" });
  private composing = false;
  private committed = false;
  private readonly keysButton: HTMLButtonElement;
  private readonly keyboardButton: HTMLButtonElement;
  private readonly screensButton: HTMLButtonElement;
  private readonly modifierButtons = new Map<Modifier, HTMLButtonElement>();
  private readonly anchor = document.createComment("desktop-stage");
  private readonly panelHeld = new Set<Modifier>();
  private readonly hardwareHeld = new Set<Modifier>();
  private sentHeld = "";
  private typed = "";
  private typingTimer?: ReturnType<typeof setTimeout>;
  private switchTimer?: ReturnType<typeof setTimeout>;
  private get switching() { return this.switchTimer !== undefined; }
  private opened = false;
  // Decision 0069 (app shell): one bar (Done, Trackpad or Touch, Keyboard, Zoom, Mac), one keys row, and tips. A modifier tapped once is held for the next key
  // or click (`panelHeld` without `locked`); tapped twice quickly, it stays held (`locked`).
  private readonly shell: boolean;
  private wayNow: PointerWay = readWay();
  private wayButton?: HTMLButtonElement;
  private zoomButton?: HTMLButtonElement;
  private row?: HTMLElement;
  private rowMain?: HTMLElement;
  private rowFn?: HTMLElement;
  private fnButton?: HTMLButtonElement;
  private tip?: HTMLElement;
  private macButton?: HTMLButtonElement;
  private readonly agentElement: HTMLElement;
  private readonly agentText: HTMLElement;
  private readonly agentAction: HTMLButtonElement;
  private readonly agentHint: HTMLElement;
  private agentRun?: () => void;
  private watch?: WatchTalk;
  private guide?: Guide;
  private mark?: { element: HTMLElement; display: number; stamp: string };
  private pointing = 0;
  private expiry?: ReturnType<typeof setTimeout>;
  private hintTimer?: ReturnType<typeof setTimeout>;
  private tipTimer?: ReturnType<typeof setTimeout>;
  private readonly locked = new Set<Modifier>();
  private readonly tapped = new Map<Modifier, number>();
  private readonly onBlur = () => this.letGo();
  private readonly onFullscreen = () => this.element.toggleAttribute("data-fullscreen", document.fullscreenElement === document.documentElement);
  // The view follows the visible part of the page, so the device keyboard (and the iPhone's bar above it) never covers the toolbar.
  private readonly fit = () => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    this.element.style.top = `${Math.round(viewport.offsetTop)}px`;
    this.element.style.height = `${Math.round(viewport.height)}px`;
  };

  constructor(options: Options) {
    this.options = options;
    this.shell = appShellOn();
    const tool = (symbol: IconName | string, label: string, testID: string, run: (button: HTMLButtonElement) => void, pressed?: boolean) => {
      const button: HTMLButtonElement = h("button", { type: "button", className: "control-tool", "data-testid": testID, "aria-label": label, title: label,
        "aria-pressed": pressed === undefined ? null : String(pressed), onclick: () => run(button) },
        symbol.length > 2 ? icon(symbol as IconName, 20) : h("span", { className: "control-glyph", "aria-hidden": "true" }, symbol), h("span", { className: "control-tool-label" }, label));
      return button;
    };
    this.keysButton = tool("⌘", t("controlKeys"), "control-keys", () => this.togglePanel(), false);
    this.keyboardButton = tool("keyboard", t("controlKeyboard"), "control-keyboard", () => this.toggleTyping(), false);
    this.screensButton = tool("monitor", t("controlScreens"), "control-screens", button => this.screensMenu(button));
    let toolbar: HTMLElement;
    if (this.shell) {
      // Decision 0069: an icon with its word under it (beside it when wide); Done is set apart on the left.
      const item = (name: IconName, label: string, testID: string, run: (button: HTMLButtonElement) => void, extra = "") => {
        const button: HTMLButtonElement = h("button", { type: "button", className: `control-item${extra}`, "data-testid": testID, "aria-label": label, title: label,
          onclick: () => run(button) }, icon(name, 22), h("span", { className: "control-item-label" }, label));
        return button;
      };
      this.keyboardButton = item("keyboard", t("controlKeyboard"), "control-keyboard", () => this.toggleKeyboard());
      this.keyboardButton.setAttribute("aria-pressed", "false");
      this.wayButton = item("trackpad", t("screenTrackpad"), "control-way", () => this.switchWay());
      this.wayButton.hidden = !touchScreen();
      this.zoomButton = item("zoomIn", t("screenZoom"), "control-zoom", () => this.options.zoomToggle?.());
      toolbar = h("div", { className: "control-bar", role: "toolbar", "aria-label": t("controlToolbar"), "data-testid": "control-bar" },
        item("close", t("screenDone"), "control-done", () => this.options.end(), " done"), h("span", { className: "control-bar-gap", "aria-hidden": "true" }),
        this.wayButton, this.keyboardButton, this.zoomButton, this.macButton = item("laptop", t("screenMac"), "control-mac", button => this.macMenu(button)));
      this.renderWay();
    } else toolbar = h("div", { className: "control-toolbar", role: "toolbar", "aria-label": t("controlToolbar") },
      tool("close", t("controlEnd"), "control-end", () => this.options.end()),
      tool("back", t("controlSpaceLeft"), "control-space-left", () => this.key("Control+ArrowLeft")),
      tool("grid", t("controlMission"), "control-mission", () => this.key("Control+ArrowUp")),
      tool("forward", t("controlSpaceRight"), "control-space-right", () => this.key("Control+ArrowRight")),
      this.keysButton, this.keyboardButton, this.screensButton,
      tool("more", t("controlMore"), "control-more", button => this.moreMenu(button)));
    const key = (cap: string, name: string, label: string, wide = false) => h("button", { type: "button", className: `control-key${wide ? " wide" : ""}`,
      "data-testid": `control-key-${name}`, "aria-label": label, title: label, onclick: () => this.key(name) }, cap);
    for (const modifier of modifiers) this.modifierButtons.set(modifier, h("button", { type: "button", className: "control-key modifier",
      "data-testid": `control-key-${modifier}`, "aria-label": modifierNames[modifier], title: modifierNames[modifier], "aria-pressed": "false",
      onclick: () => this.toggleModifier(modifier) }, symbols[modifier]));
    this.hint = h("p", { className: "control-hint", role: "status", "data-testid": "control-hint", hidden: true });
    this.panel = h("div", { className: "control-keys-panel", "data-testid": "control-keys-panel", hidden: true },
      this.hint,
      h("div", { className: "control-keys-row" }, ...editingKeys.map(([cap, name, label]) => key(cap, name, label, name === "Space"))),
      h("div", { className: "control-keys-row" }, ...this.modifierButtons.values(), h("span", { className: "control-keys-gap", "aria-hidden": "true" }),
        ...arrowKeys.map(([cap, name, label]) => key(cap, name, label))),
      h("div", { className: "control-keys-row fn" }, ...Array.from({ length: 12 }, (_, index) => key(`F${index + 1}`, `F${index + 1}`, `F${index + 1}`))));
    this.typing = h("textarea", { className: "control-typing", "data-testid": "control-typing", "aria-label": t("controlKeyboard"), rows: 1,
      autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "enter" });
    this.typing.value = sentinel;
    this.typing.addEventListener("beforeinput", event => this.beforeInput(event));
    this.typing.addEventListener("compositionstart", () => { this.finishSwitch(); this.composing = true; this.committed = false; });
    this.typing.addEventListener("compositionupdate", event => this.showSpelling(event.data));
    this.typing.addEventListener("compositionend", event => this.composed(event));
    this.typing.addEventListener("input", event => this.input(event as InputEvent));
    this.typing.addEventListener("focus", () => {
      if (this.shell) this.showRow(true);
      else this.keyboardButton.setAttribute("aria-pressed", "true");
    });
    this.typing.addEventListener("blur", () => {
      this.clearSpelling();
      // Decision 0069 (S12): the device keyboard going away takes the keys row with it, unless a switch between apps is under way.
      if (this.shell) { if (this.opened && !this.switching && this.row && !this.row.hidden && touchScreen()) this.showRow(false); return; }
      this.keyboardButton.setAttribute("aria-pressed", "false");
    });
    this.area = h("div", { className: "control-screens" });
    let keys: HTMLElement = this.panel;
    if (this.shell) {
      // Decision 0069: one row of the keys a phone keyboard lacks; fn swaps it for F1–F12 and forward delete.
      const rowKey = (cap: string, name: string, label: string) => h("button", { type: "button", className: "control-key", "data-testid": `control-key-${name}`,
        "aria-label": label, title: label, onclick: () => this.key(name) }, cap);
      const fn = (back: boolean) => {
        const button: HTMLButtonElement = h("button", { type: "button", className: "control-key fn-key", "data-testid": back ? "control-key-fn-back" : "control-key-fn",
          "aria-label": t("screenFnKeys"), title: t("screenFnKeys"), "aria-pressed": String(back), onclick: () => this.showFn(!back) }, "fn");
        return button;
      };
      this.fnButton = fn(false);
      this.rowMain = h("div", { className: "control-row-keys", "data-testid": "control-row-main" }, rowKey("esc", "Escape", "Escape"), rowKey("tab", "Tab", "Tab"),
        ...this.modifierButtons.values(), ...arrowKeys.map(([cap, name, label]) => rowKey(cap, name, label)), this.fnButton);
      this.rowFn = h("div", { className: "control-row-keys fn", "data-testid": "control-row-fn", hidden: true },
        ...Array.from({ length: 12 }, (_, index) => rowKey(`F${index + 1}`, `F${index + 1}`, `F${index + 1}`)), rowKey("⌦", "Delete", "Forward Delete"), fn(true));
      this.row = h("div", { className: "control-row", role: "group", "aria-label": t("controlKeys"), "data-testid": "control-row", hidden: true },
        this.hint, this.rowMain, this.rowFn);
      keys = this.row;
      this.tip = h("div", { className: "control-tip", role: "status", "data-testid": "control-tip", hidden: true },
        h("p", { className: "control-tip-text", "data-testid": "control-tip-text" }),
        h("button", { type: "button", className: "control-tip-ok", "data-testid": "control-tip-ok", onclick: () => this.hideTip(true) }, t("screenGotIt")));
      // A touch on the screens puts a passing tip away.
      this.area.addEventListener("pointerdown", () => { if (this.tip && !this.tip.hidden && this.tip.dataset.lasting === undefined) this.hideTip(); });
    }
    this.agentText = h("p", { className: "control-agent-text", "data-testid": "control-agent-text" });
    this.agentAction = h("button", { type: "button", className: "control-agent-action", "data-testid": "control-agent-action", onclick: () => this.agentRun?.() });
    this.agentHint = h("p", { className: "control-agent-hint", role: "status", "data-testid": "control-agent-hint", hidden: true });
    this.agentElement = h("div", { className: "control-agent", role: "status", "data-testid": "control-agent", hidden: true },
      h("div", { className: "control-agent-row" }, this.agentText, this.agentAction), this.agentHint);
    this.area.addEventListener("pointerdown", () => this.options.touched?.());
    this.element = h("div", { className: "control-view", role: "dialog", "aria-modal": "true", "data-testid": "control-view", tabindex: -1 },
      this.area, this.agentElement, this.tip ?? null, this.spelling, keys, toolbar, this.typing);
    toolbar.addEventListener("click", () => this.finishSwitch(), true);
    this.area.addEventListener("pointercancel", () => this.finishSwitch());
    // Decision 0092: what sits at the top of the screen (the lock bar) goes under the line about the agent, however tall it is.
    new ResizeObserver(() => this.element.style.setProperty("--control-agent-space", `${this.agentElement.offsetHeight}px`)).observe(this.agentElement);
    // Buttons never take focus from the typing field: the device keyboard stays up for ⌘ then a letter, and iOS doesn't swallow the tap
    // that would otherwise only close the keyboard.
    const keepTyping = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(".control-tool, .control-key, .control-row, .control-bar, .control-tip, .control-agent-action")) event.preventDefault();
    };
    this.element.addEventListener("pointerdown", keepTyping);
    this.element.addEventListener("mousedown", keepTyping);
    this.element.addEventListener("keydown", event => { event.stopPropagation(); this.keyDown(event); });
    this.element.addEventListener("keyup", event => this.keyUp(event));
    this.element.addEventListener("paste", event => {
      const value = event.clipboardData?.getData("text/plain");
      if (value) {
        event.preventDefault();
        this.finishSwitch();
        this.flush();
        this.options.send({ type: "text", text: value.slice(0, 4_000) });
        this.releaseOneShots();
      }
    });
  }

  get open() { return this.opened; }

  checkPoint(display?: number, stamp?: string) {
    if (this.mark && this.mark.display === display && this.mark.stamp !== stamp) this.clearPoint();
  }

  clearPoint() {
    this.pointing++;
    clearTimeout(this.expiry);
    this.mark?.element.remove();
    this.mark = undefined;
    this.agentElement.querySelector(".guide-result")?.remove();
  }

  private guideForm() {
    closeTalk(this.agentElement);
    this.clearPoint();
    const prior = this.agentElement.querySelector<HTMLInputElement>(".guide-query input");
    if (prior) { prior.focus(); return; }
    const input = h("input", { type: "text", maxLength: 160, autocomplete: "off", "aria-label": t("guideLabel"), placeholder: t("guideLabel"), "data-testid": "guide-label" });
    const form = h("form", { className: "guide-query", onsubmit: (event: Event) => { event.preventDefault(); void this.point(input.value.trim()); } }, input,
      h("button", { type: "submit", className: "control-agent-action", "data-testid": "guide-find" }, t("talkGuide")),
      h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "guide-close",
        onclick: () => { this.clearPoint(); form.remove(); } }, icon("close", 18)));
    for (const event of ["keydown", "keyup", "paste"]) form.addEventListener(event, e => e.stopPropagation());
    this.agentElement.append(form);
    input.focus({ preventScroll: true });
  }

  private async point(label: string) {
    this.clearPoint();
    const guide = this.guide, request = this.pointing, start = performance.now();
    if (!guide || !label || !this.open || !this.element.hasAttribute("data-watching")) return;
    const valid = () => this.open && !document.hidden && this.guide?.reference === guide.reference && this.pointing === request && this.element.hasAttribute("data-watching");
    const unavailable = () => { if (valid()) this.agentElement.append(h("p", { className: "guide-result", role: "status" }, t("guideMissing"))); };
    let mark: Mark;
    try {
      mark = await api<Mark>("/api/computer/guide", { method: "POST", json: { reference: guide.reference, label }, live: true, signal: AbortSignal.timeout(3000) });
    } catch { unavailable(); return; }
    const duration = Math.min(2500, mark.remaining - (performance.now() - start));
    if (!valid() || !mark.stamp || !Number.isFinite(duration) || duration <= 0) { unavailable(); return; }
    const a = guide.point(mark.display, mark.x, mark.y, mark.stamp);
    const b = guide.point(mark.display, mark.x + mark.width, mark.y + mark.height, mark.stamp);
    if (!a || !b || !(a.x >= 0 && a.y >= 0 && b.x <= innerWidth && b.y <= innerHeight && b.x > a.x && b.y > a.y)) { unavailable(); return; }
    const parent = this.element.getBoundingClientRect();
    const ring = h("div", { className: "guide-mark", "data-testid": "guide-mark", "aria-hidden": "true" });
    Object.assign(ring.style, { left: `${a.x - parent.left}px`, top: `${a.y - parent.top}px`, width: `${b.x - a.x}px`, height: `${b.y - a.y}px` });
    this.agentElement.querySelector(".guide-query")?.remove();
    this.agentElement.append(h("div", { className: "guide-result", role: "status" }, h("span", {}, label),
      h("button", { type: "button", className: "control-agent-action", "data-testid": "guide-clear", onclick: () => this.clearPoint() }, t("guideClear"))));
    if (a.y <= this.agentElement.getBoundingClientRect().bottom || b.y > this.area.getBoundingClientRect().bottom) {
      this.agentElement.querySelector(".guide-result")?.remove();
      unavailable();
      return;
    }
    this.mark = { element: ring, display: mark.display, stamp: mark.stamp };
    this.element.append(ring);
    this.expiry = setTimeout(() => this.clearPoint(), duration);
  }

  /** Decision 0092: the line about the agent, or none. Its button keeps its place while only the words change, so a finger on it isn't moved. */
  agentLine(line: AgentLine | null) {
    this.agentElement.hidden = !line;
    this.element.toggleAttribute("data-agent-line", !!line);
    if (this.guide?.reference !== line?.guide?.reference) {
      this.clearPoint();
      this.agentElement.querySelector(".guide-query")?.remove();
      this.agentElement.querySelector(".viewer-guide")?.remove();
      this.guide = line?.guide;
      if (this.guide) {
        const show = h("button", { type: "button", className: "viewer-guide viewer-talk-style", "data-testid": "viewer-guide", onclick: () => this.guideForm() }, t("talkGuide"));
        for (const event of ["keydown", "keyup", "paste"]) show.addEventListener(event, e => e.stopPropagation());
        this.agentAction.before(show);
      }
    }
    const watch = typeof line?.talk === "object" ? line.talk : undefined;
    if (watch?.viewer !== this.watch?.viewer || watch?.task !== this.watch?.task || watch?.chat !== this.watch?.chat ||
      watch?.title !== this.watch?.title || watch?.host !== this.watch?.host) closeTalk(this.agentElement);
    this.watch = watch;
    this.agentElement.toggleAttribute("data-watch", !!watch);
    const talk = this.agentElement.querySelector(".viewer-talk");
    if (line?.talk && this.element.hasAttribute("data-watching") && talkAvailable()) {
      if (!talk) {
        const button = h("button", { type: "button", className: "viewer-talk", "data-testid": "viewer-talk",
          onclick: () => {
            this.clearPoint();
            this.agentElement.querySelector(".guide-query")?.remove();
            const reference = this.guide?.reference;
            void openTalk(this.agentElement, this.watch, reference ? label => {
              if (reference === this.guide?.reference) void this.point(label); else this.agentNote(t("guideMissing"));
            } : undefined);
          } }, icon("mic", 16), t("talk"));
        for (const event of ["keydown", "keyup", "paste"]) button.addEventListener(event, e => e.stopPropagation());
        this.agentAction.before(button);
      }
    } else { talk?.remove(); closeTalk(this.agentElement); }
    if (!line) { this.agentRun = undefined; this.agentElement.removeAttribute("data-state"); this.agentHint.hidden = true; return; }
    this.agentElement.dataset.state = line.state;
    if (this.agentText.textContent !== line.text) this.agentText.textContent = line.text;
    if (this.agentAction.textContent !== line.action) this.agentAction.textContent = line.action;
    this.agentRun = line.run;
    if (line.state !== "working" && line.state !== "idle") this.agentHint.hidden = true;
  }

  /** Decision 0092: a passing word under the line (a touch while watching). */
  agentNote(text: string) {
    this.agentHint.textContent = text;
    this.agentHint.hidden = false;
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => { this.agentHint.hidden = true; }, 2_500);
  }

  /** Decision 0092: watching the agent, the tools that would send something wait for Take over; Done and Zoom stay. */
  watching(on: boolean) {
    if (!on) { this.clearPoint(); closeTalk(this.agentElement); }
    this.element.toggleAttribute("data-watching", on);
    for (const button of [this.keyboardButton, this.wayButton, this.macButton, this.keysButton, this.screensButton]) if (button) button.disabled = on;
    if (on) { this.letGo(); this.typing.blur(); if (this.shell) this.showRow(false); this.hideTip(); }
  }

  /** Moves the screens into the full-screen view; the page's own place for them is kept for when control ends. */
  show(watching = false) {
    if (this.opened) return;
    this.opened = true;
    this.options.stage.before(this.anchor);
    this.area.append(this.options.stage);
    this.element.setAttribute("aria-label", t("controlView", { name: this.options.name() }));
    this.refresh();
    document.body.append(this.element);
    document.documentElement.toggleAttribute("data-control-view", true);
    // Desktops use the system's full screen (in the user's click); phones fill the screen, and the iPhone app hides its status bar and may rotate.
    if (matchMedia("(pointer: fine)").matches && document.fullscreenEnabled && !document.fullscreenElement)
      void document.documentElement.requestFullscreen({ navigationUI: "hide" }).then(() => this.lockKeys(), () => {});
    document.addEventListener("fullscreenchange", this.onFullscreen);
    window.addEventListener("blur", this.onBlur);
    window.visualViewport?.addEventListener("resize", this.fit);
    window.visualViewport?.addEventListener("scroll", this.fit);
    this.fit();
    nativeShell()?.fullControl?.(true);
    this.element.focus({ preventScroll: true });
    if (!watching) this.firstTip();
  }

  /** Decision 0069: the first time control starts on a touch screen, how a finger works here. Decision 0092: after watching the agent, that's at Take over. */
  firstTip() {
    if (!this.shell || !touchScreen()) return;
    let seen = false;
    try { seen = localStorage.getItem(tipKey) === "seen"; } catch {}
    if (!seen) this.showTip(true);
  }

  /** Lets go of every held key, leaves full screen and puts the screens back on the page. */
  hide() {
    if (!this.opened) return;
    this.watching(false);
    this.agentLine(null);
    this.flush();
    if (this.panelHeld.size || this.hardwareHeld.size || this.sentHeld) { this.panelHeld.clear(); this.hardwareHeld.clear(); this.sentHeld = ""; this.options.release(); }
    this.opened = false;
    clearTimeout(this.switchTimer);
    this.switchTimer = undefined;
    this.clearSpelling();
    this.typing.blur();
    this.panel.hidden = true;
    this.keysButton.setAttribute("aria-pressed", "false");
    this.locked.clear();
    if (this.shell) { this.showRow(false); this.showFn(false); this.hideTip(); }
    this.renderModifiers();
    document.removeEventListener("fullscreenchange", this.onFullscreen);
    window.removeEventListener("blur", this.onBlur);
    window.visualViewport?.removeEventListener("resize", this.fit);
    window.visualViewport?.removeEventListener("scroll", this.fit);
    this.element.style.removeProperty("top");
    this.element.style.removeProperty("height");
    (navigator as Navigator & { keyboard?: { unlock?(): void } }).keyboard?.unlock?.();
    if (document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => {});
    this.anchor.replaceWith(this.options.stage);
    this.element.remove();
    document.documentElement.toggleAttribute("data-control-view", false);
    nativeShell()?.fullControl?.(false);
  }

  /** Screens appear and go as displays connect; the menu shows only with two or more. */
  refresh() { this.screensButton.hidden = this.options.displays().length < 2; }

  /** Pending typed text goes before a click or tap, so they arrive in order. */
  flush() {
    clearTimeout(this.typingTimer);
    if (this.typed) { const text = this.typed; this.typed = ""; this.options.send({ type: "text", text }); }
  }

  private lockKeys() {
    // Chromium can pass shortcuts the viewer's own system keeps (such as Escape) to the page while in full screen.
    void (navigator as Navigator & { keyboard?: { lock?(): Promise<void> } }).keyboard?.lock?.().catch(() => {});
  }

  private key(name: string) {
    this.flush();
    if (this.switching) {
      if (name === "Tab" || name === "Shift+Tab") this.holdSwitch();
      else if (name !== "Escape") {
        this.finishSwitch();
        if (name === "Enter") return;
      }
    }
    this.options.send({ type: "key", key: name });
    if (name === "Escape") this.finishSwitch();
    this.releaseOneShots();
  }

  /** Decision 0069 (S13): modifiers tapped once let go after the next key or click; double-tapped ones stay. */
  private releaseOneShots() {
    if (!this.shell) return;
    const once = [...this.panelHeld].filter(modifier => !this.locked.has(modifier));
    if (!once.length) return;
    for (const modifier of once) this.panelHeld.delete(modifier);
    this.renderModifiers();
    this.syncHeld();
  }

  /** After a click, a right-click or the end of a drag on the screen. */
  clicked() { this.finishSwitch(); this.releaseOneShots(); }

  private type(text: string) {
    this.typed += text;
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => this.flush(), 40);
  }

  /** Sends the held set when it changes: the keys panel's toggles and the hardware keys together. */
  private syncHeld() {
    const held = modifiers.filter(modifier => this.panelHeld.has(modifier) || this.hardwareHeld.has(modifier) || modifier === "Meta" && this.switching), key = held.join("+");
    if (key === this.sentHeld) return;
    this.sentHeld = key;
    this.flush();
    this.options.send({ type: "modifiers", held });
  }

  private holdsShortcut() {
    return this.shell && this.panelHeld.has("Shift") ||
      modifiers.some(modifier => modifier !== "Shift" && (this.panelHeld.has(modifier) || this.hardwareHeld.has(modifier)));
  }

  private toggleModifier(modifier: Modifier) {
    if (this.switching && modifier !== "Shift") {
      this.finishSwitch();
      if (modifier === "Meta") return;
    }
    if (this.shell) {
      const now = performance.now(), quick = now - (this.tapped.get(modifier) ?? -1e9) < 400;
      this.tapped.set(modifier, now);
      if (this.locked.has(modifier)) { this.locked.delete(modifier); this.panelHeld.delete(modifier); }
      else if (this.panelHeld.has(modifier)) { if (quick) this.locked.add(modifier); else this.panelHeld.delete(modifier); }
      else this.panelHeld.add(modifier);
      haptic("selection");
      this.renderModifiers();
      this.syncHeld();
      return;
    }
    if (this.panelHeld.has(modifier)) this.panelHeld.delete(modifier); else this.panelHeld.add(modifier);
    this.renderModifiers();
    this.syncHeld();
  }

  private renderModifiers() {
    for (const [modifier, button] of this.modifierButtons) {
      const temporary = modifier === "Meta" && this.switching;
      button.setAttribute("aria-pressed", String(temporary || this.panelHeld.has(modifier)));
      button.toggleAttribute("data-locked", temporary || this.locked.has(modifier));
    }
    const held = modifiers.filter(modifier => this.panelHeld.has(modifier));
    this.hint.hidden = !this.switching && !held.length;
    this.hint.textContent = this.switching ? t("controlSwitchHint") : held.length ? t("controlHeld", { keys: held.map(modifier => symbols[modifier]).join(" ") }) : "";
  }

  /** Releases held keys when the viewer looks away (another window, app or tab), so nothing stays down on the Mac. */
  /** Lets go of every held modifier (the window lost focus, or the Mac locked). */
  letGo() {
    this.clearSpelling();
    if (!this.switching && !this.panelHeld.size && !this.hardwareHeld.size) return;
    this.hardwareHeld.clear();
    this.releasePanel();
  }

  private releasePanel() {
    clearTimeout(this.switchTimer);
    this.switchTimer = undefined;
    this.panelHeld.clear(); this.locked.clear(); this.tapped.clear();
    this.renderModifiers();
    this.syncHeld();
  }

  private togglePanel(open = this.panel.hidden) {
    if (this.shell) { this.showRow(open === true); return; }
    if (!open) this.releasePanel();
    this.panel.hidden = !open;
    this.keysButton.setAttribute("aria-pressed", String(open));
  }

  private toggleTyping() {
    if (document.activeElement === this.typing) { this.typing.blur(); return; }
    this.typing.value = sentinel;
    this.typing.focus({ preventScroll: true });
    this.typing.setSelectionRange(sentinel.length, sentinel.length);
  }

  private screensMenu(anchor: HTMLElement) {
    const zoomed = this.options.zoomed(), displays = this.options.displays();
    menu(anchor, [{ label: t("desktopAllDisplays"), testID: "control-screen-all", checked: zoomed === undefined, run: () => this.options.zoom(undefined) },
      ...displays.map(({ id, name }, index) => ({ label: name ? t("desktopDisplayNamed", { number: index + 1, name }) : t("desktopDisplay", { number: index + 1 }),
        testID: `control-screen-${index + 1}`, checked: zoomed === id, run: () => this.options.zoom(id) }))]);
  }

  private moreMenu(anchor: HTMLElement) {
    menu(anchor, [
      { label: t("controlSwitchApp"), shortcut: "⌘Tab", testID: "control-switch-app", run: () => this.switchApp() },
      { label: t("controlSpotlight"), shortcut: "⌘Space", testID: "control-spotlight", run: () => this.key("ControlOrMeta+Space") },
      { label: t("controlShowDesktop"), shortcut: "F11", testID: "control-show-desktop", run: () => this.key("F11") },
      { label: t("controlLeaveFullScreen"), shortcut: "⌃⌘F", testID: "control-leave-full-screen", run: () => this.key("Control+ControlOrMeta+f") },
    ]);
  }

  /** ⌘ stays held and Tab opens the app switcher; more taps on Tab move along, and tapping ⌘ again switches, as on a keyboard. */
  private switchApp() {
    this.panelHeld.clear(); this.locked.clear(); this.tapped.clear();
    this.holdSwitch();
    this.syncHeld();
    this.showFn(false);
    this.togglePanel(true);
    this.renderModifiers();
    this.options.send({ type: "key", key: "Tab" });
  }

  private holdSwitch() {
    clearTimeout(this.switchTimer);
    this.switchTimer = setTimeout(() => this.finishSwitch(), 30_000);
  }

  private finishSwitch() {
    if (!this.switching) return;
    clearTimeout(this.switchTimer);
    this.switchTimer = undefined;
    this.renderModifiers();
    this.syncHeld();
  }

  /** Decision 0069: the way a finger works on the screen (Trackpad or Touch), kept on this device. */
  get way(): PointerWay { return this.wayNow; }

  private switchWay() {
    this.wayNow = this.wayNow === "trackpad" ? "touch" : "trackpad";
    try { localStorage.setItem(wayKey, this.wayNow); } catch {}
    haptic("selection");
    this.renderWay();
    this.options.wayChanged?.(this.wayNow);
    this.showTip(false);
  }

  private renderWay() {
    const button = this.wayButton;
    if (!button) return;
    const label = t(this.wayNow === "trackpad" ? "screenTrackpad" : "screenTouch");
    button.dataset.way = this.wayNow;
    button.setAttribute("aria-label", label);
    button.title = t(this.wayNow === "trackpad" ? "screenWayToTouch" : "screenWayToTrackpad");
    button.replaceChildren(icon(this.wayNow === "trackpad" ? "trackpad" : "hand", 22), h("span", { className: "control-item-label" }, label));
  }

  /** The current way's tip: on the first control of a touch device it stays, with Got it; after a switch it shows for 4 s. */
  private showTip(lasting: boolean) {
    const tip = this.tip;
    if (!tip) return;
    clearTimeout(this.tipTimer);
    tip.querySelector("p")!.textContent = t(this.wayNow === "trackpad" ? "screenTipTrackpad" : "screenTipTouch");
    tip.querySelector("button")!.hidden = !lasting;
    tip.toggleAttribute("data-lasting", lasting);
    tip.hidden = false;
    if (!lasting) this.tipTimer = setTimeout(() => this.hideTip(), 4_000);
  }

  private hideTip(seen = false) {
    clearTimeout(this.tipTimer);
    if (this.tip) { if (seen || this.tip.dataset.lasting !== undefined) try { localStorage.setItem(tipKey, "seen"); } catch {} this.tip.hidden = true; }
  }

  /** Keyboard: on a touch screen, the device's keyboard and the keys row together; on a computer, the row (its own keyboard already reaches the Mac). */
  private toggleKeyboard() {
    const open = !!this.row?.hidden;
    if (!open) { this.showRow(false); return; }
    this.hideTip();
    this.showRow(true);
    if (touchScreen()) {
      this.typing.value = sentinel;
      this.typing.focus({ preventScroll: true });
      this.typing.setSelectionRange(sentinel.length, sentinel.length);
    }
  }

  private showRow(open: boolean) {
    if (!this.row) return;
    this.row.hidden = !open;
    this.keyboardButton.setAttribute("aria-pressed", String(open));
    if (!open) {
      this.showFn(false);
      this.releasePanel();
      if (document.activeElement === this.typing) this.typing.blur();
    }
  }

  private showFn(on: boolean) {
    if (!this.rowMain || !this.rowFn) return;
    if (on) this.finishSwitch();
    this.rowMain.hidden = on;
    this.rowFn.hidden = !on;
  }

  /** Decision 0069 (S11): the bar's Zoom says Zoom at the whole screen and the percent when zoomed. */
  zoomed(scale: number) {
    const button = this.zoomButton;
    if (!button) return;
    const zoomed = scale > 1.01, label = zoomed ? `${Math.round(scale * 100)}%` : t("screenZoom");
    button.toggleAttribute("data-zoomed", zoomed);
    button.setAttribute("aria-label", zoomed ? t("screenZoomBack", { percent: label }) : label);
    button.title = button.getAttribute("aria-label")!;
    button.querySelector(".control-item-label")!.textContent = label;
  }

  /** Decision 0069 (S14): the Mac's own moves, each with its shortcut; the displays with two or more; Gestures. A sheet on a phone, a menu when wide. */
  private macMenu(anchor: HTMLElement) {
    const moves: { label: string; shortcut: string; testID: string; icon: IconName; run(): void }[] = [
      { label: t("controlMission"), shortcut: "⌃↑", testID: "control-mac-mission", icon: "grid", run: () => this.key("Control+ArrowUp") },
      { label: t("screenPreviousDesktop"), shortcut: "⌃←", testID: "control-mac-previous", icon: "back", run: () => this.key("Control+ArrowLeft") },
      { label: t("screenNextDesktop"), shortcut: "⌃→", testID: "control-mac-next", icon: "forward", run: () => this.key("Control+ArrowRight") },
      { label: t("controlSwitchApp"), shortcut: "⌘Tab", testID: "control-mac-switch-app", icon: "transfer", run: () => this.switchApp() },
      { label: t("controlSpotlight"), shortcut: "⌘Space", testID: "control-mac-spotlight", icon: "search", run: () => this.key("ControlOrMeta+Space") },
      { label: t("controlShowDesktop"), shortcut: "F11", testID: "control-mac-show-desktop", icon: "monitor", run: () => this.key("F11") },
      { label: t("controlLeaveFullScreen"), shortcut: "⌃⌘F", testID: "control-mac-leave-full-screen", icon: "shrink", run: () => this.key("Control+ControlOrMeta+f") },
    ];
    const zoomed = this.options.zoomed(), displays = this.options.displays();
    const screens = displays.length < 2 || this.options.pickScreens?.() === false ? [] : [{ label: t("desktopAllDisplays"), testID: "control-mac-screen-all", checked: zoomed === undefined, run: () => this.options.zoom(undefined) },
      ...displays.map(({ id, name }, index) => ({ label: name ? t("desktopDisplayNamed", { number: index + 1, name }) : t("desktopDisplay", { number: index + 1 }),
        testID: `control-mac-screen-${index + 1}`, checked: zoomed === id, run: () => this.options.zoom(id) }))];
    // Gestures are a touch screen's; a mouse or trackpad works directly.
    const field = document.activeElement === this.typing ? this.typing : null;
    const help = touchScreen() ? [{ label: t("screenGestures"), testID: "control-mac-gestures", run: () => this.gesturesSheet(field) }] : [];
    if (phoneKit()) {
      actionSheet({ testID: "control-mac-sheet", title: t("screenMac"), field, groups: [
        { rows: moves.map(({ label, shortcut, testID, icon: name, run }) => ({ label, detail: shortcut, testID, icon: icon(name, 20), run, keepsTyping: true })) },
        ...screens.length ? [{ label: t("controlScreens"), rows: screens.map(row => ({ ...row, icon: icon("monitor", 20), keepsTyping: true })) }] : [],
        ...help.length ? [{ rows: help.map(row => ({ ...row, icon: icon("help", 20) })) }] : []] });
      return;
    }
    menu(anchor, [...moves.map(({ label, shortcut, testID, run }) => ({ label, shortcut, testID, run })),
      ...screens.map((row, index) => ({ ...row, separatorBefore: index === 0 })), ...help.map(row => ({ ...row, separatorBefore: true }))]);
  }

  /** Decision 0069 (S15): both ways' gestures, the current way first. */
  private gesturesSheet(field: HTMLTextAreaElement | null) {
    const view = sheet({ testID: "control-gestures", className: "kit-action-sheet control-gestures-sheet", label: t("screenGestures"), field });
    const ways: PointerWay[] = this.wayNow === "trackpad" ? ["trackpad", "touch"] : ["touch", "trackpad"];
    view.dialog.append(h("h2", { className: "kit-sheet-title", "data-kit-drag": "" }, t("screenGestures")),
      ...ways.map(way => h("section", { className: "kit-group control-gestures-way", "data-testid": `control-gestures-${way}` },
        h("h3", {}, t(way === "trackpad" ? "screenTrackpad" : "screenTouch"), way === this.wayNow ? h("span", { className: "control-gestures-now" }, t("screenWayNow")) : null),
        h("dl", {}, ...gestures[way].flatMap(([gesture, does]) => [h("dt", {}, t(gesture)), h("dd", {}, t(does))])))),
      h("div", { className: "kit-group" }, h("button", { type: "button", className: "kit-row control-gestures-ok", "data-testid": "control-gestures-done", onclick: () => view.close() },
        h("span", { className: "kit-row-label" }, t("screenGotIt")))));
  }

  private beforeInput(event: InputEvent) {
    if (!event.cancelable || this.composing || event.isComposing || event.inputType === "insertCompositionText") return;
    const text = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
    if (this.editKey(event.inputType)) event.preventDefault();
    else if (text && (event.inputType === "insertText" || event.inputType === "insertReplacementText")) {
      event.preventDefault();
      this.insert(text);
    }
  }

  private editKey(type: string) {
    switch (type) {
      case "insertLineBreak": case "insertParagraph": this.key("Enter"); return true;
      case "deleteContentBackward": case "deleteWordBackward": case "deleteSoftLineBackward": this.key("Backspace"); return true;
      case "deleteContentForward": this.key("Delete"); return true;
      default: return false;
    }
  }

  private insert(text: string) {
    this.finishSwitch();
    const key = this.holdsShortcut() ? shortcutKey(text) : null;
    if (key) this.key(key);
    else { this.type(text); this.releaseOneShots(); }
  }

  private showSpelling(value: string) {
    const visible = this.composing && !this.options.locked() && document.activeElement === this.typing && !!value;
    this.spelling.textContent = visible ? value : "";
    this.spelling.hidden = !visible;
    if (visible) this.spelling.scrollLeft = this.spelling.scrollWidth;
  }

  private clearSpelling() {
    this.composing = false;
    this.committed = false;
    this.showSpelling("");
    this.resetTyping();
  }

  private composed(event: CompositionEvent) {
    const active = this.composing;
    this.clearSpelling();
    this.committed = true;
    if (active && event.data) { this.type(event.data); this.releaseOneShots(); }
  }

  /** Keyboards that skip the cancelable events (some Android ones) leave text in the field; it goes as typed text. */
  private input(event: InputEvent) {
    const value = this.typing.value.replaceAll(sentinel, "");
    if (this.composing || event.isComposing) {
      this.composing = true;
      this.showSpelling(value || event.data || "");
      return;
    }
    const duplicate = this.committed && (!event.inputType || event.inputType === "insertFromComposition");
    this.committed = false;
    if (duplicate) { this.resetTyping(); return; }
    if (!this.editKey(event.inputType) && value) this.insert(value);
    this.resetTyping();
  }

  private resetTyping() {
    if (this.typing.value === sentinel) return;
    this.typing.value = sentinel;
    if (document.activeElement === this.typing) this.typing.setSelectionRange(sentinel.length, sentinel.length);
  }

  private keyDown(event: KeyboardEvent) {
    if (this.composing || event.isComposing || event.keyCode === 229 || (event.target as HTMLElement | null)?.closest(".menu")) return;
    const modifier = modifierOf(event);
    if (modifier) {
      event.preventDefault();
      if (!this.hardwareHeld.has(modifier)) { this.hardwareHeld.add(modifier); this.syncHeld(); }
      return;
    }
    // Command/Control+V pastes the viewer's own clipboard as text (the paste event).
    if ((event.metaKey || event.ctrlKey) && event.code === "KeyV") return;
    const key = desktopKey(event);
    if (key) { event.preventDefault(); this.key(key); return; }
    // In the input field, typing arrives as input events (input methods included).
    if (event.target === this.typing) return;
    if (event.key.length !== 1 || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    this.finishSwitch();
    const shortcut = this.holdsShortcut() ? shortcutKey(event.key) : null;
    if (shortcut) this.key(shortcut); else { this.type(event.key); this.releaseOneShots(); }
  }

  /** After the screen stream reconnects, the Host has let go of this viewer's keys; held ones go again. */
  resync() {
    this.sentHeld = "";
    if (this.switching || this.panelHeld.size || this.hardwareHeld.size) this.syncHeld();
  }

  private keyUp(event: KeyboardEvent) {
    const modifier = modifierOf(event);
    if (!modifier || !this.hardwareHeld.has(modifier)) return;
    event.preventDefault();
    this.hardwareHeld.delete(modifier);
    this.syncHeld();
  }
}

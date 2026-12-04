import { menu, nativeShell } from "./client";
import { h, icon, type IconName } from "./dom";
import { t } from "./i18n";

/** Decision 0055: control opens full screen, with a toolbar for moving around the Mac, a keys panel whose modifiers stay held, typing that reaches the
 * Mac as it's typed, and a hardware keyboard that works as if attached to the Mac. The page keeps its state underneath. */
export type Modifier = "Meta" | "Control" | "Alt" | "Shift";
export type ControlInput = { type: "key"; key: string } | { type: "text"; text: string } | { type: "modifiers"; held: Modifier[] };
type Options = {
  name(): string;
  stage: HTMLElement;
  displays(): { id: number | undefined; name: string }[];
  zoomed(): number | undefined;
  zoom(id: number | undefined): void;
  send(input: ControlInput): void;
  /** Sends the release of every held key even after control ends. */
  release(): void;
  end(): void;
};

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
  private switching = false;
  private opened = false;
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
    const tool = (symbol: IconName | string, label: string, testID: string, run: (button: HTMLButtonElement) => void, pressed?: boolean) => {
      const button: HTMLButtonElement = h("button", { type: "button", className: "control-tool", "data-testid": testID, "aria-label": label, title: label,
        "aria-pressed": pressed === undefined ? null : String(pressed), onclick: () => run(button) },
        symbol.length > 2 ? icon(symbol as IconName, 20) : h("span", { className: "control-glyph", "aria-hidden": "true" }, symbol), h("span", { className: "control-tool-label" }, label));
      return button;
    };
    this.keysButton = tool("⌘", t("controlKeys"), "control-keys", () => this.togglePanel(), false);
    this.keyboardButton = tool("keyboard", t("controlKeyboard"), "control-keyboard", () => this.toggleTyping(), false);
    this.screensButton = tool("monitor", t("controlScreens"), "control-screens", button => this.screensMenu(button));
    const toolbar = h("div", { className: "control-toolbar", role: "toolbar", "aria-label": t("controlToolbar") },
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
    this.typing.addEventListener("compositionend", event => this.composed(event));
    this.typing.addEventListener("input", event => this.input(event as InputEvent));
    this.typing.addEventListener("focus", () => this.keyboardButton.setAttribute("aria-pressed", "true"));
    this.typing.addEventListener("blur", () => this.keyboardButton.setAttribute("aria-pressed", "false"));
    this.area = h("div", { className: "control-screens" });
    this.element = h("div", { className: "control-view", role: "dialog", "aria-modal": "true", "data-testid": "control-view", tabindex: -1 },
      this.area, this.panel, toolbar, this.typing);
    // Buttons never take focus from the typing field: the device keyboard stays up for ⌘ then a letter, and iOS doesn't swallow the tap
    // that would otherwise only close the keyboard.
    this.element.addEventListener("pointerdown", event => { if ((event.target as HTMLElement).closest(".control-tool, .control-key")) event.preventDefault(); });
    this.element.addEventListener("keydown", event => this.keyDown(event));
    this.element.addEventListener("keyup", event => this.keyUp(event));
    this.element.addEventListener("paste", event => {
      const value = event.clipboardData?.getData("text/plain");
      if (value) { event.preventDefault(); this.flush(); this.options.send({ type: "text", text: value.slice(0, 4_000) }); }
    });
  }

  get open() { return this.opened; }

  /** Moves the screens into the full-screen view; the page's own place for them is kept for when control ends. */
  show() {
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
  }

  /** Lets go of every held key, leaves full screen and puts the screens back on the page. */
  hide() {
    if (!this.opened) return;
    this.flush();
    if (this.panelHeld.size || this.hardwareHeld.size || this.sentHeld) { this.panelHeld.clear(); this.hardwareHeld.clear(); this.sentHeld = ""; this.options.release(); }
    this.opened = false;
    this.switching = false;
    this.typing.blur();
    this.panel.hidden = true;
    this.keysButton.setAttribute("aria-pressed", "false");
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
    this.options.send({ type: "key", key: name });
    if (this.switching && name !== "Tab" && name !== "Shift+Tab") this.switching = false;
  }

  private type(text: string) {
    this.typed += text;
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => this.flush(), 40);
  }

  /** Sends the held set when it changes: the keys panel's toggles and the hardware keys together. */
  private syncHeld() {
    const held = modifiers.filter(modifier => this.panelHeld.has(modifier) || this.hardwareHeld.has(modifier)), key = held.join("+");
    if (key === this.sentHeld) return;
    this.sentHeld = key;
    this.flush();
    this.options.send({ type: "modifiers", held });
  }

  private holdsShortcut() { return ["Meta", "Control", "Alt"].some(modifier => this.panelHeld.has(modifier as Modifier) || this.hardwareHeld.has(modifier as Modifier)); }

  private toggleModifier(modifier: Modifier) {
    if (this.panelHeld.has(modifier)) this.panelHeld.delete(modifier); else this.panelHeld.add(modifier);
    if (modifier === "Meta" && !this.panelHeld.has("Meta")) this.switching = false;
    this.renderModifiers();
    this.syncHeld();
  }

  private renderModifiers() {
    for (const [modifier, button] of this.modifierButtons) button.setAttribute("aria-pressed", String(this.panelHeld.has(modifier)));
    const held = modifiers.filter(modifier => this.panelHeld.has(modifier));
    this.hint.hidden = !held.length;
    this.hint.textContent = this.switching && this.panelHeld.has("Meta") ? t("controlSwitchHint") : held.length ? t("controlHeld", { keys: held.map(modifier => symbols[modifier]).join(" ") }) : "";
  }

  /** Releases held keys when the viewer looks away (another window, app or tab), so nothing stays down on the Mac. */
  /** Lets go of every held modifier (the window lost focus, or the Mac locked). */
  letGo() {
    if (!this.panelHeld.size && !this.hardwareHeld.size) return;
    this.panelHeld.clear(); this.hardwareHeld.clear(); this.switching = false;
    this.renderModifiers();
    this.syncHeld();
  }

  private togglePanel(open = this.panel.hidden) {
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
    this.switching = true;
    if (!this.panelHeld.has("Meta")) { this.panelHeld.add("Meta"); this.syncHeld(); }
    this.togglePanel(true);
    this.renderModifiers();
    this.options.send({ type: "key", key: "Tab" });
  }

  private beforeInput(event: InputEvent) {
    if (event.isComposing || event.inputType === "insertCompositionText") return;
    switch (event.inputType) {
      case "insertText": case "insertReplacementText": {
        event.preventDefault();
        const text = event.data ?? event.dataTransfer?.getData("text/plain") ?? "";
        if (!text) return;
        if (this.holdsShortcut()) {
          for (const character of text) { const key = shortcutKey(character); if (key) this.key(key); else this.type(character); }
        } else this.type(text);
        return;
      }
      case "insertLineBreak": case "insertParagraph": event.preventDefault(); this.key("Enter"); return;
      case "deleteContentBackward": case "deleteWordBackward": case "deleteSoftLineBackward": event.preventDefault(); this.key("Backspace"); return;
      case "deleteContentForward": event.preventDefault(); this.key("Delete"); return;
      default: return;
    }
  }

  /** A word built in an input method (Chinese pinyin, for example) goes once it's chosen. */
  private composed(event: CompositionEvent) {
    if (event.data) this.type(event.data);
    this.resetTyping();
  }

  /** Keyboards that skip the cancelable events (some Android ones) leave text in the field; it goes as typed text. */
  private input(event: InputEvent) {
    if (event.isComposing) return;
    const value = this.typing.value.replaceAll(sentinel, "");
    if (value) this.type(value);
    this.resetTyping();
  }

  private resetTyping() {
    if (this.typing.value === sentinel) return;
    this.typing.value = sentinel;
    if (document.activeElement === this.typing) this.typing.setSelectionRange(sentinel.length, sentinel.length);
  }

  private keyDown(event: KeyboardEvent) {
    if (event.isComposing || (event.target as HTMLElement | null)?.closest(".menu")) return;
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
    const shortcut = this.holdsShortcut() ? shortcutKey(event.key) : null;
    if (shortcut) this.key(shortcut); else this.type(event.key);
  }

  /** After the screen stream reconnects, the Host has let go of this viewer's keys; held ones go again. */
  resync() {
    this.sentHeld = "";
    if (this.panelHeld.size || this.hardwareHeld.size) this.syncHeld();
  }

  private keyUp(event: KeyboardEvent) {
    const modifier = modifierOf(event);
    if (!modifier || !this.hardwareHeld.has(modifier)) return;
    event.preventDefault();
    this.hardwareHeld.delete(modifier);
    this.syncHeld();
  }
}

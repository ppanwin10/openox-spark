/** Decision 0061: one overlay kit. Every sheet, dialog and menu on a phone in the app shell gets the same shape, motion, dismissal and focus rules from here
 * (plans/personal-agent/app-shell-interaction-rules.md, S1–S8, D1–D4, M1–M3, K6–K8). It imports nothing from the pages (only `dom.ts`), so `client.ts` and `app-shell.ts` can both use it. */

import { h } from "./dom";

/** Decision 0056: the Muse app shell is on (the root says so). */
export const appShellOn = () => document.documentElement.hasAttribute("data-app-shell");
/** Decision 0056: phones (the shell's narrow layout). */
export const narrow = () => matchMedia("(max-width: 899px)").matches;
/** A phone in the app shell: overlays follow the kit's phone rules; everywhere else they're unchanged. */
export const phoneKit = () => appShellOn() && narrow();
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const polished = () => document.documentElement.hasAttribute("data-ui-polish");
export const jumpBehavior = () => polished() && reducedMotion() ? "auto" : "smooth";

export function moveMenuFocus(event: KeyboardEvent, menu: HTMLElement) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const choices = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  if (!choices.length) return;
  event.preventDefault();
  const at = choices.findIndex(choice => choice === document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1
    : event.key === "ArrowDown" ? (at + 1) % choices.length : at <= 0 ? choices.length - 1 : at - 1;
  choices[next]?.focus();
}

export type Haptic = "selection" | "light" | "medium" | "success" | "warning" | "error";
/** The iPhone app (build 7+) turns these into the system's haptics; elsewhere they do nothing. */
export function haptic(kind: Haptic) {
  if (appShellOn()) (window as Window & { openoxNative?: { haptic?(kind: Haptic): void } }).openoxNative?.haptic?.(kind);
}

/** Decision 0056: on a phone, a closing sheet slides down from where it is (mid-drag too) and its dim (a spread shadow) fades, as Muse's do, instead of vanishing.
 * `done` removes it once it's gone, or at once with reduced motion. */
export function slideAway(sheet: HTMLElement, done: () => void, distance = "100%") {
  if (reducedMotion()) { done(); return; }
  sheet.inert = true;
  sheet.setAttribute("data-closing", "");
  sheet.style.transition = "transform 0.26s cubic-bezier(0.4, 0, 1, 1), box-shadow 0.26s ease-out";
  sheet.getBoundingClientRect();
  sheet.style.transform = `translateY(${distance})`;
  sheet.style.boxShadow = "0 0 0 100vmax rgb(0 0 0 / 0)";
  setTimeout(done, 280);
}

/** Decision 0056: a sheet on a phone follows a finger dragged down from `zone` (its grip or header: a selector, or a test of where the finger went down). Far enough,
 * or a flick, closes it, sliding on from where the finger let go; a short slow drag settles back. A tap in the zone stays a tap. */
export function dragToClose(sheet: HTMLElement, zone: string | ((event: PointerEvent) => boolean), close: () => void) {
  const inZone = (event: PointerEvent) => typeof zone === "string" ? !!(event.target as Element).closest?.(zone) : zone(event);
  let start: { id: number; x: number; y: number } | undefined, dragging = false, last = 0, lastAt = 0, speed = 0;
  sheet.addEventListener("pointerdown", event => {
    // A second finger (or a palm) doesn't take over a drag; a new first finger starts afresh.
    if (start && !event.isPrimary) return;
    if (dragging) { sheet.style.transition = "transform 0.32s var(--app-spring)"; sheet.style.transform = ""; }
    start = undefined; dragging = false;
    if (event.pointerType === "mouse" || !phoneKit() || !inZone(event)) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY }; dragging = false; last = event.clientY; lastAt = event.timeStamp; speed = 0;
  });
  sheet.addEventListener("pointermove", event => {
    if (!start || event.pointerId !== start.id) return;
    const dy = event.clientY - start.y;
    if (!dragging) {
      if (dy < 8 || Math.abs(event.clientX - start.x) > dy) return;
      dragging = true;
      sheet.setPointerCapture(event.pointerId);
      sheet.style.transition = "none";
    }
    if (event.timeStamp > lastAt) speed = (event.clientY - last) / (event.timeStamp - lastAt);
    last = event.clientY; lastAt = event.timeStamp;
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  });
  const end = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    const moved = (event.type === "pointercancel" ? last : event.clientY) - start.y, flick = event.timeStamp - lastAt < 120 && speed > 0.3, was = dragging;
    start = undefined; dragging = false;
    if (!was) return;
    if (moved > 100 || (moved > 24 && flick)) {
      haptic("light"); close();
      // A close that was turned down, or is still asking (Discard changes?), puts the sheet back where it was; it slides away from there if it does close.
      if (sheet.isConnected && !sheet.hasAttribute("data-closing") && !(sheet instanceof HTMLDialogElement && !sheet.open)) {
        sheet.style.transition = "transform 0.32s var(--app-spring)"; sheet.style.transform = "";
      }
      return;
    }
    sheet.style.transition = "transform 0.32s var(--app-spring)";
    sheet.style.transform = "";
  };
  sheet.addEventListener("pointerup", end);
  sheet.addEventListener("pointercancel", end);
}

const textField = 'textarea, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="file"]), [contenteditable]:not([contenteditable="false"])';
/** The text field that has the focus. */
export const activeField = () => {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body && active.matches(textField) ? active : null;
};
// The field being typed in when a finger (or the mouse) went down: a desktop browser moves focus to a tapped button before its click opens an overlay; the iPhone doesn't.
let pressed: { field: HTMLElement; at: number } | null = null;
document.addEventListener("pointerdown", () => { const field = activeField(); pressed = field ? { field, at: performance.now() } : null; }, { capture: true, passive: true });
/** K6: the text field being typed in (the keyboard is up for it), if any, including one the tap that opens an overlay has just moved focus away from. */
export function typingField() {
  return activeField() ?? (pressed && performance.now() - pressed.at < 1_000 && pressed.field.isConnected ? pressed.field : null);
}
/** K7/K8: the field gets its focus back (the keyboard rises again). Only call it inside the tap, drag or key that closed the overlay: WebKit shows the keyboard for
 * focus from script only then. */
export function refocus(field: HTMLElement | null) {
  if (field?.isConnected && !field.closest("[inert]")) field.focus({ preventScroll: true });
}

/** The product panel is the kit's sheet only below 700 points; wider, it's a side panel beside the chat, with no dim, drag or slide (as before the kit). */
const sidePanel = (dialog: HTMLElement) => dialog.classList.contains("product-panel") && matchMedia("(min-width: 700px)").matches;

/** S1–S5 for a `<dialog>` shown as a sheet: the kit's mark (its shape and the grip are CSS, so pages that redraw a sheet keep them), and on a phone a drag down to
 * close from the grip's strip at the top, a title marked `data-kit-drag`, or anywhere on a sheet marked `data-kit-whole` (one that doesn't scroll), and the opening
 * haptic. `close` is the sheet's own close (it may ask first). */
export function kitSheet(dialog: HTMLDialogElement, close: () => void) {
  // The full-screen file and diagram viewers are screens with their own bars, not sheets.
  if (dialog.matches(".file-viewer, .diagram-viewer")) { dialog.dataset.kit = "screen"; return; }
  dialog.dataset.kit = "sheet";
  if (!phoneKit()) return;
  dragToClose(dialog, event => !sidePanel(dialog) && (dialog.hasAttribute("data-kit-whole")
    || event.clientY - dialog.getBoundingClientRect().top <= 28 || !!(event.target as Element).closest?.("[data-kit-drag], .app-sheet-grip")), close);
  haptic("light");
}

/** S4: takes a kit sheet off the screen. It stops being modal at once (the page is usable and focus can return straight away); on a phone it stays drawn while it
 * slides away, then `remove` runs. */
export function retireSheet(dialog: HTMLDialogElement, remove: () => void, closed?: () => void) {
  const sliding = phoneKit() && dialog.dataset.kit === "sheet" && !sidePanel(dialog) && dialog.open && !reducedMotion();
  dialog.close();
  // Between closing and removing, as before: whatever lived in the sheet (its toasts) moves out first.
  closed?.();
  if (!sliding) { remove(); return; }
  slideAway(dialog, remove);
}

/** S7, M4: one row of an action sheet. */
export type SheetRow = { label: string; testID: string; icon?: Node; checked?: boolean; disabled?: boolean; destructive?: boolean; detail?: string;
  /** K8: the choice goes on with typing (the keyboard comes back if it was up); otherwise it opens something else. */
  keepsTyping?: boolean; run(): void };
export type SheetGroup = { label?: string; rows: SheetRow[] };

/** Fifth round and decision 0062: the long-press layer. A copy of what was pressed (`lift`) shows over the dimmed page while the original is hidden, with the
 * caller's `parts` (reactions, a menu) placed around it by the caller. A tap on the dim, Escape or a new window size closes it, and nothing under it can be reached
 * meanwhile. The release of the finger that opened it isn't a tap on what's now under it. `close(then)` runs `then` as it goes; without one, focus goes back. */
let openPress: { close(): void } | undefined;
export const closePressLayer = () => openPress?.close();
export function pressLayer(options: { pressed: HTMLElement; lift: HTMLElement; parts: HTMLElement[]; label: string; host?: HTMLElement }) {
  openPress?.close();
  const { pressed } = options, before = document.activeElement as HTMLElement | null;
  const host = options.host ?? pressed.closest<HTMLElement>(".shell") ?? document.body;
  let closed = false, swallowing = true;
  // Only that release's click: the next press (a new finger, a click) ends it.
  const swallow = (event: Event) => {
    // A click from the keyboard or assistive technology (no pointer: detail 0) is a choice.
    if (!swallowing || (event as MouseEvent).detail === 0) return;
    swallowing = false; event.preventDefault(); event.stopPropagation();
  };
  const pressedAgain = () => { swallowing = false; };
  const settled = setTimeout(pressedAgain, 1_000);
  document.addEventListener("click", swallow, true);
  document.addEventListener("pointerdown", pressedAgain, true);
  const dim = h("div", { className: "press-dim", "data-testid": "press-dim", onclick: () => close() });
  const layer = h("div", { className: "press-layer", role: "dialog", "aria-modal": "true", "aria-label": options.label, tabIndex: -1, "data-testid": "press-layer", "data-kit": "press" },
    dim, options.lift, ...options.parts);
  if (polished()) {
    options.lift.inert = true;
    const menu = layer.querySelector<HTMLElement>('[role="menu"]');
    if (menu) layer.addEventListener("keydown", event => {
      if (event.target === layer || menu.contains(document.activeElement)) moveMenuFocus(event, menu);
    });
  }
  host.append(layer);
  // Everything else waits while it's open (and keeps any inert it had).
  const quieted = [...host.children].filter((child): child is HTMLElement => child !== layer && child instanceof HTMLElement && !child.inert);
  for (const other of quieted) other.inert = true;
  pressed.style.visibility = "hidden";
  const dismiss = () => close();
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } };
  addEventListener("resize", dismiss);
  document.addEventListener("keydown", escape, true);
  function close(then?: () => void) {
    if (closed) return;
    closed = true;
    if (openPress === handle) openPress = undefined;
    removeEventListener("resize", dismiss);
    document.removeEventListener("keydown", escape, true);
    clearTimeout(settled);
    document.removeEventListener("click", swallow, true);
    document.removeEventListener("pointerdown", pressedAgain, true);
    for (const other of quieted) other.inert = false;
    // The original is back in its place at once; its lifted copy fades over it.
    pressed.style.visibility = "";
    then?.();
    const done = () => layer.remove();
    if (reducedMotion()) done();
    else { layer.dataset.closing = ""; setTimeout(done, 170); }
    if (!then && before?.isConnected) before.focus({ preventScroll: true });
  }
  const handle = { layer, close };
  openPress = handle;
  const first = polished() && !matchMedia("(pointer: coarse)").matches ? layer.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)') : null;
  (first ?? layer).focus({ preventScroll: true });
  return handle;
}

export type LiftChoice = { label: string; icon: Node; testID: string; destructive?: boolean; run(): void };
/** Decision 0062 (N11): Muse's menu for a row in a list. The row lifts in place as a pill over the dimmed screen, with the menu above it, or below it where it
 * doesn't fit above, inside the visible area. A choice closes it, then runs. */
export function liftMenu(row: HTMLElement, title: string, choices: LiftChoice[], label: string) {
  const rect = row.getBoundingClientRect();
  const lift = h("div", { className: "press-lift row-lift", "aria-hidden": "true" }, h("span", { className: "row-lift-title" }, title));
  const menu = h("div", { className: "press-menu row-menu", role: "menu", "data-testid": "row-menu" }, ...choices.map(choice => h("button", { type: "button", role: "menuitem",
    className: `press-item${choice.destructive ? " danger" : ""}`, "data-testid": choice.testID, onclick: () => press.close(() => { haptic("selection"); choice.run(); }) },
  choice.icon, h("span", {}, choice.label))));
  const press = pressLayer({ pressed: row, lift, parts: [menu], label });
  const styles = getComputedStyle(document.documentElement), inset = (name: string) => parseFloat(styles.getPropertyValue(name)) || 0;
  const viewport = window.visualViewport, height = viewport ? viewport.offsetTop + viewport.height : innerHeight, width = document.documentElement.clientWidth;
  const margin = 12, gap = 8, top = inset("--safe-top") + margin, bottom = height - inset("--safe-bottom") - margin;
  Object.assign(lift.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  const tall = menu.offsetHeight, span = menu.offsetWidth, above = rect.top - gap - tall >= top;
  menu.style.top = `${Math.max(top, above ? rect.top - gap - tall : Math.min(rect.bottom + gap, bottom - tall))}px`;
  menu.style.left = `${Math.max(margin, Math.min(width - margin - span, rect.left))}px`;
  menu.style.transformOrigin = above ? "left bottom" : "left top";
  menu.dataset.side = above ? "top" : "bottom";
  if (!reducedMotion()) lift.animate([{ transform: "none" }, { transform: "scale(1.04)", offset: 0.6 }, { transform: "scale(1.025)" }],
    { duration: 320, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" });
  return press;
}

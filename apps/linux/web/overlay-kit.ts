/** Decision 0061: one overlay kit. Every sheet, dialog and menu on a phone in the app shell gets the same shape, motion, dismissal and focus rules from here
 * (plans/personal-agent/app-shell-interaction-rules.md, S1–S8, D1–D4, M1–M3, K6–K8). It imports nothing from the pages, so `client.ts` and `app-shell.ts` can both use it. */

/** Decision 0056: the Muse app shell is on (the root says so). */
export const appShellOn = () => document.documentElement.hasAttribute("data-app-shell");
/** Decision 0056: phones (the shell's narrow layout). */
export const narrow = () => matchMedia("(max-width: 899px)").matches;
/** A phone in the app shell: overlays follow the kit's phone rules; everywhere else they're unchanged. */
export const phoneKit = () => appShellOn() && narrow();
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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
const activeField = () => {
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

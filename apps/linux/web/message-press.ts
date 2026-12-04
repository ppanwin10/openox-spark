import type { MenuItem } from "./client";
import { h, icon, type IconName } from "./dom";
import { t } from "./i18n";
import { haptic } from "./app-shell";
import { react, type MessageActionHost } from "./message-actions";
import { reactionEmojis } from "../../../packages/agent/src/adapters/linux/message-actions-contract";

export interface PressHost extends MessageActionHost {
  /** Whether long-press menus are on (the app shell, decision 0056). */
  on(): boolean;
  copy(text: string): void;
  select(text: string): void;
}
type Pressed = { element: HTMLElement; source: string; role: "user" | "assistant" };
type Choice = { label: string; icon: IconName; testID: string; run(): void };

const pressDelay = 480;
// Items the menu already offers itself, so the message's own list doesn't repeat them.
const covered = new Set(["copy-message", "copy-reply", "share-reply"]);

/** The message a pointer is on, and the part that lifts: a user message's bubble, or the text of one of the reply's parts. */
function messageAt(node: EventTarget | null): Pressed | undefined {
  const target = node as Element | null;
  if (!target?.closest || target.closest("a, button, input, textarea, select, summary, label, img, video, audio, [role=button], [contenteditable]")) return undefined;
  const bubble = target.closest<HTMLElement>(".turn.user .bubble");
  if (bubble) {
    const source = bubble.closest(".turn")?.querySelector<HTMLElement>("[data-message-actions]")?.dataset.messageActions;
    return source ? { element: bubble, source, role: "user" } : undefined;
  }
  const part = target.closest<HTMLElement>(".message-part"), text = part?.querySelector<HTMLElement>(":scope > .message-text");
  const source = part?.querySelector<HTMLElement>(":scope > [data-message-actions]")?.dataset.messageActions;
  return text && source && text.contains(target) ? { element: text, source, role: "assistant" } : undefined;
}

let openLayer: { close(): void } | undefined;
export function closePressMenu() { openLayer?.close(); }

/** Round 5, like Muse: a long press on a message (a right-click on a desktop) lifts it over the dimmed page, with the reactions above it and its actions below.
 * A choice, a tap outside, Escape, scrolling or resizing closes it. Listens on `root` once; does nothing while `host.on()` is false. */
export function pressMessages(root: Document | HTMLElement, host: PressHost) {
  let timer: ReturnType<typeof setTimeout> | undefined, start: { x: number; y: number } | undefined, holding = false, swallowUntil = 0;
  const cancel = () => { clearTimeout(timer); timer = undefined; start = undefined; };
  root.addEventListener("pointerdown", event => {
    const pointer = event as PointerEvent;
    cancel();
    if (pointer.pointerType === "mouse" || !pointer.isPrimary || !host.on()) return;
    const pressed = messageAt(pointer.target);
    if (!pressed || !host.current(pressed.source)) return;
    start = { x: pointer.clientX, y: pointer.clientY };
    timer = setTimeout(() => { timer = undefined; start = undefined; holding = true; haptic("medium"); open(pressed, host); }, pressDelay);
  });
  root.addEventListener("pointermove", event => {
    const pointer = event as PointerEvent;
    if (start && Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) > 8) cancel();
  });
  // Lifting the finger that opened the menu isn't a tap on what's now under it (the dim, or an item), however long it was held.
  for (const name of ["pointerup", "pointercancel"] as const) root.addEventListener(name, () => {
    cancel();
    if (holding) { holding = false; swallowUntil = Date.now() + 400; }
  }, { capture: true, passive: true });
  root.addEventListener("scroll", cancel, { capture: true, passive: true });
  root.addEventListener("click", event => { if (Date.now() < swallowUntil) { swallowUntil = 0; event.preventDefault(); event.stopPropagation(); } }, { capture: true });
  root.addEventListener("contextmenu", event => {
    // A touch's long press also brings the browser's menu on some phones: the one opened already stands.
    if (holding || Date.now() < swallowUntil) { event.preventDefault(); return; }
    if (!host.on()) return;
    // Text someone selected keeps the browser's own menu (Copy, Look Up).
    if (getSelection()?.toString()) return;
    const pressed = messageAt(event.target);
    if (!pressed || !host.current(pressed.source)) return;
    event.preventDefault();
    open(pressed, host);
  });
}

function open(pressed: Pressed, host: PressHost) {
  const current = host.current(pressed.source);
  if (!current) return;
  openLayer?.close();
  const { element, source, role } = pressed, rect = element.getBoundingClientRect(), text = element.innerText.trim();
  // Inside the shell, so the copy keeps the message's own look (its styles hang off the shell and the turn).
  const before = document.activeElement as HTMLElement | null, shell = element.closest<HTMLElement>(".shell") ?? document.body;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const more = host.more(current.target), find = (id: string) => more.find(item => item.testID === id);
  const copy = find("copy-message") ?? find("copy-reply"), share = find("share-reply");
  const choices: Choice[] = [
    { label: t("mrReply"), icon: "reply", testID: "press-reply", run: () => host.reply(current.target.ref) },
    { label: t("pressCopy"), icon: "copy", testID: "press-copy", run: () => copy ? copy.run() : host.copy(text) },
    { label: t("pressSelect"), icon: "crop", testID: "press-select", run: () => host.select(text) },
    ...share ? [{ label: t("shareReply"), icon: "share" as const, testID: "press-share", run: () => share.run() }]
      : typeof navigator.share === "function" ? [{ label: t("shareReply"), icon: "share" as const, testID: "press-share", run: () => { void navigator.share({ text }).catch(() => {}); } }] : [],
    ...more.filter((item): item is MenuItem & { icon: IconName; testID: string } => !!item.icon && !!item.testID && !covered.has(item.testID))
      .map(item => ({ label: item.label, icon: item.icon, testID: `press-${item.testID}`, run: item.run })),
  ];
  let closed = false;
  const close = (then?: () => void) => {
    if (closed) return;
    closed = true;
    openLayer = undefined;
    removeEventListener("resize", dismiss);
    document.removeEventListener("keydown", escape, true);
    for (const other of quieted) other.inert = false;
    // The message is back in its place at once; its lifted copy fades over it.
    element.style.visibility = "";
    then?.();
    const done = () => layer.remove();
    if (reduced) done();
    else { layer.dataset.closing = ""; setTimeout(done, 170); }
    if (!then && before?.isConnected) before.focus({ preventScroll: true });
  };
  const dismiss = () => close();
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } };
  const copyOf = element.cloneNode(true) as HTMLElement;
  for (const node of [copyOf, ...copyOf.querySelectorAll<HTMLElement>("[data-testid], [id]")]) { node.removeAttribute("data-testid"); node.removeAttribute("id"); }
  const lift = h("div", { className: `press-lift ${role}`, "aria-hidden": "true" }, h("div", { className: `turn ${role === "user" ? "user" : "agent"}` }, copyOf));
  const reactions = h("div", { className: "press-reactions", role: "toolbar", "aria-label": t("mrReact"), "data-testid": "press-reactions" },
    ...reactionEmojis.map((emoji, index) => h("button", { type: "button", className: `press-emoji${current.target.emoji === emoji ? " selected" : ""}`,
      "aria-pressed": String(current.target.emoji === emoji), "aria-label": emoji, "data-testid": `press-reaction-${index}`,
      onclick: () => close(() => { haptic("selection"); void react(source, emoji, host); }) }, emoji)));
  const menu = h("div", { className: "press-menu", role: "menu", "data-testid": "press-menu" }, ...choices.map(choice => h("button", { type: "button", role: "menuitem",
    className: "press-item", "data-testid": choice.testID, onclick: () => close(() => { haptic("selection"); choice.run(); }) }, icon(choice.icon, 20), h("span", {}, choice.label))));
  const dim = h("div", { className: "press-dim", "data-testid": "press-dim", onclick: dismiss });
  const layer = h("div", { className: "press-layer", role: "dialog", "aria-modal": "true", "aria-label": t("pressMenuLabel"), tabIndex: -1, "data-testid": "press-layer", "data-kit": "press" }, dim, lift, reactions, menu);
  shell.append(layer);
  // Everything else waits while it's open (and keeps any inert it had).
  const quieted = [...shell.children].filter((child): child is HTMLElement => child !== layer && child instanceof HTMLElement && !child.inert);
  for (const other of quieted) other.inert = true;

  // Above and below the message where they fit; a message too tall for both shows its top part. Sides follow the message: yours on the right, replies on the left.
  const styles = getComputedStyle(document.documentElement), inset = (name: string) => parseFloat(styles.getPropertyValue(name)) || 0;
  const height = window.visualViewport?.height ?? innerHeight, width = document.documentElement.clientWidth, margin = 12, gap = 8;
  const top = inset("--safe-top") + margin, bottom = height - inset("--safe-bottom") - margin;
  const capsule = reactions.offsetHeight, list = menu.offsetHeight;
  const shown = Math.max(56, Math.min(rect.height, bottom - top - capsule - list - gap * 2));
  const capsuleTop = Math.max(top, Math.min(rect.top - gap - capsule, bottom - capsule - gap - shown - gap - list));
  const liftTop = capsuleTop + capsule + gap;
  Object.assign(lift.style, { top: `${liftTop}px`, left: `${rect.left}px`, width: `${rect.width}px`, maxHeight: `${shown}px` });
  lift.toggleAttribute("data-clipped", shown < rect.height);
  for (const [box, y] of [[reactions, capsuleTop], [menu, liftTop + shown + gap]] as const) {
    box.style.top = `${y}px`;
    const span = box.offsetWidth;
    if (role === "user") box.style.left = `${Math.max(margin, Math.min(width - margin - span, rect.right - span))}px`;
    else box.style.left = `${Math.max(margin, Math.min(width - margin - span, rect.left))}px`;
    box.style.transformOrigin = role === "user" ? "right center" : "left center";
  }
  element.style.visibility = "hidden";
  if (!reduced) lift.animate([{ transform: `translateY(${rect.top - liftTop}px)` }, { transform: "translateY(0) scale(1.015)", offset: 0.7 }, { transform: "none" }],
    { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
  addEventListener("resize", dismiss);
  document.addEventListener("keydown", escape, true);
  // The menu itself takes focus (no ring on a tap or a click); Tab goes on to the reactions and the actions.
  layer.focus({ preventScroll: true });
  openLayer = { close: dismiss };
}

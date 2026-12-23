import { failed, type MenuItem } from "./client";
import { h, icon, type IconName } from "./dom";
import { t } from "./i18n";
import { haptic } from "./app-shell";
import { closePressLayer, polished, pressLayer, refocus, typingField } from "./overlay-kit";
import { react, type MessageActionHost } from "./message-actions";
import { reactionEmojis, type MessageTarget } from "../../../packages/agent/src/adapters/linux/message-actions-contract";

export interface PressHost extends MessageActionHost {
  /** Whether long-press menus are on (the app shell, decision 0056). */
  on(): boolean;
  linkPress(): boolean;
  copy(text: string): void;
  select(text: string): void;
  /** Decision 0064 (C9): why actions that need the Host can't be used now, or null while it's reachable. */
  away?(): string | null;
}
type Pressed = { element: HTMLElement; source: string; role: "user" | "assistant" };
type Choice = { label: string; icon: IconName; testID: string; run(): void;
  /** Works on this device alone, so also while the Host can't be reached (decision 0064). */
  local?: true };

const pressDelay = 480;
// Items the menu already offers itself, so the message's own list doesn't repeat them.
const covered = new Set(["copy-message", "copy-reply", "share-reply"]);

/** The message a pointer is on, and the part that lifts: a user message's bubble, or the text of one of the reply's parts. */
function messageAt(node: EventTarget | null, scoped = false): Pressed | undefined {
  const target = node as Element | null;
  if (!target?.closest || target.closest("a, button, input, textarea, select, summary, label, img, video, audio, [role=button], [contenteditable]")) return undefined;
  const bubble = target.closest<HTMLElement>(".turn.user .bubble");
  if (bubble) {
    const source = bubble.closest(".turn")?.querySelector<HTMLElement>("[data-message-actions]")?.dataset.messageActions;
    return source ? { element: bubble, source, role: "user" } : undefined;
  }
  const part = target.closest<HTMLElement>(".message-part"), text = part?.querySelector<HTMLElement>(":scope > .message-text");
  const source = part?.querySelector<HTMLElement>(":scope > [data-message-actions]")?.dataset.messageActions;
  if (!text || !source || !text.contains(target)) return;
  if (scoped && text.querySelector(":scope > :is(.ox-cards, .ox-table, .ox-timeline, .ox-choices)")) {
    const paragraph = target.closest("p");
    if (paragraph?.parentElement !== text) return;
    return { element: paragraph, source, role: "assistant" };
  }
  return { element: text, source, role: "assistant" };
}

export function closePressMenu() { closePressLayer(); }

/** Round 5, like Muse: a long press on a message (a right-click on a desktop) lifts it over the dimmed page, with the reactions above it and its actions below.
 * A choice, a tap outside, Escape, scrolling or resizing closes it. Listens on `root` once; does nothing while `host.on()` is false. */
export function pressMessages(root: Document | HTMLElement, host: PressHost) {
  let timer: ReturnType<typeof setTimeout> | undefined, start: { x: number; y: number } | undefined, holding = false, swallowUntil = 0;
  let unselected: { node: EventTarget | null; target: MessageTarget; revision: number } | undefined;
  const cancel = () => { clearTimeout(timer); timer = undefined; start = undefined; unselected = undefined; };
  root.addEventListener("pointerdown", event => {
    const pointer = event as PointerEvent;
    cancel();
    const mouse = pointer.pointerType === "mouse";
    if (!pointer.isPrimary || (mouse && pointer.button !== 2) || !host.on()) return;
    const scoped = host.linkPress();
    if (mouse && (!scoped || !getSelection()?.isCollapsed)) return;
    const pressed = messageAt(pointer.target, scoped);
    if (!pressed) return;
    const current = host.current(pressed.source);
    if (!current) return;
    if (mouse) {
      if (pressed.role === "assistant" && (pressed.element.matches("p") || pressed.element.querySelector("a[href]"))) {
        unselected = { node: pointer.target, ...current };
      }
      return;
    }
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
  root.addEventListener("keydown", event => {
    if (!polished() || !host.on() || !(event instanceof KeyboardEvent) || !(event.target instanceof Element)
      || !(event.key === "ContextMenu" || event.key === "F10" && event.shiftKey)) return;
    const controls = event.target.closest("[data-message-actions]");
    const text = controls?.closest(".message-part, .turn.user")?.querySelector(".message-text, .bubble");
    const pressed = messageAt(text ?? null);
    if (!pressed || !host.current(pressed.source)) return;
    event.preventDefault();
    open(pressed, host);
  });
  root.addEventListener("contextmenu", event => {
    const down = unselected;
    unselected = undefined;
    // A touch's long press also brings the browser's menu on some phones: the one opened already stands.
    if (holding || Date.now() < swallowUntil) { event.preventDefault(); return; }
    if (!host.on()) return;
    const scoped = host.linkPress();
    const pressed = messageAt(event.target, scoped);
    if (!pressed) return;
    const current = host.current(pressed.source);
    if (!current || (down && (!scoped || down.node !== event.target || down.target !== current.target || down.revision !== current.revision))) return;
    const selection = getSelection();
    if (selection?.toString()) {
      if (!down || selection.rangeCount !== 1 || !pressed.element.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
      selection.removeAllRanges();
    }
    event.preventDefault();
    open(pressed, host);
  });
}

function open(pressed: Pressed, host: PressHost) {
  const current = host.current(pressed.source);
  if (!current) return;
  const { element, source, role } = pressed, rect = element.getBoundingClientRect(), text = element.innerText.trim();
  // Inside the shell, so the copy keeps the message's own look (its styles hang off the shell and the turn).
  const shell = element.closest<HTMLElement>(".shell") ?? document.body;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const transcript = polished() ? element.closest<HTMLElement>(".transcript") : null;
  const opener = typingField() ?? document.activeElement;
  const shareCancelled = () => {
    if (!transcript || document.activeElement !== transcript || !(opener instanceof HTMLElement) || !transcript.contains(element) ||
        document.hidden || !document.hasFocus() || document.querySelector("dialog[open]")) return;
    const latest = host.current(source);
    if (latest?.revision === current.revision && latest.target.ref.revision === current.target.ref.revision) refocus(opener);
  };
  const more = host.more(current.target, shareCancelled), find = (id: string) => more.find(item => item.testID === id);
  const copy = find("copy-message") ?? find("copy-reply"), share = find("share-reply");
  // Decision 0064 (C9): while the Host can't be reached, Copy and Select still work; the rest is greyed, with the reason under the list.
  const away = host.away?.() ?? null;
  const choices: Choice[] = [
    { label: t("mrReply"), icon: "reply", testID: "press-reply", run: () => host.reply(current.target.ref) },
    { label: t("pressCopy"), icon: "copy", testID: "press-copy", local: true, run: () => copy && !away ? copy.run() : host.copy(text) },
    { label: t("pressSelect"), icon: "crop", testID: "press-select", local: true, run: () => host.select(text) },
    ...typeof navigator.share === "function" ? [{ label: t("shareReply"), icon: "share" as const, testID: "press-share",
      local: share ? undefined : true as const, run: () => {
        refocus(transcript);
        if (share) return share.run();
        void navigator.share({ text }).catch(error => {
          if (error instanceof DOMException && error.name === "AbortError") shareCancelled();
          else if (polished()) failed(error);
        });
      } }] : [],
    ...more.filter((item): item is MenuItem & { icon: IconName; testID: string } => !!item.icon && !!item.testID && !covered.has(item.testID))
      .map(item => ({ label: item.label, icon: item.icon, testID: `press-${item.testID}`, run: item.run })),
  ];
  const copyOf = element.cloneNode(true) as HTMLElement;
  for (const node of [copyOf, ...copyOf.querySelectorAll<HTMLElement>("[data-testid], [id]")]) { node.removeAttribute("data-testid"); node.removeAttribute("id"); }
  const content = element.matches(".message-text > p") ? h("div", { className: "markdown message-text" }, copyOf) : copyOf;
  const lift = h("div", { className: `press-lift ${role}`, "aria-hidden": "true" }, h("div", { className: `turn ${role === "user" ? "user" : "agent"}` }, content));
  const reactions = h("div", { className: "press-reactions", role: "toolbar", "aria-label": t("mrReact"), "data-testid": "press-reactions" },
    ...reactionEmojis.map((emoji, index) => h("button", { type: "button", className: `press-emoji${current.target.emoji === emoji ? " selected" : ""}`, disabled: !!away,
      "aria-pressed": String(current.target.emoji === emoji), "aria-label": emoji, "data-testid": `press-reaction-${index}`,
      onclick: () => layer.close(() => { haptic("selection"); void react(source, emoji, host); }) }, emoji)));
  const menu = h("div", { className: "press-menu", role: "menu", "data-testid": "press-menu" }, ...choices.map(choice => h("button", { type: "button", role: "menuitem",
    className: "press-item", "data-testid": choice.testID, disabled: !!away && !choice.local, onclick: () => layer.close(() => { haptic("selection"); choice.run(); }) },
    icon(choice.icon, 20), h("span", {}, choice.label))),
    away ? h("p", { className: "press-away-note", role: "note", "data-testid": "press-away-note" }, away) : null);
  // Decision 0062: the kit's long-press layer (the dim, closing, focus), shared with the sidebar's row menu.
  const layer = pressLayer({ pressed: element, lift, parts: [reactions, menu], label: t("pressMenuLabel"), host: shell });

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
  if (!reduced) lift.animate([{ transform: `translateY(${rect.top - liftTop}px)` }, { transform: "translateY(0) scale(1.015)", offset: 0.7 }, { transform: "none" }],
    { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
}

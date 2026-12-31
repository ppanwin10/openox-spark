import type { Space } from "@openox/agent/linux";
import { menu, nativeShell, sheet, toast, type MenuItem } from "./client";
import { appShellOn, haptic, liftMenu, polished, type LiftChoice } from "./overlay-kit";
import { h, icon, type IconName } from "./dom";
import { spacedLatin, t } from "./i18n";
import { spaceIcon, useKeptArtwork } from "./space-icon";
import { withRailTooltip } from "./rail-tooltip";

/** Decision 0056: the Muse app shell. One sidebar (Tabs, then the rest of the pages and the Spaces, then Side chats) and a floating tab bar on every client. Decision 0063:
 * Connectors is one of the pages. */
// Decision 0061: the shell's sheet helpers live in the overlay kit, shared with client.ts.
export { appShellOn, dragToClose, haptic, slideAway, type Haptic } from "./overlay-kit";

let tracking = false;
export type SheetChoice = { label: string; icon: IconName; testID: string; detail?: string; run(): void;
  /** Decision 0081: greyed on its own (while the Host is away, only what it needs). */
  disabled?: boolean };
/** Round 5: Muse's "+" sheet on phones: Library tiles, then rows. Decision 0061: it's the kit's bottom sheet, attached to the bottom edge. Opening it lowers the
 * keyboard; closing it without a choice (a tap outside, a drag down, Escape) gives the message box its focus back if it had it, so the keyboard comes back. A choice
 * closes it and runs at once (a file chooser has to open in the same tap). */
export function plusSheet(options: { tiles: SheetChoice[]; rows: SheetChoice[]; field: HTMLElement; opener: HTMLElement; picked(typing: boolean): void;
  /** Decision 0064 (C8): every choice greyed, with one line saying why (the Host can't be reached). */
  disabled?: boolean; note?: string }) {
  const typing = document.activeElement === options.field;
  const view = sheet({ testID: "plus-sheet", className: "plus-sheet", label: t("attach"), whole: true });
  const choose = (choice: SheetChoice) => {
    if (!view.open() || options.disabled || choice.disabled) return;
    haptic("selection");
    // The page is usable again at once; the sheet stays drawn while it slides away.
    view.retire();
    options.picked(typing);
    choice.run();
  };
  const button = (choice: SheetChoice, className: string, labelled: boolean) => h("button", { type: "button", className, "data-testid": choice.testID, disabled: !!options.disabled || !!choice.disabled,
    ...labelled ? {} : { "aria-label": choice.label, title: choice.label }, onclick: () => choose(choice) }, icon(choice.icon, labelled ? 22 : 26),
    labelled ? h("span", {}, choice.label) : null, labelled && choice.detail ? h("span", { className: "plus-row-detail" }, choice.detail) : null);
  view.dialog.append(...options.note ? [h("p", { className: "plus-note", role: "status", "data-testid": "plus-note" }, options.note)] : [],
    h("p", { className: "plus-label" }, t("plusLibrary")),
    h("div", { className: "plus-tiles" }, ...options.tiles.map(choice => button(choice, "plus-tile", false))),
    h("div", { className: "plus-rows" }, ...options.rows.map(choice => button(choice, "plus-row", true))));
  return view.dialog;
}
/** Like Muse, focus rings are for keyboards, but WebKit on the iPhone rings what script focuses after a tap (a dialog's first button, a menu's first item).
 * The root says "touch" after a finger or pen until a key that moves focus (Tab, or an arrow, Enter or Space outside a text field); the CSS hides rings meanwhile. */
export function trackInput() {
  if (tracking) return;
  tracking = true;
  const root = document.documentElement;
  document.addEventListener("pointerdown", event => { if (event.pointerType === "mouse") delete root.dataset.input; else root.dataset.input = "touch"; }, { capture: true, passive: true });
  document.addEventListener("keydown", event => {
    const typing = !!(event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
    if (event.key === "Tab" || (!typing && (event.key.startsWith("Arrow") || event.key === "Enter" || event.key === " "))) delete root.dataset.input;
  }, { capture: true, passive: true });
}

export type PageKey = "feed" | "ideas" | "goals" | "computer" | "connectors" | "library";
export type Where = { chat: boolean; page: PageKey | null; space: string | null };
export interface ShellHost {
  agentName(): string;
  /** Decision 0092: the chat's computer icon was tapped. */
  openComputer?(): void;
  /** Decision 0080: the line under the agent's name saying where OpenOx runs; null when there's nothing to say. */
  whereLine?(): Node | null;
  avatar(): string;
  /** The pages this Host offers, with their address and, for Computer, the label it goes by here. */
  pages(): { key: PageKey; href: string; label?: string }[];
  sidebarSpaces(): Space[];
  mainSpaces(): Space[];
  spacesAvailable(): boolean;
  wide(): boolean;
  /** False while a Space's side chat takes the sidebar's place. */
  hasSidebar(): boolean;
  /** Decision 0085: a page with no sidebar has ‹ in its place (the away chat goes back to the computer's page). */
  back?(): { label: string; run(): void } | null;
  sidebarShown(): boolean;
  toggleSidebar(): void;
  closeSidebar(): void;
  openAgent(): void;
  search(): void;
  settings(): void;
  newChat(): void;
  createSpace(): void;
  placeSpace(space: Space, patch: { placement?: "main" | "sidebar" | "hidden"; order?: number }): Promise<void>;
  refreshSpaces(): Promise<void>;
  changed(): void;
  /** Decision 0062: the arrangement saved on the Host (null before the first one), and saving a new one (it applies at once). */
  arrangement(): Arrangement | null;
  saveArrangement(next: Arrangement): Promise<void>;
  /** Decision 0314: takes a page or a Space out of the navigation, with Undo; absent where the Host doesn't offer it. */
  removeTab?: (id: string, name: string) => void;
  /** Decision 0062 (N11): a side chat's menu: from a long press or a right-click the row lifts; from the row's ⋯ (`anchor`) it's an anchored menu. */
  chatMenu(id: number, row: HTMLElement, anchor?: HTMLElement): void;
}

/** Decision 0062: page keys and `space:<id>` in Tabs after Main chat, then the rest of the pages and Spaces under them. */
export type Arrangement = { tabs: string[]; others: string[]; /** Decision 0314: pages the person took out. */ removed?: string[] };
/** Decision 0314: what the person may not use. The other pages lead to what they have, and stay. */
export const removablePages: PageKey[] = ["feed", "ideas", "goals"];
const removable = (host: ShellHost, id: string | undefined) => !!host.removeTab && !!id && (id.startsWith("space:") || removablePages.includes(id as PageKey));
/** Decision 0062: Tabs hold Main chat and four more (five in all). */
const tabLimit = 4;
const pageGlyphs: Record<PageKey, IconName> = { feed: "feedPages", ideas: "bulb", goals: "goal", computer: "monitor", connectors: "grid", library: "library" };
const pageLabels: Record<PageKey, () => string> = {
  feed: () => t("museFeed"), ideas: () => t("museIdeas"), goals: () => t("museGoals"), computer: () => t("museComputer"), connectors: () => t("museConnectors"),
  library: () => t("museLibrary"),
};

// Decision 0056 kept where the pages sit on each device. Decision 0062 keeps the whole arrangement on the Host; a device's own one is carried over once.
const placementKey = "ox.appNav";
export const localPlacement = () => { try { return localStorage.getItem(placementKey); } catch { return null; } };
type Placement = { tabs: PageKey[]; spaces: PageKey[] };
export function pagePlacement(available: PageKey[]): Placement {
  let saved: Partial<Placement> = {};
  try { saved = JSON.parse(localStorage.getItem(placementKey) ?? "{}") as Partial<Placement>; } catch { saved = {}; }
  const known = (list: unknown) => Array.isArray(list) ? [...new Set(list.filter((key): key is PageKey => available.includes(key as PageKey)))] : [];
  const tabs = known(saved.tabs), spaces = known(saved.spaces).filter(key => !tabs.includes(key));
  const preferred: PageKey[] = ["feed", "ideas", "goals", "computer"];
  if (!available.includes("computer")) preferred.push("library");
  // Decision 0063 (N21): pages new to the placement join the top of the rest, in the Host's order (Connectors, then Library).
  const fresh: PageKey[] = [];
  for (const key of available) if (!tabs.includes(key) && !spaces.includes(key)) (preferred.includes(key) ? tabs : fresh).push(key);
  return { tabs, spaces: [...fresh, ...spaces] };
}

type Entry = { id: string; href: string; label: string; glyph(size: number): Node; selected: boolean; page?: PageKey; space?: Space };
const moveID = (entry: Entry) => entry.page ?? `space:${entry.space!.id}`;
const chatEntry = (where: Where): Entry => ({ id: "chat", href: "#/main", label: t("museMainChat"), glyph: size => icon("chat", size), selected: where.chat });
function pageEntry(host: ShellHost, key: PageKey, where: Where): Entry {
  const page = host.pages().find(item => item.key === key)!;
  return { id: key, href: page.href, label: page.label ?? pageLabels[key](), glyph: size => icon(pageGlyphs[key], size), selected: where.page === key, page: key };
}
const spaceEntry = (space: Space, where: Where): Entry => ({ id: `space-${space.id}`, href: `#/spaces/${encodeURIComponent(space.id)}`, label: space.name,
  glyph: size => spaceIcon(space, size, size - 2), selected: where.space === space.id, space });
/** Decision 0062: what the sidebar and tab bar show. The saved arrangement gives the order; a Space's own placement on the Host says which section it's in (a
 * Space moved elsewhere, by its page's menu, the classic pages or the assistant, joins the end of its section), and pages new to the Host join the top of the rest (0063). Before
 * any arrangement is saved, pages sit where this device kept them and Spaces follow. Tabs past the limit wait at the top of the rest. */
export function arrange(host: ShellHost): Arrangement {
  const saved = host.arrangement(), removed = host.removeTab ? saved?.removed ?? [] : [];
  const pages = host.pages().map(page => page.key).filter(key => !removed.includes(key)), main = host.mainSpaces().map(space => `space:${space.id}`), side = host.sidebarSpaces().map(space => `space:${space.id}`);
  let tabs: string[], others: string[];
  if (saved) {
    tabs = saved.tabs.filter(id => pages.includes(id as PageKey) || main.includes(id));
    others = saved.others.filter(id => pages.includes(id as PageKey) || side.includes(id));
    tabs.push(...main.filter(id => !tabs.includes(id)));
    // Decision 0063 (N21): a page the Host didn't offer when this was saved (Connectors) joins the top of the rest; new Spaces join its end.
    others = [...pages.filter(key => !tabs.includes(key) && !others.includes(key)), ...others, ...side.filter(id => !others.includes(id))];
  } else {
    const placement = pagePlacement(pages);
    tabs = [...placement.tabs, ...main];
    others = [...placement.spaces, ...side];
  }
  const kept = removed.length ? { removed } : {};
  return tabs.length > tabLimit ? { tabs: tabs.slice(0, tabLimit), others: [...tabs.slice(tabLimit), ...others], ...kept } : { tabs, others, ...kept };
}
function model(host: ShellHost, where: Where) {
  const ids = arrange(host), spaces = new Map([...host.mainSpaces(), ...host.sidebarSpaces()].map(space => [`space:${space.id}`, space]));
  const entry = (id: string) => spaces.has(id) ? spaceEntry(spaces.get(id)!, where) : pageEntry(host, id as PageKey, where);
  return { ids, tabs: [chatEntry(where), ...ids.tabs.map(entry)], spaces: ids.others.map(entry) };
}

/** Decision 0062 (N8): with a mouse or keyboard, the row menu: Move to Tabs (into full Tabs the last tab moves out, as a drag does) or Remove from Tabs, Move up
 * and down, and Hide for a Space. A Space opened from Library (hidden) can go to Tabs or the rest. */
function moves(host: ShellHost, where: Where, entry: Entry): MenuItem[] {
  const ids = arrange(host), id = moveID(entry), inTabs = ids.tabs.includes(id), list = inTabs ? ids.tabs : ids.others, index = list.indexOf(id);
  const failed = (error: unknown) => { toast(error instanceof Error ? error.message : String(error), "error"); void host.refreshSpaces().then(() => host.changed()); };
  const save = (next: Arrangement) => { haptic("selection"); void host.saveArrangement(next).catch(failed); };
  const intoTabs = (others: string[]): Arrangement => ids.tabs.length < tabLimit ? { tabs: [...ids.tabs, id], others }
    : { tabs: [...ids.tabs.slice(0, tabLimit - 1), id], others: [ids.tabs[tabLimit - 1]!, ...others] };
  const items: MenuItem[] = [];
  const space = entry.space;
  if (index < 0) {
    if (!space) return items;
    // Placed first (the Host leaves hidden Spaces out of an arrangement), then put in its place.
    const place = (placement: "main" | "sidebar", next: () => Arrangement) => () => {
      haptic("selection");
      void host.placeSpace(space, { placement }).then(() => host.refreshSpaces()).then(() => host.saveArrangement(next())).catch(failed);
    };
    items.push({ label: t("appMoveToTabs"), icon: "plus", testID: "app-move-tabs", run: place("main", () => intoTabs(ids.others.filter(item => item !== id))) },
      { label: t("appMoveToMore"), icon: "space", testID: "app-move-spaces", run: place("sidebar", () => ({ tabs: ids.tabs.filter(item => item !== id), others: [...ids.others.filter(item => item !== id), id] })) });
    return items;
  }
  items.push(inTabs
    ? { label: t("appMoveOutOfTabs"), icon: "space", testID: "app-move-spaces", run: () => save({ tabs: ids.tabs.filter(item => item !== id), others: [id, ...ids.others] }) }
    : { label: t("appMoveToTabs"), icon: "plus", testID: "app-move-tabs", run: () => save(intoTabs(ids.others.filter(item => item !== id))) });
  const shift = (by: number) => () => {
    const next = [...list]; [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    save(inTabs ? { tabs: next, others: ids.others } : { tabs: ids.tabs, others: next });
  };
  if (index > 0) items.push({ label: t("museMoveUp"), icon: "sort", testID: "app-move-up", run: shift(-1) });
  if (index < list.length - 1) items.push({ label: t("museMoveDown"), icon: "down", testID: "app-move-down", run: shift(1) });
  if (removable(host, id)) items.push({ label: t("appRemove"), icon: "trash", testID: "app-remove", separatorBefore: true, run: () => host.removeTab!(id, entry.label) });
  else if (space) items.push({ label: t("appHide"), icon: "eyeOff", testID: "app-hide", separatorBefore: true, run: () => {
    void host.placeSpace(space, { placement: "hidden" }).then(() => host.refreshSpaces()).then(() => { host.changed(); toast(t("appHidden")); }).catch(failed);
  } });
  return items;
}
export const spaceMoves = (host: ShellHost, where: Where, space: Space) => moves(host, where, spaceEntry(space, where));

const pressedRecently = (target: HTMLElement) => Date.now() - Number(target.dataset.pressed ?? 0) < 800;
const offset = (y: number) => Math.abs(y) < 0.5 ? "" : `translateY(${y}px)`;
/** Decision 0062: while a finger is pressing a row (or dragging one) the sidebar isn't redrawn under it; a redraw that waited happens once it's let go. */
function pressing(list: HTMLElement, on: boolean, host: ShellHost) {
  const element = list.closest<HTMLElement>(".app-sidebar");
  if (!element) return;
  if (on) { element.setAttribute("data-pressing", ""); return; }
  if (!element.hasAttribute("data-pressing")) return;
  element.removeAttribute("data-pressing");
  if (!element.hasAttribute("data-arranging") && element.hasAttribute("data-stale")) { element.removeAttribute("data-stale"); host.changed(); }
}

function row(host: ShellHost, where: Where, entry: Entry, movable: boolean) {
  const link: HTMLAnchorElement = h("a", { href: entry.href, className: "app-row", "aria-current": entry.selected ? "page" : null, "data-testid": `app-row-${entry.id}`,
    onclick: (event: Event) => {
      if (pressedRecently(link)) { event.preventDefault(); return; }
      haptic("selection"); host.closeSidebar();
    } }, entry.glyph(22), h("span", { className: "app-row-label" }, entry.label));
  const wrap = h("div", { className: `app-row-wrap${entry.selected ? " selected" : ""}`, "data-row": entry.id }, link);
  if (!movable) return wrap;
  // Decision 0062: a drag moves it (arrangeRows); the menu is for a mouse (right-click, or ⋯ on hover) and the keyboard (the menu key).
  wrap.dataset.move = moveID(entry);
  link.draggable = false;
  for (const image of link.querySelectorAll("img")) image.draggable = false;
  let touchedAt = 0;
  link.addEventListener("pointerdown", event => { if (event.pointerType !== "mouse") touchedAt = Date.now(); });
  link.addEventListener("contextmenu", event => {
    event.preventDefault();
    // A finger's long press lifts the row instead.
    if (Date.now() - touchedAt < 1_500 || pressedRecently(link)) return;
    menu(link, moves(host, where, entry));
  });
  const more: HTMLButtonElement = h("button", { type: "button", className: "app-row-more", "aria-label": t("appRowOptions", { name: entry.label }), title: t("moreOptions"),
    "aria-haspopup": "menu", "data-testid": `app-row-more-${entry.id}`, onclick: () => menu(more, moves(host, where, entry)) }, icon("more", 18));
  wrap.append(more);
  return wrap;
}
const section = (id: string, label: string, ...children: (Node | null)[]) =>
  h("section", { className: "app-section", "data-testid": `app-section-${id}`, "aria-label": label }, h("h3", { className: "app-section-label" }, label), ...children);

/** Decision 0314: below the navigation while something that can go is held; dropped on it, it's gone. */
const trashCan = () => h("div", { className: "app-trash", "data-testid": "app-trash", "aria-hidden": "true" }, icon("trash", 22));
function overTrash(can: HTMLElement | null, x: number, y: number) {
  if (!can) return false;
  // Where it stands, whatever it is growing to; a finger needn't be exact.
  const box = can.parentElement!.getBoundingClientRect(), left = box.left + can.offsetLeft, top = box.top + can.offsetTop, room = 14;
  const over = x >= left - room && x <= left + can.offsetWidth + room && y >= top - room && y <= top + can.offsetHeight + room;
  if (over && !can.hasAttribute("data-over")) haptic("light");
  can.toggleAttribute("data-over", over);
  return over;
}

/** Decision 0062 (N1–N7): Muse's way to arrange the sidebar. A long press (with a mouse, a small move) lifts a page or Space row; it follows the pointer while the
 * other rows slide out of its way, and letting go drops it there. Main chat stays first and nothing goes below "Create a space". A row dragged into full Tabs pushes
 * the last tab down to the top of the rest, and it comes back if the row leaves again. Escape, or the system taking the touch, puts everything back. */
function arrangeRows(body: HTMLElement, host: ShellHost) {
  const tabsNav = body.querySelector<HTMLElement>('[data-testid="app-section-tabs"] .app-rows'), moreNav = body.querySelector<HTMLElement>('[data-testid="app-section-spaces"] .app-rows');
  const rule = body.querySelector<HTMLElement>(".app-more-rule"), chat = tabsNav?.querySelector<HTMLElement>('.app-row-wrap[data-row="chat"]');
  if (!tabsNav || !moreNav || !chat) return;
  const movable = (nav: HTMLElement) => [...nav.querySelectorAll<HTMLElement>(":scope > .app-row-wrap[data-move]")];
  const sidebar = () => body.closest<HTMLElement>(".app-sidebar");
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const order = (tabs: HTMLElement[], more: HTMLElement[]) => JSON.stringify([tabs.map(item => item.dataset.move), more.map(item => item.dataset.move)]);
  type Press = { wrap: HTMLElement; link: HTMLElement; pointer: number; touch: boolean; x: number; y: number; timer?: ReturnType<typeof setTimeout> };
  const can = host.removeTab ? trashCan() : null;
  type Drag = { wrap: HTMLElement; link: HTMLElement; pointer: number; startY: number; lastX: number; lastY: number; can: HTMLElement | null; gone: boolean; scroll: number; origin: Map<HTMLElement, number>; tabs: HTMLElement[];
    more: HTMLElement[]; tabsTop: number; moreTop: number; step: number; tabsBefore: number; was: string; final: { tabs: HTMLElement[]; more: HTMLElement[] }; frame: number };
  let pending: Press | undefined, drag: Drag | undefined, settling = false;
  // A press is let go anywhere (a mouse can leave its row before it lifts).
  const released = (event: PointerEvent) => { if (pending?.pointer === event.pointerId) cancel(); };
  const watch = (on: boolean) => {
    for (const name of ["pointerup", "pointercancel"] as const) {
      if (on) document.addEventListener(name, released, true); else document.removeEventListener(name, released, true);
    }
  };

  // Where each row goes for the row being dragged at the nearest place it can go, with the rest sliding there.
  const place = () => {
    if (!drag) return;
    const { wrap, origin, tabs, more, tabsTop, moreTop, step, tabsBefore } = drag;
    const dy = drag.lastY - drag.startY + body.scrollTop - drag.scroll, center = origin.get(wrap)! + dy + step / 2;
    drag.gone = overTrash(drag.can, drag.lastX, drag.lastY);
    wrap.style.transform = `translateY(${dy}px) scale(${drag.gone ? 0.86 : 1.03})`;
    if (drag.gone) {
      // The others close up, as they will be.
      const shift = (tabs.length - tabsBefore) * step;
      tabs.forEach((item, index) => { item.style.transform = offset(tabsTop + index * step - origin.get(item)!); });
      more.forEach((item, index) => { item.style.transform = offset(moreTop + shift + index * step - origin.get(item)!); });
      if (rule) rule.style.transform = offset(shift);
      drag.final = { tabs, more };
      return;
    }
    let best = { tabs: true, index: 0, distance: Infinity };
    for (let index = 0; index <= tabs.length; index++) {
      const distance = Math.abs(tabsTop + index * step + step / 2 - center);
      if (distance < best.distance) best = { tabs: true, index, distance };
    }
    const without = (tabs.length - tabsBefore) * step;
    for (let index = 0; index <= more.length; index++) {
      const distance = Math.abs(moreTop + without + index * step + step / 2 - center);
      if (distance < best.distance) best = { tabs: false, index, distance };
    }
    const finalTabs = [...tabs], finalMore = [...more];
    if (best.tabs) {
      finalTabs.splice(best.index, 0, wrap);
      if (finalTabs.length > tabLimit) finalMore.unshift(finalTabs.splice(finalTabs.findLastIndex(item => item !== wrap), 1)[0]!);
    } else finalMore.splice(best.index, 0, wrap);
    const shift = (finalTabs.length - tabsBefore) * step;
    finalTabs.forEach((item, index) => { if (item !== wrap) item.style.transform = offset(tabsTop + index * step - origin.get(item)!); });
    finalMore.forEach((item, index) => { if (item !== wrap) item.style.transform = offset(moreTop + shift + index * step - origin.get(item)!); });
    if (rule) rule.style.transform = offset(shift);
    drag.final = { tabs: finalTabs, more: finalMore };
  };
  // Near the sidebar's top or bottom edge, the list scrolls under the row.
  const edges = () => {
    if (!drag) return;
    if (!drag.wrap.isConnected) { cancel(); return; }
    const box = body.getBoundingClientRect(), by = drag.gone ? 0 : drag.lastY < box.top + 44 ? -6 : drag.lastY > box.bottom - 44 ? 6 : 0;
    if (by) { const before = body.scrollTop; body.scrollTop += by; if (body.scrollTop !== before) place(); }
    drag.frame = requestAnimationFrame(edges);
  };
  const escape = (event: KeyboardEvent) => { if (drag && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); } };
  // Until a drop or cancel has settled (and the sidebar is redrawn), a new press waits.
  const settle = (then: () => void) => { settling = true; setTimeout(() => {
    settling = false;
    document.removeEventListener("keydown", escape, true);
    const element = sidebar();
    element?.removeAttribute("data-arranging");
    element?.removeAttribute("data-removing");
    can?.remove();
    then();
    // A redraw that waited for the drag happens now.
    if (element?.hasAttribute("data-stale")) { element.removeAttribute("data-stale"); host.changed(); }
  }, reduced() ? 0 : 210); };
  const lift = () => {
    const press = pending;
    pending = undefined;
    watch(false);
    if (!press || !press.wrap.isConnected) { pressing(body, false, host); return; }
    clearTimeout(press.timer);
    const tabs = movable(tabsNav), more = movable(moreNav);
    const origin = new Map([...tabs, ...more].map(item => [item, item.getBoundingClientRect().top]));
    const step = chat.getBoundingClientRect().height + (parseFloat(getComputedStyle(tabsNav).rowGap) || 0);
    const goes = can && removable(host, press.wrap.dataset.move) ? can : null;
    drag = { wrap: press.wrap, link: press.link, pointer: press.pointer, startY: press.y, lastX: press.x, lastY: press.y, can: goes, gone: false, scroll: body.scrollTop, origin,
      tabs: tabs.filter(item => item !== press.wrap), more: more.filter(item => item !== press.wrap), tabsTop: chat.getBoundingClientRect().top + step,
      moreTop: more[0] ? origin.get(more[0])! : moreNav.getBoundingClientRect().top, step, tabsBefore: tabs.length, was: order(tabs, more), final: { tabs, more }, frame: 0 };
    try { press.link.setPointerCapture(press.pointer); } catch { /* the pointer has gone: its release or cancel ends the drag */ }
    press.link.dataset.pressed = String(Date.now());
    haptic("medium");
    sidebar()?.setAttribute("data-arranging", "");
    sidebar()?.removeAttribute("data-pressing");
    press.wrap.setAttribute("data-lifted", "");
    if (goes) {
      goes.removeAttribute("data-over");
      sidebar()?.append(goes);
      void goes.offsetHeight;
      sidebar()?.setAttribute("data-removing", "");
    }
    document.addEventListener("keydown", escape, true);
    place();
    drag.frame = requestAnimationFrame(edges);
  };
  const cancel = () => {
    if (pending) { clearTimeout(pending.timer); pending = undefined; watch(false); pressing(body, false, host); }
    const current = drag;
    if (!current) return;
    drag = undefined;
    cancelAnimationFrame(current.frame);
    sidebar()?.removeAttribute("data-removing");
    current.link.dataset.pressed = String(Date.now());
    current.wrap.style.transition = reduced() ? "none" : "transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)";
    for (const item of [current.wrap, ...current.tabs, ...current.more]) item.style.transform = "";
    if (rule) rule.style.transform = "";
    settle(() => { current.wrap.removeAttribute("data-lifted"); current.wrap.style.transition = ""; });
  };
  const drop = () => {
    const current = drag;
    if (!current) return;
    drag = undefined;
    cancelAnimationFrame(current.frame);
    const { wrap, link, final, origin, tabsTop, moreTop, step, tabsBefore } = current;
    if (current.gone) {
      link.dataset.pressed = String(Date.now());
      wrap.style.transition = reduced() ? "none" : "transform 0.18s ease-in, opacity 0.18s ease-in";
      wrap.style.opacity = "0";
      wrap.style.transform = wrap.style.transform.replace(/scale\([^)]*\)/, "scale(0.3)");
      settle(() => host.removeTab!(wrap.dataset.move!, wrap.querySelector(".app-row-label")?.textContent ?? ""));
      return;
    }
    sidebar()?.removeAttribute("data-removing");
    const inTabs = final.tabs.includes(wrap), index = (inTabs ? final.tabs : final.more).indexOf(wrap);
    const top = inTabs ? tabsTop + index * step : moreTop + (final.tabs.length - tabsBefore) * step + index * step;
    link.dataset.pressed = String(Date.now());
    wrap.style.transition = reduced() ? "none" : "transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)";
    wrap.style.transform = offset(top - origin.get(wrap)!) || "none";
    const moved = order(final.tabs, final.more) !== current.was;
    if (moved) haptic("selection");
    settle(() => {
      wrap.removeAttribute("data-lifted");
      if (!moved) { for (const item of [wrap, ...current.tabs, ...current.more]) { item.style.transform = ""; item.style.transition = ""; } if (rule) rule.style.transform = ""; return; }
      void host.saveArrangement({ tabs: final.tabs.map(item => item.dataset.move!), others: final.more.map(item => item.dataset.move!) })
        .catch(error => { toast(error instanceof Error ? error.message : String(error), "error"); host.changed(); });
    });
  };
  // A lifted row's finger moves it instead of scrolling the sidebar; nothing in the sidebar starts the browser's own drag (a link or a picture).
  body.addEventListener("touchmove", event => { if (drag) event.preventDefault(); }, { passive: false });
  body.addEventListener("dragstart", event => event.preventDefault());
  for (const wrap of [...movable(tabsNav), ...movable(moreNav)]) {
    const link = wrap.querySelector<HTMLElement>(":scope > .app-row")!;
    link.addEventListener("pointerdown", event => {
      if (drag || settling || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
      cancel();
      pending = { wrap, link, pointer: event.pointerId, touch: event.pointerType !== "mouse", x: event.clientX, y: event.clientY };
      watch(true);
      pressing(body, true, host);
      if (pending.touch) pending.timer = setTimeout(lift, 420);
    });
    link.addEventListener("pointermove", event => {
      if (drag) { if (event.pointerId === drag.pointer) { drag.lastX = event.clientX; drag.lastY = event.clientY; place(); } return; }
      if (!pending || event.pointerId !== pending.pointer) return;
      const moved = Math.hypot(event.clientX - pending.x, event.clientY - pending.y);
      if (pending.touch ? moved > 8 : moved > 4) { if (pending.touch) cancel(); else lift(); }
    });
    link.addEventListener("pointerup", event => {
      if (drag?.pointer === event.pointerId) { drag.lastX = event.clientX; drag.lastY = event.clientY; place(); drop(); }
      else if (pending?.pointer === event.pointerId) cancel();
    });
    link.addEventListener("pointercancel", cancel);
    link.addEventListener("lostpointercapture", () => { if (drag?.link === link) cancel(); });
  }
}

/** Decision 0062 (N11): a long press on a side chat (a finger), a right-click or the menu key opens its menu. Rows come and go, so it listens on the list; the
 * release that ends a long press doesn't also open the chat. */
function pressChats(list: HTMLElement, host: ShellHost) {
  let timer: ReturnType<typeof setTimeout> | undefined, start: { x: number; y: number } | undefined, touchedAt = 0;
  const rowAt = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>("a.conversation-row[data-chat]") ?? null;
  const cancel = () => { if (timer) pressing(list, false, host); clearTimeout(timer); timer = undefined; start = undefined; };
  list.addEventListener("pointerdown", event => {
    cancel();
    const row = rowAt(event.target);
    if (!row || event.pointerType === "mouse" || !event.isPrimary) return;
    touchedAt = Date.now();
    start = { x: event.clientX, y: event.clientY };
    pressing(list, true, host);
    timer = setTimeout(() => {
      timer = undefined; start = undefined; row.dataset.pressed = String(Date.now()); haptic("medium");
      if (row.isConnected) host.chatMenu(Number(row.dataset.chat), row);
      pressing(list, false, host);
    }, 480);
  });
  list.addEventListener("pointermove", event => { if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel(); });
  for (const name of ["pointerup", "pointercancel"] as const) list.addEventListener(name, cancel);
  list.addEventListener("contextmenu", event => {
    const row = rowAt(event.target);
    if (!row) return;
    event.preventDefault();
    if (Date.now() - touchedAt < 1_500 || pressedRecently(row)) return;
    host.chatMenu(Number(row.dataset.chat), row);
  });
  list.addEventListener("click", event => {
    const row = rowAt(event.target);
    if (row && pressedRecently(row)) { event.preventDefault(); event.stopPropagation(); }
  }, true);
}

/** Decision 0062 (N11): the items of a side chat's menu, for the lifted row or the anchored menu. */
export const chatMenuItems = (choices: (LiftChoice & { glyph: IconName })[]): MenuItem[] =>
  choices.map(choice => ({ label: choice.label, icon: choice.glyph, testID: choice.testID, destructive: choice.destructive, run: choice.run }));
export const openChatMenu = (row: HTMLElement, title: string, choices: (LiftChoice & { glyph: IconName })[], anchor?: HTMLElement) => {
  if (anchor) menu(anchor, chatMenuItems(choices));
  else liftMenu(row, title, choices, t("appChatMenu"));
};

/** Fills the sidebar; the caller fills the side chats list (`.conversation-list`). */
export function renderSidebar(element: HTMLElement, host: ShellHost, where: Where, desktop = false) {
  // Decision 0062: a row being pressed or dragged isn't redrawn under the finger; the redraw happens when it's let go.
  if (element.hasAttribute("data-arranging") || element.hasAttribute("data-pressing")) { element.setAttribute("data-stale", ""); return; }
  const scroller = element.querySelector<HTMLElement>(".app-sidebar-scroll"), scroll = scroller?.scrollTop ?? 0;
  const { tabs, spaces } = model(host, where);
  element.classList.add("app-sidebar");
  element.setAttribute("aria-label", t("personalNavigation"));
  element.setAttribute("data-testid", "muse-sidebar");
  if (desktop) {
    const native = nativeShell();
    const list = h("nav", { className: "conversation-list", "data-testid": "conversation-list", "aria-label": t("museSideChats") });
    pressChats(list, host);
    const body = h("div", { className: "app-sidebar-scroll" },
      h("div", { className: "desktop-list-head" },
        h("button", { type: "button", className: "app-search", "data-testid": "app-search", onclick: () => { host.closeSidebar(); host.search(); } },
          icon("search", 16), t("museSearch")),
        native?.platform === "macos" ? h("button", { type: "button", className: "icon-button", "data-testid": "desktop-switch-host",
          "aria-label": t("connAppSwitchTitle"), title: t("connAppSwitchTitle"), onclick: () => { host.closeSidebar(); native.showHosts(); } }, icon("laptop", 18)) : null),
      host.whereLine?.() ?? null,
      row(host, where, tabs[0]!, false),
      h("div", { className: "muse-side-heading" }, h("span", {}, t("museSideChats")),
        h("button", { type: "button", className: "icon-button", "aria-label": t("newChat"), "data-testid": "app-new-chat",
          onclick: () => { host.closeSidebar(); host.newChat(); } }, icon("plus", 17))), list);
    element.replaceChildren(body);
    body.scrollTop = scroll;
    return;
  }
  const action = (label: string, glyph: IconName, testID: string, run: () => void) => h("div", { className: "app-row-wrap" },
    h("button", { type: "button", className: "app-row app-row-action", "data-testid": testID, onclick: () => { haptic("selection"); host.closeSidebar(); run(); } },
      icon(glyph, 22), h("span", { className: "app-row-label" }, label)));
  const body = h("div", { className: "app-sidebar-scroll" },
    h("h2", { className: "app-sidebar-title", "data-testid": "app-sidebar-title", "data-muse-agent-name": "", translate: polished() ? "no" : null }, host.agentName()),
    host.whereLine?.() ?? null,
    section("tabs", t("museMoreTabs"), h("nav", { className: "app-rows", "aria-label": t("museMoreTabs") }, ...tabs.map(entry => row(host, where, entry, entry.id !== "chat")))),
    // Decision 0062: as in Muse, the rest of the pages and the Spaces sit under a divider, with no heading (they're not all Spaces).
    h("section", { className: "app-section app-section-more", "data-testid": "app-section-spaces", "aria-label": t("appMoreSection") },
      h("div", { className: "app-more-rule", "aria-hidden": "true" }),
      h("nav", { className: "app-rows", "aria-label": t("appMoreSection") }, ...spaces.map(entry => row(host, where, entry, true)),
        host.spacesAvailable() ? action(t("museSpace"), "plus", "app-create-space", host.createSpace) : null)),
    section("side", t("museSideChats"), h("nav", { className: "conversation-list", "data-testid": "conversation-list", "aria-label": t("museSideChats") })));
  pressChats(body.querySelector<HTMLElement>(".conversation-list")!, host);
  arrangeRows(body, host);
  const searchButton = h("button", { type: "button", className: "app-search", "data-testid": "app-search", "aria-label": t("museSearch"),
    onclick: () => { haptic("selection"); host.closeSidebar(); host.search(); } }, icon("search", 18), h("span", {}, t("museSearch")));
  const bar = h("div", { className: "app-sidebar-bar", "data-testid": "app-sidebar-bar" },
    h("button", { type: "button", className: "app-glass app-circle", "aria-label": t("settings"), title: t("settings"), "data-testid": "nav-settings",
      onclick: () => { haptic("selection"); host.closeSidebar(); host.settings(); } }, icon("gear", 20)),
    searchButton,
    h("button", { type: "button", className: "app-glass app-circle", "aria-label": t("newChat"), title: t("newChat"), "data-testid": "app-new-chat",
      onclick: () => { haptic("light"); host.closeSidebar(); host.newChat(); } }, icon("compose", 20)));
  element.replaceChildren(body, bar);
  body.scrollTop = scroll;
}

/** Decision 0314: an icon of the rail that can go comes loose when it's held, or drawn away, and is gone once it's dropped on the trash can below. Anywhere else it goes back. */
function looseIcons(nav: HTMLElement, host: ShellHost) {
  const can = trashCan();
  type Held = { link: HTMLElement; pointer: number; x: number; y: number; timer?: ReturnType<typeof setTimeout>; ghost?: HTMLElement; left: number; top: number };
  // `settling`: the last one is on its way back, and takes the trash can along when it is there.
  let held: Held | undefined, settling = false;
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const move = (x: number, y: number) => {
    if (!held?.ghost) return false;
    const over = overTrash(can, x, y);
    held.ghost.style.transform = `translate(${x - held.x}px, ${y - held.y}px) scale(${over ? 0.7 : 1.06})`;
    return over;
  };
  const lift = () => {
    if (!held || held.ghost || !held.link.isConnected) return;
    clearTimeout(held.timer);
    const box = held.link.getBoundingClientRect();
    held.left = box.left; held.top = box.top;
    held.ghost = h("div", { className: "rail-loose", "aria-hidden": "true", style: `left:${box.left}px;top:${box.top}px` }, held.link.firstElementChild!.cloneNode(true));
    held.link.setAttribute("data-loose", "");
    document.body.append(held.ghost);
    try { held.link.setPointerCapture(held.pointer); } catch { /* the pointer has gone: its release ends it */ }
    can.removeAttribute("data-over");
    nav.append(can);
    void can.offsetHeight;
    nav.setAttribute("data-removing", "");
    haptic("medium");
    move(held.x, held.y);
  };
  /** `gone`: dropped on the trash can. */
  const finish = (gone: boolean) => {
    const current = held;
    held = undefined;
    follow(false);
    if (!current) return;
    clearTimeout(current.timer);
    if (!current.ghost) return;
    current.link.dataset.pressed = String(Date.now());
    nav.removeAttribute("data-removing");
    const { ghost, link } = current;
    ghost.style.transition = reduced() ? "none" : "transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.18s";
    if (gone) { ghost.style.opacity = "0"; ghost.style.transform = ghost.style.transform.replace(/scale\([^)]*\)/, "scale(0.2)"); } else ghost.style.transform = "";
    settling = true;
    setTimeout(() => {
      settling = false;
      ghost.remove(); can.remove(); link.removeAttribute("data-loose");
      if (gone) host.removeTab!(link.dataset.move!, link.getAttribute("aria-label") ?? "");
      if (nav.hasAttribute("data-stale")) { nav.removeAttribute("data-stale"); host.changed(); }
    }, reduced() ? 0 : 190);
  };
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && held) { if (held.ghost) { event.preventDefault(); event.stopPropagation(); } finish(false); } };
  const moved = (event: PointerEvent) => {
    if (held?.pointer !== event.pointerId) return;
    const mouse = event.pointerType === "mouse";
    // A finger that moves before it has held scrolls the rail.
    if (!held.ghost && Math.hypot(event.clientX - held.x, event.clientY - held.y) > (mouse ? 5 : 8)) { if (mouse) lift(); else { finish(false); return; } }
    move(event.clientX, event.clientY);
  };
  const released = (event: PointerEvent) => { if (held?.pointer === event.pointerId) finish(event.type === "pointerup" && move(event.clientX, event.clientY)); };
  // Wherever the pointer is: a quick one has left the icon before its first move is seen.
  const follow = (on: boolean) => {
    const listen = on ? document.addEventListener.bind(document) : document.removeEventListener.bind(document);
    listen("keydown", escape as EventListener, true);
    listen("pointermove", moved as EventListener, true);
    listen("pointerup", released as EventListener, true);
    listen("pointercancel", released as EventListener, true);
  };
  for (const link of nav.querySelectorAll<HTMLAnchorElement>("a[data-move]")) {
    link.draggable = false;
    link.addEventListener("dragstart", event => event.preventDefault());
    link.addEventListener("pointerdown", event => {
      if (held || settling || !event.isPrimary || event.pointerType === "mouse" && event.button !== 0) return;
      // Only the click that ends a drag is swallowed; this is a new one.
      delete link.dataset.pressed;
      held = { link, pointer: event.pointerId, x: event.clientX, y: event.clientY, left: 0, top: 0, timer: setTimeout(lift, 380) };
      follow(true);
    });
    link.addEventListener("click", event => { if (pressedRecently(link)) { event.preventDefault(); event.stopImmediatePropagation(); } }, true);
    link.addEventListener("touchmove", event => { if (held?.ghost) event.preventDefault(); }, { passive: false });
  }
}

export function desktopRail(host: ShellHost, where: Where, chat: boolean, more: HTMLElement) {
  const { tabs, spaces } = model(host, where);
  const item = (entry: Entry) => {
    const selected = entry.id === "chat" ? chat : entry.selected;
    const link = h("a", { href: entry.href, className: `muse-rail-button${selected ? " selected" : ""}`, "aria-label": entry.id === "chat" ? t("museChat") : entry.label,
      "aria-current": selected ? "page" : null, "data-testid": `desktop-${entry.id}`, onclick: host.closeSidebar }, entry.glyph(22));
    if (entry.id !== "chat") {
      const open = (event: Event) => { event.preventDefault(); menu(link, moves(host, where, entry)); };
      if (removable(host, moveID(entry))) link.dataset.move = moveID(entry);
      link.addEventListener("contextmenu", open);
      link.addEventListener("keydown", event => { if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") open(event); });
    }
    return link;
  };
  const entries = [...tabs.slice(1), ...spaces], firstSpace = entries.findIndex(entry => !!entry.space);
  const search = h("button", { type: "button", className: "muse-rail-button", "aria-label": t("museSearch"), "data-testid": "muse-search-open", onclick: host.search }, icon("search", 22));
  const rail = withRailTooltip(h("nav", { className: "muse-rail desktop-rail", "aria-label": t("personalNavigation"), "data-testid": "desktop-rail" },
    chat ? null : h("button", { type: "button", className: "muse-rail-button muse-rail-avatar", "aria-label": t("museOpenAgent"), "data-testid": "muse-agent-open", onclick: host.openAgent },
      h("img", { src: host.avatar(), alt: "", width: 44, height: 44, "data-muse-avatar": "" })),
    h("div", { className: "muse-rail-pages" }, item(tabs[0]!), search,
      ...entries.flatMap((entry, index) => index === firstSpace ? [h("hr"), item(entry)] : [item(entry)]),
      host.spacesAvailable() ? h("button", { type: "button", className: "muse-rail-button", "aria-label": t("museSpace"),
        "data-testid": "app-create-space", onclick: host.createSpace }, icon("space", 22)) : null),
    h("div", { className: "muse-rail-bottom" }, more)), /Mac/.test(navigator.platform) ? "⌘K" : "Ctrl+K");
  if (host.removeTab) looseIcons(rail, host);
  return rail;
}

/** The floating tab bar. It's updated in place so the selected tab's capsule slides from tab to tab. */
export function updateTabbar(current: HTMLElement | null, host: ShellHost, where: Where) {
  const bar = current ?? h("nav", { className: "app-tabbar", "data-testid": "app-tabbar" }, h("span", { className: "app-tab-indicator", "aria-hidden": "true" }));
  bar.setAttribute("aria-label", t("museMoreTabs"));
  const items = model(host, where).tabs;
  // Decision 0062 (N9): with only Main chat in Tabs there's no tab bar.
  document.documentElement.toggleAttribute("data-no-tabbar", items.length < 2);
  const signature = items.map(item => [item.id, item.label, item.href].join("\u0000")).join("\n");
  if (bar.dataset.signature !== signature) {
    bar.dataset.signature = signature;
    bar.replaceChildren(bar.querySelector(".app-tab-indicator") ?? h("span", { className: "app-tab-indicator", "aria-hidden": "true" }),
      ...items.map(item => h("a", { href: item.href, className: "app-tab", "aria-label": item.label, title: item.label, "data-testid": `app-tab-${item.id}` })));
  }
  const tabs = bar.querySelectorAll<HTMLAnchorElement>(".app-tab");
  items.forEach((item, index) => {
    const tab = tabs[index]!, revision = item.space?.iconRevision;
    const kept = !!revision && useKeptArtwork();
    if (!tab.firstChild || tab.dataset.iconRevision !== revision || tab.hasAttribute("data-kept-icon") !== kept) {
      tab.replaceChildren(item.glyph(23));
      tab.toggleAttribute("data-kept-icon", kept);
      if (revision) tab.dataset.iconRevision = revision; else delete tab.dataset.iconRevision;
    }
    if (item.selected) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
    tab.onclick = () => { if (!item.selected) haptic("selection"); };
  });
  placeIndicator(bar);
  if (!current) new ResizeObserver(() => placeIndicator(bar, false)).observe(bar);
  return bar;
}
function placeIndicator(bar: HTMLElement, animate = true) {
  const indicator = bar.querySelector<HTMLElement>(".app-tab-indicator"), selected = bar.querySelector<HTMLElement>('.app-tab[aria-current="page"]');
  if (!indicator) return;
  if (!selected || !bar.offsetWidth) { indicator.style.opacity = "0"; return; }
  if (!animate || indicator.style.opacity !== "1") indicator.style.transition = "none";
  indicator.style.width = `${selected.offsetWidth}px`;
  indicator.style.transform = `translateX(${selected.offsetLeft}px)`;
  indicator.style.opacity = "1";
  if (indicator.style.transition === "none") requestAnimationFrame(() => requestAnimationFrame(() => { indicator.style.transition = ""; }));
}

/** The header: ≡ on the left and the agent's avatar with its name pill in the middle. Each page puts its own actions on the right. */
export function appHeader(host: ShellHost) {
  const toggle: HTMLButtonElement = h("button", { type: "button", className: "app-glass app-circle app-menu-button", "data-testid": "app-menu-button",
    onclick: () => { haptic("light"); const back = host.back?.(); if (back) back.run(); else host.toggleSidebar(); } }, icon("menu", 20));
  const status = h("span", { className: "agent-presence-status", "data-testid": "agent-presence-status", hidden: true }, icon("tools", 14), h("span", {}));
  // Decision 0092: a chat's computer icon on a paired phone, in the header's right slot: full-screen control of the computer the agent uses, with a dot while
  // the agent is using it.
  const computerDot = h("span", { className: "app-computer-dot", "data-testid": "app-computer-dot", "aria-hidden": "true", hidden: true });
  const computer: HTMLButtonElement = h("button", { type: "button", className: "app-glass app-circle app-computer-button", "data-testid": "app-computer", hidden: true,
    "aria-label": t("takeOverIcon"), title: t("takeOverIcon"), onclick: () => { haptic("light"); host.openComputer?.(); } }, icon("monitor", 20), computerDot);
  const element = h("div", { className: "app-header", "data-testid": "app-header" }, toggle,
    h("div", { className: "app-presence" },
      h("button", { type: "button", className: "app-avatar", "data-testid": "agent-presence-avatar", "aria-label": t("museOpenAgent"), title: t("museOpenAgent"),
        onclick: () => { haptic("light"); host.openAgent(); } }, h("img", { src: host.avatar(), alt: "", width: 52, height: 52, "data-muse-avatar": "" })),
      h("div", { className: "app-glass app-name-pill", role: "status" },
        h("span", { className: "agent-presence-name", "data-testid": "agent-presence-name", "data-muse-agent-name": "", translate: polished() ? "no" : null }, host.agentName()), status)), computer);
  const update = () => {
    const back = host.back?.() ?? null;
    const desktop = document.documentElement.hasAttribute("data-desktop-shell");
    const chats = desktop && !host.wide() && !back;
    if (toggle.dataset.back !== String(!!back) || toggle.hasAttribute("data-chats") !== chats) {
      toggle.dataset.back = String(!!back);
      toggle.toggleAttribute("data-chats", chats);
      toggle.replaceChildren(icon(back ? "back" : "menu", chats ? 16 : 20));
      if (chats) toggle.append(t("desktopChats"));
    }
    if (back) {
      toggle.setAttribute("aria-label", back.label); toggle.title = back.label;
      toggle.removeAttribute("aria-expanded");
      return;
    }
    const shown = host.sidebarShown();
    const label = chats ? t("desktopChats") : host.wide() ? t(shown ? "appHideSidebar" : "appShowSidebar") : t(shown ? "closeSidebar" : "openSidebar");
    toggle.setAttribute("aria-label", label); toggle.title = label;
    toggle.setAttribute("aria-expanded", String(shown));
  };
  update();
  /** Decision 0092: the icon shows (or not), and says whether the agent is using the computer now. */
  const setComputer = (shown: { busy: boolean; agent: string } | null) => {
    computer.hidden = !shown;
    computerDot.hidden = !shown?.busy;
    if (shown?.busy) computer.setAttribute("aria-description", spacedLatin(t("takeOverIconBusy", { agent: shown.agent })));
    else computer.removeAttribute("aria-description");
  };
  return { element, status, update, setComputer };
}

/** Phones: swipe the open sidebar's page card to the left to close it, or from the screen's left edge to open it. The card, the sidebar's list and a thin
 * strip along the left edge pan only vertically, so a sideways swipe stays a swipe. */
export function swipeSidebar(shell: HTMLElement, host: ShellHost) {
  let start: { x: number; y: number; open: boolean } | undefined;
  shell.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" || host.wide() || !host.hasSidebar()) { start = undefined; return; }
    const open = host.sidebarShown();
    if (open || event.clientX <= 20) start = { x: event.clientX, y: event.clientY, open };
  }, { passive: true });
  shell.addEventListener("pointerup", event => {
    if (!start) return;
    const dx = event.clientX - start.x, dy = event.clientY - start.y, was = start.open;
    start = undefined;
    if (Math.abs(dx) < 48 || Math.abs(dy) > Math.abs(dx)) return;
    if (was && dx < 0) host.closeSidebar();
    else if (!was && dx > 0) host.toggleSidebar();
  });
  shell.addEventListener("pointercancel", () => { start = undefined; });
}

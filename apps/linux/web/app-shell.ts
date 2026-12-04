import type { Space } from "@openox/agent/linux";
import { closeOnBackdrop, menu, nativeShell, toast, type MenuItem } from "./client";
import { h, icon, type IconName } from "./dom";
import { t } from "./i18n";
import { spaceIcon } from "./space-icon";

/** Decision 0056: the Muse app shell. One sidebar (Tabs, Spaces, Connectors, Side chats) and a floating tab bar on every client. */
export const appShellOn = () => document.documentElement.hasAttribute("data-app-shell");

export type Haptic = "selection" | "light" | "medium" | "success" | "warning" | "error";
/** The iPhone app (build 7+) turns these into the system's haptics; elsewhere they do nothing. */
export function haptic(kind: Haptic) { if (appShellOn()) nativeShell()?.haptic?.(kind); }

let tracking = false;
/** Decision 0056: phones (the shell's narrow layout). */
const narrow = () => matchMedia("(max-width: 899px)").matches;

/** Decision 0056: on a phone, a closing sheet slides down from where it is (mid-drag too) and its dim (a spread shadow) fades, as Muse's do, instead of vanishing.
 * `done` removes it once it's gone, or at once with reduced motion. */
export function slideAway(sheet: HTMLElement, done: () => void, distance = "100%") {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { done(); return; }
  sheet.inert = true;
  sheet.setAttribute("data-closing", "");
  sheet.style.transition = "transform 0.26s cubic-bezier(0.4, 0, 1, 1), box-shadow 0.26s ease-out";
  sheet.getBoundingClientRect();
  sheet.style.transform = `translateY(${distance})`;
  sheet.style.boxShadow = "0 0 0 100vmax rgb(0 0 0 / 0)";
  setTimeout(done, 280);
}

/** Decision 0056: a sheet on a phone follows a finger dragged down from `zone` (its grip or header). Far enough, or a flick, closes it, sliding on from where the finger let
 * go; a short slow drag settles back. A tap in the zone stays a tap. */
export function dragToClose(sheet: HTMLElement, zone: string, close: () => void) {
  let start: { id: number; x: number; y: number } | undefined, dragging = false, last = 0, lastAt = 0, speed = 0;
  sheet.addEventListener("pointerdown", event => {
    // A second finger (or a palm) doesn't take over a drag; a new first finger starts afresh.
    if (start && !event.isPrimary) return;
    if (dragging) { sheet.style.transition = "transform 0.32s var(--app-spring)"; sheet.style.transform = ""; }
    start = undefined; dragging = false;
    if (event.pointerType === "mouse" || !appShellOn() || !narrow() || !(event.target as Element).closest?.(zone)) return;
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
    if (moved > 100 || (moved > 24 && flick)) { haptic("light"); close(); return; }
    sheet.style.transition = "transform 0.32s var(--app-spring)";
    sheet.style.transform = "";
  };
  sheet.addEventListener("pointerup", end);
  sheet.addEventListener("pointercancel", end);
}
export type SheetChoice = { label: string; icon: IconName; testID: string; run(): void };
/** Round 5: Muse's "+" sheet on phones. An inset card over the dimmed page: Library tiles, then rows. Opening it lowers the keyboard; closing it without a choice
 * (a tap outside, a drag down, Escape) gives the message box its focus back if it had it, so the keyboard comes back. A choice closes it and runs at once (a file
 * chooser has to open in the same tap). */
export function plusSheet(options: { tiles: SheetChoice[]; rows: SheetChoice[]; field: HTMLElement; opener: HTMLElement; picked(typing: boolean): void }) {
  const typing = document.activeElement === options.field;
  // Lowers the keyboard; the field gets its focus back when the sheet closes without a choice, or after the picker.
  if (typing) options.field.blur();
  const sheet: HTMLDialogElement = h("dialog", { className: "plus-sheet", "aria-label": t("attach"), "data-testid": "plus-sheet" });
  let closed = false;
  const close = (choice?: SheetChoice) => {
    if (closed) return;
    closed = true;
    // The page is usable again at once; the sheet stays drawn while it slides away.
    sheet.close();
    if (choice) { haptic("selection"); options.picked(typing); choice.run(); }
    else (typing ? options.field : options.opener).focus({ preventScroll: true });
    // An inset card goes all the way off the screen, past its margin and the home indicator.
    slideAway(sheet, () => sheet.remove(), "calc(100% + 64px)");
  };
  const button = (choice: SheetChoice, className: string, labelled: boolean) => h("button", { type: "button", className, "data-testid": choice.testID,
    ...labelled ? {} : { "aria-label": choice.label, title: choice.label }, onclick: () => close(choice) }, icon(choice.icon, labelled ? 22 : 26),
    labelled ? h("span", {}, choice.label) : null);
  sheet.append(h("p", { className: "plus-label" }, t("plusLibrary")),
    h("div", { className: "plus-tiles" }, ...options.tiles.map(choice => button(choice, "plus-tile", false))),
    h("div", { className: "plus-rows" }, ...options.rows.map(choice => button(choice, "plus-row", true))));
  sheet.addEventListener("cancel", event => { event.preventDefault(); close(); });
  closeOnBackdrop(sheet, () => close());
  dragToClose(sheet, ".plus-sheet", () => close());
  document.body.append(sheet);
  sheet.showModal();
  haptic("light");
  return sheet;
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

export type PageKey = "feed" | "ideas" | "goals" | "computer" | "library";
export type Where = { chat: boolean; page: PageKey | null; space: string | null };
export type Connector = { domain: string; name: string; faviconUrl: string | null };
export interface ShellHost {
  agentName(): string;
  avatar(): string;
  /** The pages this Host offers, with their address and, for Computer, the label it goes by here. */
  pages(): { key: PageKey; href: string; label?: string }[];
  sidebarSpaces(): Space[];
  mainSpaces(): Space[];
  spacesAvailable(): boolean;
  /** Connected connectors; null while unknown or when the Host has none to offer. */
  connectors(): Connector[] | null;
  /** Settings › Connectors; openConnector first asks it to open one connector's page. */
  connectorsHref: string;
  openConnector(domain: string): void;
  wide(): boolean;
  /** False while a Space's side chat takes the sidebar's place. */
  hasSidebar(): boolean;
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
}

const maxTabs = 6;
const pageGlyphs: Record<PageKey, IconName> = { feed: "feedPages", ideas: "bulb", goals: "goal", computer: "monitor", library: "library" };
const pageLabels: Record<PageKey, () => string> = {
  feed: () => t("museFeed"), ideas: () => t("museIdeas"), goals: () => t("museGoals"), computer: () => t("museComputer"), library: () => t("museLibrary"),
};

// Where the pages sit (Tabs or Spaces) is remembered on this device; Spaces' own placement lives on the Host.
const placementKey = "ox.appNav";
type Placement = { tabs: PageKey[]; spaces: PageKey[] };
export function pagePlacement(available: PageKey[]): Placement {
  let saved: Partial<Placement> = {};
  try { saved = JSON.parse(localStorage.getItem(placementKey) ?? "{}") as Partial<Placement>; } catch { saved = {}; }
  const known = (list: unknown) => Array.isArray(list) ? [...new Set(list.filter((key): key is PageKey => available.includes(key as PageKey)))] : [];
  const tabs = known(saved.tabs), spaces = known(saved.spaces).filter(key => !tabs.includes(key));
  const preferred: PageKey[] = ["feed", "ideas", "goals", "computer"];
  if (!available.includes("computer")) preferred.push("library");
  for (const key of available) if (!tabs.includes(key) && !spaces.includes(key)) (preferred.includes(key) ? tabs : spaces).push(key);
  return { tabs, spaces };
}
function savePlacement(value: Placement) { try { localStorage.setItem(placementKey, JSON.stringify(value)); } catch { /* applies until reload */ } }

type Entry = { id: string; href: string; label: string; glyph(size: number): Node; selected: boolean; page?: PageKey; space?: Space };
const chatEntry = (where: Where): Entry => ({ id: "chat", href: "#/main", label: t("museMainChat"), glyph: size => icon("chat", size), selected: where.chat });
function pageEntry(host: ShellHost, key: PageKey, where: Where): Entry {
  const page = host.pages().find(item => item.key === key)!;
  return { id: key, href: page.href, label: page.label ?? pageLabels[key](), glyph: size => icon(pageGlyphs[key], size), selected: where.page === key, page: key };
}
const spaceEntry = (space: Space, where: Where): Entry => ({ id: `space-${space.id}`, href: `#/spaces/${encodeURIComponent(space.id)}`, label: space.name,
  glyph: size => spaceIcon(space, size, size - 2), selected: where.space === space.id, space });
function model(host: ShellHost, where: Where) {
  const placement = pagePlacement(host.pages().map(page => page.key));
  return {
    placement,
    tabs: [chatEntry(where), ...placement.tabs.map(key => pageEntry(host, key, where)), ...host.mainSpaces().map(space => spaceEntry(space, where))],
    spaces: [...placement.spaces.map(key => pageEntry(host, key, where)), ...host.sidebarSpaces().map(space => spaceEntry(space, where))],
  };
}

/** The row menu: Move to Tabs or Spaces, Move up and down within its kind, and Hide for a Space. */
function moves(host: ShellHost, where: Where, entry: Entry): MenuItem[] {
  const { placement, tabs } = model(host, where);
  const full = tabs.length >= maxTabs;
  const items: MenuItem[] = [];
  const done = (work: Promise<void>) => void work.then(() => host.changed(), error => { toast(error instanceof Error ? error.message : String(error), "error"); void host.refreshSpaces().then(() => host.changed()); });
  if (entry.page) {
    const key = entry.page, inTabs = placement.tabs.includes(key), list = inTabs ? placement.tabs : placement.spaces, index = list.indexOf(key);
    const move = (next: Placement) => { savePlacement(next); haptic("selection"); host.changed(); };
    items.push(inTabs
      ? { label: t("appMoveToSpaces"), icon: "space", testID: "app-move-spaces", run: () => move({ tabs: placement.tabs.filter(item => item !== key), spaces: [key, ...placement.spaces] }) }
      : { label: t("appMoveToTabs"), icon: "plus", testID: "app-move-tabs", run: () => full ? toast(t("appTabsFull")) : move({ tabs: [...placement.tabs, key], spaces: placement.spaces.filter(item => item !== key) }) });
    const shift = (by: number) => () => {
      const next = [...list]; [next[index], next[index + by]] = [next[index + by]!, next[index]!];
      move(inTabs ? { tabs: next, spaces: placement.spaces } : { tabs: placement.tabs, spaces: next });
    };
    if (index > 0) items.push({ label: t("museMoveUp"), icon: "sort", testID: "app-move-up", run: shift(-1) });
    if (index < list.length - 1) items.push({ label: t("museMoveDown"), icon: "down", testID: "app-move-down", run: shift(1) });
    return items;
  }
  const space = entry.space!, main = host.mainSpaces().some(item => item.id === space.id), side = host.sidebarSpaces().some(item => item.id === space.id);
  const list = main ? host.mainSpaces() : host.sidebarSpaces(), index = main || side ? list.findIndex(item => item.id === space.id) : -1;
  const place = (placement: "main" | "sidebar" | "hidden") => done(host.placeSpace(space, { placement }).then(() => host.refreshSpaces()));
  const toTabs: MenuItem = { label: t("appMoveToTabs"), icon: "plus", testID: "app-move-tabs", run: () => { if (full) { toast(t("appTabsFull")); return; } haptic("selection"); place("main"); } };
  const toSpaces: MenuItem = { label: t("appMoveToSpaces"), icon: "space", testID: "app-move-spaces", run: () => { haptic("selection"); place("sidebar"); } };
  // A hidden Space (opened from Library) can go to either; one already placed moves to the other.
  items.push(...main ? [toSpaces] : side ? [toTabs] : [toTabs, toSpaces]);
  if (index < 0) return items;
  const reorder = (by: number) => () => {
    const next = [...list]; [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    done((async () => { for (const [order, item] of next.entries()) if ((item.order ?? 499) !== order) await host.placeSpace(item, { order }); await host.refreshSpaces(); })());
  };
  if (index > 0) items.push({ label: t("museMoveUp"), icon: "sort", testID: "app-move-up", run: reorder(-1) });
  if (index < list.length - 1) items.push({ label: t("museMoveDown"), icon: "down", testID: "app-move-down", run: reorder(1) });
  items.push({ label: t("appHide"), icon: "eyeOff", testID: "app-hide", separatorBefore: true, run: () => {
    done(host.placeSpace(space, { placement: "hidden" }).then(() => host.refreshSpaces()).then(() => toast(t("appHidden"))));
  } });
  return items;
}
export const spaceMoves = (host: ShellHost, where: Where, space: Space) => moves(host, where, spaceEntry(space, where));

/** Touch: a long press opens the row's menu; the tap that ends it doesn't also open the row. */
function longPress(target: HTMLElement, open: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined, start: { x: number; y: number } | undefined;
  const cancel = () => { clearTimeout(timer); timer = undefined; start = undefined; };
  target.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse") return;
    start = { x: event.clientX, y: event.clientY };
    timer = setTimeout(() => { timer = undefined; target.dataset.pressed = String(Date.now()); haptic("medium"); open(); }, 480);
  });
  target.addEventListener("pointermove", event => { if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel(); });
  for (const name of ["pointerup", "pointercancel", "pointerleave"] as const) target.addEventListener(name, cancel);
  target.addEventListener("contextmenu", event => { event.preventDefault(); if (Date.now() - Number(target.dataset.pressed ?? 0) > 800) open(); });
}
const pressedRecently = (target: HTMLElement) => Date.now() - Number(target.dataset.pressed ?? 0) < 800;

function row(host: ShellHost, where: Where, entry: Entry, movable: boolean) {
  const link: HTMLAnchorElement = h("a", { href: entry.href, className: "app-row", "aria-current": entry.selected ? "page" : null, "data-testid": `app-row-${entry.id}`,
    onclick: (event: Event) => {
      if (pressedRecently(link)) { event.preventDefault(); return; }
      haptic("selection"); host.closeSidebar();
    } }, entry.glyph(22), h("span", { className: "app-row-label" }, entry.label));
  const wrap = h("div", { className: `app-row-wrap${entry.selected ? " selected" : ""}`, "data-row": entry.id }, link);
  if (!movable) return wrap;
  const more: HTMLButtonElement = h("button", { type: "button", className: "app-row-more", "aria-label": t("appRowOptions", { name: entry.label }), title: t("moreOptions"),
    "aria-haspopup": "menu", "data-testid": `app-row-more-${entry.id}`, onclick: () => menu(more, moves(host, where, entry)) }, icon("more", 18));
  longPress(link, () => menu(link, moves(host, where, entry)));
  wrap.append(more);
  return wrap;
}
const section = (id: string, label: string, ...children: (Node | null)[]) =>
  h("section", { className: "app-section", "data-testid": `app-section-${id}`, "aria-label": label }, h("h3", { className: "app-section-label" }, label), ...children);

/** Fills the sidebar; the caller fills the side chats list (`.conversation-list`). */
export function renderSidebar(element: HTMLElement, host: ShellHost, where: Where) {
  const scroller = element.querySelector<HTMLElement>(".app-sidebar-scroll"), scroll = scroller?.scrollTop ?? 0;
  const { tabs, spaces } = model(host, where);
  element.classList.add("app-sidebar");
  element.setAttribute("aria-label", t("personalNavigation"));
  element.setAttribute("data-testid", "muse-sidebar");
  const connectors = host.connectors();
  const action = (label: string, glyph: IconName, testID: string, run: () => void) => h("div", { className: "app-row-wrap" },
    h("button", { type: "button", className: "app-row app-row-action", "data-testid": testID, onclick: () => { haptic("selection"); host.closeSidebar(); run(); } },
      icon(glyph, 22), h("span", { className: "app-row-label" }, label)));
  const body = h("div", { className: "app-sidebar-scroll" },
    h("h2", { className: "app-sidebar-title", "data-testid": "app-sidebar-title", "data-muse-agent-name": "" }, host.agentName()),
    section("tabs", t("museMoreTabs"), h("nav", { className: "app-rows", "aria-label": t("museMoreTabs") }, ...tabs.map(entry => row(host, where, entry, entry.id !== "chat")))),
    section("spaces", t("librarySpaces"), h("nav", { className: "app-rows", "aria-label": t("librarySpaces") }, ...spaces.map(entry => row(host, where, entry, true)),
      host.spacesAvailable() ? action(t("museSpace"), "plus", "app-create-space", host.createSpace) : null)),
    connectors ? section("connectors", t("museConnectors"), h("nav", { className: "app-rows", "aria-label": t("museConnectors") },
      ...connectors.map(item => {
        const glyph = h("span", { className: "app-connector-icon", "aria-hidden": "true" }, icon("plug", 18));
        if (item.faviconUrl) {
          const image = h("img", { src: item.faviconUrl, alt: "", loading: "lazy", referrerpolicy: "no-referrer", onerror: () => image.remove(), onload: () => glyph.firstElementChild?.remove() });
          glyph.append(image);
        }
        return h("div", { className: "app-row-wrap" }, h("a", { href: host.connectorsHref, className: "app-row", "data-testid": `app-connector-${item.domain}`,
          onclick: () => { haptic("selection"); host.closeSidebar(); host.openConnector(item.domain); } }, glyph, h("span", { className: "app-row-label" }, item.name)));
      }),
      action(t("appAddConnector"), "plus", "app-add-connector", () => { location.hash = host.connectorsHref; }))) : null,
    section("side", t("museSideChats"), h("nav", { className: "conversation-list", "data-testid": "conversation-list", "aria-label": t("museSideChats") })));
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

/** The floating tab bar. It's updated in place so the selected tab's capsule slides from tab to tab. */
export function updateTabbar(current: HTMLElement | null, host: ShellHost, where: Where) {
  const bar = current ?? h("nav", { className: "app-tabbar", "data-testid": "app-tabbar" }, h("span", { className: "app-tab-indicator", "aria-hidden": "true" }));
  bar.setAttribute("aria-label", t("museMoreTabs"));
  const items = model(host, where).tabs.slice(0, maxTabs);
  const signature = items.map(item => [item.id, item.label, item.href].join("\u0000")).join("\n");
  if (bar.dataset.signature !== signature) {
    bar.dataset.signature = signature;
    bar.replaceChildren(bar.querySelector(".app-tab-indicator") ?? h("span", { className: "app-tab-indicator", "aria-hidden": "true" }),
      ...items.map(item => h("a", { href: item.href, className: "app-tab", "aria-label": item.label, title: item.label, "data-testid": `app-tab-${item.id}` }, item.glyph(23))));
  }
  items.forEach((item, index) => {
    const tab = bar.querySelectorAll<HTMLAnchorElement>(".app-tab")[index]!;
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
    onclick: () => { haptic("light"); host.toggleSidebar(); } }, icon("menu", 20));
  const status = h("span", { className: "agent-presence-status", "data-testid": "agent-presence-status", hidden: true }, icon("tools", 14), h("span", {}));
  const element = h("div", { className: "app-header", "data-testid": "app-header" }, toggle,
    h("div", { className: "app-presence" },
      h("button", { type: "button", className: "app-avatar", "data-testid": "agent-presence-avatar", "aria-label": t("museOpenAgent"), title: t("museOpenAgent"),
        onclick: () => { haptic("light"); host.openAgent(); } }, h("img", { src: host.avatar(), alt: "", width: 52, height: 52, "data-muse-avatar": "" })),
      h("div", { className: "app-glass app-name-pill", role: "status" },
        h("span", { className: "agent-presence-name", "data-testid": "agent-presence-name", "data-muse-agent-name": "" }, host.agentName()), status)));
  const update = () => {
    const shown = host.sidebarShown();
    const label = host.wide() ? t(shown ? "appHideSidebar" : "appShowSidebar") : t(shown ? "closeSidebar" : "openSidebar");
    toggle.setAttribute("aria-label", label); toggle.title = label;
    toggle.setAttribute("aria-expanded", String(shown));
  };
  update();
  return { element, status, update };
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

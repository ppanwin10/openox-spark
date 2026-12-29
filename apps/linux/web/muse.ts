import { copiedAvatar, copyOn, copyPreview, keepAvatar, offlineShell, offlineStart } from "./offline-copy";
import { readFailure, richDescribe } from "./explain";
import { appShellOn, polished } from "./overlay-kit";
import type { AgentIdentity, ApprovalReceipt, SoulSnapshot } from "@openox/agent/linux";
import { api, APIError, ask, closeOnBackdrop, deferRefreshWhileDialogOpen, failed, formDialog, getContentEpoch, hostConsole, menu, openHostConsole, placeToasts, relativeTime, sheet, toast } from "./client";
import { h, icon, pagePreview, type IconName } from "./dom";
import { keepFocus, openScheduleDetails, openSkillsSheet, scheduleSummary, taskHistory, taskPhase, type ScheduleRow, type SkillRow } from "./capabilities";
import { fileURL, needsHost } from "./file-viewer";
import { HostAwayError, isNetworkError } from "./connection";
import { editMemory, readMemory } from "./review";
import { memoryWaiting } from "./offline-edits";
import { editIdentityDocument, originalLineEndings, originalMatches, showOriginal } from "./identity-document";
import { hostText, locale, region, t, type StringKey } from "./i18n";
import { plainAnswers, takeBack, whatIsAllowed } from "./prompts";
import { loadNotices, loadTodoList, reminderAt } from "./personal-agent";
import { noticeConversationID } from "../../../packages/agent/src/adapters/linux/notice-target";
import { openMuseSearch as openSearch, type SearchHost } from "./search";
import { withRailTooltip } from "./rail-tooltip";
import { spaceIcon, type SpaceIcon } from "./space-icon";
import { followUpRecord, type FollowUp } from "./follow-ups";
import { runsOnLine, onShowScheduledTasks, openAllTasks, openTaskDialog, pastTasks, taskRow, type ScheduledTask } from "./scheduled-tasks";

export type AgentTab = "activity" | "approvals" | "browsers" | "identity";
type Chat = { id: number; title: string; unread: boolean };
export interface MuseHost extends SearchHost {
  conversations(): Chat[];
  mainID(): number | null;
  online(): boolean;
  unread(): number;
  goalsAvailable(): boolean;
  feedAvailable(): boolean;
  ideasAvailable(): boolean;
  libraryAvailable(): boolean;
  /** Decision 0049: the L1 Desktop page (remote control of the Host computer). */
  desktopAvailable(): boolean;
  /** Decision 0054: the Computer page, which takes the Desktop entry's place. */
  computerPageAvailable(): boolean;
  openDesktop(control: boolean): void;
  computerUseAvailable(): boolean;
  spacesAvailable(): boolean;
  identityAvailable(): boolean;
  presenceAvailable(): boolean;
  approvalHistoryAvailable(): boolean;
  pinnedSpaces(): SpaceIcon[];
  pinnedError(): boolean;
  retryPins(): void;
  createSpace(): void;
  unpinSpace(id: string): Promise<void>;
  openChat(id: number): void;
  openNotice(id: string): void;
  openAgent(tab: AgentTab | null, remember?: boolean): void;
  computerAvailable(): boolean;
  renderComputer(body: HTMLElement): () => void;
  navigate(hash: string): void;
  browsersAvailable?(): boolean;
  checkedBrowsers?(): boolean;
  openBrowser?(pageId: string, control?: boolean): void;
  draftIn?(conversationId: number, text: string, browser?: boolean): void;
  newChat?(): Promise<number>;
}
let panel: { element: HTMLElement; host: MuseHost; tab: AgentTab; attentionLimit: number; tasksExpanded: boolean; past: { open: boolean; shown: number }; lifetime: AbortController } | undefined;
let generation = 0, portraitRequest = 0, refreshTimer: ReturnType<typeof setTimeout> | undefined;
let agent: (AgentIdentity & { portraitVersion?: string }) | undefined, railHost: MuseHost | undefined;
let disposeComputer: (() => void) | undefined;
export function remountComputer() {
  const screen = panel?.element.querySelector<HTMLElement>(".muse-agent-screen");
  if (!panel || !screen) return false;
  disposeComputer?.(); disposeComputer = panel.host.renderComputer(screen);
  return true;
}
type Identity = { available: boolean; documentAvailable?: boolean; agent: AgentIdentity; soul: SoulSnapshot; portraitVersion?: string };
const legacyDescribe = (error: unknown) => error instanceof TypeError && error.message === "Failed to fetch"
  ? t("museReadFailed") : hostText(error instanceof Error ? error.message : String(error));
const describe = (error: unknown) => richDescribe(error, legacyDescribe);
const when = (value: string) => new Date(value).toLocaleString(region(), { dateStyle: "medium", timeStyle: "short" });
const unknownSave = (error: unknown) => !(error instanceof APIError) || error.status >= 500;
function validAgent(value: AgentIdentity) {
  if (!value || typeof value.name !== "string" || !value.name.trim() || value.name.length > 100
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.avatarMissing !== "boolean"
    || value.avatarPath !== null && (typeof value.avatarPath !== "string" || !value.avatarPath.length)
    || value.updatedAt !== null && (typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt)))) throw new Error(t("personalDataInvalid"));
  return value;
}
function validSoul(value: SoulSnapshot) {
  if (!value || value.path !== "SOUL.md" || typeof value.exists !== "boolean"
    || (value.exists ? typeof value.text !== "string" || !/^[a-f0-9]{64}$/.test(value.revision)
      : value.text !== null || value.revision !== "missing")) throw new Error(t("personalDataInvalid"));
  return value;
}
export const museAgentName = (host: MuseHost) => host.identityAvailable() && agent ? agent.name : t("appName");
/** Decision 0085: the agent's identity has been read (until then its name is the default's). */
export const museAgentKnown = (host: MuseHost) => host.identityAvailable() && !!agent;
const portraitURL = (path: string) => fileURL(path) + (agent?.avatarPath === path && agent.portraitVersion ? `&v=${agent.portraitVersion}` : "");
// Decision 0081: an offline start shows the picture kept with the copy (and the page's own icon, which it carries inside).
export const avatarURL = (host: MuseHost) => copiedAvatar() ?? (host.identityAvailable() && agent?.avatarPath ? portraitURL(agent.avatarPath)
  : offlineShell() ? document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? "/icon.svg" : "/icon.svg");
function portrait(image: HTMLImageElement, url: string) {
  if (image.getAttribute("src") === url) return;
  image.src = url; image.title = "";
  image.onerror = () => { image.onerror = null; image.src = "/icon.svg"; image.title = t("museAvatarUnreadable"); };
}
function drawPortrait(host: MuseHost, error = false) {
  document.querySelectorAll<HTMLImageElement>("img[data-muse-avatar]").forEach(image => portrait(image, avatarURL(host)));
  document.querySelectorAll<HTMLElement>('[data-testid="muse-agent-name"], [data-muse-agent-name]').forEach(name => { name.textContent = museAgentName(host); });
  const status = document.querySelector<HTMLElement>('[data-testid="muse-identity-status"]');
  if (status) { status.hidden = !error && !agent?.avatarMissing; status.textContent = t(error ? "museIdentityReadError" : "museAvatarMissing"); }
}
async function readIdentity(host: MuseHost) {
  const request = ++portraitRequest;
  try {
    const state = await api<Identity>("/api/identity", { signal: AbortSignal.timeout(10_000) });
    if (state.available !== true) throw new Error(t("museIdentityUnavailable"));
    validAgent(state.agent); validSoul(state.soul);
    if (state.portraitVersion !== undefined && (typeof state.portraitVersion !== "string" || !/^[a-f0-9]{64}$/.test(state.portraitVersion)))
      throw new Error(t("personalDataInvalid"));
    if (request === portraitRequest) {
      // Decision 0085: once its name is known, and whenever it changes (not at each reading again).
      const named = agent?.name;
      agent = { ...state.agent, portraitVersion: state.portraitVersion }; drawPortrait(host);
      if (agent.avatarPath) void keepAvatar(portraitURL(agent.avatarPath));
      if (named !== agent.name) dispatchEvent(new Event("ox-agent-identity"));
    }
    return state;
  } catch (error) { if (request === portraitRequest) drawPortrait(host, true); throw error; }
}
async function openIdentityEditor(host: MuseHost, avatarFocus = false) {
  const element = panel?.element;
  if (!element?.isConnected || document.querySelector('[data-testid="muse-identity-editor"]')) return;
  const state = await readIdentity(host);
  if (element.isConnected && !document.querySelector('[data-testid="muse-identity-editor"]')) editIdentity(state.agent, host, avatarFocus, state.documentAvailable === true);
}
const desktopEntry = (host: MuseHost) => host.computerPageAvailable() ? { href: "#/computer", label: t("museComputer") }
  : host.desktopAvailable() ? { href: "#/desktop", label: t("museDesktop") } : null;
const button = (label: string, name: IconName, testID: string, run: () => void) =>
  h("button", { type: "button", className: "muse-rail-button", title: label, "aria-label": label, "data-testid": testID, onclick: run }, icon(name, 22));

/** What the navigation needs from the agent column: its host for refreshes, scheduled tasks opening Activity, and the agent's name and avatar. The rail and,
 * with decision 0056, the app shell call it. */
export function initMuseNav(host: MuseHost) {
  railHost = host;
  onShowScheduledTasks(() => { if (panel?.tab !== "activity" || !panel.element.isConnected) host.openAgent("activity", false); });
  if (host.identityAvailable()) queueMicrotask(() => void readIdentity(host).catch(() => {}));
}

export function museRailMenu(host: MuseHost, switchHost?: () => void) {
  const modifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  const more = button(t("moreOptions"), "menu", "muse-menu", () => menu(more, [
    { label: t("museKeyboardShortcuts"), icon: "keyboard", shortcut: modifier + "/", testID: "muse-shortcuts", run: () => void shortcuts() },
    { label: t("museReportIssue"), icon: "bug", testID: "muse-report", run: reportIssue },
    ...(hostConsole.available && !host.computerPageAvailable() ? [{ label: t("hostConsoleOpen"), icon: "monitor" as const, testID: "muse-host-console", run: () => void openHostConsole() }] : []),
    ...(switchHost ? [{ label: t("connAppSwitchTitle"), icon: "laptop" as const, testID: "desktop-hosts", run: switchHost }] : []),
    { label: t("settings"), icon: "gear", shortcut: modifier + ",", separatorBefore: true, testID: "nav-settings", run: () => host.navigate("#/settings") },
  ], { className: "muse-app-menu" }));
  return more;
}

export function museRail(host: MuseHost, chat: boolean, files: boolean, goals = false, space: string | null = null, creating = false, discovery: "feed" | "ideas" | null = null, desktop = false) {
  initMuseNav(host);
  const unavailable = (key: "museFeed" | "museIdeas" | "museGoals" | "museSpace", name: IconName) => h("button", {
    type: "button", className: "muse-rail-button", disabled: true, "aria-label": `${t(key)}. ${t("museUnavailable")}`,
    title: `${t(key)}. ${t("museUnavailable")}`, "data-testid": `muse-${key.slice(4).toLowerCase()}`,
  }, icon(name, 22));
  const chatLink = h("a", { href: "#/main", className: `muse-rail-button${chat ? " selected" : ""}`, "aria-label": t("museChat"), title: t("museChat"),
    "aria-current": chat ? "page" : null, "data-testid": "muse-chat" }, icon("chat", 22));
  const library = h("a", { href: host.libraryAvailable() ? "#/library/spaces" : "#/files", className: `muse-rail-button${files ? " selected" : ""}`, "aria-label": t("museLibrary"), title: t("museLibrary"),
    "aria-current": files ? "page" : null, "data-testid": "muse-library" }, icon("library", 22));
  const entry = desktopEntry(host);
  const desktopLink = entry ? h("a", { href: entry.href, className: `muse-rail-button${desktop ? " selected" : ""}`, "aria-label": entry.label, title: entry.label,
    "aria-current": desktop ? "page" : null, "data-testid": "muse-desktop" }, icon("monitor", 22)) : null;
  const avatar = host.presenceAvailable() && chat ? null : button(t("museOpenAgent"), "user", "muse-agent-open", () => host.openAgent("activity", true));
  avatar?.classList.add("muse-rail-avatar");
  avatar?.replaceChildren(h("img", { src: avatarURL(host), alt: "", width: 40, height: 40, "data-muse-avatar": "" }));
  const modifier = /Mac/.test(navigator.platform) ? "⌘" : "Ctrl+";
  const more = museRailMenu(host);
  return withRailTooltip(h("nav", { className: `muse-rail${avatar && !host.presenceAvailable() ? "" : " without-avatar"}`, "aria-label": t("personalNavigation"), "data-testid": "muse-rail" }, avatar,
    h("div", { className: "muse-rail-pages" }, chatLink, button(t("museSearch"), "search", "muse-search-open", () => openMuseSearch(host)),
      host.feedAvailable() ? h("a", { href: "#/feed", className: `muse-rail-button${discovery === "feed" ? " selected" : ""}`, "data-testid": "muse-feed",
        "aria-label": t("museFeed"), title: t("museFeed"), "aria-current": discovery === "feed" ? "page" : null }, icon("feedPages", 22)) : unavailable("museFeed", "feedPages"),
      host.ideasAvailable() ? h("a", { href: "#/ideas", className: `muse-rail-button${discovery === "ideas" ? " selected" : ""}`, "data-testid": "muse-ideas",
        "aria-label": t("museIdeas"), title: t("museIdeas"), "aria-current": discovery === "ideas" ? "page" : null }, icon("bulb", 22)) : unavailable("museIdeas", "bulb"),
      host.goalsAvailable() ? h("a", { href: "#/goals", className: `muse-rail-button${goals ? " selected" : ""}`, title: t("museGoals"),
        "aria-label": t("museGoals"), "aria-current": goals ? "page" : null, "data-testid": "muse-goals" }, icon("goal", 22)) : unavailable("museGoals", "goal"), library, desktopLink,
      h("hr"), host.spacesAvailable() ? h("button", { type: "button", className: `muse-rail-button${creating ? " selected" : ""}`,
        "aria-label": t("museSpace"), title: t("museSpace"), "data-testid": "muse-space", onclick: host.createSpace }, icon("space", 22)) : unavailable("museSpace", "space"),
      h("div", { className: "muse-pinned-spaces" }, ...host.pinnedSpaces().map(item => h("a", { href: `#/spaces/${encodeURIComponent(item.id)}`,
        className: `muse-rail-button${item.id === space ? " selected" : ""}`, "aria-label": item.name, title: item.name,
        "aria-current": item.id === space ? "page" : null, "data-testid": `muse-pinned-space-${item.id}` }, spaceIcon(item, 24, 20))),
        host.pinnedError() ? h("button", { type: "button", className: "muse-rail-button", title: t("libraryPinnedError"), "aria-label": t("libraryPinnedError"),
          "data-testid": "muse-pins-retry", onclick: host.retryPins }, icon("warning", 20)) : null)),
    h("div", { className: "muse-rail-bottom" }, more), tabbar(host, { chat, files, goals, discovery, space, desktop })), modifier + "K");
}
const reportIssue = () => void formDialog({ title: t("museReportIssue"), message: t("museSupportUnavailable"), confirm: t("ok"), cancel: false, testID: "muse-report-unavailable" });

/** Rich pages: like Muse, tabs and pinned spaces form one ordered list; Chat stays first and the next four fill the phone tab bar. */
type NavKey = "feed" | "ideas" | "goals" | "library" | "desktop" | `space:${string}`;
type Current = { chat: boolean; files: boolean; goals: boolean; discovery: "feed" | "ideas" | null; space: string | null; desktop: boolean };
const navOrderKey = "ox.navOrder", tabSlots = 4;
function savedOrder(): string[] {
  try { const value = JSON.parse(localStorage.getItem(navOrderKey) ?? "[]"); return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : []; }
  catch { return []; }
}
function navOrder(host: MuseHost): NavKey[] {
  const known: NavKey[] = ["feed", "ideas", "goals", "library", ...desktopEntry(host) ? ["desktop" as const] : [], ...host.pinnedSpaces().map(item => `space:${item.id}` as const)];
  const saved = savedOrder().filter((key): key is NavKey => known.includes(key as NavKey));
  return [...saved, ...known.filter(key => !saved.includes(key))];
}
function saveOrder(order: NavKey[]) { try { localStorage.setItem(navOrderKey, JSON.stringify(order)); } catch { /* the order still applies until reload */ } }
function navEntry(host: MuseHost, key: NavKey, current: Current) {
  if (key.startsWith("space:")) {
    const id = key.slice(6), item = host.pinnedSpaces().find(space => space.id === id)!;
    return { id: `space-${id}`, tabID: `tab-space-${id}`, href: `#/spaces/${encodeURIComponent(id)}`, label: item.name, glyph: (size: number) => spaceIcon(item, size, size - 2), selected: current.space === id, space: true };
  }
  const desktop = desktopEntry(host) ?? { href: "#/desktop", label: t("museDesktop") };
  const page = {
    feed: { href: "#/feed", glyph: "feedPages", label: t("museFeed"), selected: current.discovery === "feed", tabID: "tab-feed" },
    ideas: { href: "#/ideas", glyph: "bulb", label: t("museIdeas"), selected: current.discovery === "ideas", tabID: "tab-ideas" },
    goals: { href: "#/goals", glyph: "goal", label: t("museGoals"), selected: current.goals, tabID: "tab-goals" },
    library: { href: host.libraryAvailable() ? "#/library/spaces" : "#/files", glyph: "library", label: t("museLibrary"), selected: current.files, tabID: "tab-spaces" },
    desktop: { href: desktop.href, glyph: "monitor", label: desktop.label, selected: current.desktop, tabID: "tab-desktop" },
  }[key as "feed" | "ideas" | "goals" | "library" | "desktop"];
  return { id: key, tabID: page.tabID, href: page.href, label: page.label, glyph: (size: number) => icon(page.glyph as IconName, size), selected: page.selected, space: false };
}
// Muse's phone tab bar: 21 px icons in a 52 px bar.
const tabIcon = 21;
/** Rich pages (decision 0041): on phones Muse uses a bottom tab bar instead of the side rail. */
function tabbar(host: MuseHost, current: Current) {
  const element = h("div", { className: "muse-tabbar", "data-testid": "muse-tabbar" });
  const tab = (href: string, glyph: Node, label: string, id: string, selected: boolean) => h("a", { href, className: `muse-tab${selected ? " selected" : ""}`, "aria-label": label, title: label,
    "aria-current": selected ? "page" : null, "data-testid": id }, glyph);
  const draw = () => element.replaceChildren(tab("#/main", icon("chat", tabIcon), t("museChat"), "tab-chat", current.chat),
    ...navOrder(host).slice(0, tabSlots).map(key => { const entry = navEntry(host, key, current); return tab(entry.href, entry.glyph(tabIcon), entry.label, entry.tabID, entry.selected); }),
    // Not "More options": that names the chat's ⋯ menu, and screen readers need the two apart.
    h("button", { type: "button", className: "muse-tab", "aria-label": t("museMenu"), title: t("museMenu"), "aria-haspopup": "dialog", "data-testid": "tab-menu",
      onclick: () => openMoreSheet(host, current, draw) }, icon("menu", tabIcon)));
  draw();
  return element;
}
function dragToClose(dialog: HTMLDialogElement, close: () => void) {
  let start: number | null = null;
  dialog.addEventListener("pointerdown", event => { if ((event.target as Element).closest(".more-handle")) { start = event.clientY; dialog.setPointerCapture(event.pointerId); } });
  dialog.addEventListener("pointermove", event => { if (start !== null) dialog.style.transform = `translateY(${Math.max(0, event.clientY - start)}px)`; });
  const end = (event: PointerEvent) => {
    if (start === null) return;
    const moved = event.clientY - start; start = null; dialog.style.transform = "";
    if (moved > 80) close();
  };
  dialog.addEventListener("pointerup", end); dialog.addEventListener("pointercancel", end);
}
function openMoreSheet(host: MuseHost, current: Current, redrawTabs: () => void) {
  const view = sheet({ testID: "more-sheet", className: "more-sheet", label: t("moreOptions") });
  view.dialog.setAttribute("role", "dialog");
  // Decision 0061: in the app shell the kit's sheet has the grip and the drag.
  if (!appShellOn()) dragToClose(view.dialog, view.close);
  const go = (run?: () => void) => () => { view.close(); run?.(); };
  const row = (id: string, href: string, glyph: Node, label: string, selected: boolean, options?: () => void) => h("div", {
    className: `more-row${selected ? " selected" : ""}`, "data-more-row": "", "data-testid": `more-row-${id}`, "aria-current": selected ? "page" : null },
    h("a", { href, className: "more-link", onclick: go() }, glyph, h("span", {}, label)),
    options ? h("button", { type: "button", className: "more-row-options", "aria-label": t("moreOptions"), title: t("moreOptions"), "data-testid": `more-options-${id}`, onclick: options }, icon("more", 20)) : null);
  const action = (label: string, glyph: Node, testID: string, run: () => void) =>
    h("button", { type: "button", className: "more-action", "data-testid": testID, onclick: run }, glyph, h("span", {}, label));
  const arrow = (up: boolean) => { const glyph = icon("down", 20); if (up) glyph.classList.add("more-up"); return glyph; };
  const changed = () => { redrawTabs(); if (view.open()) draw(); };
  const actions = (key: NavKey) => {
    const order = navOrder(host), index = order.indexOf(key), entry = navEntry(host, key, current);
    const menuView = sheet({ testID: "more-actions", className: "more-sheet more-actions", label: entry.label });
    menuView.dialog.setAttribute("role", "dialog");
    if (!appShellOn()) dragToClose(menuView.dialog, menuView.close);
    const move = (by: number) => () => {
      const next = [...order];
      [next[index], next[index + by]] = [next[index + by]!, next[index]!];
      saveOrder(next); menuView.close(); changed();
    };
    menuView.dialog.append(...[(appShellOn() ? null : h("span", { className: "more-handle", "aria-hidden": "true" })),
      index > 0 ? action(t("museMoveUp"), arrow(true), "more-move-up", move(-1)) : null,
      index < order.length - 1 ? action(t("museMoveDown"), arrow(false), "more-move-down", move(1)) : null,
      entry.space ? action(t("museMoveToLibrary"), icon("library", 20), "more-move-library", () => {
        menuView.close();
        void host.unpinSpace(key.slice(6)).then(() => { saveOrder(navOrder(host).filter(item => item !== key)); changed(); }, failed);
      }) : null].filter((item): item is HTMLElement => !!item));
  };
  function draw() {
    const order = navOrder(host);
    const entries = order.map(key => ({ key, entry: navEntry(host, key, current) }));
    const rows = (list: typeof entries) => list.map(({ key, entry }) => row(entry.id, entry.href, entry.glyph(24), entry.label, entry.selected, () => actions(key)));
    view.dialog.replaceChildren(...[(appShellOn() ? null : h("span", { className: "more-handle", "aria-hidden": "true" })),
      h("h3", {}, t("museMoreTabs")), row("chat", "#/main", icon("chat", 24), t("museChat"), current.chat), ...rows(entries.slice(0, tabSlots)),
      // Desktop (decision 0049) is a page, not a space: when it is past the tab bar it still lists with the tabs.
      ...rows(entries.slice(tabSlots).filter(item => item.key === "desktop")),
      entries.slice(tabSlots).some(item => item.key !== "desktop") ? h("h3", {}, t("librarySpaces")) : null, ...rows(entries.slice(tabSlots).filter(item => item.key !== "desktop")),
      host.spacesAvailable() ? h("button", { type: "button", className: "more-link more-item", "data-testid": "more-create-space", onclick: go(host.createSpace) }, icon("space", 24), h("span", {}, t("museSpace"))) : null,
      h("hr"),
      h("button", { type: "button", className: "more-link more-item", "data-testid": "more-report", onclick: go(reportIssue) }, icon("bug", 24), h("span", {}, t("museReportIssue"))),
      h("a", { href: "#/settings", className: "more-link more-item", "data-testid": "more-settings", onclick: go() }, icon("gear", 24), h("span", {}, t("settings")))]
      .filter((item): item is HTMLElement => !!item));
  }
  draw();
}
export async function shortcuts() {
  const field = document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : null;
  const selection = field && { value: field.value, start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  const result = await formDialog({ title: t("museKeyboardShortcuts"), testID: "muse-shortcuts-dialog", cancel: false, confirm: t("ok"),
    content: h("div", { className: "muse-shortcuts" },
      ...[["Cmd / Ctrl + K", t("museSearch")], ["Cmd / Ctrl + ,", t("settings")], ["Cmd / Ctrl + /", t("museKeyboardShortcuts")], ["Esc", t("close")]]
        .map(([key, label]) => h("div", {}, h("span", {}, label), h("kbd", {}, key)))) });
  if (selection && field === document.activeElement && field?.value === selection.value) {
    field.setSelectionRange(selection.start, selection.end, selection.direction);
  }
  return result;
}

export function openMuseSearch(host: MuseHost, query = "") {
  openSearch(host, query);
}

export function closeMuseAgent() { generation++; clearTimeout(refreshTimer); panel?.lifetime.abort(); panel = undefined; disposeComputer?.(); disposeComputer = undefined; }
/** Whether the Host answers, under the agent's name in the panel: as the header says it (decision 0064, C6: Offline while the Host can't be reached, with the
 * header's grey dot; never red). */
const connectionLine = (host: MuseHost, online = host.online()) => h("span", { className: "muse-agent-connection", "data-away": !online,
  title: t("museHostConnection"), "data-testid": "muse-agent-connection" }, online ? h("span", { className: "muse-connection-dot", "aria-hidden": "true" }, icon("spark", 10)) : null,
  t(online ? "museConnected" : "connPresenceOffline"));
/** The open panel's connection line, drawn again as the connection changes (the panel itself isn't). */
export function refreshMuseConnection() {
  const line = panel?.element.querySelector<HTMLElement>('[data-testid="muse-agent-connection"]');
  if (panel && line && line.hasAttribute("data-away") === panel.host.online()) line.replaceWith(connectionLine(panel.host));
}
export function refreshMuseAgent() {
  clearTimeout(refreshTimer);
  const current = panel;
  if (current?.element.isConnected) refreshTimer = setTimeout(() => {
    if (panel !== current || !current.element.isConnected) return;
    if (!deferRefreshWhileDialogOpen(refreshMuseAgent, current.lifetime.signal)) void renderAgentBody(current.element, current.host, current.tab);
    else if (railHost?.identityAvailable()) void readIdentity(railHost).catch(() => {});
  }, 100);
  else if (railHost?.identityAvailable()) void readIdentity(railHost).catch(() => {});
}
/** Decision 0105 (step 3, 3b): the MEMORY card shows memory as it waits here, so it's drawn again when that changes, while the panel shows it. */
export function refreshMuseMemory() { if (panel?.element.isConnected && panel.tab === "identity") refreshMuseAgent(); }
export function switchMuseAgentTab(tab: AgentTab) {
  const current = panel;
  if (!current?.element.isConnected) return false;
  if (current.tab === tab) return true;
  current.tab = tab;
  current.element.dataset.tab = tab;
  for (const button of current.element.querySelectorAll<HTMLButtonElement>('.muse-agent-tabs [role="tab"]')) {
    const selected = button.id === `muse-tab-${tab}`;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
  current.element.querySelector(".muse-agent-body")?.setAttribute("aria-labelledby", `muse-tab-${tab}`);
  clearTimeout(refreshTimer);
  void renderAgentBody(current.element, current.host, tab);
  return true;
}
/** The click that ends this press, if one follows, goes nowhere. */
function swallowClick(pointerId: number) {
  const swallow = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const up = (event: PointerEvent) => { if (event.pointerId === pointerId) { stopUp(); setTimeout(done, 400); } };
  const stopUp = () => { document.removeEventListener("pointerup", up, true); document.removeEventListener("pointercancel", up, true); };
  const done = () => { stopUp(); document.removeEventListener("click", swallow, true); };
  document.addEventListener("click", swallow, { capture: true, once: true });
  document.addEventListener("pointerup", up, true); document.addEventListener("pointercancel", up, true);
  setTimeout(done, 5_000);
}
export function museAgent(host: MuseHost, tab: AgentTab) {
  if (panel) closeMuseAgent();
  const element = h("aside", { className: "muse-agent", "aria-label": t("museAgent"), "data-testid": "muse-agent", "data-tab": tab,
    ...(appShellOn() ? { "data-kit": "sheet" } : {}) });
  panel = { element, host, tab, attentionLimit: 30, tasksExpanded: true, past: { open: false, shown: 5 }, lifetime: new AbortController() };
  if (document.documentElement.hasAttribute("data-rich-pages")) {
    // Phones: Muse opens the agent as a bottom sheet over the chat; drag the handle down or tap outside to close it
    const phone = () => matchMedia("(max-width: 599px)").matches, close = () => host.openAgent(null, true);
    // The handle is also the sheet's labelled Close button for keyboards and screen readers (the hero with the X is hidden on phones).
    const handle = h("button", { type: "button", className: "muse-agent-handle", "aria-label": t("close"), title: t("close"), "data-testid": "muse-agent-handle", onclick: () => { if (!dragged) close(); } });
    let dragged = false;
    let start: number | null = null, last = 0, lastAt = 0, speed = 0;
    handle.addEventListener("pointerdown", event => { start = last = event.clientY; lastAt = event.timeStamp; speed = 0; dragged = false; handle.setPointerCapture(event.pointerId); });
    handle.addEventListener("pointermove", event => {
      if (start === null) return;
      if (event.timeStamp > lastAt) speed = (event.clientY - last) / (event.timeStamp - lastAt);
      last = event.clientY; lastAt = event.timeStamp;
      element.style.transform = `translateY(${Math.max(0, event.clientY - start)}px)`;
    });
    const end = (event: PointerEvent) => {
      if (start === null) return;
      // Decision 0056: a cancelled drag counts from where the finger last was, and a flick down (still moving when it lifts) closes the sheet too.
      const shell = document.documentElement.hasAttribute("data-app-shell");
      const moved = (shell && event.type === "pointercancel" ? last : event.clientY) - start, flick = event.timeStamp - lastAt < 120 && speed > 0.3;
      const closing = moved > 80 || (shell && moved > 24 && flick);
      start = null; dragged = Math.abs(moved) > 6;
      // The app shell slides a closing sheet away from where the finger left it.
      if (!(shell && closing)) element.style.transform = "";
      if (closing) close();
    };
    handle.addEventListener("pointerup", end); handle.addEventListener("pointercancel", end);
    element.append(handle);
    const signal = panel.lifetime.signal;
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && phone() && element.isConnected && !document.querySelector("dialog[open], .menu, .viewer")) { event.preventDefault(); close(); }
    }, { signal, capture: true });
    setTimeout(() => document.addEventListener("pointerdown", event => {
      if (!phone() || !element.isConnected || element.contains(event.target as Node) || (event.target as Element).closest?.("dialog, .menu, .viewer")) return;
      event.preventDefault(); close();
      // Decision 0056: a tap on the dimmed page only closes the sheet; it doesn't also press the button under it. Toasts and alerts float above the dim, so theirs still work.
      if (document.documentElement.hasAttribute("data-app-shell") && (event.target as Element).closest?.(".muse-shell")) swallowClick(event.pointerId);
    }, { signal, capture: true }), 0);
  }
  const hero = h("header", { className: "muse-agent-hero" },
    h("button", { type: "button", className: "icon-button muse-agent-close", "aria-label": t("close"), "data-testid": "muse-agent-close", onclick: () => host.openAgent(null, true) }, icon("close", 20)),
    h("div", { className: "muse-agent-avatar" }, h("img", { src: avatarURL(host), alt: "", width: 128, height: 128, "data-muse-avatar": "", "data-testid": "muse-agent-avatar-image" }),
      h("button", { type: "button", className: "icon-button muse-avatar-edit", "aria-label": t("museIdentity"), title: t("museIdentity"),
        "data-testid": "muse-avatar-edit", onclick: () => {
          if (host.identityAvailable()) void openIdentityEditor(host, true).catch(failed);
          else host.openAgent("identity");
        } }, icon("pencil", 18))),
    h("strong", { className: "muse-agent-name", "data-testid": "muse-agent-name", translate: polished() ? "no" : null }, host.identityAvailable() && agent ? agent.name : t("appName")),
    connectionLine(host),
    h("span", { className: "muse-agent-identity-status", hidden: true, "data-testid": "muse-identity-status" }));
  const tabs: { id: AgentTab; name: IconName; label: string }[] = [
    { id: "activity", name: "activity", label: t("museActivity") }, { id: "approvals", name: "shieldCheck", label: t("museApprovals") },
    ...browsersAvailable(host) ? [{ id: "browsers" as const, name: "monitor" as const, label: t(!host.desktopAvailable() ? "museBrowsers" : host.computerPageAvailable() ? "museComputerAndBrowsers" : "museDesktopAndBrowsers") }] : [], { id: "identity", name: "identity", label: t("museIdentity") }];
  const body = h("div", { id: "muse-agent-content", className: "muse-agent-body", role: "tabpanel",
    "aria-labelledby": `muse-tab-${tab}`, "data-testid": "muse-agent-body" });
  // With the Browsers tab, browsers live there (like Muse), not as a screen above the tabs.
  const screen = host.computerAvailable() && !browsersAvailable(host) ? h("section", { className: "muse-agent-screen", "aria-label": t("computerTitle"), "data-testid": "muse-agent-screen" }) : null;
  if (screen) element.classList.add("with-computer");
  element.append(hero, ...(screen ? [screen] : []), h("div", { className: "muse-agent-tabs", role: "tablist", "aria-label": t("museAgent") },
    ...tabs.map((item, index) => h("button", { type: "button", role: "tab", id: `muse-tab-${item.id}`, className: item.id === tab ? "selected" : "",
      "aria-label": item.label, title: item.label, tabindex: item.id === tab ? 0 : -1, "aria-controls": "muse-agent-content",
      "aria-selected": String(item.id === tab), "data-testid": `muse-agent-${item.id}`, onclick: () => host.openAgent(item.id),
      onkeydown: (event: Event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (polished() && (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) return;
        const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
          : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
        if (next !== null) { event.preventDefault(); host.openAgent(tabs[next]!.id); }
      } }, icon(item.name, 20)))), body);
  queueMicrotask(() => { if (element.isConnected) void renderAgentBody(element, host, tab); });
  if (screen) disposeComputer = host.renderComputer(screen);
  return element;
}

async function renderAgentBody(element: HTMLElement, host: MuseHost, tab: AgentTab) {
  const current = ++generation, body = element.querySelector<HTMLElement>(".muse-agent-body")!;
  const active = () => current === generation && element.isConnected;
  const restore = tab === "identity" && polishedIdentity() ? null : keepFocus(body);
  const scroll = body.scrollTop;
  const fromTaskRetry = body.querySelector('[data-testid="muse-task-retry"]:focus') !== null;
  // A refresh of the tab already shown keeps its content until the new content is ready.
  const cold = body.dataset.shown !== tab || !body.childElementCount;
  const preview = cold && tab === "activity" ? pagePreview("activity", t("previewLoading")) : undefined;
  if (cold) body.replaceChildren(preview ? h("div", { "data-testid": "muse-agent-loading" }, preview.element)
    : h("div", { className: "muse-panel-loading", role: "status", "data-testid": "muse-agent-loading" }, h("span", { className: "spinner" }), t("personalLoading")));
  body.dataset.shown = tab;
  if (tab !== "identity" && host.identityAvailable()) void readIdentity(host).catch(() => {});
  try {
    if (tab === "activity") await renderActivity(body, host, active, preview?.finish);
    else if (tab === "identity") await renderIdentity(body, host, active);
    else if (tab === "browsers" && browsersAvailable(host)) await renderBrowsers(body, host, active);
    else if (host.approvalHistoryAvailable()) await renderHistory(body, host, active);
    else body.replaceChildren(h("h3", { className: "muse-section-heading" }, t("museApprovalsHistory")),
      h("p", { className: "muse-panel-note", "data-testid": "muse-approvals-unavailable" }, t("museApprovalsUnavailable")));
  } catch (error) {
    if (!active()) return;
    body.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "muse-agent-error" }, readFailure(error, describe)),
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-agent-retry",
        onclick: () => void renderAgentBody(element, host, tab) }, t("museRetry")));
  } finally {
    if (active()) {
      body.scrollTop = scroll;
      if (document.activeElement === document.body || body.contains(document.activeElement)) restore?.();
      if (fromTaskRetry && document.activeElement === document.body) {
        body.querySelector<HTMLButtonElement>('[data-testid="muse-task-count"]')?.focus({ preventScroll: true });
      }
    }
  }
}
async function renderActivity(body: HTMLElement, host: MuseHost, active: () => boolean, reveal?: () => Promise<void>) {
  // Decision 0105: without the Host, with a copy on this device, what the copy keeps shows (scheduled work; with a full copy, the reminders, watches and
  // updates too), and a part it doesn't keep says it's there when the Mac is back, rather than the whole tab saying it isn't available. A read
  // the Host didn't answer counts as away (as the copy's own reads do), so the tab open as the Host goes shows the same.
  const fromCopy = (error: unknown) => (copyOn() || offlineStart()) && isNetworkError(error);
  const kept = <T>(read: Promise<T>) => read.catch((error: unknown) => { if (fromCopy(error)) return null; throw error; });
  // Decision 0082: a core without watches (This iPhone's, which answers `{ available: false }`) has none to list, which isn't an error.
  type Watches = { watches: { id: string; name: string; enabled: boolean; lastError: string | null }[]; warning: string | null };
  const watchList = (answer: Watches | { available: false }): Watches => "available" in answer && answer.available === false && !("watches" in answer)
    ? { watches: [], warning: null } : answer as Watches;
  const [scheduled, watched, notices, reminders, computer] = await Promise.all([kept(api<{ schedules: ScheduleRow[]; followUps?: FollowUp[] }>("/api/schedules")),
    kept(api<Watches | { available: false }>("/api/watches").then(watchList)), kept(loadNotices()),
    document.documentElement.hasAttribute("data-proactive") ? loadTodoList().then(result => {
      if (!result.available) throw new Error(t("personalUnavailable"));
      const rows = result.todos.filter(todo => !todo.completed && todo.reminder === "pending").sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
      return { rows, warning: result.warning } as { rows: typeof rows; warning: string | null; missing?: true };
    }).catch((error: unknown) => fromCopy(error) ? { rows: [], warning: null, missing: true as const } : { rows: [], warning: describe(error) }) : null,
    host.computerUseAvailable() ? api<ComputerAgent>("/api/computer/agent").catch(() => null) : null]);
  if (reveal) await reveal();
  if (scheduled && !Array.isArray(scheduled.schedules) || watched && !Array.isArray(watched.watches)) throw new Error(t("personalDataInvalid"));
  const view = panel;
  if (!active() || !view) return;
  // Decision 0295: the list and its count are what is running or waiting; paused and ended tasks are in History below it.
  const schedules = scheduled?.schedules ?? [], items = schedules.filter(schedule => taskPhase(schedule) === "live");
  // Scheduled work the copy doesn't keep (or didn't yet): said under what it does keep, in place of "No scheduled tasks".
  const missing = !scheduled || reminders?.missing === true;
  const later = () => h("p", { className: "muse-panel-note", "data-testid": "muse-tasks-away" }, needsHost());
  if (document.documentElement.hasAttribute("data-rich-pages")) {
    // Muse: reminders and repeating jobs are one list of scheduled tasks; the first three show, the rest are behind "See all"; rows open a dialog
    const tasks: ScheduledTask[] = [...(reminders?.rows ?? []).map(todo => ({ kind: "reminder" as const, todo })), ...items.map(schedule => ({ kind: "schedule" as const, schedule }))];
    const open = (task: ScheduledTask) => openTaskDialog(task, refreshMuseAgent), past = pastTasks(schedules, view.past, "muse-task-history", open, scheduled?.followUps, refreshMuseAgent);
    if (past) past.hidden = !view.tasksExpanded;
    const list = h("div", { className: "muse-task-list", id: "muse-task-list", hidden: !view.tasksExpanded },
      ...tasks.slice(0, 3).map(task => taskRow(task, task.kind === "reminder" ? `muse-reminder-${task.todo.id}` : `muse-task-${task.schedule.id}`, () => open(task))),
      tasks.length > 3 ? h("button", { type: "button", className: "muse-tasks-all", "data-testid": "muse-tasks-all", onclick: () => openAllTasks(tasks, refreshMuseAgent, schedules, scheduled?.followUps) }, t("taskSeeAll")) : null,
      !tasks.length && !reminders?.warning && !missing ? h("p", { className: "muse-panel-note", "data-testid": "muse-tasks-empty" }, t("museNoScheduled")) : null, missing ? later() : null,
      // Decision 0080: where the scheduled work runs.
      items.length ? runsOnLine() : null);
    const heading = reminders?.warning || missing ? t("automationScheduled") : t(tasks.length === 1 ? "museScheduledOne" : "museScheduledCount", { count: tasks.length });
    const disclosure = h("button", { type: "button", className: "muse-section-heading", "aria-expanded": String(view.tasksExpanded), "aria-controls": list.id, "data-testid": "muse-task-count",
      onclick: () => { view.tasksExpanded = !view.tasksExpanded; list.hidden = !view.tasksExpanded; if (past) past.hidden = list.hidden; disclosure.setAttribute("aria-expanded", String(view.tasksExpanded)); } },
    h("span", {}, heading), icon("expand", 16));
    body.replaceChildren(disclosure, list, ...past ? [past] : []);
    if (reminders?.warning) body.append(h("p", { className: "form-error", role: "alert" }, hostText(reminders.warning)),
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-task-retry", onclick: refreshMuseAgent }, t("museRetry")));
  }
  const list = h("div", { className: "muse-task-list", id: "muse-task-list", hidden: !view.tasksExpanded }, ...items.map(item => h("button", {
    type: "button", className: "muse-task-row", "data-testid": `muse-task-${item.id}`,
    onclick: () => openScheduleDetails(item.id, item.name, refreshMuseAgent, true),
  }, icon("clock", 16), h("span", {}, h("strong", {}, item.name), h("small", {}, scheduleSummary(item))), icon("chevron", 14))));
  for (const todo of reminders?.rows ?? []) {
    if (!todo.dueAt || !todo.timeZone) throw new Error(t("personalDataInvalid"));
    list.append(h("a", { href: `#/todos/${encodeURIComponent(todo.id)}`, className: "muse-task-row", "data-testid": `muse-reminder-${todo.id}`,
      onclick: () => host.openAgent(null) }, icon("clock", 16), h("span", {}, h("strong", {}, todo.title),
      h("small", {}, h("time", { datetime: todo.dueAt }, reminderAt(todo.dueAt, todo.timeZone)))), icon("chevron", 14)));
  }
  const count = items.length + (reminders?.rows.length ?? 0);
  const heading = reminders?.warning || missing ? t("automationScheduled") : t(count === 1 ? "museScheduledOne" : "museScheduledCount", { count });
  const disclosure = h("button", { type: "button", className: "muse-section-heading", "aria-expanded": String(view.tasksExpanded), "aria-controls": list.id, "data-testid": "muse-task-count",
    onclick: () => { view.tasksExpanded = !view.tasksExpanded; list.hidden = !view.tasksExpanded; disclosure.setAttribute("aria-expanded", String(view.tasksExpanded)); } },
  h("span", {}, heading), icon("expand", 16));
  if (!count && !reminders?.warning && !missing) list.append(h("p", { className: "muse-panel-note", "data-testid": "muse-tasks-empty" }, t("museNoScheduled")));
  if (missing) list.append(later());
  if (!document.documentElement.hasAttribute("data-rich-pages")) {
    body.replaceChildren(disclosure, list, taskHistory(schedules, view.past, "muse-task-history", item => h("button", { type: "button", className: "muse-task-row past", "data-testid": `muse-task-${item.id}`,
      onclick: () => openScheduleDetails(item.id, item.name, refreshMuseAgent, true) }, icon("clock", 16), h("span", {}, h("strong", {}, item.name), h("small", {}, scheduleSummary(item))), icon("chevron", 14)), followUpRecord(scheduled?.followUps, refreshMuseAgent)) ?? "");
    if (reminders?.warning) body.append(h("p", { className: "form-error", role: "alert" }, hostText(reminders.warning)),
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-task-retry", onclick: refreshMuseAgent }, t("museRetry")));
  }
  if (watched?.warning) body.append(h("p", { className: "form-error", role: "alert" }, hostText(watched.warning)));
  if (watched?.watches.length) body.append(h("h3", { className: "muse-section-heading" }, t("watchPublicPages")),
    ...watched.watches.map(watch => h("a", { href: `#/activity/watches/${watch.id}`, className: "muse-task-row", "data-testid": `muse-watch-${watch.id}` }, icon("globe", 16),
      h("span", {}, h("strong", {}, watch.name), h("small", {}, watch.lastError ?? t(watch.enabled ? "watchEnabled" : "watchPaused"))), icon("chevron", 14))));
  if (!notices) {
    body.append(h("h3", { className: "muse-section-heading muse-attention-heading", "data-testid": "muse-attention-count" }, t("museAttentionUpdates")),
      h("p", { className: "muse-panel-note", "data-testid": "muse-attention-away" }, needsHost()));
    if (computer && (computer.task || computer.actions.length)) body.prepend(computerActivity(computer, host));
    return;
  }
  const updates = h("div", { className: "muse-attention-list", "data-testid": "muse-attention-list" });
  const continuation = h("div", { className: "muse-history-continuation" });
  let visible = panel?.attentionLimit ?? 30;
  const chats = new Map(host.conversations().map(chat => [chat.id, chat]));
  const draw = () => {
    updates.replaceChildren(...notices.notifications.slice(0, visible).map(notice => {
      // A chat the chat list leaves out is still named: Main chat by its id (it can have no message yet, as when its reminders go off), and any other by what
      // the Host says of the notices' chats (a temporary chat, one past the list's first 500). Only one that's gone is unavailable.
      const target = noticeConversationID(notice.targetUrl), listed = target === null ? undefined : chats.get(target), known = target === null ? undefined : notices.chats?.[target];
      const main = target !== null && (target === host.mainID() || known?.mainChat === true), linked = main || !!listed || !!known;
      const unread = notice.readAt === null && notice.cancelledAt === null;
      const context = target === null ? t("museAttentionUnlinked") : !linked ? t("museAttentionChatMissing") : main ? t("museMainChat")
        : known?.temporary ? t("temporaryTitle") : listed?.title || known?.title || t("untitled");
      return h("div", { className: `muse-attention-row${unread ? " unread" : ""}`, "data-testid": `muse-attention-${notice.id}` },
        h("button", { type: "button", className: "muse-task-row", "data-testid": `muse-attention-open-${notice.id}`, "data-notice-details": !linked,
          onclick: () => { if (linked) host.openChat(target!); else host.openNotice(notice.id); } }, icon(linked ? "chat" : "activity", 16),
        h("span", {}, h("strong", {}, notice.title[locale]), h("small", { className: "clamp" }, notice.body[locale]),
          // Rich pages: a notice that isn't from a chat just shows its time.
          h("small", {}, ...(target === null && document.documentElement.hasAttribute("data-rich-pages") ? [] : [context, " · "]), h("time", { datetime: notice.createdAt, title: when(notice.createdAt) }, relativeTime(Date.parse(notice.createdAt))))),
        unread ? h("span", { className: "dot unread", role: "img", "aria-label": t("noticeUnread") }) : null),
        h("button", { type: "button", className: "icon-button", "aria-label": t("museAttentionDetail"), title: t("museAttentionDetail"),
          "data-testid": `muse-attention-detail-${notice.id}`, "data-notice-details": true, onclick: () => host.openNotice(notice.id) }, icon("more", 16)));
    }));
    continuation.replaceChildren(...(visible < notices.notifications.length ? [h("button", { type: "button", className: "button secondary",
      "data-testid": "muse-attention-more", onclick: () => { visible += 30; if (panel) panel.attentionLimit = visible; draw(); } }, t("libraryLoadMore", { count: Math.min(visible, notices.notifications.length), total: notices.notifications.length }))] : []));
  };
  body.append(h("h3", { className: "muse-section-heading muse-attention-heading", "data-testid": "muse-attention-count" },
    t("museAttentionUpdates"), h("span", { className: "muted small" }, t("noticeUnreadCount", { count: notices.unreadCount }))),
  updates, continuation);
  if (notices.warning) body.append(h("p", { className: "form-error", role: "alert", "data-testid": "muse-attention-warning" }, hostText(notices.warning)));
  if (!notices.notifications.length) updates.append(h("p", { className: "muse-panel-note", "data-testid": "muse-attention-empty" }, t("museAttentionEmpty")));
  else draw();
  if (computer && (computer.task || computer.actions.length)) body.prepend(computerActivity(computer, host));
}
type ComputerChat = { conversation: number; chat: string; mainChat?: true };
type ComputerAgent = { name: string; task: ComputerChat & { state: "working" | "paused" | "stopped" } | null;
  actions: (ComputerChat & { at: string; app: { name: string } | null; action: string })[] };
const computerActions: Record<string, StringKey> = { open_app: "computerDidOpen", observe: "computerDidObserve", look: "computerDidObserve", click: "computerDidClick", double_click: "computerDidDoubleClick",
  right_click: "computerDidRightClick", type: "computerDidType", press: "computerDidPress", scroll: "computerDidScroll", drag: "computerDidDrag", handoff: "computerDidHandoff",
  paused: "computerDidPause", stopped: "computerDidStop" };
function computerActivity(agent: ComputerAgent, host: MuseHost) {
  const chats = new Map(host.conversations().map(chat => [chat.id, chat.title])), task = agent.task;
  const chatName = (item: ComputerChat) => item.mainChat || item.conversation === host.mainID() ? t("museMainChat") : chats.get(item.conversation) || item.chat || t("untitled");
  return h("section", { className: "muse-computer-activity", "data-testid": "computer-activity" },
    h("h3", { className: "muse-section-heading", "data-testid": "computer-activity-heading" }, t("computerActivity", { name: agent.name })),
    task ? h("p", { className: "muse-panel-note", "data-testid": "computer-activity-state" },
      task.state === "stopped" ? t("computerStopped") : t(task.state === "paused" ? "computerPaused" : "computerWorking", { chat: chatName(task) })) : null,
    ...agent.actions.slice(0, 8).map(item => h("button", { type: "button", className: "muse-task-row", "data-testid": "computer-action", onclick: () => host.openChat(item.conversation) },
      icon("monitor", 16), h("span", {}, h("strong", {}, t(computerActions[item.action] ?? "computerDidClick", { app: item.app?.name ?? t("computerFrontApp") })),
        h("small", { className: "computer-action-meta" }, h("span", { className: "computer-action-chat", "data-testid": "computer-action-chat" }, chatName(item)),
          h("span", { className: "computer-action-time" }, " · ", h("time", { datetime: item.at, title: when(item.at) }, relativeTime(Date.parse(item.at)))))))));
}
// Rich pages with several browsers: Muse's Browsers tab lists every browser the agent has open, working or not; the owner can open one,
// drive it, start a new one with +, and ask the agent to take it over.
const browsersAvailable = (host: MuseHost) => document.documentElement.hasAttribute("data-rich-pages") && host.computerAvailable() && host.browsersAvailable?.() === true;
type BrowserPage = { id: string; owner: string; label: string; conversationId: number | null; url: string; title: string };
type BrowserTask = Pick<BrowserPage, "id" | "label" | "title"> & { conversationId: number; site: string; readOnly: boolean };
const siteOf = (url: string) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; } };
const taskPath = (page: BrowserTask) => `/api/pages/${encodeURIComponent(page.id)}?native=1&conversation=${page.conversationId}`;
async function browserTasks(checked: boolean): Promise<BrowserTask[]> {
  if (checked) return (await api<{ pages: BrowserTask[] }>("/api/pages?native=1")).pages;
  const { pages } = await api<{ pages: BrowserPage[] }>("/api/pages");
  return pages.flatMap(page => page.conversationId !== null && /^browser:\d+(:[a-z0-9-]+|#reading)?$/.test(page.owner)
    ? [{ ...page, conversationId: page.conversationId, site: siteOf(page.url), readOnly: false }] : []);
}
async function reviewBrowser(page: BrowserTask) {
  const { page: original } = await api<{ page: BrowserTask }>(taskPath(page));
  if (original?.id !== page.id || original.conversationId !== page.conversationId || original.title !== page.title ||
      original.site !== page.site || original.readOnly !== page.readOnly || typeof page.readOnly !== "boolean")
    throw new Error(t("browserChanged"));
}
type DesktopSummary = { name: string; enabled: boolean; bridge: boolean; local: boolean };
async function renderBrowsers(body: HTMLElement, host: MuseHost, active: () => boolean) {
  const checked = host.checkedBrowsers?.() === true;
  const [browsers, desktop] = await Promise.all([browserTasks(checked),
    host.desktopAvailable() ? api<DesktopSummary>("/api/computer").catch(() => null) : null]);
  if (!active()) return;
  const sameTab = () => panel?.host === host && panel.tab === "browsers" && body.isConnected && panel.element.contains(body);
  const stamp = Date.now();
  const add = h("button", { type: "button", className: "icon-button muse-browsers-add", "aria-label": t("browserNew"), title: t("browserNew"), "data-testid": "browsers-new", onclick: async () => {
    add.disabled = true;
    try {
      const chat = await host.newChat!();
      if (checked && (!Number.isSafeInteger(chat) || chat <= 0)) throw new Error(t("browserUnconfirmed"));
      if (checked && !sameTab()) return;
      const { page } = await api<{ page: BrowserTask }>(checked ? "/api/pages?native=1" : "/api/pages", { method: "POST", json: { conversation: chat } });
      if (checked) {
        if (!page?.id || page.conversationId !== chat || page.site !== "" || page.readOnly !== false || browsers.some(other => other.id === page.id)) throw new Error(t("browserUnconfirmed"));
        await reviewBrowser(page);
        if (!sameTab()) return;
      }
      host.openBrowser!(page.id, true);
    } catch (error) {
      if (checked && unknownSave(error)) toast(t("browserUnconfirmed"), "error");
      else failed(error);
      if (checked && sameTab()) refreshMuseAgent();
    } finally { add.disabled = false; }
  } }, icon("plus", 18)) as HTMLButtonElement;
  const row = (page: BrowserTask) => {
    const label = checked && page.label === "Browser" ? t("browserPill") : page.label;
    const site = page.readOnly ? [t("spReadOnly"), page.site].filter(Boolean).join(" · ") : page.site || (checked ? label : page.title) || "";
    // Named by the page's own title, so two tasks on the same site don't read as duplicate "Browser" rows.
    const name = page.title.trim() || label;
    const path = checked ? taskPath(page) : `/api/pages/${encodeURIComponent(page.id)}`;
    const select = async (draft: boolean) => {
      try {
        if (checked) {
          await reviewBrowser(page);
          if (!active()) return;
        }
        if (draft) host.draftIn?.(page.conversationId, checked && !page.site ? t("browserTakeOverBlank") : t("browserTakeOverDraft", { site: site || page.label }), checked);
        else host.openBrowser!(page.id);
      } catch (error) {
        if (active()) { failed(error); refreshMuseAgent(); }
      }
    };
    return h("div", { className: "muse-browser-row", "data-testid": "browser-row", "data-page": page.id, "data-checked": checked ? "" : null },
      h("button", { type: "button", className: "muse-browser-open", "data-testid": "browser-open", "aria-label": `${name}${site ? `, ${site}` : ""}`, onclick: () => void select(false) },
        h("span", { className: "muse-browser-thumb" }, h("img", { src: `/api/pages/${encodeURIComponent(page.id)}/snapshot?t=${stamp}`, alt: "" })),
        h("span", { className: "muse-browser-text" }, h("strong", {}, name), h("small", {}, site))),
      page.readOnly ? null : h("button", { type: "button", className: "icon-button", "aria-label": t("browserTakeOver"), title: t("browserTakeOver"), "data-testid": "browser-take-over",
        onclick: () => void select(true) }, icon("chat", 18)),
      h("button", { type: "button", className: "icon-button", "aria-label": t("browserClose"), title: t("browserClose"), "data-testid": "browser-close",
        onclick: async (event: Event) => {
          const button = event.currentTarget as HTMLButtonElement;
          if (checked && (await ask({ title: t("browserCloseQuestion", { name }), confirm: t("browserClose"), destructive: true, opener: button }) !== "confirm" || !active())) return;
          button.disabled = true;
          try {
            const result = await api<{ closed: boolean }>(path, { method: "DELETE", ...checked ? { json: { title: page.title, site: page.site } } : {} });
            if (checked && result.closed !== true) throw new Error(t("browserChanged"));
          } catch (error) { button.disabled = false; failed(error); if (checked) refreshMuseAgent(); return; }
          if (active()) await renderBrowsers(body, host, active).catch(failed);
        } }, icon("close", 18)));
  };
  // Decision 0049: the Host computer's own desktop leads the tab; the card shows status only, so opening the panel starts no screen session.
  const desktopCard = desktop ? h("div", { className: "muse-browser-row muse-desktop-row", "data-testid": "desktop-card" },
    h("button", { type: "button", className: "muse-browser-open", "data-testid": "desktop-card-open", "aria-label": `${desktopEntry(host)?.label ?? t("museDesktop")}, ${desktop.name}`, onclick: () => host.openDesktop(false) },
      h("span", { className: "muse-browser-thumb muse-desktop-thumb" }, icon("monitor", 26)),
      h("span", { className: "muse-browser-text" }, h("strong", {}, desktop.name),
        h("small", {}, t(!desktop.enabled ? "desktopCardOff" : !desktop.bridge ? "desktopCardNoBridge" : "desktopCardOn")))),
    !desktop.local && desktop.enabled && desktop.bridge ? h("button", { type: "button", className: "button secondary small", "data-testid": "desktop-card-control",
      onclick: () => host.openDesktop(true) }, t("desktopControl")) : null) : null;
  body.replaceChildren(...desktopCard ? [desktopCard] : [], h("div", { className: "muse-browsers-head", "data-checked": checked ? "" : null },
    h("h3", { className: "muse-section-heading", "data-testid": "browsers-count" }, t(browsers.length === 1 ? "browserTasksOne" : "browserTasks", { count: browsers.length })), add),
    ...browsers.length ? browsers.map(row) : [h("p", { className: "muse-panel-note", "data-testid": "browsers-empty" }, t("browsersEmpty"))]);
}
const polishedIdentity = () => polished() && document.documentElement.hasAttribute("data-rich-pages");
async function readGuidance(host: MuseHost, guarded: boolean, live = false) {
  if (!guarded) return (await readIdentity(host)).soul;
  if (live && (offlineStart() || copyPreview())) throw new HostAwayError();
  const result = await api<Identity>("/api/identity", { signal: AbortSignal.timeout(10_000), live });
  if (!result?.available) throw new Error(t("museIdentityUnavailable"));
  const source = validSoul(result.soul);
  if (source.text !== null && (source.text.length > 8_000 || !await originalMatches(source.text, source.revision))) {
    throw new Error(t("personalDataInvalid"));
  }
  return source;
}
type SkillPreview = Pick<SkillRow, "name" | "learned">;
function readSkillsPreview() {
  return api<{ skills: SkillPreview[] }>("/api/skills").then(value =>
    Array.isArray(value?.skills) && value.skills.every(row => typeof row?.name === "string" && row.name.trim()) ? value.skills : null, () => null);
}
async function renderIdentity(body: HTMLElement, host: MuseHost, active: () => boolean) {
  const rich = document.documentElement.hasAttribute("data-rich-pages");
  const [identity, state, skills] = await Promise.all([host.identityAvailable() ? readIdentity(host) : undefined,
    api<{ memory: { text: string; revision: string } }>("/api/review"),
    rich ? readSkillsPreview() : null]);
  if (!state.memory || typeof state.memory.text !== "string" || typeof state.memory.revision !== "string") throw new Error(t("personalDataInvalid"));
  if (!active()) return;
  const guarded = polishedIdentity(), epoch = getContentEpoch();
  const checked = guarded && !!crypto.subtle;
  let opening: { button: HTMLButtonElement } | undefined;
  async function openDocument(button: HTMLButtonElement) {
    const element = panel?.element, guidance = button === soul;
    const selector = guidance ? '[data-testid="muse-soul-editor"]' : '[data-testid="review-memory-editor"]';
    if (!element?.isConnected || document.querySelector(selector) || opening?.button === button) return;
    const intent = { button };
    const current = () => element.isConnected && (guarded ? intent === opening && active() && button.isConnected &&
      epoch === getContentEpoch() && !document.querySelector("dialog[open]") : !document.querySelector(selector));
    if (guarded) {
      opening?.button.removeAttribute("aria-busy");
      opening = intent;
      button.setAttribute("aria-busy", "true");
    }
    try {
      if (guidance) {
        const latest = await readGuidance(host, checked);
        if (current()) openSoul(latest, host, checked);
      } else {
        const latest = await readMemory(checked);
        if (current()) editMemory(latest, refreshMuseAgent, checked);
      }
    } catch (error) { if (current()) failed(error); }
    finally {
      if (opening === intent) { opening = undefined; button.removeAttribute("aria-busy"); }
    }
  }
  const memory = h("button", { type: "button", className: "muse-file-card memory", "data-testid": "muse-memory",
    onclick: () => void openDocument(memory) }, h("strong", {}, "MEMORY"),
    // Decision 0105 (step 3, 3b): changed here without the Host, it says so until the Host has it.
    memoryWaiting() ? h("span", { className: "muse-memory-waiting", "data-testid": "muse-memory-waiting" }, t("editWaiting")) : h("span", {}, t("museAccessCare")),
    h("small", {}, state.memory.text.trim().split("\n")[0]?.slice(0, 80) || t("museNoMemory")), icon("heart", 20));
  const soul = h("button", { type: "button", className: "muse-file-card soul", disabled: !identity, "data-testid": "muse-soul",
    title: identity ? "SOUL.md" : t("museSoulUnavailable"), "aria-label": `SOUL. ${identity ? t("museAccessCare") : t("museSoulUnavailable")}`,
    onclick: () => { if (identity) void openDocument(soul); } }, h("strong", {}, "SOUL"), h("span", {}, t("museAccessCare")),
    h("small", {}, identity ? identity.soul.text?.trim().split("\n")[0]?.slice(0, 80) || t(identity.soul.exists ? "museSoulEmpty" : "museSoulMissing") : t("museNotConnected")), icon("heart", 20));
  const restore = polishedIdentity() ? keepFocus(body) : null;
  body.replaceChildren(h("div", { className: "muse-identity-summary", "data-testid": "muse-identity-summary" },
    h("p", {}, t(identity ? "museIdentitySummary" : "museIdentityPending")),
    identity ? h("button", { type: "button", className: "muse-identity-edit", "data-testid": "muse-identity-edit",
      onclick: () => void openIdentityEditor(host).catch(failed) }, icon("pencil", 16), t("edit")) : null),
    h("div", { className: "muse-file-cards" }, soul, memory, skills || polishedIdentity() ? skillsCard(skills, active,
      () => { if (active()) void renderIdentity(body, host, active).catch(failed); }) : null));
  restore?.();
}
/** Rich pages: the skills the agent can use, below SOUL and MEMORY; opens the Skills sheet and refreshes when it closes. */
function skillsCard(skills: SkillPreview[] | null, active: () => boolean, changed: () => void) {
  const caption = h("span", { role: polished() ? "status" : null }), preview = h("small");
  const card = h("button", { type: "button", className: "muse-file-card skills", "data-testid": "muse-skills", onclick: async () => {
    if (!active() || !card.isConnected || card.hasAttribute("aria-busy")) return;
    if (skills) { openSkillsSheet(changed); return; }
    card.setAttribute("aria-busy", "true");
    card.setAttribute("aria-disabled", "true");
    show(t("museSkillsLoading"), "");
    const result = await readSkillsPreview();
    if (!active() || !card.isConnected) return;
    skills = result;
    display();
    card.removeAttribute("aria-disabled");
    card.removeAttribute("aria-busy");
  } }, h("strong", {}, t("skills").toUpperCase()), caption, preview, icon("tools", 20));
  function show(message: string, examples: string) {
    caption.textContent = message;
    preview.textContent = examples;
    card.setAttribute("aria-label", `${t("skills")}. ${message}${skills || !examples ? "" : ` ${examples}`}`);
  }
  function display() {
    if (!skills) return show(t("museSkillsFailed"), t("museRetry"));
    const learned = skills.filter(skill => skill.learned).length;
    const count = skills.length === 1 ? t("museSkillsOne") : t("skillsCount", { count: skills.length });
    show(learned ? `${count} · ${t("museSkillsLearned", { count: learned })}` : count,
      skills.slice(0, 5).map(skill => skill.name).join(", ") || t("museSkillsBody"));
  }
  display();
  return card;
}
function editIdentity(source: AgentIdentity, host: MuseHost, avatarFocus: boolean, documentAvailable: boolean) {
  placeToasts().querySelectorAll(".toast.info").forEach(element => element.remove());
  let current = source, working = false, avatarTouched = false, cursor: string | null = null;
  const name = h("input", { className: "field", required: true, maxlength: 100, "aria-label": t("museAgentName"), "data-testid": "muse-identity-name" });
  const selection = h("select", { className: "field", "aria-label": t("museAvatarOriginal"), "data-testid": "muse-avatar-path" });
  const query = h("input", { className: "field", type: "search", maxlength: 200, placeholder: t("museAvatarSearch"), "aria-label": t("museAvatarSearch"), "data-testid": "muse-avatar-search" });
  const preview = h("img", { className: "muse-avatar-preview", alt: "", width: 72, height: 72, "data-testid": "muse-avatar-preview" });
  const choices = new Map<string, string>();
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "muse-identity-error" });
  const progressLabel = h("span");
  const progress = h("p", { className: "dialog-progress muse-editor-progress", role: "status", hidden: true, "data-testid": "muse-identity-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const values = () => ({ name: name.value.trim(), avatarPath: selection.value || null, resetMissing: avatarTouched && current.avatarMissing });
  const changed = () => name.value !== current.name || values().avatarPath !== current.avatarPath || values().resetMissing;
  const drawChoices = (selected: string | null) => {
    selection.replaceChildren(h("option", { value: "" }, t("museAvatarDefault")),
      ...[...new Map([...choices, ...(selected ? [[selected, selected] as [string, string]] : [])])].map(([path, label]) => h("option", { value: path }, label)));
    selection.value = selected ?? ""; portrait(preview, selected ? portraitURL(selected) : "/icon.svg");
  };
  const populate = () => { name.value = current.name; avatarTouched = false; drawChoices(current.avatarPath); };
  populate();
  selection.addEventListener("change", () => { avatarTouched = true; portrait(preview, selection.value ? portraitURL(selection.value) : "/icon.svg"); });
  const beforeUnload = (event: BeforeUnloadEvent) => { if (working || changed()) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", beforeUnload);
  const view = sheet({ testID: "muse-identity-editor", className: "todo-editor-sheet muse-identity-editor", label: t("museEditIdentity"),
    onClose: () => { window.removeEventListener("beforeunload", beforeUnload); refreshMuseAgent(); },
    canClose: async () => !working && (!changed() || await ask({ title: t("discardChanges"), message: t("formCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const lock = (value: boolean, message: StringKey = "personalLoading") => {
    working = value; view.dialog.setAttribute("aria-busy", String(value)); progress.hidden = !value; progressLabel.textContent = t(message);
    view.dialog.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,button").forEach(control => { control.disabled = value; });
  };
  const more = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "muse-avatar-more", onclick: () => void loadImages(true) }, t("museAvatarMore"));
  const loadImages = async (append = false) => {
    if (working || !view.open()) return;
    lock(true); error.hidden = true; feedback.hidden = true;
    try {
      const params = new URLSearchParams({ category: "images", limit: "60", q: query.value, sort: "name" });
      if (append && cursor) params.set("cursor", cursor);
      const result = await api<{ available: boolean; items: { path: string | null; name: string; size: number | null; missing: boolean }[]; nextCursor: string | null }>(`/api/library?${params}`,
        { signal: AbortSignal.timeout(10_000) });
      if (result.available !== true || !Array.isArray(result.items) || result.nextCursor !== null && typeof result.nextCursor !== "string") throw new Error(t("personalDataInvalid"));
      const selected = selection.value;
      if (!append) choices.clear();
      for (const item of result.items) if (typeof item.path === "string" && typeof item.name === "string" && typeof item.size === "number" && item.size <= 2 * 1024 * 1024 && !item.missing) choices.set(item.path, item.path);
      drawChoices(selected); cursor = result.nextCursor; more.hidden = !cursor;
    } catch (failure) { error.textContent = describe(failure); error.hidden = false; feedback.hidden = false; }
    finally { lock(false); }
  };
  const upload = h("input", { type: "file", hidden: true, accept: ".png,.jpg,.jpeg,.webp,.gif,.svg", "data-testid": "muse-avatar-upload", onchange: async () => {
    const file = upload.files?.[0]; upload.value = "";
    if (!file || working) return;
    if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(file.name) || file.size > 2 * 1024 * 1024) { error.textContent = t("museAvatarLimit"); error.hidden = false; feedback.hidden = false; return; }
    const path = `artifacts/avatar-${crypto.randomUUID()}-${file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-100)}`;
    lock(true, "uploading"); error.hidden = true; feedback.hidden = true;
    try {
      await api(fileURL(path), { method: "PUT", body: file });
      choices.set(path, path); drawChoices(path); avatarTouched = true;
    } catch (failure) { error.textContent = unknownSave(failure) ? t("museAvatarUploadUnknown") : describe(failure); error.hidden = false; feedback.hidden = false; }
    finally { lock(false); }
  } });
  const reload = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "muse-identity-reload", onclick: async () => {
    if (working || changed() && await ask({ title: t("todoReloadTitle"), message: t("museIdentityReloadBody"), confirm: t("todoReload") }) !== "confirm") return;
    lock(true);
    try { current = (await readIdentity(host)).agent; populate(); error.hidden = true; reload.hidden = true; feedback.hidden = true; }
    catch (failure) { error.textContent = describe(failure); error.hidden = false; feedback.hidden = false; }
    finally { lock(false); }
  } }, t("todoReload"));
  const feedback = h("div", { className: "personal-form-feedback", hidden: true }, error, reload);
  const documentButton = h("button", { type: "button", className: "button secondary", "data-testid": "muse-identity-document-open",
    onclick: () => void editIdentityDocument(documentButton).catch(failed) }, "Identity.md", icon("pencil", 16));
  const label = (text: string, field: Node) => h("label", { className: "stack" }, h("span", { className: "label" }, text), field);
  const form = h("form", { className: "todo-editor-form", onsubmit: async (event: Event) => {
    event.preventDefault(); if (working) return;
    const draft = values();
    if (!draft.name) { error.textContent = t("museAgentNameRequired"); error.hidden = false; feedback.hidden = false; name.focus(); return; }
    lock(true, "personalSaving"); error.hidden = true; reload.hidden = true; feedback.hidden = true;
    const finish = (saved: AgentIdentity, verified = false) => { current = agent = saved; drawPortrait(host); populate(); view.close(); toast(t(verified ? "museVerifiedSave" : "saved"));
      dispatchEvent(new Event("ox-agent-identity")); };
    try {
      const saved = validAgent(await api<AgentIdentity>("/api/identity", { method: "PATCH", json: { expectedRevision: current.revision, name: draft.name,
        ...(avatarTouched || draft.avatarPath !== current.avatarPath ? { avatarPath: draft.avatarPath } : {}) } }));
      finish(saved);
    } catch (failure) {
      if (unknownSave(failure)) {
        try {
          const saved = (await readIdentity(host)).agent;
          if (saved.name === draft.name && (!avatarTouched && draft.avatarPath === current.avatarPath || saved.avatarPath === draft.avatarPath)) { finish(saved, true); return; }
        } catch {}
      }
      error.textContent = unknownSave(failure) ? t("museIdentitySaveUnknown") : failure instanceof APIError && failure.status === 409 ? t("museIdentityConflict") : describe(failure);
      error.hidden = false; reload.hidden = false; feedback.hidden = false;
    } finally { lock(false); }
  } }, h("div", { className: "sheet-body todo-editor-body" }, h("p", { className: "muted small" }, t("museIdentityAuthority")),
    label(t("museAgentName"), name), documentAvailable ? h("div", { className: "stack" }, h("span", { className: "label" }, t("identityDocumentDescription")), documentButton) : null,
    h("div", { className: "muse-avatar-controls" }, preview, h("div", { className: "stack" }, label(t("museAvatarOriginal"), selection),
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-avatar-reset", onclick: () => { avatarTouched = true; drawChoices(null); } }, t("museAvatarReset")))),
    label(t("museAvatarSearch"), query), h("div", { className: "personal-detail-actions" },
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-avatar-search-submit", onclick: () => void loadImages() }, t("museSearch")),
      more, h("button", { type: "button", className: "button secondary", "data-testid": "muse-avatar-upload-button", onclick: () => upload.click() }, t("museAvatarUpload"))),
    upload, h("p", { className: "muted small" }, t("museAvatarScope"))), feedback, progress,
    h("div", { className: "personal-form-actions" },
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-identity-cancel", onclick: () => void view.attempt() }, t("cancel")),
      h("button", { type: "submit", className: "button primary", "data-testid": "muse-identity-save" }, t("save"))));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("museEditIdentity")),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "muse-identity-close", onclick: () => void view.attempt() }, icon("close"))), form);
  void loadImages().then(() => { if (view.open()) (avatarFocus ? selection : name).focus(); });
}
function openSoul(source: SoulSnapshot, host: MuseHost, guarded: boolean) {
  placeToasts().querySelectorAll(".toast.info").forEach(element => element.remove());
  const epoch = getContentEpoch();
  let current = source, working = false;
  const text = h("textarea", { className: "field review-memory-input", rows: 14, maxlength: 8_000, readonly: true,
    "aria-label": "SOUL.md", "data-testid": "muse-soul-input", placeholder: t("museSoulMissingBody") });
  const show = (value: string) => guarded ? showOriginal(text, value) : (text.value = value);
  let baseline = show(source.text ?? "");
  const status = h("p", { className: "muted small", "data-testid": "muse-soul-status" });
  const revision = h("code", { className: "muse-source-revision", "data-testid": "muse-soul-revision" });
  const draw = () => {
    text.placeholder = t(current.exists ? "museSoulEmpty" : "museSoulMissingBody");
    status.textContent = t(current.exists ? "museSoulOriginal" : "museSoulMissingBody"); revision.textContent = current.revision;
  };
  draw();
  const changed = () => text.value !== baseline;
  const beforeUnload = (event: BeforeUnloadEvent) => { if (working || changed()) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", beforeUnload);
  const view = sheet({ testID: "muse-soul-editor", className: guarded ? "todo-editor-sheet identity-original" : "todo-editor-sheet", label: "SOUL.md",
    onClose: () => { window.removeEventListener("beforeunload", beforeUnload); refreshMuseAgent(); },
    canClose: async () => !working && (!changed() || await ask({ title: t("discardChanges"), message: t("formCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "muse-soul-error" });
  const feedback = h("div", { className: "personal-form-feedback", hidden: true }, error);
  const progressLabel = h("span");
  const progress = h("p", { className: "dialog-progress muse-editor-progress", role: "status", hidden: true, "data-testid": "muse-soul-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const lock = (value: boolean, message: StringKey = "personalLoading") => {
    working = value; view.dialog.setAttribute("aria-busy", String(value)); progress.hidden = !value; progressLabel.textContent = t(message);
    view.dialog.querySelectorAll<HTMLTextAreaElement | HTMLButtonElement>("textarea,button").forEach(control => { control.disabled = value; });
  };
  const edit = h("button", { type: "button", className: "button secondary", "data-testid": "muse-soul-edit", onclick: () => {
    text.readOnly = false; edit.hidden = true; save.hidden = false; text.focus();
  } }, t("edit"));
  const reload = h("button", { type: "button", className: "button secondary", "data-testid": "muse-soul-reload", onclick: async () => {
    if (working || changed() && await ask({ title: guarded ? t("documentReloadTitle", { name: "SOUL.md" }) : t("todoReloadTitle"),
      message: t("museSoulReloadBody"), confirm: t("todoReload") }) !== "confirm") return;
    lock(true);
    try {
      const latest = await readGuidance(host, guarded, true);
      if (guarded && (!view.open() || epoch !== getContentEpoch())) throw new Error(t("documentWorkspaceChanged"));
      current = latest;
      baseline = show(current.text ?? ""); draw(); error.hidden = true; feedback.hidden = true;
      if (guarded) { text.readOnly = true; edit.hidden = false; save.hidden = true; }
    } catch (failure) { error.textContent = describe(failure); error.hidden = false; feedback.hidden = false; }
    finally { lock(false); }
  } }, t("todoReload"));
  const save = h("button", { type: "submit", className: "button primary", hidden: true, "data-testid": "muse-soul-save" }, t("save"));
  const form = h("form", { className: "todo-editor-form", onsubmit: async (event: Event) => {
    event.preventDefault(); if (working || text.readOnly) return;
    if (guarded && !changed()) { view.close(); return; }
    const draft = guarded ? originalLineEndings(current.text, text.value) : text.value;
    if (guarded && !draft.trim() && await ask({ title: t("museClearSoul"), confirm: t("documentClear"), destructive: true }) !== "confirm") return;
    if (guarded && (!view.open() || epoch !== getContentEpoch())) {
      error.textContent = t("documentWorkspaceChanged"); error.hidden = false; feedback.hidden = false; return;
    }
    lock(true, "personalSaving"); error.hidden = true; feedback.hidden = true;
    const finish = (saved: SoulSnapshot, verified = false) => { current = saved; baseline = draft; view.close(); toast(t(verified ? "museVerifiedSave" : "saved")); };
    try {
      const saved = validSoul(await api<SoulSnapshot>("/api/identity/soul", { method: "PUT", json: { expectedSourceRevision: current.revision, text: draft } }));
      if (saved.text !== draft || !saved.exists || guarded && (!await originalMatches(draft, saved.revision) ||
        epoch !== getContentEpoch() || !view.open())) throw new Error(t("personalDataInvalid"));
      finish(saved);
    } catch (failure) {
      if (unknownSave(failure)) {
        try {
          const saved = await readGuidance(host, guarded, true);
          if (saved.exists && saved.text === draft && (guarded ? epoch === getContentEpoch() && view.open() : await originalMatches(draft, saved.revision))) {
            finish(saved, true); return;
          }
        } catch {}
      }
      error.textContent = unknownSave(failure) ? t("museSoulSaveUnknown") : failure instanceof APIError && failure.status === 409 ? t("museSoulConflict") : describe(failure);
      error.hidden = false; feedback.hidden = false;
    } finally { lock(false); }
  } }, h("div", { className: "sheet-body todo-editor-body" }, h("p", { className: "muted small" }, t("museSoulAuthority")), status, revision, text), feedback, progress,
    h("div", { className: "personal-form-actions" },
      h("button", { type: "button", className: "button secondary", "data-testid": "muse-soul-close", onclick: () => void view.attempt() }, t("close")), reload, edit, save));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, "SOUL.md"),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "muse-soul-dismiss", onclick: () => void view.attempt() }, icon("close"))), form);
  text.focus();
}
const decisions: Record<ApprovalReceipt["decision"], StringKey> = { approved: "museDecisionApproved", alwaysApproved: "museDecisionAlways",
  allowedByPolicy: "museDecisionPolicy", denied: "museDecisionDenied", cancelled: "museDecisionCancelled", blockedByPolicy: "museDecisionBlocked" };
/** As the card said it. */
const decisionOf = (row: ApprovalReceipt) => t(plainAnswers() && row.decision === "alwaysApproved" ? "answeredKind" : decisions[row.decision]);
const scopes: Record<ApprovalReceipt["scope"], StringKey> = { action: "museScopeAction", source: "museScopeSource", default: "museScopeDefault", fallback: "museScopeFallback",
  once: "museScopeOnce", task: "museScopeTask" };
function validReceipt(row: ApprovalReceipt) {
  if (!row || typeof row.id !== "string" || !/^[a-f0-9-]{36}$/i.test(row.id) || !Object.hasOwn(decisions, row.decision) || !Object.hasOwn(scopes, row.scope)
    || typeof row.label !== "string" || !row.label.length || typeof row.action !== "string" || !row.action.length
    || typeof row.recordedAt !== "string" || !Number.isFinite(Date.parse(row.recordedAt)) || !["conversation", "page"].includes(row.origin)
    || row.conversationId !== null && (!Number.isSafeInteger(row.conversationId) || row.conversationId < 0)) throw new Error(t("personalDataInvalid"));
  if (row.source !== null) {
    try { const url = new URL(row.source); if (!["http:", "https:"].includes(url.protocol) || url.origin !== row.source) throw new Error(); }
    catch { throw new Error(t("personalDataInvalid")); }
  }
  return row;
}
function receiptContext(row: ApprovalReceipt, host: MuseHost) {
  if (row.origin === "page") return t("museHistoryPage");
  if (row.conversationId === host.mainID()) return t("museMainChat");
  return host.conversations().find(chat => chat.id === row.conversationId)?.title || t("museHistoryChatMissing");
}
function receiptDetail(row: ApprovalReceipt, host: MuseHost) {
  const view = sheet({ testID: "muse-history-detail", label: t("museHistoryDecision"), onClose: refreshMuseAgent });
  const field = (label: string, value: string, id: string) => [h("dt", {}, label), h("dd", { "data-testid": id }, value)];
  const chatGrant = row.origin === "conversation" && row.scope === "task" && (row.action === "ox.code.run" && row.label === "Run a command in a shared folder · this chat" || row.action === "ox.computer.act" && row.label.endsWith(" · this chat"))
    && (row.decision === "approved" || row.decision === "allowedByPolicy");
  const link = row.origin === "conversation" && row.conversationId !== null && host.conversations().some(chat => chat.id === row.conversationId)
    ? h("button", { type: "button", className: "button secondary", "data-testid": "muse-receipt-chat", onclick: () => { view.close(); host.openChat(row.conversationId!); } },
      icon("chat", 16), t("museHistoryOpenChat")) : null;
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("museHistoryDecision")),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "muse-history-detail-close", onclick: view.close }, icon("close"))),
  h("div", { className: "sheet-body" }, h("h3", {}, hostText(row.label)), h("dl", { className: "muse-receipt-fields" },
    ...field(t("museHistoryDecision"), decisionOf(row), "muse-receipt-decision"),
    ...field(t("museHistoryTime"), when(row.recordedAt), "muse-receipt-time"),
    ...field(t("museHistoryAction"), row.action, "muse-receipt-action"),
    ...field(t("museHistorySource"), row.source ?? t("builtIntoOx"), "muse-receipt-source"),
    ...field(t("museHistoryScope"), t(chatGrant ? "museScopeChat" : scopes[row.scope]), "muse-receipt-scope"),
    ...field(t("museHistoryContext"), receiptContext(row, host), "muse-receipt-context")),
    h("p", { className: "muted small", "data-testid": "muse-receipt-note" }, t("museHistoryDecisionNote")), link));
}
type Allowed = { action: string; app?: string; place?: string };
/** Decision 0303: what no longer asks because the person said so on a card, with a way to take it back. */
async function renderAllowed(section: HTMLElement, active: () => boolean) {
  const { allowed } = await api<{ allowed: Allowed[] }>("/api/approvals/allowed").catch(error => { if (error instanceof APIError && error.status === 404) return { allowed: [] }; throw error; });
  if (!active()) return;
  if (!Array.isArray(allowed) || !allowed.length) { section.remove(); return; }
  const focused = section.contains(document.activeElement);
  section.hidden = false;
  section.replaceChildren(h("h3", { className: "muse-section-heading muse-history-title" }, t("allowedTitle")), ...allowed.map(item => {
    const what = whatIsAllowed({ action: item.action, app: item.app ?? item.action, ...item.place ? { place: item.place } : {} });
    return h("div", { className: "muse-allowed-row", "data-testid": "muse-allowed-row" }, icon("shieldCheck", 18), h("strong", {}, what),
      h("button", { type: "button", className: "button secondary small", "data-testid": "muse-allowed-back", "aria-label": t("takeBackNamed", { what }), onclick: (event: Event) => {
        const button = event.currentTarget as HTMLButtonElement; button.disabled = true;
        void takeBack(item.action).then(() => { if (active()) void renderAllowed(section, active).catch(failed); }, error => { button.disabled = false; failed(error); });
      } }, t("takeBack")));
  }), h("p", { className: "muse-panel-note" }, t("allowedStill")));
  if (focused) section.querySelector<HTMLButtonElement>("button")?.focus();
}
async function renderHistory(body: HTMLElement, host: MuseHost, active: () => boolean) {
  const standing = h("section", { className: "muse-allowed", "data-testid": "muse-allowed", hidden: true });
  const list = h("div", { className: "muse-history-list", "data-testid": "muse-history-list" });
  const status = h("div", { className: "muse-history-status", "aria-live": "polite" });
  const pageStatus = h("div", { className: "muse-history-status", "aria-live": "polite", "data-testid": "muse-history-page-status" });
  const continuation = h("div", { className: "muse-history-continuation" });
  let rows: ApprovalReceipt[] = [], cursor: string | null = null, total = 0, request = 0, loading = false;
  void renderAllowed(standing, active).catch(() => standing.remove());
  body.replaceChildren(standing, h("h3", { className: "muse-section-heading muse-history-title" }, t("museApprovalsHistory")), status, list, pageStatus, continuation,
    h("p", { className: "muse-panel-note muse-history-note" }, t("museHistoryDecisionNote")));
  const draw = () => {
    list.replaceChildren(...rows.map(row => h("button", { type: "button", className: `muse-history-row ${row.decision}`,
      "data-testid": `muse-receipt-${row.id}`, "data-decision": row.decision, onclick: () => receiptDetail(row, host) }, icon("shield", 18),
      h("span", {}, h("strong", {}, hostText(row.label)), h("small", {}, decisionOf(row), " · ",
        h("time", { datetime: row.recordedAt, title: when(row.recordedAt) }, relativeTime(Date.parse(row.recordedAt)))),
      h("small", { className: "muse-history-context" }, [receiptContext(row, host), row.source].filter(Boolean).join(" · "))), icon("chevron", 14))));
    if (!rows.length && !loading) list.append(h("p", { className: "muse-panel-note", "data-testid": "muse-history-empty" }, t("museHistoryEmpty")));
    continuation.replaceChildren(...(cursor ? [h("button", { type: "button", className: "button secondary", disabled: loading, "data-testid": "muse-history-more",
      onclick: () => void load(true) }, t("libraryLoadMore", { count: rows.length, total }))] : []));
  };
  const load = async (append = false) => {
    if (!active()) return;
    const focused = body.contains(document.activeElement), restore = keepFocus(body), feedback = append ? pageStatus : status;
    const version = ++request; loading = true;
    status.replaceChildren(); pageStatus.replaceChildren();
    feedback.replaceChildren(h("div", { className: "muse-panel-loading", role: "status", "data-testid": "muse-history-loading" }, h("span", { className: "spinner" }), t("personalLoading")));
    draw();
    try {
      const result = await api<{ available: boolean; records: ApprovalReceipt[]; total: number; nextCursor: string | null }>(
        `/api/approvals/history?${new URLSearchParams({ all: "1", limit: "30", ...(append && cursor ? { cursor } : {}) })}`, { signal: AbortSignal.timeout(10_000) });
      if (result.available !== true || !Array.isArray(result.records) || !Number.isSafeInteger(result.total) || result.total < result.records.length
        || result.nextCursor !== null && typeof result.nextCursor !== "string") throw new Error(t("personalDataInvalid"));
      result.records.forEach(validReceipt);
      if (!active() || version !== request) return;
      rows = append ? [...new Map([...rows, ...result.records].map(row => [row.id, row])).values()] : result.records;
      cursor = result.nextCursor; total = result.total; feedback.replaceChildren();
    } catch (error) {
      if (!active() || version !== request) return;
      if (!append) { rows = []; cursor = null; }
      feedback.replaceChildren(h("p", { className: "form-error", role: "alert", "data-testid": "muse-history-error" }, describe(error)),
        h("button", { type: "button", className: "button secondary", "data-testid": "muse-history-retry", onclick: () => void load(append && !(error instanceof APIError && error.status === 409)) }, t("museRetry")));
    } finally {
      if (active() && version === request) {
        loading = false; draw();
        if (feedback.querySelector('[role="alert"]')) {
          list.querySelector('[data-testid="muse-history-empty"]')?.remove();
          if (append) feedback.scrollIntoView({ block: "nearest" });
        }
        if (focused && document.activeElement === document.body) restore();
      }
    }
  };
  await load();
}

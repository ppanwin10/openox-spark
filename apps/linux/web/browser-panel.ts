import { h, icon } from "./dom";
import { api } from "./client";
import { t } from "./i18n";
import { openViewer } from "./viewer";

type PageState = { id: string; owner: string; label: string; conversationId: number | null; url: string; title: string };
type PanelView = { busy: boolean; pendingPrompt?: unknown | null; blocks?: { kind: Record<string, unknown> }[] };
const collapsedKey = "ox.browserPanel.collapsed";
const siteOf = (url: string) => { try { return new URL(url).host; } catch { return ""; } };

export interface BrowserPanel { update(view: PanelView | null): void; refresh(): void; dispose(): void }
type Placement = { variant: "aside"; main: HTMLElement; header: HTMLElement } | { variant: "column"; container: HTMLElement };

/** pill: Muse's floating "Browser · Working" pill at the top of the chat, with Stop task while the assistant works. */
export function mountBrowserPanel(main: HTMLElement, header: HTMLElement, conversationId: number, onPages?: (count: number) => void, pill?: { stop(): void; open?(page: string): void }): BrowserPanel {
  return mountBrowserView({ variant: "aside", main, header }, conversationId, onPages, pill);
}

export function mountComputerView(container: HTMLElement, conversationId: number | null): BrowserPanel {
  if (conversationId === null) {
    container.replaceChildren(idleScreen());
    return { update() {}, refresh() {}, dispose() {} };
  }
  return mountBrowserView({ variant: "column", container }, conversationId);
}

function mountBrowserView(placement: Placement, conversationId: number, onPages?: (count: number) => void, pill?: { stop(): void; open?(page: string): void }): BrowserPanel {
  const column = placement.variant === "column", main = placement.variant === "aside" ? placement.main : undefined, header = placement.variant === "aside" ? placement.header : undefined;
  let pages: PageState[] = [], selected: string | undefined, events: EventSource | undefined, streaming: string | undefined, disposed = false;
  let handoff = false, busy = false, collapsed = !column && localStorage.getItem(collapsedKey) === "1";
  const image = h("img", { className: "browser-panel-image", alt: "", draggable: "false", "data-testid": "browser-panel-image" }) as HTMLImageElement;
  const site = h("span", { className: "browser-panel-site", "data-testid": "browser-panel-site" });
  const status = h("span", { className: "browser-panel-status", "data-testid": "browser-panel-status" });
  const tabs = h("div", { className: "browser-panel-tabs" });
  const takeover = h("button", { type: "button", className: "button secondary small", "data-testid": "browser-panel-takeover", onclick: () => open() }) as HTMLButtonElement;
  const toggle = h("button", { type: "button", className: "icon-button browser-panel-toggle", "data-testid": "browser-panel-toggle", onclick: () => setCollapsed(!collapsed) }) as HTMLButtonElement;
  const stopTask = h("button", { type: "button", className: "button small browser-panel-stop", hidden: true, "data-testid": "browser-panel-stop", onclick: () => pill?.stop() }, t("browserStopTask")) as HTMLButtonElement;
  const stage = h("button", { type: "button", className: "browser-panel-stage", "aria-label": t("browserPanelOpen"), onclick: () => open() }, image);
  const idle = idleScreen(); idle.hidden = true;
  const root = h(column ? "section" : "aside", { className: "browser-panel", "data-testid": "browser-panel", "data-variant": placement.variant, "aria-label": t("browserPanelTitle"), hidden: !column },
    h("div", { className: "browser-panel-head" }, icon(column ? "monitor" : "globe", 16), h("div", { className: "browser-panel-heading" }, h("strong", {}, t(pill ? "browserPill" : "computerTitle")), site), status, column ? null : toggle),
    tabs, stage, h("div", { className: "browser-panel-actions" }, pill ? stopTask : null, takeover), idle);
  if (pill) {
    root.dataset.pill = ""; stage.setAttribute("aria-label", t("browserPanelOpen"));
    // The title opens the live view too; the thumbnail stays the keyboard/screen-reader control.
    root.querySelector<HTMLElement>(".browser-panel-head")!.addEventListener("click", () => open());
  }
  if (placement.variant === "aside") placement.header.after(root); else placement.container.replaceChildren(root);

  function open() {
    // The page that this chat waits on, not one that work beside it does (decision 0307).
    const card = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="pending-page"] [data-testid="open-handoff-page"]')].filter(button => !button.closest('[data-testid="background-card"]')).at(-1);
    if (handoff && card) card.click();
    else if (selected && pill?.open) pill.open(selected);
    else if (selected) openViewer(selected);
  }
  function setCollapsed(value: boolean) {
    collapsed = value;
    try { localStorage.setItem(collapsedKey, value ? "1" : "0"); } catch {}
    render();
  }
  function stream() {
    const viewerOpen = !!document.querySelector('[data-testid="viewer-stage"]');
    const target = !disposed && !collapsed && !viewerOpen && !root.hidden && root.isConnected && root.offsetParent !== null ? selected : undefined;
    if (target === streaming) return;
    events?.close(); events = undefined; streaming = target;
    if (!target) return;
    // The computer view shows a desktop screen; other views watch without resizing the assistant's page.
    const source = new EventSource(`/api/pages/${encodeURIComponent(target)}/stream${column ? "?width=1280&height=800" : ""}`);
    events = source;
    source.addEventListener("frame", event => {
      if (events !== source) return;
      image.src = `data:image/jpeg;base64,${(JSON.parse((event as MessageEvent).data) as { data: string }).data}`;
    });
    source.onerror = () => { source.close(); if (events === source) { events = undefined; streaming = undefined; setTimeout(stream, 1_500); } };
  }
  function render() {
    const page = pages.find(item => item.id === selected);
    if (column) {
      idle.hidden = !!page;
      placement.container.toggleAttribute("data-live", !!page);
      for (const part of [stage, takeover.parentElement!, status, site]) (part as HTMLElement).hidden = !page;
    } else root.hidden = !page || !!pill && !busy && !handoff;
    // The pill only shows while the assistant works or waits for the user; once the task is done it goes away (the owner, 2026-11-30).
    const shown = column || !root.hidden;
    main?.toggleAttribute("data-browser", !!page && shown);
    main?.toggleAttribute("data-browser-collapsed", !!page && shown && collapsed);
    root.toggleAttribute("data-collapsed", collapsed);
    if (header) root.style.setProperty("--browser-panel-top", `${header.offsetHeight}px`);
    if (page) {
      site.textContent = siteOf(page.url) || page.title;
      status.textContent = pill ? t(handoff ? "browserPillTurn" : busy ? "browserPillWorking" : "browserPillIdle") : t(handoff ? "browserPanelYourTurn" : busy ? "browserPanelWorking" : "browserPanelIdle");
      root.dataset.state = handoff ? "handoff" : busy ? "working" : "idle";
      takeover.textContent = t(handoff ? "browserPanelTakeOver" : "browserPanelOpen");
      takeover.className = `button ${handoff ? "primary" : "secondary"} small`;
      // The pill opens the live view from its thumbnail; while the assistant works it offers Stop task instead of Open.
      stopTask.hidden = !pill || !busy || handoff;
      takeover.hidden = !!pill && busy && !handoff;
      toggle.replaceChildren(icon(collapsed ? "chevron" : "close", 16));
      toggle.setAttribute("aria-label", t(collapsed ? "browserPanelShow" : "browserPanelHide"));
      tabs.hidden = pages.length < 2;
      tabs.replaceChildren(...pages.map(item => h("button", { type: "button", className: `viewer-tab${item.id === selected ? " active" : ""}`,
        onclick: () => { selected = item.id; render(); } }, siteOf(item.url) || item.label)));
    }
    stream();
  }
  async function refresh() {
    try {
      const result = await api<{ pages: PageState[] }>(`/api/pages?conversation=${conversationId}`);
      if (disposed) return;
      pages = result.pages.filter(page => page.conversationId === conversationId && page.owner.startsWith(`browser:${conversationId}`))
        .sort((a, b) => Number(a.owner.includes("#")) - Number(b.owner.includes("#")));
      if (!pages.some(page => page.id === selected)) selected = pages[0]?.id;
    } catch { if (disposed) return; pages = []; selected = undefined; }
    onPages?.(pages.length);
    render();
  }
  const poll = setInterval(() => stream(), 1_000);
  void refresh();
  return {
    update(view) {
      const started = !busy && !!view?.busy;
      busy = !!view?.busy;
      if (started && pill) void refresh();
      handoff = !!view?.pendingPrompt && !!view.blocks?.some(block => block.kind.promptKind === "page" && block.kind.page !== "desktop" && block.kind.promptId === (view.pendingPrompt as { id?: string }).id);
      if (!root.hidden || column || pill) render();
    },
    refresh: () => void refresh(),
    dispose() {
      disposed = true; clearInterval(poll); events?.close(); events = undefined;
      root.remove(); main?.removeAttribute("data-browser"); main?.removeAttribute("data-browser-collapsed");
    },
  };
}

function idleScreen() {
  return h("div", { className: "computer-idle", "data-testid": "computer-idle" }, icon("monitor", 28), h("strong", {}, t("browserPanelIdle")), h("span", {}, t("computerIdle")));
}

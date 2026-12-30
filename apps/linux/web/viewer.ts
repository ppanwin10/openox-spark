import { api, APIError, failed } from "./client";
import { h, icon, type IconName } from "./dom";
import { t } from "./i18n";
import { host, type Handoff } from "./prompts";
import { bindPointer, framePoint, type Gesture, type MouseInput } from "./stage-input";

type PageState = { id: string; owner: string; label: string; conversationId: number | null; url: string; title: string; viewport: { width: number; height: number };
  /** Decision 0307: work beside that chat has it open. It is there for as long as that goes on, and the chat's Stop isn't for it. */ beside?: true };
type Input = { type: "tap"; x: number; y: number } | { type: "scroll"; x: number; y: number; deltaX: number; deltaY: number } | { type: "text"; text: string }
  | MouseInput | { type: "key"; key: string } | { type: "back" } | { type: "forward" } | { type: "reload" } | { type: "touch"; events: Gesture[] } | { type: "navigate"; url: string };
const coarse = matchMedia("(pointer: coarse)"), gestureLimit = 200;

const specialKeys = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End", "PageUp", "PageDown", "Space"]);
let openIDs = new Set<string>();
let current: Viewer | undefined;

export async function refreshOpenPages() {
  try { openIDs = new Set((await api<{ pages: PageState[] }>("/api/pages")).pages.map(page => page.id)); } catch {}
}
export const isPageOpen = (id: string) => openIDs.has(id);
export function pagesChanged() { void current?.refresh(); }
/** Rich pages: Muse's browser view. control = the owner drives it (address bar, ✓); otherwise watch the agent's browser until Take over. */
export type MuseViewer = { control: boolean; checked?: boolean; agentName(): string; avatar(): string; busy(conversationId: number): boolean; stop(conversationId: number): void };
type ViewerOptions = { address?: boolean; muse?: MuseViewer };
export function openViewer(id: string, handoff?: Handoff, container?: HTMLElement, focusPage = true, options: ViewerOptions = {}) {
  const replacing = !!current;
  current?.close(false);
  current = new Viewer(id, handoff, container, focusPage, replacing && !!(history.state as { oxViewer?: string } | null)?.oxViewer, options);
  return current;
}
export const viewerOpenIn = (container: HTMLElement) => !!current && current.within(container);
export function closeViewerIn(container: HTMLElement) { if (current?.within(container)) current.close(); }
export function retireViewerHandoff(conversationId: number) { current?.retireHandoff(conversationId); }

class Viewer {
  private id: string;
  private handoff?: Handoff;
  private root: HTMLElement;
  private stage: HTMLElement;
  private image: HTMLImageElement;
  private status: HTMLElement;
  private heading: HTMLElement;
  private tabs: HTMLElement;
  private keys: HTMLFormElement;
  private events?: EventSource;
  private frame = { width: 0, height: 0 };
  private outbox: Input[] = [];
  private pumping = false;
  private typed = "";
  private typing?: ReturnType<typeof setTimeout>;
  private resizing?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private gone = false;
  private closed = false;
  private visit = 0;
  private finishing = false;
  private pushed = false;
  private previousFocus: Element | null;
  private onPop = () => this.close(false);
  private onResize = () => { clearTimeout(this.resizing); this.resizing = setTimeout(() => this.connect(), 300); };
  private onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && document.activeElement !== this.stage) { event.preventDefault(); this.close(); } };

  private muse?: MuseViewer;
  private watching = false;
  private readOnly?: boolean;
  private conversationId: number | null = null;
  private beside = false;
  private site = "";
  private tick?: ReturnType<typeof setInterval>;
  constructor(id: string, handoff?: Handoff, container: HTMLElement = document.body, focusPage = true, replace = false, options: ViewerOptions = {}) {
    this.id = id;
    this.handoff = handoff;
    this.previousFocus = document.activeElement;
    this.image = h("img", { className: "viewer-frame", alt: "", draggable: "false" });
    this.status = h("div", { className: "viewer-status", role: "status", "data-testid": "viewer-status" }, h("span", { className: "spinner", "aria-hidden": "true" }), t("connectingPage"));
    this.stage = h("div", { className: "viewer-stage", tabindex: 0, "aria-label": t("livePage"), "data-testid": "viewer-stage" }, this.image, this.status);
    this.heading = h("div", { className: "viewer-heading" }, h("div", { className: "viewer-title" }, t("livePage")), h("div", { className: "viewer-host" }));
    this.tabs = h("nav", { className: "viewer-tabs", hidden: true });
    const text = h("input", { className: "field", placeholder: t("typeHere"), "aria-label": t("typeHere"), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "viewer-text" });
    this.keys = h("form", { className: "viewer-keys", hidden: true, onsubmit: (event: Event) => {
      event.preventDefault();
      if (text.value) { this.send({ type: "text", text: text.value }); text.value = ""; }
    } }, text,
      h("button", { type: "submit", className: "button primary small", "data-testid": "viewer-send-text" }, t("sendText")),
      h("button", { type: "button", className: "icon-button", "aria-label": t("enterKey"), title: t("enterKey"), onclick: () => this.send({ type: "key", key: "Enter" }) }, icon("enter", 18)),
      h("button", { type: "button", className: "icon-button", "aria-label": t("eraseKey"), title: t("eraseKey"), onclick: () => this.send({ type: "key", key: "Backspace" }) }, icon("erase", 18)));
    const action = (name: "back" | "forward" | "reload", iconName: "back" | "forward" | "reload", label: string) =>
      h("button", { type: "button", className: "icon-button", "aria-label": label, title: label, "data-testid": `viewer-${name}`, onclick: () => this.send({ type: name }) }, icon(iconName, 18));
    if (options.muse && !handoff) {
      const muse = this.muse = options.muse;
      this.watching = !muse.control;
      const compact = muse.checked && matchMedia("(max-width: 479px)").matches;
      const address = h("input", { className: "muse-viewer-address", type: "text", inputmode: "url",
        placeholder: t(compact ? innerWidth < 356 ? "museSearch" : "browserAddressShort" : "browserAddress"), "aria-label": t("browserAddress"),
        autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "viewer-address-input" }) as HTMLInputElement;
      const go = (event: Event) => {
        event.preventDefault();
        const value = address.value.trim();
        if (!value) return;
        this.send({ type: "navigate", url: /^https?:\/\//i.test(value) ? value : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(value) ? `https://${value}` : `https://duckduckgo.com/?q=${encodeURIComponent(value)}` });
        address.blur();
      };
      const round = (name: IconName, label: string, testID: string, run: () => void) => h("button", { type: "button", className: "muse-viewer-round", "aria-label": label, title: label, "data-testid": testID, onclick: run }, icon(name, 22));
      const flat = (name: "back" | "forward" | "reload", iconName: IconName, label: string) => h("button", { type: "button", className: "muse-viewer-flat", "aria-label": label, title: label, "data-testid": `viewer-${name}`, onclick: () => this.send({ type: name }) }, icon(iconName, 22));
      const takeOver = h("button", { type: "button", className: "muse-viewer-takeover", "data-testid": "viewer-take-over", onclick: () => this.setControl(true) }, t("viewerTakeOver"));
      this.root = h("div", { className: "viewer muse-viewer", role: "dialog", "aria-modal": "true", "aria-label": t("livePage"), "data-testid": "page-viewer", "data-checked": muse.checked ? "" : null, "data-mode": muse.control ? "control" : "watch" },
        h("div", { className: "viewer-sheet" },
          h("header", { className: "muse-viewer-bar" },
            round("close", t("closePage"), "viewer-close", () => this.close()),
            this.heading,
            h("span", { className: "muse-viewer-end" }, round("check", t("done"), "viewer-done-control", () => this.close()))),
          h("form", { className: "muse-viewer-nav", "data-testid": "viewer-address", onsubmit: go }, flat("back", "back", t("pageBack")), flat("forward", "forward", t("pageForward")), address,
            flat("reload", "reload", t("pageReload")),
            h("button", { type: "button", className: "muse-viewer-flat", "aria-label": t("keyboard"), title: t("keyboard"), "data-testid": "viewer-keyboard", onclick: () => { this.keys.hidden = !this.keys.hidden; if (!this.keys.hidden) text.focus(); } }, icon("keyboard", 22))),
          this.tabs,
          h("div", { className: "muse-viewer-body" }, this.stage,
            h("div", { className: "muse-viewer-banner", "data-testid": "viewer-banner" }, h("img", { src: muse.avatar(), alt: "", width: 44, height: 44 }), h("span", { "data-testid": "viewer-banner-text" }), takeOver)),
          this.keys,
          h("button", { type: "button", className: "muse-viewer-stop", hidden: true, "data-testid": "viewer-stop", onclick: () => { if (this.conversationId !== null) muse.stop(this.conversationId); } }, t("browserStopTask"))));
      this.tick = setInterval(() => this.museState(), 2_000);
    } else
    this.root = h("div", { className: "viewer", role: "dialog", "aria-modal": "true", "aria-label": t("livePage"), "data-testid": "page-viewer" },
      h("div", { className: "viewer-sheet" },
        h("header", { className: "viewer-bar" },
          h("button", { type: "button", className: "icon-button", "aria-label": t("closePage"), title: t("closePage"), "data-testid": "viewer-close", onclick: () => this.close() }, icon("close", 18)),
          this.heading,
          h("div", { className: "viewer-actions" }, action("back", "back", t("pageBack")), action("forward", "forward", t("pageForward")), action("reload", "reload", t("pageReload")),
            h("button", { type: "button", className: "icon-button", "aria-label": t("keyboard"), title: t("keyboard"), "data-testid": "viewer-keyboard", onclick: () => {
              this.keys.hidden = !this.keys.hidden;
              if (!this.keys.hidden) text.focus();
            } }, icon("keyboard", 18)))),
        // Browsers tab: the owner can type an address into the agent's browser.
        options.address ? h("form", { className: "viewer-address", "data-testid": "viewer-address", onsubmit: (event: Event) => {
          event.preventDefault();
          const field = (event.currentTarget as HTMLFormElement).querySelector("input")!, value = field.value.trim();
          if (!value) return;
          const url = /^https?:\/\//i.test(value) ? value : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(value) ? `https://${value}` : `https://duckduckgo.com/?q=${encodeURIComponent(value)}`;
          this.send({ type: "navigate", url }); field.blur();
        } }, h("input", { className: "field", type: "text", inputmode: "url", placeholder: t("browserAddress"), "aria-label": t("browserAddress"), autocomplete: "off", autocapitalize: "off", spellcheck: "false", "data-testid": "viewer-address-input" })) : null,
        this.tabs, this.stage, this.keys,
        handoff ? h("div", { className: "viewer-handoff", "data-testid": "viewer-handoff" },
          h("div", { className: "viewer-handoff-text" }, h("div", { className: "label" }, t("waitingForYou")), h("p", {}, handoff.body)),
          h("button", { type: "button", className: "button primary", "data-testid": "viewer-done", onclick: () => void this.finish() }, handoff.done === "Done" ? t("done") : handoff.done)) : null));
    this.bindInput();
    if (this.muse) this.museState();
    container.append(this.root);
    document.body.classList.add("viewer-open");
    if (replace) history.replaceState({ oxViewer: id }, "", location.href); else history.pushState({ oxViewer: id }, "", location.href);
    this.pushed = true;
    window.addEventListener("popstate", this.onPop);
    window.addEventListener("resize", this.onResize);
    document.addEventListener("keydown", this.onKey);
    if (focusPage) this.stage.focus({ preventScroll: true });
    else this.root.querySelector<HTMLElement>("[data-testid=viewer-close]")?.focus({ preventScroll: true });
    void this.refresh();
    if (!this.muse?.checked) requestAnimationFrame(() => this.connect());
  }

  within(container: HTMLElement) { return !this.closed && container.contains(this.root); }

  retireHandoff(conversationId: number) {
    if (this.handoff?.conversationId !== conversationId) return;
    this.handoff = undefined;
    this.root.querySelector('[data-testid="viewer-handoff"]')?.replaceChildren(h("p", { role: "status" }, t("viewerRequestUnavailable")));
  }

  async refresh() {
    if (this.closed || this.gone) return;
    const id = this.id, visit = this.visit, checked = this.muse?.checked;
    try {
      const { page, related } = await api<{ page: PageState; related: PageState[] }>(`/api/pages/${encodeURIComponent(id)}`);
      if (this.closed || this.gone || this.id !== id || this.visit !== visit) return;
      if (checked) {
        if (page.id !== id) { this.markGone(); return; }
        this.readOnly = page.owner.endsWith("#reading");
        if (this.readOnly) this.setControl(false);
      }
      this.conversationId = page.conversationId ?? null; this.beside = page.beside === true; this.site = host(page.url);
      if (this.muse) this.museState();
      else this.heading.replaceChildren(h("div", { className: "viewer-title" }, page.title || page.label), h("div", { className: "viewer-host" }, host(page.url)));
      const focused = checked && this.tabs.contains(document.activeElement) ? document.activeElement?.getAttribute("data-page") : null;
      this.tabs.hidden = related.length < 2;
      this.tabs.replaceChildren(...related.map(item => {
        const label = (checked ? item.title.trim() : item.title) || host(item.url) || item.label;
        return h("button", { type: "button", className: `viewer-tab${item.id === id ? " active" : ""}`,
          ...(checked ? { "data-page": item.id, title: label,
            "aria-description": item.owner.endsWith("#reading") ? t("spReadOnly") : null } : {}),
          onclick: () => { if (item.id !== this.id) this.switchTo(item.id); } }, label);
      }));
      if (checked) {
        this.selectTab(focused);
        if (!this.events) this.connect();
      }
    } catch (error) {
      if (this.closed || this.gone || this.visit !== visit || this.id !== id) return;
      if (error instanceof APIError && error.status === 404) this.markGone();
      else if (checked) this.markGone(t("pageUnavailable"));
    }
  }

  private selectTab(focused?: string | null) {
    if (this.tabs.hidden) {
      if (focused) this.root.querySelector<HTMLElement>("[data-testid=viewer-close]")?.focus({ preventScroll: true });
      return;
    }
    for (const button of this.tabs.querySelectorAll("button")) {
      const active = button.dataset.page === this.id;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
      if (button.dataset.page === focused) button.focus({ preventScroll: true });
      if (button.dataset.page === (focused ?? this.id)) button.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  private releasePage() {
    this.visit++;
    this.events?.close();
    this.events = undefined;
    clearTimeout(this.retry);
    clearTimeout(this.resizing);
    clearTimeout(this.typing);
    this.typed = "";
    this.keys.hidden = true;
    this.root.querySelectorAll<HTMLInputElement>("input").forEach(input => { input.value = ""; });
    this.readOnly = undefined;
    this.conversationId = null; this.beside = false;
    this.site = "";
    this.image.hidden = true;
    delete this.stage.dataset.zoom;
    delete this.stage.dataset.scrollX;
    delete this.stage.dataset.scrollY;
    this.setControl(false);
  }

  private switchTo(id: string) {
    if (this.gone || this.closed) return;
    this.id = id;
    this.frame = { width: 0, height: 0 };
    this.outbox = [];
    this.image.removeAttribute("src");
    if (this.muse?.checked) {
      this.releasePage();
      this.selectTab();
      this.status.hidden = false;
    }
    void this.refresh();
    if (!this.muse?.checked) this.connect();
  }

  private markGone(message = t("pageGone")) {
    this.gone = true;
    if (this.muse?.checked) {
      this.releasePage();
      this.tabs.hidden = true;
      this.root.querySelector<HTMLElement>("[data-testid=viewer-close]")?.focus({ preventScroll: true });
    }
    this.events?.close();
    this.status.replaceChildren(h("span", {}, message));
    this.status.hidden = false;
    this.image.removeAttribute("src");
    if (document.documentElement.hasAttribute("data-muse")) {
      this.image.style.visibility = "hidden";
      this.root.querySelectorAll<HTMLButtonElement | HTMLInputElement>(".viewer-actions button,.viewer-keys button,.viewer-keys input").forEach(control => { control.disabled = true; });
    }
  }

  private connect() {
    if (this.closed || this.gone || this.muse?.checked && this.readOnly === undefined) return;
    clearTimeout(this.retry);
    this.events?.close();
    const width = Math.round(this.stage.clientWidth), height = Math.round(this.stage.clientHeight);
    const events = new EventSource(`/api/pages/${encodeURIComponent(this.id)}/stream?width=${width}&height=${height}${coarse.matches ? "&mobile=1" : ""}`);
    this.events = events;
    events.addEventListener("frame", event => {
      if (this.events !== events || this.closed || this.gone) return;
      const frame = JSON.parse((event as MessageEvent).data) as { data: string; width: number; height: number; scrollX: number; scrollY: number; zoom: number };
      const first = !this.frame.width;
      this.frame = { width: frame.width, height: frame.height };
      Object.assign(this.stage.dataset, { scrollX: String(frame.scrollX), scrollY: String(frame.scrollY), zoom: String(frame.zoom) });
      this.image.src = `data:image/jpeg;base64,${frame.data}`;
      this.image.hidden = false;
      this.status.hidden = true;
      if (first && this.muse?.checked) this.museState();
    });
    events.onerror = () => {
      events.close();
      if (this.events !== events || this.closed || this.gone) return;
      void this.refresh().then(() => {
        if (this.events === events && !this.gone && !this.closed) this.retry = setTimeout(() => this.connect(), 1_500);
      });
    };
  }

  private point(clientX: number, clientY: number, clamp = false) { return framePoint(this.image, this.frame, clientX, clientY, clamp); }

  private bindInput() {
    bindPointer(this.stage, { point: (x, y, clamp) => this.point(x, y, clamp), frameHeight: () => this.frame.height,
      send: input => this.send(input), beforeInput: () => this.flushText() });
    this.stage.addEventListener("keydown", event => {
      if (event.isComposing || event.altKey) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() !== "a") return;
      if (event.key === "Escape") { event.preventDefault(); this.close(); return; }
      if (this.muse?.checked && (this.watching || this.readOnly !== false || !this.frame.width)) return;
      const primary = event.metaKey || event.ctrlKey, key = event.key === " " ? "Space" : primary ? event.key.toLowerCase() : event.key;
      const base = specialKeys.has(event.key) ? event.key : key;
      if (specialKeys.has(base) || (primary && base === "a")) {
        event.preventDefault(); this.flushText();
        this.send({ type: "key", key: `${primary ? "ControlOrMeta+" : ""}${event.shiftKey ? "Shift+" : ""}${base}` });
        return;
      }
      if (primary || event.altKey) return;
      if (event.key.length === 1) {
        event.preventDefault();
        this.typed += event.key;
        clearTimeout(this.typing);
        this.typing = setTimeout(() => this.flushText(), 40);
      }
    });
    this.stage.addEventListener("paste", event => {
      const text = event.clipboardData?.getData("text/plain");
      if (text) { event.preventDefault(); this.flushText(); this.send({ type: "text", text: text.slice(0, 4_000) }); }
    });
  }

  private flushText() {
    clearTimeout(this.typing);
    if (this.typed) { this.send({ type: "text", text: this.typed }); this.typed = ""; }
  }

  private setControl(control: boolean) {
    if (control && this.muse?.checked && (this.readOnly !== false || !this.frame.width || this.gone)) return;
    this.watching = !control;
    this.root.dataset.mode = control ? "control" : "watch";
    this.museState();
    if (control) this.stage.focus({ preventScroll: true });
  }
  // Muse's header and banner: "You're in control", or "Browser · Working/Completed · site" with "<name> is working/finished" and Take over.
  private museState() {
    const muse = this.muse;
    if (!muse || this.closed) return;
    const confirmed = !muse.checked || this.readOnly !== undefined;
    const busy = this.beside || this.conversationId !== null && muse.busy(this.conversationId), name = muse.agentName();
    this.heading.replaceChildren(h("div", { className: "viewer-title" }, this.watching ? t("browserPill") : t("viewerInControl")),
      ...this.watching && confirmed ? [h("div", { className: "viewer-host" }, [t(busy ? "browserPillWorking" : "viewerCompleted"), this.site].filter(Boolean).join(" · "))] : []);
    const bar = this.root.querySelector<HTMLElement>("[data-testid=viewer-banner]");
    if (bar && muse.checked) bar.hidden = !confirmed;
    const banner = this.root.querySelector<HTMLElement>("[data-testid=viewer-banner-text]");
    if (banner) banner.textContent = this.readOnly ? t("spReadOnly") : t(busy ? "viewerAgentWorking" : "viewerAgentFinished", { name });
    const takeOver = this.root.querySelector<HTMLButtonElement>("[data-testid=viewer-take-over]");
    if (takeOver && muse.checked) {
      takeOver.hidden = this.readOnly !== false;
      takeOver.disabled = !this.frame.width || this.gone;
    }
    const stop = this.root.querySelector<HTMLButtonElement>("[data-testid=viewer-stop]");
    if (stop) stop.hidden = !busy || this.beside;
  }

  private send(input: Input) {
    if (this.gone || this.closed) return;
    // Watching the agent's browser: the owner's input starts only after Take over.
    if (this.watching || this.muse?.checked && (this.readOnly !== false || !this.frame.width)) return;
    const tail = this.outbox.at(-1);
    if (tail?.type === "touch" && input.type === "touch" && tail.events.length + input.events.length <= gestureLimit) tail.events.push(...input.events);
    else if (tail?.type === "scroll" && input.type === "scroll") Object.assign(tail, { x: input.x, y: input.y, deltaX: tail.deltaX + input.deltaX, deltaY: tail.deltaY + input.deltaY });
    else if (tail?.type === "mouse" && input.type === "mouse" && tail.kind === "move" && input.kind === "move" && tail.buttons === input.buttons && tail.modifiers === input.modifiers)
      Object.assign(tail, input);
    else this.outbox.push(input);
    void this.pump();
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.outbox.length && !this.gone && !this.closed) {
        const input = this.outbox.shift()!, id = this.id, visit = this.visit;
        await api(`/api/pages/${encodeURIComponent(id)}/input`, { method: "POST", json: input.type === "touch" ? { ...input, sentAt: performance.now() } : input }).catch(error => {
          if (this.muse?.checked && (this.closed || this.visit !== visit)) return;
          if (error instanceof APIError && error.status === 404) this.markGone(); else failed(error);
        });
      }
    } finally { this.pumping = false; }
  }

  private async finish() {
    const handoff = this.handoff;
    const muse = document.documentElement.hasAttribute("data-muse");
    if (!handoff || muse && this.finishing) return;
    const button = this.root.querySelector<HTMLButtonElement>("[data-testid=viewer-done]");
    const status = this.root.querySelector<HTMLElement>(".viewer-handoff .label");
    if (muse) {
      this.finishing = true; this.root.setAttribute("aria-busy", "true");
      if (button) button.disabled = true;
      if (status) { status.setAttribute("role", "status"); status.textContent = t("dialogSubmitting"); }
    }
    try {
      await (handoff.respond ? handoff.respond() : api(`/api/conversations/${handoff.conversationId}/respond`, { method: "POST", json: { promptId: handoff.promptId, answer: handoff.done } }));
      this.close();
    } catch (error) { failed(error); }
    finally {
      if (muse) {
        this.finishing = false; this.root.setAttribute("aria-busy", "false");
        if (button) button.disabled = false;
        if (status) status.textContent = t("waitingForYou");
      }
    }
  }

  close(fromUser = true) {
    clearInterval(this.tick);
    if (this.closed) return;
    this.closed = true;
    this.flushText();
    clearTimeout(this.retry);
    clearTimeout(this.resizing);
    this.events?.close();
    window.removeEventListener("popstate", this.onPop);
    window.removeEventListener("resize", this.onResize);
    document.removeEventListener("keydown", this.onKey);
    this.root.remove();
    document.body.classList.remove("viewer-open");
    if (current === this) current = undefined;
    if (fromUser && this.pushed && (history.state as { oxViewer?: string } | null)?.oxViewer) history.back();
    const previous = this.previousFocus as HTMLElement | null;
    if (document.documentElement.hasAttribute("data-muse") && (!previous?.isConnected || previous === document.body || previous.matches(":disabled") || previous.closest("[inert],[hidden]"))) {
      const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1), scope = dialog ?? document;
      (scope.querySelector<HTMLElement>('[data-testid="dialog-cancel"],[data-testid="settings-close"]')
        ?? scope.querySelector<HTMLElement>('[data-testid="open-sidebar"],[data-testid="composer-input"],[data-testid="pair-code"]')
        ?? dialog?.querySelector<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled)'))?.focus({ preventScroll: true });
    } else previous?.focus?.({ preventScroll: true });
  }
}

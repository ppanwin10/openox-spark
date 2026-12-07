import { alwaysOnCard, askingReadiness, readiness, setReadiness, type Readiness } from "./always-on";
import { api, ask, failed, relativeTime, toast } from "./client";
import type { Power } from "./connection";
import { keepFocus, type PageHost } from "./capabilities";
import { callout, cardChip, cardHead, setChip } from "./computer-card";
import { closeDesktopView, renderDesktop, setComputerUse, type ComputerUseStatus } from "./desktop";
import { h, icon } from "./dom";
import { explain, sentence } from "./explain";
import { hostText, t } from "./i18n";
import { appShellOn } from "./overlay-kit";
import { openTailscaleGuide, phoneRoute, type PhoneSetup } from "./phone-guide";
import { named, pairingDialog, type Device, type Settings } from "./settings";

type Connections = { host: { name: string }; local: { url: string } | null; outside: { url: string } | null; phone?: PhoneSetup };
type Listed = { devices: Device[]; current: string };
type AgentStatus = ComputerUseStatus & { task: { chat: string; mainChat?: true; state: "working" | "paused" | "stopped" } | null };
type Part = "status" | "agent" | "devices" | "connection" | "power";
/** Decision 0064: the connection's part of the page. */
export type ComputerConnection = {
  /** The Connection card, while the Host can't be reached (C3); null otherwise. */
  card(): HTMLElement | null;
  /** True while the Host can't be reached: the page keeps what it showed and loads nothing (C10). */
  away(): boolean;
  /** The line about the last time the Host couldn't be reached, once it's back (C12). */
  lastLine(power: Power | null): string | null;
  /** The words for Keep awake, on a Mac Host (C13); null elsewhere. */
  keepAwake: { label: string; note: string } | null;
  /** C10: what a part not loaded yet says while the Host can't be reached. */
  later(): string;
};
export type ComputerPageOptions = { features: NonNullable<Settings["features"]>; control: boolean; pair: boolean; openActivity(): void; signedOut(): void;
  connection?: ComputerConnection };
type PowerStatus = { bridge: boolean; local?: boolean; power?: Power | null; keepAwake?: boolean; readiness?: Readiness };

/** Decision 0054: the Computer page, the same on every device, in four section cards: this computer (its status and the address phones use),
 * screen sharing (OPENOX_REMOTE_CONTROL), whether OpenOx may use the Mac (OPENOX_COMPUTER_USE) and the devices with access. */
let page: ComputerPage | undefined;
export function renderComputerPage(context: PageHost, options: ComputerPageOptions) {
  closeComputerPage();
  page = new ComputerPage(context, options);
}
export function closeComputerPage() { page?.close(); page = undefined; }
export function refreshComputerPage(...parts: Part[]) { page?.refresh(parts.length ? parts : undefined); }

class ComputerPage {
  private readonly options: ComputerPageOptions;
  private readonly element: HTMLElement;
  private readonly status = h("section", { className: "computer-card computer-overview", "aria-labelledby": "computer-overview-title", "data-testid": "computer-overview" },
    cardHead("computer-overview", "laptop", t("personalLoading"), null, null));
  private readonly agent: HTMLElement | null;
  private readonly devices = h("section", { className: "computer-card computer-devices", "aria-labelledby": "computer-devices-title", "data-testid": "computer-devices" },
    cardHead("computer-devices", "devices", t("computerDevices"), null, null));
  private readonly shown = new Map<HTMLElement, string>();
  private readonly loads: Record<Part, number> = { status: 0, agent: 0, devices: 0, connection: 0, power: 0 };
  /** Decision 0064: the Connection card goes first while the Host can't be reached; the last interruption and Keep awake sit in the overview card. */
  private readonly connection = h("div", { className: "computer-connection", "data-testid": "computer-connection" });
  private readonly powerInfo = h("div", { className: "computer-power", "data-testid": "computer-power" });
  /** Decision 0080: the Always-on card, after this computer's card and before Screen sharing. */
  private readonly alwaysOn = h("div", { className: "computer-always-on-slot", hidden: true });
  private setup: PhoneSetup | undefined;
  private powerStatus: PowerStatus | null = null;
  private closed = false;
  private readonly ticking = setInterval(() => { if (document.visibilityState === "visible") this.refresh(["devices"]); }, 30_000);

  constructor(context: PageHost, options: ComputerPageOptions) {
    this.options = options;
    const screen = options.features.remoteControl
      ? h("section", { className: "computer-card computer-screen", "aria-labelledby": "computer-screen-title", "data-testid": "computer-screen" }) : null;
    this.agent = options.features.computerUse ? h("section", { className: "computer-card computer-agent", "aria-labelledby": "computer-agent-title", "data-testid": "computer-agent" },
      cardHead("computer-agent", "spark", t("connAgentTitle"), null, null)) : null;
    this.element = h("div", { className: "computer-page", "data-testid": "computer-page" },
      h("div", { className: "computer-content" }, h("h1", {}, t("museComputer")), options.connection ? this.connection : null, this.status, this.alwaysOn, screen, this.agent, this.devices));
    context.main.replaceChildren(this.element);
    if (screen) renderDesktop(context, options.control, screen);
    if (options.pair) this.pair();
    this.refresh();
  }

  close() {
    this.closed = true;
    clearInterval(this.ticking);
    closeDesktopView();
  }

  private readonly live = () => !this.closed && this.element.isConnected;

  private pair() { void pairingDialog(this.options.features, this.live).catch(failed); }

  /** The status reads the devices too, to know whether this is the Host's own computer. Reading the address may ask Tailscale, so only the first
   * load and a settings change read it. */
  refresh(parts: Part[] = ["status", "agent", "connection", "power"]) { for (const part of parts) void this.load(part); }

  private async load(part: Part) {
    if (!this.live() || part === "agent" && !this.agent) return;
    const connection = this.options.connection;
    if (part === "connection") { this.renderConnection(); return; }
    if (connection?.away()) {
      if (part === "status" && !this.shown.has(this.status)) this.status.replaceChildren(cardHead("computer-overview", "laptop", t("museComputer"), null, null),
        h("p", { className: "computer-card-lead", "data-testid": "computer-later" }, connection.later()));
      return;
    }
    // Decision 0080: the card follows the Host's latest readiness at once, then the status is read again.
    if (part === "power") { if (connection) { this.renderPower(); await this.loadPower(); } return; }
    const ticket = ++this.loads[part], current = () => ticket === this.loads[part] && this.live();
    try {
      if (part === "agent") {
        const agent = await api<AgentStatus>("/api/computer/agent");
        if (current()) this.keepFocus(() => this.renderAgent(agent));
        return;
      }
      const [connections, listed] = await Promise.all([part === "status" ? api<Connections>("/api/settings/connections") : null, api<Listed>("/api/devices")]);
      if (current()) this.keepFocus(() => { if (connections) this.renderStatus(connections, listed); this.renderDevices(listed); });
    } catch (error) { if (part === "status" && current() && !this.shown.has(this.status) && !this.options.connection?.away()) this.showFailure(error); }
  }

  private renderConnection() {
    const card = this.options.connection?.card() ?? null;
    this.connection.replaceChildren(...card ? [card] : []);
    this.connection.hidden = !card;
    // What the page showed stays, but not a "Connected" it can't vouch for now (C10); it's read again once the Host is back.
    const chip = this.status.querySelector<HTMLElement>('[data-testid="computer-overview-chip"]');
    if (chip && this.options.connection?.away()) {
      setChip(chip, t("connPresenceOffline"), "off");
      // The card no longer shows what it was drawn from, so the next read draws it again.
      this.shown.delete(this.status);
    }
    this.renderPower();
  }

  private async loadPower() {
    const ticket = ++this.loads.power, answer = askingReadiness();
    try {
      const status = await api<PowerStatus>("/api/computer");
      if (ticket !== this.loads.power || !this.live()) return;
      this.powerStatus = status;
      if (status.readiness) answer(status.readiness);
      this.renderPower();
    } catch {}
  }

  /** C12, C13: the last interruption ("Your Mac was asleep 11:23–12:28 (lid closed).") and, on a Mac with its OpenOx app, Keep awake while plugged in. */
  private renderPower() {
    const connection = this.options.connection;
    if (!connection) return;
    const status = this.powerStatus, line = connection.away() ? null : connection.lastLine(status?.power ?? null);
    // Decision 0080: with the Always-on card, Keep awake is one of its rows; while nothing's measured ("Not checked") it stays here, as 0064 built it.
    const ready = status?.readiness ? readiness() ?? status.readiness : null;
    const offer = !ready?.rows.some(row => row.id === "awake") && connection.keepAwake && status && status.keepAwake !== undefined && (status.bridge || status.keepAwake) ? connection.keepAwake : null;
    this.renderAlwaysOn(ready, status?.local === true, connection.away());
    this.draw(this.powerInfo, [line, offer, status?.keepAwake, connection.away()], () => {
      const toggle = offer ? h("input", { type: "checkbox", className: "switch", role: "switch", checked: status!.keepAwake === true, disabled: connection.away(),
        "aria-label": offer.label, "data-testid": "computer-keep-awake" }) as HTMLInputElement : null;
      toggle?.addEventListener("change", () => {
        const on = toggle.checked;
        toggle.disabled = true;
        void api<PowerStatus>("/api/computer/keep-awake", { method: "PUT", json: { on } })
          .then(next => { this.powerStatus = next; this.renderPower(); }, error => { toggle.checked = !on; failed(error); })
          .finally(() => { toggle.disabled = false; });
      });
      return [line ? h("p", { className: "computer-card-detail computer-last-away", "data-testid": "computer-last-away" }, line) : null,
        offer ? h("div", { className: "setting-row computer-keep-awake", "data-testid": "computer-keep-awake-row" },
          h("div", { className: "setting-text" }, h("div", { className: "setting-title" }, offer.label), h("div", { className: "setting-description" }, offer.note)),
          h("div", { className: "setting-control" }, toggle)) : null];
    });
  }

  private renderAlwaysOn(ready: Readiness | null, local: boolean, away: boolean) {
    // An empty slot would still take a row (and a gap) in the page's grid.
    this.alwaysOn.hidden = !ready;
    this.draw(this.alwaysOn, [ready, local, away], () => ready ? [alwaysOnCard(ready, {
      local, away,
      keepAwake: async on => {
        try { this.powerStatus = await api<PowerStatus>("/api/computer/keep-awake", { method: "PUT", json: { on } }); if (this.powerStatus.readiness) setReadiness(this.powerStatus.readiness); this.renderPower(); }
        catch (error) { failed(error); throw error; }
      },
      // The Mac app changes it and answers with what macOS did. The card shows that answer, also when nothing changed (the switch goes back).
      loginItem: async on => {
        try { setReadiness(await api<Readiness>("/api/computer/login-item", { method: "PUT", json: { on } })); } catch (error) { failed(error); throw error; }
        this.shown.delete(this.alwaysOn);
        this.renderPower();
      },
      loginSettings: async () => { await api("/api/computer/login-item/settings", { method: "POST" }).catch(failed); },
      tailscale: () => void openTailscaleGuide(this.setup),
    })] : []);
  }

  private keepFocus(render: () => void) {
    const restore = keepFocus(this.element);
    render();
    restore();
  }

  /** Redraws a section only when what it shows changed, so focus and a dialog's opener stay put. */
  private draw(section: HTMLElement, data: unknown, nodes: () => (Node | null)[]) {
    const signature = JSON.stringify(data);
    if (this.shown.get(section) === signature) return;
    this.shown.set(section, signature);
    section.replaceChildren(...nodes().filter((node): node is Node => !!node));
  }

  private showFailure(error: unknown) {
    this.status.replaceChildren(cardHead("computer-overview", "laptop", t("museComputer"), null,
      h("div", { className: "computer-card-action" }, h("button", { type: "button", className: "button secondary small", "data-testid": "computer-retry", onclick: () => this.refresh() }, t("museRetry")))),
      h("p", { className: "form-error", role: "alert", "data-testid": "computer-error" },
        appShellOn() ? sentence(explain(error)) : hostText(error instanceof Error ? error.message : String(error))));
  }

  private renderStatus(connections: Connections, { devices, current }: Listed) {
    const name = connections.host.name, setup = connections.phone, here = devices.find(device => device.id === current)?.kind === "local";
    this.setup = setup;
    const address = setup ? setup.address : connections.outside?.url ?? connections.local?.url ?? null;
    const route = setup ? address ? phoneRoute(address) : "none" : null;
    const copy = () => void navigator.clipboard.writeText(address!).then(() => toast(t("copied")), failed);
    this.draw(this.status, [name, here, address, route], () => {
      const chip = cardChip("computer-overview-chip");
      setChip(chip, t(here ? "computerRunning" : "computerConnected"), "on");
      return [cardHead("computer-overview", "laptop", h("span", { "data-testid": "computer-host" }, name), chip, null),
        h("p", { className: "computer-card-lead", "data-testid": "computer-state" }, t(here ? "computerHereLead" : "computerThereLead", { name })),
        h("div", { className: "computer-access", "data-testid": "computer-access" },
          h("span", { className: "computer-access-label" }, t("computerPhoneAccess")),
          h("div", { className: "computer-access-value" },
            address ? h("p", { className: "computer-address", "data-testid": "computer-address" }, h("code", {}, new URL(address).host),
              h("button", { type: "button", className: "button secondary small", "data-testid": "computer-address-copy", onclick: copy }, t("copy"))) : null,
            route === "tailnet" ? h("p", { className: "computer-access-hint", "data-testid": "computer-anywhere" }, t("computerAnywhere")) : null,
            route === "home" || route === "none" ? h("p", { className: "computer-access-hint", "data-testid": "computer-tailscale" }, h("span", {}, t("connTailscaleNeeded")),
              h("button", { type: "button", className: "link-button", "data-testid": "computer-tailscale-how", onclick: () => void openTailscaleGuide(setup) }, t("connHow"))) : null)),
        this.options.connection ? this.powerInfo : null];
    });
  }

  private renderAgent(agent: AgentStatus) {
    const task = agent.task?.state === "stopped" ? null : agent.task;
    const chat = task?.mainChat ? t("museMainChat") : task?.chat || t("untitled");
    const { name, enabled, bridge, screen, accessibility, local } = agent;
    this.draw(this.agent!, [name, enabled, bridge, screen, accessibility, local, task], () => {
      const missing = enabled && bridge && (!screen || !accessibility);
      const chip = cardChip("computer-agent-chip");
      setChip(chip, t(!enabled ? "computerOff" : !bridge ? "computerNeedsApp" : missing ? "computerNeedsPermission" : "computerOn"), !enabled ? "off" : !bridge || missing ? "attention" : "on");
      // Only This Mac turns it on or off (decision 0049); other devices read it.
      const action = local ? h("div", { className: "computer-card-action" }, h("button", { type: "button", className: `button ${enabled ? "secondary" : "primary"} small`,
        "data-testid": "connection-computer-use-switch", onclick: () => void setComputerUse(!enabled).then(status => { if (status) this.refresh(["agent"]); }) },
        t(enabled ? "desktopTurnOff" : "desktopTurnOn"))) : null;
      const settings = h("button", { type: "button", className: "button secondary small", "data-testid": "computer-agent-permissions",
        onclick: () => void api("/api/computer/permissions", { method: "POST" }).catch(failed) }, t("desktopOpenSettings"));
      return [cardHead("computer-agent", "spark", t("connAgentTitle"), chip, action),
        h("p", { className: "computer-card-lead" }, t("computerAgentLead")),
        !local && !enabled ? h("p", { className: "computer-card-detail", "data-testid": "computer-agent-remote" }, t("computerTurnOnAt", { name })) : null,
        enabled && !bridge ? callout(t(local ? "computerAgentNoBridge" : "desktopNoBridge", { name }), "computer-agent-callout") : null,
        missing ? local ? callout(t(!screen && !accessibility ? "desktopPermissionsLocal" : screen ? "computerAgentNeedsAccessibility" : "computerAgentNeedsScreen"),
          "computer-agent-callout", settings) : callout(t("computerAgentNeedsRemote", { name }), "computer-agent-callout") : null,
        task ? h("p", { className: "computer-agent-task", role: "status", "data-testid": "computer-agent-task" },
          h("span", {}, t(task.state === "paused" ? "desktopAgentPaused" : "desktopAgentWorking", { chat })),
          h("button", { type: "button", className: "link-button", "data-testid": "computer-agent-activity", onclick: () => this.options.openActivity() }, t("museActivity"))) : null];
    });
  }

  private renderDevices({ devices, current }: Listed) {
    const ordered = [...devices].sort((a, b) => Number(b.kind === "local") - Number(a.kind === "local")).map(named);
    const use = (device: Device) => {
      const kind = t(device.kind === "cli" ? "consoleCli" : "consoleBrowser"), seen = device.lastSeenAt ? Date.parse(device.lastSeenAt) : null;
      return device.kind === "local" ? t("deviceHostRunning") : seen === null ? t("computerDeviceUnused", { kind })
        : Date.now() - seen < 60_000 ? t("computerDeviceActive", { kind }) : t("computerDeviceUsed", { kind, time: relativeTime(seen) });
    };
    const row = (device: Device) => h("div", { className: "setting-row computer-device", "data-device": device.id, "data-testid": `computer-device-${device.id}` },
      h("span", { className: "muse-device-icon", "aria-hidden": "true" }, icon(device.kind === "local" ? "monitor" : device.kind === "cli" ? "key" : "devices", 16)),
      h("div", { className: "setting-text" },
        h("div", { className: "setting-title" }, h("span", { className: "computer-device-name" }, device.name),
          device.id === current ? h("span", { className: "tag subtle" }, t("computerThisDevice")) : null),
        h("div", { className: "setting-description" }, use(device))),
      device.kind === "local" ? null : h("div", { className: "setting-control" }, h("button", { type: "button", className: "button secondary small",
        "aria-label": `${t("revoke")}: ${device.name}`, "data-testid": `computer-revoke-${device.id}`,
        onclick: (event: Event) => void this.revoke(device, device.id === current, event.currentTarget as HTMLButtonElement) }, t("revoke"))));
    this.draw(this.devices, [current, ordered.map(device => [device.id, device.name, use(device)])], () => {
      const count = cardChip("computer-devices-count");
      setChip(count, String(ordered.length), "count");
      return [cardHead("computer-devices", "devices", t("computerDevices"), count,
        h("div", { className: "computer-card-action" }, h("button", { type: "button", className: "button secondary small computer-pair", "data-testid": "computer-pair",
          onclick: () => this.pair() }, icon("plus", 16), t("pairDevice")))),
        h("div", { className: "computer-list" }, ...ordered.map(row))];
    });
  }

  /** The Host refuses its own entry; a device that revokes itself is signed out at once. */
  private async revoke(device: Device, self: boolean, button: HTMLButtonElement) {
    if (await ask({ title: t("revokeTitle", { name: device.name }), message: t(self ? "computerRevokeSelfBody" : "computerRevokeBody"), confirm: t("revoke"),
      destructive: true, testID: "computer-revoke-dialog" }) !== "confirm" || !this.live()) return;
    button.disabled = true;
    try { await api(`/api/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" }); }
    catch (error) { button.disabled = false; failed(error); return; }
    if (self) this.options.signedOut();
    else this.refresh(["devices"]);
  }
}

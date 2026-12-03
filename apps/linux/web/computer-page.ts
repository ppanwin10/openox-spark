import { api, ask, failed, relativeTime, toast } from "./client";
import { keepFocus, type PageHost } from "./capabilities";
import { closeDesktopView, renderDesktop, type ComputerUseStatus } from "./desktop";
import { h, icon } from "./dom";
import { hostText, t } from "./i18n";
import { openTailscaleGuide, phoneRoute, type PhoneSetup } from "./phone-guide";
import { agentRow, named, pairingDialog, type Device, type Settings } from "./settings";

type Connections = { host: { name: string }; local: { url: string } | null; outside: { url: string } | null; phone?: PhoneSetup };
type Listed = { devices: Device[]; current: string };
type AgentStatus = ComputerUseStatus & { task: { chat: string; mainChat?: true; state: "working" | "paused" | "stopped" } | null };
type Part = "status" | "agent" | "devices";
export type ComputerPageOptions = { features: NonNullable<Settings["features"]>; control: boolean; pair: boolean; openActivity(): void; signedOut(): void };

/** Decision 0054: the Computer page, the same on every device. The Host's status and the address phones use, screen sharing (OPENOX_REMOTE_CONTROL),
 * whether OpenOx may use the Mac (OPENOX_COMPUTER_USE) and the devices with access. */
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
  private readonly status = h("header", { className: "computer-status", "data-testid": "computer-status" }, h("h1", {}, t("museComputer")));
  private readonly agent: HTMLElement | null;
  private readonly devices = h("section", { className: "computer-devices", "aria-labelledby": "computer-devices-title", "data-testid": "computer-devices" });
  private readonly shown = new Map<HTMLElement, string>();
  private readonly loads: Record<Part, number> = { status: 0, agent: 0, devices: 0 };
  private closed = false;
  private readonly ticking = setInterval(() => { if (document.visibilityState === "visible") this.refresh(["devices"]); }, 30_000);

  constructor(context: PageHost, options: ComputerPageOptions) {
    this.options = options;
    const screen = options.features.remoteControl ? h("div", { className: "computer-screen-body" }) : null;
    this.agent = options.features.computerUse ? h("section", { className: "computer-agent", "aria-label": t("connAgentTitle"), "data-testid": "computer-agent" }) : null;
    this.element = h("div", { className: "computer-page", "data-testid": "computer-page" }, this.status,
      screen ? h("section", { className: "computer-screen", "aria-labelledby": "computer-screen-title", "data-testid": "computer-screen" },
        h("h2", { id: "computer-screen-title" }, t("computerScreenSharing")), screen) : null,
      this.agent, this.devices);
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
  refresh(parts: Part[] = ["status", "agent"]) { for (const part of parts) void this.load(part); }

  private async load(part: Part) {
    if (!this.live() || part === "agent" && !this.agent) return;
    const ticket = ++this.loads[part], current = () => ticket === this.loads[part] && this.live();
    try {
      if (part === "agent") {
        const agent = await api<AgentStatus>("/api/computer/agent");
        if (current()) this.keepFocus(() => this.renderAgent(agent));
        return;
      }
      const [connections, listed] = await Promise.all([part === "status" ? api<Connections>("/api/settings/connections") : null, api<Listed>("/api/devices")]);
      if (current()) this.keepFocus(() => { if (connections) this.renderStatus(connections, listed); this.renderDevices(listed); });
    } catch (error) { if (part === "status" && current() && !this.shown.has(this.status)) this.showFailure(error); }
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
    this.status.replaceChildren(h("h1", {}, t("museComputer")),
      h("p", { className: "form-error", role: "alert", "data-testid": "computer-error" }, hostText(error instanceof Error ? error.message : String(error))),
      h("button", { type: "button", className: "button secondary", "data-testid": "computer-retry", onclick: () => this.refresh() }, t("museRetry")));
  }

  private renderStatus(connections: Connections, { devices, current }: Listed) {
    const name = connections.host.name, setup = connections.phone, here = devices.find(device => device.id === current)?.kind === "local";
    const address = setup ? setup.address : connections.outside?.url ?? connections.local?.url ?? null;
    const route = setup ? address ? phoneRoute(address) : "none" : null;
    const copy = () => void navigator.clipboard.writeText(address!).then(() => toast(t("copied")), failed);
    this.draw(this.status, [name, here, address, route], () => [h("h1", {}, t("museComputer")),
      here ? h("p", { className: "computer-host", "data-testid": "computer-host" }, name) : null,
      h("p", { className: "computer-state", "data-testid": "computer-state" }, h("span", { className: "computer-dot", "aria-hidden": "true" }),
        t(here ? "computerRunningHere" : "computerConnectedTo", { name })),
      address ? h("p", { className: "computer-address", "data-testid": "computer-address" }, h("span", { className: "computer-address-label" }, t("computerPhoneAddress")),
        h("code", {}, new URL(address).host),
        h("button", { type: "button", className: "button secondary small", "data-testid": "computer-address-copy", onclick: copy }, t("copy"))) : null,
      route === "home" || route === "none" ? h("p", { className: "computer-reach", "data-testid": "computer-tailscale" }, h("span", {}, t("connTailscaleNeeded")),
        h("button", { type: "button", className: "link-button", "data-testid": "computer-tailscale-how", onclick: () => void openTailscaleGuide(setup) }, t("connHow"))) : null]);
  }

  private renderAgent(agent: AgentStatus) {
    const task = agent.task?.state === "stopped" ? null : agent.task;
    const chat = task?.mainChat ? t("museMainChat") : task?.chat || t("untitled");
    const { name, enabled, bridge, screen, accessibility, local } = agent;
    this.draw(this.agent!, [name, enabled, bridge, screen, accessibility, local, task], () => [h("div", { className: "settings-card" }, agentRow(agent, () => this.refresh(["agent"]))),
      task ? h("p", { className: "computer-agent-task", role: "status", "data-testid": "computer-agent-task" },
        h("span", {}, t(task.state === "paused" ? "desktopAgentPaused" : "desktopAgentWorking", { chat })),
        h("button", { type: "button", className: "link-button", "data-testid": "computer-agent-activity", onclick: () => this.options.openActivity() }, t("museActivity"))) : null]);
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
    this.draw(this.devices, [current, ordered.map(device => [device.id, device.name, use(device)])], () => [
      h("h2", { id: "computer-devices-title" }, t("computerDevices")), h("div", { className: "settings-card" }, ...ordered.map(row)),
      h("button", { type: "button", className: "button secondary computer-pair", "data-testid": "computer-pair", onclick: () => this.pair() }, icon("plus", 16), t("pairDevice"))]);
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

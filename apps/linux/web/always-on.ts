/** Decision 0080 (0068's round 10): where OpenOx runs and whether it keeps working while the person is away, said plainly, as the Mac app measures it. */
import type { Snapshot } from "./connection";
import { cardChip, cardHead, setChip } from "./computer-card";
import { h, icon } from "./dom";
import { region, spacedLatin, t } from "./i18n";

export type ReadinessRow = { id: "login" | "power" | "awake" | "lid" | "away"; ok: boolean; approval?: true };
export type Readiness = { computer: string; kind: "laptop" | "desktop" | null; label: "notChecked" | "pauses" | "wontRestart" | "alwaysOn";
  reason?: "battery" | "keepAwakeOff" | "keepAwakeNotHeld" | "lid" | "approval" | "loginItem" | "autoStart"; rows: ReadinessRow[]; keepAwake: boolean;
  lastSleep?: { from: string; to: string; reason?: "lid" | "idle" | "user" | "battery" } };

let current: Readiness | null = null;
const listeners = new Set<() => void>();
/** The Host's last readiness, while the gate is on (null before it's read, and with the gate off). */
export const readiness = () => current;
export function setReadiness(next: Readiness | null) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of [...listeners]) listener();
}
export function onReadiness(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
/** Counts readiness heard and asked for: an answer to a read begun before a change the Host's stream brought is older than that change. */
let turn = 0;
/** The Host's stream brought it: newer than any answer still on its way. */
export function heardReadiness(next: Readiness) { turn++; setReadiness(next); }
/** A read of it begins; the returned function shows its answer unless something newer was heard or asked for meanwhile. */
export function askingReadiness() {
  const asked = ++turn;
  return (answer: Readiness | null | undefined) => { if (asked === turn && answer !== undefined) setReadiness(answer); };
}

const clock = (at: string | number) => new Date(at).toLocaleTimeString(region(), { hour: "numeric", minute: "2-digit" });

/** W1, W2: the state after the computer's name, or null when nothing can be claimed (just "On {computer}"). The connection comes first: an asleep or
 * unreachable Host says so, whatever its readiness was. */
export function whereState(ready: Readiness, connection: Pick<Snapshot, "phase" | "cause" | "power">): string | null {
  if (connection.phase === "unreachable") {
    return connection.cause === "asleep" && connection.power?.sleeping ? t("whereAsleep", { time: clock(connection.power.since) }) : t("whereUnreachable");
  }
  return ready.label === "alwaysOn" ? t("whereAlwaysOn") : ready.label === "pauses" ? t("wherePauses") : ready.label === "wontRestart" ? t("whereStops") : null;
}

/** W1: the line under the agent's name. The computer's name is shortened first; the state never is. */
export function whereLine(ready: Readiness, connection: Pick<Snapshot, "phase" | "cause" | "power">, open: () => void) {
  // Chinese keeps a space between its words and a Latin name (as spacedLatin does), with the name still on its own to be shortened.
  let [before = "", after = ""] = t("whereOn", { computer: "\u0000" }).split("\u0000");
  const spaced = spacedLatin(`${before}${ready.computer}${after}`), at = spaced.indexOf(ready.computer);
  if (at >= 0) [before, after] = [spaced.slice(0, at), spaced.slice(at + ready.computer.length)];
  const state = whereState(ready, connection);
  // What the line shows: the connection's state while the Host is away, otherwise the label.
  const shown = state === null ? "unknown" : connection.phase === "unreachable" ? (connection.cause === "asleep" && connection.power?.sleeping ? "asleep" : "unreachable") : ready.label;
  return h("button", { type: "button", className: "app-sidebar-where", "data-testid": "app-sidebar-where", "data-state": shown, onclick: open },
    h("span", { className: "where-icon", "aria-hidden": "true" }, icon("laptop", 13)),
    h("span", { className: "where-on" }, before ? h("span", { className: "where-fixed" }, before) : null,
      h("span", { className: "where-computer", "data-testid": "app-sidebar-where-computer" }, ready.computer), after ? h("span", { className: "where-fixed" }, after) : null),
    state ? h("span", { className: "where-state", "data-testid": "app-sidebar-where-state" }, ` · ${state}`) : null);
}

/** Decision 0082: on This iPhone, the line under the agent's name says where OpenOx runs, always. */
export function phoneLine(open: () => void) {
  return h("button", { type: "button", className: "app-sidebar-where", "data-testid": "app-sidebar-where", "data-state": "phone", onclick: open },
    h("span", { className: "where-icon", "aria-hidden": "true" }, icon("phone", 13)),
    h("span", { className: "where-on" }, h("span", { className: "where-computer", "data-testid": "app-sidebar-where-computer" }, t("whereThisIPhone"))),
    h("span", { className: "where-state", "data-testid": "app-sidebar-where-state" }, ` · ${t("wherePhone")}`));
}

/** W4: where scheduled work runs; with "Make it always on" when the computer isn't. */
export function runsOn(ready: Readiness | null = current): { text: string; fix: boolean } | null {
  if (!ready) return null;
  if (ready.label === "pauses") return { text: spacedLatin(t("runsOnPauses", { computer: ready.computer })), fix: true };
  return { text: spacedLatin(t("runsOn", { computer: ready.computer })), fix: ready.label === "wontRestart" };
}
/** W5: a run that fell due while the Mac slept. */
export const asleepRunText = (at: number, asleepAt: number) => t("runAsleep", { time: clock(at), due: clock(asleepAt) });

export type AlwaysOnActions = {
  /** In the Mac app on the Host computer: Open at Login can be changed here. */
  local: boolean;
  away: boolean;
  /** Decision 0088: on the simple page a paired device's words point at the computer, not "this computer". */
  plain?: boolean;
  keepAwake(on: boolean): Promise<void>;
  loginItem(on: boolean): Promise<void>;
  loginSettings(): Promise<void>;
  tailscale(): void;
};

function why(ready: Readiness, there = false): string | null {
  const reason = ready.reason;
  if (ready.label === "notChecked") return t(there ? "alwaysOnNotCheckedThere" : "alwaysOnNotChecked");
  if (ready.label === "pauses") return reason === "battery" ? t("alwaysOnBattery") : reason === "keepAwakeOff" ? t("alwaysOnKeepAwakeOff")
    : reason === "keepAwakeNotHeld" ? t("alwaysOnKeepAwakeNotHeld") : t("alwaysOnLidClosed");
  if (ready.label === "wontRestart") return reason === "approval" ? t("alwaysOnApproval") : reason === "autoStart" ? t("alwaysOnAutoStartOff") : t("alwaysOnLoginOff");
  if (!ready.rows.find(row => row.id === "away")?.ok) return t("alwaysOnHomeOnly");
  const slept = ready.lastSleep;
  return slept ? t(slept.reason === "lid" ? "alwaysOnLastAsleepLid" : "alwaysOnLastAsleep", { from: clock(slept.from), to: clock(slept.to) }) : null;
}

/** W7: "While you're away": one label, then the checklist, each failing row with its fix. */
export function alwaysOnCard(ready: Readiness, actions: AlwaysOnActions) {
  const chip = cardChip("computer-always-on-label");
  // While the Host can't be reached, the card keeps the last checklist but doesn't vouch for its label (C10).
  if (actions.away) setChip(chip, t("connPresenceOffline"), "off");
  else setChip(chip, t(ready.label === "alwaysOn" ? "alwaysOnLabel" : ready.label === "pauses" ? "alwaysOnPausesLabel" : ready.label === "wontRestart" ? "alwaysOnRestartLabel" : "alwaysOnUncheckedLabel"),
    ready.label === "alwaysOn" ? "on" : ready.label === "notChecked" ? "off" : "attention");
  const line = why(ready, actions.plain === true && !actions.local);
  const toggle = (label: string, on: boolean, testID: string, run: (on: boolean) => Promise<void>) => {
    const input = h("input", { type: "checkbox", className: "switch", role: "switch", checked: on, disabled: actions.away, "aria-label": label, "data-testid": testID }) as HTMLInputElement;
    input.addEventListener("change", () => {
      const next = input.checked;
      input.disabled = true;
      void run(next).catch(() => { input.checked = !next; }).finally(() => { input.disabled = actions.away; });
    });
    return input;
  };
  const row = (item: ReadinessRow) => {
    const title = t(item.id === "login" ? "alwaysOnRowLogin" : item.id === "power" ? "alwaysOnRowPower" : item.id === "awake" ? "alwaysOnRowAwake" : item.id === "lid" ? "alwaysOnRowLid" : "alwaysOnRowAway");
    let fix: Node | string | null = null, control: Node | null = null;
    if (item.id === "login") {
      if (actions.local) {
        control = toggle(title, item.ok, "always-on-login", actions.loginItem);
        if (item.approval) fix = h("span", {}, t("alwaysOnApprovalFix"), " ",
          h("button", { type: "button", className: "link-button", "data-testid": "always-on-login-settings", onclick: () => void actions.loginSettings() }, t("alwaysOnOpenSettings")));
      } else if (!item.ok) fix = spacedLatin(t(item.approval ? "alwaysOnApprovalElsewhere" : "alwaysOnLoginElsewhere", { computer: ready.computer }));
    } else if (item.id === "power" && !item.ok) fix = t("alwaysOnPlugIn");
    else if (item.id === "awake") {
      control = toggle(title, ready.keepAwake, "always-on-keep-awake", actions.keepAwake);
      if (!item.ok && ready.keepAwake) fix = t("alwaysOnKeepAwakeNotHeld");
    } else if (item.id === "lid" && !item.ok) fix = t("alwaysOnLidFix");
    // The card's line already says it's only reachable at home.
    else if (item.id === "away" && !item.ok) fix = h("button", { type: "button", className: "link-button", "data-testid": "always-on-tailscale", onclick: actions.tailscale }, t("alwaysOnSetUpTailscale"));
    return h("li", { className: `always-on-row${item.ok ? " ok" : ""}`, "data-testid": `always-on-row-${item.id}`, "data-ok": String(item.ok) },
      h("span", { className: "always-on-mark", "aria-hidden": "true" }, item.ok ? "✓" : "!"),
      h("span", { className: "always-on-text" }, h("span", { className: "always-on-title" }, title), fix ? h("span", { className: "always-on-fix" }, fix) : null,
        item.ok ? h("span", { className: "visually-hidden" }, t("alwaysOnPasses")) : null),
      control ? h("span", { className: "always-on-control" }, control) : null);
  };
  const desktop = ready.kind === "desktop";
  return h("section", { className: "computer-card computer-always-on", "aria-labelledby": "computer-always-on-title", "data-testid": "computer-always-on", "data-label": ready.label },
    cardHead("computer-always-on", "clock", t("alwaysOnTitle"), chip, null),
    line ? h("p", { className: "computer-card-detail", "data-testid": "computer-always-on-line" }, line) : null,
    ready.rows.length ? h("ul", { className: "always-on-rows", "data-testid": "always-on-rows" }, ...ready.rows.map(row)) : null,
    ready.rows.length ? h("details", { className: "always-on-details", "data-testid": "always-on-details" }, h("summary", {}, t("alwaysOnDetails")),
      h("p", {}, t("alwaysOnAfterRestart")), desktop ? h("p", {}, t("alwaysOnPowerCut")) : null) : null);
}

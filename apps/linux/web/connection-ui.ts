import { cardHead } from "./computer-card";
import type { Cause, Interruption, Power, ProbeKind, SleepReason, Snapshot } from "./connection";
import { h, icon, type IconName } from "./dom";
import type { Reach } from "./explain";
import { locale, spacedLatin, t, type StringKey } from "./i18n";

/** Decision 0064 (rules C1–C3, C12): the one pill under the header and the Computer tab's Connection card. They read the connection model only. */
export type ConnectionEnv = {
  /** The Host's computer as the person knows it: a Mac, or another computer. */
  machine: "mac" | "computer";
  /** This device, for steps that are done on it. */
  device: "iphone" | "ipad" | "mac" | "device";
  address: string; route: Reach;
  retry(): void;
  /** The apps' list of Hosts; absent in a browser. */
  switchHost?: () => void;
  /** Tapping the pill: the Computer tab, or a sheet with the card. */
  open(): void;
  /** Decision 0081: an offline start shows this device's copy, saved at this time. */
  copyAt?: number;
  /** Decision 0085: the iPhone app's away chat: its offer, or what to do about it, in the card. */
  away?: () => HTMLElement | null;
  /** Decision 0105: the page shows this device's copy while the Host answers (said after half a second). */
  updating?: boolean;
  /** Decision 0105 (step 3, 3a): how many changes made without the Host wait for it. */
  waiting?: number;
  /** Decision 0105 (step 3, 3e): how many deletes the Host asked about wait for the person's answer. */
  asking?: number;
  /** Decision 0305: the label's place under the agent's name, or `short` under its picture in the Mac's side rail. Without it the pill stands under the header. */
  label?: { place: HTMLElement; short: boolean };
};

const words = (env: ConnectionEnv) => ({ machine: t(env.machine === "mac" ? "connMachineMac" : "connMachineComputer"),
  device: env.device === "iphone" ? "iPhone" : env.device === "ipad" ? "iPad" : env.device === "mac" ? "Mac" : t("connDeviceDevice") });
export const say = (key: StringKey, env: ConnectionEnv, values: Record<string, string> = {}) => spacedLatin(t(key, { ...words(env), ...values }));

const pillKeys: Record<Cause, StringKey> = { offline: "connPillOffline", tailnet: "connPillTailnet", asleep: "connPillAsleep", closed: "connPillClosed",
  refused: "connPillClosed", unknown: "connPillUnknown" };
const shortKeys: Record<Cause, StringKey> = { offline: "connPresenceOffline", tailnet: "connShortTailnet", asleep: "connShortAsleep", closed: "connShortClosed", refused: "connShortClosed", unknown: "connShortUnknown" };
const glyphs: Record<Cause, IconName> = { offline: "globe", tailnet: "shield", asleep: "moon", closed: "laptop", refused: "laptop", unknown: "warning" };
const reasonKeys: Record<SleepReason, StringKey> = { lid: "connSleepLid", idle: "connSleepIdle", user: "connSleepUser", battery: "connSleepBattery" };
const probeKeys: Record<Exclude<ProbeKind, "ok">, StringKey> = { offline: "connProbeOffline", tailnet: "connProbeTailnet", refused: "connProbeRefused",
  timeout: "connProbeTimeout", address: "connProbeAddress", identity: "connProbeIdentity", quick: "connProbeQuick" };
const routeKeys: Record<Reach, StringKey> = { tailnet: "connRouteTailnet", home: "connRouteHome", local: "connRouteLocal", device: "connRouteOther", other: "connRouteOther" };

/** Clock time, with the day when it isn't today. */
export function clock(at: number) {
  const date = new Date(at), today = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(locale === "zh-Hans" ? "zh-CN" : undefined, today ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

/** The pill's words, or null when there's nothing to say (connected, or the quiet first seconds). */
export function pillText(snapshot: Snapshot, env: ConnectionEnv) {
  if (env.updating && (snapshot.phase === "connected" || snapshot.phase === "waiting")) return say("fastOpenUpdating", env);
  if (snapshot.phase === "reconnecting") return say("connReconnecting", env);
  if (snapshot.phase === "back") return say("connBack", env);
  if (snapshot.phase === "unreachable" && snapshot.cause) return say(pillKeys[snapshot.cause], env);
  return null;
}

/** Decision 0305: the same in the two or three words that fit into the side rail. */
function shortText(snapshot: Snapshot, env: ConnectionEnv) {
  if (env.updating && (snapshot.phase === "connected" || snapshot.phase === "waiting")) return say("connShortUpdating", env);
  if (snapshot.phase === "reconnecting") return say("connShortReconnecting", env);
  return snapshot.phase === "back" ? say("connBack", env) : say(shortKeys[snapshot.cause ?? "unknown"], env);
}

/** C1, C2: one pill. It's a button: the fix is a tap away (C3). */
export function renderPill(current: HTMLButtonElement | null, snapshot: Snapshot, env: ConnectionEnv) {
  const text = pillText(snapshot, env), label = env.label;
  if (!text) { current?.remove(); return null; }
  const pill = current ?? h("button", { type: "button", className: "connection-pill", "data-testid": "connection-pill", onclick: () => { if (pill.dataset.phase !== "back" && pill.dataset.phase !== "updating") env.open(); } });
  const tone = snapshot.phase === "unreachable" ? "away" : snapshot.phase === "back" ? "back" : "reconnecting";
  // Decision 0105: "Updating…" is grey, like reconnecting, and leads nowhere.
  const phase = env.updating && (snapshot.phase === "connected" || snapshot.phase === "waiting") ? "updating" : snapshot.phase;
  // The same words stay the same nodes, so a tap that has begun on the pill isn't lost to a redraw.
  const copy = !label && env.copyAt !== undefined && snapshot.phase === "unreachable" ? say("connCopyFrom", env, { time: clock(env.copyAt) }) : null;
  // Decision 0105 (step 3, 3a): the changes waiting for the Host, counted on the second line (in place of the copy's time) until it's back; 3e: those that wait
  // for the person's answer, apart.
  // Decision 0305: the label's second line is only for what the person has to answer; the rest of it stands in the details.
  const waiting = (!label && env.waiting || !label?.short && env.asking) && snapshot.phase !== "back" ? [!label && env.waiting ? waitingEdits(env) : "", env.asking ? askingEdits(env) : ""].filter(Boolean).join(" · ") : null;
  const key = `${phase}:${snapshot.cause ?? ""}:${text}:${waiting ?? copy ?? ""}:${label ? label.short ? "short" : "label" : ""}`;
  if (pill.dataset.key === key && pill.isConnected && (!label || pill.parentElement === label.place)) return pill;
  pill.dataset.key = key;
  pill.dataset.phase = phase;
  pill.dataset.tone = tone;
  if (snapshot.cause) pill.dataset.cause = snapshot.cause; else delete pill.dataset.cause;
  pill.setAttribute("role", "status");
  pill.setAttribute("aria-live", "polite");
  const glyph: IconName = snapshot.phase === "back" ? "check" : snapshot.phase === "reconnecting" || phase === "updating" ? "reload" : glyphs[snapshot.cause ?? "unknown"];
  // Decision 0081: an offline start says, on a second line, that what's shown is this device's copy.
  pill.classList.toggle("in-label", !!label);
  if (label?.short) { pill.setAttribute("aria-label", text); pill.title = text; } else { pill.removeAttribute("aria-label"); pill.removeAttribute("title"); }
  const shown = label?.short ? shortText(snapshot, env) : text;
  pill.replaceChildren(icon(glyph, label ? 12 : 15), waiting || copy ? h("span", { className: "connection-pill-lines" }, h("span", {}, shown),
    waiting ? h("span", { className: "connection-pill-waiting", "data-testid": "connection-pill-waiting" }, waiting)
      : h("span", { className: "connection-pill-copy", "data-testid": "connection-pill-copy" }, copy)) : h("span", {}, shown),
    ...snapshot.phase === "unreachable" && !label?.short ? [icon("chevron", label ? 11 : 13)] : []);
  if (label) { if (pill.parentElement !== label.place) label.place.append(pill); } else if (!pill.isConnected || pill.parentElement !== document.body) document.body.append(pill);
  return pill;
}
const waitingEdits = (env: ConnectionEnv) => say(env.waiting === 1 ? "editsWaitOne" : "editsWaitMany", env, { count: String(env.waiting) });
const askingEdits = (env: ConnectionEnv) => say(env.asking === 1 ? "editsAskOne" : "editsAskMany", env, { count: String(env.asking) });

/** When it started: the Mac's own time for a sleep, otherwise when this device lost it. */
function started(snapshot: Snapshot) {
  if (snapshot.cause === "asleep" && snapshot.power?.since) { const at = Date.parse(snapshot.power.since); if (Number.isFinite(at)) return at; }
  return snapshot.since;
}

function steps(snapshot: Snapshot, env: ConnectionEnv): StringKey[] {
  const reason = snapshot.power?.reason;
  switch (snapshot.cause) {
    case "offline": return ["connStepOffline", "connStepAuto"];
    case "tailnet": return ["connStepTailnet1", "connStepTailnet2", "connStepAuto"];
    case "asleep": return [reason === "lid" ? "connStepWakeLid" : "connStepWake", ...reason === "battery" ? ["connStepPlugIn" as const] : [], "connStepAuto"];
    case "closed": case "refused": return ["connStepOpenApp", "connStepStartHost", "connStepAuto"];
    default: return ["connStepAwakeRunning", ...env.route === "tailnet" ? ["connStepTailscaleBoth" as const] : env.route === "home" ? ["connStepSameWifi" as const] : [], "connStepAuto"];
  }
}

/** C3: the Connection card: what's wrong and since when, what still works, what to do, and the details. Shown while the Host can't be reached. */
export function connectionCard(snapshot: Snapshot, env: ConnectionEnv, open = { details: false }) {
  const cause = snapshot.cause ?? "unknown", reconnecting = snapshot.phase !== "unreachable";
  const title = reconnecting ? say("connReconnectingTitle", env) : say(pillKeys[cause], env);
  const at = started(snapshot), power = snapshot.power;
  const lead = [at !== null ? say("connSince", env, { time: clock(at) }) : null,
    cause === "asleep" && power?.reason ? say(reasonKeys[power.reason], env) : null,
    cause === "asleep" && power?.onPower !== undefined ? say(power.onPower ? "connOnPower" : "connOnBattery", env) : null].filter(Boolean).join(" · ");
  const details = h("dl", { className: "connection-details", "data-testid": "connection-details", hidden: !open.details },
    h("dt", {}, say("connDetailAddress", env)), h("dd", {}, env.address || "—"),
    h("dt", {}, say("connDetailRoute", env)), h("dd", {}, say(routeKeys[env.route], env)),
    snapshot.lastContact !== null ? [h("dt", {}, say("connDetailLastContact", env)), h("dd", {}, clock(snapshot.lastContact))] : null,
    snapshot.probe && snapshot.probe !== "ok" ? [h("dt", {}, say("connDetailCheck", env)), h("dd", { "data-testid": "connection-probe" }, say(probeKeys[snapshot.probe], env))] : null,
    snapshot.lastError ? [h("dt", {}, say("connDetailError", env)), h("dd", {}, snapshot.lastError)] : null);
  const toggle = h("button", { type: "button", className: "button ghost small", "aria-expanded": String(open.details), "data-testid": "connection-details-toggle",
    onclick: () => { open.details = !open.details; details.hidden = !open.details; toggle.setAttribute("aria-expanded", String(open.details)); } }, say("connDetails", env));
  return h("section", { className: "computer-card connection-card", "aria-labelledby": "connection-title", "data-testid": "connection-card", "data-cause": reconnecting ? "reconnecting" : cause },
    cardHead("connection", reconnecting ? "reload" : glyphs[cause], h("span", { "data-testid": "connection-title" }, title), null, null),
    lead ? h("p", { className: "computer-card-lead", "data-testid": "connection-since" }, lead) : null,
    h("p", { className: "computer-card-detail", "data-testid": "connection-still-works" },
      env.copyAt !== undefined ? say("connReadingCopy", env, { time: clock(env.copyAt) }) : say("connStillWorks", env)),
    env.label && (env.waiting || env.asking) ? h("p", { className: "computer-card-detail", "data-testid": "connection-edits" }, [env.waiting ? waitingEdits(env) : "", env.asking ? askingEdits(env) : ""].filter(Boolean).join(" · ")) : null,
    reconnecting ? null : h("div", { className: "connection-steps" }, h("h3", {}, say("connStepsTitle", env)),
      h("ol", { "data-testid": "connection-steps" }, ...steps(snapshot, env).map(key => h("li", {}, say(key, env))))),
    cause === "asleep" && !reconnecting ? h("p", { className: "connection-next", "data-testid": "connection-next-time" }, say("connNextTime", env)) : null,
    reconnecting ? null : env.away?.() ?? null,
    h("div", { className: "connection-actions" },
      h("button", { type: "button", className: "button primary small", "data-testid": "connection-retry", onclick: () => env.retry() }, say("connTryAgain", env)),
      env.switchHost ? h("button", { type: "button", className: "button secondary small", "data-testid": "connection-switch-host", onclick: () => env.switchHost?.() }, say("connSwitchHost", env)) : null,
      toggle),
    details);
}

/** C12: the last interruption, once the Host is back: this device's own record, or the Mac's last sleep (today only). */
export function interruptionLine(interruption: Interruption | null, power: Power | null, env: ConnectionEnv) {
  const range = (from: number, to: number) => ({ from: clock(from), to: clock(to) });
  if (interruption) {
    if (interruption.cause === "asleep") return say("connLastAsleep", env, { ...range(interruption.from, interruption.to),
      reason: interruption.reason ? say("connReasonInBrackets", env, { reason: say(reasonKeys[interruption.reason], env) }) : "" });
    return say("connLastUnreachable", env, range(interruption.from, interruption.to));
  }
  const last = power?.lastSleep, from = last ? Date.parse(last.from) : NaN, to = last ? Date.parse(last.to) : NaN;
  if (!last || !Number.isFinite(from) || !Number.isFinite(to) || Date.now() - to > 24 * 3_600_000) return null;
  return say("connLastAsleep", env, { ...range(from, to), reason: last.reason ? say("connReasonInBrackets", env, { reason: say(reasonKeys[last.reason], env) }) : "" });
}

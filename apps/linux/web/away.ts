// Decision 0085: the phone's agent while the computer is away (the iPhone app built with OX_PHONE_FALLBACK).
// - A computer's page tells the app how its connection is and gets back what the app does with it. While the computer can't be reached and the switch is
//   on (with a model on this iPhone), a banner above the message box says messages go to a chat on this iPhone, with Wait; a text message goes there, one
//   with files waits in the queue. The switch is in Settings › Host and connections; the Connection card offers it until it's answered, and after Wait it
//   offers chatting on this iPhone again.
// - The away chat's own page (an away space's core, `features.away`) is one chat: the line under the header, the banner with Wait, and Back.
// In a browser, or an app without it, there's no `openoxNative.away` and none of this shows.
import { nativeShell, type AwayReport, type AwayState } from "./client";
import type { Snapshot } from "./connection";
import { h, icon } from "./dom";
import { spacedLatin, t, type StringKey } from "./i18n";

/** The computer an away space's core stands in for (its settings' `features.away`). */
export type AwaySpace = { computer: string; machine: "mac" | "computer"; cause: "asleep" | "away"; since: string };

let current: AwayState | null = null, reported = "", latest: AwayReport | null = null;
const listeners = new Set<() => void>();
const native = () => nativeShell()?.away ?? null;
/** This app has the away chat. */
export const awayAvailable = () => !!native();
export const awayState = () => current;
/** A message written now goes to the away chat (text only). */
export const awayActive = () => current?.active === true;
export function onAwayChange(run: () => void) { listeners.add(run); return () => { listeners.delete(run); }; }

function take(next: AwayState) {
  const changed = JSON.stringify(next) !== JSON.stringify(current);
  current = next;
  if (changed) for (const run of [...listeners]) run();
  return next;
}

/** Sent when the phase, the cause, the computer's kind or the agent's name changes; `again` when the app says its side changed. */
export function reportAway(snapshot: Snapshot, machine: "mac" | "computer", agent: string, again = false) {
  const away = native();
  if (!away) return;
  latest = { phase: snapshot.phase, cause: snapshot.cause, machine, agent };
  const key = JSON.stringify(latest);
  if (key === reported && !again) return;
  reported = key;
  void away.report(latest).then(take, () => {});
}

async function act(run: (away: NonNullable<ReturnType<typeof native>>) => Promise<AwayState>) {
  const away = native();
  if (!away) return null;
  try { return take(await run(away)); } catch { return null; }
}
export const setAway = (on: boolean) => act(away => away.set(on));
export const awayWait = () => act(away => away.wait());
export const awayResume = () => act(away => away.resume());
export const awayOpen = () => act(away => away.open());
export const awayDismissOffer = () => act(away => away.dismissOffer());
export const awayChooseModel = () => act(away => away.chooseModel());
export const awayBack = () => act(away => away.back());
/** The app's state now (Settings reads it when it opens). */
export const awayNow = () => latest ? act(away => away.report(latest!)) : Promise.resolve(current);

/** A message for the away chat: the app opens the chat with it. "stopped": it no longer goes there (the computer is back, or Wait was tapped while it
 * waited for the chat's last reply), so it stays in the box with no error. */
export async function awaySend(text: string): Promise<"sent" | "failed" | "stopped"> {
  const away = native();
  if (!away) return "failed";
  try {
    const reply = await away.chat(text);
    return reply.ok === true ? "sent" : reply.stopped === true ? "stopped" : "failed";
  } catch { return "failed"; }
}

const button = (label: string, testID: string, kind: "primary" | "secondary", run: () => void) =>
  h("button", { type: "button", className: `button ${kind} small`, "data-testid": testID, onclick: run }, label);
const words = (key: StringKey, computer: string) => spacedLatin(t(key, { computer }));
/** The computer as the pill names it: "your Mac", or "your computer". */
const machineWords = (key: StringKey, machine: "mac" | "computer") => spacedLatin(t(key, { machine: t(machine === "mac" ? "connMachineMac" : "connMachineComputer") }));

/** Above the message box on a computer's page while messages go to the away chat (the pill above says why the computer is away). Its words open that
 * chat once there is one. */
export function awayBanner(machine: "mac" | "computer") {
  if (!current?.active) return null;
  const text = t("awayBanner");
  const lead = current.chat
    ? h("button", { type: "button", className: "away-banner-text", "data-testid": "away-banner-open", onclick: () => void awayOpen() }, icon("phone", 15), h("span", {}, text), icon("chevron", 13))
    : h("p", { className: "away-banner-text", "data-testid": "away-banner-text" }, icon("phone", 15), h("span", {}, text));
  return h("div", { className: "away-banner", "data-testid": "away-banner", role: "status" }, lead,
    button(machineWords("awayWait", machine), "away-wait", "secondary", () => void awayWait()));
}

/** Above the message box in the away chat itself: where the chat goes, and Wait (the line under the header says why it's here). */
export function awaySpaceBanner(space: AwaySpace) {
  return h("div", { className: "away-banner", "data-testid": "away-banner", role: "status" },
    h("p", { className: "away-banner-text", "data-testid": "away-banner-text" }, icon("phone", 15), h("span", {}, machineWords("awayAdded", space.machine))),
    button(machineWords("awayWait", space.machine), "away-wait", "secondary", () => void awayWait()));
}

/** The away chat's line under the header (the plan's §3.3, "This iPhone, standing in"; there's no sidebar to put it in): where it runs, and on a second
 * line why, as the offline copy's pill says when it was saved. */
let line: HTMLElement | null = null;
export function drawAwayLine(space: AwaySpace | null, label?: HTMLElement) {
  const root = document.documentElement;
  if (!space) {
    if (line) { line.remove(); line = null; root.removeAttribute("data-conn-pill"); }
    return;
  }
  const name = space.computer, why = words(space.cause === "asleep" ? "awayLineAsleep" : "awayLineAway", name), at = why.indexOf(name);
  line ??= h("div", { className: "connection-pill away-line", "data-testid": "away-line", "data-tone": "away-space", role: "status" });
  // A long name is shortened; what's happening never is (the plan's §3.3).
  if (line.dataset.text !== why) {
    line.dataset.text = why;
    line.replaceChildren(icon("phone", 15), h("span", { className: "connection-pill-lines" }, h("span", {}, t("awayLine")),
      h("span", { className: "connection-pill-copy away-line-text", "data-testid": "away-line-why" }, ...at < 0 ? [why]
        : [h("span", { className: "away-line-part" }, why.slice(0, at)), h("span", { className: "away-line-name" }, name), h("span", { className: "away-line-part" }, why.slice(at + name.length))])));
  }
  line.classList.toggle("in-label", !!label);
  // Decision 0305: under the agent's name, where it needs no room of its own.
  if (label) { if (line.parentElement !== label) label.append(line); root.removeAttribute("data-conn-pill"); return; }
  if (!line.isConnected) document.body.append(line);
  root.setAttribute("data-conn-pill", "2");
}

/** In the Connection card while the computer can't be reached (the card asks only then): the offer (until it's answered), what stops the away chat, or
 * chatting here again after Wait. */
export function awayCardBlock() {
  if (!current) return null;
  const computer = current.computer;
  const block = (testID: string, ...children: (Node | null)[]) => h("div", { className: "away-card", "data-testid": testID }, ...children);
  if (!current.on) {
    if (current.offered) return null;
    return block("away-offer", h("h3", {}, t("awayOfferTitle")), h("p", {}, words("awayOfferBody", computer)),
      current.model ? null : h("p", { className: "away-card-note", "data-testid": "away-offer-model" }, t("awayNeedsModel")),
      h("div", { className: "connection-actions" },
        current.model ? button(t("awayTurnOn"), "away-offer-on", "primary", () => void setAway(true))
          : button(t("awayChooseModel"), "away-offer-choose", "primary", () => void awayChooseModel()),
        button(t("awayNotNow"), "away-offer-not-now", "secondary", () => void awayDismissOffer())));
  }
  if (!current.model) return block("away-needs-model", h("p", {}, t("awayNeedsModel")),
    h("div", { className: "connection-actions" }, button(t("awayChooseModel"), "away-choose", "secondary", () => void awayChooseModel())));
  if (current.waiting) return block("away-waiting", h("p", {}, words("awayWaiting", computer)),
    h("div", { className: "connection-actions" }, button(t("awayResume"), "away-resume", "secondary", () => void awayResume())));
  // On, with a model, not waiting, and still not taking messages: this iPhone is offline too, and its model needs the internet.
  if (!current.active) return block("away-offline", h("p", {}, words("awayOfflineModel", computer)));
  return null;
}

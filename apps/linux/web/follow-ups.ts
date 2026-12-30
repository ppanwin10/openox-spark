/** Decision 0296: what the agent keeps an eye on by itself isn't a task. Its record is at the end of History, for whoever goes looking, with a way to stop it. */
import { api, failed, sheet } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, region, t } from "./i18n";

/** Decision 0300: what a look came to. `because`: why nobody could see it, from the Host in both languages; looks in a row that saw nothing for the same reason are one entry, from `since`. */
export type Look = { at: number; outcome: string; note?: string; result?: "met" | "not_met" | "unknown"; because?: string; becauseZh?: string; since?: number; times?: number;
  /** Decision 0307: what the last step told the person, or that they weren't told. */ said?: string; told?: boolean };
/** What they heard of it, where that isn't what stands there anyway. */
export const heardOf = (run: Pick<Look, "note" | "result" | "said" | "told">) => run.said && !run.note?.startsWith(run.said.slice(0, 400)) ? t(run.told ? "lookSaid" : "lookResult", { text: hostText(run.said) }) : run.told === false && run.result === "met" ? t("lookNotTold") : null;
const lookLabel = { met: "outcomeMet", not_met: "outcomeNot_met", unknown: "outcomeUnknown" } as const;
export function lookWords(look: Omit<Look, "at" | "outcome">): { label: string; text: string } | null {
  if (!look.result) return null;
  const because = locale === "zh-Hans" ? look.becauseZh : look.because;
  return { label: t(lookLabel[look.result]), text: [look.result === "unknown" ? because : undefined, look.note && hostText(look.note)].filter(Boolean).join(locale === "zh-Hans" ? "" : " ") };
}

export type FollowUp = { id: string; name: string; lookFor: string; watching: boolean; startedAt: number; until: number | null; endedAt: number | null; lastLookAt: number | null;
  looks: Look[]; conversationId: number | null };

const moment = (at: number) => new Date(at).toLocaleString(region(), new Date(at).toDateString() === new Date().toDateString() ? { hour: "numeric", minute: "2-digit" }
  : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const standing = (row: FollowUp) => row.watching ? row.lastLookAt === null ? t("followUpWatching") : t("followUpLooked", { time: moment(row.lastLookAt) })
  : t("followUpEnded", { time: moment(row.endedAt ?? row.startedAt) });

export function openFollowUp(row: FollowUp, changed: () => void) {
  const view = sheet({ testID: "follow-up-dialog", className: "task-dialog follow-up-dialog", label: row.name });
  view.dialog.setAttribute("role", "dialog");
  const stop = h("button", { type: "button", className: "button secondary", "data-testid": "follow-up-stop", onclick: async () => {
    stop.disabled = true;
    try {
      await api(`/api/schedules/${encodeURIComponent(row.id)}`, { method: "PUT", json: { enabled: false } });
      view.close(); changed();
    } catch (error) { stop.disabled = false; failed(error); }
  } }, t("followUpStop"));
  const chat = row.conversationId === null ? null : h("button", { type: "button", className: "button secondary", "data-testid": "follow-up-chat",
    onclick: () => { view.close(); location.hash = `#/c/${row.conversationId}`; } }, t("followUpOpenChat"));
  view.dialog.append(
    h("button", { type: "button", className: "icon-button task-close", "aria-label": t("close"), title: t("close"), "data-testid": "follow-up-close", onclick: () => view.close() }, icon("close", 18)),
    h("span", { className: "task-status" }, t(row.watching ? "followUpWatching" : "taskEnded")),
    h("h2", { className: "task-title" }, row.name),
    h("p", { className: "task-when" }, row.watching && row.until !== null ? t("followUpUntil", { time: moment(row.until) }) : standing(row)),
    h("section", { className: "task-authorization" }, h("h3", {}, t("followUpLooksFor")), h("p", { dir: "auto" }, row.lookFor)),
    h("h3", { className: "follow-up-heading" }, t("followUpFound")),
    row.looks.length ? h("ul", { className: "follow-up-looks", "data-testid": "follow-up-looks" }, ...row.looks.map(look => {
      const words = lookWords(look), many = (look.times ?? 1) > 1, heard = heardOf(look);
      return h("li", { className: look.result ?? look.outcome },
        words ? h("p", { dir: "auto" }, h("strong", {}, words.text ? `${words.label}${locale === "zh-Hans" ? "：" : ":"}` : words.label), words.text ? locale === "zh-Hans" ? words.text : ` ${words.text}` : "")
          : h("p", { dir: "auto" }, look.note ? hostText(look.note) : t(look.outcome === "failed" ? "outcomeFailed" : look.outcome === "cancelled" ? "taskEndStopped" : "followUpNothing")),
        heard ? h("p", { className: "said", dir: "auto" }, heard) : null,
        h("time", { datetime: new Date(look.at).toISOString() }, [many ? t("lookTimes", { count: look.times! }) : "", many && look.since && moment(look.since) !== moment(look.at) ? t("lookSpan", { from: moment(look.since), to: moment(look.at) }) : moment(look.at)].filter(Boolean).join(" · ")));
    })) : h("p", { className: "task-none" }, t("followUpNotYet")),
    ...row.watching || chat ? [h("div", { className: `task-actions${row.watching && chat ? "" : " single"}` }, ...row.watching ? [stop] : [], ...chat ? [chat] : [])] : []);
  return view;
}

/** The part of History below the tasks. */
export function followUpRecord(rows: FollowUp[] | undefined, changed: () => void) {
  if (!rows?.length) return null;
  return h("section", { className: "follow-ups", "data-testid": "follow-ups" },
    h("h3", {}, t("followUpsTitle")), h("p", {}, t("followUpsNote")),
    ...rows.map(row => h("button", { type: "button", className: `muse-task-row scheduled-task-row${row.watching ? "" : " past"}`, "data-testid": `follow-up-${row.id}`, onclick: () => openFollowUp(row, changed) },
      h("span", { className: "task-icon", "aria-hidden": "true" }, icon("eye", 18)),
      h("span", {}, h("strong", {}, row.name), h("small", {}, standing(row))))));
}

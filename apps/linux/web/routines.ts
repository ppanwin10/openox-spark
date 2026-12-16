import { api, failed, toast } from "./client";
import { h } from "./dom";
import { hostText, locale, region, t } from "./i18n";

/** Decisions 0094 and 0102: the agent's own messages as Settings shows them: one switch, a time, and Send one now; the note also has a city for the weather. */
export type Routine = { kind: "morning-note" | "evening-wrap-up"; name: string; enabled: boolean; time: string; timeZone: string; city: string | null; language: "en" | "zh-Hans"; scheduleId: string | null;
  conversationId: number | null; nextFireAt: number | null; lastRunAt: number | null; lastOutcome: string | null; lastError: string | null; waiting: boolean };
/** Decision 0097: a line in the Main chat when a task the person scheduled finishes: one switch, off until the person turns it on. */
export type FinishedLine = { enabled: boolean };

/** Where the agent's own messages stand, or nothing when this Host cannot say (the page then simply has neither the routines nor the finished-task switch). */
export const routinesNow = () => api<{ routines: Routine[]; finishedLine?: FinishedLine }>("/api/routines").then(value => value, () => null);

/** What each routine's group says and how its parts are named for a test: the Daily note's names are the first ones and are unchanged. */
const words = {
  "morning-note": { id: "daily-note", group: "dailyNote", title: "dailyNoteTitle", time: "dailyNoteTime", send: "dailyNoteSend", on: "dailyNoteOn", off: "dailyNoteOff", started: "dailyNoteStarted",
    next: "dailyNoteNext", offBody: "dailyNoteOffBody", waiting: "dailyNoteWaiting", failed: "dailyNoteFailed", where: "dailyNoteWhere" },
  "evening-wrap-up": { id: "wrap-up", group: "wrapUp", title: "wrapUpTitle", time: "wrapUpTime", send: "wrapUpSend", on: "wrapUpOn", off: "wrapUpOff", started: "wrapUpStarted",
    next: "wrapUpNext", offBody: "wrapUpOffBody", waiting: "wrapUpWaiting", failed: "wrapUpFailed", where: "wrapUpWhere" },
} as const;

const writing = () => locale.startsWith("zh") ? "zh-Hans" : "en";
const when = (routine: Routine) => new Intl.DateTimeFormat(region(), { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: routine.timeZone }).format(routine.nextFireAt!);

function status(routine: Routine) {
  const word = words[routine.kind];
  if (!routine.enabled) return t(word.offBody);
  return [routine.waiting ? t(word.waiting) : routine.nextFireAt ? t(word.next, { when: when(routine) }) : "",
    routine.lastOutcome === "failed" && routine.lastError ? t(word.failed, { reason: hostText(routine.lastError) }) : ""].filter(Boolean).join(" ");
}

/** A field the person is typing in keeps its text through a redraw: saving one field, or any change on the Host, redraws the page. */
const typed = (id: string) => document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.testid === id ? document.activeElement.value : undefined;
const sending = new Set<string>();

const row = (children: Node[], testID?: string) => h("div", { className: "setting-row", ...testID ? { "data-testid": testID } : {} }, ...children);
const text = (title: string, description?: Node | string | null, titleID?: string, descriptionID?: string) => h("div", { className: "setting-text" },
  h("div", { className: "setting-title", ...titleID ? { "data-testid": titleID } : {} }, title),
  description ? h("div", { className: "setting-description", ...descriptionID ? { "data-testid": descriptionID } : {} }, description) : null);
const control = (...nodes: Node[]) => h("div", { className: "setting-control" }, ...nodes);

export function routineGroup(routine: Routine, options: { rerender: () => void; live: () => boolean }) {
  const word = words[routine.kind], id = word.id;
  const save = async (change: Record<string, unknown>, said?: "on" | "off") => {
    // What happened is told even when the page has been drawn again meanwhile; only the redraw waits for the page it belongs to.
    try { await api(`/api/routines/${routine.kind}`, { method: "PUT", json: { language: writing(), ...change } }); }
    catch (error) { failed(error); if (options.live()) options.rerender(); return; }
    if (said) toast(t(word[said]));
    if (options.live()) options.rerender();
  };
  // A field is saved when it is confirmed and when it is left: a redraw can hand the person's text to a new field, which then has no change to report.
  const commit = (field: "time" | "city", value: string, saved: string) => {
    const key = `${routine.kind}:${field}:${value}`;
    if (value === saved || sending.has(key)) return;
    sending.add(key);
    void save(field === "time" ? { time: value } : { city: value || null }).finally(() => sending.delete(key));
  };
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: routine.enabled, "aria-label": t(word.title), "data-testid": `${id}-switch`,
    onchange: () => { toggle.disabled = true; void save({ enabled: toggle.checked }, toggle.checked ? "on" : "off"); } }) as HTMLInputElement;
  const rows = [row([text(t(word.title), status(routine), `${id}-title`, `${id}-status`), control(toggle)])];
  if (routine.enabled) {
    const leaveTime = () => { if (time.value) commit("time", time.value, routine.time); else time.value = routine.time; };
    const time = h("input", { type: "time", className: "field inline", value: typed(`${id}-time`) || routine.time, step: "60", "aria-label": t(word.time), "data-testid": `${id}-time`,
      onchange: leaveTime, onblur: leaveTime }) as HTMLInputElement;
    const send = h("button", { type: "button", className: "button secondary small", "data-testid": `${id}-send`, onclick: async () => {
      send.disabled = true;
      try { await api(`/api/routines/${routine.kind}/run`, { method: "POST", json: {} }); toast(t(word.started)); }
      catch (error) { failed(error); }
      finally { send.disabled = false; if (options.live()) options.rerender(); }
    } }, t(word.send)) as HTMLButtonElement;
    rows.push(row([text(t(word.time)), control(time)]));
    // Only the morning note has the weather, so only it has a city.
    if (routine.kind === "morning-note") {
      const leaveCity = () => commit("city", city.value.trim(), routine.city ?? "");
      const city = h("input", { type: "text", className: "field inline", value: typed("daily-note-city") ?? routine.city ?? "", maxLength: 80, placeholder: t("dailyNoteCityHint"), autocomplete: "off",
        "aria-label": t("dailyNoteCity"), "data-testid": "daily-note-city", onchange: leaveCity, onblur: leaveCity }) as HTMLInputElement;
      rows.push(row([text(t("dailyNoteCity"), t("dailyNoteCityBody")), control(city)]));
    }
    rows.push(row([text(t(word.send)), control(send)]));
  }
  return h("div", { className: "settings-group", "data-testid": id }, h("h3", { className: "settings-group-title" }, t(word.group)),
    h("div", { className: "settings-card" }, ...rows), h("p", { className: "settings-footnote", "data-testid": `${id}-where` }, t(word.where)));
}

/** Decision 0097: the switch for the line a finished task leaves in the Main chat, as its own group beside the Daily note. */
export function finishedTasks(line: FinishedLine, options: { rerender: () => void; live: () => boolean }) {
  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: line.enabled, "aria-label": t("finishedLineTitle"), "data-testid": "finished-line-switch",
    onchange: async () => {
      const enabled = toggle.checked;
      toggle.disabled = true;
      // What happened is told even when the page has been drawn again meanwhile; only the redraw waits for the page it belongs to.
      try { await api("/api/routines/finished-line", { method: "PUT", json: { enabled } }); }
      catch (error) { failed(error); if (options.live()) options.rerender(); return; }
      toast(t(enabled ? "finishedLineOn" : "finishedLineOff"));
      if (options.live()) options.rerender();
    } }) as HTMLInputElement;
  return h("div", { className: "settings-group", "data-testid": "finished-line" }, h("h3", { className: "settings-group-title" }, t("finishedLine")),
    h("div", { className: "settings-card" }, row([text(t("finishedLineTitle"), t(line.enabled ? "finishedLineOnBody" : "finishedLineOffBody"), "finished-line-title", "finished-line-status"), control(toggle)])),
    h("p", { className: "settings-footnote", "data-testid": "finished-line-where" }, t("finishedLineWhere")));
}

import { api, failed, toast } from "./client";
import { h } from "./dom";
import { hostText, locale, t } from "./i18n";

/** Decision 0094: the agent's own messages as Settings shows them: one switch, a time, a city for the weather, and Send one now. */
export type Routine = { kind: "morning-note"; name: string; enabled: boolean; time: string; timeZone: string; city: string | null; language: "en" | "zh-Hans"; scheduleId: string | null;
  conversationId: number | null; nextFireAt: number | null; lastRunAt: number | null; lastOutcome: string | null; lastError: string | null; waiting: boolean };

/** Where the routines stand, or nothing when this Host cannot say (the page then simply has no Daily note). */
export const routinesNow = () => api<{ routines: Routine[] }>("/api/routines").then(value => value.routines, () => null);

const writing = () => locale.startsWith("zh") ? "zh-Hans" : "en";
const when = (routine: Routine) => new Intl.DateTimeFormat(locale, { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: routine.timeZone }).format(routine.nextFireAt!);

function status(routine: Routine) {
  if (!routine.enabled) return t("dailyNoteOffBody");
  return [routine.waiting ? t("dailyNoteWaiting") : routine.nextFireAt ? t("dailyNoteNext", { when: when(routine) }) : "",
    routine.lastOutcome === "failed" && routine.lastError ? t("dailyNoteFailed", { reason: hostText(routine.lastError) }) : ""].filter(Boolean).join(" ");
}

/** A field the person is typing in keeps its text through a redraw: saving one field, or any change on the Host, redraws the page. */
const typed = (id: string) => document.activeElement instanceof HTMLInputElement && document.activeElement.dataset.testid === id ? document.activeElement.value : undefined;
const sending = new Set<string>();

export function dailyNote(routine: Routine, options: { rerender: () => void; live: () => boolean }) {
  const save = async (change: Record<string, unknown>, said?: "dailyNoteOn" | "dailyNoteOff") => {
    // What happened is told even when the page has been drawn again meanwhile; only the redraw waits for the page it belongs to.
    try { await api(`/api/routines/${routine.kind}`, { method: "PUT", json: { language: writing(), ...change } }); }
    catch (error) { failed(error); if (options.live()) options.rerender(); return; }
    if (said) toast(t(said));
    if (options.live()) options.rerender();
  };
  // A field is saved when it is confirmed and when it is left: a redraw can hand the person's text to a new field, which then has no change to report.
  const commit = (field: "time" | "city", value: string, saved: string) => {
    const key = `${field}:${value}`;
    if (value === saved || sending.has(key)) return;
    sending.add(key);
    void save(field === "time" ? { time: value } : { city: value || null }).finally(() => sending.delete(key));
  };
  const row = (children: Node[], testID?: string) => h("div", { className: "setting-row", ...testID ? { "data-testid": testID } : {} }, ...children);
  const text = (title: string, description?: Node | string | null, titleID?: string, descriptionID?: string) => h("div", { className: "setting-text" },
    h("div", { className: "setting-title", ...titleID ? { "data-testid": titleID } : {} }, title),
    description ? h("div", { className: "setting-description", ...descriptionID ? { "data-testid": descriptionID } : {} }, description) : null);
  const control = (...nodes: Node[]) => h("div", { className: "setting-control" }, ...nodes);

  const toggle = h("input", { type: "checkbox", className: "switch", role: "switch", checked: routine.enabled, "aria-label": t("dailyNoteTitle"), "data-testid": "daily-note-switch",
    onchange: () => { toggle.disabled = true; void save({ enabled: toggle.checked }, toggle.checked ? "dailyNoteOn" : "dailyNoteOff"); } }) as HTMLInputElement;
  const rows = [row([text(t("dailyNoteTitle"), status(routine), "daily-note-title", "daily-note-status"), control(toggle)])];
  if (routine.enabled) {
    const leaveTime = () => { if (time.value) commit("time", time.value, routine.time); else time.value = routine.time; };
    const time = h("input", { type: "time", className: "field inline", value: typed("daily-note-time") || routine.time, step: "60", "aria-label": t("dailyNoteTime"), "data-testid": "daily-note-time",
      onchange: leaveTime, onblur: leaveTime }) as HTMLInputElement;
    const leaveCity = () => commit("city", city.value.trim(), routine.city ?? "");
    const city = h("input", { type: "text", className: "field inline", value: typed("daily-note-city") ?? routine.city ?? "", maxLength: 80, placeholder: t("dailyNoteCityHint"), autocomplete: "off",
      "aria-label": t("dailyNoteCity"), "data-testid": "daily-note-city", onchange: leaveCity, onblur: leaveCity }) as HTMLInputElement;
    const send = h("button", { type: "button", className: "button secondary small", "data-testid": "daily-note-send", onclick: async () => {
      send.disabled = true;
      try { await api(`/api/routines/${routine.kind}/run`, { method: "POST", json: {} }); toast(t("dailyNoteStarted")); }
      catch (error) { failed(error); }
      finally { send.disabled = false; if (options.live()) options.rerender(); }
    } }, t("dailyNoteSend")) as HTMLButtonElement;
    rows.push(row([text(t("dailyNoteTime")), control(time)]), row([text(t("dailyNoteCity"), t("dailyNoteCityBody")), control(city)]), row([text(t("dailyNoteSend")), control(send)]));
  }
  return h("div", { className: "settings-group", "data-testid": "daily-note" }, h("h3", { className: "settings-group-title" }, t("dailyNote")),
    h("div", { className: "settings-card" }, ...rows), h("p", { className: "settings-footnote", "data-testid": "daily-note-where" }, t("dailyNoteWhere")));
}

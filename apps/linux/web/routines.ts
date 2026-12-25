import { api, APIError, failed, formDialog, toast } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, region, t } from "./i18n";

/** Decisions 0094 and 0102: the agent's own messages as Settings shows them: one switch, a time, and Send one now; the note also has a city for the weather. */
export type RoutineScope = { connection: string; device: string; epoch: number };
type RoutineReview = { scope: RoutineScope; kind: Routine["kind"]; state: "ready" | "busy" | "custom"; revision: string };
type Current = (scope: RoutineScope) => boolean;
type Options = { rerender: () => void; live: () => boolean };
export type Routine = { kind: "morning-note" | "evening-wrap-up"; review?: RoutineReview; name: string; enabled: boolean; time: string; timeZone: string; city: string | null; language: "en" | "zh-Hans"; scheduleId: string | null;
  conversationId: number | null; nextFireAt: number | null; lastRunAt: number | null; lastOutcome: string | null; lastError: string | null; waiting: boolean };
/** Decision 0097: a line in the Main chat when a task the person scheduled finishes: one switch, off until the person turns it on. */
export type FinishedLine = { enabled: boolean };

/** Where the agent's own messages stand, or nothing when this Host cannot say (the page then simply has neither the routines nor the finished-task switch). */
export async function routinesNow(current?: Current) {
  const result = await api<{ routines: Routine[]; finishedLine?: FinishedLine }>(current ? "/api/routines?review=1" : "/api/routines",
    current ? { live: true, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000) } : {}).catch(() => null);
  if (!current || !result) return result;
  if (!Array.isArray(result.routines) || result.routines.length !== 2 || result.routines[0]?.kind !== "morning-note" ||
    result.routines[1]?.kind !== "evening-wrap-up" || !result.routines.every(item => checked(item, current)) ||
    typeof result.finishedLine?.enabled !== "boolean") return null;
  return result;
}

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function checked(item: Routine, current: Current) {
  const review = item?.review;
  if (!review?.scope || !current(review.scope) || review.kind !== item.kind || !/^[a-f0-9]{64}$/.test(review.revision) ||
    !["ready", "busy", "custom"].includes(review.state) || typeof item.enabled !== "boolean" || typeof item.waiting !== "boolean" ||
    !clock.test(item.time) || typeof item.timeZone !== "string" || !["en", "zh-Hans"].includes(item.language) ||
    !(item.city === null || item.kind === "morning-note" && typeof item.city === "string" && item.city.length <= 160) ||
    item.enabled && (!item.scheduleId || !Number.isSafeInteger(item.conversationId) || !Number.isSafeInteger(item.nextFireAt)) ||
    item.lastError !== null && typeof item.lastError !== "string") return false;
  try { when(item); } catch { return false; }
  return true;
}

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
  if (routine.review?.state === "custom") return t("routineCustom");
  if (routine.review?.state === "busy") return t("routineWriting");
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

function checkedGroup(item: Routine, review: RoutineReview, current: Current, options: Options) {
  const word = words[item.kind], id = word.id, morning = item.kind === "morning-note";
  const ready = review.state === "ready", path = `/api/routines/${item.kind}`;
  const active = () => options.live() && current(review.scope);
  const card = h("div", { className: "settings-card" });
  const group = h("div", { className: "settings-group checked-routine", "data-testid": id },
    h("h3", { className: "settings-group-title" }, t(word.group)), card,
    h("p", { className: "settings-footnote", "data-testid": `${id}-where` }, t(word.where)));
  const latest = async () => {
    const data = await routinesNow(current);
    const row = data?.routines.find(row => row.kind === item.kind);
    if (!active() || !row?.review) throw new Error(t("routinesUnavailable"));
    return row;
  };
  const save = async (original: Routine, change: object) => {
    if (!active() || original.review?.state !== "ready") throw new Error(t("routinesUnavailable"));
    const receipt = await api<Routine>(`${path}?review=1`, { method: "PUT", json: { review: original.review, ...change },
      redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!checked(receipt, current) || receipt.kind !== item.kind || original.scheduleId && receipt.scheduleId !== original.scheduleId ||
        Object.entries(change).some(([key, value]) => Reflect.get(receipt, key) !== value)) throw new Error(t("routineUnknown"));
    const row = await latest();
    if (row.review?.revision !== receipt.review?.revision) throw new Error(t("routineUnknown"));
  };
  const hold = () => {
    if (!options.live() || group.hasAttribute("data-routine-hold")) return false;
    group.setAttribute("data-routine-hold", "");
    return true;
  };
  const refresh = () => {
    group.removeAttribute("data-routine-hold");
    if (options.live()) options.rerender();
  };
  const act = async (run: boolean) => {
    if (!ready || !hold()) return;
    toggle.checked = item.enabled;
    card.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input,button").forEach(node => { node.disabled = true; });
    card.setAttribute("aria-busy", "true");
    card.append(h("p", { className: "setting-row", role: "status" }, t("dialogSubmitting")));
    try {
      if (!active()) throw new Error(t("routinesUnavailable"));
      if (run) {
        const result = await api<{ started: boolean; scheduleId: string }>(`${path}/runs?review=1`,
          { method: "POST", json: { review }, redirect: "error", signal: AbortSignal.timeout(15_000) });
        if (result?.started !== true || result.scheduleId !== item.scheduleId) throw new Error(t("routineUnknown"));
        if (active()) toast(t("routineRequested"));
      } else await save(item, { enabled: !item.enabled, ...(!item.enabled && !item.scheduleId ? { language: writing() } : {}) });
      refresh();
    } catch (error) {
      if (!options.live()) return;
      const message = !run && error instanceof APIError && error.status === 400 && !item.enabled && !item.scheduleId
        ? t("routineNeedsModel") : t(run ? "routineRunUnknown" : "routineUnknown");
      const check = h("button", { type: "button", className: "button secondary", "data-testid": `${id}-check`, onclick: refresh }, t("feedCheckRun"));
      card.removeAttribute("aria-busy");
      card.replaceChildren(row([h("span", { role: "alert", className: "setting-text" }, message), control(check)]));
      check.focus({ preventScroll: true });
    }
  };
  const edit = async () => {
    if (!item.enabled || !ready || item.waiting || !hold()) return;
    let original = item, uncertain = false;
    await formDialog({ title: t(word.group), message: item.timeZone, testID: `${id}-editor`, protectDraft: true,
      fields: [{ name: "time", label: t(word.time), value: item.time, placeholder: "HH:mm", testID: `${id}-time` },
        ...(morning ? [{ name: "city", label: t("dailyNoteCity"), value: item.city ?? "", help: t("dailyNoteCityBody"), maxLength: 80, testID: "daily-note-city" }] : [])],
      confirm: () => t(uncertain ? "feedCheckRun" : "save"), restoreFocus: options.live,
      submit: async fields => {
        const time = String(fields.time), city = String(fields.city ?? "").trim() || null;
        if (uncertain) {
          const row = await latest();
          if (row.scheduleId !== item.scheduleId || row.review?.state !== "ready" || !row.enabled || row.waiting) throw new Error(t("routineReopen"));
          original = row;
          uncertain = false;
          if (row.time === time && row.city === city && row.language === writing()) return;
          throw new Error(t("routineCurrent", { value: [row.time, row.city].filter(Boolean).join(" · ") }));
        }
        if (!clock.test(time)) throw new Error(t("routineInvalidTime"));
        if (city && (!/^[\p{L}\p{M}\p{N} ,.'’()-]{1,80}$/u.test(city) || !/[\p{L}\p{N}]/u.test(city))) throw new Error(t("routineInvalidCity"));
        if (original.time === time && original.city === city) return;
        try { await save(original, { time, language: writing(), ...(morning ? { city } : {}) }); }
        catch { uncertain = true; throw new Error(t("routineUnknown")); }
      } });
    refresh();
  };
  const toggle = h("input", { type: "checkbox", role: "switch", className: "switch", checked: item.enabled, disabled: !ready,
    "aria-label": t(word.title), "data-testid": `${id}-switch`, onchange: () => void act(false) });
  card.append(h("label", { className: "setting-row" }, text(t(word.title), status(item), `${id}-title`, `${id}-status`), control(toggle)));
  if (item.enabled && ready) {
    const value = [item.time, item.timeZone, item.city].filter(Boolean).join(" · ");
    card.append(h("button", { type: "button", disabled: item.waiting, className: "setting-row link-row", "data-testid": `${id}-edit`, onclick: () => void edit() },
      text(t(morning ? "routineTimeCity" : "dailyNoteTime"), value), icon("chevron", 16)),
    h("button", { type: "button", disabled: item.waiting, className: "setting-row link-row", "data-testid": `${id}-send`, onclick: () => void act(true) },
      text(t(word.send)), icon("play", 16)));
  }
  return group;
}

export function routineGroup(routine: Routine, options: Options, current?: Current) {
  if (current && routine.review) return checkedGroup(routine, routine.review, current, options);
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

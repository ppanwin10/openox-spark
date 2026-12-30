/** Rich pages: Muse keeps reminders and repeating jobs together as scheduled tasks, opened as dialogs over the chat (no separate page). */
import { api, ask, failed, sheet, toast } from "./client";
import { asleepRunText, runsOn } from "./always-on";
import { h, icon } from "./dom";
import { hostText, locale, region, t } from "./i18n";
import { followUpRecord, heardOf, lookWords, type FollowUp, type Look } from "./follow-ups";
import { editSchedule, recurrenceText, taskAuthorization, taskHistory, taskLife, taskPastText, taskPhase, taskStanding, type ScheduleRow } from "./capabilities";

export type ReminderTodo = { id: string; title: string; revision: number; dueAt: string | null; timeZone: string | null; reminder: string | null;
  reminderQueuedAt?: string | null; completed: boolean };
export type ScheduledTask = { kind: "reminder"; todo: ReminderTodo } | { kind: "schedule"; schedule: ScheduleRow };
type Group = "reminders" | "daily" | "weekly";

let showPanel: (() => void) | undefined;
let editReminder: ((todo: ReminderTodo, changed: () => void) => void) | undefined;
/** The to-dos register their editor, so a reminder can be changed where it is looked at. */
export function onEditReminder(edit: (todo: ReminderTodo, changed: () => void) => void) { editReminder = edit; }
/** The Muse rail registers how to open the agent column, so a chat card can open it next to the dialog like Muse. */
export function onShowScheduledTasks(open: () => void) { showPanel = open; }

const millis = (value: number | string | null | undefined) => value === null || value === undefined ? null : typeof value === "number" ? value : Date.parse(value);
const zoneOf = (task: ScheduledTask) => task.kind === "reminder" ? task.todo.timeZone ?? undefined
  : typeof task.schedule.recurrence === "object" && typeof task.schedule.recurrence.timeZone === "string" ? task.schedule.recurrence.timeZone : undefined;
const clock = (at: number, timeZone?: string) => new Date(at).toLocaleTimeString(region(), { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
const day = (at: number, timeZone?: string) => new Date(at).toLocaleDateString(region(), { month: "short", day: "numeric", year: "numeric", ...(timeZone ? { timeZone } : {}) });
export const dateAt = (at: number, timeZone?: string) => t("taskAt", { date: day(at, timeZone), time: clock(at, timeZone) });

export const taskID = (task: ScheduledTask) => task.kind === "reminder" ? task.todo.id : task.schedule.id;
export const taskName = (task: ScheduledTask) => task.kind === "reminder" ? task.todo.title : task.schedule.name;
export function taskGroup(task: ScheduledTask): Group {
  if (task.kind === "reminder") return "reminders";
  const recurrence = task.schedule.recurrence;
  const kind = typeof recurrence === "object" ? String(recurrence.type ?? recurrence.kind ?? "") : "";
  if (kind === "once") return "reminders";
  if (kind === "weekly" || kind === "interval" && Number(typeof recurrence === "object" ? recurrence.seconds : 0) > 86_400) return "weekly";
  return "daily";
}
/** Next time for reminders and one-off jobs; the repeat rule for the others ("Daily at 7:48 AM"). */
export function taskWhen(task: ScheduledTask) {
  if (task.kind === "reminder") { const at = millis(task.todo.dueAt); return at === null ? "" : dateAt(at, zoneOf(task)); }
  const { recurrence, summary } = task.schedule;
  if (typeof recurrence === "object") {
    const kind = String(recurrence.type ?? recurrence.kind ?? "");
    if (kind === "once") { const at = millis((recurrence.fireAt ?? recurrence.at) as number | string | null); if (at !== null) return dateAt(at, zoneOf(task)); }
    if (kind === "daily" && typeof recurrence.hour === "number") {
      const at = Date.UTC(2000, 0, 1, recurrence.hour, Number(recurrence.minute ?? 0));
      return t("taskDailyAt", { time: clock(at, "UTC") });
    }
  }
  return recurrenceText(recurrence, summary);
}
/** Shorter time for list rows: the next time it runs, or where a task that isn't live stands. */
export function taskNext(task: ScheduledTask) {
  if (task.kind === "schedule" && taskPhase(task.schedule) !== "live") return taskPhase(task.schedule) === "paused" ? `${taskStanding(task.schedule)} · ${taskWhen(task)}` : taskPastText(task.schedule);
  if (task.kind === "schedule" && (task.schedule.state === "running" || task.schedule.waitsForComputer)) return taskStanding(task.schedule);
  const at = task.kind === "reminder" ? millis(task.todo.dueAt) : millis(task.schedule.nextFireAt);
  if (at === null) return taskWhen(task);
  const zone = zoneOf(task), year = new Date().getFullYear() === new Date(at).getFullYear();
  return `${new Date(at).toLocaleDateString(region(), { month: "short", day: "numeric", ...(year ? {} : { year: "numeric" }), ...(zone ? { timeZone: zone } : {}) })}, ${clock(at, zone)}`;
}
const status = (task: ScheduledTask) => task.kind === "schedule" ? taskStanding(task.schedule)
  : t(task.todo.completed || task.todo.reminder === "queued" ? "taskEnded" : "taskScheduled");
/** Under the title: when it runs and, while it's live, until when. */
const rule = (task: ScheduledTask) => task.kind === "schedule" && taskPhase(task.schedule) === "live" ? taskLife(task.schedule, taskWhen(task))
  : task.kind === "schedule" && taskPhase(task.schedule) === "ended" ? taskPastText(task.schedule) : taskWhen(task);
function runs(task: ScheduledTask): (Look & { asleepAt?: number })[] {
  if (task.kind === "reminder") { const at = millis(task.todo.reminderQueuedAt); return at === null ? [] : [{ at, outcome: "succeeded" }]; }
  const list = (task.schedule.runs ?? []).flatMap(run => {
    const at = millis(run.at), asleepAt = millis(run.asleepAt);
    return at === null ? [] : [{ at, outcome: run.outcome, note: run.note ?? (run.result ? undefined : run.said), result: run.result, because: run.because, becauseZh: run.becauseZh, times: run.times, said: run.said, told: run.told, ...asleepAt === null ? {} : { asleepAt } }];
  });
  if (list.length) return list;
  const last = millis(task.schedule.lastRunAt), outcome = task.schedule.lastOutcome;
  return last === null || !outcome ? [] : [{ at: last, outcome: typeof outcome === "string" ? outcome : outcome.kind ?? outcome.outcome ?? "succeeded" }];
}
const runTime = (at: number) => {
  const now = new Date(), date = new Date(at), today = now.toDateString() === date.toDateString();
  const week = Date.now() - at < 6 * 86_400_000;
  return today ? clock(at) : week ? `${date.toLocaleDateString(region(), { weekday: "short" })} ${clock(at)}` : `${day(at)} ${clock(at)}`;
};
const runWords = (run: Look) => { const words = lookWords(run); return words && [[words.label, words.text].filter(Boolean).join(locale === "zh-Hans" ? "：" : ": "), (run.times ?? 1) > 1 ? t("lookTimes", { count: run.times! }) : ""].filter(Boolean).join(" · "); };
const outcomeLabel = (outcome: string) => t(outcome === "failed" ? "outcomeFailed" : outcome === "cancelled" ? "outcomeCancelled" : "outcomeSucceeded");

/** Decision 0080 (W4): where scheduled work runs; "Make it always on" opens the Computer tab's Always-on card. */
export function runsOnLine(close?: () => void) {
  const where = runsOn();
  if (!where) return null;
  return h("p", { className: "task-runs-on", "data-testid": "task-runs-on" }, h("span", {}, where.text),
    where.fix ? h("button", { type: "button", className: "link-button", "data-testid": "task-always-on", onclick: () => { close?.(); location.hash = "#/computer"; } }, t("runsOnFix")) : null);
}

export function openTaskDialog(task: ScheduledTask, changed: () => void) {
  const view = sheet({ testID: "task-dialog", className: "task-dialog", label: taskName(task) });
  view.dialog.setAttribute("role", "dialog");
  const history = runs(task);
  let shown = 5, expanded = false;
  const list = h("div", { className: "task-runs", "data-testid": "task-runs", hidden: true });
  const drawRuns = () => {
    if (!history.length) { list.replaceChildren(h("p", { className: "task-none" }, t("taskNotRun"))); return; }
    list.replaceChildren(...history.slice(0, shown).map(run => h("div", { className: `task-run ${run.result ?? run.outcome}`, ...run.asleepAt === undefined ? {} : { "data-asleep": "" } },
      h("span", { className: "task-run-dot", "aria-hidden": "true" }),
      // Decision 0080: a run that fell due while the Mac slept says so.
      h("span", {}, runWords(run) ?? (run.note ? hostText(run.note) : run.asleepAt === undefined ? `${outcomeLabel(run.outcome)} · ${t("taskTrigger")}` : `${outcomeLabel(run.outcome)} · ${asleepRunText(run.at, run.asleepAt)}`), heardOf(run) ? h("span", { className: "said", dir: "auto" }, heardOf(run)) : null),
      h("time", { datetime: new Date(run.at).toISOString() }, runTime(run.at)))));
    if (shown < history.length) list.append(h("button", { type: "button", className: "task-more", "data-testid": "task-runs-more", onclick: () => { shown += 10; drawRuns(); } }, t("taskSeeMore")));
  };
  drawRuns();
  const toggle = h("button", { type: "button", className: "task-history", "aria-expanded": "false", "data-testid": "task-history", onclick: () => {
    expanded = !expanded; list.hidden = !expanded; toggle.setAttribute("aria-expanded", String(expanded));
  } }, h("span", {}, t("taskRunHistory")), icon("chevron", 14));
  const remove = async () => {
    if (await ask({ title: t("taskDeleteQuestion"), message: t("taskDeleteNote"), confirm: t("delete"), destructive: true }) !== "confirm") return;
    const path = task.kind === "reminder" ? `/api/todos/${encodeURIComponent(task.todo.id)}` : `/api/schedules/${encodeURIComponent(task.schedule.id)}`;
    await api(path, { method: "DELETE", ...(task.kind === "reminder" ? { json: { expectedRevision: task.todo.revision } } : {}) })
      .then(() => { view.close(); changed(); }, failed);
  };
  const state = h("span", { className: "task-status", "data-testid": "task-status" }, status(task)), when = h("p", { className: "task-when", "data-testid": "task-when" }, rule(task));
  const access = task.kind === "schedule" ? taskAuthorization(task.schedule) : null, ended = task.kind === "schedule" && taskPhase(task.schedule) === "ended";
  // Decision 0295: a task is paused and resumed where it is looked at; both take effect at once, a check under way included.
  const live = () => task.kind === "schedule" && taskPhase(task.schedule) === "live";
  const pause = h("button", { type: "button", className: "button secondary", "data-testid": "task-toggle", onclick: async () => {
    if (task.kind !== "schedule") return;
    const on = !live();
    pause.disabled = true;
    try {
      task.schedule = await api<ScheduleRow>(`/api/schedules/${encodeURIComponent(task.schedule.id)}`, { method: "PUT", json: { enabled: on } });
      state.textContent = status(task); when.textContent = rule(task); pause.textContent = t(live() ? "pause" : "resume");
      if (!live()) toast(t("taskPausedToast"));
      changed();
    } catch (error) { failed(error); } finally { pause.disabled = false; }
  } }, t(live() ? "pause" : "resume"));
  const permissions = (className: string) => h("button", { type: "button", className, "data-testid": "task-permissions", onclick: () => { view.close(); location.hash = task.kind === "schedule" ? `#/settings/permissions/scheduledTasks/${encodeURIComponent(task.schedule.id)}` : "#/settings/permissions"; } }, t("taskViewPermissions"));
  // Decision 0295: what the person asked for is theirs to change, here as well as by asking. A Goal's check and a Space's update are changed where they belong.
  const change = task.kind === "reminder" ? editReminder && (() => { view.close(); editReminder!(task.todo, changed); })
    : ended || task.schedule.goal || task.schedule.space || task.schedule.state === "running" ? undefined : () => void editSchedule(task.schedule).then(saved => { if (saved) { view.close(); changed(); } });
  view.dialog.append(
    h("button", { type: "button", className: "icon-button task-close", "aria-label": t("close"), title: t("close"), "data-testid": "task-close", onclick: () => view.close() }, icon("close", 18)),
    ...change ? [h("button", { type: "button", className: "icon-button task-edit", "aria-label": t("edit"), title: t("edit"), "data-testid": "task-edit", onclick: change }, icon("pencil", 18))] : [],
    state,
    h("h2", { className: "task-title", "data-testid": "task-title" }, taskName(task)),
    when,
    ...live() ? [runsOnLine(() => view.close())].filter(item => item !== null) : [],
    ...access ? [access] : [], toggle, list,
    h("div", { className: `task-actions${ended ? " single" : ""}` },
      ...task.kind === "reminder" ? [permissions("button secondary")] : ended ? [] : [pause],
      h("button", { type: "button", className: "button destructive", "data-testid": "task-delete", onclick: () => void remove() }, t("delete"))),
    ...task.kind === "schedule" && !ended ? [permissions("task-permissions-link")] : []);
  return view;
}

/** The panel's or the dialog's History rows; each opens the task. */
export const pastTasks = (schedules: ScheduleRow[], state: { open: boolean; shown: number }, testID: string, open: (task: ScheduledTask) => void, followUps?: FollowUp[], changed: () => void = () => {}) =>
  taskHistory(schedules, state, testID, schedule => taskRow({ kind: "schedule", schedule }, `muse-task-${schedule.id}`, () => open({ kind: "schedule", schedule })), followUpRecord(followUps, changed));

/** Muse's "See all scheduled tasks": one dialog grouped Reminders / Daily / Weekly, with History closed below (decision 0295). */
export function openAllTasks(tasks: ScheduledTask[], changed: () => void, schedules: ScheduleRow[] = [], followUps?: FollowUp[]) {
  const view = sheet({ testID: "tasks-all-dialog", className: "task-dialog tasks-all", label: t("taskAllTitle") });
  view.dialog.setAttribute("role", "dialog");
  const groups: [Group, string][] = [["reminders", t("taskReminders")], ["daily", t("taskDaily")], ["weekly", t("taskWeekly")]];
  view.dialog.append(
    h("button", { type: "button", className: "icon-button task-close", "aria-label": t("close"), title: t("close"), "data-testid": "tasks-all-close", onclick: () => view.close() }, icon("close", 18)),
    h("h2", { className: "task-title" }, t("taskAllTitle")),
    ...tasks.some(task => task.kind === "schedule") ? [runsOnLine(() => view.close())].filter(item => item !== null) : [],
    ...groups.flatMap(([group, label]) => {
      const rows = tasks.filter(task => taskGroup(task) === group);
      return rows.length ? [h("section", { className: "tasks-group" }, h("h3", {}, label), ...rows.map(task => taskRow(task, `task-row-${taskID(task)}`, () => openTaskDialog(task, () => { view.close(); changed(); }))))] : [];
    }), pastTasks(schedules, { open: false, shown: 10 }, "tasks-all-history", task => openTaskDialog(task, () => { view.close(); changed(); }), followUps, () => { view.close(); changed(); }) ?? "");
  return view;
}

export function taskRow(task: ScheduledTask, testID: string, open: () => void) {
  return h("button", { type: "button", className: `muse-task-row scheduled-task-row${task.kind === "schedule" && taskPhase(task.schedule) !== "live" ? " past" : ""}`, "data-testid": testID, onclick: open },
    h("span", { className: "task-icon", "aria-hidden": "true" }, icon(task.kind === "reminder" || taskGroup(task) === "reminders" ? "clock" : "calendar", 18)),
    h("span", {}, h("strong", {}, taskName(task)), h("small", {}, taskNext(task))));
}

/** The chat card's "View scheduled task": like Muse, the agent column opens beside the dialog (phones get just the dialog). */
export function showScheduledTask(task: ScheduledTask, changed: () => void) {
  if (!matchMedia("(max-width: 599px)").matches) showPanel?.();
  return openTaskDialog(task, changed);
}

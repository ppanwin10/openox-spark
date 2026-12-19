import { readFailure, richDescribe } from "./explain";
import type { Goal, Todo } from "@openox/agent/linux";
import { api, APIError, ask, clearInfoToasts, closeMenu, failed, formDialog, getContentEpoch, menu, returnFocus, sheet, toast, type MenuItem } from "./client";
import { h, icon, pagePreview } from "./dom";
import { fromLabel, goalLabels } from "./combine-labels";
import { scheduleCard, type PageHost, type ScheduleRow } from "./capabilities";
import { hostText, region, t } from "./i18n";
import { openTaskDialog, taskNext, type ReminderTodo, type ScheduledTask } from "./scheduled-tasks";
import { markdown } from "./markdown";
import { jumpBehavior } from "./overlay-kit";
import { answerDelete, deleteAsks, deleteAsksLine, editsLater, editsOn, waitingToSync } from "./offline-edits";
import { copyPreview, offlineStart } from "./offline-copy";

let generation = 0, showCompleted = false, expandedGoals = false;
let activeView: { context: PageHost; id: string | null; busy(): boolean } | undefined;
const goalMenu = '[data-testid="goals-menu"][aria-expanded="true"], .goal-row-more[aria-expanded="true"]';
export function closeGoalsView() {
  if (activeView?.context.main.querySelector(goalMenu)) closeMenu();
  generation++; activeView = undefined;
}
export function refreshGoals() {
  const view = activeView;
  if (view?.context.main.isConnected && !view.busy() && !document.querySelector("dialog[open]")) void renderGoals(view.context, view.id);
}
const legacyDescribe = (error: unknown) => error instanceof TypeError && error.message === "Failed to fetch" ? t("requestResultUnavailable") : hostText(error instanceof Error ? error.message : String(error));
const describe = (error: unknown) => richDescribe(error, legacyDescribe);
const goalHash = (id: string) => `#/goals/${encodeURIComponent(id)}`;
// A #/goals/<id> link opens its dialog once; afterwards the route returns to #/goals (firing hashchange, so the app's route updates too) and re-renders don't reopen it.
function leaveGoalLink() {
  if (activeView) activeView.id = null;
  if (location.hash !== "#/goals") location.replace("#/goals");
}

function progressNotes(goal: Goal, schedules: ScheduleRow[]) {
  const sources = new Set(schedules.flatMap(({ lastReport }) => lastReport?.goalRevision === goal.revision
    ? lastReport.sources.map(source => source.url).filter(url => /^https?:\/\//i.test(url)) : []));
  if (sources.size && goal.notes) {
    const body = markdown(goal.notes, target => sources.has(target) ? { href: target, file: false, image: false } : undefined,
      t("copyCode"), false, "notes");
    if (body.querySelector("a[href]")) return h("div", { className: "markdown goal-progress-notes" }, body);
  }
  return h("p", {}, goal.notes || t("goalNoNotes"));
}

function editGoal(todos: Todo[], goal: Goal) {
  const title = h("input", { className: "field", maxlength: 200, required: true, "aria-label": t("goalTitle"), "data-testid": "goal-title" });
  const outcome = h("textarea", { className: "field", maxlength: 2_000, rows: 3, required: true, "aria-label": t("goalOutcome"), "data-testid": "goal-outcome-input" });
  const notes = h("textarea", { className: "field", maxlength: 8_000, rows: 4, "aria-label": t("goalNotes"), "data-testid": "goal-notes" });
  let selected = new Set(goal.todoIds), source = goal, saving = false;
  const links = h("div", { className: "goal-link-options" });
  const values = () => ({ title: title.value, outcome: outcome.value, notes: notes.value, todoIds: [...selected] });
  const populate = (value: Goal) => { title.value = value.title; outcome.value = value.outcome; notes.value = value.notes; };
  populate(goal);
  let baseline = JSON.stringify(values());
  const changed = () => JSON.stringify(values()) !== baseline;
  const drawLinks = () => {
    const records = new Map(todos.map(todo => [todo.id, todo]));
    const ids = [...todos.map(todo => todo.id), ...[...selected].filter(id => !records.has(id))];
    links.replaceChildren(...ids.map(id => {
      const todo = records.get(id);
      const input = h("input", { type: "checkbox", checked: selected.has(id), "data-testid": `goal-link-${id}`,
        onchange: () => { if (input.checked) selected.add(id); else selected.delete(id); } });
      return h("label", {}, input, h("span", {}, todo?.title ?? t("goalMissingTask", { id: id.slice(0, 8) })));
    }));
    if (!ids.length) links.append(h("p", { className: "muted" }, t("goalNoTasks")));
  };
  drawLinks();
  const beforeUnload = (event: BeforeUnloadEvent) => { if (changed()) { event.preventDefault(); event.returnValue = ""; } };
  window.addEventListener("beforeunload", beforeUnload);
  const view = sheet({ testID: "goal-editor", className: "todo-editor-sheet goal-editor-sheet", label: t("goalEdit"),
    onClose: () => { window.removeEventListener("beforeunload", beforeUnload); refreshGoals(); },
    canClose: async () => !saving && (!changed()
      || await ask({ title: t("discardChanges"), message: t("todoCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const progressLabel = h("span");
  const progress = h("p", { className: "dialog-progress muse-editor-progress", role: "status", hidden: true, "data-testid": "goal-editor-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "goal-editor-error" });
  const lock = (value: boolean, loading = false) => {
    saving = value; view.dialog.setAttribute("aria-busy", String(value)); progress.hidden = !value; progressLabel.textContent = t(loading ? "personalLoading" : "personalSaving");
    view.dialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement>("input,textarea,button").forEach(control => { control.disabled = value; });
  };
  const reload = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "goal-editor-reload", onclick: async () => {
    if (saving || changed() && await ask({ title: t("goalReloadTitle"), message: t("goalReloadBody"), confirm: t("todoReload") }) !== "confirm") return;
    lock(true, true);
    try {
      const [current, tasks] = await Promise.all([api<Goal>(`/api/goals/${goal.id}`), api<{ todos: Todo[] }>("/api/todos")]);
      todos = tasks.todos;
      source = current; selected = new Set(current.todoIds); populate(current); baseline = JSON.stringify(values());
      drawLinks(); error.hidden = true; reload.hidden = true;
    } catch (failure) { error.textContent = describe(failure); error.hidden = false; }
    finally { lock(false); }
  } }, t("todoReload"));
  const save = h("button", { type: "submit", className: "button primary", "data-testid": "goal-save" }, t("save"));
  const label = (name: string, field: Node) => h("label", { className: "stack" }, h("span", { className: "label" }, name), field);
  const form = h("form", { className: "todo-editor-form", onsubmit: async (event: Event) => {
    event.preventDefault();
    if (saving) return;
    clearInfoToasts(); lock(true); error.hidden = true; reload.hidden = true;
    const draft = values();
    try {
      const body = { expectedRevision: source.revision,
        ...(draft.title !== source.title ? { title: draft.title } : {}), ...(draft.outcome !== source.outcome ? { outcome: draft.outcome } : {}),
        ...(draft.notes !== source.notes ? { notes: draft.notes } : {}),
        ...(JSON.stringify(draft.todoIds) !== JSON.stringify(source.todoIds) ? { todoIds: draft.todoIds } : {}) };
      await api(`/api/goals/${source.id}`, { method: "PATCH", json: body });
      baseline = JSON.stringify(values()); view.close(); toast(t("saved"));
    } catch (failure) {
      error.textContent = failure instanceof TypeError ? t("goalEditUnknown") : describe(failure);
      error.hidden = false; reload.hidden = !(failure instanceof TypeError || failure instanceof APIError && (failure.status === 409 || failure.status === 408 || failure.status >= 500));
    } finally { lock(false); }
  } }, h("div", { className: "sheet-body goal-editor-body" }, label(t("goalTitle"), title), label(t("goalOutcome"), outcome),
    label(t("goalNotes"), notes), h("fieldset", {}, h("legend", { className: "label" }, t("goalLinkedTasks")), links),
    h("p", { className: "muted small" }, t("goalNoAutomaticWork"))), progress, error, reload,
  h("div", { className: "personal-form-actions" },
    h("button", { type: "button", className: "button secondary", "data-testid": "goal-editor-cancel", onclick: () => void view.attempt() }, t("cancel")), save));
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("goalEdit")),
    h("button", { type: "button", className: "icon-button", "aria-label": t("close"), "data-testid": "goal-editor-close", onclick: () => void view.attempt() }, icon("close"))), form);
  title.focus();
}

export async function renderGoals(context: PageHost, id: string | null) {
  const retained = activeView?.context === context && activeView.id === id
    ? context.main.querySelector<HTMLElement>('[data-testid="goals-page"][data-loaded="true"]') : null;
  if (retained?.querySelector(goalMenu)) closeMenu();
  const focused = context.main.contains(document.activeElement) ? document.activeElement : null;
  const scroll = retained?.scrollTop ?? 0;
  const version = ++generation;
  let busy = false, opening = false, issue = false;
  activeView = { context, id, busy: () => busy || opening || issue };
  const here = () => version === generation && context.main.isConnected && context.route() === "goals";
  const page = h("div", { className: "muse-goals-page", "aria-busy": "true", "data-testid": "goals-page" });
  const preview = !id && !retained ? pagePreview("goals", t("previewLoading")) : undefined;
  const content = h("div", { className: "muse-goals-content" }, !id ? h("header", { className: "muse-goals-title" }, h("h1", {}, t("museGoals"))) : null,
    preview?.element ?? h("div", { className: "page-loading", role: "status" }, h("span", { className: "spinner", "aria-hidden": "true" }), t("personalLoading")));
  const feedback = h("section", { className: "goal-read-feedback", role: "status", "aria-live": "polite", "data-testid": "goals-refresh-feedback" },
    h("div", { className: "goal-read-feedback-content" }, h("p", { className: "muted" }, t("personalLoading"))));
  page.append(content);
  if (retained) {
    retained.setAttribute("aria-busy", "true");
    retained.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button,input").forEach(control => { control.disabled = true; });
    context.main.querySelector(":scope > .goal-read-feedback")?.remove(); context.main.append(feedback);
  } else context.main.replaceChildren(page);
  const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "goal-action-error" });
  const progressLabel = h("span", {}, t("personalSaving"));
  const progressNotice = h("p", { className: "dialog-progress", role: "status", hidden: true, "data-testid": "goal-action-progress" },
    h("span", { className: "spinner", "aria-hidden": "true" }), progressLabel);
  const reload = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "goal-action-reload", onclick: () => void renderGoals(context, id) }, t("todoReload"));
  const lock = (value: boolean) => {
    content.setAttribute("aria-busy", String(value));
    content.querySelectorAll<HTMLInputElement | HTMLButtonElement>("button,input").forEach(control => { control.disabled = value; });
  };
  const edit = async (goal: Goal) => {
    if (busy || opening) return;
    const focused = document.activeElement, owner = activeView, epoch = getContentEpoch(), route = location.hash;
    clearInfoToasts(); opening = true; progressLabel.textContent = t("personalLoading"); progressNotice.hidden = false; lock(true);
    try {
      const todos = (await api<{ todos: Todo[] }>("/api/todos")).todos;
      if (!here() || owner !== activeView || epoch !== getContentEpoch() || route !== location.hash
        || document.activeElement !== document.body && document.activeElement !== focused) return;
      progressNotice.hidden = true; lock(false);
      if (document.activeElement === document.body) returnFocus(focused);
      editGoal(todos, goal);
    }
    catch (failure) {
      if (here()) { issue = true; error.textContent = describe(failure); error.hidden = false; reload.hidden = false; }
      else failed(failure);
    } finally {
      opening = false;
      if (here()) {
        progressNotice.hidden = true; lock(false); if (document.activeElement === document.body) returnFocus(focused);
        if (!issue && !document.querySelector('[data-testid="goal-editor"][open]')) void renderGoals(context, id);
      }
    }
  };
  const mutate = async (work: () => Promise<unknown>, success?: () => void) => {
    if (busy) return;
    const focused = document.activeElement;
    clearInfoToasts(); busy = true; issue = false; error.hidden = true; reload.hidden = true; progressLabel.textContent = t("personalSaving"); progressNotice.hidden = false; lock(true);
    let completed = false;
    try { await work(); completed = true; }
    catch (failure) {
      // Decision 0083 (part 2b): a read-only copy says why as every page does (one note, with Hosts), not as a failure to reload.
      if (failure instanceof APIError && failure.code === "read_only") failed(failure);
      else if (here()) {
        issue = true;
        error.textContent = !(failure instanceof APIError) || failure.status === 408 || failure.status >= 500 ? t("goalActionUnknown") : describe(failure);
        error.hidden = false; reload.hidden = false;
      } else failed(failure, t("goalActionUnknown"));
    } finally {
      busy = false;
      if (here()) {
        progressNotice.hidden = true; lock(false);
        if (document.activeElement === document.body) returnFocus(focused);
      }
    }
    if (completed && here()) {
      if (success) success(); else await renderGoals(context, activeView?.context === context ? activeView.id : id);
      // The control that started it may be gone (a deleted row, a closed menu): keep focus on the page.
      if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>('[data-testid="goals-menu"], .goals-page h1')?.focus();
    }
  };
  const complete = (goal: Goal, detail = false) => {
    const input = h("input", { type: "checkbox", checked: goal.completed, "data-testid": detail ? "goal-complete" : `goal-complete-${goal.id}`,
      "aria-label": t(goal.completed ? "goalReopen" : "goalComplete"), onchange: () => {
        const next = input.checked;
        input.checked = goal.completed;
        void mutate(() => api(`/api/goals/${goal.id}`, { method: "PATCH", json: { expectedRevision: goal.revision, completed: next }, waits: true }));
      } });
    return h("label", { className: "goal-complete-control" }, input);
  };
  let keepSnapshot = false, retired = false;
  try {
    const planning = document.documentElement.hasAttribute("data-proactive"), rich = document.documentElement.hasAttribute("data-rich-pages");
    const [state, tasks, scopeReads, labels] = await Promise.all([api<{ available: boolean; goals: Goal[] }>("/api/goals"), api<{ todos: Todo[] }>("/api/todos"),
      Promise.allSettled([planning || rich ? api<{ schedules: ScheduleRow[] }>("/api/schedules") : Promise.resolve(undefined)]), goalLabels()]);
    if (preview) await preview.finish();
    // Decision 0083: "From iPhone" under a goal an import added, while the import can be undone.
    const from = (goal: Goal) => { const label = labels.get(goal.id); return label ? h("small", { className: "goal-from", "data-testid": `goal-from-${goal.id}` }, fromLabel(label)) : null; };
    if (!here()) return;
    if (state.available !== true || !Array.isArray(state.goals) || !Array.isArray(tasks.todos)) throw new Error(t("goalUnavailable"));
    const todos = new Map(tasks.todos.map(todo => [todo.id, todo]));
    const scoped = scopeReads[0]!;
    const schedules = scoped.status === "fulfilled" && Array.isArray(scoped.value?.schedules) ? scoped.value.schedules : undefined;
    const scopeError = planning && schedules === undefined;
    const followups = (goal: Goal) => schedules?.filter(schedule => schedule.goal?.id === goal.id) ?? [];
    const following = (goal: Goal) => !goal.completed && followups(goal).some(schedule => ["active", "running"].includes(schedule.state));
    const followSection = (goal: Goal) => {
      if (!planning) return [];
      const rows = followups(goal);
      return [h("section", { className: "goal-detail-section goal-follow-up", "data-testid": "goal-follow-up" }, h("h2", {}, t("pfGoalFollowing")),
        scopeError ? h("p", { className: "form-error", role: "alert" }, t("pfGoalScopeUnavailable")) : !rows.length ? h("p", { className: "muted" }, t("pfGoalNotFollowing")) : null,
        ...rows.map(schedule => {
          const card = scheduleCard({ id: schedule.id, name: schedule.name }, schedule);
          card.dataset.testid = "goal-follow-up-open";
          return card;
        }),
        scopeError ? h("button", { type: "button", className: "button secondary", "data-testid": "goal-follow-retry",
          onclick: () => void renderGoals(context, id) }, t("personalRetry"))
          : !rows.length && !goal.completed ? h("button", { type: "button", className: "button secondary", "data-testid": "goal-follow",
            onclick: () => context.draftChat(t("pfGoalFollowDraft", { id: goal.id, title: goal.title })) }, t("pfGoalFollow")) : null)];
    };
    // Decision 0105 (step 3, 3a): a goal changed here without the Host says so until the Host has it, and the page says when it goes.
    const waiting = (goal: Goal) => waitingToSync(goal.id) ? h("small", { className: "goal-waiting", "data-testid": "goal-waiting" }, t("editWaiting")) : null;
    // Kept with a goal listed (with none, nothing on the page can change without the Host), shown while the Host is away (showEditsLater()).
    const later = editsLater(), laterNote = editsOn() && state.goals.length ? h("p", { className: "muted goal-edits-later", "data-testid": "goal-edits-later",
      "data-edits-later": true, hidden: !later }, later ?? "") : null;
    const progress = (goal: Goal) => {
      if (!goal.todoIds.length) return t("goalNoLinkedTasks");
      const done = goal.todoIds.filter(key => todos.get(key)?.completed).length;
      return t("goalTaskProgress", { done, total: goal.todoIds.length });
    };
    if (id && !rich) {
      const goal = state.goals.find(item => item.id === id);
      if (!goal) { retired = true; throw new Error(t("goalGone")); }
      content.replaceChildren(h("a", { href: "#/goals", className: "personal-back", "data-testid": "goals-back" }, icon("back", 16), t("museGoals")),
        h("header", { className: "muse-goals-title" }, h("h1", {}, goal.title),
          h("button", { type: "button", className: "icon-button", "data-testid": "goal-edit", "aria-label": t("goalEdit"), onclick: () => void edit(goal) }, icon("pencil"))),
        h("div", { className: `goal-tracking${goal.completed ? " completed" : ""}` }, complete(goal, true), h("span", { "data-testid": "goal-state" }, t(goal.completed ? "goalCompleted" : "goalTracking"))),
        h("section", { className: "goal-detail-section" }, h("h2", {}, t("goalOutcome")), h("p", { "data-testid": "goal-outcome" }, goal.outcome)),
        h("section", { className: "goal-detail-section", "data-testid": "goal-detail-notes" }, h("h2", {}, t("goalNotes")), progressNotes(goal, followups(goal))),
        h("section", { className: "goal-detail-section" }, h("h2", {}, t("goalLinkedTasks")), h("p", { className: "muted", "data-testid": "goal-progress" }, progress(goal)),
          ...goal.todoIds.map(key => {
            const todo = todos.get(key);
            return todo ? h("a", { href: `#/todos/${key}`, className: "goal-linked-task" }, icon(todo.completed ? "check" : "clock", 16), todo.title)
              : h("p", { className: "muted", "data-testid": `goal-missing-${key}` }, t("goalMissingTask", { id: key.slice(0, 8) }));
          })),
        ...followSection(goal),
        h("p", { className: "muted small" }, t("goalNoAutomaticWork")),
        progressNotice, error, reload,
        h("div", { className: "goal-detail-actions" },
          h("button", { type: "button", className: "button primary", "data-testid": "goal-ask",
            onclick: () => context.draftChat(t("goalDelegateDraft", { id: goal.id, title: goal.title, outcome: goal.outcome })) }, t("goalAsk")),
          h("button", { type: "button", className: "button danger-text", "data-testid": "goal-delete", onclick: async () => {
            if (await ask({ title: t("goalDelete"), message: t("goalDeleteBody", { title: goal.title }), confirm: t("delete"), destructive: true }) !== "confirm") return;
            await mutate(() => api(`/api/goals/${goal.id}`, { method: "DELETE", json: { expectedRevision: goal.revision }, waits: true }), () => { location.hash = "#/goals"; });
          } }, t("delete"))));
    } else if (document.documentElement.hasAttribute("data-rich-pages")) {
      // Rich pages (decision 0041): Muse's Goals list, menus and chat-led Create a goal.
      const prefs = { subtitles: localStorage.getItem("ox.goals.subtitles") !== "off", sort: localStorage.getItem("ox.goals.sort") === "on" };
      const rerender = () => void renderGoals(context, null);
      const more = h("button", { type: "button", className: "icon-button muse-goals-menu", "aria-label": t("moreOptions"), "data-testid": "goals-menu",
        onclick: () => menu(more, [
          { label: t("goalShowSubtitles"), checked: prefs.subtitles, testID: "goals-subtitles", run: () => { localStorage.setItem("ox.goals.subtitles", prefs.subtitles ? "off" : "on"); rerender(); } },
          { label: t("goalSortAuto"), checked: prefs.sort, testID: "goals-sort", run: () => { localStorage.setItem("ox.goals.sort", prefs.sort ? "off" : "on"); rerender(); } },
          { label: t("goalCompletedGoals"), testID: "goal-show-completed", run: () => {
            showCompleted = !showCompleted;
            // Bring the completed section into view; it sits below the active goals.
            void renderGoals(context, null).then(() => { if (showCompleted) document.querySelector(".goal-completed-heading")?.scrollIntoView({ block: "start", behavior: jumpBehavior() }); });
          } },
        ]) }, icon("more"));
      const status = (goal: Goal) => goal.notes.split("\n").map(line => line.trim()).filter(Boolean).at(-1) ?? goal.outcome;
      const epoch = getContentEpoch();
      const draft = async (goal: Goal, subgoal: boolean, detail?: ReturnType<typeof sheet>) => {
        const route = location.hash;
        const current = () => here() && location.hash === route && (!detail || detail.open() && detail.dialog.isConnected);
        if (opening || busy || !current()) return;
        const container = detail?.dialog ?? content, header = container.querySelector("header")!;
        const progress = h("p", { className: "dialog-progress", role: "status" }, h("span", { className: "spinner" }), t("personalLoading"));
        const live = () => epoch !== undefined && epoch === getContentEpoch() && !offlineStart() && !copyPreview();
        opening = true;
        container.querySelector(".goal-draft-feedback")?.remove();
        header.after(progress);
        lock(true);
        try {
          if (!live()) throw new APIError(409, t("goalDraftChanged"));
          const fresh = await api<Goal>(`/api/goals/${encodeURIComponent(goal.id)}`, { live: true, cache: "no-store", signal: AbortSignal.timeout(12_000) });
          if (!current()) return;
          if (!live() || !fresh || fresh.id !== goal.id || fresh.revision !== goal.revision || fresh.title !== goal.title ||
            fresh.outcome !== goal.outcome || fresh.completed !== goal.completed) throw new APIError(409, t("goalDraftChanged"));
          detail?.retire();
          context.draftChat(subgoal ? t("goalSubgoalDraft", { title: fresh.title }) :
            t("goalDelegateDraft", { id: fresh.id, title: fresh.title, outcome: fresh.outcome }));
        } catch (failure) {
          if (!current()) return;
          const message = failure instanceof APIError && failure.status === 404 ? t("goalGone") :
            failure instanceof APIError && failure.status === 409 ? t("goalDraftChanged") : t("goalDraftFailed");
          const refresh = h("button", { type: "button", className: "button secondary", "data-testid": "goal-draft-refresh",
            onclick: () => { detail?.close(); if (!id) rerender(); } }, t("todoReload"));
          header.after(h("div", { className: "goal-draft-feedback" },
            h("p", { role: "alert", "data-testid": "goal-draft-error" }, message), refresh));
          refresh.focus();
          refresh.scrollIntoView({ block: "center" });
        } finally {
          opening = false;
          progress.remove();
          if (here()) lock(false);
        }
      };
      const goalActions = (goal: Goal, detail?: ReturnType<typeof sheet>): MenuItem[] => [
            { label: t("discoveryDiscuss"), icon: "chat", testID: "goal-discuss", run: () => void draft(goal, false, detail) },
            { label: t("rename"), icon: "pencil", testID: "goal-rename", run: async () => {
              const title = await ask({ title: t("goalRename"), input: { value: goal.title, label: t("goalTitle") }, confirm: t("save") });
              // From the goal dialog, the dialog reopens with the new title (it used to close).
              if (title?.trim() && title.trim() !== goal.title) await mutate(() => api(`/api/goals/${goal.id}`, { method: "PATCH", json: { expectedRevision: goal.revision, title: title.trim() }, waits: true }),
                detail ? () => { detail.close(); void renderGoals(context, goal.id); } : undefined);
            } },
            { label: t("goalAddSubgoal"), icon: "plus", testID: "goal-subgoal", run: () => void draft(goal, true, detail) },
            { label: t(goal.completed ? "goalReopenShort" : "goalCompleteShort"), icon: "check", testID: "goal-complete-menu",
              run: () => { detail?.close(); void mutate(() => api(`/api/goals/${goal.id}`, { method: "PATCH", json: { expectedRevision: goal.revision, completed: !goal.completed }, waits: true })); } },
            { label: t("delete"), icon: "trash", destructive: true, testID: "goal-delete-menu", run: async () => {
              if (await ask({ title: t("goalDelete"), message: t("goalDeleteBody", { title: goal.title }), confirm: t("delete"), destructive: true }) !== "confirm") return;
              detail?.close(); await mutate(() => api(`/api/goals/${goal.id}`, { method: "DELETE", json: { expectedRevision: goal.revision }, waits: true }));
            } },
          ];
      const rowMenu = (goal: Goal) => {
        const button: HTMLButtonElement = h("button", { type: "button", className: "icon-button goal-row-more", "aria-label": `${t("moreOptions")}: ${goal.title}`, "data-testid": `goal-row-menu-${goal.id}`,
          onclick: () => menu(button, goalActions(goal)) }, icon("more", 18));
        return button;
      };
      // Muse: a goal opens as a dialog over the list: title, description, what's active for it, and its dated activity
      const activeTasks = (goal: Goal): ScheduledTask[] => [
        ...goal.todoIds.flatMap(key => { const todo = todos.get(key); return todo && !todo.completed && todo.reminder === "pending" && todo.dueAt ? [{ kind: "reminder" as const, todo: todo as unknown as ReminderTodo }] : []; }),
        ...(schedules ?? []).filter(row => (goal.scheduleIds ?? []).includes(row.id) || row.goal?.id === goal.id).filter(row => !["completed", "expired"].includes(row.state))
          .map(schedule => ({ kind: "schedule" as const, schedule })),
      ];
      const activityOf = (goal: Goal) => {
        if (goal.activity?.length) return goal.activity;
        const lines = goal.notes.split("\n").map(line => line.trim()).filter(Boolean);
        return [...lines.slice(1).reverse().map(detail => ({ at: goal.updatedAt, kind: "update" as const, headline: "", detail })),
          { at: goal.createdAt, kind: "created" as const, headline: "", detail: lines[0] ?? "" }];
      };
      const openGoal = (goal: Goal) => {
        const view = sheet({ testID: "goal-dialog", className: "goal-dialog", label: goal.title, onClose: leaveGoalLink });
        view.dialog.setAttribute("role", "dialog");
        const actions: HTMLButtonElement = h("button", { type: "button", className: "icon-button goal-dialog-tool", "aria-label": t("goalActions"), title: t("goalActions"), "data-testid": "goal-dialog-menu",
          onclick: () => { if (!opening && !busy) menu(actions, goalActions(goal, view)); } }, icon("more", 18));
        const tasks = activeTasks(goal);
        const days = new Map<string, { label: string; entries: ReturnType<typeof activityOf> }>();
        for (const entry of activityOf(goal)) {
          const at = new Date(entry.at), key = at.toDateString();
          if (!days.has(key)) days.set(key, { label: at.toLocaleDateString(region(), { month: "short", day: "numeric" }), entries: [] });
          days.get(key)!.entries.push(entry);
        }
        view.dialog.append(
          h("header", { className: "goal-dialog-head" }, h("h2", {}, goal.title),
            h("div", { className: "goal-dialog-tools" }, actions,
              h("button", { type: "button", className: "icon-button goal-dialog-tool", "aria-label": t("close"), title: t("close"), "data-testid": "goal-dialog-close", onclick: () => view.close() }, icon("close", 18)))),
          h("p", { className: "goal-description", "data-testid": "goal-description" }, goal.outcome));
        if (!schedules) view.dialog.append(h("div", { className: "goal-draft-feedback" },
          h("p", { role: "alert", "data-testid": "goal-tasks-error" }, t("goalSchedulesFailed")),
          h("button", { type: "button", className: "button secondary", "data-testid": "goal-reload-tasks",
            onclick: () => { if (here() && view.open()) { view.retire(); void renderGoals(context, goal.id); } } }, t("museRetry"))));
        if (tasks.length) view.dialog.append(h("section", { className: "goal-active", "data-testid": "goal-active" },
            h("div", { className: "goal-active-label" }, t(tasks.some(task => task.kind === "schedule" && task.schedule.state === "paused") ? "goalLinkedTasks" : "goalActive")),
            ...tasks.map(task => {
              const key = task.kind === "reminder" ? task.todo.id : task.schedule.id;
              return h("button", { type: "button", className: "goal-active-row", "data-testid": `goal-active-${key}`, onclick: () => openTaskDialog(task, () => { view.close(); void renderGoals(context, null); }) },
                h("span", { className: "goal-active-icon", "aria-hidden": "true" }, icon("clock", 20)),
                h("span", {}, h("strong", {}, task.kind === "reminder" ? task.todo.title : task.schedule.name),
                  h("small", {}, `${t(task.kind === "reminder" ? "taskReminderKind" : "taskScheduleKind")} · ${task.kind === "schedule" && task.schedule.state === "paused" ? t("taskPaused") : taskNext(task)}`)));
            })));
        view.dialog.append(
          h("section", { className: "goal-activity", "data-testid": "goal-activity" }, h("h2", {}, t("goalActivity")),
            ...[...days.values()].map(day => h("div", { className: "goal-activity-day" }, h("h3", {}, day.label),
              ...day.entries.map(entry => h("div", { className: "goal-activity-entry" }, h("span", { className: "goal-activity-mark", "aria-hidden": "true" }, icon("check", 12)),
                h("div", {}, h("strong", {}, entry.kind === "created" ? t("goalAdded", { title: goal.title }) : entry.headline || entry.detail),
                  entry.detail && (entry.kind === "created" || entry.headline) ? h("p", {}, entry.detail) : null)))))));
        return view;
      };
      // Decision 0105 (step 3, 3e): deleted here without the Host and changed there since, it's back with the Host's question until it's answered.
      const asks = (goal: Goal) => deleteAsks(goal.id) ? h("div", { className: "delete-asks", "data-testid": `goal-asks-${goal.id}` }, h("span", { className: "delete-asks-line" }, deleteAsksLine()),
        h("div", { className: "delete-asks-actions" },
          h("button", { type: "button", className: "button danger small", "data-testid": `goal-asks-delete-${goal.id}`, onclick: () => void answerDelete(goal.id, true).then(rerender) },
            t("delete")),
          h("button", { type: "button", className: "button secondary small", "data-testid": `goal-asks-keep-${goal.id}`, onclick: () => void answerDelete(goal.id, false).then(rerender) },
            t("editKeep")))) : null;
      const row = (goal: Goal) => h("div", { className: "muse-goal-row rich-goal-row", "data-testid": `goal-row-${goal.id}` }, complete(goal),
        h("button", { type: "button", className: "goal-open", "data-testid": `goal-open-${goal.id}`, onclick: () => openGoal(goal) },
          h("strong", {}, goal.title), from(goal), waiting(goal), prefs.subtitles ? h("span", { className: "goal-row-status" }, status(goal)) : null), rowMenu(goal), asks(goal));
      const order = (goals: Goal[]) => prefs.sort ? [...goals].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) : goals;
      const tracking = order(state.goals.filter(goal => !goal.completed)), completed = order(state.goals.filter(goal => goal.completed));
      const shown = expandedGoals ? tracking : tracking.slice(0, 10);
      const areas = [["health", "heart", "goalAreaHealth"], ["relationships", "users", "goalAreaRelationships"], ["finance", "dollar", "goalAreaFinance"], ["career", "briefcase", "goalAreaCareer"],
        ["interests", "palette", "goalAreaInterests"], ["productivity", "laptop", "goalAreaProductivity"], ["else", "checkSquare", "goalAreaElse"]] as const;
      content.replaceChildren(h("header", { className: "muse-goals-title" }, h("h1", {}, t("museGoals")), more),
        h("div", { className: "goal-tracking" }, h("span", { className: "goal-tracking-dot", "aria-hidden": "true" }), t("goalTracking")), ...laterNote ? [laterNote] : [],
        ...(tracking.length ? shown.map(row) : [h("p", { className: "muted goals-empty", "data-testid": "goals-empty" }, t("goalEmpty"))]),
        ...(tracking.length > shown.length ? [h("button", { type: "button", className: "goals-show-more", "data-testid": "goals-show-more", onclick: () => { expandedGoals = true; rerender(); } },
          icon("grip", 16), t("goalShowMore", { count: tracking.length - shown.length }))] : []),
        ...(showCompleted && completed.length ? [h("h2", { className: "goal-completed-heading" }, t("goalCompleted")), ...completed.map(row)] : []),
        h("section", { className: "goal-create", "data-testid": "goal-create" }, h("h2", {}, t("goalCreate")),
          ...areas.map(([key, name, label]) => { const area = t(label); return h("button", { type: "button", className: "goal-create-row", "data-testid": `goal-create-${key}`, onclick: async () => {
            const go = await formDialog({ title: key === "else" ? t("goalCreateAny") : t("goalCreateTitle", { area: area.toLocaleLowerCase() }), message: t("goalCreateBody"), confirm: t("feedLetsDo"), testID: "goal-create-dialog", submit: async () => {} });
            if (go && here() && epoch === getContentEpoch()) context.draftChat(key === "else" ? t("goalCreateDraftAny") : t("goalCreateDraft", { area: area.toLocaleLowerCase() }));
          } }, icon(name, 22), h("span", {}, area), icon("chevron", 18)); })),
        progressNotice, error, reload);
      const linked = id ? state.goals.find(item => item.id === id) : undefined;
      if (id && !linked) { leaveGoalLink(); toast(t("goalGone")); }
      if (linked) queueMicrotask(() => { if (here() && !document.querySelector('dialog[open][data-testid="goal-dialog"]')) openGoal(linked); });
    } else {
      const more = h("button", { type: "button", className: "icon-button muse-goals-menu", "aria-label": t("moreOptions"), "data-testid": "goals-menu",
        onclick: () => menu(more, [
          { label: t(showCompleted ? "goalHideCompleted" : "goalShowCompleted"), icon: "check", testID: "goal-show-completed",
            run: () => { showCompleted = !showCompleted; void renderGoals(context, null); } },
        ]) }, icon("more"));
      const list = (goals: Goal[]) => goals.map(goal => h("div", { className: "muse-goal-row" }, complete(goal),
        h("button", { type: "button", className: "goal-open", "data-testid": `goal-open-${goal.id}`, onclick: () => { location.hash = goalHash(goal.id); } },
          h("strong", {}, goal.title), from(goal), waiting(goal), h("span", {}, goal.outcome), goal.todoIds.length ? h("small", {}, progress(goal)) : null,
          planning ? h("small", { "data-testid": `goal-follow-state-${goal.id}` }, t(scopeError ? "pfGoalScopeUnavailable" : following(goal) ? "pfGoalFollowing" : "pfGoalNotFollowing")) : null)));
      const tracking = state.goals.filter(goal => !goal.completed), completed = state.goals.filter(goal => goal.completed);
      content.replaceChildren(h("header", { className: "muse-goals-title" }, h("h1", {}, t("museGoals")), more),
        h("div", { className: "goal-tracking" }, h("span", { className: "goal-tracking-dot", "aria-hidden": "true" }), t("goalTracking")), ...laterNote ? [laterNote] : [],
        ...(tracking.length ? list(tracking) : [h("p", { className: "muted goals-empty", "data-testid": "goals-empty" }, t("goalEmpty"))]),
        ...(showCompleted && completed.length ? [h("h2", { className: "goal-completed-heading" }, t("goalCompleted")), ...list(completed)] : []),
        progressNotice, error, reload);
    }
    page.setAttribute("data-loaded", "true");
  } catch (failure) {
    if (!here()) return;
    issue = true;
    keepSnapshot = !!retained && !retired && !(failure instanceof APIError && [401, 403, 404].includes(failure.status));
    const message = h("p", { className: "form-error", role: "alert", "data-testid": "goals-error" },
      keepSnapshot ? `${t("goalReadStale")}\n\n${describe(failure)}` : readFailure(failure, describe));
    const retry = h("button", { type: "button", className: "button secondary", "data-testid": "goals-retry", onclick: () => void renderGoals(context, id) }, t("museRetry"));
    if (keepSnapshot) feedback.replaceChildren(h("div", { className: "goal-read-feedback-content" }, message, retry));
    else content.replaceChildren(h("h1", {}, t("museGoals")), message, retry,
      ...(id ? [h("a", { href: "#/goals", className: "personal-back", "data-testid": "goals-back" }, icon("back", 16), t("museGoals"))] : []));
  } finally {
    if (here()) {
      if (keepSnapshot) retained!.setAttribute("aria-busy", "false");
      else { page.setAttribute("aria-busy", "false"); context.main.replaceChildren(page); page.scrollTop = scroll; }
      if (document.activeElement === document.body) {
        returnFocus(focused);
        if (document.activeElement === document.body && focused instanceof HTMLElement && ["goals-retry", "goal-action-reload"].includes(focused.dataset.testid ?? "")) {
          context.main.querySelector<HTMLElement>('[data-testid="goal-edit"],[data-testid="goals-menu"],[data-testid="goals-back"]')?.focus({ preventScroll: true });
        }
      }
    }
  }
}

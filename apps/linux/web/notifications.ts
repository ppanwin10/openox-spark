import { api, APIError, ask, clearInfoToasts, placeToasts, sheet } from "./client";
import { h, icon } from "./dom";
import { hostText, locale, t } from "./i18n";
import type { InboxNotice } from "@openox/agent/linux";
import { noticeTask } from "../../../packages/agent/src/adapters/linux/notice-target";

type Support = "ready" | "app" | "homeScreen" | "insecure" | "unsupported";
type PushState = { publicKey: string; subscribed: boolean };
/** Decision 0081: with the Host's offline copy, the same worker also keeps the Host's one-file page; its address says so, and without it nothing new runs.
 * Decision 0107 (2d-1): with kept Space pages, it holds a kept page a frame shows (`kept=1`). */
const offlineWorker = "ox.offlineWorker", keptWorker = "ox.keptWorker";
const worker = () => localStorage.getItem(offlineWorker) ? `/api/push/worker.js?offline=1${localStorage.getItem(keptWorker) ? "&kept=1" : ""}` : "/api/push/worker.js";
const dismissed = new Set<string>();
// Rich pages: a dismissed banner stays dismissed after a reload (the last 50).
const dismissedKey = "ox.dismissed-alerts";
const richPages = () => document.documentElement.hasAttribute("data-rich-pages");
const savedDismissals = () => { try { const value = JSON.parse(localStorage.getItem(dismissedKey) ?? "[]"); return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []; } catch { return []; } };
const saveDismissal = (id: string) => { try { localStorage.setItem(dismissedKey, JSON.stringify([...savedDismissals().filter(item => item !== id), id].slice(-50))); } catch {} };
// Rich pages: the banner has its own spot (above the phone tab bar, at the top on desktop), never inside a dialog.
const alertRegion = () => document.querySelector<HTMLElement>(".proactive-alerts") ?? document.body.appendChild(h("div", { className: "proactive-alerts" }));

export function clearForegroundNotices() {
  document.querySelectorAll("[data-proactive-alert]").forEach(element => element.remove());
  dismissed.clear();
}

export function showForegroundNotices(notices: InboxNotice[], open: (notice: InboxNotice) => void, refresh: () => void) {
  const kept = richPages() ? new Set(savedDismissals()) : new Set<string>();
  const notice = notices.find(item => noticeTask(item.tag) && !item.readAt && !item.cancelledAt && !dismissed.has(item.id) && !kept.has(item.id));
  const existing = document.querySelector<HTMLElement>("[data-proactive-alert]");
  if (existing?.dataset.proactiveAlert === notice?.id) return;
  existing?.remove();
  if (!notice) return;
  const todo = noticeTask(notice.tag)?.kind === "todo";
  const body = notice.body[locale], title = notice.title[locale];
  const alert = h("div", { className: "toast proactive-alert", role: todo ? "alert" : "status", "data-testid": "proactive-alert", "data-proactive-alert": notice.id },
    icon(todo ? "clock" : "chat", 18),
    h("div", { className: "toast-copy" }, h("strong", {}, t(todo ? "pfReminder" : "pfGoalUpdate")),
      h("p", { className: "proactive-alert-body" }, todo ? body : title)),
    !todo && body.trim() && body.trim() !== title.trim() ? h("p", { className: "proactive-alert-finding" }, body) : null,
    h("button", { type: "button", className: "button secondary small", "data-testid": "proactive-alert-open", onclick: () => open(notice) }, t("pfOpen")),
    h("button", { type: "button", className: "toast-close", "aria-label": t("dismiss"), title: t("dismiss"), "data-testid": "proactive-alert-dismiss",
      onclick: () => { dismissed.add(notice.id); if (richPages()) saveDismissal(notice.id); alert.remove(); refresh(); } }, icon("close", 16)));
  (richPages() ? alertRegion() : placeToasts()).append(alert);
}

const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(key.length / 4) * 4, "=")), character => character.charCodeAt(0));

export function pushSupport(): Support {
  if (document.documentElement.hasAttribute("data-native-app")) return "app";
  if (!isSecureContext) return "insecure";
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "ready";
  return apple() && !standalone() ? "homeScreen" : "unsupported";
}

async function subscription(publicKey: string) {
  await navigator.serviceWorker.register(worker(), { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const key = keyBytes(publicKey);
  const current = await registration.pushManager.getSubscription();
  const existing = current?.options.applicationServerKey ? new Uint8Array(current.options.applicationServerKey) : null;
  if (current && existing && existing.length === key.length && existing.every((value, index) => value === key[index])) return current;
  await current?.unsubscribe();
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

const save = async (publicKey: string) =>
  api<PushState>("/api/push", { method: "PUT", json: { ...(await subscription(publicKey)).toJSON(), language: locale } });

export async function syncPush() {
  if (pushSupport() !== "ready" || Notification.permission !== "granted") return;
  const state = await api<PushState>("/api/push");
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!state.subscribed && !await registration?.pushManager.getSubscription()) return;
  await save(state.publicKey);
}

export function watchNotificationClicks(open: (hash: string) => void) {
  navigator.serviceWorker?.addEventListener("message", event => {
    const data = event.data as { type?: unknown; hash?: unknown } | null;
    if (data?.type === "open" && typeof data.hash === "string" && /^#\/[\w/-]*$/.test(data.hash)) open(data.hash);
  });
}

export async function closeReadNotifications(ids?: readonly string[]) {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration) return;
    for (const notification of await registration.getNotifications()) {
      const data: unknown = notification.data;
      if (!data || typeof data !== "object" || !("noticeId" in data) || typeof data.noticeId !== "string") continue;
      const id = data.noticeId;
      if (ids) { if (ids.includes(id)) notification.close(); continue; }
      try {
        const notice = await api<{ readAt: string | null; cancelledAt: string | null }>(`/api/notifications/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(5_000) });
        if ((notice.readAt !== null && typeof notice.readAt !== "string") || (notice.cancelledAt !== null && typeof notice.cancelledAt !== "string")) {
          throw new Error("The Host returned invalid notification state.");
        }
        if (notice.readAt !== null || notice.cancelledAt !== null) notification.close();
      } catch (error) {
        if (error instanceof APIError && [401, 403, 404].includes(error.status)) notification.close();
        else console.warn("Could not check a shown notification's read state", error);
      }
    }
  } catch (error) { console.warn("Local notification cleanup is unavailable", error); }
}

type ReminderScope = { connection: string; device: string; epoch: number };
type ReminderPreference = { defaultReminderTime: string | null; scope?: ReminderScope };

export function openNotifications(currentScope?: (scope: ReminderScope) => boolean) {
  let savingPreference = false, preferenceDirty = false;
  const view = sheet({ testID: "notifications", className: `notifications-sheet${currentScope ? " checked-notifications" : ""}`, label: t("notifications"),
    canClose: async () => !savingPreference && (!preferenceDirty
      || await ask({ title: t("discardChanges"), message: t("todoCloseBody"), confirm: t("discard"), destructive: true }) === "confirm") });
  const body = h("div", { className: "stay-notified" });
  view.dialog.append(h("div", { className: "sheet-head" }, h("h2", { className: "sheet-title" }, t("notifications")),
    h("div", { className: "sheet-tools" }, h("button", { type: "button", className: "icon-button", "aria-label": t("close"), title: t("close"), "data-testid": "notifications-close",
      onclick: () => void view.attempt() }, icon("close", 20)))), body);
  if (document.documentElement.hasAttribute("data-proactive")) {
    clearInfoToasts();
    const path = currentScope ? "/api/todos/preferences?review=1" : "/api/todos/preferences";
    let baseline: ReminderPreference | undefined, uncertain = false;
    const time = h("input", { type: "time", name: "reminder-time", className: "field", disabled: true, "aria-label": t("pfDefaultTime"), "data-testid": "reminder-default-time" });
    const status = h("p", { className: "personal-note", role: "status", "data-testid": "reminder-default-status" });
    const error = h("p", { className: "form-error", role: "alert", hidden: true, "data-testid": "reminder-default-error" });
    const lock = (busy: boolean) => {
      savingPreference = busy; preferenceDirty = baseline !== undefined && ((time.value || null) !== baseline.defaultReminderTime || time.validity.badInput);
      time.disabled = busy || baseline === undefined;
      save.disabled = busy || baseline === undefined || !preferenceDirty || uncertain || !time.validity.valid;
      save.formNoValidate = !time.value && time.validity.valid;
      clear.disabled = time.disabled || (!time.value && !time.validity.badInput);
      check.disabled = busy;
      form.setAttribute("aria-busy", String(busy));
    };
    const valid = (value: ReminderPreference) => {
      if (!value || value.defaultReminderTime !== null && (typeof value.defaultReminderTime !== "string" ||
          !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.defaultReminderTime)) ||
          currentScope && (!value.scope || !currentScope(value.scope))) throw new Error(t("pfDefaultUnavailable"));
      return value;
    };
    const latest = async () => valid(await api<ReminderPreference>(path, { signal: AbortSignal.timeout(10_000),
      ...(currentScope && { live: true, cache: "no-store", redirect: "error" }) }));
    const read = async (initial: boolean) => {
      lock(true); error.hidden = true; status.textContent = "";
      try {
        const current = await latest();
        if (!view.open()) return;
        baseline = current;
        if (initial) time.value = current.defaultReminderTime ?? "";
        uncertain = false; check.hidden = true;
        status.textContent = initial ? "" : (time.value || null) === current.defaultReminderTime ? t("pfDefaultChecked") :
          t("pfDefaultDifferent", { time: current.defaultReminderTime ?? t("pfAskEachTime") });
      } catch (failure) {
        if (view.open()) {
          error.textContent = currentScope ? t("pfDefaultUnavailable") : hostText(failure instanceof Error ? failure.message : String(failure));
          error.hidden = false; check.hidden = false;
        }
      } finally { if (view.open()) lock(false); }
    };
    const check = h("button", { type: "button", className: "button secondary", hidden: true, "data-testid": "reminder-default-check",
      onclick: () => void read(baseline === undefined) }, t("pfDefaultCheck"));
    const save = h("button", { type: "submit", className: currentScope ? "button primary" : "button secondary", disabled: true, "data-testid": "reminder-default-save" }, t("save"));
    const edited = () => { if (!savingPreference) { status.textContent = ""; lock(false); } };
    const clear = h("button", { type: "button", className: "button secondary", disabled: true, "data-testid": "reminder-default-clear",
      onclick: () => { time.value = ""; edited(); } }, t("pfAskEachTime"));
    const form = h("form", { className: "reminder-preferences", onsubmit: async (event: Event) => {
      event.preventDefault();
      if (savingPreference || !preferenceDirty || uncertain || !baseline || !time.validity.valid) return;
      lock(true); error.hidden = true; status.textContent = "";
      try {
        const value = time.value || null;
        if (currentScope) valid(baseline);
        const receipt = valid(await api<ReminderPreference>(path, { method: "PATCH", signal: AbortSignal.timeout(10_000),
          json: { defaultReminderTime: value, ...(currentScope && { review: baseline }) }, ...(currentScope && { redirect: "error" }) }));
        if (!view.open()) return;
        if (currentScope && receipt.defaultReminderTime !== value) throw new Error(t("pfDefaultSaveUnknown"));
        const current = currentScope ? await latest() : receipt;
        if (!view.open()) return;
        baseline = current; check.hidden = true;
        status.textContent = current.defaultReminderTime === value ? t("saved") : t("pfDefaultDifferent", { time: current.defaultReminderTime ?? t("pfAskEachTime") });
      } catch (failure) {
        if (!view.open()) return;
        uncertain = !!currentScope || !(failure instanceof APIError) || failure.status >= 500 || failure.status === 408;
        error.textContent = currentScope && failure instanceof APIError && failure.status === 409 ? t("pfDefaultChanged") :
          uncertain ? t("pfDefaultSaveUnknown") : hostText(failure instanceof Error ? failure.message : String(failure));
        error.hidden = false; check.hidden = !uncertain;
      } finally { if (view.open()) lock(false); }
    } }, h("label", { className: "stack" }, h("span", { className: "label" }, t("pfDefaultTime")), time),
    h("p", { className: "personal-note" }, t(currentScope ? "pfDefaultWorkspace" : "pfDefaultHint")), h("div", { className: "button-row" }, currentScope ? clear : null, save, check), status, error);
    time.addEventListener("input", edited);
    view.dialog.insertBefore(form, body);
    void read(true);
  }
  const show = (message: string, control: Node | null, error = "") => body.replaceChildren(
    h("div", { className: "stay-notified-head" }, h("h3", { className: "stay-notified-title" }, t("stayNotified")), h("p", { className: "stay-notified-message", "data-testid": "notifications-message" }, message)),
    ...(control ? [control] : []), ...(error ? [h("p", { className: "form-error", role: "alert", "data-testid": "notifications-error" }, error)] : []));
  const note = (text: string) => h("p", { className: "stay-notified-state", "data-testid": "notifications-state" }, text);
  const render = async (error = "") => {
    const support = pushSupport();
    if (currentScope && support === "app") {
      show(t("notifyPaired"), note(t("notifyActivity")));
      return;
    }
    if (support !== "ready") {
      show(t("notifyIntro"), note(support === "app" ? t("notifyApp") : support === "homeScreen" ? t("notifyHomeScreen") : support === "insecure" ? t("notifyInsecure") : t("notifyUnsupported")));
      return;
    }
    if (Notification.permission === "denied") { show(t("notifyDenied"), null); return; }
    const state = await api<PushState>("/api/push").catch(() => null);
    if (!view.open()) return;
    if (Notification.permission === "granted" && state?.subscribed) { show(t("notifyOn"), note(t("notifyAlreadyOn"))); return; }
    let busy = false;
    const allow: HTMLButtonElement = h("button", { type: "button", className: currentScope ? "button primary" : "permission-allow", "aria-label": t("allowNotifications"), "data-testid": "notifications-allow",
      onclick: async () => {
        if (busy) return;
        busy = true;
        allow.disabled = true;
        try {
          if (await Notification.requestPermission() === "granted") await save(state?.publicKey ?? (await api<PushState>("/api/push")).publicKey);
          if (view.open()) await render();
        } catch (failure) {
          if (view.open()) await render(t("notifyFailed", { message: failure instanceof Error ? failure.message : String(failure) }));
        }
      } }, t(currentScope ? "allowNotifications" : "allow"));
    if (currentScope) { show(t("notifyIntro"), allow, error); return; }
    show(t("notifyIntro"), h("div", { className: "permission-prompt" },
      h("div", { className: "permission-card" }, h("p", { className: "permission-title" }, t("notifyPromptTitle")),
        h("div", { className: "permission-actions" }, h("span", { className: "permission-deny", "aria-hidden": "true" }, t("dontAllow")), allow)),
      h("span", { className: "permission-pointer", "aria-hidden": "true" }, icon("chevron", 14))), error);
  };
  void render();
}

/** Decision 0081: a browser keeps the Host's one-file page in its service worker (HTTPS or this computer), which opens it when a page load fails or the
 * Host doesn't answer. The page names its build, so an unchanged page isn't fetched again. `kept` (decision 0107, 2d-1): the worker holds kept Space pages too. */
export async function keepOfflinePage(kept = false) {
  if (!("serviceWorker" in navigator) || !isSecureContext) return;
  try {
    localStorage.setItem(offlineWorker, "1");
    if (kept) localStorage.setItem(keptWorker, "1"); else localStorage.removeItem(keptWorker);
    const registration = await navigator.serviceWorker.register(worker(), { scope: "/" });
    const active = registration.active ?? (await navigator.serviceWorker.ready).active;
    active?.postMessage({ type: "offline-page", build: document.querySelector<HTMLMetaElement>('meta[name="openox-web"]')?.content ?? null });
  } catch {}
}
/** The Host's gate is off: the worker forgets the page, and goes back to the plain worker (or away, without notifications). */
export async function dropOfflinePage() {
  if (!localStorage.getItem(offlineWorker) || !("serviceWorker" in navigator)) return;
  localStorage.removeItem(offlineWorker);
  localStorage.removeItem(keptWorker);
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    registration?.active?.postMessage({ type: "offline-page", drop: true });
    if (!registration) return;
    if (await registration.pushManager.getSubscription()) await navigator.serviceWorker.register(worker(), { scope: "/" });
    else await registration.unregister();
  } catch {}
}

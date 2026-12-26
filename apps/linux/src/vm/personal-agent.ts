import { noticeConversationID, noticeTask, OxError, todoDeleteSchema, todoInput, type FunctionCall, type InboxNotice, type InboxStore } from "@openox/agent/linux";
import { HTTPError, json, payload } from "../http";
import { editOrderEnabled, museParityEnabled, nativeUpdatesEnabled, notificationSettingsEnabled, personalAgentEnabled, proactiveAgentEnabled } from "../config";
import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { Approvals } from "./approvals";
import type { VMContext, VMFactory, VMRoute } from "./context";
import { FunctionApprovals } from "./skills-approval";
import { FollowThroughRuns } from "./follow-through";
import { localTimeInstants, parseISODate, validTimeZone, validVisibility } from "./schedules-recurrence";
import { isObject } from "./services/support";

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const statuses: Record<string, number> = { not_found: 404, conflict: 409, unavailable: 503, not_supported: 503, limit_exceeded: 409 };
const unread = (notice: InboxNotice) => notice.readAt === null && notice.cancelledAt === null;
const reminderTime = (value: unknown): value is string | null =>
  value === null || typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

async function reviewedPreference(context: VMContext, request: Request, owner?: string) {
  const current = async () => {
    if (!notificationSettingsEnabled()) throw new HTTPError(404, "Not found");
    if (!owner || requestChannels.has(request) || !sameOrigin(request) || !encryptedTransport(request) ||
        !await context.ownerActive?.(owner)) throw new HTTPError(403, "Use the direct paired workspace for reminders.");
    const epoch = context.contentEpoch?.();
    if (request.signal.aborted || context.contentBlocked?.() || epoch === undefined) throw new HTTPError(409, "Reopen the original workspace.");
    return { scope: { connection: context.profile().id, device: owner, epoch }, defaultReminderTime: context.settings().defaultReminderTime ?? null };
  };
  if (request.method === "GET") return json(await current());
  if (request.method !== "PATCH" || !notificationSettingsEnabled()) throw new HTTPError(404, "Not found");
  const input = await payload<unknown>(request, 2048);
  if (!isObject(input) || Object.keys(input).length !== 2 || !reminderTime(input.defaultReminderTime) ||
      !isObject(input.review) || Object.keys(input.review).length !== 2 || !reminderTime(input.review.defaultReminderTime) ||
      !isObject(input.review.scope) || Object.keys(input.review.scope).length !== 3)
    throw new HTTPError(400, "Choose HH:mm or clear the reviewed reminder time.");
  const expected = input.review.scope, previous = input.review.defaultReminderTime, next = input.defaultReminderTime;
  const verify = async (time: string | null) => {
    const value = await current(), scope = value.scope;
    if (scope.connection !== expected.connection || scope.device !== expected.device || scope.epoch !== expected.epoch ||
        value.defaultReminderTime !== time) throw new HTTPError(409, "Check the current reminder setting.");
    return value;
  };
  if (previous !== next) await context.updateSettings({ defaultReminderTime: next }, async () => { await verify(previous); });
  return json(await verify(next));
}

function reminderDisclosure(value: unknown) {
  if (!isObject(value) || Object.hasOwn(value, "completed")) return;
  const { title, dueAt, timeZone, plannedFor } = value;
  let timing: string;
  if (typeof dueAt === "string" && typeof timeZone === "string" && validTimeZone(timeZone) && plannedFor == null) {
    const instant = parseISODate(dueAt);
    if (instant === undefined) return;
    const parts = new Intl.DateTimeFormat("en", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", ...(instant % 60_000 ? { second: "2-digit" } : {}),
      ...(instant % 1_000 ? { fractionalSecondDigits: 3 } : {}), timeZoneName: "shortOffset" }).formatToParts(instant);
    const { year, month, day, hour, minute, second, fractionalSecond, timeZoneName } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    const clock = `${hour}:${minute}${second ? `:${second}` : ""}${fractionalSecond ? `.${fractionalSecond}` : ""}`;
    timing = `Requested reminder time: ${year}-${month}-${day} ${clock} ${timeZoneName} (${timeZone})`;
  } else if (dueAt === null && timeZone === null && isObject(plannedFor) && typeof plannedFor.date === "string" && plannedFor.date
    && typeof plannedFor.timeZone === "string" && validVisibility({ timeZone: plannedFor.timeZone, windows: [{ from: plannedFor.date }] })) {
    timing = `Planned for ${plannedFor.date} (${plannedFor.timeZone}); no reminder time set.`;
  } else return;
  return typeof title === "string" && title.trim() ? `Task: ${title.trim().replace(/\s+/g, " ")}\n${timing}` : timing;
}

function notificationConversation(url: URL) {
  const values = url.searchParams.getAll("conversationId");
  if (!values.length) return null;
  const id = noticeConversationID(`/#/c/${values[0]}`);
  if (values.length !== 1 || id === null) throw new HTTPError(400, "Send one canonical safe conversation ID.");
  return id;
}
function notificationCounts(notifications: InboxNotice[]) {
  const counts = new Map<number, number>();
  for (const notice of notifications) {
    const target = noticeConversationID(notice.targetUrl);
    if (target !== null && unread(notice)) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a - b).map(([id, unreadCount]) => ({ id, unreadCount }));
}
type ChatOf = (id: number) => Promise<{ title?: string; mainChat?: boolean; temporary?: boolean }>;
/** The chats the notices are about, as they now are, by id: a page names each notice's chat from these when its chat list leaves the chat out (Main chat
 * before its first message, a temporary chat, one past the list's first 500), so a chat that's there is never called unavailable. One that's gone isn't here. */
async function noticeChats(notifications: InboxNotice[], chatOf: ChatOf) {
  const ids = [...new Set(notifications.flatMap(notice => { const id = noticeConversationID(notice.targetUrl); return id === null ? [] : [id]; }))];
  const found = await Promise.all(ids.map(async id => [id, await chatOf(id).catch(() => undefined)] as const));
  return Object.fromEntries(found.flatMap(([id, chat]) => chat ? [[String(id), { title: chat.title ?? "", ...chat.mainChat ? { mainChat: true } : {},
    ...chat.temporary ? { temporary: true } : {} }]] : []));
}
async function notificationList(store: InboxStore, url: URL, attention: boolean, warning: string | null, chatOf: ChatOf) {
  const conversationId = notificationConversation(url), summary = url.searchParams.get("summary") === "1";
  const { notifications, unreadCount, limit } = await store.list();
  if (conversationId !== null) {
    const records = notifications.filter(notice => unread(notice) && noticeConversationID(notice.targetUrl) === conversationId);
    const ids = records.map(notice => notice.id), proactiveIds = records.filter(notice => noticeTask(notice.tag)).map(notice => notice.id);
    return { available: true, conversationId, unreadCount: ids.length, limit, ...(summary ? {} : { ids, ...(proactiveIds.length ? { proactiveIds } : {}) }), warning };
  }
  return { available: true, unreadCount, limit, ...(summary ? {} : { notifications, chats: await noticeChats(notifications, chatOf) }),
    ...(attention && summary ? { conversationCounts: notificationCounts(notifications) } : {}), warning };
}

export const personalAgentModule: VMFactory = (context: VMContext) => {
  const enabled = personalAgentEnabled(), attention = museParityEnabled(), planning = proactiveAgentEnabled();
  const approvals = FunctionApprovals.for(context.paths.state);
  const store = () => context.profile().todos;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let failure: string | null = null;
  let chain: Promise<void> = Promise.resolve();
  const changed = () => { context.emit({ type: "todos" }); context.emit({ type: "notifications" }); };
  const report = (error: unknown) => {
    failure = describe(error);
    context.logs.warning("todos", failure);
    context.emit({ type: "todos" });
    if (!closed) timer = setTimeout(() => void refresh(), 60_000);
  };
  const update = async () => {
    if (closed || context.contentBlocked?.()) return;
    clearTimeout(timer);
    const settings = context.settings(), away = new Set([...settings.phoneHeldReminders ?? [], ...settings.phoneMovedReminders ?? []]);
    const queued = await store().queueDue((todo, id) => {
      if (todo.dueAt === null) throw new OxError("unavailable", "This Todo reminder has no deadline.");
      return { id, tag: `todo-${todo.id}`, targetUrl: planning && todo.conversationId !== undefined ? `/#/c/${todo.conversationId}` : `/#/todos/${todo.id}`, urgency: "normal",
        title: { en: "Reminder", "zh-Hans": "提醒" }, body: { en: todo.title, "zh-Hans": todo.title }, occurredAt: todo.dueAt };
    }, todo => away.has(todo.id));
    for (const { todo, notice } of queued) {
      context.logs.info("todos", `reminder queued id=${todo.id}`);
      context.notify({ id: notice.id, tag: notice.tag, url: notice.targetUrl, urgency: notice.urgency,
        title: language => notice.title[language], body: language => notice.body[language] });
    }
    if (queued.length) changed();
    const pending = (await store().list()).flatMap(todo => todo.reminder === "pending" && todo.dueAt !== null && !away.has(todo.id) ? [Date.parse(todo.dueAt)] : []);
    // Decision 0082 (12b): This iPhone's app schedules the pending reminders as local notifications (the Host's timer doesn't run while it's suspended).
    if (context.deviceReminders) void context.deviceReminders().catch(error => context.logs.warning("todos", describe(error)));
    failure = null;
    if (pending.length && !closed) {
      const next = Math.min(...pending);
      timer = setTimeout(() => void refresh(), Math.min(Math.max(next - Date.now(), 100), 60_000));
    }
  };
  const refresh = () => {
    chain = chain.then(update).catch(report);
    return chain;
  };
  const route = (body: VMRoute): VMRoute => async (request, url, parts, owner) => {
    if (!enabled) {
      if (!parts.length && request.method === "GET" && !url.searchParams.has("conversationId")) return json({ available: false });
      throw new HTTPError(503, "The personal-agent preview is disabled on this Host.");
    }
    try { return await body(request, url, parts, owner); }
    catch (error) { throw error instanceof OxError ? new HTTPError(statuses[error.code] ?? 400, error.message) : error; }
  };
  const write = async (call: FunctionCall, title: string, operation: () => Promise<unknown>, proposal?: unknown) => {
    const job = FollowThroughRuns.for(context.paths.state).get(call.conversationId)?.task;
    if (planning && !job && (await call.profile.summary(call.conversationId)).temporary) throw new OxError("permission_denied", "Temporary conversations cannot save persistent plans or preferences.");
    const disclosure = planning ? reminderDisclosure(proposal) : undefined;
    await approvals.require(call, { action: call.name, title, ...(disclosure ? { disclosure } : {}) });
    call.signal.throwIfAborted();
    const result = await operation();
    context.logs.info("todos", `${call.name} by=agent`);
    changed();
    void refresh();
    return result;
  };
  const input = (call: FunctionCall) => { const { purpose: _purpose, id: _id, ...value } = call.args; return value; };
  const preferences = () => ({ defaultReminderTime: context.settings().defaultReminderTime ?? null });
  const compatible = (value: unknown) => {
    if (!planning && value !== null && typeof value === "object" && Object.hasOwn(value, "plannedFor")) {
      throw new OxError("not_supported", "Conversational planning is disabled on this Host.");
    }
    return value;
  };
  const planned = (input: unknown) => {
    if (!planning) return compatible(input);
    if (input === null || typeof input !== "object" || Array.isArray(input)) throw new OxError("invalid_argument", "Send the declared Todo fields.");
    const value = input as Record<string, unknown>;
    compatible(value);
    const { localDueAt, dueDate, ...rest } = value;
    if (localDueAt === undefined && dueDate === undefined) return rest;
    if (!planning) throw new OxError("not_supported", "Conversational planning is disabled on this Host.");
    if (typeof rest.timeZone !== "string" || localDueAt !== undefined && dueDate !== undefined || rest.dueAt !== undefined
      || dueDate !== undefined && (typeof dueDate !== "string" || !validVisibility({ timeZone: rest.timeZone, windows: [{ from: dueDate, until: dueDate }] }))) {
      throw new OxError("invalid_argument", "Choose one valid local date or date/time with the user's explicit IANA time zone.");
    }
    const time = preferences().defaultReminderTime;
    if (dueDate !== undefined && time === null) return { ...rest, dueAt: null, timeZone: null, plannedFor: { date: dueDate, timeZone: rest.timeZone } };
    const times = localTimeInstants(dueDate === undefined ? String(localDueAt) : `${dueDate}T${time}`, rest.timeZone);
    if (times.length !== 1) throw new OxError("invalid_argument", "This local time is invalid or ambiguous, including a daylight-saving gap or repeated hour.",
      "Ask for an unambiguous local time. Do not invent a time-zone offset.");
    return { ...rest, dueAt: new Date(times[0]!).toISOString(), plannedFor: null };
  };

  return {
    handlers: enabled ? {
      "ox.todo.list": async () => ({ todos: await store().list() }),
      "ox.todo.create": async call => {
        const requestID = call.requestID;
        if (!requestID) throw new OxError("invalid_state", "This Todo creation has no Host request identity.");
        const value = planned(input(call));
        const job = FollowThroughRuns.for(context.paths.state).get(call.conversationId)?.task;
        const source = job ? job.schedule.conversationId : call.conversationId;
        return write(call, "Create a Todo", () => store().create(value, requestID, planning && source !== null ? { conversationId: source } : undefined,
          job ? { verify: () => { call.signal.throwIfAborted(); job.check(); } } : {}), value);
      },
      "ox.todo.update": async call => {
        const value = planned(input(call));
        return write(call, "Update a Todo", () => {
          if (editOrderEnabled() && !call.page && !Approvals.for(context.paths.state).byPerson(call)
            && Object.keys(call.args).some(field => !["id", "purpose", "expectedRevision", "notes"].includes(field))) {
            throw new OxError("conflict", "Changing a to-do's title, completion or reminder requires a user request. No changes were made.");
          }
          return store().update(String(call.args.id), value);
        }, value);
      },
      "ox.todo.delete": async call => write(call, "Delete a Todo", () => store().delete(String(call.args.id), Number(call.args.expectedRevision))),
      ...(planning ? { "ox.todo.preferences": async (call: FunctionCall) => {
        if (!Object.hasOwn(call.args, "defaultReminderTime")) return preferences();
        const time = call.args.defaultReminderTime;
        if (!reminderTime(time)) throw new OxError("invalid_argument", "Choose HH:mm or clear the permanent reminder default.");
        return write(call, "Set default reminder time", async () => {
          await context.updateSettings({ defaultReminderTime: time });
          return preferences();
        });
      } } : {}),
    } : undefined,
    routes: {
      todos: route(async (request, url, parts, owner) => {
        if (parts.length === 1 && parts[0] === "preferences") {
          if (!planning) throw new HTTPError(503, "Conversational planning is disabled on this Host.");
          if (url.searchParams.has("review")) {
            if (url.search !== "?review=1") throw new HTTPError(400, "Check the original reminder setting.");
            return reviewedPreference(context, request, owner);
          }
          if (request.method === "GET") return json(preferences());
          if (request.method === "PATCH") {
            const value = await payload<Record<string, unknown>>(request);
            if (!value || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, "defaultReminderTime")
              || !reminderTime(value.defaultReminderTime)) {
              throw new HTTPError(400, "Choose HH:mm or clear the permanent reminder default.");
            }
            await context.updateSettings({ defaultReminderTime: value.defaultReminderTime });
            return json(preferences());
          }
          throw new HTTPError(404, "Not found");
        }
        if (!parts.length && request.method === "GET") {
          const todos = await store().list(), completed = todos.filter(todo => todo.completed).length;
          return json({ available: true, warning: failure, limit: 500, ...(url.searchParams.get("summary") === "1"
            ? { total: todos.length, open: todos.length - completed, completed } : { todos }) });
        }
        if (!parts.length && request.method === "POST") {
          const result = await store().create(planned(await payload(request)), request.headers.get("idempotency-key") ?? "");
          context.logs.info("todos", `create id=${result.todo.id} replayed=${result.replayed} by=web`);
          changed();
          void refresh();
          return json(result, { status: result.replayed ? 200 : 201 });
        }
        const id = parts[0] ?? "";
        if (parts.length === 1 && request.method === "GET") return json(await store().get(id));
        if (parts.length === 1 && request.method === "PATCH") {
          const todo = await store().update(id, planned(await payload(request)));
          context.logs.info("todos", `update id=${id} by=web`);
          changed();
          void refresh();
          return json(todo);
        }
        if (parts.length === 1 && request.method === "DELETE") {
          const input = todoInput(todoDeleteSchema, await payload(request));
          const result = await store().delete(id, input.expectedRevision);
          context.logs.info("todos", `delete id=${id} by=web`);
          changed();
          void refresh();
          return json(result);
        }
        throw new HTTPError(404, "Not found");
      }),
      notifications: route(async (request, url, parts, owner) => {
        const store = context.profile().inbox, id = parts[0] ?? "";
        const direct = () => nativeUpdatesEnabled() && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request);
        const scope = async (expected?: unknown) => {
          if (!direct() || !owner || !await context.ownerActive?.(owner)) throw new HTTPError(403, "Use a direct paired workspace to read this update.");
          if (request.signal.aborted || context.contentBlocked?.()) throw new HTTPError(409, "Reopen the original workspace.");
          const current = { device: owner, connection: context.settings().profile.id, epoch: context.contentEpoch?.() ?? 0 };
          if (expected !== undefined) {
            if (!isObject(expected) || Object.keys(expected).length !== 3) throw new HTTPError(400, "Review the original update.");
            if (expected.device !== current.device || expected.connection !== current.connection || expected.epoch !== current.epoch)
              throw new HTTPError(409, "This update belongs to another workspace or device.");
          }
          return current;
        };
        const present = async (value: object) => url.searchParams.get("native") === "1" && direct() &&
          (!parts.length || !url.searchParams.has("summary"))
          ? json({ ...value, nativeUpdates: await scope() }) : json(value);
        if (url.searchParams.has("conversationId") || id === "read") {
          if (!attention) throw new HTTPError(503, "Chat attention is disabled on this Host.");
        }
        if (url.searchParams.has("conversationId") && (parts.length || request.method !== "GET")) throw new HTTPError(400, "Conversation selection is only supported on the notification collection.");
        if (!parts.length && request.method === "GET") {
          return present(await notificationList(store, url, attention, context.notificationProblem?.() ?? null, chat => context.profile().summary(chat)));
        }
        if (parts.length === 1 && id === "read" && request.method === "PUT") {
          let input = await payload<unknown>(request);
          let nativeUpdates;
          if (isObject(input) && Object.hasOwn(input, "nativeEdit")) {
            const { conversationId, ids, nativeEdit } = input;
            nativeUpdates = await scope(nativeEdit);
            if (Object.keys(input).length !== 3 || typeof conversationId !== "number" || !Number.isSafeInteger(conversationId) || conversationId < 0)
              throw new HTTPError(400, "Review the original chat.");
            const chat = await context.profile().summary(conversationId).catch(error => {
              if (error instanceof Error && error.message === "Conversation not found") throw new HTTPError(409, "The original chat is no longer available.");
              throw error;
            });
            if (chat.temporary || chat.archived || chat.background || request.signal.aborted || context.contentBlocked?.())
              throw new HTTPError(409, "Reopen the original chat.");
            input = { conversationId, ids };
          }
          const notifications = await store.readConversation(input);
          context.logs.info("notifications", `read matched count=${notifications.length} by=${nativeUpdates ? "native" : "web"}`);
          context.emit({ type: "notifications" });
          return json({ notifications, nativeUpdates });
        }
        if (parts.length === 1 && request.method === "GET") return present(await store.get(id));
        if (parts.length === 2 && parts[1] === "read" && request.method === "PUT") {
          const input = await payload<unknown>(request);
          if (!isObject(input)) throw new HTTPError(400, "Send a notification-detail read request.");
          let nativeUpdates, expected;
          if (Object.hasOwn(input, "nativeEdit")) {
            const { nativeEdit, expectedTarget, expectedCreatedAt } = input;
            nativeUpdates = await scope(nativeEdit);
            if (Object.keys(input).length !== 3 || typeof expectedTarget !== "string" || typeof expectedCreatedAt !== "string")
              throw new HTTPError(400, "Review the original update.");
            expected = { targetUrl: expectedTarget, createdAt: expectedCreatedAt };
          } else if (Object.keys(input).length) throw new HTTPError(400, "Send an empty notification-detail read request.");
          const notice = await store.read(id, expected);
          context.logs.info("notifications", `read id=${id} by=${nativeUpdates ? "native" : "web"}`);
          context.emit({ type: "notifications" });
          return json(nativeUpdates ? { ...notice, nativeUpdates } : notice);
        }
        throw new HTTPError(404, "Not found");
      }),
    },
    start: enabled ? async () => { closed = false; await refresh(); } : undefined,
    // Decision 0083: Todos added elsewhere (a device that joined this computer): their reminders are armed now.
    todosChanged: enabled ? async () => { if (!closed) await refresh(); } : undefined,
    close: async () => { closed = true; clearTimeout(timer); await chain; },
  };
};

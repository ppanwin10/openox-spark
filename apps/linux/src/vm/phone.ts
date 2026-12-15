// Decision 0082 (12b): This iPhone's own module.
// - A request that needs a computer gets a card after the reply, or one line once its kind has had a card; models with tools ask for it
//   (ox.phone.needsComputer), and for models without tools (Apple's on-device model) it comes from the proposal below.
// - The cards' buttons: Remind me instead, Remember, Set reminder and Dismiss; and a reminder from Remind me instead asks for the check again when its
//   notification is tapped.
// - Reminders are handed to the app, which schedules them as local notifications (the Host's timer doesn't run while the app is suspended).
// - After each request answered by a model without tools, one structured call may propose a fact to remember, a reminder or a card; nothing is saved or
//   scheduled until the person confirms. The time of a reminder comes from the person's words (phone-when.ts), never from the model.
import { OxError, phoneKinds, type FunctionCall, type LinuxProfile, type PhoneCard, type PhoneKind } from "@openox/agent/linux";
import { phoneDifferenceEnabled, type HostSettings } from "../config";
import { HTTPError, json, payload } from "../http";
import { onlyTime, whenFrom } from "../phone-when";
import type { VMContext, VMFactory } from "./context";
import { hostTimeZone, parseISODate, validTimeZone } from "./schedules-recurrence";

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const statuses: Record<string, number> = { not_found: 404, conflict: 409, unavailable: 503, not_supported: 503, limit_exceeded: 409, permission_denied: 403 };
const stale = 30 * 60_000;
type Card = Omit<PhoneCard, "at">;
/** A kind asked for during a request; whether it's a card or a line is decided when it's added, after the request has finished. */
type Queued = { at: number; kind: PhoneKind; extra: Partial<Card> };
type Proposal = { kind: "none" | "remember" | "reminder" | "computer"; text: string; need: "none" | PhoneKind };
export type DeviceReminder = { id: string; title: string; at: string; url: string };

/** What This iPhone's app reads to schedule local notifications: the pending reminders still to come, soonest first (it schedules the first 64). Decision 0117
 * (4d): on an away space's core with the gate (`awaySpace`), a to-do kept there after a return outlives the chat it came from: its reminder (a Remind me
 * instead's too) opens the to-do. */
export async function deviceReminderList(profile: LinuxProfile, settings: HostSettings, now = Date.now(), awaySpace = false): Promise<DeviceReminder[]> {
  const runs = new Set(settings.phoneRunReminders ?? []);
  // Decision 0083: reminders being handed to a computer, or handed over, aren't this iPhone's to fire.
  const away = new Set([...settings.phoneHeldReminders ?? [], ...settings.phoneMovedReminders ?? []]);
  const due = (await profile.todos.list())
    .filter(todo => !todo.completed && todo.reminder === "pending" && todo.dueAt !== null && Date.parse(todo.dueAt) > now && !away.has(todo.id));
  const chats = awaySpace && phoneDifferenceEnabled() ? await profile.existing(due.flatMap(todo => todo.conversationId === undefined ? [] : [todo.conversationId])) : undefined;
  const opens = (id: number | undefined) => id !== undefined && (!chats || chats.has(id));
  return due.sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))
    .map(todo => ({ id: todo.id, title: todo.title, at: new Date(Date.parse(todo.dueAt!)).toISOString(),
      url: runs.has(todo.id) && opens(todo.conversationId) ? `#/reminder/${todo.id}` : opens(todo.conversationId) ? `#/c/${todo.conversationId}` : `#/todos/${todo.id}` }));
}

const waitingForApp = new Map<number, (status: string) => void>();
let nextAnswer = 1;

/**
 * Hands the list to the app (`__oxReminders.set`). The app schedules it, asking for permission first when it must, and then answers
 * (`__oxRemindersDone`) whether notifications are allowed: the first reminder's card knows the person's answer to the prompt. Without the app (tests, a
 * computer), or with no answer in 20 s: unknown.
 */
export async function phoneReminders(profile: LinuxProfile, settings: HostSettings, awaySpace = false) {
  const scope = globalThis as { __oxReminders?: { set(json: string, id: number): unknown }; __oxRemindersDone?: (id: number, status: string) => void };
  const app = scope.__oxReminders;
  if (!app) return "unknown" as const;
  scope.__oxRemindersDone ??= (id, status) => { const answered = waitingForApp.get(id); waitingForApp.delete(id); answered?.(status); };
  const json = JSON.stringify(await deviceReminderList(profile, settings, Date.now(), awaySpace)), id = nextAnswer++;
  const status = await new Promise<string>(resolve => {
    const timer = setTimeout(() => { waitingForApp.delete(id); resolve("unknown"); }, 20_000);
    (timer as { unref?(): void }).unref?.();
    waitingForApp.set(id, value => { clearTimeout(timer); resolve(value); });
    app.set(json, id);
  });
  return status === "allowed" || status === "denied" ? status : "unknown" as const;
}

const proposalSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["none", "remember", "reminder", "computer"] },
    text: { type: "string" },
    need: { type: "string", enum: ["none", ...phoneKinds] },
  },
  required: ["kind", "text", "need"],
  additionalProperties: false,
};
const proposalPrompt = "Read the person's message below and decide what it asks for besides an answer.\n"
  + "- remember: they ask you to remember a fact or preference about themselves (\"remember that…\", \"记住…\"). text: only the fact, short, in their language, "
  + "without \"remember\".\n"
  + "- reminder: they ask to be reminded of something (\"remind me…\", \"提醒我…\"). text: only what to do, short, in their language, without \"remind me\" and "
  + "without the time.\n"
  + "- computer: it needs a computer that stays on. need: scheduled (work at set times or repeated), website (signing in, booking or filling in forms on a website), "
  + "computer (using a computer), folders (a computer's folders), connectors (email, calendars and other connected services), devices (using it from another device), "
  + "background (working after the app is closed).\n"
  + "- none: anything else, including questions about reminders, memory or computers.\n"
  + "Use need none unless kind is computer, and text \"\" for none and computer. Never invent a request the person didn't make.\n";
// Examples in the message's own language, so the text stays in it.
const proposalExamples = {
  en: "Examples: \"Remember that my sister's birthday is May 3\" → remember, \"Sister's birthday is May 3\". \"Remind me tomorrow to water the plants\" → reminder, "
    + "\"Water the plants\". \"How do I boil an egg?\" → none. \"Book a table for tonight\" → computer, need website. \"Check this price every morning\" → computer, need scheduled.",
  zh: "例子：“记住我不吃香菜” → remember，“不吃香菜”。“下周一提醒我去取快递” → reminder，“去取快递”。“今天天气怎么样？” → none。“帮我订今晚的餐厅” → computer，need website。"
    + "“每天早上帮我查一下这个价格” → computer，need scheduled。",
};

/**
 * A proposal's words must come from the person's message: most of its Chinese characters, or most of its other words, are there. A small model that's
 * unsure copies a prompt's example or answers in another language; such a proposal makes no card.
 */
export function grounded(text: string, message: string) {
  const said = message.toLowerCase(), chinese = [...text].filter(char => /[\u4e00-\u9fff]/.test(char));
  if (chinese.length) return chinese.filter(char => said.includes(char)).length / chinese.length >= 0.6;
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [], meaningful = words.filter(word => word.length > 2), list = meaningful.length ? meaningful : words;
  return list.length > 0 && list.filter(word => said.includes(word)).length / list.length >= 0.5;
}

function proposalOf(value: unknown): Proposal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, text, need } = value as Record<string, unknown>;
  if (!["none", "remember", "reminder", "computer"].includes(kind as string) || typeof text !== "string" || !["none", ...phoneKinds].includes(need as string)) return undefined;
  // A card reads like a title: "pay the rent" → "Pay the rent" (not "iPhone").
  const clean = text.replace(/\s+/g, " ").trim().slice(0, 240).replace(/^[a-z](?![A-Z])/, letter => letter.toUpperCase());
  return { kind: kind as Proposal["kind"], text: clean, need: need as Proposal["need"] };
}

export const phoneModule: VMFactory = (context: VMContext) => {
  const queued = new Map<number, Queued[]>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>) => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
  const shown = () => new Set(context.settings().phoneCapabilityShown ?? []);
  /**
   * The first card of a kind is a card; after that, a line. Kept in This iPhone's settings; Delete everything resets it. Marked when the card is added, so
   * a request that's stopped or fails doesn't use up its kind's card.
   */
  const firstOf = async (kind: PhoneKind) => {
    const kinds = shown();
    if (kinds.has(kind)) return false;
    await context.updateSettings({ phoneCapabilityShown: [...kinds, kind] });
    return true;
  };
  const capability = (kind: PhoneKind, first: boolean, extra: Partial<Card>): Card => first ? { type: "capability", kind, ...extra } : { type: "line", kind };

  /** Remind me instead needs a future time with its zone and a request to run then; otherwise the card has no such button. */
  const reminderFields = async (id: number, remindAt: unknown, timeZone: unknown, reminder: unknown): Promise<Partial<Card>> => {
    if (typeof remindAt !== "string" || typeof timeZone !== "string" || typeof reminder !== "string" || !reminder.trim()) return {};
    const time = parseISODate(remindAt);
    if (time === undefined || time <= Date.now() || !validTimeZone(timeZone)) return {};
    if ((await context.profile().summary(id)).temporary) return {};
    return { remindAt: new Date(time).toISOString(), timeZone, reminder: reminder.replace(/\s+/g, " ").trim().slice(0, 240) };
  };

  const needsComputer = async (call: FunctionCall) => {
    const kind = call.args.kind as PhoneKind;
    if (!phoneKinds.includes(kind)) throw new OxError("invalid_argument", `Choose one of these kinds: ${phoneKinds.join(", ")}.`);
    const extra: Partial<Card> = {};
    if (kind === "website") {
      const url = typeof call.args.url === "string" && URL.canParse(call.args.url) ? new URL(call.args.url) : undefined;
      if (!url || !["http:", "https:"].includes(url.protocol)) throw new OxError("invalid_argument", "A website needs its http or https address.", "Call it again with the website's url.");
      extra.url = url.href;
    }
    if (kind === "scheduled") Object.assign(extra, await reminderFields(call.conversationId, call.args.remindAt, call.args.timeZone, call.args.reminder));
    // A chat runs one request at a time: what's queued for it is this request's, added after its reply.
    const list = (queued.get(call.conversationId) ?? []).filter(item => Date.now() - item.at < stale);
    const same = list.find(item => item.kind === kind);
    if (!same) list.push({ at: Date.now(), kind, extra });
    queued.set(call.conversationId, list);
    const card = same?.extra ?? extra, first = !shown().has(kind);
    // Decision 0085: an away space's card says the computer can do it once it's back; there's nothing to set up, and its chat takes no files.
    const away = context.away?.();
    if (away) {
      const instead = card.remindAt ? ", with Remind me instead" : card.url ? ", with Open the website" : "";
      return first ? { shown: "card", note: `After your reply the person sees a card saying ${away.computer} can do this once it's back${instead}. Don't repeat it.` }
        : { shown: "line", note: `After your reply the person sees one line saying ${away.computer} can do this once it's back. Don't repeat it.` };
    }
    const alternative = card.remindAt ? " and Remind me instead" : card.url ? " and Open the website" : kind === "folders" ? " and Add files from this iPhone" : "";
    return first
      ? { shown: "card", note: `After your reply the person sees a card saying this needs a computer that stays on, with Set up a computer${alternative}. Don't repeat it.` }
      : { shown: "line", note: "After your reply the person sees one line saying this needs OpenOx on a computer, with Set up. Don't repeat it." };
  };

  // Only the person's last message: a small model's reply can be wrong, and earlier messages pull it toward what they asked for. A failed call is tried
  // once more (Apple's model now and then refuses a message it answers the next time); after that, no card.
  const structured = async (endpoint: { baseUrl: string; key?: string }, model: string, last: string) => {
    try { return await structuredOnce(endpoint, model, last); }
    catch (error) { context.logs.info("phone", `proposal tried again: ${describe(error)}`); return structuredOnce(endpoint, model, last); }
  };
  const structuredOnce = async (endpoint: { baseUrl: string; key?: string }, model: string, last: string) => {
    const examples = /[\u4e00-\u9fff]/.test(last) ? proposalExamples.zh : proposalExamples.en;
    const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
      method: "POST", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", ...endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {} },
      body: JSON.stringify({ model, stream: false, temperature: 0, messages: [{ role: "system", content: proposalPrompt + examples }, { role: "user", content: `Their message: ${last.slice(0, 1_000)}` }],
        response_format: { type: "json_schema", json_schema: { name: "ox_proposal", strict: true, schema: proposalSchema } } }),
    });
    if (!response.ok) throw new Error(`the model answered ${response.status}`);
    const content = ((await response.json()) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
    const proposal = typeof content === "string" ? proposalOf(JSON.parse(content)) : undefined;
    if (!proposal) throw new Error("the model's proposal didn't match its schema");
    return proposal;
  };

  /** Models without tools: one structured call after the reply, which may propose a fact, a reminder or a card. */
  const propose = async (id: number, request: string | undefined) => {
    const profile = context.profile(), summary = await profile.summary(id);
    if (!summary.model) return;
    const endpoint = await context.providers.plainEndpoint(summary.model.provider);
    if (!endpoint) return;
    const texts = await profile.recentTexts(id, 6);
    const last = [...texts].reverse().find(item => item.role === "user")?.text ?? request ?? "";
    if (!last.trim()) return;
    const zone = hostTimeZone(), defaultTime = context.settings().defaultReminderTime ?? null;
    // A reminder that waited for its time: when the person's next words say one, it's set from them, without asking the model.
    const latest = (await profile.phoneCards(id)).at(-1);
    const waiting = latest?.card.type === "reminder" && !latest.card.dueAt && latest.card.text && !latest.answers.length && Date.now() - latest.card.at < 30 * 60_000;
    // Only words that are just a time ("tomorrow at 9", "那就明天早上9点吧"); anything more is a new message, read as usual.
    const said = waiting && onlyTime(last) ? whenFrom(last, Date.now(), zone, defaultTime) : null;
    if (waiting && said) {
      await profile.phoneCard(id, { type: "reminder", text: latest!.card.text!, dueAt: new Date(said.at).toISOString(), timeZone: zone });
      return;
    }
    const started = Date.now(), proposal = await structured(endpoint, summary.model.modelId, last);
    context.logs.info("phone", `proposal kind=${proposal.kind}${proposal.need === "none" ? "" : ` need=${proposal.need}`} in ${Date.now() - started}ms`);
    if ((proposal.kind === "remember" || proposal.kind === "reminder") && proposal.text && !grounded(proposal.text, last)) {
      context.logs.info("phone", `proposal not from the person's words: ${proposal.kind}`);
      return;
    }
    if (proposal.kind === "remember" && proposal.text && !summary.temporary) await profile.phoneCard(id, { type: "memory", text: proposal.text });
    else if (proposal.kind === "reminder" && proposal.text && !summary.temporary) {
      const when = whenFrom(last, Date.now(), zone, defaultTime);
      // No time in the person's words: the card asks when, with nothing to set; the time they say next makes the reminder.
      await profile.phoneCard(id, when ? { type: "reminder", text: proposal.text, dueAt: new Date(when.at).toISOString(), timeZone: zone } : { type: "reminder", text: proposal.text });
    } else if (proposal.kind === "computer" && proposal.need !== "none") {
      const kind = proposal.need;
      const when = kind === "scheduled" ? whenFrom(last, Date.now(), zone, defaultTime) : null;
      const extra = when ? await reminderFields(id, new Date(when.at).toISOString(), zone, last) : {};
      await profile.phoneCard(id, capability(kind, await firstOf(kind), extra));
    }
  };

  const requestSettled = async (id: number, outcome: string, _requestID: string | undefined, request: string | undefined) => {
    const mine = (queued.get(id) ?? []).filter(item => Date.now() - item.at < stale);
    queued.delete(id);
    if (outcome !== "completed") return;
    try {
      for (const item of mine) await context.profile().phoneCard(id, capability(item.kind, await firstOf(item.kind), item.extra));
      await propose(id, request);
    } catch (error) { context.logs.warning("phone", `after the request: ${describe(error)}`); }
  };

  const createReminder = async (id: number, entry: number, title: string, dueAt: string, timeZone: string) => {
    const { todo } = await context.profile().todos.create({ title, dueAt, timeZone }, `phone-card:${id}:${entry}`, { conversationId: id });
    context.emit({ type: "todos" });
    return todo;
  };
  const remember = async (text: string) => {
    const profile = context.profile(), fact = text.replace(/\s+/g, " ").trim();
    const current = await profile.memorySnapshot(), lines = current.text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.some(line => line.trim().replace(/^[-*]\s+/, "") === fact)) return;
    await profile.writeFile("MEMORY.md", [...lines, `- ${fact}`].join("\n") + "\n", current.text);
    context.emit({ type: "settings" });
  };
  const notifications = async () => (await context.deviceReminders?.()) === "denied" ? { notifications: "off" as const } : {};

  /** A button on one of This iPhone's cards. Answered once: pressing again (or after a reload) gives the same answer. */
  const answer = (id: number, entry: number, body: unknown) => serial(async () => {
    const action = body && typeof body === "object" ? (body as { action?: unknown }).action : undefined;
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(entry) || !["remind", "dismiss", "confirm"].includes(action as string)) {
      throw new HTTPError(400, "Choose remind, confirm or dismiss for one of this chat's cards.");
    }
    const profile = context.profile(), found = (await profile.phoneCards(id)).find(item => item.entry === entry);
    if (!found) throw new HTTPError(404, "That card isn't in this chat.");
    const done = found.answers.filter(item => item.action !== "run").at(-1);
    if (done) return { answer: done };
    const { card } = found;
    let result: Card;
    if (action === "dismiss") result = { type: "answer", of: entry, action: "dismiss" };
    else if (action === "remind" && card.type === "capability" && card.remindAt && card.timeZone && card.reminder) {
      if (Date.parse(card.remindAt) <= Date.now()) throw new HTTPError(409, "That time has passed. Ask again for a new time.");
      const todo = await createReminder(id, entry, card.reminder, card.remindAt, card.timeZone);
      await context.updateSettings({ phoneRunReminders: [...new Set([...context.settings().phoneRunReminders ?? [], todo.id])].slice(-200) });
      result = { type: "answer", of: entry, action: "remind", todo: todo.id, dueAt: card.remindAt, ...await notifications() };
    } else if (action === "confirm" && card.type === "memory" && card.text) {
      await remember(card.text);
      result = { type: "answer", of: entry, action: "confirm" };
    } else if (action === "confirm" && card.type === "reminder" && card.text && card.dueAt && card.timeZone) {
      if (Date.parse(card.dueAt) <= Date.now()) throw new HTTPError(409, "That time has passed. Ask again for a new time.");
      const todo = await createReminder(id, entry, card.text, card.dueAt, card.timeZone);
      result = { type: "answer", of: entry, action: "confirm", todo: todo.id, dueAt: card.dueAt, ...await notifications() };
    } else throw new HTTPError(400, "That card doesn't offer this.");
    await profile.phoneCard(id, result);
    return { answer: result };
  });

  /**
   * The check a Remind me instead notification asks for, once its chat is free (a reply may still be running when the person taps it): recorded, then sent
   * as the person's message. If someone else's message starts in the same moment, it waits for that one too.
   */
  const checks = new Set<string>();
  const deliver = async (id: number, entry: number, todo: string, words: string) => {
    try {
      while (context.profile().busy(id)) await Bun.sleep(250);
      const recorded = await serial(async () => {
        const found = (await context.profile().phoneCards(id)).find(item => item.entry === entry);
        if (!found || found.answers.some(answer => answer.action === "run" && answer.todo === todo)) return false;
        await context.profile().phoneCard(id, { type: "answer", of: entry, action: "run", todo });
        return true;
      });
      for (let attempt = 0; recorded && attempt < 20; attempt++) {
        try { await context.submit(id, words, [], undefined, `phone-run-${todo}`); return; }
        catch (error) {
          if (!context.profile().busy(id)) { context.logs.warning("phone", `the reminder's check: ${describe(error)}`); return; }
          while (context.profile().busy(id)) await Bun.sleep(250);
        }
      }
    } catch (error) { context.logs.warning("phone", `the reminder's check: ${describe(error)}`); }
    finally { checks.delete(todo); }
  };

  /** A tap on a Remind me instead notification: the reminder's request is sent once in its chat, as the person's message. */
  const run = (todo: string) => serial(async () => {
    const profile = context.profile();
    const record = /^[0-9a-f-]{36}$/i.test(todo) ? (await profile.todos.list()).find(item => item.id === todo) : undefined;
    const id = record?.conversationId;
    const found = id === undefined ? undefined : (await profile.phoneCards(id)).find(item => item.answers.some(answer => answer.action === "remind" && answer.todo === todo));
    if (id === undefined || !found?.card.reminder) throw new HTTPError(404, "That reminder doesn't ask for a check.");
    if (checks.has(todo) || found.answers.some(answer => answer.action === "run" && answer.todo === todo)) return { conversation: id, sent: false };
    const busy = profile.busy(id);
    checks.add(todo);
    void deliver(id, found.entry, todo, found.card.reminder);
    return { conversation: id, sent: true, ...busy ? { waiting: true } : {} };
  });

  return {
    handlers: { "ox.phone.needsComputer": needsComputer },
    requestSettled,
    routes: {
      phone: async (request, _url, parts) => {
        try {
          if (request.method === "POST" && parts[0] === "cards" && parts.length === 3) return json(await answer(Number(parts[1]), Number(parts[2]), await payload(request)));
          if (request.method === "POST" && parts[0] === "reminders" && parts.length === 3 && parts[2] === "run") return json(await run(parts[1]!));
          throw new HTTPError(404, "Not found.");
        } catch (error) { throw error instanceof OxError ? new HTTPError(statuses[error.code] ?? 400, error.message) : error; }
      },
    },
  };
};

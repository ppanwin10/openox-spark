import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Host } from "../../../../../apps/linux/src/host";
import { whenFrom } from "../../../../../apps/linux/src/phone-when";
import { hostTimeZone } from "../../../../../apps/linux/src/vm/schedules-recurrence";

// Decision 0082 (12b): This iPhone's cards, reminders and proposals, with the Host as the phone's core on Bun. The app's own part is the Simulator journey.
const saved = { ...process.env };
type Message = { role: string; content: unknown; tool_calls?: unknown[] };
const text = (content: unknown) => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? "").join("") : "";
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const stream = (...parts: string[]) => new Response(parts.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const call = (name: string, args: unknown) => stream(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call-${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }), chunk({}, "tool_calls"));
const say = (words: string) => stream(chunk({ role: "assistant", content: words }), chunk({}, "stop"));
const zone = hostTimeZone();
const tomorrowAt8 = () => new Date(whenFrom("tomorrow at 8am", Date.now(), zone)!.at).toISOString();

// What the person asks, and what the scripted model with tools does with it.
const asks: [RegExp, (now: number) => Record<string, unknown>][] = [
  [/past time/, () => ({ kind: "scheduled", remindAt: new Date(Date.now() - 60_000).toISOString(), timeZone: zone, reminder: "Too late" })],
  [/no zone/, () => ({ kind: "scheduled", remindAt: tomorrowAt8(), reminder: "No zone" })],
  [/every morning/, () => ({ kind: "scheduled", remindAt: tomorrowAt8(), timeZone: zone, reminder: "Check the price of gold" })],
  [/book a table/, () => ({ kind: "website", url: "https://example.com/book" })],
  [/keynote/i, () => ({ kind: "computer" })],
  [/documents folder/i, () => ({ kind: "folders" })],
  [/gmail/i, () => ({ kind: "connectors" })],
  [/ipad/i, () => ({ kind: "devices" })],
  [/close the app/, () => ({ kind: "background" })],
  [/printer/, () => ({ kind: "printer" })],
  [/javascript link/, () => ({ kind: "website", url: "javascript:alert(1)" })],
];
const structured: { model: string; schema?: string; chat: string }[] = [];
let slowAfterTool = false;
const proposals: [RegExp, unknown][] = [
  [/allergic|花生过敏/, { kind: "remember", text: "Allergic to peanuts", need: "none" }],
  [/pay the rent/, { kind: "reminder", text: "pay the rent", need: "none" }],
  [/call mom|tomorrow at 9/, { kind: "reminder", text: "Call mom", need: "none" }],
  [/call dad/, { kind: "reminder", text: "Call dad", need: "none" }],
  [/buy milk/, { kind: "reminder", text: "Buy milk", need: "none" }],
  [/silver every morning/, { kind: "computer", text: "", need: "scheduled" }],
  // An unsure model copies a prompt's example: its words aren't the person's.
  [/what time is it/, { kind: "reminder", text: "Water the plants", need: "none" }],
  [/明天早上/, { kind: "reminder", text: "去取快递", need: "none" }],
];
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }, { id: "plain-model" }] });
  const body = await request.json() as { model: string; messages: Message[]; tools?: { function: { name: string } }[]; response_format?: { json_schema?: { name?: string } } };
  if (path.startsWith("/plain/")) {
    if (!body.response_format) return say("Sure.");
    const chat = text(body.messages.at(-1)?.content);
    structured.push({ model: body.model, schema: body.response_format.json_schema?.name, chat });
    const lastPerson = chat.replace(/^Their message: /, "");
    if (/broken/.test(lastPerson)) return Response.json({ choices: [{ message: { role: "assistant", content: "not json at all" } }] });
    if (/fails/.test(lastPerson)) return new Response("no", { status: 500 });
    const found = proposals.find(([pattern]) => pattern.test(lastPerson))?.[1] ?? { kind: "none", text: "", need: "none" };
    return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify(found) } }] });
  }
  const tools = (body.tools ?? []).map(tool => tool.function.name);
  if (tools.length === 1 && tools[0] === "ox_evidence_route") return call("ox_evidence_route", { kind: "direct", language: "en" });
  const last = body.messages.at(-1)!;
  const lastCall = (([...body.messages].reverse().find(message => message.role === "assistant" && message.tool_calls?.length)?.tool_calls ?? []) as { function?: { name?: string } }[])[0]?.function?.name;
  const asked = text([...body.messages].reverse().find(message => message.role === "user")?.content);
  if (last.role === "tool" && lastCall !== "ox_evidence_route") {
    // "…and wait": the reply after the tool is slow, so the request can be stopped before it finishes.
    if (/and wait/.test(asked)) { slowAfterTool = true; await Bun.sleep(6_000); }
    return say(`Answered. ${text(last.content).slice(0, 400)}`);
  }
  if (/answer slowly/i.test(asked)) { await Bun.sleep(2_500); return say("A slow answer."); }
  if (/remind me in 2 minutes/.test(asked) && tools.includes("ox_todo_create")) {
    return call("ox_todo_create", { purpose: "Set the reminder", title: "Stretch", dueAt: new Date(Date.now() + 120_000).toISOString(), timeZone: zone });
  }
  const action = tools.includes("ox_phone_needsComputer") ? asks.find(([pattern]) => pattern.test(asked)) : undefined;
  return action ? call("ox_phone_needsComputer", { purpose: "Say this needs a computer", ...action[1](Date.now()) }) : say("Done.");
} });

let data = "", host: Host, server: { port?: number; stop(force?: boolean): void }, base = "", token = "";
// "asks": the app doesn't know yet (its permission prompt is up), and the person then taps Don't Allow.
let deviceStatus: "allowed" | "denied" | "asks" = "allowed";
const deviceLists: { id: string; title: string; at: string; url: string }[][] = [];
const api = (path: string, method = "GET", body?: unknown) => fetch(`${base}${path}`, { method,
  headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function until<T>(read: () => Promise<T>, check: (value: T) => boolean, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  for (;;) { const value = await read(); if (check(value)) return value; if (Date.now() > deadline) throw new Error(`Timed out at ${JSON.stringify(value)?.slice(0, 600)}`); await Bun.sleep(100); }
}
type Block = { kind: { type?: string; items?: { text?: string; phoneCard?: PhoneCardItem }[] } };
type PhoneCardItem = { type: string; kind?: string; url?: string; remindAt?: string; timeZone?: string; reminder?: string; text?: string; dueAt?: string; entry: number;
  answer: { action: string; dueAt?: string; notifications?: string } | null };
type View = { busy: boolean; blocks: Block[]; messages: { role: string; content: unknown }[] };
const view = async (id: number) => await (await api(`/api/conversations/${id}`)).json() as View;
const cards = (current: View) => current.blocks.flatMap(block => block.kind.items ?? []).flatMap(item => item.phoneCard ? [item.phoneCard] : []);
const replyIndex = (current: View, words: string) => current.blocks.findIndex(block => (block.kind.items ?? []).some(item => item.text?.includes(words)));
const cardIndex = (current: View) => current.blocks.findIndex(block => (block.kind.items ?? []).some(item => item.phoneCard));
async function ask(id: number, words: string, expectCards: number) {
  expect((await api(`/api/conversations/${id}/messages`, "POST", { text: words, attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
  return until(() => view(id), current => !current.busy && cards(current).length >= expectCards && current.messages.at(-1)?.role === "assistant");
}
const newChat = async () => (await (await api("/api/conversations", "POST", {})).json() as { id: number }).id;
const todos = async () => (await (await api("/api/todos")).json() as { todos: { id: string; title: string; dueAt: string | null; conversationId?: number; completed: boolean }[] }).todos;

beforeAll(async () => {
  // As on This iPhone: no proactive agent, so no planning (the phone's own Todo tools set reminders).
  Object.assign(process.env, { OPENOX_PHONE_HOST: "1", OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_EVIDENCE_ONLY: "1" });
  (globalThis as { __oxKeychain?: unknown }).__oxKeychain = { get: () => null, set: () => {} };
  // Like the app: it schedules, asking for permission first if it must, then answers what it knows.
  (globalThis as { __oxReminders?: unknown }).__oxReminders = { set: (json: string, id?: number) => {
    deviceLists.push(JSON.parse(json));
    const now = deviceStatus === "asks" ? "unknown" : deviceStatus, later = deviceStatus === "asks" ? "denied" : deviceStatus;
    if (id !== undefined) setTimeout(() => (globalThis as { __oxRemindersDone?: (id: number, status: string) => void }).__oxRemindersDone?.(id, later), 50);
    return now;
  } };
  data = await mkdtemp(join(tmpdir(), "openox-phone-cards-"));
  const { Host } = await import("../../../../../apps/linux/src/host");
  const { startServer } = await import("../../../../../apps/linux/src/server");
  host = await Host.open({ data, hostID: "phone-cards", version: "fixture", quiet: true });
  server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${server.port}`;
  token = (await host.devices.add("Fixture reader", "cli")).token;
  await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] });
  expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" })).status).toBe(200);
}, 60_000);

afterAll(async () => {
  server?.stop(true);
  await host?.close();
  model.stop(true);
  delete (globalThis as { __oxKeychain?: unknown }).__oxKeychain;
  delete (globalThis as { __oxReminders?: unknown }).__oxReminders;
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
  if (data) await rm(data, { recursive: true, force: true });
});

let scheduledChat = 0, scheduledEntry = 0;

test("Phone cards WR-25a/b (decision 0082): a request that needs a computer gets one card after the reply, then a line for the same kind", async () => {
  scheduledChat = await newChat();
  const first = await ask(scheduledChat, "Check the price of gold every morning at 8", 1);
  const [card] = cards(first);
  expect(card).toMatchObject({ type: "capability", kind: "scheduled", timeZone: zone, reminder: "Check the price of gold", answer: null });
  expect(card!.remindAt).toBe(tomorrowAt8());
  // After the reply, which the tool's result told what the person sees.
  expect(replyIndex(first, "Answered.")).toBeGreaterThanOrEqual(0);
  expect(cardIndex(first)).toBeGreaterThan(replyIndex(first, "Answered."));
  expect(JSON.stringify(first.messages.at(-1))).toContain("Remind me instead");
  scheduledEntry = card!.entry;
  // The same kind again: a line, no second card.
  const second = await ask(scheduledChat, "And silver, every morning too", 2);
  expect(cards(second).map(item => item.type)).toEqual(["capability", "line"]);
  expect(cards(second)[1]).toMatchObject({ type: "line", kind: "scheduled" });
  expect(JSON.stringify(second.messages.at(-1))).toContain("one line");
  // It stays shown once across chats.
  const elsewhere = await newChat();
  expect(cards(await ask(elsewhere, "Check oil every morning", 1)).map(item => item.type)).toEqual(["line"]);
}, 60_000);

test("Phone cards WR-25a (decision 0082): a request that doesn't finish leaves its kind's card for the next one", async () => {
  await host.updateSettings({ phoneCapabilityShown: [] });
  const id = await newChat();
  expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Look through my Documents folder and wait", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
  await until(async () => slowAfterTool, value => value);
  expect((await api(`/api/conversations/${id}/stop`, "POST", {})).status).toBe(200);
  const stopped = await until(() => view(id), current => !current.busy);
  await Bun.sleep(300);
  expect(cards(stopped)).toEqual([]);
  expect(host.settings.phoneCapabilityShown ?? []).not.toContain("folders");
  expect(cards(await ask(id, "Look through my Documents folder", 1)).at(-1)).toMatchObject({ type: "capability", kind: "folders" });
  await host.updateSettings({ phoneCapabilityShown: [] });
}, 60_000);

test("Phone cards WR-25c/f (decision 0082): each kind's card and alternative, and arguments that can't make one", async () => {
  const id = await newChat();
  const expected: [string, string, Partial<PhoneCardItem>][] = [
    ["Can you book a table at Nopa for Friday?", "website", { url: "https://example.com/book" }],
    ["Open Keynote on my Mac", "computer", {}],
    ["Look through my Documents folder", "folders", {}],
    ["Check my Gmail", "connectors", {}],
    ["Can I use this on my iPad?", "devices", {}],
    ["Keep working on this after I close the app", "background", {}],
  ];
  for (const [index, [words, kind, extra]] of expected.entries()) {
    const current = await ask(id, words, index + 1);
    expect(cards(current).at(-1)).toMatchObject({ type: "capability", kind, ...extra });
    if (kind !== "website") expect(cards(current).at(-1)!.url).toBeUndefined();
  }
  // An unknown kind and a website that isn't http(s) are refused: the model hears why, and no card is added.
  const refused = await newChat();
  for (const words of ["Print it on my printer", "Open this javascript link"]) {
    const current = await ask(refused, words, 0);
    expect(cards(current)).toEqual([]);
    expect(JSON.stringify(current.messages.at(-1))).toMatch(/invalid|kind|http/i);
  }
  // A time in the past, or without a zone: the card, without Remind me instead (the kind is made new for each).
  for (const [index, words] of ["Remind me at a past time every morning", "Remind me with no zone every morning"].entries()) {
    await host.updateSettings({ phoneCapabilityShown: [] });
    const current = await ask(refused, words, index + 1);
    expect(cards(current).at(-1)).toMatchObject({ type: "capability", kind: "scheduled" });
    expect([cards(current).at(-1)!.remindAt, cards(current).at(-1)!.reminder]).toEqual([undefined, undefined]);
    expect(JSON.stringify(current.messages.at(-1))).not.toContain("Remind me instead");
  }
}, 90_000);

test("Phone cards WR-25d/e and WR-26a (decision 0082): Remind me instead sets one reminder at its time, handed to the app; ✕ hides a card for good", async () => {
  deviceLists.length = 0;
  const remind = async () => await (await api(`/api/phone/cards/${scheduledChat}/${scheduledEntry}`, "POST", { action: "remind" })).json() as
    { answer: { action: string; todo: string; dueAt: string; notifications?: string } };
  const first = await remind(), again = await remind();
  expect(first.answer).toMatchObject({ action: "remind", dueAt: tomorrowAt8() });
  expect(again.answer.todo).toBe(first.answer.todo);
  const saved = (await todos()).filter(todo => todo.title === "Check the price of gold");
  expect(saved.map(todo => ({ dueAt: Date.parse(todo.dueAt!), chat: todo.conversationId }))).toEqual([{ dueAt: Date.parse(tomorrowAt8()), chat: scheduledChat }]);
  // The app was handed it, with the address that asks for the check again.
  const handed = await until(async () => deviceLists.at(-1) ?? [], list => list.some(item => item.id === first.answer.todo));
  expect(handed.find(item => item.id === first.answer.todo)).toMatchObject({ title: "Check the price of gold", url: `#/reminder/${first.answer.todo}` });
  expect(cards(await view(scheduledChat))[0]!.answer).toMatchObject({ action: "remind", dueAt: tomorrowAt8() });
  // Answered once: ✕ afterwards changes nothing.
  expect((await (await api(`/api/phone/cards/${scheduledChat}/${scheduledEntry}`, "POST", { action: "dismiss" })).json() as { answer: { action: string } }).answer.action).toBe("remind");
  expect(cards(await view(scheduledChat))[0]!.answer!.action).toBe("remind");
  // ✕ on another chat's card: gone after a reload, and the kind stays shown once.
  const id = await newChat();
  const shown = await ask(id, "Open Keynote on my Mac", 1);
  const entry = cards(shown).at(-1)!.entry;
  expect((await api(`/api/phone/cards/${id}/${entry}`, "POST", { action: "dismiss" })).status).toBe(200);
  expect(cards(await view(id)).at(-1)!.answer).toEqual({ action: "dismiss" });
  expect(cards(await ask(id, "Open Keynote again", 2)).at(-1)!.type).toBe("line");
  // What a card doesn't offer, an unknown card and a bad action are refused.
  expect((await api(`/api/phone/cards/${id}/${entry}`, "POST", { action: "explode" })).status).toBe(400);
  expect((await api(`/api/phone/cards/${id}/999999`, "POST", { action: "dismiss" })).status).toBe(404);
}, 60_000);

test("Phone cards WR-26a (decision 0082): the app gets the pending reminders still to come, soonest first, each with where a tap opens", async () => {
  const store = host.profile.todos;
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  await store.create({ title: "Later", dueAt: at(120), timeZone: zone }, "fixture-later");
  await store.create({ title: "Sooner", dueAt: at(30), timeZone: zone }, "fixture-sooner");
  const { todo: done } = await store.create({ title: "Done one", dueAt: at(60), timeZone: zone }, "fixture-done");
  await store.update(done.id, { expectedRevision: done.revision, completed: true });
  const { phoneReminders, deviceReminderList } = await import("../../../../../apps/linux/src/vm/phone");
  const list = await deviceReminderList(host.profile, host.settings);
  const titles = list.map(item => item.title);
  expect(titles.indexOf("Sooner")).toBeLessThan(titles.indexOf("Later"));
  expect(titles).not.toContain("Done one");
  expect(list.find(item => item.title === "Later")!.url).toMatch(/^#\/todos\//);
  for (const [index, item] of list.entries()) if (index) expect(Date.parse(item.at)).toBeGreaterThanOrEqual(Date.parse(list[index - 1]!.at));
  deviceStatus = "denied";
  expect(await phoneReminders(host.profile, host.settings)).toBe("denied");
  deviceStatus = "allowed";
  expect(await phoneReminders(host.profile, host.settings)).toBe("allowed");
}, 60_000);

test("Phone cards WR-26a (decision 0082): a model with tools sets a reminder the person approves, and the app is handed it", async () => {
  deviceLists.length = 0;
  const id = await newChat();
  expect((await api(`/api/conversations/${id}/messages`, "POST", { text: "Please remind me in 2 minutes to stretch", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
  const waiting = await until(async () => await (await api(`/api/conversations/${id}`)).json() as { pendingPrompt?: { id: string; options?: string[] } | null },
    current => !!current.pendingPrompt);
  expect((await api(`/api/conversations/${id}/respond`, "POST", { promptId: waiting.pendingPrompt!.id, answer: "Approve" })).status).toBe(200);
  await until(() => view(id), current => !current.busy && current.messages.at(-1)?.role === "assistant");
  const stretch = (await todos()).find(todo => todo.title === "Stretch")!;
  expect(Date.parse(stretch.dueAt!) - Date.now()).toBeLessThan(125_000);
  const handed = await until(async () => deviceLists.at(-1) ?? [], list => list.some(item => item.id === stretch.id));
  expect(handed.find(item => item.id === stretch.id)!.url).toMatch(/^#\/(c|todos)\//);
}, 60_000);

test("Phone cards WR-25g (decision 0082): a Remind me instead reminder asks for its check once in its chat; other reminders and chats are refused", async () => {
  const [todo] = (await todos()).filter(item => item.title === "Check the price of gold");
  // The chat is still working when the notification is tapped: the check waits for it, then is asked once.
  expect((await api(`/api/conversations/${scheduledChat}/messages`, "POST", { text: "Answer slowly please", attachments: [], requestId: crypto.randomUUID() })).status).toBe(202);
  await until(() => view(scheduledChat), current => current.busy);
  const first = await (await api(`/api/phone/reminders/${todo!.id}/run`, "POST", {})).json() as { conversation: number; sent: boolean; waiting?: boolean };
  expect(first).toEqual({ conversation: scheduledChat, sent: true, waiting: true });
  expect(await (await api(`/api/phone/reminders/${todo!.id}/run`, "POST", {})).json()).toEqual({ conversation: scheduledChat, sent: false });
  const checks = (current: View) => current.messages.filter(message => message.role === "user" && text(message.content).includes("Check the price of gold")).length;
  const before = checks(await view(scheduledChat));
  const after = await until(() => view(scheduledChat), current => !current.busy && checks(current) > before && current.messages.at(-1)?.role === "assistant");
  expect(text(after.messages.filter(message => message.role === "user").at(-1)?.content)).toContain("Check the price of gold");
  expect(text(after.messages.filter(message => message.role === "user").at(-2)?.content)).toContain("Answer slowly please");
  await Bun.sleep(500);
  expect(checks(await view(scheduledChat))).toBe(before + 1);
  expect(await (await api(`/api/phone/reminders/${todo!.id}/run`, "POST", {})).json()).toEqual({ conversation: scheduledChat, sent: false });
  // The card still says the reminder was set.
  expect(cards(await view(scheduledChat))[0]!.answer!.action).toBe("remind");
  const other = (await todos()).find(item => item.title === "Later")!;
  expect((await api(`/api/phone/reminders/${other.id}/run`, "POST", {})).status).toBe(404);
  expect((await api(`/api/phone/reminders/${crypto.randomUUID()}/run`, "POST", {})).status).toBe(404);
  expect((await api("/api/phone/reminders/not-a-todo/run", "POST", {})).status).toBe(404);
}, 60_000);

test("Phone cards WR-35a–h (decision 0082): a model without tools proposes, and nothing is saved until the person confirms", async () => {
  expect((await api("/api/settings/providers/custom", "PUT", { name: "Apple's on-device model", baseUrl: `http://127.0.0.1:${model.port}/plain/v1`, models: ["plain-model"], tools: false })).status).toBe(200);
  expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "plain-model" })).status).toBe(200);
  const memory = async () => (await host.profile.memorySnapshot()).text;
  const id = await newChat();
  // WR-35a: Remember.
  const remembered = await ask(id, "Remember that I'm allergic to peanuts", 1);
  expect(cards(remembered).at(-1)).toMatchObject({ type: "memory", text: "Allergic to peanuts", answer: null });
  expect(cardIndex(remembered)).toBeGreaterThan(replyIndex(remembered, "Sure."));
  expect(await memory()).not.toContain("Allergic to peanuts");
  const memoryCard = cards(remembered).at(-1)!.entry;
  expect((await (await api(`/api/phone/cards/${id}/${memoryCard}`, "POST", { action: "confirm" })).json() as { answer: { action: string } }).answer.action).toBe("confirm");
  expect((await api(`/api/phone/cards/${id}/${memoryCard}`, "POST", { action: "confirm" })).status).toBe(200);
  expect((await memory()).split("Allergic to peanuts").length - 1).toBe(1);
  // WR-35b: a reminder at the time in the person's words, set only by Set reminder.
  const before = (await todos()).length;
  const words = "Remind me on Friday at 3pm to pay the rent";
  const reminded = await ask(id, words, 2);
  const reminder = cards(reminded).at(-1)!;
  const expected = whenFrom(words, Date.now(), zone)!;
  expect(reminder).toMatchObject({ type: "reminder", text: "Pay the rent", timeZone: zone, answer: null });
  expect(Date.parse(reminder.dueAt!)).toBe(expected.at);
  const local = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).format(expected.at);
  expect(local).toBe("Fri 15:00");
  expect((await todos()).length).toBe(before);
  // The first reminder asks for permission: the card waits for the person's answer (Don't Allow) and says notifications are off.
  deviceStatus = "asks";
  const set = await (await api(`/api/phone/cards/${id}/${reminder.entry}`, "POST", { action: "confirm" })).json() as { answer: { todo: string; dueAt: string; notifications?: string } };
  deviceStatus = "allowed";
  expect(set.answer.notifications).toBe("off");
  expect(cards(await view(id)).find(item => item.entry === reminder.entry)!.answer).toMatchObject({ action: "confirm", notifications: "off" });
  const created = (await todos()).find(item => item.id === set.answer.todo)!;
  expect({ title: created.title, dueAt: Date.parse(created.dueAt!), chat: created.conversationId }).toEqual({ title: "Pay the rent", dueAt: expected.at, chat: id });
  // Its notification opens the chat; only Remind me instead's asks for a check.
  const handed = await until(async () => deviceLists.at(-1) ?? [], list => list.some(item => item.id === set.answer.todo));
  expect(handed.find(item => item.id === set.answer.todo)!.url).toBe(`#/c/${id}`);
  // WR-35c: a question: no card.
  expect(cards(await ask(id, "What's a quick dinner with tomatoes and eggs?", 2)).length).toBe(2);
  // WR-35d: Dismiss saves nothing, after a reload too.
  const second = await ask(id, "Remember that I love jazz… actually, remember that I'm allergic to peanuts and shellfish", 3);
  const dismissed = cards(second).at(-1)!;
  expect((await api(`/api/phone/cards/${id}/${dismissed.entry}`, "POST", { action: "dismiss" })).status).toBe(200);
  expect(cards(await view(id)).at(-1)!.answer).toEqual({ action: "dismiss" });
  expect((await memory()).split("Allergic to peanuts").length - 1).toBe(1);
  // WR-35e: a broken answer or a failing call: no card, and the reply stands.
  for (const words of ["This one is broken", "This one fails"]) {
    const current = await ask(id, words, 3);
    await Bun.sleep(500);
    expect(cards(await view(id)).length).toBe(3);
    expect(JSON.stringify(current.messages.at(-1))).toContain("Sure.");
  }
  // WR-35e: a proposal whose words aren't the person's (an example copied) makes no card.
  for (const words of ["Hey, what time is it in Tokyo?", "明天早上要下雨吗"]) {
    await ask(id, words, 3);
    await Bun.sleep(500);
    expect(cards(await view(id)).length).toBe(3);
  }
  // WR-35f: a reminder without a time gets a card that asks when, with nothing to set; the time said next makes the reminder, with the task from before.
  const later = await newChat();
  const asked = cards(await ask(later, "Please remind me to call mom", 1)).at(-1)!;
  expect(asked).toMatchObject({ type: "reminder", text: "Call mom" });
  expect(asked.dueAt).toBeUndefined();
  expect((await api(`/api/phone/cards/${later}/${asked.entry}`, "POST", { action: "confirm" })).status).toBe(400);
  const timed = await ask(later, "tomorrow at 9", 2);
  expect(cards(timed).at(-1)).toMatchObject({ type: "reminder", text: "Call mom" });
  expect(Date.parse(cards(timed).at(-1)!.dueAt!)).toBe(whenFrom("tomorrow at 9", Date.now(), zone)!.at);
  // WR-35f: words that ask for something new aren't taken for the waiting reminder: the new request gets its own card, and the waiting one still asks.
  const other = await newChat();
  expect(cards(await ask(other, "Please remind me to call dad", 1)).at(-1)).toMatchObject({ type: "reminder", text: "Call dad" });
  const milk = await ask(other, "Remind me to buy milk at 5pm", 2);
  expect(cards(milk).map(item => [item.text, !!item.dueAt])).toEqual([["Call dad", false], ["Buy milk", true]]);
  expect(Date.parse(cards(milk).at(-1)!.dueAt!)).toBe(whenFrom("Remind me to buy milk at 5pm", Date.now(), zone)!.at);
  // WR-35g: needs a computer: the kind's card, whose Remind me instead is at the time in the person's words; then its line.
  await host.updateSettings({ phoneCapabilityShown: [] });
  const silver = cards(await ask(later, "Check silver every morning at 7", 3)).at(-1)!;
  expect(silver).toMatchObject({ type: "capability", kind: "scheduled", reminder: "Check silver every morning at 7", timeZone: zone });
  expect(Date.parse(silver.remindAt!)).toBe(whenFrom("every morning at 7", Date.now(), zone)!.at);
  expect(cards(await ask(later, "Check silver every morning at 7 please", 4)).at(-1)).toMatchObject({ type: "line", kind: "scheduled" });
  // The structured call went to the model without tools, by name, with the person's last message only; the time for a waiting reminder needed no call.
  expect(structured.every(request => request.model === "plain-model" && request.schema === "ox_proposal" && request.chat.split("\n").length === 1)).toBe(true);
  expect(structured.some(request => request.chat === "Their message: Please remind me to call mom")).toBe(true);
  expect(structured.some(request => request.chat.includes("tomorrow at 9"))).toBe(false);
}, 120_000);

test("Phone cards WR-35h (decision 0082): a model with tools gets no structured call", async () => {
  expect((await api("/api/settings/providers/custom", "PUT", { name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] })).status).toBe(200);
  expect((await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" })).status).toBe(200);
  const count = structured.length;
  const id = await newChat();
  await ask(id, "Remember that I'm allergic to peanuts", 0);
  await Bun.sleep(500);
  expect(structured.length).toBe(count);
}, 60_000);

test("Phone cards WR-71c (decision 0085): in an away space, the card and the line say the computer can do it once it's back, with no Set up", async () => {
  const saved = host.settings.phoneCapabilityShown ?? [];
  await host.updateSettings({ phoneCapabilityShown: [] });
  host.setAway({ computer: "Percy's MacBook", machine: "mac", cause: "asleep", since: new Date().toISOString() });
  const replyOf = (current: View) => text(current.messages.at(-1)!.content);
  try {
    const id = await newChat();
    const first = await ask(id, "Please book a table for two", 1);
    expect(cards(first).at(-1)).toMatchObject({ type: "capability", kind: "website", url: "https://example.com/book" });
    // The model was told what the person sees, so it doesn't say it again.
    expect(replyOf(first)).toContain("a card saying Percy's MacBook can do this once it's back, with Open the website");
    expect(replyOf(first)).not.toContain("Set up");
    const again = await ask(id, "Please book a table for two again", 2);
    expect(cards(again).at(-1)).toMatchObject({ type: "line", kind: "website" });
    expect(replyOf(again)).toContain("one line saying Percy's MacBook can do this once it's back");
    expect(replyOf(again)).not.toContain("Set up");
  } finally {
    host.setAway(null);
    await host.updateSettings({ phoneCapabilityShown: saved });
  }
}, 60_000);

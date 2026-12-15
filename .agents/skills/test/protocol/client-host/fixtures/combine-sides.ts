// Decision 0083: the two sides of a Combine for the tests: This iPhone's core in its own process (the gates are process-wide) and a computer here, with a
// scripted model, and the app's part (it reads the phone's package and sends it to the computer itself, as part 2's screens will).
import { expect } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Host } from "../../../../../../apps/linux/src/host";
import { fingerprintOf, memoryID, normalize } from "../../../../../../apps/linux/src/vm/combine-format";
import { ROOT } from "../../../../../../.agents/lib.ts";

const saved = { ...process.env };
export const gates = { OPENOX_COMBINE: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_MUSE_PARITY: "1", OPENOX_EVIDENCE_ONLY: "1", OPENOX_ASSISTANT_VOICE: "1",
  OPENOX_RICH_ANSWERS: "1", OPENOX_MUSE_APP_SHELL: "1" };
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const stream = (...parts: string[]) => new Response(parts.join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
/** Decision 0105 (step 4, 4b): a reply to words with "Take your time" in them waits until `answer()` lets it go, so a chat stays busy for a while. Only the
 * person's latest message counts: the prompt also quotes other chats (recent chats), and a chat that quotes one waiting mustn't wait too. */
const waiting: (() => void)[] = [];
export const answer = () => { for (const go of waiting.splice(0)) go(); };
export const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }] });
  const body = await request.json() as { tools?: { function: { name: string } }[]; messages?: { role: string; content?: unknown }[] };
  if (body.tools?.length === 1 && body.tools[0]!.function.name === "ox_evidence_route") {
    return stream(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "route", type: "function", function: { name: "ox_evidence_route", arguments: JSON.stringify({ kind: "direct", language: "en" }) } }] }),
      chunk({}, "tool_calls"));
  }
  const asked = body.messages?.filter(message => message.role === "user").at(-1);
  if (JSON.stringify(asked?.content ?? "").includes("Take your time")) await new Promise<void>(resolve => waiting.push(resolve));
  // Decision 0105 (step 4, 4c): "run:" and a script (base64): the model runs it with the code tool, then says what it gave back (the routing step's own
  // result isn't the script's).
  const script = /run:([A-Za-z0-9+/=]+)/.exec(JSON.stringify(asked?.content ?? ""))?.[1], last = body.messages?.at(-1);
  const since = (body.messages ?? []).slice((body.messages ?? []).findLastIndex(message => message.role === "user"));
  const ran = since.some(message => message.role === "assistant"
    && ((message as { tool_calls?: { function?: { name?: string } }[] }).tool_calls ?? []).some(call => call.function?.name === "execute"));
  if (script && ran && last?.role === "tool") return stream(chunk({ role: "assistant", content: `OUTPUT ${typeof last.content === "string" ? last.content : JSON.stringify(last.content)}` }), chunk({}, "stop"));
  if (script && !ran && body.tools?.some(tool => tool.function.name === "execute")) {
    return stream(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function",
      function: { name: "execute", arguments: JSON.stringify({ purpose: "Run the step", source: Buffer.from(script, "base64").toString("utf8") }) } }] }), chunk({}, "tool_calls"));
  }
  return stream(chunk({ role: "assistant", content: "Done." }), chunk({}, "stop"));
} });

export type Side = { base: string; token: string };
export const folders: string[] = [];
export const folder = async (prefix: string) => { const path = await mkdtemp(join(tmpdir(), prefix)); folders.push(path); return path; };
/** Where a computer keeps its imports (content, in its Profile's state) and what's staged for them (in its scratch folder). */
export const combinePaths = async (data: string) => {
  for await (const path of new Bun.Glob("profiles/*/vm/state/combine-imports.json").scan({ cwd: data })) {
    const vm = join(data, path, "..", "..");
    return { imports: join(data, path), stagingRoot: join(vm, "combine-staging"), staging: (id: string) => join(vm, "combine-staging", id) };
  }
  throw new Error("No imports here");
};
/** A staged chat's file name. */
export const stagedChat = (item: string) => `${Buffer.from(item).toString("base64url")}.conversation`;
export type Phone = Side & { child: ReturnType<typeof Bun.spawn>; data: string };
export type Running = Side & { host: Host; data: string; server: { stop(force?: boolean): void } };
export const send = (side: Side, path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) => fetch(`${side.base}${path}`, { method,
  headers: { authorization: `Bearer ${side.token}`, ...body === undefined || body instanceof Uint8Array ? {} : { "content-type": "application/json" }, ...headers },
  ...body === undefined ? {} : { body: body instanceof Uint8Array ? body as unknown as BodyInit : JSON.stringify(body) } });
export const read = async <T = any>(side: Side, path: string, method = "GET", body?: unknown, status?: number, headers: Record<string, string> = {}): Promise<T> => {
  const response = await send(side, path, method, body, headers);
  const text = await response.text();
  if (status !== undefined) expect([path, response.status]).toEqual([path, status]);
  else if (!response.ok) throw new Error(`${method} ${path} ${response.status}: ${text}`);
  return text ? JSON.parse(text) as T : undefined as T;
};
export async function until<T>(get: () => Promise<T>, check: (value: T) => boolean, timeout = 15_000) {
  for (const end = Date.now() + timeout; ; await Bun.sleep(100)) { const value = await get(); if (check(value)) return value; if (Date.now() > end) throw new Error(`Timed out at ${JSON.stringify(value)?.slice(0, 400)}`); }
}
/** `away` (decision 0085): an away space's core, standing in for that computer. `data`: a core started again on the same folder (decision 0105, step 4,
 * 4a-2: what it made before a gate was on). */
export async function startPhone(hostID: string, away?: { computer: string; machine: "mac" | "computer"; cause: "asleep" | "away"; since: string }, data_?: string): Promise<Phone> {
  const data = data_ ?? await folder("openox-combine-phone-");
  const child = Bun.spawn([process.execPath, join(ROOT, ".agents/skills/test/protocol/client-host/fixtures/combine-phone.ts")],
    { env: { ...process.env, OX_DATA: data, OX_HOST_ID: hostID, ...away ? { OX_AWAY: JSON.stringify(away) } : {} }, stdout: "pipe", stderr: "inherit" });
  const reader = (child.stdout as ReadableStream<Uint8Array>).getReader();
  let line = "";
  while (!line.includes("\n")) { const { value, done } = await reader.read(); if (done) throw new Error("The phone fixture ended"); line += new TextDecoder().decode(value); }
  const { port, token } = JSON.parse(line.split("\n")[0]!) as { port: number; token: string };
  const phone = { child, data, base: `http://127.0.0.1:${port}`, token };
  await read(phone, "/api/settings/providers/custom", "PUT", { name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] });
  await read(phone, "/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" });
  return phone;
}
export async function openComputer(data?: string, env: Record<string, string> = gates): Promise<Running> {
  const at_ = data ?? await folder("openox-combine-computer-");
  for (const key of Object.keys(gates)) delete process.env[key];
  Object.assign(process.env, env);
  const { Host } = await import("../../../../../../apps/linux/src/host");
  const { startServer } = await import("../../../../../../apps/linux/src/server");
  const host = await Host.open({ data: at_, hostID: `computer-${at_.slice(-6)}`, version: "fixture", quiet: true });
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const token = (await host.devices.add("Fixture app", "cli")).token;
  const running = { host, server, data: at_, base: `http://127.0.0.1:${server.port}`, token };
  if (!data) {
    await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] });
    await read(running, "/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" });
  }
  return running;
}
export const closeComputer = async (running: Running) => { running.server.stop(true); await running.host.close(); };
export const say = async (side: Side, id: number, text: string, attachments: string[] = []) => {
  await read(side, `/api/conversations/${id}/messages`, "POST", { text, attachments, requestId: crypto.randomUUID() }, 202);
  await until(() => read<{ busy: boolean; messages: { role: string }[] }>(side, `/api/conversations/${id}`), view => !view.busy && view.messages.at(-1)?.role === "assistant");
};
export const chats = async (side: Side) => (await read<{ items: { id: number; title: string; mainChat?: true; favorite: boolean; archived?: true; lastActivity: number | null; unread: boolean;
  from?: { device: string; kind: string; until: number; mainChat?: true } }[] }>(side, "/api/conversations")).items;
export const setMemory = async (side: Side, text: string) => {
  const { memory } = await read<{ memory: { revision: string } }>(side, "/api/review");
  await read(side, "/api/review/memory", "PUT", { text, expectedSourceRevision: memory.revision });
};
export const memoryText = async (side: Side) => (await read<{ memory: { text: string } }>(side, "/api/review")).memory.text;
export const suggestions = async (side: Side) => (await read<{ candidates: { id: string; status: string; reason: string; data: { type: string; text?: string } }[] }>(side, "/api/review")).candidates;
export const handed = async (phone: Phone) => JSON.parse(await readFile(join(phone.data, "handed.json"), "utf8").catch(() => "[]")) as { id: string; title: string }[];
export const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
export const zone = "America/Los_Angeles";
export const deviceName = "Percy's iPhone";
export const manifestOf = (phone: Side, name = deviceName, kind = "iPhone") => read<any>(phone, `/api/combine/package?name=${encodeURIComponent(name)}&kind=${kind}`);
/** One of the person's own skills, made as the Skills sheet makes it. */
export const makeSkill = (side: Side, name: string, description: string, instructions: string) => read(side, "/api/skills", "POST", { name, description, instructions });
export const skillsOf = async (side: Side) => (await read<{ skills: { name: string; enabled: boolean; deletable: boolean }[] }>(side, "/api/skills")).skills;
/** The agent as the Identity page shows it: its name, its SOUL, and its description (Identity.md; null when there's none). */
export const agentOf = async (side: Side) => {
  const { agent, soul } = await read<{ agent: { name: string; avatarPath: string | null }; soul: { text: string | null } }>(side, "/api/identity");
  const document = await read<{ exists: boolean; text: string | null }>(side, "/api/identity/document");
  return { name: agent.name, soul: soul.text, description: document.exists ? document.text : null, picture: agent.avatarPath };
};
export const rename = async (side: Side, name: string) => {
  const { agent } = await read<{ agent: { revision: number } }>(side, "/api/identity");
  await read(side, "/api/identity", "PATCH", { expectedRevision: agent.revision, name });
};
export const setSoul = async (side: Side, text: string) => {
  const { soul } = await read<{ soul: { revision: string } }>(side, "/api/identity");
  await read(side, "/api/identity/soul", "PUT", { text, expectedSourceRevision: soul.revision });
};
export const setDescription = async (side: Side, text: string) => {
  const document = await read<{ revision: string }>(side, "/api/identity/document");
  await read(side, "/api/identity/document", "PUT", { text, expectedSourceRevision: document.revision });
};
/** A model of a built-in provider that has a key here, as the Models page lists it. */
export const builtInModel = async (side: Side, provider: string) =>
  (await read<{ providers: { id: string; models: { id: string }[] }[] }>(side, "/api/settings")).providers.find(entry => entry.id === provider)!.models[0]!.id;
export const defaultModelOf = async (side: Side) => (await read<{ defaultModel: { provider: string; modelId: string } | null }>(side, "/api/settings")).defaultModel;

/** The app's copy, as part 2's screens will drive it: preview, import, the chats and chosen keys staged, the reminders held, the commit, then moved. */
export async function combine(phone: Phone, computer: Side, options: { keys?: string[]; name?: "computer" | "phone"; manifest?: any; stopBeforeCommit?: true } = {}) {
  const manifest = options.manifest ?? await manifestOf(phone);
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  const started = await read<{ import: string; chats: string[]; keys: string[]; skills: string[]; mode: string }>(computer, "/api/combine/imports", "POST",
    { preview: preview.preview, keys: options.keys ?? [], name: options.name ?? "computer" }, 201);
  for (const chat of started.chats) {
    const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(chat)}`)).arrayBuffer());
    await read(computer, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(chat)}`, "PUT", bytes);
  }
  for (const item of started.skills ?? []) {
    const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/skills/${encodeURIComponent(item.slice("skill:".length))}`)).arrayBuffer());
    await read(computer, `/api/combine/imports/${started.import}/skills/${encodeURIComponent(item)}`, "PUT", bytes);
  }
  if (started.keys.length) {
    const { keys } = await read<{ keys: unknown[] }>(phone, "/api/combine/package/keys", "POST", { providers: started.keys });
    await read(computer, `/api/combine/imports/${started.import}/keys`, "PUT", { keys });
  }
  const reminders = (manifest.items as any[]).filter(item => item.kind === "todo" && !item.completed && item.dueAt).map(item => (item.id as string).slice("todo:".length));
  if (options.stopBeforeCommit) return { manifest, preview, started, reminders, receipt: undefined };
  // The reminders the phone held before they were due are the ones the computer sends; after the receipt, the ones it took stop here for good, and any it
  // couldn't take come back.
  const held = await read<{ upcoming: string[] }>(phone, "/api/combine/package/reminders", "POST", { action: "hold", ids: reminders });
  const receipt = await read<any>(computer, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming: held.upcoming });
  if (receipt.reminders.taken.length) await read(phone, "/api/combine/package/reminders", "POST", { action: "moved", ids: receipt.reminders.taken });
  if (receipt.reminders.left.length) await read(phone, "/api/combine/package/reminders", "POST", { action: "release", ids: receipt.reminders.left });
  return { manifest, preview, started, reminders, receipt, held };
}

/** Part 3b: Keep a copy, as the iPhone app does it: the computer's package (with ?copy=1) read from the computer, taken in by This iPhone's core, and committed
 * with no reminders to send (the computer keeps running its own). */
export async function keepCopy(computer: Side, phone: Side, options: { computerName?: string; name?: "computer" | "phone"; stopBeforeCommit?: true } = {}) {
  const manifest = await read<any>(computer, `/api/combine/package?name=${encodeURIComponent(options.computerName ?? "Studio Mac")}&kind=Mac&copy=1`);
  const preview = await read<any>(phone, "/api/combine/preview", "POST", { manifest });
  const started = await read<{ import: string; chats: string[]; keys: string[]; skills: string[]; mode: string }>(phone, "/api/combine/imports", "POST",
    { preview: preview.preview, keys: [], name: options.name ?? "computer" }, 201);
  for (const chat of started.chats) {
    const bytes = new Uint8Array(await (await send(computer, `/api/combine/package/chats/${encodeURIComponent(chat)}`)).arrayBuffer());
    await read(phone, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(chat)}`, "PUT", bytes);
  }
  for (const item of started.skills ?? []) {
    const bytes = new Uint8Array(await (await send(computer, `/api/combine/package/skills/${encodeURIComponent(item.slice("skill:".length))}`)).arrayBuffer());
    await read(phone, `/api/combine/imports/${started.import}/skills/${encodeURIComponent(item)}`, "PUT", bytes);
  }
  if (options.stopBeforeCommit) return { manifest, preview, started, receipt: undefined };
  const receipt = await read<any>(phone, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming: [] });
  return { manifest, preview, started, receipt };
}

/** Decision 0105 (step 4, 4a): a computer that merges a device's own agent back by difference. */
export const differenceGates = { ...gates, OPENOX_COMBINE_DIFFERENCE: "1" };
/** A device's own agent, as 4a-2's iPhone app will name it: its install, its name and its kind. */
export const ownDevice = { host: "own-iphone:profile-own", name: deviceName, kind: "iPhone" };
type FieldTimes = Partial<Record<"title" | "outcome" | "notes" | "completed" | "due", number>>;
/** The items of a manifest by difference, made by hand: a memory line, a goal and a to-do, each keeping its id from one merge to the next as the device's own
 * stores do; `times`, when the device last changed each field (on its own clock). */
export const own = {
  memory: (text: string) => ({ kind: "memory", id: memoryID(text), fingerprint: fingerprintOf(normalize(text)), text }),
  goal: (id: string, value: { title: string; outcome: string; notes?: string; completed?: true }, times?: FieldTimes) =>
    ({ kind: "goal", id: `goal:${id}`, fingerprint: fingerprintOf(value), ...value, ...times ? { times } : {} }),
  todo: (id: string, value: { title: string; notes?: string; dueAt?: string; completed?: boolean; moved?: true }, times?: FieldTimes) =>
    ({ kind: "todo", id: `todo:${id}`, fingerprint: fingerprintOf(value), title: value.title, ...value.notes !== undefined ? { notes: value.notes } : {},
      dueAt: value.dueAt ?? null, timeZone: value.dueAt ? zone : null, completed: value.completed ?? false, ...value.moved ? { moved: true } : {},
      ...times ? { times } : {} }),
};
/** The device's manifest, made now on its clock (`skew`: how far it runs ahead), by difference unless `difference: false` (as today's); `merges` (4c): the
 * kinds the device and the computer both merge by difference, as a 4c app names them. */
export const ownManifest = (items: unknown[], options: { difference?: boolean; skew?: number; merges?: string[] } = {}) => ({ version: 1, device: ownDevice,
  createdAt: new Date(Date.now() + (options.skew ?? 0)).toISOString(), identity: { name: "OpenOx", custom: false }, tabs: null, keys: [], items,
  ...options.difference === false ? {} : { difference: true }, ...options.merges ? { merges: options.merges } : {} });
/** Decision 0105 (step 4, 4c): the kinds a 4c app merges by difference (`PhonePackage.kinds` in CombineFlow.swift). */
const appKinds = ["memory", "goals", "todos", "chats", "skills", "identity"];
/** A merge back, as 4a-2's app will make it: the preview, the import (`again`: Add them again), the reminders it holds (its to-dos with a time still to come
 * that are still its own), then the commit. */
export async function mergeBack(computer: Side, manifest: any, options: { again?: true; upcoming?: string[]; stopBeforeCommit?: true } = {}) {
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  const started = await read<{ import: string; chats: string[] }>(computer, "/api/combine/imports", "POST",
    { preview: preview.preview, keys: [], name: "computer", ...options.again ? { again: true } : {} }, 201);
  if (options.stopBeforeCommit) return { preview, started, receipt: undefined as any };
  const upcoming = options.upcoming ?? (manifest.items as any[]).filter(item => item.kind === "todo" && !item.completed && !item.moved && item.dueAt
    && Date.parse(item.dueAt) > Date.now()).map(item => (item.id as string).slice("todo:".length));
  const receipt = await read<any>(computer, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming });
  return { preview, started, receipt };
}
/** Decision 0105 (step 4, 4a-2): This iPhone merging back from its own core, as the iPhone app does it with OX_COMBINE_DIFFERENCE. It asks the computer
 * what it merges by difference and when this install last merged there (`state`); reads its package by difference right before the preview (its time sets
 * how the computer corrects the phone's clock); with nothing new, makes no import (`nothing`) unless it adds back what an Undo took (`again`); otherwise
 * the import, the chats and skills staged, the reminders held (its to-dos with a time still to come that are still its own: not `moved`), the commit, then
 * each reminder moved or released as the receipt says. 4b (as 4b-2's app will): asked by a computer that lists `chats` (unless `chats: false`, an app
 * from before), with where each chat is; each chat fetched as the import's `parts` say (the turns after `after` up to `upTo`), and one whose place the
 * core lost (409 `mark_missing`), or that `lost` names, left out and named in the skip's `lost`. 4c (as 4c's app does): asked by a computer that lists the
 * person's skills or the agent, with `merges`, the kinds both merge by difference (unless `merges: false`, an app from before 4c, or `chats: false`, one
 * from before 4b); `lists` stands in for an older computer's list of kinds; `name` answers the agent's question. */
export async function phoneMerge(phone: Phone, computer: Side, options: { again?: true; stopBeforeCommit?: true; chats?: false; lost?: string[]; merges?: false;
  lists?: string[]; name?: "computer" | "phone" } = {}): Promise<{
  state: any; manifest: any; preview: any; nothing: boolean; started: any; reminders: string[]; held?: { upcoming: string[] }; receipt: any; lost: string[] }> {
  const host = (await manifestOf(phone)).device.host as string;
  const state = await read<any>(computer, `/api/combine?device=${encodeURIComponent(host)}`), lists: string[] = options.lists ?? state.difference ?? [];
  const difference = Array.isArray(state.difference) && lists.length > 0, chats = difference && options.chats !== false && lists.includes("chats");
  const merges = difference && options.chats !== false && options.merges !== false && (lists.includes("skills") || lists.includes("identity"))
    ? appKinds.filter(kind => lists.includes(kind)) : undefined;
  const manifest = await read<any>(phone, `/api/combine/package?name=${encodeURIComponent(deviceName)}&kind=iPhone${difference ? "&difference=1" : ""}${chats ? "&chats=1" : ""}`
    + `${merges ? `&merges=${merges.join(",")}` : ""}`);
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  if (preview.difference?.nothing && !options.again) return { state, manifest, preview, nothing: true, started: undefined, reminders: [], receipt: undefined, lost: [] };
  const started = await read<{ import: string; chats: string[]; skills: string[]; parts?: Record<string, { after?: number; upTo: number }> }>(computer, "/api/combine/imports",
    "POST", { preview: preview.preview, keys: [], name: options.name ?? "computer", ...options.again ? { again: true } : {} }, 201);
  const lost: string[] = [];
  for (const chat of started.chats) {
    if (options.lost?.includes(chat)) { lost.push(chat); continue; }
    const bytes = await partOf(phone, chat, started.parts?.[chat]);
    if (bytes === "mark_missing") { lost.push(chat); continue; }
    await read(computer, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(chat)}`, "PUT", bytes);
  }
  if (lost.length) await read(computer, `/api/combine/imports/${started.import}/skip`, "POST", { chats: [], keys: [], skills: [], lost });
  for (const item of started.skills ?? []) {
    const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/skills/${encodeURIComponent(item.slice("skill:".length))}`)).arrayBuffer());
    await read(computer, `/api/combine/imports/${started.import}/skills/${encodeURIComponent(item)}`, "PUT", bytes);
  }
  const reminders = (manifest.items as any[]).filter(item => item.kind === "todo" && !item.completed && !item.moved && item.dueAt)
    .map(item => (item.id as string).slice("todo:".length));
  if (options.stopBeforeCommit) return { state, manifest, preview, started, reminders, nothing: false, receipt: undefined, lost };
  const held = reminders.length ? await read<{ upcoming: string[] }>(phone, "/api/combine/package/reminders", "POST", { action: "hold", ids: reminders }) : { upcoming: [] };
  const receipt = await read<any>(computer, `/api/combine/imports/${started.import}/commit`, "POST", { upcoming: held.upcoming });
  if (receipt.reminders.taken.length) await read(phone, "/api/combine/package/reminders", "POST", { action: "moved", ids: receipt.reminders.taken });
  if (receipt.reminders.left.length) await read(phone, "/api/combine/package/reminders", "POST", { action: "release", ids: receipt.reminders.left });
  return { state, manifest, preview, started, reminders, held, nothing: false, receipt, lost };
}
/** Decision 0105 (step 4, 4b): one of This iPhone's chats as its core gives it: whole, or (`part`) its turns after `after` up to `upTo`; `mark_missing`
 * when the core no longer has that place in the chat. */
export async function partOf(phone: Side, chat: string, part?: { after?: number; upTo: number }): Promise<Uint8Array | "mark_missing"> {
  const query = part ? `?${new URLSearchParams({ ...part.after !== undefined ? { after: String(part.after) } : {}, upTo: String(part.upTo) })}` : "";
  const response = await send(phone, `/api/combine/package/chats/${encodeURIComponent(chat)}${query}`);
  if (response.status === 409 && ((await response.clone().json().catch(() => ({}))) as { code?: string }).code === "mark_missing") return "mark_missing";
  if (!response.ok) throw new Error(`The chat's package ${chat}${query}: ${response.status} ${await response.text()}`);
  return new Uint8Array(await response.arrayBuffer());
}
/** Nothing new since the device's last merge: the preview says so, and no import is made (409 `combine_nothing`). Its preview. */
export async function nothingNew(computer: Side, manifest: any) {
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  expect(preview.difference).toMatchObject({ nothing: true });
  const response = await send(computer, "/api/combine/imports", "POST", { preview: preview.preview, keys: [], name: "computer" });
  expect([response.status, ((await response.json()) as { code?: string }).code]).toEqual([409, "combine_nothing"]);
  return preview;
}

/** After the last test: the model, the folders and the environment as they were. */
export async function cleanUp() {
  model.stop(true);
  for (const path of folders) await rm(path, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
}

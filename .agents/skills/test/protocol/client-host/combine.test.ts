import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readConversationPackage } from "../../../../../apps/linux/src/conversation-package";
import { gates, combinePaths, stagedChat, send, read, until, startPhone, openComputer, closeComputer, say, chats, setMemory, memoryText, suggestions, handed, at, zone,
  deviceName, manifestOf, combine, cleanUp, makeSkill, skillsOf, agentOf, rename, setSoul, setDescription, builtInModel, defaultModelOf,
  type Phone, type Running, type Side } from "./fixtures/combine-sides";
import { memoryID, skillFingerprint } from "../../../../../apps/linux/src/vm/combine-format";
import { decodeSkillPackage, encodeSkillPackage } from "../../../../../apps/linux/src/vm/skills-package";

// Decision 0083 (0068's round 13, part 1): a device with its own data joins a computer. This iPhone's core runs in its own process (the gates are process-wide);
// the computer runs here; the test plays the app, which reads the phone's package and sends it to the computer itself.

/** The summary cards in a computer's Main chat for one import (more than one would be a duplicate). */
const cardsOf = async (side: Side, id: string) => {
  const main = await read<{ id: number }>(side, "/api/conversations/main");
  const view = await read<{ blocks: { kind: { items?: { combineCard?: any }[] } }[] }>(side, `/api/conversations/${main.id}`);
  return view.blocks.flatMap(block => block.kind.items ?? []).filter(item => item.combineCard?.import === id).map(item => item.combineCard);
};
const hello = async (side: Side, words = "Hello from the Mac") => say(side, (await read<{ id: number }>(side, "/api/conversations/main", "POST", {})).id, words);

let phone: Phone, computer: Running, firstImport = "", firstReceipt: any;
const phoneChats: Record<string, number> = {};
const phoneKey = "sk-phone-openai-key-1234567890", computerAnthropic = "sk-ant-computer-0987654321";

beforeAll(async () => {
  computer = await openComputer();
  phone = await startPhone("phone-one");
  // The phone: Main chat, a pinned chat, an archived chat, a chat with a file, memory, goals, Todos (one with a reminder), its own name, Tabs and two keys.
  phoneChats.main = (await read<{ id: number }>(phone, "/api/conversations/main", "POST", {})).id;
  await say(phone, phoneChats.main, "Hello from the phone");
  for (const [name, words] of [["pinned", "Plan the trip to Kyoto"], ["archived", "Old notes about the move"], ["file", "Here's the menu"]] as const) {
    phoneChats[name] = (await read<{ id: number }>(phone, "/api/conversations", "POST", {})).id;
    const attachments: string[] = [];
    if (name === "file") {
      const entry = await read<{ path: string }>(phone, `/api/conversations/${phoneChats[name]}/attachments?name=menu.txt`, "POST", new TextEncoder().encode("Soup, bread"));
      attachments.push(entry.path);
    }
    await say(phone, phoneChats[name]!, words, attachments);
  }
  await read(phone, `/api/conversations/${phoneChats.pinned}`, "PATCH", { favorite: true });
  await read(phone, `/api/conversations/${phoneChats.archived}`, "PATCH", { archived: true });
  await setMemory(phone, "# Memory\n\n- I'm allergic to peanuts\n- My sister is called Mei\n- likes   JAZZ music\n");
  for (const [title, outcome] of [["Run a 10k", "Finish under an hour"], ["Learn piano", "Play one song"]]) {
    await read(phone, "/api/goals", "POST", { title, outcome }, 201, { "idempotency-key": `goal-${title.replace(/\W/g, "")}` });
  }
  await send(phone, "/api/todos", "POST", { title: "Pay the rent", dueAt: at(24), timeZone: zone }, { "idempotency-key": "rent" });
  await send(phone, "/api/todos", "POST", { title: "Buy milk" }, { "idempotency-key": "milk" });
  // A Todo already done goes in the package as done, and the computer leaves it out.
  const errand = (await read<{ todo: { id: string; revision: number } }>(phone, "/api/todos", "POST", { title: "Old errand" }, undefined, { "idempotency-key": "errand" })).todo;
  await read(phone, `/api/todos/${errand.id}`, "PATCH", { expectedRevision: errand.revision, completed: true });
  const identity = (await read<{ agent: { revision: number } }>(phone, "/api/identity")).agent;
  await read(phone, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Ava" });
  await read(phone, "/api/settings/app-navigation", "PUT", { tabs: ["goals", "feed"], others: ["ideas", "computer", "connectors", "library"] });
  await read(phone, "/api/settings/providers/openai/key", "PUT", { key: phoneKey });
  await read(phone, "/api/settings/providers/anthropic/key", "PUT", { key: "sk-ant-phone-1111111111" });
  // The computer: its own Main chat, memory (one line the phone also has, spelled differently), a goal the phone also has, its own name and an Anthropic key.
  const main = (await read<{ id: number }>(computer, "/api/conversations/main", "POST", {})).id;
  await say(computer, main, "Hello from the Mac");
  await setMemory(computer, "# Memory\n\n- Likes jazz music\n- Works at Acme\n");
  await read(computer, "/api/goals", "POST", { title: "Learn piano", outcome: "Play one song" }, 201, { "idempotency-key": "goal-piano" });
  const computerIdentity = (await read<{ agent: { revision: number } }>(computer, "/api/identity")).agent;
  await read(computer, "/api/identity", "PATCH", { expectedRevision: computerIdentity.revision, name: "Max" });
  await read(computer, "/api/settings/providers/anthropic/key", "PUT", { key: computerAnthropic });
}, 120_000);

afterAll(async () => {
  phone?.child.kill();
  await phone?.child.exited;
  if (computer) await closeComputer(computer).catch(() => {});
  await cleanUp();
});

test("Combine WR-57 (decision 0083): the phone's package lists its data without keys, a chat reads back with its file, keys only by choice, and reminders hold", async () => {
  const manifest = await manifestOf(phone);
  // The device is its install: every iPhone's core has the same Host ID, so its Profile's ID tells them apart (part 2).
  const profile = (await read<{ profile: { id: string } }>(phone, "/api/settings")).profile.id;
  expect(manifest).toMatchObject({ version: 1, device: { host: `phone-one:${profile}`, name: deviceName, kind: "iPhone" }, identity: { name: "Ava", custom: true }, tabs: ["goals", "feed"] });
  const kinds = (kind: string) => (manifest.items as any[]).filter(item => item.kind === kind);
  expect(kinds("chat").length).toBe(4);
  expect(kinds("chat").find(chat => chat.mainChat)).toBeDefined();
  expect(kinds("chat").filter(chat => chat.favorite).length).toBe(1);
  expect(kinds("chat").filter(chat => chat.archived).length).toBe(1);
  // As written: kept once on the computer by ignoring case and spacing (WR-40), not by rewriting it here.
  expect(kinds("memory").map(item => item.text).sort()).toEqual(["I'm allergic to peanuts", "My sister is called Mei", "likes   JAZZ music"].sort());
  expect(kinds("goal").length).toBe(2);
  expect(kinds("todo").map(item => item.title).sort()).toEqual(["Buy milk", "Old errand", "Pay the rent"]);
  expect(kinds("todo").find(item => item.title === "Old errand").completed).toBe(true);
  expect(manifest.keys.map((key: any) => key.provider).sort()).toEqual(["anthropic", "openai"]);
  // W18: no key in the package.
  expect(JSON.stringify(manifest)).not.toContain("sk-");
  const fileChat = kinds("chat").find(chat => chat.id.endsWith(`:${phoneChats.file}`));
  const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(fileChat.id)}`)).arrayBuffer());
  const value = readConversationPackage(bytes);
  expect(value.turns.length).toBeGreaterThanOrEqual(2);
  expect([...value.artifacts.values()].map(data => new TextDecoder().decode(data))).toContain("Soup, bread");
  expect((await send(phone, "/api/combine/package/chats/chat:1:999999")).status).toBe(404);
  // Keys only for the providers asked for, and only those with one.
  expect(await read(phone, "/api/combine/package/keys", "POST", { providers: ["openai", "google"] })).toEqual({ keys: [{ provider: "openai", key: phoneKey }] });
  // One owner at a time: a held reminder leaves the app's list; released, it's back.
  const rent = kinds("todo").find(item => item.title === "Pay the rent").id.slice("todo:".length);
  await until(() => handed(phone), list => list.some(item => item.id === rent));
  await read(phone, "/api/combine/package/reminders", "POST", { action: "hold", ids: [rent] });
  expect((await handed(phone)).some(item => item.id === rent)).toBe(false);
  await read(phone, "/api/combine/package/reminders", "POST", { action: "release", ids: [rent] });
  expect((await handed(phone)).some(item => item.id === rent)).toBe(true);
  expect((await send(phone, "/api/combine/package/reminders", "POST", { action: "explode", ids: [rent] })).status).toBe(400);
  // Part 3b: each side has both halves (a computer gives its package for Keep a copy; This iPhone takes a copy in), but a computer never gives its keys or
  // holds reminders for a device.
  expect((await send(computer, "/api/combine/package")).status).toBe(200);
  expect((await send(computer, "/api/combine/package/keys", "POST", { providers: ["anthropic"] })).status).toBe(404);
  expect((await send(computer, "/api/combine/package/reminders", "POST", { action: "hold", ids: [rent] })).status).toBe(404);
  expect((await send(phone, "/api/combine")).status).toBe(200);
}, 60_000);

test("Combine WR-40/WR-41 (decision 0083): the preview's sections, a staged copy nothing sees before the commit, repeats ignored and one receipt", async () => {
  const available = await read<any>(computer, "/api/combine");
  expect(available).toMatchObject({ available: true, version: 1, empty: false, busy: null, name: "Max" });
  expect(available.counts).toMatchObject({ chats: 1, memories: 2, goals: 1, skills: 0 });
  const manifest = await manifestOf(phone);
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  // W13: added, to review, already there, run here; a key per provider (the computer's own Anthropic key stays); the name question; Tabs differ.
  expect(preview).toMatchObject({ mode: "combine", add: { chats: 4, goals: 1, todos: 2 }, review: { memories: 2 }, already: { count: 2 }, run: { reminders: 1 },
    name: { device: "Ava", computer: "Max" }, tabs: { differ: true } });
  // Part 1b: both agents were set up and differ (their names; SOUL is the default on both and neither has a description), so the person chooses.
  expect(preview.agent).toMatchObject({ takes: "ask", differs: ["name"] });
  expect(preview.review.items.map((item: any) => item.text).sort()).toEqual(["I'm allergic to peanuts", "My sister is called Mei"]);
  expect(preview.keys.length).toBe(2);
  expect(preview.keys).toEqual(expect.arrayContaining([{ provider: "openai", label: expect.any(String), here: false }, { provider: "anthropic", label: expect.any(String), here: true }]));
  // An iPhone has no website sign-ins to leave behind (its core has no browser): only the secrets are listed.
  expect(preview.never).toEqual(["passwords", "codes", "cards", "passkeys"]);
  const before = (await chats(computer)).length;
  const run = await combine(phone, computer, { keys: ["openai", "anthropic"], stopBeforeCommit: true });
  // Only the key the computer doesn't have is taken.
  expect(run.started.keys).toEqual(["openai"]);
  const id = run.started.import;
  // A chat sent twice is staged once.
  const first = run.started.chats[0]!, bytes = new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(first)}`)).arrayBuffer());
  await read(computer, `/api/combine/imports/${id}/chats/${encodeURIComponent(first)}`, "PUT", bytes);
  expect(await read(computer, `/api/combine/imports/${id}`)).toMatchObject({ state: "staging", missing: { chats: [], keys: [] } });
  // W14: nothing is visible before the commit.
  expect((await chats(computer)).length).toBe(before);
  expect((await suggestions(computer)).filter(item => item.reason.startsWith("From "))).toEqual([]);
  expect((await send(computer, `/api/combine/imports/${id}/commit`, "POST")).status).toBe(200);
  const receipt = await read<any>(computer, `/api/combine/imports/${id}`);
  expect(receipt).toMatchObject({ state: "committed", receipt: { import: id, added: { chats: 4, goals: 1, todos: 2, reminders: 1, keys: 1 }, review: 2, already: 2 } });
  // The answer to the commit lost: the receipt is read by the import's id, and committing again returns the same receipt.
  expect(await read(computer, `/api/combine/imports/${id}/commit`, "POST")).toEqual(receipt.receipt);
  expect((await chats(computer)).length).toBe(before + 4);
  expect(receipt.receipt.undoUntil - receipt.receipt.committedAt).toBe(7 * 86_400_000);
  await read(phone, "/api/combine/package/reminders", "POST", { action: "moved", ids: run.reminders });
  firstImport = id;
  firstReceipt = receipt.receipt;
}, 60_000);

test("Combine WR-58 (decision 0083): chats arrive as they were, the phone's Main chat as a side chat, and the summary card in the computer's Main chat", async () => {
  const list = await chats(computer);
  const mains = list.filter(chat => chat.mainChat);
  expect(mains.length).toBe(1);
  expect(mains[0]!.from).toBeUndefined();
  const fromPhone = list.filter(chat => chat.from?.device === deviceName);
  expect(fromPhone.length).toBe(4);
  expect(fromPhone.find(chat => chat.from?.mainChat)!.title).toBe(`Main chat (from ${deviceName})`);
  expect(fromPhone.filter(chat => chat.favorite).length).toBe(1);
  expect(fromPhone.filter(chat => chat.archived).length).toBe(1);
  expect(fromPhone.every(chat => chat.from!.until === firstReceipt.undoUntil)).toBe(true);
  const withFile = fromPhone.find(chat => chat.title.includes("menu") || chat.title.includes("Here's the menu")) ?? fromPhone.find(chat => !chat.from?.mainChat && !chat.favorite && !chat.archived)!;
  const files = await read<{ entries: { name: string }[] }>(computer, `/api/files?path=${encodeURIComponent(`conversations/${withFile.id}`)}`);
  expect(files.entries.some(entry => entry.name.startsWith("menu"))).toBe(true);
  // The card, a Host card in Main chat: what came in, what needs review, what didn't move, Undo until its date.
  const view = await read<{ blocks: { kind: { items?: { combineCard?: any }[] } }[] }>(computer, `/api/conversations/${mains[0]!.id}`);
  const card = view.blocks.flatMap(block => block.kind.items ?? []).find(item => item.combineCard)?.combineCard;
  expect(card).toMatchObject({ import: firstImport, device: deviceName, deviceKind: "iPhone", added: { chats: 4, goals: 1, todos: 2, reminders: 1, keys: 1 }, review: 2, already: 2,
    undoUntil: firstReceipt.undoUntil, undone: false });
  // Every key offered was chosen (the computer's own Anthropic key stays, so that one wasn't offered): no "keys" line.
  expect(card.notMoved.map((item: any) => item.reason)).toEqual(["secrets"]);
  expect(card.kept.sort()).toEqual(["agent", "tabs"]);
  expect(card.agent).toBe("Max");
  // The computer's own name, Tabs and key stay; the chosen key is there.
  expect((await read<{ agent: { name: string } }>(computer, "/api/identity")).agent.name).toBe("Max");
  expect(computer.host.settings.appNavigation?.tabs ?? null).not.toEqual(["goals", "feed"]);
  expect(await computer.host.providers.key("openai")).toBe(phoneKey);
  expect(await computer.host.providers.key("anthropic")).toBe(computerAnthropic);
  // The same device again, unchanged: its chats are already there.
  const again = await read<any>(computer, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) });
  expect(again.add.chats).toBe(0);
  expect(again.already.count).toBeGreaterThanOrEqual(4);
}, 60_000);

test("Combine WR-43 (decision 0083): memory the computer has is kept once; the rest goes to review, From the device, until accepted; Accept all accepts each once", async () => {
  const waiting = (await suggestions(computer)).filter(item => item.status === "pending" && item.reason === `From ${deviceName}`);
  expect(waiting.map(item => item.data.text).sort()).toEqual(["I'm allergic to peanuts", "My sister is called Mei"]);
  const memory = await memoryText(computer);
  expect(memory).not.toContain("peanuts");
  expect(memory.match(/jazz/gi)?.length).toBe(1);
  expect(await read(computer, "/api/review/accept-all", "POST", { ids: waiting.map(item => item.id) })).toEqual({ accepted: 2, failed: 0 });
  const after = await memoryText(computer);
  expect(after.split("I'm allergic to peanuts").length - 1).toBe(1);
  expect(after.split("My sister is called Mei").length - 1).toBe(1);
  expect(await read(computer, "/api/review/accept-all", "POST", { ids: waiting.map(item => item.id) })).toEqual({ accepted: 0, failed: 0 });
}, 60_000);

test("Combine WR-45 (decision 0083): a chosen key is in the computer's store and nowhere else; a package with a field it doesn't know is refused", async () => {
  const logs = await readFile(join(computer.data, "logs", "host.jsonl"), "utf8").catch(() => "");
  expect(logs).not.toContain(phoneKey);
  expect(JSON.stringify(await read(computer, `/api/combine/imports/${firstImport}`))).not.toContain(phoneKey);
  expect(JSON.stringify(await read(computer, "/api/combine/imports"))).not.toContain(phoneKey);
  const manifest = await manifestOf(phone);
  const sneaky = { ...manifest, items: [...manifest.items, { kind: "todo", id: "todo:x", fingerprint: "0".repeat(64), title: "Bank", dueAt: null, timeZone: null, completed: false,
    password: "hunter2" }] };
  expect((await send(computer, "/api/combine/preview", "POST", { manifest: sneaky })).status).toBe(400);
  expect((await send(computer, "/api/combine/preview", "POST", { manifest: { ...manifest, secrets: { card: "4111" } } })).status).toBe(400);
}, 60_000);

test("Combine WR-44 (decision 0083): reminders have one owner: held on the phone through the commit, run on the computer after, put back if it fails", async () => {
  const rent = (await manifestOf(phone)).items.find((item: any) => item.title === "Pay the rent");
  expect(rent).toBeUndefined();
  const rentHere = (await read<{ todos: { title: string; dueAt: string | null; reminder: string | null }[] }>(computer, "/api/todos")).todos.filter(todo => todo.title === "Pay the rent");
  expect(rentHere.length).toBe(1);
  expect(rentHere[0]!.reminder).toBe("pending");
  expect((await handed(phone)).some(item => item.title === "Pay the rent")).toBe(false);
  // A second device whose commit fails: its reminder is put back on it.
  const ipad = await startPhone("ipad-one");
  try {
    await send(ipad, "/api/todos", "POST", { title: "Water the plants", dueAt: at(5), timeZone: zone }, { "idempotency-key": "water" });
    const medicineDue = Date.now() + 4_000;
    await send(ipad, "/api/todos", "POST", { title: "Take medicine", dueAt: new Date(medicineDue).toISOString(), timeZone: zone }, { "idempotency-key": "medicine" });
    const medicine = async () => (await read<{ todos: { title: string; reminder: string | null }[] }>(ipad, "/api/todos")).todos.find(todo => todo.title === "Take medicine")?.reminder;
    const chat = (await read<{ id: number }>(ipad, "/api/conversations", "POST", {})).id;
    await say(ipad, chat, "Notes from the iPad");
    const run = await combine(ipad, computer, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad"), stopBeforeCommit: true });
    await read(ipad, "/api/combine/package/reminders", "POST", { action: "hold", ids: run.reminders });
    expect((await handed(ipad)).some(item => item.title === "Water the plants")).toBe(false);
    // One falls due while it's held: the iPad doesn't send it.
    await Bun.sleep(Math.max(0, medicineDue - Date.now()) + 1_500);
    expect(await medicine()).toBe("pending");
    // The commit fails (a chat didn't arrive): the reminders go back to the iPad, and nothing runs twice; the one that fell due is sent there now.
    for (const chat of run.started.chats) await rm(join((await combinePaths(computer.data)).staging(run.started.import), stagedChat(chat)), { force: true });
    const failed = await send(computer, `/api/combine/imports/${run.started.import}/commit`, "POST");
    expect(failed.status).toBe(409);
    await read(ipad, "/api/combine/package/reminders", "POST", { action: "release", ids: run.reminders });
    expect((await handed(ipad)).some(item => item.title === "Water the plants")).toBe(true);
    await until(medicine, value => value === "queued", 5_000);
    expect((await read<{ todos: { title: string }[] }>(computer, "/api/todos")).todos.some(todo => todo.title === "Water the plants")).toBe(false);
    await read(computer, `/api/combine/imports/${run.started.import}`, "DELETE");
    // A reminder that falls due during the handover (held before it was due, committed after) goes off once, on the computer, late.
    const stretchDue = Date.now() + 4_000;
    await send(ipad, "/api/todos", "POST", { title: "Stretch", dueAt: new Date(stretchDue).toISOString(), timeZone: zone }, { "idempotency-key": "stretch" });
    const late = await combine(ipad, computer, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad"), stopBeforeCommit: true });
    const stretchID = (late.manifest.items as any[]).find(item => item.title === "Stretch").id.slice("todo:".length) as string;
    const held = await read<{ upcoming: string[] }>(ipad, "/api/combine/package/reminders", "POST", { action: "hold", ids: late.reminders });
    expect(held.upcoming).toContain(stretchID);
    await Bun.sleep(Math.max(0, stretchDue - Date.now()) + 500);
    const receipt = await read<any>(computer, `/api/combine/imports/${late.started.import}/commit`, "POST", { upcoming: held.upcoming });
    expect(receipt.reminders.taken).toContain(stretchID);
    await read(ipad, "/api/combine/package/reminders", "POST", { action: "moved", ids: receipt.reminders.taken });
    const stretch = async (side: Side) => (await read<{ todos: { id: string; title: string; reminder: string | null }[] }>(side, "/api/todos")).todos.filter(todo => todo.title === "Stretch");
    await until(() => stretch(computer), list => list.length === 1 && list[0]!.reminder === "queued");
    // Sent here: its notice is in the computer's Inbox (not just marked as gone off elsewhere).
    const sentHere = (await stretch(computer))[0]!.id;
    expect((await read<{ notifications: { tag: string }[] }>(computer, "/api/notifications")).notifications.some(notice => notice.tag === `todo-${sentHere}`)).toBe(true);
    expect((await stretch(ipad))[0]!.reminder).toBe("pending");
    expect((await handed(ipad)).some(item => item.title === "Stretch")).toBe(false);
  } finally { ipad.child.kill(); await ipad.child.exited; }
}, 90_000);

test("Combine WR-46 (decision 0083): one device at a time, a newer format, the gate off, and staging left for a day", async () => {
  const ipad = await startPhone("ipad-two");
  try {
    const chat = (await read<{ id: number }>(ipad, "/api/conversations", "POST", {})).id;
    await say(ipad, chat, "Another iPad chat");
    const held = await combine(ipad, computer, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad"), stopBeforeCommit: true });
    expect((await read<any>(computer, "/api/combine")).busy).toMatchObject({ device: "Percy's iPad", import: held.started.import });
    // The iPhone waits: 409, naming the iPad.
    const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) });
    const busy = await send(computer, "/api/combine/imports", "POST", { preview: preview.preview, keys: [] });
    expect(busy.status).toBe(409);
    expect(await busy.text()).toContain("Percy's iPad");
    // A newer format asks for an update.
    const newer = await send(computer, "/api/combine/preview", "POST", { manifest: { ...(await manifestOf(phone)), version: 2 } });
    expect(newer.status).toBe(409);
    expect(await newer.text()).toContain("Update OpenOx");
    // The iPad's import left for more than a day is dropped: "Start again". Then the iPhone goes through.
    await closeComputer(computer);
    const file = (await combinePaths(computer.data)).imports, stored = JSON.parse(await readFile(file, "utf8"));
    stored.imports[held.started.import].touchedAt = Date.now() - 25 * 3_600_000;
    await writeFile(file, JSON.stringify(stored));
    computer = await openComputer(computer.data);
    expect(await read(computer, `/api/combine/imports/${held.started.import}`)).toMatchObject({ state: "expired", message: "Start again" });
    expect((await read<any>(computer, "/api/combine")).busy).toBeNull();
    const fresh = await read<any>(computer, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) });
    const started = await send(computer, "/api/combine/imports", "POST", { preview: fresh.preview, keys: [] });
    expect(started.status).toBe(201);
    await read(computer, `/api/combine/imports/${((await started.json()) as { import: string }).import}`, "DELETE");
  } finally { ipad.child.kill(); await ipad.child.exited; }
  // The gate off: no combining on this computer.
  const off = await openComputer(undefined, { ...gates, OPENOX_COMBINE: "0" });
  // An import that isn't on a computer is told apart from a computer without combining (part 2: only the first means it's gone).
  const unknown = await send(computer, `/api/combine/imports/${crypto.randomUUID()}`);
  expect([unknown.status, ((await unknown.json()) as { code?: string }).code]).toEqual([404, "combine_unknown"]);
  try {
    expect((await send(off, "/api/combine")).status).toBe(404);
    const plain = await send(off, `/api/combine/imports/${crypto.randomUUID()}`);
    expect([plain.status, ((await plain.json()) as { code?: string }).code]).toEqual([404, undefined]);
  } finally { await closeComputer(off); Object.assign(process.env, gates); }
}, 120_000);

test("Combine WR-42 (decision 0083): Undo lists what stays because it changed, removes the rest as one unit, keeps copied keys, and ends after 7 days", async () => {
  const fromPhone = (await chats(computer)).filter(chat => chat.from?.device === deviceName);
  const continued = fromPhone.find(chat => chat.favorite)!;
  await say(computer, continued.id, "Continuing this on the Mac");
  const prepared = await read<any>(computer, `/api/combine/imports/${firstImport}/undo`, "POST", {});
  expect(prepared.stays).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "chat", reason: "continued" })]));
  expect(prepared.removes.filter((item: any) => item.kind === "chat").length).toBe(3);
  expect(prepared.removes.filter((item: any) => item.kind === "memory").length).toBe(2);
  expect(prepared.keys).toEqual(["openai"]);
  const undone = await read<any>(computer, `/api/combine/imports/${firstImport}/undo`, "POST", { confirm: true });
  expect(undone).toMatchObject({ state: "undone" });
  const left = (await chats(computer)).filter(chat => chat.from?.device === deviceName);
  expect(left.map(chat => chat.id)).toEqual([continued.id]);
  const memory = await memoryText(computer);
  expect(memory).not.toContain("peanuts");
  expect(memory).toContain("Works at Acme");
  expect((await read<{ goals: { title: string }[] }>(computer, "/api/goals")).goals.filter(goal => goal.title === "Run a 10k")).toEqual([]);
  expect((await read<{ todos: { title: string }[] }>(computer, "/api/todos")).todos.filter(todo => todo.title === "Pay the rent")).toEqual([]);
  expect(await computer.host.providers.key("openai")).toBe(phoneKey);
  const main = (await chats(computer)).find(chat => chat.mainChat)!;
  const view = await read<{ blocks: { kind: { items?: { combineCard?: any }[] } }[] }>(computer, `/api/conversations/${main.id}`);
  expect(view.blocks.flatMap(block => block.kind.items ?? []).find(item => item.combineCard?.import === firstImport)?.combineCard.undone).toBe(true);
  // Again: the same answer, nothing more.
  expect(await read(computer, `/api/combine/imports/${firstImport}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
  // After 7 days, Undo is refused.
  const late = await combine(phone, computer);
  await closeComputer(computer);
  const file = (await combinePaths(computer.data)).imports, stored = JSON.parse(await readFile(file, "utf8"));
  stored.imports[late.started.import].undoUntil = Date.now() - 1_000;
  // More than 100 newer attempts that came to nothing: they're trimmed, but never a committed import.
  for (let n = 0; n < 101; n++) {
    const id = crypto.randomUUID(), at_ = Date.now() + n;
    stored.imports[id] = { id, caller: "", device: { host: "phone-one", name: deviceName, kind: "iPhone" }, state: "cancelled", createdAt: at_, touchedAt: at_,
      plan: { ...stored.imports[late.started.import].plan, chats: [], memory: [], goals: [], todos: [] }, journal: { skipped: [] }, ledger: [] };
  }
  await writeFile(file, JSON.stringify(stored));
  computer = await openComputer(computer.data);
  expect((await send(computer, `/api/combine/imports/${late.started.import}/undo`, "POST", {})).status).toBe(409);
  // Finished imports keep only what later ones need: past its Undo, a commit keeps its chats' sources.
  const pruned = JSON.parse(await readFile(file, "utf8")).imports;
  expect(pruned[late.started.import].ledger.length).toBeGreaterThan(0);
  expect(pruned[late.started.import].ledger.every((entry: any) => entry.kind === "chat" && entry.title === "")).toBe(true);
  expect([pruned[late.started.import].plan.chats, pruned[late.started.import].plan.memory]).toEqual([[], []]);
  // The 100 newest of those that came to nothing or were undone stay: the oldest undone one went, the committed one (older still) didn't.
  expect(Object.values(pruned).filter((record: any) => record.state === "cancelled").length).toBe(100);
  expect(pruned[firstImport]).toBeUndefined();
}, 120_000);

test("Combine WR-58 (decision 0083): Move into an empty computer takes the name, Main chat and Tabs; a commit cut off by a restart completes at start", async () => {
  const empty = await openComputer();
  try {
    expect(await read<any>(empty, "/api/combine")).toMatchObject({ empty: true });
    const fresh = await startPhone("phone-move");
    try {
      const main = (await read<{ id: number }>(fresh, "/api/conversations/main", "POST", {})).id;
      await say(fresh, main, "Hello, new Mac mini");
      const identity = (await read<{ agent: { revision: number } }>(fresh, "/api/identity")).agent;
      await read(fresh, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Ava" });
      await read(fresh, "/api/settings/app-navigation", "PUT", { tabs: ["ideas", "goals"], others: ["feed", "computer", "connectors", "library"] });
      const run = await combine(fresh, empty, { manifest: await manifestOf(fresh, "Percy's iPhone") });
      expect(run.preview.mode).toBe("move");
      const list = await chats(empty);
      expect(list.filter(chat => chat.mainChat).length).toBe(1);
      expect(list.find(chat => chat.mainChat)!.from).toBeDefined();
      expect((await read<{ agent: { name: string } }>(empty, "/api/identity")).agent.name).toBe("Ava");
      expect(empty.host.settings.appNavigation?.tabs).toEqual(["ideas", "goals"]);
    } finally { fresh.child.kill(); await fresh.child.exited; }
    // A commit cut off by a restart: the import was marked committing, then the Host stopped. At start it completes, making each chat once.
    const another = await openComputer();
    const main = (await read<{ id: number }>(another, "/api/conversations/main", "POST", {})).id;
    await say(another, main, "Already here");
    const run = await combine(phone, another, { stopBeforeCommit: true });
    await closeComputer(another);
    const file = (await combinePaths(another.data)).imports, stored = JSON.parse(await readFile(file, "utf8"));
    stored.imports[run.started.import].state = "committing";
    await writeFile(file, JSON.stringify(stored));
    const reopened = await openComputer(another.data);
    try {
      const state = await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
      expect(state.receipt.added.chats).toBe(run.started.chats.length);
      expect((await chats(reopened)).filter(chat => chat.from).length).toBe(run.started.chats.length);
    } finally { await closeComputer(reopened); }
  } finally { await closeComputer(empty); }
}, 120_000);

test("Combine WR-41b (decision 0083): Data controls go on working: Export has the imports, what was staged goes at the commit or Cancel, and Reset clears them all", async () => {
  const other = await openComputer();
  try {
    await hello(other);
    await combine(phone, other);
    const cancelled = await combine(phone, other, { stopBeforeCommit: true });
    await read(other, `/api/combine/imports/${cancelled.started.import}`, "DELETE");
    const paths = await combinePaths(other.data);
    // The records keep no copy of the device's manifest; what was staged, with the manifest, is gone.
    const stored = JSON.parse(await readFile(paths.imports, "utf8")) as { imports: Record<string, Record<string, unknown>> };
    expect(Object.values(stored.imports).map(record => "manifest" in record)).toEqual([false, false]);
    expect(await readdir(paths.stagingRoot).catch(() => [])).toEqual([]);
    const exported = await send(other, "/api/data-controls/exports", "POST", {});
    expect(exported.status).toBe(200);
    expect(new TextDecoder().decode(new Uint8Array(await exported.arrayBuffer()))).toContain("vm/state/combine-imports.json");
    // One staged, then Reset: the imports and the staged copy go with everything else.
    const staged = await combine(phone, other, { stopBeforeCommit: true });
    expect((await readdir(paths.staging(staged.started.import))).length).toBeGreaterThan(0);
    // What's staged isn't content: Export doesn't carry it or the device's manifest, so its size can't hold Export up.
    const withStaged = new TextDecoder().decode(new Uint8Array(await (await send(other, "/api/data-controls/exports", "POST", {})).arrayBuffer()));
    expect(withStaged).toContain("vm/state/combine-imports.json");
    expect(withStaged).not.toContain(`${staged.started.import}/`);
    const prepared = await read<any>(other, "/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() }, 201);
    const confirmed = await read<any>(other, `/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId,
      inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect(confirmed.phase).toBe("completed");
    expect((await read<{ imports: unknown[] }>(other, "/api/combine/imports")).imports).toEqual([]);
    expect(await readdir(paths.stagingRoot).catch(() => [])).toEqual([]);
  } finally { await closeComputer(other); }
}, 120_000);

test("Combine WR-41c (decision 0083): what a full store can't take is left out and listed; a commit that stops partway can be cancelled, taking back what it made", async () => {
  const roomy = await startPhone("phone-full");
  const full = await openComputer(), stuck = await openComputer();
  try {
    await hello(roomy, "Hello");
    for (const [n, title] of ["Book the dentist", "Renew the passport"].entries()) {
      await read(roomy, "/api/todos", "POST", { title, dueAt: at(2 + n), timeZone: zone }, undefined, { "idempotency-key": title.replace(/\W/g, "-") });
    }
    await say(roomy, (await read<{ id: number }>(roomy, "/api/conversations", "POST", {})).id, "A second chat");
    const manifest = await manifestOf(roomy, "Percy's iPad", "iPad");
    // This computer has room for one more Todo: the other is left out, and the card says so.
    await hello(full);
    for (let n = 0; n < 499; n++) await full.host.profile.todos.create({ title: `Chore ${n}` }, `chore-${n}`);
    const run = await combine(roomy, full, { manifest });
    expect(run.receipt).toMatchObject({ added: { todos: 1 } });
    // The reminder that didn't fit is the phone's again; the other is the computer's.
    expect([run.receipt.reminders.taken.length, run.receipt.reminders.left.length]).toEqual([1, 1]);
    const left = (manifest.items as any[]).find(item => item.id === `todo:${run.receipt.reminders.left[0]}`).title;
    expect((await handed(roomy)).map(item => item.title)).toEqual([left]);
    expect((await cardsOf(full, run.started.import))[0].notMoved).toEqual(expect.arrayContaining([{ reason: "todosFull", count: 1 }]));
    // A commit that stops partway (storing the second chat fails, as a full disk would): it says why and holds other devices back; Cancel takes back the
    // chat it made. (A staged copy that doesn't read back is caught before the commit starts: WR-49b.)
    await hello(stuck);
    const halted = await combine(roomy, stuck, { manifest, stopBeforeCommit: true });
    expect(halted.started.chats.length).toBe(2);
    const store = stuck.host.profile as unknown as { adopt(...args: unknown[]): Promise<unknown> }, adopt = store.adopt, own = Object.hasOwn(store, "adopt");
    let adopted = 0;
    store.adopt = async function (this: unknown, ...args: unknown[]) {
      if (++adopted === 2) throw new Error("No space left on the disk");
      return await adopt.apply(this, args);
    };
    try { expect((await send(stuck, `/api/combine/imports/${halted.started.import}/commit`, "POST")).ok).toBe(false); }
    finally { if (own) store.adopt = adopt; else delete (store as { adopt?: unknown }).adopt; }
    const state = await read<any>(stuck, `/api/combine/imports/${halted.started.import}`);
    expect(state.state).toBe("committing");
    expect(state.problem).toBeTruthy();
    expect((await chats(stuck)).filter(chat => chat.from).length).toBe(1);
    expect((await read<any>(stuck, "/api/combine")).busy).toMatchObject({ import: halted.started.import });
    expect((await read<{ imports: any[] }>(stuck, "/api/combine/imports")).imports).toEqual([expect.objectContaining({ import: halted.started.import, state: "committing", stopped: true })]);
    // Any paired device can cancel it (the one that started it may be gone), and this computer's own Data controls.
    const another = { base: stuck.base, token: (await stuck.host.devices.add("Another device", "cli")).token };
    expect(await read<any>(another, `/api/combine/imports/${halted.started.import}`, "DELETE")).toMatchObject({ state: "cancelled" });
    // The phone that started it learns what to do with the reminders it held, whoever cancelled: from the import's state, or by asking again.
    expect(await read<any>(stuck, `/api/combine/imports/${halted.started.import}`)).toMatchObject({ state: "cancelled", reminders: { return: [], keep: [] } });
    expect(await read<any>(stuck, `/api/combine/imports/${halted.started.import}`, "DELETE")).toMatchObject({ state: "cancelled", reminders: { return: [], keep: [] } });
    expect((await chats(stuck)).filter(chat => chat.from)).toEqual([]);
    expect((await read<any>(stuck, "/api/combine")).busy).toBeNull();
  } finally { roomy.child.kill(); await roomy.child.exited; await closeComputer(full); await closeComputer(stuck); }
}, 120_000);

test("Combine WR-40b (decision 0083): whatever the device's own stores hold can be read: long goal notes and outcomes, long Todo notes, a large manifest; a memory line too long to suggest is listed", async () => {
  const roomy = await startPhone("phone-long");
  const other = await openComputer();
  try {
    await hello(roomy, "Hello");
    await read(roomy, "/api/goals", "POST", { title: "Write a book", outcome: "o".repeat(1_500), notes: "n".repeat(6_000) }, 201, { "idempotency-key": "book" });
    await send(roomy, "/api/todos", "POST", { title: "Edit chapter one", notes: "x".repeat(6_000) }, { "idempotency-key": "edit" });
    await setMemory(roomy, `# Memory\n\n- ${"A long thought. ".repeat(90).trim()}\n- Prefers tea\n`);
    await hello(other);
    const manifest = await manifestOf(roomy, "Percy's iPad", "iPad");
    // The long line goes as written, not cut short.
    expect(manifest.items.filter((item: any) => item.kind === "memory").map((item: any) => item.text.length).sort((a: number, b: number) => a - b)).toEqual([11, 1_439]);
    // More than a megabyte of manifest is read (here 3,000 lines of memory).
    const lines = Array.from({ length: 3_000 }, (_, n) => `Fact number ${n}: ${"detail ".repeat(55)}`.trim());
    const large = { ...manifest, items: [...manifest.items, ...lines.map(text => ({ kind: "memory", id: memoryID(text), text,
      fingerprint: new Bun.CryptoHasher("sha256").update(text).digest("hex") }))] };
    expect(JSON.stringify(large).length).toBeGreaterThan(1_048_576);
    expect((await read<any>(other, "/api/combine/preview", "POST", { manifest: large })).review).toMatchObject({ memories: 3_001, tooLong: 1 });
    const run = await combine(roomy, other, { manifest });
    expect(run.preview.review).toMatchObject({ memories: 1, tooLong: 1 });
    const goal = (await read<{ goals: { title: string; outcome: string; notes?: string }[] }>(other, "/api/goals")).goals.find(goal => goal.title === "Write a book")!;
    expect([goal.outcome.length, goal.notes?.length]).toEqual([1_500, 6_000]);
    expect((await read<{ todos: { title: string; notes?: string | null }[] }>(other, "/api/todos")).todos.find(todo => todo.title === "Edit chapter one")!.notes?.length).toBe(6_000);
    expect((await cardsOf(other, run.started.import))[0].notMoved).toEqual(expect.arrayContaining([{ reason: "memoryLong", count: 1 }]));
  } finally { roomy.child.kill(); await roomy.child.exited; await closeComputer(other); }
}, 120_000);

test("Combine WR-44b (decision 0083): each reminder goes off once: one that went off on the phone isn't sent again; one held in time is sent by the computer, never the phone; Undo gives back only what the computer hadn't sent, and keeps a goal the person wrote in", async () => {
  const soon = await startPhone("phone-soon");
  const other = await openComputer();
  const todosOf = async (side: Side) => (await read<{ todos: { id: string; title: string; reminder: string | null }[] }>(side, "/api/todos")).todos;
  const reminderOf = async (side: Side, title: string) => (await todosOf(side)).find(todo => todo.title === title)?.reminder;
  try {
    await hello(soon, "Hello");
    // Went off on the phone a minute ago; due in a few seconds; due in two hours.
    for (const [title, due] of [["Pay the bill", -60_000], ["Call Mum", 5_000], ["Book flights", 7_200_000]] as const) {
      await send(soon, "/api/todos", "POST", { title, dueAt: new Date(Date.now() + due).toISOString(), timeZone: zone }, { "idempotency-key": title.replace(/\W/g, "-") });
    }
    await until(() => reminderOf(soon, "Pay the bill"), value => value === "queued");
    await read(soon, "/api/goals", "POST", { title: "Run a marathon", outcome: "Finish one" }, 201, { "idempotency-key": "marathon" });
    await read(soon, "/api/goals", "POST", { title: "Learn Spanish", outcome: "Hold a conversation" }, 201, { "idempotency-key": "spanish" });
    // A computer with no reminders of its own: nothing else would wake its timer.
    await hello(other);
    const run = await combine(soon, other, { manifest: await manifestOf(soon, "Percy's iPad", "iPad") });
    expect(run.reminders.length).toBe(3);
    expect(run.receipt.reminders.left).toEqual([]);
    // The one that went off on the phone is here as used: never sent again.
    const paid = (await todosOf(other)).find(todo => todo.title === "Pay the bill")!;
    expect(paid.reminder).toBe("queued");
    await until(() => reminderOf(other, "Call Mum"), value => value === "queued", 20_000);
    const notices = (await read<{ notifications: { tag: string }[] }>(other, "/api/notifications")).notifications;
    expect(notices.some(notice => notice.tag === `todo-${paid.id}`)).toBe(false);
    // The phone keeps its copies, but doesn't send the one that's the computer's now.
    await Bun.sleep(1_500);
    expect(await reminderOf(soon, "Call Mum")).toBe("pending");
    // A status line on a goal is the Host's bookkeeping, not an edit; notes the person writes are.
    const goals = (await read<{ goals: { id: string; title: string; revision: number }[] }>(other, "/api/goals")).goals;
    const marathon = goals.find(goal => goal.title === "Run a marathon")!, spanish = goals.find(goal => goal.title === "Learn Spanish")!;
    await read(other, `/api/goals/${marathon.id}`, "PATCH", { expectedRevision: marathon.revision, status: "Signed up for the spring race." });
    await read(other, `/api/goals/${spanish.id}`, "PATCH", { expectedRevision: spanish.revision, notes: "Lessons on Tuesdays" });
    const undo = await read<any>(other, `/api/combine/imports/${run.started.import}/undo`, "POST", {});
    expect(undo.removes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "reminder", title: "Call Mum" }), expect.objectContaining({ kind: "goal", title: "Run a marathon" })]));
    expect(undo.stays).toEqual([expect.objectContaining({ kind: "goal", title: "Learn Spanish", reason: "edited" })]);
    const undone = await read<any>(other, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
    const id = (title: string) => (run.manifest.items as any[]).find(item => item.title === title).id.slice("todo:".length);
    // Sent here: the phone mustn't send it again. The others are the phone's again.
    expect(undone.reminders.keep).toEqual([id("Call Mum")]);
    expect(undone.reminders.return.sort()).toEqual([id("Pay the bill"), id("Book flights")].sort());
    expect(await reminderOf(other, "Call Mum")).toBeUndefined();
    await read(soon, "/api/combine/package/reminders", "POST", { action: "return", ids: undone.reminders.return });
    expect((await handed(soon)).map(item => item.title)).toEqual(["Book flights"]);
    await Bun.sleep(500);
    expect(await reminderOf(soon, "Call Mum")).toBe("pending");
    expect(await reminderOf(soon, "Pay the bill")).toBe("queued");
  } finally { soon.child.kill(); await soon.child.exited; await closeComputer(other); }
}, 120_000);

test("Combine WR-41d (decision 0083): a chat the device can't send, or a key it can't read, is left out and listed; the rest goes through", async () => {
  const other = await openComputer();
  try {
    await hello(other);
    const preview = await read<any>(other, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) });
    const started = await read<{ import: string; chats: string[]; keys: string[] }>(other, "/api/combine/imports", "POST", { preview: preview.preview, keys: ["openai"], name: "computer" }, 201);
    const [left, ...rest] = started.chats;
    expect(await read<any>(other, `/api/combine/imports/${started.import}/skip`, "POST", { chats: [left], keys: ["openai"] })).toMatchObject({ missing: { chats: rest, keys: [] } });
    for (const chat of rest) {
      const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(chat)}`)).arrayBuffer());
      await read(other, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(chat)}`, "PUT", bytes);
    }
    const receipt = await read<any>(other, `/api/combine/imports/${started.import}/commit`, "POST");
    expect(receipt.added).toMatchObject({ chats: rest.length, keys: 0 });
    expect((await cardsOf(other, started.import))[0].notMoved).toEqual(expect.arrayContaining([{ reason: "chats", count: 1 }, { reason: "keysFailed", count: 1 }]));
    expect(await other.host.providers.key("openai")).toBeFalsy();
  } finally { await closeComputer(other); }
}, 120_000);

test("Combine WR-66b (decision 0083, part 2): two installs with the same Host ID are two devices: another phone's import is busy, not this one's own", async () => {
  const other = await openComputer(), twin = await startPhone("phone-one");
  try {
    await hello(other);
    const first = await manifestOf(phone), second = await manifestOf(twin, "Percy's other iPhone");
    expect(first.device.host).not.toBe(second.device.host);
    const preview = await read<any>(other, "/api/combine/preview", "POST", { manifest: first });
    await read(other, "/api/combine/imports", "POST", { preview: preview.preview, keys: [], name: "computer" }, 201);
    const theirs = await read<any>(other, "/api/combine/preview", "POST", { manifest: second });
    const refused = await send(other, "/api/combine/imports", "POST", { preview: theirs.preview, keys: [], name: "computer" });
    expect([refused.status, ((await refused.json()) as { code?: string }).code]).toEqual([409, "combine_busy"]);
    expect((await read<any>(other, "/api/combine")).busy).toMatchObject({ host: first.device.host, device: deviceName });
  } finally { twin.child.kill(); await twin.child.exited; await closeComputer(other); }
}, 120_000);

test("Combine WR-49c (decision 0083, part 2): paired again, the phone is a new device: it reads its commit's receipt and can cancel a staging import, but not send to it", async () => {
  const other = await openComputer();
  try {
    await hello(other);
    // A commit whose answer was lost, then the phone paired again (a new device on the computer).
    const first = await combine(phone, other, {});
    const again = { base: other.base, token: (await other.host.devices.add("The same iPhone, paired again", "browser")).token };
    expect(await read<any>(again, `/api/combine/imports/${first.started.import}/commit`, "POST", {})).toMatchObject({ import: first.started.import });
    // A finished one answers its state to any device, before whose it is.
    const undone = await read<any>(other, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    expect(undone.state).toBe("undone");
    const late = await send(again, `/api/combine/imports/${first.started.import}/commit`, "POST", {});
    expect([late.status, ((await late.json()) as { code?: string }).code]).toEqual([409, "combine_state"]);
    // A staging import: the new device can't send items to it or commit it, and can cancel it, so the computer isn't held for a day.
    const halted = await combine(phone, other, { stopBeforeCommit: true });
    const chat = halted.started.chats[0]!;
    const bytes = new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(chat)}`)).arrayBuffer());
    expect((await send(again, `/api/combine/imports/${halted.started.import}/chats/${encodeURIComponent(chat)}`, "PUT", bytes)).status).toBe(403);
    expect((await send(again, `/api/combine/imports/${halted.started.import}/commit`, "POST", {})).status).toBe(403);
    expect(await read<any>(again, `/api/combine/imports/${halted.started.import}`, "DELETE")).toMatchObject({ state: "cancelled" });
    expect((await read<any>(other, "/api/combine")).busy).toBeNull();
  } finally { await closeComputer(other); }
}, 120_000);

test("Combine WR-49b (decision 0083, part 2): a stop while items arrive: a staged chat left spoiled and keys lost in a restart are asked for again, then it commits once", async () => {
  let other = await openComputer();
  try {
    await hello(other);
    const preview = await read<any>(other, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) });
    const started = await read<{ import: string; chats: string[]; keys: string[] }>(other, "/api/combine/imports", "POST", { preview: preview.preview, keys: ["openai"], name: "computer" }, 201);
    const chatBytes = async (chat: string) => new Uint8Array(await (await send(phone, `/api/combine/package/chats/${encodeURIComponent(chat)}`)).arrayBuffer());
    for (const chat of started.chats) await read(other, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(chat)}`, "PUT", await chatBytes(chat));
    const { keys } = await read<{ keys: { provider: string; key: string }[] }>(phone, "/api/combine/package/keys", "POST", { providers: ["openai"] });
    await read(other, `/api/combine/imports/${started.import}/keys`, "PUT", { keys });
    // The computer stops: one staged chat is left as a half-written file would be, and the keys held for the commit are gone with the restart.
    const spoiled = started.chats.find(chat => chat.endsWith(`:${phoneChats.pinned}`))!;
    await writeFile(join((await combinePaths(other.data)).staging(started.import), stagedChat(spoiled)), new Uint8Array([80, 75, 3, 4, 0, 0]));
    await closeComputer(other);
    // The same device after the restart (its sign-in stays).
    const device = other.token;
    other = { ...await openComputer(other.data), token: device };
    // The commit asks for both again, at once, and leaves everything else staged.
    const refused = await send(other, `/api/combine/imports/${started.import}/commit`, "POST", {});
    expect([refused.status, ((await refused.json()) as { code?: string }).code]).toEqual([409, "combine_missing"]);
    expect(await read<any>(other, `/api/combine/imports/${started.import}`)).toMatchObject({ state: "staging", missing: { chats: [spoiled], keys: ["openai"], skills: [] } });
    await read(other, `/api/combine/imports/${started.import}/chats/${encodeURIComponent(spoiled)}`, "PUT", await chatBytes(spoiled));
    await read(other, `/api/combine/imports/${started.import}/keys`, "PUT", { keys });
    const receipt = await read<any>(other, `/api/combine/imports/${started.import}/commit`, "POST", {});
    expect(receipt.added).toMatchObject({ chats: started.chats.length, keys: 1 });
    expect(await other.host.providers.key("openai")).toBe(phoneKey);
    // Each chat once, and the spoiled one with its words.
    const brought = (await chats(other)).filter(chat => chat.from);
    expect(brought.length).toBe(started.chats.length);
    const views = await Promise.all(brought.map(chat => read<any>(other, `/api/conversations/${chat.id}`)));
    expect(views.filter(view => JSON.stringify(view).includes("Plan the trip to Kyoto")).length).toBe(1);
    // What was staged is gone after the commit.
    expect((await readdir((await combinePaths(other.data)).stagingRoot).catch(() => [])).length).toBe(0);
  } finally { await closeComputer(other); }
}, 120_000);

test("Combine WR-54 (decision 0083, part 3): an iPhone and an iPad combine in turn; the second sees what the first brought as already there, their Main chats stay apart, one waits for the other, undoing the first keeps what both brought, and undoing the second too takes it away", async () => {
  const here = await openComputer();
  const iphone = await startPhone("several-iphone"), ipad = await startPhone("several-ipad");
  try {
    // The computer has its own Main chat, so neither device's is a Move.
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    // Each device: its own Main chat, and the same goal, memory line, to-do, reminder and skill.
    const flights = new Date(Date.now() + 7_200_000).toISOString();
    for (const [side, words] of [[iphone, "Hello from the iPhone"], [ipad, "Hello from the iPad"]] as const) {
      const main = (await read<{ id: number }>(side, "/api/conversations/main", "POST", {})).id;
      await say(side, main, words);
      await setMemory(side, "# Memory\n\n- Likes tea\n");
      await read(side, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" }, 201, { "idempotency-key": "sail" });
      await send(side, "/api/todos", "POST", { title: "Buy milk" }, { "idempotency-key": "milk" });
      await send(side, "/api/todos", "POST", { title: "Book flights", dueAt: flights, timeZone: zone }, { "idempotency-key": "flights" });
      await makeSkill(side, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    }
    const first = await combine(iphone, here, { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    expect(first.receipt.import).toBe(first.started.import);
    // The iPad: what the iPhone brought is already there; only its own Main chat is new.
    const ipadManifest = await manifestOf(ipad, "Percy's iPad", "iPad");
    const preview = await read<any>(here, "/api/combine/preview", "POST", { manifest: ipadManifest });
    expect(preview).toMatchObject({ add: { chats: 1, goals: 0, todos: 0, skills: 0 }, already: { count: 5 } });
    // While the iPad's is under way, another device waits.
    const second = await combine(ipad, here, { manifest: ipadManifest, stopBeforeCommit: true });
    const again = await read<any>(here, "/api/combine/preview", "POST", { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    const busy = await send(here, "/api/combine/imports", "POST", { preview: again.preview, keys: [], name: "computer" });
    expect([busy.status, ((await busy.json()) as { code?: string }).code]).toEqual([409, "combine_busy"]);
    const committed = await read<any>(here, `/api/combine/imports/${second.started.import}/commit`, "POST", { upcoming: second.reminders });
    expect(committed.import).toBe(second.started.import);
    const todoOf = (manifest: any, title: string) => (manifest.items as any[]).find(item => item.kind === "todo" && item.title === title).id.slice("todo:".length);
    // The iPad's reminder is the computer's now, like the iPhone's.
    expect(committed.reminders.taken).toEqual([todoOf(ipadManifest, "Book flights")]);
    // Their Main chats stay apart, each named for its device; the card says which kind of device the second was.
    const mains = (await chats(here)).filter(chat => chat.from?.mainChat);
    expect(mains.map(chat => chat.title).sort()).toEqual(["Main chat (from Percy's iPad)", "Main chat (from Percy's iPhone)"]);
    expect(mains.find(chat => chat.title.includes("iPad"))?.from?.kind).toBe("iPad");
    // Undo the iPhone's: its Main chat goes; the goal, the memory line and the to-do, which the iPad brought too, stay, and the list says why.
    const plan = await read<any>(here, `/api/combine/imports/${first.started.import}/undo`, "POST", {});
    expect(plan.removes.map((item: { title: string }) => item.title)).toEqual(["Main chat (from Percy's iPhone)"]);
    expect(plan.shared.map((item: { kind: string; title: string }) => `${item.kind}:${item.title}`).sort())
      .toEqual(["goal:Learn to sail", "memory:Likes tea", "reminder:Book flights", "skill:packing-list", "todo:Buy milk"]);
    expect([...new Set(plan.shared.map((item: { device: string }) => item.device))]).toEqual(["Percy's iPad"]);
    expect(plan.stays).toEqual([]);
    const undone = await read<any>(here, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    // The reminder stays the computer's (for the iPad): the iPhone doesn't get it back.
    expect(undone.reminders).toEqual({ return: [], keep: [todoOf(first.manifest, "Book flights")] });
    expect((await chats(here)).filter(chat => chat.from?.mainChat).map(chat => chat.title)).toEqual(["Main chat (from Percy's iPad)"]);
    expect((await read<{ goals: { title: string }[] }>(here, "/api/goals")).goals.filter(goal => goal.title === "Learn to sail").length).toBe(1);
    // The memory line came as a suggestion (to review); it's still waiting.
    expect((await suggestions(here)).filter(item => item.data.text === "Likes tea").map(item => item.status)).toEqual(["pending"]);
    expect((await read<{ todos: { title: string }[] }>(here, "/api/todos")).todos.filter(todo => todo.title === "Buy milk").length).toBe(1);
    // Undo the iPad's too: what both brought now came from the iPad alone, so it goes, and the iPad gets its own reminder back.
    const last = await read<any>(here, `/api/combine/imports/${second.started.import}/undo`, "POST", {});
    expect(last.removes.map((item: { kind: string; title: string }) => `${item.kind}:${item.title}`).sort())
      .toEqual(["chat:Main chat (from Percy's iPad)", "goal:Learn to sail", "reminder:Book flights", "skill:packing-list", "suggestion:Likes tea", "todo:Buy milk"]);
    expect(last.shared).toEqual([]);
    const gone = await read<any>(here, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true });
    expect(gone.reminders).toEqual({ return: [todoOf(ipadManifest, "Book flights")], keep: [] });
    expect((await chats(here)).filter(chat => chat.from)).toEqual([]);
    expect((await read<{ goals: { title: string }[] }>(here, "/api/goals")).goals.map(goal => goal.title)).not.toContain("Learn to sail");
    expect((await suggestions(here)).filter(item => item.data.text === "Likes tea" && ["pending", "needs_review"].includes(item.status))).toEqual([]);
    expect((await read<{ todos: { title: string }[] }>(here, "/api/todos")).todos.map(todo => todo.title)).toEqual([]);
    expect((await skillsOf(here)).map(skill => skill.name)).not.toContain("packing-list");
  } finally {
    for (const side of [iphone, ipad]) { side.child.kill(); await side.child.exited; }
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-54b (decision 0083, part 3): an Undo that handed what both brought to the other import, cut off by a restart, finishes without handing it twice; that import's Undo then takes it away once", async () => {
  const here = await openComputer();
  const iphone = await startPhone("handed-iphone"), ipad = await startPhone("handed-ipad");
  try {
    await hello(here);
    for (const side of [iphone, ipad]) {
      await read(side, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" }, 201, { "idempotency-key": "sail" });
      await send(side, "/api/todos", "POST", { title: "Buy milk" }, { "idempotency-key": "milk" });
    }
    const first = await combine(iphone, here, { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    const second = await combine(ipad, here, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad") });
    await read(here, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    // As if the Host stopped after handing them over, before the Undo was recorded as done: it's finished at start.
    await closeComputer(here);
    const paths = await combinePaths(here.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    stored.imports[first.started.import].state = "undoing";
    await writeFile(paths.imports, JSON.stringify(stored));
    const reopened = await openComputer(here.data);
    try {
      await until(() => read<any>(reopened, `/api/combine/imports/${first.started.import}`), value => value.state === "undone");
      const ledger = JSON.parse(await readFile(paths.imports, "utf8")).imports[second.started.import].ledger as { kind: string; source?: string }[];
      // Once each, under the iPad's own items.
      expect(ledger.filter(entry => ["goal", "todo"].includes(entry.kind)).map(entry => `${entry.kind}:${entry.source}`).sort())
        .toEqual((second.manifest.items as { kind: string; id: string }[]).filter(item => ["goal", "todo"].includes(item.kind)).map(item => `${item.kind}:${item.id}`).sort());
      expect(await read<any>(reopened, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
      expect((await read<{ goals: unknown[] }>(reopened, "/api/goals")).goals).toEqual([]);
      expect((await read<{ todos: unknown[] }>(reopened, "/api/todos")).todos).toEqual([]);
    } finally { await closeComputer(reopened); }
  } finally {
    for (const side of [iphone, ipad]) { side.child.kill(); await side.child.exited; }
  }
}, 120_000);

test("Combine WR-54c (decision 0083, part 3): undone the other way round, the second device's Undo leaves what the first brought, and the first's then takes it away", async () => {
  const here = await openComputer();
  const iphone = await startPhone("reverse-iphone"), ipad = await startPhone("reverse-ipad");
  try {
    await hello(here);
    for (const side of [iphone, ipad]) await read(side, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" }, 201, { "idempotency-key": "sail" });
    const first = await combine(iphone, here, { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    const second = await combine(ipad, here, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad") });
    const sail = async () => (await read<{ goals: { title: string }[] }>(here, "/api/goals")).goals.filter(goal => goal.title === "Learn to sail").length;
    expect(await read<any>(here, `/api/combine/imports/${second.started.import}/undo`, "POST", {})).toMatchObject({ removes: [], shared: [] });
    await read(here, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true });
    expect(await sail()).toBe(1);
    // The iPad's import is undone: it keeps nothing here for itself.
    expect(await read<any>(here, `/api/combine/imports/${first.started.import}/undo`, "POST", {})).toMatchObject({ removes: [{ kind: "goal", title: "Learn to sail" }], shared: [] });
    await read(here, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    expect(await sail()).toBe(0);
  } finally {
    for (const side of [iphone, ipad]) { side.child.kill(); await side.child.exited; }
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-54d (decision 0083, part 3): the same phone combining again (after Use it again): the chats the first import brought, unchanged, came from both, so undoing the first keeps them and undoing the second takes them away", async () => {
  const here = await openComputer();
  const phone = await startPhone("again-iphone");
  try {
    await hello(here);
    await say(phone, (await read<{ id: number }>(phone, "/api/conversations/main", "POST", {})).id, "Hello from the iPhone");
    const chat = async (title: string, words: string) => {
      const id = (await read<{ id: number }>(phone, "/api/conversations", "POST", {})).id;
      await say(phone, id, words);
      await read(phone, `/api/conversations/${id}`, "PATCH", { title });
    };
    await chat("Trip to Kyoto", "Plan the trip to Kyoto");
    const first = await combine(phone, here, { manifest: await manifestOf(phone, "Percy's iPhone", "iPhone") });
    // Used again on the phone, with a new chat; then combined again.
    await chat("Dinner menu", "Here's the menu");
    const second = await combine(phone, here, { manifest: await manifestOf(phone, "Percy's iPhone", "iPhone") });
    expect(second.preview).toMatchObject({ add: { chats: 1 }, already: { count: 2 } });
    const brought = async () => (await chats(here)).filter(item => item.from).map(item => item.title).sort();
    const all = ["Dinner menu", "Main chat (from Percy's iPhone)", "Trip to Kyoto"];
    expect(await brought()).toEqual(all);
    const plan = await read<any>(here, `/api/combine/imports/${first.started.import}/undo`, "POST", {});
    expect([plan.removes, plan.shared.map((item: { kind: string; title: string; device: string }) => `${item.kind}:${item.title}:${item.device}`).sort()])
      .toEqual([[], ["chat:Main chat (from Percy's iPhone):Percy's iPhone", "chat:Trip to Kyoto:Percy's iPhone"]]);
    await read(here, `/api/combine/imports/${first.started.import}/undo`, "POST", { confirm: true });
    expect(await brought()).toEqual(all);
    await read(here, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true });
    expect(await brought()).toEqual([]);
  } finally {
    phone.child.kill(); await phone.child.exited;
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-54e (decision 0083, part 3): only a later import counts: an earlier one that found a memory line here before it was removed doesn't keep the one brought since", async () => {
  const here = await openComputer();
  const iphone = await startPhone("later-iphone"), ipad = await startPhone("later-ipad");
  try {
    await hello(here);
    await setMemory(here, "# Memory\n\n- Likes tea\n");
    await setMemory(ipad, "# Memory\n\n- Likes tea\n");
    await combine(ipad, here, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad") });
    // Removed here; then the iPhone brings it, as a suggestion.
    await setMemory(here, "# Memory\n");
    await setMemory(iphone, "# Memory\n\n- Likes tea\n");
    const later = await combine(iphone, here, { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    expect(await read<any>(here, `/api/combine/imports/${later.started.import}/undo`, "POST", {})).toMatchObject({ removes: [{ kind: "suggestion", title: "Likes tea" }], shared: [] });
  } finally {
    for (const side of [iphone, ipad]) { side.child.kill(); await side.child.exited; }
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-58b/WR-42b (decision 0083): a commit cut off after its card, the name and the Tabs: nothing twice, and Undo still puts them back; Undo of a Move leaves a Main chat with the card", async () => {
  const empty = await openComputer();
  const fresh = await startPhone("phone-move-2");
  try {
    await say(fresh, (await read<{ id: number }>(fresh, "/api/conversations/main", "POST", {})).id, "Hello, new Mac mini");
    const identity = (await read<{ agent: { revision: number } }>(fresh, "/api/identity")).agent;
    await read(fresh, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Ava" });
    await read(fresh, "/api/settings/app-navigation", "PUT", { tabs: ["ideas", "goals"], others: ["feed", "computer", "connectors", "library"] });
    const manifest = await manifestOf(fresh, "Percy's iPhone");
    const run = await combine(fresh, empty, { manifest });
    expect(run.preview.mode).toBe("move");
    // The Host stopped after the card was added, the name and Tabs changed, but before any of them was recorded.
    await closeComputer(empty);
    const paths = await combinePaths(empty.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const record = stored.imports[run.started.import];
    record.state = "committing";
    delete record.receipt;
    record.ledger = record.ledger.filter((entry: { kind: string }) => !["card", "identity", "tabs"].includes(entry.kind));
    record.journal.agentBefore = { name: "OpenOx" };
    record.journal.tabsBefore = null;
    await writeFile(paths.imports, JSON.stringify(stored));
    await mkdir(paths.staging(run.started.import), { recursive: true });
    await writeFile(join(paths.staging(run.started.import), "manifest.json"), JSON.stringify(manifest));
    const reopened = await openComputer(empty.data);
    try {
      await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
      expect((await cardsOf(reopened, run.started.import)).length).toBe(1);
      // Undo: the name and Tabs go back to the computer's own; the Move's Main chat, unchanged, goes, and a new Main chat has the card, undone.
      await read(reopened, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
      expect((await read<{ agent: { name: string } }>(reopened, "/api/identity")).agent.name).toBe("OpenOx");
      expect(reopened.host.settings.appNavigation ?? null).toBeNull();
      // A Main chat with only the card in it isn't in the chat list; Main chat itself is there.
      expect((await chats(reopened)).filter(chat => chat.mainChat || chat.from)).toEqual([]);
      expect((await read<{ id: number | null }>(reopened, "/api/conversations/main")).id).not.toBeNull();
      expect((await cardsOf(reopened, run.started.import)).map(card => card.undone)).toEqual([true]);
    } finally { await closeComputer(reopened); }
  } finally { fresh.child.kill(); await fresh.child.exited; }
}, 120_000);

test("Combine WR-42d (decision 0083): an Undo cut off by a restart finishes its removal at start, and gives the same answer when asked again", async () => {
  const other = await openComputer();
  const fresh = await startPhone("phone-undo-restart");
  try {
    await hello(fresh, "Hello");
    await say(fresh, (await read<{ id: number }>(fresh, "/api/conversations", "POST", {})).id, "A side chat");
    await read(fresh, "/api/goals", "POST", { title: "Plant a garden", outcome: "Tomatoes by July" }, 201, { "idempotency-key": "garden" });
    await setMemory(fresh, "# Memory\n\n- Grows basil on the balcony\n");
    await hello(other);
    const run = await combine(fresh, other, { manifest: await manifestOf(fresh, "Percy's iPad", "iPad") });
    const fromPad = async (side: Side) => (await suggestions(side)).filter(item => item.reason === "From Percy's iPad" && ["pending", "needs_review"].includes(item.status));
    expect((await fromPad(other)).length).toBe(1);
    // The Undo was recorded and had removed the goal when the Host stopped.
    const goal = (await read<{ goals: { id: string; title: string; revision: number }[] }>(other, "/api/goals")).goals.find(goal => goal.title === "Plant a garden")!;
    await read(other, `/api/goals/${goal.id}`, "DELETE", { expectedRevision: goal.revision });
    await closeComputer(other);
    const paths = await combinePaths(other.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    stored.imports[run.started.import].state = "undoing";
    stored.imports[run.started.import].journal.rollback = { state: "undone", removed: 3, kept: 0, reminders: { return: [], keep: [] } };
    await writeFile(paths.imports, JSON.stringify(stored));
    // A staged copy left by an import that's gone goes at start too.
    const orphan = paths.staging(crypto.randomUUID());
    await mkdir(orphan, { recursive: true });
    await writeFile(join(orphan, "manifest.json"), "{}");
    const reopened = await openComputer(other.data);
    try {
      await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "undone");
      expect(await readdir(paths.stagingRoot).catch(() => [])).toEqual([]);
      // The suggestion still waiting is withdrawn with the rest.
      expect(await fromPad(reopened)).toEqual([]);
      expect((await chats(reopened)).filter(chat => chat.from)).toEqual([]);
      expect((await cardsOf(reopened, run.started.import)).map(card => card.undone)).toEqual([true]);
      // Asked again (the app missed the answer): the same answer.
      expect(await read<any>(reopened, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone", reminders: { return: [], keep: [] } });
    } finally { await closeComputer(reopened); }
  } finally { fresh.child.kill(); await fresh.child.exited; }
}, 120_000);

test("Combine WR-44c (decision 0083): a reminder that went off during an Undo cut off by a restart is the computer's: the device isn't told to send it again", async () => {
  const other = await openComputer();
  const fresh = await startPhone("phone-fern");
  try {
    await hello(fresh, "Hello");
    const due = Date.now() + 6_000;
    await send(fresh, "/api/todos", "POST", { title: "Water the fern", dueAt: new Date(due).toISOString(), timeZone: zone }, { "idempotency-key": "fern" });
    await hello(other);
    const run = await combine(fresh, other, { manifest: await manifestOf(fresh, "Percy's iPad", "iPad") });
    const fern = (run.manifest.items as any[]).find(item => item.title === "Water the fern").id.slice("todo:".length) as string;
    expect(run.receipt.reminders.taken).toEqual([fern]);
    // The Undo had decided to give it back, then the Host stopped before removing it; it falls due while the Host is down.
    await closeComputer(other);
    const paths = await combinePaths(other.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const fernHere = stored.imports[run.started.import].ledger.find((entry: { kind: string }) => entry.kind === "todo").todo as string;
    stored.imports[run.started.import].state = "undoing";
    stored.imports[run.started.import].journal.rollback = { state: "undone", removed: 2, kept: 0, reminders: { return: [fern], keep: [] } };
    await writeFile(paths.imports, JSON.stringify(stored));
    await Bun.sleep(Math.max(0, due - Date.now()) + 1_000);
    // At start it's sent here first; the finished Undo then says it's the computer's.
    const reopened = await openComputer(other.data);
    try {
      const state = await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "undone");
      expect(state.reminders).toEqual({ return: [], keep: [fern] });
      // Removing the Todo doesn't take back the notice on its way out.
      const notices = (await read<{ notifications: { tag: string; cancelledAt?: string | null }[] }>(reopened, "/api/notifications")).notifications;
      expect(notices.filter(notice => notice.tag === `todo-${fernHere}` && !notice.cancelledAt).length).toBe(1);
    } finally { await closeComputer(reopened); }
  } finally { fresh.child.kill(); await fresh.child.exited; }
}, 120_000);

test("Combine WR-42e (decision 0083): an import undone just before a restart keeps its card's mark when its records are trimmed", async () => {
  const other = await openComputer();
  const fresh = await startPhone("phone-mark");
  try {
    await hello(fresh, "Hello");
    await hello(other);
    const run = await combine(fresh, other, { manifest: await manifestOf(fresh, "Percy's iPad", "iPad") });
    // Undone and saved, but the Host stopped before the card's mark was added.
    await closeComputer(other);
    const paths = await combinePaths(other.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    Object.assign(stored.imports[run.started.import], { state: "undone", undoneAt: Date.now(), journal: { skipped: [], rollback: { state: "undone", removed: 1, kept: 0, reminders: { return: [], keep: [] } } } });
    await writeFile(paths.imports, JSON.stringify(stored));
    const reopened = await openComputer(other.data);
    try {
      expect((await cardsOf(reopened, run.started.import)).map(card => card.undone)).toEqual([true]);
      expect(JSON.parse(await readFile(paths.imports, "utf8")).imports[run.started.import].ledger).toEqual([]);
    } finally { await closeComputer(reopened); }
  } finally { fresh.child.kill(); await fresh.child.exited; }
}, 120_000);

test("Combine WR-44d (decision 0083): a reminder sent here before a cut-off commit recorded it is still the computer's at Undo", async () => {
  const other = await openComputer();
  const fresh = await startPhone("phone-cat");
  try {
    await hello(fresh, "Hello");
    const due = Date.now() + 4_000;
    await send(fresh, "/api/todos", "POST", { title: "Feed the cat", dueAt: new Date(due).toISOString(), timeZone: zone }, { "idempotency-key": "cat" });
    await hello(other);
    const manifest = await manifestOf(fresh, "Percy's iPad", "iPad");
    const run = await combine(fresh, other, { manifest });
    const cat = (manifest.items as any[]).find(item => item.title === "Feed the cat").id.slice("todo:".length) as string;
    const reminderOf = async () => (await read<{ todos: { title: string; reminder: string | null }[] }>(other, "/api/todos")).todos.find(todo => todo.title === "Feed the cat")?.reminder;
    await until(reminderOf, value => value === "queued", 20_000);
    // The Host had made the Todo (and sent its reminder) but not recorded it when it stopped; the commit resumes at start.
    await closeComputer(other);
    const paths = await combinePaths(other.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const record = stored.imports[run.started.import];
    record.state = "committing";
    delete record.receipt;
    record.ledger = record.ledger.filter((entry: { kind: string }) => !["todo", "card"].includes(entry.kind));
    await writeFile(paths.imports, JSON.stringify(stored));
    await mkdir(paths.staging(run.started.import), { recursive: true });
    await writeFile(join(paths.staging(run.started.import), "manifest.json"), JSON.stringify(manifest));
    const reopened = await openComputer(other.data);
    try {
      await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
      const undone = await read<any>(reopened, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
      expect(undone.reminders).toEqual({ return: [], keep: [cat] });
    } finally { await closeComputer(reopened); }
  } finally { fresh.child.kill(); await fresh.child.exited; }
}, 120_000);

test("Combine WR-42f (decision 0083): Undo waits for another import at work; one that stops partway says nothing about the reminders until it's finished, then finishes when asked again", async () => {
  let other = await openComputer();
  const fresh = await startPhone("phone-ava"), late = await startPhone("phone-late");
  try {
    await hello(fresh, "Hello");
    await send(fresh, "/api/todos", "POST", { title: "Renew the lease", dueAt: at(48), timeZone: zone }, { "idempotency-key": "lease" });
    const identity = (await read<{ agent: { revision: number } }>(fresh, "/api/identity")).agent;
    await read(fresh, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Ava" });
    await hello(other);
    const mine = (await read<{ agent: { revision: number } }>(other, "/api/identity")).agent;
    await read(other, "/api/identity", "PATCH", { expectedRevision: mine.revision, name: "Max" });
    const run = await combine(fresh, other, { manifest: await manifestOf(fresh, "Percy's iPad", "iPad"), name: "phone" });
    expect((await read<{ agent: { name: string } }>(other, "/api/identity")).agent.name).toBe("Ava");
    // Another device is combining: Undo waits, naming it.
    await hello(late, "Hello from another phone");
    const staged = await combine(late, other, { manifest: await manifestOf(late, "Percy's iPhone", "iPhone"), stopBeforeCommit: true });
    const waiting = await send(other, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
    expect(waiting.status).toBe(409);
    expect(await waiting.text()).toContain("Percy's iPhone");
    await read(other, `/api/combine/imports/${staged.started.import}`, "DELETE");
    // The name can't be put back (its record says ""): the Undo stops partway and says nothing about the reminders yet.
    await closeComputer(other);
    const paths = await combinePaths(other.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const entry = stored.imports[run.started.import].ledger.find((item: { kind: string }) => item.kind === "identity");
    entry.before = "";
    await writeFile(paths.imports, JSON.stringify(stored));
    other = await openComputer(other.data);
    expect((await send(other, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true })).ok).toBe(false);
    const stopped = await read<any>(other, `/api/combine/imports/${run.started.import}`);
    expect(stopped.state).toBe("undoing");
    expect(stopped.reminders).toBeUndefined();
    // Put right, asked again: it finishes, with the outcome.
    await closeComputer(other);
    const again = JSON.parse(await readFile(paths.imports, "utf8"));
    again.imports[run.started.import].ledger.find((item: { kind: string }) => item.kind === "identity").before = "Max";
    await writeFile(paths.imports, JSON.stringify(again));
    other = await openComputer(other.data);
    const finished = await until(() => read<any>(other, `/api/combine/imports/${run.started.import}`), value => value.state === "undone");
    const lease = (run.manifest.items as any[]).find(item => item.title === "Renew the lease").id.slice("todo:".length);
    expect(finished.reminders).toEqual({ return: [lease], keep: [] });
    expect((await read<{ agent: { name: string } }>(other, "/api/identity")).agent.name).toBe("Max");
  } finally {
    fresh.child.kill(); late.child.kill(); await fresh.child.exited; await late.child.exited;
    await closeComputer(other);
  }
}, 120_000);

test("Combine WR-44e (decision 0083): removing a Todo can leave its queued reminder's notice to go out (Undo of a reminder the computer sent), or take it back (any other removal)", async () => {
  const other = await openComputer();
  try {
    const store = other.host.profile.todos, past = new Date(Date.now() - 60_000).toISOString();
    const made = await Promise.all(["Pay the gym", "Return the library book"].map(async title => (await store.create({ title, dueAt: past, timeZone: zone }, title.replace(/\W/g, "-"))).todo));
    // Queued, not yet delivered.
    await store.queueDue((todo, id) => ({ id, tag: `todo-${todo.id}`, targetUrl: `/#/todos/${todo.id}`, urgency: "normal" as const, title: { en: "Reminder", "zh-Hans": "提醒" },
      body: { en: todo.title, "zh-Hans": todo.title }, occurredAt: todo.dueAt! }));
    const queued = (await store.list()).filter(todo => made.some(item => item.id === todo.id));
    expect(queued.map(todo => todo.reminder)).toEqual(["queued", "queued"]);
    await store.delete(queued[0]!.id, queued[0]!.revision, { keepNotice: true });
    await store.delete(queued[1]!.id, queued[1]!.revision);
    const notices = (await read<{ notifications: { tag: string; cancelledAt?: string | null }[] }>(other, "/api/notifications")).notifications;
    const of = (id: string) => notices.find(notice => notice.tag === `todo-${id}`);
    expect([of(queued[0]!.id)?.cancelledAt ?? null, typeof of(queued[1]!.id)?.cancelledAt]).toEqual([null, "string"]);
  } finally { await closeComputer(other); }
}, 60_000);

// Part 1b: what part 1 didn't carry: the person's own skills, the agent's identity as one unit (name, SOUL, description), and the default model with Move.
const stopPhone = async (device: Phone) => { device.child.kill(); await device.child.exited; };
const undoPlanOf = (side: Side, id: string) => read<any>(side, `/api/combine/imports/${id}/undo`, "POST", {});
const undoAll = (side: Side, id: string) => read<any>(side, `/api/combine/imports/${id}/undo`, "POST", { confirm: true });

test("Combine WR-58g (decision 0083, part 1b): the phone's package lists its own skills with fingerprints, its agent's SOUL and description, and a built-in default model", async () => {
  const device = await startPhone("phone-1b-package");
  const here = await openComputer();
  try {
    // Nothing set up yet: not custom, no description; the fixture's model is the phone's own provider (as Apple's model is), so no default model.
    const plainManifest = await manifestOf(device);
    expect(plainManifest.identity).toMatchObject({ name: "OpenOx", custom: false, description: null });
    expect(plainManifest.defaultModel).toBeNull();
    expect((plainManifest.items as any[]).filter(item => item.kind === "skill")).toEqual([]);
    await makeSkill(device, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    await read(device, "/api/skills/packing-list/enabled", "PUT", { enabled: false });
    // A SOUL or a description alone makes the agent set up.
    await setDescription(device, "A travel buddy.");
    expect((await manifestOf(device)).identity).toMatchObject({ name: "OpenOx", custom: true, description: "A travel buddy." });
    await setSoul(device, "Be brief and warm.");
    await read(device, "/api/settings/providers/openai/key", "PUT", { key: "sk-phone-openai-key-1b" });
    const modelId = await builtInModel(device, "openai");
    await read(device, "/api/settings/default-model", "PUT", { provider: "openai", modelId });
    const manifest = await manifestOf(device);
    expect(manifest.identity).toEqual({ name: "OpenOx", custom: true, soul: "Be brief and warm.", description: "A travel buddy." });
    expect(manifest.defaultModel).toEqual({ provider: "openai", modelId });
    const item = (manifest.items as any[]).find(entry => entry.kind === "skill");
    expect(item).toEqual({ kind: "skill", id: "skill:packing-list", fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), name: "packing-list",
      description: "Use when packing for a trip.", enabled: false });
    // The package reads back to the same fingerprint. Learning's counts and the name aren't part of it; the steps are.
    const bytes = new Uint8Array(await (await send(device, "/api/combine/package/skills/packing-list")).arrayBuffer());
    const skill = decodeSkillPackage(bytes);
    expect(skill.instructions).toBe("List clothes, chargers and documents.");
    expect(skillFingerprint(skill)).toBe(item.fingerprint);
    const copied = { ...skill, name: "packing-list-from-iphone", resources: { "references/learned.json": "{\"uses\":3}" } };
    expect(skillFingerprint(copied)).toBe(item.fingerprint);
    expect(skillFingerprint({ ...skill, instructions: `${skill.instructions} And a hat.` })).not.toBe(item.fingerprint);
    expect((await send(device, "/api/combine/package/skills/no-such-skill")).status).toBe(404);
    expect((await send(device, "/api/combine/package/skills/Not%20A%20Name")).status).toBe(404);
    // Only the person's own: a bundled skill isn't theirs to move.
    expect((await send(device, "/api/combine/package/skills/import-memory")).status).toBe(404);
    // A skill item that doesn't name itself, or says nothing of its state, is refused.
    // (A name the item id allows but a skill can't have: capitals and an underscore.)
    for (const change of [{ id: "skill:other" }, { name: "Packing_List", id: "skill:Packing_List" }, { enabled: "yes" }]) {
      const bad = structuredClone(manifest);
      Object.assign(bad.items.find((entry: any) => entry.kind === "skill"), change);
      expect((await send(here, "/api/combine/preview", "POST", { manifest: bad })).status).toBe(400);
    }
    // The computer stages a skill only if it's the one the preview listed.
    await hello(here);
    const run = await combine(device, here, { stopBeforeCommit: true, manifest });
    expect(run.started.skills).toEqual(["skill:packing-list"]);
    const path = `/api/combine/imports/${run.started.import}/skills/${encodeURIComponent("skill:packing-list")}`;
    await rm(join((await combinePaths(here.data)).staging(run.started.import), `${Buffer.from("skill:packing-list").toString("base64url")}.skill`), { force: true });
    expect((await read<any>(here, `/api/combine/imports/${run.started.import}`)).missing).toEqual({ chats: [], keys: [], skills: ["skill:packing-list"] });
    expect((await send(here, path, "PUT", encodeSkillPackage({ ...skill, instructions: "Something else." }))).status).toBe(400);
    expect((await send(here, path, "PUT", encodeSkillPackage({ ...skill, name: "another-name" }))).status).toBe(400);
    expect((await send(here, path, "PUT", new TextEncoder().encode("not a package"))).status).toBe(400);
    expect((await send(here, `/api/combine/imports/${run.started.import}/skills/${encodeURIComponent("skill:other")}`, "PUT", bytes)).status).toBe(404);
    expect((await send(here, `/api/combine/imports/${run.started.import}/commit`, "POST", {})).status).toBe(409);
    await read(here, path, "PUT", bytes);
    expect((await read<any>(here, `/api/combine/imports/${run.started.import}`)).missing.skills).toEqual([]);
    // A skill the device can't send is skipped, and the card lists it.
    await read(here, `/api/combine/imports/${run.started.import}/skip`, "POST", { skills: ["skill:packing-list"] });
    const receipt = await read<any>(here, `/api/combine/imports/${run.started.import}/commit`, "POST", {});
    expect(receipt.added.skills).toBe(0);
    expect((await cardsOf(here, run.started.import))[0].notMoved).toEqual(expect.arrayContaining([{ reason: "skills", count: 1 }]));
    expect((await skillsOf(here)).some(entry => entry.name === "packing-list")).toBe(false);
  } finally { await stopPhone(device); await closeComputer(here); }
}, 120_000);

test("Combine WR-58c (decision 0083, part 1b): the phone's own skills: a new one keeps its state, the same one is kept once, one with a name in use here is saved as {name}-from-iphone; Undo removes the unchanged", async () => {
  const device = await startPhone("phone-1b-skills");
  const here = await openComputer();
  try {
    await hello(here);
    await makeSkill(here, "weekly-review", "Use for the weekly review.", "Look at the week's goals and Todos.");
    await makeSkill(here, "trip-planner", "Use when planning a trip.", "Book trains first.");
    await makeSkill(device, "weekly-review", "Use for the weekly review.", "Look at the week's goals and Todos.");
    await makeSkill(device, "trip-planner", "Use when planning a trip.", "Book flights first, then hotels.");
    await makeSkill(device, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    await read(device, "/api/skills/packing-list/enabled", "PUT", { enabled: false });
    const run = await combine(device, here);
    expect(run.preview.add.skills).toBe(2);
    expect(run.preview.add.items.filter((entry: any) => entry.kind === "skill")).toEqual([
      { kind: "skill", id: "skill:packing-list", title: "packing-list" },
      { kind: "skill", id: "skill:trip-planner", title: "trip-planner", as: "trip-planner-from-iphone" }]);
    // Only weekly-review is already here (the phone has no chats).
    expect(run.preview.already.count).toBe(1);
    expect(run.receipt.added.skills).toBe(2);
    const rows = await skillsOf(here);
    expect(rows.filter(entry => entry.name === "weekly-review").length).toBe(1);
    expect(rows.find(entry => entry.name === "packing-list")).toMatchObject({ enabled: false, deletable: true });
    expect((await read<any>(here, "/api/skills/trip-planner")).instructions).toBe("Book trains first.");
    const copy = await read<any>(here, "/api/skills/trip-planner-from-iphone");
    expect([copy.instructions, copy.description, copy.enabled]).toEqual(["Book flights first, then hotels.", "Use when planning a trip.", true]);
    expect((await cardsOf(here, run.started.import))[0].added.skills).toBe(2);
    // Part 2 (WR-63): the computer's counts, for the choice screen, include its skills.
    expect((await read<any>(here, "/api/combine")).counts.skills).toBe(4);
    // From the same device again: they're all here already.
    const again = await read<any>(here, "/api/combine/preview", "POST", { manifest: await manifestOf(device) });
    expect([again.add.skills, again.add.items.filter((entry: any) => entry.kind === "skill")]).toEqual([0, []]);
    // Undo, after the copy of trip-planner was edited here: it stays, listed; packing-list goes, and its off state with it.
    await read(here, "/api/skills/trip-planner-from-iphone", "PUT", { description: copy.description, instructions: "Book flights first, then hotels. Check visas.", revision: copy.revision });
    const prepared = await undoPlanOf(here, run.started.import);
    expect(prepared.removes.filter((entry: any) => entry.kind === "skill")).toEqual([{ kind: "skill", title: "packing-list" }]);
    expect(prepared.stays).toEqual(expect.arrayContaining([{ kind: "skill", title: "trip-planner-from-iphone", reason: "edited" }]));
    // The skills' states are kept by name in skills.json, beside the imports: Undo forgets the removed one's, so no later skill of that name starts off.
    const states = async () => JSON.parse(await readFile(join((await combinePaths(here.data)).imports, "..", "skills.json"), "utf8")) as { disabled: string[] };
    expect((await states()).disabled).toContain("packing-list");
    await undoAll(here, run.started.import);
    expect((await states()).disabled).not.toContain("packing-list");
    const after = await skillsOf(here);
    expect(after.map(entry => entry.name).filter(name => ["packing-list", "trip-planner", "trip-planner-from-iphone", "weekly-review"].includes(name)).sort())
      .toEqual(["trip-planner", "trip-planner-from-iphone", "weekly-review"]);
    await makeSkill(here, "packing-list", "Use when packing.", "Socks.");
    expect((await skillsOf(here)).find(entry => entry.name === "packing-list")).toMatchObject({ enabled: true });
  } finally { await stopPhone(device); await closeComputer(here); }
}, 120_000);

test("Combine WR-58h (decision 0083, part 1b): a skill made here between the preview and the commit is kept once; a commit cut off after writing a skill makes it once at start", async () => {
  const device = await startPhone("phone-1b-skill-restart");
  const here = await openComputer();
  try {
    await hello(here);
    await makeSkill(here, "trip-planner", "Use when planning a trip.", "Book trains first.");
    await makeSkill(device, "trip-planner", "Use when planning a trip.", "Book flights first, then hotels.");
    await makeSkill(device, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    // packing-list is made here, with the same steps, after the preview: it isn't added again, and Undo leaves it (it's the computer's).
    const run = await combine(device, here, { stopBeforeCommit: true });
    expect(run.started.skills.sort()).toEqual(["skill:packing-list", "skill:trip-planner"]);
    await makeSkill(here, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    const receipt = await read<any>(here, `/api/combine/imports/${run.started.import}/commit`, "POST", {});
    expect(receipt.added.skills).toBe(1);
    expect((await skillsOf(here)).filter(entry => entry.name.startsWith("packing-list")).map(entry => entry.name)).toEqual(["packing-list"]);
    // Cut off after trip-planner's copy was written but before it was recorded: at start it's recorded, never written a second time.
    await closeComputer(here);
    const paths = await combinePaths(here.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const record = stored.imports[run.started.import];
    record.state = "committing";
    delete record.receipt;
    record.ledger = record.ledger.filter((entry: { kind: string; source?: string }) => !(entry.kind === "skill" && entry.source === "skill:trip-planner"));
    record.journal.adoptingSkill = { source: "skill:trip-planner", name: "trip-planner-from-iphone" };
    await writeFile(paths.imports, JSON.stringify(stored));
    await mkdir(paths.staging(run.started.import), { recursive: true });
    await writeFile(join(paths.staging(run.started.import), "manifest.json"), JSON.stringify(run.manifest));
    const bytes = new Uint8Array(await (await send(device, "/api/combine/package/skills/trip-planner")).arrayBuffer());
    await writeFile(join(paths.staging(run.started.import), `${Buffer.from("skill:trip-planner").toString("base64url")}.skill`), bytes);
    const reopened = await openComputer(here.data);
    try {
      const state = await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
      expect(state.receipt.added.skills).toBe(1);
      expect((await skillsOf(reopened)).filter(entry => entry.name.startsWith("trip-planner")).map(entry => entry.name).sort()).toEqual(["trip-planner", "trip-planner-from-iphone"]);
      const prepared = await undoPlanOf(reopened, run.started.import);
      expect(prepared.removes.filter((entry: any) => entry.kind === "skill")).toEqual([{ kind: "skill", title: "trip-planner-from-iphone" }]);
      await undoAll(reopened, run.started.import);
      expect((await skillsOf(reopened)).filter(entry => ["packing-list", "trip-planner", "trip-planner-from-iphone"].includes(entry.name)).map(entry => entry.name).sort())
        .toEqual(["packing-list", "trip-planner"]);
    } finally { await closeComputer(reopened); }
  } finally { await stopPhone(device); }
}, 120_000);

test("Combine WR-58d (decision 0083, part 1b): Combine and the agent: the phone's comes when only it was set up; when both were and differ the preview asks; the computer's picture stays", async () => {
  const device = await startPhone("phone-1b-agent");
  const here = await openComputer();
  try {
    await hello(here);
    const plain = await agentOf(here);
    await rename(device, "Ava");
    await setSoul(device, "Be brief and warm.");
    await setDescription(device, "A travel buddy.");
    // (a) Only the phone's agent was set up: it comes, with no question, and the card says so. Undo puts the computer's back.
    const first = await combine(device, here);
    expect(first.preview.name).toBeNull();
    expect(first.preview.agent).toMatchObject({ takes: "phone", device: { name: "Ava" }, computer: { name: "OpenOx" } });
    expect(await agentOf(here)).toMatchObject({ name: "Ava", soul: "Be brief and warm.", description: "A travel buddy." });
    const card = (await cardsOf(here, first.started.import))[0];
    expect([card.agentFrom, card.kept]).toEqual(["Ava", []]);
    expect((await undoPlanOf(here, first.started.import)).removes).toEqual(expect.arrayContaining([{ kind: "agent", title: "Ava" }]));
    await undoAll(here, first.started.import);
    const undone = await agentOf(here);
    expect([undone.name, undone.soul, undone.description ?? ""]).toEqual([plain.name, plain.soul, ""]);
    // (b) Both set up and different: the preview asks. Keeping the computer's changes nothing, and the card lists it.
    await rename(here, "Max");
    await setSoul(here, "Formal and precise.");
    await read(here, "/api/files/content?path=artifacts/max.svg", "PUT", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>'), 201);
    const { agent } = await read<{ agent: { revision: number } }>(here, "/api/identity");
    await read(here, "/api/identity", "PATCH", { expectedRevision: agent.revision, avatarPath: "artifacts/max.svg" });
    const kept = await combine(device, here, { name: "computer" });
    expect(kept.preview.name).toEqual({ device: "Ava", computer: "Max" });
    expect(kept.preview.agent).toMatchObject({ takes: "ask", differs: ["name", "soul", "description"] });
    expect(await agentOf(here)).toEqual({ name: "Max", soul: "Formal and precise.", description: "", picture: "artifacts/max.svg" });
    const keptCard = (await cardsOf(here, kept.started.import))[0];
    expect([keptCard.kept, keptCard.agent, keptCard.agentFrom]).toEqual([["agent"], "Max", undefined]);
    await undoAll(here, kept.started.import);
    // (c) Choosing the phone's: its name, SOUL and description come; the computer's picture stays (a phone can't have one).
    const taken = await combine(device, here, { name: "phone" });
    expect(await agentOf(here)).toEqual({ name: "Ava", soul: "Be brief and warm.", description: "A travel buddy.", picture: "artifacts/max.svg" });
    expect((await cardsOf(here, taken.started.import))[0].agentFrom).toBe("Ava");
    await undoAll(here, taken.started.import);
    expect(await agentOf(here)).toEqual({ name: "Max", soul: "Formal and precise.", description: "", picture: "artifacts/max.svg" });
    // (d) A phone agent with only its name set, chosen over a computer's with a SOUL and a description: only the name comes. OpenOx's default SOUL and a
    // missing description never replace what the person wrote here.
    await setDescription(here, "A butler.");
    const other = await startPhone("phone-1b-agent-2");
    try {
      await rename(other, "Zoe");
      expect((await manifestOf(other)).identity).toEqual({ name: "Zoe", custom: true, soul: null, description: null });
      const zoe = await combine(other, here, { name: "phone" });
      expect(zoe.preview.agent).toMatchObject({ takes: "ask", differs: ["name"] });
      expect(await agentOf(here)).toEqual({ name: "Zoe", soul: "Formal and precise.", description: "A butler.", picture: "artifacts/max.svg" });
      await undoAll(here, zoe.started.import);
      expect(await agentOf(here)).toMatchObject({ name: "Max", soul: "Formal and precise.", description: "A butler." });
    } finally { await stopPhone(other); }
  } finally { await stopPhone(device); await closeComputer(here); }
}, 120_000);

test("Combine WR-58e (decision 0083, part 1b): Move brings the phone's agent; Undo puts back the name and description, and keeps a SOUL edited since", async () => {
  const device = await startPhone("phone-1b-move");
  const empty = await openComputer();
  try {
    await say(device, (await read<{ id: number }>(device, "/api/conversations/main", "POST", {})).id, "Hello, new Mac mini");
    await rename(device, "Ava");
    await setSoul(device, "Be brief and warm.");
    await setDescription(device, "A travel buddy.");
    const before = await agentOf(empty);
    const run = await combine(device, empty);
    expect([run.preview.mode, run.preview.agent.takes]).toEqual(["move", "phone"]);
    expect(await agentOf(empty)).toMatchObject({ name: "Ava", soul: "Be brief and warm.", description: "A travel buddy." });
    await setSoul(empty, "Be brief, warm and funny.");
    const prepared = await undoPlanOf(empty, run.started.import);
    expect(prepared.removes).toEqual(expect.arrayContaining([{ kind: "agent", title: "Ava" }]));
    expect(prepared.stays).toEqual(expect.arrayContaining([{ kind: "soul", title: "SOUL", reason: "edited" }]));
    await undoAll(empty, run.started.import);
    const after = await agentOf(empty);
    expect([after.name, after.soul, after.description ?? ""]).toEqual([before.name, "Be brief, warm and funny.", ""]);
  } finally { await stopPhone(device); await closeComputer(empty); }
}, 120_000);

test("Combine WR-58f (decision 0083, part 1b): Move brings the phone's default model when the computer has its provider's key; otherwise the computer's stays, listed", async () => {
  const device = await startPhone("phone-1b-model");
  const first = await openComputer(), second = await openComputer(), third = await openComputer();
  try {
    await say(device, (await read<{ id: number }>(device, "/api/conversations/main", "POST", {})).id, "Hello, new Mac mini");
    await read(device, "/api/settings/providers/openai/key", "PUT", { key: "sk-phone-openai-key-1b" });
    const modelId = await builtInModel(device, "openai");
    await read(device, "/api/settings/default-model", "PUT", { provider: "openai", modelId });
    const computerModel = await defaultModelOf(first);
    // (a) The key copied: the phone's model becomes the computer's, and Undo puts the computer's back.
    const run = await combine(device, first, { keys: ["openai"] });
    expect(run.preview.model).toEqual({ provider: "openai", modelId, key: "choose" });
    expect(run.preview.stays).toEqual(["deviceSettings"]);
    expect(await defaultModelOf(first)).toMatchObject({ provider: "openai", modelId });
    expect((await cardsOf(first, run.started.import))[0].kept).toEqual([]);
    // The copied key is removed first (from the Undo dialog): the saved model is still the one the import set, so Undo puts the computer's back.
    expect((await send(first, "/api/settings/providers/openai/key", "DELETE")).ok).toBe(true);
    expect((await undoPlanOf(first, run.started.import)).removes).toEqual(expect.arrayContaining([{ kind: "model", title: `openai/${modelId}` }]));
    await undoAll(first, run.started.import);
    expect(await defaultModelOf(first)).toEqual(computerModel);
    expect(first.host.settings.defaultModel).toEqual(computerModel!);
    // (b) No key here and none copied: the computer's stays, and the card lists it.
    const other = await combine(device, second);
    expect(await defaultModelOf(second)).toEqual(computerModel);
    expect((await cardsOf(second, other.started.import))[0].kept).toEqual(["model"]);
    // Combine never changes it, and the preview says the model stays.
    const combined = await read<any>(first, "/api/combine/preview", "POST", { manifest: await manifestOf(device) });
    await hello(first);
    const preview = await read<any>(first, "/api/combine/preview", "POST", { manifest: await manifestOf(device) });
    expect([combined.mode, preview.mode, preview.model, preview.stays]).toEqual(["move", "combine", null, ["model", "deviceSettings"]]);
    // (c) The computer's saved model can't be used (its provider's key isn't here, and the import doesn't copy it): Undo puts back that saved choice, not
    // the one in effect.
    const saved = { provider: "anthropic", modelId: "claude-saved-here" };
    await third.host.updateSettings({ defaultModel: saved });
    const moved = await combine(device, third, { keys: ["openai"] });
    expect(third.host.settings.defaultModel).toMatchObject({ provider: "openai", modelId });
    await undoAll(third, moved.started.import);
    expect(third.host.settings.defaultModel).toEqual(saved);
  } finally { await stopPhone(device); await closeComputer(first); await closeComputer(second); await closeComputer(third); }
}, 120_000);

test("Combine WR-58k (decision 0090, slice A): with OPENOX_MODEL_CHOICE the default model's level comes with Move, and a level the computer's model lacks moves to the closest instead of dropping the model", async () => {
  const device = await startPhone("phone-58g");
  const first = await openComputer(undefined, { ...gates, OPENOX_MODEL_CHOICE: "1" }), second = await openComputer(undefined, { ...gates, OPENOX_MODEL_CHOICE: "1" });
  try {
    await say(device, (await read<{ id: number }>(device, "/api/conversations/main", "POST", {})).id, "Hello, new Mac mini");
    await read(device, "/api/settings/providers/openai/key", "PUT", { key: "sk-phone-openai-key-58g" });
    // The phone's core has no choice gate, so it takes any level: one the model has, then one it lacks.
    await read(device, "/api/settings/default-model", "PUT", { provider: "openai", modelId: "gpt-5.2", thinkingLevel: "xhigh" });
    await combine(device, first, { keys: ["openai"] });
    expect(await defaultModelOf(first) as unknown).toEqual({ provider: "openai", modelId: "gpt-5.2", thinkingLevel: "xhigh" });
    await read(device, "/api/settings/default-model", "PUT", { provider: "openai", modelId: "gpt-5", thinkingLevel: "xhigh" });
    await combine(device, second, { keys: ["openai"] });
    expect(await defaultModelOf(second) as unknown).toEqual({ provider: "openai", modelId: "gpt-5", thinkingLevel: "high" });
  } finally { delete process.env.OPENOX_MODEL_CHOICE; await stopPhone(device); await closeComputer(first); await closeComputer(second); }
}, 120_000);

test("Combine WR-58i (decision 0083, part 1b): a computer whose agent was set up isn't empty, and OpenOx's default SOUL from a phone never replaces one the person wrote", async () => {
  const device = await startPhone("phone-1b-soul");
  const here = await openComputer();
  try {
    // No chats, memory, goals or Todos here, but the person gave the agent a picture, or wrote a SOUL: not empty, so it's a Combine and the question is asked.
    expect(await read<any>(here, "/api/combine")).toMatchObject({ empty: true });
    await read(here, "/api/files/content?path=artifacts/face.svg", "PUT", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"></svg>'), 201);
    const pictured = (await read<{ agent: { revision: number } }>(here, "/api/identity")).agent;
    await read(here, "/api/identity", "PATCH", { expectedRevision: pictured.revision, avatarPath: "artifacts/face.svg" });
    expect(await read<any>(here, "/api/combine")).toMatchObject({ empty: false });
    const unpictured = (await read<{ agent: { revision: number } }>(here, "/api/identity")).agent;
    await read(here, "/api/identity", "PATCH", { expectedRevision: unpictured.revision, avatarPath: null });
    expect(await read<any>(here, "/api/combine")).toMatchObject({ empty: true });
    await setSoul(here, "Formal and precise.");
    expect(await read<any>(here, "/api/combine")).toMatchObject({ empty: false });
    await rename(device, "Ava");
    const run = await combine(device, here, { name: "phone" });
    expect([run.preview.mode, run.preview.agent.takes, run.preview.agent.differs]).toEqual(["combine", "ask", ["name"]]);
    expect(await agentOf(here)).toMatchObject({ name: "Ava", soul: "Formal and precise." });
    expect((await cardsOf(here, run.started.import))[0].agentFrom).toBe("Ava");
    await undoAll(here, run.started.import);
    expect(await agentOf(here)).toMatchObject({ name: "OpenOx", soul: "Formal and precise." });
    // Only the phone's SOUL set (its name is OpenOx's again), over a computer's agent named Max: the SOUL comes, the name stays, the card says what came,
    // and Undo lists it.
    await rename(here, "Max");
    await rename(device, "OpenOx");
    await setSoul(device, "Be brief and warm.");
    const soul = await combine(device, here, { name: "phone" });
    expect([soul.preview.agent.takes, soul.preview.agent.differs, soul.preview.name]).toEqual(["ask", ["soul"], null]);
    expect(await agentOf(here)).toMatchObject({ name: "Max", soul: "Be brief and warm." });
    const card = (await cardsOf(here, soul.started.import))[0];
    expect([card.agentFrom, card.agentParts]).toEqual([undefined, ["soul"]]);
    expect((await undoPlanOf(here, soul.started.import)).removes).toEqual(expect.arrayContaining([{ kind: "soul", title: "SOUL" }]));
    await undoAll(here, soul.started.import);
    expect(await agentOf(here)).toMatchObject({ name: "Max", soul: "Formal and precise." });
  } finally { await stopPhone(device); await closeComputer(here); }
}, 120_000);

test("Combine WR-58j (decision 0083, part 1b): a skill folder here that doesn't load keeps its name; a skill half written before a restart is written again; one turned off here before comes on", async () => {
  const device = await startPhone("phone-1b-skill-folders");
  const here = await openComputer();
  try {
    await hello(here);
    // A folder that doesn't load (its SKILL.md was spoiled), and a skill turned off here whose folder went without its setting.
    await here.host.profile.writeFile("skills/notes-helper/SKILL.md", "not a skill");
    await makeSkill(here, "meal-ideas", "Use for dinner ideas.", "Suggest three dinners.");
    await read(here, "/api/skills/meal-ideas/enabled", "PUT", { enabled: false });
    await here.host.profile.removeFile("skills/meal-ideas");
    for (const [name, steps] of [["notes-helper", "Keep notes short."], ["meal-ideas", "Suggest three dinners from what's in the fridge."], ["trip-planner", "Book flights first."]]) {
      await makeSkill(device, name!, `Use for ${name}.`, steps!);
    }
    const run = await combine(device, here);
    expect(run.preview.add.items.filter((entry: any) => entry.kind === "skill").map((entry: any) => [entry.title, entry.as ?? null]))
      .toEqual([["meal-ideas", null], ["notes-helper", "notes-helper-from-iphone"], ["trip-planner", null]]);
    expect(run.receipt.added.skills).toBe(3);
    const rows = await skillsOf(here);
    expect(rows.find(entry => entry.name === "notes-helper-from-iphone")).toMatchObject({ enabled: true });
    expect(rows.find(entry => entry.name === "meal-ideas")).toMatchObject({ enabled: true });
    // trip-planner half written when the Host stopped (its other files come before SKILL.md): at start it's written again under the same name.
    await here.host.profile.removeFile("skills/trip-planner");
    await here.host.profile.writeFile("skills/trip-planner/references/notes.md", "half");
    await closeComputer(here);
    const paths = await combinePaths(here.data), stored = JSON.parse(await readFile(paths.imports, "utf8"));
    const record = stored.imports[run.started.import];
    record.state = "committing";
    delete record.receipt;
    record.ledger = record.ledger.filter((entry: { kind: string; source?: string }) => !(entry.kind === "skill" && entry.source === "skill:trip-planner"));
    record.journal.adoptingSkill = { source: "skill:trip-planner", name: "trip-planner" };
    await writeFile(paths.imports, JSON.stringify(stored));
    await mkdir(paths.staging(run.started.import), { recursive: true });
    await writeFile(join(paths.staging(run.started.import), "manifest.json"), JSON.stringify(run.manifest));
    const bytes = new Uint8Array(await (await send(device, "/api/combine/package/skills/trip-planner")).arrayBuffer());
    await writeFile(join(paths.staging(run.started.import), `${Buffer.from("skill:trip-planner").toString("base64url")}.skill`), bytes);
    const reopened = await openComputer(here.data);
    try {
      const state = await until(() => read<any>(reopened, `/api/combine/imports/${run.started.import}`), value => value.state === "committed");
      expect(state.receipt.added.skills).toBe(3);
      expect((await skillsOf(reopened)).filter(entry => entry.name.startsWith("trip-planner")).map(entry => entry.name)).toEqual(["trip-planner"]);
      expect((await read<any>(reopened, "/api/skills/trip-planner")).instructions).toBe("Book flights first.");
    } finally { await closeComputer(reopened); }
  } finally { await stopPhone(device); }
}, 120_000);

test("Combine WR-75 (decision 0085): the chat from while the computer was away joins it as it is, never as a Move: its card, the memory to review, the reminder handed over once, no keys, Tabs, model or agent; Undo removes the chat for good", async () => {
  const away = await startPhone("phone-one", { computer: "Percy's MacBook", machine: "mac", cause: "asleep", since: at(-2) });
  // An empty computer (a Move, for any other device), whose agent is OpenOx's own.
  const target = await openComputer();
  try {
    // The away chat as the app makes it: titled, two messages and their replies; the agent named as the computer's was last seen.
    const chat = (await read<{ id: number }>(away, "/api/conversations", "POST", {})).id;
    await read(away, `/api/conversations/${chat}`, "PATCH", { title: "While your Mac was asleep · Dec 8" });
    await say(away, chat, "What should I cook tonight?");
    await say(away, chat, "Remind me to buy tomatoes");
    await rename(away, "Juniper");
    // What its agent noted, the reminder it set, a key and Tabs on this iPhone.
    await setMemory(away, "# Memory\n\n- Likes spicy food\n");
    await send(away, "/api/todos", "POST", { title: "Buy tomatoes", dueAt: at(5), timeZone: zone }, { "idempotency-key": "tomatoes" });
    await read(away, "/api/settings/providers/openai/key", "PUT", { key: "sk-phone-away-1234567890" });
    await read(away, "/api/settings/app-navigation", "PUT", { tabs: ["goals", "feed"], others: ["ideas", "computer", "connectors", "library"] });
    // A built-in provider's model chosen on this iPhone (the away chat's): it stays the phone's.
    await read(away, "/api/settings/default-model", "PUT", { provider: "openai", modelId: await builtInModel(away, "openai") });
    await until(() => handed(away), list => list.some(item => item.title === "Buy tomatoes"));
    // A computer takes chats from while it was away; This iPhone's core isn't a computer.
    expect((await read<any>(target, "/api/combine")).away).toBe(true);
    expect((await read<any>(away, "/api/combine")).away).toBeUndefined();
    // The package is marked away (asleep, since when), with no keys, Tabs or model: the computer keeps its own.
    // (Values are read before matching: Bun's matchers write an expect.any() into what they're given.)
    const manifest = await manifestOf(away), since = manifest.away?.since;
    expect(Number.isFinite(Date.parse(since))).toBe(true);
    expect(manifest.away).toEqual({ asleep: true, since });
    expect([manifest.keys, manifest.tabs, manifest.defaultModel]).toEqual([[], null, null]);
    // A malformed mark is refused.
    for (const wrong of [{ asleep: "yes", since }, { asleep: true, since: "soon" }, { asleep: true, since, more: 1 }]) {
      expect((await send(target, "/api/combine/preview", "POST", { manifest: { ...manifest, away: wrong } })).status).toBe(400);
    }
    // Should an away package list keys or Tabs, the computer offers none of them.
    const padded = await read<any>(target, "/api/combine/preview", "POST", { manifest: { ...manifest, keys: [{ provider: "openai", label: "OpenAI" }], tabs: ["goals", "feed"] } });
    expect([padded.keys, padded.tabs]).toEqual([[], { differ: false }]);
    const run = await combine(away, target), conversation = run.receipt.away?.conversation;
    expect(typeof conversation).toBe("number");
    expect(run.preview).toMatchObject({ mode: "combine", away: true, keys: [], agent: { takes: "computer" }, name: null, tabs: { differ: false }, model: null });
    expect(run.receipt).toMatchObject({ added: { chats: 1, todos: 1, reminders: 1, keys: 0 }, review: 1, away: { conversation } });
    // The chat keeps its title; the memory is a suggestion; the reminder is the computer's now, and the phone no longer schedules it.
    const came = (await chats(target)).find(item => item.id === conversation)!;
    expect(came.title).toBe("While your Mac was asleep · Dec 8");
    expect((await suggestions(target)).map(item => item.data.text)).toContain("Likes spicy food");
    expect(run.receipt.reminders.taken.length).toBe(1);
    expect((await handed(away)).some(item => item.title === "Buy tomatoes")).toBe(false);
    expect((await read<{ todos: { title: string; dueAt: string | null }[] }>(target, "/api/todos")).todos.some(todo => todo.title === "Buy tomatoes" && todo.dueAt)).toBe(true);
    // The computer's agent, Tabs, model and keys stay.
    expect((await agentOf(target)).name).toBe("OpenOx");
    expect(target.host.settings.appNavigation?.tabs ?? null).not.toEqual(["goals", "feed"]);
    expect(target.host.providers.hasKey("openai")).toBe(false);
    // Its card: the messages (each one and each reply), the chat to open, what else came; nothing about passwords (an away chat never had any).
    const [card] = await cardsOf(target, run.started.import);
    expect(card).toMatchObject({ away: { asleep: true, messages: 4, conversation: came.id }, added: { chats: 1, todos: 1, reminders: 1 }, review: 1, notMoved: [], kept: [] });
    // Data controls lists it as an away import.
    const listed = (await read<{ imports: any[] }>(target, "/api/combine/imports")).imports.find(item => item.import === run.started.import);
    expect(listed.receipt.away).toEqual({ conversation: came.id, left: 0 });
    // Undo: the chat, the suggestion and the reminder go (the iPhone kept none of them).
    const plan = await read<any>(target, `/api/combine/imports/${run.started.import}/undo`, "POST", {});
    expect(plan.removes.map((item: any) => item.kind).sort()).toEqual(["chat", "reminder", "suggestion"]);
    await read(target, `/api/combine/imports/${run.started.import}/undo`, "POST", { confirm: true });
    expect((await chats(target)).some(item => item.id === came.id)).toBe(false);
  } finally {
    await stopPhone(away);
    await closeComputer(target);
  }
}, 90_000);

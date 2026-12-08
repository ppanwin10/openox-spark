import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readConversationPackage } from "../../../../../apps/linux/src/conversation-package";
import { gates, combinePaths, stagedChat, send, read, until, startPhone, openComputer, closeComputer, say, chats, setMemory, memoryText, suggestions, handed, at, zone,
  deviceName, manifestOf, combine, cleanUp, type Phone, type Running, type Side } from "./fixtures/combine-sides";
import { memoryID } from "../../../../../apps/linux/src/vm/combine-format";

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
  expect(manifest).toMatchObject({ version: 1, device: { host: "phone-one", name: deviceName, kind: "iPhone" }, identity: { name: "Ava", custom: true }, tabs: ["goals", "feed"] });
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
  // Each side has only its own half.
  expect((await send(computer, "/api/combine/package")).status).toBe(404);
  expect((await send(phone, "/api/combine")).status).toBe(404);
  expect((await send(phone, "/api/combine/preview", "POST", { manifest })).status).toBe(404);
}, 60_000);

test("Combine WR-40/WR-41 (decision 0083): the preview's sections, a staged copy nothing sees before the commit, repeats ignored and one receipt", async () => {
  const available = await read<any>(computer, "/api/combine");
  expect(available).toMatchObject({ available: true, version: 1, empty: false, busy: null, name: "Max" });
  expect(available.counts).toMatchObject({ chats: 1, memories: 2, goals: 1 });
  const manifest = await manifestOf(phone);
  const preview = await read<any>(computer, "/api/combine/preview", "POST", { manifest });
  // W13: added, to review, already there, run here; a key per provider (the computer's own Anthropic key stays); the name question; Tabs differ.
  expect(preview).toMatchObject({ mode: "combine", add: { chats: 4, goals: 1, todos: 2 }, review: { memories: 2 }, already: { count: 2 }, run: { reminders: 1 },
    name: { device: "Ava", computer: "Max" }, tabs: { differ: true } });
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
  expect(card.kept.sort()).toEqual(["name", "tabs"]);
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
  try { expect((await send(off, "/api/combine")).status).toBe(404); } finally { await closeComputer(off); Object.assign(process.env, gates); }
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
    // A commit that stops partway (the second chat's staged copy is damaged): it says why and holds other devices back; Cancel takes back the chat it made.
    await hello(stuck);
    const halted = await combine(roomy, stuck, { manifest, stopBeforeCommit: true });
    expect(halted.started.chats.length).toBe(2);
    await writeFile(join((await combinePaths(stuck.data)).staging(halted.started.import), stagedChat(halted.started.chats[1]!)), "damaged");
    expect((await send(stuck, `/api/combine/imports/${halted.started.import}/commit`, "POST")).ok).toBe(false);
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
    record.journal.identityBefore = "OpenOx";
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

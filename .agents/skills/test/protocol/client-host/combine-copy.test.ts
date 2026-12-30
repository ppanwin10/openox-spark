import { afterAll, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import { oneBrowser } from "./fixtures/one-browser";
import { gates, read, send, say, startPhone, openComputer, closeComputer, setMemory, combine, keepCopy, cleanUp, manifestOf, makeSkill, skillsOf, at, zone, chats,
  suggestions, handed, combinePaths, type Side } from "./fixtures/combine-sides";

// Decision 0083 (0068's round 13, part 3b): Keep a copy when leaving a computer. The computer gives its package (?copy=1), and This iPhone's core takes it in
// with Combine's rules turned around; the test plays the app, which reads the computer's package and sends it to This iPhone's core itself.
afterAll(cleanUp);

const hello = async (side: Side, words: string) => say(side, (await read<{ id: number }>(side, "/api/conversations/main", "POST", {})).id, words);
/** A chat with a title, and a file when one's given. */
const chat = async (side: Side, title: string, words: string, file?: { name: string; text: string }) => {
  const id = (await read<{ id: number }>(side, "/api/conversations", "POST", {})).id;
  const attachments = file ? [(await read<{ path: string }>(side, `/api/conversations/${id}/attachments?name=${file.name}`, "POST", new TextEncoder().encode(file.text))).path] : [];
  await say(side, id, words, attachments);
  await read(side, `/api/conversations/${id}`, "PATCH", { title });
  return id;
};
/** The summary cards in a Main chat for one import. */
const cardsOf = async (side: Side, id: string) => {
  const main = await read<{ id: number }>(side, "/api/conversations/main");
  const view = await read<{ blocks: { kind: { items?: { combineCard?: any }[] } }[] }>(side, `/api/conversations/${main.id}`);
  return view.blocks.flatMap(block => block.kind.items ?? []).filter(item => item.combineCard?.import === id).map(item => item.combineCard);
};
const todosOf = async (side: Side) => (await read<{ todos: { id: string; title: string; reminder: string | null }[] }>(side, "/api/todos")).todos;
const goalTitles = async (side: Side) => (await read<{ goals: { title: string }[] }>(side, "/api/goals")).goals.map(goal => goal.title);

test("Combine WR-90 (decision 0083, part 3b): a computer's package for Keep a copy: its chats with their files' size and, for one a combine brought and unchanged here since, where it came from; its memory, goals, to-dos and skills; never its keys or reminder actions; its own Combine still works; off: neither", async () => {
  const here = await openComputer();
  const phone = await startPhone("copy-package");
  try {
    // Two chats that came from a phone (one goes on here afterwards); then the computer's own: Main chat, a chat with a file, memory, a goal, a reminder and a
    // skill.
    await chat(phone, "Trip to Kyoto", "Plan the trip to Kyoto");
    await chat(phone, "Book flights", "Find flights to Osaka");
    const sent = await manifestOf(phone);
    await combine(phone, here);
    await say(here, (await chats(here)).find(item => item.title === "Book flights")!.id, "Window seats, please");
    await hello(here, "Hello from the Mac");
    await chat(here, "Dinner menu", "Here's the menu", { name: "menu.txt", text: "Soup, bread" });
    await setMemory(here, "# Memory\n\n- Works at Acme\n");
    await read(here, "/api/goals", "POST", { title: "Learn piano", outcome: "Play one song" }, 201, { "idempotency-key": "piano" });
    await send(here, "/api/todos", "POST", { title: "Call Mum", dueAt: at(5), timeZone: zone }, { "idempotency-key": "mum" });
    await makeSkill(here, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    // A key of its own, which its package never lists.
    await read(here, "/api/settings/providers/anthropic/key", "PUT", { key: "sk-ant-computer-2222222222" });
    const manifest = await read<any>(here, "/api/combine/package?name=Studio%20Mac&kind=Mac&copy=1");
    expect(manifest.device).toMatchObject({ name: "Studio Mac", kind: "Mac" });
    const items = manifest.items as any[], chatNamed = (title: string) => items.find(item => item.kind === "chat" && item.title === title);
    // The Kyoto chat came from the phone: the package says which device (its install) and which of its chats.
    const kyoto = (sent.items as any[]).find(item => item.kind === "chat" && item.title === "Trip to Kyoto");
    expect(chatNamed("Trip to Kyoto").from).toEqual({ device: sent.device.host, source: kyoto.id });
    // One that went on here is the computer's own now: no origin, so a copy brings it.
    expect(chatNamed("Book flights").from).toBeUndefined();
    expect(chatNamed("Dinner menu").from).toBeUndefined();
    expect(chatNamed("Dinner menu").bytes).toBe("Soup, bread".length);
    expect(items.filter(item => item.kind === "chat").every(item => Number.isSafeInteger(item.bytes))).toBe(true);
    expect([...new Set(items.map(item => item.kind))].sort()).toEqual(["chat", "goal", "memory", "skill", "todo"]);
    // A computer's keys stay on it, and it holds no reminders for a device.
    expect(manifest.keys).toEqual([]);
    expect((await send(here, "/api/combine/package/keys", "POST", { providers: ["custom"] })).status).toBe(404);
    expect((await send(here, "/api/combine/package/reminders", "POST", { action: "hold", ids: [] })).status).toBe(404);
    // Without ?copy=1, the chats are as a version 1 reader takes them.
    const plain = await read<any>(here, "/api/combine/package?name=Studio%20Mac&kind=Mac");
    expect((plain.items as any[]).filter(item => item.kind === "chat").some(item => "bytes" in item || "from" in item)).toBe(false);
    // Its chats and skills read back.
    const package_ = await send(here, `/api/combine/package/chats/${encodeURIComponent(chatNamed("Dinner menu").id)}`);
    expect([package_.status, package_.headers.get("content-type")]).toEqual([200, "application/vnd.ox.conversation+zip"]);
    expect((await send(here, "/api/combine/package/skills/packing-list")).status).toBe(200);
    // Its own side still works: the status, and another device's preview.
    expect((await read<any>(here, "/api/combine")).version).toBe(1);
    expect((await read<any>(here, "/api/combine/preview", "POST", { manifest: await manifestOf(phone) })).preview).toBeString();
  } finally {
    phone.child.kill(); await phone.child.exited;
    await closeComputer(here);
  }
  const off = await openComputer(undefined, { ...gates, OPENOX_COMBINE: "0" });
  try {
    expect([(await send(off, "/api/combine/package")).status, (await send(off, "/api/combine")).status]).toEqual([404, 404]);
  } finally { await closeComputer(off); }
}, 120_000);

test("Combine WR-91 (decision 0083, part 3b): This iPhone keeps a copy of a computer: chats From Mac, memory to review, goals, to-dos with their reminders off, skills and the card; a chat that came from this iPhone, unchanged there, isn't copied back (also past the combine's Undo window); Undo takes it back", async () => {
  let here = await openComputer();
  const phone = await startPhone("copy-phone");
  const ipad = await startPhone("copy-ipad");
  try {
    // This iPhone joined the computer first: its Main chat and the Kyoto chat went there (and are still on the phone); the recipes chat went too, and was
    // deleted on the phone since.
    await hello(phone, "Hello from the iPhone");
    await chat(phone, "Trip to Kyoto", "Plan the trip to Kyoto");
    const recipes = await chat(phone, "Old recipes", "Keep my recipes");
    await combine(phone, here);
    await send(phone, `/api/conversations/${recipes}`, "DELETE");
    // Another device joined too: its chat isn't this iPhone's, so the copy brings it.
    await chat(ipad, "Garden plan", "Plan the garden");
    await combine(ipad, here);
    // The combines are past their Undo window: their records keep only what later imports need (the chats' titles go), and a copy still knows them.
    await closeComputer(here);
    const file = (await combinePaths(here.data)).imports, stored = JSON.parse(await readFile(file, "utf8"));
    for (const record of Object.values<any>(stored.imports)) if (record.state === "committed") record.undoUntil = Date.now() - 60_000;
    await writeFile(file, JSON.stringify(stored));
    here = await openComputer(here.data);
    const trimmed = Object.values<any>(JSON.parse(await readFile(file, "utf8")).imports).flatMap((record: any) => record.ledger);
    expect(trimmed.length > 0 && trimmed.every(entry => entry.kind === "chat" && entry.title === "" && typeof entry.adopted === "string")).toBe(true);
    await hello(here, "Hello from the Mac");
    await chat(here, "Dinner menu", "Here's the menu", { name: "menu.txt", text: "Soup, bread" });
    await setMemory(here, "# Memory\n\n- Works at Acme\n");
    await read(here, "/api/goals", "POST", { title: "Learn piano", outcome: "Play one song" }, 201, { "idempotency-key": "piano" });
    await send(here, "/api/todos", "POST", { title: "Call Mum", dueAt: at(5), timeZone: zone }, { "idempotency-key": "mum" });
    await makeSkill(here, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
    await read(here, "/api/settings/providers/anthropic/key", "PUT", { key: "sk-ant-computer-3333333333" });
    const copy = await keepCopy(here, phone);
    // The Kyoto chat came from this iPhone and is unchanged there: already here. This iPhone's Main chat moved to the empty computer and went on there, so it
    // comes back, with the computer's own; so do the recipes chat (no longer on this iPhone) and the other device's chat.
    expect(copy.preview).toMatchObject({ mode: "combine", add: { chats: 4, goals: 1, todos: 1, skills: 1 }, review: { memories: 1 }, already: { count: 1 } });
    expect(copy.receipt).toMatchObject({ import: copy.started.import, added: { chats: 4, goals: 1, todos: 1, reminders: 0, skills: 1 } });
    expect((await chats(phone)).filter(item => item.from).map(item => `${item.title}:${item.from!.kind}`).sort())
      .toEqual(["Dinner menu:Mac", "Garden plan:Mac", "Main chat (from Studio Mac):Mac", "Old recipes:Mac"]);
    expect((await chats(phone)).filter(item => item.title === "Trip to Kyoto").length).toBe(1);
    expect((await suggestions(phone)).filter(item => item.data.text === "Works at Acme").map(item => [item.status, item.reason])).toEqual([["pending", "From Studio Mac"]]);
    expect(await goalTitles(phone)).toContain("Learn piano");
    // Its reminder doesn't go off here: the computer keeps running its own.
    const mum = (await todosOf(phone)).find(todo => todo.title === "Call Mum");
    expect(mum?.reminder).not.toBe("pending");
    expect((await handed(phone)).map(item => item.title)).not.toContain("Call Mum");
    expect((await skillsOf(phone)).map(skill => skill.name)).toContain("packing-list");
    // The computer's key stays on it.
    expect(copy.preview.keys).toEqual([]);
    expect((await read<{ providers: { id: string; configured: boolean }[] }>(phone, "/api/settings")).providers.find(item => item.id === "anthropic")?.configured).toBe(false);
    expect((await cardsOf(phone, copy.started.import)).map(card => [card.device, card.deviceKind])).toEqual([["Studio Mac", "Mac"]]);
    // Undo on This iPhone takes it back.
    expect(await read<any>(phone, `/api/combine/imports/${copy.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
    expect((await chats(phone)).filter(item => item.from)).toEqual([]);
    expect(await goalTitles(phone)).not.toContain("Learn piano");
    expect((await todosOf(phone)).map(todo => todo.title)).not.toContain("Call Mum");
  } finally {
    phone.child.kill(); await phone.child.exited;
    ipad.child.kill(); await ipad.child.exited;
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-92 (decision 0083, part 3b): a copy over This iPhone's cap leaves the chats whose files don't fit, newest first, listed; an empty This iPhone takes the copy as a Move", async () => {
  // A small cap for the test; the phone's core reads it from its environment.
  process.env.OPENOX_COMBINE_COPY_CAP = "40";
  const phone = await startPhone("copy-cap");
  delete process.env.OPENOX_COMBINE_COPY_CAP;
  const here = await openComputer();
  try {
    await hello(here, "Hello from the Mac");
    await chat(here, "Old notes", "Some notes", { name: "notes.txt", text: "x".repeat(30) });
    await chat(here, "New photo", "A photo", { name: "photo.txt", text: "y".repeat(30) });
    const identity = (await read<{ agent: { revision: number } }>(here, "/api/identity")).agent;
    await read(here, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Max" });
    await read(here, "/api/settings/app-navigation", "PUT", { tabs: ["goals", "feed"], others: ["ideas", "computer", "connectors", "library"] });
    const copy = await keepCopy(here, phone);
    // Newest first: the newer chat fits, the older one doesn't, and Main chat has no files.
    expect(copy.preview).toMatchObject({ mode: "move", add: { chats: 2 }, tooBig: { chats: 1 } });
    expect((copy.preview.add.items as { kind: string; title: string }[]).filter(item => item.kind === "chat").map(item => item.title)).toContain("New photo");
    expect((await cardsOf(phone, copy.started.import))[0].notMoved).toEqual(expect.arrayContaining([{ reason: "files", count: 1 }]));
    // A Move: the computer's Main chat is This iPhone's, with the agent's name and Tabs.
    const main = await read<{ id: number }>(phone, "/api/conversations/main");
    expect(JSON.stringify(await read(phone, `/api/conversations/${main.id}`))).toContain("Hello from the Mac");
    expect((await read<{ agent: { name: string } }>(phone, "/api/identity")).agent.name).toBe("Max");
    expect((await chats(phone)).map(item => item.title)).not.toContain("Old notes");
  } finally {
    phone.child.kill(); await phone.child.exited;
    await closeComputer(here);
  }
}, 120_000);

test("Combine WR-93 (decision 0083, part 3b): This iPhone's pages after a copy: the card in its Main chat, the chats From Mac, and Data controls with Undo, at 390 in English light and Chinese dark", async () => {
  const here = await openComputer();
  // A small cap, so an older chat with a file stays on the computer and the card lists it.
  process.env.OPENOX_COMBINE_COPY_CAP = "20";
  const phone = await startPhone("copy-pages");
  delete process.env.OPENOX_COMBINE_COPY_CAP;
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  const browser = await oneBrowser(engines.chromium);
  const shots = process.env.OPENOX_TEST_ARTIFACTS;
  const release = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;
  try {
    await hello(phone, "Hello from the iPhone");
    await hello(here, "Hello from the Mac");
    await chat(here, "Old photos", "Some photos", { name: "photos.txt", text: "z".repeat(30) });
    await chat(here, "Dinner menu", "Here's the menu", { name: "menu.txt", text: "Soup, bread" });
    const copy = await keepCopy(here, phone);
    for (const zh of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block",
        locale: zh ? "zh-CN" : "en-US", colorScheme: zh ? "dark" : "light" });
      await context.addCookies([{ name: "ox_device", value: phone.token, url: phone.base }]);
      // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
      await context.addInitScript(value => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", value); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, release);
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === phone.base ? route.continue() : route.abort());
      try {
        await page.goto(`${phone.base}/#/main`);
        const card = page.getByTestId("combine-card");
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await card.locator(".combine-card-title").innerText()).toContain(zh ? "已合并来自 Studio Mac 的内容" : "Combined from Studio Mac");
        // What needs a computer stayed on it (not "sign in again here": This iPhone has no browser).
        const notMoved = (await page.getByTestId("combine-card-not-moved").innerText()).replace(/\u00a0/g, " ");
        expect(notMoved).toContain(zh ? "定时任务、连接器、网站登录状态、浏览器数据和已共享的文件夹会留在电脑上"
          : "Scheduled work, connectors, website sign-ins, browser data and shared folders stay on the computer");
        // The older chat with a file went over the cap.
        expect(notMoved).toContain(zh ? "1 个对话留在了电脑上：文件总量超过了 1 GB" : "1 chat stayed on the computer: its files went over 1 GB in all");
        if (shots) await page.screenshot({ path: join(shots, `wr93-card-${zh ? "zh-dark" : "en"}.png`) });
        // The chats it brought say where from.
        await page.getByTestId("app-menu-button").tap();
        await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("data-drawer") === "open");
        const row = page.locator(".conversation-row", { has: page.locator(".row-title", { hasText: "Dinner menu" }) });
        await row.waitFor();
        expect((await row.locator(".chat-from").innerText()).replace(/\u00a0/g, " ")).toBe(zh ? "来自 Mac" : "From Mac");
        // Data controls: the copy, with Undo, in this iPhone's words.
        await page.evaluate(() => { location.hash = "#/settings/data"; });
        await page.getByTestId("muse-data-combined").tap();
        const listed = page.getByTestId(`combined-${copy.started.import}`);
        await listed.waitFor();
        expect(await listed.locator(".setting-title").innerText()).toBe("Studio Mac");
        expect(await page.locator(".data-note").first().innerText()).toBe(zh ? "断开与电脑的连接时，在这台 iPhone 上保留的内容。每次 7 天内都可以撤销。"
          : "What you kept on this iPhone when you left a computer. You can undo each for 7 days.");
        expect(await page.getByTestId(`combined-undo-${copy.started.import}`).count()).toBe(1);
        if (shots) await page.screenshot({ path: join(shots, `wr93-data-controls-${zh ? "zh-dark" : "en"}.png`) });
      } finally { await context.close(); }
    }
  } finally {
    await browser.close();
    phone.child.kill(); await phone.child.exited;
    await closeComputer(here);
  }
}, 180_000);

import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ROOT } from "../../../../lib.ts";
import type { Browser, Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { oneBrowser } from "./fixtures/one-browser";
import { gates, read, say, startPhone, openComputer, closeComputer, setMemory, memoryText, combine, cleanUp, deviceName, at, zone, send, chats,
  makeSkill, builtInModel, setSoul, manifestOf, combinePaths, differenceGates, own, ownManifest, mergeBack, nothingNew, phoneMerge, answer, until, type Phone, type Running } from "./fixtures/combine-sides";

// Decision 0083 (WR-55): the computer's pages once a phone's OpenOx joined it, in Chromium: the summary card in Main chat, "From iPhone" on the chats and goals it
// brought, Suggested changes "From Percy's iPhone" with Save all, Data controls › Combined from other devices, and the Undo dialog. At 390 (English, light)
// and 1280 (Chinese, dark); then the same data with the gate off shows none of it; then Save all and Undo. The import is a real one, from the phone's core.
const shots = process.env.OPENOX_TEST_ARTIFACTS;
const latestRelease = /id: "(\d{4}-\d{2}-\d{2})"/.exec(await readFile(join(ROOT, "apps/linux/web/onboarding.ts"), "utf8"))![1]!;
let phone: Phone, computer: Running, browser: Browser, receipt: { import: string; committedAt: number; undoUntil: number };
const titles = { kyoto: "Trip to Kyoto", menu: "Dinner menu" };
const day = (milliseconds: number, zh: boolean) => new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(new Date(milliseconds));
/** Decision 0105 (step 4, 4a): a time, and a date with its time, as the page's own Intl writes them, in its time zone (Bun's joins a date and a time
 * differently: "Dec 15 at 12:51 AM", where the page writes "Dec 15, 12:51 AM"). */
const clock = async (page: Page, milliseconds: number, zh: boolean) => plain(await page.evaluate(([at, chinese]) =>
  new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(at)), [milliseconds, zh] as [number, boolean]));
const dayAndTime = async (page: Page, milliseconds: number, zh: boolean) => plain(await page.evaluate(([at, chinese]) =>
  new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(at)),
  [milliseconds, zh] as [number, boolean]));
const dayHere = async (page: Page, milliseconds: number, zh: boolean) => plain(await page.evaluate(([at, chinese]) =>
  new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(new Date(at)), [milliseconds, zh] as [number, boolean]));
/** A merge by difference's card: since the device's last merge here, at its time when that was the same day, else on its date. */
const sinceLine = async (page: Page, since: number, at: number, zh: boolean) => new Date(since).toDateString() === new Date(at).toDateString()
  ? zh ? `${await clock(page, since, true)} 以来的变化。` : `Changes since ${await clock(page, since, false)}.`
  : zh ? `${await dayHere(page, since, true)}以来的变化。` : `Changes since ${await dayHere(page, since, false)}.`;

beforeAll(async () => {
  computer = await openComputer();
  phone = await startPhone("phone-pages");
  // The phone: Main chat, a pinned chat, a chat with a file; memory; goals; Todos (one with a reminder); its own name; Tabs; OpenAI and Google keys.
  const main = (await read<{ id: number }>(phone, "/api/conversations/main", "POST", {})).id;
  await say(phone, main, "Hello from the phone");
  for (const [key, words] of [["kyoto", "Plan the trip to Kyoto"], ["menu", "Here's the menu"]] as const) {
    const id = (await read<{ id: number }>(phone, "/api/conversations", "POST", {})).id;
    const attachments = key === "menu" ? [(await read<{ path: string }>(phone, `/api/conversations/${id}/attachments?name=menu.txt`, "POST", new TextEncoder().encode("Soup, bread"))).path] : [];
    await say(phone, id, words, attachments);
    await read(phone, `/api/conversations/${id}`, "PATCH", { title: titles[key], ...key === "kyoto" ? { favorite: true } : {} });
  }
  await setMemory(phone, "# Memory\n\n- I'm allergic to peanuts\n- My sister is called Mei\n- likes   JAZZ music\n");
  for (const [title, outcome] of [["Run a 10k", "Finish under an hour"], ["Learn piano", "Play one song"]]) {
    await read(phone, "/api/goals", "POST", { title, outcome }, 201, { "idempotency-key": `goal-${title.replace(/\W/g, "")}` });
  }
  await send(phone, "/api/todos", "POST", { title: "Pay the rent", dueAt: at(24), timeZone: zone }, { "idempotency-key": "rent" });
  await send(phone, "/api/todos", "POST", { title: "Buy milk" }, { "idempotency-key": "milk" });
  const identity = (await read<{ agent: { revision: number } }>(phone, "/api/identity")).agent;
  await read(phone, "/api/identity", "PATCH", { expectedRevision: identity.revision, name: "Ava" });
  await read(phone, "/api/settings/app-navigation", "PUT", { tabs: ["goals", "feed"], others: ["ideas", "computer", "connectors", "library"] });
  await read(phone, "/api/settings/providers/openai/key", "PUT", { key: "sk-phone-openai-1234567890" });
  await read(phone, "/api/settings/providers/google/key", "PUT", { key: "phone-google-1234567890" });
  // Part 1b: one of the person's own skills.
  await makeSkill(phone, "packing-list", "Use when packing for a trip.", "List clothes, chargers and documents.");
  // The computer: its own Main chat, memory (one line the phone has too), a goal the phone has too, its own name and an Anthropic key.
  await say(computer, (await read<{ id: number }>(computer, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
  await setMemory(computer, "# Memory\n\n- Likes jazz music\n- Works at Acme\n");
  await read(computer, "/api/goals", "POST", { title: "Learn piano", outcome: "Play one song" }, 201, { "idempotency-key": "goal-piano" });
  const mine = (await read<{ agent: { revision: number } }>(computer, "/api/identity")).agent;
  await read(computer, "/api/identity", "PATCH", { expectedRevision: mine.revision, name: "Max" });
  await read(computer, "/api/settings/providers/anthropic/key", "PUT", { key: "sk-ant-computer-0987654321" });
  // Combine, copying the OpenAI key only; the computer keeps its name. Then the Kyoto chat goes on here, so Undo keeps it.
  receipt = (await combine(phone, computer, { keys: ["openai"] })).receipt;
  await say(computer, (await chats(computer)).find(chat => chat.title === titles.kyoto)!.id, "Add a day in Nara");
  const engines = await import(Bun.resolveSync("playwright-core", join(ROOT, "apps/linux"))) as typeof import("../../../../../apps/linux/node_modules/playwright-core");
  // OX_ENGINE=webkit runs the same cases in WebKit, the iPhone's engine, as app-shell.test.ts does.
  browser = await oneBrowser(process.env.OX_ENGINE === "webkit" ? engines.webkit : engines.chromium);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  phone?.child.kill();
  await phone?.child.exited;
  if (computer) await closeComputer(computer).catch(() => {});
  await cleanUp();
});

type Look = { width: number; zh?: boolean; dark?: boolean };
/** The page inside the OpenOx app: its bridge, with Leave (part 3a: a build with This iPhone, on a computer's page) or without; calls are kept. */
const app = (leave: boolean) => {
  const calls: string[] = [];
  Object.defineProperty(window, "openoxNative", { value: Object.freeze({ platform: "ios", version: "0.1.0", showHosts() { calls.push("hosts"); },
    ...leave ? { leave() { calls.push("leave"); } } : {} }) });
  Object.defineProperty(window, "nativeCalls", { value: calls });
};
async function open(running: Running, look: Look, hash: string, native?: { leave: boolean }) {
  const session = await running.host.devices.openWorkspace(running.host.devices.createWorkspaceGrant().grant, undefined as never, "Fixture browser");
  const phoneSize = look.width < 600;
  // The page's dates in the same time zone as the expected ones (day()), whatever the hour.
  const context = await browser.newContext({ viewport: { width: look.width, height: phoneSize ? 844 : 900 }, ...phoneSize ? { hasTouch: true, isMobile: true } : {},
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    serviceWorkers: "block", locale: look.zh ? "zh-CN" : "en-US", colorScheme: look.dark ? "dark" : "light" });
  await context.addCookies([{ name: running.host.browserCookieName, value: session.token!, url: running.base }]);
  // Decision 0107 (2b-2b): as it has seen the first run, this browser has said whether to keep a full copy (no: 0081's copy).
  await context.addInitScript(release => { localStorage.setItem("ox.onboarded", "1"); localStorage.setItem("ox.whatsNew", release); if (localStorage.getItem("ox.fullCopy") === null) localStorage.setItem("ox.fullCopy", "no"); }, latestRelease);
  if (native) await context.addInitScript(app, native.leave);
  const page = await context.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === running.base ? route.continue() : route.abort());
  await page.goto(`${running.base}/${hash}`);
  return page;
}
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, `${name}.png`), animations: "disabled" });
};
const go = async (page: Page, hash: string) => { await page.evaluate(value => { location.hash = value; }, hash); };
const press = async (page: Page, testID: string, look: Look) => { const target = page.getByTestId(testID); if (look.width < 600) await target.tap(); else await target.click(); };
// What's shown, with the no-break space and hyphen the copy uses read as plain ones.
const plain = (value: string) => value.replace(/[\u00a0\u202f]/g, " ").replace(/\u2011/g, "-");
const text = async (locator: { innerText(): Promise<string> }) => plain(await locator.innerText());
const texts = async (page: Page, selector: string) => (await page.locator(selector).evaluateAll(list => list.map(element => (element as HTMLElement).innerText.trim()))).map(plain);
const fits = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => element.scrollWidth <= element.clientWidth + 1);
/** How a line of text is drawn: its colour, size, line height and weight. */
const drawn = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => {
  const style = getComputedStyle(element);
  return [style.color, style.fontSize, style.lineHeight, style.fontWeight].join(" ");
});
async function sidebar(page: Page, look: Look) {
  if (look.width < 600) {
    await page.getByTestId("app-menu-button").tap();
    await page.waitForFunction(() => document.querySelector(".shell")?.getAttribute("data-drawer") === "open");
    await page.waitForTimeout(550);
  }
}
const sideRow = (page: Page, title: string) => page.locator(".conversation-row", { has: page.locator(".row-title", { hasText: title }) });
const goalID = async (title: string, side: Running = computer) => (await read<{ goals: { id: string; title: string }[] }>(side, "/api/goals")).goals.find(goal => goal.title === title)!.id;
const waiting = async (side: Running = computer) => (await read<{ candidates: { id: string; status: string; data: { type: string } }[] }>(side, "/api/review")).candidates
  .filter(candidate => candidate.data.type === "memory" && ["pending", "needs_review"].includes(candidate.status));

/** The card, the Undo dialog (cancelled), the labels, Suggested changes and Data controls, in one language and size. */
async function pages(look: Look, tag: string) {
  const zh = !!look.zh, page = await open(computer, look, "#/main");
  try {
    const card = page.getByTestId("combine-card");
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    expect(await text(card.locator(".combine-card-title"))).toBe(zh ? `已合并来自 ${deviceName} 的内容 · ${day(receipt.committedAt, true)}`
      : `Combined from ${deviceName} · ${day(receipt.committedAt, false)}`);
    expect(await text(page.getByTestId("combine-card-added"))).toBe(zh ? "已添加 3 个对话、1 个目标、1 个待办、1 个提醒、1 个技能和 1 个模型密钥。有 2 项已经有了。"
      : "Added 3 chats, 1 goal, 1 to-do, 1 reminder, 1 skill and 1 model key. 2 things were already here.");
    expect(await text(page.getByTestId("combine-card-review").locator("span"))).toBe(zh ? "2 条记忆需要确认" : "2 memories to review");
    expect(await page.getByTestId("combine-card-review-open").getAttribute("href")).toBe("#/memory/suggestions");
    // No website sign-ins line: the phone's core has no browser.
    expect(await texts(page, '[data-testid="combine-card-not-moved"] li')).toEqual(zh ? ["1 个你没选择复制的模型密钥", "密码、验证码、银行卡信息和通行密钥始终不会移动"]
      : ["1 model key you didn't choose to copy", "Passwords, codes, card details and passkeys never move"]);
    // Part 1b: the computer's agent stayed as a whole (both were set up and differ; Max was kept), and its Tabs.
    expect(await texts(page, '[data-testid="combine-card-kept"] li')).toEqual(zh ? ["助理：Max", "标签页"] : ["Your agent, Max", "Tabs"]);
    expect(await text(page.getByTestId("combine-card-undo"))).toBe(zh ? `撤销（${day(receipt.undoUntil, true)}前有效）` : `Undo (until ${day(receipt.undoUntil, false)})`);
    expect(await fits(page, '[data-testid="combine-card"]')).toBe(true);
    await shot(page, `wr55-card-${tag}`);

    // Undo lists first: what goes, what stays because it went on here, and the copied key, which stays. Cancelled here.
    await press(page, "combine-card-undo", look);
    const dialog = page.getByTestId("combine-undo-dialog");
    await dialog.waitFor();
    expect(await text(dialog.locator("h2"))).toBe(zh ? "撤销合并？" : "Undo combining?");
    expect(await text(dialog.locator("form > p.muted"))).toBe(zh ? `这会移除来自 ${deviceName} 的内容。` : `This removes what came from ${deviceName}.`);
    expect(await text(page.getByTestId("combine-undo-removes"))).toBe(zh ? "2 个对话、2 条还在等你确认的建议、1 个目标、1 个待办、1 个提醒和 1 个技能"
      : "2 chats, 2 suggestions still waiting, 1 goal, 1 to-do, 1 reminder and 1 skill");
    expect(await texts(page, '[data-testid="combine-undo-stays"] li')).toEqual([zh ? `${titles.kyoto}\n继续聊过` : `${titles.kyoto}\ncontinued`]);
    expect(await text(page.getByTestId("combine-undo-key-openai").locator("span"))).toBe("OpenAI");
    expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
    await shot(page, `wr55-undo-${tag}`);
    await press(page, "dialog-cancel", look);
    await dialog.waitFor({ state: "detached" });

    // The chats it brought say where from; its Main chat says it in its title (and not again).
    await sidebar(page, look);
    const mainTitle = zh ? `主对话（来自 ${deviceName}）` : `Main chat (from ${deviceName})`;
    await sideRow(page, mainTitle).waitFor();
    expect(await sideRow(page, mainTitle).locator(".chat-from").count()).toBe(0);
    for (const title of [titles.kyoto, titles.menu]) expect(await text(sideRow(page, title).locator(".chat-from"))).toBe(zh ? "来自 iPhone" : "From iPhone");
    expect(await fits(page, ".conversation-list")).toBe(true);
    await shot(page, `wr55-sidebar-${tag}`);

    // Goals: the one it added says where from; the one the computer had doesn't.
    await go(page, "#/goals");
    const run = await goalID("Run a 10k"), piano = await goalID("Learn piano");
    await page.getByTestId(`goal-from-${run}`).waitFor();
    expect(await text(page.getByTestId(`goal-from-${run}`))).toBe(zh ? "来自 iPhone" : "From iPhone");
    expect(await page.getByTestId(`goal-from-${piano}`).count()).toBe(0);
    await shot(page, `wr55-goals-${tag}`);

    // Suggested changes: each line from the phone, in this device's words, and Save all.
    await go(page, "#/memory/suggestions");
    await page.getByTestId("review-accept-all").waitFor();
    for (const candidate of await waiting()) expect(await text(page.getByTestId(`review-reason-${candidate.id}`))).toBe(zh ? `来自 ${deviceName}` : `From ${deviceName}`);
    expect(await text(page.getByTestId("review-accept-all"))).toBe(zh ? "全部保存到记忆" : "Save all to memory");
    await shot(page, `wr55-suggestions-${tag}`);

    // Data controls › Combined from other devices.
    await go(page, "#/settings/data");
    await press(page, "muse-data-combined", look);
    const row = page.getByTestId(`combined-${receipt.import}`);
    await row.waitFor();
    expect(await text(row.locator(".setting-title"))).toBe(deviceName);
    expect(await text(row.locator(".setting-description").first())).toBe(zh
      ? `${await dayAndTime(page, receipt.committedAt, true)} · 3 个对话、1 个目标、1 个待办、1 个提醒、1 个技能、1 个模型密钥和 2 条记忆需要确认`
      : `${await dayAndTime(page, receipt.committedAt, false)} · 3 chats, 1 goal, 1 to-do, 1 reminder, 1 skill, 1 model key and 2 memories to review`);
    expect(await text(page.getByTestId(`combined-undo-${receipt.import}`))).toBe(zh ? `撤销（${day(receipt.undoUntil, true)}前有效）` : `Undo (until ${day(receipt.undoUntil, false)})`);
    await shot(page, `wr55-data-controls-${tag}`);
  } finally { await page.context().close(); }
}

test("Combine WR-55 (decision 0083): a phone joined this computer: the card, the Undo list, the labels, Suggested changes and Data controls at 390, English, light", async () => {
  await pages({ width: 390 }, "en-390");
}, 120_000);

test("Combine WR-55 (decision 0083): the same at 1280, Chinese, dark", async () => {
  await pages({ width: 1280, zh: true, dark: true }, "zh-1280-dark");
}, 120_000);

test("Combine WR-55 (decision 0083): with the gate off, the same computer shows none of it", async () => {
  await closeComputer(computer);
  const off = await openComputer(computer.data, { ...gates, OPENOX_COMBINE: "0" });
  const look = { width: 390 }, page = await open(off, look, "#/main");
  try {
    await page.getByText("Hello from the Mac").waitFor();
    // The chat keeps the card's entry; it isn't shown.
    await page.getByTestId("combine-card-off").waitFor({ state: "attached" });
    expect(await page.getByTestId("combine-card").count()).toBe(0);
    await sidebar(page, look);
    await sideRow(page, titles.kyoto).waitFor();
    expect(await page.locator(".chat-from").count()).toBe(0);
    await sideRow(page, `Main chat (from ${deviceName})`).waitFor();
    await go(page, "#/goals");
    await page.getByTestId(`goal-open-${await goalID("Run a 10k", off)}`).waitFor();
    expect(await page.locator(".goal-from").count()).toBe(0);
    await go(page, "#/memory/suggestions");
    const first = (await waiting(off))[0]!;
    await page.getByTestId(`review-reason-${first.id}`).waitFor();
    expect(await text(page.getByTestId(`review-reason-${first.id}`))).toBe(`From ${deviceName}`);
    expect(await page.getByTestId("review-accept-all").count()).toBe(0);
    await go(page, "#/settings/data");
    await page.getByTestId("muse-data-import").waitFor();
    expect(await page.getByTestId("muse-data-combined").count()).toBe(0);
    await shot(page, "wr55-gate-off-data-controls");
    expect((await send(off, "/api/combine/labels")).status).toBe(404);
    expect((await send(off, "/api/combine/imports")).status).toBe(404);
    expect((await send(off, "/api/review/accept-all", "POST", {})).ok).toBe(false);
  } finally {
    await page.context().close();
    await closeComputer(off);
    computer = await openComputer(computer.data);
  }
}, 120_000);

test("Combine WR-55 (decision 0083): Save all saves each line once; Undo from Data controls removes the rest as one unit, keeps the chat that went on and lets the copied key go", async () => {
  const look = { width: 1280, zh: true, dark: true }, page = await open(computer, look, "#/memory/suggestions");
  try {
    await press(page, "review-accept-all", look);
    const confirm = page.getByTestId("review-accept-all-dialog");
    await confirm.waitFor();
    expect(await text(confirm.locator("h2"))).toBe("把这 2 条都保存到记忆？");
    await press(page, "dialog-confirm", look);
    await page.getByText("已保存 2\u00a0条到记忆。").waitFor();
    await page.getByTestId("review-accept-all").waitFor({ state: "detached" });
    expect(await waiting()).toEqual([]);
    const saved = await memoryText(computer);
    for (const line of ["I'm allergic to peanuts", "My sister is called Mei"]) expect(saved.split("\n").filter(text => text.includes(line)).length).toBe(1);

    await go(page, "#/settings/data");
    await press(page, "muse-data-combined", look);
    await press(page, `combined-undo-${receipt.import}`, look);
    const dialog = page.getByTestId("combine-undo-dialog");
    await dialog.waitFor();
    // The saved lines are memories now: Undo takes them out of Memory, as they weren't changed since.
    expect(await text(page.getByTestId("combine-undo-removes"))).toBe("2 个对话、2 条记忆、1 个目标、1 个待办、1 个提醒和 1 个技能");
    // Main chat, read before: the person's own Undo doesn't make it unread.
    const main = (await chats(computer)).find(chat => chat.mainChat)!;
    await read(computer, `/api/conversations/${main.id}/read`, "POST");
    expect((await chats(computer)).find(chat => chat.id === main.id)!.unread).toBe(false);
    await press(page, "combine-undo-key-remove-openai", look);
    await page.getByTestId("combine-undo-key-openai").getByText("已移除").waitFor();
    await shot(page, "wr55-undo-key-removed-zh-1280-dark");
    await press(page, "dialog-confirm", look);
    await page.getByText("已撤销。之后改过的 1\u00a0项会保留。").waitFor();
    await page.getByTestId(`combined-state-${receipt.import}`).waitFor();
    expect(await text(page.getByTestId(`combined-state-${receipt.import}`))).toMatch(/^已于.+撤销。$/);
    expect(await page.getByTestId(`combined-undo-${receipt.import}`).count()).toBe(0);
    await shot(page, "wr55-data-controls-undone-zh-1280-dark");
    // The chat that went on stays; the rest of what it brought is gone; the key it copied is removed; the computer's own key stays.
    const left = await chats(computer);
    expect(left.find(chat => chat.id === main.id)!.unread).toBe(false);
    expect(left.some(chat => chat.title === titles.kyoto)).toBe(true);
    expect(left.some(chat => chat.title === titles.menu || chat.title === `Main chat (from ${deviceName})`)).toBe(false);
    const providers = (await read<{ providers: { id: string; configured: boolean }[] }>(computer, "/api/settings")).providers;
    expect(providers.find(provider => provider.id === "openai")?.configured).toBe(false);
    expect(providers.find(provider => provider.id === "anthropic")?.configured).toBe(true);
    const after = await memoryText(computer);
    expect(after.includes("I'm allergic to peanuts") || after.includes("My sister is called Mei")).toBe(false);
    expect(after).toContain("Works at Acme");
    expect((await read<{ goals: { title: string }[] }>(computer, "/api/goals")).goals.map(goal => goal.title)).toEqual(["Learn piano"]);
  } finally { await page.context().close(); }
  // The card says it was undone, without Undo, in English at 390 too.
  const english = await open(computer, { width: 390 }, "#/main");
  try {
    const card = english.locator('[data-testid="combine-card"][data-state="undone"]');
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    expect(await text(english.getByTestId("combine-card-undone"))).toMatch(/^Undone on [A-Z][a-z]{2} \d{1,2}\.$/);
    expect(await english.getByTestId("combine-card-undo").count()).toBe(0);
    await shot(english, "wr55-card-undone-en-390");
  } finally { await english.context().close(); }
}, 120_000);

test("Combine WR-55 (decision 0083): a commit that stopped shows in Data controls with Try again and Cancel; Cancel takes back what it added", async () => {
  // Storing the second chat fails (as a full disk would): the first chat is made, then the commit stops.
  const halted = await combine(phone, computer, { stopBeforeCommit: true });
  const store = computer.host.profile as unknown as { adopt(...args: unknown[]): Promise<unknown> }, adopt = store.adopt, own = Object.hasOwn(store, "adopt");
  let adopted = 0;
  store.adopt = async function (this: unknown, ...args: unknown[]) {
    if (++adopted === 2) throw new Error("No space left on the disk");
    return await adopt.apply(this, args);
  };
  try { expect((await send(computer, `/api/combine/imports/${halted.started.import}/commit`, "POST", {})).ok).toBe(false); }
  finally { if (own) store.adopt = adopt; else delete (store as { adopt?: unknown }).adopt; }
  const look = { width: 390 }, page = await open(computer, look, "#/settings/data");
  try {
    await press(page, "muse-data-combined", look);
    const row = page.getByTestId(`combined-${halted.started.import}`);
    await row.waitFor();
    expect(await text(page.getByTestId(`combined-state-${halted.started.import}`))).toBe("Combining didn't finish");
    expect(await text(page.getByTestId(`combined-retry-${halted.started.import}`))).toBe("Try again");
    await shot(page, "wr55-stopped-en-390");
    await press(page, `combined-cancel-${halted.started.import}`, look);
    const dialog = page.getByTestId("combine-stopped-cancel-dialog");
    await dialog.waitFor();
    expect(await text(dialog.locator("h2"))).toBe("Cancel combining?");
    await shot(page, "wr55-stopped-cancel-en-390");
    await press(page, "dialog-confirm", look);
    await page.getByText("Combining cancelled.").waitFor();
    await row.waitFor({ state: "detached" });
    expect((await read<{ state: string }>(computer, `/api/combine/imports/${halted.started.import}`)).state).toBe("cancelled");
    expect((await chats(computer)).filter(chat => chat.title === "Main chat (from Percy's iPhone)")).toEqual([]);
  } finally { await page.context().close(); }
}, 120_000);

test("Combine WR-55b (decision 0083, part 1b): a Move's card says the agent came from the phone; its Undo lists the skill, the agent it brought and the default model it set", async () => {
  const modelId = await builtInModel(phone, "openai");
  await read(phone, "/api/settings/default-model", "PUT", { provider: "openai", modelId });
  for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
    const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", empty = await openComputer();
    try {
      const run = await combine(phone, empty, { keys: ["openai"] });
      expect(run.preview.mode).toBe("move");
      const page = await open(empty, look, "#/main");
      try {
        const card = page.getByTestId("combine-card");
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(page.getByTestId("combine-card-agent"))).toBe(zh ? `助理现在是 Ava，和 ${deviceName} 上一样。` : `Your agent is now Ava, as on ${deviceName}.`);
        expect(await text(page.getByTestId("combine-card-added"))).toContain(zh ? "1 个技能" : "1 skill");
        expect(await page.getByTestId("combine-card-kept").count()).toBe(0);
        expect(await fits(page, '[data-testid="combine-card"]')).toBe(true);
        await shot(page, `wr55b-move-card-${tag}`);
        await press(page, "combine-card-undo", look);
        await page.getByTestId("combine-undo-dialog").waitFor();
        const removes = await text(page.getByTestId("combine-undo-removes"));
        for (const part of zh ? ["1 个技能", "它带来的助理（Ava）", "它设置的默认模型"] : ["1 skill", "the agent it brought (Ava)", "the default model it set"]) expect(removes).toContain(part);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `wr55b-move-undo-${tag}`);
        await press(page, "dialog-cancel", look);
      } finally { await page.context().close(); }
    } finally { await closeComputer(empty); }
  }
}, 180_000);

test("Combine WR-55b (decision 0083, part 1b): when only the phone agent's SOUL came, the card and the Undo list say just that", async () => {
  const device = await startPhone("phone-pages-soul"), here = await openComputer();
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    // The computer's agent wasn't set up, so the phone's SOUL comes without a question; the phone has nothing else.
    await setSoul(device, "Be brief and warm.");
    await combine(device, here);
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/main");
      try {
        const card = page.getByTestId("combine-card");
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(page.getByTestId("combine-card-agent"))).toBe(zh ? `助理的 SOUL 来自 ${deviceName}。` : `Your agent's SOUL came from ${deviceName}.`);
        expect(await page.getByTestId("combine-card-added").count()).toBe(0);
        await shot(page, `wr55b-soul-card-${tag}`);
        await press(page, "combine-card-undo", look);
        await page.getByTestId("combine-undo-dialog").waitFor();
        expect(await text(page.getByTestId("combine-undo-removes"))).toBe(zh ? "它带来的 SOUL" : "The SOUL it brought");
        await shot(page, `wr55b-soul-undo-${tag}`);
        await press(page, "dialog-cancel", look);
      } finally { await page.context().close(); }
    }
  } finally { device.child.kill(); await device.child.exited; await closeComputer(here); }
}, 120_000);

test("Combine WR-54 (decision 0083, part 3): an iPhone and an iPad brought the same goal, memory line and to-do; undoing the iPhone's lists them as staying because the iPad's later combine brought them too", async () => {
  const iphone = await startPhone("pages-several-iphone"), ipad = await startPhone("pages-several-ipad"), here = await openComputer();
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    for (const [side, words] of [[iphone, "Hello from the iPhone"], [ipad, "Hello from the iPad"]] as const) {
      await say(side, (await read<{ id: number }>(side, "/api/conversations/main", "POST", {})).id, words);
      await setMemory(side, "# Memory\n\n- Likes tea\n");
      await read(side, "/api/goals", "POST", { title: "Learn to sail", outcome: "Sail solo" }, 201, { "idempotency-key": "sail" });
      await send(side, "/api/todos", "POST", { title: "Buy milk" }, { "idempotency-key": "milk" });
    }
    const first = await combine(iphone, here, { manifest: await manifestOf(iphone, "Percy's iPhone", "iPhone") });
    await combine(ipad, here, { manifest: await manifestOf(ipad, "Percy's iPad", "iPad") });
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/settings/data");
      try {
        await press(page, "muse-data-combined", look);
        await press(page, `combined-undo-${first.receipt.import}`, look);
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        // At 390 its Main chat goes; then (deleted here since) nothing does, and the lists say why the rest stays.
        expect(await text(page.getByTestId("combine-undo-removes"))).toBe(zh ? "没有。" : "1 chat");
        expect(await texts(page, ".combine-undo-heading")).toEqual(zh ? ["将移除", "会保留，因为之后的合并也带来了它"]
          : ["Will be removed", "Stays, because a later combine brought it too"]);
        expect(await texts(page, '[data-testid="combine-undo-shared"] li')).toEqual(["Likes tea", "Learn to sail", "Buy milk"].map(title => `${title}\nPercy's iPad`));
        expect(await page.getByTestId("combine-undo-stays").count()).toBe(0);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `wr54-undo-shared-${tag}`);
        await press(page, "dialog-cancel", look);
        await dialog.waitFor({ state: "detached" });
      } finally { await page.context().close(); }
      if (!zh) await read(here, `/api/conversations/${(await chats(here)).find(chat => chat.title === "Main chat (from Percy's iPhone)")!.id}`, "DELETE");
    }
  } finally {
    for (const side of [iphone, ipad]) { side.child.kill(); await side.child.exited; }
    await closeComputer(here);
  }
}, 180_000);

test("Combine WR-53b (decision 0083, part 3a): in the iPhone app with This iPhone, a computer's Host and connections offers Leave, which the app asks about; an app without it shows no row", async () => {
  const here = await openComputer(undefined, { ...gates, OPENOX_NATIVE_APPS: "1" });
  try {
    const name = (await read<{ host: { name: string } }>(here, "/api/settings/connections")).host.name;
    for (const [look, leave] of [[{ width: 390 }, true], [{ width: 1280, zh: true, dark: true }, true], [{ width: 390 }, false]] as [Look, boolean][]) {
      const zh = !!look.zh, tag = `${zh ? "zh-1280-dark" : "en-390"}${leave ? "" : "-no-leave"}`, page = await open(here, look, "#/settings/connections", { leave });
      try {
        await page.getByTestId("connection-host").waitFor();
        await page.getByTestId("native-hosts").waitFor();
        expect(await page.getByTestId("native-leave-row").count()).toBe(leave ? 1 : 0);
        if (leave) {
          const row = page.getByTestId("native-leave-row");
          expect(await text(row.locator(".setting-title"))).toBe(zh ? `断开与 ${name} 的连接` : `Leave ${name}`);
          expect(await text(row.locator(".setting-description"))).toBe(zh ? `你的对话和数据会继续保留在 ${name} 上。` : `Your chats and data stay on ${name}.`);
          expect(await text(page.getByTestId("native-leave"))).toBe(zh ? "断开连接…" : "Leave…");
          await row.scrollIntoViewIfNeeded();
          expect(await fits(page, '[data-testid="native-leave-row"]')).toBe(true);
          await shot(page, `wr53b-leave-row-${tag}`);
          await press(page, "native-leave", look);
          expect(await page.evaluate(() => (window as Window & { nativeCalls?: string[] }).nativeCalls)).toEqual(["leave"]);
        } else await shot(page, `wr53b-leave-row-${tag}`);
      } finally { await page.context().close(); }
    }
  } finally { await closeComputer(here); }
}, 120_000);

test("Combine WR-75 (decision 0085): the chat from while the Mac was asleep: its card (the messages, what else came, Open, Undo) and an Undo dialog saying the messages go for good, at 390 English light and 1280 Chinese dark", async () => {
  const device = await startPhone("phone-pages-away", { computer: "Percy's MacBook", machine: "mac", cause: "asleep", since: at(-2) }), here = await openComputer();
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    // The away chat (a message and its reply), a memory and a reminder its agent made.
    const chat = (await read<{ id: number }>(device, "/api/conversations", "POST", {})).id;
    await read(device, `/api/conversations/${chat}`, "PATCH", { title: "While your Mac was asleep · Dec 8" });
    await say(device, chat, "What should I cook tonight?");
    await setMemory(device, "# Memory\n\n- Likes spicy food\n");
    await send(device, "/api/todos", "POST", { title: "Buy tomatoes", dueAt: at(5), timeZone: zone }, { "idempotency-key": "tomatoes" });
    const run = await combine(device, here), conversation = run.receipt.away.conversation as number;
    // The page calls this computer as its pill does: a Mac by its platform.
    const mac = process.platform === "darwin";
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/main");
      try {
        const card = page.getByTestId("combine-card");
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(page.getByTestId("combine-card-away"))).toBe(zh ? `已加入${mac ? " Mac " : "电脑"}睡眠期间的 2 条消息。`
          : `2 messages from while your ${mac ? "Mac" : "computer"} was asleep were added.`);
        expect(await text(page.getByTestId("combine-card-added"))).toBe(zh ? "还添加了 1 个提醒。" : "Also added 1 reminder.");
        expect(await page.getByTestId("combine-card-review").count()).toBe(1);
        // Nothing about passwords or sign-ins, or what stayed: the chat never had any.
        expect(await page.locator('[data-testid="combine-card-not-moved"], [data-testid="combine-card-kept"]').count()).toBe(0);
        expect(await page.getByTestId("combine-card-open").getAttribute("href")).toBe(`#/c/${conversation}`);
        expect(await text(page.getByTestId("combine-card-undo"))).toBe(zh ? `撤销（${day(run.receipt.undoUntil, true)}前有效）` : `Undo (until ${day(run.receipt.undoUntil, false)})`);
        expect(await fits(page, '[data-testid="combine-card"]')).toBe(true);
        await shot(page, `wr75-away-card-${tag}`);
        await press(page, "combine-card-undo", look);
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        expect(await text(dialog)).toContain(zh ? `撤销会永久删除这些消息：它们现在只保存在${mac ? " Mac " : "电脑"}上。`
          : `Undo removes these messages for good: they're only on your ${mac ? "Mac" : "computer"} now.`);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `wr75-away-undo-${tag}`);
        await press(page, "dialog-cancel", look);
        await page.waitForFunction(() => !document.querySelector('[data-testid="combine-undo-dialog"][open]'));
        // Open goes to the chat.
        await press(page, "combine-card-open", look);
        await page.waitForFunction(id => location.hash === `#/c/${id}`, conversation);
      } finally { await page.context().close(); }
    }
    // Out of reach rather than asleep: the card says so; Undo from Data controls says the messages go for good too.
    const other = await startPhone("phone-pages-away-2", { computer: "Percy's MacBook", machine: "mac", cause: "away", since: at(-1) });
    try {
      const chat2 = (await read<{ id: number }>(other, "/api/conversations", "POST", {})).id;
      await read(other, `/api/conversations/${chat2}`, "PATCH", { title: "While Percy's MacBook was away · Dec 8" });
      await say(other, chat2, "Is the store open late?");
      const second = (await combine(other, here)).started.import;
      const look = { width: 390 } as Look, page = await open(here, look, "#/main");
      try {
        const card = page.locator(`[data-testid="combine-card"][data-import="${second}"]`);
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(card.getByTestId("combine-card-away"))).toBe(`2 messages from while your ${mac ? "Mac" : "computer"} couldn't be reached were added.`);
        await shot(page, "wr75-away-card-unreachable-en-390");
        await go(page, "#/settings/data");
        await press(page, "muse-data-combined", look);
        await press(page, `combined-undo-${second}`, look);
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        expect(await text(dialog)).toContain(`Undo removes these messages for good: they're only on your ${mac ? "Mac" : "computer"} now.`);
        await press(page, "dialog-cancel", look);
      } finally { await page.context().close(); }
    } finally { other.child.kill(); await other.child.exited; }
  } finally { device.child.kill(); await device.child.exited; await closeComputer(here); }
}, 180_000);

test("Merge by difference OA-01/OA-02/OA-03 (decision 0105, step 4, 4a): a device's own agent merged back by difference: the card says only what changed since its last merge, and a merge with nothing new makes none; Undo, from the card and Data controls, lists the change it takes back and what stays; Data controls says what it updated; a line declined before isn't suggested again; at 390 English light and 1280 Chinese dark", async () => {
  let here = await openComputer(undefined, differenceGates);
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    const sail = { title: "Learn to sail", outcome: "Sail solo" };
    const first = await mergeBack(here, ownManifest([own.memory("Likes tea"), own.memory("Walks to work"), own.goal("g1", sail), own.todo("t1", { title: "Buy milk" }),
      own.todo("t2", { title: "Call mum" })]));
    // That merge two days earlier (as the computer keeps it), so the next card says its date.
    const firstAt = first.receipt.committedAt - 2 * 86_400_000;
    await closeComputer(here);
    const path = (await combinePaths(here.data)).imports, stored = JSON.parse(await readFile(path, "utf8"));
    stored.imports[first.started.import].committedAt = firstAt;
    await writeFile(path, JSON.stringify(stored));
    here = await openComputer(here.data, differenceGates);
    const todoHere = async (title: string) => (await read<{ todos: { id: string; title: string; revision: number }[] }>(here, "/api/todos")).todos.find(todo => todo.title === title)!;
    // Here since: "Likes tea" declined, "Call mum" deleted.
    const tea = (await read<{ candidates: { id: string; revision: number; data: { text?: string } }[] }>(here, "/api/review")).candidates.find(candidate => candidate.data.text === "Likes tea")!;
    await read(here, `/api/review/${tea.id}/reject`, "POST", { expectedRevision: tea.revision });
    const mum = await todoHere("Call mum");
    await read(here, `/api/todos/${mum.id}`, "DELETE", { expectedRevision: mum.revision });
    // On the device since: a goal and a memory line added, the goal renamed, a note on a to-do, "Call mum" changed.
    const manifest = ownManifest([own.memory("Likes tea"), own.memory("Walks to work"), own.memory("Is learning Italian"), own.goal("g1", { ...sail, title: "Learn to sail a dinghy" }),
      own.todo("t1", { title: "Buy milk", notes: "Oat, not dairy" }), own.todo("t2", { title: "Call mum on Sunday" }), own.goal("g2", { title: "Read more", outcome: "A book a month" })]);
    const second = await mergeBack(here, manifest);
    // A third, the same day, with one more memory line: its card says the second's time. Then nothing new: no import, so no fourth card.
    const latest = ownManifest([...manifest.items, own.memory("Is learning Spanish")]);
    const third = await mergeBack(here, latest);
    await nothingNew(here, latest);
    // The to-do's note changed here since, so Undo leaves it.
    const milk = await todoHere("Buy milk");
    await read(here, `/api/todos/${milk.id}`, "PATCH", { expectedRevision: milk.revision, notes: "Oat or soy" });
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/main");
      try {
        // OA-01: the card says only what changed since the device's last merge here.
        const card = page.locator(`[data-testid="combine-card"][data-import="${second.started.import}"]`);
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await page.locator('[data-testid="combine-card"]').count()).toBe(3);
        expect(await text(card.getByTestId("combine-card-since"))).toBe(zh ? `${await dayHere(page, firstAt, true)}以来的变化。`
          : `Changes since ${await dayHere(page, firstAt, false)}.`);
        const thirdCard = page.locator(`[data-testid="combine-card"][data-import="${third.started.import}"]`);
        expect(await text(thirdCard.getByTestId("combine-card-since"))).toBe(await sinceLine(page, second.receipt.committedAt, third.receipt.committedAt, zh));
        expect(await text(thirdCard.getByTestId("combine-card-review").locator("span"))).toBe(zh ? "1 条记忆需要确认" : "1 memory to review");
        expect(await thirdCard.getByTestId("combine-card-added").count()).toBe(0);
        expect(await text(card.getByTestId("combine-card-added"))).toBe(zh ? "已添加 1 个目标。" : "Added 1 goal.");
        expect(await text(card.getByTestId("combine-card-updated"))).toBe(zh ? "已更新 1 个目标和 1 个待办。" : "Updated 1 goal and 1 to-do.");
        expect(await text(card.getByTestId("combine-card-review").locator("span"))).toBe(zh ? "1 条记忆需要确认" : "1 memory to review");
        expect((await card.getByTestId("combine-card-not-moved").locator("li").allInnerTexts()).map(plain)).toEqual(zh
          ? [`在这里删除了、但在 ${deviceName} 上改过的 1 项`] : [`1 thing deleted here but changed on ${deviceName}`]);
        // The device's first merge: no "since", nothing about what was here already, and the lines every first combine has.
        const firstCard = page.locator(`[data-testid="combine-card"][data-import="${first.started.import}"]`);
        expect(await firstCard.getByTestId("combine-card-since").count()).toBe(0);
        expect(await text(firstCard.getByTestId("combine-card-added"))).toBe(zh ? "已添加 1 个目标和 2 个待办。" : "Added 1 goal and 2 to-dos.");
        expect((await firstCard.getByTestId("combine-card-not-moved").locator("li").allInnerTexts()).map(plain)).toEqual(zh
          ? ["密码、验证码、银行卡信息和通行密钥始终不会移动"] : ["Passwords, codes, card details and passkeys never move"]);
        expect(await fits(page, `[data-testid="combine-card"][data-import="${second.started.import}"]`)).toBe(true);
        await shot(page, `oa01-card-${tag}`);

        // OA-02: Undo from the card lists the suggestion and the goal it added and the change it made; the to-do changed here since stays. Cancelled here.
        const removes = zh ? "1 条还在等你确认的建议、1 个目标和对 1 个目标的修改" : "1 suggestion still waiting, 1 goal and the changes to 1 goal";
        const undo = card.getByTestId("combine-card-undo");
        if (look.width < 600) await undo.tap(); else await undo.click();
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        expect(await text(page.getByTestId("combine-undo-removes"))).toBe(removes);
        expect(await texts(page, '[data-testid="combine-undo-stays"] li')).toEqual([zh ? "Buy milk\n改过" : "Buy milk\nedited"]);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `oa02-undo-${tag}`);
        await press(page, "dialog-cancel", look);
        await dialog.waitFor({ state: "detached" });
        // Data controls: what came by difference, its updates after what it added; Undo from the row lists the same.
        await go(page, "#/settings/data");
        await press(page, "muse-data-combined", look);
        const row = page.getByTestId(`combined-${second.started.import}`);
        await row.waitFor();
        expect(await text(row.locator(".setting-description").first())).toBe(zh
          ? `${await dayAndTime(page, second.receipt.committedAt, true)} · 1 个目标和 1 条记忆需要确认 · 已更新 1 个目标和 1 个待办`
          : `${await dayAndTime(page, second.receipt.committedAt, false)} · 1 goal and 1 memory to review · 1 goal and 1 to-do updated`);
        expect(await text(page.getByTestId(`combined-${third.started.import}`).locator(".setting-description").first()))
          .toBe(`${await dayAndTime(page, third.receipt.committedAt, zh)} · ${zh ? "1 条记忆需要确认" : "1 memory to review"}`);
        expect(await text(page.getByTestId(`combined-${first.started.import}`).locator(".setting-description").first()))
          .toBe(`${await dayAndTime(page, firstAt, zh)} · ${zh ? "1 个目标、2 个待办和 2 条记忆需要确认" : "1 goal, 2 to-dos and 2 memories to review"}`);
        expect(await page.locator('[data-testid^="combined-"][data-state]').count()).toBe(3);
        await shot(page, `oa02-data-controls-${tag}`);
        await press(page, `combined-undo-${second.started.import}`, look);
        await dialog.waitFor();
        expect(await text(page.getByTestId("combine-undo-removes"))).toBe(removes);
        await press(page, "dialog-cancel", look);
        await dialog.waitFor({ state: "detached" });

        // OA-03: Suggested changes has the line it brought and the one still waiting from the first merge, From the device; the line declined isn't back.
        await go(page, "#/memory/suggestions");
        await page.getByTestId("review-accept-all").waitFor();
        expect((await page.locator("[data-review] .row-name").allInnerTexts()).sort()).toEqual(["Is learning Italian", "Is learning Spanish", "Walks to work"]);
        for (const candidate of await waiting(here)) expect(await text(page.getByTestId(`review-reason-${candidate.id}`))).toBe(zh ? `来自 ${deviceName}` : `From ${deviceName}`);
        await shot(page, `oa03-suggestions-${tag}`);
        // The goal it added says where it came from, as any combine's does.
        await go(page, "#/goals");
        const reading = await goalID("Read more", here);
        await page.getByTestId(`goal-from-${reading}`).waitFor();
        expect(await text(page.getByTestId(`goal-from-${reading}`))).toBe(zh ? "来自 iPhone" : "From iPhone");
        await shot(page, `oa03-goals-${tag}`);
      } finally { await page.context().close(); }
    }
    // The card the other way round: 1280 in English light, 390 in Chinese dark.
    for (const look of [{ width: 1280 }, { width: 390, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, page = await open(here, look, "#/main");
      try {
        const card = page.locator(`[data-testid="combine-card"][data-import="${second.started.import}"]`);
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(card.getByTestId("combine-card-since"))).toBe(zh ? `${await dayHere(page, firstAt, true)}以来的变化。`
          : `Changes since ${await dayHere(page, firstAt, false)}.`);
        expect(await text(card.getByTestId("combine-card-updated"))).toBe(zh ? "已更新 1 个目标和 1 个待办。" : "Updated 1 goal and 1 to-do.");
        expect(await text(page.locator(`[data-testid="combine-card"][data-import="${third.started.import}"]`).getByTestId("combine-card-since")))
          .toBe(await sinceLine(page, second.receipt.committedAt, third.receipt.committedAt, zh));
        expect(await fits(page, `[data-testid="combine-card"][data-import="${second.started.import}"]`)).toBe(true);
        await shot(page, `oa01-card-${zh ? "zh-390-dark" : "en-1280"}`);
      } finally { await page.context().close(); }
    }
  } finally {
    await closeComputer(here);
    delete process.env.OPENOX_COMBINE_DIFFERENCE;
  }
}, 180_000);

test("Merge by difference OA-05 (decision 0105, step 4, 4b): a device's chats merged back by difference: the card says the new messages it brought into chats here, the branch (with Open) and the chat that came back, and nothing about what was here already; the Undo dialog lists the new messages it takes back and the chat continued here since; Data controls says what came; the chat it added to and the branch say From iPhone; a page showing a chat an Undo forks goes to the fork; at 390 English light and 1280 Chinese dark", async () => {
  const here = await openComputer(undefined, differenceGates), device = await startPhone("phone-pages-own");
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    const ids: Record<string, number> = {};
    for (const title of ["Trip plan", "Notes", "Packing list", "Budget"]) {
      ids[title] = (await read<{ id: number }>(device, "/api/conversations", "POST", {})).id;
      await say(device, ids[title]!, `About the ${title.toLowerCase()}`);
      await read(device, `/api/conversations/${ids[title]}`, "PATCH", { title });
    }
    const first = await phoneMerge(device, here);
    const chatHere = async (title: string) => (await chats(here)).find(chat => chat.title === title)?.id as number;
    const trip = await chatHere("Trip plan"), notes = await chatHere("Notes"), budget = await chatHere("Budget");
    // Here since: Notes went on, and Packing list was deleted. On the device since: each of the four went on. Then Budget goes on here too.
    await say(here, notes, "Here too");
    await read(here, `/api/conversations/${await chatHere("Packing list")}`, "DELETE");
    for (const id of Object.values(ids)) await say(device, id, "One more thing");
    const second = await phoneMerge(device, here);
    await say(here, budget, "Continued here");
    const branchTitle = `Notes (from ${deviceName})`, branch = await chatHere(branchTitle), back = await chatHere("Packing list");
    expect(second.receipt.difference.chats).toEqual({ messages: 4, chats: 2, branches: [{ title: "Notes", branch: branchTitle, conversation: branch }],
      back: [{ title: "Packing list", conversation: back }] });
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/main");
      try {
        const card = page.locator(`[data-testid="combine-card"][data-import="${second.started.import}"]`);
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(card.getByTestId("combine-card-since"))).toBe(await sinceLine(page, first.receipt.committedAt, second.receipt.committedAt, zh));
        expect(await card.locator('[data-testid="combine-card-added"], [data-testid="combine-card-updated"]').count()).toBe(0);
        expect(await text(card.getByTestId("combine-card-messages"))).toBe(zh ? "已把 4 条新消息加进 2 个对话。" : "Brought 4 new messages into 2 chats.");
        expect(await text(card.getByTestId("combine-card-branch").locator("span"))).toBe(zh
          ? `“Notes”在这里和 ${deviceName} 上都接着聊了，所以 iPhone 上的新消息放进了分支“${branchTitle}”。`
          : `“Notes” went on both here and on ${deviceName}, so the iPhone's new messages are in a branch: “${branchTitle}”.`);
        const open_ = card.getByTestId("combine-card-branch-open");
        expect([await text(open_), await open_.getAttribute("href")]).toEqual([zh ? "打开" : "Open", `#/c/${branch}`]);
        expect(await text(card.getByTestId("combine-card-back"))).toBe(zh ? `“Packing list”在这里删掉了，但 ${deviceName} 上还在接着聊，所以又放回来了。`
          : `“Packing list” was deleted here but continued on ${deviceName}, so it's back.`);
        // Each summary line is drawn alike, the branch's beside its Open too.
        const line = (id: string) => `[data-testid="combine-card"][data-import="${second.started.import}"] [data-testid="${id}"]`;
        const looks = await Promise.all([line("combine-card-since"), line("combine-card-messages"), `${line("combine-card-branch")} span`, line("combine-card-back")]
          .map(selector => drawn(page, selector)));
        expect(looks).toEqual(looks.map(() => looks[0]));
        expect(await fits(page, `[data-testid="combine-card"][data-import="${second.started.import}"]`)).toBe(true);
        await shot(page, `oa05-card-${tag}`);

        // Undo from the card: the branch, the chat that came back and the new messages in Trip plan go; Budget, continued here since, stays. Cancelled here.
        const undo = card.getByTestId("combine-card-undo");
        if (look.width < 600) await undo.tap(); else await undo.click();
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        expect(await text(page.getByTestId("combine-undo-removes"))).toBe(zh ? "2 个对话和“Trip plan”中的 2 条新消息" : "2 chats and 2 new messages in “Trip plan”");
        expect(await texts(page, '[data-testid="combine-undo-stays"] li')).toEqual([zh ? "Budget\n之后在这里接着聊过" : "Budget\ncontinued here since"]);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `oa05-undo-${tag}`);
        await press(page, "dialog-cancel", look);
        await dialog.waitFor({ state: "detached" });

        // The chat it added to and the branch say where they came from.
        await sidebar(page, look);
        for (const title of ["Trip plan", branchTitle]) {
          await sideRow(page, title).waitFor();
          expect(await text(sideRow(page, title).locator(".chat-from"))).toBe(zh ? "来自 iPhone" : "From iPhone");
        }
        await shot(page, `oa05-sidebar-${tag}`);

        // Data controls: what came by difference.
        await go(page, "#/settings/data");
        await press(page, "muse-data-combined", look);
        const row = page.getByTestId(`combined-${second.started.import}`);
        await row.waitFor();
        expect(await text(row.locator(".setting-description").first())).toBe(`${await dayAndTime(page, second.receipt.committedAt, zh)} · ${zh
          ? "2 个对话中的 4 条新消息" : "4 new messages in 2 chats"}`);
        await shot(page, `oa05-data-controls-${tag}`);
      } finally { await page.context().close(); }
    }
    // A page showing Trip plan as the merge is undone goes to the fork that takes its place.
    const page = await open(here, { width: 1280 }, `#/c/${trip}`);
    try {
      await page.getByTestId("transcript").getByText("One more thing").first().waitFor();
      expect(await read<any>(here, `/api/combine/imports/${second.started.import}/undo`, "POST", { confirm: true })).toMatchObject({ state: "undone" });
      const fork = (await read<{ conversation: number }>(here, `/api/combine/forks/${trip}`)).conversation;
      await page.waitForFunction(id => location.hash === `#/c/${id}`, fork);
      await page.waitForFunction(() => { const text = document.querySelector('[data-testid="transcript"]')?.textContent ?? "";
        return text.includes("About the trip plan") && !text.includes("One more thing"); });
    } finally { await page.context().close(); }
  } finally {
    device.child.kill();
    await device.child.exited;
    await closeComputer(here);
    delete process.env.OPENOX_COMBINE_DIFFERENCE;
  }
}, 240_000);

test("Merge by difference OA-06 (decision 0105, step 4, 4c): a skill merged back by difference: the card says “Updated 1 skill.” and nothing about what was here already; the Undo dialog lists what comes back as it was, “the earlier steps of …”, and nothing to remove; Data controls says “1 skill updated”; while a run uses the skill, the dialog keeps it under Stays, “in use right now”, and says nothing goes; at 390 English light and 1280 Chinese dark", async () => {
  const here = await openComputer(undefined, differenceGates), device = await startPhone("phone-pages-skills");
  try {
    await say(here, (await read<{ id: number }>(here, "/api/conversations/main", "POST", {})).id, "Hello from the Mac");
    await makeSkill(device, "packing", "Use when packing for a trip.", "Lay out clothes.");
    const first = await phoneMerge(device, here);
    // On the phone since: the skill's steps. Here: unchanged, so it's updated.
    const skill = await read<{ description: string; revision: string }>(device, "/api/skills/packing");
    await read(device, "/api/skills/packing", "PUT", { description: skill.description, instructions: "Lay out clothes. Roll them.", revision: skill.revision });
    const second = await phoneMerge(device, here);
    expect([second.manifest.merges, second.receipt.difference.updated]).toEqual([["memory", "goals", "todos", "chats", "skills", "identity"],
      { goals: 0, todos: 0, skills: 1 }]);
    let using: number | undefined;
    for (const look of [{ width: 390 }, { width: 1280, zh: true, dark: true }] as Look[]) {
      const zh = !!look.zh, tag = zh ? "zh-1280-dark" : "en-390", page = await open(here, look, "#/main");
      try {
        const card = page.locator(`[data-testid="combine-card"][data-import="${second.started.import}"]`);
        await card.waitFor();
        await card.scrollIntoViewIfNeeded();
        expect(await text(card.getByTestId("combine-card-since"))).toBe(await sinceLine(page, first.receipt.committedAt, second.receipt.committedAt, zh));
        expect(await text(card.getByTestId("combine-card-updated"))).toBe(zh ? "已更新 1 个技能。" : "Updated 1 skill.");
        expect(await card.locator('[data-testid="combine-card-added"], [data-testid="combine-card-not-moved"]').count()).toBe(0);
        expect(await fits(page, `[data-testid="combine-card"][data-import="${second.started.import}"]`)).toBe(true);
        await shot(page, `oa06-card-${tag}`);
        // Undo from the card: what comes back as it was, and nothing to remove. Cancelled here.
        const undo = card.getByTestId("combine-card-undo");
        if (look.width < 600) await undo.tap(); else await undo.click();
        const dialog = page.getByTestId("combine-undo-dialog");
        await dialog.waitFor();
        expect(await text(page.getByTestId("combine-undo-restores"))).toBe(zh ? "“packing”之前的步骤" : "The earlier steps of “packing”");
        expect(await page.getByTestId("combine-undo-removes").count()).toBe(0);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `oa06-undo-${tag}`);
        await press(page, "dialog-cancel", look);
        await dialog.waitFor({ state: "detached" });
        // Data controls: what came by difference.
        await go(page, "#/settings/data");
        await press(page, "muse-data-combined", look);
        const row = page.getByTestId(`combined-${second.started.import}`);
        await row.waitFor();
        expect(await text(row.locator(".setting-description").first())).toBe(`${await dayAndTime(page, second.receipt.committedAt, zh)} · ${zh
          ? "已更新 1 个技能" : "1 skill updated"}`);
        await shot(page, `oa06-data-controls-${tag}`);
        // While a run uses the skill (the person asked for /packing and it's still working), the Undo leaves it: listed under Stays, in use right now.
        using ??= (await read<{ id: number }>(here, "/api/conversations", "POST", {})).id;
        await read(here, `/api/conversations/${using}/messages`, "POST", { text: "Take your time", skill: "packing", attachments: [] }, 202);
        await go(page, "#/main");
        const again = page.locator(`[data-testid="combine-card"][data-import="${second.started.import}"]`);
        await again.waitFor();
        await again.scrollIntoViewIfNeeded();
        const undoAgain = again.getByTestId("combine-card-undo");
        if (look.width < 600) await undoAgain.tap(); else await undoAgain.click();
        await page.getByTestId("combine-undo-dialog").waitFor();
        expect([await text(page.getByTestId("combine-undo-removes")), await texts(page, ".combine-undo-heading"),
          await texts(page, '[data-testid="combine-undo-stays"] li')]).toEqual(zh ? ["没有。", ["将移除", "会保留"], ["packing\n正在使用"]]
          : ["Nothing.", ["Will be removed", "Stays"], ["packing\nin use right now"]]);
        expect(await page.getByTestId("combine-undo-restores").count()).toBe(0);
        expect(await fits(page, '[data-testid="combine-undo-dialog"] form')).toBe(true);
        await shot(page, `oa06-undo-in-use-${tag}`);
        await press(page, "dialog-cancel", look);
        await page.getByTestId("combine-undo-dialog").waitFor({ state: "detached" });
        answer();
        await until(() => read<{ busy: boolean }>(here, `/api/conversations/${using}`), view => !view.busy);
      } finally { await page.context().close(); }
    }
  } finally {
    answer();
    device.child.kill();
    await device.child.exited;
    await closeComputer(here);
    delete process.env.OPENOX_COMBINE_DIFFERENCE;
  }
}, 240_000);

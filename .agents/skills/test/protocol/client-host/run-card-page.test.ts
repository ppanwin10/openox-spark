import { expect, test } from "bun:test";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { newChat, useModel, working } from "./fixtures/held-model";
import { CommandLog } from "../../../../../apps/linux/src/command-log";

// Decision 0103 (RN-P1–RN-P3): the Run card below the chat's header and its sheet, on the Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark). The Host's own
// record of commands is driven directly, with a clock the test moves on, so that minutes pass without waiting; the real runner is proved in run-card.test.ts.
const on = { OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1" };
const minute = 60_000;
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
const chip = (page: Page) => page.getByTestId("run-card-chip");
const said = async (page: Page, text: string) => { await chip(page).filter({ hasText: text }).waitFor({ timeout: 15_000 }); return (await chip(page).innerText()).trim(); };
/** Everything in the card and the sheet is inside the screen. */
const fits = (page: Page) => page.evaluate(() => {
  const inside = [...document.querySelectorAll<HTMLElement>("[data-testid=run-card], [data-testid=run-card] *, dialog.run-sheet[open], dialog.run-sheet[open] *")]
    .filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5 && !element.closest("pre"));
  return document.documentElement.scrollWidth <= innerWidth && inside.length === 0;
});

/** A Host whose record of commands runs on a clock the test sets; the page reads the Host's own time from each answer. The chat is working (its request is held), as it is while commands run. */
async function world(f: Fixture) {
  const model = await useModel(f);
  const clock = { at: Date.now() };
  const log = new CommandLog(chat => f.host.emit({ type: "commands", conversationId: chat }), () => clock.at);
  f.host.commands = log;
  const chat = await working(f, model);
  const tell = () => f.host.emit({ type: "commands", conversationId: chat });
  return { chat, clock, log, model, tell, ask: (command: string, purpose = "Run the tests", more: { inside?: string } = {}) => log.ask(chat, "request-1", { purpose, folder: "Project", ...more, command } as Parameters<typeof log.ask>[2]) };
}
const finish = { exitCode: 0, durationMs: 0, truncated: false };

test("RN-P1 the card through waiting, queued, running, quiet, done, failed, stopped and timed out, the sheet with the command and its output, Copy, Stop, and the card leaving (Mac 1280, English light)", async () => {
  await fixture(async f => {
    const { chat, clock, log, model, tell, ask } = await world(f);
    const page = await open(f, f.mac, 1280, chat);
    await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
    const card = page.getByTestId("run-card");
    expect(await card.isVisible()).toBe(false);

    const first = ask("npm test", "Run the tests", { inside: "app" });
    await card.waitFor({ state: "visible" });
    expect(await page.getByTestId("run-card-title").innerText()).toBe("Coding · Project");
    expect(await said(page, "Waiting for you")).toBe("Waiting for you");
    expect(await page.getByTestId("run-card-purpose").innerText()).toBe("Run the tests");
    expect(await page.getByTestId("run-card-stop").isVisible()).toBe(false);
    expect(await page.getByTestId("run-card-open").isVisible()).toBe(true);
    expect(await card.getAttribute("role")).toBe("status");
    await shot(page, "run-card-waiting-en-1280");

    first.queued();
    await said(page, "Waiting for a free place");
    expect(await page.getByTestId("run-card-stop").isVisible()).toBe(true);

    first.started();
    first.output(Buffer.from("PASS src/a.test.ts\n"));
    expect(await said(page, "Running")).toBe("Running");
    await shot(page, "run-card-running-en-1280");
    clock.at += 2 * minute;
    first.output(Buffer.from("PASS src/b.test.ts\n"));
    expect(await said(page, "Running · 2 min")).toBe("Running · 2 min");
    expect(await card.getAttribute("data-quiet")).toBeNull();
    // Four minutes with nothing printed is not yet worth saying; five is, minute by minute, and nothing is stopped by it.
    clock.at += 4 * minute;
    tell();
    expect(await said(page, "Running · 6 min")).toBe("Running · 6 min");
    expect(await card.getAttribute("data-quiet")).toBeNull();
    clock.at += minute;
    tell();
    expect(await said(page, "No output for 5 min")).toBe("No output for 5 min");
    expect(await card.getAttribute("data-quiet")).not.toBeNull();
    expect(await page.getByTestId("run-card-stop").isVisible()).toBe(true);
    clock.at += minute;
    tell();
    await said(page, "No output for 6 min");
    await shot(page, "run-card-quiet-en-1280");

    // The sheet: the command, where it runs, the state and time, and what it printed, kept current while it is open.
    await page.getByTestId("run-card-open").click();
    const sheet = page.getByTestId("run-sheet");
    await sheet.waitFor({ state: "visible" });
    expect(await sheet.locator("h2").innerText()).toBe("Commands");
    // Beside the chat as a side panel, with the card in the middle of what is left (it is not under the panel).
    await page.waitForFunction(() => document.querySelector("dialog.run-sheet")!.getAnimations().length === 0);
    const [cardBox, sheetBox] = await Promise.all([card.boundingBox(), sheet.boundingBox()]);
    expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(sheetBox!.x + 0.5);
    const entry = sheet.getByTestId("run-command");
    expect(await entry.getByTestId("run-command-purpose").innerText()).toBe("Run the tests");
    expect(await entry.getByTestId("run-command-where").innerText()).toBe("Project › app");
    expect(await entry.getByTestId("run-command-line").innerText()).toBe("npm test");
    expect(await entry.getByTestId("run-command-state").innerText()).toContain("No output for 6 min");
    expect(await entry.getByTestId("run-command-output").innerText()).toBe("PASS src/a.test.ts\nPASS src/b.test.ts\n");
    expect(await entry.getByTestId("run-command-cut").isVisible()).toBe(false);
    clock.at += minute;
    first.output(Buffer.from("PASS src/c.test.ts\n"));
    await page.waitForFunction(() => document.querySelector("[data-testid=run-command-output]")?.textContent?.includes("PASS src/c.test.ts"), null, { timeout: 15_000 });
    await shot(page, "run-card-sheet-running-en-1280");
    // The sheet follows the end of the output until the person scrolls up to read.
    for (let i = 0; i < 80; i++) first.output(Buffer.from(`line ${i} of a long build output that goes on\n`));
    await page.waitForFunction(() => { const out = document.querySelector<HTMLElement>("[data-testid=run-command-output]")!; return out.textContent!.includes("line 79") && out.scrollHeight - out.clientHeight - out.scrollTop <= 24; }, null, { timeout: 15_000 });
    await entry.getByTestId("run-command-output").evaluate(node => { node.scrollTop = 0; });
    first.output(Buffer.from("line 80 arrives while the person reads the top\n"));
    await page.waitForFunction(() => document.querySelector("[data-testid=run-command-output]")?.textContent?.includes("line 80"), null, { timeout: 15_000 });
    expect(await entry.getByTestId("run-command-output").evaluate(node => node.scrollTop)).toBeLessThan(40);
    // Copy puts what it printed on the clipboard.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await entry.getByTestId("run-command-copy").click();
    await entry.getByTestId("run-command-copy").and(page.locator("[data-copied]")).waitFor();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("PASS src/c.test.ts");
    expect(await unnamed(page, "[data-testid=run-sheet]")).toEqual([]);
    expect(await fits(page)).toBe(true);

    first.ended({ ...finish, exitCode: 0, durationMs: 9 * minute, output: "PASS src/a.test.ts\nPASS src/b.test.ts\nPASS src/c.test.ts\n" });
    await said(page, "Done");
    await page.getByTestId("run-command-state").filter({ hasText: "Done · 9 min" }).waitFor();
    // A second command: the card names the latest and counts them; a failed one says its exit code; output cut at its start says so; nothing printed says so.
    const second = ask("npm run build", "Build the app");
    second.started();
    second.ended({ ...finish, exitCode: 2, durationMs: 42_000, output: "", truncated: true });
    // The request still works: a failure is said quietly (decision 0112 §3); the sheet keeps the plain facts.
    await said(page, "Last command failed · exit 2");
    expect(await page.getByTestId("run-card-purpose").innerText()).toBe("Build the app");
    const built = page.getByTestId("run-command").nth(1);
    await built.getByTestId("run-command-state").filter({ hasText: "Failed · exit 2 · 42 s" }).waitFor();
    expect(await built.getByTestId("run-command-output").innerText()).toBe("Nothing printed.");
    expect(await built.getByTestId("run-command-cut").isVisible()).toBe(true);
    expect(await built.getByTestId("run-command-cut").innerText()).toBe("Earlier output was cut.");
    expect(await built.getByTestId("run-command-copy").isVisible()).toBe(false);
    await shot(page, "run-card-sheet-failed-en-1280");
    await page.getByTestId("run-sheet-close").click();
    await sheet.waitFor({ state: "detached" });

    const third = ask("sleep 600", "Wait");
    third.started();
    third.ended({ ...finish, exitCode: null, stopped: true, durationMs: 3_000, output: "" });
    await said(page, "Stopped · 3 commands");
    const fourth = ask("make all", "Make");
    fourth.started();
    fourth.ended({ ...finish, exitCode: null, timedOut: true, durationMs: 120_000, output: "slow\n" });
    await said(page, "Last command timed out");
    await shot(page, "run-card-timed-out-en-1280");

    // Stop on the card is the chat's own Stop.
    const fifth = ask("tail -f log", "Watch the log");
    fifth.started();
    await said(page, "Running · 5 commands");
    const stopping = page.waitForRequest(request => request.method() === "POST" && request.url().endsWith(`/api/conversations/${chat}/stop`));
    await page.getByTestId("run-card-stop").click();
    await stopping;

    // Two minutes after the request ends, with no command running, the card leaves; before that it stays.
    log.requestEnded(chat, "request-1");
    await said(page, "Stopped · 5 commands");
    clock.at += minute;
    tell();
    await Bun.sleep(1_500);
    expect(await card.isVisible()).toBe(true);
    clock.at += 61_000;
    tell();
    await card.waitFor({ state: "hidden", timeout: 15_000 });
    expect(await unnamed(page, "[data-testid=run-card]")).toEqual([]);

    // The next request in the chat, while it works and before it runs a command of its own, does not bring the last request's commands back.
    model.hold();
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "and then?" });
    await f.until(async () => f.json<any>(`/api/conversations/${chat}`), value => value.busy);
    await Bun.sleep(2_500);
    expect(await card.isVisible()).toBe(false);
    // Its own first command replaces them: the card shows that one alone.
    clock.at += minute;
    const next = log.ask(chat, "request-2", { purpose: "Check the result", folder: "Project", command: "git status" } as Parameters<typeof log.ask>[2]);
    await card.waitFor({ state: "visible", timeout: 15_000 });
    expect(await page.getByTestId("run-card-purpose").innerText()).toBe("Check the result");
    expect(await chip(page).innerText()).toBe("Waiting for you");
    // A card the person denies is not a command: nothing is left to show, and the card goes at once.
    next.dropped();
    await card.waitFor({ state: "hidden", timeout: 15_000 });
    model.release();
  }, on);
}, 240_000);

test("RN-P2 the same on a phone at 390 in Chinese and dark: native copy, the sheet as a bottom sheet, every control named, nothing wider than the screen", async () => {
  await fixture(async f => {
    const { chat, clock, log, tell, ask } = await world(f);
    const page = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
    const card = page.getByTestId("run-card");
    const first = ask("npm test", "运行测试", { inside: "app" });
    await card.waitFor({ state: "visible" });
    expect(await page.getByTestId("run-card-title").innerText()).toBe("写代码 · Project");
    expect(await said(page, "等你操作")).toBe("等你操作");
    expect(await page.getByTestId("run-card-open").innerText()).toBe("打开");
    first.started();
    first.output(Buffer.from("通过 a\n"));
    expect(await said(page, "运行中")).toBe("运行中");
    expect(await page.getByTestId("run-card-stop").innerText()).toBe("停止");
    clock.at += 3 * minute;
    first.output(Buffer.from("通过 b\n"));
    expect(await said(page, "运行中 · 3 分钟")).toBe("运行中 · 3 分钟");
    clock.at += 5 * minute;
    tell();
    expect(await said(page, "已 5 分钟没有输出")).toBe("已 5 分钟没有输出");
    expect(await fits(page)).toBe(true);
    await shot(page, "run-card-quiet-zh-dark-390");

    await page.getByTestId("run-card-open").click();
    const sheet = page.getByTestId("run-sheet");
    await sheet.waitFor({ state: "visible" });
    expect(await sheet.locator("h2").innerText()).toBe("命令");
    expect(await sheet.getByTestId("run-command-where").innerText()).toBe("Project › app");
    expect(await sheet.getByTestId("run-command-output").getAttribute("aria-label")).toBe("输出");
    expect(await sheet.getByTestId("run-command-copy").getAttribute("aria-label")).toBe("复制输出");
    expect(await sheet.getByTestId("run-sheet-close").getAttribute("aria-label")).toBe("关闭命令列表");
    // Below 700 points it is the kit's bottom sheet: at the bottom, as wide as the screen (once it has slid up).
    await page.waitForFunction(() => document.querySelector("dialog.run-sheet")!.getAnimations().length === 0);
    const box = await sheet.evaluate(node => { const rect = node.getBoundingClientRect(); return { bottom: Math.round(rect.bottom), width: Math.round(rect.width), kit: (node as HTMLElement).dataset.kit, height: Math.round(innerHeight), screen: Math.round(innerWidth) }; });
    expect(box).toMatchObject({ kit: "sheet", width: box.screen, bottom: box.height });
    expect(await unnamed(page, "[data-testid=run-sheet]")).toEqual([]);
    expect(await fits(page)).toBe(true);
    await shot(page, "run-card-sheet-zh-dark-390");
    first.ended({ ...finish, exitCode: 1, durationMs: 4 * minute, output: "通过 a\n通过 b\n失败 c\n" });
    await sheet.getByTestId("run-command-state").filter({ hasText: "失败 · 退出码 1 · 4 分钟" }).waitFor();
    await page.getByTestId("run-sheet-close").click();
    await sheet.waitFor({ state: "detached" });
    await said(page, "上一条命令失败 · 退出码 1");
    const second = ask("make", "构建");
    second.started();
    second.ended({ ...finish, exitCode: null, timedOut: true, durationMs: 120_000, output: "" });
    await said(page, "上一条命令已超时");
    const third = ask("sleep 9", "等一等");
    third.started();
    third.ended({ ...finish, exitCode: null, stopped: true, durationMs: 1_000, output: "" });
    await said(page, "已停止 · 3 条命令");
    expect(await fits(page)).toBe(true);
    expect(await unnamed(page, "[data-testid=run-card]")).toEqual([]);
    await shot(page, "run-card-stopped-zh-dark-390");
  }, on);
}, 240_000);

test("RN-P3 without the gate, no card is drawn and the commands are never asked for; where the Host refuses them (the relay) the card is absent and they are not asked for again", async () => {
  await fixture(async f => {
    const chat = await (async () => { await useModel(f); return newChat(f); })();
    const asked: string[] = [];
    const page = await open(f, f.mac, 1280, chat);
    page.on("request", request => { if (request.url().includes("/commands")) asked.push(request.url()); });
    await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
    await Bun.sleep(1_500);
    expect(await page.getByTestId("run-card").count()).toBe(0);
    expect(asked).toEqual([]);
    expect((await f.json<any>("/api/settings")).features).not.toHaveProperty("runCard");
  }, { ...on, OPENOX_RUN_CARD: "0" });
  await fixture(async f => {
    const { chat, ask, tell } = await world(f);
    const asked: number[] = [];
    const page = await open(f, f.mac, 1280, chat);
    await page.route("**/api/conversations/*/commands", route => { asked.push(1); return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "not_available_remotely" }) }); });
    await page.reload();
    await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
    await page.waitForFunction(() => true);
    const started = ask("npm test");
    started.started();
    tell();
    tell();
    await Bun.sleep(2_000);
    expect(await page.getByTestId("run-card").isVisible()).toBe(false);
    expect(asked).toHaveLength(1);
  }, on);
}, 240_000);

test("RN-P4 in a chat that does not exist yet (the Main chat on a Host that has none, or a new chat) the first message creates it, and the card is there for the commands of that first request", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    model.hold();
    const log = new CommandLog(chat => f.host.emit({ type: "commands", conversationId: chat }));
    f.host.commands = log;
    const page = await open(f, f.mac, 1280, 0);
    await page.goto(`${new URL(page.url()).origin}/#/main`);
    await page.getByTestId("composer-input").fill("build it");
    await page.getByTestId("send").click();
    const main = (await f.until(async () => f.json<any>("/api/conversations/main").catch(() => ({ id: null })), value => typeof value.id === "number")).id as number;
    await f.until(async () => f.json<any>(`/api/conversations/${main}`), value => value.busy);
    // Its first command: the card is drawn without the page being opened again.
    log.ask(main, "request-1", { purpose: "Build the app", folder: "Project", command: "make" } as Parameters<typeof log.ask>[2]);
    await page.getByTestId("run-card").waitFor({ state: "visible", timeout: 15_000 });
    expect(await page.getByTestId("run-card-title").innerText()).toBe("Coding · Project");
    expect(await page.getByTestId("run-card-chip").innerText()).toBe("Waiting for you");
    model.release();
  }, on);
}, 120_000);

test("RN-P5 with the Browser pill showing too (the agent has a page open) the card sits below it, and both of their buttons can be pressed", async () => {
  await fixture(async f => {
    const { chat, ask } = await world(f);
    const page = await open(f, f.mac, 1280, chat);
    await page.route("**/api/pages?conversation=*", route => route.fulfill({ json: { pages: [{ id: "page-1", owner: `browser:${chat}`, label: "Search", conversationId: chat, url: "https://example.com/", title: "Example" }] } }));
    await page.reload();
    await page.getByTestId("scroll-bottom").waitFor({ state: "attached" });
    const pill = page.getByTestId("browser-panel");
    await pill.waitFor({ state: "visible", timeout: 15_000 });
    ask("npm test", "Run the tests").started();
    const card = page.getByTestId("run-card");
    await card.waitFor({ state: "visible", timeout: 15_000 });
    const [pillBox, cardBox] = await Promise.all([pill.boundingBox(), card.boundingBox()]);
    expect(cardBox!.y).toBeGreaterThanOrEqual(pillBox!.y + pillBox!.height - 0.5);
    // What is under the middle of each button is the button: neither covers the other.
    for (const [owner, testID] of [["run-card", "run-card-stop"], ["run-card", "run-card-open"], ["browser-panel", "browser-panel-stop"]] as const) {
      const button = page.getByTestId(testID), box = (await button.boundingBox())!;
      expect([owner, testID, await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-testid]")?.getAttribute("data-testid"), { x: box.x + box.width / 2, y: box.y + box.height / 2 })])
        .toEqual([owner, testID, testID]);
    }
    await shot(page, "run-card-with-pill-en-1280");
  }, { ...on, OPENOX_BROWSER_JOBS: "1", OPENOX_AGENT_PRESENCE: "1" });
}, 240_000);

test("RN-P6 a command that failed while the request still works on is said quietly (\"Last command failed\", no red), and red \"Failed\" is for a request that ended on a failure; a later success says Done; Chinese native (decision 0112 section 3)", async () => {
  await fixture(async f => {
    const { chat, log, model, ask } = await world(f);
    const page = await open(f, f.phone, 390, chat, { touch: true });
    const card = page.getByTestId("run-card"), red = "rgb(196, 37, 27)";
    const colour = () => chip(page).evaluate(node => getComputedStyle(node).color);
    // The agent's own probe fails and the agent goes on: nothing about the job is lost.
    const probe = ask("git init", "Test git init");
    probe.started();
    probe.ended({ ...finish, exitCode: 1, durationMs: 40, output: "fatal: could not create the repository\n" });
    expect(await said(page, "Last command failed · exit 1")).toBe("Last command failed · exit 1");
    expect(await card.getAttribute("data-state")).toBe("continuing");
    expect(await colour()).not.toBe(red);
    // The quiet tone is the card's ordinary secondary text colour, the one the purpose line has.
    expect(await colour()).toBe(await page.getByTestId("run-card-purpose").evaluate(node => getComputedStyle(node).color));
    expect(await page.getByTestId("run-card-purpose").innerText()).toBe("Test git init");
    expect(await fits(page)).toBe(true);
    await shot(page, "run-card-last-failed-en-390");
    // Its next command succeeds: the card says Done.
    const next = ask("node test.js", "Run the test");
    next.started();
    next.ended({ ...finish, exitCode: 0, durationMs: 800, output: "PASS\n" });
    expect(await said(page, "Done · 2 commands")).toBe("Done · 2 commands");
    expect(await card.getAttribute("data-state")).toBe("done");
    // A command that fails and is the one the request ends on: red Failed, with how many commands there were.
    const last = ask("npm test", "Run the tests");
    last.started();
    last.ended({ ...finish, exitCode: 2, durationMs: 3_000, output: "1 failing\n" });
    await said(page, "Last command failed · exit 2");
    log.requestEnded(chat, "request-1");
    expect(await said(page, "Failed · exit 2 · 3 commands")).toBe("Failed · exit 2 · 3 commands");
    expect(await card.getAttribute("data-state")).toBe("failed");
    expect(await colour()).toBe(red);
    await shot(page, "run-card-failed-ended-en-390");
    // Chinese, dark: the same two words in the page's own language.
    const zh = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    expect(await said(zh, "失败 · 退出码 2")).toBe("失败 · 退出码 2 · 3 条命令");
    await shot(zh, "run-card-failed-ended-zh-dark-390");
    model.release();
  }, on);
}, 240_000);

// Decision 0113 (RN-P7, the counts): with the review card on, the bar says how many commands the request ran and the sheet says that it lists the last twenty; with it off, both are as they were.
const review = { ...on, OPENOX_RUN_CHANGES: "1", OPENOX_CHANGES_COMMITTED: "1", OPENOX_REVIEW_CARD: "1" };
const ran = (ask: (command: string, purpose?: string) => ReturnType<CommandLog["ask"]>, from: number, to: number) => {
  for (let i = from; i <= to; i++) { const command = ask(`echo ${i}`, `Step ${i}`); command.started(); command.ended({ ...finish, durationMs: 5, output: `${i}\n` }); }
};
const openSheet = async (page: Page) => {
  await page.getByTestId("run-card-open").click();
  const sheet = page.getByTestId("run-sheet");
  await sheet.waitFor({ state: "visible" });
  return sheet;
};
test("RN-P7 the bar says the request's number and the sheet says it lists the last twenty, with the review card on and off; Mac 1280 English light and phone 390 Chinese dark", async () => {
  await fixture(async f => {
    const { chat, log, model, ask } = await world(f);
    ran(ask, 1, 3);
    const page = await open(f, f.mac, 1280, chat);
    expect(await said(page, "3 commands")).toBe("Done · 3 commands");
    const sheet = await openSheet(page);
    const note = sheet.getByTestId("run-sheet-note");
    // Three commands are all the Host holds: nothing to say about the rest.
    expect(await sheet.getByTestId("run-command").count()).toBe(3);
    expect(await note.isVisible()).toBe(false);
    // Twenty more: twenty-three in all, and the Host holds the last twenty.
    ran(ask, 4, 23);
    expect(await said(page, "23 commands")).toBe("Done · 23 commands");
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=run-command]").length === 20, null, { timeout: 15_000 });
    expect(await note.isVisible()).toBe(true);
    expect(await note.innerText()).toBe("Showing the last 20 of 23 commands");
    // Clear of the first command's heading: the dialog's own rule for paragraphs must not take the margin away.
    expect(await note.evaluate(node => getComputedStyle(node).marginBottom)).toBe("16px");
    expect(await sheet.getByTestId("run-command-line").first().innerText()).toBe("echo 4");
    expect(await sheet.getByTestId("run-command-line").last().innerText()).toBe("echo 23");
    // The review card is made from the same number.
    expect(log.summary(chat, "request-1").total).toBe(23);
    await shot(page, "run-sheet-last-twenty-en-1280");
    model.release();
  }, review);
  // With the review card off the bar and the sheet are as they were: what the Host holds.
  await fixture(async f => {
    const { chat, model, ask } = await world(f);
    ran(ask, 1, 23);
    const page = await open(f, f.mac, 1280, chat);
    expect(await said(page, "commands")).toBe("Done · 20 commands");
    const sheet = await openSheet(page);
    expect(await sheet.getByTestId("run-command").count()).toBe(20);
    expect(await sheet.getByTestId("run-sheet-note").isVisible()).toBe(false);
    model.release();
  }, on);
  // A Host that does not say how many commands the request ran (an older one, answering a page that was already open): the bar says what the Host holds, and the sheet has no line.
  await fixture(async f => {
    const { chat, model, ask } = await world(f);
    ran(ask, 1, 23);
    const page = await open(f, f.mac, 1280, chat);
    await said(page, "23 commands");
    await page.route("**/api/conversations/*/commands", async route => {
      const body = await (await route.fetch()).json();
      delete body.total;
      await route.fulfill({ json: body });
    });
    ran(ask, 24, 24);
    expect(await said(page, "20 commands")).toBe("Done · 20 commands");
    const sheet = await openSheet(page);
    expect(await sheet.getByTestId("run-command").count()).toBe(20);
    expect(await sheet.getByTestId("run-sheet-note").isVisible()).toBe(false);
    model.release();
  }, review);
  // A phone in Chinese and dark: the same words in the page's own language, inside the screen.
  await fixture(async f => {
    const { chat, model, ask } = await world(f);
    ran(ask, 1, 23);
    const page = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
    expect(await said(page, "23 条命令")).toBe("已完成 · 23 条命令");
    const sheet = await openSheet(page);
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=run-command]").length === 20, null, { timeout: 15_000 });
    expect(await sheet.getByTestId("run-sheet-note").innerText()).toBe("共 23 条命令，这里是最近的 20 条");
    expect(await fits(page)).toBe(true);
    await shot(page, "run-sheet-last-twenty-zh-dark-390");
    model.release();
  }, review);
}, 240_000);

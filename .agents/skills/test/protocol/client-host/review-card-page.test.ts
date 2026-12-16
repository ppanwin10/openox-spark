import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Locator, Page, Route } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture } from "./fixtures/model-browser";
import { callTool, deepseekChat, lastUser, newChat, textOf, useModel, view, type Wire } from "./fixtures/held-model";
import { completions } from "./fixtures/provider-fakes";
import { capturePage, type CaptureStep } from "../../../../../apps/linux/src/vm/capture";
import { hashOf } from "../../../../../apps/linux/src/vm/capture-marks";

// Decision 0113 (RW-07 to RW-17 on the page; OPENOX_REVIEW_CARD, which needs OPENOX_CHANGES_COMMITTED): the review card a finished request leaves, its answers, and the sheet behind "Review changes", on the
// Mac browser at 1280 (English, light) and a paired phone at 390 (Chinese, dark). The agent's work is done in a real repository and the Host builds the card from what git says; the Host's record of
// commands is driven directly, as in changes-page.test.ts. What the Host decides (the card, the routes, the answers) is proved in review-card.test.ts.
const on = { OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_RUN_CHANGES: "1", OPENOX_CHANGES_COMMITTED: "1", OPENOX_REVIEW_CARD: "1" };
const mac = process.platform === "darwin" ? test : test.skip;
const gitEnv = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
const identity = ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"];

type Clock = { home: string; git(...args: string[]): Promise<string>; write(path: string, text: string): Promise<void> };
/** A home folder whose project holds a repository in a subfolder, `clock`, with one commit on main that has only a readme; `earlier` adds a branch of its own with a commit that no request of the chat made. */
async function homeWithClock(earlier = false): Promise<Clock> {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-review-page-")));
  const clock = join(home, "Project/clock");
  await mkdir(clock, { recursive: true });
  const git = async (...args: string[]) => {
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: clock, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  const write = async (path: string, text: string) => { await mkdir(join(clock, path, ".."), { recursive: true }); await writeFile(join(clock, path), text); };
  await git("init", "-q");
  await write("readme.md", "A time clock.\n");
  await git("add", "-A"); await git("commit", "-q", "-m", "first");
  if (earlier) {
    await git("checkout", "-q", "-b", "ox/clock");
    await write("plan.md", "Show the time.\nShow the date.\n");
    await git("add", "-A"); await git("commit", "-q", "-m", "Plan the clock");
  }
  return { home, git, write };
}
/** What the agent does in one request: a branch of its own (unless the repository already is on one), two commits, and one more edit that is not committed. */
async function clockWork(repo: Clock, own = true) {
  if (own) await repo.git("checkout", "-q", "-b", "ox/clock");
  await repo.write("clock.js", "line one\nline two\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Add the clock");
  await repo.write("test.js", "check one\nsay PASS\nexit\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Add the test");
  await repo.write("clock.js", "line one\nline two\nline three\n");
}
/** What the agent does in the next request: it commits the edit that was left, and one more line. */
async function moreWork(repo: Clock) {
  await repo.write("clock.js", "line one\nline two\nline three\nline four\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Show the seconds");
}
const cleanUp = async (home: string) => { await rm(home, { recursive: true, force: true }); if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); } };

type Card = { entry: number; quiet?: true; answer: null | { verdict: string; comment?: string; comments?: number }; commits: number; files: number; uncommitted: number };
const cardsOf = async (f: Fixture, chat: number): Promise<Card[]> => (await view(f, chat)).blocks.flatMap((block: any) => block.kind.items ?? []).flatMap((item: any) => item.reviewCard ? [item.reviewCard as Card] : []);
const userTexts = async (f: Fixture, chat: number) => (await view(f, chat)).blocks.flatMap((block: any) => block.kind.type === "userText" ? [block.kind.text as string] : []);

/** A Host with the folder shared and a chat with one answered message, and `request`: a request of the agent that ran a command in the project, did `work`, and ended; the card is tried for as it ends, as the Host does. */
async function world(f: Fixture) {
  const model = await useModel(f);
  expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
  const folderPath = (await f.json<{ folders: { id: string; path: string }[] }>("/api/folders")).folders.find(folder => folder.id === "Project")!.path;
  const chat = await newChat(f);
  await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Build me a time clock" });
  const answered = await f.until(() => view(f, chat), value => !value.busy && model.requests.length === 1 && value.blocks.some((block: any) => block.kind.type === "agentContent"));
  expect(answered.busy).toBe(false);
  const log = f.host.commands!, reader = f.host.folderChanges!;
  /** A request's command has begun and its work is not done: `finish` does the work and ends it, and the card is tried for as it ends, as the Host does. */
  const start = async (number: number) => {
    const id = `request-${number}`;
    const handle = log.ask(chat, id, { purpose: "Run the test", folder: "Project", folderId: "Project", folderPath, inside: "clock", command: "node test.js" });
    await reader.mark(chat, id, { id: "Project", place: folderPath, cwd: "clock" });
    handle.started();
    return async (work: () => Promise<void>, options: { outcome?: { outcome: string; stopped?: true }; exitCode?: number } = {}) => {
      await work();
      handle.ended({ exitCode: options.exitCode ?? 0, durationMs: 900, truncated: false, output: "PASS\n" });
      log.requestEnded(chat, id);
      await (f.host as unknown as { reviewCard(chat: number, outcome: { outcome: string; stopped?: true }, request: string): Promise<unknown> }).reviewCard(chat, options.outcome ?? { outcome: "completed" }, id);
    };
  };
  const request = async (number: number, work: () => Promise<void>, options: { outcome?: { outcome: string; stopped?: true }; exitCode?: number } = {}) => (await start(number))(work, options);
  return { chat, model, request, start, folderPath };
}
const open = (f: Fixture, cookie: string, width: number, chat: number, options: { language?: "en" | "zh"; dark?: boolean; touch?: boolean } = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
/** Everything in the card and the sheet is inside the screen. */
const fits = (page: Page) => page.evaluate(() => {
  const inside = [...document.querySelectorAll<HTMLElement>("[data-testid=review-card], [data-testid=review-card] *, dialog.changes-sheet[open], dialog.changes-sheet[open] *, dialog.picture-sheet[open], dialog.picture-sheet[open] *")]
    .filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5 && !element.closest("pre"));
  return document.documentElement.scrollWidth <= innerWidth && inside.length === 0;
});
const sheetReady = async (page: Page) => { await page.getByTestId("changes-sheet").waitFor({ state: "visible" }); await page.waitForFunction(() => document.querySelector("dialog.changes-sheet")!.getAnimations().length === 0); };
const rows = (page: Page, scope?: "committed" | "uncommitted") => page.locator(`[data-testid=change-row]${scope ? `[data-scope=${scope}]` : ""}`);
const paths = (page: Page, scope: "committed" | "uncommitted") => rows(page, scope).evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.path));
const times = /\d{1,2}:\d{2}/;
const toasts = (page: Page) => page.locator("body > .toasts .toast");
/** What a person reads: the words of an element once it is shown (innerText answers for an element that is hidden, too). */
const shown = async (locator: Locator) => { await locator.waitFor({ state: "visible", timeout: 10_000 }); return locator.innerText(); };

mac("RW-14 the card of a finished request says what changed, what is not committed and what ran, then asks; Mac 1280 English light and phone 390 Chinese dark, within the screen, every control named", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      const card = page.getByTestId("review-card");
      await card.waitFor({ state: "visible", timeout: 20_000 });
      expect(await card.getAttribute("data-state")).toBe("asking");
      expect(await page.getByTestId("review-card-title").innerText()).toBe("Ready to review · clock");
      expect(await page.getByTestId("review-card-branch").innerText()).toBe("On ox/clock");
      expect(await page.getByTestId("review-card-numbers").innerText()).toBe("2 commits · 2 files · +5 −0");
      expect(await page.getByTestId("review-card-left").innerText()).toBe("1 file not committed");
      expect(await page.getByTestId("review-card-ran").innerText()).toBe("Ran 1 command · all worked");
      expect(await page.getByTestId("review-card-last").innerText()).toBe("Last: Run the test · worked");
      expect(await card.getByRole("button").allInnerTexts()).toEqual(["Ran 1 command · all worked", "Review changes", "Approve", "Request changes", "Skip", "Add a comment", "Don't ask me to review"]);
      expect(await unnamed(page, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(page)).toBe(true);
      // The card is in the chat after what the agent said, and the Run card's own button is not the only way in: the card has its own.
      const [said, cardBox] = await Promise.all([page.getByText("Answer 1").first().boundingBox(), card.boundingBox()]);
      expect(cardBox!.y).toBeGreaterThan(said!.y);
      await shot(page, "review-card-asking-en-1280");
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      expect(await phone.getByTestId("review-card-title").innerText()).toBe("待审阅 · clock");
      expect(await phone.getByTestId("review-card-branch").innerText()).toBe("分支 ox/clock");
      expect(await phone.getByTestId("review-card-numbers").innerText()).toBe("2 次提交 · 2 个文件 · +5 −0");
      expect(await phone.getByTestId("review-card-left").innerText()).toBe("1 个文件还没提交");
      expect(await phone.getByTestId("review-card-ran").innerText()).toBe("运行了 1 条命令 · 全部成功");
      expect(await phone.getByTestId("review-card").getByRole("button").allInnerTexts()).toEqual(["运行了 1 条命令 · 全部成功", "查看更改", "通过", "要求修改", "跳过", "添加备注", "不再让我审阅"]);
      expect(await unnamed(phone, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(phone)).toBe(true);
      // What a thumb presses is at least 44 points tall.
      for (const id of ["review-card-ran", "review-card-open", "review-card-approve", "review-card-changes", "review-card-skip", "review-card-comment-toggle", "review-card-stop-asking"]) {
        expect([id, Math.round((await phone.getByTestId(id).boundingBox())!.height)].join(":")).toMatch(/:(4[4-9]|[5-9]\d)$/);
      }
      await shot(phone, "review-card-asking-zh-390-dark");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-04 on the page: a request that did not finish, one the person stopped, and one whose last command failed say so in their heading and in what ran; Mac 1280 English and phone 390 Chinese dark", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo), { outcome: { outcome: "failed" } });
      await request(2, () => moreWork(repo), { outcome: { outcome: "failed", stopped: true } });
      await request(3, async () => { await repo.write("clock.js", "line one\nline two\nline three\nline four\nline five\n"); await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Show the hours"); }, { exitCode: 3 });
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").nth(2).waitFor({ state: "visible", timeout: 20_000 });
      const cards = page.getByTestId("review-card");
      expect(await cards.evaluateAll(nodes => nodes.map(node => [(node as HTMLElement).dataset.outcome, (node as HTMLElement).dataset.state]))).toEqual([["failed", "asking"], ["stopped", "asking"], ["completed", "asking"]]);
      expect(await cards.getByTestId("review-card-title").allInnerTexts()).toEqual(["Didn't finish · clock", "Stopped · clock", "Ready to review · clock"]);
      // A request that did not finish can still be reviewed: what it did is there, and so are the answers.
      expect(await cards.first().getByRole("button").allInnerTexts()).toEqual(["Review changes", "Approve", "Request changes", "Skip", "Add a comment", "Don't ask me to review"]);
      expect(await cards.nth(2).getByTestId("review-card-ran").innerText()).toBe("Ran 1 command · 1 failed");
      expect(await cards.nth(2).getByTestId("review-card-last").innerText()).toBe("Last: Run the test · failed (exit 3)");
      // A last command that failed is said in red, as an ended failure is on the Run card; one that worked is quiet.
      const colour = (index: number) => cards.nth(index).getByTestId("review-card-last").evaluate(node => getComputedStyle(node).color);
      expect(await colour(2)).toBe("rgb(196, 37, 27)");
      expect(await colour(0)).not.toBe("rgb(196, 37, 27)");
      expect(await fits(page)).toBe(true);
      await cards.nth(1).scrollIntoViewIfNeeded();
      await shot(page, "review-card-outcomes-en-1280");
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card").nth(2).waitFor({ state: "visible", timeout: 20_000 });
      expect(await phone.getByTestId("review-card").getByTestId("review-card-title").allInnerTexts()).toEqual(["没有做完 · clock", "已停止 · clock", "待审阅 · clock"]);
      expect(await phone.getByTestId("review-card").nth(2).getByTestId("review-card-ran").innerText()).toBe("运行了 1 条命令 · 1 条失败");
      expect(await phone.getByTestId("review-card").nth(2).getByTestId("review-card-last").innerText()).toBe("最后一条：Run the test · 失败（退出码 3）");
      expect(await fits(phone)).toBe(true);
      await phone.getByTestId("review-card").nth(2).scrollIntoViewIfNeeded();
      await shot(phone, "review-card-outcomes-zh-390-dark");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

// Decision 0113 (RW-20, a failure on the way): a failure that came along the way is said so when the last command worked; one the request ended on, or a last command that was stopped, says "failed" as before.
mac("RW-20 the Ran line says a failure came along the way when the last command worked, and says plainly that commands failed when the request ended on one or was stopped; Mac 1280 English and phone 390 Chinese dark", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, folderPath } = await world(f);
      const log = f.host.commands!;
      /** More commands of the request, each ended as the test says: an exit code, or stopped by the person. */
      const more = (number: number, ends: ({ exitCode: number } | { stopped: true })[]) => {
        for (const end of ends) {
          const handle = log.ask(chat, `request-${number}`, { purpose: "Run the test", folder: "Project", folderId: "Project", folderPath, inside: "clock", command: "node test.js" });
          handle.started();
          handle.ended({ exitCode: "exitCode" in end ? end.exitCode : null, ...("stopped" in end ? { stopped: true } : {}), durationMs: 5, truncated: false, output: "" });
        }
      };
      const commit = async (text: string, message: string) => { await repo.write("clock.js", text); await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", message); };
      // Two commands fail and the last one works; two fail and the last one fails too; one fails and the last is stopped; nothing fails.
      await request(1, async () => { await clockWork(repo); more(1, [{ exitCode: 1 }, { exitCode: 2 }, { exitCode: 0 }]); });
      await request(2, async () => { await moreWork(repo); more(2, [{ exitCode: 1 }, { exitCode: 3 }]); });
      await request(3, async () => { await commit("line one\nline two\nline three\nline four\nline five\n", "Show the hours"); more(3, [{ exitCode: 1 }, { stopped: true }]); });
      await request(4, async () => { await commit("line one\nline two\nline three\nline four\nline five\nline six\n", "Show the days"); });
      const page = await open(f, f.mac, 1280, chat);
      const cards = page.getByTestId("review-card");
      await cards.nth(3).waitFor({ state: "visible", timeout: 20_000 });
      expect(await cards.getByTestId("review-card-ran").allInnerTexts()).toEqual(["Ran 4 commands · 2 failed along the way", "Ran 3 commands · 2 failed", "Ran 3 commands · 1 failed", "Ran 1 command · all worked"]);
      expect(await cards.first().getByTestId("review-card-last").innerText()).toBe("Last: Run the test · worked");
      // Red is for a request that ended on a failure: the last line of the second card only.
      const colour = (index: number) => cards.nth(index).getByTestId("review-card-last").evaluate(node => getComputedStyle(node).color);
      expect([await colour(0), await colour(2)]).not.toContain("rgb(196, 37, 27)");
      expect(await colour(1)).toBe("rgb(196, 37, 27)");
      expect(await fits(page)).toBe(true);
      await cards.first().scrollIntoViewIfNeeded();
      await shot(page, "review-card-failed-along-the-way-en-1280");
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card").nth(3).waitFor({ state: "visible", timeout: 20_000 });
      expect(await phone.getByTestId("review-card").getByTestId("review-card-ran").allInnerTexts()).toEqual(["运行了 4 条命令 · 中途失败 2 条", "运行了 3 条命令 · 2 条失败", "运行了 3 条命令 · 1 条失败", "运行了 1 条命令 · 全部成功"]);
      expect(await fits(phone)).toBe(true);
      await phone.getByTestId("review-card").first().scrollIntoViewIfNeeded();
      await shot(phone, "review-card-failed-along-the-way-zh-390-dark");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-08 RW-15 Approve keeps a note on the card, Skip keeps none, neither sends the agent anything, and both answers are there after a reload; each card is answered once", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, model } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      const first = page.getByTestId("review-card").first();
      await first.waitFor({ state: "visible", timeout: 20_000 });
      // Add a comment opens the box (the note says what Approve and Request changes do with it); Cancel is only for Request changes.
      await first.getByTestId("review-card-comment-toggle").click();
      expect(await first.getByTestId("review-card-comment").getAttribute("placeholder")).toBe("Add a comment (optional)");
      expect(await shown(first.getByTestId("review-card-comment-note"))).toBe("Approve keeps your note on this card. Request changes sends it to the agent.");
      expect(await first.getByTestId("review-card-comment-toggle").isVisible()).toBe(false);
      await first.getByTestId("review-card-comment").fill("Looks good, I will try it tonight.");
      await shot(page, "review-card-note-en-1280");
      await first.getByTestId("review-card-approve").click();
      await first.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await first.getAttribute("data-state")).toBe("approved");
      expect(await first.getByTestId("review-card-title").innerText()).toBe("Changes in clock");
      expect(await first.getByTestId("review-card-answer").innerText()).toMatch(new RegExp(`^Approved · ${times.source}`));
      expect(await first.getByTestId("review-card-said").innerText()).toBe("Looks good, I will try it tonight.");
      expect(await first.getByTestId("review-card-actions").count()).toBe(0);
      expect(await first.getByTestId("review-card-open").isVisible()).toBe(true);
      await shot(page, "review-card-approved-en-1280");
      // A second request in the same chat: its own card, which asks again; Skip answers it without a word.
      await request(2, () => moreWork(repo));
      const second = page.getByTestId("review-card").nth(1);
      await second.waitFor({ state: "visible", timeout: 20_000 });
      expect(await second.getAttribute("data-state")).toBe("asking");
      expect(await second.getByTestId("review-card-numbers").innerText()).toBe("1 commit · 1 file · +2 −0");
      await second.getByTestId("review-card-skip").click();
      await second.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await second.getAttribute("data-state")).toBe("skipped");
      expect(await second.getByTestId("review-card-answer").innerText()).toMatch(new RegExp(`^Skipped · ${times.source}`));
      expect(await second.getByTestId("review-card-said").count()).toBe(0);
      await shot(page, "review-card-skipped-en-1280");
      // Neither answer reached the agent, and both are on the Host, as the person gave them.
      expect(model.requests.length).toBe(1);
      expect((await cardsOf(f, chat)).map(card => [card.answer?.verdict, card.answer?.comment])).toEqual([["approved", "Looks good, I will try it tonight."], ["skipped", undefined]]);
      expect(await userTexts(f, chat)).toEqual(["Build me a time clock"]);
      await page.reload();
      await page.getByTestId("review-card").nth(1).waitFor({ state: "visible", timeout: 20_000 });
      expect(await page.getByTestId("review-card").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.state))).toEqual(["approved", "skipped"]);
      // An answered card still opens the changes of its request, and no longer takes comments on files.
      await page.getByTestId("review-card-open").first().click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await rows(page, "committed").count()).toBe(2);
      expect(await page.getByTestId("review-hint").count()).toBe(0);
      await page.getByTestId("change-row").first().click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await page.getByTestId("review-file").isVisible()).toBe(false);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-09 Request changes asks for words first, sends them to the agent as the person's message, says so on the card, and is told to wait while the agent works", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, model } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      const card = page.getByTestId("review-card");
      await card.waitFor({ state: "visible", timeout: 20_000 });
      // The first press opens the box and changes the other buttons; with nothing written the next press sends nothing.
      await page.getByTestId("review-card-changes").click();
      expect(await page.getByTestId("review-card-comment").getAttribute("placeholder")).toBe("What should change?");
      expect((await page.getByTestId("review-card-changes").innerText()).trim()).toBe("Send to the agent");
      // It is the one thing to press now, and looks like it.
      expect(await page.getByTestId("review-card-changes").getAttribute("class")).toContain("primary");
      expect(await page.getByTestId("review-card-approve").isVisible()).toBe(false);
      expect(await page.getByTestId("review-card-skip").isVisible()).toBe(false);
      expect(await page.getByTestId("review-card-cancel").isVisible()).toBe(true);
      await page.getByTestId("review-card-changes").click();
      await Bun.sleep(400);
      expect(await card.getAttribute("data-state")).toBe("asking");
      expect(model.requests.length).toBe(1);
      // Nothing was sent, so nothing went wrong either: no toast, and the box is still open for the words.
      expect(await toasts(page).count()).toBe(0);
      expect(await page.getByTestId("review-card-comment").isVisible()).toBe(true);
      await shot(page, "review-card-changes-en-1280");
      // Cancel puts the three answers back and empties the box.
      await page.getByTestId("review-card-comment").fill("never mind");
      await page.getByTestId("review-card-cancel").click();
      expect(await page.getByTestId("review-card-approve").isVisible()).toBe(true);
      expect(await page.getByTestId("review-card-comment").isVisible()).toBe(false);
      // While the agent works on something else, the answer is refused and the card says why; nothing is lost.
      model.hold();
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "And what time is it?" });
      const busy = await f.until(() => view(f, chat), value => value.busy);
      expect(busy.busy).toBe(true);
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-comment").fill("Please add a test for midnight.");
      await page.getByTestId("review-card-changes").click();
      await toasts(page).first().waitFor({ state: "visible" });
      expect(await toasts(page).first().innerText()).toContain("The agent is still working. Try again when it has finished.");
      expect(await card.getAttribute("data-state")).toBe("asking");
      expect(await page.getByTestId("review-card-comment").inputValue()).toBe("Please add a test for midnight.");
      model.release();
      const idle = await f.until(() => view(f, chat), value => !value.busy && model.requests.length === 2);
      expect(idle.busy).toBe(false);
      // Now it goes: the card says so, and the agent gets the words as the person's message and answers.
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await card.getAttribute("data-state")).toBe("changes");
      expect(await page.getByTestId("review-card-answer").innerText()).toMatch(new RegExp(`^Changes requested · ${times.source}`));
      expect(await page.getByTestId("review-card-said").innerText()).toBe("Please add a test for midnight.");
      const sent = await f.until(async () => ({ requests: model.requests.length, texts: await userTexts(f, chat) }), value => value.requests === 3 && value.texts.length === 3);
      expect(sent.requests).toBe(3);
      expect(lastUser(model.requests.at(-1)!)).toBe("About clock, changes requested:\nPlease add a test for midnight.");
      expect(sent.texts.at(-1)).toBe("About clock, changes requested:\nPlease add a test for midnight.");
      await f.until(() => view(f, chat), value => !value.busy);
      await page.getByText("About clock, changes requested:").first().waitFor({ state: "visible" });
      await shot(page, "review-card-changes-sent-en-1280");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

/** Where a control is for a person: inside the screen, and the thing at its middle is the control itself (not the message box that floats over the bottom of the chat). */
const reachable = (page: Page, id: string) => page.getByTestId(id).evaluate(node => {
  const box = node.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  return { inside: box.top >= 0 && box.bottom <= innerHeight && box.width > 0, hit: document.elementFromPoint(x, y)?.closest("[data-testid]")?.getAttribute("data-testid") };
});

mac("RW-14b on a phone the box for words opens above the floating message box: its buttons can be pressed without scrolling, for Request changes and for Add a comment", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.phone, 390, chat, { touch: true });
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      // A short phone screen (a small iPhone, or the keyboard's room): the card's box opens below the fold, behind the floating message box, unless the page brings it up.
      await page.setViewportSize({ width: 390, height: 640 });
      await Bun.sleep(300);
      expect(await page.getByTestId("review-card-approve").evaluate(node => node.getBoundingClientRect().bottom)).toBeGreaterThan(0);
      // The move to the box is smooth: it has ended well within a second.
      const settle = () => Bun.sleep(1_000);
      // Request changes: the box and the button that sends it, and Cancel, are all in view and not covered.
      await page.getByTestId("review-card-changes").click();
      await settle();
      for (const id of ["review-card-comment", "review-card-changes", "review-card-cancel", "review-card-stop-asking"]) expect([id, await reachable(page, id)]).toEqual([id, { inside: true, hit: id }]);
      await shot(page, "review-card-box-changes-en-390");
      await page.getByTestId("review-card-cancel").click();
      // Add a comment: the box and Approve.
      await page.getByTestId("review-card-comment-toggle").click();
      await settle();
      for (const id of ["review-card-comment", "review-card-approve", "review-card-skip"]) expect([id, await reachable(page, id)]).toEqual([id, { inside: true, hit: id }]);
      await shot(page, "review-card-box-note-en-390");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-07 RW-11 the sheet behind Review changes: the request's commits and files, the switch to the whole branch where there is one, and a diff without git's header; Mac 1280 English and phone 390 Chinese dark", async () => {
  const repo = await homeWithClock(true);
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo, false));
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await page.getByTestId("changes-repo").innerText()).toBe("Project/clock");
      expect(await page.getByTestId("changes-branch").innerText()).toBe("On ox/clock");
      expect(await page.getByTestId("changes-committed-title").innerText()).toBe("Committed · 2 commits");
      expect(await page.getByTestId("change-commit-subject").allInnerTexts()).toEqual(["Add the test", "Add the clock"]);
      expect(await paths(page, "committed")).toEqual(["clock.js", "test.js"]);
      expect(await paths(page, "uncommitted")).toEqual(["clock.js"]);
      expect(await page.getByTestId("review-range").getByRole("button").allInnerTexts()).toEqual(["This request", "The whole branch"]);
      expect(await page.getByTestId("review-range-request").getAttribute("aria-pressed")).toBe("true");
      expect(await page.getByTestId("review-range-branch").getAttribute("aria-pressed")).toBe("false");
      expect(await fits(page)).toBe(true);
      await shot(page, "review-sheet-request-en-1280");
      // The whole branch also has the commit that an earlier request made on it.
      await page.getByTestId("review-range-branch").click();
      await page.getByTestId("changes-committed-title").filter({ hasText: "3 commits" }).waitFor();
      expect(await page.getByTestId("review-range-branch").getAttribute("aria-pressed")).toBe("true");
      expect(await page.getByTestId("change-commit-subject").allInnerTexts()).toEqual(["Add the test", "Add the clock", "Plan the clock"]);
      expect(await paths(page, "committed")).toEqual(["clock.js", "plan.md", "test.js"]);
      await shot(page, "review-sheet-branch-en-1280");
      // A file's diff has no header lines: one line says how many places changed, then the places.
      await page.locator("[data-testid=change-row][data-scope=committed][data-path='plan.md']").click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await page.getByTestId("review-diff-summary").innerText()).toBe("plan.md · 1 change");
      const lines = await page.getByTestId("change-diff").locator(".change-line").evaluateAll(nodes => nodes.map(node => [(node as HTMLElement).dataset.kind, node.textContent]));
      expect(lines.map(line => line[0])).toEqual(["summary", "hunk", "add", "add"]);
      expect(lines.map(line => line[1]).join("\n")).not.toMatch(/^(diff --git|index |--- |\+\+\+ |new file mode)/m);
      expect(lines.slice(2)).toEqual([["add", "+Show the time."], ["add", "+Show the date."]]);
      await shot(page, "review-diff-en-1280");
      // Back to the list on the other range, and the request's own range again.
      await page.getByTestId("changes-back").click();
      await page.getByTestId("review-range-request").click();
      await page.getByTestId("changes-committed-title").filter({ hasText: "2 commits" }).waitFor();
      expect(await paths(page, "committed")).toEqual(["clock.js", "test.js"]);
      await page.getByTestId("changes-close").click();
      // The phone, in Chinese and dark.
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card-open").click();
      await sheetReady(phone);
      await rows(phone).first().waitFor({ state: "visible" });
      expect(await phone.getByTestId("review-range").getByRole("button").allInnerTexts()).toEqual(["这次请求", "整个分支"]);
      expect(await fits(phone)).toBe(true);
      await shot(phone, "review-sheet-zh-390-dark");
      await phone.locator("[data-testid=change-row][data-scope=committed][data-path='clock.js']").click();
      await phone.getByTestId("change-diff").waitFor({ state: "visible" });
      expect(await phone.getByTestId("review-diff-summary").innerText()).toBe("clock.js · 1 处更改");
      expect(await fits(phone)).toBe(true);
      await shot(phone, "review-diff-zh-390-dark");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
  // On the default branch there is no other range to show.
  const main = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(main, false));
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await page.getByTestId("review-range").count()).toBe(0);
    }, { HOME: main.home, ...on });
  } finally { await cleanUp(main.home); }
}, 300_000);

mac("RW-17 a comment on a file: written in the sheet, kept on this device across a reload, edited, removed, counted on the card and sent with Request changes; one card's comments are not another's", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, model } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await shown(page.getByTestId("review-hint"))).toBe("Open a file to read it and leave a comment. Comments are sent with Request changes.");
      expect(await page.getByTestId("change-comment").count()).toBe(0);
      const file = (name: string) => page.locator(`[data-testid=change-row][data-scope=committed][data-path='${name}']`);
      await file("clock.js").click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      // Add a comment opens a box with a note on where the comment stays; Cancel leaves nothing.
      await page.getByTestId("review-file-add").click();
      expect(await shown(page.getByTestId("review-file-note"))).toBe("Kept on this device until you send it with Request changes.");
      expect(await page.getByTestId("review-file-input").getAttribute("maxlength")).toBe("2000");
      await page.getByTestId("review-file-cancel").click();
      expect(await page.getByTestId("review-file-add").isVisible()).toBe(true);
      await page.getByTestId("review-file-add").click();
      await page.getByTestId("review-file-input").fill("Why is the time kept in a global?");
      await shot(page, "review-file-comment-en-1280");
      await page.getByTestId("review-file-save").click();
      expect(await page.getByTestId("review-file-text").innerText()).toBe("Why is the time kept in a global?");
      await page.getByTestId("changes-back").click();
      // Both rows of that file say it has a comment (it is committed, and edited since); the other file has none.
      expect(await page.locator("[data-testid=change-row][data-comment=true]").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.scope))).toEqual(["committed", "uncommitted"]);
      expect(await file("test.js").getAttribute("data-comment")).toBeNull();
      expect(await file("clock.js").getAttribute("aria-label")).toContain("Comment");
      await shot(page, "review-file-marked-en-1280");
      await page.getByTestId("changes-close").click();
      expect(await shown(page.getByTestId("review-card-ready"))).toBe("1 comment on a file is ready");
      // Kept on this device: after a reload the card and the sheet still have it, and a second comment makes two.
      await page.reload();
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      expect(await shown(page.getByTestId("review-card-ready"))).toBe("1 comment on a file is ready");
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await file("test.js").click();
      await page.getByTestId("review-file-add").click();
      await page.getByTestId("review-file-input").fill("This test cannot fail.");
      await page.getByTestId("review-file-save").click();
      await page.getByTestId("changes-back").click();
      await file("clock.js").click();
      expect(await page.getByTestId("review-file-text").innerText()).toBe("Why is the time kept in a global?");
      await page.getByTestId("review-file-edit").click();
      expect(await page.getByTestId("review-file-input").inputValue()).toBe("Why is the time kept in a global?");
      await page.getByTestId("review-file-input").fill("Keep the time in a function, please.");
      await page.getByTestId("review-file-save").click();
      await page.getByTestId("changes-back").click();
      await page.getByTestId("changes-close").click();
      expect(await shown(page.getByTestId("review-card-ready"))).toBe("2 comments on files are ready");
      // Another card is another review: it has none of these.
      await request(2, () => moreWork(repo));
      const second = page.getByTestId("review-card").nth(1);
      await second.waitFor({ state: "visible", timeout: 20_000 });
      expect(await second.getByTestId("review-card-ready").isVisible()).toBe(false);
      await second.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await page.getByTestId("change-comment").count()).toBe(0);
      await page.getByTestId("changes-close").click();
      // A comment that is removed is not sent; Request changes needs no words of its own when there are comments, and sends them under the person's message.
      await page.getByTestId("review-card-open").first().click();
      await sheetReady(page);
      await file("test.js").click();
      await page.getByTestId("review-file-remove").click();
      expect(await page.getByTestId("review-file-add").isVisible()).toBe(true);
      await page.getByTestId("changes-back").click();
      await page.getByTestId("changes-close").click();
      expect(await shown(page.getByTestId("review-card-ready").first())).toBe("1 comment on a file is ready");
      await page.getByTestId("review-card-changes").first().click();
      await page.getByTestId("review-card-comment").first().fill("Mostly fine.");
      await page.getByTestId("review-card-changes").first().click();
      await page.getByTestId("review-card-answer").first().waitFor({ state: "visible" });
      expect(await shown(page.getByTestId("review-card-filed").first())).toBe("1 comment on a file was sent");
      const sent = await f.until(() => userTexts(f, chat), value => value.length === 2);
      expect(sent.at(-1)).toBe("About clock, changes requested:\nMostly fine.\n\nComments on files:\n- clock/clock.js: Keep the time in a function, please.");
      expect(lastUser(model.requests.at(-1)!)).toBe(sent.at(-1)!);
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("openox.review."))).then(keys => keys.length)).toBe(0);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

mac("RW-13 RW-16 the chat list marks a chat whose review waits; Don't ask me to review turns the question off, the Permissions page has the row and its note, and the next request leaves a quiet card without buttons", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      // Next to the chat's title, in the list on the left, for as long as the card asks.
      const mark = page.getByTestId(`chat-review-${chat}`);
      await mark.waitFor({ state: "visible" });
      expect((await mark.innerText()).trim()).toBe("Review");
      await shot(page, "review-mark-en-1280");
      await page.getByTestId("review-card-skip").click();
      await page.getByTestId("review-card-answer").waitFor({ state: "visible" });
      await mark.waitFor({ state: "detached" });
      // The next request asks again, and the person turns the question off from the card.
      await request(2, () => moreWork(repo));
      const second = page.getByTestId("review-card").nth(1);
      await second.waitFor({ state: "visible", timeout: 20_000 });
      await mark.waitFor({ state: "visible" });
      await second.getByTestId("review-card-stop-asking").click();
      await toasts(page).first().waitFor({ state: "visible" });
      expect(await toasts(page).first().innerText()).toContain("Done. You can turn this back on in Settings › Permissions › Coding.");
      // The card that was declined is skipped, and the chat has nothing left to review.
      await second.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await second.getAttribute("data-state")).toBe("skipped");
      await mark.waitFor({ state: "detached" });
      const policy = async () => (await f.json<any>("/api/permissions/@muse")).objects.coding[0].actions.find((action: { id: string }) => action.id === "ox.code.review").policy as string | null;
      expect(await policy()).toBe("allow");
      // The Permissions page: the row, set to Allow, and the note that says what each choice does.
      const settings = await open(f, f.mac, 1280, chat);
      await settings.goto(`${new URL(settings.url()).origin}/#/settings/permissions`);
      await settings.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
      await settings.getByTestId("permission-group-coding").click();
      await settings.getByTestId("permission-policy-ox.code.review").waitFor();
      expect(await settings.locator('[data-testid="permission-action"] .permission-row-title').allInnerTexts()).toEqual(["Run a command in a shared folder", "Start a project in a shared folder", "Review finished work"]);
      expect((await settings.getByTestId("permission-policy-ox.code.review").innerText()).trim()).toBe("Allow");
      expect(await settings.getByTestId("permission-review-note").innerText()).toBe("Review finished work: Ask shows a card with Approve, Request changes and Skip when a request has changed files. Allow shows a short summary without buttons. Block shows nothing.");
      await shot(settings, "review-permissions-en-1280");
      await settings.context().close();
      // The next request: a quiet card, with the numbers and the way into the changes, and nothing to answer; the chat is not marked.
      await request(3, async () => { await repo.write("clock.js", "line one\nline two\nline three\nline four\nline five\n"); await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Show the hours"); });
      const third = page.getByTestId("review-card").nth(2);
      await third.waitFor({ state: "visible", timeout: 20_000 });
      expect(await third.getAttribute("data-state")).toBe("quiet");
      expect(await third.getByTestId("review-card-title").innerText()).toBe("Changes in clock");
      expect(await third.getByRole("button").allInnerTexts()).toEqual(["Review changes"]);
      expect(await third.getByTestId("review-card-numbers").innerText()).toBe("1 commit · 1 file · +1 −0");
      await shot(page, "review-card-quiet-en-1280");
      await third.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await page.getByTestId("review-hint").count()).toBe(0);
      expect(await paths(page, "committed")).toEqual(["clock.js"]);
      await page.getByTestId("changes-close").click();
      await mark.waitFor({ state: "detached" });
      expect((await cardsOf(f, chat)).map(card => [!!card.quiet, card.answer?.verdict ?? null])).toEqual([[false, "skipped"], [false, "skipped"], [true, null]]);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

type Step = { cwd?: string; command: string };
const commitStep = (name: string, text: string, subject: string): Step => ({ cwd: "clock", command: `printf ${JSON.stringify(text)} > ${name} && git add -A && git commit -qm ${JSON.stringify(subject)}` });

mac("RW-J1 the whole journey from a paired phone with a scripted agent and real commands: ask for a program, the card comes back by itself, read the changes and comment on a file, Request changes, the follow-up's own card, the whole branch, Approve", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      // The agent answers each message of the person with one run of commands in the project, then says it is done.
      const sources: string[] = [], sent: Wire[][] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[];
        sent.push(messages);
        if (messages.at(-1)!.role === "tool") return completions("Done. The clock is on the ox/clock branch.");
        return callTool("execute", { purpose: "Run it", source: sources.shift()! });
      });
      const script = (steps: Step[]) => sources.push(`const out = { r: [] }; ${steps.map(({ cwd, command }) =>
        `out.r.push(await ox.code.run({ purpose: "Step", folder: "Project", command: ${JSON.stringify(command)}${cwd ? `, cwd: ${JSON.stringify(cwd)}` : ""} }).then(value => value, error => ({ error: error.code, message: error.message })));`).join("\n")}\nreturn "R:" + JSON.stringify(out) + ":R";`);
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" })).status).toBeLessThan(300);
      script([{ cwd: "clock", command: "git checkout -q -b ox/clock" }, commitStep("clock.js", "line one\\nline two\\n", "Add the clock"), commitStep("test.js", "check one\\nsay PASS\\nexit\\n", "Add the test"),
        { cwd: "clock", command: "printf 'line one\\nline two\\nline three\\n' > clock.js" }]);
      const page = await f.open(f.phone, 390, { touch: true, hash: "#/side" });
      await page.getByTestId("composer-input").fill("Build me a time clock in the clock folder");
      await page.getByTestId("send").click();
      // Nobody opens anything: when the agent is done the card is in the chat.
      const first = page.getByTestId("review-card").first();
      await first.waitFor({ state: "visible", timeout: 120_000 });
      const chat = Number(/#\/c\/(\d+)/.exec(page.url())![1]);
      expect(await first.getAttribute("data-state")).toBe("asking");
      expect(await first.getByTestId("review-card-numbers").innerText()).toBe("2 commits · 2 files · +5 −0");
      expect(await first.getByTestId("review-card-ran").innerText()).toBe("Ran 4 commands · all worked");
      expect(await first.getByTestId("review-card-left").innerText()).toBe("1 file not committed");
      await first.scrollIntoViewIfNeeded();
      await shot(page, "rw-j1-1-card-en-390");
      // Read the changes and comment on a file.
      await first.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      await page.locator("[data-testid=change-row][data-scope=committed][data-path='clock.js']").click();
      await page.getByTestId("change-diff").waitFor({ state: "visible" });
      await page.getByTestId("review-file-add").click();
      await page.getByTestId("review-file-input").fill("Keep the time in a function.");
      await shot(page, "rw-j1-2-comment-en-390");
      await page.getByTestId("review-file-save").click();
      await page.getByTestId("changes-close").click();
      expect(await shown(first.getByTestId("review-card-ready"))).toBe("1 comment on a file is ready");
      // Request changes: the words and the file comment go to the agent as the person's message, and the agent works on.
      script([commitStep("clock.js", "line one\\nline two\\nline three\\nline four\\n", "Show the date")]);
      await first.getByTestId("review-card-changes").click();
      await first.getByTestId("review-card-comment").fill("Also show the date.");
      await first.getByTestId("review-card-changes").click();
      await first.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await first.getAttribute("data-state")).toBe("changes");
      // The follow-up ends with a card of its own, which asks again.
      const second = page.getByTestId("review-card").nth(1);
      await second.waitFor({ state: "visible", timeout: 120_000 });
      expect(await second.getAttribute("data-state")).toBe("asking");
      expect(await second.getByTestId("review-card-numbers").innerText()).toBe("1 commit · 1 file · +2 −0");
      expect(await second.getByTestId("review-card-ran").innerText()).toBe("Ran 1 command · all worked");
      await second.scrollIntoViewIfNeeded();
      await shot(page, "rw-j1-3-second-card-en-390");
      // The whole branch has both requests' commits; the request has the follow-up's.
      await second.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      expect(await page.getByTestId("change-commit-subject").allInnerTexts()).toEqual(["Show the date"]);
      await page.getByTestId("review-range-branch").click();
      await page.getByTestId("changes-committed-title").filter({ hasText: "3 commits" }).waitFor();
      expect(await page.getByTestId("change-commit-subject").allInnerTexts()).toEqual(["Show the date", "Add the test", "Add the clock"]);
      await shot(page, "rw-j1-4-branch-en-390");
      await page.getByTestId("changes-close").click();
      // Approve, with a word.
      await second.getByTestId("review-card-comment-toggle").click();
      await second.getByTestId("review-card-comment").fill("Thanks, that is what I wanted.");
      await second.getByTestId("review-card-approve").click();
      await second.getByTestId("review-card-answer").waitFor({ state: "visible" });
      expect(await second.getAttribute("data-state")).toBe("approved");
      await shot(page, "rw-j1-5-approved-en-390");
      // What the agent was told and what stayed between the person and the cards.
      const message = "About clock, changes requested:\nAlso show the date.\n\nComments on files:\n- clock/clock.js: Keep the time in a function.";
      expect(await userTexts(f, chat)).toEqual(["Build me a time clock in the clock folder", message]);
      expect(sent.filter(messages => messages.at(-1)!.role === "user").length).toBe(2);
      expect(textOf(sent.filter(messages => messages.at(-1)!.role === "user").at(-1)!.at(-1)!.content)).toContain(message);
      expect((await cardsOf(f, chat)).map(card => [card.answer?.verdict, card.answer?.comment, card.answer?.comments])).toEqual([["changes", "Also show the date.", 1], ["approved", "Thanks, that is what I wanted.", undefined]]);
      expect((await f.json<{ items: { id: number; review?: true }[] }>("/api/conversations")).items.find(item => item.id === chat)?.review).toBeUndefined();
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("openox.review.")).length)).toBe(0);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 360_000);

mac("RW-16b the Permissions page says the review row in the person's language: Chinese, on a paired phone, dark", async () => {
  await fixture(async f => {
    const page = await f.open(f.phone, 390, { language: "zh", dark: true, touch: true, hash: "#/settings/permissions" });
    await page.getByTestId("permission-objects").waitFor({ timeout: 15_000 });
    await page.getByTestId("permission-group-coding").click();
    await page.getByTestId("permission-policy-ox.code.review").waitFor();
    expect(await page.locator('[data-testid="permission-action"] .permission-row-title').allInnerTexts()).toEqual(["在共享文件夹中运行命令", "在共享文件夹中新建项目", "审阅完成的工作"]);
    expect(await shown(page.getByTestId("permission-review-note"))).toBe("审阅完成的工作：选“询问”，请求改动了文件后会出现带“通过”“要求修改”“跳过”的卡片；选“允许”只显示一段简短摘要，没有按钮；选“禁止”则什么都不显示。");
    await shot(page, "review-permissions-zh-390-dark");
  }, { ...on });
}, 120_000);

mac("RW-17b a comment that the device's storage refuses is kept in the page: it is shown, counted on the card and sent with Request changes", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      // The storage is full for what this feature keeps.
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key: string, value: string) { if (key.startsWith("openox.review.")) throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); return set.call(this, key, value); };
      });
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      await page.locator("[data-testid=change-row][data-scope=committed][data-path='clock.js']").click();
      await page.getByTestId("review-file-add").click();
      await page.getByTestId("review-file-input").fill("Keep the time in a function.");
      await page.getByTestId("review-file-save").click();
      expect(await shown(page.getByTestId("review-file-text"))).toBe("Keep the time in a function.");
      await page.getByTestId("changes-back").click();
      await page.getByTestId("changes-close").click();
      expect(await shown(page.getByTestId("review-card-ready"))).toBe("1 comment on a file is ready");
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith("openox.review.")))).toEqual([]);
      // Request changes sends it all the same.
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-comment").fill("Please.");
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-answer").waitFor({ state: "visible" });
      const sent = await f.until(() => userTexts(f, chat), value => value.length === 2);
      expect(sent.at(-1)).toBe("About clock, changes requested:\nPlease.\n\nComments on files:\n- clock/clock.js: Keep the time in a function.");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-08d a card is not left switched off: when \"Don't ask me to review\" cannot skip it, and when the answer is recorded but the chat cannot be read again; a second press is told it was answered", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      await request(2, () => moreWork(repo));
      const page = await open(f, f.mac, 1280, chat);
      const first = page.getByTestId("review-card").nth(0), second = page.getByTestId("review-card").nth(1);
      await second.waitFor({ state: "visible", timeout: 20_000 });
      const free = (card: Locator) => card.getByTestId("review-card-approve").evaluate(node => !(node as HTMLButtonElement).disabled);
      const answers = new RegExp(`/api/conversations/${chat}/review/\\d+$`), reads = new RegExp(`/api/conversations/${chat}(\\?.*)?$`);
      // The skip that goes with "Don't ask me to review" cannot reach the Host: the setting is changed, and the card is as it was, with its buttons.
      await page.route(answers, route => route.abort());
      await first.getByTestId("review-card-stop-asking").click();
      await toasts(page).first().waitFor({ state: "visible" });
      await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("[data-testid=review-card-approve]")!.disabled, undefined, { timeout: 10_000 });
      expect(await free(first)).toBe(true);
      expect(await first.getAttribute("data-state")).toBe("asking");
      await page.unroute(answers);
      // An answer the Host records, and a chat the page cannot read afterwards: the card is not stuck.
      await page.route(reads, route => route.request().method() === "GET" ? route.abort() : route.continue());
      await second.getByTestId("review-card-approve").click();
      await page.waitForFunction(() => !document.querySelectorAll<HTMLButtonElement>("[data-testid=review-card-approve]")[1]!.disabled, undefined, { timeout: 10_000 });
      expect((await cardsOf(f, chat)).map(card => card.answer?.verdict ?? null)).toEqual([null, "approved"]);
      // Pressing again is told that it was answered, and the card then shows it.
      await page.unroute(reads);
      await second.getByTestId("review-card-approve").click();
      await toasts(page).filter({ hasText: "This was already answered." }).first().waitFor({ state: "visible" });
      await page.getByTestId("review-card").nth(1).locator("[data-testid=review-card-answer]").waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.getByTestId("review-card").nth(1).getAttribute("data-state")).toBe("approved");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 240_000);

mac("RW-17c comments on same-named files of two shares are kept apart, and are sent with the share's name", async () => {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-review-page-")));
  const gitAt = async (dir: string, ...args: string[]) => {
    const spawned = Bun.spawn(["git", ...identity, ...args], { cwd: dir, env: { ...process.env, ...gitEnv }, stdout: "pipe", stderr: "pipe" });
    const [out, error, code] = await Promise.all([new Response(spawned.stdout).text(), new Response(spawned.stderr).text(), spawned.exited]);
    if (code !== 0) throw new Error(`git ${args.join(" ")}: ${error}`);
    return out;
  };
  try {
    for (const share of ["Project", "Other"]) {
      await mkdir(join(home, share), { recursive: true });
      await gitAt(join(home, share), "init", "-q");
      await writeFile(join(home, share, "README.md"), `${share}\n`);
      await gitAt(join(home, share), "add", "-A");
      await gitAt(join(home, share), "commit", "-q", "-m", "first");
    }
    await fixture(async f => {
      const { chat } = await world(f);
      expect((await f.api("/api/folders", "POST", { path: "~/Other", access: "readWrite" })).status).toBe(201);
      const shares = (await f.json<{ folders: { id: string; path: string }[] }>("/api/folders")).folders;
      const place = (name: string) => shares.find(folder => folder.id === name)!.path;
      // One request that ran commands in both shares and committed a change to the README of each.
      const log = f.host.commands!, reader = f.host.folderChanges!, id = "request-1";
      const handles = [];
      for (const name of ["Project", "Other"]) {
        handles.push(log.ask(chat, id, { purpose: `Change ${name}`, folder: name, folderId: name, folderPath: place(name), command: "true" }));
        await reader.mark(chat, id, { id: name, place: place(name), cwd: "" });
      }
      for (const handle of handles) handle.started();
      for (const name of ["Project", "Other"]) {
        await writeFile(join(home, name, "README.md"), `${name}\nchanged\n`);
        await gitAt(join(home, name), "add", "-A");
        await gitAt(join(home, name), "commit", "-q", "-m", `Change ${name}`);
      }
      for (const handle of handles) handle.ended({ exitCode: 0, durationMs: 100, truncated: false, output: "" });
      log.requestEnded(chat, id);
      await (f.host as unknown as { reviewCard(chat: number, outcome: { outcome: string }, request: string): Promise<unknown> }).reviewCard(chat, { outcome: "completed" }, id);
      const page = await open(f, f.mac, 1280, chat);
      await page.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      expect(await page.getByTestId("review-card-numbers").innerText()).toBe("2 commits · 2 files · +2 −0");
      await page.getByTestId("review-card-open").click();
      await sheetReady(page);
      await rows(page).first().waitFor({ state: "visible" });
      const readme = (share: string) => page.locator(`[data-testid=change-row][data-folder=${share}][data-scope=committed][data-path='README.md']`);
      for (const share of ["Project", "Other"]) {
        await readme(share).click();
        await page.getByTestId("review-file-add").click();
        await page.getByTestId("review-file-input").fill(`About ${share}`);
        await page.getByTestId("review-file-save").click();
        await page.getByTestId("changes-back").click();
      }
      // Each README has its own comment (the second did not replace the first), and the sheet says so on both rows.
      expect(await page.locator("[data-testid=change-row][data-comment=true][data-scope=committed]").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.folder))).toEqual(["Project", "Other"]);
      await readme("Project").click();
      expect(await shown(page.getByTestId("review-file-text"))).toBe("About Project");
      await page.getByTestId("changes-back").click();
      await page.getByTestId("changes-close").click();
      expect(await shown(page.getByTestId("review-card-ready"))).toBe("2 comments on files are ready");
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-comment").fill("Two shares.");
      await page.getByTestId("review-card-changes").click();
      await page.getByTestId("review-card-answer").waitFor({ state: "visible" });
      const sent = await f.until(() => userTexts(f, chat), value => value.length === 2);
      expect(sent.at(-1)).toBe("About Project, changes requested:\nTwo shares.\n\nComments on files:\n- Project/README.md: About Project\n- Other/README.md: About Other");
    }, { HOME: home, ...on });
  } finally { await cleanUp(home); }
}, 300_000);

// Decision 0113 §3 (AQ-06): the question the agent asks in a coding request, on a paired phone, with the Run card above it and the message box floating under it.
mac("AQ-06 the question card in a coding chat: with the Run card above it and the floating message box, at 320 and 390 in English (light) and Chinese (dark), with the longest labels and an unbreakable word nothing is cut or covered and every button is 44 points high; the answer stays on the card and the review card follows", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const model = await useModel(f);
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" })).status).toBeLessThan(300);
      const hash = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abcdef0123456789";
      const body = `I can keep the times in a plain file next to the program, or in a small database. Which should the clock use?\nA file is simpler to read and to back up; a database is faster once there are thousands of entries. Or I can start again from commit ${hash}.`;
      const options = ["Keep the times in a plain file beside the program, backed up daily (recommended)", "A small database with an index on the date, so that a year of entries opens fast", `Start again from commit ${hash}`, "Something else, which I will describe"];
      const command = "echo one > times.txt && git add -A && git commit -qm 'Add the times file'";
      const source = `await ox.code.run({ purpose: "Add the times file", folder: "Project", cwd: "clock", command: ${JSON.stringify(command)} }); `
        + `return await ox.user.choose({ purpose: "Ask", body: ${JSON.stringify(body)}, options: ${JSON.stringify(options)} });`;
      model.plan = request => request.messages.at(-1)?.role === "tool" ? completions("Done: the times are kept in times.txt.") : callTool("execute", { purpose: "Run it", source });
      const chat = await newChat(f);
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Build me a time clock" });
      const waiting = await f.until(() => view(f, chat), value => !!value.pendingPrompt);
      expect(waiting.pendingPrompt).toMatchObject({ prompt: body, options });
      // Nothing is hidden: what is pressed is what is on top at its middle, once it is scrolled into view, and nothing is wider than the screen.
      const reachable = async (page: Page) => {
        const targets = page.locator("[data-testid=pending-choice] button, [data-testid=pending-choice] input");
        const count = await targets.count();
        const verdicts: string[] = [];
        for (let index = 0; index < count; index++) {
          const target = targets.nth(index);
          await target.scrollIntoViewIfNeeded();
          verdicts.push(await target.evaluate(element => {
            const box = element.getBoundingClientRect(), top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const clipped = element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1;
            return `${element.tagName.toLowerCase()}:${Math.round(box.height) >= 44 ? "44+" : Math.round(box.height)}:${!!top && (element === top || element.contains(top))}:${!clipped}:${box.right <= innerWidth + 0.5}`;
          }));
        }
        return verdicts;
      };
      const ok = (tag: string) => `${tag}:44+:true:true:true`;
      // The chat's own scroller does not scroll sideways (the page itself would not show it), and nothing in the answered card is wider than the card.
      const sideways = () => { const scroller = document.querySelector<HTMLElement>(".scroller"); return !!scroller && scroller.scrollWidth > scroller.clientWidth; };
      const answeredFits = (page: Page) => page.evaluate(() => {
        const card = document.querySelector<HTMLElement>("[data-testid=resolved-choice]")!, edge = card.getBoundingClientRect().right;
        return [...card.querySelectorAll<HTMLElement>("*")].filter(element => element.getBoundingClientRect().right > edge + 1).length === 0;
      });
      for (const [language, dark, width] of [["en", false, 390], ["zh", true, 390], ["en", false, 320]] as const) {
        const phone = await open(f, f.phone, width, chat, { language, dark, touch: true });
        const card = phone.getByTestId("pending-choice");
        await card.waitFor({ state: "visible", timeout: 20_000 });
        await phone.getByTestId("run-card").waitFor({ state: "visible", timeout: 20_000 });
        expect(await phone.getByTestId("choice-option").allInnerTexts()).toEqual(options);
        await shot(phone, `aq-06-question-${language}-${width}`);
        const first = await card.locator(".request-prompt").evaluate(element => {
          const rect = element.getBoundingClientRect(), bar = document.querySelector('[data-testid="run-card"]')!.getBoundingClientRect();
          return { below: rect.top >= bar.bottom, visible: element.contains(document.elementFromPoint(rect.left + 12, rect.top + 8)) };
        });
        expect({ width, ...first }).toEqual({ width, below: true, visible: true });
        expect(await reachable(phone)).toEqual([ok("button"), ok("button"), ok("button"), ok("button"), ok("input"), ok("button")]);
        expect(await unnamed(phone, "[data-testid=pending-choice]")).toEqual([]);
        expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(await phone.evaluate(sideways)).toBe(false);
        // The question itself is not under the Run card or the message box when it is brought into view, and its words (an unbreakable one too) stay inside its own box.
        await phone.getByTestId("pending-choice").locator(".request-prompt").scrollIntoViewIfNeeded();
        expect(await phone.locator("[data-testid=pending-choice] .request-prompt").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
        expect(await phone.locator("[data-testid=pending-choice] .request-prompt").evaluate(element => { const box = element.getBoundingClientRect(), top = document.elementFromPoint(box.left + 12, box.top + 8); return !!top && element.contains(top); })).toBe(true);
      }
      const phone = await open(f, f.phone, 390, chat, { language: "en", touch: true });
      // The answer with the unbreakable word in it, the hardest for the answered card.
      await phone.getByTestId("choice-option").nth(2).click();
      await phone.getByTestId("resolved-choice").waitFor({ state: "visible", timeout: 20_000 });
      expect(await phone.getByTestId("resolved-choice").innerText()).toContain(options[2]!);
      expect(await answeredFits(phone)).toBe(true);
      expect(await phone.evaluate(sideways)).toBe(false);
      await phone.getByTestId("review-card").waitFor({ state: "visible", timeout: 30_000 });
      expect(await phone.getByTestId("review-card-title").innerText()).toBe("Ready to review · clock");
      expect(await phone.getByTestId("review-card-numbers").innerText()).toBe("1 commit · 1 file · +1 −0");
      expect(await cardsOf(f, chat)).toHaveLength(1);
      await shot(phone, "aq-06-answered-en-390");
      const small = await open(f, f.phone, 320, chat, { language: "en", touch: true });
      await small.getByTestId("resolved-choice").waitFor({ state: "visible", timeout: 20_000 });
      expect(await answeredFits(small)).toBe(true);
      expect(await small.evaluate(sideways)).toBe(false);
      await shot(small, "aq-06-answered-en-320");
    }, { HOME: repo.home, ...on, OPENOX_CODING_ASK: "1", OPENOX_SAFE_SPACE: "1" });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 §3 (AQ-06b): the phone layout is only for the question card, and only with the gate on.
mac("AQ-06b with OPENOX_CODING_ASK off the question card is today's (no roomy class, 36 points high), and with it on the approval card before a command is not made roomy either", async () => {
  const cases = [
    { gates: on, ask: "Which storage should the clock use?", source: `return await ox.user.choose({ purpose: "Ask", body: "Which storage should the clock use?", options: ["A plain file", "A small database"] });`, card: "pending-choice", button: "choice-option" },
    { gates: { ...on, OPENOX_CODING_ASK: "1" }, ask: "Add a storage module", source: `return await ox.code.run({ purpose: "Add the storage module", folder: "Project", cwd: "clock", command: "echo one > times.txt" });`, card: "pending-approval", button: "approval-approve" },
  ];
  for (const one of cases) {
    const repo = await homeWithClock();
    try {
      await fixture(async f => {
        const model = await useModel(f);
        expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
        model.plan = request => request.messages.at(-1)?.role === "tool" ? completions("Done.") : callTool("execute", { purpose: "Run it", source: one.source });
        const chat = await newChat(f);
        await f.json(`/api/conversations/${chat}/messages`, "POST", { text: one.ask });
        expect((await f.until(() => view(f, chat), value => !!value.pendingPrompt)).pendingPrompt).toBeTruthy();
        const phone = await open(f, f.phone, 390, chat, { touch: true });
        const card = phone.getByTestId(one.card);
        await card.waitFor({ state: "visible", timeout: 20_000 });
        expect(await card.evaluate(element => element.classList.contains("roomy"))).toBe(false);
        expect(Math.round((await phone.getByTestId(one.button).first().boundingBox())!.height)).toBe(36);
      }, { HOME: repo.home, ...one.gates });
    } finally { await cleanUp(repo.home); }
  }
}, 300_000);

// Decision 0113 (RW-19, the Run bar steps aside; found by the fifth real-model trial): for the two minutes the bar lingers after a request ends, it covered the card's heading and numbers on a phone.
mac("RW-19 the Run bar steps aside when the card of its own request is on the page and the card's Ran line opens the commands; a request with no card, or one that still runs, keeps its bar, and an older card's Ran line is text", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, start } = await world(f);
      await request(1, () => clockWork(repo));
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      const bar = phone.getByTestId("run-card"), cards = phone.getByTestId("review-card"), ran = phone.getByTestId("review-card-ran");
      await cards.first().waitFor({ state: "visible", timeout: 20_000 });
      // The request ended a moment ago, so its bar would show for two minutes: with its card on the page it is gone.
      await bar.waitFor({ state: "hidden", timeout: 10_000 });
      expect(await ran.first().evaluate(node => node.tagName)).toBe("BUTTON");
      expect(await ran.first().innerText()).toBe("Ran 1 command · all worked");
      expect(await unnamed(phone, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(phone)).toBe(true);
      // The Ran line is the way into the commands (the bar was the only one, and for two minutes).
      await ran.first().click();
      await phone.getByTestId("run-sheet").waitFor({ state: "visible", timeout: 10_000 });
      expect(await phone.getByTestId("run-command-line").allInnerTexts()).toEqual(["node test.js"]);
      await phone.getByTestId("run-sheet-close").click();
      await phone.getByTestId("run-sheet").waitFor({ state: "hidden", timeout: 10_000 });
      await shot(phone, "rw-19-bar-aside-en-390");
      // A later request that changed nothing has no card of its own: its bar shows, and the older card's line is text again (its commands are not the ones held).
      await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Show the third line");
      await request(2, async () => {});
      await bar.waitFor({ state: "visible", timeout: 10_000 });
      await phone.waitForFunction(() => document.querySelector("[data-testid=review-card-ran]")?.tagName === "P", null, { timeout: 10_000 });
      await Bun.sleep(1_500);
      expect(await cardsOf(f, chat)).toHaveLength(1);
      expect(await cards.count()).toBe(1);
      // One that still works keeps its bar, with the older card as it was.
      const finish = await start(3);
      await bar.waitFor({ state: "visible", timeout: 10_000 });
      await phone.waitForFunction(() => document.querySelector("[data-testid=run-card]")?.getAttribute("data-state") === "running", null, { timeout: 10_000 });
      expect(await ran.first().evaluate(node => node.tagName)).toBe("P");
      // It ends with a card of its own: the bar steps aside again, and only the newest card's line opens the commands.
      await finish(() => moreWork(repo));
      await cards.nth(1).waitFor({ state: "visible", timeout: 20_000 });
      await bar.waitFor({ state: "hidden", timeout: 10_000 });
      await phone.waitForFunction(() => document.querySelectorAll("[data-testid=review-card-ran]")[1]?.tagName === "BUTTON", null, { timeout: 10_000 });
      expect(await ran.evaluateAll(nodes => nodes.map(node => node.tagName))).toEqual(["P", "BUTTON"]);
      await shot(phone, "rw-19-second-card-en-390");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 (RW-19c): a quiet card (the person's setting is Allow) is one line with no Ran line; the bar stays beside it, as it was.
mac("RW-19c a quiet card has no Ran line and the Run bar stays beside it", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.review", policy: "allow" })).status).toBe(200);
      await request(1, () => clockWork(repo));
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      const card = phone.getByTestId("review-card");
      await card.waitFor({ state: "visible", timeout: 20_000 });
      expect(await card.getAttribute("data-state")).toBe("quiet");
      await phone.getByTestId("run-card").waitFor({ state: "visible", timeout: 10_000 });
      await Bun.sleep(1_500);
      expect(await phone.getByTestId("run-card").isVisible()).toBe(true);
      expect(await card.getByTestId("review-card-ran").count()).toBe(0);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 (RW-19d, found by the code review of the bar): a card the person is writing in is not drawn again when the next request starts and its Ran line turns to text; what they typed, the open box and the card itself stay.
mac("RW-19d an unanswered card with its note box open keeps the box, the words and the element when the next request starts, and its Ran line turns to text", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request, start } = await world(f);
      await request(1, () => clockWork(repo));
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      const card = phone.getByTestId("review-card"), ran = phone.getByTestId("review-card-ran"), area = phone.getByTestId("review-card-comment");
      await card.first().waitFor({ state: "visible", timeout: 20_000 });
      await phone.waitForFunction(() => document.querySelector("[data-testid=review-card-ran]")?.tagName === "BUTTON", null, { timeout: 10_000 });
      await phone.getByTestId("review-card-comment-toggle").click();
      await area.fill("The seconds should show too");
      await card.first().evaluate(node => { node.setAttribute("data-kept-element", "yes"); });
      // The next request asks its first command: the older card's commands are not the held ones any more. (It changes nothing, so it has no card of its own.)
      await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", "Show the third line");
      const finish = await start(2);
      await phone.waitForFunction(() => document.querySelector("[data-testid=run-card]")?.getAttribute("data-state") === "running", null, { timeout: 10_000 });
      await phone.waitForFunction(() => document.querySelector("[data-testid=review-card-ran]")?.tagName === "P", null, { timeout: 10_000 });
      expect(await card.first().getAttribute("data-kept-element")).toBe("yes");
      expect(await area.isVisible()).toBe(true);
      expect(await area.inputValue()).toBe("The seconds should show too");
      // And when it ends the person can still send what they wrote.
      await finish(async () => {});
      await Bun.sleep(1_000);
      expect(await card.first().getAttribute("data-kept-element")).toBe("yes");
      expect(await area.inputValue()).toBe("The seconds should show too");
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 (RW-19e, found by the code review of the bar): the Host keeps the commands of a chat's latest request in memory and tells nobody when it lets them go (a restart, five newer chats); a Ran line that outlived them opens nothing and turns to text.
mac("RW-19e a Ran line whose commands the Host has dropped without a word opens no empty sheet and turns to text", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      const ran = phone.getByTestId("review-card-ran");
      await ran.first().waitFor({ state: "visible", timeout: 20_000 });
      await phone.waitForFunction(() => document.querySelector("[data-testid=review-card-ran]")?.tagName === "BUTTON", null, { timeout: 10_000 });
      f.host.commands!.forget(chat);
      await ran.first().click();
      await phone.waitForFunction(() => document.querySelector("[data-testid=review-card-ran]")?.tagName === "P", null, { timeout: 10_000 });
      await Bun.sleep(1_000);
      expect(await phone.getByTestId("run-sheet").count()).toBe(0);
      expect(await ran.first().innerText()).toBe("Ran 1 command · all worked");
      expect(await fits(phone)).toBe(true);
    }, { HOME: repo.home, ...on });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 (RW-19b): with the card's gate off the bar is as it was, whatever cards the chat holds from when it was on.
mac("RW-19b with OPENOX_REVIEW_CARD off the Run bar stays for its two minutes beside a card the page does not show, and nothing on the page opens the commands from a card", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      expect(await cardsOf(f, chat)).toHaveLength(1);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("run-card").waitFor({ state: "visible", timeout: 20_000 });
      await Bun.sleep(1_500);
      expect(await phone.getByTestId("run-card").isVisible()).toBe(true);
      expect(await phone.getByTestId("review-card").count()).toBe(0);
      expect(await phone.getByTestId("review-card-ran").count()).toBe(0);
    }, { HOME: repo.home, ...on, OPENOX_REVIEW_CARD: "0" });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0113 §5 (CAP-07, OPENOX_CODE_CAPTURE): the pictures the Host took of the page the agent wrote come back on the card of the request that took them.
const clockPage = {
  "index.html": `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Time clock</title><link rel="stylesheet" href="style.css"></head>`
    + `<body><main><h1>Time clock</h1><p id="time" class="time">--:--:--</p><div class="buttons"><button id="in">Clock in</button><button id="out" disabled>Clock out</button></div><ul id="log"></ul></main><script src="app.js"></script></body></html>`,
  "style.css": `body{margin:0;min-height:100vh;display:grid;place-items:start center;background:#0f172a;color:#f8fafc;font:16px system-ui,sans-serif}main{width:min(92vw,420px);padding:48px 0}h1{font-size:22px;margin:0 0 24px}`
    + `.time{font-size:56px;font-variant-numeric:tabular-nums;margin:0 0 24px}.buttons{display:flex;gap:12px}button{flex:1;padding:14px;border:0;border-radius:12px;font-size:17px;font-weight:600;background:#38bdf8;color:#0f172a}button:disabled{opacity:.4}ul{list-style:none;padding:0;margin:24px 0 0}li{padding:10px 0;border-top:1px solid #334155}`,
  "app.js": `const time=document.getElementById("time"),log=document.getElementById("log"),clockIn=document.getElementById("in"),clockOut=document.getElementById("out");const tick=()=>{time.textContent=new Date().toLocaleTimeString("en-GB")};tick();setInterval(tick,1000);`
    + `const add=text=>{const li=document.createElement("li");li.textContent=text+" "+time.textContent;log.prepend(li)};clockIn.onclick=()=>{add("Clocked in");clockIn.disabled=true;clockOut.disabled=false};clockOut.onclick=()=>{add("Clocked out");clockOut.disabled=true;clockIn.disabled=false};`,
};
/** What ox.code.capture does for the clock page, picture by picture: the Host's own browser takes it, it is saved in the chat's folder, and the Host marks it as taken by this request. */
async function seenWorking(f: Fixture, chat: number, repo: Clock, request: string, looks: { width: number; height: number; steps?: CaptureStep[]; problems?: number }[]) {
  const commit = (await repo.git("rev-parse", "--short=7", "HEAD")).trim(), paths: string[] = [];
  for (const look of looks) {
    const result = await capturePage({ root: join(repo.home, "Project/clock"), page: "index.html", width: look.width, height: look.height, fullPage: false, steps: look.steps ?? [], signal: new AbortController().signal });
    const at = Date.now(), path = `conversations/${chat}/capture-clock-${new Date(at).toISOString().replace(/\D/g, "").slice(0, 14)}${String(at % 1000).padStart(3, "0")}.png`;
    await f.host.profile.writeFile(path, result.png);
    // `problems` is what the engine counted (CAP-08e takes it from a real capture); a look can say how many, to show the card's flag.
    const problems = look.problems ?? result.problems;
    await f.host.captureMarks!.record({ chat, request, path, sha: hashOf(result.png), share: "Project", page: "clock/index.html", at, commit, ...problems ? { problems } : {} });
    paths.push(path);
  }
  return paths;
}

mac("CAP-07 the card shows what the Host saw of the page as a row of pictures, 'Seen working', each opening full size in a sheet; one written over since is said to have changed; Mac 1280 English light and phone 390 Chinese dark", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      let pictures: string[] = [];
      await request(1, async () => {
        await clockWork(repo);
        for (const [name, text] of Object.entries(clockPage)) await repo.write(name, text);
        pictures = await seenWorking(f, chat, repo, "request-1", [{ width: 390, height: 844 }, { width: 390, height: 844, steps: [{ click: "#in" }, { wait: 200 }] }, { width: 800, height: 420, steps: [{ click: "#in" }, { click: "#out" }, { wait: 200 }], problems: 2 }]);
      });
      const loaded = (page: Page) => page.waitForFunction(() => { const images = [...document.querySelectorAll<HTMLImageElement>("[data-testid=review-seen-item] img")]; return images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0); });
      const page = await open(f, f.mac, 1280, chat);
      const card = page.getByTestId("review-card");
      await card.waitFor({ state: "visible", timeout: 20_000 });
      const row = page.getByTestId("review-seen"), items = row.getByTestId("review-seen-item");
      expect(await shown(row.getByTestId("review-seen-label"))).toBe("Seen working");
      expect(await row.getByTestId("review-seen-hint").innerText()).toBe("Taken on your computer, from the page itself");
      expect(await items.count()).toBe(3);
      await loaded(page);
      expect(await items.evaluateAll(nodes => nodes.map(node => (node.querySelector("img") as HTMLImageElement).naturalWidth))).toEqual([780, 780, 1600]);
      expect(await items.first().getAttribute("aria-label")).toMatch(/^Open the picture of clock\/index\.html · \d{1,2}:\d{2}\s?(AM|PM)? · [0-9a-f]{7}$/);
      expect(await items.first().getAttribute("title")).toBe(await items.first().getAttribute("aria-label"));
      // A picture taken with trouble (the Host counted two problems) wears a mark and says how many; the others are as before.
      expect(await items.nth(2).getAttribute("aria-label")).toMatch(/ · [0-9a-f]{7} · 2 problems noted$/);
      expect(await items.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-problems")))).toEqual([null, null, "2"]);
      expect(await row.getByTestId("review-seen-flag").count()).toBe(1);
      expect(await items.nth(2).getByTestId("review-seen-flag").innerText()).toBe("!");
      // It is part of the card, between what ran and the way into the changes.
      const [ran, seenBox, openBox] = await Promise.all([page.getByTestId("review-card-last").boundingBox(), row.boundingBox(), page.getByTestId("review-card-open").boundingBox()]);
      expect(seenBox!.y).toBeGreaterThan(ran!.y);
      expect(openBox!.y).toBeGreaterThan(seenBox!.y);
      expect(await unnamed(page, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(page)).toBe(true);
      await shot(page, "cap-07-card-en-1280");
      // A tap opens the picture the Host saved, with the page, the time and the commit; Escape closes it.
      await items.nth(1).click();
      const sheet = page.getByTestId("picture-sheet");
      await sheet.waitFor({ state: "visible" });
      expect(await shown(page.getByTestId("picture-title"))).toBe("index.html");
      expect(await page.getByTestId("picture-detail").innerText()).toMatch(/^\d{1,2}:\d{2}\s?(AM|PM)? · [0-9a-f]{7}$/);
      await page.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>("[data-testid=picture-full]"); return !!image && image.complete && image.naturalWidth === 780; });
      await page.waitForFunction(() => document.querySelector("dialog.picture-sheet")!.getAnimations().length === 0);
      expect(await fits(page)).toBe(true);
      expect(await unnamed(page, "[data-testid=picture-sheet]")).toEqual([]);
      await shot(page, "cap-07-sheet-en-1280");
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "detached" });

      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      const phoneRow = phone.getByTestId("review-seen"), phoneItems = phoneRow.getByTestId("review-seen-item");
      expect(await shown(phoneRow.getByTestId("review-seen-label"))).toBe("实际运行画面");
      expect(await phoneRow.getByTestId("review-seen-hint").innerText()).toBe("在你的电脑上，对页面本身拍摄");
      expect(await phoneItems.count()).toBe(3);
      await loaded(phone);
      // The three pictures sit on one row (the phone's page is tall and narrow), so the card does not grow by a row for each.
      expect(new Set(await phoneItems.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)))).size).toBe(1);
      expect(await unnamed(phone, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(phone)).toBe(true);
      // What a thumb presses is at least 44 points tall.
      for (const index of [0, 1, 2]) expect(Math.round((await phoneItems.nth(index).boundingBox())!.height)).toBeGreaterThanOrEqual(44);
      await phone.getByTestId("review-card").scrollIntoViewIfNeeded();
      await shot(phone, "cap-07-card-zh-390-dark");
      await phoneItems.nth(2).click();
      await phone.getByTestId("picture-sheet").waitFor({ state: "visible" });
      expect(await phone.getByTestId("picture-detail").innerText()).toMatch(/ · [0-9a-f]{7} · 有 2 处异常$/);
      await phone.waitForFunction(() => { const image = document.querySelector<HTMLImageElement>("[data-testid=picture-full]"); return !!image && image.complete && image.naturalWidth === 1600; });
      await phone.waitForFunction(() => document.querySelector("dialog.picture-sheet")!.getAnimations().length === 0);
      expect(await fits(phone)).toBe(true);
      await shot(phone, "cap-07-sheet-zh-390-dark");
      await phone.getByTestId("picture-close").click();
      await phone.getByTestId("picture-sheet").waitFor({ state: "detached" });

      // A picture the agent has written over since is not the Host's: it is not shown, and says so, without saying why it is so (it may be missing or changed); the others are.
      await f.host.profile.writeFile(pictures[0]!, "not the capture any more");
      await page.reload();
      await card.waitFor({ state: "visible", timeout: 20_000 });
      await shown(page.getByTestId("review-seen-gone"));
      expect(await page.getByTestId("review-seen-gone").innerText()).toBe("Can't show this picture now. It may have changed since it was taken.");
      expect(await items.count()).toBe(2);
      await loaded(page);
      expect(await fits(page)).toBe(true);
      await shot(page, "cap-07-changed-en-1280");
      // One that is written over while the page is open: the sheet says so instead of showing a broken picture.
      await f.host.profile.writeFile(pictures[1]!, "drawn by the agent");
      await items.first().click();
      expect(await shown(page.getByTestId("picture-gone"))).toBe("Can't show this picture now. It may have changed since it was taken.");
      expect(await page.getByTestId("picture-full").isHidden()).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByTestId("picture-sheet").waitFor({ state: "detached" });
      await phone.reload();
      await phone.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      expect(await shown(phone.getByTestId("review-seen-gone").first())).toBe("现在无法显示这张图，它可能在拍下之后被改动过。");
      // The second picture was written over too, while the Mac's page was open: both are said to have changed, and the third is still shown.
      expect(await phone.getByTestId("review-seen-gone").count()).toBe(2);
      expect(await phone.getByTestId("review-seen-item").count()).toBe(1);
      expect(await fits(phone)).toBe(true);
      await phone.getByTestId("review-card").scrollIntoViewIfNeeded();
      await shot(phone, "cap-07-changed-zh-390-dark");
    }, { HOME: repo.home, ...on, OPENOX_CODE_CAPTURE: "1" });
  } finally { await cleanUp(repo.home); }
}, 300_000);

// Decision 0115 (RK-01 to RK-06, OPENOX_REVIEW_KEEP, which needs OPENOX_REVIEW_CARD): an approved card's "Keep on main", its panel and its result. What the Host decides (the plan, the move, every refusal) is proved in review-card.test.ts.
const keepOn = { ...on, OPENOX_REVIEW_KEEP: "1" };
const mainAt = async (repo: Clock, ref = "main") => (await repo.git("rev-parse", ref)).trim();
const answerCard = (f: Fixture, chat: number, entry: number, verdict: "approved" | "skipped") => f.api(`/api/conversations/${chat}/review/${entry}`, "POST", { verdict });
/** One request of the agent, its card answered the way `how` says, and the page at 390 with the card on it: the button is not there. */
async function noKeep(name: string, env: Record<string, string>, work: (repo: Clock) => Promise<void>, how: "approved" | "skipped" | "quiet" | "asking", options: { outcome?: { outcome: string; stopped?: true } } = {}, after?: (f: Fixture, chat: number, entry: number) => Promise<void>) {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      if (how === "quiet") expect((await f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.review", policy: "allow" })).status).toBe(200);
      await request(1, () => work(repo), options);
      const [card] = await cardsOf(f, chat);
      if (how === "approved" || how === "skipped") expect((await answerCard(f, chat, card!.entry, how)).status).toBe(200);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card").waitFor({ state: "visible", timeout: 20_000 });
      if (how === "approved" || how === "skipped") await phone.getByTestId("review-card-answer").waitFor({ state: "visible", timeout: 10_000 });
      await Bun.sleep(600);
      expect(await phone.getByTestId("review-card-keep").count(), name).toBe(0);
      expect(await phone.getByTestId("review-card-kept").count(), name).toBe(0);
      await after?.(f, chat, card!.entry);
    }, { HOME: repo.home, ...env });
  } finally { await cleanUp(repo.home); }
}

mac("RK-01 only an approved, asking, finished card of one repository, on a branch of its own that committed something, offers Keep on main, and only with the gate on", async () => {
  await noKeep("the gate off", on, repo => clockWork(repo), "approved");
  await noKeep("not answered", keepOn, repo => clockWork(repo), "asking");
  await noKeep("skipped", keepOn, repo => clockWork(repo), "skipped");
  await noKeep("quiet", keepOn, repo => clockWork(repo), "quiet");
  await noKeep("on main", keepOn, repo => clockWork(repo, false), "approved");
  await noKeep("nothing committed", keepOn, async repo => { await repo.git("checkout", "-q", "-b", "ox/clock"); await repo.write("notes.txt", "not committed\n"); }, "approved");
  // A request that did not finish: no button, and the Host refuses the tap as well.
  await noKeep("failed", keepOn, repo => clockWork(repo), "approved", { outcome: { outcome: "failed" } }, async (f, chat, entry) => {
    const response = await f.api(`/api/conversations/${chat}/review/${entry}/keep`);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code?: string }).code).toBe("keep_unfinished");
  });
}, 600_000);

mac("RK-02 the tap shows what will move, Cancel does nothing, the second tap moves main and the card says so; Mac 1280 English light and phone 390 Chinese dark", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const start = await mainAt(repo);
      const page = await open(f, f.mac, 1280, chat);
      const card = page.getByTestId("review-card");
      await card.waitFor({ state: "visible", timeout: 20_000 });
      // Asking: nothing about main. The person approves, as they do, and the button comes.
      expect(await page.getByTestId("review-card-keep").count()).toBe(0);
      await page.getByTestId("review-card-approve").click();
      await page.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.getByTestId("review-card-keep").innerText()).toBe("Keep on main");
      expect(await unnamed(page, "[data-testid=review-card]")).toEqual([]);
      // The tap reads what would move and changes nothing.
      await page.getByTestId("review-card-keep").click();
      const panel = page.getByTestId("review-card-keep-panel");
      await panel.waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.getByTestId("review-card-keep-title").innerText()).toBe("Move main to the work on ox/clock?");
      expect(await page.getByTestId("review-card-keep-numbers").innerText()).toBe("2 commits · 2 files · +5 −0");
      expect(await page.getByTestId("review-card-keep-commit").allInnerTexts()).toEqual(["Add the test", "Add the clock"]);
      const tip = await mainAt(repo, "ox/clock");
      expect(await page.getByTestId("review-card-keep-moves").innerText()).toBe(`main goes from ${start.slice(0, 7)} to ${tip.slice(0, 7)}.`);
      expect(await page.getByTestId("review-card-keep-left").innerText()).toBe("Files not committed stay out.");
      expect(await page.getByTestId("review-card-keep-stays").innerText()).toBe("ox/clock stays as it is, and nothing in the folder changes.");
      expect(await page.getByTestId("review-card-keep-earlier").count()).toBe(0);
      expect(await page.getByTestId("review-card-keep").isVisible()).toBe(false);
      expect(await panel.getByRole("button").allInnerTexts()).toEqual(["Keep on main", "Cancel"]);
      expect(await unnamed(page, "[data-testid=review-card]")).toEqual([]);
      expect(await fits(page)).toBe(true);
      expect(await mainAt(repo)).toBe(start);
      await shot(page, "rk-02-panel-en-1280");
      // Cancel: the panel goes, the button is back, nothing moved.
      await page.getByTestId("review-card-keep-cancel").click();
      await page.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 10_000 });
      expect(await panel.isVisible()).toBe(false);
      expect(await mainAt(repo)).toBe(start);
      // Keep: main moves to the card's last commit, the card says so in place of the button, and the approval is still said.
      await page.getByTestId("review-card-keep").click();
      await page.getByTestId("review-card-keep-confirm").click();
      const kept = page.getByTestId("review-card-kept");
      await kept.waitFor({ state: "visible", timeout: 10_000 });
      expect(await kept.innerText()).toMatch(/^Kept on main · \d{1,2}:\d{2}/);
      expect(await page.getByTestId("review-card-answer").innerText()).toMatch(/^Approved · /);
      expect(await page.getByTestId("review-card-keep").count()).toBe(0);
      expect(await mainAt(repo)).toBe(tip);
      expect(await mainAt(repo, "HEAD")).toBe(tip);
      expect((await repo.git("symbolic-ref", "--short", "HEAD")).trim()).toBe("ox/clock");
      await shot(page, "rk-02-kept-en-1280");
      // From the chat's history after a reload, and on a phone in Chinese, dark.
      await page.reload();
      await page.getByTestId("review-card-kept").waitFor({ state: "visible", timeout: 20_000 });
      const phone = await open(f, f.phone, 390, chat, { language: "zh", dark: true, touch: true });
      await phone.getByTestId("review-card-kept").waitFor({ state: "visible", timeout: 20_000 });
      expect(await phone.getByTestId("review-card-kept").innerText()).toMatch(/^已并入 main · /);
      // A second request, its card approved on the phone: the panel in Chinese, and nothing is earlier than the request.
      await request(2, () => moreWork(repo));
      const second = (await cardsOf(f, chat))[1]!;
      expect((await answerCard(f, chat, second.entry, "approved")).status).toBe(200);
      await phone.reload();
      const keep = phone.getByTestId("review-card-keep");
      await keep.waitFor({ state: "visible", timeout: 20_000 });
      expect(await keep.innerText()).toBe("并入 main");
      expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      // A short phone screen: the panel opens below the fold, behind the floating message box, unless the page brings it up.
      await phone.setViewportSize({ width: 390, height: 640 });
      await Bun.sleep(300);
      await keep.click();
      await phone.getByTestId("review-card-keep-panel").waitFor({ state: "visible", timeout: 10_000 });
      await Bun.sleep(1_000);
      for (const id of ["review-card-keep-title", "review-card-keep-confirm", "review-card-keep-cancel"]) expect([id, await reachable(phone, id)]).toEqual([id, { inside: true, hit: id }]);
      expect(await phone.getByTestId("review-card-keep-title").innerText()).toBe("把 ox/clock 上的成果并入 main？");
      expect(await phone.getByTestId("review-card-keep-numbers").innerText()).toBe("1 次提交 · 1 个文件 · +2 −0");
      expect(await phone.getByTestId("review-card-keep-commit").allInnerTexts()).toEqual(["Show the seconds"]);
      expect(await phone.getByTestId("review-card-keep-left").count()).toBe(0);
      expect(await phone.getByTestId("review-card-keep-earlier").count()).toBe(0);
      expect(await phone.getByTestId("review-card-keep-panel").getByRole("button").allInnerTexts()).toEqual(["并入 main", "取消"]);
      for (const id of ["review-card-keep-confirm", "review-card-keep-cancel"]) expect((await phone.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      expect(await phone.getByTestId("review-card").last().evaluate(node => [...node.querySelectorAll<HTMLElement>("button")]
        .filter(control => control.getClientRects().length > 0 && !(control.getAttribute("aria-label") ?? "").trim() && !(control.textContent ?? "").trim()).length)).toBe(0);
      expect(await fits(phone)).toBe(true);
      await shot(phone, "rk-02-panel-zh-390-dark");
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

mac("RK-03 a refusal is said in the page's words with one button that closes it, and a main that moved while the panel was open is not moved over: the panel is shown again as it stands now", async () => {
  // main has a commit of its own that the work does not have.
  let repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      // main has a commit of its own that the work does not have (made without switching the folder's branch, which holds a file the agent left).
      const start = await mainAt(repo), own = (await repo.git("commit-tree", `${start}^{tree}`, "-p", start, "-m", "On main")).trim();
      await repo.git("branch", "-q", "-f", "main", own);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 20_000 });
      await phone.getByTestId("review-card-keep").click();
      const why = phone.getByTestId("review-card-keep-why");
      expect(await shown(why)).toBe("The main branch has moved on since this branch was made, so it can't just move up. Ask the agent to bring the branch up to date, then keep it.");
      expect(await phone.getByTestId("review-card-keep-confirm").count()).toBe(0);
      expect(await phone.getByTestId("review-card-keep-panel").getByRole("button").allInnerTexts()).toEqual(["Close"]);
      expect(await fits(phone)).toBe(true);
      await shot(phone, "rk-03-refused-en-390");
      await phone.getByTestId("review-card-keep-close").click();
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 10_000 });
      expect(await mainAt(repo)).toBe(own);
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
  // main moves up (still behind the work) after the panel was read.
  repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      const start = await mainAt(repo), middle = await mainAt(repo, "ox/clock~1"), tip = await mainAt(repo, "ox/clock");
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 20_000 });
      await phone.getByTestId("review-card-keep").click();
      await phone.getByTestId("review-card-keep-confirm").waitFor({ state: "visible", timeout: 10_000 });
      expect(await phone.getByTestId("review-card-keep-moves").innerText()).toBe(`main goes from ${start.slice(0, 7)} to ${tip.slice(0, 7)}.`);
      await repo.git("branch", "-q", "-f", "main", middle);
      await phone.getByTestId("review-card-keep-confirm").click();
      // Nothing moved over it: the toast says so and the panel shows where main stands now.
      expect(await shown(toasts(phone).first())).toBe("main changed while you were looking. This is where it stands now.");
      await phone.waitForFunction(from => document.querySelector("[data-testid=review-card-keep-moves]")?.textContent?.includes(`from ${from} `), middle.slice(0, 7), { timeout: 10_000 });
      expect(await mainAt(repo)).toBe(middle);
      expect(await phone.getByTestId("review-card-keep-commit").allInnerTexts()).toEqual(["Add the test"]);
      await phone.getByTestId("review-card-keep-confirm").click();
      await phone.getByTestId("review-card-kept").waitFor({ state: "visible", timeout: 10_000 });
      expect(await mainAt(repo)).toBe(tip);
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

// The longest names a person can have: a branch of 80 characters, a subject of more than a line and a subject that is one unbreakable word.
const longBranch = `ox/${"extra-long-branch-name-".repeat(3)}end`, longSubject = "Make the time clock count the seconds since the person clocked in, and keep counting after the page is reloaded", unbreakable = "x".repeat(70);
async function longWork(repo: Clock) {
  await repo.git("checkout", "-q", "-b", longBranch);
  await repo.write("clock.js", "line one\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", longSubject);
  await repo.write("test.js", "say PASS\n");
  await repo.git("add", "-A"); await repo.git("commit", "-q", "-m", unbreakable);
}
mac("RK-04 the longest branch and commit names wrap inside the card at 390 in English and at 320 in Chinese dark: nothing wider than the screen, every control named and 44 points high", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => longWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      for (const view of [{ width: 390, language: "en" as const, dark: false }, { width: 320, language: "zh" as const, dark: true }]) {
        const phone = await open(f, f.phone, view.width, chat, { language: view.language, dark: view.dark, touch: true });
        const keep = phone.getByTestId("review-card-keep");
        await keep.waitFor({ state: "visible", timeout: 20_000 });
        expect((await keep.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
        await keep.click();
        await phone.getByTestId("review-card-keep-panel").waitFor({ state: "visible", timeout: 10_000 });
        expect(await phone.getByTestId("review-card-keep-commit").allInnerTexts()).toEqual([unbreakable, longSubject]);
        expect(await phone.getByTestId("review-card-keep-title").innerText()).toContain(longBranch);
        for (const id of ["review-card-keep-confirm", "review-card-keep-cancel"]) expect((await phone.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
        expect(await unnamed(phone, "[data-testid=review-card]")).toEqual([]);
        expect(await fits(phone)).toBe(true);
        await Bun.sleep(1_000);
        for (const id of ["review-card-keep-confirm", "review-card-keep-cancel"]) expect([id, await reachable(phone, id)]).toEqual([id, { inside: true, hit: id }]);
        await shot(phone, `rk-04-long-${view.width}-${view.language}${view.dark ? "-dark" : ""}`);
      }
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

mac("RK-05 a card kept from another device while this page still shows the button: the tap is told so and the card then says it was kept", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      const start = await mainAt(repo), tip = await mainAt(repo, "ox/clock");
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 20_000 });
      // Another device keeps it first.
      expect((await f.api(`/api/conversations/${chat}/review/${card!.entry}/keep`, "POST", { from: start })).status).toBe(200);
      expect(await mainAt(repo)).toBe(tip);
      await phone.getByTestId("review-card-keep").click();
      expect(await shown(toasts(phone).first())).toBe("This was already kept.");
      await phone.getByTestId("review-card-kept").waitFor({ state: "visible", timeout: 10_000 });
      expect(await phone.getByTestId("review-card-keep").count()).toBe(0);
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 300_000);

mac("RK-06 a repository whose default branch is master says master; a card kept after an earlier one that was not says how many earlier commits it carries", async () => {
  let repo = await homeWithClock();
  try {
    await repo.git("branch", "-m", "main", "master");
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 20_000 });
      await phone.getByTestId("review-card-keep").click();
      expect(await shown(phone.getByTestId("review-card-keep-title"))).toBe("Move master to the work on ox/clock?");
      await phone.getByTestId("review-card-keep-confirm").click();
      await phone.getByTestId("review-card-kept").waitFor({ state: "visible", timeout: 10_000 });
      expect(await phone.getByTestId("review-card-kept").innerText()).toMatch(/^Kept on master · /);
      expect(await mainAt(repo, "master")).toBe(await mainAt(repo, "ox/clock"));
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
  // The first card is never answered: keeping the second brings its two commits along, and says so.
  repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      await request(2, () => moreWork(repo));
      const [, second] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, second!.entry, "approved")).status).toBe(200);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      await phone.getByTestId("review-card-keep").waitFor({ state: "visible", timeout: 20_000 });
      await phone.getByTestId("review-card-keep").click();
      await phone.getByTestId("review-card-keep-panel").waitFor({ state: "visible", timeout: 10_000 });
      expect(await phone.getByTestId("review-card-keep-numbers").innerText()).toBe("3 commits · 2 files · +7 −0");
      expect(await phone.getByTestId("review-card-keep-commit").allInnerTexts()).toEqual(["Show the seconds", "Add the test", "Add the clock"]);
      expect(await phone.getByTestId("review-card-keep-earlier").innerText()).toBe("That includes 2 earlier commits already on the branch.");
      await Bun.sleep(1_000);
      for (const id of ["review-card-keep-confirm", "review-card-keep-cancel"]) expect([id, await reachable(phone, id)]).toEqual([id, { inside: true, hit: id }]);
      await shot(phone, "rk-06-earlier-en-390");
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

/** Holds the Host's answer to the page's Keep calls of one kind until `release()`, so that what the page shows while the Host works can be read. */
async function held(page: Page, method: "GET" | "POST") {
  let release!: () => void, asked = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const pattern = /\/review\/\d+\/keep$/;
  const handler = async (route: Route) => { if (route.request().method() === method) { asked += 1; await gate; } await route.continue(); };
  await page.route(pattern, handler);
  return { release, get asked() { return asked; }, stop: () => page.unroute(pattern, handler) };
}

mac("RK-07 while the Host reads what would move and while it moves main (about two seconds each on a Mac), the button says what is going on and cannot be pressed twice; English at 390, then Chinese dark", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      const words = { en: { keep: "Keep on main", look: "Checking…", move: "Keeping…" }, zh: { keep: "并入 main", look: "正在检查…", move: "正在并入…" } };
      for (const [index, language] of (["en", "zh"] as const).entries()) {
        await request(index + 1, () => index === 0 ? clockWork(repo) : moreWork(repo));
        const card = (await cardsOf(f, chat))[index]!;
        expect((await answerCard(f, chat, card.entry, "approved")).status).toBe(200);
        const phone = await open(f, f.phone, 390, chat, { language, dark: language === "zh", touch: true });
        const keep = phone.getByTestId("review-card-keep");
        await keep.waitFor({ state: "visible", timeout: 20_000 });
        expect(await keep.innerText()).toBe(words[language].keep);
        const labelOf = (id: string, label: string) => phone.waitForFunction(([testid, want]) => document.querySelector(`[data-testid=${testid}]`)?.textContent === want, [id, label] as const, { timeout: 10_000 });
        // The Host is reading what would move: the button says so, and pressing it again asks nothing more.
        const reading = await held(phone, "GET");
        await keep.click();
        await labelOf("review-card-keep", words[language].look);
        expect(await keep.isDisabled()).toBe(true);
        await keep.dispatchEvent("click");
        await shot(phone, `rk-07-looking-${language}-390`);
        reading.release();
        await phone.getByTestId("review-card-keep-panel").waitFor({ state: "visible", timeout: 10_000 });
        expect(reading.asked).toBe(1);
        await reading.stop();
        // Cancel brings the button back in its own words.
        await phone.getByTestId("review-card-keep-cancel").click();
        await keep.waitFor({ state: "visible", timeout: 10_000 });
        expect(await keep.innerText()).toBe(words[language].keep);
        expect(await keep.isEnabled()).toBe(true);
        // The Host is moving main: the confirm button says so, Cancel cannot be pressed meanwhile, and the card says it was kept once the Host has answered.
        await keep.click();
        const confirm = phone.getByTestId("review-card-keep-confirm");
        await confirm.waitFor({ state: "visible", timeout: 10_000 });
        const moving = await held(phone, "POST");
        await confirm.click();
        await labelOf("review-card-keep-confirm", words[language].move);
        expect(await confirm.isDisabled()).toBe(true);
        expect(await phone.getByTestId("review-card-keep-cancel").isDisabled()).toBe(true);
        await confirm.dispatchEvent("click");
        await shot(phone, `rk-07-moving-${language}-390`);
        moving.release();
        await phone.waitForFunction(count => document.querySelectorAll("[data-testid=review-card-kept]").length === count, index + 1, { timeout: 10_000 });
        expect(moving.asked).toBe(1);
        await moving.stop();
      }
      expect(await mainAt(repo)).toBe(await mainAt(repo, "ox/clock"));
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

mac("RK-07b a read or a move whose answer is lost leaves the buttons in their own words and pressable again, and moves nothing", async () => {
  const repo = await homeWithClock();
  try {
    await fixture(async f => {
      const { chat, request } = await world(f);
      await request(1, () => clockWork(repo));
      const [card] = await cardsOf(f, chat);
      expect((await answerCard(f, chat, card!.entry, "approved")).status).toBe(200);
      const start = await mainAt(repo);
      const phone = await open(f, f.phone, 390, chat, { touch: true });
      const keep = phone.getByTestId("review-card-keep");
      await keep.waitFor({ state: "visible", timeout: 20_000 });
      const pattern = /\/review\/\d+\/keep$/;
      const lost = { count: 0 };
      const lose = (method: "GET" | "POST") => async (route: Route) => { if (route.request().method() === method) { lost.count += 1; await route.abort(); } else await route.continue(); };
      const lostBy = async (count: number) => { const until = Date.now() + 10_000; while (lost.count < count && Date.now() < until) await Bun.sleep(40); expect(lost.count).toBe(count); };
      /** The button whose label and state are read: once its own words are back and it can be pressed. */
      const itself = (id: string, label: string) => phone.waitForFunction(([testid, want]) => { const control = document.querySelector<HTMLButtonElement>(`[data-testid=${testid}]`); return !!control && control.textContent === want && !control.disabled; }, [id, label] as const, { timeout: 10_000 });
      // The answer to the read is lost: the button is "Keep on main" again, and pressing it works.
      const reading = lose("GET");
      await phone.route(pattern, reading);
      await keep.click();
      await lostBy(1);
      await itself("review-card-keep", "Keep on main");
      // The error stays until it is dismissed, and it sits over the card's lower edge.
      await phone.getByTestId("toast-dismiss").click();
      await phone.getByTestId("toast-error").waitFor({ state: "detached", timeout: 10_000 });
      await phone.unroute(pattern, reading);
      await keep.click();
      const confirm = phone.getByTestId("review-card-keep-confirm");
      await confirm.waitFor({ state: "visible", timeout: 10_000 });
      // The answer to the move is lost: the panel is as it was, its buttons in their own words and pressable, and main has not moved.
      const moving = lose("POST");
      await phone.route(pattern, moving);
      await confirm.click();
      await lostBy(2);
      await itself("review-card-keep-confirm", "Keep on main");
      await itself("review-card-keep-cancel", "Cancel");
      expect(await mainAt(repo)).toBe(start);
      await phone.unroute(pattern, moving);
    }, { HOME: repo.home, ...keepOn });
  } finally { await cleanUp(repo.home); }
}, 600_000);

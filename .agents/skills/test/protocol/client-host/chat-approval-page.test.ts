import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";
import { fixture, shot, unnamed, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0118 (OPENOX_APPROVE_CHAT, CA-P1 and CA-P2): the command's card in the page with its fifth answer, and the Commands sheet's line with Ask again, on the Mac browser at 1280 (English, light) and a paired phone at 390
 * (Chinese, dark). Real commands in a real sandbox with a scripted model; the Host's own tests of the approval are in chat-approval.test.ts. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type World = { f: Fixture;
  /** The model's next request runs this command in the shared folder My Project (whose id, My-Project, is not its name). */
  script(command: string): void;
  /** A new chat (open on the page `open` gives) or a message in the chat `chat`. */
  chat(): Promise<number>;
  send(chat: number): Promise<void>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void>;
  results: string[] };

async function chatting(work: (world: World) => Promise<void>, extra: Record<string, string> = {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-chat-approval-page-")));
  await mkdir(join(home, "My Project"), { recursive: true });
  try {
    await fixture(async f => {
      const sources: string[] = [], results: string[] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        return callTool("execute", { purpose: "Run the tests", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/My Project", access: "readWrite" })).status).toBe(201);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const script = (command: string) => {
        sources.push(`const r = await ox.code.run({ purpose: "Run the tests", folder: "My-Project", command: ${JSON.stringify(command)} }).then(value => value, error => ({ error: error.code }));\nreturn "R:" + JSON.stringify(r) + ":R";`);
      };
      const chat = async () => (await f.json<any>("/api/conversations", "POST", {})).id as number;
      const send = async (id: number) => { await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" }); };
      await f.api("/api/settings/show-activity", "PUT", { enabled: true });
      await work({ f, script, chat, send, until, results });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1", ...extra }, { browser: true });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

const open = (f: Fixture, cookie: string, width: number, chat: number, options: OpenOptions = {}) => f.open(cookie, width, { ...options, hash: `#/c/${chat}` });
/** Everything in the card and the sheet is inside the screen. */
const fits = (page: Page, root: string) => page.evaluate(selector => {
  const outside = [...document.querySelectorAll<HTMLElement>(`${selector}, ${selector} *`)].filter(element => element.getClientRects().length && element.getBoundingClientRect().right > innerWidth + 0.5 && !element.closest("pre"));
  return document.documentElement.scrollWidth <= innerWidth && outside.length === 0;
}, root);
const buttonsOf = (card: ReturnType<Page["getByTestId"]>) => card.locator(".request-options button").evaluateAll(nodes => nodes.map(node => {
  const box = node.getBoundingClientRect();
  return { id: node.getAttribute("data-testid"), text: node.textContent!.trim(), height: box.height, right: box.right, disabled: (node as HTMLButtonElement).disabled };
}));

const ids = ["approval-approve", "approval-approve-for-this-task", "approval-approve-for-this-chat", "approval-always-approve", "approval-deny"];
const looks = [
  { name: "mac-en-light", cookie: (f: Fixture) => f.mac, width: 1280, options: {} as OpenOptions,
    words: ["Approve", "Approve for this task", "Approve for this chat", "Always approve", "Deny"], answered: "Approved for this chat", line: "Commands in My Project are approved for this chat.", again: "Ask again", againName: "Ask again before commands in My Project",
    historyLabel: "Run a command in a shared folder · this chat" },
  { name: "phone-zh-dark", cookie: (f: Fixture) => f.phone, width: 390, options: { language: "zh", dark: true, touch: true } as OpenOptions,
    words: ["批准", "仅批准当前任务", "仅批准当前对话", "始终批准", "拒绝"], answered: "已批准，仅限本次对话", line: "本次对话已批准在 My Project 中运行命令。", again: "重新询问", againName: "运行 My Project 中的命令前重新询问",
    historyLabel: "在共享文件夹中运行命令 · 本次对话" },
];

mac("CA-P1 the command's card has five buttons in order, in English at 1280 and in Chinese, dark, at 390 with buttons of 44 points, and the answered card says it was for the chat", async () => {
  for (const look of looks) {
    await chatting(async world => {
      const id = await world.chat();
      const page = await open(world.f, look.cookie(world.f), look.width, id, look.options);
      await page.getByTestId("composer-input").waitFor({ timeout: 15_000 });
      world.script("echo one");
      await world.send(id);
      const card = page.getByTestId("pending-approval");
      await card.waitFor({ timeout: 15_000 });
      await shot(page, `ca-p1-card-${look.name}`);
      const buttons = await buttonsOf(card);
      expect(buttons.map(button => button.id)).toEqual(ids);
      expect(buttons.map(button => button.text)).toEqual(look.words);
      expect(buttons.every(button => !button.disabled && button.right <= look.width + 0.5)).toBe(true);
      if (look.options.touch) expect(Math.min(...buttons.map(button => button.height))).toBeGreaterThanOrEqual(44);
      expect(await unnamed(page, "[data-testid=pending-approval]")).toEqual([]);
      expect(await fits(page, "[data-testid=pending-approval]")).toBe(true);
      await card.getByTestId("approval-approve-for-this-chat").click();
      await world.until(() => world.results.length === 1, "the command to end");
      // Answered, the card is one of the request's steps: its answer says that it was for the chat.
      await page.getByTestId("activity-toggle").first().click({ timeout: 15_000 });
      const answered = page.getByTestId("activity-card").first();
      await answered.waitFor({ timeout: 15_000 });
      expect((await answered.locator(".step-answer").innerText()).trim()).toBe(look.answered);
      await shot(page, `ca-p1-answered-${look.name}`);
      // The next message of the chat asks nothing.
      world.script("echo two");
      await world.send(id);
      await world.until(() => world.results.length === 2, "the second request to end");
      expect(await page.getByTestId("pending-approval").count()).toBe(0);
    });
  }
}, 300_000);

mac("CA-P2 the Commands sheet says the folder is approved for this chat, with Ask again, which takes the line away and brings the card back; with the gate off there is no line", async () => {
  for (const look of looks) {
    await chatting(async world => {
      const id = await world.chat();
      const page = await open(world.f, look.cookie(world.f), look.width, id, look.options);
      await page.getByTestId("composer-input").waitFor({ timeout: 15_000 });
      world.script("echo one");
      await world.send(id);
      await page.getByTestId("pending-approval").getByTestId("approval-approve-for-this-chat").click({ timeout: 15_000 });
      await world.until(() => world.results.length === 1, "the command to end");
      await page.getByTestId("run-card-open").click({ timeout: 15_000 });
      const sheet = page.getByTestId("run-sheet");
      await sheet.waitFor({ state: "visible" });
      await page.waitForFunction(() => document.querySelector("dialog.run-sheet")!.getAnimations().length === 0);
      const line = sheet.getByTestId("run-approval");
      await line.waitFor({ state: "visible", timeout: 15_000 });
      expect((await line.getByTestId("run-approval-text").innerText()).trim()).toBe(look.line);
      const again = line.getByTestId("run-approval-end");
      expect((await again.innerText()).trim()).toBe(look.again);
      // Each line's button names its folder, as several folders can be approved at once.
      expect(await again.getAttribute("aria-label")).toBe(look.againName);
      if (look.options.touch) expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await unnamed(page, "[data-testid=run-sheet]")).toEqual([]);
      expect(await fits(page, "dialog.run-sheet[open]")).toBe(true);
      await shot(page, `ca-p2-sheet-${look.name}`);
      // Ask again: the line goes, and the next command asks as it did at first.
      await again.click();
      await sheet.getByTestId("run-approval").waitFor({ state: "detached", timeout: 15_000 });
      await sheet.getByTestId("run-sheet-close").click();
      world.script("echo two");
      await world.send(id);
      const card = page.getByTestId("pending-approval");
      await card.waitFor({ timeout: 15_000 });
      expect((await buttonsOf(card)).map(button => button.id)).toEqual(ids);
      await card.getByTestId("approval-deny").click();
      await world.until(() => world.results.length === 2, "the second request to end");
    });
  }
  // The gate off: four buttons, and a sheet with no line.
  await chatting(async world => {
    const id = await world.chat();
    const page = await open(world.f, world.f.mac, 1280, id);
    await page.getByTestId("composer-input").waitFor({ timeout: 15_000 });
    world.script("echo one");
    await world.send(id);
    const card = page.getByTestId("pending-approval");
    await card.waitFor({ timeout: 15_000 });
    expect((await buttonsOf(card)).map(button => button.id)).toEqual(ids.filter(item => item !== "approval-approve-for-this-chat"));
    await card.getByTestId("approval-approve").click();
    await world.until(() => world.results.length === 1, "the command to end");
    await page.getByTestId("run-card-open").click({ timeout: 15_000 });
    await page.getByTestId("run-sheet").waitFor({ state: "visible" });
    await page.getByTestId("run-command").waitFor({ timeout: 15_000 });
    expect(await page.getByTestId("run-approval").count()).toBe(0);
  }, { OPENOX_APPROVE_CHAT: "0" });
}, 300_000);

mac("CA-P3 the approvals history lists the answer and the command it let through under one label, in English at 1280 and in Chinese, dark, at 390", async () => {
  for (const look of looks) {
    await chatting(async world => {
      const id = await world.chat();
      const page = await open(world.f, look.cookie(world.f), look.width, id, look.options);
      await page.getByTestId("composer-input").waitFor({ timeout: 15_000 });
      world.script("echo one");
      await world.send(id);
      await page.getByTestId("pending-approval").getByTestId("approval-approve-for-this-chat").click({ timeout: 15_000 });
      await world.until(() => world.results.length === 1, "the command to end");
      world.script("echo two");
      await world.send(id);
      await world.until(() => world.results.length === 2, "the second request to end");
      await page.getByTestId("agent-presence-avatar").click({ timeout: 15_000 });
      await page.getByTestId("muse-agent-approvals").click({ timeout: 15_000 });
      const list = page.getByTestId("muse-history-list");
      await list.waitFor({ timeout: 15_000 });
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="muse-history-list"] strong').length >= 2, null, { timeout: 15_000 });
      expect(await list.locator("strong").allInnerTexts()).toEqual([look.historyLabel, look.historyLabel]);
      await shot(page, `ca-p3-history-${look.name}`);
    });
  }
}, 300_000);

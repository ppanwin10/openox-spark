import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, latestRelease, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { macWorkspaceCaller } from "./fixtures/workspace-caller";
import { newChat, view } from "./fixtures/held-model";
import { ask, call, remarks, said, script, useTeller, type Teller } from "./fixtures/telling";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0302: the chat shows the reply and only the steps that matter (QS-20–QS-29 and QS-48: the page), with "Show activity" on (decision 0304).
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_UI_POLISH: "1" };
const showSteps = (f: Fixture) => f.api("/api/settings/show-activity", "PUT", { enabled: true });
const withModel = (work: (f: Fixture, teller: Teller) => Promise<void>, extra: Record<string, string> = on) => fixture(async f => { const teller = await useTeller(f); await showSteps(f); await work(f, teller); }, extra, { name: "quiet-steps-page" });
const list = (purpose: string) => script(purpose, `return await ox.fs.list({ purpose: ${JSON.stringify(purpose)}, path: "/" });`);
const save = (purpose: string, path: string) => script(purpose, `return await ox.fs.write({ purpose: ${JSON.stringify(purpose)}, path: ${JSON.stringify(path)}, content: "一" });`);
const goal = (title: string) => call("ox_goal_create", { purpose: "Note the goal", title, outcome: title });
const remark = "Couldn't see it on the first try; retrying.";
const reply = `清单写好了：\n\n- 共有 **3 份**文件。\n- 放在首页，随时能打开。`;
const work0 = () => [[list("看有哪些文件")], [{ think: "I need the list again, it was cut off." }, remark, list("再看一次")], [save("写好清单", "清单.md")], [goal("清单")], [reply]] as Parameters<typeof ask>[3];
const messages = (page: Page) => page.getByTestId("agent-message");
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const phone: OpenOptions = { touch: true };
const opened = async (f: Fixture, id: number, width = 390, options: OpenOptions = phone) => { const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash: `#/c/${id}` }); await page.getByTestId("user-message").first().waitFor(); return page; };
/** Everything the agent's bubbles have ever shown, letter by letter, from here on. */
const watchBubbles = (page: Page) => page.evaluate(() => {
  const seen = new Set<string>(); Reflect.set(window, "__bubbles", seen);
  const look = () => { for (const bubble of document.querySelectorAll<HTMLElement>("[data-testid=agent-message]")) if (bubble.innerText.trim()) seen.add(bubble.innerText.trim()); };
  new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true }); look();
});
const bubbles = (page: Page) => page.evaluate(() => [...Reflect.get(window, "__bubbles") as Set<string>]);

test("QS-20 the chat has one reply and one row of steps, in the language of the message although the interface has another; opened, it lists what matters in plain words, and all details are one tap further", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "把文件整理成一份清单", work0());
    for (const [width, options] of [[390, { ...phone, language: "en" }], [1280, { language: "en", dark: true }]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options), row = page.getByTestId("activity-toggle");
      await row.waitFor();
      expect(await messages(page).count()).toBe(1);
      expect(await messages(page).innerText()).toContain("共有 3 份文件");
      expect([await row.count(), (await row.innerText()).trim()]).toEqual([1, "处理过程 · 2 个步骤"]);
      await shot(page, `quiet-row-${width}`);
      await row.click();
      expect(await page.getByTestId("activity-step").allInnerTexts()).toEqual(["看有哪些文件", "写好清单"]);
      const steps = page.locator(".activity-steps"), shown = await steps.innerText();
      expect(shown).not.toMatch(/execute|ox[._]|代码|Code|Note the goal|再看一次|first try|cut off/);
      expect(await row.getAttribute("aria-expanded")).toBe("true");
      await shot(page, `quiet-steps-${width}`);
      const all = page.getByTestId("activity-all");
      expect((await all.innerText()).trim()).toBe("全部细节");
      await all.click();
      const everything = await steps.innerText();
      for (const text of [remark, "I need the list again, it was cut off.", "再看一次", "Note the goal", "ox.fs.write", "代码", "推理"]) expect(everything).toContain(text);
      expect(await all.getAttribute("aria-expanded")).toBe("true");
      await shot(page, `quiet-details-${width}`);
      await all.click();
      expect(await steps.innerText()).not.toContain(remark);
      // Nothing runs out of the window.
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await page.context().close();
    }
    const english = await ask(f, teller, "Please make a list of the files", [[save("Write the list", "list.md")], ["The list is ready."]]);
    const page = await opened(f, english.id, 390, { ...phone, language: "zh" });
    expect((await page.getByTestId("activity-toggle").innerText()).trim()).toBe("Activity · 1 step");
    await page.getByTestId("activity-toggle").click();
    expect((await page.getByTestId("activity-all").innerText()).trim()).toBe("All details");
    await page.context().close();
    // A label in the wrong language gives way to a plain one, and stands in the details.
    const wrong = await ask(f, teller, "再看一遍文件", [[list("Look at the files")], ["看过了。"]]), again = await opened(f, wrong.id, 390, { ...phone, language: "zh" });
    await again.getByTestId("activity-toggle").click();
    expect(await again.getByTestId("activity-step").allInnerTexts()).toEqual(["查看文件"]);
    await again.getByTestId("activity-all").click();
    expect(await again.locator(".activity-steps").innerText()).toContain("Look at the files");
    await again.context().close();
  });
}, 120_000);

test("QS-21 the line under the name says what goes on in the language of the message; the agent's own bookkeeping is thinking", async () => {
  await withModel(async (f, teller) => {
    let goOn = () => {}; const held = new Promise<void>(resolve => { goOn = resolve; });
    const chat = await newChat(f);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "先打个招呼" });
    await f.until(() => view(f, chat), value => !value.busy);
    const page = await opened(f, chat, 390, { ...phone, language: "en" }), status = page.getByTestId("agent-presence-status");
    teller.answers = [[{ until: held }, script("算一算", `const end = Date.now() + 1500; while (Date.now() < end) {} return 1;`)], ["算好了。"]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "帮我算一下" });
    await status.filter({ hasText: "正在想" }).waitFor();
    expect(await page.getByTestId("working").getAttribute("aria-label")).toBe("正在想");
    goOn();
    await messages(page).filter({ hasText: "算好了" }).waitFor();
    // What a step is called while it runs follows the message as well, and the agent's own bookkeeping isn't "setting it up".
    await f.until(() => view(f, chat), value => !value.busy);
    let running = { name: "ox_computer_observe", purpose: "看一下" };
    await page.route(url => url.pathname === `/api/conversations/${chat}`, async route => {
      const response = await route.fetch(), shown = await response.json();
      const trace = shown.blocks.findLast((block: any) => block.kind.type === "thinking").kind.trace;
      trace.entries.push({ kind: "invocation", invocation: { id: "now", args: {}, outcome: { running: {} }, ...running } });
      await route.fulfill({ response, json: { ...shown, busy: true } });
    });
    const called = async (step: typeof running) => { running = step; await page.reload(); await status.filter({ hasText: /\S/ }).waitFor(); return (await status.innerText()).trim(); };
    expect(await called(running)).toBe("正在使用 Mac");
    expect(await called({ name: "ox_goal_update", purpose: "记一下" })).toBe("正在想");
    await page.unroute(url => url.pathname === `/api/conversations/${chat}`); await page.unrouteAll({ behavior: "ignoreErrors" }); await page.reload();
    goOn = () => {}; const again = new Promise<void>(resolve => { goOn = resolve; });
    teller.answers = [[{ until: again }], ["Done."]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "And now in English, please" });
    await status.filter({ hasText: "Thinking" }).waitFor();
    goOn();
  });
}, 120_000);

test("QS-22 a request with nothing but the agent's bookkeeping has no row of steps, and one with only a remark has a row to open it", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "记住这件事", [[goal("记住")], ["记住了。"]]);
    const page = await opened(f, id);
    await messages(page).filter({ hasText: "记住了" }).waitFor();
    expect(await page.getByTestId("activity").count()).toBe(0);
    await ask(f, teller, "再记一件", [["Noting it down first.", script("看目标", `return await ox.goal.list({ purpose: "看目标" });`)], ["也记住了。"]], id);
    await messages(page).filter({ hasText: "也记住了" }).waitFor();
    const row = page.getByTestId("activity-toggle");
    expect((await row.innerText()).trim()).toBe("处理过程");
    await row.click(); await page.getByTestId("activity-all").click();
    expect(await page.locator(".activity-steps").innerText()).toContain("Noting it down first.");
  });
}, 120_000);

test("QS-23 while the agent works, no bubble ever shows a remark, not even its first letters; the reply is written out as it comes", async () => {
  await withModel(async (f, teller) => {
    const chat = await newChat(f);
    teller.answers = [["你好！"]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "你好" });
    await f.until(() => view(f, chat), value => !value.busy);
    const page = await opened(f, chat); await messages(page).filter({ hasText: "你好！" }).waitFor();
    await watchBubbles(page);
    let goOn = () => {}; const held = new Promise<void>(resolve => { goOn = resolve; });
    let finish = () => {}; const writing = new Promise<void>(resolve => { finish = resolve; });
    teller.answers = [[remark, { until: held }, list("看文件")], ["Still nothing here.", list("再看一次")], [reply, "\n\n还有一段", { until: writing }, "，写完了。"]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "看看文件" });
    await page.getByTestId("working").waitFor(); await page.waitForTimeout(500);
    expect(await bubbles(page)).toEqual(["你好！"]);
    goOn();
    await messages(page).filter({ hasText: "还有一段" }).waitFor();
    expect(await messages(page).filter({ hasText: "写完了" }).count()).toBe(0);
    finish();
    await messages(page).filter({ hasText: "写完了" }).waitFor();
    await f.until(() => view(f, chat), value => !value.busy);
    const all = (await bubbles(page)).join("\n");
    expect(all).not.toMatch(/Couldn|first try|Still|nothing here/);
    expect(await messages(page).count()).toBe(2);
  });
}, 120_000);

test("QS-24 copying a reply takes the reply, not the remarks before it; after a reload, and when the Host is away, the chat reads the same", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "把文件整理成一份清单", work0());
    const page = await opened(f, id, 1280, { language: "en" }), part = page.locator(".message-part").last();
    await part.hover();
    await part.getByTestId("message-more").click();
    await page.getByTestId("copy-reply").click();
    const copied = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
    if (copied !== null) expect(copied).toBe(reply);
    const seen = async () => [await messages(page).allInnerTexts(), (await page.getByTestId("activity-toggle").innerText()).trim()];
    const before = await seen();
    await page.reload(); await page.getByTestId("activity-toggle").waitFor();
    expect(await seen()).toEqual(before);
  });
}, 120_000);

test("QS-25 a request that ended without a word says so and what to do", async () => {
  await withModel(async (f, teller) => {
    const { id, shown } = await ask(f, teller, "现在怎么样了？", [[list("看进度")], [{ think: "看过了。" }, goal("等")], [], []]);
    expect([said(shown), remarks(shown)]).toEqual([["这次没有收到回复。可以再问一句。"], []]);
    const page = await opened(f, id);
    await messages(page).filter({ hasText: "这次没有收到回复。可以再问一句。" }).waitFor();
    // Nothing under it that looks as if more were coming.
    expect(await page.locator(".reply-actions, [data-testid=working]").count()).toBe(0);
    await shot(page, "quiet-no-reply");
  });
}, 120_000);

test("QS-26 without the gate the page shows every text and every step as before", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "把文件整理成一份清单", work0());
    const page = await opened(f, id, 390, { ...phone, language: "en" });
    await messages(page).filter({ hasText: "first try" }).waitFor();
    expect(await messages(page).count()).toBe(2);
    await page.getByTestId("activity-toggle").first().click();
    expect(await page.locator(".activity-steps").first().innerText()).toContain("execute");
    expect(await page.getByTestId("activity-all").count()).toBe(0);
  }, { ...on, OPENOX_CLEAR_STATUS: "0" });
}, 120_000);

test.if(process.platform === "darwin")("QS-27, QR-07 the app's own views, on the Mac and the iPhone, list the same steps in the same words, keep the rest one press further, and show what a sent reply answers", async () => {
  const work = await mkdtemp(join(tmpdir(), "steps-views-"));
  try {
    const app = await macWorkspaceCaller(work, "workspace-steps");
    await fixture(async f => {
      await showSteps(f);
      const teller = await useTeller(f), first = (await ask(f, teller, "Hello", [["Hello!"]])).id, aside = "Nothing new in the first part; moving on.";
      await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! });
      const { id, shown } = await ask(f, teller, "把文件整理成一份清单", work0());
      // Its steps are more than fit on the screen, with a remark near the top.
      const long = await ask(f, teller, "再仔细看一遍", Array.from({ length: 15 }, (_, index) => index === 14 ? ["都看完了。"] : [...index === 1 ? [aside] : [], list(`看第 ${index + 1} 部分`)]), id);
      const kept = long.shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).findLast((entry: any) => entry.said).said.source, answered = shown.blocks.at(-1).kind.items[0].source;
      const answer = async (text: string, source: string) => {
        const { messageActions } = await view(f, id);
        teller.answers = [["好的，知道了。"]];
        await f.json(`/api/conversations/${id}/messages`, "POST", { text, requestId: crypto.randomUUID(), reply: messageActions.targets[source].ref });
        await f.until(() => view(f, id), value => !value.busy && value.blocks.some((block: any) => block.kind.text === text));
      };
      await answer("这句是什么？", kept); await answer("放哪了？", answered);
      await writeFile(join(work, "launch.json"), JSON.stringify({ dataDirectory: join(work, "data"), port: Number(new URL(f.origin).port), name: "This Mac", environment: {} }));
      const run = Bun.spawn([app, "-OpenOxAutomation", "YES", "-EphemeralWorkspace", "YES", "-StateDirectory", work, "-LocalHostHome", work, "-localHostAutoStart", "NO"],
        { cwd: work, stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.mac, latestRelease, first, chat: id, shots })]), stdout: "pipe", stderr: "inherit", timeout: 120_000 });
      const said = await new Response(run.stdout).text();
      expect(await run.exited).toBe(0);
      const facts = JSON.parse(said.trim().split("\n").at(-1)!);
      expect(facts.requests[0]).toEqual({ title: "处理过程 · 2 个步骤", listed: ["看有哪些文件", "写好清单"], all: expect.arrayContaining(["execute", "ox.fs.list", "ox.fs.write", "ox_goal_create"]), remarks: [remark], language: "zh-Hans", recorded: true });
      expect(facts.requests.slice(1).map((request: any) => [request.quote ?? null, request.recorded])).toEqual([[null, true], [aside, false], ["清单写好了： 共有 3 份文件。 放在首页，随时能打开。", false]]);
      expect(facts.replies).toEqual([reply, "都看完了。", "好的，知道了。", "好的，知道了。"]);
      expect(facts.seen).toEqual(["pressed 1", "pressed 1", "marks the remark", "marks the message", "The original message was changed or deleted.", "opens its steps", "closed, they are away", "off, they are away"]);
    }, { ...on, OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_DESKTOP_SHELL: "1",
      OPENOX_STEER_RUN: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_CHAT_SETTINGS: "1", OPENOX_DEVICE_CONTINUITY: "1" }, { browser: false, name: "quiet-steps-mac" });
  } finally { await rm(work, { recursive: true, force: true }); }
}, 300_000);

test("QS-48 as on December 27: a full reply beside ox_goal_update is on the page, on the Mac and the iPhone, whether its words arrive or come back as reasoning only; a remark in the same chat stays with the steps, one tap away", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "记个目标：等应用测完", [[goal("等应用测完")], ["记下了。"]]);
    const saved = async () => (await f.json<any>("/api/goals")).goals[0] as { id: string; revision: number; notes: string };
    const before = await saved(), update = (notes: string, later = 0) => call("ox_goal_update", { purpose: "Update goal progress", id: before.id, expectedRevision: before.revision + later, notes });
    const full = (what: string) => `${what}两边都看过了：\n\n- **网站：** 新版已经上线，旧链接还能打开。\n- **应用：** 还在测试，今晚会有结果。\n\n你要是想先试，从网站开始。`;
    // Its words arrive, and nothing comes after the update.
    const arrived = teller.requests.length;
    await ask(f, teller, "两边怎么样了", [[list("看两边的进度")], [remark, list("再看一次")], [full("第一次："), update("网站已上线")], []], id);
    expect(teller.requests.length - arrived).toBe(4);
    // What was stored that day: a summary as reasoning beside the update, once more an update, and an end without a word.
    await ask(f, teller, "你怎么没回我消息", [[list("看两边的进度")], [{ think: "告诉他两边的进度，从网站开始试。" }, update("应用今晚有结果", 1)], [update("等他试用", 2)], [{ think: "The reply is above, so I end here." }], [full("第二次：")]], id);
    // The updates themselves went through.
    expect([(await saved()).revision, (await saved()).notes]).toEqual([before.revision + 3, "等他试用"]);
    for (const [width, options] of [[1280, { language: "zh" }], [390, { ...phone, language: "zh", dark: true }]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options), plain = (text: string) => text.replaceAll("**", "").replace(/^- /gm, "").replace(/\s+/g, "");
      await messages(page).filter({ hasText: "第二次" }).waitFor();
      const shown = (await messages(page).allInnerTexts()).map(plain);
      expect(shown).toEqual(["记下了。", plain(full("第一次：")), plain(full("第二次："))]);
      // The whole of it, not cut and not behind something to open.
      for (const which of ["第一次", "第二次"]) { const last = messages(page).filter({ hasText: which }).getByText("你要是想先试，从网站开始。"); await last.scrollIntoViewIfNeeded(); expect(await last.isVisible()).toBe(true); }
      await shot(page, `quiet-december-27-${width}`);
      // The remark is no message, and one tap further it is there.
      const first = page.getByTestId("activity-toggle").first();
      await first.click(); await page.getByTestId("activity-all").first().click();
      expect(await page.locator(".activity-steps").first().innerText()).toContain(remark);
      await page.context().close();
    }
  });
}, 120_000);

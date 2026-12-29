import { expect, test } from "bun:test";
import { join } from "node:path";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { newChat, view } from "./fixtures/held-model";
import { ask, call, lastResult, remarks, said, script, useTeller, type Piece, type Teller } from "./fixtures/telling";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0304: the chat shows replies, its steps only on request, and a skill in one small line (SV-01–SV-13).
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_UI_POLISH: "1", OPENOX_NATIVE_APPS: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_AGENT_PRESENCE: "1", OPENOX_CHAT_SETTINGS: "1" };
const withModel = (work: (f: Fixture, teller: Teller) => Promise<void>, extra: Record<string, string> = {}) => fixture(async f => work(f, await useTeller(f)), { ...on, ...extra }, { name: "replies-and-skills" });
const list = (purpose: string) => script(purpose, `return await ox.fs.list({ purpose: ${JSON.stringify(purpose)}, path: "/" });`);
const read = (path: string, purpose = "看一下怎么做") => script(purpose, `return await ox.fs.read({ purpose: ${JSON.stringify(purpose)}, path: ${JSON.stringify(path)} });`);
const goal = (title: string) => call("ox_goal_create", { purpose: "Note the goal", title, outcome: title });
const remark = "Couldn't see it on the first try; retrying.";
const reply = "清单写好了：\n\n- 共有 **3 份**文件。\n- 放在首页，随时能打开。";
const skill = (name: string, description: string, steps = "1. Open it.\n2. Read it.") => `---\nname: ${name}\ndescription: ${description}\n---\n${steps}\n`;
const keep = (f: Fixture, name: string, description = "整理一份清单。") => f.host.profile.writeFile(`skills/${name}/SKILL.md`, skill(name, description));
const phone: OpenOptions = { touch: true, language: "zh" }, desk: OpenOptions = { language: "zh" };
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const opened = async (f: Fixture, id: number, width = 390, options: OpenOptions = width < 600 ? phone : desk) => {
  const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash: `#/c/${id}` });
  page.setDefaultTimeout(8_000);
  await page.getByTestId("user-message").first().waitFor(); await page.waitForTimeout(400);
  return page;
};
const steps = (page: Page) => page.getByTestId("activity"), row = (page: Page) => page.getByTestId("activity-toggle"), messages = (page: Page) => page.getByTestId("agent-message"), line = (page: Page) => page.getByTestId("skill-line");
const setting = async (f: Fixture) => (await f.json<any>("/api/settings")).showActivity;
/** What the chat's data says about skills, in order. */
const told = (shown: any) => shown.blocks.flatMap((block: any) => (block.kind.items ?? []).flatMap((item: any) => item.skills ? [item.skills.changes] : []));

test("SV-01 a chat shows what was said and nothing of the steps, while the agent works and afterwards; with 显示处理过程 on they are all there, for old requests too and on every device at once", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "把文件整理成一份清单", [[list("看有哪些文件")], [remark, list("再看一次")], [goal("清单")], [reply]]);
    const [small, wide] = [await opened(f, id), await opened(f, id, 1280)];
    for (const page of [small, wide]) {
      expect(await messages(page).count()).toBe(1);
      expect(await messages(page).innerText()).toContain("共有 3 份文件");
      expect(await steps(page).count()).toBe(0);
      expect(await page.locator(".chat-stage").innerText()).not.toMatch(/处理过程|步骤|看有哪些文件|再看一次|first try|Note the goal/);
    }
    await shot(small, "only-reply-390"); await shot(wide, "only-reply-1280");
    // While it works, the line under the name says what it is doing; the chat still shows no step.
    let go!: () => void; const held = new Promise<void>(resolve => { go = resolve; });
    teller.answers = [[list("核对一遍文件")], [{ until: held }, "都在。"]];
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "再核对一遍" });
    await f.until(() => view(f, id), value => value.busy && JSON.stringify(value.blocks).includes("核对一遍文件"));
    for (const page of [small, wide]) {
      await page.getByTestId("user-message").nth(1).waitFor(); await page.waitForTimeout(500);
      expect([await steps(page).count(), await page.getByTestId("agent-presence-status").isVisible()]).toEqual([0, true]);
    }
    go(); await messages(small).nth(1).waitFor();
    // Turned on in Settings on the Mac, off as long as nobody did.
    expect(await setting(f)).toBe(false);
    await wide.evaluate(() => { location.hash = "#/settings/general"; });
    const toggle = wide.getByTestId("show-activity-switch");
    await toggle.waitFor();
    expect([await toggle.isChecked(), await toggle.getAttribute("aria-label")]).toEqual([false, "显示处理过程"]);
    await toggle.scrollIntoViewIfNeeded(); await shot(wide, "show-activity-1280");
    await toggle.click();
    await row(small).nth(1).waitFor();
    expect((await row(small).allInnerTexts()).map(text => text.trim())).toEqual(["处理过程 · 1 个步骤", "处理过程 · 1 个步骤"]);
    await row(small).first().click();
    expect(await small.getByTestId("activity-step").allInnerTexts()).toEqual(["看有哪些文件"]);
    // It stays so after a restart, and off again it is gone everywhere, also what was open.
    await f.restart();
    expect(await setting(f)).toBe(true);
    expect((await f.api("/api/settings/show-activity", "PUT", { enabled: false })).status).toBe(200);
    await small.waitForFunction(() => !document.querySelector("[data-testid=activity]"), null, { timeout: 15_000 });
    expect(await messages(small).count()).toBe(2);
    // Nobody changes it with anything but a plain yes or no.
    for (const body of [{ enabled: "yes" }, {}, { enabled: true, more: 1 }]) expect((await f.api("/api/settings/show-activity", "PUT", body)).status).toBe(400);
    expect(await setting(f)).toBe(false);
  });
}, 120_000);

test("SV-02 what is said is there whether the steps are shown or not: a full reply beside bookkeeping, that no reply came, an error, a card that waits and its answer, and what came of it", async () => {
  await withModel(async (f, teller) => {
    const full = "两边都看过了：\n\n- **网站：** 新版已经上线，旧链接还能打开。\n- **应用：** 还在测试，今晚会有结果。\n\n你要是想先试，从网站开始。";
    const { id } = await ask(f, teller, "两边怎么样了", [[list("看两边的进度")], [full, goal("等应用测完")], []]);
    await ask(f, teller, "然后呢？", [[list("看进度")], [{ think: "看过了。" }, goal("等")], [], []], id);
    await ask(f, teller, "每天早上八点提醒我喝水", [[script("定一个提醒", `return await ox.schedule.create({ purpose: "定一个提醒", name: "喝水", prompt: "提醒喝水", frequency: "daily", hour: 8, minute: 0, conversation: "current", request: "每天早上八点提醒我喝水" });`)], ["好，每天八点提醒你。"]], id);
    teller.answers = [[script("问一下放哪", `return await ox.user.choose({ purpose: "问一下放哪", body: "放在哪里？", options: ["首页", "文件夹"] });`)], ["放好了。"]];
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "把清单放好" });
    const waiting = await f.until(() => view(f, id), value => !!value.pendingPrompt);
    expect(waiting.pendingPrompt?.options).toEqual(["首页", "文件夹"]);
    for (const [width, options] of [[390, phone], [1280, desk]] as [number, OpenOptions][]) {
      const page = await opened(f, id, width, options);
      await messages(page).filter({ hasText: "你要是想先试，从网站开始。" }).waitFor();
      await messages(page).filter({ hasText: "这次没有收到回复。可以再问一句。" }).waitFor();
      await messages(page).filter({ hasText: "好，每天八点提醒你。" }).waitFor();
      await page.getByTestId("schedule-card").waitFor();
      await page.getByText("放在哪里？").last().waitFor();
      expect(await steps(page).count()).toBe(0);
      await shot(page, `never-hidden-${width}`);
      if (width === 1280) { await page.getByRole("button", { name: "首页", exact: true }).click(); await messages(page).filter({ hasText: "放好了。" }).waitFor(); await page.getByText("放在哪里？").last().waitFor(); }
      await page.context().close();
    }
    f.on("https://api.deepseek.com/chat/completions", () => Response.json({ error: { message: "Insufficient Balance", type: "unknown_error" } }, { status: 402 }));
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "再来一次" });
    await f.until(() => view(f, id), value => !value.busy);
    const page = await opened(f, id);
    await page.getByTestId("run-error").waitFor();
    expect(await steps(page).count()).toBe(0);
  });
}, 120_000);

test("SV-03 a quote that leads to a remark kept with the steps opens the steps of that one request, and closing them puts them away again", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "看看网站", [[list("看网站")], [remark, list("再看一次")], ["网站在线。"]]);
    const { shown } = await ask(f, teller, "看看应用", [[list("看应用")], ["应用在线。"]], id);
    const kept = shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).find((entry: any) => entry.said).said.source, { messageActions } = await view(f, id);
    teller.answers = [["第一次没看到，第二次看到了。"]];
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "这句是什么意思？", requestId: crypto.randomUUID(), reply: messageActions.targets[kept].ref });
    await f.until(() => view(f, id), value => !value.busy && JSON.stringify(value.blocks).includes("第二次看到了"));
    const page = await opened(f, id);
    expect(await steps(page).count()).toBe(0);
    await page.getByTestId("sent-quote").tap();
    await page.locator("[data-flash]").filter({ hasText: remark }).waitFor();
    expect(await steps(page).count()).toBe(1);
    expect(await page.getByTestId("activity-said").innerText()).toContain(remark);
    await row(page).tap();
    await steps(page).waitFor({ state: "detached" });
  }, { OPENOX_MESSAGE_ACTIONS: "1", OPENOX_DEVICE_CONTINUITY: "1" });
}, 90_000);

test("SV-04 a request's skills are told once each, with what happened to them: made is more than changed, changed more than used; the built-in ones, a failed look and a silent task aren't told", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes"); await keep(f, "tidy-photos");
    const used = (await ask(f, teller, "发一下笔记", [[read("skills/send-notes/SKILL.md")], [read("skills/send-notes/SKILL.md", "再看一眼"), read("skills/tidy-photos/SKILL.md")], ["发好了。"]])).shown;
    expect(told(used)).toEqual([[{ change: "used", names: ["send-notes", "tidy-photos"] }]]);
    // It's told with the reply, in the language of the request.
    const last = (shown: any) => { const { text, skills } = shown.blocks.at(-1).kind.items[0]; return [text, skills?.language]; };
    expect(last(used)).toEqual(["发好了。", "zh"]);
    const edit = (path: string) => script("改一步", `return await ox.fs.edit({ purpose: "改一步", path: ${JSON.stringify(path)}, edits: [{ oldText: "2. Read it.", newText: "2. Read it twice." }] });`);
    const changed = (await ask(f, teller, "Read it twice from now on", [[read("skills/send-notes/SKILL.md")], [edit("skills/send-notes/SKILL.md")], ["Done, twice."]])).shown;
    expect([told(changed), last(changed)]).toEqual([[[{ change: "updated", names: ["send-notes"] }]], ["Done, twice.", "en"]]);
    const write = (name: string) => script("写下来", `return await ox.fs.write({ purpose: "写下来", path: "skills/${name}/SKILL.md", content: ${JSON.stringify(skill("water-plants", "浇花。"))} });`);
    const made = (await ask(f, teller, "把浇花的步骤记成 skill", [[write("water-plants")], [read("skills/water-plants/SKILL.md"), read("skills/send-notes/SKILL.md")], [edit("skills/water-plants/SKILL.md")], ["记好了。"]])).shown;
    expect(told(made)).toEqual([[{ change: "created", names: ["water-plants"] }, { change: "used", names: ["send-notes"] }]]);
    const again = (await ask(f, teller, "重新写一遍浇花", [[write("water-plants")], ["重写了。"]])).shown;
    expect(told(again)).toEqual([[{ change: "updated", names: ["water-plants"] }]]);
    const none = (await ask(f, teller, "画个图", [[read("skills/visualize/SKILL.md")], [read("skills/not-there/SKILL.md")], ["画好了。"]])).shown;
    expect([told(none), said(none)]).toEqual([[], ["画好了。"]]);
  });
}, 90_000);

test("SV-05 a skill that was used is one small line right under the reply, in the language of the message, on the phone and the Mac; no card, whether the steps are shown or not; a tap on its name opens it", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "terminal-copilot-send-request", "让 Terminal 里的 Copilot 做一件事。");
    const { id } = await ask(f, teller, "让 Copilot 继续", [[list("看它在做什么")], [read("skills/terminal-copilot-send-request/SKILL.md")], ["已经发给它了。"]]);
    const english = (await ask(f, teller, "Tell Copilot to go on", [[read("skills/terminal-copilot-send-request/SKILL.md")], ["Sent."]])).id;
    for (const [width, options, dark] of [[390, phone, false], [1280, desk, false], [390, phone, true]] as [number, OpenOptions, boolean][]) for (const [chat, words] of [[id, "用了 skill：terminal-copilot-send-request"], [english, "Used skill: terminal-copilot-send-request"]] as const) {
      const page = await opened(f, chat, width, { ...options, dark });
      await line(page).waitFor();
      expect([(await line(page).innerText()).trim(), await line(page).count(), await page.getByTestId("skill-card").count()]).toEqual([words, 1, 0]);
      const at = await page.evaluate(() => { const line = document.querySelector<HTMLElement>('[data-testid="skill-line"]')!, bubble = [...document.querySelectorAll<HTMLElement>("[data-testid=agent-message] .message-text, [data-testid=agent-message] .markdown")].at(-1)!, box = line.getBoundingClientRect(), above = bubble.getBoundingClientRect(), style = getComputedStyle(line);
        return { below: box.top >= above.bottom, near: box.top - above.bottom < 16, size: parseFloat(style.fontSize) < parseFloat(getComputedStyle(bubble).fontSize), one: box.height < 34, inside: box.right <= innerWidth }; });
      if (chat === id) await shot(page, `skill-line-${width}${dark ? "-dark" : ""}`);
      expect({ width, words, ...at }).toEqual({ width, words, below: true, near: true, size: true, one: true, inside: true });
      const name = line(page).getByRole("button", { name: "terminal-copilot-send-request" });
      if (width < 600) { const target = await name.evaluate(node => { const box = node.getBoundingClientRect(); return [-20, 20].map(by => document.elementFromPoint(box.left + 20, box.top + box.height / 2 + by) === node); }); expect(target).toEqual([true, true]); await name.tap(); } else await name.click();
      const sheet = page.getByTestId("skill-details");
      await sheet.waitFor(); await sheet.getByText("让 Terminal 里的 Copilot 做一件事。").waitFor();
      await page.keyboard.press("Escape"); await sheet.waitFor({ state: "detached" });
      await page.context().close();
    }
    // With the steps shown it's the same line, once.
    await f.api("/api/settings/show-activity", "PUT", { enabled: true });
    const page = await opened(f, id);
    await row(page).waitFor();
    expect([await line(page).count(), await page.getByTestId("skill-card").count()]).toEqual([1, 0]);
    // Deleted since: the line stays, and a tap says so.
    await f.host.profile.removeFile("skills/terminal-copilot-send-request");
    await line(page).getByRole("button").tap();
    await page.getByTestId("skill-unavailable").waitFor();
  });
}, 120_000);

test("SV-06 made and changed skills read alike, several of a kind share a line, and what a request left behind stands after them", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes"); await keep(f, "tidy-photos");
    const write = (name: string) => script("写下来", `return await ox.fs.write({ purpose: "写下来", path: "skills/${name}/SKILL.md", content: ${JSON.stringify(skill("x", "一步一步来。")).replace("name: x", `name: ${name}`)} });`);
    const remind = script("定一个提醒", `return await ox.schedule.create({ purpose: "定一个提醒", name: "浇花", prompt: "提醒浇花", frequency: "daily", hour: 8, minute: 0, conversation: "current", request: "每天早上八点提醒我浇花" });`);
    const { id } = await ask(f, teller, "整理一下 skill，每天早上八点提醒我浇花", [[write("water-plants"), write("send-notes")], [read("skills/tidy-photos/SKILL.md")], [remind], ["都整理好了。"]]);
    await ask(f, teller, "发笔记和照片", [[read("skills/send-notes/SKILL.md"), read("skills/tidy-photos/SKILL.md")], ["都发了。"]], id);
    const page = await opened(f, id);
    await line(page).nth(1).waitFor();
    const lines = await page.locator("[data-testid=skill-line] .skill-line-row").allInnerTexts();
    expect(lines.map(text => text.trim())).toEqual(["创建了 skill：water-plants", "更新了 skill：send-notes", "用了 skill：tidy-photos", "用了 skill：send-notes、tidy-photos"]);
    const order = await page.evaluate(() => ["[data-testid=agent-message]", "[data-testid=skill-line]", "[data-testid=schedule-card]"].map(selector => document.querySelector(selector)!.getBoundingClientRect().top));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    await shot(page, "skill-lines-390");
    // What the interface's language is doesn't matter for a request, and the button names stay names.
    const other = await opened(f, id, 1280, { language: "en" });
    await line(other).nth(1).waitFor();
    expect((await line(other).nth(1).innerText()).trim()).toBe("用了 skill：send-notes、tidy-photos");
  });
}, 90_000);

test("SV-07 a request that ended in a card for the person tells its skills under the reply, not under the card, and once; a stopped one tells only what it changed", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes");
    const id = await newChat(f), post = (text: string, answers: Piece[][]) => { teller.answers = answers; return f.json(`/api/conversations/${id}/messages`, "POST", { text }); };
    await post("发给谁好？", [[read("skills/send-notes/SKILL.md")], [script("问一下", `return await ox.user.choose({ purpose: "问一下", body: "发给谁？", options: ["小王", "小李"] });`)], [read("skills/send-notes/SKILL.md", "再看一眼")], ["发给小王了。"]]);
    const waiting = await f.until(() => view(f, id), value => !!value.pendingPrompt);
    expect(told(waiting)).toEqual([]);
    await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: waiting.pendingPrompt!.id, answer: "小王" });
    const answered = await f.until(() => view(f, id), value => !value.busy && said(value).includes("发给小王了。"));
    expect([told(answered), answered.blocks.at(-1).kind.items[0].text]).toEqual([[[{ change: "used", names: ["send-notes"] }]], "发给小王了。"]);
    expect(answered.blocks.at(-1).kind.items[0].skills.changes).toHaveLength(1);
    let go!: () => void; const held = new Promise<void>(resolve => { go = resolve; });
    await post("再发一次", [[read("skills/send-notes/SKILL.md")], [{ until: held }, "好"]]);
    await f.until(() => view(f, id), value => value.busy && JSON.stringify(value.blocks.at(-1)).includes("send-notes"));
    expect((await f.api(`/api/conversations/${id}/stop`, "POST")).status).toBe(200); go();
    const stopped = await f.until(() => view(f, id), value => !value.busy);
    expect(told(stopped)).toHaveLength(1);
  });
  // A card for something the person does themselves ends the turn (decision 0076), and their answer starts the next one, which is still the same request.
  const { transcript } = await import("../../../../../packages/agent/src/adapters/linux/transcript");
  let count = 0; const at = () => 1_790_000_000_000 + ++count * 1_000, entry = (kind: string, message: object, data?: object) => ({ id: ++count, kind, conversationId: 1, model: [message], ...data ? { data } : {} });
  const person = (text: string) => entry("ox.user.input", { role: "user", content: text, timestamp: at() });
  const agent = (parts: (string | string[])[]) => entry("pi.assistant", { role: "assistant", content: parts.map(part => typeof part === "string" ? { type: "text", text: part } : { type: "toolCall", id: part[0], name: "execute", arguments: { purpose: part[1], source: "" } }), stopReason: parts.some(part => typeof part !== "string") ? "toolUse" : "stop", timestamp: at() });
  const steps = (id: string, ...steps: object[]) => entry("pi.tool-result", { role: "toolResult", toolCallId: id, toolName: "execute", content: [{ type: "text", text: "ok" }], details: { purpose: "", steps }, isError: false, timestamp: at() }, { diagnostics: [] });
  const reads = { name: "ox.fs.read", purpose: "看一下怎么做", status: "ok", skill: "send-notes" }, prompt = { kind: "page", title: "You're using the computer", page: "desktop", done: "Hand back to OpenOx" };
  const card = { name: "ox.computer.observe", purpose: "看进度", status: "ok", handoff: "p1", body: "Finish what you're doing.", options: [], prompt };
  const waits = [person("把笔记发出去"), agent([["h1", "看一下怎么做"]]), steps("h1", reads), agent([["h2", "看进度"]]), steps("h2", card), agent(["你用完电脑以后，点一下「交还」。"])];
  const back = { id: ++count, kind: "ox.handoff.answer", conversationId: 1, data: { prompt: "p1", answer: "Hand back to OpenOx", at: at() } }, goes = person("The card was answered. Go on with the request.");
  const shown = (entries: object[], live: object = {}, notes = new Map()) => transcript(entries as never, { steps: new Map(), quiet: true, runs: true, personalInitiative: true, ...live } as never, notes).blocks as any[];
  const under = (blocks: any[]) => blocks.flatMap(block => (block.kind.items ?? []).flatMap((item: any) => item.skills ? [[item.text, item.skills.changes]] : []));
  expect(under(shown(waits, { prompt: { id: "p1", prompt: card.body, options: [], ...prompt } }))).toEqual([]);
  const answered = [...waits, back, goes, agent([["h3", "再看一眼"]]), steps("h3", reads), agent(["发出去了。"])];
  expect(under(shown(answered, {}, new Map([[goes.id, { continuation: true }]])))).toEqual([["发出去了。", [{ change: "used", names: ["send-notes"] }]]]);
}, 90_000);

test("SV-08 deleting a skill still asks, with the steps hidden", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes");
    const id = await newChat(f);
    teller.answers = [[script("删掉它", `return await ox.skill.delete({ purpose: "删掉它", name: "send-notes" });`)], ["删掉了。"]];
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: "把 send-notes 删掉" });
    const waiting = await f.until(() => view(f, id), value => !!value.pendingPrompt);
    expect(waiting.pendingPrompt?.prompt).toStartWith("Delete a skill");
    const page = await opened(f, id);
    await page.locator(`[data-testid="pending-approval"], [data-testid^="pending-"]`).first().waitFor();
    expect(await f.host.profile.textSnapshot("skills/send-notes/SKILL.md").then(file => file.text.length > 0)).toBe(true);
  });
}, 60_000);

test("SV-09 what the agent learned by itself after a request reads the same and keeps its Undo", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes", "发笔记。");
    const { id } = await ask(f, teller, "发一下笔记", [["发好了。"]]);
    for (const [change, undone, words] of [["learned", false, "创建了 skill：send-notes"], ["updated", false, "更新了 skill：send-notes"], ["learned", true, "已撤销：发笔记的步骤"]] as const) {
      const page = await f.open(f.phone, 390, { ...phone, hash: "#/feed" });
      page.setDefaultTimeout(8_000);
      let asked: unknown;
      await page.route(url => url.pathname === `/api/conversations/${id}`, async route => { const response = await route.fetch(), shown = await response.json();
        await route.fulfill({ response, json: { ...shown, blocks: [...shown.blocks, { id: "learned", createdAt: shown.blocks.at(-1).createdAt, kind: { type: "agentContent", items: [{ skillNote: { change, name: "send-notes", title: "发笔记的步骤", entry: 7, undone } }] } }] } }); });
      await page.route(url => url.pathname === `/api/conversations/${id}/skill-undo`, route => { asked = route.request().postDataJSON(); return route.fulfill({ json: {} }); });
      await page.evaluate(chat => { location.hash = `#/c/${chat}`; }, id);
      const note = page.getByTestId("skill-note"), undo = note.getByTestId("skill-note-undo");
      await note.waitFor();
      expect([(await note.locator(".skill-note-text").innerText()).trim(), await undo.count()]).toEqual([words, undone ? 0 : 1]);
      if (change === "learned" && !undone) {
        await shot(page, "skill-learned-390");
        await note.getByTestId("skill-line-name").tap(); await page.getByTestId("skill-details").waitFor(); await page.keyboard.press("Escape"); await page.getByTestId("skill-details").waitFor({ state: "detached" });
        await undo.tap(); expect(asked).toEqual({ entry: 7 });
      }
      await page.context().close();
    }
  });
}, 60_000);

test("SV-10 without the gate a skill has its card, the steps their row, and there is no such setting", async () => {
  await withModel(async (f, teller) => {
    await keep(f, "send-notes");
    const { id, shown } = await ask(f, teller, "发一下笔记", [[read("skills/send-notes/SKILL.md")], ["发好了。"]]);
    expect([told(shown), await setting(f), (await f.api("/api/settings/show-activity", "PUT", { enabled: true })).status]).toEqual([[], undefined, 404]);
    const page = await opened(f, id);
    await page.getByTestId("skill-card").waitFor();
    expect([await row(page).count(), await line(page).count()]).toEqual([1, 0]);
    await page.evaluate(() => { location.hash = "#/settings/general"; });
    await page.getByTestId("setting-language").waitFor();
    expect(await page.getByTestId("show-activity-switch").count()).toBe(0);
  }, { OPENOX_CLEAR_STATUS: "0" });
}, 60_000);

test("SV-13 words to itself beside the agent's own notes are no message if they aren't in the person's language: the agent hears that nothing has arrived, and the reply after them is all there is; short words in the person's language stay, and so do words nothing came after", async () => {
  await withModel(async (f, teller) => {
    const told: string[] = [], host = f.host as unknown as { notify(note: { body(language: string): string }): unknown }, notify = host.notify.bind(f.host);
    host.notify = note => { told.push(note.body("zh-Hans")); return notify(note); };
    // As it came on December 28.
    const aside = "Now start the follow-up for the list and update the goal.", { id, shown } = await ask(f, teller, "把文件整理成一份清单，做好告诉我", [[aside, goal("清单")], [reply]]);
    expect([said(shown), remarks(shown)]).toEqual([[reply], [aside]]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/whatever you wrote with this call hasn't reached the person\. When all steps are done, write your complete reply as your last message/);
    expect((await f.until(async () => told, value => value.length > 0))[0]).toStartWith("清单写好了");
    const page = await opened(f, id);
    expect([await messages(page).count(), (await page.locator(".chat-stage").innerText()).includes("follow-up")]).toEqual([1, false]);
    // In the person's language it may be the reply, and the agent hears that they have it.
    const short = "好，清单这就开始做，做好告诉你。", own = await ask(f, teller, "再整理一份", [[short, goal("第二份")], ["都整理好了。"]], id);
    expect(said(own.shown)).toEqual([reply, short, "都整理好了。"]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/the person has “好，清单这就开始做/);
    // Asked for again and still nothing else: then it is what there is to read.
    const only = await ask(f, teller, "第三份呢", [[aside, goal("第三份")], [goal("第三份的后续")], [{ think: "I said it." }], [{ think: "I said it." }]], id);
    expect([said(only.shown).at(-1), remarks(only.shown)]).toEqual([aside, [aside]]);
    expect(JSON.stringify(teller.requests.at(-1)!.messages.at(-1))).toContain("They haven't received a reply");
    // Unless it went on working after them: then they are no last words, and the chat says that no reply came. In the person's language they still are.
    const silent = [[list("接着看")], [{ think: "I said it." }], [{ think: "I said it." }]] as Piece[][], none = "这次没有收到回复。可以再问一句。";
    const lost = await ask(f, teller, "第四份呢", [["Settings is still open; closing it.", list("看看第四份")], ...silent], id);
    expect([said(lost.shown).at(-1), remarks(lost.shown).at(-1)]).toEqual([none, "Settings is still open; closing it."]);
    const mine = await ask(f, teller, "第五份呢", [["第五份我先看一下。", list("看看第五份")], ...silent], id);
    expect(said(mine.shown).at(-1)).toBe("第五份我先看一下。");
    const wish = await ask(f, teller, "写一句英文的生日祝福，存成文件", [["Happy birthday, and may the year be good to you!", script("存成文件", `return await ox.fs.write({ purpose: "存成文件", path: "/wish.txt", text: "Happy birthday" });`)], [{ think: "I said it." }], [{ think: "I said it." }]], id);
    expect(said(wish.shown).at(-1)).toBe("Happy birthday, and may the year be good to you!");
    // The other way round, and a chat whose language nobody can tell.
    const english = await ask(f, teller, "Please put the files into a list for me", [["现在开始跟进清单，再更新目标。", goal("List")], ["Here is your list: three files."]]);
    expect([said(english.shown), remarks(english.shown)]).toEqual([["Here is your list: three files."], ["现在开始跟进清单，再更新目标。"]]);
    const open = await ask(f, teller, "ok", [[aside, goal("List")], ["Done."]]);
    expect(said(open.shown)).toEqual([aside, "Done."]);
  });
}, 120_000);

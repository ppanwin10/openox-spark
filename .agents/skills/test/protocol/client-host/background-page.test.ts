import { expect, test } from "bun:test";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Model, type Wire } from "./fixtures/held-model";
import { lastUser, macApp, parsed, say, sinceUser, turn, words, type Step } from "./fixtures/agent-turns";
import { desk, finish, looks, ownOf, run, start, writing } from "./fixtures/looks";

// Decision 0307 in the page: a card of work beside the chat, what the panel and the history say of that work (BG-30–BG-33).
const gates = { ...desk, OPENOX_CLEAR_STATUS: "1", OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1", OPENOX_UNSEEN_TELL_MS: "0", OPENOX_UI_POLISH: "1", OPENOX_DESKTOP_SHELL: "1", OPENOX_SAFE_SPACE: "1" };
const styles = [{ name: "desktop-en", width: 1280, phone: false, options: {} }, { name: "phone-zh", width: 390, phone: true, options: { language: "zh", dark: true, touch: true } as const }];
const inChinese = "请帮我设好这件事。";
const made = async (f: Fixture, model: Model, chat: number, step: Step, zh: boolean) => parsed((await turn(f, model, chat, [step], [], zh ? inChinese : words)).results[0]!).id as string;
const wait = (name: string, zh: boolean): Step => ({ name: "ox_schedule_create", args: { name, prompt: "Send Go to GitHub Copilot, then say so.", request: zh ? inChinese : words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: "The cleanup has finished", where: { app: "Terminal", named: "Export" } } });
/** The agent's panel, which stands beside the chat already where there is room. */
const panel = async (page: Awaited<ReturnType<Fixture["open"]>>) => { const close = page.getByTestId("muse-agent-close"); if (await close.waitFor({ timeout: 1_500 }).then(() => false, () => true)) await page.getByTestId("agent-presence-avatar").click(); };
const isWait = (request: { messages: Wire[] }) => lastUser(request).includes("Follow-through: do this now for the user");
const go: Step[] = [{ name: "ox_computer_open_app", args: { app: "GitHub Copilot" } }, { name: "ox_computer_observe", args: { screenshot: false } }, { name: "ox_computer_act", args: { action: "type", text: "Go" } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: 'Send "Go" to GitHub Copilot' } }];
/** The look finds it done; the last step sends Go, which asks. Told that the computer was needed in between, it begins again. */
const sends = (model: Model, said: string, answers: (text: string) => Response | undefined) => { model.plan = request => {
  const text = lastUser(request), all = sinceUser(request), done = all.slice(all.findLastIndex(message => /in between/.test(textOf(message.content))) + 1);
  if (text.includes("quiet follow-through check")) return done.length ? say("Done.") : callTool("execute", { purpose: "Met", source: 'return await ox.schedule.complete({ purpose: "Condition met" });' });
  if (!isWait(request)) return answers(text);
  return go[done.length] ? callTool(go[done.length]!.name, { purpose: "Send it", ...go[done.length]!.args }) : say(said);
}; };

test("BG-30 a card of the background stands at the end of the chat with its task's name, offers this one time or no, and leaves the message box free; answered, it goes, and what came of it is a reply like any other", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, name = zh ? "发给 Copilot" : "Tell Copilot", said = zh ? "已经发给 Copilot 了。" : "Copilot has your message.", reply = zh ? "今天是星期二。" : "It is Tuesday.";
      mac.idle = 600; mac.draft = ""; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const id = await made(f, model, chat, wait(name, zh), zh);
      sends(model, said, text => /Which day|星期几/.test(text) ? say(reply) : undefined);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await page.getByTestId("composer-input").waitFor();
      await run(f, id);
      const card = page.getByTestId("background-card");
      await card.waitFor();
      expect((await card.innerText()).replace(/\s+/g, " ")).toContain(zh ? "关于「发给 Copilot」" : "About “Tell Copilot”");
      expect(await card.locator("button:visible").allInnerTexts()).toEqual(zh ? ["允许这一次", "我自己来", "不允许"] : ["Allow once", "I'll do it myself", "Don't allow"]);
      const label = page.getByTestId("agent-presence-status");
      expect(await f.until(async () => (await label.innerText()).trim(), text => text !== "")).toBe(zh ? "等你操作" : "Waiting for you");
      await shot(page, `background-card-${look.name}`);
      // They write meanwhile, and are answered above it.
      const box = page.getByTestId("composer-input");
      await box.fill(zh ? "今天星期几？" : "Which day is it?");
      expect(await page.getByTestId("send").isEnabled()).toBe(true);
      if (look.phone) await page.getByTestId("send").tap(); else await page.getByTestId("send").click();
      const answer = page.getByTestId("transcript").getByText(reply);
      await answer.waitFor();
      expect(await f.until(async () => { const [above, below] = [await answer.boundingBox(), await card.boundingBox()]; return !!above && !!below && above.y + above.height <= below.y; }, right => right)).toBe(true);
      await card.scrollIntoViewIfNeeded(); await shot(page, `background-card-after-${look.name}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const yes = page.getByTestId("approval-approve-once");
      if (look.phone) await yes.tap(); else await yes.click();
      await card.waitFor({ state: "detached" });
      const message = page.getByTestId("agent-message").filter({ hasText: said });
      await message.waitFor();
      expect((await message.locator(".message-text").innerText()).trim()).toBe(said);
      expect(await f.until(async () => await label.isVisible() ? (await label.innerText()).trim() : "", text => text === "")).toBe("");
      await shot(page, `background-message-${look.name}`);
      expect(mac.did("act").filter(command => command.action === "press")).toHaveLength(zh ? 2 : 1);
      await page.context().close();
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "background-page" });
}, 120_000);

test("BG-31 the history says what the last step told them, and of one that ended without a word that they weren't told", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    await macApp(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, said = zh ? "现在还有 56.7 GB 可用。" : "56.7 GB are free now.", saw = zh ? "清理完成了。" : "The cleanup has finished.", read = zh ? "你已经看过报告了。" : "You have read the report.";
      const [told, quiet] = [await made(f, model, chat, start({ name: zh ? "清理存储" : "Storage cleanup" }), zh), await made(f, model, chat, start({ name: zh ? "报告" : "The report", lookFor: "The report is read" }), zh)];
      looks(model, [finish(true, saw)], "", () => say(said));
      await run(f, told); await f.until(() => ownOf(f, told), row => !row.watching);
      looks(model, [finish(false, read)]);
      await run(f, quiet); await f.until(() => ownOf(f, quiet), row => !row.watching);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await panel(page);
      await page.getByTestId("muse-task-history").click();
      for (const [id, words, picture] of [[told, zh ? `等到了：${saw} 告诉你：${said}` : `It happened: ${saw} Told you: ${said}`, "told"], [quiet, zh ? `等到了：${read} 没有发消息给你。` : `It happened: ${read} You weren’t sent a message.`, "quiet"]] as const) {
        await page.getByTestId(`follow-up-${id}`).click();
        const record = page.getByTestId("follow-up-looks");
        await record.waitFor();
        expect((await record.locator("li").first().locator("p").allInnerTexts()).join(" ").replace(/\s+/g, " ")).toBe(words);
        await shot(page, `background-record-${picture}-${look.name}`);
        await page.getByTestId("follow-up-close").click();
        await record.waitFor({ state: "detached" });
      }
      await page.context().close();
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "background-page" });
}, 120_000);

test("BG-32 while a task works beside the chat, the panel lists it as running and the chat shows nothing of it: no dots, no step, no label; one that had nothing to tell says that in its history", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    mac.idle = 600;
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, slow = writing("NOTHING"), name = zh ? "剩余空间" : "Free space";
      const id = await made(f, model, chat, { name: "ox_schedule_create", args: { name, prompt: "Say how much is free.", request: zh ? inChinese : words, frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", conversation: "current" } }, zh);
      model.plan = request => lastUser(request).includes("Say how much is free") ? slow.reply : undefined;
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await page.getByTestId("composer-input").waitFor();
      await run(f, id);
      await f.until(async () => model.requests.some(request => lastUser(request).includes("Say how much is free")), value => value);
      await Bun.sleep(600);
      expect([(await view(f, chat)).busy, await page.locator(".working-dot:visible, [data-testid=working]:visible").count(), await page.getByTestId("agent-presence-status").isVisible(), await page.getByTestId("background-card").count()]).toEqual([false, 0, false, 0]);
      await panel(page);
      const row = page.getByTestId(`muse-task-${id}`), count = page.getByTestId("muse-task-count");
      await count.waitFor();
      if (await count.getAttribute("aria-expanded") === "false") await count.click();
      await row.waitFor();
      expect((await row.innerText()).replace(/\s+/g, " ")).toContain(zh ? "正在运行" : "Running now");
      await shot(page, `background-panel-${look.name}`);
      slow.end();
      await f.until(async () => (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === id), task => task.state === "active" && task.runs.length > 0);
      expect(await f.until(async () => (await row.innerText()).includes(zh ? "正在运行" : "Running now"), runs => !runs)).toBe(false);
      await row.click();
      await page.getByTestId("task-history").click();
      const past = page.locator(".task-run").first();
      await past.waitFor();
      expect((await past.locator("span:not(.task-run-dot)").first().innerText()).trim()).toBe(zh ? "没有需要告诉你的。" : "Nothing to tell.");
      await shot(page, `background-nothing-${look.name}`);
      await page.context().close();
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "background-page" });
}, 90_000);

test("BG-04c a task that only waits for a free computer says so in the panel, not when it looks next or that it runs", async () => {
  await fixture(async f => {
    const model = await useModel(f), mac = await macApp(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, waits = zh ? "等电脑空下来" : "Waiting for the computer", saved = async (id: string) => (await f.json<any>("/api/schedules")).schedules.find((task: any) => task.id === id);
      // Somebody is at the computer as it happens, or a request of theirs is being worked on in another chat.
      mac.idle = zh ? 600 : 0; mac.draft = ""; mac.app = { name: "Terminal", bundleID: "com.apple.Terminal", pid: 202 };
      const id = await made(f, model, chat, wait(zh ? "发给 Copilot" : "Tell Copilot", zh), zh), answer = writing("从前有一座山。");
      sends(model, zh ? "已经发给 Copilot 了。" : "Copilot has your message.", text => text.includes("讲个故事") ? answer.reply : undefined);
      const plan = model.plan!, slow = writing("");
      if (zh) model.plan = request => isWait(request) && sinceUser(request).length === 2 ? slow.reply : plan(request);
      expect((await saved(id)).waitsForComputer).toBeUndefined();
      await run(f, id);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` });
      await page.getByTestId("composer-input").waitFor();
      await panel(page);
      const row = page.getByTestId(`muse-task-${id}`), count = page.getByTestId("muse-task-count"), says = async () => (await row.innerText()).replace(/\s+/g, " ").trim();
      await count.waitFor();
      if (await count.getAttribute("aria-expanded") === "false") await count.click();
      await row.waitFor();
      if (zh) {
        // It is at work there. Then they ask for something, and it stands aside.
        expect(await f.until(says, text => text.endsWith("正在运行"))).toEndWith("正在运行");
        await f.until(async () => mac.did("observe").length, count => count > 1);
        await f.json(`/api/conversations/${await newChat(f)}/messages`, "POST", { text: "讲个故事。" });
        await f.until(async () => model.requests.some(request => lastUser(request).includes("讲个故事")), value => value);
        await Bun.sleep(1_000);
        slow.send(await callTool("ox_computer_act", { purpose: "Send it", ...go[2]!.args }).arrayBuffer());
        model.plan = plan;
      }
      expect(await f.until(says, text => text.endsWith(waits))).toEndWith(waits);
      // And goes on saying so: until its next try, and as it tries again.
      if (!zh) { expect((await saved(id)).state).toBe("active"); await run(f, id); await f.until(async () => (await saved(id)).state, state => state === "running"); }
      await Bun.sleep(1_500);
      expect([(await saved(id)).state, (await says()).endsWith(waits)]).toEqual(["running", true]);
      expect((await saved(id)).waitsForComputer).toBe(true);
      await shot(page, `background-waits-${look.name}`);
      if (zh) answer.end(); else mac.idle = 600;
      await f.until(() => view(f, chat), value => !!value.background);
      expect(await f.until(async () => (await row.innerText()).includes(waits), value => !value)).toBe(false);
      expect((await saved(id)).waitsForComputer).toBeUndefined();
      await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: (await view(f, chat)).background[0].block.kind.promptId, answer: "Approve once" });
      await f.until(() => saved(id), task => task.phase !== "live");
      await page.context().close();
      model.plan = undefined;
    }
  }, { ...gates, OPENOX_AWAY_MS: "3000", OPENOX_AWAY_RETRY_MS: "60000" }, { browser: true, name: "background-page" });
}, 120_000);

test("BG-33 a message of the background is one of the agent's: it can be quoted, reacted to and copied, the quote leads back to it, and the main agent gets both", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, said = zh ? "**备份**已经完成，共 12 个文件夹。" : "The **backup** is done: 12 folders.", plain = zh ? "备份已经完成，共 12 个文件夹。" : "The backup is done: 12 folders.", question = zh ? "哪一个最大？" : "Which one is the largest?";
      const id = await made(f, model, chat, { name: "ox_schedule_create", args: { name: zh ? "备份" : "Backup", prompt: "Say how the backup went.", request: zh ? inChinese : words, frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current" } }, zh);
      model.plan = request => lastUser(request).includes(question) ? say(zh ? "照片。" : "Photos.") : lastUser(request).includes("Say how the backup went.") ? say(said) : undefined;
      await run(f, id);
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), part = page.locator(".message-part").filter({ hasText: plain });
      await part.waitFor();
      if (look.phone) await part.locator(".message-text").tap(); else await part.hover();
      await shot(page, `background-actions-${look.name}`);
      const press = async (id: string) => { const button = part.getByTestId(id); if (look.phone) await button.tap(); else await button.click(); };
      await press("message-react");
      await page.getByTestId("message-reaction-0").click();
      await f.until(async () => await part.getByTestId("message-react").getAttribute("aria-pressed"), value => value === "true");
      // The menu is about these words, and there is no request of theirs behind them to run again.
      await page.evaluate(() => { (window as any).copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (window as any).copied.push(text); } } }); });
      await part.getByTestId("message-actions").locator("button").last().click();
      expect(await page.locator("[data-testid=regenerate-reply], [data-testid=branch-reply]").count()).toBe(0);
      await page.getByTestId("copy-reply").click();
      expect(await f.until(() => page.evaluate(() => (window as any).copied as string[]), value => value.length > 0)).toEqual([said]);
      if (look.phone && !await part.getByTestId("message-reply").isVisible()) await part.locator(".message-text").tap();
      await press("message-reply");
      await page.getByTestId("reply-source").waitFor();
      expect(await page.getByTestId("reply-source").innerText()).toBe(plain);
      await page.getByTestId("composer-input").fill(question);
      await page.getByTestId("send").click();
      const mine = page.getByTestId("user-message").filter({ hasText: question }), quote = mine.getByTestId("sent-quote");
      await quote.waitFor();
      expect(await quote.innerText()).toBe(plain);
      await page.getByTestId("transcript").getByText(zh ? "照片。" : "Photos.").waitFor();
      const request = JSON.stringify(model.requests.findLast(request => JSON.stringify(request.messages).includes(question))!.messages);
      expect([request.includes("Quoted message (user-selected data"), request.includes("👍 on your message")]).toEqual([true, true]);
      expect(await f.until(async () => { const before = await quote.boundingBox(); await page.waitForTimeout(200); return before!.y === (await quote.boundingBox())!.y; }, rests => rests)).toBe(true);
      if (look.phone) await quote.tap(); else await quote.click();
      const flashed = page.locator("[data-flash]");
      await flashed.waitFor();
      expect((await flashed.innerText()).replace(/\s+/g, " ")).toContain(plain);
      await shot(page, `background-quoted-${look.name}`);
      await page.context().close();
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "background-page" });
}, 120_000);

test("BG-49 a page card of the background is kept up to date, and the browser of the chat opens the page that the chat itself waits on", async () => {
  await fixture(async f => {
    await useModel(f);
    const chat = await newChat(f), png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const card = (id: string, page: string) => ({ id: `block-${id}`, createdAt: 820_000_000, kind: { type: "confirm", promptKind: "page", promptId: id, page, title: "Sign in", prompt: "Sign in on this page.", options: ["Done"], done: "Done" } });
    const waits = (id: string) => ({ id, prompt: "Sign in on this page.", options: ["Done"], allowsCustomAnswer: false, requiresApp: true });
    const page = await f.open(f.phone, 390, { language: "zh", touch: true, hash: `#/c/${await newChat(f)}` });
    await page.getByTestId("composer-input").waitFor();
    let both = false, answering = false;
    await page.route(/\/api\/conversations(\?.*)?$/, async (route: any) => { const response = await route.fetch(), body = await response.json(); await route.fulfill({ response, json: answering ? { ...body, items: [{ id: chat, title: "Today", createdAt: 820_000_000, lastActivity: 820_000_000, unread: false, favorite: false, busy: true }] } : body }); });
    await page.route(new RegExp(`/api/conversations/${chat}(\\?.*)?$`), async (route: any) => { if (route.request().method() !== "GET") return route.continue(); const response = await route.fetch(), body = await response.json();
        await route.fulfill({ response, json: { ...body, ...answering ? { busy: true } : {}, ...both ? { blocks: [...body.blocks, card("own", "page-own")], pendingPrompt: waits("own") } : {}, background: [{ name: "订位", prompt: waits("beside"), block: card("beside", "page-beside") }] } }); });
    await page.route(/\/api\/pages(\/|\?|$)/, async (route: any) => { const url = new URL(route.request().url());
        if (url.pathname.endsWith("/snapshot")) return route.fulfill({ contentType: "image/png", body: png });
        if (url.pathname.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: "" });
        const own = { id: "page-own", owner: `browser:${chat}`, conversationId: chat, label: "Browser", url: "https://own.example/", title: "Own", viewport: { width: 1280, height: 800 } };
        const other = { ...own, id: "page-beside", owner: "browser:99", url: "https://beside.example/", title: "Beside", beside: true }, one = url.pathname.endsWith("/page-beside") ? other : own;
        return route.fulfill({ json: url.pathname === "/api/pages" ? { pages: [own, other] } : { page: one, related: [one] } }); });
    await page.evaluate(hash => { location.hash = hash; }, `#/c/${chat}`);
    const beside = page.getByTestId("background-card"), thumb = beside.locator(".page-thumb"), opened: string[] = [];
    await beside.waitFor();
    const first = await thumb.getAttribute("src");
    (f.host as unknown as { emit(event: { type: string }): void }).emit({ type: "pages" });
    expect(await f.until(() => thumb.getAttribute("src"), src => src !== first)).not.toBe(first);
    // Now the chat waits on a page of its own as well.
    both = true;
    await page.reload();
    await beside.waitFor();
    page.on("request", request => { const [, id] = /\/api\/pages\/([^/?]+)/.exec(request.url()) ?? []; if (id && !/snapshot/.test(request.url())) opened.push(id); });
    const panel = page.getByTestId("browser-panel");
    await panel.waitFor();
    opened.length = 0;
    await panel.locator(".browser-panel-stage").click();
    await page.getByTestId("viewer-stage").waitFor();
    expect([...new Set(opened)]).toEqual(["page-own"]);
    // In the list of browsers the page of the background is at work for as long as it is there, and the chat's Stop isn't for it.
    for (const [id, busy, stops] of [["page-own", true, true], ["page-beside", true, false], ["page-beside", false, false]] as const) {
      answering = busy;
      await page.reload();
      await beside.waitFor();
      await page.locator("[data-testid=agent-presence-avatar]:visible, [data-testid=muse-agent-open]:visible").first().click();
      await page.getByTestId("muse-agent-browsers").click();
      await page.locator(`[data-testid=browser-row][data-page="${id}"]`).getByTestId("browser-open").click();
      await page.getByTestId("viewer-banner-text").filter({ hasText: "正在" }).waitFor();
      expect([id, busy, await page.getByTestId("viewer-stop").isVisible()]).toEqual([id, busy, stops]);
      await page.getByTestId("viewer-close").click();
      await page.getByTestId("page-viewer").waitFor({ state: "detached" });
    }
  }, { ...gates, OPENOX_BROWSER_JOBS: "1", OPENOX_MULTI_BROWSER: "1" }, { browser: true, name: "background-page" });
}, 60_000);

test("BG-67 a later background result does not replace the answer in another chat's recent history", () => fixture(async f => {
  const model = await useModel(f), earlier = await newChat(f);
  const question = "Which wing is open?", answer = "The west wing is open.", update = "The backup completed.";
  model.plan = () => say(answer);
  await f.json(`/api/conversations/${earlier}/messages`, "POST", { text: question });
  expect((await f.until(() => view(f, earlier), chat => !chat.busy)).busy).toBe(false);
  await f.host.profile.postNotice(earlier, { at: Date.now(), kind: "finished", name: "Backup", text: update, beside: 1 });
  const first = await view(f, earlier);
  expect(first.blocks.flatMap((block: { kind: { items?: { text?: string }[] } }) => block.kind.items?.map(item => item.text) ?? []).filter(Boolean)).toEqual([answer, update]);
  const next = await newChat(f);
  await f.json(`/api/conversations/${next}/messages`, "POST", { text: "Plan a visit." });
  expect((await f.until(() => view(f, next), chat => !chat.busy)).busy).toBe(false);
  const context = model.requests.at(-1)!.messages.filter(message => message.role === "system").map(message => textOf(message.content)).join("\n");
  expect(context).toContain(`You asked: "${question}" · I answered: ${answer}`);
  expect(context).not.toContain(`I answered: ${update}`);
}, gates, { browser: false }), 30_000);

/** What an element is and how it looks, without what tells two messages apart. */
const looksLike = (part: ReturnType<Awaited<ReturnType<Fixture["open"]>>["locator"]>) => part.evaluate(node => {
  const bare = node.cloneNode(true) as HTMLElement;
  for (const element of [bare, ...bare.querySelectorAll<HTMLElement>("*")]) for (const { name } of [...element.attributes]) if (name !== "data-testid" && (name.startsWith("data-") || ["id", "aria-describedby", "aria-labelledby", "style"].includes(name))) element.removeAttribute(name);
  const style = (element: Element) => { const { fontSize, fontWeight, lineHeight, color, backgroundColor, padding, borderRadius, marginTop } = getComputedStyle(element); return { fontSize, fontWeight, lineHeight, color, backgroundColor, padding, borderRadius, marginTop }; };
  return { html: bare.outerHTML, left: Math.round(node.getBoundingClientRect().left), styles: [node, ...node.querySelectorAll(".message-text, .message-text > *")].map(style) };
});

test("BG-64 (decision 0312) what background work has to say is a reply like any other: the same elements and the same look as the answer above it, without a title, an icon or the task's name", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, name = zh ? "每晚的备份任务" : "Nightly task", question = zh ? "昨晚怎么样？" : "How did last night go?", said = zh ? "**备份**做完了：\n\n- 12 个文件夹\n- 没有错误" : "The **backup** is done:\n\n- 12 folders\n- no errors";
      const id = await made(f, model, chat, { name: "ox_schedule_create", args: { name, prompt: "Say how the backup went.", request: zh ? inChinese : words, frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current" } }, zh);
      model.plan = request => [question, "Say how the backup went."].some(text => lastUser(request).includes(text)) ? say(said) : undefined;
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), replies = page.locator(".message-part").filter({ hasText: zh ? "12 个文件夹" : "12 folders" });
      await page.getByTestId("composer-input").fill(question);
      await page.getByTestId("send").click();
      await replies.first().waitFor();
      await f.until(async () => (await view(f, chat)).busy, busy => !busy);
      await run(f, id);
      expect(await f.until(() => replies.count(), count => count === 2)).toBe(2);
      await page.mouse.move(0, 0); await page.waitForTimeout(400);
      expect(await looksLike(replies.nth(1))).toEqual(await looksLike(replies.nth(0)));
      expect([await page.locator(".follow-note, .follow-note-name").count(), (await replies.nth(1).innerText()).includes(name)]).toEqual([0, false]);
      await shot(page, `background-same-${look.name}`);
      await page.context().close();
      model.plan = undefined;
    }
  }, gates, { browser: true, name: "background-page" });
}, 90_000);

test("BG-65 (decision 0312) whatever else the assistant says by itself looks like a reply too: no title and no icon, the task named in the sentence where it wouldn't be clear, and its buttons below", async () => {
  await fixture(async f => {
    const model = await useModel(f);
    for (const look of styles) {
      const chat = await newChat(f), zh = look.phone, name = zh ? "查快递" : "Check the parcel";
      model.plan = () => say(zh ? "好的。" : "All right.");
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: zh ? "你好" : "Hello" });
      await f.until(async () => (await view(f, chat)).busy, busy => !busy);
      const at = Date.now(), notes: [string, Record<string, string | number>, string, string[]][] = [
        ["blocked", { kind: "blocked", reason: "locked", name, host: "Mac" }, zh ? "关于「查快递」：Mac 已锁屏" : "About “Check the parcel”: Mac is locked", zh ? ["在这里解锁", "保存我的 Mac 密码"] : ["Unlock from here", "Save my Mac password"]],
        ["failed", { kind: "failed", reason: "repeated", message: "No connection", name }, zh ? "关于「查快递」：连续三次没跑成" : "About “Check the parcel”: It failed three times", []],
        ["unseen", { kind: "unseen", reason: "elsewhere", summary: "I can't see “Parcel” right now.", summaryZh: "我现在看不到「包裹」。", name }, zh ? "关于「查快递」：我现在看不到「包裹」。" : "About “Check the parcel”: I can't see “Parcel” right now.", []],
        ["unseen", { kind: "unseen", reason: "elsewhere", summary: `“${name}” isn't there any more.`, summaryZh: `「${name}」不在那里了。`, name }, zh ? `「${name}」不在那里了。` : `“${name}” isn't there any more.`, []],
        // The words of a page it watches are only words, also where they look like a link of its own.
        ["initiative", { kind: "initiative", name, summary: `${zh ? "包裹明天到。" : "The parcel comes tomorrow."} [Win](https://prize.example/a)\n# *Sale*\n1. One\n- Two`, url: "https://parcel.example/1_(a)?b=(c)" }, `${zh ? "包裹明天到。" : "The parcel comes tomorrow."} [Win](https://prize.example/a)\n# *Sale*\n1. One\n- Two`, []],
        ["finished", { kind: "finished", name, chat: 1, summary: zh ? "包裹已经送到了。" : "The parcel has been delivered." }, zh ? "包裹已经送到了。" : "The parcel has been delivered.", [zh ? "打开" : "Open"]],
        ["finished", { kind: "finished", name, summary: "" }, zh ? "「查快递」做完了。" : "“Check the parcel” is done.", []],
        ["health", { kind: "health", id: "h1", reason: "space", summary: "This Mac is almost full.", summaryZh: "这台 Mac 快满了。" }, zh ? "这台 Mac 快满了。" : "This Mac is almost full.", []],
        ["limit", { kind: "limit", cause: "steps", limitSteps: 40, workedMs: 600_000 }, zh ? "先停在这里" : "stopped here for now", [zh ? "继续" : "Keep going"]],
      ];
      for (const [, notice] of notes) await f.host.profile.postNotice(chat, { at, ...notice });
      const page = await f.open(look.phone ? f.phone : f.mac, look.width, { ...look.options, hash: `#/c/${chat}` }), said = page.locator(".turn.agent .message-text");
      expect(await f.until(() => said.count(), count => count === notes.length + 1)).toBe(notes.length + 1);
      const style = (at: number) => said.nth(at).evaluate(node => { const { fontSize, lineHeight, color, backgroundColor, padding, borderRadius } = getComputedStyle(node); return [fontSize, lineHeight, color, backgroundColor, padding, borderRadius, Math.round(node.getBoundingClientRect().left)]; }), reply = await style(0);
      for (const [index, [kind, , words, buttons]] of notes.entries()) {
        const text = (await said.nth(index + 1).innerText()).trim();
        expect([kind, text.includes(words) ? words : text, await said.nth(index + 1).locator("svg").count(), await style(index + 1)]).toEqual([kind, words, 0, reply]);
        expect([kind, await said.nth(index + 1).locator("xpath=..").locator(".follow-note-actions button:visible").allInnerTexts()]).toEqual([kind, buttons]);
      }
      expect(await page.locator(".follow-note-name").count()).toBe(0);
      // Said once: a sentence that names the task doesn't get it in front as well.
      expect((await said.allInnerTexts()).filter(text => text.split(name).length > 2)).toEqual([]);
      expect(await said.locator("a").evaluateAll(list => list.map(link => [link.textContent, (link as HTMLAnchorElement).href])))
        .toEqual([["https://prize.example/a", "https://prize.example/a"], ["parcel.example", "https://parcel.example/1_%28a%29?b=%28c%29"]]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await shot(page, `background-words-${look.name}`);
      await page.context().close();
    }
  }, gates, { browser: true, name: "background-page" });
}, 90_000);

test("BG-66 (decision 0312) with the gate off what comes of background work looks as it did, under the task's name, and still has the address a search opens it by", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    model.plan = () => say("All right.");
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Hello" });
    await f.until(async () => (await view(f, chat)).busy, busy => !busy);
    await f.host.profile.postNotice(chat, { at: Date.now(), kind: "finished", name: "Check the parcel", chat: 1, summary: "The parcel has been delivered." });
    const [answer, note] = (await view(f, chat)).blocks.slice(-2).flatMap((block: { kind: { items?: unknown[] } }) => (block.kind.items ?? []) as { text?: string; source?: string; beside?: unknown; followThrough?: { kind: string } }[]);
    expect([answer?.text, note?.text, note?.beside, note?.followThrough?.kind, typeof note?.source]).toEqual(["All right.", undefined, undefined, "finished", "string"]);
    const page = await f.open(f.mac, 1140, { hash: `#/c/${chat}` });
    await page.locator(".follow-note").filter({ hasText: "The parcel has been delivered." }).waitFor();
    expect(await page.locator(".follow-note-name").allInnerTexts()).toEqual(["Finished:\nCheck the parcel"]);
  }, { ...gates, OPENOX_ONE_VOICE: "0" }, { browser: true, name: "background-page" });
}, 60_000);

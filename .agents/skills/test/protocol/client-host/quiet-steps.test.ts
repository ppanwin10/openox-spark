import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { native } from "./fixtures/provider-fakes";
import { newChat, textOf, view } from "./fixtures/held-model";
import { ask, call, everyStep, failures, lastResult, listed, remarks, said, script, useTeller, type Teller } from "./fixtures/telling";

// Decision 0302: the chat shows the reply and only the steps that matter (QS-01–QS-19: the Host; the page is in quiet-steps-page.test.ts).
const dir = "../../../../../packages/agent/src/adapters/linux";
const on = { OPENOX_CLEAR_STATUS: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1" };
const withModel = (work: (f: Fixture, teller: Teller) => Promise<void>, extra: Record<string, string> = on) => fixture(async f => work(f, await useTeller(f)), extra, { browser: false, name: "quiet-steps" });
const list = (purpose: string) => script(purpose, `return await ox.fs.list({ purpose: ${JSON.stringify(purpose)}, path: "/" });`);
const goal = (title: string) => call("ox_goal_create", { purpose: "记下目标", title, outcome: title });
const reply = `两边都看过了：\n\n- **网站：** 新版已经上线，旧链接还能打开。\n- **应用：** 还在测试，今晚会有结果。`;
const remark = "Couldn't see it on the first try; retrying.";

test("QS-01 what the agent writes between two steps is no message: it is kept with the steps, and only the reply is shown; without the gate every text is a message as before", async () => {
  await withModel(async (f, teller) => {
    const { id, shown } = await ask(f, teller, "看看两边的进度", [[list("看两边的进度")], [remark, list("再看一次")], ["Still nothing. ", list("再试一次")], [reply]]);
    expect(said(shown)).toEqual([reply]);
    expect(remarks(shown)).toEqual([remark, "Still nothing. "]);
    // The steps on both sides of a remark belong together.
    expect(shown.blocks.map((block: any) => block.kind.type)).toEqual(["userText", "thinking", "agentContent"]);
    // Nothing that was said is lost: the agent still reads its own words.
    await ask(f, teller, "谢谢，还有吗？", [["没有了，都在上面。"]], id);
    expect(JSON.stringify(teller.requests.at(-1)!.messages)).toContain(remark);
  });
  await withModel(async (f, teller) => {
    const { shown } = await ask(f, teller, "看看两边的进度", [[list("看两边的进度")], [remark, list("再看一次")], [reply]]);
    expect(said(shown)).toEqual([remark, reply]);
    expect(JSON.stringify(shown)).not.toMatch(/"said"|"quiet"|"language"/);
  }, { ...on, OPENOX_CLEAR_STATUS: "0" });
}, 120_000);

test("QS-02 while it is written, a remark is neither in the chat nor sent to the page, not even its first letters; a reply comes as it is written, from its first letter; a short one comes when it is finished", async () => {
  await withModel(async (f, teller) => {
    const { token } = await f.host.devices.add("Listener", "cli"), end = new AbortController(), heard: any[] = [];
    const events = await native(`${f.origin}/api/events`, { headers: { authorization: `Bearer ${token}` }, signal: end.signal });
    void (async () => { let rest = ""; for await (const part of events.body!) { rest += new TextDecoder().decode(part); const lines = rest.split("\n\n"); rest = lines.pop()!;
      for (const line of lines) if (line.includes("event: stream")) heard.push(JSON.parse(/^data: (.*)$/m.exec(line)![1]!)); } })().catch(() => {});
    const words = () => heard.filter(item => item.kind === "text").map(item => item.delta).join("");
    let goOn = () => {}; const held = new Promise<void>(resolve => { goOn = resolve; });
    let finish = () => {}; const writing = new Promise<void>(resolve => { finish = resolve; });
    let last = () => {}; const short = new Promise<void>(resolve => { last = resolve; });
    const long = reply + "\n\n".padEnd(40, "。") + "写到一半";
    teller.answers = [[remark, { until: held }, list("看进度")], [long, { until: writing }, "，写完了。"]];
    const chat = await newChat(f);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "看看进度" });
    // The model has written its remark and hasn't said yet what it will do.
    await f.until(async () => teller.requests.length, value => value === 1); await Bun.sleep(400);
    const undecided = await view(f, chat);
    expect({ said: said(undecided), remarks: remarks(undecided), sent: words(), busy: undecided.busy }).toEqual({ said: [], remarks: [], sent: "", busy: true });
    goOn();
    // The reply is on its way: everything written so far is there.
    const half = await f.until(() => view(f, chat), value => said(value)[0] === long);
    expect({ said: said(half), busy: half.busy }).toEqual({ said: [long], busy: true });
    expect(words()).toBe(long);
    expect(heard.find(item => item.kind === "text").offset).toBe(0);
    finish();
    const done = await f.until(() => view(f, chat), value => !value.busy);
    expect(said(done)).toEqual([`${long}，写完了。`]);
    expect(words()).toBe(`${long}，写完了。`);
    // A short answer could still be a remark until it is finished.
    heard.length = 0;
    teller.answers = [["好的。", { until: short }]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "知道了" });
    await f.until(async () => teller.requests.length, value => value === 3); await Bun.sleep(300);
    expect({ said: said(await view(f, chat)).length, sent: words() }).toEqual({ said: 1, sent: "" });
    last();
    expect(said(await f.until(() => view(f, chat), value => !value.busy)).at(-1)).toBe("好的。");
    expect(words()).toBe("好的。");
    end.abort();
  });
}, 120_000);

test("QS-03 what is for the person stays a message wherever it stands: a long text, one with a list, a heading or a second paragraph, and a short one before the agent's own bookkeeping", async () => {
  await withModel(async (f, teller) => {
    const long = "第一部分已经查完了，".repeat(9), parts = ["要点：\n- 一\n- 二", "第一段。\n\n第二段。", "## 结论\n可以。"];
    const { shown } = await ask(f, teller, "分几步查", [[long, list("查第二部分")], ...parts.map(text => [text, list("接着查")]), ["都查完了。"]]);
    expect(said(shown)).toEqual([long, ...parts, "都查完了。"]);
    expect(remarks(shown)).toEqual([]);
    const kept = await ask(f, teller, "发给他", [[list("发给他")], ["已经发给他了。", goal("等他回复")], ["目标也记好了。"]]);
    expect(said(kept.shown)).toEqual(["已经发给他了。", "目标也记好了。"]);
    // The same in a script that does nothing but bookkeeping.
    const scripted = await ask(f, teller, "再发一次", [["又发了一次。", script("记一下", `return await ox.goal.list({ purpose: "看目标" });`)], ["好了。"]]);
    expect(said(scripted.shown)).toEqual(["好了。"]);
    const noted = await ask(f, teller, "第三次", [["第三次也发了。", script("记一下", `return await ox.goal.create({ purpose: "记目标", title: "第三次", outcome: "第三次" });`)], ["好了。"]]);
    expect(said(noted.shown)).toEqual(["第三次也发了。", "好了。"]);
  });
}, 120_000);

test("QS-04 if nothing else was said, the last words are shown, however short; not when the request was stopped or failed, which the chat says itself", async () => {
  const { transcript } = await import(`${dir}/transcript`);
  const built = (entries: any[], live: object = {}) => ({ blocks: transcript(entries, { steps: new Map(), quiet: true, ...live }).blocks });
  const request = [person("打开灯"), agent(["好的，我把灯打开。", ["c1", "execute", { purpose: "打开灯", source: "return 1;" }]]), result("c1", "execute", [step("ox.service.invoke", "打开灯")])];
  const silent = agent([]);
  expect(said(built([...request, silent]))).toEqual(["好的，我把灯打开。"]);
  expect(said(built([...request, agent(["开好了。"])]))).toEqual(["开好了。"]);
  // Still at work: it may say more.
  expect(said(built(request, { working: true }))).toEqual([]);
  const stopped = built([...request, agent([], { stopReason: "aborted" })]), failed = built([...request, agent([], { stopReason: "error", errorMessage: "Overloaded" })]);
  expect([said(stopped), failures(stopped), remarks(stopped)]).toEqual([[], ["Stopped."], ["好的，我把灯打开。"]]);
  expect([said(failed), failures(failed)]).toEqual([[], ["Overloaded"]]);
  // A later request doesn't speak for an earlier one.
  expect(said(built([...request, silent, person("谢谢"), agent(["不客气。"])]))).toEqual(["好的，我把灯打开。", "不客气。"]);
}, 60_000);

test("QS-05 a reply that is followed by the agent's bookkeeping, and then by nothing, is shown, is what the notification says, and is not asked for again", async () => {
  await withModel(async (f, teller) => {
    const told: any[] = [], notify = f.host.notify.bind(f.host);
    f.host.notify = ((note: any) => { told.push(note.body("zh-Hans")); return notify(note); }) as never;
    const { shown } = await ask(f, teller, "看看进度", [[list("看进度")], [reply, goal("等应用测完")], []]);
    expect(said(shown)).toEqual([reply]);
    expect(teller.requests).toHaveLength(3);
    await f.until(async () => told.length, value => value > 0);
    expect(told[0]).toStartWith("两边都看过了");
    // The same with an epilogue: the notification still begins with the reply.
    told.length = 0;
    const second = await ask(f, teller, "再看看", [[list("看进度")], [reply, goal("再等等")], ["目标也更新了。"]]);
    expect(said(second.shown)).toEqual([reply, "目标也更新了。"]);
    await f.until(async () => told.length, value => value > 0);
    expect(told[0]).toStartWith("两边都看过了");
  });
}, 120_000);

test("QS-06 a reply that never arrived is asked for once: some models hand over what they write before a call as reasoning and then end without a word; the person gets the reply, and nobody sees the question", async () => {
  await withModel(async (f, teller) => {
    const lost = [[list("看进度")], [{ think: "两边都看过了，网站已上线。" }, goal("等应用测完")]];
    const { id, shown } = await ask(f, teller, "现在怎么样了？", [...lost, [{ think: "The goal is set, so I'll end here without repeating the reply." }], [reply]]);
    expect(said(shown)).toEqual([reply]);
    expect(teller.requests).toHaveLength(4);
    const note = textOf(teller.requests[3]!.messages.at(-1)!.content);
    expect(teller.requests[3]!.messages.at(-1)!.role).toBe("user");
    expect(note).toMatch(/hasn't (?:reached|received)|haven't received/i);
    // Nobody sees the note: not in the chat, its title, the search, or what the agent remembers of its chats.
    const { isReplyNote } = await import(`${dir}/steer`);
    const own = note.replace(/^\[[^\]\n]+\]\n\n/, "").slice(0, 30);
    expect(own.length).toBe(30);
    expect(JSON.stringify(shown)).not.toContain(own);
    expect(shown.blocks.filter((block: any) => block.kind.type === "userText")).toHaveLength(1);
    expect(JSON.stringify(await f.json("/api/conversations"))).not.toContain(own);
    expect((await f.json<any>(`/api/search?q=${encodeURIComponent(own.slice(0, 20))}`)).results ?? []).toEqual([]);
    expect(isReplyNote({ role: "user", content: note, timestamp: 1 })).toBe(false);
    // The next message is a request of its own, and may be asked for once again.
    const again = await ask(f, teller, "还有呢？", [...lost, [], ["还有一件：周五开会。"]], id);
    expect(said(again.shown).at(-1)).toBe("还有一件：周五开会。");
    // Asked once, never twice; then the chat says so, in the language of the question.
    const before = teller.requests.length, silent = await ask(f, teller, "最后一件？", [...lost, [], []], id);
    expect(teller.requests.length - before).toBe(4);
    expect(said(silent.shown).at(-1)).toBe("这次没有收到回复。可以再问一句。");
    const english = await ask(f, teller, "What is the last one?", [...lost, [], []], id);
    expect(said(english.shown).at(-1)).toBe("No reply came this time. You can ask again.");
  });
}, 120_000);

test("QS-07 after its own bookkeeping the agent is told whether the person has its words, so it neither leaves the reply out nor repeats it; after any other step nothing is added", async () => {
  await withModel(async (f, teller) => {
    await ask(f, teller, "看看进度", [[list("看进度")], [reply, goal("甲")], [{ think: "Nothing to add." }]]);
    expect(lastResult(teller.requests[1]!)).not.toContain("person");
    expect(lastResult(teller.requests[2]!)).toMatch(/has what you wrote/);
    await ask(f, teller, "再看看", [[{ think: "两边都看过了。" }, goal("乙")], [reply]]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/hasn't reached the person/);
    // In a script that does nothing but bookkeeping, too; not in one that does more.
    await ask(f, teller, "三", [[script("记一下", `return await ox.goal.create({ purpose: "记目标", title: "丙", outcome: "丙" });`)], ["好。"]]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/hasn't reached the person/);
    await ask(f, teller, "四", [[script("看一下", `await ox.fs.list({ purpose: "看文件", path: "/" }); return await ox.goal.list({ purpose: "看目标" });`)], ["好。"]]);
    expect(lastResult(teller.requests.at(-1)!)).not.toContain("reached the person");
  });
  await withModel(async (f, teller) => {
    await ask(f, teller, "看看", [[{ think: "看过了。" }, goal("甲")], [reply]]);
    expect(lastResult(teller.requests.at(-1)!)).not.toContain("the person");
  }, { ...on, OPENOX_CLEAR_STATUS: "0" });
}, 120_000);

test("QS-08 silence that is meant stays silent: a thumbs-up alone, a request that was stopped, one that failed, and work nobody asked for just then", async () => {
  await withModel(async (f, teller) => {
    const { shown } = await ask(f, teller, "好的", [[call("ox_react", { emoji: "👍" })], []]);
    expect([said(shown), teller.requests.length]).toEqual([[], 2]);
    const chat = await newChat(f);
    teller.answers = [[list("看进度")], [{ until: new Promise(() => {}) }]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "看看" });
    await f.until(async () => teller.requests.length, value => value === 4);
    await f.json(`/api/conversations/${chat}/stop`, "POST");
    const stopped = await f.until(() => view(f, chat), value => !value.busy);
    await Bun.sleep(300);
    expect([said(stopped), failures(stopped), teller.requests.length]).toEqual([[], ["Stopped."], 4]);
    // A task's own run has its result, not a reply.
    await f.host.profile!.send(chat, "例行检查", [], { schedule: "例行检查" } as never);
    expect(teller.requests).toHaveLength(5);
  });
}, 120_000);

test("QS-09 the agent is told to work without a word and to reply once, last and complete; it is no longer told to give progress updates; without the gate its instructions are as before", async () => {
  let before = "", after = "";
  const prompt = async (extra: Record<string, string>) => { let text = "";
    await withModel(async (f, teller) => { await ask(f, teller, "hello there, how are you?", [["Fine."]]); text = JSON.stringify(teller.requests[0]); }, extra); return text; };
  before = await prompt({ ...on, OPENOX_CLEAR_STATUS: "0" }); after = await prompt(on);
  expect(before).toContain("Give brief progress updates during longer work.");
  expect(before).not.toContain("reply_delivery");
  expect(after).not.toContain("Give brief progress updates");
  const section = /<reply_delivery>(.*?)<\/reply_delivery>/.exec(after)?.[1] ?? "";
  for (const told of [/before or between tool calls/i, /last message/i, /language of their latest message/i, /one plain sentence/i, /purpose/i, /never how/i]) expect(section).toMatch(told);
  // Everything else is as it was.
  const plain = (text: string) => text.replace(/<reply_delivery>.*?<\/reply_delivery>(?:\\n)*/, "").replace(" Give brief progress updates during longer work.", "");
  expect(plain(after).length).toBe(plain(before).length);
}, 120_000);

test("QS-10 what a step is for follows from what it does: the agent's own bookkeeping, a look at a place, moving about, or something for the person", async () => {
  const { stepUse } = await import(`${dir}/shown`);
  const use = (name: string, args: object = {}) => { const found = stepUse(name, args); return [found.use ?? "do", ...found.at ? [found.at] : []].join(" "); };
  expect(Object.fromEntries([
    ["ox.goal.update"], ["ox.todo.create"], ["ox.schedule.list"], ["ox.followUp.start"], ["ox.memory.remember"], ["ox_evidence_route"], ["ox_react"], ["ox.skill.get"], ["ox.fs.read", { path: "skills/mail/SKILL.md" }],
  ].map(([name, args]) => [name, use(name as string, args as object)]))).toEqual({ "ox.goal.update": "own", "ox.todo.create": "own", "ox.schedule.list": "own", "ox.followUp.start": "own", "ox.memory.remember": "own",
    ox_evidence_route: "own", ox_react: "own", "ox.skill.get": "own", "ox.fs.read": "own" });
  expect(use("ox.computer.open_app", { app: "Terminal" })).toBe("look terminal");
  expect(use("ox_computer_observe", { app: "Terminal", window: "build" })).toBe("look terminal");
  expect(use("ox.computer.observe", {})).toBe("look");
  expect(use("ox.web.fetch", { url: "https://www.github.com/a/b" })).toBe("look github.com");
  expect(use("ox_evidence_fetch", { url: "https://example.com/x" })).toBe("look example.com");
  expect(use("ox.web.browser.navigate", { url: "https://shop.example/" })).toBe("look shop.example");
  expect(use("ox.fs.list", { path: "/" })).toBe("look files");
  expect(use("ox.fs.read", { path: "reports/a.md" })).toBe("look files");
  for (const args of [{ action: "scroll" }, { action: "press", key: "Tab" }, { action: "press", key: "ControlOrMeta+b" }, { action: "right_click" }]) expect(use("ox.computer.act", args)).toBe("move");
  for (const args of [{ action: "type", text: "x" }, { action: "press", key: "Enter" }, { action: "press", key: "ControlOrMeta+Return" }, { action: "drag" }]) expect(use("ox.computer.act", args)).toBe("do");
  expect(use("ox.computer.act", { action: "click" })).toBe("tap");
  expect(use("ox.computer.act", { action: "click", commits: "Send it" })).toBe("do");
  for (const name of ["ox.web.search", "ox.fs.write", "ox.code.run", "ox.service.invoke", "ox.media.generateImage", "ox.conversation.send", "ox.skill.run", "ox.settings.change"]) expect(use(name)).toBe("do");
}, 30_000);

// A day's real requests, in other words: their steps as they were recorded before this decision, without what they were for.
const checked = () => [person("现在怎么样"), agent([["a1", "execute", { purpose: "看两边现在的进度", source: "await ox.computer.open_app({purpose:'看编辑器', app:'com.example.editor'}); await ox.computer.open_app({ purpose: '看 Terminal', app: \"Terminal\" });" }]]),
  result("a1", "execute", [step("ox.computer.open_app", "看编辑器"), step("ox.computer.observe", "看编辑器"), step("ox.computer.open_app", "看 Terminal"), step("ox.computer.observe", "看 Terminal")]),
  agent([["a2", "execute", { purpose: "核对新版是否已上线", source: "await ox.web.fetch({ purpose: '看线上版本', url: 'https://site.example/app/' }); await ox.web.fetch({ purpose: '看最新提交', url: 'https://github.com/a/b' });" }]]),
  result("a2", "execute", [step("ox.web.fetch", "看线上版本", "error"), step("ox.web.fetch", "看最新提交"), step("ox.fs.stat", "看共享文件")]),
  agent([["a3", "execute", { purpose: "读最新提交号", source: "await ox.web.fetch({ purpose: '看最新提交', url: 'https://github.com/a/b/commits' });" }]]), result("a3", "execute", [step("ox.web.fetch", "看最新提交")]),
  agent([["a4", "execute", { purpose: "找新版的汇报", source: "await ox.computer.open_app({purpose:'看编辑器', app:'com.example.editor'});" }]]), result("a4", "execute", [step("ox.computer.open_app", "看编辑器"), step("ox.computer.observe", "找汇报")]),
  agent([reply])];
const relayed = () => [person("把这些发给他"), agent([["b0", "ox_evidence_route", { kind: "direct", language: "zh" }]]), result("b0", "ox_evidence_route", []),
  agent([["b1", "execute", { purpose: "打开项目会话", source: "await ox.computer.open_app({ purpose: '打开编辑器', app: 'Editor' });" }]]), result("b1", "execute", [step("ox.computer.open_app", "打开编辑器"), step("ox.computer.observe", "看编辑器"), step("ox.computer.act", "点输入框")]),
  agent([["b2", "execute", { purpose: "关掉菜单，点到输入框", source: "" }]]), result("b2", "execute", [step("ox.computer.act", "关菜单"), step("ox.computer.observe", "看编辑器"), step("ox.computer.act", "点输入框")]),
  agent([["b3", "ox_computer_act", { purpose: "输入体验反馈", action: "type", text: "…" }]]), result("b3", "ox_computer_act", [step("ox.computer.act", "输入体验反馈")]),
  agent([["b4", "execute", { purpose: "确认整段都在输入框里", source: "" }]]), result("b4", "execute", [step("ox.computer.observe", "看输入框")]),
  agent([["b5", "ox_computer_act", { purpose: "发送", action: "press", key: "Enter" }]]), result("b5", "ox_computer_act", [step("ox.computer.act", "发送")]),
  agent([["b6", "execute", { purpose: "确认发出且内容完整", source: "" }]]), result("b6", "execute", [step("ox.computer.observe", "看是否发出")]),
  agent([["b7", "ox_schedule_create", { purpose: "等他回复后告诉我" }]]), result("b7", "ox_schedule_create", [step("ox.schedule.create", "等他回复后告诉我")]),
  agent([["b8", "ox_goal_update", { purpose: "记录反馈已发出" }]]), result("b8", "ox_goal_update", [step("ox.goal.update", "记录反馈已发出", "error")], true),
  agent([["b9", "ox_goal_update", { purpose: "记录反馈已发出" }]]), result("b9", "ox_goal_update", [step("ox.goal.update", "记录反馈已发出")]), agent(["发过去了，他一回我就告诉你。"])];

test("QS-11 only steps that matter are listed: what does something, and the first look at each place; in chats from before this decision too", async () => {
  const { transcript } = await import(`${dir}/transcript`);
  const shown = (entries: any[]) => ({ blocks: transcript(entries, { steps: new Map(), quiet: true }).blocks });
  expect(listed(shown(checked()))).toEqual(["看两边现在的进度", "核对新版是否已上线"]);
  expect(listed(shown(relayed()))).toEqual(["打开项目会话", "输入体验反馈", "发送"]);
  // Each request has its own first look.
  expect(listed(shown([...checked(), ...checked()]))).toEqual(["看两边现在的进度", "核对新版是否已上线", "看两边现在的进度", "核对新版是否已上线"]);
  // Nothing is thrown away.
  expect(everyStep(shown(relayed()))).toEqual(everyStep({ blocks: transcript(relayed(), { steps: new Map() }).blocks }));
  // Bookkeeping alone lists nothing.
  expect(listed(shown([person("记一下"), agent([["c1", "ox_todo_create", { purpose: "记待办" }]]), result("c1", "ox_todo_create", [step("ox.todo.create", "记待办")]), agent(["记好了。"])]))).toEqual([]);
}, 60_000);

test("QS-12 what failed and then worked is not listed, nor the same step twice, nor a retry; what failed for good is, if it was to do something", async () => {
  const { transcript } = await import(`${dir}/transcript`);
  const shown = (...calls: [string, string, string, string?][]) => listed({ blocks: transcript([person("把它做完"), ...calls.flatMap(([id, purpose, name, state]) =>
    [agent([[id, "execute", { purpose, source: "" }]]), result(id, "execute", [step(name, purpose, state ?? "ok")], state === "error")]), agent(["做完了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(shown(["1", "保存文件", "ox.fs.write", "error"], ["2", "保存文件", "ox.fs.write"])).toEqual(["保存文件"]);
  expect(shown(["1", "存到桌面", "ox.fs.write", "error"], ["2", "换个办法存", "ox.fs.write"])).toEqual(["换个办法存"]);
  expect(shown(["1", "保存文件", "ox.fs.write"], ["2", "发给他", "ox.service.invoke", "error"])).toEqual(["保存文件", "发给他"]);
  expect(shown(["1", "打开网页", "ox.web.fetch", "error"], ["2", "保存文件", "ox.fs.write"])).toEqual(["保存文件"]);
  expect(shown(["1", "搜索价格", "ox.web.search"], ["2", "再搜一次", "ox.web.search"], ["3", "Search again", "ox.web.search"], ["4", "搜索评价", "ox.web.search"])).toEqual(["搜索价格", "搜索评价"]);
  expect(shown(["1", "搜索价格", "ox.web.search"], ["2", "搜索价格", "ox.web.search"])).toEqual(["搜索价格"]);
}, 60_000);

test("QS-13 the language of a message is told by its words, not by names, links, code or a single short word", async () => {
  const { languageOf } = await import(`${dir}/shown`);
  for (const text of ["现在怎么样", "terminal和app", "打开 Terminal 看 GitHub Copilot 的 PR", "把 \"please send me the report by Friday\" 翻译成中文", "v3.4 好了吗"]) expect([text, languageOf(text)]).toEqual([text, "zh"]);
  for (const text of ["How is it going?", "What does 你好 mean in English?", "please check the build", "is it done"]) expect([text, languageOf(text)]).toEqual([text, "en"]);
  for (const text of ["今日の天気はどうですか", "지금 상태 어때?", "Как дела сейчас?", "Quel temps fait-il demain matin"]) expect([text, languageOf(text)]).toEqual([text, "other"]);
  for (const text of ["ok", "hi", "👍", "v3.4", "https://example.com/what-is-this", "`git status`", "12/28", ""]) expect([text, languageOf(text)]).toEqual([text, undefined]);
}, 30_000);

test("QS-14 labels are in the language of the latest message that has one; one in the wrong language is replaced by a plain one, and the original is kept; other languages are left alone", async () => {
  const { transcript } = await import(`${dir}/transcript`);
  const request = (text: string, purpose: string, name = "execute", args: object = { source: "" }, inner = step("ox.computer.open_app", "Look")) => { const id = `l${++count}`;
    return [person(text), agent([[id, name, { purpose, ...args }]]), result(id, name, [inner]), agent(["好了。"])]; };
  const shown = (entries: any[]) => { const blocks = transcript(entries, { steps: new Map(), quiet: true }).blocks as any[];
    return { listed: listed({ blocks }), languages: blocks.filter(block => block.kind.type === "thinking").map(block => block.kind.language), originals: blocks.filter(block => block.kind.type === "thinking").flatMap(block => block.kind.trace.entries.flatMap((entry: any) => entry.invocation && !entry.invocation.quiet ? [entry.invocation.purpose] : [])) }; };
  expect(shown(request("看看 Terminal", "Check the build", "ox_computer_observe", { app: "Terminal" }, { ...step("ox.computer.observe", "Check the build") }))).toEqual({ listed: ["查看 Terminal"], languages: ["zh"], originals: ["Check the build"] });
  expect(shown(request("How is the build going?", "看进度", "ox_computer_observe", { app: "Terminal" }, step("ox.computer.observe", "看进度"))).listed).toEqual(["Look at Terminal"]);
  expect(shown(request("保存一下", "Save it", "execute", { source: "" }, step("ox.fs.write", "Save it"))).listed).toEqual(["保存文件"]);
  // A script's own label is wrong, but one of its steps has the right words.
  expect(shown(request("发给他", "Send it", "execute", { source: "" }, step("ox.service.invoke", "发给他"))).listed).toEqual(["发给他"]);
  // "ok" and a link don't change the language; a sentence does.
  expect(shown([...request("看看进度", "看进度"), ...request("ok", "再打开网页", "ox_web_fetch", { url: "https://a.example/" }, step("ox.web.fetch", "x")), ...request("And how about the other one?", "Read the page", "ox_web_fetch", { url: "https://b.example/" }, step("ox.web.fetch", "x"))]).languages).toEqual(["zh", "zh", "en"]);
  expect(shown(request("Quel temps fait-il demain matin", "Lire la météo", "ox_web_fetch", { url: "https://meteo.example/" }, step("ox.web.fetch", "x")))).toMatchObject({ listed: ["Lire la météo"], languages: [undefined] });
}, 60_000);

test("QS-15 a short question the routing step finds unclear goes to the agent, which knows the conversation; only a chat's first message is still answered with a question", async () => {
  await fixture(async f => {
    const teller = await useTeller(f), route = (kind: string) => [call("ox_evidence_route", { kind, language: "zh" })];
    const { id } = await ask(f, teller, "帮我盯着构建进度，写一句话就好", [route("direct"), ["构建还在跑。"]]);
    const { shown } = await ask(f, teller, "现在？", [route("clarify"), ["还在跑，已经过了一半。"]], id);
    expect(said(shown)).toEqual(["构建还在跑。", "还在跑，已经过了一半。"]);
    const first = await ask(f, teller, "现在？", [route("clarify")]);
    expect(said(first.shown)).toEqual(["请说明要查公开资料，还是处理你自己的文件或数据。尚未进行公开检索。"]);
  }, { ...on, OPENOX_EVIDENCE_ONLY: "1" }, { browser: false, name: "quiet-steps" });
}, 120_000);

test("QS-16 a step keeps what it was for as it is run, so a second place is listed later in the same request, and what a script does counts, not its name", async () => {
  await withModel(async (f, teller) => {
    const { shown } = await ask(f, teller, "整理一下文件", [[list("看有哪些文件")], [script("再读一遍列表", `return await ox.fs.list({ purpose: "看列表", path: "/" });`)],
      [script("写好清单", `await ox.fs.list({ purpose: "看列表", path: "/" }); return await ox.fs.write({ purpose: "写清单", path: "清单.md", content: "一" });`)], ["清单写好了。"]]);
    expect(listed(shown)).toEqual(["看有哪些文件", "写好清单"]);
    const { transcript } = await import(`${dir}/transcript`);
    const looks = (first: object, second: object) => listed({ blocks: transcript([person("看看"), agent([["1", "execute", { purpose: "看第一个", source: "" }]]), result("1", "execute", [{ ...step("ox.computer.observe", "看"), ...first }]),
      agent([["2", "execute", { purpose: "看第二个", source: "" }]]), result("2", "execute", [{ ...step("ox.computer.observe", "看"), ...second }]), agent(["看好了。"])], { steps: new Map(), quiet: true }).blocks });
    expect(looks({ use: "look", at: "mail" }, { use: "look", at: "notes" })).toEqual(["看第一个", "看第二个"]);
    expect(looks({ use: "look", at: "mail" }, { use: "look", at: "mail" })).toEqual(["看第一个"]);
  });
}, 120_000);

test("QS-17 search, copying, and what the agent recalls of a chat leave remarks out, while a message that quotes one still finds it", async () => {
  await withModel(async (f, teller) => {
    const { shown } = await ask(f, teller, "看看进度", [[list("看进度")], ["Zebrafish went missing; retrying.", list("再看一次")], [reply]]);
    expect(remarks(shown)).toEqual(["Zebrafish went missing; retrying."]);
    const found = async (query: string) => JSON.stringify(await f.json(`/api/search?q=${encodeURIComponent(query)}`));
    expect(await found("旧链接还能打开")).toContain("旧链接还能打开");
    expect(await found("Zebrafish")).not.toContain("went missing");
    const source = shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).find((entry: any) => entry.said).said.source as string;
    expect(shown.messageActions.targets[source].role).toBe("assistant");
  });
}, 120_000);

let count = 0;
const clock = () => 1_790_000_000_000 + ++count * 1_000;
const entry = (kind: string, message: object, data?: object) => ({ id: ++count, kind, conversationId: 1, model: [message], ...data ? { data } : {} });
function person(text: string) { return entry("ox.user.input", { role: "user", content: text, timestamp: clock() }); }
function agent(parts: (string | [id: string, name: string, args: object])[], more: object = {}) {
  return entry("pi.assistant", { role: "assistant", content: parts.map(part => typeof part === "string" ? { type: "text", text: part } : { type: "toolCall", id: part[0], name: part[1], arguments: part[2] }),
    stopReason: parts.some(part => typeof part !== "string") ? "toolUse" : "stop", timestamp: clock(), ...more });
}
function step(name: string, purpose: string, status = "ok") { return { name, purpose, status, ...status === "error" ? { error: "It didn't work." } : {} }; }
function result(toolCallId: string, toolName: string, steps: object[], isError = false) {
  return entry("pi.tool-result", { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: isError ? "It didn't work." : "ok" }], details: { purpose: "", steps }, isError, timestamp: clock() }, { diagnostics: [] });
}

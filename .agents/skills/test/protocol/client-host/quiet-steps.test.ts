import { expect, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { native } from "./fixtures/provider-fakes";
import { zipDecode } from "../../../../../apps/linux/src/vm/skills-package";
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
    const told: any[] = [], host = f.host as unknown as { notify(note: any): unknown }, notify = host.notify.bind(f.host);
    host.notify = note => { told.push(note.body("zh-Hans")); return notify(note); };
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
    expect(JSON.stringify(await search(f, own.slice(0, 20)))).not.toContain(own);
    expect(isReplyNote({ role: "user", content: note, timestamp: 1 })).toBe(false);
    // The next message is a request of its own, and may be asked for once again.
    const again = await ask(f, teller, "还有呢？", [...lost, [], ["还有一件：周五开会。"]], id);
    expect(said(again.shown).at(-1)).toBe("还有一件：周五开会。");
    expect(textOf(teller.requests.at(-1)!.messages.at(-1)!.content)).toContain("haven't received a reply");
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
    expect(lastResult(teller.requests[2]!)).toMatch(/the person has “两边都看过了.*If that is your complete reply, end here without another word\. Otherwise write what they are still missing as your last message/s);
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
  const labels: string[][] = [], updates: string[] = [];
  const prompt = async (extra: Record<string, string>) => { let text = "";
    await withModel(async (f, teller) => { await ask(f, teller, "hello there, how are you?", [["Fine."]]); const { tools, ...rest } = teller.requests[0]!; text = JSON.stringify(rest);
      labels.push([...new Set((tools as any[]).map(tool => tool.function.parameters?.properties?.purpose?.description as string | undefined).filter(label => label !== undefined))]);
      updates.push((f.host.profile as any).contracts["ox.user.progress"].description); }, extra); return text; };
  before = await prompt({ ...on, OPENOX_CLEAR_STATUS: "0" }); after = await prompt(on);
  // Every tool says what its label is for, and in which language; a message along the way is for those who asked for one.
  expect(labels[0]!.join()).not.toContain("language");
  expect(labels[1]!.every(label => /for the user/.test(label) && /their language/.test(label))).toBe(true);
  expect(labels[1]!.length).toBeGreaterThan(0);
  expect([updates[0]!.includes("Use it during longer multi-step work"), updates[1]!.includes("Use it during longer multi-step work"), /only if they asked/i.test(updates[1]!)]).toEqual([true, false, true]);
  expect(before).toContain("Give brief progress updates during longer work.");
  expect(before).not.toContain("reply_delivery");
  expect(after).not.toContain("Give brief progress updates");
  const section = /<reply_delivery>(.*?)<\/reply_delivery>/.exec(after)?.[1] ?? "";
  for (const told of [/before or between tool calls/i, /last message/i, /language of their latest message/i, /one plain sentence/i, /purpose/i, /never how/i]) expect(section).toMatch(told);
  // Everything else is as it was, but for times and numbers.
  const plain = (text: string) => text.replace(/<reply_delivery>.*?<\/reply_delivery>(?:\\n)*/, "").replace(" Give brief progress updates during longer work.", "").replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{16,}\b/gi, "ID").replace(/\d+/g, "0");
  expect(plain(after)).toBe(plain(before));
}, 120_000);

test("QS-10 what a step is for follows from what it does: the agent's own bookkeeping, a look at a place, moving about, or something for the person", async () => {
  const { stepUse } = await import(`${dir}/shown`);
  const use = (name: string, args: object = {}) => { const found = stepUse(name, args); return [found.use, ...found.at ? [found.at] : []].join(" "); };
  expect(Object.fromEntries([
    ["ox.goal.update"], ["ox.todo.create"], ["ox.schedule.list"], ["ox.followUp.start"], ["ox.memory.remember"], ["ox_evidence_route"], ["ox_react"], ["ox.skill.get"], ["ox.fs.read", { path: "skills/mail/SKILL.md" }],
  ].map(([name, args]) => [name, use(name as string, args as object)]))).toEqual({ "ox.goal.update": "own", "ox.todo.create": "own", "ox.schedule.list": "own", "ox.followUp.start": "own", "ox.memory.remember": "own",
    ox_evidence_route: "own", ox_react: "own", "ox.skill.get": "own", "ox.fs.read": "own" });
  expect(use("ox.computer.open_app", { app: "Terminal" })).toBe("look Terminal");
  expect(use("ox_computer_observe", { app: "Terminal", window: "build" })).toBe("look Terminal");
  // Its name has an underscore of its own: a direct tool and a script say the same.
  expect(use("ox_computer_open_app", { app: "Terminal" })).toBe("look Terminal");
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
const relayed = () => [person("把这些发给他"), agent([["b0", "ox_evidence_route", { kind: "direct", language: "zh" }]]), routed("b0"),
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
  // Where an old script looked is told by the places it names.
  const old = (id: string, purpose: string, app: string) => [agent([[id, "execute", { purpose, source: `return await ox.computer.observe({ purpose: "看", app: '${app}' });` }]]), result(id, "execute", [step("ox.computer.observe", "看一眼")])];
  expect(listed(shown([person("看看两边"), ...old("o1", "看编辑器", "Editor"), ...old("o2", "看终端", "Terminal"), ...old("o3", "看编辑器有没有变", "Editor"), agent(["都看了。"])]))).toEqual(["看编辑器", "看终端"]);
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
  for (const text of ["现在怎么样", "terminal和app", "打开 Terminal 看 GitHub Copilot 的 PR", "把 \"please send me the report by Friday\" 翻译成中文", "v3.4 好了吗", "等它做完再发：please check the build and tell me how it is going", "hi 现在怎么样"]) expect([text, languageOf(text)]).toEqual([text, "zh"]);
  for (const text of ["How is it going?", "What does 你好 mean in English?", "What does \"你好，我明天到，记得带伞\" mean?", "please check the build", "is it done"]) expect([text, languageOf(text)]).toEqual([text, "en"]);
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
  // Only the person's own words count: not a task's, not what a skill says, and not the Host's note that goes on with a request.
  const marks = (entries: any[], at: number, mark: object) => new Map([[entries[at].id, mark]]);
  const told = (own: string, words: string, mark: object) => { const entries = [...request(own, "看进度"), ...request(words, "Check it", "ox_web_fetch", { url: "https://a.example/" }, step("ox.web.fetch", "x"))];
    return (transcript(entries, { steps: new Map(), quiet: true, runs: true }, marks(entries, 4, mark)).blocks as any[]).filter(block => block.kind.type === "thinking").map(block => block.kind.language); };
  expect(told("看看进度", "Check the build every hour and say what is new", { schedule: "Build" })).toEqual(["zh", "zh"]);
  expect(told("看看进度", "Go on with what is left of this request", { continuation: true })).toEqual(["zh", "zh"]);
  expect(told("看看进度", "Read the page and say what is new", { skill: { name: "page", argument: "" } })).toEqual(["zh", "zh"]);
  expect(told("How is it going now?", "Read the page and say what is new", { skill: { name: "page", argument: "看最新的" } })).toEqual(["en", "zh"]);
  // A chat with nothing but a task's runs: its words are all there is to go by.
  const alone = request("每小时看一次构建，有新的就说", "Check it", "ox_web_fetch", { url: "https://a.example/" }, step("ox.web.fetch", "x"));
  expect((transcript(alone, { steps: new Map(), quiet: true }, marks(alone, 0, { schedule: "构建" })).blocks as any[]).find(block => block.kind.type === "thinking").kind.language).toBe("zh");
  // In French nobody can tell whether a label only says how, so it stays; without any hint of the person's language, the label's own decides.
  expect(shown(request("Ouvre la carte du restaurant et dis moi le plat", "Ouvrir le menu", "ox_computer_observe", { app: "Safari" }, step("ox.computer.observe", "x"))).listed).toEqual(["Ouvrir le menu"]);
  expect(shown([...request("ok", "切到另一个窗口", "ox_computer_observe", { app: "Terminal" }, step("ox.computer.observe", "x"))]).listed).toEqual(["查看 Terminal"]);
  expect(shown([...request("ok", "Switch to the other window", "ox_computer_observe", { app: "Terminal" }, step("ox.computer.observe", "x"))]).listed).toEqual(["Look at Terminal"]);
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
    // What a step was for is kept as it runs, since its input isn't: reading a log is the agent's own business, reading a file isn't.
    await ask(f, teller, "先写两个文件", [[script("写两个文件", `await ox.fs.write({ purpose: "写", path: "/build.log", content: "一" }); return await ox.fs.write({ purpose: "写", path: "/说明.md", content: "二" });`)], ["写好了。"]]);
    const read = async (path: string) => listed((await ask(f, teller, `看看 ${path}`, [[script("读一下", `return await ox.fs.read({ purpose: "读", path: ${JSON.stringify(path)} });`)], ["看过了。"]])).shown);
    expect([await read("/build.log"), await read("/说明.md")]).toEqual([[], ["读一下"]]);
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
    const found = async (query: string) => JSON.stringify(await search(f, query));
    expect(await found("今晚会有结果")).toContain("今晚会有结果");
    expect(await found("Zebrafish")).not.toContain("went missing");
    const source = shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).find((entry: any) => entry.said).said.source as string;
    expect(shown.messageActions.targets[source].role).toBe("assistant");
  });
}, 120_000);

test("QS-18 a thumbs-up is an answer even with the routing step and the agent's own bookkeeping beside it: nobody is asked for more and nothing says that a reply is missing; with real work beside it, it isn't", async () => {
  await fixture(async f => {
    const teller = await useTeller(f), route = [call("ox_evidence_route", { kind: "direct", language: "zh" })], like = call("ox_react", { emoji: "👍" });
    const { id, shown } = await ask(f, teller, "帮我看看构建", [route, [list("看构建")], [reply]]);
    expect(said(shown)).toEqual([reply]);
    const before = teller.requests.length, thanked = await ask(f, teller, "好的，谢谢你", [route, [like, goal("收尾")], []], id);
    expect([said(thanked.shown), teller.requests.length - before]).toEqual([[reply], 3]);
    // Later in the chat it still isn't called missing.
    const next = await ask(f, teller, "再帮我看看文件", [route, [like, list("看文件")], [], ["文件都在。"]], id);
    expect(said(next.shown)).toEqual([reply, "文件都在。"]);
  }, { ...on, OPENOX_EVIDENCE_ONLY: "1" }, { browser: false, name: "quiet-steps" });
}, 120_000);

test("QS-19 a request that failed says so itself, so no line about a missing reply stands beside the error; when the next message has taken the error's place, the line is what is left of it", async () => {
  await fixture(async f => {
    const teller = await useTeller(f), chat = await newChat(f), wrong = [call("ox_evidence_route", { kind: "invalid", language: "zh" })];
    teller.answers = [wrong, wrong, wrong, wrong];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "看看现在的进度" });
    const failed = await f.until(() => view(f, chat), value => !value.busy && !!value.error);
    expect([failed.busy, !!failed.error, said(failed)]).toEqual([false, true, []]);
    const { shown } = await ask(f, teller, "现在呢，好了吗", [[call("ox_evidence_route", { kind: "direct", language: "zh" })], ["好了。"]], chat);
    expect(said(shown)).toEqual(["这次没有收到回复。可以再问一句。", "好了。"]);
  }, { ...on, OPENOX_EVIDENCE_ONLY: "1" }, { browser: false, name: "quiet-steps" });
}, 120_000);

test("QS-28 what goes on after the person answered a card is still their request: a lost reply is asked for once and a missing one is called missing; a notice of the Host's in between is no answer; a check of the agent's own stays silent", async () => {
  await withModel(async (f, teller) => {
    const { id } = await ask(f, teller, "看看两边的进度", [[list("看进度")], ["你用完电脑以后，点一下「交还」。"]]);
    const goesOn = async (origin: object, answers: Parameters<typeof ask>[3]) => { const before = teller.requests.length; teller.answers = [...answers];
      const result = await (f.host as any).submitTask(false, id, "The card was answered: Hand back to OpenOx. Go on with the request.", [], origin, crypto.randomUUID(), undefined, undefined, undefined, { trusted: true, title: "进度" });
      const shown = await f.until(() => view(f, id), value => !value.busy);
      return { asked: teller.requests.length - before, last: said(shown).at(-1), told: result.text }; };
    const lost = [[list("看进度")], [{ think: "两边都看过了，网站已上线。" }, goal("等应用测完")]];
    expect(await goesOn({ continuation: true, handoff: true }, [...lost, [], [reply]])).toEqual({ asked: 4, last: reply, told: reply });
    // With an epilogue, what is told is still the whole reply.
    expect(await goesOn({ continuation: true, handoff: true }, [[list("看进度")], [reply, goal("再等等")], ["目标也更新了。"]])).toEqual({ asked: 3, last: "目标也更新了。", told: `${reply}\n\n目标也更新了。` });
    expect(await goesOn({ continuation: true }, [[list("看进度")], []])).toMatchObject({ asked: 2, last: "目标也更新了。" });
  });
  const { transcript, followNoticeKind } = await import(`${dir}/transcript`), missing = "这次没有收到回复。可以再问一句。";
  const card = { ...step("ox.computer.observe", "看进度"), handoff: "p1", body: "Finish what you're doing.", options: [], prompt: { kind: "page", title: "Your turn", page: "", done: "Hand back to OpenOx" } };
  const notice = { id: ++count, kind: followNoticeKind, conversationId: 1, data: { followThrough: { id: "n1", kind: "unlocked", name: "看进度", at: clock() } } };
  const look = (id: string, more: object = step("ox.computer.observe", "看进度")) => [agent([[id, "execute", { purpose: "看进度", source: "" }]]), result(id, "execute", [more])];
  const shown = (entries: any[], goesOn?: any) => said({ blocks: transcript(entries, { steps: new Map(), quiet: true, runs: true, personalInitiative: true }, new Map(goesOn ? [[goesOn.id, { continuation: true }]] : [])).blocks });
  // He asks why nobody answered: the Mac is unlocked for it, that is noted in the chat, and no word follows.
  expect(shown([person("什么情况现在，你怎么没回我消息"), ...look("n1"), notice, ...look("n2"), agent([])])).toEqual([missing]);
  // One that says the request used up its allowance is the reason there is no reply, so nothing stands beside it.
  const limit = { ...notice, id: ++count, data: { followThrough: { id: "n2", kind: "limit", what: "steps", at: clock() } } };
  expect(shown([person("再检查几遍"), ...look("n3"), limit])).toEqual([]);
  const answered = { id: ++count, kind: "ox.handoff.answer", conversationId: 1, data: { prompt: "p1", answer: "Hand back to OpenOx", at: clock() } }, on1 = person("The card was answered. Go on with the request.");
  const handed = [person("看看进度"), ...look("h1", card), agent(["你用完电脑以后，点一下「交还」。"])];
  expect(shown([...handed, answered, on1, ...look("h2"), agent([])], on1)).toEqual(["你用完电脑以后，点一下「交还」。", missing]);
  // A card says what it says: nobody is asked for more while it waits, and nothing is called missing. Without one, somebody is.
  const { unanswered } = await import(`${dir}/shown`), messages = (entries: any[]) => entries.flatMap(entry => entry.model ?? []), waits = [person("看看进度"), ...look("h3", card), agent([])];
  expect([unanswered(messages(waits)), shown(waits)]).toEqual([undefined, []]);
  expect(unanswered(messages([person("看看进度"), ...look("h4"), agent([])]))).toEqual({ has: [] });
  // The agent looks again by itself later: nothing to say is nothing to say.
  expect(shown([...handed, on1, ...look("h2"), agent([])], on1)).toEqual(["你用完电脑以后，点一下「交还」。"]);
}, 120_000);

test("QS-29 a label that says how the agent gets there and not what for isn't shown: a click or a key that only gets it there isn't listed, a look is called by what it looks at, and work that was done keeps its words", async () => {
  const { transcript } = await import(`${dir}/transcript`);
  const act = (purpose: string, more: object = {}) => ({ ...step("ox.computer.act", purpose), ...more }), see = (purpose: string, more: object = {}) => ({ ...step("ox.computer.observe", purpose), ...more });
  const shown = (...calls: [purpose: string, steps: object[], name?: string, args?: object][]) => listed({ blocks: transcript([person("看看进度"), ...calls.flatMap(([purpose, steps, name = "execute", args = {}]) => { const id = `h${++count}`;
    return [agent([[id, name, { purpose, source: "", ...args }]]), result(id, name, steps)]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  const open: [string, object[], string, object] = ["打开编辑器", [step("ox.computer.open_app", "打开编辑器")], "ox_computer_open_app", { app: "Editor" }];
  // Opened by a direct tool, then read by a script: one look at one place.
  expect(shown(open, ["确认会话空闲、输入框为空", [see("看编辑器")]], ["输入要求", [act("输入要求")], "ox_computer_act", { action: "type", text: "…" }])).toEqual(["打开编辑器", "输入要求"]);
  expect(shown(open, ["把光标移到输入内容末尾", [act("点输入框"), act("移到末尾")]], ["补上要求", [act("补上要求")], "ox_computer_act", { action: "type", text: "…" }])).toEqual(["打开编辑器", "补上要求"]);
  // The first look has a label about tabs, windows or waiting: one of its own steps says it better, or a plain one does.
  expect(shown(["切到改代码的那个标签", [step("ox.computer.open_app", "打开 Terminal"), see("看 Terminal"), act("切标签")]])).toEqual(["打开 Terminal"]);
  expect(shown(["从底部小步上滚找回答", [act("回到底部"), act("上滚"), see("读", { use: "look", at: "Terminal" })]])).toEqual(["查看 Terminal"]);
  expect(shown(["等窗口出结果", [see("读")]])).toEqual(["查看电脑"]);
  // A click that opens something is worth a line, without the part about the input box.
  expect(shown(["打开周报会话并点输入框", [step("ox.computer.open_app", "打开编辑器"), see("看编辑器"), act("打开周报会话"), act("点输入框")]])).toEqual(["打开周报会话"]);
  // What was typed, sent, saved or run keeps the agent's words, even with such a word in them, and so does what is read on the web or in files.
  expect(shown(["修好侧边栏的菜单", [step("ox.code.run", "修好侧边栏的菜单")]])).toEqual(["修好侧边栏的菜单"]);
  expect(shown(["在输入框里写上要求", [act("在输入框里写上要求")], "ox_computer_act", { action: "type", text: "…" }])).toEqual(["在输入框里写上要求"]);
  expect(shown(["看今天的菜单", [step("ox.web.fetch", "看今天的菜单")], "ox_web_fetch", { url: "https://canteen.example/" }])).toEqual(["看今天的菜单"]);
  // A label that names the agent's own functions is for nobody: finding out how one works isn't listed, and what one did gets a plain label.
  expect(shown(["Check ox.fs.read signature", []], ["算一下总价", []])).toEqual(["算一下总价"]);
  expect(shown(["用 ox.fs.write 存清单", [step("ox.fs.write", "存清单")]])).toEqual(["存清单"]);
  expect(shown(["Type the packaging request", [act("Type the packaging request")], "ox_computer_act", { action: "type", text: "…" }])).toEqual(["输入文字"]);
  expect(shown(["说一下接下来做什么", [step("ox.user.progress", "说一声")]])).toEqual([]);
  // One app under its name and under its identifier is one place.
  expect(shown(["看编辑器", [see("看编辑器", { use: "look", at: "Editor" })]], ["看它写到哪了", [see("看它写到哪了", { use: "look", at: "Editor" })], "ox_computer_observe", { app: "com.example.editor" }])).toEqual(["看编辑器"]);
}, 60_000);

test("QS-30 what the Host tells the agent stays between the two: a task it made is still read from the result, and neither the chat nor an export of it holds the Host's words, or takes its question for the person's", async () => {
  await withModel(async (f, teller) => {
    const text = "每天早上八点说一下计划", daily = call("ox_schedule_create", { purpose: "建好每天的提醒", name: "每天的计划", prompt: "说一下今天的计划。", frequency: "daily", hour: 8, minute: 0, timeZone: "America/Los_Angeles", request: text });
    const { id, shown } = await ask(f, teller, text, [[daily], [], ["好的，每天早上八点告诉你。"]]);
    expect(lastResult(teller.requests[1]!)).toMatch(/hasn't reached the person/);
    expect(textOf(teller.requests[2]!.messages.at(-1)!.content)).toMatch(/haven't received a reply/);
    const made = shown.blocks.flatMap((block: any) => block.kind.trace?.entries ?? []).find((entry: any) => entry.invocation?.name === "ox_schedule_create").invocation;
    expect(JSON.parse(made.outcome.succeeded._0)).toMatchObject({ name: "每天的计划", request: text });
    const file = await f.api(`/api/conversations/${id}/export`);
    expect(file.status).toBe(200);
    const out = zipDecode(new Uint8Array(await file.arrayBuffer()), 1e8, 1e8, 256).map(part => new TextDecoder().decode(part.data)).join("\n");
    expect(out).toContain("每天早上八点告诉你");
    expect([JSON.stringify(shown), out].filter(words => /reached the person|received a reply|From OpenOx/.test(words))).toEqual([]);
  });
}, 120_000);

// Found by a second reader of the finished change (QS-31–QS-39).
test("QS-31 what the model writes beside the routing step reaches nobody, so it doesn't count as a reply; that step reads the person's words and not the Host's question; asked back once, an unclear message goes to the agent", async () => {
  await fixture(async f => {
    const teller = await useTeller(f), route = (kind: string, before?: string) => [...before ? [before] : [], call("ox_evidence_route", { kind, language: "zh" })];
    const { id, shown } = await ask(f, teller, "现在怎么样了？", [route("direct", "先想想要看什么：\n- 网站\n- 应用"), [{ think: "两边都看过了。" }, goal("等结果")], [], [reply]]);
    expect(said(shown)).toEqual([reply]);
    expect(lastResult(teller.requests[2]!)).toMatch(/hasn't reached the person/);
    const before = teller.requests.length;
    await ask(f, teller, "还有呢？", [route("direct"), ["没有了。"]], id);
    expect(teller.requests[before]!.messages.filter(message => message.role === "user").map(message => textOf(message.content).split("\n").at(-1))).toEqual(["现在怎么样了？", "还有呢？"]);
    const other = await ask(f, teller, "现在？", [route("clarify")]);
    expect(said(other.shown)[0]).toStartWith("请说明要查公开资料");
    const again = await ask(f, teller, "现在情况", [route("clarify"), ["还在跑。"]], other.id);
    expect(said(again.shown).at(-1)).toBe("还在跑。");
  }, { ...on, OPENOX_EVIDENCE_ONLY: "1" }, { browser: false, name: "quiet-steps" });
}, 120_000);

test("QS-32 a plan at the start doesn't stand for the outcome, and an answer to what was asked before doesn't stand for the one to what the person added: a lost reply is asked for, and the agent hears what has arrived", async () => {
  await withModel(async (f, teller) => {
    const plan = "我这样来：\n1. 先看两边的进度\n2. 再告诉你结果";
    const { shown } = await ask(f, teller, "看看两边的进度", [[plan, list("看进度")], [{ think: "两边都看过了。" }, goal("等结果")], [], [reply]]);
    expect(said(shown)).toEqual([plan, reply]);
    expect(lastResult(teller.requests[2]!)).toMatch(/the person has “我这样来.*hasn't reached them/);
    const note = textOf(teller.requests[3]!.messages.at(-1)!.content);
    expect(note).toContain("我这样来");
    expect(note).not.toContain("haven't received a reply");
    // The reply itself did arrive: nothing is asked, and the agent hears which words they have.
    const second = await ask(f, teller, "再看看", [[list("看进度")], [reply, goal("再等等")], []]);
    expect([said(second.shown), teller.requests.length]).toEqual([[reply], 7]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/the person has “两边都看过了/);
    await ask(f, teller, "都看一遍", [[plan, list("看进度")], [reply, goal("再等一天")], []]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/the person has “我这样来[^“]*”, “两边都看过了/);
  });
  const { sinceTheirWords, unanswered } = await import(`${dir}/shown`), { steerContent } = await import(`${dir}/steer`), { transcript } = await import(`${dir}/transcript`);
  const kept = (id: string) => [agent([[id, "ox_goal_update", { purpose: "记一下" }]]), result(id, "ox_goal_update", [step("ox.goal.update", "记一下")])];
  const steered = [person("看看两边的进度"), agent([reply, ["s0", "ox_goal_list", { purpose: "看目标" }], ["s1", "ox_web_fetch", { purpose: "看价格", url: "https://a.example/" }]]), result("s0", "ox_goal_list", [step("ox.goal.list", "看目标")]), result("s1", "ox_web_fetch", [step("ox.web.fetch", "看价格")]),
    { ...entry("ox.user.steer", { role: "user", content: steerContent("那价格呢？"), timestamp: clock() }) }, ...kept("s2"), agent([])];
  expect(unanswered(sinceTheirWords(steered.flatMap(row => row.model as any[])))).toEqual({ has: [] });
  expect(said({ blocks: transcript(steered, { steps: new Map(), quiet: true }).blocks })).toEqual([reply, "这次没有收到回复。可以再问一句。"]);
  // The steps before and after what they added belong to one request still.
  expect(listed({ blocks: transcript(steered, { steps: new Map(), quiet: true }).blocks })).toEqual(["看价格"]);
}, 120_000);

test("QS-33 a summary the Host writes while a request runs doesn't make it forget what the person has, or that it has asked", async () => {
  await withModel(async (f, teller) => {
    const profile = f.host.profile as any, entries = profile.entries.bind(profile), summary = { id: 999_999, kind: "pi.compaction", model: [{ role: "user", content: "The conversation history before this point was compacted into the following summary:\n\nThey asked for the progress.", timestamp: Date.now() }] };
    const { id } = await ask(f, teller, "你好", [["你好！"]]);
    // Only for what the Host reads to decide this; the chat itself stays as it is.
    profile.entries = async (reference: unknown, limit?: number) => limit === 200 ? [...await entries(reference, limit), summary] : entries(reference, limit);
    try {
      const arrived = await ask(f, teller, "看看进度", [[list("看进度")], [reply, goal("等结果")], []], id);
      expect([said(arrived.shown).at(-1), teller.requests.length]).toEqual([reply, 4]);
      const never = await ask(f, teller, "再看看", [[list("看进度")], [], [], []], id);
      expect([said(never.shown).at(-1), teller.requests.length]).toEqual(["这次没有收到回复。可以再问一句。", 7]);
    } finally { profile.entries = entries; }
  });
}, 120_000);

test("QS-34 nothing that was shown is taken back: short words wait until the message is finished, and a script is judged by what it may do", async () => {
  const { transcript } = await import(`${dir}/transcript`), words = "我记一下，再去看网站。";
  const at = (parts: Parameters<typeof agent>[0], more: object = {}) => { const [asked, partial] = [person("看看网站"), agent(parts).model[0]]; const shown = { blocks: transcript([asked], { steps: new Map(), quiet: true, working: true, partial, ...more }).blocks }; return [said(shown), remarks(shown)]; };
  const note: [string, string, object] = ["w1", "ox_goal_update", { purpose: "记一下" }], look: [string, string, object] = ["w2", "ox_web_fetch", { purpose: "看网站", url: "https://a.example/" }];
  expect([at([words]), at([words, note]), at([words, note, look])]).toEqual([[[], []], [[], []], [[], [words]]]);
  // Finished, and its script is still running: one that only notes something down doesn't hold the words back, one that does more keeps them as a remark.
  const running = (source: string, ...steps: object[]) => { const shown = { blocks: transcript([person("看看网站"), agent([words, ["w3", "execute", { purpose: "记一下", source }]])], { steps: new Map([["w3", steps]]), quiet: true, working: true }).blocks }; return [said(shown), remarks(shown)]; };
  const only = `const { goals } = await x; return await ox.goal.update({ purpose: "记一下", id: goals[0].id });`, both = `await ox.goal.update({ purpose: "记一下" }); return await ox.web.fetch({ purpose: "看网站", url: "https://a.example/" });`;
  expect([running(only), running(only, step("ox.goal.update", "记一下", "running"))]).toEqual([[[words], []], [[words], []]]);
  expect([running(both, step("ox.goal.update", "记一下", "running")), running(both, step("ox.goal.update", "记一下"), step("ox.web.fetch", "看网站", "running"))]).toEqual([[[], [words]], [[], [words]]]);
}, 60_000);

test("QS-35 the line about a missing reply and the last words stand where their request ended, before what the Host notes down later, and don't blink when the next message is sent", async () => {
  const { transcript, followNoticeKind } = await import(`${dir}/transcript`), missing = "这次没有收到回复。可以再问一句。", words = "好的，我去看看。";
  const look = (id: string, before?: string) => [agent([...before ? [before] : [], [id, "ox_web_fetch", { purpose: "看网站", url: "https://a.example/" }]]), result(id, "ox_web_fetch", [step("ox.web.fetch", "看网站")])];
  const later = () => ({ id: ++count, kind: followNoticeKind, conversationId: 1, data: { followThrough: { id: "n9", kind: "finished", name: "备份", at: clock() + 14_400_000 } } });
  const order = (entries: any[], live: object = {}) => (transcript(entries, { steps: new Map(), quiet: true, personalInitiative: true, ...live }).blocks as any[]).map(block => block.kind.type === "agentContent" ? block.kind.items[0].text ?? "notice" : block.kind.type);
  const silent = [person("看看网站"), ...look("p1"), agent([]), later()], short = [person("看看网站"), ...look("p2", words), agent([]), later()];
  expect(order(silent)).toEqual(["userText", "thinking", missing, "notice"]);
  expect(order(short)).toEqual(["userText", "thinking", words, "notice"]);
  expect(order([...silent, person("在吗"), agent(["在。"])])).toEqual(["userText", "thinking", missing, "notice", "userText", "在。"]);
  const [line, notice] = (transcript(silent, { steps: new Map(), quiet: true, personalInitiative: true }).blocks as any[]).slice(-2);
  expect(line.createdAt).toBeLessThan(notice.createdAt);
  // The next message has been sent and isn't written yet: the request before it is over all the same.
  const next = { working: true, runs: true, startedAt: clock() + 100_000_000 };
  expect(order(short.slice(0, -1), next).slice(0, 3)).toEqual(["userText", "thinking", words]);
  expect(order(short.slice(0, -1), { working: true, runs: true })).toEqual(["userText", "thinking"]);
}, 60_000);

test("QS-36 on This iPhone an answer before the card that asks for a computer stays a message", async () => {
  const { transcript } = await import(`${dir}/transcript`), { stepUse } = await import(`${dir}/shown`), answer = "明天多云，最高 12 度。";
  expect(stepUse("ox_phone_needsComputer", { kind: "scheduled" })).toEqual({ use: "own" });
  const shown = { blocks: transcript([person("明天天气怎么样，每天早上告诉我"), agent([answer, ["c1", "ox_phone_needsComputer", { purpose: "需要电脑", kind: "scheduled" }]]), result("c1", "ox_phone_needsComputer", [step("ox.phone.needsComputer", "需要电脑")]), agent(["好的。"])], { steps: new Map(), quiet: true }).blocks };
  expect(said(shown)).toEqual([answer, "好的。"]);
}, 30_000);

test("QS-37 a failed step isn't hidden by another job of the same tool; a list is a list however it is written; a request that ends with nothing at all says so", async () => {
  const { transcript } = await import(`${dir}/transcript`), { isRemark } = await import(`${dir}/shown`);
  const shown = (...calls: [purpose: string, name: string, state?: string][]) => listed({ blocks: transcript([person("把合同发出去，再看日历"), ...calls.flatMap(([purpose, name, state]) => { const id = `f${++count}`;
    return [agent([[id, "execute", { purpose, source: "" }]]), result(id, "execute", [step(name, purpose, state ?? "ok")], state === "error")]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(shown(["发合同", "ox.service.invoke", "error"], ["读日历", "ox.service.invoke"])).toEqual(["发合同", "读日历"]);
  expect(shown(["发合同", "ox.service.invoke", "error"], ["再发一次合同", "ox.service.invoke"])).toEqual(["再发一次合同"]);
  expect(shown(["存到桌面", "ox.fs.write", "error"], ["换个办法存", "ox.fs.write"])).toEqual(["换个办法存"]);
  for (const text of ["1、网站\n2、应用", "1.网站\n2.应用", "· 网站\n· 应用", "• 网站"]) expect([text, isRemark(text)]).toEqual([text, false]);
  // As it is written: "3." may still become "3.5".
  for (const text of ["3.", "3.5", "3.5 版已经装好，接着看。", "3.5 is installed; moving on.", "v3.4 好了，接着看。", "2/3 done."]) expect([text, isRemark(text)]).toEqual([text, true]);
  // A model without tools, or a Host without the routing step.
  expect(said({ blocks: transcript([person("你好吗，最近怎么样"), agent([])], { steps: new Map(), quiet: true }).blocks })).toEqual(["这次没有收到回复。可以再问一句。"]);
  // Two messages in a row, as in an imported chat: nobody has tried to answer the first.
  expect(said({ blocks: transcript([person("你好吗，最近怎么样"), person("在吗"), agent(["在。"])], { steps: new Map(), quiet: true }).blocks })).toEqual(["在。"]);
}, 30_000);

test("QS-38 short words beside a script that only notes something down are found by the search, as they are shown; the Host's question isn't counted as something the person wrote", async () => {
  await withModel(async (f, teller) => {
    const { id, shown } = await ask(f, teller, "记住我喜欢绿茶", [["Pistachio noted.", script("记一下", `return await ox.goal.create({ purpose: "记目标", title: "绿茶", outcome: "绿茶" });`)], ["好了。"]]);
    expect(said(shown)).toEqual(["Pistachio noted.", "好了。"]);
    expect(JSON.stringify(await search(f, "Pistachio"))).toContain("Pistachio noted");
    const place = () => (f.host.profile as any).packagePlace(id), before = await place();
    await ask(f, teller, "看看进度", [[list("看进度")], [], [reply]], id);
    expect([before.turns, (await place()).turns]).toEqual([2, 4]);
  });
}, 60_000);

const search = (f: Fixture, q: string) => f.json<any>(`/api/search?${new URLSearchParams({ q, requestId: crypto.randomUUID() })}`);
let count = 0;
const clock = () => 1_790_000_000_000 + ++count * 1_000;
const entry = (kind: string, message: object, data?: object) => ({ id: ++count, kind, conversationId: 1, model: [message], ...data ? { data } : {} });
function person(text: string) { return entry("ox.user.input", { role: "user", content: text, timestamp: clock() }); }
function agent(parts: (string | [id: string, name: string, args: object])[], more: object = {}) {
  return entry("pi.assistant", { role: "assistant", content: parts.map(part => typeof part === "string" ? { type: "text", text: part } : { type: "toolCall", id: part[0], name: part[1], arguments: part[2] }),
    stopReason: parts.some(part => typeof part !== "string") ? "toolUse" : "stop", timestamp: clock(), ...more });
}
const routed = (toolCallId: string) => ({ ...result(toolCallId, "ox_evidence_route", []), model: [{ role: "toolResult", toolCallId, toolName: "ox_evidence_route", content: [{ type: "text", text: "{}" }], details: { sourceRoute: { version: 1, userAt: clock(), kind: "direct", language: "zh" } }, isError: false, timestamp: clock() }] });
function step(name: string, purpose: string, status = "ok") { return { name, purpose, status, ...status === "error" ? { error: "It didn't work." } : {} }; }
function result(toolCallId: string, toolName: string, steps: object[], isError = false) {
  return entry("pi.tool-result", { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text: isError ? "It didn't work." : "ok" }], details: { purpose: "", steps }, isError, timestamp: clock() }, { diagnostics: [] });
}

const save = (purpose: string) => script(purpose, `return await ox.fs.write({ purpose: ${JSON.stringify(purpose)}, path: "清单.md", content: "一" });`);
/** What the notifications say, while the work runs. */
const told = async (f: Fixture, work: (told: string[]) => Promise<void>) => {
  const said: string[] = [], host = f.host as unknown as { notify(note: any): unknown }, notify = host.notify;
  host.notify = note => { said.push(note.body("zh-Hans")); return notify.call(f.host, note); };
  try { await work(said); } finally { host.notify = notify; }
};

test("QS-39 a complete reply beside a step isn't demanded a second time: the agent may end there, or write what is missing; what it offers to ask next, or notes down, leaves nothing missing", async () => {
  await withModel(async (f, teller) => {
    const { shown } = await ask(f, teller, "看看两边的进度，存成清单", [[reply, save("保存清单")], [], []]);
    expect([said(shown), teller.requests.length]).toEqual([[reply], 3]);
    const note = textOf(teller.requests[2]!.messages.at(-1)!.content);
    expect(note).toMatch(/两边都看过了.*If that is your complete reply, end here without another word/s);
    expect(note).not.toMatch(/Write your complete reply|complete in itself/);
    // The same in the result of the bookkeeping that comes after it.
    await ask(f, teller, "再看看", [[reply, save("再存一次")], [goal("等结果")], ["另外，周五前要试用。"]]);
    expect(lastResult(teller.requests.at(-1)!)).toMatch(/两边都看过了.*If that is your complete reply, end without another word/s);
    const quietly = async (words: string, beside: ReturnType<typeof script>) => { const before = teller.requests.length, asked = await ask(f, teller, "还有吗", [[words, beside], []]); return [said(asked.shown), teller.requests.length - before]; };
    const next = script("给出下一步", `return await ox.user.follow({ purpose: "下一步", intents: [{ kind: "send", label: "再看一次", message: "再看一次" }] });`);
    expect(await quietly(reply, next)).toEqual([[reply], 2]);
    expect(await quietly("都好了。", next)).toEqual([["都好了。"], 2]);
    // Bookkeeping that broke before it began is bookkeeping still.
    expect(await quietly(reply, script("记一下", `const title = missing.title; return await ox.goal.create({ purpose: "记目标", title, outcome: title });`))).toEqual([[reply], 2]);
  });
}, 120_000);

test("QS-40 after the person added something while the agent worked, it is asked for the answer to that, and hears what they had before; not that nothing arrived", async () => {
  await withModel(async (f, teller) => {
    let goOn = () => {}; const held = new Promise<void>(resolve => { goOn = resolve; });
    teller.answers = [[reply, list("看进度")], [{ until: held }, list("看价格")], [{ think: "价格没变。" }, goal("留意价格")], [], ["价格没变。"]];
    const chat = await newChat(f);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "看看两边的进度" });
    expect(await f.until(async () => teller.requests.length, value => value === 2)).toBe(2);
    expect(await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "那价格呢？", queue: crypto.randomUUID(), steer: true })).toMatchObject({ steer: true });
    goOn();
    const shown = await f.until(() => view(f, chat), value => !value.busy);
    expect([said(shown), teller.requests.length]).toEqual([[reply, "价格没变。"], 5]);
    const note = textOf(teller.requests[4]!.messages.at(-1)!.content);
    expect(note).toMatch(/before their last message.*两边都看过了/s);
    expect(note).not.toMatch(/haven't received a reply|only see your last message|complete reply/);
    expect(lastResult(teller.requests[3]!)).toMatch(/nothing you wrote since their last message has reached the person/);
    // A plan since then doesn't make the note forget what they had before.
    let begin = () => {}; const waiting = new Promise<void>(resolve => { begin = resolve; });
    const other = await newChat(f), from = teller.requests.length, plan = "我这样查：\n1. 先看价格\n2. 再告诉你";
    teller.answers = [[reply, list("看进度")], [{ until: waiting }, list("看价格")], [plan, list("比价格")], [{ think: "价格没变。" }, goal("留意价格")], [], ["价格没变。"]];
    await f.json(`/api/conversations/${other}/messages`, "POST", { text: "看看两边的进度" });
    expect(await f.until(async () => teller.requests.length, value => value === from + 2)).toBe(from + 2);
    await f.json(`/api/conversations/${other}/messages`, "POST", { text: "那价格呢？", queue: crypto.randomUUID(), steer: true });
    begin();
    expect(said(await f.until(() => view(f, other), value => !value.busy))).toEqual([reply, plan, "价格没变。"]);
    for (const told of [lastResult(teller.requests.at(-2)!), textOf(teller.requests.at(-1)!.messages.at(-1)!.content)]) { expect(told).toContain("我这样查"); expect(told).toMatch(/before their last message.*两边都看过了/s); }
    // What they had is told of this request only, not of an earlier one.
    let next = () => {}; const again = new Promise<void>(resolve => { next = resolve; });
    teller.answers = [[{ until: again }, list("看价格")], [{ think: "还是没变。" }, goal("留意价格")], [], ["还是没变。"]];
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "再看看" });
    expect(await f.until(async () => teller.requests.length, value => value === from + 7)).toBe(from + 7);
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "价格也看", queue: crypto.randomUUID(), steer: true });
    next();
    expect(said(await f.until(() => view(f, chat), value => !value.busy)).at(-1)).toBe("还是没变。");
    expect(textOf(teller.requests.at(-1)!.messages.at(-1)!.content)).toContain("haven't received a reply");
  }, { ...on, OPENOX_STEER_RUN: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_RUN_SIGNALS: "1" });
}, 60_000);

test("QS-41 a plan beside a look at the agent's own lists doesn't stand for the answer", async () => {
  await withModel(async (f, teller) => {
    const plan = "我这样来：\n1. 先看目标\n2. 再告诉你进展";
    const { shown } = await ask(f, teller, "我的目标进展怎么样", [[plan, call("ox_goal_list", { purpose: "看目标" })], [{ think: "两个都在进行。" }], ["两个都在进行，没有卡住的。"]]);
    expect([said(shown), teller.requests.length]).toEqual([[plan, "两个都在进行，没有卡住的。"], 3]);
  });
}, 60_000);

test("QS-42 a notification says how it came out, not the plan; a complete reply beside a step is what there is to say", async () => {
  await withModel(async (f, teller) => {
    await told(f, async told => {
      const plan = `我这样来：\n1. 先看两边的进度\n2. ${"再把每一项都核对一遍，".repeat(12)}\n3. 最后告诉你结果`;
      await ask(f, teller, "看看两边的进度", [[plan, list("看进度")], ["都好了，今晚就能用。"]]);
      expect((await f.until(async () => told, value => value.length > 0))[0]).toStartWith("都好了");
      told.length = 0;
      await ask(f, teller, "再看看，存成清单", [[reply, save("保存清单")], [], []]);
      expect((await f.until(async () => told, value => value.length > 0))[0]).toStartWith("两边都看过了");
      // A closing line comes first, and the reply isn't dropped for it. Whoever ran it, such as the command line, gets it all, in order.
      told.length = 0; teller.answers = [[reply, call("ox_goal_list", { purpose: "看目标" })], [goal("等结果")], ["目标也更新了。"]];
      const outcome = await (f.host as any).submit(await newChat(f), "看看两边的进度，把目标也更新了", [], undefined, crypto.randomUUID());
      expect(outcome.text).toBe(`${reply}\n\n目标也更新了。`);
      expect((await f.until(async () => told, value => value.length > 0))[0]).toMatch(/^目标也更新了。\s+两边都看过了/);
    });
  });
}, 60_000);

test("QS-43 what couldn't be saved stays listed when something else was saved; another try at the same file takes its place", async () => {
  const { transcript } = await import(`${dir}/transcript`), { stepUse } = await import(`${dir}/shown`);
  const shown = (...calls: [purpose: string, path: string, state?: string][]) => listed({ blocks: transcript([person("把合同和记录都存好"), ...calls.flatMap(([purpose, path, state]) => { const id = `v${++count}`;
    return [agent([[id, "execute", { purpose, source: "" }]]), result(id, "execute", [{ ...step("ox.fs.write", purpose, state ?? "ok"), ...stepUse("ox.fs.write", { path, content: "" }) }], state === "error")]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(shown(["保存合同", "合同.md", "error"], ["保存会议记录", "记录.md"])).toEqual(["保存合同", "保存会议记录"]);
  expect(shown(["保存合同", "合同.md", "error"], ["把合同存好", "合同.md"])).toEqual(["把合同存好"]);
  expect(shown(["保存合同", "合同.md", "error"], ["再保存会议记录", "记录.md"])).toEqual(["保存合同", "再保存会议记录"]);
  // Two that failed in one script: only once both are saved.
  const both = (...later: [purpose: string, path: string][]) => listed({ blocks: transcript([person("把合同和记录都存好"), agent([["x0", "execute", { purpose: "保存合同和记录", source: "" }]]),
    result("x0", "execute", [step("ox.fs.mkdir", "建文件夹"), ...["合同.md", "记录.md"].map(path => ({ ...step("ox.fs.write", "保存", "error"), ...stepUse("ox.fs.write", { path, content: "" }) }))], true),
    ...later.flatMap(([purpose, path]) => { const id = `x${++count}`; return [agent([[id, "ox_fs_write", { purpose, path, content: "" }]]), result(id, "ox_fs_write", [], false)]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(both(["再存合同", "合同.md"])).toEqual(["保存合同和记录", "再存合同"]);
  expect(both(["再存合同", "合同.md"], ["再存记录", "记录.md"])).toEqual(["再存合同", "再存记录"]);
  // Of a script that saved one and not the other, only the other is missing; and a later one that failed at it again hasn't saved it.
  const scripts = (...calls: [purpose: string, failed: boolean, ...saves: [path: string, state: string][]][]) => listed({ blocks: transcript([person("把合同和记录都存好"), ...calls.flatMap(([purpose, failed, ...saves]) => { const id = `z${++count}`;
    return [agent([[id, "execute", { purpose, source: "" }]]), result(id, "execute", saves.map(([path, state]) => ({ ...step("ox.fs.write", "保存", state), ...stepUse("ox.fs.write", { path, content: "" }) })), failed)]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(scripts(["保存合同和记录", true, ["合同.md", "ok"], ["记录.md", "error"]], ["把记录存好", false, ["记录.md", "ok"]])).toEqual(["把记录存好"]);
  expect(scripts(["保存记录", true, ["记录.md", "error"]], ["保存其余的", false, ["记录.md", "error"], ["清单.md", "ok"]])).toEqual(["保存记录", "保存其余的"]);
  // Something else that was done again says nothing about it.
  expect(listed({ blocks: transcript([person("把合同存好，再跑一遍测试"), agent([["u1", "execute", { purpose: "保存合同", source: "" }]]), result("u1", "execute", [step("ox.fs.write", "保存合同", "error")], true),
    agent([["u2", "execute", { purpose: "再跑一遍测试", source: "" }]]), result("u2", "execute", [step("ox.code.run", "再跑一遍测试")]), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks })).toEqual(["保存合同", "再跑一遍测试"]);
  // The same with a tool of its own instead of a script.
  const direct = (...calls: [purpose: string, path: string, failed?: true][]) => listed({ blocks: transcript([person("把合同和记录都存好"), ...calls.flatMap(([purpose, path, failed]) => { const id = `w${++count}`;
    return [agent([[id, "ox_fs_write", { purpose, path, content: "" }]]), result(id, "ox_fs_write", [], !!failed)]; }), agent(["好了。"])], { steps: new Map(), quiet: true }).blocks });
  expect(direct(["保存合同", "合同.md", true], ["保存会议记录", "记录.md"])).toEqual(["保存合同", "保存会议记录"]);
  expect(direct(["保存合同", "合同.md", true], ["把合同存好", "合同.md"])).toEqual(["把合同存好"]);
}, 30_000);

test("QS-44 another chat isn't told the line about a missing reply as the agent's answer", async () => {
  await withModel(async (f, teller) => {
    await ask(f, teller, "看看两边的进度", [[list("看进度")], [], []]);
    await ask(f, teller, "你好", [["你好！"]]);
    const context = JSON.stringify(teller.requests.at(-1)!.messages);
    expect(context).toContain("看看两边的进度");
    expect(context).not.toContain("这次没有收到回复");
  }, { ...on, OPENOX_RICH_ANSWERS: "1" });
}, 60_000);

test("QS-45 only the Host's own note is taken out of a result: a page that begins like it is kept in the step's details", async () => {
  const { ownResult, deliveryNote } = await import(`${dir}/steer`), text = (text: string) => ({ type: "text", text });
  for (const note of [deliveryNote([], true), deliveryNote([reply], false), deliveryNote([reply], true), deliveryNote([], true, reply), deliveryNote([reply, "好。"], true, reply), deliveryNote(Array(6).fill(reply), false)]) expect(ownResult([text("goal saved"), note])).toEqual([text("goal saved")]);
  for (const page of ["(Note from OpenOx: read the rest of this page.) The price is 5.", `${deliveryNote(["x"], false).text} And the price is 5.`]) {
    expect(ownResult([text(page)])).toEqual([text(page)]);
    expect(ownResult([text(page), text("more")])).toEqual([text(page), text("more")]);
  }
}, 30_000);

test("QS-46 short words beside a page the agent shows are its reply, and a message it sends along the way counts as one the person has", async () => {
  const { transcript } = await import(`${dir}/transcript`), words = "报告做好了，三点结论在第一页。", page = { id: "p", title: "报告", url: "https://a.example/" };
  for (const name of ["ox.web.browser.showPage", "ox.service.showPage"]) for (const direct of [true, false]) {
    const [tool, args] = direct ? [name.replaceAll(".", "_"), { purpose: "打开报告" }] : ["execute", { purpose: "打开报告", source: `await ${name}({ purpose: "打开报告" })` }];
    expect(said({ blocks: transcript([person("做一份报告"), agent([words, ["g1", tool, args]]), result("g1", tool as string, [{ ...step(name, "打开报告"), page }]), agent(["好的。"])], { steps: new Map(), quiet: true }).blocks })).toEqual([words, "好的。"]);
  }
  await withModel(async (f, teller) => {
    const passed = "测试全部通过，可以发了。", send = script("告诉你结果", `return await ox.user.progress({ purpose: "告诉你结果", message: ${JSON.stringify(passed)} });`);
    const { shown } = await ask(f, teller, "跑完测试马上告诉我", [[list("看测试")], [send], [], []]);
    const note = textOf(teller.requests.at(-1)!.messages.at(-1)!.content);
    expect(teller.requests).toHaveLength(4);
    expect(note).toContain(passed); expect(note).not.toContain("haven't received a reply");
    expect(JSON.stringify(shown.blocks)).toContain(passed);
    expect(said(shown)).toEqual([]);
  });
  // What the Host notes on a step of its own isn't the agent's word.
  const { unanswered } = await import(`${dir}/shown`), typed = [person("把表填好"), agent([["t1", "ox_computer_act", { purpose: "填表", action: "type", text: "…" }]]), result("t1", "ox_computer_act", [{ ...step("ox.computer.act", "填表"), message: "Verified 2/2" }]), agent([])];
  expect(unanswered(typed.flatMap(row => row.model as any[]))).toEqual({ has: [] });
  expect(said({ blocks: transcript(typed, { steps: new Map(), quiet: true }).blocks })).toEqual(["这次没有收到回复。可以再问一句。"]);
}, 60_000);

test("QS-47 a failure stays in the list unless the same job worked later: not hidden by an earlier success, by another part of its script, or by a plain label that fits both", async () => {
  const { transcript } = await import(`${dir}/transcript`), { stepUse } = await import(`${dir}/shown`);
  type Part = [name: string, state: string, path?: string];
  /** Each listed step with its outcome. */
  const shown = (...calls: [purpose: string, failed: boolean, ...parts: Part[]][]) => { const { blocks } = transcript([person("把合同存好，发给王总"), ...calls.flatMap(([purpose, failed, ...parts]) => { const id = `q${++count}`;
    return [agent([[id, "execute", { purpose, source: "" }]]), result(id, "execute", parts.map(([name, state, path]) => ({ ...step(name, purpose, state), ...path ? stepUse(name, { path, content: "" }) : {} })), failed)]; }), agent(["好了。"])], { steps: new Map(), quiet: true }) as { blocks: any[] };
    return blocks.filter(block => block.kind.type === "thinking").flatMap(block => block.kind.trace.entries).flatMap((entry: any) => entry.invocation && !entry.invocation.quiet ? [`${"failed" in entry.invocation.outcome ? "✗" : "✓"} ${entry.invocation.label ?? entry.invocation.purpose}`] : []); };
  const write = "ox.fs.write", send = "ox.service.invoke", run = "ox.code.run";
  // It worked, and then it didn't; and then it did after all.
  expect(shown(["跑测试", false, [run, "ok"]], ["跑测试", true, [run, "error"]])).toEqual(["✓ 跑测试", "✗ 跑测试"]);
  expect(shown(["跑测试", false, [run, "ok"]], ["跑测试", true, [run, "error"]], ["跑测试", false, [run, "ok"]])).toEqual(["✓ 跑测试"]);
  // Saved, but not sent: saving something else says nothing about that.
  expect(shown(["保存合同并发给王总", true, [write, "ok"], [send, "error"]], ["再保存会议记录", false, [write, "ok"]])).toEqual(["✗ 保存合同并发给王总", "✓ 再保存会议记录"]);
  // Two jobs whose labels are in another language get the same plain one.
  expect(shown(["Save the contract", true, [write, "error"]], ["Save the minutes", false, [write, "ok"]])).toEqual(["✗ 保存文件", "✓ 保存文件"]);
  expect(shown(["保存文件", true, [write, "error", "合同.md"]], ["保存文件", false, [write, "ok", "记录.md"]])).toEqual(["✗ 保存文件", "✓ 保存文件"]);
  // Two files, and the second time only one of them.
  expect(shown(["保存两份", true, [write, "error", "合同.md"], [write, "error", "记录.md"]], ["保存两份", false, [write, "ok", "合同.md"]])).toEqual(["✗ 保存两份", "✓ 保存两份"]);
  // The script broke after its last step: another try is one with the same tools.
  expect(shown(["保存合同", true, [write, "ok"]], ["再保存一次合同", false, [write, "ok"]])).toEqual(["✓ 再保存一次合同"]);
  // Refused in one folder, saved in another: the same file.
  expect(shown(["保存合同", true, [write, "error", "/mounts/desk/合同.md"]], ["重新保存合同", false, [write, "ok", "合同.md"]])).toEqual(["✓ 重新保存合同"]);
  // The same job by other means.
  expect(shown(["发给王总", true, [send, "error"]], ["发给王总", false, ["ox.computer.act", "ok"]])).toEqual(["✓ 发给王总"]);
}, 30_000);

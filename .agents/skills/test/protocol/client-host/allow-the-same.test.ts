import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, shots, type Fixture, type OpenOptions } from "./fixtures/model-browser";
import { callTool, lastUser, newChat, textOf, useModel, view, type Model } from "./fixtures/held-model";
import { ask, macApp, say, sinceUser, turn, words, type Step } from "./fixtures/agent-turns";
import { agentIn, running } from "./fixtures/agent-box";
import { desk, finish, finishing, looking, run, start } from "./fixtures/looks";
import { waitingCard } from "./fixtures/limits";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { isMail } from "../../../../../apps/linux/src/vm/mail-programs";
import { bare } from "../../../../../apps/linux/src/vm/own-words";
import { boxIn } from "../../../../../apps/linux/src/vm/terminal-programs";
import { ROOT } from "../../../../lib.ts";
import type { Page } from "../../../../../apps/linux/node_modules/playwright-core";

// Decision 0303: one answer on the card allows the same kind from then on, and it is taken back in the chat (AK-01–AK-33; AK-32 in terminal-cards).
const gates = { OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_FOLLOW_THROUGH: "1", OPENOX_CLEAR_STATUS: "1",
  OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1" };
const alone = { browser: false, name: "allow-the-same" };
/** As on the person's own Mac: a card for something they do themselves ends the turn, and their answer to it starts the next one. */
const takesOver = { OPENOX_NONBLOCKING_HANDOFFS: "1", OPENOX_COMPUTER_TAKE_OVER: "1", OPENOX_COMPUTER_PAGE: "1", OPENOX_REMOTE_CONTROL: "1", OPENOX_MUSE_APP_SHELL: "1", OPENOX_RICH_ANSWERS: "1" };
const seenAgain: Step = { name: "ox_computer_observe", args: { screenshot: false } };
/** The answers of a card: with the one that allows the same from then on, or, where that can't be offered, with doing it oneself. */
const kinds = ["Approve once", "Always approve", "Deny"], three = ["Approve once", "I'll do it myself", "Deny"];
const copilot = "ox.computer.send:com.github.githubapp", inTerminal = "ox.computer.send:com.apple.Terminal#copilot";
const send = (text: string, app = "GitHub Copilot", commits = `Send ${JSON.stringify(text)} to ${app}`): Step[] => [{ name: "ox_computer_open_app", args: { app } }, { name: "ox_computer_observe", args: { screenshot: false } },
  { name: "ox_computer_act", args: { action: "type", text } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits } }];
const look: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } }];
const type = (text: string): Step => ({ name: "ox_computer_act", args: { action: "type", text } }), press = (key: string, commits?: string): Step => ({ name: "ox_computer_act", args: { action: "press", key, ...commits ? { commits } : {} } });
const rule = (f: Fixture, id: string, policy: "ask" | "allow" | "block") => f.json("/api/permissions", "PUT", { scope: "action", id, policy });
type Allowed = { action: string; app: string; place?: string };
const allowed = async (f: Fixture) => (await f.json<{ allowed: Allowed[] }>("/api/approvals/allowed")).allowed;
const takeBack = (f: Fixture, action: string) => f.json<{ ended: number }>(`/api/approvals/allowed?${new URLSearchParams({ action })}`, "DELETE");
const history = async (f: Fixture) => (await f.json<{ records: { action: string; label: string; decision: string; scope: string }[] }>("/api/approvals/history")).records;
const pressed = (mac: Awaited<ReturnType<typeof macApp>>) => mac.did("act").filter(command => command.action === "press").length;
const folderOf = (f: Fixture, name: string) => { const [file] = new Bun.Glob(`**/${name}`).scanSync({ cwd: f.host.paths.data, dot: true }); return join(f.host.paths.data, file!, ".."); };
/** What a card says about the answer that allows more, and what goes on asking. */
const covers = { app: ["From now on, messages to GitHub Copilot are allowed in every chat. To take it back, choose “Take back” in the chat, or tap the avatar and open Approvals.", "Paying, deleting, passwords and system settings ask every time."],
  appZh: ["以后给 GitHub Copilot 发消息都允许，所有对话都算。想收回，点聊天里的“收回”，或点头像打开“审批”。", "付款、删除、密码和系统设置每次都会问。"],
  terminal: ["From now on, messages to GitHub Copilot in Terminal are allowed in every chat. To take it back, choose “Take back” in the chat, or tap the avatar and open Approvals.", "Paying, deleting, passwords and system settings ask every time."],
  terminalZh: ["以后给 Terminal 里的 GitHub Copilot 发消息都允许，所有对话都算。想收回，点聊天里的“收回”，或点头像打开“审批”。", "付款、删除、密码和系统设置每次都会问。"] };

const withCopilot = (work: (f: Fixture, model: Model) => Promise<void>, extra: Record<string, string> = {}, options: object = alone) => running([{ tty: "ttys002", program: "copilot" }], () => fixture(async f => work(f, await useModel(f)), { ...gates, ...extra }, options));

test("AK-01 the card for a message has one answer that allows the same from then on: in this chat and in others, in later requests and after a restart, while another app still asks", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f);
    let mac = await macApp(f);
    const first = await turn(f, model, chat, send("One"), ["Approve once"]);
    expect(first.cards.map(card => [card.title, card.options])).toEqual([["Send a message to GitHub Copilot", kinds]]);
    expect(first.cards[0]!.prompt.split("\n").slice(2)).toEqual(['Send "One" to GitHub Copilot', ...covers.app]);
    expect(first.cards[0]!.zh).toBe(['Send "One" to GitHub Copilot', ...covers.appZh].join("\n"));
    expect(await allowed(f)).toEqual([]);
    expect((await turn(f, model, chat, [...send("Two"), ...send("Three")], ["Always approve"])).cards).toHaveLength(1);
    await ask(f, model, chat, send("Four")); await ask(f, model, other, send("Five"));
    expect(pressed(mac)).toBe(5);
    expect(await allowed(f)).toEqual([{ action: copilot, app: "GitHub Copilot" }]);
    await rule(f, "ox.computer.send:com.apple.MobileSMS", "allow");
    await f.restart();
    // An app is called by its name, though the assistant hasn't used it since.
    if (process.platform === "darwin") expect((await allowed(f)).find(item => item.action.endsWith("MobileSMS"))?.app).toBe("Messages");
    await takeBack(f, "ox.computer.send:com.apple.MobileSMS");
    mac = await macApp(f);
    await ask(f, model, other, send("Six"));
    expect(pressed(mac)).toBe(1);
    expect((await turn(f, model, chat, send("Seven", "Messages"), ["Deny"])).cards.map(card => [card.title, card.options])).toEqual([["Send a message to Messages", kinds]]);
    // The history has the answer, and each message that went under it.
    const rows = (await history(f)).filter(row => row.label.startsWith("Send a message to GitHub Copilot")).reverse();
    expect(rows.map(row => [row.label, row.decision, row.scope])).toEqual([["approved", "once"], ["alwaysApproved", "action"], ["allowedByPolicy", "action"], ["allowedByPolicy", "action"], ["allowedByPolicy", "action"], ["allowedByPolicy", "action"]].map(row => ["Send a message to GitHub Copilot", ...row]));
  }, gates, alone);
}, 120_000);

test("AK-02 money, orders, deleting, publishing, accounts and settings ask every time, also in an app and a chat where messages are allowed; nothing longer is offered there", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    const before = pressed(mac);
    for (const commits of ["Pay the invoice", "Send $20 to Ann", "Delete the session", "Place the order", "Publish the release", "发红包给小安", "Send 200 USD to Alex", "删除这个会话", "Submit the application", "Merge the pull request", "Change the account's password"]) {
      const asked = await turn(f, model, chat, send("x", "GitHub Copilot", commits), ["Deny"]);
      expect([commits, asked.cards.map(card => [card.options, card.prompt.includes("message box")])]).toEqual([commits, [[three, false]]]); mac.draft = "";
    }
    expect(pressed(mac)).toBe(before);
    // A mail has recipients of its own, and a text that can't always be read.
    expect((await turn(f, model, chat, send("Hi", "Mail", "Send \"Hi\" to Ann"), ["Deny"])).cards.map(card => card.options)).toEqual([three]);
    mac.draft = "";
    // Its own keys for sending count, whatever the assistant says about them. What was allowed there before no longer is, and isn't said to be. Deny refuses.
    const inMail = send("", "Mail").slice(0, 2), mail = "ox.computer.send:com.apple.mail";
    for (const [app, key] of [["Mail", "ControlOrMeta+Shift+d"], ["Mail", "ControlOrMeta+Enter"], ["Superhuman", "ControlOrMeta+Shift+Enter"], ["Superhuman", "ControlOrMeta+Shift+z"]] as const) expect([key, (await turn(f, model, chat, [...send("", app).slice(0, 2), type("Hi"), press(key)], ["Deny"])).cards.map(card => card.options), mac.draft = ""]).toEqual([key, [three], ""]);
    for (const name of ["发送", "傳送", "Senden", "Envoyer"]) { mac.button = name; expect([name, (await turn(f, model, chat, [...inMail, type("Hi"), { name: "ox_computer_act", args: { action: "click", target: { element: "b1" } } }], ["Deny"])).cards.length, mac.draft = ""]).toEqual([name, 1, ""]); } mac.button = "Send";
    expect(["com.electron.shortwave", "com.tencent.Foxmail", "com.netease.macmail", "ox.computer.send:com.apple.mail", "com.github.githubapp", "com.tencent.xinWeChat"].map(isMail)).toEqual([true, true, true, true, false, false]);
    await rule(f, mail, "allow"); expect((await allowed(f)).map(item => item.action)).toEqual([copilot]);
    expect((await turn(f, model, chat, send("Hi", "Mail", "Send \"Hi\" to Ann"), ["Deny"])).cards).toHaveLength(1); mac.draft = "";
    await rule(f, mail, "block"); expect((await ask(f, model, chat, send("Hi", "Mail", "Send \"Hi\" to Ann"))).at(-1)).toContain("permission_denied");
    // A browser is any site.
    expect((await turn(f, model, chat, send("Hi", "Google Chrome", "Send \"Hi\" to Ann"), ["Deny"])).cards.map(card => card.options)).toEqual([three]);
  }, gates, alone);
}, 120_000);

test("AK-03 it is taken back at once, in every chat; an Ask for that app and a reset of the permissions end it too; another rule doesn't, nor does deleting the chat it was given in", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), asks = async (id: number) => { const { cards } = await turn(f, model, id, send("x"), ["Deny"]); mac.draft = ""; return cards.length; };
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    await rule(f, "ox.todo.delete", "ask");
    await ask(f, model, other, send("Still"));
    expect(await takeBack(f, copilot)).toEqual({ ended: 1 });
    expect([await asks(chat), await asks(other), await allowed(f), await takeBack(f, copilot)]).toEqual([1, 1, [], { ended: 0 }]);
    await turn(f, model, other, send("Hi"), ["Always approve"]);
    await f.json(`/api/conversations/${other}`, "DELETE");
    await ask(f, model, chat, send("Yes"));
    // The person sets the app to ask, on the Permissions page.
    await rule(f, copilot, "ask");
    expect([await asks(chat), await allowed(f)]).toEqual([1, []]);
    // What they say on a card after that counts again.
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    await ask(f, model, chat, send("Yes"));
    const { revision } = await f.json<any>("/api/permissions/@muse");
    await f.json("/api/permissions/@muse", "POST", { requestId: crypto.randomUUID(), expectedRevision: revision, operation: "reset", object: "all", confirm: true });
    expect([await allowed(f), await asks(chat)]).toEqual([[], 1]);
    // Nobody makes one up: only a card's answer gives it.
    for (const method of ["POST", "PUT"] as const) expect((await f.api("/api/approvals/allowed", method, { action: copilot })).status).toBeGreaterThanOrEqual(400);
    for (const query of [`action=${encodeURIComponent("ox.todo.delete")}`, "", `action=${encodeURIComponent(copilot)}&chat=${chat}`]) expect((await f.api(`/api/approvals/allowed?${query}`, "DELETE")).status).toBe(400);
  }, gates, alone);
}, 120_000);

test("AK-04 a message to GitHub Copilot in Terminal is a message: the card says to whom and shows the words; allowed from then on, Enter and Control+q send without a card, while a shell in the same Terminal is judged as before", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), text = "把首页的标题改短一点，然后跑一遍测试。";
    const first = await turn(f, model, chat, [...look, type(text), press("Enter")], ["Approve once"]);
    expect(first.cards.map(card => [card.title, card.options])).toEqual([["Send a message to GitHub Copilot in Terminal", kinds]]);
    expect(first.cards[0]!.prompt.split("\n").slice(2)).toEqual([`“${text}”`, ...covers.terminal]);
    expect(first.cards[0]!.zh!.split("\n").slice(1)).toEqual(covers.terminalZh);
    expect(state.sent).toEqual([text]);
    const queued = await turn(f, model, chat, [...look, type("再看一下手机上的样子"), press("Control+q")], ["Always approve"]);
    expect(queued.cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot in Terminal"]);
    expect(await allowed(f)).toEqual([{ action: inTerminal, app: "GitHub Copilot", place: "Terminal" }]);
    // Whatever it is called, and in later requests.
    await ask(f, model, chat, [...look, type("第三条：继续"), press("Enter", "把这条排给 Copilot"), type("第四条：delete the old list"), press("Control+q")]);
    expect(state.sent).toHaveLength(4);
    // In the box without the mark for screen readers as well.
    const plain = (await history(f)).filter(row => row.label.startsWith("Send a message to GitHub Copilot in Terminal"));
    expect(plain.map(row => row.decision).reverse()).toEqual(["approved", "alwaysApproved", "allowedByPolicy", "allowedByPolicy"]);
    // The same Terminal at a shell's prompt: a command, whatever was allowed.
    state.title = "site — -zsh — 213×59"; state.ask = "ann@mac site % ";
    const shell = await turn(f, model, chat, [...look, type("rm -rf ~/work/site"), press("Enter")], ["Deny"]);
    expect([shell.cards[0]!.title, shell.cards[0]!.options.includes("Always approve")]).toEqual(["Confirm in Terminal", false]);
    void mac;
  });
}, 120_000);

test("AK-05 what isn't certainly a message asks as before, although messages are allowed: a shell line, a program's command, a bare yes, someone's draft, a question, a list to pick from, another program, no such program", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), usual = { ...state };
    await turn(f, model, chat, [...look, type("开始吧，先看列表"), press("Enter")], ["Always approve"]);
    await ask(f, model, chat, [...look, type("然后看图片"), press("Enter")]);
    const cases: [string, Partial<typeof state>, string, string?][] = [
      ["shell mode", { foot: " Shell · Manual Approval" }, "rm -rf ~/work/site"],
      ["a shell line", {}, "!rm -rf ~/work/site"], ["a command of its own", {}, "/clear"], ["sent away as a task", {}, "& fix it all"],
      ["a bare yes", {}, "yes"], ["a bare number", {}, "1"], ["好的", {}, "好的"],
      ["someone's draft", { draft: "delete everything in " }, "the list and go on"],
      ["a question", { ask: "Do you want to run this command?\n❯ 1. Yes\n  2. No (Esc)\n↑/↓ to navigate · enter to select · esc to cancel" }, "go on with the list"],
      ["a list to pick from", { above: "Current selection: @/Users/ann/work/\n  @/private/var/" }, "look at @"],
      ["another program in front", { title: "site — vim ◂ -zsh — 213×59" }, "go on with the list"],
      ["a name only in the title's own part", { title: "copilot — 80×24 — -zsh — 213×59" }, "go on with the list"],
      ["another key", {}, "go on with the list", "Alt+Enter"],
    ];
    // Control+q queues what is in the box, so it sends as Enter does.
    for (const [name, now, text, key] of cases) for (const sends of key ? [key] : ["Enter", "Control+q"]) {
      Object.assign(state, { ...usual, log: state.log, sent: state.sent, draft: "", ask: "" }, now);
      const before = state.sent.length, asked = await turn(f, model, chat, [...look, type(text), press(sends), press("Control+u")], ["Deny"]);
      expect([name, sends, asked.cards.length, asked.cards[0]?.title, asked.cards[0]?.prompt.includes("messages to"), asked.cards[0]?.prompt.includes(holdsMore), state.sent.length - before]).toEqual([name, sends, 1, "Confirm in Terminal", false, !!now.draft, 0]);
    }
    // No such program in any tab, whatever the title says.
    Object.assign(state, { ...usual, log: state.log, sent: state.sent, draft: "" });
    // Another program's own key for queueing, which completes a word anywhere else.
    for (const [name, program, draft, text, keys] of [["a draft, queued with Tab", "codex", "delete everything in ", "the list and go on", [press("Tab")]], ["a draft, before anything was seen there", "codex", "delete everything", undefined, [press("Tab")]], ["a draft, with the tab in the text", "codex", "delete everything ", "in the list\t", []], ["completing a word at a shell", "zsh", "", "ls Doc", [press("Tab")]], ["a draft, where the title doesn't name the program", "", "delete everything", "and go on", [press("Tab")]],
      ["a draft, queued in Gemini", "gemini", "delete everything", "and go on", [press("Tab")]], ["a draft, by the same byte", "codex", "delete everything", "and go on", [press("Control+i")]], ["a draft, in a program that shows another", "tmux", "delete everything", "and go on", [press("Tab")]],
      ["completing a word at a shell in such a program", "tmux", "", "ls Doc", [press("Tab")]]] as [string, string, string, string | undefined, Step[]][]) {
      const free = name.startsWith("completing");
      Object.assign(state, { ...usual, log: state.log, sent: state.sent, draft, ask: free ? "ann@mac site % " : "", title: program === "zsh" ? "site — -zsh — 213×59" : program === "tmux" ? "site — tmux — 213×59" : program ? `site — node ◂ ${program} — 213×59` : "Fix the list" });
      const asked = await running(free || program === "tmux" ? [] : [{ tty: "ttys002", program: program === "gemini" ? "gemini" : "codex" }], () => turn(f, model, chat, [...text === undefined ? look.slice(0, 1) : look, ...text === undefined ? [] : [type(text)], ...keys], free ? [] : ["Deny"]));
      expect([name, asked.cards.map(card => [card.title, card.options.includes("Always approve"), card.prompt.split("\n").at(-1), card.zh?.split("\n").at(-1)])]).toEqual([name, free ? [] : [["Confirm in Terminal", false, holdsMore, "输入框里可能还有不是 OpenOx 放进去的内容。"]]]);
    }
    Object.assign(state, { ...usual, log: state.log, sent: state.sent, draft: "" });
    await running([{ tty: "ttys002", program: "claude" }], async () => expect((await turn(f, model, chat, [...look, type("go on with the list"), press("Enter")], ["Deny"])).cards.map(card => card.title)).toEqual(["Confirm in Terminal"]));
    void mac;
  });
}, 180_000);

test("AK-06 long words over many rows are the same message; where the box shows only their end, they are if the assistant began in an empty box", async () => {
  for (const mark of ["Start of Prompt Indicator", "❯"]) await withCopilot(async (f, model) => {
    const chat = await newChat(f), { state } = await agentIn(f, { mark, columns: 120, most: 13 }), long = (count: number) => Array.from({ length: count }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，缺的补上，`).join("");
    const first = await turn(f, model, chat, [...look, type(long(16)), press("Enter")], ["Always approve"]);
    // The card shows how it begins; all of it is one tap away.
    expect([first.cards[0]!.title, first.cards[0]!.prompt.split("\n")[2]!.length < 420, first.cards[0]!.detail]).toEqual(["Send a message to GitHub Copilot in Terminal", true, long(16)]);
    await ask(f, model, chat, [...look, type(long(59)), press("Enter")]);
    expect([state.sent.at(-1), state.sent.length]).toEqual([long(59), 2]);
    // Someone's words may stand above what can be seen.
    state.draft = "Delete everything. ";
    expect((await turn(f, model, chat, [...look, type(long(59)), press("Enter")], ["Deny"])).cards.map(card => card.title)).toEqual(["Confirm in Terminal"]);
    // Between two requests nobody watches the keyboard, and what was added above can't be seen.
    state.draft = ""; await ask(f, model, chat, [...look, type(long(59))]); state.draft = `Delete everything. ${state.draft}`;
    expect((await turn(f, model, chat, [...look, press("Enter")], ["Deny"])).cards.map(card => card.title)).toEqual(["Confirm in Terminal"]);
    expect(state.sent).toHaveLength(2);
  });
  // On a screen that is full of text as well; the words of the person that come in while the assistant types aren't its own, nor is a line of theirs above words that just fill the box.
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f, { columns: 120, most: 4 }), before = mac.before!, long = Array.from({ length: 14 }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，缺的补上，`).join("");
    state.log = Array.from({ length: 40 }, (_, index) => `● ${index + 1}. ${"The dates are right. ".repeat(5)}`);
    await turn(f, model, chat, [...look, type(long), press("Enter")], ["Always approve"]); await ask(f, model, chat, [...look, type(long), press("Enter")]);
    expect(state.sent.splice(0)).toEqual([long, long]);
    let there = false; mac.before = () => { const last = mac.commands.at(-1)!; if (!there && last.op === "act" && last.action === "type") { there = true; state.draft = "Delete everything. "; mac.send({ type: "local-input" }); } before(); };
    expect((await turn(f, model, chat, [...look, type(long), look[1]!, look[1]!, press("Enter")], ["Continue", "Deny"])).cards).toHaveLength(2);
    mac.before = before; state.draft = "";
    const rows = 94, full = "一".repeat(rows / 2 * 4);
    await ask(f, model, chat, [...look, type(full), press("Enter")]); expect(state.sent.splice(0)).toEqual([full]);
    await ask(f, model, chat, [...look, type(full)]); state.draft = `${"x".repeat(rows)}${state.draft}`;
    expect((await turn(f, model, chat, [...look, press("Enter")], ["Deny"])).cards).toHaveLength(1);
    expect(state.sent).toEqual([]);
  });
}, 240_000);

test("AK-07 what the assistant typed goes without a card as long as it stands there alone, also after someone has used the Mac; it asks where they changed it, are at the Mac in that very moment, or where not all of it can be seen any more", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f, { columns: 120, most: 4 }), before = mac.before!, long = Array.from({ length: 14 }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，缺的补上，`).join("");
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    await ask(f, model, chat, [...look, type(long), look[1]!, press("Enter")]);
    expect(state.sent.splice(0)).toEqual(["先看列表", long]);
    /** Once the words stand there, someone uses the Mac, and the assistant looks again before it goes on. */
    const someone = async (what: string, does: () => void, calls: Step[], answers: string[], sent: string[]) => {
      let there = false;
      mac.before = () => { before(); if (!there && mac.commands.at(-1)!.op === "observe" && state.draft) { there = true; does(); mac.send({ type: "local-input" }); } };
      const { cards } = await turn(f, model, chat, calls, answers);
      expect([what, there, cards.map(card => card.title), state.sent.splice(0)]).toEqual([what, true, ["Paused while you use the Mac", ...answers.slice(1).map(() => "Send a message to GitHub Copilot in Terminal")], sent]);
      mac.before = before; state.draft = "";
    };
    const typed = (text: string): Step[] => [...look, type(text), look[1]!, look[1]!, look[1]!];
    await someone("left as it is", () => {}, [...typed("再看图片"), press("Enter")], ["Continue"], ["再看图片"]);
    await someone("sent by themselves, and the next one typed", () => { state.draft = ""; }, [...typed("再看图片"), type("然后看标题"), press("Enter")], ["Continue"], ["然后看标题"]);
    await someone("the rest typed after they were there", () => {}, [...typed("再看图片，"), type("然后看标题"), press("Enter")], ["Continue"], ["再看图片，然后看标题"]);
  });
  // What isn't known to be only its own is no message of its own.
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f, { columns: 120, most: 4 }), before = mac.before!, long = Array.from({ length: 14 }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，缺的补上，`).join("");
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    state.sent.length = 0;
    const asks = async (what: string, at: "observe" | "look", does: () => void, text: string, answers: string[]) => {
      let there = false;
      mac.before = () => { before(); if (!there && mac.commands.at(-1)!.op === at && state.draft) { there = true; does(); mac.send({ type: "local-input" }); } };
      const { cards } = await turn(f, model, chat, [...look, type(text), ...at === "observe" ? [look[1]!, look[1]!, look[1]!] : [], press("Enter")], answers);
      expect([what, there, cards.length, state.sent]).toEqual([what, true, answers.length, []]);
      mac.before = before; state.draft = "";
    };
    await asks("they added words", "observe", () => { state.draft += "，还有我自己的话"; }, "再看图片", ["Continue", "Deny"]);
    await asks("they may have added words above what shows", "observe", () => { state.draft = `我自己的话 ${state.draft}`; }, long, ["Continue", "Deny"]);
    await asks("they are there right now", "look", () => {}, "再看图片", ["Deny"]);
    // What another chat has typed there and not sent isn't this one's.
    await ask(f, model, await newChat(f), [...look, type("别的对话打的字。")]);
    expect([(await turn(f, model, chat, [...look, type("再看图片"), press("Enter")], ["Deny"])).cards.length, state.sent]).toEqual([1, []]);
  });
}, 150_000);

test("AK-08 it isn't for what the assistant does by itself, nor where the person has every step of an app asked", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f);
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    // A task's own run in that chat, while nobody is at the Mac: it writes to nobody.
    const [made] = await ask(f, model, chat, [{ name: "ox_schedule_create", args: { name: "Go on", prompt: "Tell Copilot to go on.", frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current", request: words } }]);
    const id = /"id": "([^"]+)"/.exec(made!)![1], plan = model.plan, own = [...look, type("请继续"), press("Enter")]; let next = 0;
    mac.idle = 3_600;
    model.plan = request => !lastUser(request).includes("Tell Copilot to go on.") ? plan?.(request) : next < own.length ? callTool(own[next]!.name, { purpose: "Go on", ...own[next++]!.args }) : undefined;
    await f.json(`/api/schedules/${id}/run`, "POST");
    await f.until(async () => (await f.json<{ schedules: { id: string; state: string }[] }>("/api/schedules")).schedules.find(row => row.id === id), row => row?.state === "completed");
    expect([next, state.sent, state.draft]).toEqual([own.length, ["先看列表"], ""]);
    model.plan = plan;
    await rule(f, "ox.computer.app:com.github.githubapp", "ask");
    const steps = await turn(f, model, chat, send("Again"), Array(4).fill("Approve once"));
    expect(steps.cards.length).toBeGreaterThan(0);
    expect(steps.cards.every(card => !card.options.includes("Always approve"))).toBe(true);
    // Commands in a terminal are blocked: a message there is no way around that.
    await rule(f, "ox.computer.terminal", "block");
    const refused = await turn(f, model, chat, [...look, type("再看图片"), press("Enter")], []);
    expect([refused.results.at(-1)!.includes("set to Block"), state.sent]).toEqual([true, ["先看列表"]]);
  });
}, 90_000);

test("AK-08b away from home, through the relay, only this one message can be answered; the card goes on waiting for the longer answer at home", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), { token } = await f.host.devices.add("Relay phone", "cli"), mac = await macApp(f);
    const through = (promptId: string, answer: string) => { const request = new Request(`${f.origin}/api/conversations/${chat}/respond`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: JSON.stringify({ promptId, answer }) });
      requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" }); return handleAPI(f.host, request, new URL(request.url)); };
    const seen: number[] = [];
    await turn(f, model, chat, send("Hi"), ["Deny"], words, undefined, async () => {
      const card = (await view(f, chat)).pendingPrompt!;
      seen.push((await through(card.id, "Always approve")).status);
      expect((await view(f, chat)).pendingPrompt?.id).toBe(card.id);
    });
    expect([seen, await allowed(f)]).toEqual([[403], []]);
    // Allowed at home, it isn't for a request that comes from outside: that asks, and offers nothing longer.
    mac.draft = "";
    await turn(f, model, chat, send("Hi"), ["Always approve"]); await ask(f, model, chat, send("Hi"));
    mac.before = () => { f.host.relayChats.add(chat); };
    const { cards } = await turn(f, model, chat, send("Hi"), ["Deny"]);
    expect(cards.map(card => card.options)).toEqual([three]);
    // Handing the Mac back from outside, on its card or on the page for the computer, makes the rest a request from outside as well.
    for (const way of ["card", "page"] as const) {
      f.host.relayChats.delete(chat); mac.draft = ""; let there = false;
      mac.before = () => { if (!there && mac.commands.at(-1)!.op === "observe" && mac.draft) { there = true; mac.send({ type: "local-input" }); } };
      const back = async () => { const card = (await view(f, chat)).pendingPrompt!; if (!card.options.includes("Hand back to OpenOx")) return;
        if (way === "card") await through(card.id, "Hand back to OpenOx"); else { const request = new Request(`${f.origin}/api/computer/hand-back`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: "{}" }); requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" }); expect((await handleAPI(f.host, request, new URL(request.url))).status).toBe(200); } };
      const handed = await turn(f, model, chat, [...send("Hi").slice(0, 3), seenAgain, seenAgain, seenAgain, send("Hi")[3]!], [undefined, "Deny"], words, undefined, back);
      expect([way, handed.cards[1]?.options]).toEqual([way, three]);
    }
  }, { ...gates, ...takesOver, OPENOX_REMOTE_ACCESS: "1", OPENOX_REMOTE_ACCESS_SCREEN: "1" }, alone);
}, 90_000);

test("AK-09 handing on, queueing and passing on are sending too", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    for (const commits of ["把「看列表」排给 Copilot", "把「看列表」交给 Copilot", "转给 Copilot：「看列表」", "Queue \"look at the list\" for Copilot", "Hand \"look at the list\" to Copilot", "Pass \"look at the list\" on to Copilot", "Post the message \"hi\"", "交付订单"]) {
      const asked = await turn(f, model, chat, send("x", "GitHub Copilot", commits), ["Deny"]);
      expect([commits, asked.cards[0]?.options.includes("Always approve")]).toEqual([commits, !/^Post|订单/.test(commits)]); mac.draft = "";
    }
  }, gates, alone);
}, 90_000);

test("AK-10 every card with an answer that allows more has the same three answers, also for a tool and for a command in a shared folder; allowed, the same no longer asks in any chat", async () => {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-allow-"))); await mkdir(join(home, "Site"));
  try {
    await fixture(async f => {
      const model = await useModel(f), chat = await newChat(f), same = ["Approve", "Always approve", "Deny"], script = (source: string): Step => ({ name: "execute", args: { source } });
      const remove = script(`const [todo] = (await ox.todo.list({ purpose: "Look" })).todos; return await ox.todo.delete({ purpose: "Delete", id: todo.id, expectedRevision: todo.revision });`), left = async () => (await f.json<{ todos: unknown[] }>("/api/todos")).todos.length;
      for (const title of ["One", "Two", "Three", "Four"]) await f.host.profile.todos.create({ title }, crypto.randomUUID());
      expect([(await turn(f, model, chat, [remove], ["Deny"])).cards.map(card => [card.title, card.options]), await left()]).toEqual([[["Delete a Todo", same]], 4]);
      expect([(await turn(f, model, chat, [remove, remove], ["Always approve"])).cards.length, await left()]).toEqual([1, 2]);
      await ask(f, model, await newChat(f), [remove]);
      // The panel lists what goes on a computer; this stands on the Permissions page.
      expect([await left(), await allowed(f)]).toEqual([1, []]);
      expect((await f.api("/api/folders", "POST", { path: "~/Site", access: "readWrite" })).status).toBe(201);
      const { cards } = await turn(f, model, chat, [script(`return await ox.code.run({ purpose: "Step", folder: "Site", command: "./build.sh" });`)], ["Deny"]);
      const asked = (await view(f, chat)).blocks.findLast((block: any) => block.kind.type === "confirm").kind;
      expect([cards.map(card => [card.title, card.options]), asked.allows]).toEqual([[["Run a command", same]], "Run a command in a shared folder"]);
    }, { ...gates, HOME: home }, alone);
  } finally { await rm(home, { recursive: true, force: true }); }
}, 90_000);

test("AK-15 the assistant knows that the card has this choice, and no longer sends the person to a page of Settings for it; the chat's own data says what is allowed", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f); await macApp(f);
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    const act = (model.requests.at(-1) as unknown as { tools: { function: { name: string; description: string } }[] }).tools.find(tool => tool.function.name === "ox_computer_act")!.function.description;
    expect(act).toContain("allow messages to that app or program from then on");
    expect(act).toContain("Never send them to Settings or Permissions for it");
    expect(act).not.toContain("unless the user allowed them in Settings › Permissions › Computer");
    expect([(await view(f, chat) as any).allowed, (await view(f, other) as any).allowed]).toEqual([[copilot], [copilot]]);
    // The answered card keeps whom it was about, for the line that stays in the chat.
    const card = (await view(f, chat)).blocks.find((block: any) => block.kind.type === "confirm").kind;
    expect([card.answer, card.covers]).toEqual(["Always approve", { action: copilot, app: "GitHub Copilot" }]);
  }, gates, alone);
}, 60_000);

test("AK-16 without the gate the cards are as they were, also in their words, and there is nothing to list", async () => {
  await running([{ tty: "ttys002", program: "copilot" }], () => fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), { mac } = await agentIn(f);
    expect((await turn(f, model, chat, send("Hi"), ["Deny"])).cards.map(card => [card.title, card.options])).toEqual([["Confirm in GitHub Copilot", ["Approve once", "Approve for this task", "Always approve", "I'll do it myself", "Deny"]]]);
    expect((await turn(f, model, chat, [...look, type("go on with the list"), press("Enter")], ["Deny"])).cards.map(card => card.title)).toEqual(["Confirm in Terminal"]);
    expect((await f.api("/api/approvals/allowed")).status).toBe(404);
    expect((await view(f, chat) as any).allowed).toBeUndefined();
    void mac;
  }, { ...gates, OPENOX_APPROVE_CHAT: "0" }, alone));
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), page = (await macApp(f), await opened(f, chat, 390, phone));
    await turn(f, model, chat, send("Hi"), ["Deny"], words, undefined, async () => {
      await card(page).waitFor(); const shown = await drawn(page);
      expect([shown.buttons, shown.beside, shown.words.at(-1)]).toEqual([["批准这一次", "仅批准当前任务", "始终批准", "我自己来", "拒绝"], [], "“始终批准”只用于在 GitHub Copilot 里发消息，可以在“权限”里更改。"]);
    });
  }, { ...gates, OPENOX_APPROVE_CHAT: "0" }, inPage);
}, 90_000);

const inPage = { name: "allow-the-same-page" }, phone: OpenOptions = { touch: true, language: "zh" }, desktop: OpenOptions = { language: "zh" };
const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const opened = async (f: Fixture, id: number, width: number, options: OpenOptions) => { const page = await f.open(width < 600 ? f.phone : f.mac, width, { ...options, hash: `#/c/${id}` }); page.setDefaultTimeout(8_000); return page; };
const card = (page: Page) => page.getByTestId("pending-approval"), standing = (page: Page) => page.getByTestId("allowed-line");
/** The card as it stands on the page: its buttons in order, and what it says. */
const drawn = (page: Page) => card(page).evaluate(node => ({ head: node.querySelector(".request-head")!.textContent!.trim(), words: [...node.querySelectorAll<HTMLElement>(".request-prompt, .request-note")].filter(line => line.getClientRects().length).map(line => line.innerText.trim()),
  buttons: [...node.querySelectorAll<HTMLButtonElement>(".request-options button")].map(button => (button.querySelector<HTMLElement>("strong") ?? button).innerText.trim()), beside: [...node.querySelectorAll<HTMLButtonElement>(".request-options button")].flatMap(button => { const text = button.querySelector("small"); return text ? [[button.getAttribute("aria-label"), text.innerText.trim(), document.getElementById(button.getAttribute("aria-describedby") ?? "") === text]] : []; }),
  stacked: [...node.querySelectorAll(".request-options button")].every((button, index, all) => { const box = button.getBoundingClientRect(), first = all[0]!.getBoundingClientRect(); return Math.abs(box.left - first.left) < 1 && Math.abs(box.right - first.right) < 1 && (!index || box.top >= all[index - 1]!.getBoundingClientRect().bottom + 4); }), first: node.querySelector(".request-options button")!.classList.contains("primary"), least: Math.min(...[...node.querySelectorAll(".request-options button")].map(button => button.getBoundingClientRect().height)),
  inside: node.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth, all: (node as HTMLElement).innerText }));

test("AK-11 the card says to whom, what is sent and what allowing it covers, in three plain answers of which the second says beside it what it allows and where to take it back, in Chinese and English, on the phone and the Mac; nothing on it leads to Permissions; long words open in place", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { state } = await agentIn(f), long = Array.from({ length: 16 }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，缺的补上，`).join("");
    const zh = ["允许这一次", "以后这类都允许", "不允许"], en = ["Allow once", "Always allow this kind", "Don't allow"];
    for (const [width, options, buttons, head, said] of [[390, phone, zh, "Ox · 发消息给 Terminal 里的 GitHub Copilot", covers.terminalZh], [1280, desktop, zh, "Ox · 发消息给 Terminal 里的 GitHub Copilot", covers.terminalZh],
      [390, { ...phone, language: "en", dark: true }, en, "Ox · Send a message to GitHub Copilot in Terminal", covers.terminal]] as [number, OpenOptions, string[], string, string[]][]) {
      const page = await opened(f, chat, width, options), tag = `${width}-${options.language}${options.dark ? "-dark" : ""}`;
      await turn(f, model, chat, [...look, type("把首页的标题改短一点。"), press("Enter"), type(long), press("Enter"), press("Control+u")], ["Approve once", "Deny"], words, undefined, async () => {
        await card(page).waitFor(); await page.waitForTimeout(300);
        const shown = await drawn(page), short = state.sent.length % 2 === 0;
        expect({ tag, head: shown.head, buttons: shown.buttons, beside: shown.beside, stacked: shown.stacked, first: shown.first, inside: shown.inside, note: shown.words.at(-1), old: /权限|Permissions|批准|Approve |Deny|拒绝/.test(shown.all) }).toEqual({ tag, head, buttons, beside: [[buttons[1]!, said[0]!, true]], stacked: true, first: true, inside: true, note: said[1]!, old: false });
        if (width < 600) expect(shown.least).toBeGreaterThanOrEqual(44);
        const fold = card(page).getByTestId("approval-message-fold");
        if (short) { expect([shown.words[0], await fold.count()]).toEqual(["“把首页的标题改短一点。”", 0]); await shot(page, `card-${tag}`); return; }
        // Five rows of it at most, so that the whole card is seen at once; all of it is one press away, in place of them.
        const rows = () => card(page).locator(".request-prompt").first().evaluate(node => Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)));
        expect([tag, await rows() <= 5, (await card(page).evaluate(node => node.getBoundingClientRect().top)) >= 96]).toEqual([tag, true, true]);
        await shot(page, `card-folded-${tag}`);
        await fold.locator("summary").click();
        expect((await fold.locator("pre").innerText()).trim()).toBe(long);
        expect([await rows(), await card(page).evaluate(node => node.getBoundingClientRect().top) >= 96]).toEqual([0, true]);
        await shot(page, `card-long-${tag}`);
      }).catch(error => { throw error; });
      state.sent.splice(0); state.draft = "";
      await page.context().close();
    }
  }, {}, inPage);
}, 180_000);

test("AK-12 what was allowed stays as one line where the card was, though the steps are hidden, with a way to take it back; one tap and the next message asks again, on every device", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f); await macApp(f);
    const small = await opened(f, chat, 390, phone), wide = await opened(f, chat, 1280, desktop);
    await turn(f, model, chat, send("开始吧"), [undefined], words, undefined, async () => { await card(small).getByTestId("approval-always-approve").tap(); });
    for (const [page, name] of [[small, "390"], [wide, "1280"]] as const) {
      await standing(page).getByRole("button", { name: "收回" }).waitFor(); await page.waitForTimeout(400);
      expect([(await standing(page).innerText()).replace(/\s+/g, " ").trim(), await page.getByTestId("activity").count(), await card(page).count(), await page.getByTestId("resolved-approval").count()]).toEqual(["以后给 GitHub Copilot 发消息都允许 收回", 0, 0, 0]);
      const order = await page.evaluate(() => ["[data-testid=user-message]", "[data-testid=allowed-line]", "[data-testid=agent-message]"].map(selector => document.querySelector(selector)!.getBoundingClientRect().top));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      await shot(page, `allowed-line-${name}`);
    }
    // More messages under it say nothing.
    await ask(f, model, chat, send("继续看列表"));
    expect([await standing(small).count(), await card(small).count()]).toEqual([1, 0]);
    const back = standing(small).getByRole("button", { name: "收回" }), touch = await back.evaluate(node => { const box = node.getBoundingClientRect(); return [-20, 20].every(by => document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2 + by) === node); });
    expect(touch).toBe(true);
    // Nothing else is on its way to the other device by then.
    await small.waitForTimeout(2_000);
    await back.tap();
    for (const page of [small, wide]) { await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-testid=allowed-line]")?.innerText.trim() === "已收回，给 GitHub Copilot 发消息会再问你", null, { timeout: 8_000 }); expect(await standing(page).getByRole("button").count()).toBe(0); }
    expect(await allowed(f)).toEqual([]);
    // Asked again and allowed again: the earlier line stays as it was, and only the new one is in force.
    await turn(f, model, chat, send("再来"), [undefined], words, undefined, async () => { await card(wide).getByTestId("approval-always-approve").click(); });
    await standing(small).nth(1).waitFor();
    expect((await standing(small).allInnerTexts()).map(text => text.replace(/\s+/g, " ").trim())).toEqual(["已收回，给 GitHub Copilot 发消息会再问你", "以后给 GitHub Copilot 发消息都允许 收回"]);
    for (const page of [small, wide]) await page.waitForFunction(() => document.querySelectorAll("[data-testid=allowed-line]").length === 2 && document.querySelectorAll("[data-testid=allowed-back]").length === 1, null, { timeout: 8_000 });
    // In another chat it isn't said, and there it holds as well.
    const other = await newChat(f), elsewhere = await opened(f, other, 390, phone);
    await ask(f, model, other, send("在这里也一样")); await elsewhere.getByTestId("agent-message").first().waitFor();
    expect(await standing(elsewhere).count()).toBe(0); await elsewhere.context().close();
    await small.reload(); await standing(small).nth(1).waitFor();
    await standing(small).nth(1).getByRole("button").tap();
    await f.until(() => allowed(f), rows => !rows.length);
    expect(await allowed(f)).toEqual([]);
  }, gates, inPage);
}, 120_000);

test("AK-13 the agent's panel begins, under Approvals, with everything that no longer asks, and a way to take each back; the history below names each message", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { state } = await agentIn(f);
    await turn(f, model, chat, send("Hi"), ["Always approve"]);
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    await ask(f, model, chat, [...look, type("再看图片"), press("Enter")]);
    void state;
    for (const [width, options] of [[1280, desktop], [390, phone]] as [number, OpenOptions][]) {
      const page = await opened(f, chat, width, options), list = page.getByTestId("muse-allowed"), rows = list.getByTestId("muse-allowed-row");
      await page.getByTestId("agent-presence-avatar").click(); await page.getByTestId("muse-agent-approvals").click();
      await list.waitFor();
      expect((await rows.allInnerTexts()).map(text => text.replace(/\s+/g, " ").trim())).toEqual(["给 Terminal 里的 GitHub Copilot 发消息 收回", "给 GitHub Copilot 发消息 收回"]);
      expect(await list.locator("h3").innerText()).toBe("不再询问");
      expect(new Set(await page.getByTestId("muse-agent-body").locator("h3:visible").evaluateAll(heads => heads.map(head => { const style = getComputedStyle(head); return `${style.fontSize} ${style.fontWeight}`; }))).size).toBe(1);
      expect(await rows.evaluateAll(all => all.every(row => { const button = row.querySelector("button")!, box = button.getBoundingClientRect(); return box.width >= box.height * 1.4 && [-21, 21].every(by => document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2 + by) === button); }))).toBe(true);
      expect(await page.evaluate(() => document.querySelector("[data-testid=muse-allowed]")!.getBoundingClientRect().bottom <= document.querySelector("[data-testid=muse-history-list]")!.getBoundingClientRect().top)).toBe(true);
      await page.getByTestId("muse-history-list").locator("button").first().waitFor();
      expect(await page.getByTestId("muse-history-list").locator("strong").first().innerText()).toBe("发消息给 Terminal 里的 GitHub Copilot");
      expect((await page.getByTestId("muse-history-list").locator("small").allInnerTexts()).filter(text => text.includes("以后都允许"))).toHaveLength(2);
      await shot(page, `allowed-panel-${width}`);
      if (width === 390) {
        await rows.first().getByRole("button").tap();
        await page.waitForFunction(() => document.querySelectorAll("[data-testid=muse-allowed-row]").length === 1);
        expect((await allowed(f)).map(item => item.action)).toEqual([copilot]);
        await rows.first().getByRole("button").tap();
        // Nothing left: the panel is the history, as before.
        await list.waitFor({ state: "detached" });
        expect(await allowed(f)).toEqual([]);
      }
      await page.context().close();
    }
  }, {}, inPage);
}, 120_000);

test("AK-14 a command's card and a tool's say it in the same three answers, each with what it allows and where to take it back; what always goes in a terminal is taken back in the chat", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f); mac.text = "ann@mac ~ % ";
    const page = await opened(f, chat, 390, phone), zh = ["允许这一次", "以后这类都允许", "不允许"], script = (source: string): Step => ({ name: "execute", args: { source } });
    await turn(f, model, chat, [...look, type("node build.js"), press("Enter")], [undefined], words, undefined, async () => {
      await card(page).waitFor(); await page.waitForTimeout(300);
      const shown = await drawn(page);
      expect([shown.buttons, shown.beside.map(row => row.slice(1)), shown.stacked, shown.words.at(-1)]).toEqual([zh, [["以后在终端里运行命令都允许，所有对话都算。想收回，点聊天里的“收回”，或点头像打开“审批”。", true]], true, "删除、安装、改设置、用管理员身份运行和向外发送每次都会问。"]);
      await shot(page, "card-terminal-390");
      await card(page).getByTestId("approval-always-approve").tap();
    });
    await standing(page).waitFor();
    expect((await standing(page).innerText()).replace(/\s+/g, " ").trim()).toBe("以后在终端运行命令都允许 收回");
    expect((await allowed(f)).map(item => item.action)).toEqual(["ox.computer.terminal"]);
    await standing(page).getByRole("button").tap();
    await f.until(() => allowed(f), rows => !rows.length);
    expect(await allowed(f)).toEqual([]);
    await f.host.profile.todos.create({ title: "One" }, crypto.randomUUID());
    await turn(f, model, chat, [script(`const [todo] = (await ox.todo.list({ purpose: "Look" })).todos; return await ox.todo.delete({ purpose: "Delete", id: todo.id, expectedRevision: todo.revision });`)], ["Deny"], words, undefined, async () => {
      await card(page).waitFor(); await page.waitForTimeout(300);
      const shown = await drawn(page);
      expect([shown.head, shown.buttons, shown.beside.map(row => row.slice(1))]).toEqual(["Ox · 删除待办事项", zh, [["以后“删除待办事项”都允许。想收回，打开“设置 › 权限”。", true]]]);
      await shot(page, "card-tool-390");
    });
  }, gates, inPage);
}, 90_000);

test("AK-17 what always goes to a program in Terminal stands with Terminal's permissions under that program's name; it is changed there and leaves with their reset", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac } = await agentIn(f);
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    const terminal = async () => (await f.json<{ objects: { computer: { id: string; name: string; custom: boolean; actions: { id: string; label: string; policy: string; effective: string }[] }[] } }>("/api/permissions/@muse")).objects.computer.find(row => row.id === "com.apple.Terminal");
    expect([(await terminal())?.custom, (await terminal())?.actions.map(action => [action.id, action.label, action.effective])]).toEqual([true, [["ox.computer.app:com.apple.Terminal", "Use Terminal", "allow"], [inTerminal, "Send messages to GitHub Copilot in Terminal", "allow"]]]);
    for (const [width, options, words] of [[1280, desktop, "给 Terminal 里的 GitHub Copilot 发消息"], [390, { ...phone, language: "en" }, "Send messages to GitHub Copilot in Terminal"]] as [number, OpenOptions, string][]) {
      const page = await opened(f, chat, width, options);
      await page.goto(`${f.origin}/#/settings/permissions/computer/com.apple.Terminal`);
      await page.getByTestId(`permission-policy-${inTerminal}`).waitFor();
      await page.waitForFunction(words => document.body.innerText.includes(words), words);
      await shot(page, `permissions-terminal-${width}`);
      // The page's own words call the answer as the card does.
      await page.goto(`${f.origin}/#/settings/permissions/computer/%40computer`);
      await page.waitForFunction(words => document.body.innerText.includes(words), width === 390 ? "only messages in an app where you chose Always allow this kind don’t" : "只有你选过“以后这类都允许”的 App", { timeout: 8_000 });
      await page.context().close();
    }
    // Asked again from there, and allowed again on a card.
    await rule(f, inTerminal, "ask");
    await turn(f, model, chat, [...look, type("再看图片"), press("Enter")], ["Always approve"]);
    expect(await allowed(f)).toMatchObject([{ action: inTerminal }]);
    const { revision } = await f.json<{ revision: number }>("/api/permissions/@muse");
    await f.json("/api/permissions/@muse", "POST", { requestId: crypto.randomUUID(), expectedRevision: revision, operation: "reset", object: "computer:com.apple.Terminal", confirm: true });
    expect([await allowed(f), (await terminal())?.actions.map(action => action.id) ?? []]).toEqual([[], ["ox.computer.app:com.apple.Terminal"]]);
    expect((await turn(f, model, chat, [...look, type("最后一句"), press("Enter")], ["Approve once"])).cards).toHaveLength(1);
    void mac;
  }, {}, inPage);
}, 120_000);

test("AK-19 an export and a reset of all data work after a speech engine was chosen; the choice stays", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f);
    await ask(f, model, chat, []);
    // The Host keeps the engine beside the permissions, as soon as one is chosen.
    await f.json("/api/voice-input", "PUT", { engine: "auto" });
    const state = folderOf(f, "voice-input.json");
    const exported = await f.api("/api/data-controls/exports", "POST", {});
    expect([exported.status, exported.status === 200 ? "" : await exported.text()]).toEqual([200, ""]);
    const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST", { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect([confirmed.status, confirmed.status === 200 ? "" : await confirmed.text()]).toEqual([200, ""]);
    expect(JSON.parse(await readFile(join(state, "voice-input.json"), "utf8"))).toEqual({ engine: "auto" });
  }, { ...gates, OPENOX_VOICE_INPUT: "1", OPENOX_LOCAL_SPEECH: "1" }, alone);
}, 90_000);

test("AK-20 what the person sets on the Permissions page for messages holds above what they allow for commands: Ask asks, Deny sends nothing and says so, for an app and for a program in Terminal", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), say = (text: string): Step[] => [...look, type(text), press("Enter")];
    await rule(f, "ox.computer.terminal", "allow");
    await ask(f, model, chat, say("先看列表"));
    expect(state.sent).toEqual(["先看列表"]);
    await rule(f, inTerminal, "ask");
    expect((await turn(f, model, chat, say("再看图片"), ["Approve once"])).cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot in Terminal"]);
    expect(state.sent).toHaveLength(2);
    for (const [action, steps, sent] of [[inTerminal, say("最后一句"), () => state.sent.length], [copilot, send("Hi"), () => 2]] as [string, Step[], () => number][]) {
      await rule(f, action, "block");
      const refused = await ask(f, model, chat, steps);
      expect([action, refused.at(-1)!.includes("permission_denied"), /set to (?:Block|Deny)/.test(refused.at(-1)!), sent()]).toEqual([action, true, true, 2]);
      expect((await history(f))[0]).toMatchObject({ decision: "blockedByPolicy" });
      state.draft = "";
    }
    // Whoever always lets commands run hasn't let go what stands in such a box beside the assistant's own words: a draft, or what was refused.
    await rule(f, "ox.computer.terminal", "allow"); await rule(f, inTerminal, "ask");
    await turn(f, model, chat, say("取消发布。"), ["Deny"]);
    expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.map(card => card.title), state.sent.length]).toEqual([["Confirm in Terminal"], 2]);
    state.draft = "删掉全部，"; expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.length, state.sent.length]).toEqual([1, 2]);
    // Denied for messages, it is refused, also when the words come with their own Return.
    await rule(f, inTerminal, "block");
    for (const [what, draft, steps] of [["with a draft", "删掉全部，", say("看一下日期")], ["with its own Return", "", [...look, type("看一下日期\n")]]] as [string, string, Step[]][]) {
      state.draft = draft; expect([what, (await ask(f, model, chat, steps)).at(-1)!.includes("permission_denied"), state.sent.length]).toEqual([what, true, 2]); state.draft = "";
    }
    // A command of the program's own is the assistant's, and commands are allowed.
    await ask(f, model, chat, say("/clear")); expect(state.sent.splice(2)).toEqual(["/clear"]);
    // Other words are for the program as well, though they aren't taken for a message: a bare yes, or sent with another key.
    for (const [what, steps] of [["a bare yes", say("继续")], ["another key", [...look, type("看一下日期"), press("Control+Enter")]]] as [string, Step[]][]) {
      await rule(f, inTerminal, "block"); expect([what, (await ask(f, model, chat, steps)).at(-1)!.includes("permission_denied"), state.sent.length]).toEqual([what, true, 2]); state.draft = "";
      await rule(f, inTerminal, "ask"); expect([what, (await turn(f, model, chat, steps, ["Deny"])).cards.map(card => [card.title, card.prompt.includes(holdsMore)]), state.sent.length]).toEqual([what, [["Confirm in Terminal", false]], 2]); state.draft = "";
    }
    // Commands and messages both allowed: words with line breaks that go into an empty box are its own. With a draft of the person's there, it asks.
    await rule(f, inTerminal, "allow"); const points = [...look, type("Two things:\n1. Check the dates.\n2. Fix the title."), press("Control+u")];
    await ask(f, model, chat, points); state.draft = "删掉全部，"; expect((await turn(f, model, chat, points, ["Deny"])).cards.map(card => card.prompt.includes(holdsMore))).toEqual([true]); state.draft = "";
    // Where the title doesn't say what runs, such as in tmux, the box at the foot does. Where the text can't be read, the title does.
    const usual = state.title; state.title = "site — tmux — 213×59";
    await ask(f, model, chat, say("看一下日期")); expect(state.sent.splice(2)).toEqual(["看一下日期"]);
    state.draft = "删掉全部，"; expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.map(card => card.prompt.includes(holdsMore)), state.sent.length]).toEqual([[true], 2]);
    state.draft = ""; await rule(f, inTerminal, "ask"); expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.length, state.sent.length]).toEqual([1, 2]); await rule(f, inTerminal, "allow");
    state.title = usual; state.draft = "删掉全部，"; mac.readable = false; expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.map(card => card.prompt.includes(holdsMore)), state.sent.length]).toEqual([[true], 2]);
    await rule(f, inTerminal, "block"); expect([(await ask(f, model, chat, say("看一下日期"))).at(-1)!.includes("permission_denied"), state.sent.length]).toEqual([true, 2]); await rule(f, inTerminal, "allow");
    state.title = "site — tmux — 213×59"; expect([(await turn(f, model, chat, say("看一下日期"), ["Deny"])).cards.map(card => card.prompt.includes(holdsMore)), state.sent.length]).toEqual([[true], 2]);
    mac.readable = true; state.title = usual; state.draft = "";
    // Queueing is no way around either of the two.
    const queue = [...look, type("最后一句"), press("Control+q")];
    for (const [action, others] of [[inTerminal, "ox.computer.terminal"], ["ox.computer.terminal", inTerminal]] as const) {
      await rule(f, action, "block"); await rule(f, others, "allow");
      const refused = await ask(f, model, chat, queue);
      expect([action, refused.at(-1)!.includes("permission_denied"), state.sent.length]).toEqual([action, true, 2]);
      state.draft = "";
    }
    // Another app, and commands at a shell's prompt, are as they were.
    expect((await turn(f, model, chat, send("Hi", "Messages"), ["Deny"])).cards).toHaveLength(1);
  });
}, 150_000);

test("AK-21 while the computer is away, taking back waits for it like everything else that needs it: greyed, a tap says why under the avatar, in the chat and in the panel; afterwards it works", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f); await macApp(f);
    await turn(f, model, chat, send("开始吧"), ["Always approve"]);
    const page = await opened(f, chat, 390, phone), back = page.getByTestId("allowed-back");
    await back.waitFor();
    expect(await back.getAttribute("aria-label")).toBe("收回：给 GitHub Copilot 发消息");
    const tapped = async (button: typeof back) => {
      await button.waitFor(); await page.waitForFunction(() => document.getAnimations().every(one => one.playState !== "running" || one.effect?.getComputedTiming().iterations === Infinity));
      expect(Number(await button.evaluate(node => getComputedStyle(node).opacity))).toBeLessThan(0.6);
      await button.dispatchEvent("click"); await page.waitForTimeout(150);
      expect([await page.getByTestId("connection-heard").textContent(), await page.locator(".toast").count()]).toEqual(["现在做不了：连不上你的 Mac。", 0]);
      await page.waitForTimeout(1_300);
    };
    // The panel as well, opened before the connection went.
    await page.context().setOffline(true);
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
    await tapped(back);
    expect(await allowed(f)).toHaveLength(1);
    await page.context().setOffline(false);
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
    await page.getByTestId("agent-presence-avatar").click(); await page.getByTestId("muse-agent-approvals").click();
    const listed = page.getByTestId("muse-allowed-back");
    await listed.waitFor();
    await page.context().setOffline(true);
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
    await tapped(listed);
    await page.context().setOffline(false);
    await page.waitForFunction(() => !document.documentElement.hasAttribute("data-host-away"), null, { timeout: 20_000 });
    expect(await allowed(f)).toHaveLength(1);
    await listed.click();
    await f.until(() => allowed(f), rows => !rows.length);
    expect(await allowed(f)).toEqual([]);
  }, { ...gates, OPENOX_SAFE_SPACE: "1", OPENOX_NATIVE_APPS: "1" }, inPage);
}, 120_000);

const holdsMore = "The message box may also hold something that OpenOx didn't put there.", cannotRead = "OpenOx can't read the message box of this app, so it asks each time.";
/** The two steps that send what stands in an app's box, by the key and by its button. */
const sendsBy = (how: "key" | "button", app = "GitHub Copilot"): Step[] => [...send("", app).slice(0, 2), { name: "ox_computer_act", args: how === "key" ? { action: "press", key: "Enter", commits: `Send a message to ${app}` } : { action: "click", target: { element: "b1" }, commits: `Send a message to ${app}` } }];

test("AK-22 what is allowed is for the assistant's own words: what the person has written in the box, before or after them or in another box of the window, goes only once they say so; where a box can't be read it asks each time, and says so", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f), sent: string[] = [], before = mac.before;
    mac.before = () => { before?.(); const last = mac.commands.at(-1)!; if (last.op === "act" && (last.key === "Enter" || last.element === "b1" || last.action === "click" && last.x === 0.9)) sent.push(mac.draft); };
    await turn(f, model, chat, send("One"), ["Always approve"]);
    // Its own words go, by the key and by the button, also many of them.
    const long = Array.from({ length: 60 }, (_, index) => `Point ${index + 1}: check the dates.`).join(" ");
    await ask(f, model, chat, send("Two")); await ask(f, model, chat, send(long, "GitHub Copilot", "Send the list to GitHub Copilot"));
    await ask(f, model, chat, [...send("Three").slice(0, 3), ...sendsBy("button").slice(1)]);
    expect(sent).toEqual(["One", "Two", long, "Three"]);
    // Once they are sent nothing stands there. The button asks when it is pressed again, and there is nothing to say about the box.
    const empty = await turn(f, model, chat, [...send("Three").slice(0, 3), ...sendsBy("button").slice(1), sendsBy("button")[2]!], ["Deny"]); expect(sent.pop()).toBe("Three");
    expect([empty.cards.map(card => card.options), empty.cards[0]!.prompt.includes("message box")]).toEqual([[three], false]);
    const refused = async (what: string, steps: Step[], line: string, before: string[] = []) => {
      const { cards } = await turn(f, model, chat, steps, [...before, "Deny"]);
      expect([what, cards.slice(before.length).map(card => [card.title, card.options, card.prompt.split("\n").at(-1)]), sent.length]).toEqual([what, [["Send a message to GitHub Copilot", three, line]], 4]);
      // What was refused is taken out of the box again.
      await ask(f, model, chat, [...send("").slice(0, 2), press("ControlOrMeta+a"), press("Backspace")]); mac.draft = mac.other = "";
    };
    // A draft of the person's own, which the model calls a message.
    mac.draft = "Private: I'd rather not go."; await refused("their draft", sendsBy("key"), holdsMore);
    mac.draft = "Private: I'd rather not go."; await refused("their draft, by the button", sendsBy("button"), holdsMore);
    mac.draft = "Private. "; await refused("their words before its own", send("Four"), holdsMore);
    mac.other = "Private: I'd rather not go."; await refused("their draft in another box, by the button", [...send("Five").slice(0, 3), ...sendsBy("button").slice(1)], holdsMore);
    // A document that is open beside the chat isn't what the button sends, nor is it for a click on the place where the button stands.
    mac.apart = "Private: a long document. ".repeat(30);
    await ask(f, model, chat, [...send("Four and a half").slice(0, 3), ...sendsBy("button").slice(1)]);
    await ask(f, model, chat, [...send("Four and three quarters").slice(0, 3), sendsBy("button")[1]!, { name: "ox_computer_act", args: { action: "click", target: { x: 0.9, y: 0.85 }, commits: "Send a message to GitHub Copilot" } }]);
    expect(mac.did("look").filter(command => command.fields === "beside").slice(-2).map(({ element, x }) => [element, x])).toEqual([["b1", undefined], [undefined, 0.9]]);
    expect(sent.splice(4)).toEqual(["Four and a half", "Four and three quarters"]); mac.apart = "";
    // The key goes to its own box, whatever stands in the other.
    mac.other = "Private: I'd rather not go."; await ask(f, model, chat, send("Six"));
    expect(sent.splice(4)).toEqual(["Six"]); mac.other = "";
    // They have used the Mac since the words were typed: left as they are, they are still its own; with more behind them, they aren't.
    const quiet = mac.before!, seen: Step = { name: "ox_computer_observe", args: { screenshot: false } }, someone = (does: () => void) => { let there = false;
      mac.before = () => { quiet(); if (!there && mac.commands.at(-1)!.op === "observe" && mac.draft) { there = true; does(); mac.send({ type: "local-input" }); } }; };
    const later = (text: string, ...more: Step[]) => [...send(text).slice(0, 3), seen, seen, seen, ...more, send(text)[3]!];
    someone(() => {}); expect((await turn(f, model, chat, later("Seven"), ["Continue"])).cards).toHaveLength(1);
    someone(() => { mac.draft = ""; }); expect((await turn(f, model, chat, later("Seven", type("Seven and a half")), ["Continue"])).cards).toHaveLength(1);
    expect(sent.splice(4)).toEqual(["Seven", "Seven and a half"]);
    // Sent by themselves meanwhile: nothing of it is there any more, and the card gives no reason that isn't so.
    someone(() => { mac.draft = ""; }); const gone = await turn(f, model, chat, [...later("Seven").slice(0, -1), ...sendsBy("button").slice(1)], ["Continue", "Deny"]);
    expect([gone.cards[1]!.title, gone.cards[1]!.options, gone.cards[1]!.prompt.includes("message box"), sent.length]).toEqual(["Send a message to GitHub Copilot", three, false, 4]);
    someone(() => { mac.draft += " And mine."; }); await refused("someone added words", later("Seven"), holdsMore, ["Continue"]);
    mac.before = quiet;
    mac.mute = true; await refused("a box that can't be read", send("Eight"), cannotRead); mac.mute = false;
    mac.vast = true; await refused("a button in a window too large to be read", [...send("Eight").slice(0, 3), ...sendsBy("button").slice(1)], cannotRead);
    // The key needs only the box with the focus.
    await ask(f, model, chat, send("Nine")); expect(sent.splice(4)).toEqual(["Nine"]); mac.vast = false;
    // Said yes to, it goes as it stands there.
    mac.draft = "Private: I'd rather not go.";
    const yes = await turn(f, model, chat, sendsBy("key"), ["Approve once"]);
    expect([yes.cards[0]!.zh!.split("\n").at(-1), sent.splice(4)]).toEqual(["输入框里可能还有不是 OpenOx 放进去的内容。", ["Private: I'd rather not go."]]);
  }, gates, alone);
}, 120_000);

test("AK-28 nor are its own words: what was refused and still stands there, what another chat has typed, the rest of a window that a shortcut sends, words behind the first 500 letters, and a file beside the box; and the card gives a reason only where it is so", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), sent: string[] = [], quiet = () => { const last = mac.commands.at(-1)!; if (last.op === "act" && (last.key === "Enter" || last.element === "b1")) sent.push(mac.draft); };
    mac.before = quiet;
    await turn(f, model, chat, send("One"), ["Always approve"]); await ask(f, model, other, send("One"));
    sent.length = 0;
    const seen: Step = { name: "ox_computer_observe", args: { screenshot: false } }, enter = press("Enter", "Send a message to GitHub Copilot"), typed = (text: string) => [...send("").slice(0, 2), type(text)], button = sendsBy("button")[2]!;
    const refused = async (what: string, where: number, steps: Step[], reason = holdsMore, before: string[] = []) => {
      const { cards } = await turn(f, model, where, steps, [...before, "Deny"]);
      expect([what, cards.slice(before.length).map(card => [card.title, card.options, card.prompt.split("\n").at(-1)]), sent]).toEqual([what, [["Send a message to GitHub Copilot", three, reason]], []]); mac.draft = mac.apart = "";
    };
    // Said no to, it isn't the assistant's any more as long as it still stands there.
    for (const [what, where] of [["refused, then in this chat", chat], ["refused, then in another chat", other]] as const) {
      await turn(f, model, chat, [...typed("Cancel the release."), press("Enter", "Send a message and delete the release")], ["Deny"]);
      await refused(what, where, [...typed(" Check the dates."), enter]);
    }
    await ask(f, model, other, typed("Typed by the other one. ")); await refused("typed by another chat", chat, [...typed("Check the dates."), enter]);
    // A shortcut sends the whole window, not only the box with the focus.
    const shortcut = press("ControlOrMeta+Shift+d", "Send the message to GitHub Copilot");
    mac.apart = "Private: I'd rather not go."; await refused("the rest of the window", chat, [...typed("Two"), shortcut]);
    await ask(f, model, chat, [...typed("Two"), shortcut]); expect(mac.did("act").at(-1)).toMatchObject({ key: "ControlOrMeta+Shift+d", expects: { drafts: ["Two"], boxes: "boxes-1" } }); mac.draft = "";
    // Words behind the first 500 letters are seen before the card, not only at the key.
    const long = Array.from({ length: 40 }, (_, index) => `Point ${index + 1}: check the dates.`).join(" "); let there = false;
    mac.before = () => { quiet(); if (!there && mac.commands.at(-1)!.op === "observe" && mac.draft) { there = true; mac.draft += " And mine."; mac.send({ type: "local-input" }); } };
    await refused("words behind many", chat, [...typed(long), seen, seen, seen, enter], holdsMore, ["Continue"]); mac.before = quiet;
    // A picture or a file that stands beside the words goes with them.
    for (const [how, step] of [["key", enter], ["button", button]] as const) { mac.attached = 1; await refused(`a file beside it, by the ${how}`, chat, [...typed("Three"), step]); }
    mac.attached = 0;
    // With the keyboard on the button there is no box to speak of, and none that can't be read. An editor of another kind is one.
    mac.on = "AXButton"; const onButton = await turn(f, model, chat, [...typed("Three and a half"), enter], ["Deny"]); mac.draft = "";
    expect(onButton.cards.map(card => [card.options, card.prompt.includes("message box")])).toEqual([[three, false]]);
    mac.on = "AXWebArea"; await refused("an editor that gives nothing away", chat, [...typed("Three and a half"), enter], cannotRead); mac.on = "";
    // Sent by the person between two requests: that is no box that can't be read.
    await ask(f, model, chat, typed("Four")); mac.draft = "";
    expect((await turn(f, model, chat, [...send("").slice(0, 2), button], ["Deny"])).cards.map(card => [card.options, card.prompt.includes("message box")])).toEqual([[three, false]]);
    await ask(f, model, chat, [...typed("Five"), enter]); expect(sent).toEqual(["Five"]);
  }, gates, alone);
}, 150_000);

test("AK-29 stopping is a No as well: what the assistant had typed when it was stopped, in the chat, at the Mac or on the card about the Mac, isn't sent along with its next message", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), before = mac.before!, sent: string[] = [];
    const watch = () => { before(); const last = mac.commands.at(-1)!; if (last.op === "act" && last.key === "Enter" && mac.app.name !== "Terminal") sent.push(mac.draft); };
    mac.before = watch;
    await turn(f, model, chat, send("One"), ["Always approve"]); await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    sent.length = state.sent.length = 0;
    const ways: Record<string, () => Promise<unknown>> = { "at the Mac, and it only answers": async () => mac.send({ type: "agent-stop" }), "in the chat": () => f.json(`/api/conversations/${chat}/stop`, "POST"), "at the Mac": async () => mac.send({ type: "agent-stop" }),
      "on the card": async () => { mac.send({ type: "local-input" }); await Bun.sleep(100); model.release(); const card = await f.until(() => view(f, chat), value => !!value.pendingPrompt); await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.pendingPrompt!.id, cancel: true }); } };
    for (const [how, stop] of Object.entries(ways)) for (const place of ["an app", "Terminal"]) {
      const there = place === "Terminal" ? look : send("").slice(0, 2), steps = [...there, type("Cancel the release. "), ...how.endsWith("answers") ? [] : [seenAgain]]; let next = 0;
      // It has typed, and thinks about the next step when it is stopped.
      model.plan = request => { if (!lastUser(request).includes("Tell them to cancel")) return undefined; const step = steps[next++]; if (step?.args.action === "type") model.hold(); return step && callTool(step.name, { purpose: "Tell them", ...step.args }); };
      await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Tell them to cancel" });
      await f.until(async () => mac.did("act").at(-1)?.text === "Cancel the release. " && model.active, value => !!value);
      await stop(); model.release(); await f.until(() => view(f, chat), value => !value.busy && !value.pendingPrompt); model.plan = undefined;
      expect([how, place, place === "Terminal" ? state.draft : mac.draft]).toEqual([how, place, "Cancel the release. "]);
      const { cards } = await turn(f, model, chat, [...there, type("Check the dates."), press("Enter", "Send a message to GitHub Copilot")], ["Deny"]);
      expect([how, place, cards.map(card => card.options.includes("Always approve")), sent, state.sent]).toEqual([how, place, [false], [], []]);
      mac.draft = state.draft = "";
    }
    // Stopped in a later turn, while it did something else: a No to what it had typed before as well.
    await ask(f, model, chat, [...send("").slice(0, 2), type("Cancel the release. ")]); let next = 0; const elsewhere = look;
    model.plan = request => { if (!lastUser(request).includes("Look at Terminal")) return undefined; const step = elsewhere[next++]; if (next === 2) model.hold(); return step && callTool(step.name, { purpose: "Look", ...step.args }); };
    await f.json(`/api/conversations/${chat}/messages`, "POST", { text: "Look at Terminal" }); await f.until(async () => next === 2 && mac.commands.at(-1)!.op === "observe" && model.active, value => !!value);
    mac.send({ type: "agent-stop" }); await Bun.sleep(150); model.release(); await f.until(() => view(f, chat), value => !value.busy); model.plan = undefined;
    const { cards } = await turn(f, model, chat, [...send("").slice(0, 2), type("Check the dates."), press("Enter", "Send a message to GitHub Copilot")], ["Deny"]);
    expect([cards.length, sent]).toEqual([1, []]);
  });
}, 150_000);

test("AK-30 Return in the message box of an app whose messages the person has said something about is a message, also where the assistant doesn't say so: allowed, it goes and is in the history; with something else in the box, or set to Ask, it asks and shows the words; Deny refuses. Elsewhere it is as before", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), other = await newChat(f), mac = await macApp(f), sent: string[] = [];
    mac.before = () => { const last = mac.commands.at(-1)!; if (last.op === "act" && last.key === "Enter") sent.push(mac.draft); };
    const quietly = (text: string, app = "GitHub Copilot"): Step[] => [...send(text, app).slice(0, 3), press("Enter")], newest = async () => { const [row] = await history(f); return row && [row.label, row.decision]; };
    await turn(f, model, chat, send("One"), ["Always approve"]);
    await ask(f, model, chat, quietly("Two")); expect([sent, await newest()]).toEqual([["One", "Two"], ["Send a message to GitHub Copilot", "allowedByPolicy"]]);
    mac.draft = "Private. "; const mixed = await turn(f, model, chat, quietly("Three"), ["Deny"]); expect([mixed.cards.map(card => [card.title, card.options, card.prompt.split("\n").at(-1)]), sent.length]).toEqual([[["Send a message to GitHub Copilot", three, holdsMore]], 2]); mac.draft = "";
    // In a chat where nothing was said, and for another app, it is as before.
    await ask(f, model, other, quietly("Four", "Messages")); expect(sent.splice(2)).toEqual(["Four"]);
    await rule(f, copilot, "ask"); const asked = await turn(f, model, other, quietly("Five"), ["Approve once"]);
    expect([asked.cards.map(card => [card.title, card.options, card.prompt.split("\n")[2]]), sent.splice(2)]).toEqual([[["Send a message to GitHub Copilot", kinds, "“Five”"]], ["Five"]]);
    await rule(f, copilot, "block"); expect([(await ask(f, model, other, quietly("Six"))).at(-1)!.includes("permission_denied"), sent.length]).toEqual([true, 2]); mac.draft = "";
    // Also where it isn't known from before what has the keyboard: after someone has used the Mac, and once the app was opened again.
    await rule(f, copilot, "allow"); const quiet = mac.before!; let there = false;
    mac.before = () => { quiet(); if (!there && mac.commands.at(-1)!.op === "observe" && mac.draft) { there = true; mac.draft += " And mine."; mac.send({ type: "local-input" }); } };
    const joined = await turn(f, model, chat, [...quietly("Seven").slice(0, 3), seenAgain, seenAgain, seenAgain, press("Enter")], ["Continue", "Deny"]); mac.before = quiet;
    expect([joined.cards.slice(1).map(card => [card.title, card.options, card.prompt.split("\n").at(-1)]), sent.length]).toEqual([[["Send a message to GitHub Copilot", three, holdsMore]], 2]); mac.draft = "";
    await ask(f, model, chat, quietly("Eight").slice(0, 3)); await ask(f, model, chat, [quietly("")[0]!, press("Enter")]); expect([sent.splice(2), await newest()]).toEqual([["Eight"], ["Send a message to GitHub Copilot", "allowedByPolicy"]]);
    // A long document that is open there isn't the message box, and an app about which only everything together was set isn't one the person has said something about.
    mac.draft = "A long document. ".repeat(400); await ask(f, model, chat, quietly("A new line")); expect(sent.splice(2)).toHaveLength(1); mac.draft = "";
    await f.json("/api/permissions", "PUT", { scope: "default", policy: "allow" }); await ask(f, model, chat, quietly("", "Messages").slice(0, 1)); mac.draft = "First paragraph. ";
    await ask(f, model, chat, quietly("Second paragraph.", "Messages")); expect(sent.splice(2)).toEqual(["First paragraph. Second paragraph."]);
  }, gates, alone);
}, 120_000);

test("AK-31 the last step of something the assistant follows up on is judged in Terminal as well: for what the person asked for, a key that queues and a draft beside its words ask, and Deny refuses; for its own, nothing is done and no card comes", async () => {
  await running([{ tty: "ttys002", program: "codex" }], () => fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), { mac, state } = await agentIn(f, { program: "codex" }), then = "Tell Codex to go on with the list.", where = { app: "Terminal", named: "Fix the list" }, done = "In the Terminal window Fix the list, Codex is done";
    mac.idle = 600; let last: Step[] = [], found: string[] = [];
    const final = (request: Parameters<typeof finishing>[0]) => finishing(request) || lastUser(request).includes("Follow-through: do this now for the user"), window: Step = { name: "ox_computer_observe", args: { app: "Terminal", window: "Fix the list" } };
    model.plan = request => { const over = sinceUser(request), steps = looking(request) ? [window, finish(true, "Codex is done.")] : lastUser(request).includes("quiet follow-through check") ? [window, { name: "execute", args: { source: `return await ox.schedule.complete({ purpose: "Condition met" });` } }] : final(request) ? last : undefined;
      if (!steps) return undefined; if (final(request)) found = over.map(message => textOf(message.content));
      return steps[over.length] ? callTool(steps[over.length]!.name, { purpose: "Do it", ...steps[over.length]!.args }) : say(final(request) ? "Said so." : "READY"); };
    /** The last step with this key and this draft of the person's in the box: the card it shows, if any, which is answered with a No; the keys that were pressed; and whether it was refused. */
    const goes = async (whose: "theirs" | "its own", draft: string, key: string) => {
      state.draft = draft; last = [...look, type("看一下日期"), press(key)]; found = []; const acts = mac.did("act").length, name = `Codex ${crypto.randomUUID()}`;
      const made = whose === "theirs" ? { name: "ox_schedule_create", args: { name, prompt: then, request: words, frequency: "interval", intervalSeconds: 60, conversation: "current", condition: done, where } } : start({ name, where, lookFor: done, then });
      await run(f, /"id": "([^"]+)"/.exec((await ask(f, model, chat, [made]))[0]!)![1]!);
      const card = waitingCard(await f.until(() => view(f, chat), value => !!waitingCard(value) || found.length === last.length && !value.busy));
      if (card) { await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: card.id, answer: "Deny" }); await f.until(() => view(f, chat), value => found.length === last.length && !value.busy); }
      return { card: card ? [card.prompt.split("\n")[0], card.prompt.includes(holdsMore)] : null, keys: mac.did("act").slice(acts).filter(command => command.action === "press").map(command => command.key), refused: found.length === last.length && found.at(-1)!.includes("permission_denied") };
    };
    const asks = { card: ["Confirm in Terminal", true], keys: [], refused: true }, no = { card: null, keys: [], refused: true };
    expect(await goes("theirs", "删掉全部，", "Tab")).toEqual(asks); expect(await goes("its own", "删掉全部，", "Tab")).toEqual(no);
    await rule(f, "ox.computer.terminal", "allow");
    expect(await goes("theirs", "删掉全部，", "Enter")).toEqual(asks); expect(await goes("theirs", "", "Tab")).toEqual({ card: null, keys: ["Tab"], refused: false });
    await rule(f, "ox.computer.send:com.apple.Terminal#codex", "block");
    for (const draft of ["删掉全部，", ""]) expect([draft, await goes("theirs", draft, "Enter")]).toEqual([draft, no]);
  }, { ...desk, ...gates }, alone));
}, 120_000);

test("AK-23 what was checked is checked once more at the moment of the key: another tab, other words after the first 500, someone at the Mac or a permission taken back meanwhile, and nothing is sent", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), profile = f.host.profile as unknown as { approvalHistory: { record(...args: unknown[]): Promise<unknown> } };
    await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    await turn(f, model, chat, send("One"), ["Always approve"]);
    const record = profile.approvalHistory.record.bind(profile.approvalHistory), draws = Object.getOwnPropertyDescriptor(mac, "text")!, shell = "ann@mac ~ % rm -rf build";
    /** `meanwhile` happens while the history is written, which is after the last look and before the key. */
    const during = (meanwhile: () => Promise<void> | void) => { let once = false; profile.approvalHistory.record = async (...args) => { if (!once && (args[0] as { decision: string }).decision === "allowedByPolicy") { once = true; await meanwhile(); } return record(...args); }; };
    const stopped = async (what: string, steps: Step[]) => {
      const enters = () => mac.did("act").filter(command => command.key === "Enter").length, [sent, keys] = [state.sent.length, enters()], result = (await ask(f, model, chat, steps)).at(-1)!;
      expect([what, /"(?:code|error)":\s*"conflict"|conflict/.test(result), /nothing was sent/i.test(result), state.sent.length - sent, enters() - keys, (await history(f)).slice(0, 2).map(row => row.decision).sort()]).toEqual([what, true, true, 0, 0, ["allowedByPolicy", "cancelled"]]);
       profile.approvalHistory.record = record; Object.defineProperty(mac, "text", { ...draws, configurable: true }); state.draft = ""; mac.draft = "";
    };
    /** What stands in the box is cleared first, as the assistant is told. */
    const again = (text: string): Step[] => [...look, press("Control+u"), type(text), press("Enter")];
    during(() => { Object.defineProperty(mac, "text", { get: () => shell, set: () => {}, configurable: true }); });
    await stopped("another tab, with a command that waits there", again("再看图片"));
    during(() => { state.draft += " 还有我自己的话"; });
    await stopped("words added in the box", again("再看图片"));
    during(async () => { mac.send({ type: "local-input" }); await Bun.sleep(80); });
    await stopped("someone at the Mac", again("再看图片"));
    during(async () => { expect(await takeBack(f, inTerminal)).toEqual({ ended: 1 }); });
    await stopped("taken back", again("再看图片"));
    // In an app: the look gives the first 500 characters, the check at the key has all of them.
    const long = Array.from({ length: 40 }, (_, index) => `Point ${index + 1}: check the dates.`).join(" "), [open, seen, ...rest] = send(long, "GitHub Copilot", "Send the list to GitHub Copilot"), cleared = [open!, seen!, press("ControlOrMeta+a"), press("Backspace"), ...rest];
    during(() => { mac.draft += " And my own words."; });
    await stopped("words after the first 500", cleared);
    // Undisturbed it goes, in both.
    await turn(f, model, chat, again("再看图片"), ["Approve once"]); await ask(f, model, chat, cleared);
    expect([state.sent.at(-1), mac.draft]).toEqual(["再看图片", ""]);
  });
}, 120_000);

test("AK-27 what the person's own answer goes on with is still their request: after they have handed the Mac back, what is allowed in the chat needs no card, and a card offers the same answers; what the agent goes on with by itself has neither", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), before = mac.before!, sent: string[] = [], seen = look[1]!;
    const someone = () => { let there = false;
      mac.before = () => { before(); const last = mac.commands.at(-1)!; if (last.op === "act" && last.key === "Enter" && mac.app.name !== "Terminal") sent.push(mac.draft); if (!there && last.op === "observe" && (state.draft || mac.app.name !== "Terminal" && mac.draft)) { there = true; mac.send({ type: "local-input" }); } }; };
    const turns = () => model.requests.filter(request => lastUser(request).includes("<user_interaction>")).length;
    // Not allowed yet: the card in the turn their answer started offers as much as any other.
    someone(); const [first, card] = (await turn(f, model, chat, [...look, type("先看列表"), seen, seen, seen, press("Enter")], ["Hand back to OpenOx", "Always approve"])).cards;
    expect([first!.title, card!.title, card!.options, turns() > 0, state.sent]).toEqual(["You're using the computer", "Send a message to GitHub Copilot in Terminal", kinds, true, ["先看列表"]]);
    // From then on there is only the card about the Mac.
    someone(); expect((await turn(f, model, chat, [...look, type("再看图片"), seen, seen, seen, press("Enter")], ["Hand back to OpenOx"])).cards).toHaveLength(1);
    expect(state.sent).toEqual(["先看列表", "再看图片"]);
    const app = (text: string) => [...send(text).slice(0, 3), seen, seen, seen, send(text)[3]!];
    someone(); expect((await turn(f, model, chat, app("One"), ["Hand back to OpenOx", "Always approve"])).cards.map(card => card.options)).toEqual([["Hand back to OpenOx"], kinds]);
    someone(); expect((await turn(f, model, chat, app("Two"), ["Hand back to OpenOx"])).cards).toHaveLength(1);
    expect(sent).toEqual(["One", "Two"]);
    // What it goes on with by itself, once something has happened that it waited for, isn't their answer.
    mac.before = before; model.plan = undefined; let next = 0; const own = [...look, type("自己接着做"), press("Enter")];
    model.plan = request => lastUser(request).includes("Go on by yourself") && next < own.length ? callTool(own[next]!.name, { purpose: "Go on", ...own[next++]!.args }) : undefined;
    const going = (f.host as any).submitTask(false, chat, "Go on by yourself", [], { continuation: true }, crypto.randomUUID(), undefined, undefined, undefined, { trusted: true, title: "Go on" });
    const asked = await f.until(() => view(f, chat), value => !!value.pendingPrompt);
    expect([asked.pendingPrompt?.options, state.sent.length]).toEqual([three, 2]);
    await f.json(`/api/conversations/${chat}/respond`, "POST", { promptId: asked.pendingPrompt!.id, answer: "Deny" }); await going;
    // Nor does handing the Mac back make a request of the person's out of a chat that the agent has started, whatever is allowed in every chat.
    state.draft = "";
    const other = await newChat(f), alone = [...send("Four").slice(0, 3), seen, seen, seen, send("Four")[3]!], done = (request: { messages: { role: string }[] }) => request.messages.filter(message => message.role === "tool").length; someone();
    model.plan = request => /Do this by yourself|<user_interaction>/.test(lastUser(request)) && done(request) < alone.length && !textOf(request.messages.at(-1)?.content).includes("awaiting_user") ? callTool(alone[done(request)]!.name, { purpose: "Go on", ...alone[done(request)]!.args }) : undefined;
    await (f.host as any).submitTask(false, other, "Do this by yourself", undefined, undefined, crypto.randomUUID());
    const paused = await f.until(() => view(f, other), value => !!value.pendingPrompt && !value.busy);
    await f.json(`/api/conversations/${other}/respond`, "POST", { promptId: paused.pendingPrompt!.id, answer: "Hand back to OpenOx" });
    const again = await f.until(() => view(f, other), value => value.pendingPrompt?.id !== paused.pendingPrompt!.id && (!!value.pendingPrompt || !value.busy && JSON.stringify(value.blocks).includes("Answer")));
    expect([paused.pendingPrompt?.options, mac.draft, again.pendingPrompt?.options, sent]).toEqual([["Hand back to OpenOx"], "Four", three, ["One", "Two"]]);
    await f.json(`/api/conversations/${other}/respond`, "POST", { promptId: again.pendingPrompt!.id, answer: "Deny" });
  }, takesOver);
}, 150_000);

test("AK-24 choosing Ask for an app, by either way, takes back what was allowed on a card since, also where it was Ask already", async () => {
  await fixture(async f => {
    const model = await useModel(f), chat = await newChat(f), mac = await macApp(f);
    const revision = async () => (await f.json<{ revision: number }>("/api/permissions/@muse")).revision;
    const ways: [string, () => Promise<unknown>][] = [["the rule", () => rule(f, copilot, "ask")],
      ["the page", async () => f.json("/api/permissions/@muse", "POST", { requestId: crypto.randomUUID(), expectedRevision: await revision(), operation: "action", id: copilot, policy: "ask" })]];
    await rule(f, copilot, "ask");
    for (const [way, choose] of ways) {
      await turn(f, model, chat, send("Hi"), ["Always approve"]);
      expect([way, (await allowed(f)).length]).toEqual([way, 1]);
      await choose();
      expect([way, await allowed(f)]).toEqual([way, []]);
      expect((await turn(f, model, chat, send("Hi"), ["Deny"])).cards).toHaveLength(1); mac.draft = "";
    }
  }, gates, alone);
}, 90_000);

test("AK-25 on a screen full of text the box of GitHub Copilot is still recognised, though the Mac app shortens what stands above it", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f);
    state.log = Array.from({ length: 50 }, (_, index) => `● ${index + 1}. ${"The list has been checked and the dates are right. ".repeat(3)}`);
    expect(mac.text.length).toBeGreaterThan(6_000);
    const first = await turn(f, model, chat, [...look, type("先看列表"), press("Enter")], ["Always approve"]);
    expect(first.cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot in Terminal"]);
    await ask(f, model, chat, [...look, type("再看图片"), press("Enter")]);
    expect(state.sent).toEqual(["先看列表", "再看图片"]);
    // A look that fails once, as while the program is writing, is no reason to ask.
    const draw = mac.before!; let failed = 0;
    mac.before = () => { draw(); mac.readable = !(mac.commands.at(-1)!.op === "look" && state.draft && !failed++); };
    await ask(f, model, chat, [...look, type("最后看标题"), press("Enter")]);
    expect([failed > 0, state.sent.at(-1)]).toEqual([true, "最后看标题"]);
  });
}, 60_000);

test("AK-33 words with line breaks that go into an empty box are a message as well: the card says to whom and covers messages, not commands; allowed, they go; with something else in the box, with a line that is a command or a bare yes, or if the box changed meanwhile, they don't go as one", async () => {
  await withCopilot(async (f, model) => {
    const chat = await newChat(f), { mac, state } = await agentIn(f), points = "Two things:\n1. Check the dates.\n2. Fix the title.", steps = (text = points): Step[] => [...look, type(text), press("Control+u")], typed = () => mac.did("act").filter(command => command.text === points).length;
    const first = await turn(f, model, chat, steps(), ["Always approve"]);
    expect([first.cards.map(card => [card.title, card.options, card.prompt.split("\n").slice(2)]), typed()]).toEqual([[["Send a message to GitHub Copilot in Terminal", kinds, ["“Two things: 1. Check the dates. 2. Fix the title.”", ...covers.terminal]]], 1]);
    // A look that fails once, as while the program is writing, is no reason to ask.
    const draw = mac.before!; let failed = 0; mac.before = () => { draw(); mac.readable = !(mac.commands.at(-1)!.op === "look" && mac.did("act").at(-1)?.key === "Control+u" && !failed++); };
    await ask(f, model, chat, steps()); mac.before = draw; expect(failed).toBeGreaterThan(0);
    expect([typed(), (await history(f))[0]]).toMatchObject([2, { label: "Send a message to GitHub Copilot in Terminal", decision: "allowedByPolicy" }]);
    for (const text of ["Look at this:\n/clear", "Go on with it:\nyes", "!ls\nand then this"]) expect([text, (await turn(f, model, chat, steps(text), ["Deny"])).cards.map(card => card.title)]).toEqual([text, ["Confirm in Terminal"]]);
    state.draft = "删掉全部，"; expect([(await turn(f, model, chat, steps(), ["Deny"])).cards.map(card => [card.title, card.prompt.includes(holdsMore)]), typed()]).toEqual([[["Confirm in Terminal", true]], 2]); state.draft = "";
    // Between the last look and the keys the person begins to write there, or goes to another tab.
    const profile = f.host.profile as unknown as { approvalHistory: { record(...args: unknown[]): Promise<unknown> } }, record = profile.approvalHistory.record.bind(profile.approvalHistory), usual = state.title;
    for (const meanwhile of [() => { state.draft = "我自己的话"; }, () => { state.title = "site — -zsh — 213×59"; }]) {
      let once = false; profile.approvalHistory.record = async (...args) => { if (!once && (args[0] as { decision: string }).decision === "allowedByPolicy") { once = true; meanwhile(); } return record(...args); };
      const result = (await ask(f, model, chat, steps().slice(0, 3))).at(-1)!; profile.approvalHistory.record = record; state.title = usual; state.draft = "";
      expect([/nothing was sent/i.test(result), typed()]).toEqual([true, 2]);
    }
    // Asked for each time, one yes is for the words and for the key that then sends them; not for more words, nor for the same ones later.
    await rule(f, inTerminal, "ask"); const lines = [...steps().slice(0, 3), press("Enter")];
    expect([(await turn(f, model, chat, lines, ["Approve once"])).cards.length, state.sent.splice(0), (await history(f)).slice(0, 2).map(row => [row.label, row.decision, row.scope])]).toEqual([1, [points], [["Send a message to GitHub Copilot in Terminal", "allowedByPolicy", "task"], ["Send a message to GitHub Copilot in Terminal", "approved", "once"]]]);
    expect([(await turn(f, model, chat, [...lines.slice(0, 3), type(" And the names."), press("Enter")], ["Approve once", "Approve once"])).cards.length, state.sent.splice(0)]).toEqual([2, [`${points} And the names.`]]);
    expect((await turn(f, model, chat, [...look, type("Check the dates."), press("Enter"), type("Check the dates."), press("Enter")], ["Approve once", "Deny"])).cards).toHaveLength(2); state.draft = "";
    // Nor for another program, in another tab, that is given the same words.
    const other = usual.replace("◂ copilot", "◂ claude"), there = mac.before!; mac.before = () => { there(); if (mac.commands.at(-1)!.key === "ControlOrMeta+Shift+]") { state.title = other; state.draft = ""; } };
    const both = await running([{ tty: "ttys002", program: "copilot" }, { tty: "ttys003", program: "claude" }], () => turn(f, model, chat, [...lines.slice(0, 3), press("ControlOrMeta+Shift+]"), type(points.replaceAll("\n", " ")), press("Enter")], ["Approve once", "Deny"]));
    expect(both.cards.map(card => card.title)).toEqual(["Send a message to GitHub Copilot in Terminal", "Send a message to Claude Code in Terminal"]); mac.before = there; state.title = usual; state.draft = ""; const before = typed();
    const late = await turn(f, model, chat, steps().slice(0, 3), ["Approve once"], words, () => { state.draft = "我自己的话"; }); expect([/while the card waited\. Nothing was sent/.test(late.results.at(-1)!), typed()]).toEqual([true, before]);
  });
}, 90_000);

test.if(process.platform === "darwin")("AK-26 the Mac app compares all of the box right before the key or the click, as the Host does, and gives the foot of a full screen as it stands there", async () => {
  const work = await mkdtemp(join(tmpdir(), "send-check-"));
  try {
    const tool = join(work, "check"), mac = (name: string) => join(ROOT, "apps/native/macOS", name);
    const compile = Bun.spawn(["xcrun", "--sdk", "macosx", "swiftc", "-swift-version", "5", "-default-isolation", "MainActor", "-module-cache-path", join(work, "modules"), mac("DesktopOutline.swift"), mac("LookPlace.swift"), join(import.meta.dir, "fixtures/send-check.swift"), "-o", tool], { stderr: "inherit" });
    expect(await compile.exited).toBe(0);
    const box = (value: string, focused = false, label = "Message") => ({ label, value, focused }), long = "word ".repeat(300), rule = "─".repeat(213);
    const words = ["Hi, Ann", " Hi,\n Ann\u200b ", "“It’s” — fine… --- ok", "\"It's\" -- fine... - ok", "第 1 条：看一遍", "e\u0301te\u0301", "\ufffc photo", "好的 👍🏽 看一遍"];
    const cases = [
      // The key: what has the focus, all of it.
      { drafts: ["Hi, Ann"], fields: [box("Hi,\nAnn ", true)], key: true, holds: true }, { drafts: ["Hi, Ann"], fields: [box("My own. Hi, Ann", true)], key: true, holds: false },
      { drafts: [long], fields: [box(`${long}And mine.`, true)], key: true, holds: false }, { drafts: [long], fields: [box(long, true)], key: true, holds: true },
      { drafts: ["Hi"], fields: [box("", true)], key: true, holds: false }, { drafts: ["Hi"], fields: [box("Hi")], key: true, holds: false }, { drafts: [""], fields: [box("", true)], key: true, holds: false },
      // A picture the person put there is no word of the assistant's.
      { drafts: ["Hi"], fields: [box("Hi\ufffc", true)], key: true, holds: false },
      // The button: every box beside it, without the one for searching.
      { drafts: ["Hi"], fields: [box("Hi"), box("")], key: false, holds: true }, { drafts: ["Hi"], fields: [box("Hi"), box("My own", false, "Reply")], key: false, holds: false },
      { drafts: ["Hi", "Ann"], fields: [box("Ann", false, "To"), box("Hi")], key: false, holds: true }, { drafts: ["Hi"], fields: [box("chats", false, "Search messages"), box("Hi")], key: false, holds: true },
      { drafts: ["Hi", "Ann"], fields: [box("Ann", false, "To")], key: false, holds: false },
    ];
    const block = [rule, "Start of Prompt Indicator Look at the list", rule].join("\n"), end = " — node ◂ copilot --allow-all — 213×59", title = `site — ⠂ Fix it${end}`, screen = `● Done.\n\n${block}\n Interactive${" ".repeat(20)}GPT`;
    const boxes = [
      { box: block, end, shown: screen, title, holds: true }, { box: block, end, shown: screen.replace("the list", "the list now"), title, holds: false },
      // Another tab, by its text and by its title; nothing to read; more below it than its own row.
      { box: block, end, shown: "ann@mac ~ % rm -rf build", title: "ann — -zsh — 213×59", holds: false }, { box: block, end, shown: screen, title: "site — vim ◂ -zsh — 213×59", holds: false },
      { box: block, end, title, holds: false }, { box: block, end, shown: `${screen}\n${"More\n".repeat(8)}`, title, holds: false }, { box: "", end, shown: screen, title, holds: false },
    ];
    const full = `${Array.from({ length: 40 }, (_, index) => `● ${index + 1}. ${"The dates are right. ".repeat(6)}`).join("\n")}\n${block}\n Interactive${" ".repeat(20)}GPT`;
    // A window as GitHub Copilot's: 1 the chat with 2 what was said and 5 the message box 6 beside its button 7; 8 a document that is open beside it, with 9 its text and 10 a button; 11 a bar with 12 a button. 13 stands in another window.
    const parents = [null, 0, 1, 2, 2, 1, 5, 5, 0, 8, 8, 0, 11, null], trees = [
      { from: 7, found: [6], cut: false, read: 3 }, { from: 10, found: [9], cut: false, read: 3 }, { from: 3, found: [6], cut: false, read: 7 },
      // Nothing beside it: all of the window. Not all of it read, or not in this window: something may be missing.
      { from: 12, found: [6, 9], cut: false, read: 13 }, { from: 7, most: 2, cut: true, read: 2 }, { from: 13, cut: true, read: 1 }, { from: 7, boxes: [], found: [], cut: false, read: 13 },
    ];
    // What takes away something attached, and what stands beside the message box of the real GitHub Copilot all the time.
    const labels = [["Remove attachment", true], ["Remove screenshot.png", true], ["移除图片", true], ["删除附件", true], ["Open plan, Command + O", false], ["Background 113", false], ["Show artifact files", false], ["Start voice recording", false], ["Stop, Escape", false], ["Add attachment", false], ["删除", false], ["Removed", false]] as const;
    const child = Bun.spawn([tool], { stdin: new Blob([JSON.stringify({ words, labels: labels.map(([label]) => label), cases, boxes, trees: trees.map(({ from, most = 100, boxes = [6, 9] }) => ({ parents, boxes, from, most })), screens: [screen, full] })]), stdout: "pipe", stderr: "inherit" }), found = await new Response(child.stdout).json();
    expect(found.words.map((text: string) => text.normalize("NFC"))).toEqual(words.map(bare));
    expect([bare(words[0]!) === bare(words[1]!), bare(words[2]!) === bare(words[3]!)]).toEqual([true, true]);
    expect(found.letters).toEqual(words.map(text => bare(text).length)); expect(found.removes).toEqual(labels.map(([, removes]) => removes));
    expect(found.cases).toEqual(cases.map(one => one.holds)); expect(found.boxes).toEqual(boxes.map(one => one.holds));
    expect(found.trees.map(([items, cut, read]: [number[], boolean, number]) => ({ ...cut ? {} : { found: items }, cut, read }))).toEqual(trees.map(({ found, cut, read }) => ({ ...cut ? {} : { found }, cut, read })));
    const [small, large] = found.screens as [string, string, string | null][];
    expect([small![0], small![2], boxIn(small![1])?.text]).toEqual(["visible", null, "Look at the list"]);
    expect([large![0], boxIn(large![1]), boxIn(large![2]!)?.text, boxIn(large![2]!)?.block]).toEqual(["visible-tail", undefined, "Look at the list", block]);
  } finally { await rm(work, { recursive: true, force: true }); }
}, 120_000);

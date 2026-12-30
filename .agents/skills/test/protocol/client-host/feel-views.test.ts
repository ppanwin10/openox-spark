import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, latestRelease, shots } from "./fixtures/model-browser";
import { callTool, lastUser, newChat, useModel, view } from "./fixtures/held-model";
import { ask, parsed, say, sinceUser, turn, type Step } from "./fixtures/agent-turns";
import { agentIn, running } from "./fixtures/agent-box";
import { macWorkspaceCaller } from "./fixtures/workspace-caller";

// Decisions 0303–0305 in the app's own views (AK-18, SV-12, FH-18), which the Mac and the iPhone share.
const gates = { OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_FOLLOW_THROUGH: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_RUN_CARD: "1", OPENOX_APPROVE_CHAT: "1", OPENOX_SAFE_SPACE: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1", OPENOX_FOLLOW_THROUGH_UNTIL_DONE: "1",
  OPENOX_NATIVE_APPS: "1", OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_DESKTOP_SHELL: "1", OPENOX_CHAT_SETTINGS: "1", OPENOX_DEVICE_CONTINUITY: "1",
  OPENOX_RUN_SIGNALS: "1", OPENOX_UI_POLISH: "1", OPENOX_AGENT_PRESENCE: "1" };
const send = (text: string, app = "GitHub Copilot"): Step[] => [{ name: "ox_computer_open_app", args: { app } }, { name: "ox_computer_observe", args: { screenshot: false } },
  { name: "ox_computer_act", args: { action: "type", text } }, { name: "ox_computer_act", args: { action: "press", key: "Enter", commits: `Send ${JSON.stringify(text)} to ${app}` } }];
const run = (purpose: string, source: string): Step => ({ name: "execute", args: { purpose, source } });
const skill = (name: string) => `---\nname: ${name}\ndescription: 整理一份清单。\n---\n1. 打开。\n2. 看一遍。\n`;

test.if(process.platform === "darwin")("AK-18, SV-12, FH-18, BG-34 the app's own views, on the Mac and the iPhone, show the reply without its steps, a skill in one small line, what no longer asks with a way to take it back, a message's card in the same words, a header that takes no room, and a card of the background with the chat free", async () => {
  const work = await mkdtemp(join(tmpdir(), "feel-views-"));
  try {
    const app = await macWorkspaceCaller(work, "workspace-feel");
    await running([{ tty: "ttys002", program: "copilot" }], () => fixture(async f => {
      const model = await useModel(f);
      await agentIn(f);
      const first = await newChat(f), chat = await newChat(f), waiting = await newChat(f), beside = await newChat(f);
      await f.host.profile.mainConversation({ createWith: f.host.defaultModel()! });
      await ask(f, model, first, []);
      await f.host.profile.writeFile("skills/send-notes/SKILL.md", skill("send-notes"));
      await turn(f, model, chat, [run("看一下怎么做", `return await ox.fs.read({ purpose: "看一下怎么做", path: "skills/send-notes/SKILL.md" });`),
        run("写下来", `return await ox.fs.write({ purpose: "写下来", path: "skills/water-plants/SKILL.md", content: ${JSON.stringify(skill("water-plants"))} });`)], [], "整理一下 skill");
      await turn(f, model, chat, send("开始吧"), ["Always approve"], "让 Copilot 开始");
      // A card that waits: long words, only some of which it shows at once.
      const long = Array.from({ length: 8 }, (_, index) => `第 ${index + 1} 条：把列表里的日期和负责人都核对一遍，`).join(""), own = `请把这些排给 Copilot：${long}`;
      // A task of the last chat, whose run needs a yes.
      const wish = "请帮我设好这件事。", [, made] = (await turn(f, model, beside, [run("记下", 'return await ox.todo.create({ purpose: "记下", title: "旧的清单" });'),
        { name: "ox_schedule_create", args: { name: "清掉旧清单", prompt: "删掉旧的清单。", request: wish, frequency: "once", fireAt: new Date(Date.now() + 3_600_000).toISOString(), conversation: "current" } }], [], wish)).results;
      const steps: Step[] = [{ name: "ox_computer_open_app", args: { app: "Terminal" } }, { name: "ox_computer_observe", args: { screenshot: false } },
        { name: "ox_computer_act", args: { action: "type", text: long } }, { name: "ox_computer_act", args: { action: "press", key: "Enter" } }], before = model.plan;
      let next = 0;
      const tidies = (request: Parameters<NonNullable<typeof model.plan>>[0]) => sinceUser(request).length ? say("旧的清单已经删掉了。") : callTool("execute", { purpose: "删掉它", source: `const [todo] = (await ox.todo.list({ purpose: "看看" })).todos; return await ox.todo.delete({ purpose: "删掉", id: todo.id, expectedRevision: todo.revision });` });
      model.plan = request => lastUser(request).includes("删掉旧的清单。") ? tidies(request) : lastUser(request).includes(own) ? next < steps.length ? callTool(steps[next]!.name, { purpose: "发给它", ...steps[next++]!.args }) : undefined : before?.(request);
      await writeFile(join(work, "launch.json"), JSON.stringify({ dataDirectory: join(work, "data"), port: Number(new URL(f.origin).port), name: "This Mac", environment: {} }));
      const views = Bun.spawn([app, "-OpenOxAutomation", "YES", "-EphemeralWorkspace", "YES", "-StateDirectory", work, "-LocalHostHome", work, "-localHostAutoStart", "NO"],
        { cwd: work, stdin: new Blob([JSON.stringify({ origin: f.origin, cookie: f.mac, latestRelease, first, chat, waiting, beside, shots })]), stdout: "pipe", stderr: "inherit", timeout: 120_000 });
      let said = "", asked = false;
      for await (const part of views.stdout) {
        said += new TextDecoder().decode(part);
        if (!asked && said.startsWith("ask\n")) { asked = true; await f.json(`/api/schedules/${parsed(made!).id}/run`, "POST"); await f.json(`/api/conversations/${waiting}/messages`, "POST", { text: own }); }
      }
      expect(await views.exited).toBe(0);
      const facts = JSON.parse(said.trim().split("\n").at(-1)!), covered = "以后给 GitHub Copilot 发消息都允许";
      expect(facts.requests).toEqual([{ steps: false, allowed: [], skills: ["创建了 skill：water-plants", "用了 skill：send-notes"], more: false }, { steps: false, allowed: [{ words: covered, holds: true }], skills: [], more: false }]);
      expect(facts.log).toEqual(["shown true kept true steps [true, true]", "给 GitHub Copilot 发消息", "已收回，给 GitHub Copilot 发消息会再问你 false", "left 0"]);
      expect(facts.card).toEqual({ title: "发消息给 Terminal 里的 GitHub Copilot", said: expect.stringMatching(/^“第 1 条/), whole: long, beside: "以后给 Terminal 里的 GitHub Copilot 发消息都允许，所有对话都算。想收回，点聊天里的“收回”，或点头像打开“审批”。", still: "付款、删除、密码和系统设置每次都会问。",
        answers: ["允许这一次", "以后这类都允许", "不允许"], english: ["Allow once", "Always allow this kind", "Don’t allow"] });
      const three = ["允许这一次", "以后这类都允许", "不允许"];
      expect(facts.others).toEqual([[...three, "Read them", "以后“搜索过往对话”都允许。想收回，打开“设置 › 权限”。", "-"], [...three, "Look", "以后在 shop.example 上都允许。想收回，打开“设置 › 权限”。", "-"], [...three, "Run a command", "From now on", "The rest asks"],
        ["允许", "不允许", "Once", "-", "-"], ["仅允许一次", "仅在本次任务中允许", "始终批准", "我自己来", "拒绝"]]);
      // Taken back on one device, it is so on the Host.
      expect((await f.json<{ allowed: unknown[] }>("/api/approvals/allowed")).allowed).toEqual([]);
      // The list of messages begins at the top of the pane; its first message stands clear of what floats there.
      for (const [top, inset] of [facts.header.slice(0, 2), facts.header.slice(2)]) { expect(top).toBeLessThan(1); expect(inset).toBeGreaterThanOrEqual(80); }
      expect(facts.beside).toEqual(["清掉旧清单", "允许", "不允许", "等你操作", "free", "Photos", "card", "-", expect.stringContaining("旧的清单已经删掉了。")]);
      expect((await f.json<{ todos: unknown[] }>("/api/todos")).todos).toEqual([]);
      await f.json(`/api/conversations/${waiting}/respond`, "POST", { promptId: (await view(f, waiting)).pendingPrompt!.id, answer: "Deny" });
      await f.until(() => view(f, waiting), value => !value.busy);
    }, gates, { browser: false, name: "feel-views" }));
  } finally { await rm(work, { recursive: true, force: true }); }
}, 300_000);

import { expect, setSystemTime, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FunctionCall } from "../../../../../packages/agent/src/adapters/linux/vm";
import { handleAPI } from "../../../../../apps/linux/src/api";
import { requestChannels } from "../../../../../apps/linux/src/auth";
import { relayDecision } from "../../../../../apps/linux/src/remote-access/relay-list";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { offlineAnswers } from "../../../../../packages/agent/src/adapters/linux/cards-offline";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0118 (OPENOX_APPROVE_CHAT, needs OPENOX_CODING_WORK): "Approve for this chat" on a command's card covers the commands without the internet in that one shared folder, in that chat, for a while.
 * Real commands, a real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Prompt = { id: string; prompt: string; options: string[]; offline?: string[] };
/** A command of a request: the shared folder it runs in (Project unless said), a folder inside it, and whether it may use the internet. */
type Step = { folder?: string; cwd?: string; command?: string; network?: true };
type Approved = { folder: string; name: string; given: number; lapses: number };
type World = { f: Fixture; home: string;
  /** What the model will do the next time it is asked: run these commands, in order, and say so. */
  script(steps: Step[]): void;
  /** Sends "go" in a new chat or in the chat `chat` and returns the chat's id without waiting for the request to end; `waiting` is a message sent while the chat works, which waits for its turn (decision 0098). */
  send(chat?: number, waiting?: true): Promise<number>;
  /** The question the request waits on, once it has asked (when `after` is a question's id, the next one). */
  asked(id: number, after?: string): Promise<Prompt>;
  reply(id: number, promptId: string, answer: string): Promise<Response>;
  /** The chat's work has ended and the model has been given the results of `count` requests. */
  ended(id: number, count: number): Promise<void>;
  /** As `ended`, and no card asked anything on the way: a question that comes up fails the case at once, and says what was asked. */
  unasked(id: number, count: number): Promise<void>;
  /** What the commands of the `index`th request returned: each one's exit code, or the error it was refused with. */
  outcomes(index: number): any[];
  results: string[];
  commands(id: number): Promise<{ approved?: Approved[]; total?: number; commands: unknown[] }>;
  /** The Host's log lines about chat approvals, oldest first. */
  logged(): string[];
  /** The approval history's records of commands (`ox.code.run`), oldest first. */
  history(): Promise<{ decision: string; scope: string; label: string; conversationId: number | null }[]>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

const five = ["Approve", "Approve for this task", "Approve for this chat", "Always approve", "Deny"];
const four = five.filter(answer => answer !== "Approve for this chat");
const chat = "Approve for this chat";
const always = "Always approve";
/** The stored rule for an action (commands unless said): null while none is written (the card asks), "allow" once Always approve has written it. */
const rule = async (world: World, id = "ox.code.run") => ((await world.f.json<any>("/api/permissions")).builtIn.actions as { id: string; policy: string | null }[]).find(action => action.id === id)?.policy ?? null;

async function chatting(work: (world: World) => Promise<void>, options: { extra?: Record<string, string> } = {}) {
  // A home folder outside the temporary folders, as the other command tests use (the sandbox hides those).
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-chat-approval-")));
  for (const dir of ["Project/sub", "Other", "Alt/Project", "My Project"]) await mkdir(join(home, dir), { recursive: true });
  try {
    await fixture(async f => {
      const sources: string[] = [], results: string[] = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        return callTool("execute", { purpose: "Run it", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      for (const path of ["~/Project", "~/Other"]) expect((await f.api("/api/folders", "POST", { path, access: "readWrite" })).status).toBe(201);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const script = (steps: Step[]) => {
        const runs = steps.map(({ folder = "Project", cwd, command = "true", network }) =>
          `out.r.push(await ox.code.run({ purpose: "Step", folder: ${JSON.stringify(folder)}, command: ${JSON.stringify(command)}${cwd ? `, cwd: ${JSON.stringify(cwd)}` : ""}${network ? ", network: true" : ""} }).then(value => value, error => ({ error: error.code, message: error.message })));`);
        sources.push(`const out = { r: [] }; ${runs.join("\n")}\nreturn "R:" + JSON.stringify(out) + ":R";`);
      };
      const send = async (existing?: number, waiting?: true) => {
        const id = existing ?? (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go", ...waiting ? { queue: crypto.randomUUID() } : {} });
        return id;
      };
      const asked = async (id: number, after?: string) => {
        let pending: any;
        await until(async () => (pending = (await f.json<any>(`/api/conversations/${id}`)).pendingPrompt) !== undefined && pending !== null && pending.id !== after, "the question");
        return pending as Prompt;
      };
      const reply = async (id: number, promptId: string, text: string) => {
        const response = await f.api(`/api/conversations/${id}/respond`, "POST", { promptId, answer: text });
        // Taken: the question is no longer the one the chat waits on (a later check of "no question" must not see it again).
        if (response.ok) await until(async () => (await f.json<any>(`/api/conversations/${id}`)).pendingPrompt?.id !== promptId, "the answer to be taken");
        return response;
      };
      const ended = (id: number, count: number) => until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length === count, "the request to end");
      const unasked = (id: number, count: number) => until(async () => {
        const view = await f.json<any>(`/api/conversations/${id}`);
        if (view.pendingPrompt) throw new Error(`The agent asked: ${view.pendingPrompt.prompt}`);
        return !view.busy && results.length === count;
      }, "the request to end");
      const outcomes = (index: number) => (JSON.parse(/R:(.*):R/s.exec(results[index]!)![1]!).r as any[]).map(one => one.error ?? one.exitCode);
      const commands = (id: number) => f.json<any>(`/api/conversations/${id}/commands`);
      const logged = () => f.host.logs.snapshot().filter(row => row.category === "code" && row.message.startsWith("chat approval")).map(row => row.message);
      const history = async () => (await f.host.profile.approvalHistory.list()).filter(row => row.action === "ox.code.run").sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
      await work({ f, home, script, send, asked, reply, ended, unasked, outcomes, results, commands, logged, history, until });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1",
      OPENOX_APPROVE_CHAT: "1", ...options.extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

/** The first command of a new chat, approved for the chat; the request ends. */
async function approvedChat(world: World, step: Step = { command: "echo one" }) {
  world.script([step]);
  const id = await world.send();
  const card = await world.asked(id);
  expect(card.options).toEqual(five);
  expect((await world.reply(id, card.id, chat)).status).toBe(200);
  await world.unasked(id, 1);
  return id;
}

mac("CA-01 with the gate off, the card offers four answers and a fifth is refused; with the gate on but no coding work, or no Run card, there is no feature and the card has four answers", async () => {
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect(card.options).toEqual(four);
    const refused = await world.reply(id, card.id, chat);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Answer with one of");
    expect((await world.f.json<any>(`/api/conversations/${id}`)).pendingPrompt?.id).toBe(card.id);
    expect((await world.reply(id, card.id, "Approve")).status).toBe(200);
    await world.ended(id, 1);
    expect((await world.f.json<any>("/api/settings")).features).not.toHaveProperty("approveChat");
    expect(await world.commands(id)).not.toHaveProperty("approved");
    expect((await world.f.api(`/api/conversations/${id}/commands/approval`, "DELETE")).status).toBe(404);
    // The next request asks again: nothing was kept.
    world.script([{ command: "echo two" }]);
    await world.send(id);
    expect((await world.asked(id)).options).toEqual(four);
  }, { extra: { OPENOX_APPROVE_CHAT: "0" } });
  await chatting(async world => {
    const { id } = await world.f.json<{ id: number }>("/api/conversations", "POST", {});
    expect((await world.f.json<any>("/api/settings")).features).not.toHaveProperty("approveChat");
    expect((await world.f.api(`/api/conversations/${id}/commands`)).status).toBe(404);
    expect((await world.f.api(`/api/conversations/${id}/commands/approval`, "DELETE")).status).toBe(404);
  }, { extra: { OPENOX_CODING_WORK: "0" } });
  // Coding work on, the Run card off: there is no Commands sheet and so no "Ask again" to end it, and the answer is not offered.
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect(card.options).toEqual(four);
    expect((await world.f.json<any>("/api/settings")).features).not.toHaveProperty("approveChat");
    expect((await world.reply(id, card.id, "Approve")).status).toBe(200);
    await world.ended(id, 1);
  }, { extra: { OPENOX_RUN_CARD: "0" } });
}, 240_000);

mac("CA-02 one answer, Approve for this chat, lets the later commands of the request, a message typed after it ended and a message sent while the agent works run with no card", async () => {
  await chatting(async world => {
    expect((await world.f.json<any>("/api/settings")).features).toMatchObject({ approveChat: true });
    world.script([{ command: "echo one" }, { command: "echo two" }, { command: "echo three" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect(card.options).toEqual(five);
    expect((await world.reply(id, card.id, chat)).status).toBe(200);
    await world.unasked(id, 1);
    expect(world.outcomes(0)).toEqual([0, 0, 0]);
    // The Run card counts every command, those the approval let through too.
    expect((await world.commands(id)).total).toBe(3);
    // A message typed after the request ended is a request of its own, in the same chat.
    world.script([{ command: "echo four" }]);
    await world.send(id);
    await world.unasked(id, 2);
    // A message sent while the agent works waits for the request and goes as its own.
    world.script([{ command: "sleep 1.5; echo five" }]);
    await world.send(id);
    world.script([{ command: "echo six" }]);
    await world.send(id, true);
    await world.unasked(id, 4);
    expect([2, 3].map(index => world.outcomes(index))).toEqual([[0], [0]]);
    // One card in all, and it was answered for the chat.
    const confirms = (await world.f.json<any>(`/api/conversations/${id}`)).blocks.filter((block: any) => block.kind.type === "confirm");
    expect(confirms).toHaveLength(1);
    expect(JSON.stringify(confirms[0].kind)).toContain(chat);
  });
}, 240_000);

mac("CA-03 the approval is for one shared folder in one chat: a subfolder of it is covered; another shared folder asks, and so does the same folder in another chat", async () => {
  await chatting(async world => {
    const id = await approvedChat(world);
    world.script([{ cwd: "sub", command: "echo sub" }]);
    await world.send(id);
    await world.unasked(id, 2);
    // Another shared folder asks, with the five answers and the folder named; approved for the chat it covers that folder as well, and Project still.
    world.script([{ folder: "Other", command: "echo other" }]);
    await world.send(id);
    const other = await world.asked(id);
    expect(other.options).toEqual(five);
    expect(other.prompt).toContain("This runs in Other");
    expect((await world.reply(id, other.id, chat)).status).toBe(200);
    await world.unasked(id, 3);
    world.script([{ folder: "Other", command: "echo again" }, { command: "echo project" }]);
    await world.send(id);
    await world.unasked(id, 4);
    expect(world.outcomes(3)).toEqual([0, 0]);
    expect((await world.commands(id)).approved?.map(item => item.folder).sort()).toEqual(["Other", "Project"]);
    // The same folder in another chat asks; one command approved there is that command only.
    world.script([{ command: "echo elsewhere" }]);
    const second = await world.send();
    const there = await world.asked(second);
    expect(there.options).toEqual(five);
    expect((await world.reply(second, there.id, "Approve")).status).toBe(200);
    await world.ended(second, 5);
    world.script([{ command: "echo next" }]);
    await world.send(second);
    const next = await world.asked(second);
    expect(next.options).toEqual(five);
    expect((await world.reply(second, next.id, "Deny")).status).toBe(200);
    await world.ended(second, 6);
    // The first chat's approval was not touched by any of it.
    world.script([{ command: "echo home" }]);
    await world.send(id);
    await world.unasked(id, 7);
  });
}, 240_000);

mac("CA-04 a command that may use the internet asks on its own card each time, and Deny of it leaves the approval for the other commands", async () => {
  await chatting(async world => {
    const id = await approvedChat(world);
    world.script([{ command: "echo net", network: true }]);
    await world.send(id);
    const net = await world.asked(id);
    expect(net.options).toEqual(["Approve", "Deny"]);
    expect(net.prompt).toContain("Use the internet for a command");
    expect((await world.reply(id, net.id, "Deny")).status).toBe(200);
    await world.ended(id, 2);
    expect(world.outcomes(1)).toEqual(["permission_denied"]);
    world.script([{ command: "echo plain" }]);
    await world.send(id);
    await world.unasked(id, 3);
    world.script([{ command: "echo net again", network: true }]);
    await world.send(id);
    const again = await world.asked(id);
    expect(again.options).toEqual(["Approve", "Deny"]);
    expect((await world.reply(id, again.id, "Approve")).status).toBe(200);
    await world.ended(id, 4);
    expect(world.outcomes(3)).toEqual([0]);
    world.script([{ command: "echo plain again" }]);
    await world.send(id);
    await world.unasked(id, 5);
  });
}, 240_000);

mac("CA-05 Stop, Ask again, a change of the command rule, the Host's restart and a deleted chat each end it, and the Host's log says why; no rule is written", async () => {
  await chatting(async world => {
    const rules = join(world.f.host.paths.profiles, world.f.host.settings.profile.id, "vm/state/action-policies.json");
    const policies = Approvals.for(join(world.f.host.paths.profiles, world.f.host.settings.profile.id, "vm/state"));
    const written = () => readFile(rules, "utf8").catch(() => "");
    const before = await written();
    const id = await approvedChat(world);
    expect(await written()).toBe(before);
    expect(policies.stored().actions).not.toHaveProperty("ox.code.run");
    let count = 1;
    const covered = async () => { world.script([{ command: "echo covered" }]); await world.send(id); await world.unasked(id, ++count); };
    const asksAgain = async () => {
      world.script([{ command: "echo asks" }]);
      await world.send(id);
      const card = await world.asked(id);
      expect(card.options).toEqual(five);
      expect((await world.reply(id, card.id, chat)).status).toBe(200);
      await world.unasked(id, ++count);
    };
    await covered();
    // Stop in the chat.
    expect((await world.f.api(`/api/conversations/${id}/stop`, "POST")).status).toBe(200);
    await asksAgain();
    await covered();
    // Ask again, in the sheet.
    expect((await world.f.api(`/api/conversations/${id}/commands/approval`, "DELETE")).status).toBe(200);
    await asksAgain();
    await covered();
    // Any change of a permission, as the task's approvals go.
    expect((await world.f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "ask" })).status).toBe(200);
    await asksAgain();
    await covered();
    expect(world.logged()).toEqual([
      `chat approval given conversation=${id} folder=Project`, `chat approval ended conversation=${id} folder=Project reason=stopped`,
      `chat approval given conversation=${id} folder=Project`, `chat approval ended conversation=${id} folder=Project reason=asked again`,
      `chat approval given conversation=${id} folder=Project`, `chat approval ended conversation=${id} folder=Project reason=permission changed`,
      `chat approval given conversation=${id} folder=Project`]);
    // The rule the person set is the only thing written to the rules, and the approval is in memory only: a restart ends it.
    expect(JSON.parse(await written()).actions).toEqual({ "ox.code.run": "ask" });
    await world.f.restart();
    expect((await world.commands(id)).approved).toEqual([]);
    await asksAgain();
    await covered();
    // The chat deleted.
    expect((await world.f.api(`/api/conversations/${id}`, "DELETE")).status).toBe(200);
    expect(world.logged().at(-1)).toBe(`chat approval ended conversation=${id} folder=Project reason=chat deleted`);
  });
}, 300_000);

mac("CA-06 two hours without a command, and eight in all, end it (here 1.2 and 3 seconds), the eight even for a chat that is used all the time", async () => {
  const windows = { OX_TEST_CHAT_TTL_MS: "1200", OX_TEST_CHAT_MAX_MS: "3000" };
  // Idle: nothing ran under it for longer than the window.
  await chatting(async world => {
    const id = await approvedChat(world);
    await Bun.sleep(1_500);
    world.script([{ command: "echo late" }]);
    await world.send(id);
    const card = await world.asked(id);
    expect(card.options).toEqual(five);
    expect((await world.reply(id, card.id, "Deny")).status).toBe(200);
    await world.ended(id, 2);
    expect(world.logged().at(-1)).toBe(`chat approval ended conversation=${id} folder=Project reason=idle`);
  }, { extra: windows });
  // In all: a command every 0.3 seconds keeps it from being idle, and the cap ends it all the same, in the middle of a request.
  await chatting(async world => {
    world.script(Array.from({ length: 30 }, () => ({ command: "sleep 0.3" })));
    const id = await world.send();
    const first = await world.asked(id);
    expect((await world.reply(id, first.id, chat)).status).toBe(200);
    const card = await world.asked(id, first.id);
    expect(card.options).toEqual(five);
    expect((await world.reply(id, card.id, "Deny")).status).toBe(200);
    await world.ended(id, 1);
    expect(world.logged().at(-1)).toBe(`chat approval ended conversation=${id} folder=Project reason=time limit`);
    // More than one command ran under it before the cap.
    expect(world.outcomes(0).filter(outcome => outcome === 0).length).toBeGreaterThan(2);
  }, { extra: windows });
}, 300_000);

mac("CA-06b the computer's clock: set back it does not lengthen the approval, set forward (as a computer that slept) it ends it sooner, and an approval for a folder that is not the one it was given for ends", async () => {
  const state = await mkdtemp(join(tmpdir(), "ox-chat-clock-"));
  const approvals = Approvals.for(state), notes: string[] = [], scope = { key: "Project", path: "/shared/Project", name: "Project" };
  approvals.chatApprovalNote = ({ conversation, folder, ended }) => notes.push(`${conversation} ${folder} ${ended ?? "given"}`);
  const prior = { ttl: process.env.OX_TEST_CHAT_TTL_MS };
  try {
    // Set back: the time that passed on the monotonic clock still counts (here 0.3 seconds of idleness).
    process.env.OX_TEST_CHAT_TTL_MS = "300";
    approvals.giveChat(1, scope);
    expect(approvals.chatCovers(1, scope)).toBe(true);
    setSystemTime(new Date(Date.now() - 3 * 3_600_000));
    try {
      await Bun.sleep(450);
      expect(approvals.chatCovers(1, scope)).toBe(false);
    } finally { setSystemTime(); }
    expect(notes).toEqual(["1 Project given", "1 Project idle"]);
    // Set forward by three hours, with the two-hour window: ended as idle; by nine, with the eight-hour one: ended by the cap.
    delete process.env.OX_TEST_CHAT_TTL_MS;
    notes.length = 0;
    for (const [hours, reason] of [[3, "idle"], [9, "time limit"]] as const) {
      approvals.giveChat(2, scope);
      expect(approvals.chatCovers(2, scope)).toBe(true);
      setSystemTime(new Date(Date.now() + hours * 3_600_000));
      try {
        expect(approvals.chatApprovals(2, [{ id: "Project", path: scope.path, name: "Project", writable: true }])).toEqual([]);
        expect(approvals.chatCovers(2, scope)).toBe(false);
      } finally { setSystemTime(); }
      expect(notes.at(-1)).toBe(`2 Project ${reason}`);
    }
    // A command in the share as it is now: another folder under the same name, or the same folder no longer open for editing, is not the one that was approved.
    for (const now of [{ path: "/elsewhere/Project", name: "Project", writable: true }, { path: scope.path, name: "Project", writable: false }]) {
      approvals.giveChat(3, scope);
      expect(approvals.chatApprovals(3, [{ id: "Project", ...now }])).toEqual([]);
      expect(notes.at(-1)).toBe("3 Project share changed");
    }
    approvals.giveChat(3, scope);
    expect(approvals.chatCovers(3, { ...scope, path: "/elsewhere/Project" })).toBe(false);
    expect(notes.at(-1)).toBe("3 Project share changed");
    // Only 64 chats are approved at once: the one approved longest ago makes room.
    notes.length = 0;
    for (let chat = 100; chat < 165; chat++) approvals.giveChat(chat, scope);
    expect(notes.filter(note => note.endsWith(" limit"))).toEqual(["100 Project limit"]);
  } finally {
    setSystemTime();
    approvals.chatApprovalNote = undefined; approvals.endChats("test");
    if (prior.ttl === undefined) delete process.env.OX_TEST_CHAT_TTL_MS; else process.env.OX_TEST_CHAT_TTL_MS = prior.ttl;
    await rm(state, { recursive: true, force: true });
  }
}, 60_000);

test("CA-12 the card of a turn that is not the person's own (the evidence mode's follow-up) and of a page's call has four answers and is not covered by the chat's approval, while the person's own turn is not asked", async () => {
  const state = await mkdtemp(join(tmpdir(), "ox-chat-person-"));
  const keys = ["OPENOX_PERSONAL_AGENT", "OPENOX_MUSE_PARITY", "OPENOX_ASSISTANT_VOICE", "OPENOX_RICH_ANSWERS", "OPENOX_MUSE_APP_SHELL", "OPENOX_CLEAR_STATUS", "OPENOX_RUN_SIGNALS", "OPENOX_RUN_CARD",
    "OPENOX_FOLDER_ACCESS", "OPENOX_CODING_WORK", "OPENOX_APPROVE_CHAT"], prior = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = "1";
  const approvals = Approvals.for(state), scope = { key: "Project", path: "/shared/Project", name: "Project" }, asked: (string[] | undefined)[] = [];
  // The call as the approvals see it: only what they read.
  const call = (conversation: number, page?: object) => ({ name: "ox.code.run", args: { purpose: "Run it", folder: "Project", command: "true" }, conversationId: conversation, signal: new AbortController().signal, step: { purpose: "Run it" },
    requestID: crypto.randomUUID(), ...page ? { page } : {}, profile: { approvalHistory: { ready: async () => undefined, list: async () => [], record: async () => undefined }, readOutside: async () => false, markOutside: async () => {} }, update: async () => {},
    ask: async (request: { options?: string[] }) => { asked.push(request.options); return { kind: "answer" as const, text: "Deny" }; }, untimed: <T,>(work: () => Promise<T>) => work() }) as unknown as FunctionCall;
  const turn = (person: boolean, conversation = 7, page?: object) => approvals.withTask(conversation, crypto.randomUUID(), undefined,
    () => approvals.require(call(conversation, page), "ox.code.run", "ask", { chat: scope }).then(() => "ran", () => "asked"), undefined, true, undefined, person);
  try {
    approvals.giveChat(7, scope);
    expect(await turn(true)).toBe("ran");
    expect(asked).toEqual([]);
    expect(await turn(false)).toBe("asked");
    expect(asked).toEqual([["Approve", "Approve for this task", "Always approve", "Deny"]]);
    asked.length = 0;
    expect(await turn(true, 7, { path: "page.html" })).toBe("asked");
    expect(asked).toEqual([undefined]);
    // A conversation number below zero is a page's, as the approvals' own records say.
    asked.length = 0;
    approvals.giveChat(-1, scope);
    expect(await turn(true, -1)).toBe("asked");
    expect(asked).toEqual([["Approve", "Approve for this task", "Always approve", "Deny"]]);
  } finally {
    approvals.endChats("test");
    keys.forEach((key, index) => { if (prior[index] === undefined) delete process.env[key]; else process.env[key] = prior[index]; });
    await rm(state, { recursive: true, force: true });
  }
}, 60_000);

mac("CA-07 the share taken away, another folder shared under its name, and a share no longer open for editing each end it", async () => {
  await chatting(async world => {
    const share = (path: string, access = "readWrite") => world.f.api("/api/folders", "POST", { path, access });
    let count = 1;
    const id = await approvedChat(world);
    // The share taken away, and another folder shared under the same name: the folder is not the one that was approved.
    expect((await world.f.api("/api/folders/Project", "DELETE")).status).toBe(200);
    expect((await share("~/Alt/Project")).status).toBe(201);
    world.script([{ command: "pwd" }]);
    await world.send(id);
    const replaced = await world.asked(id);
    expect(replaced.options).toEqual(five);
    expect((await world.reply(id, replaced.id, "Approve")).status).toBe(200);
    await world.ended(id, ++count);
    expect(world.logged().at(-1)).toBe(`chat approval ended conversation=${id} folder=Project reason=share changed`);
    // The first folder shared again: approved again for the chat, and then taken away and shared again as it was: asks.
    expect((await world.f.api("/api/folders/Project", "DELETE")).status).toBe(200);
    expect((await share("~/Project")).status).toBe(201);
    world.script([{ command: "echo back" }]);
    await world.send(id);
    const back = await world.asked(id);
    expect(back.options).toEqual(five);
    expect((await world.reply(id, back.id, chat)).status).toBe(200);
    await world.unasked(id, ++count);
    expect((await world.f.api("/api/folders/Project", "DELETE")).status).toBe(200);
    expect((await share("~/Project")).status).toBe(201);
    world.script([{ command: "echo again" }]);
    await world.send(id);
    const again = await world.asked(id);
    expect(again.options).toEqual(five);
    expect((await world.reply(id, again.id, chat)).status).toBe(200);
    await world.unasked(id, ++count);
    // The share no longer open for editing: commands are refused there as before, with no card, and the approval is gone when it opens again.
    expect((await share("~/Project", "readOnly")).status).toBe(200);
    world.script([{ command: "echo nope" }]);
    await world.send(id);
    await world.unasked(id, ++count);
    expect(world.outcomes(count - 1)).toEqual(["permission_denied"]);
    expect((await share("~/Project")).status).toBe(200);
    world.script([{ command: "echo reopened" }]);
    await world.send(id);
    expect((await world.asked(id)).options).toEqual(five);
  });
}, 300_000);

mac("CA-08 the history records the answer as approved and each command it lets through as allowed by the rule, scope task and labelled for the chat, and keeps its shape; a task approval and a chat approval in one request both record", async () => {
  await chatting(async world => {
    const id = await approvedChat(world);
    world.script([{ command: "echo two" }, { command: "echo three" }]);
    await world.send(id);
    await world.unasked(id, 2);
    const base = "Run a command in a shared folder", label = `${base} · this chat`;
    expect((await world.history()).map(row => [row.decision, row.scope, row.label])).toEqual([["approved", "task", label], ["allowedByPolicy", "task", label], ["allowedByPolicy", "task", label]]);
    // Both in one request: the chat's covers Project; Other asks and is approved for the task, which then covers both folders (the task's own words).
    world.script([{ command: "echo four" }, { folder: "Other", command: "echo five" }, { command: "echo six" }, { folder: "Other", command: "echo seven" }]);
    await world.send(id);
    const other = await world.asked(id);
    expect(other.options).toEqual(five);
    expect((await world.reply(id, other.id, "Approve for this task")).status).toBe(200);
    await world.unasked(id, 3);
    expect(world.outcomes(2)).toEqual([0, 0, 0, 0]);
    const rows = await world.history();
    expect(rows.slice(3).map(row => [row.decision, row.scope, row.label])).toEqual([["allowedByPolicy", "task", label], ["approved", "task", base],
      ["allowedByPolicy", "task", base], ["allowedByPolicy", "task", base]]);
    // The document keeps its shape: it is read, and checked, as an older Host reads it, and every record is made of the same fields with values from the same closed lists.
    const all = await world.f.host.profile.approvalHistory.list();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of all) {
      expect(Object.keys(row).sort()).toEqual(["action", "conversationId", "decision", "id", "label", "origin", "recordedAt", "scope", "source"]);
      expect(["action", "source", "default", "fallback", "once", "task"]).toContain(row.scope);
      expect(["approved", "alwaysApproved", "allowedByPolicy", "denied", "cancelled", "blockedByPolicy"]).toContain(row.decision);
    }
  });
}, 300_000);

mac("CA-09 a device without the Host may answer the command's card with Approve, Approve for this task and Deny, and never with Approve for this chat", async () => {
  // The closed list the Host checks an answer given without it against.
  expect(offlineAnswers).toEqual(["Approve", "Approve once", "Approve for this task", "Deny", "Cancel"]);
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect(card.options).toEqual(five);
    // The card as the chat shows it says which of its answers a device may give without the Host.
    const shown = (await world.f.json<any>(`/api/conversations/${id}`)).blocks.filter((block: any) => block.kind.type === "confirm").at(-1);
    expect(shown.kind.offline).toEqual(["Approve", "Approve for this task", "Deny"]);
    expect((await world.reply(id, card.id, "Approve")).status).toBe(200);
    await world.ended(id, 1);
  }, { extra: { OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1" } });
}, 120_000);

mac("CA-10 the commands route lists the approved folder, when it was given and when it would lapse; Ask again ends it, for one folder or all, and says what it ended; the relay refuses both", async () => {
  expect(relayDecision("GET", "/api/conversations/5/commands", false)).toBe(403);
  expect(relayDecision("DELETE", "/api/conversations/5/commands/approval", false)).toBe(403);
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect((await world.reply(id, card.id, "Approve")).status).toBe(200);
    await world.ended(id, 1);
    expect((await world.commands(id)).approved).toEqual([]);
    world.script([{ command: "echo two" }, { folder: "Other", command: "echo three" }]);
    await world.send(id);
    const second = await world.asked(id);
    expect((await world.reply(id, second.id, chat)).status).toBe(200);
    const third = await world.asked(id, second.id);
    expect((await world.reply(id, third.id, chat)).status).toBe(200);
    await world.unasked(id, 2);
    const view = await world.commands(id);
    expect(view.approved!.map(item => [item.folder, item.name])).toEqual([["Project", "Project"], ["Other", "Other"]]);
    for (const item of view.approved!) {
      expect(item.given).toBeLessThanOrEqual(Date.now());
      expect(Date.now() - item.given).toBeLessThan(120_000);
      // Two hours without a command is the sooner end.
      expect(item.lapses - Date.now()).toBeGreaterThan(115 * 60_000);
      expect(item.lapses - Date.now()).toBeLessThanOrEqual(120 * 60_000);
    }
    // One folder only; a folder that is not approved ends nothing.
    expect(await (await world.f.api(`/api/conversations/${id}/commands/approval?folder=Nowhere`, "DELETE")).json()).toEqual({ ended: 0 });
    expect(await (await world.f.api(`/api/conversations/${id}/commands/approval?folder=Other`, "DELETE")).json()).toEqual({ ended: 1 });
    expect((await world.commands(id)).approved!.map(item => item.folder)).toEqual(["Project"]);
    expect(await (await world.f.api(`/api/conversations/${id}/commands/approval`, "DELETE")).json()).toEqual({ ended: 1 });
    expect((await world.commands(id)).approved).toEqual([]);
    expect(await (await world.f.api(`/api/conversations/${id}/commands/approval`, "DELETE")).json()).toEqual({ ended: 0 });
    expect((await world.f.api("/api/conversations/99999/commands/approval", "DELETE")).status).toBe(404);
    // A folder whose name is not its id (the id is the name made safe for a path): the approval is kept by the id, and the page is told both.
    expect((await world.f.api("/api/folders", "POST", { path: "~/My Project", access: "readWrite" })).status).toBe(201);
    world.script([{ folder: "My-Project", command: "echo spaced" }, { folder: "My-Project", command: "echo again" }]);
    await world.send(id);
    const spaced = await world.asked(id);
    expect(spaced.prompt).toContain("This runs in My Project");
    expect((await world.reply(id, spaced.id, chat)).status).toBe(200);
    await world.unasked(id, 3);
    expect((await world.commands(id)).approved!.map(item => [item.folder, item.name])).toEqual([["My-Project", "My Project"]]);
    expect(await (await world.f.api(`/api/conversations/${id}/commands/approval?folder=My-Project`, "DELETE")).json()).toEqual({ ended: 1 });
    // The other methods are not there.
    expect((await world.f.api(`/api/conversations/${id}/commands/approval`, "POST")).status).toBeGreaterThanOrEqual(400);
  });
}, 300_000);

/** As the relay's listener hands a request to the Host: the answer to the card goes to the same route, with the channel it came by recorded. */
async function throughRelay(world: World, id: number, promptId: string) {
  const { token } = await world.f.host.devices.add("Relay phone", "cli");
  return (answer: unknown) => {
    const request = new Request(`${world.f.origin}/api/conversations/${id}/respond`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: world.f.origin },
      body: JSON.stringify({ promptId, answer }) });
    requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    return handleAPI(world.f.host, request, new URL(request.url));
  };
}

mac("CA-13 the fifth answer is refused when it comes through the relay, the card goes on waiting, nothing is remembered, and the other answers are taken as before; with the gate off it is no different from any answer not offered", async () => {
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    const through = await throughRelay(world, id, card.id);
    const refused = await through(chat);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("can't be given from this connection");
    // Nothing was answered: the card waits, and the chat is not marked as relay work (the person's answer at home would still run the command).
    expect((await world.f.json<any>(`/api/conversations/${id}`)).pendingPrompt?.id).toBe(card.id);
    expect(world.f.host.relayChats.has(id)).toBe(false);
    expect((await world.commands(id)).approved).toEqual([]);
    // Approve, through the relay, is taken as it always was (the chat is relay work, so its command is refused), and remembers nothing.
    expect((await through("Approve")).status).toBe(200);
    expect(world.f.host.relayChats.has(id)).toBe(true);
    await world.ended(id, 1);
    expect(world.outcomes(0)).toEqual(["unavailable"]);
    expect((await world.commands(id)).approved).toEqual([]);
  });
  // The gate off: the answer is not special, and is refused as any answer the card did not offer.
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    const refused = await (await throughRelay(world, id, card.id))(chat);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Answer with one of");
    expect((await world.reply(id, card.id, "Deny")).status).toBe(200);
    await world.ended(id, 1);
  }, { extra: { OPENOX_APPROVE_CHAT: "0" } });
}, 120_000);

/** Decision 0119: through the relay no answer writes a permission, and what is compared is what the card reads. */
mac("AA-01 Always approve is refused when it comes through the relay, with the gate off and on: the card goes on waiting, the chat is not marked as relay work, no rule is written; Deny through the relay is taken as before", async () => {
  for (const gate of ["0", "1"]) {
    await chatting(async world => {
      world.script([{ command: "echo one" }]);
      const id = await world.send();
      const card = await world.asked(id);
      expect(card.options).toEqual(gate === "1" ? five : four);
      const through = await throughRelay(world, id, card.id);
      const refused = await through(always);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain("can't be given from this connection");
      // Nothing was answered: the card waits, the chat is not relay work, and no rule was written.
      expect((await world.f.json<any>(`/api/conversations/${id}`)).pendingPrompt?.id).toBe(card.id);
      expect(world.f.host.relayChats.has(id)).toBe(false);
      expect(await rule(world)).toBeNull();
      // Deny, through the relay, is taken as it always was.
      expect((await through("Deny")).status).toBe(200);
      await world.ended(id, 1);
      expect(world.outcomes(0)).toEqual(["permission_denied"]);
      expect(await rule(world)).toBeNull();
    }, { extra: { OPENOX_APPROVE_CHAT: gate } });
  }
}, 240_000);

mac("AA-02 the spellings that the route and the card read as the same answer are refused through the relay too: with a space or a line break around it, as a list, as a list in a list, for Always approve and for Approve for this chat", async () => {
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    const through = await throughRelay(world, id, card.id);
    const spellings = (text: string) => [` ${text}`, `${text} `, `${text}\n`, `\t${text}\r\n`, `\u00a0${text}\u2003`, `\ufeff${text}`, `${text}\u2028`, [text], [[text]], [` ${text}\n`]];
    for (const text of [always, chat]) {
      for (const spelled of spellings(text)) {
        const refused = await through(spelled);
        expect([JSON.stringify(spelled), refused.status]).toEqual([JSON.stringify(spelled), 403]);
        expect(await refused.text()).toContain("can't be given from this connection");
      }
    }
    expect((await world.f.json<any>(`/api/conversations/${id}`)).pendingPrompt?.id).toBe(card.id);
    expect(world.f.host.relayChats.has(id)).toBe(false);
    expect((await world.commands(id)).approved).toEqual([]);
    expect(await rule(world)).toBeNull();
    // The card still takes an answer at home.
    expect((await world.reply(id, card.id, "Deny")).status).toBe(200);
    await world.ended(id, 1);
  });
}, 180_000);

mac("AA-03 at the computer Always approve still writes the rule: the command runs, and a command in another chat asks no card", async () => {
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect((await world.reply(id, card.id, always)).status).toBe(200);
    await world.ended(id, 1);
    expect(world.outcomes(0)).toEqual([0]);
    expect(await rule(world)).toBe("allow");
    world.script([{ command: "echo two" }]);
    const other = await world.send();
    await world.unasked(other, 2);
    expect(world.outcomes(1)).toEqual([0]);
  });
}, 120_000);

/** A page of a chat, and a paired device's calls of it: through the relay, or not, as at the computer. */
async function pageCalls(world: World) {
  const { f } = world;
  const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
  const page = `conversations/${id}/panel.html`;
  expect((await f.api(`/api/files/content?path=${encodeURIComponent(page)}&overwrite=1`, "PUT", "<p>Panel</p>")).status).toBe(201);
  const { token } = await f.host.devices.add("Relay phone", "cli");
  const canvas = (action: "call" | "answer", body: object, relayed: boolean) => {
    const request = new Request(`${f.origin}/api/canvas/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: f.origin }, body: JSON.stringify(body) });
    if (relayed) requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    return handleAPI(f.host, request, new URL(request.url));
  };
  const last = async (response: Response) => { expect(response.status).toBe(200); return JSON.parse((await response.text()).trim().split("\n").at(-1)!); };
  return { page, canvas, last };
}

/** A page's own approval card (the canvas route) is a second way to answer "Always approve", and the relay serves it: it is refused there as a chat's is. */
mac("AA-04 a page's approval card is answered through the relay as a chat's is: Always approve is refused, the card goes on waiting and no rule is written; Approve is taken; at the computer Always approve still writes the rule", async () => {
  await chatting(async world => {
    expect((await world.f.api("/api/permissions", "PUT", { scope: "default", policy: "ask" })).status).toBe(200);
    const { page, canvas, last } = await pageCalls(world);
    const session = crypto.randomUUID();
    const ask = async () => (await last(await canvas("call", { session, path: page, function: "ox.service.list", arguments: { purpose: "Show services" } }, true))).interaction;
    const card = await ask();
    expect(card.options).toEqual(["Approve", "Always approve", "Deny"]);
    const refused = await canvas("answer", { session, interaction: card.id, answer: always }, true);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("can't be given from this connection");
    // The card is still the one the page waits on: Approve, through the relay, is taken as it always was, and no rule is written.
    expect((await last(await canvas("answer", { session, interaction: card.id, answer: "Approve" }, true))).ok).toBe(true);
    expect(await rule(world, "ox.service.list")).toBeNull();
    // The next call asks again, and at the computer Always approve writes the rule.
    const again = await ask();
    expect(again.options).toEqual(["Approve", "Always approve", "Deny"]);
    expect((await last(await canvas("answer", { session, interaction: again.id, answer: always }, false))).ok).toBe(true);
    expect(await rule(world, "ox.service.list")).toBe("allow");
    const next = await last(await canvas("call", { session, path: page, function: "ox.service.list", arguments: { purpose: "Show services again" } }, true));
    expect(next.ok).toBe(true);
    expect(next.interaction).toBeUndefined();
  });
}, 120_000);

/** The services are not served through the relay (they give the Host new reach), and a page's call that adds, changes or removes one is the same thing by another route. */
mac("AA-05 a page's call that saves, changes or removes a service is refused through the relay and saves nothing; the reads are served there, and at the computer the same call is served", async () => {
  await chatting(async world => {
    const { page, canvas, last } = await pageCalls(world);
    const saved = () => world.f.host.logs.snapshot().filter(row => row.category === "services" && row.message.startsWith("mcp saved")).length;
    const writes: [string, object][] = [
      ["ox.service.create", { purpose: "Add", kind: "mcp", endpoint: "https://mcp.example.test/mcp", name: "Probe" }],
      ["ox.service.update", { purpose: "Change", domain: "mcp.example.test", name: "Other" }],
      ["ox.service.delete", { purpose: "Remove", domain: "mcp.example.test" }],
    ];
    for (const [name, args] of writes) {
      const refused = await canvas("call", { session: crypto.randomUUID(), path: page, function: name, arguments: args }, true);
      expect([name, refused.status]).toEqual([name, 403]);
      expect(await refused.text()).toContain("can't be done from this connection");
    }
    expect(saved()).toBe(0);
    // A read is served through the relay as it always was; the same write at the computer is served too.
    expect((await last(await canvas("call", { session: crypto.randomUUID(), path: page, function: "ox.service.list", arguments: { purpose: "Show services" } }, true))).ok).toBe(true);
    await canvas("call", { session: crypto.randomUUID(), path: page, function: "ox.service.create", arguments: writes[0]![1] }, false).then(response => response.text());
    expect(saved()).toBe(1);
  });
}, 120_000);

/** The refusal of a relayed answer reads the body itself, so that an answer that is too large is refused at once, as it is at home. */
mac("AA-06 an answer that is too large and arrives in chunks through the relay is refused at once (413) and the chat is not marked as relay work", async () => {
  await chatting(async world => {
    const id = (await world.f.json<any>("/api/conversations", "POST", {})).id as number;
    const { token } = await world.f.host.devices.add("Relay phone", "cli");
    // Three chunks of half a megabyte, and the connection is left open: the stream is never closed.
    const chunks = new ReadableStream<Uint8Array>({ start(controller) { for (let n = 0; n < 3; n++) controller.enqueue(new Uint8Array(512 * 1024)); } });
    const request = new Request(`${world.f.origin}/api/conversations/${id}/respond`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", origin: world.f.origin }, body: chunks, duplex: "half" } as RequestInit);
    requestChannels.set(request, { hostname: "relay.test", client: "203.0.113.5" });
    const outcome = await Promise.race([handleAPI(world.f.host, request, new URL(request.url)).then(response => response.status), Bun.sleep(5_000).then(() => "stuck")]);
    expect(outcome).toBe(413);
    expect(world.f.host.relayChats.has(id)).toBe(false);
  });
}, 60_000);

/** Decision 0120 (SR-04): the approval of a request belongs to the Host's task for the chat, which a steer joins and does not replace. */
mac("SR-04 a steer sent to the run while its card waits joins that run: the approval given for the task still covers the next command, which runs at the run's next step with no second card", async () => {
  await chatting(async world => {
    world.script([{ command: "echo one" }]);
    world.script([{ command: "echo two" }]);
    const id = await world.send();
    const card = await world.asked(id);
    expect(card.options).toContain("Approve for this task");
    // Sent to the run while the card waits: the first command is not run yet, so the steer is read after the step that ends with it.
    expect((await world.f.api(`/api/conversations/${id}/messages`, "POST", { text: "and then echo two", queue: crypto.randomUUID(), steer: true })).status).toBe(202);
    expect((await world.f.json<any>(`/api/conversations/${id}`)).queued.map((item: any) => item.steer)).toEqual([true]);
    expect((await world.reply(id, card.id, "Approve for this task")).ok).toBe(true);
    // Both steps ran, and nothing asked a second time (`unasked` fails the case if a card came up).
    await world.unasked(id, 1);
    const log = await world.commands(id);
    expect(log.commands).toHaveLength(2);
    expect(world.outcomes(0)).toEqual([0]);
    const shown = await world.f.json<any>(`/api/conversations/${id}`);
    expect(shown.queued).toEqual([]);
    expect((shown.blocks as any[]).filter(block => block.kind.type === "userText").map(block => block.kind.text)).toEqual(["go", "and then echo two"]);
  }, { extra: { OPENOX_STEER_RUN: "1" } });
}, 300_000);

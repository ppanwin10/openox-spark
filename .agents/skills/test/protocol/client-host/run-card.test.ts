import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";
import { CommandLog } from "../../../../../apps/linux/src/command-log";

/** Decision 0103 (OPENOX_RUN_CARD, needs OPENOX_CODING_WORK and OPENOX_RUN_SIGNALS): what the agent's commands are doing, kept in memory for the Run card. Real commands in the real sandbox, a scripted model. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const mac = process.platform === "darwin" ? test : test.skip;

type Card = { id: string; prompt: string; options: string[]; detail: string };
type Entry = { id: string; purpose: string; folder: string; inside?: string; command: string; state: string; askedAt: number; startedAt?: number; lastOutputAt?: number; endedAt?: number;
  exitCode?: number | null; durationMs?: number; output: string; cut: boolean };
type Commands = { commands: Entry[]; running: boolean; endedAt: number | null; now: number };
type World = { f: Fixture; home: string;
  /** Sends the agent's code (it fills `out`) to a new chat; `delayMs` holds the model's first reply back. */
  begin(body: string, options?: { delayMs?: number }): Promise<number>;
  /** Sends more code to a chat that exists: a second request. */
  again(id: number, body: string): Promise<void>;
  /** Answers the chat's cards (Approve) until `done`. */
  watch(id: number, done: () => boolean | Promise<boolean>): Promise<void>;
  /** The code's `out`, once the chat has finished the request after `before` results. */
  finished(id: number, before: number): Promise<any>;
  results: string[];
  /** Holds the model's last reply back, so the request goes on after its commands have ended. */
  lag(ms: number): void;
  run(body: string): Promise<{ out: any; id: number }>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void>;
  commands(id: number): Promise<Commands> };

async function coding(work: (world: World) => Promise<void>, extra: Record<string, string> = {}) {
  const home = await realpath(await mkdtemp(join("/Users/Shared", "ox-card-home-")));
  await mkdir(join(home, "Project/src"), { recursive: true });
  await writeFile(join(home, "Project/readme.txt"), "hello from the project\n");
  try {
    await fixture(async f => {
      const sources: string[] = [], delays: number[] = [], results: string[] = [];
      let lagMs = 0;
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); if (lagMs) await Bun.sleep(lagMs); return completions("DONE"); }
        const delay = delays.shift();
        if (delay) await Bun.sleep(delay);
        return callTool("execute", { purpose: "Run it", source: sources.shift()! });
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      expect((await f.api("/api/folders", "POST", { path: "~/Project", access: "readWrite" })).status).toBe(201);
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 90_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const code = (body: string) => `const out = {}; ${body}\nreturn "R:" + JSON.stringify(out) + ":R";`;
      const begin = async (body: string, options: { delayMs?: number } = {}) => {
        sources.push(code(body));
        if (options.delayMs) delays.push(options.delayMs);
        const id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        return id;
      };
      const again = async (id: number, body: string) => { sources.push(code(body)); await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go again" }); };
      const watch = (id: number, done: () => boolean | Promise<boolean>) => until(async () => {
        const view = await f.json<any>(`/api/conversations/${id}`);
        if (view.pendingPrompt) { await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: view.pendingPrompt.id, answer: "Approve" }); return false; }
        return await done();
      }, "the chat to finish");
      const finished = async (id: number, before: number) => {
        await watch(id, async () => !(await f.json<any>(`/api/conversations/${id}`)).busy && results.length > before);
        const found = /R:(.*):R/s.exec(results.at(-1)!);
        if (!found) throw new Error(`No result in: ${results.at(-1)!.slice(0, 400)}`);
        return JSON.parse(found[1]!);
      };
      const run = async (body: string) => { const before = results.length, id = await begin(body); return { out: await finished(id, before), id }; };
      const commands = (id: number) => f.json<Commands>(`/api/conversations/${id}/commands`);
      await work({ f, home, begin, again, watch, finished, results, lag: ms => { lagMs = ms; }, run, until, commands });
    }, { HOME: home, OPENOX_FOLDER_ACCESS: "1", OPENOX_CODING_WORK: "1", OPENOX_CLEAR_STATUS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_RUN_CARD: "1", ...extra }, { browser: false });
  } finally {
    await rm(home, { recursive: true, force: true });
    if (existsSync(home)) { await Bun.sleep(600); await rm(home, { recursive: true, force: true }); }
  }
}

/** One command, as the agent writes it; `r` is the runner's own result. */
const go = `const go = (command, more = {}) => ox.code.run({ purpose: "Step: " + command.slice(0, 24), folder: "Project", command, ...more }).then(value => value, error => ({ error: error.code, message: error.message }));`;
const allow = (f: Fixture) => f.api("/api/permissions", "PUT", { scope: "action", id: "ox.code.run", policy: "allow" });

mac("RN-01 with the gate off, or without the runner or without run signals, there is no route, no feature flag and no event, and the command's own result is the same", async () => {
  const results: any[] = [];
  for (const [env, runs] of [[{ OPENOX_RUN_CARD: "0" }, true], [{ OPENOX_RUN_SIGNALS: "0" }, true], [{ OPENOX_CODING_WORK: "0" }, false]] as const) {
    await coding(async ({ f, run }) => {
      const seen: string[] = [];
      f.host.subscribe(event => seen.push(event.type));
      let id: number;
      if (runs) { const done = await run(`${go} out.r = await go("echo hi; echo there 1>&2");`); id = done.id; results.push(done.out.r); }
      else id = (await f.json<any>("/api/conversations", "POST", {})).id as number;
      expect((await f.api(`/api/conversations/${id}/commands`)).status).toBe(404);
      expect((await f.json<any>("/api/settings")).features).not.toHaveProperty("runCard");
      expect(seen).not.toContain("commands");
    }, env);
  }
  await coding(async ({ f, run, commands }) => {
    const seen: string[] = [];
    f.host.subscribe(event => seen.push(event.type));
    const { id, out } = await run(`${go} out.r = await go("echo hi; echo there 1>&2");`);
    results.push(out.r);
    expect((await f.json<any>("/api/settings")).features.runCard).toBe(true);
    expect((await commands(id)).commands).toHaveLength(1);
    expect(seen).toContain("commands");
    // A chat with no command has an empty record; a chat that does not exist is not found.
    const quiet = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    expect(await commands(quiet)).toMatchObject({ commands: [], running: false, endedAt: null });
    expect((await f.api("/api/conversations/987654/commands")).status).toBe(404);
  });
  // The result the model gets is the same with the card on and off.
  expect(results).toHaveLength(3);
  expect(new Set(results.map(result => JSON.stringify([result.exitCode, result.output, result.truncated]))).size).toBe(1);
  expect(results[0]).toMatchObject({ exitCode: 0, truncated: false });
  expect(results[0].output).toBe("hi\nthere\n");
}, 240_000);

mac("RN-02 while a command runs the route lists it with what it has printed and when; at its end, its code, its time and the whole of what it printed, equal to what the model got", async () => {
  await coding(async ({ f, begin, finished, until, commands }) => {
    await allow(f);
    const id = await begin(`${go} out.r = await go("echo first; sleep 3; echo second");`);
    await until(async () => (await commands(id)).commands[0]?.output.includes("first") ?? false, "the first line");
    const mid = await commands(id);
    expect(mid).toMatchObject({ running: true, endedAt: null });
    // The Host's own clock, for a screen whose clock differs.
    expect(Math.abs(mid.now - Date.now())).toBeLessThan(5_000);
    expect(mid.commands).toHaveLength(1);
    expect(mid.commands[0]).toMatchObject({ purpose: "Step: echo first; sleep 3; ech", folder: "Project", command: "echo first; sleep 3; echo second", state: "running", cut: false });
    expect(mid.commands[0]!.inside).toBeUndefined();
    expect(mid.commands[0]!.output).toBe("first\n");
    expect(typeof mid.commands[0]!.startedAt).toBe("number");
    expect(mid.commands[0]!.lastOutputAt).toBeGreaterThanOrEqual(mid.commands[0]!.startedAt!);
    const lastBefore = mid.commands[0]!.lastOutputAt!;
    const out = await finished(id, 0);
    const done = await commands(id);
    expect(done.running).toBe(false);
    expect(typeof done.endedAt).toBe("number");
    expect(done.commands[0]).toMatchObject({ state: "done", exitCode: 0, output: "first\nsecond\n", cut: false });
    expect(done.commands[0]!.durationMs).toBeGreaterThanOrEqual(2_800);
    expect(done.commands[0]!.lastOutputAt).toBeGreaterThan(lastBefore);
    expect(out.r).toMatchObject({ exitCode: 0, output: done.commands[0]!.output, truncated: false });
    // The record is for the person's eyes: nothing of it goes to the model's next turn or the transcript beyond the runner's own result.
    expect(JSON.stringify(await f.json<any>(`/api/conversations/${id}`))).not.toContain("lastOutputAt");
  });
}, 120_000);

mac("RN-03 a command that fails, is stopped by the person or runs out of time says so, with what it had printed", async () => {
  await coding(async ({ f, run, begin, watch, until, commands }) => {
    const failed = await run(`${go} out.r = await go("echo bad 1>&2; exit 2");`);
    expect((await commands(failed.id)).commands[0]).toMatchObject({ state: "failed", exitCode: 2, output: "bad\n" });
    const timed = await run(`${go} out.r = await go("echo started; sleep 20", { timeoutSeconds: 1 });`);
    expect(timed.out.r).toMatchObject({ timedOut: true });
    expect((await commands(timed.id)).commands[0]).toMatchObject({ state: "timedOut", output: "started\n" });
    expect((await commands(timed.id)).commands[0]!.durationMs).toBeLessThan(8_000);
    // The person's Stop is the chat's own: it ends the command, and the card then says it was stopped.
    const id = await begin(`${go} out.r = await go("echo going; sleep 60", { timeoutSeconds: 600 });`);
    await watch(id, async () => (await commands(id)).commands[0]?.output.includes("going") === true);
    expect((await commands(id)).running).toBe(true);
    await f.json(`/api/conversations/${id}/stop`, "POST", {});
    await until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy, "the chat to be free");
    // The command's last moments (the runner gives it a moment to end) can come after the chat is free.
    await until(async () => (await commands(id)).commands[0]?.state === "stopped", "the card to say it was stopped");
    const stopped = await commands(id);
    expect(stopped.commands[0]).toMatchObject({ state: "stopped", output: "going\n" });
    expect(stopped.running).toBe(false);
  });
}, 180_000);

mac("RN-04 several commands in one request keep their order and name their folders; the next request's first command replaces them", async () => {
  await coding(async ({ f, home, again, finished, results, run, commands }) => {
    await mkdir(join(home, "Project/src/deep"), { recursive: true });
    await allow(f);
    const { id } = await run(`${go} out.a = await go("echo one"); out.b = await go("pwd", { cwd: "src/deep" }); out.c = await go("echo three");`);
    const first = await commands(id);
    expect(first.commands.map(command => command.command)).toEqual(["echo one", "pwd", "echo three"]);
    expect(first.commands.map(command => command.inside)).toEqual([undefined, "src/deep", undefined]);
    expect(first.commands.map(command => command.state)).toEqual(["done", "done", "done"]);
    expect(first.commands[1]!.output).toContain("Project/src/deep");
    expect(first.commands.map(command => command.id)).toEqual([...new Set(first.commands.map(command => command.id))]);
    const before = results.length;
    await again(id, `${go} out.d = await go("echo four");`);
    await finished(id, before);
    const second = await commands(id);
    expect(second.commands.map(command => command.command)).toEqual(["echo four"]);
  });
}, 240_000);

mac("RN-05 bounds: twenty commands a request, 32 KB of output kept from its end, control characters dropped, five chats", async () => {
  await coding(async ({ f, again, finished, results, run, commands }) => {
    await allow(f);
    const many = await run(`${go} for (let i = 1; i <= 22; i++) await go("echo n" + i);`);
    const kept = (await commands(many.id)).commands;
    expect(kept).toHaveLength(20);
    expect([kept[0]!.output, kept.at(-1)!.output]).toEqual(["n3\n", "n22\n"]);
    const big = await run(`${go} out.r = await go("yes 0123456789abcdef | head -n 6000; echo last", { timeoutSeconds: 30 });`);
    const tail = (await commands(big.id)).commands[0]!;
    expect(tail.cut).toBe(true);
    expect(tail.output.length).toBeLessThanOrEqual(32 * 1024);
    expect(tail.output.length).toBeGreaterThan(30 * 1024);
    expect(tail.output.startsWith("0123456789abcdef\n")).toBe(true);
    expect(tail.output.endsWith("last\n")).toBe(true);
    const rough = await run(`${go} out.r = await go("printf 'a\\\\001b\\\\033c\\\\tx\\\\n'");`);
    expect((await commands(rough.id)).commands[0]!.output).toBe("abc\tx\n");
    // Five chats at most: the one used least recently goes first, and a chat used again stays.
    const chats = [many.id, big.id, rough.id];
    for (const word of ["four", "five"]) chats.push((await run(`${go} await go("echo ${word}");`)).id);
    const before = results.length;
    await again(chats[0]!, `${go} await go("echo touched");`);
    await finished(chats[0]!, before);
    chats.push((await run(`${go} await go("echo six");`)).id);
    const present = await Promise.all(chats.map(async id => (await commands(id)).commands.length > 0));
    expect(present).toEqual([true, false, true, true, true, true]);
  });
}, 400_000);

mac("RN-06 what a command prints is told to the screens at most once a second, and each change of its state (asked, started, ended) at once; no command shows as waiting for a place while one is free", async () => {
  await coding(async ({ f, run, commands }) => {
    const heard: { at: number; chat: number; state: string }[] = [];
    f.host.subscribe(event => {
      if (event.type !== "commands") return;
      const chat = (event as { conversationId: number }).conversationId;
      heard.push({ at: Date.now(), chat, state: f.host.commands!.list(chat).commands.at(-1)?.state ?? "none" });
    });
    const { id } = await run(`${go} out.r = await go("i=0; while [ $i -lt 150 ]; do i=$((i+1)); echo line$i; sleep 0.02; done", { timeoutSeconds: 30 });`);
    const record = (await commands(id)).commands[0]!;
    expect(new Set(heard.map(item => item.chat))).toEqual(new Set([id]));
    // The states are told as they come: the card, then running, then the end; "queued" is only for a command that really waits for a place.
    expect(heard.map(item => item.state).filter((state, index, all) => state !== all[index - 1])).toEqual(["waiting", "running", "done"]);
    expect(heard.find(item => item.state === "running")!.at - record.startedAt!).toBeLessThan(400);
    expect(heard.find(item => item.state === "done")!.at - record.endedAt!).toBeLessThan(400);
    // While it prints, a telling comes at most once a second.
    const printing = heard.filter(item => item.at > record.startedAt! + 150 && item.at < record.endedAt! - 150);
    expect(printing.length).toBeGreaterThanOrEqual(2);
    expect(printing.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < printing.length; i++) expect(printing[i]!.at - printing[i - 1]!.at).toBeGreaterThanOrEqual(850);
    // The last change has been told: nothing more comes by itself.
    await Bun.sleep(1_200);
    const last = heard.length;
    await Bun.sleep(1_200);
    expect(heard.length).toBe(last);
  });
}, 120_000);

mac("RN-07 the record goes with its chat and with the Host, and a chat that came through the relay has none", async () => {
  await coding(async ({ f, begin, finished, results, run, commands }) => {
    const { id } = await run(`${go} out.r = await go("echo hello");`);
    expect(f.host.commands!.has(id)).toBe(true);
    expect((await f.api(`/api/conversations/${id}`, "DELETE")).status).toBeLessThan(300);
    expect(f.host.commands!.has(id)).toBe(false);
    expect((await f.api(`/api/conversations/${id}/commands`)).status).toBe(404);
    // A chat that came through the relay can't run commands and is not asked, so no command was ever recorded for it.
    const before = results.length;
    const relayed = await begin(`${go} out.r = await go("echo relay");`, { delayMs: 600 });
    f.host.relayChats.add(relayed);
    expect((await finished(relayed, before)).r).toMatchObject({ error: "unavailable" });
    expect(await commands(relayed)).toMatchObject({ commands: [], running: false, endedAt: null });
    // Nothing is written to disk: a Host that starts again has no commands for a chat that had them.
    const kept = (await run(`${go} out.r = await go("echo again");`)).id;
    expect((await commands(kept)).commands).toHaveLength(1);
    await f.restart();
    expect(await commands(kept)).toMatchObject({ commands: [], running: false, endedAt: null });
    // Data controls › Reset takes all of them with the chats (the last step: a Reset changes the content epoch the requests that follow must name).
    const last = (await run(`${go} out.r = await go("echo once more");`)).id;
    expect((await commands(last)).commands).toHaveLength(1);
    expect(f.host.commands!.size).toBeGreaterThan(0);
    const prepared = await f.json<any>("/api/data-controls/resets", "POST", { requestId: crypto.randomUUID() });
    const confirmed = await f.api(`/api/data-controls/resets/${prepared.requestId}/confirm`, "POST",
      { confirmationId: prepared.confirmationId, inventory: prepared.inventory, profileId: prepared.profileId, epoch: prepared.epoch, confirm: true, phrase: "RESET" });
    expect(confirmed.status).toBe(200);
    expect(f.host.commands!.size).toBe(0);
  });
}, 180_000);

mac("RN-08 a command that waits for the person's card is not running, and one that waits for a free place says so", async () => {
  await coding(async ({ f, begin, finished, until, commands }) => {
    const id = await begin(`${go} out.r = await go("echo ok; sleep 1");`);
    await until(async () => !!(await f.json<any>(`/api/conversations/${id}`)).pendingPrompt, "the card");
    await Bun.sleep(1_500);
    const waiting = await commands(id);
    expect(waiting.running).toBe(false);
    expect(waiting.commands).toHaveLength(1);
    expect(waiting.commands[0]).toMatchObject({ state: "waiting", output: "" });
    expect(waiting.commands[0]!.startedAt).toBeUndefined();
    expect(waiting.commands[0]!.lastOutputAt).toBeUndefined();
    const prompt = (await f.json<any>(`/api/conversations/${id}`)).pendingPrompt;
    await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: prompt.id, answer: "Approve" });
    await finished(id, 0);
    expect((await commands(id)).commands[0]).toMatchObject({ state: "done", exitCode: 0 });
    // A card the person denies is not a command that ran: nothing is left.
    const denied = await begin(`${go} out.r = await go("echo no");`);
    await until(async () => !!(await f.json<any>(`/api/conversations/${denied}`)).pendingPrompt, "the second card");
    const second = (await f.json<any>(`/api/conversations/${denied}`)).pendingPrompt;
    await f.json(`/api/conversations/${denied}/respond`, "POST", { promptId: second.id, answer: "Deny" });
    await finished(denied, 1);
    expect((await commands(denied)).commands).toEqual([]);
    // Two places for commands in the Host: the third waits for one, and its record says that and not "waiting for you".
    await allow(f);
    const holders = [await begin(`${go} out.r = await go("sleep 5", { timeoutSeconds: 30 });`), await begin(`${go} out.r = await go("sleep 5", { timeoutSeconds: 30 });`)];
    await until(async () => (await Promise.all(holders.map(chat => commands(chat)))).every(view => view.commands[0]?.state === "running"), "both places taken");
    const third = await begin(`${go} out.r = await go("echo late");`);
    await until(async () => (await commands(third)).commands[0]?.state === "queued", "the third to queue");
    expect((await commands(third)).running).toBe(true);
    expect((await commands(third)).commands[0]!.startedAt).toBeUndefined();
    await until(async () => (await commands(third)).commands[0]?.state === "done", "the third to run", 60_000);
  });
}, 300_000);

mac("RN-09 each chat has its own commands, also when two run at once", async () => {
  await coding(async ({ f, begin, finished, until, commands }) => {
    await allow(f);
    const one = await begin(`${go} out.r = await go("echo alpha; sleep 3; echo alpha-end");`);
    const two = await begin(`${go} out.r = await go("echo beta; sleep 3; echo beta-end");`);
    await until(async () => (await commands(one)).commands[0]?.output.includes("alpha") === true && (await commands(two)).commands[0]?.output.includes("beta") === true, "both to print");
    const [a, b] = [await commands(one), await commands(two)];
    expect([a.commands.length, b.commands.length]).toEqual([1, 1]);
    expect([a.commands[0]!.output, b.commands[0]!.output]).toEqual(["alpha\n", "beta\n"]);
    await finished(one, 0);
    await finished(two, 1);
    expect((await commands(one)).commands[0]!.output).toBe("alpha\nalpha-end\n");
    expect((await commands(two)).commands[0]!.output).toBe("beta\nbeta-end\n");
    expect(f.host.commands!.size).toBe(2);
  });
}, 180_000);

mac("RN-10 the request's end is told: not while it works, and after it", async () => {
  await coding(async ({ f, begin, until, commands, finished, lag }) => {
    await allow(f);
    lag(2_500);
    const id = await begin(`${go} out.r = await go("echo quick");`);
    await until(async () => (await commands(id)).commands[0]?.state === "done", "the command to end");
    // The command has ended but the request still works (the model's last reply is held back): no end is told.
    expect((await commands(id)).endedAt).toBeNull();
    await finished(id, 0);
    await until(async () => (await commands(id)).endedAt !== null, "the request's end");
    const view = await commands(id);
    expect(view.endedAt).toBeGreaterThan(view.commands[0]!.endedAt!);
  });
}, 120_000);

test("RN-11 the log's own rules: a chat with a live command is not let go, a replaced request can't write into the new one, a request's end stops what still looks live, a command that never ran leaves nothing and its screens are told, a change of state is told at once and what a command prints once a second", async () => {
  const told: { chat: number; shown: number }[] = [];
  let at = 1_000_000;
  const log: CommandLog = new CommandLog(chat => told.push({ chat, shown: log.list(chat).commands.length }), () => at);
  const timesFor = (chat: number) => told.filter(item => item.chat === chat).length;
  const ask = (chat: number, request = "r", command = "x") => log.ask(chat, request, { purpose: "p", folder: "F", command } as Parameters<typeof log.ask>[2]);
  const end = { exitCode: 0, durationMs: 1, output: "", truncated: false };
  // Five chats at most, but one with a command waiting, queued or running is not the one let go.
  ask(1);
  const queued = ask(2); queued.queued();
  const running = ask(3); running.started();
  for (const chat of [4, 5, 6, 7]) { const handle = ask(chat); handle.started(); handle.ended(end); }
  expect([1, 2, 3, 6, 7].map(chat => log.has(chat))).toEqual([true, true, true, true, true]);
  expect([4, 5].map(chat => log.has(chat))).toEqual([false, false]);
  expect(log.size).toBe(5);
  // A command of a request that was replaced can't write into the new request's list.
  const old = ask(10, "r1"); old.started();
  const fresh = ask(10, "r2"); fresh.started();
  old.output(Buffer.from("late"));
  old.ended(end);
  expect(log.list(10).commands).toHaveLength(1);
  expect(log.list(10).commands[0]).toMatchObject({ state: "running", output: "" });
  // The end of the request that is not the latest ends nothing; the latest's end stops what still looks live.
  log.requestEnded(10, "r1");
  expect(log.list(10).endedAt).toBeNull();
  log.requestEnded(10, "r2");
  expect(log.list(10)).toMatchObject({ endedAt: at, running: false, commands: [{ state: "stopped" }] });
  // A command that never ran (the card was denied, the start refused) leaves nothing, and its screens are told that, with nothing left to show; one that ended stays.
  ask(12).dropped();
  expect(log.has(12)).toBe(false);
  expect(told.filter(item => item.chat === 12).map(item => item.shown)).toEqual([1, 0]);
  const finished = ask(13); finished.started(); finished.ended(end); finished.dropped();
  expect(log.list(13).commands).toHaveLength(1);
  // A change of state is told at once, however soon after the last; what a command prints is told once, and again when the second is over.
  const burst = ask(20); burst.started();
  expect(timesFor(20)).toBe(2);
  for (let i = 0; i < 20; i++) burst.output(Buffer.from(`line ${i}\n`));
  expect(timesFor(20)).toBe(2);
  await Bun.sleep(1_300);
  expect(timesFor(20)).toBe(3);
  burst.ended(end);
  expect(timesFor(20)).toBe(4);
  await Bun.sleep(1_300);
  expect(timesFor(20)).toBe(4);
  // A second that is over (by the clock) while a telling still waits for it: that change is the telling, and the one that waited is not told again.
  const edge = ask(40); edge.started();
  expect(timesFor(40)).toBe(2);
  edge.output(Buffer.from("a\n"));
  at += 1_000;
  edge.output(Buffer.from("b\n"));
  expect(timesFor(40)).toBe(3);
  await Bun.sleep(1_300);
  expect(timesFor(40)).toBe(3);
  // How a command ended is how the card says it: stopped, timed out, done or failed (the exit code decides last).
  const states = [{ stopped: true, exitCode: null }, { timedOut: true, exitCode: null }, { exitCode: 0 }, { exitCode: 3 }].map((result, index) => {
    const handle = ask(50 + index); handle.started(); handle.ended({ ...end, ...result });
    return log.list(50 + index).commands[0]!.state;
  });
  expect(states).toEqual(["stopped", "timedOut", "done", "failed"]);
  // A chat taken away is not told of afterwards, and a pending telling goes with it.
  const taken = ask(30); taken.started(); taken.output(Buffer.from("x"));
  const before = timesFor(30);
  log.forget(30);
  await Bun.sleep(1_300);
  expect(timesFor(30)).toBe(before);
  expect(log.has(30)).toBe(false);
  log.clear();
  expect(log.size).toBe(0);
}, 30_000);

// Decision 0113 (RN-12, the counts): the store says how many commands the request ran, beyond the twenty it keeps, so that the Run bar and the review card can say the same number.
test("RN-12 the store counts what the request ran beyond the twenty it keeps, leaves out a command that never ran, starts again for the next request, and says what the review card is made from", () => {
  const log = new CommandLog(() => {}, () => 1_000_000);
  const end = { exitCode: 0, durationMs: 1, output: "", truncated: false };
  const run = (chat: number, request: string, command: string, result: Partial<typeof end> = {}) => {
    const handle = log.ask(chat, request, { purpose: "p", folder: "F", command } as Parameters<typeof log.ask>[2]);
    handle.started();
    handle.ended({ ...end, ...result });
  };
  expect(log.list(1).total).toBe(0);
  for (let i = 1; i <= 25; i++) run(1, "r1", `echo ${i}`, i % 5 === 0 ? { exitCode: 1 } : {});
  const view = log.list(1);
  expect(view.commands).toHaveLength(20);
  expect(view.total).toBe(25);
  // The review card is made from the same figure, so the bar and the card say one number.
  expect(log.summary(1, "r1")).toMatchObject({ total: 25, failed: 5 });
  // A command that never ran (its card was denied) is not one the request ran.
  log.ask(1, "r1", { purpose: "p", folder: "F", command: "x" } as Parameters<typeof log.ask>[2]).dropped();
  expect(log.list(1).total).toBe(25);
  // The next request starts again, and another chat has its own.
  run(2, "r1", "echo other");
  log.ask(1, "r2", { purpose: "p", folder: "F", command: "echo new" } as Parameters<typeof log.ask>[2]);
  expect(log.list(1).total).toBe(1);
  expect(log.list(2).total).toBe(1);
});

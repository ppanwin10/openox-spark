import { expect, test } from "bun:test";
import { childrenHandlers } from "../../../../../apps/linux/src/vm/children";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { chunk, completions } from "./fixtures/provider-fakes";

/** Decision 0106 (OPENOX_CHILDREN): the agent hands a task to a child chat, follows it, sends it more and stops it. Isolated Hosts, a scripted model that answers each child's prompt, can keep a child working until the test lets it go, and runs the parent's code. */
const deepseekChat = "https://api.deepseek.com/chat/completions";
type Wire = { role: string; content: unknown };
const textOf = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const numberOf = (uuid: string) => Number.parseInt(uuid.replaceAll("-", "").slice(16), 16);
const uuidShape = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

type World = { f: Fixture; results: string[];
  /** The prompts the scripted model was asked to answer, as the person or the agent wrote them. */
  seen: Set<string>;
  /** The scripted reply to a prompt (the text of the message the model is asked to answer). */
  answer(prompt: string, reply: string): void;
  /** Keeps the model's answer to a prompt back until `release`, so that the chat keeps working. */
  hold(prompt: string): { release(): void };
  /** The provider refuses the model request for a prompt, so that the chat's turn fails. */
  fail(prompt: string): void;
  /** Code for a prompt, for a child that runs something: the rule gets the prompt and returns the code, or nothing. */
  rule(rule: (prompt: string) => string | undefined): void;
  /** The code for the next request nobody sends from a chat (a schedule's run). */
  script(source: string): void;
  /** Runs the code (it fills `out`) in a chat of its own, or in `chat`, and gives what `out` came to and the chat. */
  run(body: string, options?: { chat?: number; temporary?: boolean }): Promise<{ out: any; id: number }>;
  summary(id: number): Promise<any>;
  until(check: () => boolean | Promise<boolean>, what: string, within?: number): Promise<void> };

const wrap = (body: string) => `const out = {}; const safe = promise => promise.then(value => value, error => ({ error: error.code ?? error.name, message: error.message }));\n`
  + `try { ${body} } catch (error) { out.error = error.code ?? error.name; out.message = error.message; }\nreturn "R:" + JSON.stringify(out) + ":R";`;

async function delegating(work: (world: World) => Promise<void>, extra: Record<string, string> = {}) {
  const releases: Array<() => void> = [];
  try {
    await fixture(async f => {
      const sources: string[] = [], results: string[] = [], seen = new Set<string>(), failing = new Set<string>(), answers = new Map<string, string>(), holds = new Map<string, Promise<void>>(), rules: Array<(prompt: string) => string | undefined> = [];
      f.on(deepseekChat, async hit => {
        const messages = JSON.parse(hit.body).messages as Wire[], last = messages.at(-1)!;
        if (last.role === "tool") { results.push(textOf(last.content)); return completions("DONE"); }
        // The Host puts the date before each message it sends the model.
        const user = textOf(last.content).replace(/^\[[^\]]*\]\n\n/, "");
        seen.add(user);
        // A held request ends when the Host drops it (a Stop), as the other fixtures' held models do.
        if (holds.has(user)) await Promise.race([holds.get(user)!, new Promise<void>(resolve => hit.signal.addEventListener("abort", () => resolve(), { once: true }))]);
        if (failing.has(user)) return new Response(JSON.stringify({ error: { message: "The provider refused this request." } }), { status: 400, headers: { "content-type": "application/json" } });
        if (answers.has(user)) { await Bun.sleep(25); return completions(answers.get(user)!); }
        for (const rule of rules) { const source = rule(user); if (source) return callTool("execute", { purpose: "Work", source }); }
        if (sources.length) return callTool("execute", { purpose: "Work", source: sources.shift()! });
        return completions("Noted.");
      });
      expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
      const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
      await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: model });
      const until = async (check: () => boolean | Promise<boolean>, what: string, within = 60_000) => {
        const deadline = Date.now() + within;
        while (!await check()) { if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(40); }
      };
      const run = async (body: string, options: { chat?: number; temporary?: boolean } = {}) => {
        const before = results.length;
        const id = options.chat ?? (await f.json<any>("/api/conversations", "POST", options.temporary ? { temporary: true } : {})).id as number;
        sources.push(wrap(body));
        await f.json(`/api/conversations/${id}/messages`, "POST", { text: "go" });
        await until(() => results.slice(before).some(text => text.includes("R:")), "the code's result", 90_000);
        return { out: JSON.parse(/R:(.*):R/s.exec(results.slice(before).find(text => text.includes("R:"))!)![1]!), id };
      };
      await work({ f, results, seen, answer: (prompt, reply) => { answers.set(prompt, reply); },
        hold: prompt => { let release!: () => void; holds.set(prompt, new Promise<void>(done => { release = done; })); releases.push(release); return { release }; },
        fail: prompt => { failing.add(prompt); }, rule: rule => { rules.push(rule); }, script: source => { sources.push(source); }, run, until,
        summary: async id => (await f.json<any>(`/api/conversations/${id}`)).summary });
    }, { OPENOX_CHILDREN: "1", ...extra }, { browser: false });
  } finally { for (const release of releases) release(); }
}

test("DLG-01 with the gate off start answers only an id, a child has no parent and the other four are not offered; with it on they are", async () => {
  await delegating(async world => {
    const { out } = await world.run(`out.started = await safe(ox.conversation.start({ purpose: "Start", prompt: "Child task: one" })); out.types = ["send", "wait", "stop", "children"].map(name => typeof ox.conversation[name]);`);
    expect(Object.keys(out.started)).toEqual(["id"]);
    expect(out.types).toEqual(["undefined", "undefined", "undefined", "undefined"]);
    expect(await world.summary(numberOf(out.started.id))).not.toHaveProperty("parent");
  }, { OPENOX_CHILDREN: "0" });
  await delegating(async world => {
    const { out } = await world.run(`out.types = ["send", "wait", "stop", "children"].map(name => typeof ox.conversation[name]);`);
    expect(out.types).toEqual(["function", "function", "function", "function"]);
  });
}, 150_000);

test("DLG-02 start then wait: the child works in a chat of its own and its reply comes back; the family is in the child's record and in the parent's list", async () => {
  await delegating(async world => {
    world.answer("Child task: add 2 and 2", "The sum is 4.");
    const { out, id } = await world.run(`
      const started = await ox.conversation.start({ purpose: "Add", prompt: "Child task: add 2 and 2", title: "Sums" });
      out.started = started;
      out.waited = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });
      out.listed = await ox.conversation.children({ purpose: "List" });`);
    expect(out.started).toMatchObject({ state: "running" });
    expect(out.started.id).toMatch(uuidShape);
    expect(out.waited).toMatchObject({ id: out.started.id, title: "Sums", state: "idle", reply: "The sum is 4." });
    expect(Date.parse(out.waited.updatedAt)).toBeGreaterThan(0);
    expect(out.listed.children).toHaveLength(1);
    expect(out.listed.children[0]).toMatchObject({ id: out.started.id, title: "Sums", state: "idle" });
    const child = await world.summary(numberOf(out.started.id));
    expect(child).toMatchObject({ parent: id, title: "Sums" });
    expect(child).not.toHaveProperty("unattended");
    const other = await world.run(`out.listed = await ox.conversation.children({ purpose: "List" });`);
    expect(other.out.listed.children).toEqual([]);
  });
}, 150_000);

test("DLG-03 wait that runs out of time says the child is still running, and a later wait gets its reply", async () => {
  await delegating(async world => {
    const slow = world.hold("Child task: slow");
    world.answer("Child task: slow", "Finally done.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "Slow", prompt: "Child task: slow" });
      out.started = started;
      const waited = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 1 });
      out.state = waited.state; out.reply = "reply" in waited;`);
    expect(first.out.state).toBe("running");
    expect(first.out.reply).toBe(false);
    slow.release();
    const second = await world.run(`out.waited = await ox.conversation.wait({ purpose: "Wait", id: ${JSON.stringify(first.out.started.id)}, timeoutSeconds: 30 });`, { chat: first.id });
    expect(second.out.waited).toMatchObject({ state: "idle", reply: "Finally done." });
  });
}, 150_000);

test("DLG-04 a child that needs the person's card is reported at once, with what it waits for, and goes on when the person answers it", async () => {
  await delegating(async world => {
    world.rule(prompt => {
      const target = /^Child task: delete (\S+)$/.exec(prompt)?.[1];
      return target ? `let outcome; try { await ox.conversation.delete({ purpose: "Delete it", id: ${JSON.stringify(target)} }); outcome = "deleted"; } catch (error) { outcome = error.code; }\nreturn "C:" + outcome + ":C";` : undefined;
    });
    const first = await world.run(`
      const victim = await ox.conversation.start({ purpose: "Victim", prompt: "Child task: victim" });
      const started = await ox.conversation.start({ purpose: "Delete it", prompt: "Child task: delete " + victim.id });
      out.started = started;
      out.waited = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });
      out.listed = await ox.conversation.children({ purpose: "List" });`);
    expect(first.out.waited).toMatchObject({ state: "needsUser", blocked: "approval" });
    expect(first.out.listed.children.find((child: any) => child.id === first.out.started.id)).toMatchObject({ state: "needsUser", blocked: "approval" });
    const child = numberOf(first.out.started.id);
    let prompt: any;
    await world.until(async () => { prompt = (await world.f.json<any>(`/api/conversations/${child}`)).pendingPrompt; return !!prompt; }, "the child's card");
    expect(prompt.prompt).toContain("Delete Conversation");
    await world.f.json(`/api/conversations/${child}/respond`, "POST", { promptId: prompt.id, answer: "Deny" });
    const second = await world.run(`out.waited = await ox.conversation.wait({ purpose: "Wait", id: ${JSON.stringify(first.out.started.id)}, timeoutSeconds: 30 });`, { chat: first.id });
    expect(second.out.waited.state).toBe("idle");
    expect(world.results.some(text => text.includes("C:permission_denied:C"))).toBe(true);
  });
}, 150_000);

test("DLG-05 send gives an idle child more to do, is refused while it works, and takes only this chat's children", async () => {
  await delegating(async world => {
    world.answer("Child task: greet", "Hello once.");
    world.answer("Say it again", "Hello twice.");
    const busy = world.hold("Hold on please");
    world.answer("Hold on please", "Held reply.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "Greet", prompt: "Child task: greet" });
      out.id = started.id;
      out.first = (await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 })).reply;
      out.sent = await ox.conversation.send({ purpose: "Again", id: started.id, text: "Say it again" });
      out.second = (await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 })).reply;
      out.held = await ox.conversation.send({ purpose: "Hold", id: started.id, text: "Hold on please" });
      out.tooSoon = await safe(ox.conversation.send({ purpose: "Too soon", id: started.id, text: "Another" }));
      out.empty = await safe(ox.conversation.send({ purpose: "Empty", id: started.id, text: "" }));
      out.blank = await safe(ox.conversation.send({ purpose: "Blank", id: started.id, text: "   " }));`);
    expect(first.out).toMatchObject({ first: "Hello once.", second: "Hello twice.", sent: { state: "running" }, held: { state: "running" } });
    expect(first.out.tooSoon.error).toBe("conflict");
    expect(first.out.empty.error).toBe("invalid_argument");
    expect(first.out.blank.error).toBe("invalid_argument");
    busy.release();
    const third = await world.run(`out.waited = await ox.conversation.wait({ purpose: "Wait", id: ${JSON.stringify(first.out.id)}, timeoutSeconds: 30 });`, { chat: first.id });
    expect(third.out.waited.reply).toBe("Held reply.");
    // Another chat's own work is not this chat's child, and neither is an id of nothing.
    const stranger = await world.run(`
      const id = ${JSON.stringify(first.out.id)}, nothing = "00000000-0000-0000-0000-000000000001";
      out.results = [
        await safe(ox.conversation.wait({ purpose: "Wait", id, timeoutSeconds: 1 })), await safe(ox.conversation.send({ purpose: "Send", id, text: "hi" })), await safe(ox.conversation.stop({ purpose: "Stop", id })),
        await safe(ox.conversation.wait({ purpose: "Wait", id: nothing, timeoutSeconds: 1 })), await safe(ox.conversation.send({ purpose: "Send", id: nothing, text: "hi" })), await safe(ox.conversation.stop({ purpose: "Stop", id: nothing }))];`);
    expect(stranger.out.results.map((result: any) => result.error)).toEqual(["not_found", "not_found", "not_found", "not_found", "not_found", "not_found"]);
  });
}, 180_000);

test("DLG-06 stop ends a working child and keeps its history; a second stop says it was not running; send runs it again", async () => {
  await delegating(async world => {
    world.hold("Child task: long");
    world.answer("Resume now", "Resumed.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "Long", prompt: "Child task: long" });
      out.id = started.id;
      out.before = (await ox.conversation.children({ purpose: "List" })).children[0].state;
      out.stopped = await ox.conversation.stop({ purpose: "Stop", id: started.id });
      out.after = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 10 });
      out.again = await ox.conversation.stop({ purpose: "Stop", id: started.id });`);
    expect(first.out.before).toBe("running");
    expect(first.out.stopped).toEqual({ id: first.out.id, wasRunning: true });
    expect(first.out.after.state).toBe("stopped");
    expect(first.out.again).toEqual({ id: first.out.id, wasRunning: false });
    const view = await world.f.json<any>(`/api/conversations/${numberOf(first.out.id)}`);
    expect(JSON.stringify(view.messages)).toContain("Child task: long");
    const second = await world.run(`
      await ox.conversation.send({ purpose: "Resume", id: ${JSON.stringify(first.out.id)}, text: "Resume now" });
      out.waited = await ox.conversation.wait({ purpose: "Wait", id: ${JSON.stringify(first.out.id)}, timeoutSeconds: 30 });`, { chat: first.id });
    expect(second.out.waited).toMatchObject({ state: "idle", reply: "Resumed." });
  });
}, 150_000);

test("DLG-07 three children at once, none started by a child, none from a temporary chat", async () => {
  await delegating(async world => {
    for (const name of ["a", "b", "c", "e"]) world.hold(`Child task: ${name}`);
    world.rule(prompt => prompt === "Child task: nested"
      ? `let outcome; try { await ox.conversation.start({ purpose: "Deeper", prompt: "Child task: deeper" }); outcome = "started"; } catch (error) { outcome = error.code; }\nreturn "C:" + outcome + ":C";` : undefined);
    const { out } = await world.run(`
      const ids = [];
      for (const name of ["a", "b", "c"]) ids.push((await ox.conversation.start({ purpose: "Work", prompt: "Child task: " + name })).id);
      out.fourth = await safe(ox.conversation.start({ purpose: "Work", prompt: "Child task: d" }));
      await ox.conversation.stop({ purpose: "Stop", id: ids[0] });
      await ox.conversation.wait({ purpose: "Wait", id: ids[0], timeoutSeconds: 10 });
      out.fifth = await safe(ox.conversation.start({ purpose: "Work", prompt: "Child task: e" }));
      out.states = (await ox.conversation.children({ purpose: "List" })).children.map(child => child.state).sort();`);
    expect(out.fourth.error).toBe("delegation_limit");
    expect(out.fifth.id).toMatch(uuidShape);
    expect(out.states).toEqual(["running", "running", "running", "stopped"]);
    await world.run(`
      const nested = await ox.conversation.start({ purpose: "Nested", prompt: "Child task: nested" });
      await ox.conversation.wait({ purpose: "Wait", id: nested.id, timeoutSeconds: 30 });`);
    expect(world.results.some(text => text.includes("C:delegation_unavailable:C"))).toBe(true);
    const temporary = await world.run(`out.started = await safe(ox.conversation.start({ purpose: "Work", prompt: "Child task: f" }));`, { temporary: true });
    expect(temporary.out.started.error).toBe("delegation_unavailable");
  });
}, 180_000);

test("DLG-07b four children started at once: three begin and one is refused, never four", async () => {
  await delegating(async world => {
    for (const name of ["p", "q", "r", "s"]) world.hold(`Child task: ${name}`);
    const { out } = await world.run(`
      const outcomes = await Promise.all(["p", "q", "r", "s"].map(name => safe(ox.conversation.start({ purpose: "Work", prompt: "Child task: " + name }))));
      out.started = outcomes.filter(outcome => outcome.id).length;
      out.refused = outcomes.filter(outcome => outcome.error === "delegation_limit").length;`);
    expect(out).toMatchObject({ started: 3, refused: 1 });
  });
}, 150_000);

test("DLG-08 the person's Stop on a parent stops its working children; a child's own stop leaves its sibling working", async () => {
  await delegating(async world => {
    world.hold("Child task: x");
    world.hold("Child task: y");
    const { f } = world;
    const parent = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    world.script(wrap(`
      const x = await ox.conversation.start({ purpose: "X", prompt: "Child task: x" });
      const y = await ox.conversation.start({ purpose: "Y", prompt: "Child task: y" });
      out.ids = [x.id, y.id];
      await ox.conversation.wait({ purpose: "Wait", id: y.id, timeoutSeconds: 120 });`));
    await f.json(`/api/conversations/${parent}/messages`, "POST", { text: "go" });
    const family = async () => ((await f.json<any>("/api/conversations")).items as any[]).filter(item => item.parent === parent);
    await world.until(async () => { const kids = await family(); return kids.length === 2 && kids.every(kid => kid.busy); }, "both children working");
    const [x, y] = (await family()).sort((a, b) => a.id - b.id);
    await f.json(`/api/conversations/${x!.id}/stop`, "POST", {});
    await world.until(async () => !(await family()).find(kid => kid.id === x!.id)!.busy, "the first child to stop");
    await Bun.sleep(300);
    expect((await family()).find(kid => kid.id === y!.id)!.busy).toBe(true);
    expect((await f.json<any>(`/api/conversations/${parent}`)).busy).toBe(true);
    await f.json(`/api/conversations/${parent}/stop`, "POST", {});
    await world.until(async () => (await family()).every(kid => !kid.busy) && !(await f.json<any>(`/api/conversations/${parent}`)).busy, "the parent and its children to stop");
  });
}, 180_000);

test("DLG-09 after a restart the children are still listed with their states and their parent, and deleting the parent leaves them", async () => {
  await delegating(async world => {
    world.answer("Child task: one", "One done.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "One", prompt: "Child task: one" });
      out.id = started.id;
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    await world.f.restart();
    const second = await world.run(`out.listed = (await ox.conversation.children({ purpose: "List" })).children.map(child => [child.id, child.state]);`, { chat: first.id });
    expect(second.out.listed).toEqual([[first.out.id, "idle"]]);
    expect((await world.summary(numberOf(first.out.id))).parent).toBe(first.id);
    expect((await world.f.api(`/api/conversations/${first.id}`, "DELETE")).status).toBeLessThan(300);
    expect((await world.f.api(`/api/conversations/${numberOf(first.out.id)}`)).status).toBe(200);
  });
}, 180_000);

test("DLG-10 a run nobody is in (a schedule's) cannot use child chats: all five are refused before anything is looked up, and no chat is started", async () => {
  await delegating(async world => {
    const { f, results, script, seen, until } = world;
    // A chat of its own would not carry the run's limits (no commands, no computer, no web without approval), so the run gets none.
    const nobody = "00000000-0000-4000-8000-000000000001";
    script(`const calls = {
        start: () => ox.conversation.start({ purpose: "Start", prompt: "Child task: greet" }),
        children: () => ox.conversation.children({ purpose: "List" }),
        send: () => ox.conversation.send({ purpose: "Send", id: "${nobody}", text: "Hello" }),
        wait: () => ox.conversation.wait({ purpose: "Wait", id: "${nobody}", timeoutSeconds: 1 }),
        stop: () => ox.conversation.stop({ purpose: "Stop", id: "${nobody}" }) };
      const out = {};
      for (const [name, call] of Object.entries(calls)) out[name] = await call().then(() => "ran", error => error.code);
      return "S:" + JSON.stringify(out) + ":S";`);
    await f.json("/api/schedules", "POST", { name: "Starter", prompt: "Start something", recurrence: { type: "once", fireAt: Date.now() + 700 }, enabled: true }, { "idempotency-key": crypto.randomUUID() });
    await until(() => results.some(text => text.includes("S:")), "the schedule's run", 60_000);
    expect(JSON.parse(/S:(\{.*?\}):S/s.exec(results.find(text => text.includes("S:"))!)![1]!)).toEqual(
      { start: "permission_denied", children: "permission_denied", send: "permission_denied", wait: "permission_denied", stop: "permission_denied" });
    expect(seen.has("Child task: greet")).toBe(false);
  }, { OPENOX_PROACTIVE_MESSAGES: "1" });
}, 180_000);

test("DLG-11 a child's reply is cut to 20,000 characters", async () => {
  await delegating(async world => {
    world.answer("Child task: long reply", `${"word ".repeat(6_000)}end`);
    const { out } = await world.run(`
      const started = await ox.conversation.start({ purpose: "Long", prompt: "Child task: long reply" });
      out.waited = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    expect(out.waited.reply.length).toBeLessThanOrEqual(20_000);
    expect(out.waited.reply.endsWith("…")).toBe(true);
  });
}, 150_000);

test("DLG-11b a child whose turn fails reads failed, with a short error", async () => {
  await delegating(async world => {
    world.fail("Child task: broken");
    const { out } = await world.run(`
      const started = await ox.conversation.start({ purpose: "Broken", prompt: "Child task: broken" });
      out.waited = await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 60 });
      out.listed = (await ox.conversation.children({ purpose: "List" })).children;`);
    expect(out.waited.state).toBe("failed");
    expect(out.waited.error.length).toBeGreaterThan(0);
    expect(out.waited.error.length).toBeLessThanOrEqual(200);
    expect(out.waited).not.toHaveProperty("reply");
    expect(out.listed[0].state).toBe("failed");
  });
}, 150_000);

test("DLG-12 with the gate on start still runs the prompt in a new chat with the title given, on the default model", async () => {
  await delegating(async world => {
    world.answer("Child task: plain", "Plain reply.");
    const { out } = await world.run(`
      const started = await ox.conversation.start({ purpose: "Plain", prompt: "Child task: plain", title: "Plain work" });
      out.id = started.id;
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    const view = await world.f.json<any>(`/api/conversations/${numberOf(out.id)}`);
    expect(view.summary).toMatchObject({ title: "Plain work", temporary: false });
    expect(view.summary.model.provider).toBe("deepseek");
    expect(JSON.stringify(view.messages)).toContain("Plain reply.");
  });
}, 150_000);

test("DLG-07c send takes the same limit as start: four idle children sent to at once, three begin and one is refused", async () => {
  await delegating(async world => {
    for (const name of ["a", "b", "c", "d"]) { world.answer(`Child task: ${name}`, `Done ${name}.`); world.hold(`Again ${name}`); }
    const { out } = await world.run(`
      const ids = [];
      for (const name of ["a", "b", "c", "d"]) {
        const started = await ox.conversation.start({ purpose: "Work", prompt: "Child task: " + name });
        await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });
        ids.push(started.id);
      }
      const outcomes = await Promise.all(ids.map((id, index) => safe(ox.conversation.send({ purpose: "Again", id, text: "Again " + "abcd"[index] }))));
      out.begun = outcomes.filter(outcome => outcome.state === "running").length;
      out.refused = outcomes.filter(outcome => outcome.error === "delegation_limit").length;`);
    expect(out).toMatchObject({ begun: 3, refused: 1 });
  });
}, 180_000);

test("DLG-07d the limit counts every child, not only the newest 50, and the person's Stop reaches an old one", async () => {
  await delegating(async world => {
    const { f } = world;
    const model = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
    const parent = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    const kids: number[] = [];
    for (let count = 0; count < 52; count++) kids.push(await f.host.profile.create({ provider: "deepseek", modelId: model }, { parent }));
    const oldest = kids[0]!;
    world.hold("Hold the oldest");
    await f.json(`/api/conversations/${oldest}/messages`, "POST", { text: "Hold the oldest" });
    await world.until(async () => (await f.json<any>(`/api/conversations/${oldest}`)).busy === true, "the oldest child to work");
    for (const name of ["x", "y", "z"]) world.hold(`Child task: ${name}`);
    const { out } = await world.run(`
      const outcomes = [];
      for (const name of ["x", "y", "z"]) outcomes.push(await safe(ox.conversation.start({ purpose: "Work", prompt: "Child task: " + name })));
      out.begun = outcomes.filter(outcome => outcome.id).length;
      out.refused = outcomes.filter(outcome => outcome.error === "delegation_limit").length;`, { chat: parent });
    expect(out).toMatchObject({ begun: 2, refused: 1 });
    await f.json(`/api/conversations/${parent}/stop`, "POST", {});
    await world.until(async () => !(await f.json<any>(`/api/conversations/${oldest}`)).busy, "the oldest child to stop");
  });
}, 240_000);

test("DLG-08b a send that is still waiting its turn when the parent is stopped does not run", async () => {
  const sent: string[] = [];
  const child = { id: 7, parent: 3, title: "Child", createdAt: 0, lastActivity: null, temporary: false, busy: false };
  const stop = new AbortController();
  const profile = { summary: async () => child, busy: () => false, pendingPrompt: () => undefined, workingChildren: async () => { if (aborting) stop.abort(); return []; } };
  let aborting = false;
  const context = { submit: async (_id: number, text: string) => { sent.push(text); return { outcome: "completed" }; }, logs: { info() {}, warning() {}, error() {} }, profile: () => profile };
  const family = childrenHandlers(context as any, { uuid: id => `id-${id}`, number: value => value === "child" ? 7 : undefined }, async () => false);
  const call = (signal: AbortSignal) => ({ args: { id: "child", text: "again" }, conversationId: 3, profile, signal }) as any;
  // Stopped before its turn comes.
  await expect(family.handlers["ox.conversation.send"](call(AbortSignal.abort()))).rejects.toThrow();
  // Stopped while it looks for a free place.
  aborting = true;
  await expect(family.handlers["ox.conversation.send"](call(stop.signal))).rejects.toThrow();
  expect(sent).toEqual([]);
});

test("DLG-08c the person's Stop over RPC (the command line, a paired device) stops the children too", async () => {
  await delegating(async world => {
    const { f } = world;
    world.hold("Child task: x");
    world.hold("Child task: y");
    const parent = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    world.script(wrap(`
      const x = await ox.conversation.start({ purpose: "X", prompt: "Child task: x" });
      const y = await ox.conversation.start({ purpose: "Y", prompt: "Child task: y" });
      await ox.conversation.wait({ purpose: "Wait", id: y.id, timeoutSeconds: 120 });`));
    await f.json(`/api/conversations/${parent}/messages`, "POST", { text: "go" });
    const family = async () => ((await f.json<any>("/api/conversations")).items as any[]).filter(item => item.parent === parent);
    await world.until(async () => { const kids = await family(); return kids.length === 2 && kids.every(kid => kid.busy); }, "both children working");
    const { token } = await f.host.devices.add("Rpc reader", "cli");
    const socket = new (WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket)(`ws://${new URL(f.origin).host}/rpc`, { headers: { authorization: `Bearer ${token}` } });
    const reply = new Promise<any>((resolve, reject) => {
      socket.onmessage = event => { const message = JSON.parse(String(event.data)); if (message.id === 1) resolve(message); };
      socket.onerror = () => reject(new Error("RPC connection failed"));
    });
    await new Promise<void>(resolve => { socket.onopen = () => resolve(); });
    socket.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "conversations.stop", params: { conversationId: String(parent) } }));
    try { expect((await reply).result).toMatchObject({ wasRunning: true }); } finally { socket.close(); }
    await world.until(async () => (await family()).every(kid => !kid.busy) && !(await f.json<any>(`/api/conversations/${parent}`)).busy, "the parent and its children to stop");
  });
}, 180_000);

test("DLG-08d a Stop on the parent also stops starts that were still waiting their turn", async () => {
  await delegating(async world => {
    const { f } = world;
    for (const name of ["a", "b", "c"]) world.hold(`Child task: ${name}`);
    const parent = (await f.json<any>("/api/conversations", "POST", {})).id as number;
    // Every chat the Host makes from here on is counted: making a chat only to remove it again is avoided too.
    const profile = f.host.profile, made: number[] = [], create = profile.create.bind(profile);
    profile.create = async (...args: Parameters<typeof create>) => { const id = await create(...args); made.push(id); return id; };
    world.script(wrap(`await Promise.all(["a", "b", "c"].map(name => ox.conversation.start({ purpose: "Work", prompt: "Child task: " + name })));`));
    await f.json(`/api/conversations/${parent}/messages`, "POST", { text: "go" });
    // The first child is made while the other two wait their turn: the person stops the parent then.
    while (made.length < 1) await Bun.sleep(1);
    await f.json(`/api/conversations/${parent}/stop`, "POST", {});
    await Bun.sleep(1_500);
    const kids = await f.host.profile.childrenOf(parent);
    expect(kids.filter(kid => kid.busy)).toEqual([]);
    expect([...world.seen].filter(prompt => prompt.startsWith("Child task: ")).length).toBeLessThanOrEqual(2);
    expect(made.length).toBeLessThanOrEqual(2);
  });
}, 180_000);

/** The entry numbers of the person's messages in a chat, in order (what Branch and Edit name). */
const userEntries = async (f: Fixture, id: number) => ((await f.json<any>(`/api/conversations/${id}`)).blocks as any[]).filter(block => block.kind.type === "userText").map(block => block.kind.entry as number);

test("DLG-13 a branch of a child is an ordinary chat of the person's, not one of the parent's children", async () => {
  await delegating(async world => {
    world.answer("Child task: one", "One done.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "One", prompt: "Child task: one" });
      out.id = started.id;
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    const child = numberOf(first.out.id);
    const fork = await world.f.api(`/api/conversations/${child}/branch`, "POST", { entry: (await userEntries(world.f, child))[0] });
    expect(fork.status).toBe(201);
    expect(await world.summary(((await fork.json()) as { id: number }).id)).not.toHaveProperty("parent");
    const listed = await world.run(`out.children = (await ox.conversation.children({ purpose: "List" })).children.map(item => item.id);`, { chat: first.id });
    expect(listed.out.children).toEqual([first.out.id]);
  });
}, 180_000);

test("DLG-13b the person's edit of a message in a child, run again, gives a chat that is still the parent's child", async () => {
  await delegating(async world => {
    world.answer("Child task: one", "One done.");
    world.answer("Second part", "Second done.");
    world.answer("Edited second part", "Edited second done.");
    world.answer("Edited first part", "Edited first done.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "One", prompt: "Child task: one" });
      out.id = started.id;
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });
      await ox.conversation.send({ purpose: "More", id: started.id, text: "Second part" });
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    const { f } = world, finished = (id: number) => world.until(async () => !(await f.json<any>(`/api/conversations/${id}`)).busy, "the edited chat");
    const entries = await userEntries(f, numberOf(first.out.id));
    expect(entries).toHaveLength(2);
    // Edit the second message: the new chat is a fork of the old one.
    const second = await f.json<{ id: number }>(`/api/conversations/${numberOf(first.out.id)}/rerun`, "POST", { entry: entries[1], text: "Edited second part" });
    await finished(second.id);
    expect(await world.summary(second.id)).toMatchObject({ parent: first.id });
    // Edit the first message: the new chat is made new.
    const third = await f.json<{ id: number }>(`/api/conversations/${second.id}/rerun`, "POST", { entry: (await userEntries(f, second.id))[0], text: "Edited first part" });
    await finished(third.id);
    expect(await world.summary(third.id)).toMatchObject({ parent: first.id });
    const listed = await world.run(`out.children = (await ox.conversation.children({ purpose: "List" })).children.map(item => item.id);`, { chat: first.id });
    expect(listed.out.children.map(numberOf)).toEqual([third.id]);
  });
}, 240_000);

test("DLG-13c the person's edit of a message in the parent, run again, hands the children to the new chat", async () => {
  await delegating(async world => {
    world.answer("Child task: one", "One done.");
    const first = await world.run(`
      const started = await ox.conversation.start({ purpose: "One", prompt: "Child task: one" });
      out.id = started.id;
      await ox.conversation.wait({ purpose: "Wait", id: started.id, timeoutSeconds: 30 });`);
    const { f } = world;
    const rerun = await f.json<{ id: number }>(`/api/conversations/${first.id}/rerun`, "POST", { entry: (await userEntries(f, first.id))[0], text: "Do it another way" });
    await world.until(async () => !(await f.json<any>(`/api/conversations/${rerun.id}`)).busy, "the new chat");
    expect(await world.summary(numberOf(first.out.id))).toMatchObject({ parent: rerun.id });
    const listed = await world.run(`out.children = (await ox.conversation.children({ purpose: "List" })).children.map(item => item.id);`, { chat: rerun.id });
    expect(listed.out.children).toEqual([first.out.id]);
  });
}, 180_000);

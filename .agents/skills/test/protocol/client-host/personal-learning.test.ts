import { expect, spyOn, test } from "bun:test";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { callTool, newChat, textOf, useModel, view, type Wire } from "./fixtures/held-model";
import { completions, openrouter } from "./fixtures/provider-fakes";

const gates = { OPENOX_MODEL_CHOICE: "1", OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_MEMORY_REMEMBER: "1",
  OPENOX_LEARNED_SKILLS: "1", OPENOX_SKILLS_FROM_HISTORY: "1", OPENOX_PERSONAL_LEARNING: "1" };
const procedure = { name: "draft-market-report", description: "Use when drafting a market report.",
  instructions: "1. Write {findings} to the report file.\n2. Reopen the file and verify the heading." };
const decision = { action: "save", name: procedure.name, title: "Draft a market report", description: procedure.description, steps: procedure.instructions };
type Reply = [name: string, args: object];
type Request = { messages: Wire[]; tools?: { function: { name: string } }[] };
const names = (request: Request) => request.tools?.map(tool => tool.function.name) ?? [];
const system = (request: Request) => request.messages.filter(message => message.role === "system" || message.role === "developer").map(message => textOf(message.content)).join("\n");
const steps: Reply[] = [
  ["execute", { purpose: "Draft report", source: 'return await ox.fs.write({purpose:"Draft",path:"report.md",content:"OrchardSample"})' }],
  ["execute", { purpose: "Verify heading", source: 'return await ox.fs.read({purpose:"Verify",path:"report.md"})' }],
];
const notes = async (f: Fixture, id: number) => (await view(f, id)).blocks.flatMap((block: any) => block.kind.items ?? [])
  .flatMap((item: any) => item.skillNote ? [item.skillNote] : []);

async function scripted(f: Fixture) {
  const keys = "/api/settings/providers/openrouter/key";
  const first = await f.json(keys, "PUT", { key: "fixture-connection-a" });
  const both = await f.json(keys, "PUT", { key: "fixture-connection-b", action: "add" });
  const ids = (settings: any) => settings.providers.filter((row: any) => row.id === "openrouter" && row.configured).map((row: any) => row.connectionId as string);
  const a = ids(first)[0], b = ids(both).find((id: string) => id !== a);
  expect(a).toBeTruthy(); expect(b).toBeTruthy();
  const route = (connectionId = a) => ({ provider: "openrouter", modelId: "openai/gpt-5.2", connectionId });
  await f.json("/api/settings/default-model", "PUT", route());
  const replies: Reply[] = [], requests: Request[] = [], learning: { text: string; account: string }[] = [];
  const model = { learn: async (): Promise<object> => ({ action: "none" }), finish: async (_signal: AbortSignal) => completions("Checked."), replies, requests, learning };
  f.on(openrouter.chat, async hit => {
    const request = JSON.parse(hit.body) as Request;
    if (names(request).includes("ox_learn_skill")) {
      learning.push({ text: textOf(request.messages.at(-1)!.content), account: hit.headers.get("authorization") === "Bearer fixture-connection-a" ? "a" : "b" });
      return callTool("ox_learn_skill", await model.learn());
    }
    requests.push(request);
    const reply = replies.shift();
    return reply ? callTool(...reply) : model.finish(hit.signal);
  });
  const chat = async (connection = a, temporary = false) => (await f.json("/api/conversations", "POST", { model: route(connection), temporary })).id as number;
  const run = async (id: number, text: string, calls: Reply[] = [], approve?: (prompt: any) => Promise<string>) => {
    replies.push(...calls);
    const start = requests.length;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text });
    const done = () => f.until(() => view(f, id), state => !state.busy || !!state.pendingPrompt);
    let state = await done();
    if (approve) {
      expect(state.pendingPrompt?.options).toEqual(["Approve", "Deny"]);
      const answer = await approve(state.pendingPrompt);
      await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: state.pendingPrompt.id, answer });
      state = await done();
    }
    expect(state.busy).toBe(false);
    expect(state.error).toBeNull();
    expect(replies).toHaveLength(0);
    const output = requests.slice(start).at(-1)!.messages.filter(m => m.role === "tool").at(-1);
    return { prompt: system(requests[start]!), tools: names(requests[start]!), output: output ? textOf(output.content) : "" };
  };
  return { model, chat, run, a, b, route };
}

const approve = async () => "Approve";
const deny = async () => "Deny";
const host = (work: (f: Fixture) => Promise<void>, options = {}) => fixture(work, { ...gates, ...options }, { browser: false, name: "learning" });

test("NLC-01/04 individual requests in Main survive a restart, attach a real skill on the original account and support Undo", () => host(async f => {
  const { model, chat, run, b } = await scripted(f);
  const main = (await f.json("/api/conversations/main", "POST", {})).id;
  await run(main, "Draft a market report for Monday", steps);
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toHaveLength(0);
  await run(main, "Draft a market report for Tuesday", steps);
  await run(main, "That's all.");
  await f.restart();
  model.learn = async () => ({ ...decision, chat: main });
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toHaveLength(1);
  expect(model.learning[0]!.text).toContain("Monday");
  expect(model.learning[0]!.text).toContain("Tuesday");
  expect(model.learning[0]!.text).not.toContain("OrchardSample");
  expect((await f.json(`/api/skills/${procedure.name}`)).instructions).toContain(procedure.instructions);
  const [note] = await notes(f, main);
  expect(note).toMatchObject({ change: "learned", name: procedure.name });
  const again = async (connection?: string) => (await run(await chat(connection), "Draft a market report for today")).prompt;
  expect(await again()).toContain(procedure.instructions);
  expect(await again(b)).not.toContain(procedure.name);
  expect((await run(await chat(b), "Read that procedure", [["ox_skill_get", { purpose: "Read procedure", name: procedure.name }]])).output).toContain("permission_denied");
  await f.json(`/api/skills/${procedure.name}/enabled`, "PUT", { enabled: false });
  expect(await again()).not.toContain(procedure.name);
  await f.json(`/api/skills/${procedure.name}/enabled`, "PUT", { enabled: true });
  expect(await again()).toContain(procedure.instructions);
  await f.json(`/api/conversations/${main}/skill-undo`, "POST", { entry: note.entry });
  expect(await again()).not.toContain(procedure.name);
  expect((await f.api(`/api/skills/${procedure.name}`)).status).toBe(404);
}), 30_000);

test("NLC-01/02 a repeat across chats is reviewed on one account, not by chat number; excluded turns and invalidated evidence cannot teach", () => host(async f => {
  const { model, chat, run, b, route } = await scripted(f);
  const newer = await chat(), older = await chat(), other = await chat(b);
  await run(older, "Draft a market report for last week", steps);
  await run(other, "OtherAccount market report", steps);
  await run(other, "OtherAccount second report", steps);
  await f.json(`/api/conversations/${other}`, "PATCH", { model: route() });
  await run(await chat(undefined, true), "TemporaryTask market report", steps);
  await run(await chat(), "Chat only: PrivateTask market report", [...steps, ...steps]);
  const hidden = await chat();
  await f.json(`/api/conversations/${hidden}`, "PATCH", { recall: false });
  await run(hidden, "ExcludedChat market report", [...steps, ...steps]);
  model.replies.push(...steps);
  await f.host.submit(older, "ScheduledTask market report", [], { schedule: "Fixture" });
  model.replies.push(...steps);
  await f.host.submit(older, "ContinuationTask market report", [], { continuation: true });
  model.replies.push(...steps);
  await f.host.profile.send(older, "BackgroundTask market report");
  const stopped = await chat(), reached = Promise.withResolvers<void>(), release = Promise.withResolvers<Response>();
  const finish = model.finish;
  model.finish = async signal => {
    signal.addEventListener("abort", () => release.resolve(completions("Interrupted.")), { once: true });
    reached.resolve();
    return release.promise;
  };
  try {
    model.replies.push(...steps);
    await f.json(`/api/conversations/${stopped}/messages`, "POST", { text: "StoppedTask market report" });
    await reached.promise;
    expect((await f.json(`/api/conversations/${stopped}/stop`, "POST", {})).wasRunning).toBe(true);
  } finally { model.finish = finish; release.resolve(completions("Interrupted.")); }
  expect((await f.until(() => view(f, stopped), state => !state.busy)).busy).toBe(false);
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toHaveLength(0);
  await run(newer, "Draft a market report for this week", steps);
  model.learn = async () => {
    await f.json(`/api/conversations/${older}`, "PATCH", { recall: false });
    return { ...decision, chat: newer };
  };
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toHaveLength(1);
  expect(model.learning[0]!.account).toBe("a");
  expect(model.learning[0]!.text).toContain("last week");
  expect(model.learning[0]!.text).toContain("this week");
  expect(model.learning[0]!.text).not.toMatch(/OtherAccount|ExcludedChat|PrivateTask|TemporaryTask|ScheduledTask|ContinuationTask|BackgroundTask|StoppedTask/);
  expect((await f.api(`/api/skills/${procedure.name}`)).status).toBe(404);
  expect(await notes(f, newer)).toEqual([]);
}), 30_000);

test("NLC-01/02 review uses each request's date, accepts no decision, rejects typed values and writes in the most recent chat", () => host(async f => {
  const { model, chat, run } = await scripted(f);
  const newer = await chat(), older = await chat();
  await run(older, "Draft a market report for AncientTask", steps);
  const since = Date.now();
  await run(older, "Draft a market report for RecentTask", steps);
  await run(newer, "Draft a market report for CurrentTask", steps);
  const clock = Date.now, offset = spyOn(Date, "now");
  try {
    offset.mockImplementation(() => clock() + 2 * 86_400_000);
    await f.host.profile.reviewLearnedSkills(since);
    expect(model.learning).toHaveLength(1);
    expect(model.learning[0]!.text).toContain("RecentTask");
    expect(model.learning[0]!.text).not.toContain("AncientTask");
    expect(model.learning[0]!.text).toContain("CurrentTask");
    expect(model.learning[0]!.text.indexOf("CurrentTask")).toBeLessThan(model.learning[0]!.text.indexOf("RecentTask"));
    expect(await notes(f, newer)).toEqual([]);
    offset.mockImplementation(() => clock() + 3 * 86_400_000);
    model.learn = async () => ({ ...decision, steps: "1. Always include OrchardSample in the report." });
    await f.host.profile.reviewLearnedSkills();
    expect(model.learning).toHaveLength(2);
    expect((await f.api(`/api/skills/${procedure.name}`)).status).toBe(404);
    offset.mockImplementation(() => clock() + 4 * 86_400_000);
    model.learn = async () => decision;
    await f.host.profile.reviewLearnedSkills();
    expect(await notes(f, older)).toEqual([]);
    expect(await notes(f, newer)).toMatchObject([{ change: "learned", name: procedure.name }]);
    offset.mockImplementation(() => clock() + 8 * 86_400_000);
    await f.host.profile.reviewLearnedSkills();
    expect(model.learning).toHaveLength(3);
  } finally { offset.mockRestore(); }
}), 30_000);

test("NLC-01/02 a multi-step personal request still learns after the answer, once per chat interval", () => host(async f => {
  const { model, chat, run } = await scripted(f);
  const id = await chat();
  model.learn = async () => decision;
  await run(id, "Draft and verify two market reports.", [...steps, ...steps]);
  expect(await f.until(() => notes(f, id), items => !!items.length)).toMatchObject([{ change: "learned", name: procedure.name }]);
  await run(id, "Draft and verify two more market reports.", [...steps, ...steps]);
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toHaveLength(1);
  expect(model.learning[0]!.text).not.toContain("OrchardSample");
}), 30_000);

test("NLC-02 no automatic review or personal write tools without an exact model connection", () => host(async f => {
  const model = await useModel(f), calls = [...steps, ...steps];
  model.plan = () => {
    const next = calls.shift();
    return next ? callTool(...next) : completions("Checked.");
  };
  const id = await newChat(f);
  await f.json(`/api/conversations/${id}/messages`, "POST", { text: "Draft a market report." });
  expect((await f.until(() => view(f, id), state => !state.busy)).busy).toBe(false);
  await f.host.profile.reviewLearnedSkills();
  expect(model.requests).toHaveLength(5);
  expect(names(model.requests[0]!)).not.toContain("ox_skill_create");
  expect(await notes(f, id)).toEqual([]);
}, { OPENOX_MODEL_CONNECTIONS: "0" }), 30_000);

test("NLC-03/04/06 approved personal skill writes are revision-bound, reusable, distinct from system skills and removable", () => host(async f => {
  const { chat, run } = await scripted(f);
  const id = await chat(), path = `/api/skills/${procedure.name}`;
  const create: Reply = ["ox_skill_create", { purpose: "Save a report procedure", ...procedure }];
  expect((await run(id, "Create a market report skill.", [create], deny)).output).toContain("permission_denied");
  expect((await f.api(path)).status).toBe(404);
  await run(id, "Create my market report skill.", [create], approve);
  const saved = await f.json(path);
  expect(saved).toMatchObject({ ...procedure, enabled: true, source: "profile" });
  const get: Reply = ["ox_skill_get", { purpose: "Read my procedure", name: procedure.name }];
  expect((await run(id, "Read the procedure", [get])).output).toContain(saved.revision);
  const changed = { ...procedure, instructions: `${procedure.instructions}\n3. Check the publication date.` };
  const update: Reply = ["ox_skill_update", { purpose: "Improve my procedure", ...changed, expectedRevision: saved.revision }];
  await run(id, "Update my market report skill", [update], approve);
  expect((await f.json(path)).instructions).toBe(changed.instructions);
  expect((await run(await chat(), "Draft my market report")).prompt).toContain(changed.instructions);
  expect((await run(id, "Try that stale change", [update])).output).toContain("conflict");
  const system = (await f.json("/api/skills")).skills.find((skill: any) => skill.builtIn);
  expect((await run(id, "Edit a built-in", [["ox_skill_update", { ...update[1], name: system.name }]])).output).toContain("permission_denied");
  const remove = (expectedRevision: string): Reply => ["ox_skill_delete", { purpose: "Delete procedure", name: procedure.name, expectedRevision }];
  const current = await f.json(path);
  const stale = await run(id, "Delete my report skill", [remove(current.revision)], async () => {
    await f.json(path, "PUT", { ...procedure, revision: current.revision });
    return "Approve";
  });
  expect(stale.output).toContain("conflict");
  expect((await f.json(path)).instructions).toBe(procedure.instructions);
  const latest = await f.json(path);
  await run(id, "Delete this current version", [remove(latest.revision)], approve);
  await f.restart();
  expect((await f.api(path)).status).toBe(404);
  expect((await run(await chat(), "Draft my market report")).prompt).not.toContain(procedure.name);
}), 30_000);

test("NLC-03/04/06 interrupted metadata write rolls back the procedure, and a later approved edit can be undone once", () => host(async f => {
  const { chat, run } = await scripted(f);
  const id = await chat(), path = `/api/skills/${procedure.name}`;
  await run(id, "Create my market report skill.", [["ox_skill_create", { purpose: "Save procedure", ...procedure }]], approve);
  const original = await f.json(path);
  const update: Reply = ["ox_skill_update", { purpose: "Add a check", ...procedure, instructions: `${procedure.instructions}\n3. Check dates.`, expectedRevision: original.revision }];
  const profile = f.host.profile, write = profile.writeFile;
  profile.writeFile = async (file, ...args) => {
    if (file === `skills/${procedure.name}/references/learned.json`) {
      profile.writeFile = write;
      throw new Error("Fixture refused metadata write");
    }
    return write.call(profile, file, ...args);
  };
  try { expect((await run(id, "Add a check.", [update], approve)).output).toContain("Fixture refused metadata write"); }
  finally { profile.writeFile = write; }
  expect((await f.json(path)).revision).toBe(original.revision);
  expect(await notes(f, id)).toHaveLength(1);
  await run(id, "Try the check again.", [update], approve);
  const note = (await notes(f, id)).find((item: any) => item.change === "updated");
  expect((await f.json(path)).instructions).toContain("Check dates.");
  await f.json(`/api/conversations/${id}/skill-undo`, "POST", { entry: note.entry });
  expect((await f.json(path)).instructions).toBe(procedure.instructions);
  expect((await f.api(`/api/conversations/${id}/skill-undo`, "POST", { entry: note.entry })).status).toBe(409);
}), 30_000);

test("NLC-05/06 one exact memory is remembered, corrected and forgotten; ambiguous, stale and private requests fail closed", () => host(async f => {
  const { chat, run } = await scripted(f);
  const id = await chat(), fact = "Briefs use metric units.", correction = "Briefs use nautical miles.", keep = "- Keep a chart.\n";
  const memory = () => f.host.profile.memorySnapshot();
  await f.host.profile.setMemory(keep);
  const remember: Reply = ["ox_memory_remember", { purpose: "Remember units", text: fact }];
  const forget: Reply = ["ox_memory_forget", { purpose: "Forget units", text: correction }];
  expect((await run(id, "Remember my brief units", [remember], approve)).output).toContain("saved");
  expect((await memory()).text).toBe(`${keep}- ${fact}\n`);
  const prompt = async () => (await run(await chat(), "Which units?")).prompt;
  expect(await prompt()).toContain(fact);
  await run(id, "Correct my brief units", [["ox_memory_remember", { purpose: "Change units", text: correction, replaces: fact }]], approve);
  const corrected = `${keep}- ${correction}\n`;
  expect((await memory()).text).toBe(corrected);
  expect(await prompt()).toContain(correction);
  expect(await prompt()).not.toContain(fact);
  expect((await run(id, "Forget my units", [forget], deny)).output).toContain("permission_denied");
  expect((await run(id, "Leave the memory as it was", [["execute", { purpose: "Write memory", source: 'return await ox.fs.write({purpose:"Write",path:"/MEMORY.md",content:"- Replacement"})' }]])).output).toContain("permission_denied");
  expect((await memory()).text).toBe(corrected);
  const duplicate = `${corrected}- ${correction}\n`;
  const stale = await run(id, "Forget my units now", [forget], async () => {
    await f.json("/api/review/memory", "PUT", { text: duplicate, expectedSourceRevision: (await memory()).revision });
    return "Approve";
  });
  expect(stale.output).toContain("conflict");
  expect((await run(id, "Forget one of these", [forget])).output).toContain("invalid_argument");
  expect((await memory()).text).toBe(duplicate);
  await f.host.profile.setMemory(corrected);
  await run(id, "Forget my units", [forget], approve);
  expect((await memory()).text).toBe(keep);
  expect(await prompt()).not.toContain(correction);
  expect((await run(id, "Forget the missing fact", [forget])).output).toContain("invalid_argument");
  expect((await run(id, "Keep this between us.", [remember])).output).toContain("permission_denied");
  expect((await memory()).text).toBe(keep);
}), 30_000);

test("NLC-01/03/05 off leaves the previous review granularity and direct tools unchanged", () => host(async f => {
  const { model, chat, run } = await scripted(f);
  const id = await chat();
  const { tools } = await run(id, "Draft a market report first", steps);
  await run(id, "Draft a market report again", steps);
  await f.host.profile.reviewLearnedSkills();
  expect(model.learning).toEqual([]);
  expect(tools).toContain("ox_memory_remember");
  expect(tools).not.toContain("ox_memory_forget");
  expect(tools).not.toContain("ox_skill_create");
  expect(tools).not.toContain("ox_skill_update");
}, { OPENOX_PERSONAL_LEARNING: "0" }), 30_000);

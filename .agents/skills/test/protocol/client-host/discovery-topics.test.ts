import { expect, test } from "bun:test";
import { join } from "node:path";
import { Approvals } from "../../../../../apps/linux/src/vm/approvals";
import { callTool, lastUser, textOf, view, type Wire } from "./fixtures/held-model";
import { fixture, shot, type Fixture } from "./fixtures/model-browser";
import { completions, openrouter } from "./fixtures/provider-fakes";

const gates = { OPENOX_EVIDENCE_ONLY: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_MODEL_CHOICE: "1",
  OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_CHECKED_FEED: "1" };
const steering = { ...gates, OPENOX_CLEAR_STATUS: "1", OPENOX_SEND_WHILE_WORKING: "1", OPENOX_STEER_RUN: "1" };
type Request = { messages: Wire[]; tools?: { function: { name: string } }[] };
type Topic = { id: string; text: string };
const ask = "Which gallery stays open late on Thursday?";
const proposal = { title: "I can plan an evening at the gallery", body: "I can map out a quiet route.",
  category: "Travel", icon: "🎨", message: "Please compare the evening routes." };

async function scripted(f: Fixture, untaggedBody?: string) {
  const path = "/api/settings/providers/openrouter/key";
  const accounts = (settings: { providers: { id: string; configured: boolean; connectionId: string }[] }) =>
    settings.providers.filter(row => row.id === "openrouter" && row.configured).map(row => row.connectionId);
  const [first] = accounts(await f.json(path, "PUT", { key: "fixture-topic-a" }));
  const second = accounts(await f.json(path, "PUT", { key: "fixture-topic-b", action: "add" })).find(id => id !== first);
  expect(first && second && first !== second).toBeTrue();
  const route = (connectionId = first) => ({ connectionId, provider: "openrouter", modelId: "openai/gpt-5.2" });
  await f.json("/api/settings/default-model", "PUT", route());
  await f.json("/api/permissions", "PUT", { scope: "action", id: "ox.idea.publish", policy: "ask" });
  const reports: Topic[][] = [], requests: Request[] = [];
  let selected = "", attempted = false;
  let held: Promise<void> | undefined;
  const holdRoute = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    held = promise;
    return () => { held = undefined; resolve(); };
  };
  f.on(openrouter.chat, async hit => {
    const request: Request = JSON.parse(hit.body);
    requests.push(request);
    const tools = request.tools?.map(tool => tool.function.name) ?? [];
    if (tools.length === 1 && tools[0] === "ox_evidence_route") {
      await held;
      return callTool("ox_evidence_route", { kind: "public", language: "en" });
    }
    if (tools.includes("ox_evidence_topics")) {
      const answer = request.messages.find(message => message.role === "tool" && textOf(message.content).includes('"coverage"'));
      if (!answer) return callTool("ox_evidence_topics", { purpose: "Review original interests" });
      if (attempted) return completions("No further publication requested.");
      attempted = true;
      const topics: Topic[] = JSON.parse(textOf(answer.content)).topics;
      reports.push(topics);
      const original = topics.find(item => item.text === selected);
      const ideas = untaggedBody ? [{ ...proposal, body: untaggedBody }] : original ? [{ ...proposal, topic: original.id }] : [];
      return callTool("ox_evidence_publish", { purpose: "Review selected interest", ...(lastUser(request).includes(" feed generation ")
        ? { posts: [] } : { ideas }) });
    }
    if (tools.includes("ox_evidence_answer")) return callTool("ox_evidence_answer", { purpose: "Clarify the question",
      sources: [], reply: lastUser(request).includes("nightly follow-up") ? "Should I check the lantern balcony?" : "Which part of town should I check?" });
    throw new Error("Unexpected evidence step");
  });
  const send = async (id: number, text: string) => {
    await f.json(`/api/conversations/${id}/messages`, "POST", { text });
    // What these cases submit themselves doesn't wait in the queue, so the last request has to be closed as well.
    const open = () => Approvals.for(join(f.host.paths.profiles, f.host.settings.profile.id, "vm/state")).scopeOpen(id);
    expect(await f.until(() => view(f, id), row => !row.busy && !open() || row.pendingPrompt)).toMatchObject({ busy: false, error: null });
  };
  const chat = async (text: string, connection?: string, temporary = false) => {
    const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: route(connection), temporary });
    await send(id, text);
    return id;
  };
  const generate = async (kind: "feed" | "ideas", selection = "", beforeApproval?: () => Promise<void>) => {
    selected = selection;
    attempted = false;
    const initial = reports.length, start = requests.length;
    const page = await f.json(`/api/${kind}`);
    const key = crypto.randomUUID();
    const { generation } = await f.json(`/api/${kind}/generate`, "POST", { expectedRevision: page.prompt.revision,
      ...(kind === "feed" && page.generationReview ? { review: page.generationReview } : {}) }, { "idempotency-key": key });
    const id = generation.conversationId, state = () => f.until(() => view(f, id), row => !row.busy || row.pendingPrompt);
    let current = await state(), decisions = 0, afterDecision = 0;
    if (current.pendingPrompt) {
      expect(current.pendingPrompt.options).toContain("Approve");
      expect(current.pendingPrompt.prompt).toContain("Review selected interest");
      if (selection || untaggedBody) expect(JSON.stringify(current.blocks)).toContain(untaggedBody ?? proposal.title);
      await beforeApproval?.();
      const atDecision = requests.length;
      await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: current.pendingPrompt.id, answer: "Approve" });
      decisions++;
      current = await state();
      afterDecision = requests.length - atDecision;
    }
    expect(reports).toHaveLength(initial + 1);
    if (current.pendingPrompt) await f.json(`/api/conversations/${id}/stop`, "POST", {});
    expect(current.pendingPrompt).toBeFalsy();
    expect(current.busy).toBeFalse();
    const result = await f.json(`/api/${kind}/generations/${generation.id}`);
    return { topics: reports.at(-1)!, decisions, afterDecision, result, sent: JSON.stringify(requests.slice(start).map(r => r.messages)) };
  };
  return { chat, send, generate, requests, second, route, holdRoute };
}

test("NXW-113: topic reads respect a chat-only choice while paused, Recall, archiving and explicit restoration", () => fixture(async f => {
  const { chat, generate } = await scripted(f);
  const base = await f.json("/api/review");
  const kept = await chat(ask);
  const excluded = await chat("Which studio is open on Sunday?");
  await f.json(`/api/conversations/${excluded}`, "PATCH", { recall: false });
  const archived = await chat("Can I visit the print room in winter?");
  await f.json(`/api/conversations/${archived}`, "PATCH", { archived: true });
  await chat("Check the greenhouse opening times.", undefined, true);
  await f.json("/api/settings/quiet-discovery", "PUT", { enabled: false });
  const privateID = await chat("For this chat only, when is the sculpture garden open?");
  await f.restart();
  await f.json("/api/settings/quiet-discovery", "PUT", { enabled: true });
  const first = await generate("feed");
  expect(first.topics.map(row => row.text)).toEqual([ask]);
  expect(first.topics[0]!.id.startsWith(`${kept}:`)).toBeTrue();
  expect(first.sent).not.toMatch(/studio is open|print room|greenhouse|sculpture garden/);
  expect(first.result).toMatchObject({ status: "noUpdate", publicationCount: 0 });
  await f.json(`/api/conversations/${excluded}`, "PATCH", { recall: true });
  const restored = await generate("ideas");
  expect(restored.topics.map(row => row.text).sort()).toEqual([ask, "Which studio is open on Sunday?"].sort());
  expect(JSON.stringify((await view(f, privateID)).blocks)).toContain("sculpture garden");
  expect((await f.json("/api/review")).memory).toEqual(base.memory);
  for (const key of ["feed", "ideas"]) expect((await f.json(`/api/${key}`)).items).toHaveLength(0);
}, gates, { name: "topic-choices", browser: false }), 70_000);

test("NXW-113a: a chat-only steer applies when admitted, never when cancelled before the next step", () => fixture(async f => {
  const { holdRoute, requests, generate } = await scripted(f);
  const privateText = "Only in this chat: look at the conservatory too.";
  await f.json("/api/settings/quiet-discovery", "PUT", { enabled: false });
  for (const cancel of [true, false]) {
    const { id } = await f.json("/api/conversations", "POST", {});
    const path = `/api/conversations/${id}`, queue = crypto.randomUUID();
    const start = requests.length, release = holdRoute();
    try {
      await f.json(`${path}/messages`, "POST", { text: cancel ? ask : "When is the lakeside park open?" });
      expect(await f.until(async () => requests.length, count => count > start)).toBe(start + 1);
      expect((await f.json(`${path}/messages`, "POST", { text: privateText, queue, steer: true })).steer).toBeTrue();
      if (cancel) expect((await f.json(`${path}/queued/${queue}`, "DELETE")).text).toBe(privateText);
    } finally { release(); }
    const done = await f.until(() => view(f, id), row => !row.busy && !row.queued.length);
    expect(done).toMatchObject({ busy: false, queued: [], error: null });
    expect(requests.length - start).toBe(2);
    expect(JSON.stringify(requests.at(-1)!.messages).includes(privateText)).toBe(!cancel);
    expect(JSON.stringify(done.blocks).includes(privateText)).toBe(!cancel);
  }
  await f.restart();
  await f.json("/api/settings/quiet-discovery", "PUT", { enabled: true });
  const next = await generate("ideas");
  expect(next.topics.map(row => row.text)).toEqual([ask]);
  expect(next.sent).not.toMatch(/lakeside park|conservatory/);
}, steering, { name: "topic-steer", browser: false }), 60_000);

test("NXW-113a: the same privacy choice in a reviewed native Talk correction stays with its task", () => fixture(async f => {
  const { holdRoute, requests, generate } = await scripted(f);
  const { id } = await f.json("/api/conversations", "POST", {});
  const text = "仅限本次对话，也看看温室。", release = holdRoute();
  let receipt: string;
  try {
    const expectedModel = (await view(f, id)).summary.model;
    await f.json(`/api/conversations/${id}/messages`, "POST", { text: ask, expectedModel, requestId: crypto.randomUUID() });
    const working = await f.until(() => view(f, id), row => row.busy && row.queueTarget && requests.length === 1);
    expect(working.queueTarget).toBeString();
    const turn = await f.json("/api/talk", "POST", { version: 3, chat: id, task: working.queueTarget, expectedModel });
    receipt = `/api/talk/${turn.id}`;
    expect(await f.json(receipt, "POST", { version: 1, text })).toMatchObject({ state: "waiting", target: "task" });
  } finally { release(); }
  expect(await f.until(() => view(f, id), row => !row.busy)).toMatchObject({ busy: false, error: null });
  expect((await f.json(receipt)).state).toBe("read");
  expect(JSON.stringify(requests.at(-1)!.messages)).toContain(text);
  const next = await generate("feed");
  expect(next.topics).toEqual([]);
  expect(next.sent.includes(text)).toBeFalse();
}, { ...steering, OPENOX_VOICE_INPUT: "1", OPENOX_VOICE_STEER: "1", OPENOX_DEVICE_CONTINUITY: "1", OPENOX_FULL_COPY: "1",
  OPENOX_OFFLINE_COPY: "1", OPENOX_OFFLINE_EDITS: "1", OPENOX_RUN_SIGNALS: "1", OPENOX_NATIVE_APPS: "1", OPENOX_LOCAL_SPEECH: "1" },
{ name: "topic-talk", browser: false }), 60_000);

test("NXW-114: only a person’s public requests on the generation connection become topics", () => fixture(async f => {
  const { chat, generate, requests, second } = await scripted(f);
  const source = await chat(ask);
  await f.host.submit(source, "Check the monthly garden newsletter.", [], { schedule: "Example schedule" });
  await f.host.submit(source, "Follow up on the garden newsletter.", [], { continuation: true });
  await chat("Find a painting lesson for next month.", second);
  const result = await generate("ideas", ask);
  expect(result.topics.map(row => row.text)).toEqual([ask]);
  expect(result.sent).not.toMatch(/painting lesson|garden newsletter/);
  expect(result.decisions).toBe(1);
  expect(result.result).toMatchObject({ status: "completed", publicationCount: 1 });
  const items = (await f.json("/api/ideas")).items;
  expect(items).toMatchObject([{ name: proposal.title, action: proposal.message, revision: 1 }]);
  const calls = requests.length;
  for (const [cookie, width] of [[f.mac, 1200], [f.phone, 390]] as const) {
    const page = await f.open(cookie, width, { hash: "#/ideas", touch: width === 390, dark: width === 390 });
    try {
      const row = page.getByTestId(`idea-row-${items[0].id}`);
      expect(await row.innerText()).toContain(proposal.title);
      expect(await page.locator(".idea-row").count()).toBe(1);
      await shot(page, `topic-approved-${width}`);
      await row.getByRole("button").first().click();
      const composer = page.getByTestId("composer-input");
      await page.waitForFunction(value => document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')?.value === value, proposal.message);
      expect(await composer.inputValue()).toBe(proposal.message);
    } finally { await page.context().close(); }
  }
  expect(requests).toHaveLength(calls);
  expect((await f.json("/api/goals")).goals).toHaveLength(0);
  expect((await f.json("/api/schedules")).schedules).toHaveLength(0);
}, gates, { name: "topic-scope" }), 60_000);

test("NXW-114a: changing a source chat's model does not transfer a cached excerpt or its historic topics", () => fixture(async f => {
  const { chat, send, generate, requests, second, route } = await scripted(f);
  const previous = "Where is the amber kiln exhibition?", fresh = "Which workshops cover porcelain?";
  const moved = await chat(previous, second);
  await chat("Can I visit the other studios?", second);
  expect(JSON.stringify(requests.at(-1)!.messages)).toContain(previous);
  await f.json(`/api/conversations/${moved}`, "PATCH", { model: route() });
  const first = await generate("feed");
  expect(first.topics).toEqual([]);
  expect(first.sent.includes(previous)).toBeFalse();
  await f.restart();
  const cold = await generate("ideas");
  expect(cold.sent.includes(previous)).toBeFalse();
  await send(moved, fresh);
  const later = await generate("feed");
  expect(later.topics.map(row => row.text)).toEqual([fresh]);
  expect(later.sent.includes(previous)).toBeFalse();
  expect(later.sent).toContain("You asked:");
  expect(JSON.stringify((await view(f, moved)).blocks)).toContain(previous);
}, gates, { name: "topic-moved", browser: false }), 60_000);

test("NXW-114b: a continuation reply is not the answer to an earlier person request in automatic context", () => fixture(async f => {
  const { chat, generate } = await scripted(f);
  const source = await chat(ask);
  const follow = await f.host.submit(source, "Check the nightly follow-up.", [], { continuation: true });
  expect(follow.text).toContain("lantern balcony");
  const next = await generate("ideas");
  expect(next.topics.map(row => row.text)).toEqual([ask]);
  expect(next.sent.includes("lantern balcony")).toBeFalse();
}, gates, { name: "topic-continuation", browser: false }), 60_000);

test("NXW-115: the publisher rechecks the selected source after the person's decision", () => fixture(async f => {
  const { chat, generate } = await scripted(f);
  const source = await chat(ask);
  const original = (await view(f, source)).blocks;
  const receipt = await generate("ideas", ask, async () => {
    expect((await f.json("/api/ideas")).items).toHaveLength(0);
    await f.json(`/api/conversations/${source}`, "PATCH", { recall: false });
  });
  expect(receipt.decisions).toBe(1);
  expect(receipt.topics.map(row => row.text)).toEqual([ask]);
  expect((await f.json("/api/ideas")).items).toHaveLength(0);
  expect(receipt.result.publicationCount).toBeNull();
  expect(receipt.afterDecision).toBe(0);
  expect((await view(f, source)).blocks).toEqual(original);
}, gates, { name: "topic-revoked", browser: false }), 60_000);

for (const from of ["chat", "memory"] as const) {
  test(`NXW-115a/b: removing ${from} support for an untagged price while approving an Idea prevents publication`, () => fixture(async f => {
    const { chat, generate } = await scripted(f, "I can compare evening classes under $784.");
    const memory = async () => (await f.json("/api/review")).memory;
    const note = "Find a ceramics class under $784.";
    const source = from === "chat" ? await chat(note) : undefined;
    if (!source) await f.json("/api/review/memory", "PUT", { expectedSourceRevision: (await memory()).revision, text: note });
    const receipt = await generate("ideas", "", async () => {
      if (source) await f.json(`/api/conversations/${source}`, "PATCH", { recall: false });
      else await f.json("/api/review/memory", "PUT", { expectedSourceRevision: (await memory()).revision, text: "Keep evening classes only." });
    });
    expect(receipt.decisions).toBe(1);
    expect(receipt.sent).toContain(note);
    expect((await f.json("/api/ideas")).items).toHaveLength(0);
    expect(receipt.result.publicationCount).toBeNull();
    expect(receipt.afterDecision).toBe(0);
    if (source) expect((await view(f, source)).summary.recallOff).toBeTrue();
    else expect((await memory()).text).toBe("Keep evening classes only.");
  }, gates, { name: "topic-personal-value", browser: false }), 60_000);
}

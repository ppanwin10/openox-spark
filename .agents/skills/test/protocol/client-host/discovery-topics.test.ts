import { expect, test } from "bun:test";
import { callTool, lastUser, textOf, view, type Wire } from "./fixtures/held-model";
import { fixture, type Fixture } from "./fixtures/model-browser";
import { completions, openrouter } from "./fixtures/provider-fakes";

const gates = { OPENOX_EVIDENCE_ONLY: "1", OPENOX_PERSONAL_INITIATIVE: "1", OPENOX_MODEL_CHOICE: "1",
  OPENOX_MODEL_CONNECTIONS: "1", OPENOX_MODEL_ROUTE_PIN: "1", OPENOX_CHECKED_FEED: "1" };
type Request = { messages: Wire[]; tools?: { function: { name: string } }[] };
type Topic = { id: string; text: string };
const ask = "Which gallery stays open late on Thursday?";
const proposal = { title: "I can plan an evening at the gallery", body: "I can map out a quiet route.",
  category: "Travel", icon: "🎨", message: "Please compare the evening routes." };

async function scripted(f: Fixture) {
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
  f.on(openrouter.chat, hit => {
    const request: Request = JSON.parse(hit.body);
    requests.push(request);
    const tools = request.tools?.map(tool => tool.function.name) ?? [];
    if (tools.length === 1 && tools[0] === "ox_evidence_route") return callTool("ox_evidence_route", { kind: "public", language: "en" });
    if (tools.includes("ox_evidence_topics")) {
      const answer = request.messages.find(message => message.role === "tool" && textOf(message.content).includes('"coverage"'));
      if (!answer) return callTool("ox_evidence_topics", { purpose: "Review original interests" });
      if (attempted) return completions("No further publication requested.");
      attempted = true;
      const topics: Topic[] = JSON.parse(textOf(answer.content)).topics;
      reports.push(topics);
      const original = topics.find(item => item.text === selected);
      return callTool("ox_evidence_publish", { purpose: "Review selected interest", ...(lastUser(request).includes(" feed generation ")
        ? { posts: [] } : { ideas: original ? [{ ...proposal, topic: original.id }] : [] }) });
    }
    if (tools.includes("ox_evidence_answer")) return callTool("ox_evidence_answer", { purpose: "Clarify the question",
      sources: [], reply: "Which part of town should I check?" });
    throw new Error("Unexpected evidence step");
  });
  const chat = async (text: string, connection?: string, temporary = false) => {
    const { id } = await f.json<{ id: number }>("/api/conversations", "POST", { model: route(connection), temporary });
    await f.json(`/api/conversations/${id}/messages`, "POST", { text });
    expect(await f.until(() => view(f, id), row => !row.busy || row.pendingPrompt)).toMatchObject({ busy: false, error: null });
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
    let current = await state(), decisions = 0;
    if (current.pendingPrompt) {
      expect(current.pendingPrompt.options).toContain("Approve");
      expect(current.pendingPrompt.prompt).toContain("Review selected interest");
      if (selection) expect(JSON.stringify(current.blocks)).toContain(proposal.title);
      await beforeApproval?.();
      await f.json(`/api/conversations/${id}/respond`, "POST", { promptId: current.pendingPrompt.id, answer: "Approve" });
      decisions++;
      current = await state();
    }
    expect(reports).toHaveLength(initial + 1);
    if (current.pendingPrompt) await f.json(`/api/conversations/${id}/stop`, "POST", {});
    expect(current.pendingPrompt).toBeFalsy();
    expect(current.busy).toBeFalse();
    const result = await f.json(`/api/${kind}/generations/${generation.id}`);
    return { topics: reports.at(-1)!, decisions, result, sent: JSON.stringify(requests.slice(start).map(r => r.messages)) };
  };
  return { chat, generate, requests, first, second, route };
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

test("NXW-114: only a person’s public requests on the generation connection become topics", () => fixture(async f => {
  const { chat, generate, second } = await scripted(f);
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
  expect((await f.json("/api/goals")).goals).toHaveLength(0);
  expect((await f.json("/api/schedules")).schedules).toHaveLength(0);
}, gates, { name: "topic-scope", browser: false }), 60_000);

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
  expect((await view(f, source)).blocks).toEqual(original);
}, gates, { name: "topic-revoked", browser: false }), 60_000);

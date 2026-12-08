// Decision 0082: a phone Host (OPENOX_PHONE_HOST) where the script sandbox can't start, as in the iPhone app (no worker threads or WebAssembly sandbox):
// a scripted model calls a direct tool, and the tool's result must still come back. Run in its own process (the module mock is process-wide); prints JSON.
import { mock } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../../../../../lib.ts";

if (!process.env.OX_REAL_SANDBOX) mock.module("@earendil-works/pi-codemode", () => ({ CodemodeSandbox: class { constructor() { throw new Error("No script sandbox in the phone core"); } } }));
Object.assign(process.env, { OPENOX_PHONE_HOST: "1", OPENOX_MUSE_PARITY: "1", OPENOX_PERSONAL_AGENT: "1", OPENOX_EVIDENCE_ONLY: "1" });
const results: string[] = [];
const chunk = (delta: unknown, finish: string | null = null) => `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture-model",
  choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const stream = (body: string) => new Response(body + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const call = (name: string, args: object) => stream(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call-${name}`, type: "function",
  function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, "tool_calls"));
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  if (new URL(request.url).pathname.endsWith("/models")) return Response.json({ data: [{ id: "fixture-model" }] });
  const body = await request.json() as { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown; tool_call_id?: string }[] };
  const tools = (body.tools ?? []).map(tool => tool.function.name);
  if (tools.length === 1 && tools[0] === "ox_evidence_route") return call("ox_evidence_route", { kind: "direct", language: "en" });
  // The Feed tool's own result (not the route's): kept, and the turn ends.
  const result = body.messages.findLast(message => message.role === "tool" && message.tool_call_id === "call-ox_feed_list");
  if (result) { results.push(typeof result.content === "string" ? result.content : JSON.stringify(result.content)); return stream(chunk({ role: "assistant", content: "Done." }) + chunk({}, "stop")); }
  if (tools.includes("ox_feed_list")) return call("ox_feed_list", { purpose: "Read the Feed" });
  return stream(chunk({ role: "assistant", content: "No tool." }) + chunk({}, "stop"));
} });
const data = await mkdtemp(join(tmpdir(), "openox-phone-tools-"));
const { Host } = await import(join(ROOT, "apps/linux/src/host.ts"));
const host = await Host.open({ data, hostID: "phone-tools", version: "fixture", quiet: true });
try {
  await host.setCustomProvider({ name: "Fixture", baseUrl: `http://127.0.0.1:${model.port}/v1`, models: ["fixture-model"] });
  const { startServer } = await import(join(ROOT, "apps/linux/src/server.ts"));
  const server = await startServer(host, { hostname: "127.0.0.1", port: 0 });
  const token = (await host.devices.add("Fixture reader", "cli")).token;
  const api = (path: string, method = "GET", body?: unknown) => fetch(`http://127.0.0.1:${server.port}${path}`, { method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await api("/api/settings/default-model", "PUT", { provider: "custom", modelId: "fixture-model" });
  const { id } = await (await api("/api/conversations", "POST", {})).json() as { id: number };
  await api(`/api/conversations/${id}/messages`, "POST", { text: "What's in my Feed?", attachments: [], requestId: crypto.randomUUID() });
  let view: { busy: boolean; messages: { role: string; content: unknown }[]; pendingPrompt?: { id: string } | null } = { busy: true, messages: [] };
  const answered = new Set<string>();
  for (const end = Date.now() + 20_000; Date.now() < end && (view.busy || !view.messages.some(message => message.role === "assistant")); await Bun.sleep(100)) {
    view = await (await api(`/api/conversations/${id}`)).json() as typeof view;
    // Reading the Feed asks first (its card), as the person would approve it.
    if (view.pendingPrompt && !answered.has(view.pendingPrompt.id)) {
      answered.add(view.pendingPrompt.id);
      await api(`/api/conversations/${id}/respond`, "POST", { promptId: view.pendingPrompt.id, answer: "Approve" });
    }
  }
  server.stop(true);
  console.log(JSON.stringify({ results, reply: JSON.stringify(view.messages.filter(message => message.role === "assistant").map(message => message.content)) }));
} finally {
  await host.close();
  model.stop(true);
  await rm(data, { recursive: true, force: true });
}
process.exit(0);

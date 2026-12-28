import { expect } from "bun:test";
import type { Fixture } from "./model-browser";
import { deepseekChat, newChat, textOf, view, type Wire } from "./held-model";
import { chunk } from "./provider-fakes";

/** What one answer of the scripted model is made of, in order: words, reasoning, calls, and a wait the test ends. */
export type Piece = string | { think: string } | { call: [name: string, args: object] } | { until: Promise<unknown> };
export const call = (name: string, args: object): Piece => ({ call: [name, args] });
export const script = (purpose: string, source: string): Piece => call("execute", { purpose, source });
/** The answer as a provider streams it: words a few letters at a time, and a call only after what stands before it. */
export const answer = (pieces: Piece[], size = 12) => new Response(new ReadableStream<Uint8Array>({ async start(controller) {
  const send = (text: string) => controller.enqueue(new TextEncoder().encode(text));
  let calls = 0;
  try {
    send(chunk({ role: "assistant", content: "" }));
    for (const piece of pieces) {
      if (typeof piece === "string") for (let at = 0; at < piece.length; at += size) { send(chunk({ content: piece.slice(at, at + size) })); await Bun.sleep(2); }
      else if ("think" in piece) send(chunk({ reasoning_content: piece.think }));
      else if ("until" in piece) await piece.until;
      else send(chunk({ tool_calls: [{ index: calls++, id: `call_${crypto.randomUUID()}`, type: "function", function: { name: piece.call[0], arguments: JSON.stringify(piece.call[1]) } }] }));
    }
    send(chunk({}, calls ? "tool_calls" : "stop") + "data: [DONE]\n\n");
    controller.close();
  } catch {}
} }), { headers: { "content-type": "text/event-stream" } });

export type Asked = { messages: Wire[]; tools?: { function: { name: string; description?: string } }[] };
export type Teller = {
  requests: Asked[];
  /** The answers to come, one for each request the Host makes; without one the model says "Done." */
  answers: Piece[][];
};
/** A model that gives the answers it was told to, in that order. */
export async function useTeller(f: Fixture): Promise<Teller> {
  const teller: Teller = { requests: [], answers: [] };
  f.on(deepseekChat, hit => { teller.requests.push(JSON.parse(hit.body) as Asked); return answer(teller.answers.shift() ?? ["Done."]); });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const id = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: id });
  return teller;
}
/** Sends a message and waits until the chat is free again. */
export async function ask(f: Fixture, teller: Teller, text: string, answers: Piece[][], chat?: number) {
  const id = chat ?? await newChat(f);
  teller.answers = [...answers];
  await f.json(`/api/conversations/${id}/messages`, "POST", { text });
  const shown = await f.until(() => view(f, id), value => !value.busy && value.blocks.some((block: any) => block.kind.type === "userText" && block.kind.text === text));
  expect({ busy: shown.busy, error: shown.error }).toEqual({ busy: false, error: null });
  return { id, shown };
}
/** The agent's messages in a chat, as text. */
export const said = (shown: any): string[] => shown.blocks.filter((block: any) => block.kind.type === "agentContent" && !block.kind.failure).flatMap((block: any) => block.kind.items.flatMap((item: any) => item.text ? [item.text] : []));
export const failures = (shown: any): string[] => shown.blocks.filter((block: any) => block.kind.failure).flatMap((block: any) => block.kind.items.map((item: any) => item.text));
const entries = (shown: any): any[] => shown.blocks.filter((block: any) => block.kind.type === "thinking").flatMap((block: any) => block.kind.trace.entries);
/** What is kept with the steps instead of being a message. */
export const remarks = (shown: any): string[] => entries(shown).flatMap(entry => entry.said ? [entry.said.text] : []);
/** The labels of the steps that are listed, in order. */
export const listed = (shown: any): string[] => entries(shown).flatMap(entry => entry.invocation && !entry.invocation.quiet ? [entry.invocation.label ?? entry.invocation.purpose] : []);
export const everyStep = (shown: any): string[] => entries(shown).flatMap(entry => entry.invocation ? [entry.invocation.name] : []);
export const lastResult = (request: Asked) => textOf(request.messages.findLast(message => message.role === "tool")?.content);

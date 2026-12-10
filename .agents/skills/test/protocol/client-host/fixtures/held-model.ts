import { expect } from "bun:test";
import type { Fixture } from "./model-browser";
import { chunk, completions } from "./provider-fakes";

/** A scripted model for the tests of a working chat: its replies can be held, so that the chat stays working, and every request is kept. */
export const deepseekChat = "https://api.deepseek.com/chat/completions";
export type Wire = { role: string; content: unknown };
export const textOf = (content: unknown) => typeof content === "string" ? content : Array.isArray(content) ? content.map((part: any) => part?.text ?? "").join("") : JSON.stringify(content);
/** What the person last said in a request to the model: the chat's history comes with every request, and each message carries the time it was sent. */
export const lastUser = (request: { messages: Wire[] }) => textOf(request.messages.filter(message => message.role === "user").at(-1)?.content).replace(/^\[[^\]\n]+\]\n\n/, "");
export const callTool = (name: string, args: object) => new Response(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${crypto.randomUUID()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, null)
  + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });

export type Model = {
  requests: { messages: Wire[] }[];
  /** The model's next replies wait until `release`. */
  hold(): void;
  release(): void;
  /** Requests being answered right now, and the most there were at once. */
  active: number; peak: number;
  /** What to do with a request instead of answering it: return a response. */
  plan?: (request: { messages: Wire[] }) => Response | undefined;
};
export const useModel = async (f: Fixture): Promise<Model> => {
  let gate: Promise<void> | undefined, open = () => {};
  const model: Model = { requests: [], active: 0, peak: 0,
    hold() { gate = new Promise<void>(resolve => { open = resolve; }); },
    release() { open(); gate = undefined; } };
  f.on(deepseekChat, async hit => {
    const request = JSON.parse(hit.body) as { messages: Wire[] };
    model.requests.push(request);
    model.active += 1; model.peak = Math.max(model.peak, model.active);
    try {
      const waiting = gate;
      if (waiting) await Promise.race([waiting, new Promise<void>(resolve => hit.signal.addEventListener("abort", () => resolve(), { once: true }))]);
      return model.plan?.(request) ?? completions(`Answer ${model.requests.indexOf(request) + 1}`);
    } finally { model.active -= 1; }
  });
  expect((await f.api("/api/settings/providers/deepseek/key", "PUT", { key: "sk-test-abcd1234" })).status).toBe(200);
  const id = (await f.json<any>("/api/settings")).providers.find((entry: any) => entry.id === "deepseek").models[0].id as string;
  await f.json("/api/settings/default-model", "PUT", { provider: "deepseek", modelId: id });
  return model;
};

const messages = (chat: number) => `/api/conversations/${chat}/messages`;
export const newChat = async (f: Fixture) => (await f.json<any>("/api/conversations", "POST", {})).id as number;
export const view = (f: Fixture, chat: number) => f.json<any>(`/api/conversations/${chat}`);
/** A chat whose newest request is being held: it is working. */
export const working = async (f: Fixture, model: Model, text = "first") => {
  const before = model.requests.length;
  model.hold();
  const chat = await newChat(f);
  await f.json(messages(chat), "POST", { text });
  const seen = await f.until(async () => ({ view: await view(f, chat), requests: model.requests.length }), value => value.view.busy && value.requests === before + 1);
  expect(seen).toMatchObject({ requests: before + 1, view: { busy: true } });
  return chat;
};

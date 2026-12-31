import { callTool, type Model, type Wire } from "./held-model";
import { chunk } from "./provider-fakes";

/** Shared by the Host and page tests of decision 0100: a model that asks for tools, and what a chat's view says about them. */
export const tool = (source = "return 1;", purpose = "A step") => callTool("execute", { purpose, source });
/** One reply that asks for several tools at once (the agent runs them one after another). */
export const tools = (sources: string[]) => new Response(chunk({ role: "assistant", tool_calls: sources.map((source, index) => ({ index, id: `call_${crypto.randomUUID()}`, type: "function",
  function: { name: "execute", arguments: JSON.stringify({ purpose: `Step ${index + 1}`, source }) } })) }, null) + chunk({}, "tool_calls") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
/** What a chat shows for a call that was cut short ("Operation stopped."). */
export const toolStops = (shown: any) => (shown.blocks as any[]).filter(block => block.kind.type === "toolStopped");
export const finishedMarker = "finished the long step";
/** A step that keeps running for the time given (the VM has no timers: a busy loop on the clock). */
export const spin = (milliseconds: number) => tool(`const end = Date.now() + ${milliseconds}; while (Date.now() < end) {} return ${JSON.stringify(finishedMarker)};`, "A long step");
/** In each request the person makes, the model asks for `count` tools one after another (`next` says which), then answers. */
export const toolsThen = (model: Model, count: number, next: (done: number) => Response = () => tool()) => {
  model.plan = request => {
    const done = request.messages.slice(request.messages.map(message => message.role).lastIndexOf("user") + 1).filter(message => message.role === "tool").length;
    return done < count ? next(done) : undefined;
  };
};
export const items = (shown: any) => (shown.blocks as any[]).flatMap(block => block.kind.type === "agentContent" ? block.kind.items as any[] : []);
/** The Host's lines in a chat (a pause, an interruption, a finished task, a follow-through's end). What work beside the chat has told them is a reply like any other there (decision 0312); `beside` says of which task. */
export const lines = (shown: any) => items(shown).flatMap(item => item.followThrough ? [item.followThrough] : item.beside ? [{ kind: item.beside.found ? "initiative" : "finished", text: item.text, summary: item.text, ...item.beside, ...item.opens !== undefined ? { chat: item.opens } : {} }] : []);
/** What the person has read of the agent's in a chat: its messages, and what its work beside the chat has told them (decision 0307). */
export const read = (shown: any) => items(shown).flatMap(item => typeof item.text === "string" ? [item.text as string] : item.followThrough?.kind === "finished" && item.followThrough.text ? [item.followThrough.text as string] : []);
/** The Host's own lines among them. */
export const notes = (shown: any) => lines(shown).filter(line => !(line.kind === "finished" && line.text));
/** The card that waits in a chat: its own, or one of the work beside it. */
export const waitingCard = (shown: any): { id: string; prompt: string; options: string[]; from?: string } | undefined => {
  const [beside] = shown.background ?? [], kind = beside?.block.kind;
  return shown.pendingPrompt ?? (kind && { id: kind.promptId, prompt: [kind.title, kind.prompt].filter(Boolean).join("\n\n"), options: kind.promptKind === "page" && kind.done ? [kind.done] : kind.options, from: beside.name });
};
export const stopped = (shown: any) => items(shown).filter(item => item.text === "Stopped.");
export const answers = (shown: any) => items(shown).flatMap(item => typeof item.text === "string" && /^Answer \d+$/.test(item.text) ? [item.text as string] : []);
/** How many tool results a request to the model carried: what ran so far. */
export const results = (request: { messages: Wire[] }) => request.messages.filter(message => message.role === "tool").length;

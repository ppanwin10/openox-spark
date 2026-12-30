import { expect } from "bun:test";
import { callTool, textOf, type Model, type Wire } from "./held-model";
import { lastUser, say, sinceUser, type Step } from "./agent-turns";
import type { Fixture } from "./model-browser";

/** Shared by the tests of decisions 0296 and 0300: a follow-up, what its looks do and say, and its record. */
export const gates = { OPENOX_FOLLOW_THROUGH: "1", OPENOX_FOLLOW_THROUGH_UNTIL_DONE: "1", OPENOX_PROACTIVE_AGENT: "1", OPENOX_IMPLICIT_PLANNING: "1" };
export const desk = { ...gates, OPENOX_COMPUTER_USE: "1", OPENOX_COMPUTER_OUTLINE_ONLY: "1", OPENOX_COMPUTER_VISIBLE_TERMINAL: "1", OPENOX_TERMINAL_PROGRESS: "1", OPENOX_COMPUTER_TRUST: "1", OPENOX_MAC_UNLOCK: "1",
  OPENOX_AWAY_RETRY_MS: "0", OPENOX_AWAY_TELL_MS: "0" };
export type Look = { at: number; outcome: string; note?: string; result?: string; why?: string; times?: number };
export type Own = { id: string; name: string; state: string; watching: boolean; endedAt: number | null; until: number; nextLookAt: number | null; lastOutcome: string | null; looks: Look[] };
export type Lists = { schedules: { id: string; name: string }[]; followUps: Own[] };
export const lists = (f: Fixture) => f.json<Lists>("/api/schedules");
export const ownOf = async (f: Fixture, id: string) => (await lists(f)).followUps.find(row => row.id === id)!;
export const looking = (request: { messages: Wire[] }) => lastUser(request).includes("quiet look at something you keep an eye on");
export const finishing = (request: { messages: Wire[] }) => lastUser(request).includes("what you were keeping an eye on for the user");
export const start = (args: Record<string, unknown> = {}): Step => ({ name: "ox_followUp_start", args: { name: "The export", where: { app: "Terminal", named: "Export" }, lookFor: "In the Terminal window Export, the export has finished", then: "Tell the user the export is ready.", every: 60, ...args } });
export const finish = (tell: boolean, found: string): Step => ({ name: "ox_followUp_finish", args: { tell, found } });
/** What each look does, call by call, and what it says at its end. */
export const looks = (model: Model, calls: (() => Step[]) | Step[], line = "Still exporting.", last?: (request: { messages: Wire[] }) => Response | undefined) => {
  const seen = { looks: 0, results: [] as string[] };
  model.plan = request => {
    if (finishing(request)) return last?.(request);
    if (!looking(request)) return undefined;
    const done = sinceUser(request), steps = typeof calls === "function" ? calls() : calls;
    if (!done.length) seen.looks++;
    seen.results = done.map(message => textOf(message.content));
    const step = steps[done.length];
    return step ? callTool(step.name, { purpose: "Look", ...step.args }) : say(line);
  };
  return seen;
};
export const run = (f: Fixture, id: string) => f.json(`/api/schedules/${id}/run`, "POST");
export async function looked(f: Fixture, id: string, count: number) {
  await run(f, id);
  const row = await f.until(() => ownOf(f, id), value => value.looks.length >= count && value.state !== "running");
  expect(row.looks).toHaveLength(count);
  return row;
}
export const background: Step = { name: "ox_computer_observe", args: { app: "Terminal", window: "Export" } };
export const script = (source: string): Step => ({ name: "execute", args: { source } });
/** A reply that is still being written until `end` is called, if nobody has stopped it by then. */
export const writing = (text: string) => {
  let send = (_bytes: ArrayBuffer) => {};
  let stopped = false;
  const body = new ReadableStream<Uint8Array>({ start(controller) { send = bytes => { if (stopped) return; controller.enqueue(new Uint8Array(bytes)); controller.close(); }; }, cancel() { stopped = true; } });
  return { reply: new Response(body, { headers: { "content-type": "text/event-stream" } }), stopped: () => stopped, send: (bytes: ArrayBuffer) => send(bytes), end: () => void say(text).arrayBuffer().then(bytes => send(bytes)) };
};

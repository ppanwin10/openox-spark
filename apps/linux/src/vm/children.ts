import { OxError, type ConversationSummary, type FunctionCall, type LinuxProfile } from "@openox/agent/linux";
import type { VMContext } from "./context";

/** Decision 0106 (OPENOX_CHILDREN): the chats this chat's agent handed a task to. The family is kept in each child's own record (`parent`); nothing else is stored. */
const limits = { running: 3, reply: 20_000, error: 200, waitDefault: 120, waitMost: 600, poll: 250, started: 2_000, halt: 5_000 };
type State = "running" | "needsUser" | "idle" | "stopped" | "failed";
type Blocked = "approval" | "reply" | "app";
interface Snapshot { id: string; title: string; state: State; updatedAt: string; blocked?: Blocked; error?: string }
type Ids = { uuid(id: number): string; number(value: string): number | undefined };

const unavailable = (message: string, recovery: string) => new OxError("delegation_unavailable", `ox.conversation.start: ${message}`, recovery);
/** At most `limits.reply` characters, never cutting a surrogate pair in two. */
const clip = (text: string) => {
  if (text.length <= limits.reply) return text;
  let end = limits.reply - 1;
  if (/[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
  return `${text.slice(0, end)}…`;
};
const textOf = (content: unknown) => typeof content === "string" ? content
  : Array.isArray(content) ? content.flatMap((part: { type?: string; text?: string }) => part?.type === "text" && part.text ? [part.text] : []).join("\n") : "";

export function childrenHandlers(context: VMContext, ids: Ids, unattended: (call: FunctionCall) => Promise<boolean>) {
  /** A chat of its own would not carry the limits of a run nobody is in (no commands, no computer, no web without approval), so such a run gets no child chats at all, before anything is looked up. */
  const attended = async (call: FunctionCall) => {
    if (await unattended(call)) throw new OxError("permission_denied", "The assistant hands tasks to child chats only in chats the user starts.", "Tell the user to ask for this in a chat.");
  };
  /** One start or send at a time for a parent, so that two at once cannot both find a free place. */
  const turns = new Map<number, Promise<unknown>>();
  const alone = <T>(parent: number, work: () => Promise<T>): Promise<T> => {
    const run = (turns.get(parent) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => undefined);
    turns.set(parent, tail);
    void tail.then(() => { if (turns.get(parent) === tail) turns.delete(parent); });
    return run;
  };

  /** What a child is doing now, from the chat's own state: a card or question waiting, working, or how its last turn ended. */
  const snapshot = async (profile: LinuxProfile, summary: ConversationSummary, withReply: boolean): Promise<Snapshot & { reply?: string }> => {
    const base = { id: ids.uuid(summary.id), title: summary.title, updatedAt: new Date(summary.lastActivity ?? summary.createdAt).toISOString() };
    const prompt = profile.pendingPrompt(summary.id);
    if (prompt) return { ...base, state: "needsUser", blocked: prompt.requiresApp ? "app" : prompt.allowsCustomAnswer ? "reply" : "approval" };
    if (profile.busy(summary.id)) return { ...base, state: "running" };
    const view = await profile.view(summary.id);
    const messages = view.messages as Array<{ role: string; content: unknown; stopReason?: string }>;
    const last = [...messages].reverse().find(message => message.role === "assistant");
    if (view.error || last?.stopReason === "error") return { ...base, state: "failed", error: String(view.error ?? "The child's last turn failed.").slice(0, limits.error) };
    const finished = last?.stopReason === "stop" || last?.stopReason === "length";
    const reply = withReply && finished ? clip(messages.slice(messages.map(message => message.role).lastIndexOf("user") + 1).filter(message => message.role === "assistant")
      .map(message => textOf(message.content)).filter(Boolean).join("\n\n").trim()) : undefined;
    return { ...base, state: finished ? "idle" : "stopped", ...(reply !== undefined ? { reply } : {}) };
  };

  /** The caller's own child: anything else (another chat, a chat of nothing) is not found. */
  const childOf = async (call: FunctionCall, value: string, action: string) => {
    const number = ids.number(value);
    const summary = number === undefined ? undefined : await call.profile.summary(number).catch(() => undefined);
    if (!summary || summary.parent !== call.chat) {
      throw new OxError("not_found", `${action}: ${value} is not a child of this chat.`, "Use an id from ox.conversation.start or ox.conversation.children.");
    }
    return summary;
  };
  /** A child that is stopped: an abort that comes before its first model request is on its way is lost, so it is repeated until the child has stopped (or a few seconds have passed). */
  const halt = async (profile: LinuxProfile, id: number) => {
    const wasRunning = await profile.stop(id);
    for (const deadline = Date.now() + limits.halt; wasRunning && profile.busy(id) && Date.now() < deadline;) {
      await Bun.sleep(limits.poll);
      await profile.stop(id).catch(() => false);
    }
    return wasRunning;
  };
  /** A submitted request flags its chat as working at once; the rest waits for that, so that a child just started is never read as idle. */
  const working = async (profile: LinuxProfile, id: number) => {
    for (const deadline = Date.now() + limits.started; Date.now() < deadline && !profile.busy(id);) await Bun.sleep(10);
  };
  /** Decision 0307: which hidden chat asked for a child, where one did. The child is the chat's all the same. */
  const from = new Map<number, number>();
  const begun = (call: FunctionCall, child: number) => { if (call.chat === call.conversationId) from.delete(child); else from.set(child, call.conversationId); };
  /** Three children working at once is the most, counted over every child of this chat (the list shows only the newest 50) and by a start and a send alike. */
  const capacity = async (call: FunctionCall, action: string) => {
    if ((await call.profile.workingChildren(call.chat)).length >= limits.running) {
      throw new OxError("delegation_limit", `${action}: at most ${limits.running} child chats can work at once.`, "Wait for one with ox.conversation.wait, or stop it with ox.conversation.stop.");
    }
  };

  return {
    /** Before a chat starts a child: a child or a temporary chat cannot, and three at a time is the most. */
    async admit(call: FunctionCall) {
      const caller = await call.profile.summary(call.chat).catch(() => undefined);
      if (!caller || caller.temporary) throw unavailable("a temporary chat can't start chats.", "Do the work in this chat.");
      if (caller.parent !== undefined) throw unavailable("a child chat can't start another chat.", "Do the work in this chat.");
      await capacity(call, "ox.conversation.start");
    },
    attended,
    alone,
    working,
    handlers: {
      "ox.conversation.send": async (call: FunctionCall) => {
        await attended(call);
        const { id: value, text } = call.args as { id: string; text: string };
        const child = await childOf(call, value, "ox.conversation.send");
        if (!text.trim()) throw new OxError("invalid_argument", "ox.conversation.send: text must not be empty.", "Write the message to send.");
        return alone(call.chat, async () => {
          if (call.profile.busy(child.id) || call.profile.pendingPrompt(child.id)) {
            throw new OxError("conflict", "ox.conversation.send: the child is still working.", "Wait for it with ox.conversation.wait, or stop it with ox.conversation.stop.");
          }
          await capacity(call, "ox.conversation.send");
          // The person may stop this chat while the send waited its turn or counted the places: nothing starts after that.
          call.signal.throwIfAborted();
          context.logs.info("conversation", `send caller=${call.conversationId} target=${child.id}`);
          begun(call, child.id);
          context.submit(child.id, text).then(result => {
            if (result.outcome === "failed") context.logs.warning("conversation", `run failed conversation=${child.id}: ${result.error}`);
          }, error => context.logs.error("conversation", `run error conversation=${child.id}: ${error instanceof Error ? error.message : String(error)}`));
          await working(call.profile, child.id);
          return { id: ids.uuid(child.id), state: "running" as const };
        });
      },
      "ox.conversation.wait": async (call: FunctionCall) => {
        await attended(call);
        const { id: value, timeoutSeconds } = call.args as { id: string; timeoutSeconds?: number };
        const first = await childOf(call, value, "ox.conversation.wait");
        const deadline = Date.now() + Math.min(timeoutSeconds ?? limits.waitDefault, limits.waitMost) * 1_000;
        // A long wait is not the agent's work time, as for a command (decision 0096).
        return call.untimed(async () => {
          for (;;) {
            call.signal.throwIfAborted();
            const now = await call.profile.summary(first.id);
            const seen = await snapshot(call.profile, now, true);
            if (seen.state !== "running" || Date.now() >= deadline) return seen;
            await Bun.sleep(Math.max(1, Math.min(limits.poll, deadline - Date.now())));
          }
        });
      },
      "ox.conversation.stop": async (call: FunctionCall) => {
        await attended(call);
        const child = await childOf(call, (call.args as { id: string }).id, "ox.conversation.stop");
        const wasRunning = await halt(call.profile, child.id);
        context.logs.info("conversation", `stop caller=${call.conversationId} target=${child.id} wasRunning=${wasRunning}`);
        return { id: ids.uuid(child.id), wasRunning };
      },
      "ox.conversation.children": async (call: FunctionCall) => {
        await attended(call);
        const family = await call.profile.childrenOf(call.chat);
        const children: Snapshot[] = [];
        for (const child of family) children.push(await snapshot(call.profile, child, false));
        return { children };
      },
    },
    begun,
    /** The person stopped this chat: its working children stop with it, however many there are. Decision 0307: not those that work beside the chat has asked; they stop with that work (`id` is its hidden chat). */
    async stopped(id: number) {
      const profile = context.profile(), beside = [...from].filter(([, worker]) => worker === id).map(([child]) => child);
      const mine = beside.length ? beside.filter(child => profile.busy(child)) : (await profile.workingChildren(id).catch(() => [])).filter(child => !from.has(child));
      await Promise.all(mine.map(child => halt(profile, child).catch(() => false)));
    },
    /** An edited message run again made `to` the chat that replaces `from`: it takes over the children. */
    async replaced(from: number, to: number) { await context.profile().reparent(from, to); },
  };
}

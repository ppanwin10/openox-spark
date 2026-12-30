import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentState, resetSource, syncContentState } from "./content-state";
import { OxError, type FunctionCall, type LinuxProfile, type ModelChoice } from "@openox/agent/linux";
import { childrenEnabled, recallEnabled } from "../config";
import { Approvals } from "./approvals";
import { childrenHandlers } from "./children";
import type { VMContext, VMFactory } from "./context";
import { thinkingLevels } from "./models-definitions";
import { recallHandler } from "./recall";
import { FunctionApprovals } from "./skills-approval";

type Selection = { provider: string; model: string; thinkingLevel: string | null };
interface ModelChange { status: "pending" | "applied" | "failed" | "cancelled"; selection: Selection; choice: ModelChoice; error: string | null; previous: ModelChoice | null }

const unavailable = "ox.conversation.delete: choose another existing conversation in the active Profile.";
const titleFrom = (text: string) => {
  const line = text.split("\n").map(value => value.trim()).find(Boolean) ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const sameChoice = (a: ModelChoice | null | undefined, b: ModelChoice | null | undefined) => (a?.provider ?? null) === (b?.provider ?? null)
  && a?.connectionId === b?.connectionId && (a?.modelId ?? null) === (b?.modelId ?? null) && ((a?.thinkingLevel ?? "off") === (b?.thinkingLevel ?? "off"));
const sameSelection = (a: Selection | undefined, b: Selection) => !!a && a.provider === b.provider && a.model === b.model && a.thinkingLevel === b.thinkingLevel;

function profilePrefix(profileID: string) {
  const compact = profileID.replaceAll("-", "").toUpperCase();
  return /^[0-9A-F]{16}/.test(compact) ? compact.slice(0, 16) : new Bun.CryptoHasher("sha256").update(profileID).digest("hex").slice(0, 16).toUpperCase();
}
export function conversationUUID(profileID: string, id: number) {
  const compact = profilePrefix(profileID) + id.toString(16).toUpperCase().padStart(16, "0");
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}
export function conversationNumber(profileID: string, value: string) {
  const compact = value.replaceAll("-", "").toUpperCase();
  if (!/^[0-9A-F]{32}$/.test(compact) || compact.slice(0, 16) !== profilePrefix(profileID)) return undefined;
  const id = Number.parseInt(compact.slice(16), 16);
  return Number.isSafeInteger(id) ? id : undefined;
}

async function runOutcome(profile: LinuxProfile, id: number) {
  const view = await profile.view(id);
  const last = [...view.messages].reverse().find(message => message.role === "assistant");
  if (view.error || last?.stopReason === "error") return "failed";
  return last?.stopReason === "stop" || last?.stopReason === "length" ? "completed" : "cancelled";
}

export const conversationsModule: VMFactory = (context: VMContext) => {
  const approvals = FunctionApprovals.for(context.paths.state);
  const policies = Approvals.for(context.paths.state);
  /** Decision 0104: the requests that a run nobody is in started in another chat (the first prompt of a chat it made, and later what it sent there), by request id and kept in memory: the person's own
   * messages in such a chat are theirs. */
  const unattendedRequests = new Set<string>();
  const markUnattended = (requestID: string) => {
    unattendedRequests.add(requestID);
    if (unattendedRequests.size > 1_000) unattendedRequests.delete(unattendedRequests.values().next().value!);
  };
  const unattended = async (call: FunctionCall) => !!policies.scheduled(call) || !!context.goalTask?.(call.conversationId)
    || await policies.discoveryRun?.(call.conversationId) === true || unattendedRequests.has(policies.requestOf(call) ?? "");
  const changes = new Map<number, ModelChange>();
  const watching = new Set<number>();
  const titlesPath = join(context.paths.state, "conversation-titles.json");
  let titles: Record<string, string> | undefined;
  const profileID = () => context.settings().profile.id;
  const loadTitles = async (): Promise<Record<string, string>> => titles ??= await readFile(titlesPath, "utf8").then(text => JSON.parse(text) as Record<string, string>, () => ({}));
  const saveTitles = async () => {
    const temporary = `${titlesPath}.${crypto.randomUUID()}`;
    await writeFile(temporary, `${JSON.stringify(titles ?? {}, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, titlesPath);
  };

  const levelsFor = (provider: string, model: string) => {
    const entry = context.providers.models.getModel(provider, model);
    return entry ? thinkingLevels(entry) : [];
  };
  const authentication = ({ provider, connectionId }: ModelChoice) => {
    const settingsPath = "Settings > Model providers";
    if (context.providers.hasKey(provider, connectionId)) return { method: "apiKey", status: "ready", settingsPath };
    if (context.providers.authKind(provider) !== "required") return { method: "none", status: "notRequired", settingsPath };
    return { method: "apiKey", status: "missingCredential", settingsPath };
  };
  const choiceOf = (selection: Selection): ModelChoice => ({ provider: selection.provider, modelId: selection.model,
    ...(selection.thinkingLevel ? { thinkingLevel: selection.thinkingLevel as ModelChoice["thinkingLevel"] } : {}) });

  const watch = async (id: number) => {
    if (watching.has(id)) return;
    watching.add(id);
    try {
      for (;;) {
        await Bun.sleep(250);
        const change = changes.get(id);
        if (!change || change.status !== "pending") return;
        const profile = context.profile();
        if (profile.busy(id)) continue;
        const outcome = await runOutcome(profile, id).catch(() => "cancelled" as const);
        if (changes.get(id) !== change) continue;
        if (outcome !== "completed") {
          Object.assign(change, { status: "cancelled", error: outcome === "failed" ? "The submission failed before the model change applied." : "The run stopped before the model change applied." });
          return;
        }
        const summary = await profile.summary(id).catch(() => undefined);
        if (!summary || !sameChoice(summary.model, change.previous)) {
          Object.assign(change, { status: "cancelled", error: summary ? "A different model was selected for this conversation." : "The conversation is no longer available." });
          return;
        }
        try {
          await profile.setModel(id, change.choice);
          change.status = "applied";
          context.logs.info("conversation", `model applied conversation=${id} provider=${change.selection.provider} model=${change.selection.model}`);
        } catch (error) { Object.assign(change, { status: "failed", error: describe(error) }); }
        return;
      }
    } finally { watching.delete(id); }
  };

  const target = (call: FunctionCall) => {
    const id = conversationNumber(profileID(), String(call.args.id));
    if (id === undefined || id === call.conversationId || id === call.chat) throw new OxError("not_found", unavailable, "Use the ID of another conversation in this Profile.");
    return id;
  };

  const ids = { uuid: (id: number) => conversationUUID(profileID(), id), number: (value: string) => conversationNumber(profileID(), value) };
  // Decision 0106: children (start extended, send, wait, stop, children), where the gate is on.
  const children = childrenEnabled() ? childrenHandlers(context, ids, unattended) : undefined;

  return {
    limitations: ["Conversation IDs used by ox.conversation and ox.schedule are UUIDs whose last 16 hex digits are the conversation number; the conversation's files are in conversations/<that number in decimal>/."],
    handlers: {
      "ox.conversation.start": async call => {
        // Decision 0106: a run nobody is in gets no child chats, asked at once and not after the start has waited its turn.
        await children?.attended(call);
        const { prompt, title } = call.args as { prompt: string; title?: string };
        if (!prompt.trim()) throw new OxError("invalid_argument", "ox.conversation.start: prompt must not be empty.", "Include the complete task in prompt.");
        const choice = context.defaultModel();
        if (!choice) throw new OxError("unavailable", "ox.conversation.start: no default model is configured.", "Ask the user to add a model provider in Settings.");
        const begin = async () => {
          const profile = call.profile;
          // Decision 0106: where children are offered, the chat is a child of this one, and the link is in its own record.
          const id = await profile.create(choice, { byAgent: true, ...children ? { parent: call.chat } : {} });
          children?.begun(call, id);
          // Decision 0084: what a relay chat's agent starts is relay work too, and cannot use the computer.
          context.relayInherit?.(call.conversationId, id);
          // Decision 0104: and the request a run nobody is in starts in it is not the person's either.
          const requestID = crypto.randomUUID();
          if (recallEnabled() && await unattended(call)) markUnattended(requestID);
          if (title?.trim()) await profile.rename(id, title.trim());
          // The person may stop this chat while the child is made: nothing starts after that, and the chat made for it goes.
          if (children && call.signal.aborted) { await profile.remove(id).catch(() => undefined); call.signal.throwIfAborted(); }
          context.logs.info("conversation", `start caller=${call.conversationId} target=${id}`);
          context.submit(id, prompt, undefined, undefined, requestID).then(result => {
            if (result.outcome === "failed") context.logs.warning("conversation", `run failed conversation=${id}: ${result.error}`);
          }, error => context.logs.error("conversation", `run error conversation=${id}: ${describe(error)}`));
          if (!children) return { id: conversationUUID(profileID(), id) };
          await children.working(profile, id);
          return { id: conversationUUID(profileID(), id), state: "running" as const };
        };
        return children ? children.alone(call.chat, async () => {
          // A start that waited its turn while the person stopped this chat makes no chat at all.
          call.signal.throwIfAborted();
          await children.admit(call);
          return begin();
        }) : begin();
      },
      "ox.conversation.delete": async call => {
        const id = target(call);
        const summary = await call.profile.summary(id).catch(() => { throw new OxError("not_found", unavailable, "Use the ID of another conversation in this Profile."); });
        const uuid = conversationUUID(profileID(), id);
        await approvals.require(call, { action: "ox.conversation.delete", title: "Delete Conversation",
          disclosure: "This removes the conversation from your history. This can't be undone.", args: { purpose: call.args.purpose, id: uuid, title: summary.title } });
        await call.profile.summary(id).catch(() => { throw new OxError("not_found", "ox.conversation.delete: the conversation is no longer available.", "List conversations again before retrying."); });
        await call.profile.remove(id);
        context.logs.info("conversation", `delete caller=${call.conversationId} target=${id}`);
        return { id: uuid, deleted: true };
      },
      "ox.conversation.rename": async call => {
        const title = String(call.args.title).trim();
        if (!title) throw new OxError("invalid_argument", "ox.conversation.rename: title must not be empty.", "Use a concise title of at most 50 characters.");
        if ([...title].length > 50) throw new OxError("invalid_argument", "ox.conversation.rename: title must contain at most 50 characters.", "Use a concise title of at most 50 characters.");
        const id = call.conversationId, profile = call.profile;
        // Decision 0307: a hidden chat has no name to give, and the one it works for keeps its own.
        if (call.chat !== id) return { renamed: false, title: (await profile.summary(call.chat)).title };
        const stored = await loadTitles();
        const current = (await profile.summary(id)).title;
        const first = (await profile.view(id)).messages.find(message => message.role === "user");
        const text = !first ? "" : typeof first.content === "string" ? first.content : first.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
        if (![titleFrom(text), "New conversation", "", stored[String(id)]].includes(current)) return { renamed: false, title: current };
        const renamed = current !== title;
        if (context.renameSuggested) {
          if (!await context.renameSuggested(id, current, title)) return { renamed: false, title: (await profile.summary(id)).title };
        } else if (renamed) await profile.rename(id, title);
        stored[String(id)] = title;
        await saveTitles();
        return { renamed, title };
      },
      "ox.conversation.model": async call => {
        const summary = await call.profile.summary(call.conversationId);
        const choice = summary.model ?? context.defaultModel();
        if (!choice) throw new OxError("unavailable", "This conversation has no model selected.", "Ask the user to choose a model in Settings.");
        const provider = context.providers.models.getProvider(choice.provider), model = context.providers.modelFor(choice);
        const change = changes.get(call.conversationId);
        return {
          provider: { id: choice.provider, name: provider?.name ?? choice.provider },
          model: { id: choice.modelId, name: model?.name ?? choice.modelId },
          supportsTools: true,
          thinkingLevel: choice.thinkingLevel && choice.thinkingLevel !== "off" ? choice.thinkingLevel : null,
          change: change ? { status: change.status, selection: change.selection, error: change.error } : null,
          authentication: authentication(choice),
        };
      },
      "ox.conversation.setModel": async call => {
        const input = (call.args as { selection: { provider: string; model: string; thinkingLevel?: string | null } }).selection;
        const id = call.chat, profile = call.profile;
        if (!context.providers.listed(input.provider) || !context.providers.models.getModel(input.provider, input.model)) {
          throw new OxError("invalid_argument", "Choose an existing provider from ox.provider.list and an exact available model ID from ox.provider.get", "List providers and models before retrying.");
        }
        if (!context.providers.configured(input.provider)) {
          throw new OxError("authentication_required", "Authenticate this provider through ox.provider.authenticate before selecting its model", "Ask the user before starting provider authentication.");
        }
        const summary = await profile.summary(id);
        const pending = changes.get(id)?.status === "pending" ? changes.get(id)!.selection : undefined;
        const current: Selection | undefined = summary.model ? { provider: summary.model.provider, model: summary.model.modelId,
          thinkingLevel: summary.model.thinkingLevel && summary.model.thinkingLevel !== "off" ? summary.model.thinkingLevel : null } : undefined;
        const previous = pending && pending.provider === input.provider && pending.model === input.model ? pending : current;
        const levels = levelsFor(input.provider, input.model);
        const requested = "thinkingLevel" in input ? input.thinkingLevel ?? null
          : previous && previous.provider === input.provider && previous.model === input.model ? previous.thinkingLevel : null;
        if (requested !== null && !levels.includes(requested)) throw new OxError("invalid_argument", "This model does not support the requested thinking level", `Use one of: ${levels.join(", ") || "null"}.`);
        const selection: Selection = { provider: input.provider, model: input.model, thinkingLevel: requested ?? (levels.includes("medium") ? "medium" : levels[0] ?? null) };
        const choice = context.providers.connections ? context.providers.validChoice(choiceOf(selection)) : choiceOf(selection);
        const changed = !sameSelection(pending ?? current, selection);
        if (!profile.busy(id)) {
          await profile.setModel(id, choice);
          changes.set(id, { status: "applied", selection, choice, error: null, previous: summary.model });
          return { status: "applied", selection, changed };
        }
        changes.set(id, { status: "pending", selection, choice, error: null, previous: summary.model });
        void watch(id);
        return { status: "pending", selection, changed };
      },
      // Decision 0104: with the gate off the function is simply not there, so the agent's tools are as they were.
      ...(recallEnabled() ? { "ox.conversation.search": recallHandler(context, ids, unattended) } : {}),
      // Decision 0106: and so are the four that follow a child.
      ...(children ? children.handlers : {}),
    },
    // Decision 0106: the person's Stop on a chat stops the children it started.
    conversationStopped: async id => { await children?.stopped(id); },
    // Decision 0106: and an edited message run again hands the children to the chat that replaces it.
    conversationReplaced: async (source, replacement) => { await children?.replaced(source, replacement); },
    conversationRemoved: async id => {
      const change = changes.get(id);
      if (change?.status === "pending") Object.assign(change, { status: "cancelled", error: "The conversation was deleted." });
      changes.delete(id);
      const stored = await loadTitles();
      if (String(id) in stored) { delete stored[String(id)]; await saveTitles(); }
    },
    content: {
      snapshot: async () => {
        const file = await contentState(titlesPath), value = file ? JSON.parse(new TextDecoder().decode(file.data)) : {};
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.entries(value).some(([id, title]) => !/^(0|[1-9][0-9]*)$/.test(id)
          || !Number.isSafeInteger(Number(id)) || typeof title !== "string" || title.length > 500)
          || JSON.stringify(value) !== JSON.stringify(await loadTitles())) throw new OxError("conflict", "The original conversation title state changed.");
        return { data: { titles: value }, files: file ? [{ path: "vm/state/conversation-titles.json", data: file.data }] : [] };
      },
      reset: async expected => {
        const file = await contentState(titlesPath), value = file ? JSON.parse(new TextDecoder().decode(file.data)) : {};
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new OxError("unavailable", "The original title owner is invalid.");
        resetSource(file, expected["vm/state/conversation-titles.json"], Object.keys(value).length === 0);
        changes.clear(); watching.clear(); titles = {};
        if (file) { await saveTitles(); await syncContentState(titlesPath); }
      },
    },
  };
};

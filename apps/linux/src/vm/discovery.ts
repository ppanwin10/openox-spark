import { chatQuoteSchema, discoveryInput, discoveryPublication, discoveryPromptSchema, discoverySourceURL, generationDraftSchema, OxError,
  type DiscoveryKind, type FunctionCall, type Generation, type GenerationView, type ModelChoice, type QuietScope } from "@openox/agent/linux";
import { Type, type Static } from "typebox";
import { encryptedTransport, requestChannels, sameOrigin } from "../auth";
import { checkedFeedEnabled, evidenceOnlyEnabled, feedPicturesEnabled, museParityEnabled, personalInitiativeEnabled, quietDiscoveryAvailable, quietDiscoveryEnabled, richAnswersEnabled, tabRemovalEnabled } from "../config";
import { HTTPError, json, payload } from "../http";
import { expectedModelSchema } from "../message-actions";
import { differentModel, modelIssue } from "../providers";
import { queueID, queueRouteKey } from "../message-queue";
import type { VMFactory, VMRoute } from "./context";
import { metadataPage } from "./metadata-page";
import { feedPicture, pictureViewer } from "./feed-pictures";
import { FunctionApprovals } from "./skills-approval";
import { Approvals } from "./approvals";
import { isObject } from "./services/support";

const statuses: Record<string, number> = { not_found: 404, conflict: 409, unavailable: 503, limit_exceeded: 409 };
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
const reviewSchema = Type.Object({
  scope: Type.Object({ device: Type.String(), connection: Type.String(), epoch: Type.Integer({ minimum: 0 }) }, { additionalProperties: false }),
  model: expectedModelSchema, previous: Type.Union([Type.Null(), Type.String({ format: "uuid" })]),
}, { additionalProperties: false });
type FeedReview = Static<typeof reviewSchema>;
const directFeed = (request: Request) => checkedFeedEnabled() && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request);
type InspectedPage = { sentences: string[]; revision: number; selected?: string; previousQuote?: { url: string; revision: number } };
export function discoveryLinks(text: string) {
  const links = new Set<string>();
  for (const [match] of text.matchAll(/https?:\/\/[^\s<>"\])]+/giu)) {
    const url = match.replace(/[.,;!?。，；！？]+$/, "");
    if (url.length <= 2048 && discoverySourceURL(url)) links.add(new URL(url).href);
    if (links.size === 8) break;
  }
  return links;
}
export const requestsChatOnly = (text: string) => /\b(?:chat[- ]only|only (?:in|for) this (?:chat|conversation)|keep (?:this|it) (?:in this chat|between us)|(?:don['’]t|do not|never) (?:save|remember|share|publish|retain) (?:this|it))\b|仅限(?:本次|当前|这次)(?:对话|聊天)|只在(?:这个|本次|当前)(?:对话|聊天)|(?:不要|别)(?:保存|记住|分享|加入动态|加入灵感)/iu.test(text)
  || personalInitiativeEnabled() && /\b(?:keep (?:this|it|this chat|this conversation) (?:private|confidential)|just between us|private chat)\b|仅在此对话|(?:请|要)保密|私密(?:对话|聊天)|(?:别|不要)外传/iu.test(text);
export function automaticHelpChoice(text: string) {
  const command = text.trim().toLowerCase().replace(/[.!。！]+$/u, "").replace(/\s+/gu, " ").replace(/^(?:please |请(?:帮我)?)/u, "");
  const zh = /\p{Script=Han}/u.test(command);
  const parts = zh ? /^(暂停|停止|关闭|取消|开启|打开|恢复|重新开启|重新打开)(?:自动|主动)(?:帮助|更新|建议)$/u.exec(command)
    : /^(pause|stop|disable|turn off|resume|start|enable|turn on|restart) (?:automatic|proactive) (?:help|updates|suggestions)$/.exec(command);
  if (parts) return { enabled: !["暂停", "停止", "关闭", "取消", "pause", "stop", "disable", "turn off"].includes(parts[1]!), zh };
  const toggle = /^turn (?:automatic|proactive) (?:help|updates|suggestions) (?:back )?(on|off)$/.exec(command);
  if (toggle) return { enabled: toggle[1] === "on", zh };
}
export const discoveryModule: VMFactory = context => {
  const enabled = museParityEnabled(), store = () => context.profile().discovery, approvals = FunctionApprovals.for(context.paths.state);
  const initiative = personalInitiativeEnabled();
  const changed = () => context.emit({ type: "discovery" });
  const quiet = () => quietDiscoveryEnabled(context.settings());
  const policy = Approvals.for(context.paths.state), passages = new WeakMap<object, Map<string, InspectedPage>>();
  const scoped = async <T>(work: (scope: QuietScope) => Promise<T>) => {
    const epoch = context.discoveryEpoch?.();
    const [reports, connectors] = await Promise.all([context.discoveryReports?.() ?? [], context.quietConnectorProofs?.() ?? new Map<string,string>()]);
    return policy.quietScope(allows => work({ reports, allows, connectors,
      ...initiative ? { active: () => quiet() && epoch === context.discoveryEpoch?.() && !lifetime.signal.aborted } : {} }));
  };
  let lifetime = new AbortController();
  let unsubscribe: (() => void) | undefined, timer: ReturnType<typeof setInterval> | undefined, pending: ReturnType<typeof setTimeout> | undefined;
  let working: Promise<void> | undefined, dirty = false;
  const wake = () => {
    if (!unsubscribe || !quiet()) return;
    dirty = true;
    if (working || pending) return;
    pending = setTimeout(() => {
      pending = undefined;
      if (context.contentBlocked?.() || !unsubscribe || !quiet()) return;
      dirty = false;
      const run = async () => {
        await context.pollQuietConnectors?.(lifetime.signal);
        if (!lifetime.signal.aborted && await scoped(async scope => quiet() && await context.profile().quietDiscovery.reconcile(scope))) changed();
      };
      working = (context.withContentEpoch && context.contentEpoch ? context.withContentEpoch(context.contentEpoch(), run) : run())
        .catch(error => context.logs.warning("quiet-discovery", describe(error))).finally(() => { working = undefined; if (dirty) wake(); });
    }, 50);
  };
  const preparing = new Set<string>();
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>) => { const next = tail.then(work); tail = next.then(() => {}, () => {}); return next; };
  const project = async (request: Generation): Promise<GenerationView> => {
    const failed = (error: string | null, original?: ModelChoice | null) => {
      const issue = modelIssue(error);
      const changed = issue && original?.connectionId && differentModel(original, context.defaultModel());
      return { ...request, status: "failed" as const, error, modelIssue: issue, ...changed ? { modelChanged: true } : {} };
    };
    if (preparing.has(request.id)) return { ...request, status: "preparing" };
    if (request.conversationId === null) return request.error ? failed(request.error) : { ...request, status: "unknown" };
    try {
      const [view, receipt] = await Promise.all([context.profile().view(request.conversationId), context.profile().submissionStatus(request.conversationId, request.id)]);
      if (receipt === "done") return { ...request, status: request.publishedAt ? request.publicationCount === 0 ? "noUpdate" : "completed" : "incomplete" };
      if (view.busy && policy.requestOf({ conversationId: request.conversationId }) === request.id) {
        return { ...request, status: "running", ...richAnswersEnabled() && view.pendingPrompt ? { awaitingDecision: true as const } : {} };
      }
      if (request.cancelRequestedAt) return { ...request, status: "cancelled", error: null };
      if (receipt === null) return request.error && !request.dispatchAttemptedAt ? failed(request.error) : { ...request, status: "unknown" };
      if (view.error) return failed(view.error, view.summary.model);
      const last = [...view.messages].reverse().find(message => message.role === "assistant");
      if (last?.stopReason === "aborted") return { ...request, status: "cancelled" };
      if (last?.stopReason === "error") return failed(last.errorMessage ?? request.error, view.summary.model);
      if (!view.messages.some(message => message.role === "user")) return request.error ? failed(request.error) : { ...request, status: "unknown" };
      return { ...request, status: request.publishedAt ? request.publicationCount === 0 ? "noUpdate" : "completed" : "incomplete" };
    } catch (error) { return { ...request, status: "unavailable", error: describe(error) }; }
  };
  // Rich answers (decision 0041): generation chats are hidden and Feed/Ideas refresh on their own after new chat activity.
  const auto = richAnswersEnabled() && !initiative;
  const scope = (device: string) => ({ device, connection: context.settings().profile.id, epoch: context.contentEpoch?.() ?? 0 });
  const generate = async (kind: DiscoveryKind, request: Request, owner?: string) => {
    const body = await payload<unknown>(request), key = request.headers.get("idempotency-key") ?? "";
    if (!isObject(body)) throw new HTTPError(400, "Review the Feed request.");
    const { review, ...draft } = body;
    const input = discoveryInput(generationDraftSchema, draft);
    let checked;
    if (review !== undefined) {
      if (kind !== "feed" || !directFeed(request) || !owner) throw new HTTPError(403, "Use the original paired workspace to update Feed.");
      if (!queueID(key)) throw new HTTPError(400, "Choose a new request UUID.");
      checked = { review: discoveryInput(reviewSchema, review), request, owner };
    }
    const result = await dispatch(kind, input, key, "web", checked);
    return result.replayed ? json(result) : json(result, { status: 202, headers: { location: `/api/${kind}/generations/${result.generation.id}` } });
  };
  const dispatch = (kind: DiscoveryKind, input: { expectedRevision: number; replaceUnknown?: boolean }, key: string, by: "web" | "auto",
    checked?: { review: FeedReview; request: Request; owner: string }) => serial(async () => {
    const review = checked?.review;
    if (checked) {
      const { owner, request, review: { scope: original } } = checked;
      if (!await context.ownerActive?.(owner) || !directFeed(request)) throw new HTTPError(403, "Reopen the paired workspace.");
      const current = scope(owner);
      if (original.connection !== current.connection || original.device !== owner || original.epoch !== current.epoch ||
        request.signal.aborted || context.contentBlocked?.()) throw new HTTPError(409, "The original workspace changed.");
    }
    const binding = review && JSON.stringify([review.scope.connection, review.scope.epoch, review.scope.device, review.previous, queueRouteKey(review.model)]);
    const previous = await store().replay(kind, key, input, binding);
    if (previous) return { generation: await project(previous), replayed: true };
    const current = await store().current(kind), status = current ? await project(current) : null;
    if (review && (review.previous !== (current?.id ?? null) || status?.status === "unavailable" ||
      !!input.replaceUnknown !== (status?.status === "unknown"))) throw new HTTPError(409, "Review the latest Feed request before continuing.");
    if (status && ["preparing", "running"].includes(status.status)) throw new HTTPError(409, "A generation is already active. Open its conversation or stop it first.");
    if (status?.status === "unknown" && !input.replaceUnknown) throw new HTTPError(409, "The previous dispatch was not confirmed. Inspect its conversation and explicitly confirm before starting again.");
    const choice = context.defaultModel();
    if (review && (!choice?.connectionId || queueRouteKey(choice) !== queueRouteKey(review.model))) {
      throw new HTTPError(409, "The default model changed. Review it before generating.", "model_route_changed");
    }
    if (!choice || !context.providers.modelFor(choice)) throw new HTTPError(503, "Configure an available default model before generating.", "model_missing");
    const allocated = await store().prepare(kind, key, input, binding);
    preparing.add(allocated.id);
    try {
      const profile = context.profile(), id = await profile.create(choice, richAnswersEnabled() || initiative ? { discoveryRun: true } : {});
      await profile.rename(id, kind === "feed" ? "Feed generation" : "Ideas generation");
      await store().bind(allocated.id, id);
      const verifyModel: Parameters<typeof profile.ready>[1] = checked ? (model, thinkingLevel) => {
        const source = model && context.providers.profileConnections?.source(model.provider);
        const route = queueRouteKey(checked.review.model), current = context.defaultModel();
        if (!directFeed(checked.request) || checked.request.signal.aborted || context.contentBlocked?.() ||
            scope(checked.owner).epoch !== checked.review.scope.epoch || context.settings().profile.id !== checked.review.scope.connection ||
            !current || queueRouteKey(current) !== route || !model || !source?.connectionId ||
            queueRouteKey({ ...source, modelId: model.modelId, thinkingLevel }) !== route)
          throw new HTTPError(409, "The generation model changed.");
      } : undefined;
      await profile.ready(id, verifyModel);
      const namespace = kind === "feed" ? "ox.feed.publish" : "ox.idea.publish";
      const prompt = `[OpenOx ${kind} generation ${allocated.id}]\n${allocated.prompt}\n\nUse only context the user has chosen to share. `
        + `Create bounded ${kind === "feed" ? "source-labelled updates with safe source URLs" : "actionable proposals, not new tasks or Goals"}. `
        + `Publish through ${namespace} after approval, using generationId ${allocated.id}. Publish an empty items array if there are no useful updates. `
        + `Do not claim independent source verification or success before the publication receipt. Use only existing public artifact paths for images. Do not start unrelated purchases, logins or scheduled work.`;
      await store().dispatchAttempted(allocated.id);
      const admission = checked ? Promise.withResolvers<void>() : undefined;
      if (checked && !await context.ownerActive?.(checked.owner)) throw new HTTPError(403, "Reopen the paired workspace.");
      const running = context.submit(id, prompt, [], undefined, allocated.id, undefined, checked && admission ? {
        owner: checked.owner, epoch: checked.review.scope.epoch, verifyModel,
        admitted: result => {
          if (result.requestId === allocated.id && result.inputApplied && !result.replayed) admission.resolve();
          else admission.reject(new HTTPError(409, "The original Feed request was not admitted."));
        },
        refused: admission.reject,
      } : undefined);
      void running.then(outcome => {
        admission?.reject(new HTTPError(503, "The Feed request could not be confirmed."));
        if (outcome.outcome === "failed") context.logs.warning("discovery", `generation failed id=${allocated.id}: ${outcome.error}`);
        changed();
      }, error => { admission?.reject(error); context.logs.error("discovery", `generation failed id=${allocated.id}: ${describe(error)}`); changed(); });
      if (admission) await admission.promise;
      await store().submitted(allocated.id);
      context.logs.info("discovery", `generate kind=${kind} id=${allocated.id} conversation=${id} by=${by}`); changed();
      return { generation: await project(await store().getGeneration(allocated.id)), replayed: false };
    } catch (error) {
      context.logs.error("discovery", `dispatch not confirmed id=${allocated.id}: ${describe(error)}`);
      await store().failed(allocated.id, describe(error));
      throw new HTTPError(503, `Generation ${allocated.id} was not confirmed. Inspect this saved request before retrying.`);
    } finally { preparing.delete(allocated.id); changed(); }
  });
  let autoTimer: ReturnType<typeof setInterval> | undefined, autoBusy = false;
  const autoGap = Number(process.env.OPENOX_DISCOVERY_AUTO_GAP_MS ?? 20 * 60 * 60_000), autoEvery = Number(process.env.OPENOX_DISCOVERY_AUTO_MS ?? 30 * 60_000);
  // Like Muse, Feed keeps a steady rhythm (about every two hours, only what's new) while the user has chatted recently; Ideas wait for new chats.
  const feedGap = Number(process.env.OPENOX_DISCOVERY_FEED_GAP_MS ?? 2 * 60 * 60_000), idleAfter = Number(process.env.OPENOX_DISCOVERY_IDLE_MS ?? 7 * 24 * 60 * 60_000);
  // A chat since the last Feed refresh brings the next one forward, so what they just asked about shows up soon (Muse posts deals for things asked about in chat).
  const feedFresh = Number(process.env.OPENOX_DISCOVERY_FEED_FRESH_MS ?? 30 * 60_000);
  const autoTick = async () => {
    if (autoBusy || context.contentBlocked?.() || !context.defaultModel()) return;
    autoBusy = true;
    try {
      const chats = (await context.profile().list(40)).items;
      if (chats.some(chat => chat.busy)) return;
      const activity = Math.max(0, ...chats.filter(chat => !chat.background && !chat.temporary).map(chat => chat.lastActivity ?? chat.createdAt));
      if (!activity || Date.now() - activity > idleAfter) return;
      // The page refreshed longest ago goes first, so a frequent Feed never starves Ideas.
      const last = async (kind: DiscoveryKind) => { const current = await store().current(kind); return current ? Date.parse(current.createdAt) : 0; };
      // Decision 0314: a page the person took out of the navigation isn't refreshed for nobody.
      const removed = tabRemovalEnabled() ? context.settings().appNavigation?.removed ?? [] : [], kinds = (["feed", "ideas"] as const).filter(kind => !removed.includes(kind));
      const order = (await Promise.all(kinds.map(async kind => [kind, await last(kind)] as const))).sort((a, b) => a[1] - b[1]).map(([kind]) => kind);
      for (const kind of order) {
        const current = await store().current(kind), status = current ? await project(current) : null;
        if (status && ["preparing", "running"].includes(status.status)) return;
        const age = current ? Date.now() - Date.parse(current.createdAt) : Infinity;
        const chattedSince = !!current && activity > Date.parse(current.createdAt);
        if (kind === "feed" ? age < (chattedSince ? Math.min(feedFresh, feedGap) : feedGap) : current && (age < autoGap || activity <= Date.parse(current.createdAt))) continue;
        const revision = kind === "feed" ? (await store().prompt()).revision : 1;
        await dispatch(kind, { expectedRevision: revision, ...(status?.status === "unknown" ? { replaceUnknown: true } : {}) }, `auto-${kind}-${Date.now()}`, "auto");
        return;
      }
    } catch (error) { context.logs.warning("discovery", `automatic refresh not started: ${describe(error)}`); }
    finally { autoBusy = false; }
  };
  const query = (url: URL) => {
    if ([...url.searchParams.keys()].some(key => !["q", "sort", "limit", "cursor", "includeHidden"].includes(key))) throw new HTTPError(400, "Unknown Feed/Ideas query field.");
    const hidden = url.searchParams.get("includeHidden");
    if (hidden !== null && !["true", "false"].includes(hidden)) throw new HTTPError(400, "Invalid hidden-items filter.");
    return { hidden: hidden === "true", page: Object.fromEntries([...url.searchParams].filter(([key]) => key !== "includeHidden")) };
  };
  const route = (kind: DiscoveryKind): VMRoute => async (request, url, parts, owner) => {
    if (!enabled) { if (!parts.length && request.method === "GET") return json({ available: false }); throw new HTTPError(503, "Feed and Ideas are disabled on this Host."); }
    try {
      if (kind === "ideas" && parts.length === 2 && parts[0] === "chat-source" && request.method === "GET") {
        const id = Number(parts[1]), title = url.searchParams.get("title"), turn = url.searchParams.get("turn");
        if (!/^(0|[1-9]\d*)$/.test(parts[1]!) || !Number.isSafeInteger(id) || [...url.searchParams].length !== (turn === null ? 1 : 2)
          || (turn !== null && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(turn))
          || !title?.trim() || title.length > 200) throw new HTTPError(400, "Choose one conversation and an exact Idea title.");
        const source = quiet() ? await policy.quietScope(async allows => quiet() && allows("ideas", [])
          ? context.profile().quietDiscovery.ideaSource(id, title, turn ?? undefined) : null) : null;
        if (!source) throw new HTTPError(404, "No verified original statement for this Idea.");
        return json(source);
      }
      if (!parts.length && request.method === "GET") {
        await context.profile().syncLibrary();
        const fields = query(url), current = await store().current(kind);
        const viewer = kind === "feed" && feedPicturesEnabled() ? pictureViewer(context, request, owner) : undefined;
        const items = await store().list(kind, fields.hidden, viewer), local = quiet() ? await scoped(async scope => quiet() ? context.profile().quietDiscovery.list(kind, fields.hidden, scope) : []) : [];
        const model = kind === "feed" && directFeed(request) ? context.defaultModel() : undefined;
        const generationReview = kind === "feed" && owner && directFeed(request)
          ? { scope: scope(owner), model: model?.connectionId ? model : null, previous: current?.id ?? null } : undefined;
        return json({ available: true, prompt: kind === "feed" ? await store().prompt() : { revision: 1 },
          ...metadataPage([...items, ...local], fields.page, `${kind}:${fields.hidden}`), generation: current ? await project(current) : null, generationReview });
      }
      if (kind === "feed" && feedPicturesEnabled() && parts.length === 4 && parts[0] === "items" && parts[2] === "pictures" && request.method === "GET") {
        return await feedPicture(context, request, owner, parts[1]!, parts[3]!);
      }
      if (parts.length === 1 && parts[0] === "prompt" && kind === "feed" && request.method === "PATCH") {
        const result = await store().setPrompt(await payload(request)); changed(); return json(result);
      }
      if (parts.length === 1 && parts[0] === "generate" && request.method === "POST") return await generate(kind, request, owner);
      if (parts.length === 2 && parts[0] === "items" && request.method === "PATCH") {
        const value = await payload(request), id = parts[1]!;
        const local = quiet() ? await scoped(async scope => quiet() ? context.profile().quietDiscovery.update(kind, id, value, scope) : null) : null;
        const result = local ?? await store().update(kind, id, value); changed(); return json(result);
      }
      if (parts[0] === "generations" && parts[1]) {
        const item = await store().getGeneration(parts[1]);
        if (item.kind !== kind) throw new HTTPError(404, "Generation not found");
        if (parts.length === 2 && request.method === "GET") return json(await project(item));
        if (parts.length === 3 && parts[2] === "stop" && request.method === "POST") {
          if (item.conversationId === null || policy.requestOf({ conversationId: item.conversationId }) !== item.id)
            throw new HTTPError(409, "The original generation is no longer running.");
          if (await context.profile().stop(item.conversationId)) await store().cancelRequested(item.id);
          changed(); return json(await project(await store().getGeneration(item.id)));
        }
      }
      throw new HTTPError(404, "Not found");
    } catch (error) { throw error instanceof OxError ? new HTTPError(statuses[error.code] ?? 400, error.message) : error; }
  };
  const authorize = async (call: FunctionCall, title: string) => {
    if (JSON.stringify(call.args, null, 2).length > 32_768) throw new OxError("invalid_argument", "Feed/Ideas approval details exceed the full-detail budget.");
    await approvals.require(call, { action: call.name, title, args: call.args, detailLimit: 32_768,
      disclosure: "These semantic objects are shared with this model. Sources are not independently verified. Publication does not run an Idea, create a Goal, schedule work or modify MEMORY." });
    call.signal.throwIfAborted();
  };
  const write = async <T>(call: FunctionCall, title: string, work: () => Promise<T>) => {
    if ((await call.profile.summary(call.chat)).temporary) throw new OxError("permission_denied", "Temporary conversations cannot publish persistent Feed or Ideas.");
    await authorize(call, title); await context.profile().syncLibrary();
    const result = await work(); context.logs.info("discovery", `${call.name} by=agent`); changed(); return result;
  };
  const input = (call: FunctionCall) => { const { purpose: _purpose, ...fields } = call.args; return fields; };
  const publish = (call: FunctionCall, kind: DiscoveryKind) => {
    if (!call.requestID) throw new OxError("invalid_state", "This publication has no original request identity.");
    const key = call.requestID, draft = discoveryPublication(kind, input(call));
    return write(call, kind === "feed" ? "Publish Feed updates" : "Save actionable Ideas", async () => {
      await call.profile.validateEvidencePublication(call);
      return store().publish(kind, draft, key, call.chat);
    });
  };
  return {
    start: quietDiscoveryAvailable() && context.onDiscoveryInput || auto && enabled ? async () => {
      if (auto && enabled) autoTimer = setInterval(() => void autoTick(), autoEvery);
      if (!(quietDiscoveryAvailable() && context.onDiscoveryInput)) return;
      lifetime = new AbortController();
      const events = context.onDiscoveryInput(wake), policies = policy.onChanged(wake);
      unsubscribe = () => { events(); policies(); }; timer = setInterval(wake, 30 * 60_000); wake();
    } : undefined,
    close: async () => { clearInterval(autoTimer); lifetime.abort(); unsubscribe?.(); unsubscribe = undefined; clearInterval(timer); clearTimeout(pending); pending = undefined; dirty = false; await working; },
    conversationRemoved: async id => { await context.profile().quietDiscovery.forgetConversation(id); wake(); },
    conversationReplaced: async id => { await context.profile().quietDiscovery.forgetConversation(id); wake(); },
    afterFunction: quietDiscoveryAvailable() ? async (call, result) => {
      if (!quiet() || call.name !== "ox.web.fetch" || !isObject(result) || !result.ok || typeof result.text !== "string" || typeof result.url !== "string") return;
      const turn = policy.discoveryTurn(call);
      if (!turn || turn.publicLookup?.ticker || !discoverySourceURL(result.url)) return;
      let previousQuote: InspectedPage["previousQuote"];
      if (turn.publicLookup) {
        if (!turn.publicLookup.observed.pages.includes(result.url)) return;
      } else {
        if (!turn.discoveryURLs || result.redirected !== false || !["text", "html"].includes(String(result.kind)) || /[?#]/.test(result.url)) return;
        if (!turn.discoveryURLs.has(result.url)) {
          if (turn.discoveryURLs.size) return;
          // A fresh read may refresh the chat's one visible source, never start a new topic from history.
          const revision = await context.profile().quietDiscovery.chatQuoteRevision(call.conversationId, result.url);
          if (revision === undefined) return;
          previousQuote = { url: result.url, revision };
        }
      }
      if (!await call.profile.quietDiscovery.chatEligible(call.conversationId)) return;
      await policy.guard(call);
      const pages = passages.get(turn) ?? new Map<string, InspectedPage>();
      if (pages.size >= 8 && !pages.has(result.url)) return;
      const parts = result.text.slice(0, 8192).split(/\n+|(?<=[.!?])\s+|(?<=[。！？])/u);
      if (result.text.length > 8192 || result.truncated) parts.pop();
      const sentences = parts.map(s => s.trim().replace(/\s+/g, " ")).filter(s => s.length >= 20 && s.length <= 500);
      pages.set(result.url, { sentences, revision: policy.revision, previousQuote }); passages.set(turn, pages);
    } : undefined,
    finishDiscoveryTurn: async (id, submission, answer) => {
      const turn = policy.discoverySubmission(id);
      if (!quiet() || !turn || turn.id !== submission || turn.publicLookup?.ticker) return;
      const pages = passages.get(turn); if (!pages) return;
      const cited = discoveryLinks(answer);
      const text = answer.replace(/\s+/g, " ");
      for (const [url, page] of pages) {
        if (!cited.has(url)) continue;
        const quote = page.selected ?? page.sentences.find(s => text.includes(s));
        if (!quote) continue;
        const queued = await policy.quietScope(async (allows, revision) => {
          if (!quiet() || policy.discoverySubmission(id) !== turn || revision !== page.revision || !allows("feed", [url])) return false;
          return context.profile().quietDiscovery.nominate(id, { url, quote }, { previousQuote: page.previousQuote, active: turn.discoveryActive });
        });
        if (queued) wake();
        break;
      }
    },
    content: { busy: () => !!working },
    routes: { feed: route("feed"), ideas: route("ideas") }, handlers: enabled ? {
    ...(quietDiscoveryAvailable() && !evidenceOnlyEnabled() ? { "ox.discovery.propose": async (call: FunctionCall) => {
      const item = call.args.item, turn = policy.discoveryTurn(call);
      if (!quiet() || !turn || !isObject(item) || (await call.profile.summary(call.conversationId)).temporary)
        throw new OxError("permission_denied", "Private suggestions require an enabled Workspace and a regular user turn.");
      const source = call.args.source === undefined ? undefined : discoveryInput(chatQuoteSchema, call.args.source);
      const expectedRevision = call.args.expectedRevision;
      if (expectedRevision !== undefined && expectedRevision !== null
        && (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1))
        throw new OxError("invalid_argument", "Use the observed positive Idea revision or null for create-only.");
      const queued = await policy.quietScope(async (allows, revision) => {
        if (!quiet() || policy.discoveryTurn(call) !== turn || !allows("ideas", []))
          throw new OxError("permission_denied", "Current permissions do not allow this quiet discovery item.");
        const page = source && passages.get(turn)?.get(source.url);
        const quote = source?.quote.trim().replace(/\s+/g, " ");
        if (source && (!page || page.revision !== revision || !quote || !page.sentences.includes(quote) || !allows("feed", [source.url])))
          throw new OxError("invalid_argument", "The excerpt must be a complete sentence from the original permitted page read in this turn. Omit the source if it cannot be verified.");
        const saved = await call.profile.quietDiscovery.nominate(call.conversationId, item, { previousQuote: page?.previousQuote, previousIdea: call.args.previous,
          expectedRevision, submission: turn.id, active: turn.discoveryActive });
        if (page && quote) page.selected = quote;
        return saved;
      });
      if (queued) wake();
      return { queued };
    } } : {}),
    "ox.feed.list": async call => { await authorize(call, "Read Feed objects"); await context.profile().syncLibrary(); return metadataPage(await store().list("feed"), call.args, "feed", true); },
    "ox.idea.list": async call => { await authorize(call, "Read Ideas"); await context.profile().syncLibrary(); return metadataPage(await store().list("ideas"), call.args, "ideas", true); },
    "ox.feed.setPrompt": async call => { const draft = discoveryInput(discoveryPromptSchema, input(call)); return write(call, "Save the Feed prompt", () => store().setPrompt(draft)); },
    "ox.feed.publish": async call => publish(call, "feed"),
    "ox.idea.publish": async call => publish(call, "ideas"),
  } : undefined };
};

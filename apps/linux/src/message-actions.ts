import { OxError } from "@openox/agent/linux";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { messageRefSchema, type MessageSubmission } from "../../../packages/agent/src/adapters/linux/message-actions";
import { messageActionLimits as limits, type MessageRef, type SubmissionProof } from "../../../packages/agent/src/adapters/linux/message-actions-contract";
import type { Host } from "./host";
import { encryptedTransport, requestChannels, sameOrigin } from "./auth";
import { deviceContinuityEnabled, museParityEnabled, nativeReplyChoicesEnabled, runSignalsEnabled, steerRunEnabled, windowViewEnabled } from "./config";
import { queueID, queueRouteKey } from "./message-queue";
import { HTTPError, json, payload } from "./http";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function messageActionError(error: OxError) {
  if (["model_route_changed", "rerun_inputs_changed", "rerun_skill_unavailable", "rerun_text_only"].includes(error.code)) {
    return new HTTPError(409, error.message, error.code);
  }
  const status = error.code === "conflict" ? 409 : error.code === "not_found" ? 404 : error.code === "invalid_argument" ? 400
    : error.code === "limit_exceeded" ? error.message.includes("source budget") ? 413 : 507 : 503;
  return new HTTPError(status, error.message);
}
function admission(request: Request) {
  if (!museParityEnabled()) throw new HTTPError(404, "Not found");
  if (!sameOrigin(request)) throw new HTTPError(403, "Use the paired workspace origin for message actions.");
}
export async function messageActionRoute(host: Host, request: Request, url: URL, id: number, parts: string[], owner: string) {
  admission(request);
  const action = parts[0], receipt = parts[1];
  if (action === "message-source" && parts.length === 1 && request.method === "GET") {
    for (const key of url.searchParams.keys()) if (!["source", "revision", "profileId", "epoch", "window"].includes(key) || url.searchParams.getAll(key).length !== 1) {
      throw new HTTPError(400, "Invalid or repeated message source parameter.");
    }
    const epoch = url.searchParams.get("epoch"), window = url.searchParams.get("window");
    const ref = { profileId: url.searchParams.get("profileId"), conversationId: id, source: url.searchParams.get("source"),
      revision: url.searchParams.get("revision"), epoch: epoch && /^(0|[1-9]\d*)$/.test(epoch) ? Number(epoch) : null };
    if (!Value.Check(messageRefSchema, ref) || window !== null && window !== "1") throw new HTTPError(400, "Choose an original canonical message source.");
    const source = await host.profile.messageActionsOwner().readSource(ref as MessageRef, host.contentEpoch);
    return json({ ...source, ...(window ? { view: await host.profile.searchView(id, Number(ref.source!.split(":")[0]), request.signal) } : {}) });
  }
  if (action === "reactions" && parts.length === 1 && request.method === "POST" && !url.search) {
    const input = await payload<Parameters<typeof host.profile.react>[1]>(request, limits.reactionBodyBytes);
    return json(await host.profile.react(id, input, owner, host.contentEpoch));
  }
  if (parts.length === 2 && receipt && uuid.test(receipt) && request.method === "GET" && !url.search) {
    if (action === "reactions") return json(await host.profile.messageActionsOwner().reactionStatus(id, receipt, owner, host.contentEpoch));
    if (action === "submissions") return json(await host.profile.messageActionsOwner().submissionStatus(id, receipt, owner));
  }
  throw new HTTPError(404, "Not found");
}

const routeChanged = () => new OxError("model_route_changed", "The original model connection could not be confirmed. Choose a model before sending.");
export const checkedQueueEnabled = () => deviceContinuityEnabled() && runSignalsEnabled() && steerRunEnabled();
export const canSendNativeReply = (request: Request) => nativeReplyChoicesEnabled() && !requestChannels.has(request) && sameOrigin(request) && encryptedTransport(request);
export const expectedModelSchema = Type.Object({ provider: Type.String(), connectionId: Type.String({ minLength: 1 }), modelId: Type.String(),
  thinkingLevel: Type.Optional(Type.String()) }, { additionalProperties: false });
const queueInput = Type.Object({
  id: Type.String(), target: Type.String(), text: Type.String({ maxLength: 100_000 }), steer: Type.Boolean(),
  attachments: Type.Array(Type.String({ maxLength: 1_000 }), { maxItems: 10 }),
  expectedModel: expectedModelSchema,
}, { additionalProperties: false });

export async function enqueueForTask(host: Host, request: Request, id: number, timeZone?: string) {
  admission(request);
  if (!checkedQueueEnabled()) throw new HTTPError(404, "Not found");
  const body = await payload<unknown>(request, limits.messageBodyBytes);
  if (!Value.Check(queueInput, body) || !queueID(body.id) || !queueID(body.target)) throw new HTTPError(400, "Choose a task and a valid waiting message.");
  const { text: raw, attachments: files, target, expectedModel, steer } = body, text = raw.trim();
  if (!text && !files.length || text.length > 100_000 || text.startsWith("/") || files.some(path => {
    const prefix = `conversations/${id}/`, name = path.slice(prefix.length);
    return !path.startsWith(prefix) || !name || name === "." || name === ".." || /[\\/\x00-\x1f\x7f]/.test(name);
  })) throw new HTTPError(400, "Use a plain message and files from this chat.");
  const run = host.ownRun(id);
  const stale = () => new HTTPError(409, "The original task changed. Review your message before sending.", "task_changed");
  if (!run || host.queueTarget(id) !== target) throw stale();
  const route = await host.queueRoute(id);
  if (queueRouteKey(expectedModel) !== route) throw routeChanged();
  if (!checkedQueueEnabled() || host.queueTarget(id) !== target || request.signal.aborted) throw stale();
  const existing = host.queue.get(body.id);
  if (host.queue.known(body.id)) {
    if (!existing || existing.chat !== id || existing.route !== route || existing.speech || existing.held ||
      existing.steer !== (steer ? run : undefined) || existing.checkedFor !== target ||
      existing.text !== text || JSON.stringify(existing.files) !== JSON.stringify(files)) throw stale();
  } else {
    if (host.queue.damaged || host.queue.full(id)) throw new HTTPError(409, "The waiting list is full or unavailable.");
    host.queueMessage(id, { id: body.id, text, files, relayed: false, route, checkedFor: target, ...timeZone ? { zone: timeZone } : {},
      ...steer ? { steer: run } : {} });
    host.logs.info("conversation", `queue conversation=${id} characters=${text.length} attachments=${files.length} checked=1 steer=${Number(steer)}`);
  }
  return json({ accepted: true, id: body.id, target, steer }, { status: existing ? 200 : 202 });
}

function offlineRoute(host: Host, expected: unknown): MessageSubmission["verifyModel"] {
  if (expected === undefined) return undefined;
  if (!deviceContinuityEnabled() || !expected || typeof expected !== "object" || Array.isArray(expected)
    || Object.keys(expected).some(key => !["provider", "connectionId", "modelId", "thinkingLevel"].includes(key))) throw routeChanged();
  const choice = expected as Record<string, unknown>;
  if (typeof choice.connectionId !== "string" || !choice.connectionId || choice.thinkingLevel !== undefined && typeof choice.thinkingLevel !== "string") throw routeChanged();
  return (model, thinkingLevel) => {
    const source = model && host.providers.profileConnections?.source(model.provider);
    if (!deviceContinuityEnabled() || !source?.connectionId || source.provider !== choice.provider || source.connectionId !== choice.connectionId
      || model?.modelId !== choice.modelId || (thinkingLevel ?? "off") !== (choice.thinkingLevel ?? "off")) throw routeChanged();
    try { host.providers.validChoice(choice); } catch { throw routeChanged(); }
  };
}

export async function messageSubmission(host: Host, request: Request, id: number, body: Record<string, unknown>, owner: string, timeZone?: string,
  onAdmitted?: () => void, checkTarget?: () => boolean, retained?: MessageSubmission["retained"]) {
  admission(request);
  if (Object.keys(body).some(key => !["text", "attachments", "reply", "afterMessage", "requestId", "expectedModel"].includes(key))
    || typeof body.requestId !== "string" || !uuid.test(body.requestId)
    || body.reply !== undefined && !Value.Check(messageRefSchema, body.reply)
    || body.text !== undefined && typeof body.text !== "string" || body.attachments !== undefined && (!Array.isArray(body.attachments)
      || body.attachments.length > 10 || body.attachments.some(path => typeof path !== "string" || path.length > 4_096 || /[\r\n\0]/.test(path)))) {
    throw new HTTPError(400, "Send only the new request, original attachment paths, canonical Reply ref and UUID request identity.");
  }
  const text = typeof body.text === "string" ? body.text.trim() : "", files = body.attachments as string[] | undefined ?? [];
  if (text.length > 100_000) throw new HTTPError(413, "Messages are limited to 100,000 characters");
  if (!text && !files.length) throw new HTTPError(400, "Write a message or attach a file");
  const afterMessage = body.afterMessage;
  if (afterMessage !== undefined && (!canSendNativeReply(request) || !Value.Check(messageRefSchema, afterMessage)
    || !Value.Check(expectedModelSchema, body.expectedModel) || body.reply !== undefined || files.length
    || text.startsWith("/") || Array.from(text).length > 80)) {
    throw new HTTPError(400, "Choose a short reply to the current message in the direct workspace.");
  }
  const requestId = body.requestId, reply = body.reply as MessageRef | undefined, content = text || "Please review the attached files.";
  const previous = await host.profile.messageActionsOwner().replayedSubmission(id, content, files, requestId, reply, owner, afterMessage, retained);
  if (previous) return json({ accepted: true, ...previous });
  if (afterMessage && (host.profile.pendingPrompt(id) || host.profile.waitingOnPerson(id) || host.queue.list(id).length))
    throw new HTTPError(409, "Review the conversation before sending another reply.");
  const route = offlineRoute(host, body.expectedModel);
  const verifyModel: MessageSubmission["verifyModel"] = checkTarget && route ? (model, level) => {
    if (!checkTarget()) throw routeChanged();
    route(model, level);
  } : route;
  if (host.profile.busy(id)) throw new HTTPError(409, "This conversation is still working. Read the original submission receipt; do not resend.");
  await host.profile.ready(id, verifyModel);
  const proof = await new Promise<SubmissionProof>((resolve, reject) => {
    let confirmed = false;
    host.submit(id, content, files, retained?.origin, requestId, undefined, { owner, epoch: host.contentEpoch, reply, afterMessage, verifyModel, retained,
      ...windowViewEnabled() && !checkTarget && !retained && !afterMessage && !requestChannels.has(request) && encryptedTransport(request) ? { windowReview: true as const } : {},
      admitted: value => { confirmed = true; if (value.inputApplied) onAdmitted?.(); resolve(value); }, refused: reject }, timeZone).then(outcome => {
      if (!confirmed) reject(new HTTPError(503, "Original submission admission is unconfirmed. Read its receipt before another send."));
      if (outcome.outcome === "failed") host.logs.warning("conversation", `message run failed conversation=${id} request=${requestId}`);
    }, reject);
  });
  host.logs.info("conversation", `message admission conversation=${id} request=${requestId} replayed=${proof.replayed} characters=${text.length} attachments=${files.length}`);
  return json({ accepted: true, ...proof }, { status: proof.inputApplied ? 202 : 200 });
}

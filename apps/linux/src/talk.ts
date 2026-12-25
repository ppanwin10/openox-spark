import { join } from "node:path";
import { Value } from "typebox/value";
import type { DeviceInfo } from "./auth";
import type { AgentTask } from "./computer";
import { checkedTalkEnabled, liveTalkEnabled, localSpeechEnabled, nativeWatchTalkEnabled, readJSON, voiceSteerEnabled } from "./config";
import type { Host } from "./host";
import { HTTPError, json, payload } from "./http";
import { expectedModelSchema, messageSubmission } from "./message-actions";
import { queueID, queueRouteKey, type QueuedMessage } from "./message-queue";
import { needsSpeechReview } from "./speech-text";
import { Approvals } from "./vm/approvals";
import { automaticHelpChoice } from "./vm/discovery";

type State = "ready" | "waiting" | "sending" | "read" | "sent" | "review" | "cancelled" | "unknown";
type Turn = {
  id: string; host: string; chat: number; title: string; owner: string; profile: string; epoch: number; at: number; state: State;
  engine: "auto" | "browser"; route: string; run?: string; lastActivity: number | null; viewer?: AgentTask; person?: number; digest?: string;
  checkedFor?: string | null; binding?: string; live?: true;
};
const stale = () => new HTTPError(409, "The original task or speech setting changed. Review your words.", "talk_changed");
const missing = () => new HTTPError(404, "This speech receipt is not available.", "talk_unknown");
const reply = (turn: Turn, status = 200) => json({ id: turn.id, host: turn.host, chat: turn.chat, title: turn.title, state: turn.state,
  target: turn.run ? "task" : "chat", engine: turn.engine, ...turn.checkedFor ? { checkedFor: turn.checkedFor } : {},
  ...turn.binding ? { watched: true } : {}, ...turn.live ? { live: true } : {} }, { status });

export class TalkTurns {
  private readonly turns = new Map<string, Turn>();
  private readonly host: Host;
  constructor(host: Host) { this.host = host; }

  clear() { this.turns.clear(); }

  private markSpeech(turn: Turn) {
    Approvals.for(join(this.host.paths.profiles, turn.profile, "vm/state")).markSpeech(turn.chat, turn.run ?? turn.id);
  }

  private finish(turn: Turn, state: State) {
    turn.state = state;
    if (this.host.queue.get(turn.id)?.speech) {
      this.host.queue.take(turn.id);
      this.host.changed(turn.chat);
    }
  }

  started(chat: number, request: string) {
    const live = this.turns.get(request);
    if (live?.live && live.chat === chat && live.state === "sending") this.markSpeech(live);
    for (const turn of this.turns.values()) if (turn.chat === chat && turn.id !== request && !turn.run &&
      (turn.state === "ready" || turn.state === "sending")) this.finish(turn, "review");
  }

  ended(chat: number, request?: string) {
    for (const turn of this.turns.values()) if (turn.chat === chat && (!request || turn.run === request) &&
      (turn.state === "ready" || turn.state === "waiting")) this.finish(turn, "review");
  }

  private async speechEngine() {
    const path = join(this.host.paths.profiles, this.host.settings.profile.id, "vm/state/voice-input.json");
    return (await readJSON<{ engine: string }>(path, { engine: "auto" })).engine;
  }

  private unchanged(turn: Turn) {
    const host = this.host, computer = host.computer, task = computer?.agentTask;
    return voiceSteerEnabled() && this.turns.get(turn.id) === turn && host.settings.profile.id === turn.profile && host.contentEpoch === turn.epoch
      && !host.relayChats.has(turn.chat) && !host.profile.pendingPrompt(turn.chat) && !host.profile.waitingOnPerson(turn.chat)
      && (turn.checkedFor === undefined || checkedTalkEnabled())
      && (!turn.live || liveTalkEnabled() && !computer?.desktop.locked && !computer?.controllers.length &&
        (turn.state !== "ready" || Date.now() - turn.at < 30_000))
      && (!turn.run || (turn.checkedFor ? host.queueTarget(turn.chat) === turn.checkedFor && host.ownRun(turn.chat) === turn.run : host.talkRun(turn.chat) === turn.run))
      && (!turn.viewer || computer?.watchedTask(turn.owner, turn.binding) === turn.viewer && computer.personEpoch === turn.person)
      && (!task || task.conversation !== turn.chat || task.state.kind === "working" && !task.asking && !computer?.desktop.locked);
  }

  private async valid(turn: Turn) {
    if (!this.unchanged(turn) || turn.engine === "auto" && !localSpeechEnabled() || await this.speechEngine() !== turn.engine
      || !(await this.host.devices.list()).some(device => device.id === turn.owner)) return false;
    const summary = await this.host.profile.summary(turn.chat);
    return !summary.archived && (turn.run !== undefined || !this.host.profile.busy(turn.chat) && turn.lastActivity === summary.lastActivity)
      && await this.host.queueRoute(turn.chat) === turn.route && this.unchanged(turn);
  }

  private async start(body: Record<string, unknown>, request: Request, device: DeviceInfo) {
    const live = liveTalkEnabled() && (body.version === 5 || body.version === 6 && nativeWatchTalkEnabled());
    const bound = body.version === 4 && nativeWatchTalkEnabled() || live && body.version === 6;
    const checked = live || bound || body.version === 3 && checkedTalkEnabled();
    const automatic = checked || body.version === 2 && localSpeechEnabled();
    const first = !checked && automatic && body.first === true && body.watch === undefined;
    const invalid = () => new HTTPError(400, "Choose one speech destination.");
    let expected: string | undefined, checkedFor: string | null | undefined;
    if (checked) {
      if (Object.keys(body).length !== 4 || !Value.Check(expectedModelSchema, body.expectedModel)) throw invalid();
      if (queueID(body.task)) checkedFor = body.task;
      else if (!bound && (body.activity === null || Number.isSafeInteger(body.activity))) checkedFor = null;
      else throw invalid();
      expected = queueRouteKey(body.expectedModel);
    } else if (body.version !== 1 && !automatic || Object.keys(body).length !== (first ? 3 : 2)) throw invalid();
    if (!(!checked && body.watch === true || typeof body.chat === "number" && Number.isSafeInteger(body.chat) && body.chat > 0)) throw invalid();
    const host = this.host, owner = device.id, computer = host.computer;
    const binding = bound ? computer?.talkBinding(request, device) : undefined;
    const viewer = bound || body.watch === true ? computer?.watchedTask(owner, binding) : undefined;
    if (bound && (!binding || !viewer || viewer.conversation !== body.chat)) throw stale();
    const person = viewer ? computer?.personEpoch : undefined;
    const chat = viewer?.conversation ?? body.chat;
    if (typeof chat !== "number") throw stale();
    const engine = await this.speechEngine();
    if (checked && engine !== "auto") throw stale();
    if (engine !== "browser" && !(automatic && engine === "auto"))
      throw new HTTPError(409, automatic ? "Choose Automatic or device speech recognition for Talk." : "Select this device’s speech recognition in Voice input.", "talk_engine");
    const run = checkedFor ? host.ownRun(chat) : host.talkRun(chat);
    if (checkedFor && (!run || host.queueTarget(chat) !== checkedFor)) throw stale();
    if (host.profile.busy(chat) && !run || viewer && !run) throw stale();
    const summary = await host.profile.summary(chat);
    if (first && (run || summary.lastActivity !== null)) throw stale();
    if (checked && (summary.temporary || summary.archived || summary.background || !checkedFor && (run || body.activity !== summary.lastActivity))) throw stale();
    const route = await host.queueRoute(chat);
    if (checked && expected !== route) throw stale();
    const turn: Turn = { id: crypto.randomUUID(), host: host.hostID, owner, chat, profile: host.settings.profile.id, epoch: host.contentEpoch,
      title: summary.title, lastActivity: summary.lastActivity, state: "ready", engine, run, at: Date.now(), route, checkedFor,
      ...viewer ? { viewer, person, binding } : {}, ...live ? { live: true as const } : {} };
    for (const prior of this.turns.values()) {
      if (prior.chat !== chat || prior.state !== "ready") continue;
      if ((prior.binding || prior.live) && !this.unchanged(prior)) this.finish(prior, "review");
      else throw new HTTPError(409, "Talk is open for this chat.", "talk_busy");
    }
    if (this.turns.size >= 256) throw new HTTPError(429, "Too many recent speech requests. Try again shortly.");
    this.turns.set(turn.id, turn);
    if ((bound || live) && request.signal.aborted || !this.unchanged(turn) || !run && host.profile.busy(chat)) { this.turns.delete(turn.id); throw stale(); }
    return reply(turn, 201);
  }

  async deliver(item: QueuedMessage) {
    const turn = this.turns.get(item.id);
    if (!turn || turn.state !== "waiting" || turn.chat !== item.chat || turn.run !== item.steer) {
      this.host.queue.take(item.id);
      return;
    }
    try {
      const allowed = await this.valid(turn);
      if (turn.state !== "waiting" || this.host.queue.get(item.id) !== item) return;
      if (!allowed || item.held) { this.finish(turn, "review"); return; }
      turn.state = "sending";
      const applied = await this.host.steer(turn.chat, item.text, [], turn.id, () => this.unchanged(turn) && !item.held);
      if (applied && turn.live) this.markSpeech(turn);
      this.finish(turn, applied ? "read" : "review");
    } catch (error) {
      this.host.logs.warning("talk", `could not confirm delivery conversation=${turn.chat} state=${turn.state} failure=${error instanceof Error ? error.name : "unknown"}`);
      this.finish(turn, turn.state === "sending" ? "unknown" : "review");
    }
  }

  async route(request: Request, parts: string[], device: DeviceInfo, timeZone?: string) {
    const owner = device.id;
    const now = Date.now();
    for (const turn of this.turns.values()) {
      if (turn.state === "ready" && now - turn.at > 90_000) this.finish(turn, "review");
      if (turn.state !== "waiting" && turn.state !== "sending" && now - turn.at > 300_000) this.turns.delete(turn.id);
    }
    if (!parts.length && request.method === "POST") {
      const body = await payload<Record<string, unknown>>(request, 1024);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new HTTPError(400, "Choose a speech destination.");
      return this.start(body, request, device);
    }
    const stopping = parts.length === 2 && parts[1] === "stop" && request.method === "POST";
    const turn = (parts.length === 1 || stopping) && queueID(parts[0]) ? this.turns.get(parts[0]) : undefined;
    if (!turn || turn.owner !== owner || turn.epoch !== this.host.contentEpoch || turn.profile !== this.host.settings.profile.id) throw missing();
    if (stopping) {
      const body = await payload<{ version?: unknown }>(request, 1024);
      if (body?.version !== 1 || Object.keys(body).length !== 1) throw new HTTPError(400, "Stop takes no message.");
      if (turn.binding || !turn.run || this.turns.get(turn.id) !== turn || !voiceSteerEnabled()) throw stale();
      if (turn.live) {
        if (!turn.checkedFor || turn.state === "cancelled" || turn.state === "review" || !await this.valid(turn) || !this.unchanged(turn)) throw stale();
      } else if (this.host.talkRun(turn.chat) !== turn.run) throw stale();
      const running = await this.host.stopConversation(turn.chat);
      if (turn.live && running && this.host.ownRun(turn.chat) === turn.run) {
        await new Promise<void>(resolve => {
          const done = () => { clearTimeout(timer); unsubscribe(); resolve(); };
          const timer = setTimeout(done, 2_000);
          const unsubscribe = this.host.subscribe(() => { if (this.host.ownRun(turn.chat) !== turn.run) done(); });
        });
      }
      return json({ stopped: running && this.host.ownRun(turn.chat) !== turn.run });
    }
    if (request.method === "DELETE") {
      if (turn.state === "ready" || turn.state === "waiting") this.finish(turn, "cancelled");
      return reply(turn);
    }
    if (request.method === "GET") {
      const state = turn.state;
      if ((state === "ready" || (turn.binding || turn.live) && state === "waiting") && !await this.valid(turn) && turn.state === state) this.finish(turn, "review");
      return reply(turn);
    }
    if (request.method !== "POST") throw missing();
    const body = await payload<{ version?: unknown; text?: unknown; final?: unknown; quality?: unknown }>(request, 20_000);
    if (turn.live) {
      if (body?.version !== 2 || Object.keys(body).length !== 4 || body.final !== true || body.quality !== "clear" ||
        typeof body.text !== "string" || body.text.length > 4000 || needsSpeechReview(body.text) || automaticHelpChoice(body.text))
        throw new HTTPError(400, "Review these words before sending.", "talk_review");
    } else if (body?.version !== 1 || Object.keys(body).length !== 2 || typeof body.text !== "string" || !body.text.trim() || body.text.length > 4_000)
      throw new HTTPError(400, "Send only the reviewed phrase.");
    const text = body.text.trim(), digest = new Bun.CryptoHasher("sha256").update(text).digest("hex");
    if (turn.digest && turn.digest !== digest) throw stale();
    if (turn.digest) return reply(turn);
    if (turn.state !== "ready") throw stale();
    const valid = await this.valid(turn);
    if (turn.state !== "ready") throw stale();
    if (!valid || turn.live && request.signal.aborted) { this.finish(turn, "review"); throw stale(); }
    if (turn.run) {
      if (this.host.queue.full(turn.chat) || this.host.queue.damaged) throw new HTTPError(409, "The waiting list is full or unavailable.", "talk_full");
      this.host.queueMessage(turn.chat, { id: turn.id, text, files: [], steer: turn.run, speech: true, relayed: false, route: turn.route });
      turn.digest = digest;
      turn.state = "waiting";
      return reply(turn, 202);
    }
    turn.digest = digest;
    turn.state = "sending";
    const [, provider, connectionId, modelId, thinkingLevel] = JSON.parse(turn.route);
    try {
      await messageSubmission(this.host, request, turn.chat, { requestId: turn.id, text, expectedModel: { provider, connectionId, modelId, thinkingLevel } },
        owner, timeZone, () => this.host.ownChat(turn.chat), () => turn.state === "sending" && this.unchanged(turn));
      turn.state = "sent";
      return reply(turn, 202);
    } catch (error) {
      this.finish(turn, error instanceof HTTPError && error.status < 500 ? "review" : "unknown");
      throw error;
    }
  }
}

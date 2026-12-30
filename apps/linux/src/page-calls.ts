import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { approvalOptions, checkedCall, OxError, scriptContracts, type FunctionCall, type FunctionHandler, type LinuxProfile, type PageCard, type PromptAnswer, type PromptField, type PromptRequest, type Step } from "@openox/agent/linux";
import { HTTPError } from "./http";
import { museParityEnabled, publicLookupEnabled } from "./config";

const services = ["ox.service.list", "ox.service.inspect", "ox.service.validate", "ox.service.invoke", "ox.service.create", "ox.service.update", "ox.service.delete", "ox.service.showPage"];
const spaces = [...services, "ox.space.data.read", "ox.space.data.write", "ox.space.data.proof"];
const catalogs = [services, spaces, [...spaces, "ox.space.source.read"]].map(names => ({
  supported: new Set(names), contracts: Object.fromEntries(Object.entries(scriptContracts(names)).filter(([, value]) => value !== null)),
}));
export const pageCatalog = () => catalogs[publicLookupEnabled() ? 2 : museParityEnabled() ? 1 : 0]!;
const argumentLimit = 1024 * 1024, resultLimit = 8 * 1024 * 1024, waitingLimit = 16, minuteLimit = 120, activeLimit = 60_000, sessionLimit = 64, closedLimit = 256;
const answerLimit = 15 * 60_000, valueLimit = 16_384, releaseLimit = 5_000;
const validSession = /^[A-Za-z0-9-]{8,64}$/;

export type PageCallFailure = { code: string; message: string; recovery: string };
type Question = { id: string; title: string; body: string; options: string[] };
export type PageInteraction = Question & ({ kind: "approval"; detail?: string } | { kind: "page"; page: string; done: string; login?: boolean } | { kind: "form"; fields: PromptField[]; submit?: string });
export type PageReply = string | { values: Record<string, string> } | null;
export type PageOutcome = { interaction: PageInteraction } | { ok: true; value: unknown; page?: PageCard } | { ok: false; error: PageCallFailure };
type Asking = { interaction: PageInteraction; flow: PageFlow; settle(answer: PromptAnswer): void };
type Source = NonNullable<FunctionCall["page"]>["source"];
type Session = { device: string; path: string; owner: number; tail: Promise<unknown>; waiting: number; times: number[]; controller: AbortController; used: number; asking?: Asking; authority?: string; source?: Source };
export type PageCallHost = { handler(name: string): FunctionHandler | undefined; profile(): LinuxProfile; released(owner: number): Promise<void>;
  authorizePage?(call: FunctionCall, previous?: string): Promise<string> };

export class PageFlow {
  readonly name: string;
  shown?: PageCard;
  private readonly stopped = new AbortController();
  readonly signal = this.stopped.signal;
  private readonly queue: PageOutcome[] = [];
  private waiter?: (outcome: PageOutcome) => void;
  constructor(name: string) { this.name = name; }
  abandon() {
    this.stopped.abort();
    const waiter = this.waiter;
    this.waiter = undefined;
    waiter?.({ ok: false, error: { code: "cancelled", message: "The page stopped waiting for the call", recovery: "" } });
  }
  push(outcome: PageOutcome) {
    const waiter = this.waiter;
    this.waiter = undefined;
    if (waiter) waiter(outcome); else this.queue.push(outcome);
  }
  next() {
    const queued = this.queue.shift();
    return queued ? Promise.resolve(queued) : new Promise<PageOutcome>(resolve => { this.waiter = resolve; });
  }
}

export function pageCallFailure(error: unknown): PageCallFailure {
  if (error instanceof OxError) return { code: error.code, message: error.message, recovery: error.recovery };
  const code = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "failed";
  return { code, message: error instanceof Error ? error.message : String(error), recovery: "Inspect the error and try again." };
}

export class PageCalls {
  private readonly sessions = new Map<string, Session>();
  private readonly closed = new Set<string>();
  /** The releases still running for pages just closed, each for up to `releaseLimit` (one stuck longer isn't waited for): until they end, content isn't idle. */
  private readonly releases = new Set<Promise<unknown>>();
  private readonly host: PageCallHost;
  private owners = 0;
  private readonly openings = new Map<string, { device: string; path: string; source: Source; expires: number }>();
  constructor(host: PageCallHost) { this.host = host; }
  get contentBusy() { return this.releases.size > 0 || [...this.sessions.values()].some(session => session.waiting > 0); }
  /** Lets the releases of pages just closed end, so a content operation about to hold the content doesn't refuse for one ending now. */
  async settle() { await Promise.all(this.releases); }
  /** A reset drops the pages still open on the Host (a tab closed or reloaded, or a device away when it went, sends no close). They aren't conversations,
   * so no conversation hook runs for them: content is closed while it resets, and the VM's pause and the reset clear what they held. It can't fail, so it
   * never stops a confirmed reset. */
  resetContent() {
    this.openings.clear();
    for (const [id, session] of this.sessions) {
      this.closed.add(`${session.device} ${id}`);
      session.controller.abort();
    }
    this.sessions.clear();
  }

  issue(device: string, path: string, source: Source) {
    if (!source) return undefined;
    for (const [id, opening] of this.openings) if (opening.expires <= Date.now()) this.openings.delete(id);
    if (this.openings.size >= closedLimit) this.openings.delete(this.openings.keys().next().value!);
    const id = randomUUID(); this.openings.set(id, { device, path, source, expires: Date.now() + answerLimit }); return id;
  }
  open(device: string, id: string, raw: string, proof?: string) {
    if (!validSession.test(id)) throw new HTTPError(400, "Send the page's session");
    if (this.closed.has(`${device} ${id}`)) throw new HTTPError(410, "This page was closed");
    const path = raw.replace(/^\/+/, "");
    if (/[\\\0]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) throw new HTTPError(400, "Invalid page path");
    if (![".html", ".htm"].includes(extname(path).toLowerCase())) throw new HTTPError(415, "Only HTML pages call services");
    let session = this.sessions.get(id);
    if (session && (session.device !== device || session.path !== path)) throw new HTTPError(409, "This session belongs to another page");
    if (!session) {
      if (this.sessions.size >= sessionLimit) this.evict();
      this.owners += 1;
      session = { device, path, owner: -this.owners, tail: Promise.resolve(), waiting: 0, times: [], controller: new AbortController(), used: Date.now() };
      if (proof !== undefined) {
        const opening = this.openings.get(proof);
        if (!opening || opening.device !== device || opening.path !== path || opening.expires <= Date.now()) throw new HTTPError(403, "This frame's original opening proof is unavailable.");
        session.source = opening.source;
      }
      this.sessions.set(id, session);
    }
    return session;
  }

  call(session: Session, name: string, args: unknown) {
    const flow = new PageFlow(name);
    try { this.admit(session, name, args); }
    catch (error) { flow.push({ ok: false, error: pageCallFailure(error) }); return flow; }
    const run = session.tail.then(() => this.run(session, name, args as Record<string, unknown>, flow));
    session.tail = run.catch(() => {});
    void run.then(value => flow.push({ ok: true, value, ...(flow.shown ? { page: flow.shown } : {}) }), (error: unknown) => flow.push({ ok: false, error: pageCallFailure(error) }))
      .finally(() => { session.waiting -= 1; session.used = Date.now(); });
    return flow;
  }

  answer(device: string, id: string, interaction: string, reply: PageReply) {
    const session = this.sessions.get(id);
    const asking = session?.device === device ? session.asking : undefined;
    if (!asking || asking.interaction.id !== interaction) throw new HTTPError(409, "This question is no longer waiting for an answer");
    const question = asking.interaction;
    if (reply === null) asking.settle({ kind: "cancelled" });
    else if (typeof reply === "string") {
      if (!question.options.includes(reply)) throw new HTTPError(400, "Choose one of the offered answers");
      asking.settle({ kind: "answer", text: reply });
    } else {
      if (question.kind !== "form") throw new HTTPError(400, "This request does not take form values");
      const values: Record<string, string> = {};
      for (const field of question.fields) {
        const value = reply.values[field.name];
        if (typeof value !== "string" || !value.trim()) {
          if (field.optional) continue;
          throw new HTTPError(400, `Enter ${field.label}`);
        }
        if (value.length > valueLimit) throw new HTTPError(400, `${field.label} is too long`);
        values[field.name] = value;
      }
      asking.settle({ kind: "values", values });
    }
    return asking.flow;
  }

  close(device: string, id: string) {
    if (validSession.test(id)) {
      this.closed.add(`${device} ${id}`);
      if (this.closed.size > closedLimit) this.closed.delete(this.closed.values().next().value!);
    }
    const session = this.sessions.get(id);
    if (!session || session.device !== device) return false;
    this.discard(id, session);
    return true;
  }

  private admit(session: Session, name: string, args: unknown) {
    const { supported } = pageCatalog();
    if (!supported.has(name)) throw new OxError("not_supported", `${name} isn't available to pages`, "Use the functions the page's ox object offers.");
    if (Buffer.byteLength(JSON.stringify(args) ?? "") > argumentLimit) throw new OxError("too_large", "HTML request exceeds 1 MiB", "Send smaller arguments.");
    checkedCall(name, args, supported);
    const now = Date.now();
    session.times = session.times.filter(time => now - time < 60_000);
    if (session.waiting >= waitingLimit || session.times.length >= minuteLimit) {
      throw new OxError("rate_limited", "HTML service call limit reached; wait before retrying", "Wait a minute, then call again.");
    }
    session.times.push(now);
    session.waiting += 1;
    session.used = now;
  }

  private discard(id: string, session: Session) {
    session.controller.abort();
    this.sessions.delete(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = Promise.race([this.host.released(session.owner).catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, releaseLimit); timer.unref?.(); })]);
    this.releases.add(release);
    void release.then(() => { clearTimeout(timer); this.releases.delete(release); });
  }

  private evict() {
    const idle = [...this.sessions].filter(([, session]) => !session.waiting).sort((a, b) => a[1].used - b[1].used)[0];
    if (!idle) throw new HTTPError(429, "Too many pages are calling services at once");
    this.discard(idle[0], idle[1]);
  }

  private async ask(session: Session, flow: PageFlow, clock: { pause(): void; resume(): void }, signal: AbortSignal, request: PromptRequest): Promise<PromptAnswer> {
    if (request.kind === "choice") throw new OxError("not_supported", "Pages can't ask for this here", "Ask Ox in a conversation instead.");
    if (signal.aborted) return { kind: "cancelled" };
    const base = { id: randomUUID(), title: request.title, body: request.body };
    const interaction: PageInteraction = request.kind === "approval" ? { ...base, kind: "approval", ...(request.detail ? { detail: request.detail } : {}), options: [...approvalOptions] }
      : request.kind === "page" ? { ...base, kind: "page", page: request.page, done: request.done, ...(request.login ? { login: true } : {}), options: [request.done] }
      : { ...base, kind: "form", fields: request.fields, ...(request.submit ? { submit: request.submit } : {}), options: [] };
    clock.pause();
    try {
      return await new Promise<PromptAnswer>(resolve => {
        const settle = (answer: PromptAnswer) => {
          clearTimeout(expiry);
          signal.removeEventListener("abort", cancel);
          if (session.asking?.interaction === interaction) session.asking = undefined;
          resolve(answer);
        };
        const cancel = () => settle({ kind: "cancelled" });
        const expiry = setTimeout(cancel, answerLimit);
        signal.addEventListener("abort", cancel, { once: true });
        session.asking = { interaction, flow, settle };
        flow.push({ interaction });
      });
    } finally { clock.resume(); }
  }

  private async run(session: Session, name: string, args: Record<string, unknown>, flow: PageFlow) {
    const cancelled = () => new OxError("cancelled", "The page closed before the call finished", "Call again if the page still needs it.");
    if (session.controller.signal.aborted || flow.signal.aborted) throw cancelled();
    const controller = new AbortController();
    const stop = () => controller.abort();
    session.controller.signal.addEventListener("abort", stop, { once: true });
    flow.signal.addEventListener("abort", stop, { once: true });
    let remaining = activeLimit, started = Date.now(), finished = false, timer = setTimeout(stop, remaining);
    const clock = {
      pause() { clearTimeout(timer); remaining -= Date.now() - started; },
      resume() { if (finished) return; started = Date.now(); timer = setTimeout(stop, Math.max(0, remaining)); },
    };
    const stopped = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    const work = async () => {
      const handler = this.host.handler(name);
      if (!handler) throw new OxError("not_supported", `${name} is not available on this Linux Host`, "Tell the user this capability is unavailable on this Host.");
      const profile = this.host.profile();
      await profile.statFile(session.path).catch(() => { throw new OxError("not_found", "The page's file no longer exists", "Reopen the page."); });
      controller.signal.throwIfAborted();
      const step: Step = { name, purpose: typeof args.purpose === "string" ? args.purpose : "", status: "running" };
      const call: FunctionCall = {
        name, args, conversationId: session.owner, chat: session.owner, signal: controller.signal, step, execution: { fetches: 0, attachments: [] }, profile,
        update: async fields => { Object.assign(step, fields); if (fields.page) flow.shown = fields.page; },
        ask: request => this.ask(session, flow, clock, controller.signal, request),
        untimed: next => next(),
        evaluate: async () => { throw new OxError("not_supported", "Pages can't run scripts through Ox", "Run the script in the page itself."); },
        page: { path: session.path, ...(session.source ? { source: session.source } : {}) },
      };
      if (this.host.authorizePage) session.authority = await this.host.authorizePage(call, session.authority);
      controller.signal.throwIfAborted();
      return handler(call);
    };
    try {
      const value = await Promise.race([work(), stopped]).catch(error => {
        if (!controller.signal.aborted) throw error;
        throw session.controller.signal.aborted || flow.signal.aborted ? cancelled() : new OxError("timeout", "The call ran longer than 60 seconds", "Ask for less, or call again.");
      });
      if (Buffer.byteLength(JSON.stringify(value ?? null)) > resultLimit) throw new OxError("too_large", "HTML response exceeds 8 MiB", "Ask for less data.");
      return value ?? null;
    } finally {
      finished = true;
      clearTimeout(timer);
      session.controller.signal.removeEventListener("abort", stop);
      flow.signal.removeEventListener("abort", stop);
    }
  }
}

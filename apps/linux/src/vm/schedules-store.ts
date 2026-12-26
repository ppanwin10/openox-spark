import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentRevision, desktopCheckSchema, goalReportSchema, goalTaskSchema, makeRoom, OxError, rollReceipts, spaceScheduleSchema, terminalCheckSchema, type DesktopCheck, type GoalRunReport, type GoalTaskBinding, type SpaceScheduleBinding, type TerminalCheck } from "@openox/agent/linux";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { nextOccurrence, validRecurrence, validTimeZone, type Recurrence } from "./schedules-recurrence";
import { contentState, resetSource, syncContentState } from "./content-state";
import { desktopProgressEnabled, taskGrantsEnabled, watchPreflightEnabled } from "../config";
import { askedInTerminal, sameAskedStep, terminalCondition, terminalLine, type AskedStep, type Blocker, type DesktopTarget } from "./follow-through";
import { taskBinding, validTaskGrant, type TaskGrant, type TaskScope } from "./task-authorization";

export type ScheduleState = "active" | "running" | "paused" | "completed" | "expired";
export type SpaceCommit = { fileId: string; requestId: string; revision: number; fingerprint: string; at: string; submissionId: string };
export type ScheduleOutcome = { kind: "succeeded"; commit?: SpaceCommit; report?: GoalRunReport; note?: string } | { kind: "cancelled" } | { kind: "failed"; message: string; retryCheck?: true };
/** Decision 0057: a condition check the user asked for in a chat; checks run quietly and the step runs in that chat. */
/** `asked`: decision 0073, the final step the person asked for, which runs without the "Run a command" card. */
export type FollowThrough = { computer: boolean; blocked: Blocker | null; finishing: boolean; asked?: AskedStep; terminalCheck?: TerminalCheck;
  desktop?: DesktopTarget; desktopCheck?: DesktopCheck; terminalApproval?: { target: string; unlock: boolean; text?: string } };
export const askedFor = (follow?: FollowThrough): AskedStep | undefined => follow?.terminalApproval?.text
  ? { app: "com.apple.Terminal", text: follow.terminalApproval.text, key: "Enter" } : follow?.asked;
export interface Schedule {
  id: string; name: string; prompt: string; services: string[]; condition: string | null; deadline: number | null; conversationId: number | null;
  recurrence: Recurrence; nextFireAt: number | null; state: ScheduleState; token: string | null; createdAt: number;
  lastRunAt: number | null; lastOutcome: ScheduleOutcome | null; lastConversationId: number | null;
  space?: SpaceScheduleBinding; lastCommit?: SpaceCommit;
  goal?: GoalTaskBinding; lastReport?: GoalRunReport;
  lastProgressReport?: Extract<GoalRunReport, { outcome: "updated" }>;
  /** Newest first; the last `scheduleLimits.runs` runs, for the scheduled-task dialog's run history. */
  runs?: ScheduleRun[];
  followThrough?: FollowThrough;
  authorization?: TaskGrant;
}
/** `asleepAt`: decision 0080, the time the run fell due while the Mac slept (it ran when the Mac woke). */
export type ScheduleRun = { at: number; outcome: ScheduleOutcome["kind"]; asleepAt?: number; note?: string };
export interface ScheduleDraft { name: string; prompt: string; services: string[]; condition: string | null; deadline: number | null; conversationId: number | null; recurrence: Recurrence; space?: SpaceScheduleBinding; goal?: GoalTaskBinding; followThrough?: FollowThrough; authorization?: TaskScope }
export interface ScheduleEdit { name: string; prompt: string; condition: string | null; deadline: number | null; recurrence: Recurrence }
type Verify = () => Promise<void>;

export const scheduleLimits = { count: 100, text: 10_000, outcome: 500, requests: 1_000, runs: 20 };
export const scheduleErrors = {
  tooMany: () => new OxError("limit_exceeded", `${scheduleLimits.count} scheduled tasks are active or paused. Delete one you no longer need, then try again.`, "Finished tasks make room by themselves. List the tasks and ask the user which active or paused one to delete."),
  invalidRecurrence: () => new OxError("invalid_argument", "Choose a valid schedule time and time zone.", "Use a supported frequency, hour 0-23, minute 0-59, and an IANA time zone such as Europe/Paris."),
  invalid: () => new OxError("invalid_argument", "The schedule is invalid.", "Check the name, prompt, condition, and deadline, then retry."),
  running: () => new OxError("conflict", "Pause this schedule before editing or running it again.", "Wait for the running check to finish."),
  missing: () => new OxError("not_found", "That schedule no longer exists.", "List schedules with ox.schedule.list before retrying."),
  future: () => new OxError("invalid_argument", "Choose a time in the future.", "Use a future time or deadline; ask the user before replacing an expired schedule."),
  conditional: () => new OxError("invalid_argument", "A schedule with a stop condition must repeat and have a deadline.", "Choose a repeat other than once and set a deadline."),
};
const interrupted = "The previous check was interrupted. Review its conversation before resuming.";
const enabled = (schedule: Schedule) => schedule.state === "active" || schedule.state === "running";
/** Nothing more happens with it (decision 0293): it ended, its access was taken back, or its time or its single run has passed. */
const ended = (schedule: Schedule, now: number) => ["completed", "expired"].includes(schedule.state) || schedule.state === "paused"
  && (!!schedule.authorization?.revokedAt || schedule.deadline !== null && schedule.deadline <= now
    || schedule.recurrence.type === "once" && (schedule.lastRunAt !== null || schedule.recurrence.fireAt <= now));
const formatOf = (schedules: readonly Schedule[]) => schedules.some(schedule => schedule.authorization) ? 5
  : schedules.some(schedule => schedule.followThrough?.terminalApproval) ? 4
  : schedules.some(schedule => schedule.followThrough?.desktop) ? 3
  : schedules.some(schedule => schedule.goal !== undefined || schedule.lastReport !== undefined
  || schedule.lastOutcome?.kind === "succeeded" && schedule.lastOutcome.report !== undefined) ? 2 : 1;
const scopedIDs = (schedules: readonly Schedule[]) => schedules.filter(s => s.authorization).map(s => s.id).sort();
function validFormat(version: unknown, schedules: readonly Schedule[], scoped?: unknown) {
  const required = formatOf(schedules);
  if (version === 5) return required === 5 && JSON.stringify(scoped) === JSON.stringify(scopedIDs(schedules));
  if (scoped !== undefined) return false;
  return version === 4 ? required === 4 : (version === 1 || version === 2 || version === 3) && version >= required;
}
const desktopTargetSchema = Type.Object({
  bundleID: Type.String({ minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9.-]+$" }),
  pid: Type.Integer({ minimum: 1, maximum: 2147483647 }),
  window: Type.String({ pattern: "^[0-9a-f]{64}$" }),
}, { additionalProperties: false });
const newApproval = () => new OxError("conflict", "Start a new Terminal watch in the original chat to approve this step.");
function requireWatch(schedule: Schedule) {
  if (schedule.authorization && (!taskGrantsEnabled() || schedule.authorization.revokedAt !== null ||
      schedule.state === "expired" || schedule.state === "completed")) throw new OxError("conflict", "This task needs new authorization.");
  const approval = schedule.followThrough?.terminalApproval;
  if (approval && (!watchPreflightEnabled() || !approval.text || !enabled(schedule))) throw newApproval();
  if (schedule.followThrough?.desktop && !desktopProgressEnabled())
    throw new OxError("conflict", "Checked desktop monitoring is unavailable. The task was not started.");
}
function validTerminalApproval(schedule: Schedule, follow: FollowThrough) {
  const value = follow.terminalApproval;
  return value === undefined || !!value && typeof value.unlock === "boolean" && typeof value.target === "string" && /^[a-f0-9]{64}$/.test(value.target) &&
    follow.computer && follow.asked === undefined && follow.desktop === undefined && schedule.deadline !== null &&
    schedule.deadline > schedule.createdAt && schedule.deadline - schedule.createdAt <= 86_400_000 &&
    schedule.recurrence.type === "interval" && schedule.recurrence.seconds <= 3_600 && schedule.services.length === 0 &&
    (value.text === undefined ? schedule.state !== "active" : typeof value.text === "string" && terminalLine(value.text) && schedule.prompt.includes(value.text));
}
const text = (value: unknown, maximum: number) => typeof value === "string" && !!value.trim() && value.length <= maximum;
const instant = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
const blockers = ["locked", "bridge", "screen", "accessibility", "off"];
const followThroughValid = (schedule: Schedule) => schedule.followThrough === undefined || !!schedule.followThrough && typeof schedule.followThrough === "object"
  && typeof schedule.followThrough.computer === "boolean" && typeof schedule.followThrough.finishing === "boolean"
  && (schedule.followThrough.blocked === null || blockers.includes(schedule.followThrough.blocked))
  && (schedule.followThrough.terminalCheck === undefined || Value.Check(terminalCheckSchema, schedule.followThrough.terminalCheck))
  && validTerminalApproval(schedule, schedule.followThrough)
  && (schedule.followThrough.desktop === undefined ? schedule.followThrough.desktopCheck === undefined
    : schedule.followThrough.computer && schedule.followThrough.asked === undefined && schedule.followThrough.terminalCheck === undefined
      && schedule.recurrence.type === "interval" && !schedule.services.length && Value.Check(desktopTargetSchema, schedule.followThrough.desktop)
      && (schedule.followThrough.desktopCheck === undefined || Value.Check(desktopCheckSchema, schedule.followThrough.desktopCheck)))
  && (schedule.followThrough.asked === undefined || !!schedule.followThrough.asked && typeof schedule.followThrough.asked === "object"
    && text(schedule.followThrough.asked.app, 200) && text(schedule.followThrough.asked.text, 4_000) && text(schedule.followThrough.asked.key, 100))
  && schedule.condition !== null && schedule.conversationId !== null && schedule.goal === undefined && schedule.space === undefined;
const commitSchema = Type.Object({
  fileId: Type.String({ minLength: 1, maxLength: 512 }), requestId: Type.String({ format: "uuid" }), submissionId: Type.String({ format: "uuid" }),
  revision: Type.Integer({ minimum: 1 }), fingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }), at: Type.String({ format: "date-time" }),
}, { additionalProperties: false });

function validated(schedules: Schedule[]) {
  if (schedules.length > scheduleLimits.count) throw scheduleErrors.tooMany();
  if (new Set(schedules.map(schedule => schedule.id)).size !== schedules.length) throw scheduleErrors.invalid();
  for (const schedule of schedules) {
    const outcome = schedule.lastOutcome;
    const valid = typeof schedule.id === "string" && /^[0-9A-F-]{36}$/.test(schedule.id) && text(schedule.name, 500) && text(schedule.prompt, scheduleLimits.text)
      && Array.isArray(schedule.services) && schedule.services.length <= 100 && schedule.services.every(service => typeof service === "string" && !!service && service.length <= 500)
      && (schedule.condition === null || text(schedule.condition, scheduleLimits.text)) && instant(schedule.deadline) && instant(schedule.nextFireAt) && instant(schedule.lastRunAt)
      && typeof schedule.createdAt === "number" && (schedule.conversationId === null || Number.isSafeInteger(schedule.conversationId))
      && (schedule.lastConversationId === null || Number.isSafeInteger(schedule.lastConversationId))
      && ["active", "running", "paused", "completed", "expired"].includes(schedule.state) && (schedule.state === "running") === (typeof schedule.token === "string")
      && (!enabled(schedule) || schedule.nextFireAt !== null) && (!["completed", "expired"].includes(schedule.state) || schedule.nextFireAt === null)
      && (schedule.condition === null || schedule.recurrence?.type !== "once" &&
        (schedule.deadline === null ? !!schedule.authorization : schedule.deadline > schedule.createdAt))
      && (outcome === null || ["succeeded", "cancelled"].includes(outcome.kind) || (outcome.kind === "failed" && text(outcome.message, scheduleLimits.outcome)))
      && !!schedule.recurrence && validRecurrence(schedule.recurrence)
      && (schedule.runs === undefined || Array.isArray(schedule.runs) && schedule.runs.length <= scheduleLimits.runs
        && schedule.runs.every(run => typeof run?.at === "number" && Number.isFinite(run.at) && ["succeeded", "cancelled", "failed"].includes(run.outcome)
          && (run.note === undefined || text(run.note, scheduleLimits.outcome))
          && (run.asleepAt === undefined || typeof run.asleepAt === "number" && Number.isFinite(run.asleepAt) && run.asleepAt <= run.at)))
      && followThroughValid(schedule) && validTaskGrant(schedule);
    if (!valid || schedule.space !== undefined && !Value.Check(spaceScheduleSchema, schedule.space)
      || schedule.lastCommit !== undefined && !Value.Check(commitSchema, schedule.lastCommit)
      || schedule.goal !== undefined && (!Value.Check(goalTaskSchema, schedule.goal) || !validTimeZone(schedule.goal.timeZone) || schedule.space !== undefined || schedule.conversationId !== null)
      || schedule.lastReport !== undefined && !Value.Check(goalReportSchema, schedule.lastReport)
      || schedule.lastProgressReport !== undefined && (!schedule.goal || !Value.Check(goalReportSchema, schedule.lastProgressReport) || schedule.lastProgressReport.outcome !== "updated")
      || outcome?.kind === "succeeded" && outcome.report !== undefined && !Value.Check(goalReportSchema, outcome.report)
      || outcome?.kind === "succeeded" && outcome.commit !== undefined && !Value.Check(commitSchema, outcome.commit)) throw scheduleErrors.invalid();
  }
  return schedules;
}

const bounded = (outcome: ScheduleOutcome): ScheduleOutcome => outcome.kind !== "failed" ? outcome
  : { kind: "failed", message: (outcome.message.trim() || "The scheduled check failed.").slice(0, scheduleLimits.outcome) };
const receiptsSchema = Type.Record(Type.String({ pattern: "^[a-f0-9]{64}$" }), Type.Object({
  fingerprint: Type.String({ pattern: "^[a-f0-9]{64}$" }), id: Type.String({ format: "uuid" }),
}, { additionalProperties: false }), { additionalProperties: false, maxProperties: scheduleLimits.requests });
type Receipts = Static<typeof receiptsSchema>;
function receipts(value: unknown): Receipts {
  const result = value === undefined ? {} : value;
  if (!Value.Check(receiptsSchema, result)) throw new Error("invalid schedule creation receipts");
  return structuredClone(result);
}

export class ScheduleStore {
  private path: string;
  private schedules: Schedule[] = [];
  private requests: Receipts = {};
  private tail: Promise<unknown> = Promise.resolve();
  private onChange: () => void;
  failure?: string;

  constructor(state: string, onChange: () => void) {
    this.path = join(state, "schedules.json");
    this.onChange = onChange;
  }

  async load() {
    try {
      const raw = await readFile(this.path, "utf8").catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; });
      const stored = raw === undefined ? { version: 1, schedules: [] } : JSON.parse(raw) as { version?: unknown; schedules?: unknown; requests?: unknown; scoped?: unknown };
      if (!Array.isArray(stored.schedules)) throw new Error("unsupported storage version");
      const schedules = validated(structuredClone(stored.schedules as Schedule[]));
      if (!validFormat(stored.version, schedules, stored.scoped)) throw new Error("Scoped schedules require their original storage version; no legacy fallback is permitted.");
      this.schedules = schedules;
      this.requests = receipts(stored.requests);
      this.failure = undefined;
    } catch (error) {
      this.failure = `Schedules could not be loaded from ${this.path}: ${error instanceof Error ? error.message : String(error)}`;
      throw error;
    }
  }

  list() {
    return [...this.schedules].sort((a, b) => (a.nextFireAt ?? Infinity) - (b.nextFireAt ?? Infinity)).map(schedule => structuredClone(schedule));
  }
  async contentSnapshot() {
    await this.tail;
    if (this.failure) throw new OxError("unavailable", "The original schedules owner is unavailable.");
    const file = await contentState(this.path);
    const source = file ? JSON.parse(new TextDecoder().decode(file.data)) : { version: 1, schedules: [] };
    if (!Array.isArray(source.schedules) || !validFormat(source.version, source.schedules, source.scoped)
      || JSON.stringify(validated(source.schedules)) !== JSON.stringify(this.schedules)
      || JSON.stringify(receipts(source.requests)) !== JSON.stringify(this.requests)) throw new OxError("conflict", "The original schedules file changed.");
    return { data: { schedules: { version: source.version, ...source.scoped ? { scoped: source.scoped } : {}, schedules: this.list(), requests: structuredClone(this.requests) } },
      files: file ? [{ path: "vm/state/schedules.json", data: file.data }] : [] };
  }
  async resetContent(expected: string | null | undefined) {
    await this.load();
    const current = await contentState(this.path);
    resetSource(current, expected, this.schedules.length === 0 && Object.keys(this.requests).length === 0);
    return this.mutate(async () => { if (current) { await this.save([], {}); await syncContentState(this.path); } });
  }
  get(id: string) {
    const schedule = this.schedules.find(entry => entry.id === id);
    return schedule && structuredClone(schedule);
  }
  due(now: number) {
    return this.list().filter(schedule => schedule.state === "active" && (schedule.deadline === null || schedule.deadline > now) && schedule.nextFireAt !== null && schedule.nextFireAt <= now)
      .sort((a, b) => a.nextFireAt! - b.nextFireAt!);
  }
  nextEnabledDate() {
    const dates = this.schedules.filter(enabled).flatMap(schedule => schedule.state === "running" ? [schedule.deadline]
      : [Math.min(schedule.nextFireAt ?? Infinity, schedule.deadline ?? Infinity)]).filter((value): value is number => value !== null && Number.isFinite(value));
    return dates.length ? Math.min(...dates) : undefined;
  }

  private mutate<T>(operation: (schedules: Schedule[]) => Promise<T> | T) {
    const next = this.tail.then(async () => {
      if (this.failure) throw new OxError("unavailable", this.failure, "Ask the user to repair or move the schedules file, then restart the Host.");
      return operation(structuredClone(this.schedules));
    });
    this.tail = next.catch(() => {});
    return next;
  }

  private async save(schedules: Schedule[], requests = this.requests) {
    for (const schedule of schedules) {
      const approval = schedule.followThrough?.terminalApproval;
      if (approval && !enabled(schedule)) delete approval.text;
    }
    validated(schedules);
    receipts(requests);
    await mkdir(join(this.path, ".."), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${crypto.randomUUID()}`;
    const version = formatOf(schedules);
    await writeFile(temporary, `${JSON.stringify({ version, ...version === 5 ? { scoped: scopedIDs(schedules) } : {}, schedules, ...(Object.keys(requests).length ? { requests } : {}) }, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.path);
    this.schedules = schedules;
    this.requests = structuredClone(requests);
    this.onChange();
  }

  private static find(schedules: Schedule[], id: string) {
    const schedule = schedules.find(entry => entry.id === id);
    if (!schedule) throw scheduleErrors.missing();
    return schedule;
  }

  create(draft: ScheduleDraft, now: number, owner?: { key: string; enabled: boolean; id?: string }, verify?: Verify) {
    if (owner && !/^[A-Za-z0-9._:-]{1,160}$/.test(owner.key)) throw new OxError("invalid_argument", "Provide a stable Idempotency-Key for schedule creation.");
    if (owner?.id !== undefined && !/^[0-9A-F-]{36}$/.test(owner.id)) throw scheduleErrors.invalid();
    const normalized = { ...draft, name: draft.name.trim(), prompt: draft.prompt.trim() };
    const key = owner ? contentRevision(owner.key) : null, fingerprint = owner ? contentRevision(JSON.stringify({ ...normalized, enabled: owner.enabled })) : null;
    return this.mutate(async schedules => {
      if (verify) await verify();
      if (key && this.requests[key]) {
        const receipt = this.requests[key]!, schedule = schedules.find(entry => entry.id === receipt.id);
        if (receipt.fingerprint !== fingerprint || !schedule || owner?.id !== undefined && receipt.id !== owner.id) throw new OxError("conflict", "This request key belongs to a different or deleted scheduled task.");
        return { schedule: structuredClone(schedule), replayed: true };
      }
      const kept = Object.fromEntries(schedules.map(schedule => [schedule.id, schedule]));
      if (!makeRoom(kept, scheduleLimits.count, schedule => ended(schedule, now), schedule => schedule.lastRunAt ?? schedule.createdAt)) throw scheduleErrors.tooMany();
      if (!validRecurrence(draft.recurrence)) throw scheduleErrors.invalidRecurrence();
      const next = nextOccurrence(draft.recurrence, now);
      if (next === undefined || (draft.deadline !== null && draft.deadline <= next)) throw scheduleErrors.future();
      const id = owner?.id ?? crypto.randomUUID().toUpperCase();
      if (schedules.some(schedule => schedule.id === id)) throw new OxError("conflict", "This scheduled task identity already exists.");
      const { authorization, ...base } = normalized;
      const schedule: Schedule = { id, ...base,
        ...authorization ? { authorization: { ...authorization, binding: taskBinding(id, base, authorization), revokedAt: null } } : {},
        nextFireAt: next, state: owner?.enabled === false ? "paused" : "active", token: null, createdAt: now, lastRunAt: null, lastOutcome: null, lastConversationId: null };
      const requests = { ...this.requests };
      if (key && fingerprint) { rollReceipts(requests, scheduleLimits.requests); requests[key] = { fingerprint, id: schedule.id }; }
      await this.save([...Object.values(kept), schedule], requests);
      return { schedule: structuredClone(schedule), replayed: false };
    });
  }

  /** `keepNext`: the time of day is unchanged, so a task that is waiting for its next turn (or for a retry) keeps that turn rather than the next one after it. */
  update(id: string, edit: ScheduleEdit, now: number, keepNext = false, verify?: Verify) {
    return this.mutate(async schedules => {
      if (verify) await verify();
      const schedule = ScheduleStore.find(schedules, id);
      if (schedule.state === "running") throw scheduleErrors.running();
      const name = edit.name.trim(), prompt = edit.prompt.trim(), condition = edit.condition?.trim() || null;
      if (schedule.followThrough?.terminalApproval) throw newApproval();
      if (schedule.authorization) throw new OxError("conflict", "Create a new task to change the approved scope.");
      if (schedule.followThrough?.desktop && (prompt !== schedule.prompt || condition !== schedule.condition || edit.recurrence.type !== "interval"))
        throw new OxError("conflict", "Start a new desktop check from the original chat to change the task.");
      if (!name || name.length > 500 || !prompt || prompt.length > scheduleLimits.text || (condition !== null && condition.length > scheduleLimits.text)) throw scheduleErrors.invalid();
      if (!validRecurrence(edit.recurrence)) throw scheduleErrors.invalidRecurrence();
      if (condition !== null && (edit.recurrence.type === "once" || edit.deadline === null)) throw scheduleErrors.conditional();
      const next = nextOccurrence(edit.recurrence, now);
      if (next === undefined || (edit.deadline !== null && edit.deadline <= next)) throw scheduleErrors.future();
      if (schedule.followThrough && (schedule.followThrough.terminalCheck || terminalCondition(schedule.condition) && askedInTerminal(schedule.followThrough.asked)) &&
        (condition !== schedule.condition || prompt !== schedule.prompt)) {
        delete schedule.followThrough.terminalCheck;
        delete schedule.followThrough.asked;
      }
      Object.assign(schedule, { name, prompt, condition, deadline: edit.deadline, recurrence: edit.recurrence, nextFireAt: keepNext && schedule.state === "active" && schedule.nextFireAt !== null ? schedule.nextFireAt : next,
        state: schedule.state === "paused" ? "paused" : "active", token: null });
      await this.save(schedules);
      return structuredClone(schedule);
    });
  }

  rebind(from: number, to: number) {
    return this.mutate(async schedules => {
      if (!schedules.some(schedule => schedule.conversationId === from || schedule.lastConversationId === from)) return;
      await this.save(schedules.map(schedule => schedule.authorization?.window || schedule.followThrough?.desktop || schedule.followThrough?.terminalApproval ? schedule : ({ ...schedule, ...(schedule.conversationId === from ? { conversationId: to } : {}),
        ...(schedule.lastConversationId === from ? { lastConversationId: to } : {}) })));
    });
  }

  /** Decision 0062: archiving a chat moves its recurring tasks to Main chat. One-time ones, follow-throughs, Goal checks and Space updates stay as they are.
   * `to` is asked only when there's something to move (it may start Main chat); without one, nothing moves and the archive is refused. */
  moveRecurring(from: number, to: () => Promise<number | null>) {
    return this.mutate(async schedules => {
      const moving = schedules.filter(schedule => !schedule.authorization?.window && schedule.conversationId === from && schedule.recurrence.type !== "once" && schedule.followThrough === undefined
        && schedule.goal === undefined && schedule.space === undefined && !["completed", "expired"].includes(schedule.state));
      if (!moving.length) return 0;
      const target = await to();
      if (target === null) throw new OxError("unavailable", "Add a model in Settings first: this chat's recurring tasks need Main chat to move to.");
      if (target === from) return 0;
      for (const schedule of moving) {
        schedule.conversationId = target;
        if (schedule.authorization && schedule.lastConversationId === from) schedule.lastConversationId = target;
      }
      await this.save(schedules);
      return moving.length;
    });
  }

  delete(id: string) {
    return this.mutate(async schedules => {
      ScheduleStore.find(schedules, id);
      await this.save(schedules.filter(schedule => schedule.id !== id));
    });
  }

  revoke(id: string, now: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      if (!schedule.authorization) throw scheduleErrors.missing();
      if (schedule.authorization.revokedAt !== null) return;
      if (schedule.state === "running") {
        schedule.lastOutcome = { kind: "cancelled" };
        schedule.lastRunAt = now;
        schedule.runs = [{ at: now, outcome: "cancelled" as const, note: "Access revoked." }, ...schedule.runs ?? []].slice(0, scheduleLimits.runs);
      }
      schedule.authorization.revokedAt = now;
      Object.assign(schedule, { state: "paused", nextFireAt: null, token: null });
      await this.save(schedules);
    });
  }

  event(id: string, token: string, key: string | undefined, verify: Verify) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      await verify();
      const grant = schedule.authorization;
      if (!grant || grant.revokedAt !== null || schedule.state !== "running" || schedule.token !== token ||
          schedule.deadline !== null && schedule.deadline <= Date.now()) throw scheduleErrors.missing();
      if (grant.lastEvent === key) return false;
      grant.lastEvent = key;
      await this.save(schedules);
      return key !== undefined;
    });
  }

  setEnabled(id: string, value: boolean, now: number, verify?: Verify) {
    return this.mutate(async schedules => {
      if (verify) await verify();
      const schedule = ScheduleStore.find(schedules, id);
      if (value && schedule.state === "running") return structuredClone(schedule);
      if (value) {
        requireWatch(schedule);
        if (schedule.deadline !== null && schedule.deadline <= now) throw scheduleErrors.future();
        const next = nextOccurrence(schedule.recurrence, now);
        if (next === undefined) throw scheduleErrors.future();
        schedule.nextFireAt = next;
      }
      schedule.state = value ? "active" : "paused";
      schedule.token = null;
      if (schedule.followThrough) schedule.followThrough = { ...schedule.followThrough, ...(value ? { blocked: null } : {}), finishing: false };
      await this.save(schedules);
      return structuredClone(schedule);
    });
  }

  /** Follow-through: the final step is under way in the chat, so a restart pauses it rather than checking again. */
  finishing(id: string, token: string | null, value: boolean) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      if (!schedule.followThrough || token !== null && (schedule.state !== "running" || schedule.token !== token)) throw scheduleErrors.invalid();
      schedule.followThrough = { ...schedule.followThrough, finishing: value };
      await this.save(schedules);
    });
  }

  /** Follow-through: what keeps it from carrying on (null once it can), and whether it has used the Mac. */
  followUpdate(id: string, change: { blocked?: Blocker | null; computer?: true; terminalCheck?: TerminalCheck; desktopCheck?: DesktopCheck }, token?: string) {
    return this.mutate(async schedules => {
      const schedule = schedules.find(entry => entry.id === id);
      if (!schedule?.followThrough || token !== undefined && (schedule.state !== "running" || schedule.token !== token)) return undefined;
      const next = { ...schedule.followThrough, ...change };
      if (next.blocked === schedule.followThrough.blocked && next.computer === schedule.followThrough.computer &&
        next.terminalCheck === schedule.followThrough.terminalCheck && next.desktopCheck === schedule.followThrough.desktopCheck) return structuredClone(schedule);
      schedule.followThrough = next;
      await this.save(schedules);
      return structuredClone(schedule);
    });
  }

  /** Follow-through: a tick while still blocked waits for the next one without a check. */
  defer(id: string, now: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      if (schedule.state !== "active") return;
      schedule.nextFireAt = nextOccurrence(schedule.recurrence, now) ?? null;
      if (schedule.nextFireAt === null) Object.assign(schedule, { state: "expired", token: null });
      await this.save(schedules);
    });
  }

  /** Decision 0094: a routine whose chat is in use tries again later; the occurrence is not used up. */
  postpone(id: string, until: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      if (schedule.state !== "active") return;
      schedule.nextFireAt = until;
      await this.save(schedules);
    });
  }

  /** Decision 0094: a claimed run that could not start, because its chat was taken in the meantime, is given back to be tried again at `until`; no run is recorded. */
  release(id: string, token: string, until: number) {
    return this.mutate(async schedules => {
      const schedule = schedules.find(entry => entry.id === id);
      if (!schedule || schedule.state !== "running" || schedule.token !== token) return;
      Object.assign(schedule, { state: "active", token: null, nextFireAt: until });
      await this.save(schedules);
    });
  }

  fireNow(id: string, now: number, verify?: Verify) {
    return this.mutate(async schedules => {
      if (verify) await verify();
      const schedule = ScheduleStore.find(schedules, id);
      requireWatch(schedule);
      if (schedule.state === "running") throw scheduleErrors.running();
      if (schedule.deadline !== null && schedule.deadline <= now) throw scheduleErrors.future();
      schedule.nextFireAt = now;
      schedule.state = "active";
      await this.save(schedules);
    });
  }

  claim(id: string, now: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      requireWatch(schedule);
      if (schedule.state !== "active" || (schedule.deadline !== null && schedule.deadline <= now)) throw scheduleErrors.missing();
      const token = crypto.randomUUID();
      Object.assign(schedule, { state: "running", token, lastConversationId: null });
      if (schedule.followThrough) schedule.followThrough = { ...schedule.followThrough, finishing: false };
      await this.save(schedules);
      return token;
    });
  }

  bind(id: string, token: string, conversationId: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      if (schedule.state !== "running" || schedule.token !== token) throw scheduleErrors.invalid();
      schedule.lastConversationId = conversationId;
      await this.save(schedules);
    });
  }

  /** `finished`: a follow-through's step already ran in its chat, so it's done even if the deadline passed meanwhile. */
  complete(id: string, token: string, now: number, finished = false) {
    return this.mutate(async schedules => {
      const schedule = schedules.find(entry => entry.id === id);
      if (!schedule || schedule.state !== "running" || schedule.token !== token || schedule.condition === null
        || (!finished && schedule.deadline !== null && schedule.deadline <= now)) throw scheduleErrors.invalid();
      Object.assign(schedule, { state: "completed", token: null, nextFireAt: null });
      await this.save(schedules);
    });
  }

  /** `gap`: decision 0073, the least time until the next check (a follow-through past its first half hour). */
  record(id: string, token: string, outcome: ScheduleOutcome, conversationId: number | null, at: number, gap = 0, asleepAt?: number) {
    return this.mutate(async schedules => {
      const schedule = schedules.find(entry => entry.id === id);
      if (!schedule) return;
      if (schedule.authorization && (schedule.token !== token || schedule.state !== "running")) return;
      const note = schedule.authorization && (outcome.kind === "failed" ? outcome.message : outcome.kind === "succeeded" ? outcome.note : undefined);
      Object.assign(schedule, { lastRunAt: at, lastOutcome: bounded(outcome), lastConversationId: conversationId,
        runs: [{ at, outcome: outcome.kind, ...note ? { note: note.slice(0, scheduleLimits.outcome) } : {}, ...asleepAt === undefined ? {} : { asleepAt } }, ...schedule.runs ?? []].slice(0, scheduleLimits.runs) });
      if (outcome.kind === "succeeded" && outcome.commit) schedule.lastCommit = outcome.commit;
      if (outcome.kind === "succeeded" && outcome.report) schedule.lastReport = outcome.report;
      if (outcome.kind === "succeeded" && outcome.report?.outcome === "updated") schedule.lastProgressReport = outcome.report;
      if (schedule.state === "running" && schedule.token === token) {
        const next = schedule.recurrence.type === "once" ? null : nextOccurrence(schedule.recurrence, at) ?? null;
        schedule.nextFireAt = next === null ? null : Math.max(next, at + gap);
        const retry = outcome.kind === "failed" && outcome.retryCheck && (schedule.followThrough?.desktop || schedule.authorization);
        schedule.state = outcome.kind !== "succeeded" && !retry ? "paused" : schedule.nextFireAt === null ? "completed" : "active";
        schedule.token = null;
      }
      if (schedule.deadline !== null && schedule.deadline <= at && schedule.state !== "completed") Object.assign(schedule, { state: "expired", token: null, nextFireAt: null });
      await this.save(schedules);
    });
  }

  /** Decision 0073: the step asked for was used by the final step holding `token`; a later final step (after a resume or Keep waiting) asks as usual.
   * Only that step, while it still holds the follow-through (pausing, deleting or a new claim drops the token), can use it. */
  spendAsked(id: string, token: string | undefined) {
    return this.mutate(async schedules => {
      const schedule = schedules.find(entry => entry.id === id);
      if (!schedule?.followThrough?.finishing || !askedFor(schedule.followThrough) || !token || schedule.token !== token) throw scheduleErrors.missing();
      if (schedule.followThrough.terminalApproval) {
        if (!watchPreflightEnabled() || schedule.state !== "running" || !schedule.deadline || schedule.deadline <= Date.now()) throw newApproval();
        delete schedule.followThrough.terminalApproval.text;
      } else delete schedule.followThrough.asked;
      await this.save(schedules);
    });
  }

  /** Decision 0073: a new wait in `chat` names `asked`; the chat's other follow-throughs with that step give it up, so resuming, renewing or enabling one
   * later can't do it again without asking. */
  dropAsked(chat: number, asked: AskedStep) {
    return this.mutate(async schedules => {
      let changed = false;
      for (const schedule of schedules) {
        if (schedule.conversationId !== chat || !schedule.followThrough?.asked || !sameAskedStep(schedule.followThrough.asked, asked)) continue;
        const { asked: _given, ...rest } = schedule.followThrough;
        schedule.followThrough = rest;
        changed = true;
      }
      if (changed) await this.save(schedules);
    });
  }

  /** Decision 0073: a follow-through that ran out of time waits again, until `deadline`, with a check now. */
  renew(id: string, deadline: number, now: number) {
    return this.mutate(async schedules => {
      const schedule = ScheduleStore.find(schedules, id);
      requireWatch(schedule);
      if (!schedule.followThrough || schedule.state !== "expired" || deadline <= now) throw scheduleErrors.invalid();
      Object.assign(schedule, { state: "active", token: null, deadline, nextFireAt: now });
      schedule.followThrough = { ...schedule.followThrough, blocked: null, finishing: false };
      await this.save(schedules);
      return structuredClone(schedule);
    });
  }

  expire(now: number) {
    return this.mutate(async schedules => {
      let changed = false;
      for (const schedule of schedules) {
        // A follow-through's step is under way in its chat; it completes or records its own outcome.
        if (!enabled(schedule) || schedule.deadline === null || schedule.deadline > now || schedule.followThrough?.finishing) continue;
        Object.assign(schedule, { state: "expired", token: null, nextFireAt: null });
        changed = true;
      }
      if (changed) await this.save(schedules);
    });
  }

  /** `followThrough`: the gate is on, so a follow-through's quiet check (it only looks) goes back to waiting; its final step may or may not have happened, so that pauses. */
  recover(followThrough = false) {
    return this.mutate(async schedules => {
      const running = schedules.filter(schedule => schedule.state === "running");
      for (const schedule of running) {
        const follow = schedule.followThrough;
        const unspent = !follow?.terminalApproval || !!follow.terminalApproval.text;
        Object.assign(schedule, followThrough && follow && !follow.finishing && unspent ? { state: "active", token: null }
          : { state: "paused", token: null, lastOutcome: { kind: "failed", message: interrupted } });
      }
      if (running.length) await this.save(schedules);
      return running.length;
    });
  }
}

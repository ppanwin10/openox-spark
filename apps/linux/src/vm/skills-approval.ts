import { OxError, type FunctionCall } from "@openox/agent/linux";
import { Approvals, alwaysApproveAnswer, approvalAnswer, recordApproval, type ChatScope } from "./approvals";
import { museParityEnabled, proactiveAgentEnabled, startWithoutCardEnabled } from "../config";
import { FollowThroughRuns } from "./follow-through";

export interface ApprovalRequest { action: string; title: string; disclosure?: string; args?: Record<string, unknown>; detailLimit?: 4_000 | 32_768;
  once?: boolean;
  /** Always ask, even where implicit planning would otherwise allow it (for example a follow-up check beyond its scope). */
  explicit?: boolean;
  /** Decision 0295: the person asked for this in their own message, so it is allowed unless their own rule says to ask or block. */
  asked?: boolean;
  /** Decision 0298: it only looks, or is everyday work where it runs, so it is allowed unless their own rule says to ask or block. */
  harmless?: boolean;
  /** Decision 0118: the shared folder the command runs in, so that the card can also be answered "Approve for this chat" (with OPENOX_APPROVE_CHAT on). */
  chat?: ChatScope;
  /** Decision 0105 (step 3, 3c): approving leads the caller to write a permission (a one-time run's consent), so the card is answered only at the Host. */
  grants?: boolean }

const stores = new Map<string, FunctionApprovals>();
const localPlanActions = new Set(["ox.todo.create", "ox.todo.update", "ox.goal.list", "ox.goal.create", "ox.goal.update"]);
const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])])) : value;

export class FunctionApprovals {
  private approvals: Approvals;
  private follows: FollowThroughRuns;

  private constructor(state: string) { this.approvals = Approvals.for(state); this.follows = FollowThroughRuns.for(state); }

  static for(state: string) {
    let store = stores.get(state);
    if (!store) { store = new FunctionApprovals(state); stores.set(state, store); }
    return store;
  }

  guard(call: FunctionCall) { return this.approvals.guard(call); }

  async require(call: FunctionCall, request: ApprovalRequest) {
    await this.approvals.load();
    const job = this.follows.get(call.conversationId)?.task;
    if (job) return job.authorize(call, request.action);
    if (museParityEnabled()) {
      const { purpose, ...rest } = request.args ?? call.args;
      const body = [typeof purpose === "string" ? purpose : "", request.disclosure ?? ""].filter(Boolean).join("\n") || request.title;
      if (proactiveAgentEnabled() && !call.page && this.approvals.submission(call) && localPlanActions.has(request.action) && !Object.hasOwn(call.args, "completed")) {
        return this.approvals.require(call, "ox.plan.capture", "ask", { title: "Manage local plans and reminders", originalAction: request.action,
          body: "Read and save local tasks, reminders and goals in this Workspace, sharing their titles and notes with the selected model. "
            + "This does not allow deletion, marking tasks complete, permanent preferences, background runs, website/account access or global memory changes.\n\n" + body,
          ...(Object.keys(rest).length ? { detail: JSON.stringify(sorted(rest), null, 2).slice(0, request.detailLimit ?? 4000) } : {}) });
      }
      // Decision 0112: starting a project does what a file write in the shared folder does, so its built-in default is Allow with the gate on, in a request the person made (not in a chat that a run nobody is in started);
      // the person's own rule, or default, still wins.
      return this.approvals.require(call, request.action, request.asked || request.harmless || request.action === "ox.code.start" && startWithoutCardEnabled() && this.approvals.byPerson(call) ? "allow" : "ask", { title: request.title, body, ...request.explicit ? { explicit: true } : {}, ...request.grants ? { grants: true } : {},
        ...request.chat ? { chat: request.chat } : {}, ...request.once ? { once: true } : {},
        ...(Object.keys(rest).length ? { detail: JSON.stringify(sorted(rest), null, 2).slice(0, request.detailLimit ?? 4000) } : {}) });
    }
    const { policy, scope } = this.approvals.resolution(request.action, "ask");
    if (policy === "block") {
      await recordApproval(call, request.action, "blockedByPolicy", scope);
      throw new OxError("permission_denied", `${request.action}: the user blocked this Action in Settings.`, "Do not bypass the policy. Ask the user to change it in Settings only if they want to allow this action.");
    }
    if (policy === "allow") { await recordApproval(call, request.action, "allowedByPolicy", scope); return; }
    const { purpose, ...rest } = request.args ?? call.args;
    const body = [typeof purpose === "string" ? purpose : "", request.disclosure ?? ""].filter(Boolean).join("\n") || request.title;
    const detail = Object.keys(rest).length ? JSON.stringify(sorted(rest), null, 2).slice(0, request.detailLimit ?? 4_000) : undefined;
    const answer = await approvalAnswer(call, request.action, scope, { kind: "approval", title: request.title, body, action: request.action, ...(detail ? { detail } : {}),
      ...(request.grants ? { grants: true as const } : {}) });
    if (answer.kind !== "answer") {
      await recordApproval(call, request.action, "cancelled", scope);
      throw new OxError("cancelled", `${request.action}: the user stopped before answering.`, "Stop. Do not reopen the request unless the user asks.");
    }
    if (answer.text === alwaysApproveAnswer) { await this.approvals.set(request.action, "allow"); await recordApproval(call, request.action, "alwaysApproved", scope); return; }
    if (answer.text !== "Approve") {
      await recordApproval(call, request.action, "denied", scope);
      throw new OxError("permission_denied", `${request.action}: the user declined.`, "Stop. Do not repeat the action unless the user asks.");
    }
    await recordApproval(call, request.action, "approved", scope);
  }
}

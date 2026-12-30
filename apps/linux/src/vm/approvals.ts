import { join } from "node:path";
import { folderRequestAction, windowImageAction, OxError, rollReceipts, type ApprovalReceipt, type FunctionCall, type HistoryPosition, type QuietSourceAllowed } from "@openox/agent/linux";
import { canonicalJSON, clone, fail, isObject, readJSONFile, Serial, sha256, writeJSONFile } from "./services/support";
import { HTTPError, json } from "../http";
import type { VMContext, VMFactory } from "./context";
import { BesideRuns } from "./beside";
import { appName } from "./app-names";
import { isMail } from "./mail-programs";
import { programName } from "./terminal-programs";
import { browserTrustEnabled, chatApprovalEnabled, codingWorkEnabled, connectedReadsEnabled, implicitPlanningEnabled, implicitPublicReadsEnabled, messageGrantsEnabled, museParityEnabled, oneSignInEnabled, startWithoutCardEnabled, personalAgentEnabled, personalInitiativeEnabled, proactiveAgentEnabled, recallEnabled, reviewCarryEnabled } from "../config";
import { metadataPage } from "./metadata-page";
import { lstat, readFile } from "node:fs/promises";
import { protocolEnabled, protocolKey, type DirectProtocol } from "./network-policy";
import { publicLookupEngines, type PublicLookup } from "./public-lookup";
import { siteOf } from "./browser/site";

export type Policy = "ask" | "allow" | "block";
export type RiskDefaults = { connectors: "some" | "ask"; web: "some" | "ask" };
interface PolicyRequest { owner: string; fingerprint: string; revision: number }
interface PolicyFile { format: 2; defaultPolicy?: Policy; sources: Record<string, Policy>; actions: Record<string, Policy>;
  muse?: { version: 1; revision: number; defaults: RiskDefaults; requests: Record<string, PolicyRequest> } }
export type PermissionChange = { operation: "default"; target: keyof RiskDefaults; value: "some" | "ask" }
  | { operation: "action" | "source"; id: string; policy: Policy | null }
  | { operation: "protocol"; id: DirectProtocol; enabled: boolean; confirm: true }
  | { operation: "reset"; object: string; confirm: true };
type RequireOptions = { title?: string; body?: string; args?: unknown; sourceURL?: string; detail?: string;
  taskAuthorization?: boolean;
  browser?: { site: string | null; capability: string; familiar: boolean }; anonymousSearch?: boolean; connection?: boolean; once?: boolean; originalAction?: string; standing?: string; explicit?: boolean;
  /** Decision 0118: with the gate on, the card is also answered "Approve for this chat", for commands in this shared folder (the command's card only). */
  chat?: ChatScope;
  /** Decision 0105 (step 3, 3c): approving leads the caller to write a permission (a one-time run's consent); with `standing`, the card is that permission.
   * Either way the card says so, so its answer is given only at the Host. */
  grants?: boolean;
  /** Decision 0296: it only reads, so what the person allowed for it holds for the agent's own follow-ups as well. */
  reads?: boolean };
const trustedBrowser = new Set(["visit", "publicPages", "read", "interact", "download"]);
type TaskScope = { id: string; expires: number; foreground: boolean; person?: boolean; /** Decision 0303: the person's answer to a card of their own request has started it (decision 0076). */ answer?: true; liveSpeech?: true;
  /** Decision 0295: nobody can answer a card here (a task's own worker), so what would ask is refused instead. */
  unattended?: true; signInSites?: Set<string>; discoveryURLs?: ReadonlySet<string>; schedule?: string; goal?: string; followUp?: boolean; publicLookup?: PublicLookup; quotePolicyRevision?: number; active?: () => boolean; grants: Set<string>; denials: Set<string>;
  discoveryActive?: () => boolean;
  /** Decision 0057: one audit record for all of a follow-through's checks (same key, same chat), so repeated checks don't each add one. */
  audit?: { key: string; conversation: number } };
const initialDefaults = (): RiskDefaults => ({ connectors: "some", web: "some" });
const ownerUnavailable = () => new HTTPError(503, "The original action policy is unavailable, changed or invalid. No permission was granted.");
/** How long one scheduled run keeps its permission scope. A person's request keeps its own until it ends (decision 0293). */
export const taskLifetime = () => Number(process.env.OX_TEST_TASK_TTL_MS) || 15 * 60_000;
/** Decision 0293: how many permission changes a repeated request is still recognized after, and how many decisions one request remembers: the oldest leave, and only ask again. */
const requestReceipts = 2_000, rememberedDecisions = 256, taskRule = "ox.schedule.execute:";
const remember = (decisions: Set<string>, key: string) => {
  if (decisions.size >= rememberedDecisions) decisions.delete(decisions.values().next().value!);
  decisions.add(key);
};
/** Decision 0114: how long after a request ended the approval it was given "for this task" to run commands can still go to the follow-up that Request changes starts. */
const carryLifetime = () => Number(process.env.OX_TEST_CARRY_TTL_MS) || 2 * 60 * 60_000;
const carriedAction = "ox.code.run";
/** Decision 0118: the shared folder a command runs in, as its card names it: the share's id, and the folder (its path and name) that it was when the person approved. */
export type ChatScope = { key: string; path: string; name: string };
/** A shared folder as the folders module holds it now, for ending the approvals that were given for another. */
export type ShareView = { id: string; path: string; name: string; writable: boolean };
type Clock = { mono: number; wall: number };
type ChatGrant = ChatScope & { given: Clock; last: Clock };
/** The fifth answer on a command's card (decision 0118); the Host refuses it when it comes through the relay. */
export const chatApprovalAnswer = "Approve for this chat";
/** The answer that writes a permanent rule (decision 0119); the Host refuses it when it comes through the relay, as it refuses a change of the rule. */
export const alwaysApproveAnswer = "Always approve";
/** The label the history keeps for what an approval for the chat lets through: free text, so that the document's shape is the one an older Host reads. */
const chatLabel = () => `${actionLabel("ox.code.run") ?? "Run a command"} · this chat`;
/** Decision 0118: two hours without a command under it, and eight in all. A test may shorten them (never lengthen them). */
const chatIdleLimit = () => Math.min(Number(process.env.OX_TEST_CHAT_TTL_MS) || Infinity, 2 * 60 * 60_000);
const chatTotalLimit = () => Math.min(Number(process.env.OX_TEST_CHAT_MAX_MS) || Infinity, 8 * 60 * 60_000);
const stamp = (): Clock => ({ mono: performance.now(), wall: Date.now() });
/** The time since `from`, as the longer of two readings: the clock that cannot be set back, and the computer's own, which moves on when the computer sleeps. A change of the clock can end an approval sooner, never later. */
const since = (from: Clock) => Math.max(performance.now() - from.mono, Date.now() - from.wall);
const shareChanged = (grant: ChatScope, shares: readonly ShareView[]) => {
  const share = shares.find(item => item.id === grant.key);
  return !share || !share.writable || share.path !== grant.path || share.name !== grant.name;
};
const permissionDenied = () => fail("permission_denied", "The permission changed, expired or was denied. No further operation is authorized; earlier effects are not undone.", "Stop. Read current permissions before asking the user to continue.");
const validRevision = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) < Number.MAX_SAFE_INTEGER;

const builtIn = new Set([
  "ox.secret.list", "ox.secret.add", "ox.secret.delete", "ox.web.search",
  "ox.service.list", "ox.service.listAttached", "ox.service.inspect", "ox.service.checkAccess", "ox.service.validate", "ox.service.create",
  "ox.service.update", "ox.service.delete", "ox.repository.connect", "ox.repository.sync", "ox.repository.enable", "ox.repository.disconnect",
  "ox.repository.conflicts", "ox.repository.resolve", "ox.service.attach", "ox.service.showPage", "ox.service.signIn", "ox.service.detach", "ox.app.repositories",
  "ox.provider.list", "ox.app.info", "ox.app.profiles", "ox.app.defaultModel", "ox.app.setDefaultModel", "ox.app.actionPolicies", "ox.app.logs", "ox.conversation.search",
]);
const labels: Record<string, string> = {
  [folderRequestAction]: "Read a folder for this request",
  [windowImageAction]: "Share one window?",
  "ox.secret.list": "List secrets", "ox.secret.add": "Add a secret", "ox.secret.delete": "Delete a secret", "ox.web.search": "Search the web",
  "ox.service.list": "Services", "ox.service.listAttached": "List attached services", "ox.service.inspect": "Inspect a service",
  "ox.service.checkAccess": "Inspect a service", "ox.service.validate": "Validate a service", "ox.service.create": "Create a service",
  "ox.service.update": "Update a service", "ox.service.delete": "Delete a service", "ox.repository.connect": "Add Repository",
  "ox.repository.conflicts": "Conflicts", "ox.repository.resolve": "Choose", "ox.repository.sync": "Sync", "ox.repository.enable": "Repositories",
  "ox.repository.disconnect": "Remove Repository", "ox.service.attach": "Attach a service", "ox.service.showPage": "Show page",
  "ox.service.signIn": "Service login", "ox.service.detach": "Detach a service", "ox.app.repositories": "Repositories",
  "ox.provider.list": "List model providers", "ox.app.info": "App info", "ox.app.profiles": "Profiles", "ox.app.defaultModel": "Default model",
  "ox.app.setDefaultModel": "Change default model", "ox.app.actionPolicies": "Actions", "ox.app.logs": "Logs", "ox.conversation.search": "Search past chats",
  "ox.network.exchange": "Make a direct connection", "ox.network.resolve": "Query an external DNS resolver",
  "ox.computer.act": "Final step in an app", "ox.computer.app": "A step in an app set to Ask", "ox.computer.delete": "Delete files",
  "ox.computer.terminal": "Run a command", "ox.computer.settings": "Change system settings", "ox.computer.install": "Install software",
  "ox.computer.trash": "Move files to the Trash", "ox.code.review": "Review finished work",
};

export const defaultPolicy = (action: string): Policy => {
  if (action.startsWith("ox.service.attach:")) return "allow";
  if (!builtIn.has(action)) return "ask";
  return action.endsWith(".delete") || action === "ox.app.logs" ? "ask" : "allow";
};
export const actionLabel = (action: string): string | undefined => labels[action] ?? functionLabels[action];
export const policies: readonly Policy[] = ["ask", "allow", "block"];

export function sourceID(action: string) {
  if (action.startsWith("ox.service.attach:")) return action.slice("ox.service.attach:".length);
  if (action.startsWith("ox.connector.background:")) return action.slice("ox.connector.background:".length);
  if (action.startsWith("ox.")) return "ox";
  for (const prefix of ["web:", "api:", "mcp:"]) if (action.startsWith(prefix)) return action.slice(prefix.length).split(":")[0] || "ox";
  const separator = action.lastIndexOf(":");
  if (separator < 0) return "ox";
  const namespace = action.slice(0, separator);
  for (const prefix of ["web:", "api:", "mcp:"]) if (namespace.startsWith(prefix)) return namespace.slice(prefix.length);
  return namespace;
}

const functionLabels: Record<string, string> = {
  "ox.plan.capture": "Manage local plans and reminders", "ox.todo.preferences": "Set default reminder time",
  "ox.schedule.create": "Create a schedule", "ox.schedule.delete": "Delete a schedule", "ox.schedule.enable": "Change a schedule", "ox.schedule.run": "Run a schedule",
  "ox.todo.create": "Create a Todo", "ox.todo.update": "Update a Todo", "ox.todo.delete": "Delete a Todo",
  "ox.watch.list": "List page watches", "ox.watch.create": "Create a page watch", "ox.watch.update": "Update a page watch", "ox.watch.delete": "Delete a page watch",
  "ox.goal.list": "List goals", "ox.goal.create": "Create a goal", "ox.goal.update": "Update a goal", "ox.goal.delete": "Delete a goal",
  "ox.library.list": "List Library metadata", "ox.library.tag": "Classify an audio artifact",
  "ox.space.list": "List Spaces", "ox.space.create": "Create a persistent Space", "ox.space.update": "Update a Space", "ox.space.delete": "Remove a Space",
  "ox.feed.list": "Read Feed objects", "ox.feed.setPrompt": "Save the Feed prompt", "ox.feed.publish": "Publish Feed updates",
  "ox.idea.list": "Read Ideas", "ox.idea.publish": "Save actionable Ideas",
  "ox.identity.get": "Read Agent identity", "ox.identity.update": "Change Agent identity", "ox.identity.setSoul": "Save Agent guidance",
  "ox.memory.propose": "Save a memory suggestion", "ox.skill.propose": "Save a Skill suggestion",
  "ox.conversation.delete": "Delete Conversation", "ox.skill.delete": "Delete a skill", "ox.provider.generate": "Run a model", "ox.provider.delete": "Delete a model provider",
  "ox.code.run": "Run a command in a shared folder", "ox.code.network": "Use the internet for a command", "ox.code.start": "Start a project in a shared folder",
};
const stores = new Map<string, Approvals>();

export function builtInActions() {
  const asked = Object.entries(functionLabels).filter(([id]) => (!["ox.plan.capture", "ox.todo.preferences"].includes(id) || proactiveAgentEnabled())
    && ((!id.startsWith("ox.todo.") && !id.startsWith("ox.watch.")
    && !["ox.memory.propose", "ox.skill.propose"].includes(id)) || personalAgentEnabled()) && (!/^ox\.(goal|library|space|feed|idea|identity|network)\./.test(id) || museParityEnabled())
    && (!id.startsWith("ox.code.") || codingWorkEnabled() && (id === "ox.code.run" || id === "ox.code.start")))
    .map(([id, label]) => ({ id, label, default: (id === "ox.code.start" && startWithoutCardEnabled() ? "allow" : "ask") as Policy }));
  const known = [...builtIn].filter(id => !(id in functionLabels) && (id !== "ox.conversation.search" || recallEnabled())).map(id => ({ id, label: labels[id] ?? id, default: defaultPolicy(id) }));
  return [...asked, ...known].map(action => ({ ...action, group: action.id.split(".")[1] ?? "app" }));
}

export interface ApprovalEntry { action: string; policy: Policy; kind: "service" | "browser" | "function"; label: string; target: string | null }

export function describeAction(action: string, policy: Policy): ApprovalEntry {
  if (action.startsWith("ox.web.browser:")) return { action, policy, kind: "browser", label: "Browser", target: action.slice("ox.web.browser:".length) };
  if (action.startsWith("ox.service.attach:")) return { action, policy, kind: "service", label: "Attach", target: action.slice("ox.service.attach:".length) };
  if (action.startsWith("ox.computer.send:")) return { action, policy, kind: "function", label: "Send messages", target: action.slice("ox.computer.send:".length) };
  if (action.startsWith("ox.")) return { action, policy, kind: "function", label: functionLabels[action] ?? actionLabel(action) ?? action, target: null };
  const separator = action.lastIndexOf(":");
  return { action, policy, kind: "service", label: separator < 0 ? action : action.slice(separator + 1), target: sourceID(action) };
}
const auditRequests = new WeakMap<FunctionCall, string>();
export async function recordApproval(call: FunctionCall, action: string, decision: ApprovalReceipt["decision"], scope: ApprovalReceipt["scope"], sourceURL?: string,
  audit?: { key: string; conversation: number }, label?: string) {
  if (!museParityEnabled()) return;
  let request = audit?.key ?? call.requestID ?? auditRequests.get(call);
  if (!request) { request = crypto.randomUUID(); auditRequests.set(call, request); }
  const named = /^ox\.[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(action);
  const browser = action.startsWith("ox.web.browser:");
  const safeAction = named ? action : browser ? "browserAccess" : "serviceAction";
  const rawSource = sourceURL ?? (browser ? action.slice("ox.web.browser:".length) : sourceID(action));
  let source: string | null = null;
  if (rawSource !== "ox") {
    try {
      const url = new URL(rawSource.includes("://") ? rawSource : `https://${rawSource}`);
      if (["http:", "https:"].includes(url.protocol) && /^[A-Za-z0-9.-]+$/.test(url.hostname)) source = url.origin;
    } catch { source = null; }
  }
  const origin = call.page || call.conversationId < 0 ? "page" : "conversation";
  await call.profile.approvalHistory.record({ action: safeAction, label: label ?? (named ? actionLabel(action) ?? safeAction : browser ? "Browser access" : "Service action"),
    source, decision, scope, conversationId: origin === "conversation" ? audit?.conversation ?? call.chat ?? call.conversationId : null, origin },
  `${request}:${sha256(action)}:${safeAction}:${source ?? ""}:${decision}:${scope}`);
}
export async function approvalAnswer(call: FunctionCall, action: string, scope: ApprovalReceipt["scope"], request: Parameters<FunctionCall["ask"]>[0], sourceURL?: string) {
  try { return await call.untimed(() => call.ask(request)); }
  catch (error) {
    if (call.signal.aborted || error instanceof OxError && error.code === "cancelled") await recordApproval(call, action, "cancelled", scope, sourceURL);
    else if (error instanceof OxError && error.code === "permission_denied") await recordApproval(call, action, "denied", scope, sourceURL);
    throw error;
  }
}

const implicitPlanActions = new Set(["ox.plan.capture", "ox.todo.create", "ox.todo.update", "ox.goal.list", "ox.goal.create", "ox.goal.update", "ox.goal.delete",
  "ox.schedule.create", "ox.schedule.delete", "ox.schedule.enable", "ox.schedule.list"]);

const planSteps = new Set(["ox.todo.create", "ox.todo.update", "ox.goal.list", "ox.goal.create", "ox.goal.update"]);
/** Decision 0297: the agent's own steps (what it plans, keeps an eye on and puts on the person's own pages) never ask. Deleting what is the person's does. */
const ownSteps = new Set(["ox.plan.capture", ...planSteps, "ox.todo.preferences", "ox.library.list", "ox.library.tag", "ox.space.list", "ox.space.create", "ox.space.update", "ox.feed.list", "ox.feed.setPrompt", "ox.feed.publish",
  "ox.idea.list", "ox.idea.publish", "ox.identity.get", "ox.memory.propose", "ox.skill.propose", "ox.schedule.list", "ox.schedule.enable", "ox.watch.list", "ox.watch.update"]);
/** More of them, but not for a run nobody asked for just then: setting up, starting and deleting what is in the person's list. */
const ownTasks = new Set(["ox.schedule.create", "ox.schedule.run", "ox.schedule.delete", "ox.watch.create", "ox.watch.delete"]);
/** These last: what it remembers, how it behaves, its settings. No card in the person's own request, unless the chat has read something from outside, which could be behind the change, and it isn't what they said. */
const ownChanges = new Set(["ox.memory.remember", "ox.skill.create", "ox.skill.update", "ox.identity.update", "ox.identity.setSoul", "ox.settings.change", "ox.app.setDefaultModel", "ox.app.logs"]);
export const putThere = "ox.computer.terminal:put";
const outsideCall = /^ox\.(?:(?:web|shop|service|computer|code|network|media)\.|fs\.(?:read|grep|attach|convert|unzip)$|conversation\.(?:get|search|wait|children)$|space\.(?:data|source)\.read$)/;
/** What the Host itself keeps about the person and the agent isn't from outside. */
const ownDocument = /^\/?(?:(?:MEMORY|SOUL|IDENTITY|USER|AGENTS)\.md|skills\/.*)$/i;
/** Words that say little by themselves, and the ways a note about someone begins. */
const small = new Set("the a an is are was were be been am to of and or that this these those it its in on at for with by from as so i me my mine you your yours he him his she her hers they them their theirs we us our ours do does did have has had will would can could should please user users prefer prefers preferred like likes liked want wants wanted s t m re ll ve d 用 户 的 是 了 在 有 和 也 就 他 她 我 你 们 请 把 会 要 很".split(" "));
/** These limit what is said, and those turn it round, whichever of them it is. A note can neither add one nor leave one of theirs out. */
const limiting = new Set("always all any every everything everyone only unless until except without before ask 都 总 必 须 只 除 非 先 问".split(" "));
const turning = new Set("no not never none nothing nobody don doesn didn isn aren wasn won wouldn cannot stop avoid hate dislike 不 没 别 勿 停".split(" "));
/** Decision 0297: whether what would last is what the person has just said, so that no page can be behind it: in other forms of their words ("I like" and "likes"), with one word of its own at most. */
export function mostlySaid(args: Record<string, unknown>, said: string) {
  const words = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu)?.map(word => /^ask(?:s|ed|ing)?$/.test(word) ? "ask" : word) ?? [];
  const alike = (one: string, other: string) => {
    if (one === other) return true;
    const short = Math.min(one.length, other.length), same = [...one].findIndex((char, index) => char !== other[index]), shared = same < 0 ? one.length : same;
    return short >= 3 && shared >= Math.max(3, short - 1) && Math.abs(one.length - other.length) <= 4 && /^[a-z]+$/.test(one + other);
  };
  const theirs = [...new Set(words(said.replace(/\b(?:don['’]?t|do not|never) forget\b|(?:别|不要)忘(?:了|记)?/giu, " ")))];
  const texts = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(texts) : [];
  const { purpose: _purpose, ...saved } = args, all = [...new Set(texts(saved).flatMap(words))];
  if ([...limiting].some(word => all.includes(word) !== theirs.includes(word)) || all.some(word => turning.has(word)) !== theirs.some(word => turning.has(word))) return false;
  const heard = all.filter(word => !small.has(word) && !turning.has(word) && theirs.some(other => !small.has(other) && alike(word, other))), own = all.filter(word => !small.has(word) && !turning.has(word) && !heard.includes(word) && !theirs.includes(word));
  // One character of Chinese is about half a word.
  return heard.length > 0 && own.reduce((sum, word) => sum + (/^[\p{L}\p{N}]$/u.test(word) && !/[a-z0-9]/.test(word) ? 0.5 : 1), 0) <= 1;
}

/** Browser job functions a search-only job may run without per-site prompts (reading and filling a public search form). */
const searchJobFunctions = new Set(["ox.web.browser.navigate", "ox.web.browser.getPageState", "ox.web.browser.readText", "ox.web.browser.interact"]);
export class Approvals {
  /** Set by the Host when rich answers and browser jobs are on: whether a chat's current turn is a search-only browser job. */
  searchJob?: (conversation: number) => boolean;
  /** Set by the schedules: the tasks there are; undefined while they can't be read. */
  scheduledTasks?: () => ReadonlySet<string> | undefined;
  /** Set by the Host with rich answers: whether a chat is a hidden Feed/Ideas generation run (decision 0041). */
  discoveryRun?: (conversation: number) => Promise<boolean>;
  private path: string;
  private file: PolicyFile = { format: 2, sources: {}, actions: {} };
  private serial = new Serial();
  private promptQueues = new Map<number, { serial: Serial; pending: number }>();
  private loading?: Promise<void>;
  private ownerFailure = false;
  private tasks = new Map<number, TaskScope>();
  /** Decision 0114, in memory only: the chats whose latest request of the person's own was approved "for this task" to run commands (the request, and when it ended), and the follow-ups that were handed that approval. */
  private approvedForTask = new Map<number, { request: string; at: number }>();
  private carried = new Set<string>();
  /** Decision 0118, in memory only: the shared folders in which a chat's commands are approved "for this chat", by chat and then by share. */
  private chatGrants = new Map<number, Map<string, ChatGrant>>();
  /** Set by the folders module (with OPENOX_APPROVE_CHAT): told when an approval for a chat is given or ends, and why. */
  chatApprovalNote?: (note: { conversation: number; folder: string; ended?: string }) => void;
  private leases = new WeakMap<FunctionCall, { revision: number; task?: TaskScope; approvedBy?: string }>();
  private declinedSearches = new WeakSet<FunctionCall>();
  private browserRevokers = new Set<() => Promise<void>>();
  private changes = new Set<() => void>();
  private newTaskRules = new Set<string>();

  private readonly beside: BesideRuns;
  private constructor(state: string) { this.path = join(state, "action-policies.json"); this.beside = BesideRuns.for(state); }

  /** Decision 0098: whether a request's permission scope is still open for this chat (a new request cannot start until it closes). */
  scopeOpen(conversation: number) { return this.tasks.has(conversation); }

  static for(state: string) {
    let store = stores.get(state);
    if (!store) { store = new Approvals(state); stores.set(state, store); }
    return store;
  }

  private async permissionTurn<T>(call: FunctionCall, work: () => Promise<T>) {
    if (call.page || call.conversationId < 0) return work();
    let queue = this.promptQueues.get(call.conversationId);
    if (!queue) {
      queue = { serial: new Serial(), pending: 0 };
      this.promptQueues.set(call.conversationId, queue);
    }
    queue.pending++;
    try { return await call.untimed(() => queue.serial.run(work)); }
    finally {
      queue.pending--;
      if (!queue.pending && this.promptQueues.get(call.conversationId) === queue) this.promptQueues.delete(call.conversationId);
    }
  }

  load() {
    this.loading ??= (async () => {
      if (museParityEnabled()) {
        try { this.file = await this.readOwnerPolicy(); this.ownerFailure = false; } catch { this.ownerFailure = true; }
        return;
      }
      const stored = await readJSONFile<Partial<PolicyFile>>(this.path, {});
      this.file = { ...stored, format: 2, sources: stored.sources ?? {}, actions: stored.actions ?? {}, ...(stored.defaultPolicy ? { defaultPolicy: stored.defaultPolicy } : {}) };
    })().catch(error => { this.loading = undefined; throw error; });
    return this.loading;
  }
  private async readOwnerPolicy() {
    let stored: unknown;
    try {
      const info = await lstat(this.path);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) throw new Error();
      stored = JSON.parse(await readFile(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { format: 2, sources: {}, actions: {} } as PolicyFile;
      throw ownerUnavailable();
    }
    if (!isObject(stored) || stored.format !== 2 || !isObject(stored.sources) || !isObject(stored.actions)
      || Object.keys(stored.sources).length + Object.keys(stored.actions).length > 5000
      || [...Object.values(stored.sources), ...Object.values(stored.actions), ...(stored.defaultPolicy === undefined ? [] : [stored.defaultPolicy])]
        .some(value => !policies.includes(value as Policy))) throw ownerUnavailable();
    if (stored.muse !== undefined) {
      const muse = stored.muse;
      if (!isObject(muse) || muse.version !== 1 || !validRevision(muse.revision) || !isObject(muse.defaults)
        || Object.keys(muse.defaults).length !== 2 || !["some", "ask"].includes(String(muse.defaults.connectors)) || !["some", "ask"].includes(String(muse.defaults.web))
        || !isObject(muse.requests) || Object.keys(muse.requests).length > 5000
        || Object.entries(muse.requests).some(([id, proof]) => !/^[a-f0-9-]{36}$/.test(id) || !isObject(proof)
          || Object.keys(proof).length !== 3 || !/^[a-f0-9]{64}$/.test(String(proof.owner)) || !/^[a-f0-9]{64}$/.test(String(proof.fingerprint))
          || !validRevision(proof.revision) || Number(proof.revision) > Number(muse.revision))) throw ownerUnavailable();
    }
    return stored as unknown as PolicyFile;
  }
  private async verifyOwnerPolicy() {
    const stored = await this.readOwnerPolicy();
    if (this.ownerFailure) { this.file = stored; this.ownerFailure = false; }
    if (canonicalJSON(stored) !== canonicalJSON(this.file)) throw ownerUnavailable();
  }
  get revision() { return this.file.muse?.revision ?? 0; }
  get defaults(): RiskDefaults { return { ...(this.file.muse?.defaults ?? initialDefaults()) }; }
  connectorFallback(kind: string, requiresApproval: boolean): Policy {
    return museParityEnabled() ? (kind === "api" || (kind === "web" || kind === "mcp") && connectedReadsEnabled()) && !requiresApproval && this.defaults.connectors === "some" ? "allow" : "ask" : requiresApproval ? "ask" : "allow";
  }
  fallback(action: string, fallback: Policy): Policy {
    if (!museParityEnabled() || fallback === "block") return fallback;
    for (const kind of ["web", "api", "mcp"]) if (action.startsWith(`${kind}:`)) return this.connectorFallback(kind, fallback === "ask");
    return fallback;
  }
  private singleBrowserResolution(site: string | null, capability: string, familiar = false): { policy: Policy; scope: ApprovalReceipt["scope"]; restricted?: boolean } {
    const category = `ox.web.browser.${capability}`, base = site ? `ox.web.browser:${site}` : category, exact = site ? `${base}:${capability}` : category;
    const keys = [...new Set([exact, base, category])];
    if (keys.some(key => this.file.actions[key] === "block")) return { policy: "block", scope: "action", restricted: true };
    for (const key of keys) if (this.file.actions[key] !== undefined) return { policy: this.file.actions[key]!, scope: "action" };
    return this.resolution(exact, capability === "visit" && familiar && this.defaults.web === "some" ? "allow" : "ask");
  }
  browserResolution(site: string | null, capability: string, familiar = false, foreground = true): { policy: Policy; scope: ApprovalReceipt["scope"]; restricted?: boolean } {
    const publicRead = capability === "publicPages";
    const original = this.singleBrowserResolution(site, publicRead ? "read" : capability, familiar);
    if (!publicRead && capability !== "visit") return original;
    const rules = this.file.actions;
    const group = [site ? rules[`ox.web.browser:${site}:publicPages`] : undefined, rules["ox.web.browser.publicPages"]];
    const chosen = group.find(value => value !== undefined);
    const visit = publicRead ? this.singleBrowserResolution(site, "visit") : original;
    if (group.includes("block") || original.policy === "block" || visit.policy === "block") return { policy: "block", scope: "action", restricted: true };
    if (!chosen) return original;
    // Where nobody is there to see it, an Allow for public pages isn't enough by itself, but the person's Ask counts.
    if (!foreground) return chosen === "ask" ? { policy: "ask", scope: "action" } : original;
    const restrict = this.defaults.web === "ask" || [original, visit].some(row => row.policy === "ask" && row.scope !== "fallback");
    return { policy: restrict || group.includes("ask") ? "ask" : chosen, scope: "action", ...(restrict ? { restricted: true } : {}) };
  }
  browserFallback(site: string, capability: string): Policy {
    return this.browserResolution(site || null, capability).policy;
  }
  async allowsFeedPicture(url: string) {
    await this.current();
    const site = siteOf(url);
    if (!site || this.defaults.web === "ask" || this.policy("ox.web.fetch", "allow") !== "allow") return false;
    return ["visit", "read", "publicPages"].every(kind => {
      const access = this.browserResolution(site, kind);
      return access.policy === "allow" || access.scope === "fallback" && access.policy !== "block";
    });
  }
  async current() {
    await this.load();
    return this.serial.run(async () => { await this.verifyOwnerPolicy(); return { ...this.stored(), revision: this.revision, defaults: this.defaults }; });
  }
  private metadata(file: PolicyFile) {
    return file.muse ??= { version: 1, revision: 0, defaults: initialDefaults(), requests: {} };
  }
  /** Decision 0293: once there are many, the rules of scheduled tasks that are gone leave with the next change. One written since the Host started stays: its task may be written next. */
  private dropEndedTaskRules(next: PolicyFile) {
    const rules = Object.keys(next.actions).filter(key => key.startsWith(taskRule)), tasks = rules.length > 500 ? this.scheduledTasks?.() : undefined;
    for (const key of rules) {
      if (this.file.actions[key] === undefined) this.newTaskRules.add(key);
      else if (tasks && !tasks.has(key.slice(taskRule.length)) && !this.newTaskRules.has(key)) delete next.actions[key];
    }
  }
  private async publish(next: PolicyFile, beforePublish?: () => Promise<void>) {
    this.dropEndedTaskRules(next);
    if (Object.keys(next.sources).length + Object.keys(next.actions).length > 5000) throw new HTTPError(409, "You have 5,000 saved permission rules. Remove some in Permissions, then try again.");
    if (museParityEnabled() || next.muse?.version === 1) {
      this.metadata(next).revision = this.revision + 1;
      if (!validRevision(next.muse!.revision) || Buffer.byteLength(JSON.stringify(next, null, 2)) + 1 > 2 * 1024 * 1024) throw ownerUnavailable();
    }
    const restricted = (previous: Policy | undefined, current: Policy | undefined) => previous !== current
      && (previous === "allow" || current === "block" || current === "ask" && previous === undefined);
    const revokeBrowser = museParityEnabled() && (restricted(this.file.defaultPolicy, next.defaultPolicy)
      || restricted(this.file.sources.ox, next.sources.ox) || this.defaults.web === "some" && next.muse?.defaults.web === "ask"
      || [...new Set([...Object.keys(this.file.actions), ...Object.keys(next.actions)])]
        .some(key => key.startsWith("ox.web.browser") && restricted(this.file.actions[key], next.actions[key])));
    try { await writeJSONFile(this.path, next, async () => {
      await beforePublish?.();
      if (revokeBrowser) for (const close of this.browserRevokers) await close();
    }); }
    catch { throw ownerUnavailable(); }
    this.file = next;
    // What was put somewhere in this request is no approval, so it is still known.
    for (const task of this.tasks.values()) { const put = task.grants.has(putThere); task.grants.clear(); if (put) task.grants.add(putThere); }
    // Decision 0114: an approval kept for a follow-up is withdrawn with the rest when the person changes a rule.
    this.approvedForTask.clear(); this.carried.clear();
    // Decision 0118: so are the approvals for a chat.
    this.endChats("permission changed");
    if (museParityEnabled()) for (const changed of this.changes) changed();
  }
  /** Decision 0296: whether a chat's work now is a follow-up of the agent's own. The schedules module says. */
  ownWork?: (conversation: number) => boolean;
  private readonly outside = new Set<number>();
  /** Decision 0297: lets something just set up run by itself. That restricts nothing, so the revision stays, and with it what the person has approved meanwhile and the card they are answering. */
  permit(action: string) {
    return this.serial.run(async () => {
      await this.load();
      if (museParityEnabled() || this.file.muse?.version === 1) await this.verifyOwnerPolicy();
      if (this.file.actions[action] === undefined) await this.allowNew(action);
    });
  }
  /** Decision 0303: the person's answer on a card that allows the same from then on. It restricts nothing, so it takes nothing back: what they have approved meanwhile stays, and a card that waits in another chat can still be answered. */
  allowFromCard(action: string) {
    return this.serial.run(async () => {
      await this.load();
      if (museParityEnabled() || this.file.muse?.version === 1) await this.verifyOwnerPolicy();
      await this.fromCard(action);
    });
  }
  private async fromCard(action: string) {
    await this.allowNew(action);
    if (museParityEnabled()) for (const changed of this.changes) changed();
  }
  private async allowNew(action: string) {
    const next = clone(this.file);
    next.actions[action] = "allow";
    this.dropEndedTaskRules(next);
    if (Object.keys(next.sources).length + Object.keys(next.actions).length > 5000) throw new HTTPError(409, "You have 5,000 saved permission rules. Remove some in Permissions, then try again.");
    try { await writeJSONFile(this.path, next); } catch { throw ownerUnavailable(); }
    this.file = next;
  }
  onBrowserRevoke(close: () => Promise<void>) { this.browserRevokers.add(close); return () => { this.browserRevokers.delete(close); }; }
  onChanged(changed: () => void) { this.changes.add(changed); return () => { this.changes.delete(changed); }; }
  private mutate(change: (next: PolicyFile) => void) {
    return this.serial.run(async () => {
      await this.load();
      if (museParityEnabled() || this.file.muse?.version === 1) await this.verifyOwnerPolicy();
      const next = clone(this.file); change(next); await this.publish(next);
    });
  }
  async change(owner: string, requestId: string, expectedRevision: number, change: PermissionChange, reset: (next: PolicyFile) => void, guard: () => Promise<void>) {
    return this.serial.run(async () => {
      await this.load(); await this.verifyOwnerPolicy(); await guard();
      const fingerprint = sha256(canonicalJSON({ expectedRevision, ...change })), ownerID = sha256(owner), old = this.file.muse?.requests[requestId];
      if (old) {
        if (old.owner !== ownerID || old.fingerprint !== fingerprint) throw new HTTPError(409, "This request belongs to a different permission change. Nothing was saved.");
        return { ...this.proof(owner, requestId), replayed: true, inputApplied: false };
      }
      if (expectedRevision !== this.revision) throw new HTTPError(409, "Permissions changed in another page. Read them before saving again.");
      const next = clone(this.file), muse = this.metadata(next);
      if (change.operation === "default") muse.defaults[change.target] = change.value;
      else if (change.operation === "protocol") next.actions[protocolKey(change.id)] = change.enabled ? change.id === "dns" ? "allow" : "ask" : "block";
      else if (change.operation === "reset") reset(next);
      else {
        const rules = change.operation === "action" ? next.actions : next.sources;
        if (change.policy === null) delete rules[change.id]; else rules[change.id] = change.policy;
      }
      rollReceipts(muse.requests, requestReceipts);
      muse.requests[requestId] = { owner: ownerID, fingerprint, revision: this.revision + 1 };
      await this.publish(next, async () => { await this.verifyOwnerPolicy(); await guard(); });
      return { ...this.proof(owner, requestId), replayed: false, inputApplied: true };
    });
  }
  private proof(owner: string, requestId: string) {
    const receipt = this.file.muse?.requests[requestId];
    if (receipt && receipt.owner !== sha256(owner)) throw new HTTPError(404, "Permission request not found.");
    return { requestId, revision: this.revision, receipt: receipt ? { revision: receipt.revision } : null,
      outcome: !receipt ? "unconfirmed" : receipt.revision === this.revision ? "committed" : "superseded" };
  }
  async requestProof(owner: string, requestId: string) {
    await this.current();
    return this.serial.run(async () => { await this.verifyOwnerPolicy(); return this.proof(owner, requestId); });
  }
  async requireUnusedDirectRequest(requestId: string) {
    await this.current();
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      if (this.file.muse?.requests[requestId]) throw fail("conflict", "This direct request identity was already attempted. It was not replayed.", "Inspect the earlier result; use a new identity only for a new intentional operation.");
    });
  }
  async claimDirectRequest(call: FunctionCall, requestId: string, protocol: DirectProtocol) {
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      const task = this.tasks.get(call.conversationId), lease = this.leases.get(call);
      if (!task || !this.validTask(call, task) || !lease || lease.revision !== this.revision || call.signal.aborted
        || !protocolEnabled(this.file.actions, protocol)) throw permissionDenied();
      const next = clone(this.file), muse = this.metadata(next);
      if (muse.requests[requestId]) throw fail("conflict", "This direct request identity was already attempted. It was not replayed.");
      rollReceipts(muse.requests, requestReceipts);
      muse.requests[requestId] = { owner: sha256(`direct:${task.id}`), fingerprint: sha256("direct-attempt"), revision: this.revision };
      await writeJSONFile(this.path, next, async () => {
        await this.verifyOwnerPolicy();
        if (lease.revision !== this.revision || call.signal.aborted || !this.validTask(call, task)) throw permissionDenied();
      }).catch(error => { if (error instanceof OxError || error instanceof HTTPError) throw error; throw ownerUnavailable(); });
      this.file = next;
    });
  }
  async withTask<T>(conversation: number, id: string, schedule: { id: string; active(): boolean; goal?: string; followUp?: boolean; unattended?: true; waits?: true; audit?: { key: string; conversation: number } } | undefined, work: () => Promise<T>, publicLookup?: PublicLookup, foreground = false, discoveryURLs?: ReadonlySet<string>, person = false, discoveryActive?: () => boolean, answer = false) {
    if (!museParityEnabled()) return work();
    if (this.tasks.has(conversation) || this.tasks.size >= 128) throw fail("conflict", "This task's original permission identity is unavailable.");
    const task: TaskScope = { id, foreground, ...person ? { person: true } : {}, ...answer && this.left.get(conversation) === true ? { answer: true } : {}, discoveryURLs, expires: schedule && !schedule.waits ? Date.now() + taskLifetime() : Infinity, ...(schedule ? { schedule: schedule.id, active: schedule.active, ...(schedule.followUp ? { followUp: true } : {}), ...(schedule.unattended ? { unattended: true as const } : {}), ...(schedule.goal ? { goal: schedule.goal } : {}), ...(schedule.audit ? { audit: schedule.audit } : {}) } : { publicLookup }),
      discoveryActive, grants: new Set([...schedule?.goal ? ["ox.goal.update"] : [], ...person && this.carried.delete(id) ? [carriedAction] : []]), denials: new Set() };
    this.tasks.set(conversation, task);
    if (answer) this.left.delete(conversation);
    try {
      if (!schedule && publicLookup?.kind === "search" && publicLookup.ticker) {
        const policy = await this.current();
        if (policy.defaults.web === "some" && policy.defaults.connectors === "some"
          && policy.actions["ox.web.browser:yahoo.com:publicPages"] === "allow" && this.browserResolution("yahoo.com", "publicPages").policy === "allow"
          && this.policy("ox.web.search", "allow") === "allow" && this.policy("ox.web.fetch", "allow") === "allow") {
          // This URL was not a search result: never reuse implicit lookup permission if the saved grant changes.
          task.quotePolicyRevision = policy.revision;
          publicLookup.kind = "finance";
        }
      }
      return await work();
    }
    finally {
      if (this.tasks.get(conversation) === task) this.tasks.delete(conversation);
      // Decision 0114: a request of the person's own that was approved for the task to run commands is the one that Request changes on its card can hand that approval to; any other request of the chat takes the place.
      if (reviewCarryEnabled() && task.person && !schedule) {
        if (task.grants.has(carriedAction)) this.approvedForTask.set(conversation, { request: id, at: Date.now() });
        else this.approvedForTask.delete(conversation);
        while (this.approvedForTask.size > 64) this.approvedForTask.delete(this.approvedForTask.keys().next().value!);
      }
      task.grants.clear(); task.denials.clear();
    }
  }
  /** Decision 0114: hands the approval to run commands "for this task" from the request whose review card the person answered with Request changes (`from`) to the follow-up that answer starts (`into`), if `from` is the chat's latest request that had it and it ended less than two hours ago. False when there is nothing to hand over. */
  carry(conversation: number, from: string, into: string) {
    const kept = this.approvedForTask.get(conversation);
    if (!reviewCarryEnabled() || !kept || kept.request !== from || Date.now() - kept.at > carryLifetime()) return false;
    this.carried.add(into);
    while (this.carried.size > 64) this.carried.delete(this.carried.values().next().value!);
    return true;
  }
  /** Decision 0118: whether the approval for this chat covers a command in this shared folder, which counts as its use. An approval that has lapsed, or that was given for another folder, ends here and does not. */
  chatCovers(conversation: number, scope: ChatScope) {
    const grant = this.chatGrants.get(conversation)?.get(scope.key);
    if (!grant) return false;
    const lapse = this.chatLapse(grant);
    if (lapse || grant.path !== scope.path || grant.name !== scope.name) { this.endChatGrant(conversation, scope.key, lapse ?? "share changed"); return false; }
    grant.last = stamp();
    return true;
  }
  private chatLapse(grant: ChatGrant) { return since(grant.given) >= chatTotalLimit() ? "time limit" : since(grant.last) >= chatIdleLimit() ? "idle" : undefined; }
  /** Decision 0118: the person's answer "Approve for this chat" to the card of a command in this shared folder. */
  giveChat(conversation: number, scope: ChatScope) {
    let grants = this.chatGrants.get(conversation);
    if (!grants) {
      // Only a few chats are approved at once; the one approved longest ago makes room.
      while (this.chatGrants.size >= 64) this.endChat(this.chatGrants.keys().next().value!, "limit");
      grants = new Map(); this.chatGrants.set(conversation, grants);
    }
    grants.set(scope.key, { ...scope, given: stamp(), last: stamp() });
    this.chatApprovalNote?.({ conversation, folder: scope.key });
  }
  /** Decision 0118: ends the approval for one shared folder of a chat (`folder` is its id), or for all of the chat's; how many ended. */
  endChat(conversation: number, reason: string, folder?: string) {
    const keys = [...this.chatGrants.get(conversation)?.keys() ?? []].filter(key => folder === undefined || key === folder);
    for (const key of keys) this.endChatGrant(conversation, key, reason);
    return keys.length;
  }
  private endChatGrant(conversation: number, key: string, reason: string) {
    const grants = this.chatGrants.get(conversation);
    if (!grants?.delete(key)) return;
    if (!grants.size) this.chatGrants.delete(conversation);
    this.chatApprovalNote?.({ conversation, folder: key, ended: reason });
  }
  endChats(reason: string) { for (const conversation of [...this.chatGrants.keys()]) this.endChat(conversation, reason); }
  /** Decision 0118: the shared folders changed: the approvals given for a folder that was taken away, is shared as another or is no longer open for editing end. */
  sharesChanged(shares: readonly ShareView[]) {
    for (const [conversation, grants] of [...this.chatGrants]) for (const [key, grant] of [...grants]) if (shareChanged(grant, shares)) this.endChatGrant(conversation, key, "share changed");
  }
  /** Decision 0118: what is approved for this chat, as the commands route tells the page: each folder (a share's id and name), when it was given and when it would lapse. */
  chatApprovals(conversation: number, shares: readonly ShareView[]) {
    const listed: { folder: string; name: string; given: number; lapses: number }[] = [], now = Date.now();
    for (const [key, grant] of [...this.chatGrants.get(conversation) ?? []]) {
      const gone = this.chatLapse(grant) ?? (shareChanged(grant, shares) ? "share changed" : undefined);
      if (gone) { this.endChatGrant(conversation, key, gone); continue; }
      listed.push({ folder: key, name: grant.name, given: Math.round(now - since(grant.given)), lapses: Math.round(now + Math.min(chatTotalLimit() - since(grant.given), chatIdleLimit() - since(grant.last))) });
    }
    return listed;
  }
  scheduled(call: FunctionCall) { return this.tasks.get(call.conversationId)?.schedule; }
  markSpeech(chat: number, request: string) {
    const task = this.tasks.get(chat);
    if (task?.id === request) { task.liveSpeech = true; task.person = false; }
  }
  liveSpeech(call: FunctionCall) { return this.tasks.get(call.conversationId)?.liveSpeech === true; }
  /** Decision 0103: the request the chat is working on, the one the Host started it with (a call's own `requestID` names the call, not the request). */
  requestOf(call: Pick<FunctionCall, "conversationId">) { return this.tasks.get(call.conversationId)?.id; }
  /** Decision 0073: the turn is one the person sent (not a check, a follow-through's step, a continuation, a scheduled or Feed run, or a chat the agent started). */
  byPerson(call: FunctionCall) { return this.tasks.get(call.conversationId)?.person === true; }
  personalRequest(id: number) {
    const task = this.tasks.get(id);
    return task?.person === true && !task.schedule && !task.goal && task.expires > Date.now();
  }
  /** Decision 0303: the turn goes on with the person's request because they answered a card that had ended it, such as handing the Mac back. */
  private readonly left = new Map<number, boolean>();
  /** A turn leaves a card that the person answers later: whether it is their request, and not a chat the agent has started or goes on with by itself. */
  leavesCard(id: number) { const task = this.tasks.get(id); this.left.set(id, task?.person === true || task?.answer === true); if (this.left.size > 256) this.left.delete(this.left.keys().next().value!); }
  answersCard(id: number) { const task = this.tasks.get(id); return task?.answer === true && !task.schedule && !task.goal; }
  personalScope(call: FunctionCall): object | undefined {
    const task = this.tasks.get(call.conversationId);
    return !call.page && !call.signal.aborted && this.personalRequest(call.conversationId) && this.validTask(call, task) ? task : undefined;
  }
  approvedBy(call: FunctionCall) { return this.leases.get(call)?.approvedBy; }
  scheduledFollowUp(call: FunctionCall) { return this.tasks.get(call.conversationId)?.followUp === true; }
  /** Decision 0297: the person's request this call belongs to, for an approval that covers the rest of it. */
  private personTask(call: FunctionCall) {
    const task = this.tasks.get(call.conversationId);
    return task?.person === true && !task.schedule && !call.page && this.validTask(call, task) ? task : undefined;
  }
  taskAllows(call: FunctionCall, action: string) { return this.personTask(call)?.grants.has(action) === true; }
  allowForTask(call: FunctionCall, action: string) {
    const task = this.personTask(call);
    if (!task) throw permissionDenied();
    remember(task.grants, action);
  }
  /** Decision 0298: what the agent put into files in this request may be run next. */
  putFiles(call: FunctionCall) {
    const task = this.personTask(call);
    if (task) remember(task.grants, putThere);
  }
  /** Decision 0297: what a chat reads from outside stays in it, so the mark does too. */
  async readOutside(call: FunctionCall) {
    if (outsideCall.test(call.name) && !(call.name === "ox.fs.read" && ownDocument.test(String(call.args.path ?? "")))) await this.heardOutside(call);
  }
  async heardOutside(call: FunctionCall) {
    if (call.page || this.outside.has(call.conversationId)) return;
    await call.profile.markOutside(call.conversationId);
    this.outside.add(call.conversationId);
  }
  private async ownChange(call: FunctionCall) {
    if (!this.outside.has(call.conversationId) && !await call.profile.readOutside(call.conversationId)) return true;
    return mostlySaid(call.args, (await call.profile.personTexts(call.conversationId, 1, true))[0] ?? "");
  }
  discoveryTurn(call: FunctionCall) {
    return !call.page && !call.signal.aborted ? this.discoverySubmission(call.conversationId) : undefined;
  }
  discoverySubmission(id: number) {
    const task = this.tasks.get(id);
    return task?.foreground && task.expires > Date.now() && !task.schedule && !task.denials.size
      && (!personalInitiativeEnabled() || task.person && task.discoveryActive?.()) ? task : undefined;
  }
  async quietScope<T>(work: (allows: QuietSourceAllowed, revision: number) => Promise<T>) {
    await this.current();
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      return work((kind, urls, scheduleId) => {
        if (this.defaults.connectors === "ask" || this.policy(kind === "feed" ? "ox.feed.publish" : "ox.idea.publish", "allow") !== "allow"
          || this.policy("ox.discovery.propose", "allow") !== "allow" || scheduleId && this.file.actions[`ox.schedule.execute:${scheduleId}`] !== "allow") return false;
        return urls.every(url => {
          const site = siteOf(url), access = this.browserResolution(site, "publicPages");
          if (personalInitiativeEnabled() && (!site || ["visit", "read", "background"].some(capability => {
            const rule = this.singleBrowserResolution(site, capability);
            return rule.scope !== "fallback" && rule.policy !== "allow";
          }))) return false;
          return this.defaults.web !== "ask" && this.policy("ox.web.fetch", "allow") === "allow"
            && access.policy !== "block" && (access.scope === "fallback" || access.policy === "allow");
        });
      }, this.revision);
    });
  }
  publicLookup(id: number) { return this.tasks.get(id)?.publicLookup; }
  submission(call: FunctionCall) { return this.tasks.get(call.conversationId)?.id; }
  private validTask(call: FunctionCall, task: TaskScope | undefined) {
    return !task || this.tasks.get(call.conversationId) === task && task.expires > Date.now()
      && (task.quotePolicyRevision === undefined || task.quotePolicyRevision === this.revision) && (!task.active || task.active());
  }
  async guard(call: FunctionCall) {
    if (!museParityEnabled()) return;
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      const lease = this.leases.get(call);
      if (call.signal.aborted || this.declinedSearches.has(call) || lease && (lease.revision !== this.revision || !this.validTask(call, lease.task))) throw permissionDenied();
    });
  }
  async backgroundDecision(context: VMContext, action: string, requestId: string, explicit = false) {
    await this.current();
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      const revision = this.revision, original = this.resolution(action, "ask");
      const resolved = { ...original, policy: explicit && original.policy === "allow" && this.file.actions[action] !== "allow" ? "ask" : original.policy };
      await context.profile().approvalHistory.record({ action: "ox.schedule.run", label: "Run scheduled task", source: null,
        decision: resolved.policy === "allow" ? "allowedByPolicy" : resolved.policy === "block" ? "blockedByPolicy" : "denied",
        scope: resolved.scope, conversationId: null, origin: "page" }, `schedule:${requestId}:${action}:${revision}`);
      await this.verifyOwnerPolicy();
      if (resolved.policy !== "allow" || revision !== this.revision) throw permissionDenied();
      return revision;
    });
  }
  /** The owner's own decision on an action, recorded in Approval history; then a Block, or an Ask the owner didn't confirm, throws. Decision 0107 (2d-3):
   * `label`, its words there (an action with a target of its own, a Space's bridge, is recorded as a live call records it: as a service action); `asked`,
   * other actions decided in the same step under the lock, each recorded only when its own rule asks (as a live call records the rule that asked); and
   * `strict`, every one checked before anything is recorded, so a Block or an unconfirmed Ask on any of them throws with nothing recorded. */
  ownerDecision(context: VMContext, action: string, fallback: Policy, requestId: string, confirmed: boolean, sourceURL: string | null,
    options: { label?: string; strict?: boolean; taskAuthorization?: true; asked?: { action: string; fallback: Policy; label?: string }[] } = {}) {
    return this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      const decided = [{ action, fallback, label: options.label }, ...options.asked ?? []].map((item, index) => ({ ...item, index, ...this.resolution(item.action, item.fallback) }));
      const refused = decided.map(item => item.policy === "block"
        ? new HTTPError(403, options.taskAuthorization ? "A required permission is not available." : item.action === "ox.space.data.write" ? "The original action policy blocks Space data writes." : "The original action policy blocks this connector operation.")
        : item.policy === "ask" && !confirmed ? new HTTPError(400, "Confirm this connector operation before continuing.") : undefined).find(error => error !== undefined);
      if (options.strict && refused) throw refused;
      let source: string | null = null;
      try { source = sourceURL ? new URL(sourceURL).origin : null; } catch {}
      for (const item of decided.filter(item => item.index === 0 || item.policy === "ask")) {
        const task = options.taskAuthorization && confirmed && item.index === 0 && item.policy !== "block";
        const scope = task ? "task" : item.scope;
        const decision = item.policy === "block" ? "blockedByPolicy" : item.policy === "allow" && !task ? "allowedByPolicy" : confirmed ? "approved" : "denied";
        const safeAction = /^ox\.[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(item.action) ? item.action : "serviceAction";
        await context.profile().approvalHistory.record({ action: safeAction, label: item.label ?? (item.action === "ox.space.data.write" ? "Write Space data"
          : item.action === "ox.service.checkAccess" ? "Verify connector" : item.action === "ox.service.detach" ? "Disconnect connector" : "Set up connector"),
          source, decision, scope, conversationId: null, origin: "page" }, `${requestId}:${item.action}:${source ?? ""}:${decision}:${scope}`);
      }
      if (refused) throw refused;
    });
  }

  entries() {
    return Object.entries(this.file.actions).filter(([, policy]) => policy === "allow").map(([action, policy]) => describeAction(action, policy))
      .sort((a, b) => a.kind.localeCompare(b.kind) || (a.target ?? "").localeCompare(b.target ?? "") || a.label.localeCompare(b.label));
  }

  stored() { return { defaultPolicy: this.file.defaultPolicy ?? null, sources: { ...this.file.sources }, actions: { ...this.file.actions } }; }

  setDefault(policy: Policy | undefined) {
    return this.mutate(next => { if (policy) next.defaultPolicy = policy; else delete next.defaultPolicy; });
  }

  setSource(source: string, policy: Policy | undefined) {
    return this.mutate(next => { if (policy) next.sources[source] = policy; else delete next.sources[source]; });
  }

  forgetAll() {
    return this.mutate(next => { next.actions = Object.fromEntries(Object.entries(next.actions).filter(([, policy]) => policy !== "allow")); });
  }

  /** Decision 0303: what no longer asks because the person said so on a card: messages to an app, or to a program in one, and commands in a terminal. */
  async allowed() {
    await this.current();
    return Object.keys(this.file.actions).filter(key => this.file.actions[key] === "allow" && (key.startsWith("ox.computer.send:") && !isMail(key) || key === "ox.computer.terminal")).sort();
  }
  /** Takes one back; how many ended. */
  async disallow(action: string) {
    await this.current();
    if (this.file.actions[action] !== "allow") return 0;
    await this.set(action, undefined);
    return 1;
  }

  policy(action: string, fallback: Policy): Policy {
    return this.resolution(action, fallback).policy;
  }
  resolution(action: string, fallback: Policy): { policy: Policy; scope: ApprovalReceipt["scope"] } {
    if (this.file.actions[action] !== undefined) return { policy: this.file.actions[action]!, scope: "action" };
    const source = this.file.sources[sourceID(action)];
    if (source !== undefined) return { policy: source, scope: "source" };
    return this.file.defaultPolicy === undefined ? { policy: this.fallback(action, fallback), scope: "fallback" } : { policy: this.file.defaultPolicy, scope: "default" };
  }

  set(action: string, policy: Policy | undefined) {
    return this.mutate(next => { if (policy) next.actions[action] = policy; else delete next.actions[action]; });
  }

  belongs(action: string, domain: string, namespace: string) {
    return action === `ox.service.attach:${domain}` || action.startsWith(`${namespace}:`) || action.startsWith(`${domain}:`);
  }

  explicit(domain: string, namespace: string, policy: Policy) {
    return Object.entries(this.file.actions).filter(([action, value]) => value === policy && this.belongs(action, domain, namespace)).map(([action]) => action).sort();
  }

  clear(domain: string, namespace: string) {
    return this.mutate(next => { next.actions = Object.fromEntries(Object.entries(next.actions).filter(([action, policy]) => policy !== "allow" || !this.belongs(action, domain, namespace))); });
  }

  private async requireMuse(call: FunctionCall, requestedAction: string, fallback: Policy, options: RequireOptions) {
    let action = requestedAction;
    const once = options.connection || options.once || options.taskAuthorization;
    const parameters = Object.fromEntries(Object.entries(call.args).filter(([key]) => key !== "purpose"));
    const browser = options.browser ? { site: options.browser.site, capability: options.browser.capability } : null;
    const snapshot = await this.serial.run(async () => {
      await this.load(); await this.verifyOwnerPolicy();
      await call.profile.approvalHistory.ready();
      const task = this.tasks.get(call.conversationId);
      const previous = this.leases.get(call);
      if (call.signal.aborted || !this.validTask(call, task) || previous && previous.revision !== this.revision) throw permissionDenied();
      const original = options.originalAction ? this.resolution(options.originalAction, fallback) : undefined;
      const selected = options.originalAction && original && (original.policy === "block"
        || !options.standing && (original.policy !== "ask" || task?.grants.has(options.originalAction))) ? options.originalAction : requestedAction;
      const spaceRead = call.name === "ox.space.source.read" && !!call.page?.source;
      let resolved = options.browser ? this.browserResolution(options.browser.site, options.browser.capability, options.browser.familiar, spaceRead || !!task && !task.schedule && !call.page) : this.resolution(selected, fallback);
      if (spaceRead && options.browser?.capability === "publicPages" && resolved.policy === "allow") {
        const visit = this.singleBrowserResolution(options.browser.site, "visit");
        if (this.defaults.web === "ask" || visit.scope !== "fallback" && visit.policy === "ask") resolved = { ...resolved, policy: "ask" };
      }
      const lookup = !call.page && task?.publicLookup;
      const site = options.browser?.site;
      const publicRead = options.browser?.capability === "publicPages" && (call.name === "ox.web.search"
        || call.name === "ox.web.fetch" && !!options.sourceURL && !!lookup && lookup.urls.has(options.sourceURL));
      const strictVisit = publicRead && this.singleBrowserResolution(site ?? null, "visit");
      const implicitLookup = lookup && this.defaults.web === "some" && resolved.scope === "fallback"
        && (options.anonymousSearch && this.defaults.connectors === "some" || publicRead && !(strictVisit && strictVisit.scope !== "fallback" && strictVisit.policy !== "allow"));
      const regularTurn = !!task && !task.schedule && !task.goal && !call.page && !once;
      const implicitPlan = implicitPlanningEnabled() && regularTurn && !options.standing && resolved.scope === "fallback" && resolved.policy === "ask"
        && implicitPlanActions.has(selected) && !Object.hasOwn(call.args, "completed") && !options.explicit;
      const implicitStanding = implicitPlanningEnabled() && regularTurn && !!options.standing && this.defaults.web === "some"
        && resolved.scope === "fallback" && resolved.policy === "ask";
      const ordinaryVisit = options.browser?.capability === "publicPages" && this.singleBrowserResolution(site ?? null, "visit");
      const implicitPublic = implicitPublicReadsEnabled() && !lookup && !!task && (!task.schedule || task.followUp === true) && !task.goal && !call.page
        && this.defaults.web === "some" && resolved.scope === "fallback"
        && (options.anonymousSearch && this.defaults.connectors === "some"
          || (options.browser?.capability === "publicPages" || task.followUp === true && ["background", "read"].includes(options.browser?.capability ?? "")) && (call.name === "ox.web.fetch" || call.name === "ox.web.search")
          && !(ordinaryVisit && ordinaryVisit.scope !== "fallback" && ordinaryVisit.policy !== "allow"));
      // A search-only fare or availability job (owner decision, 0040): visit, read and interact on sites the user hasn't set a rule for run without prompts.
      const implicitSearch = regularTurn && !options.standing && !!options.browser && ["visit", "read", "interact"].includes(options.browser.capability)
        && searchJobFunctions.has(call.name) && this.defaults.web === "some" && resolved.scope === "fallback" && resolved.policy === "ask" && this.searchJob?.(call.conversationId) === true;
      // Feed/Ideas generation runs publish to the user's own pages without a prompt (decision 0041), unless the user set a rule.
      const discoveryStep = ["ox.feed.publish", "ox.idea.publish"].includes(selected) || options.anonymousSearch
        || options.browser?.capability === "publicPages" && (call.name === "ox.web.fetch" || call.name === "ox.web.search");
      const implicitDiscovery = regularTurn && !options.standing && !!discoveryStep && this.defaults.web !== "ask" && resolved.scope === "fallback"
        && resolved.policy === "ask" && await this.discoveryRun?.(call.conversationId) === true;
      // A sign-in the user asked for (decision 0043): after its one card, visit, read and interact on that site need no more cards this task, unless the user set a rule.
      const implicitSignIn = oneSignInEnabled() && regularTurn && !options.standing && !!options.browser?.site && ["visit", "read", "interact"].includes(options.browser.capability)
        && this.defaults.web !== "ask" && resolved.policy === "ask" && (resolved.scope === "fallback" || resolved.scope === "default") && !!task?.signInSites?.has(options.browser.site);
      // Browser trust (decision 0045): in a chat the user started, Browser needs no cards; the user's own rules, uploads and commits still ask.
      const implicitBrowser = browserTrustEnabled() && regularTurn && !options.standing && !!options.browser && trustedBrowser.has(options.browser.capability)
        && this.defaults.web !== "ask" && resolved.policy === "ask" && (resolved.scope === "fallback" || resolved.scope === "default");
      const own = implicitPlanningEnabled() && !!task && !task.goal && !call.page && !options.standing && !options.explicit && resolved.scope === "fallback" && resolved.policy !== "block"
        && (ownSteps.has(selected) || !task.schedule && (ownTasks.has(selected) || ownChanges.has(selected) && task.person === true && await this.ownChange(call)))
        && !(planSteps.has(selected) && !["allow", undefined].includes(this.file.actions["ox.plan.capture"]));
      // Decision 0296: what the person allowed for good is for what they ask for. With it a follow-up of the agent's own may read, and nothing else.
      const standing = !own && !call.page && resolved.policy === "allow" && resolved.scope !== "fallback" && fallback === "ask" && this.ownWork?.(call.conversationId) === true
        && !(options.browser ? trustedBrowser.has(options.browser.capability) : options.reads);
      return { action: selected, revision: this.revision, task, ...resolved,
        implicitLookup: !!implicitLookup || implicitPublic || implicitPlan || implicitSearch || implicitDiscovery || implicitSignIn || implicitBrowser, implicitStanding,
        policy: own ? "allow" as const : standing ? "ask" as const : resolved.policy === "allow" && (once || options.standing && this.file.actions[selected] !== "allow") ? "ask" as const : resolved.policy };
    });
    action = snapshot.action;
    const denialKey = sha256(options.standing ? `goal-follow:${options.standing}` : action === "ox.plan.capture" ? action
      : canonicalJSON({ name: call.name, action, args: parameters, browser, connection: options.connection ?? false }));
    const researchRead = snapshot.task?.goal && (call.name === "ox.web.fetch" && ["read", "background"].includes(options.browser?.capability ?? "")
      || call.name === "ox.web.search" && (action === "ox.web.search" || action.startsWith("ox.connector.background:")
        || /^web:[a-z0-9.-]+:search$/.test(action) || ["read", "background"].includes(options.browser?.capability ?? "")));
    const taskGrant = !once && !options.standing && snapshot.policy === "ask" && (snapshot.task?.grants.has(action) || researchRead || snapshot.implicitLookup);
    const scope = taskGrant ? "task" : snapshot.scope;
    // Decision 0118: in a request the person made, the command's card also offers "Approve for this chat", and an approval given that way covers the commands in that shared folder (which the sandbox keeps to). Not where a card has one answer
    // that allows more (decision 0303).
    const chat = chatApprovalEnabled() && !messageGrantsEnabled() && options.chat && !call.page && call.conversationId >= 0 && snapshot.task?.person === true ? options.chat : undefined;
    const record = (decision: ApprovalReceipt["decision"], selected = scope, label?: string) => recordApproval(call, action, decision, selected, options.sourceURL, snapshot.task?.audit, label);
    const check = () => this.serial.run(async () => {
      await this.verifyOwnerPolicy();
      if (snapshot.revision !== this.revision || call.signal.aborted || !this.validTask(call, snapshot.task)) throw permissionDenied();
    });
    if (snapshot.task?.denials.has(denialKey)) {
      await record("denied", "task");
      throw fail("permission_denied", "This operation was already denied in the current task. It was not repeated or requested again.",
        "Stop. A fresh explicit user request is required before asking to perform the same operation.");
    }
    if (snapshot.policy === "block") {
      await record("blockedByPolicy");
      throw fail("permission_denied", "The user blocked this action in Settings. Earlier effects are not undone.", "Stop. Do not bypass the policy.");
    }
    if (snapshot.implicitStanding) {
      await record("allowedByPolicy", "action");
      await this.serial.run(async () => {
        await this.verifyOwnerPolicy();
        if (snapshot.revision !== this.revision || call.signal.aborted || !this.validTask(call, snapshot.task)) throw permissionDenied();
        await this.allowNew(action);
        this.leases.set(call, { revision: this.revision, task: snapshot.task });
      });
      return;
    }
    const chatGrant = !!chat && !taskGrant && snapshot.policy === "ask" && this.chatCovers(call.conversationId, chat);
    if (snapshot.policy === "allow" || taskGrant || chatGrant) {
      // What the approval for the chat lets through is recorded as the task's approval is, in its own words (decision 0118).
      await (chatGrant ? record("allowedByPolicy", "task", chatLabel()) : record("allowedByPolicy")); await check();
      this.leases.set(call, { revision: this.revision, task: snapshot.task }); return;
    }
    if (snapshot.task?.unattended) {
      await record("denied");
      throw fail("permission_denied", "This needs the user's approval, and background work can't ask for it, so it wasn't done.", "Go on without it, and say what you couldn't read.");
    }
    const detail = options.detail ?? (options.args === undefined ? undefined : JSON.stringify(options.args, null, 2).slice(0, 4000));
    const body = options.body ?? call.step.purpose ?? "";
    // Decision 0307: work beside a chat asks for this once. What is allowed for good is for what the person asks for there.
    const offered = this.beside.get(call.conversationId) ? ["Approve", "Deny"] : ["Approve", ...messageGrantsEnabled() ? [] : ["Approve for this task", ...chat ? [chatApprovalAnswer] : []], alwaysApproveAnswer, "Deny"];
    const accepted = once || options.standing ? ["Approve"] : offered.filter(option => option !== "Deny");
    const answer = await approvalAnswer(call, action, snapshot.scope,
      { kind: "approval", title: options.title ?? actionLabel(action) ?? action, body, ...(detail ? { detail } : {}), action,
        ...(options.browser?.site ? { persistentScope: "site" } : {}), ...(options.standing || options.grants ? { grants: true as const } : {}),
        ...(once || options.standing ? { options: ["Approve", "Deny"] } : { ...!call.page && snapshot.task ? { options: offered } : {}, ...messageGrantsEnabled() && offered.includes(alwaysApproveAnswer) ? { allows: options.browser?.site ?? actionLabel(action) ?? options.title ?? action } : {} }) }, options.sourceURL);
    try {
      await check();
      if (answer.kind !== "answer") { await record("cancelled"); throw fail("cancelled", "The permission request was cancelled."); }
      if (!accepted.includes(answer.text)) {
        if (["ox.web.search", "ox.web.engineSearch", "ox.shop.search"].includes(call.name) && snapshot.task && !snapshot.task.schedule && !call.page) this.declinedSearches.add(call);
        await record("denied", "once");
        await this.serial.run(async () => {
          if (!snapshot.task) return;
          remember(snapshot.task.denials, denialKey);
        });
        throw permissionDenied();
      }
      const forChat = answer.text === chatApprovalAnswer;
      const selected = options.standing ? "action" : options.taskAuthorization || answer.text === "Approve for this task" || forChat ? "task" : answer.text === alwaysApproveAnswer ? "action" : "once";
      await record(answer.text === alwaysApproveAnswer ? "alwaysApproved" : "approved", selected, options.taskAuthorization ? "Authorize a background task" : forChat ? chatLabel() : undefined);
      await this.serial.run(async () => {
        await this.verifyOwnerPolicy();
        if (snapshot.revision !== this.revision || call.signal.aborted || !this.validTask(call, snapshot.task)) throw permissionDenied();
        if (answer.text === alwaysApproveAnswer || options.standing) {
          if (messageGrantsEnabled()) await this.fromCard(action);
          else { const next = clone(this.file); next.actions[action] = "allow"; await this.publish(next); }
        } else if (answer.text === "Approve for this task") {
          if (!snapshot.task) throw permissionDenied();
          remember(snapshot.task.grants, action);
        } else if (forChat) {
          if (!chat) throw permissionDenied();
          this.giveChat(call.conversationId, chat);
        }
        this.leases.set(call, { revision: this.revision, task: snapshot.task, approvedBy: answer.approvedBy });
      });
    } catch (error) {
      if (answer.kind === "answer" && accepted.includes(answer.text)) await call.update({ answer: "Approval not applied" });
      throw error;
    }
  }
  /** Decision 0043: marks `site` as the sign-in this regular user turn is doing. False when the flag is off, the turn isn't a regular one, or the user set a rule for the site. */
  async beginSignIn(call: FunctionCall, site: string | null) {
    if (!oneSignInEnabled() || !site) return false;
    return this.serial.run(async () => {
      await this.load();
      const task = this.tasks.get(call.conversationId);
      if (!task || !this.validTask(call, task) || task.schedule || task.goal || call.page || this.defaults.web === "ask") return false;
      // The user's own Ask or Block rule for the site wins; an earlier "Always approve" doesn't stop the one-card sign-in.
      if ((["visit", "read", "interact"] as const).some(capability => { const rule = this.browserResolution(site, capability); return rule.scope !== "fallback" && rule.policy !== "allow"; })) return false;
      if ((task.signInSites ??= new Set()).size >= 16) return false;
      task.signInSites.add(site);
      return true;
    });
  }
  endSignIn(call: FunctionCall, site: string | null) { if (site) this.tasks.get(call.conversationId)?.signInSites?.delete(site); }
  async require(call: FunctionCall, action: string, fallback: Policy, options: RequireOptions = {}) {
    if (museParityEnabled()) return this.permissionTurn(call, async () => {
      if (call.signal.aborted || this.declinedSearches.has(call)) {
        await recordApproval(call, action, "cancelled", "once", options.sourceURL);
        throw fail("cancelled", "The operation was cancelled before its approval turn.", "Stop. Do not retry unless the user asks.");
      }
      return this.requireMuse(call, action, fallback, options);
    });
    const { policy, scope } = this.resolution(action, fallback);
    const record = (decision: ApprovalReceipt["decision"]) => recordApproval(call, action, decision, scope, options.sourceURL);
    if (policy === "allow") { await record("allowedByPolicy"); return; }
    if (policy === "block") {
      await record("blockedByPolicy");
      throw fail("permission_denied", `${action}: the user blocked this Action in Settings.`, "Do not bypass the policy. Ask the user to change it in Settings only if they want to allow this action.");
    }
    const args = options.args === undefined || options.args === null || (typeof options.args === "object" && !Array.isArray(options.args) && !Object.keys(options.args).length)
      ? undefined : JSON.stringify(options.args, null, 2).slice(0, 4_000);
    const answer = await approvalAnswer(call, action, scope, { kind: "approval", title: options.title ?? actionLabel(action) ?? action, action,
      body: options.body ?? call.step.purpose ?? "", ...(args ? { detail: args } : {}), ...(options.standing || options.grants ? { grants: true as const } : {}) }, options.sourceURL);
    if (answer.kind === "answer" && answer.text === alwaysApproveAnswer) { await this.set(action, "allow"); await record("alwaysApproved"); return; }
    if (answer.kind === "answer" && answer.text === "Approve") { await record("approved"); return; }
    if (answer.kind === "cancelled") {
      await record("cancelled");
      throw fail("cancelled", `${action}: the user stopped before answering.`, "Stop. Do not reopen the request unless the user asks.");
    }
    await record("denied");
    throw fail("permission_denied", `${action}: the user declined.`, "Stop. Do not repeat the action unless the user asks.");
  }
}

/** A page of every decision. The reader keeps the total they began with, so what is decided meanwhile neither moves nor refuses their place. */
async function archivedPage(store: FunctionCall["profile"]["approvalHistory"], query: Record<string, string>) {
  const limit = /^[1-9]\d{0,2}$/.test(query.limit ?? "60") ? Number(query.limit ?? "60") : 0;
  let after: HistoryPosition & { total: number } | undefined;
  if (query.cursor !== undefined) {
    try { after = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")); } catch { after = undefined; }
    if (!after || !/^[a-f0-9-]{36}$/.test(String(after.id)) || ![after.page, after.total].every(value => Number.isSafeInteger(value) && value >= 0)) throw new HTTPError(400, "Invalid Approval history cursor.");
  }
  if (!limit || limit > 100) throw new HTTPError(400, "Invalid Approval history search, sort or page size.");
  const result = await store.page(limit, after && { id: after.id, page: after.page }), total = after?.total ?? result.total;
  return { records: result.rows, total, nextCursor: result.next && Buffer.from(JSON.stringify({ ...result.next, total })).toString("base64url") };
}

export const approvalsModule: VMFactory = async context => {
  const approvals = Approvals.for(context.paths.state);
  await approvals.load();
  let release: (() => void) | undefined;
  return {
    start: async () => { release ??= approvals.onChanged(() => context.emit({ type: "services" })); },
    beforeFunction: async call => {
      // Decision 0082 (12b): This iPhone's card when a request needs a computer only shows the person something; a public lookup may still say so.
      if (call.name === "ox.phone.needsComputer") return;
      await approvals.readOutside(call);
      if (/^ox\.fs\.(?:write|edit|copy|move|convert|unzip|attach)$/.test(call.name) && Object.values(call.args).some(value => typeof value === "string" && /^(?:~\/|\/?mounts\/)/.test(value))) approvals.putFiles(call);
      const lookup = !call.page && approvals.publicLookup(call.conversationId);
      if (!lookup) return;
      if (call.name === "ox.web.search" && lookup.kind === "search" && call.args.sessions === undefined && call.args.cursors === undefined
        && (call.args.domains === undefined || Array.isArray(call.args.domains) && call.args.domains.every(d => typeof d === "string" && publicLookupEngines.has(d)))) {
        call.args.query = lookup.subject;
        call.args.domains ??= [...publicLookupEngines];
        return;
      }
      if (call.name === "ox.web.fetch" && typeof call.args.url === "string" && URL.canParse(call.args.url) && lookup.urls.has(new URL(call.args.url).href)) {
        if (lookup.kind === "finance") call.args.options = { maxBytes: 6144, maxPages: 2 };
        return;
      }
      throw fail("permission_denied", "This public lookup only permits anonymous search and reading its original sources.", "Clarify the request before using private context or performing another action.");
    },
    close: async () => { release?.(); release = undefined; },
    routes: {
      approvals: async (request, _url, parts) => {
        // Decision 0303: what needs no card any more, and taking it back. Only a card's answer adds to it.
        if (parts.length === 1 && parts[0] === "allowed" && messageGrantsEnabled()) {
          if (request.method === "GET") {
            const names = new Map((context.computer?.()?.recentApps() ?? []).map(app => [app.bundleID, app.name]));
            return json({ allowed: await Promise.all((await approvals.allowed()).map(async action => {
              const [, bundle = "", program] = /^ox\.computer\.send:([^#]+)(?:#(.+))?$/.exec(action) ?? [], name = bundle && (names.get(bundle) ?? await appName(bundle) ?? bundle);
              return { action, ...!bundle ? {} : program ? { app: programName(program), place: name } : { app: name } };
            })) });
          }
          if (request.method !== "DELETE") throw new HTTPError(405, "Allow it on a card.");
          const { action, ...more } = Object.fromEntries(_url.searchParams);
          if (Object.keys(more).length || !action || !/^ox\.computer\.(?:terminal$|send:)/.test(action)) throw new HTTPError(400, "Say which one to take back.");
          const ended = await approvals.disallow(action);
          if (ended) context.emit({ type: "approvalHistory" });
          return json({ ended });
        }
        if (parts.length === 1 && parts[0] === "history" && request.method === "GET") {
          if (!museParityEnabled()) return json({ available: false });
          const { all, ...query } = Object.fromEntries(_url.searchParams), store = context.profile().approvalHistory;
          if (Object.keys(query).some(key => !["q", "sort", "limit", "cursor"].includes(key)) || all !== undefined && all !== "1") throw new HTTPError(400, "Unknown approval-history query field.");
          try {
            // Decision 0293: a client that asks for all of it reads on through the archive; an earlier one keeps its bounded list of the recent decisions.
            if (all && !query.q && (query.sort ?? "modified") === "modified") return json({ available: true, ...await archivedPage(store, query) });
            const records = await (all ? store.list() : store.recent());
            const result = metadataPage(records.map(row => ({ ...row, name: row.label, modified: Date.parse(row.recordedAt) })), query, "approvalHistory");
            return json({ available: true, records: result.items.map(({ name: _name, modified: _modified, ...row }) => row), total: result.total, nextCursor: result.nextCursor });
          } catch (error) { throw error instanceof OxError ? new HTTPError(error.code === "conflict" ? 409 : 503, error.message) : error; }
        }
        if (!parts.length && request.method === "GET") return json({ approvals: approvals.entries() });
        if (!parts.length && request.method === "DELETE") { await approvals.forgetAll(); context.emit({ type: "services" }); return json({ cleared: true }); }
        if (parts.length === 1 && request.method === "DELETE") {
          if (!approvals.entries().some(entry => entry.action === parts[0])) throw new HTTPError(404, "Approval not found");
          await approvals.set(parts[0]!, undefined);
          context.emit({ type: "services" });
          return json({ deleted: true });
        }
        throw new HTTPError(404, "Not found");
      },
    },
  };
};

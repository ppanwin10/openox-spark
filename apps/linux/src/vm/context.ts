import type { AppFileRequest, BesideWork, ConversationWatch, AttachedService, FileBackend, FileMount, FunctionCall, FunctionHandler, GoalTaskBinding, LinuxProfile, ModelChoice, ServiceKind, SpaceScheduleBinding, TransientImage } from "@openox/agent/linux";
import type { HostSettings } from "../config";
import type { Logger } from "../logs";
import type { PromptResponse, QuietGoalReport } from "@openox/agent/linux";
import type { Notice } from "../notifications";
import type { Providers } from "../providers";
import type { BrowserManager } from "./browser/manager";
import type { Computer } from "../computer";
import type { Health } from "../health";
import type { CommandLog } from "../command-log";
import type { ChangesReader } from "./coding";
import type { CaptureMarks } from "./capture-marks";

/** Decision 0118: the shared folders in which a chat's commands are approved "for this chat" (a share's id and name, when it was given and when it would lapse, in milliseconds since 1970); `end` ends the approval for one
 * folder (its id) or for all of the chat's, and says how many ended. */
export interface ChatApprovals { list(chat: number): { folder: string; name: string; given: number; lapses: number }[]; end(chat: number, folder?: string): number }

export type VMEvent = { type: "pages" | "services" | "schedules" | "skills" | "secrets" | "repositories" | "todos" | "notifications" | "review" | "settings" | "watches" | "goals" | "discovery" | "identity" | "approvalHistory" | "computer" }
  /** Decision 0107 (2d-1): with kept pages, a Space data write names each Space granted the data file (one event each). */
  | { type: "library"; space?: string };
export type SpaceConnectionProof = { domain: string; kind: "api" | "web" | "mcp"; repository: string; definition: string; revision: number; proof: string; connected: boolean; verifiedAt: string | null };
/** Decision 0105 (step 3, 3e): a chat as a device saw it when it deleted it without the Host (or as the Host's question showed it): its last activity, title,
 * pin, archive and recall. */
export type ChatSeen = { lastActivity: number | null; title: string; favorite: boolean; archived: boolean; recall: boolean };
export interface VMPaths {
  root: string;
  data?: string;
  state: string;
  browser: string;
  repositories: string;
  local: string;
  bundled: string;
  scratch: string;
}
export type ComputerRun = { request: string; owner: string; epoch: number; receipt: string; route(): Promise<string>; correction(): boolean };
export interface VMContext {
  readonly hostID: string;
  readonly version: string;
  readonly paths: VMPaths;
  readonly logs: Logger;
  readonly providers: Providers;
  readonly browser: BrowserManager;
  /** Decision 0103 (OPENOX_RUN_CARD): what the agent's commands are doing, for the Run card. */
  readonly commands?: CommandLog;
  profile(): LinuxProfile;
  submit(id: number, text: string, attachments?: string[], origin?: Parameters<LinuxProfile["send"]>[3], requestID?: string,
    schedule?: { id: string; active(): boolean; goal?: string; followUp?: boolean; unattended?: true; waits?: true; audit?: { key: string; conversation: number } }, submission?: Parameters<LinuxProfile["send"]>[5], timeZone?: string): ReturnType<LinuxProfile["send"]>;
  settings(): HostSettings;
  updateSettings(change: Partial<HostSettings>, verify?: () => void | Promise<void>): Promise<void>;
  defaultModel(): ModelChoice | undefined;
  emit(event: VMEvent): void;
  onDiscoveryInput?(wake: () => void): () => void;
  discoveryEpoch?(): number;
  discoveryReports?(): Promise<QuietGoalReport[]>;
  quietConnectorProofs?(): Promise<ReadonlyMap<string, string>>;
  pollQuietConnectors?(signal: AbortSignal): Promise<void>;
  notify(notice: Notice): void;
  notificationProblem?(): string | null;
  contentBlocked?(): boolean;
  contentEpoch?(): number;
  withContentEpoch?<T>(epoch: number, work: () => Promise<T>): Promise<T>;
  ownerActive?(owner: string): Promise<boolean>;
  /** Decision 0105 (step 3, 3b): a device's name as the Host lists it (Settings › Devices). */
  deviceName?(owner: string): Promise<string | undefined>;
  serviceDependencies?(domain: string): Promise<{ schedules: number; activeSchedules: number }>;
  permissionSchedules(): Promise<{ id: string; name: string }[]>;
  familiarWebVisit(url: string): Promise<boolean>;
  savedLogin?(site: string): Promise<{ url: string; username: string; password: string } | undefined>;
  saveLogin?(url: string, username: string, password: string): Promise<void>;
  spaceConnectionProof(domain: string): Promise<SpaceConnectionProof>;
  spaceTask(call: FunctionCall): SpaceScheduleBinding | undefined;
  goalTask?(conversationId: number): GoalTaskBinding | undefined;
  computer?(): Computer | null;
  /** Decision 0299: how the computer is doing, and what the agent started on it. */
  health?(): Health | undefined;
  computerRun?(id: number): ComputerRun | undefined;
  windowRun?(id: number): ComputerRun | undefined;
  /** Decision 0084: whether the chat's work came through the relay, where the agent may not use the computer unless the screen gate is on. */
  relayOrigin?(conversationId: number): boolean;
  /** Decision 0084: a change to a chat's own work (a follow-through of it) that arrives through the relay makes the chat relay work. */
  relayWork?(request: Request, conversationId: number | null): void;
  /** Decision 0076: the person's answer to the card a chat waits on, as the chat's respond route gives it (decision 0105, step 3, 3c: one given on a device
   * without the Host). */
  answerCard?(request: Request, conversationId: number, promptId: string, response: PromptResponse): void;
  /** Decision 0105 (step 3, 3d): a change a device made to a chat's title, pin, archive or recall without the Host, at its time, applied as `Host.applyChatChange`
   * applies it (`key`, the change's hashed id). */
  applyChatChange?(conversationId: number, key: string, at: number, change: { title?: string; favorite?: boolean; archived?: boolean; recall?: boolean }):
    Promise<{ result: "applied" | "merged" | "gone" | "refused"; reason?: string; item?: unknown }>;
  renameSuggested?(conversationId: number, before: string, title: string): Promise<boolean>;
  /** Decision 0105 (step 3, 3e): a chat deleted on a device without the Host, as it saw it (or as the Host's question showed it), applied as
   * `Host.applyChatDelete` applies it. */
  applyChatDelete?(conversationId: number, key: string, seen: ChatSeen): Promise<{ result: "applied" | "gone" | "asks" | "refused"; reason?: string; item?: unknown }>;
  /** Decision 0084: a chat the agent starts, or a check made for a chat, starts as the chat it comes from is. */
  relayInherit?(from: number, to: number): void;
  /** Decision 0105 (step 4, 4b): an Undo's fork took a chat's place: the messages waiting for the chat go to the fork. */
  chatReplaced?(from: number, to: number): void;
  /** Decision 0084: the chat a relay-written task runs in is relay work, and a check chat that is over no longer needs its mark. */
  relayMark?(conversationId: number): void;
  relayForget?(conversationId: number): void;
  /** Decision 0084: a task the relay wrote or changed (`relayTouch` for a request, `relayAuthor` for a relay chat's agent): what it starts is relay work; a person's edit or delete at home ends that. */
  relayTouch?(request: Request, taskId: string): boolean;
  relayAuthor?(taskId: string): void;
  relayAuthored?(taskId: string): boolean;
  relayClear?(taskId: string): void;
  /** Decision 0057: a follow-through's step as a hidden-prompt turn in the user's chat, with the rules of the user's own turn. */
  continueChat?(id: number, text: string, options: { title: string }): ReturnType<LinuxProfile["send"]>;
  /** Decision 0057: a message from the Host in a chat (a follow-through is blocked or ended); shown, not part of the model's context. `keepRead` (decision 0097): a chat that was read stays read. */
  chatNotice?(id: number, notice: Record<string, string | number>, options?: { keepRead?: boolean }): Promise<void>;
  /** Decision 0307: work in a hidden chat was called off, so what it had asked chats of its own to do stops as well. */
  conversationStopped?(id: number): Promise<void>;
  /** Decision 0082 (12b): on This iPhone, hands the app the pending reminders to schedule as local notifications; says whether notifications are allowed. */
  deviceReminders?(): Promise<"allowed" | "denied" | "unknown">;
  /** Decision 0085: on an away space's core, the computer it stands in for (null on This iPhone itself). */
  away?(): { computer: string; cause: "asleep" | "away"; since: string } | null;
  /** Decision 0083: Todos were added or removed outside the Todo routes (a device joined); the modules that keep timers for them read them again. */
  todosChanged?(): Promise<void>;
  /** Decision 0083 (part 1b): the skills the person turned off here, and turning one on or off or forgetting its state (the skills module keeps them). */
  disabledSkills?(): ReadonlySet<string>;
  setSkillEnabled?(name: string, enabled: boolean): Promise<void>;
  forgetSkill?(name: string): Promise<void>;
}
export interface VMModule {
  /** Decision 0083: Todos changed outside the Todo routes (see VMContext.todosChanged). */
  todosChanged?(): Promise<void>;
  /** Decision 0082 (12b): a request in a chat has ended (after its reply is kept). */
  requestSettled?(conversationId: number, outcome: string, requestID: string | undefined, request: string | undefined): Promise<void>;
  quietConnectorProofs?(): Promise<ReadonlyMap<string, string>>;
  pollQuietConnectors?(signal: AbortSignal): Promise<void>;
  finishDiscoveryTurn?(id: number, submission: string, answer: string): Promise<void>;
  discoveryReports?(): Promise<QuietGoalReport[]>;
  handlers?: Record<string, FunctionHandler>;
  limitations?: string[];
  serviceKinds?: ServiceKind[];
  mounts?: FileMount[];
  requestFolders?(call: FunctionCall): FileBackend | undefined;
  appFiles?(call: FunctionCall, request: AppFileRequest): FileBackend;
  attachedServices?(conversationId: number): Promise<AttachedService[]>;
  conversationRemoved?(conversationId: number): Promise<void>;
  conversationForked?(sourceId: number, forkId: number): Promise<void>;
  conversationReplaced?(sourceId: number, replacementId: number): Promise<void>;
  /** Decision 0062: a chat is being archived; its recurring work moves to Main chat (`mainChat` finds or starts it, asked only when there's work to move). */
  conversationArchived?(conversationId: number, mainChat: () => Promise<number | null>): Promise<void>;
  /** Decision 0106: the person stopped this chat's work; its working children stop with it. */
  conversationStopped?(conversationId: number): Promise<void>;
  skills?(): Promise<{ name: string; description: string }[]>;
  disabledSkills?(): ReadonlySet<string>;
  /** Decision 0083 (part 1b): see VMContext.setSkillEnabled and forgetSkill. */
  setSkillEnabled?(name: string, enabled: boolean): Promise<void>;
  forgetSkill?(name: string): Promise<void>;
  skillUsed?(name: string): void;
  reviewSkill?(name: string): Promise<string | undefined>;
  invokeSkill?(name: string): Promise<{ name: string; instructions: string; services: string[] } | undefined>;
  attachServices?(conversationId: number, domains: string[]): Promise<void>;
  routes?: Record<string, VMRoute>;
  start?(): Promise<void>;
  close?(): Promise<void>;
  /** Decision 0108: what the agent changed in the shared git folders this chat's commands ran in, read for the Changes sheet (OPENOX_RUN_CHANGES). */
  changes?: ChangesReader;
  /** Decision 0113 (§5): the marks on the pictures the agent took of its pages, kept by the Host (OPENOX_CODE_CAPTURE). */
  captures?: CaptureMarks;
  /** Decision 0118: the folders approved "for this chat", for the commands route, and ending them (OPENOX_APPROVE_CHAT). */
  chatApprovals?: ChatApprovals;
  content?: { busy?(): boolean; snapshot?(): Promise<{ data: Record<string, unknown>; files: { path: string; data: Uint8Array }[] }>;
    reset?(expected: Record<string, string | null>): Promise<void> };
  serviceDependencies?(domain: string): Promise<{ schedules: number; activeSchedules: number }>;
  permissionSchedules?(): Promise<{ id: string; name: string }[]>;
  conversationWatches?(conversationId: number): Promise<ConversationWatch[]>;
  familiarWebVisit?(url: string): Promise<boolean>;
  savedLogin?(site: string): Promise<{ url: string; username: string; password: string } | undefined>;
  saveLogin?(url: string, username: string, password: string): Promise<void>;
  spaceConnectionProof?(domain: string): Promise<SpaceConnectionProof>;
  spaceTask?(call: FunctionCall): SpaceScheduleBinding | undefined;
  goalTask?(conversationId: number): GoalTaskBinding | undefined;
  taskTools?(conversationId: number): readonly string[] | undefined;
  routineTask?(conversationId: number): boolean;
  /** A run nobody sees (a follow-through check): no notification when it finishes. */
  quietRun?(conversationId: number): boolean;
  beforeFunction?(call: FunctionCall): Promise<void>;
  afterFunction?(call: FunctionCall, result: unknown): Promise<void>;
  beforeModelRequest?(conversationId: number): Promise<void>;
  transientImages?(conversationId: number): TransientImage[];
  hiddenFunctions?(conversation?: number): readonly string[];
  noCards?(conversationId: number): boolean;
  /** Decision 0307: what the agent of a chat has to know of the work beside it. */
  besideWork?(conversationId: number): BesideWork | undefined;
  atScreen?(conversationId: number): string | undefined;
}
export type VMRoute = (request: Request, url: URL, parts: string[], owner?: string) => Promise<Response>;
export type VMFactory = (context: VMContext) => VMModule | Promise<VMModule>;

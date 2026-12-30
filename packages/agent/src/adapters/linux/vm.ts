import type { TurnState } from "../../core/prompts";
import type { FileBackend, FileMount } from "../../core/file-mounts";
import type { FileOperation } from "../../core/filesystem";
import type { MessageTarget, Step } from "./transcript";
import type { LinuxProfile } from "./profile";
import type { SpaceScheduleBinding } from "./library-contracts";
import type { GoalTaskBinding } from "./goal-contracts";

export interface PromptField { name: string; label: string; secret?: boolean; optional?: boolean; multiline?: boolean }
export type PromptRequest =
  | { kind: "choice"; body: string; options: string[] }
  | { kind: "approval"; title: string; body: string; detail?: string; persistentScope?: "site"; options?: readonly string[];
    /** Decision 0298: lines of the body in other languages, by the line, where the Host writes them for this one card, so no device can have them in its own words. */
    translated?: Record<string, Record<string, string>>;
    /** Decision 0303: what the answer that allows more is about: whom the assistant may write to then, or commands in a terminal; and any other permission by its name, a site's by the site. */
    covers?: MessageTarget; allows?: string;
    /** Decision 0105 (step 3, 3c): approving writes a permission (a standing goal follow-through's, a one-time run's consent), so the card is answered only at
     * the Host, never from a device without it. */
    grants?: true;
    /** Decision 0105 (step 3, 3c): the action the card approves (as its approval is recorded), which decides whether a device may answer it without the
     * Host (`answerableOffline`). Without one, it may not. */
    action?: string }
  | { kind: "form"; title: string; body: string; fields: PromptField[]; submit?: string; secure?: true }
  | { kind: "page"; title: string; body: string; page: string; done: string; login?: boolean; saveLogin?: boolean };
export type PromptAnswer = { kind: "answer"; text: string; approvedBy?: string } | { kind: "values"; values: Record<string, string> } | { kind: "cancelled" };
export type PromptResponse = string | { values: Record<string, string> } | { cancel: true };
export const approvalOptions = ["Approve", "Always approve", "Deny"] as const;
export const windowImageAction = "ox.computer.windowImage";

export interface Attachment { name: string; mimeType: string; bytes: number; data?: string; text?: string }
/** An image the model sees with the tool result whose text contains `marker`, in the run that made it; it is never stored. */
export interface TransientImage { marker: string; data: string; mimeType: string; verify?(): Promise<void> }
export interface ExecutionBudget { fetches: number; attachments: Attachment[] }
export type AttachedService = TurnState["attachedServices"][number];
export type ServiceKind = NonNullable<TurnState["hostContext"]>["hosts"][number]["serviceKinds"][number];

export interface FunctionCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly conversationId: number;
  /** The chat this is for, where what it makes belongs: its own, or the one it works beside (decision 0307). */
  readonly chat: number;
  readonly signal: AbortSignal;
  readonly step: Step;
  readonly execution: ExecutionBudget;
  readonly requestID?: string;
  readonly profile: LinuxProfile;
  update(fields: Partial<Step>): Promise<void>;
  ask(request: PromptRequest): Promise<PromptAnswer>;
  untimed<T>(work: () => Promise<T>): Promise<T>;
  evaluate(source: string, args: unknown): Promise<{ value: unknown; logs: string[] }>;
  readonly page?: { path: string; source?: { id: string; fileId: string; sha256: string; grants: string } };
  /** Decision 0076: set when this step's card waits for the person without holding the turn (the card's title); the step goes on by itself once answered. */
  handedOff?: string;
}
export type FunctionHandler = (call: FunctionCall) => Promise<unknown>;
export interface AppFileRequest { operation: FileOperation; path: string; diagnostics: { path: string; message: string }[] }

/** Decision 0307: what is at work beside a chat now (without `since`, it waits for the computer), and what came of it in the last days, newest first. */
export interface BesideWork { now: { name: string; doing: string; since?: number; /** Decision 0308: it has the computer, in this app. */ screen?: string }[]; past: { at: number; name: string; result: string; told: boolean }[] }
export interface HostFunctions {
  handlers: Record<string, FunctionHandler>;
  limitations?: string;
  serviceKinds?: ServiceKind[];
  unavailableSkills?: readonly string[];
  mounts?: readonly FileMount[];
  requestFolders?(call: FunctionCall): FileBackend | undefined;
  appFiles?(call: FunctionCall, request: AppFileRequest): FileBackend;
  skills?(): Promise<TurnState["skills"]>;
  disabledSkills?(): ReadonlySet<string>;
  reviewSkill?(name: string): Promise<string | undefined>;
  skillUsed?(name: string): void;
  attachedServices?(conversationId: number): Promise<AttachedService[]>;
  conversationRemoved?(conversationId: number): Promise<void>;
  conversationForked?(sourceId: number, forkId: number): Promise<void>;
  conversationReplaced?(sourceId: number, replacementId: number): Promise<void>;
  /** Decision 0062: a chat is being archived; its recurring work moves to Main chat (`mainChat` finds or starts it, asked only when there's work to move). */
  conversationArchived?(conversationId: number, mainChat: () => Promise<number | null>): Promise<void>;
  /** Decision 0106: the person stopped this chat's work; its working children stop with it. */
  conversationStopped?(conversationId: number): Promise<void>;
  spaceTask?(call: FunctionCall): SpaceScheduleBinding | undefined;
  goalTask?(conversationId: number): GoalTaskBinding | undefined;
  taskTools?(conversationId: number): readonly string[] | undefined;
  /** Decision 0094: the chat's current run is a routine's own scheduled one (the agent's note to the person), which the evidence-only mode does not route: it is not a request to classify. */
  routineTask?(conversationId: number): boolean;
  beforeFunction?(call: FunctionCall): Promise<void>;
  afterFunction?(call: FunctionCall, result: unknown): Promise<void>;
  beforeModelRequest?(conversationId: number): Promise<void>;
  transientImages?(conversationId: number): TransientImage[];
  hiddenFunctions?(conversation?: number): readonly string[];
  /** Decision 0296: the chat's current turn is the agent's own follow-up, which shows no card but a question of its own. */
  noCards?(conversationId: number): boolean;
  besideWork?(conversationId: number): BesideWork | undefined;
  /** Decision 0308: the app in which this chat's agent uses the computer now; undefined when it doesn't. */
  atScreen?(conversationId: number): string | undefined;
}

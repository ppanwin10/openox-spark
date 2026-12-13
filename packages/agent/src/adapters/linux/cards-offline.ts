import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { keepAnswer } from "./field-times";
import { OxError } from "./functions";

/** Decision 0105 (step 3, 3c): what each card's answer a device gave without the Host came to, by the change's id (hashed), so one sent again (its answer
 * lost) is answered as the first time: given (applied), or not, the card no longer waiting (ended), with the answer the chat recorded if it had one (kept 30
 * days, and 10,000 at most). A document of its own: nothing is added to a chat's own records. */
const answerSchema = Type.Object({
  at: Type.Number({ minimum: 0 }), result: Type.Union([Type.Literal("applied"), Type.Literal("ended")]), answer: Type.Optional(Type.String({ maxLength: 2_000 })),
}, { additionalProperties: false });
const stateSchema = Type.Object({ applied: Type.Record(Type.String(), answerSchema) }, { additionalProperties: false });
type State = Static<typeof stateSchema>;
export type CardAnswer = Omit<Static<typeof answerSchema>, "at">;
const OfflineCards = defineDoc<State>({
  kind: "ox.cards.offline", version: 1, scope: "session", initial: () => ({ applied: {} }),
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 31,
});
const context = BACKGROUND_CONTEXT;
function valid(state: State) {
  if (!Value.Check(stateSchema, state)) {
    throw new OxError("unavailable", "The record of cards answered without the Host is invalid. No empty replacement was created.", "Restore or repair this Profile before answering cards from other devices.");
  }
  return state;
}

export class OfflineCardsStore {
  private readonly harness: Harness;
  constructor(harness: Harness) { this.harness = harness; }
  /** What the change with this (hashed) id came to, if it was answered before. */
  async answered(key: string): Promise<CardAnswer | undefined> {
    const stored = await this.harness.snapshot(OfflineCards, context);
    if (!stored) return undefined;
    const applied = valid(stored as State).applied;
    if (!Object.hasOwn(applied, key)) return undefined;
    const { at: _, ...answer } = applied[key]!;
    return answer;
  }
  async keep(key: string, answer: CardAnswer) {
    await this.harness.commit(async tx => { keepAnswer(valid(await tx.doc(OfflineCards)).applied, key, { at: Date.now(), ...answer }); }, context);
  }
}

/** An approval's answers a device may give: never Always approve (a rule) nor a hand-off's (I'll do it myself, I'll do it, Let OpenOx try). */
export const offlineAnswers: readonly string[] = ["Approve", "Approve once", "Approve for this task", "Deny", "Cancel"];
/** Decision 0105 (step 3, 3c): the approvals a device may answer without the Host, by the action each approves, why it may, and which of the answers
 * above (`answers`; all of them unless it says): none changes keys, secrets, sign-ins or saved logins, permissions or rules, connections or connectors,
 * browser extensions or profiles, devices or the Host's own settings, starts work that runs on its own, or deletes. Any other approval waits for the Host,
 * one added later included. */
export const offlineApprovals: Readonly<Record<string, { reason: string; answers?: readonly string[] }>> = {
  "ox.code.run": { reason: "a terminal command, run once in the shared folder's sandbox, which can change only that folder" },
  "ox.code.network": { reason: "that command let use the internet, asked for each command and never remembered" },
  "ox.code.start": { reason: "starts a project in a shared folder: files written there, as a command could" },
  "ox.schedule.create": { answers: ["Approve", "Approve once", "Deny", "Cancel"], reason: "a reminder or scheduled task; its runs ask again (one carrying its "
    + "run's consent writes a permission, and waits). Not Approve for this task: the task's later create carrying its run's consent would skip its card" },
  "ox.todo.create": { reason: "a to-do, as the To-dos page makes one without the Host" },
  "ox.todo.update": { reason: "a to-do changed, as the To-dos page changes one without the Host" },
  "ox.goal.create": { reason: "a goal, as the Goals page makes one without the Host (following it daily is a card of its own, which waits)" },
  "ox.goal.update": { reason: "a goal changed, as the Goals page changes one without the Host" },
  "ox.plan.capture": { reason: "saves to-dos, reminders and goals for this task: no deletion, permanent preference or background run (the card says so)" },
  "ox.feed.publish": { reason: "adds entries to the person's own Feed" },
  "ox.idea.publish": { reason: "adds entries to the person's own Ideas" },
  "ox.memory.propose": { reason: "a memory suggestion, inactive until the person reviews it" },
  "ox.skill.propose": { reason: "a skill suggestion, inactive until the person reviews it" },
  "ox.provider.generate": { reason: "runs the chosen model once on the text shown (the card says it may cost)" },
  "ox.web.search": { reason: "an anonymous public web search" },
  "ox.conversation.search": { reason: "reads the person's past chats for this request" },
  "ox.goal.list": { reason: "reads the person's goals" },
  "ox.watch.list": { reason: "reads the person's page watches" },
  "ox.feed.list": { reason: "reads the person's Feed" },
  "ox.idea.list": { reason: "reads the person's Ideas" },
  "ox.web.browser.commit": { reason: "a browser job's final click (an order, a booking, a send) as the card names it, once; the page is checked unchanged before it" },
};
/** Browser visiting a site's public pages without signing in (no profile, sign-in or file is used). */
const publicPages = /^ox\.web\.browser(?::[a-z0-9.-]{1,253}:|\.)publicPages$/;
/** The agent's own questions: their answers are what it asked (a Host function's own choice, such as "Delete secret?", is not one). */
const agentQuestions: ReadonlySet<string> = new Set(["ox.user.choose"]);
/** What the Host knows of a card: its kind, the function whose step asked it, and for an approval the action it approves and whether approving writes a
 * permission (`grants`). */
export type OfflineCard = { kind?: string; step?: string; action?: string; grants?: boolean; secure?: boolean; fields?: readonly { secret?: boolean }[] };
/** The answers a device may give this approval: its listed action's (none: it isn't listed, or approving it writes a permission). */
export function offlineApprovalAnswers(card: OfflineCard): readonly string[] {
  if (card.kind !== "approval" || card.grants === true || typeof card.action !== "string") return [];
  if (Object.hasOwn(offlineApprovals, card.action)) return offlineApprovals[card.action]!.answers ?? offlineAnswers;
  return publicPages.test(card.action) ? offlineAnswers : [];
}
/** Decision 0105 (step 3, 3c): whether a device may answer this card without the Host. Only the agent's own questions (asking for nothing secret) and
 * the approvals listed above that write no permission; hand-offs, Host functions' own questions and anything else wait for the Host. */
export function answerableOffline(card: OfflineCard) {
  const kind = card.kind ?? "choice";
  if (kind === "choice" || kind === "form") return agentQuestions.has(card.step ?? "") && card.secure !== true && !card.fields?.some(field => field.secret === true);
  return offlineApprovalAnswers(card).length > 0;
}

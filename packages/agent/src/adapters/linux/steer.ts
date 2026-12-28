import type { Message } from "@earendil-works/pi-ai";

/** Decision 0120: a message the person sent to a working run, to be read at its next step. Only the Host makes one, and every reader that looks for the request's own user message skips it. */
export const steerKind = "ox.user.steer";
export const steerNote = "The person sent this while you were working on the request above. Take it into account and carry on.";

/** What the agent core is given: the person's words, then the fixed sentence. A person's own message is one string, and a reply's second part is a quote, so neither can have this shape. */
export const steerContent = (text: string) => [{ type: "text" as const, text }, { type: "text" as const, text: steerNote }];

export function isSteerMessage(message: Message): boolean {
  if (message.role !== "user" || typeof message.content === "string" || message.content.length !== 2) return false;
  const [words, note] = message.content;
  return words?.type === "text" && note?.type === "text" && note.text === steerNote;
}

/** Decision 0302: what the Host asks the agent, once, when a request would end without a word the person can read. It is part of the request, and nobody but the agent sees it. */
export const replyNote = "(From OpenOx, not from the person.) They haven't received a reply. They only see your last message, and it was empty; whatever you wrote before or beside a tool call hasn't reached them. "
  + "Write your complete reply to them now, in the language of their message. Don't mention this note, and don't call any tools.";
export const replyNoteContent = () => [{ type: "text" as const, text: replyNote }];
/** A person's own message is one string, a reply to a message has two parts, and so does a steer, so none of them can have this shape. */
export function isReplyNote(message: Message): boolean {
  if (message.role !== "user" || typeof message.content === "string" || message.content.length !== 1) return false;
  const [note] = message.content;
  return note?.type === "text" && note.text === replyNote;
}
/** Decision 0302: what the Host adds to the result of the agent's own bookkeeping. It is for the agent alone, so whoever reads the result leaves it out. */
export const deliveryNote = (arrived: boolean) => ({ type: "text" as const, text: arrived
  ? "(The person has what you wrote before this call. If nothing is missing, end here without another word.)"
  : "(Whatever you wrote before this call hasn't reached the person. When all steps are done, write your complete reply as your last message.)" });
const deliveryNotes = new Set([true, false].map(arrived => deliveryNote(arrived).text));
export const ownResult = <T extends { type: string }>(content: readonly T[]) => content.filter(part => !(part.type === "text" && deliveryNotes.has((part as unknown as { text: string }).text)));
/** Whether a user message belongs to the request before it instead of beginning one. */
export const joinsRequest = (message: Message) => isSteerMessage(message) || isReplyNote(message);

/** The newest user message that begins a request: a steer joins the request it was sent to. */
export function requestUser<T extends Message>(newestFirst: Iterable<T>): T | undefined {
  for (const message of newestFirst) if (message.role === "user" && !joinsRequest(message)) return message;
}

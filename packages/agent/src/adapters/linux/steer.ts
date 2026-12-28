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

const noteHead = "(From OpenOx, not from the person.) ";
const beginning = (text: string) => { const letters = Array.from(text.replace(/\s+/g, " ").trim()); return `“${letters.slice(0, 80).join("")}${letters.length > 80 ? "…" : ""}”`; };
/** What the person has of the agent's words since they last wrote, and the last of what they had before that. */
const theyHave = (has: readonly string[], before: string) => `${has.length > 4 ? "among other things " : ""}${has.slice(-4).map(beginning).join(", ")}${before ? `, and from before their last message ${beginning(before)}` : ""}`;
/** Decision 0302: what the Host asks the agent, once, when a request would end without the word the person waits for; `has`: what they have heard since they last wrote, `before`: the last they had heard by then. It is part of the request, and nobody but the agent sees it. */
export const replyNoteContent = (has: readonly string[] = [], before = "") => [{ type: "text" as const, text: noteHead + (has.length
  // It may have said everything before its last step. Only the agent knows, so it isn't made to say it twice.
  ? `They have ${theyHave(has, before)}. Your last message was empty, and whatever you wrote beside a tool call since hasn't reached them. If that is your complete reply, end here without another word. Otherwise write what they are still missing now, `
  : before ? `They have what you wrote before their last message, ${beginning(before)}, but no answer to that message: your last one was empty, and whatever you wrote beside a tool call since hasn't reached them. Answer it now, without repeating what they have, `
  : "They haven't received a reply. They only see your last message, and it was empty; whatever you wrote before or beside a tool call hasn't reached them. Write your complete reply to them now, ")
  + "in the language of their message. Don't mention this note, and don't call any tools." }];
/** A person's own message is one string, a reply to a message has two parts, and so does a steer, so none of them can have this shape. */
export function isReplyNote(message: Message): boolean {
  if (message.role !== "user" || typeof message.content === "string" || message.content.length !== 1) return false;
  const [note] = message.content;
  return note?.type === "text" && note.text.startsWith(noteHead);
}
/** Decision 0302: what the Host adds to the result of the agent's own bookkeeping: which of its words have reached the person, and whether it did more after them (`open`). It is for the agent alone, so whoever reads the result leaves it out. */
export const deliveryNote = (has: readonly string[], open: boolean, before = "") => ({ type: "text" as const, text: `(Note from OpenOx: ${!has.length
  ? before ? "nothing you wrote since their last message has reached the person. When all steps are done, answer it completely in your last message."
    : "whatever you wrote with this call hasn't reached the person. When all steps are done, write your complete reply as your last message."
  : open ? `the person has ${theyHave(has, before)}; whatever you wrote beside a tool call since hasn't reached them. Finish all steps first. If that is your complete reply, end without another word. Otherwise write what they are still missing as your last message.`
  : `the person has ${theyHave(has, before)}. If that is your complete reply, end here without another word. Otherwise write what they are still missing as your last message.`})` });
/** Every form of that note, whatever it quotes. */
const deliveryNotes = [[], ["\0"]].flatMap(has => ["", "\0"].flatMap(before => [true, false].map(open => deliveryNote(has, open, before).text)))
  .map(text => new RegExp(`^${text.split("“\0”").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(?:among other things )?“.{0,81}”(?:, “.{0,81}”){0,3}")}$`, "u"));
/** A result without the Host's own note at its end. What a page or a file says stays, even if it begins like one. */
export const ownResult = <T extends { type: string }>(content: readonly T[]) => {
  const last = content.at(-1) as { type: string; text?: string } | undefined;
  return content.slice(0, last?.type === "text" && deliveryNotes.some(note => note.test(last.text ?? "")) ? -1 : undefined);
};
/** Whether a user message belongs to the request before it instead of beginning one. */
export const joinsRequest = (message: Message) => isSteerMessage(message) || isReplyNote(message);

/** The newest user message that begins a request: a steer joins the request it was sent to. */
export function requestUser<T extends Message>(newestFirst: Iterable<T>): T | undefined {
  for (const message of newestFirst) if (message.role === "user" && !joinsRequest(message)) return message;
}

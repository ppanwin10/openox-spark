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

/** The newest user message that begins a request: a steer joins the request it was sent to. */
export function requestUser<T extends Message>(newestFirst: Iterable<T>): T | undefined {
  for (const message of newestFirst) if (message.role === "user" && !isSteerMessage(message)) return message;
}

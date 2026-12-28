export const reactionEmojis = ["👍", "❤️", "😂", "🎉", "😮", "🙏"] as const;
export type ReactionEmoji = typeof reactionEmojis[number];
export type MessageRef = { profileId: string; conversationId: number; source: string; revision: string; epoch: number };
export type MessageTarget = { ref: MessageRef; role: "user" | "assistant"; emoji: ReactionEmoji | null; agentEmoji?: ReactionEmoji };
export type MessageActionsView = { revision: number; targets: Record<string, MessageTarget>; limited: boolean };
/** `line`: the message as one line of plain words (decision 0302). */
export type MessageSource = MessageTarget & { text: string; excerpt: string; line: string; truncated: boolean; actionRevision: number };
export type SubmissionProof = { requestId: string; status: string; replayed: boolean; inputApplied: boolean };
export type SideReview = { scope: { device: string; connection: string; epoch: number }; id: number; revision: string };
export type TurnChoice = { review: SideReview; entry: number; source: string };
export type RetainedTurn = { entry: number; kind: NonNullable<ReturnType<typeof retainedInputKind>> };
export type RerunReceipt = { requestId: string; choice: TurnChoice; id: number; main: boolean; edited: boolean; submitted: boolean };
export function retainedInputKind(files: boolean, quote: boolean, skill: boolean) {
  if (skill) return files ? "skillFiles" : "skill";
  if (quote) return files ? "quoteFiles" : "quote";
  return files ? "files" : undefined;
}
export const messageActionLimits = { targets: 1_000, requests: 1_000, metadataBytes: 2 * 1_048_576,
  sourceBytes: 1_048_576, projectionBytes: 512 * 1_024, reactionBodyBytes: 4_096, messageBodyBytes: 512 * 1_024, quoteScalars: 4_000, excerptScalars: 160 };

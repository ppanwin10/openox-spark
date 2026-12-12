import type { ReviewCard } from "@openox/agent/linux";
import { HTTPError } from "./http";

export const reviewLimits = { comment: 4_000, fileComments: 50, filePath: 1_024, fileText: 2_000 };
export interface FileComment { path: string; text: string }

/** Decision 0113: the project a card is about, as the person knows it: the folder the repository is in (the project the agent started), or the share's own name. */
export const reviewName = (card: ReviewCard) => card.repos[0]!.inside?.split("/").at(-1) ?? card.repos[0]!.folder;

/** Decision 0113: the comments on files that come with an answer: at most fifty, each a path and some text. */
export function reviewFileComments(value: unknown): FileComment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > reviewLimits.fileComments) throw new HTTPError(400, "Send at most 50 comments on files");
  return value.map(item => {
    const path = (item as Partial<FileComment> | null)?.path, text = (item as Partial<FileComment> | null)?.text;
    if (typeof path !== "string" || typeof text !== "string" || !path || path.length > reviewLimits.filePath || !text.trim() || text.length > reviewLimits.fileText) throw new HTTPError(400, "A comment on a file has a path and some text");
    return { path, text: text.trim() };
  });
}

/** Decision 0113: what Request changes says to the chat: the person's own words, with the comments on files listed under them. */
export const reviewMessage = (card: ReviewCard, comment: string, comments: FileComment[]) => [`About ${reviewName(card)}, changes requested:`, ...comment ? [comment] : [],
  ...comments.length ? ["", "Comments on files:", ...comments.map(item => `- ${item.path}: ${item.text}`)] : []].join("\n");

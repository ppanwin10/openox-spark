import type { ReviewCard } from "@openox/agent/linux";
import { HTTPError } from "./http";

export const reviewLimits = { comment: 4_000, fileComments: 50, filePath: 1_024, fileText: 2_000 };
export interface FileComment { path: string; text: string }

/** Decision 0115: why Keep on main cannot be done, in a sentence (the page has its own words for each, in its languages): what git rules out, and what the card or the move itself does. */
export const keepMessages = {
  several: "This review covers more than one repository. Keep works on one at a time.",
  no_branch: "This work wasn't on a named branch, so there is nothing to keep.",
  on_main: "This work is already on main.",
  nothing: "This request committed nothing to keep.",
  not_repo: "This folder isn't a repository the Host can read now.",
  no_main: "This repository has no ordinary main or master branch to move.",
  branch_gone: "The branch has changed since this review, so what you approved may not be on it any more.",
  already: "main already has this work.",
  main_moved: "main has moved on since this branch was made, so it can't be moved without a merge. Ask the agent to bring the branch up to date, then keep it.",
  checked_out: "main is checked out in this folder, so it is left alone. Switch the folder to another branch first.",
  unreadable: "Git didn't answer in time. Try again.",
  not_approved: "Approve this review first.",
  quiet: "This card asks nothing.",
  unfinished: "Only finished work can be kept.",
  kept: "This was already kept.",
  changed: "main changed while you were looking.",
  failed: "Git couldn't move main. Nothing was changed.",
  unsure: "Git didn't answer, so it isn't known whether main moved. Look at the card again in a moment.",
} as const;
export type KeepWhy = keyof typeof keepMessages;
/** What the Host answers a Keep that cannot be done: 409 for a state of the card or the repository, 502 when git did not answer or did not move main; the code is `keep_` and the reason. */
export const keepRefusal = (reason: KeepWhy) => new HTTPError(reason === "unreadable" || reason === "failed" || reason === "unsure" ? 502 : 409, keepMessages[reason], `keep_${reason}`);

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

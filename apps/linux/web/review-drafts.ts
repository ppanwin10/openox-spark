/** Decision 0113: the comments on files that a person has begun for a review card, kept on this device until they are sent with Request changes or removed. */
export interface Draft { path: string; text: string }
const key = (chat: number, entry: number) => `openox.review.${chat}.${entry}`;
export const draftsEvent = "ox-review-drafts";
/** Comments that storage refused (it is full, or blocked): kept in the page until it is closed, so that what the person wrote is not lost at once. */
const unwritten = new Map<string, Draft[]>();

export function drafts(chat: number, entry: number): Draft[] {
  const refused = unwritten.get(key(chat, entry));
  if (refused) return refused;
  try {
    const stored = JSON.parse(localStorage.getItem(key(chat, entry)) ?? "[]") as unknown;
    return Array.isArray(stored) ? stored.filter((item): item is Draft => typeof item?.path === "string" && typeof item.text === "string" && !!item.text.trim()) : [];
  } catch { return []; }
}

function save(chat: number, entry: number, next: Draft[]) {
  try {
    if (next.length) localStorage.setItem(key(chat, entry), JSON.stringify(next)); else localStorage.removeItem(key(chat, entry));
    unwritten.delete(key(chat, entry));
  } catch {
    if (next.length) unwritten.set(key(chat, entry), next); else unwritten.delete(key(chat, entry));
  }
  window.dispatchEvent(new CustomEvent(draftsEvent, { detail: { chat, entry } }));
}

/** A file's comment: kept, changed or (with no text) removed. */
export function setDraft(chat: number, entry: number, path: string, text: string) {
  const others = drafts(chat, entry).filter(item => item.path !== path);
  save(chat, entry, text.trim() ? [...others, { path, text: text.trim() }] : others);
}

export const clearDrafts = (chat: number, entry: number) => save(chat, entry, []);

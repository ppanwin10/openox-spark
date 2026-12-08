// Decision 0083: the words that say where something came from when a device's OpenOx joined this computer, for the pages that show it (chats, goals,
// Suggested changes). Only with the gate on (`data-combine`).
import { api } from "./client";
import { spacedLatin, t } from "./i18n";

export const combineOn = () => document.documentElement.hasAttribute("data-combine");
/** Where an import's chat or goal came from, while it can be undone. */
export type ImportedFrom = { device: string; kind: string; until: number; mainChat?: true };

/** A chat's or goal's "From iPhone". */
export const fromLabel = (from: ImportedFrom) => spacedLatin(t("combineFrom", { device: from.kind }));
/** The phone's Main chat, as the computer's side chat: its title in this device's language, unless it was renamed. */
export const importedTitle = (title: string, from: ImportedFrom | undefined) =>
  combineOn() && from?.mainChat && title === `Main chat (from ${from.device})` ? spacedLatin(t("combineMainChat", { device: from.device })) : title;
/** Suggested changes: an import's "From Percy's iPhone", in this device's language. (The words mean the same for one written by hand.) */
export const reasonText = (reason: string, manual: boolean) => {
  const device = combineOn() && manual ? /^From (.+)$/.exec(reason)?.[1] : undefined;
  return device ? spacedLatin(t("combineFrom", { device })) : reason;
};
/** The goals an import added, with where they came from (the Goals page's labels). */
export async function goalLabels(): Promise<Map<string, ImportedFrom>> {
  if (!combineOn()) return new Map();
  const result = await api<{ goals?: Record<string, ImportedFrom> }>("/api/combine/labels").catch(() => ({ goals: {} }));
  return new Map(Object.entries(result.goals ?? {}).filter((entry): entry is [string, ImportedFrom] => {
    const from = entry[1] as ImportedFrom | undefined;
    return !!from && typeof from.kind === "string" && typeof from.until === "number" && from.until > Date.now();
  }));
}


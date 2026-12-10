import { createHash } from "node:crypto";

/** Decision 0094: a routine is an ordinary schedule the person turns on from one place. What follows is what makes one of them a single, named thing. Decision 0102 adds the second. */
export const routineKinds = ["morning-note", "evening-wrap-up"] as const;
export type RoutineKind = (typeof routineKinds)[number];
export type RoutineLanguage = "en" | "zh-Hans";
export const routineName: Record<RoutineKind, string> = { "morning-note": "Morning note", "evening-wrap-up": "Evening wrap-up" };
export const routineTitle = (kind: RoutineKind, language: RoutineLanguage) => language === "zh-Hans" ? { "morning-note": "晨间简报", "evening-wrap-up": "晚间回顾" }[kind] : routineName[kind];
/** The time of day each routine has until the person chooses another. */
export const defaultRoutineTimes: Record<RoutineKind, string> = { "morning-note": "07:30", "evening-wrap-up": "21:00" };
/** What a request to change a routine may carry: only the note has a place for the weather. */
export const routineFields: Record<RoutineKind, readonly string[]> = { "morning-note": ["enabled", "time", "city", "language"], "evening-wrap-up": ["enabled", "time", "language"] };
/** What each routine reads that the person's permissions guard, which its switch allows for them (read only, and a rule of their own for any of them is kept). The todo list and the list of scheduled tasks are not guarded, so they need nothing. */
export const routineReads: Record<RoutineKind, readonly string[]> = {
  "morning-note": ["ox.goal.list", "ox.feed.list", "ox.idea.list"],
  "evening-wrap-up": ["ox.goal.list"],
};
/** Decision 0102: a routine that is of no use written hours after its time, because it says where the day stands: the Host moves it to its next time, quietly. */
export const skippedWhenLate = (kind: RoutineKind) => kind === "evening-wrap-up";

/** One identity per Profile and kind, in the form a schedule's id takes, so turning a routine on twice can never make two. */
export function routineId(profile: string, kind: RoutineKind) {
  const hex = createHash("sha256").update(`routine:${profile}:${kind}`).digest("hex").slice(0, 32).toUpperCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
export const routineKindOf = (profile: string, id: string) => routineKinds.find(kind => routineId(profile, kind) === id);

export function parseTime(text: unknown) {
  const match = typeof text === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : undefined;
}
export const timeOf = (hour: number, minute: number) => `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** A place name for the weather: letters (with their marks), numbers and the punctuation a place has, on one line, so it cannot carry an instruction. */
export const validCity = (text: unknown): text is string => typeof text === "string" && /^[\p{L}\p{M}\p{N} ,.'’()-]{1,80}$/u.test(text.trim()) && /[\p{L}\p{N}]/u.test(text);

/** What the agent is asked each morning. The date and time zone come with the turn itself; the city is only what the person typed. */
export function morningNotePrompt(options: { city?: string; language: RoutineLanguage }) {
  return [
    `Write my good-morning note: one short message to me in my own chat, in ${options.language === "zh-Hans" ? "Simplified Chinese" : "English"}.`,
    "Look at what you know and can look up right now, then write 4 to 8 plain, warm lines with no headings:",
    "- Greet me, and give today's weekday and date.",
    "- What needs me today: my todos and goals that are due or overdue, and the reminders I asked you for. Use your tools to look; don't guess.",
    ...options.city ? [`- Today's weather in ${options.city}, in one line (temperature and conditions), from a public source. If you can't find it, leave it out.`] : [],
    "- At most one thing from my Feed or Ideas, or something I asked you to remind me to check, if there is one.",
    "Say only what you found. Never make up a fact, a number or an appointment. Don't do anything on my computer and don't send anything anywhere. Don't ask a question unless something truly needs my answer today. If nothing needs me, say so in a sentence and wish me a good day.",
  ].join("\n");
}

/** What the agent is asked each evening. The date and time zone come with the turn itself; it looks only at the person's own plans and the chat. */
export function eveningWrapUpPrompt(options: { language: RoutineLanguage }) {
  return [
    `Write my evening wrap-up: one short message to me in my own chat, in ${options.language === "zh-Hans" ? "Simplified Chinese" : "English"}.`,
    "Look at what you know and can look up right now, then write 4 to 8 plain, warm lines with no headings:",
    "- Greet me in one short line that fits the time of day it is now.",
    "- What got done today so far: the todos I completed today, the tasks you finished for me today, and what we settled in this chat today. Use your tools to look; don't guess.",
    "- What is still open: my todos and goals that are due tomorrow or are overdue, and the reminders I asked you for tomorrow.",
    "- At most one thing worth starting with tomorrow, only if it follows from what you found.",
    "Say only what you found. Never make up a fact, a number or an appointment. Don't do anything on my computer and don't send anything anywhere. Don't ask a question unless something truly needs my answer tonight. If nothing got done and nothing is open, say so in a sentence and wish me a good night.",
  ].join("\n");
}
export const routinePrompt = (kind: RoutineKind, options: { city?: string; language: RoutineLanguage }) => kind === "evening-wrap-up" ? eveningWrapUpPrompt(options) : morningNotePrompt(options);

/** Said once when a busy Main chat kept the routine from being written for an hour. */
export const skippedNotice = (kind: RoutineKind, language: RoutineLanguage) => kind === "evening-wrap-up"
  ? language === "zh-Hans"
    ? { title: routineTitle(kind, language), body: "今晚的回顾没能写：你的主聊天一直在使用。明天晚上会再试。" }
    : { title: routineTitle(kind, language), body: "Tonight's wrap-up wasn't written: your Main chat was in use. It will try again tomorrow evening." }
  : language === "zh-Hans"
    ? { title: routineTitle(kind, language), body: "今天的简报没能写：你的主聊天一直在使用。明天会再试。" }
    : { title: routineTitle(kind, language), body: "Today's note wasn't written: your Main chat was in use. It will try again tomorrow." };

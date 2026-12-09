// Decision 0083 (round 13, part 1): what a computer shows once another device's OpenOx has joined it.
// - The summary card in Main chat. It's the Host's card, not the agent's message, and every device paired with the computer sees it: what came in, the
//   memories to review, what didn't move and why, what stayed as it was, and Undo for 7 days.
// - Undo: first a list (what goes; what stays because it changed since; the copied keys, which stay, each with Remove), then one unit.
// - Settings › Data controls › Combined from other devices; "From iPhone" on the chats and goals an import added, for 7 days; and the reasons in
//   Suggested changes. All only with the gate on (`data-combine`).
// - Part 1b: the person's own skills it brought, the agent (the computer's, kept, or the device's, which came), and the default model when it couldn't come.
// - Decision 0085 (14b): the iPhone app's chat from while this computer was away: "{n} messages from while your Mac was asleep were added", what else came,
//   Open and Undo, whose dialog says the messages go for good (the iPhone kept none).
import { api, ask, failed, toast } from "./client";
import { h, icon } from "./dom";
import { locale, spacedLatin, t, type StringKey } from "./i18n";
import { memoryHash } from "./review";
export { combineOn, fromLabel, goalLabels, importedTitle, reasonText, type ImportedFrom } from "./combine-labels";

type Added = { chats: number; goals: number; todos: number; reminders: number; keys: number; skills?: number };
export type CombineCardItem = { import: string; device: string; deviceKind: string; at: number; undoUntil: number; added: Added; review: number; already: number;
  notMoved: { reason: string; count?: number }[]; kept: string[]; agent?: string; agentFrom?: string; agentParts?: string[]; entry: number; undone: boolean;
  undoneAt?: number;
  /** Decision 0085: an away import: whether the computer was asleep (else out of reach), its messages, and the chat they're in. */
  away?: { asleep: boolean; messages: number; conversation: number | null } };
type Receipt = { import: string; committedAt: number; undoUntil: number; added: Added; review: number; already: number; away?: { conversation: number | null } };
export type CombinedImport = { import: string; device: { name: string; kind: string }; state: "committed" | "undone" | "committing" | "undoing" | "cancelling";
  committedAt?: number; undoUntil?: number; undoneAt?: number; receipt?: Receipt; canUndo: boolean; stopped?: true };
type UndoPlan = { import: string; removes: { kind: string; title: string }[]; stays: { kind: string; title: string; reason: string }[]; keys: string[];
  /** What stays because a later import brought it too (from which device). */
  shared?: { kind: string; title: string; device?: string }[] };
export interface CombineHost {
  /** Something changed: read again what's shown. */
  changed(): void;
  providerName(id: string): string;
  /** Part 3b: This iPhone, which takes in copies kept from computers. */
  phone?: boolean;
  /** Decision 0085: what this computer is called in an away import's words ("your Mac", else "your computer"). */
  machine?(): "mac" | "computer";
}

const zh = () => locale === "zh-Hans";
export const shortDate = (milliseconds: number) => new Intl.DateTimeFormat(zh() ? "zh-CN" : "en-US", { month: "short", day: "numeric" }).format(new Date(milliseconds));
// "12 chats, 2 goals and 1 reminder" (the app's English lists have no comma before "and"); 「12 个对话、2 个目标和 1 个提醒」.
const joined = (parts: string[]) => spacedLatin(new Intl.ListFormat(zh() ? "zh-CN" : "en-GB", { type: "conjunction" }).format(parts));
// Chinese keeps a space around Latin names and numbers, but not inside a date (12月7日), so the date goes in after the spacing.
const dated = (key: StringKey, values: Record<string, string>, date: string) => spacedLatin(t(key, { ...values, date: "\u0001" })).replace("\u0001", date);
const counted = (count: number, one: StringKey, many: StringKey) => t(count === 1 ? one : many, { count });
/** A list shown on its own starts with a capital ("The SOUL it brought"). */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const kinds: Record<string, [StringKey, StringKey]> = {
  chats: ["combineChatsOne", "combineChats"], goals: ["combineGoalsOne", "combineGoals"], todos: ["combineTodosOne", "combineTodos"],
  reminders: ["combineRemindersOne", "combineReminders"], keys: ["combineKeysOne", "combineKeys"], memories: ["combineMemoriesOne", "combineMemories"],
  suggestions: ["combineSuggestionsOne", "combineSuggestions"], skills: ["combineSkillsOne", "combineSkills"],
};
const countOf = (kind: string, count: number) => counted(count, ...kinds[kind]!);
const machineWord = (host: CombineHost) => t(host.machine?.() === "mac" ? "connMachineMac" : "connMachineComputer");
/** What an import added, in words: reminders are to-dos with a time, so they're counted apart from the other to-dos. */
const addedParts = (added: Added) => {
  const counts: [string, number][] = [["chats", added.chats], ["goals", added.goals], ["todos", added.todos - added.reminders], ["reminders", added.reminders],
    ["skills", added.skills ?? 0], ["keys", added.keys]];
  return counts.filter(([, count]) => count > 0).map(([kind, count]) => countOf(kind, count));
};

function notMovedText(item: { reason: string; count?: number }) {
  if (item.reason === "keys") return counted(item.count ?? 1, "combineNotMovedKeysOne", "combineNotMovedKeys");
  if (item.reason === "signins") return t("combineNotMovedSignins");
  // Part 3b, a copy kept on This iPhone: what needs a computer stays on it, and chats whose files went over the cap.
  if (item.reason === "computerOnly") return t("combineNotMovedComputerOnly");
  if (item.reason === "files") return counted(item.count ?? 1, "combineNotMovedFilesOne", "combineNotMovedFiles");
  if (item.reason === "secrets") return t("combineNotMovedSecrets");
  if (item.reason === "reviewFull") return counted(item.count ?? 1, "combineNotMovedFullOne", "combineNotMovedFull");
  if (item.reason === "chats") return counted(item.count ?? 1, "combineNotMovedChatsOne", "combineNotMovedChats");
  if (item.reason === "skills") return counted(item.count ?? 1, "combineNotMovedSkillsOne", "combineNotMovedSkills");
  if (item.reason === "keysFailed") return counted(item.count ?? 1, "combineNotMovedKeysFailedOne", "combineNotMovedKeysFailed");
  if (item.reason === "memoryLong") return counted(item.count ?? 1, "combineNotMovedLongOne", "combineNotMovedLong");
  if (item.reason === "goalsFull") return counted(item.count ?? 1, "combineNotMovedGoalsOne", "combineNotMovedGoals");
  if (item.reason === "todosFull") return counted(item.count ?? 1, "combineNotMovedTodosOne", "combineNotMovedTodos");
  return null;
}

export function combineCardKey(card: CombineCardItem) {
  return `combine:${card.entry}:${card.undone}`;
}

export function combineCardItem(card: CombineCardItem, host: CombineHost): HTMLElement {
  const title = dated("combineTitle", { device: card.device }, shortDate(card.at));
  const root = (...body: (Node | null)[]) => h("div", { className: `combine-card${card.undone ? " undone" : ""}`, "data-testid": "combine-card", "data-import": card.import,
    "data-state": card.undone ? "undone" : "combined", role: "group", "aria-label": title },
  h("p", { className: "combine-card-title" }, icon(card.deviceKind === "Mac" ? "laptop" : "phone", 16), h("span", {}, title)), ...body);
  if (card.undone) return root(h("p", { className: "combine-card-text", "data-testid": "combine-card-undone" },
    t("combineUndoneOn", { date: shortDate(card.undoneAt ?? card.at) })));
  if (card.away) return awayCard(card, card.away, host, root);
  const parts = addedParts(card.added);
  // "Nothing new" only when nothing came at all: an agent's part (its name, SOUL or description) that came is said on its own line.
  const agentCame = !!card.agentFrom || !!card.agentParts?.length;
  const addedText = [parts.length ? spacedLatin(t("combineAdded", { list: joined(parts) })) : agentCame ? null : t("combineNothingAdded"),
    card.already ? counted(card.already, "combineAlreadyOne", "combineAlready") : null].filter(Boolean).join(zh() ? "" : " ");
  const notMoved = card.notMoved.flatMap(item => { const text = notMovedText(item); return text ? [h("li", { "data-reason": item.reason }, text)] : []; });
  // What stayed as the computer had it, one a line, the agent first: "Your agent, Max", "Tabs", "Default model" (part 1's cards say "Your agent's name").
  const keptText: Record<string, () => string> = { agent: () => spacedLatin(t("combineKeptAgent", { name: card.agent ?? "" })), name: () => t("combineKeptName"),
    tabs: () => t("combineKeptTabs"), model: () => t("defaultModel") };
  const kept = ["agent", "name", "tabs", "model"].filter(item => card.kept.includes(item) && (item !== "agent" || card.agent)).map(item => h("li", { "data-kept": item }, keptText[item]!()));
  return root(
    addedText ? h("p", { className: "combine-card-text", "data-testid": "combine-card-added" }, addedText) : null,
    card.agentFrom ? h("p", { className: "combine-card-text", "data-testid": "combine-card-agent" },
      spacedLatin(t("combineAgentFrom", { name: card.agentFrom, device: card.device })))
    : card.agentParts?.length ? h("p", { className: "combine-card-text", "data-testid": "combine-card-agent" },
      spacedLatin(t("combineAgentPartsFrom", { parts: joined(card.agentParts.map(part => part === "soul" ? "SOUL" : "Identity.md")), device: card.device }))) : null,
    card.review ? h("div", { className: "combine-card-review", "data-testid": "combine-card-review" },
      h("span", {}, counted(card.review, "combineReviewOne", "combineReview")),
      h("a", { className: "button secondary small", href: memoryHash("suggestions"), "data-testid": "combine-card-review-open" }, t("combineReviewOpen"))) : null,
    notMoved.length ? h("div", { className: "combine-card-section", "data-testid": "combine-card-not-moved" },
      h("p", { className: "combine-card-heading" }, t("combineNotMoved")), h("ul", { className: "combine-card-list" }, ...notMoved)) : null,
    kept.length ? h("div", { className: "combine-card-section", "data-testid": "combine-card-kept" },
      h("p", { className: "combine-card-heading" }, t("combineKept")), h("ul", { className: "combine-card-list" }, ...kept)) : null,
    card.undoUntil > Date.now() ? h("div", { className: "button-row combine-card-actions" },
      h("button", { type: "button", className: "button secondary small", "data-testid": "combine-card-undo",
        onclick: (event: Event) => void undoCombine(card.import, card.device, host, event.currentTarget as HTMLButtonElement) },
      t("combineUndoUntil", { date: shortDate(card.undoUntil) }))) : null);
}

/** Decision 0085: the card of the chat from while this computer was away: its messages, what else came (a reminder, a goal), memories to review, what
 * didn't come, Open and Undo. */
function awayCard(card: CombineCardItem, away: NonNullable<CombineCardItem["away"]>, host: CombineHost, root: (...body: (Node | null)[]) => HTMLElement) {
  const when = t(away.asleep ? "combineAwayAsleep" : "combineAwayUnreachable", { machine: machineWord(host) });
  const others = addedParts({ ...card.added, chats: 0 });
  const notMoved = card.notMoved.flatMap(item => { const text = notMovedText(item); return text ? [h("li", { "data-reason": item.reason }, text)] : []; });
  return root(
    h("p", { className: "combine-card-text", "data-testid": "combine-card-away" },
      spacedLatin(t(away.messages === 1 ? "combineAwayMessagesOne" : "combineAwayMessages", { count: away.messages, when }))),
    others.length ? h("p", { className: "combine-card-text", "data-testid": "combine-card-added" }, spacedLatin(t("combineAwayAlso", { list: joined(others) }))) : null,
    card.review ? h("div", { className: "combine-card-review", "data-testid": "combine-card-review" },
      h("span", {}, counted(card.review, "combineReviewOne", "combineReview")),
      h("a", { className: "button secondary small", href: memoryHash("suggestions"), "data-testid": "combine-card-review-open" }, t("combineReviewOpen"))) : null,
    notMoved.length ? h("div", { className: "combine-card-section", "data-testid": "combine-card-not-moved" },
      h("p", { className: "combine-card-heading" }, t("combineNotMoved")), h("ul", { className: "combine-card-list" }, ...notMoved)) : null,
    away.conversation !== null || card.undoUntil > Date.now() ? h("div", { className: "button-row combine-card-actions" },
      away.conversation !== null ? h("a", { className: "button secondary small", href: `#/c/${away.conversation}`, "data-testid": "combine-card-open" }, t("combineAwayOpen")) : null,
      card.undoUntil > Date.now() ? h("button", { type: "button", className: "button secondary small", "data-testid": "combine-card-undo",
        onclick: (event: Event) => void undoCombine(card.import, card.device, host, event.currentTarget as HTMLButtonElement, true) },
      t("combineUndoUntil", { date: shortDate(card.undoUntil) })) : null) : null);
}

const stayReasons: Record<string, StringKey> = { continued: "combineStayContinued", renamed: "combineStayRenamed", edited: "combineStayEdited" };
const stayKinds: Record<string, StringKey> = { name: "combineKeptName", tabs: "combineKeptTabs", model: "defaultModel" };

/** What Undo would do, for its dialog. */
function undoList(plan: UndoPlan, host: CombineHost) {
  const count = (kind: string) => plan.removes.filter(item => item.kind === kind).length;
  const agent = plan.removes.find(item => item.kind === "agent");
  const removes = [...(["chat", "memory", "suggestion", "goal", "todo", "reminder", "skill"] as const).flatMap(kind =>
    count(kind) ? [countOf(kind === "memory" ? "memories" : `${kind}s`, count(kind))] : []),
  ...agent ? [t("combineUndoAgent", { name: agent.title })] : [], ...count("name") ? [t("combineUndoName")] : [],
  ...count("soul") ? [t("combineUndoSoul")] : [], ...count("description") ? [t("combineUndoDescription")] : [],
  ...count("tabs") ? [t("combineUndoTabs")] : [], ...count("model") ? [t("combineUndoModel")] : []];
  const heading = (key: StringKey) => h("p", { className: "combine-undo-heading" }, t(key));
  const shown = plan.stays.slice(0, 6), shared = Array.isArray(plan.shared) ? plan.shared : [], sharedShown = shared.slice(0, 6);
  const keys = plan.keys.map(provider => {
    const remove = h("button", { type: "button", className: "button secondary small", "data-testid": `combine-undo-key-remove-${provider}`, onclick: () => {
      remove.disabled = true;
      void api(`/api/settings/providers/${encodeURIComponent(provider)}/key`, { method: "DELETE" })
        .then(() => remove.replaceWith(h("span", { className: "combine-undo-removed", role: "status" }, t("combineKeyRemoved"))),
          error => { remove.disabled = false; failed(error); });
    } }, t("combineKeyRemove")) as HTMLButtonElement;
    return h("li", { className: "combine-undo-key", "data-testid": `combine-undo-key-${provider}` }, h("span", {}, host.providerName(provider)), remove);
  });
  return h("div", { className: "combine-undo", "data-testid": "combine-undo-list" },
    heading("combineUndoRemoves"),
    // Nothing goes: because it all changed since, or (then the lists below say why) because another device brought it too.
    h("p", { className: "combine-undo-text", "data-testid": "combine-undo-removes" }, removes.length ? sentence(joined(removes)) : t(shared.length ? "combineUndoNone" : "combineUndoNothing")),
    ...shown.length ? [heading("combineUndoStays"), h("ul", { className: "combine-undo-list", "data-testid": "combine-undo-stays" }, ...shown.map(item =>
      h("li", {}, h("span", { className: "combine-undo-item" }, item.title || (stayKinds[item.kind] ? t(stayKinds[item.kind]!) : "")),
        h("span", { className: "combine-undo-why" }, stayReasons[item.reason] ? t(stayReasons[item.reason]!) : ""))),
    ...plan.stays.length > shown.length ? [h("li", { className: "combine-undo-more" }, t("combineUndoMore", { count: plan.stays.length - shown.length }))] : [])] : [],
    ...sharedShown.length ? [heading("combineUndoShared"), h("ul", { className: "combine-undo-list", "data-testid": "combine-undo-shared" },
      ...sharedShown.map(item => h("li", {}, h("span", { className: "combine-undo-item" }, item.title), h("span", { className: "combine-undo-why" }, item.device ?? ""))),
      ...shared.length > sharedShown.length ? [h("li", { className: "combine-undo-more" }, t("combineUndoMore", { count: shared.length - sharedShown.length }))] : [])] : [],
    ...keys.length ? [heading("combineUndoKeys"), h("ul", { className: "combine-undo-list", "data-testid": "combine-undo-keys" }, ...keys)] : []);
}

/** Undo, from the card or Data controls: the list first, then the whole import as one unit. `away` (decision 0085): the chat from while this computer was
 * away, which the iPhone didn't keep: the dialog says Undo removes its messages for good. */
export async function undoCombine(id: string, device: string, host: CombineHost, opener?: HTMLButtonElement, away = false) {
  if (opener) opener.disabled = true;
  try {
    const plan = await api<UndoPlan | { state: "undone" }>(`/api/combine/imports/${encodeURIComponent(id)}/undo`, { method: "POST", json: {} });
    if ("state" in plan) { host.changed(); return; }
    if (!Array.isArray(plan.removes) || !Array.isArray(plan.stays) || !Array.isArray(plan.keys)) throw new Error(t("personalDataInvalid"));
    const message = away ? spacedLatin(t("combineUndoAwayBody", { machine: machineWord(host) })) : spacedLatin(t("combineUndoBody", { device }));
    const answer = await ask({ title: t("combineUndoTitle"), message, body: undoList(plan, host), confirm: t("combineUndo"),
      destructive: true, testID: "combine-undo-dialog", opener });
    if (answer !== "confirm") return;
    const done = await api<{ state: string; kept?: unknown[] }>(`/api/combine/imports/${encodeURIComponent(id)}/undo`, { method: "POST", json: { confirm: true } });
    const kept = Array.isArray(done.kept) ? done.kept.length : 0;
    toast(kept ? counted(kept, "combineUndoneKeptOne", "combineUndoneKept") : t("combineUndone"));
    host.changed();
  } catch (error) { failed(error); }
  finally { if (opener?.isConnected) opener.disabled = false; }
}

/** A commit that stopped partway: try it again, or Cancel (what it added so far goes; what was changed since stays). */
async function finishStopped(item: CombinedImport, action: "retry" | "cancel", host: CombineHost, opener: HTMLButtonElement) {
  if (action === "cancel" && await ask({ title: t("combineStoppedCancelTitle"), message: t("combineStoppedCancelBody"), confirm: t("combineStoppedCancelConfirm"),
    cancel: t("combineStoppedKeep"), destructive: true, testID: "combine-stopped-cancel-dialog", opener }) !== "confirm") return;
  opener.disabled = true;
  try {
    await api(`/api/combine/imports/${encodeURIComponent(item.import)}${action === "retry" ? "/commit" : ""}`, { method: action === "retry" ? "POST" : "DELETE", ...action === "retry" ? { json: {} } : {} });
    toast(t(action === "retry" ? "combineStoppedDone" : "combineStoppedCancelled"));
  } catch (error) { failed(error); }
  finally { if (opener.isConnected) opener.disabled = false; host.changed(); }
}

/** Settings › Data controls › Combined from other devices. */
export async function combinedList(host: CombineHost, signal?: AbortSignal): Promise<HTMLElement> {
  const result = await api<{ imports: CombinedImport[] }>("/api/combine/imports", { signal });
  if (!Array.isArray(result.imports)) throw new Error(t("personalDataInvalid"));
  const intro = h("p", { className: "data-note" }, t(host.phone ? "combineListNotePhone" : "combineListNote"));
  if (!result.imports.length) return h("div", {}, intro, h("p", { className: "data-note combined-empty", "data-testid": "combined-empty" },
    t(host.phone ? "combineListEmptyPhone" : "combineListEmpty")));
  return h("div", {}, intro, h("div", { className: "settings-card combined-list", "data-testid": "combined-list" }, ...result.imports.map(item => {
    const receipt = item.receipt, parts = receipt ? [...addedParts(receipt.added), ...receipt.review ? [counted(receipt.review, "combineReviewOne", "combineReview")] : []] : [];
    const state = item.state === "undone" ? t("combineUndoneOn", { date: shortDate(item.undoneAt ?? Date.now()) }) : item.state === "committing"
      ? t(item.stopped ? "combineStopped" : "combineWorking") : item.state === "undoing" || item.state === "cancelling" ? t("combineUndoing") : item.canUndo ? null : t("combineUndoEnded");
    const stopped = item.state === "committing" && item.stopped;
    return h("div", { className: "setting-row combined-row", "data-testid": `combined-${item.import}`, "data-state": item.state },
      h("span", { className: "setting-text" }, h("span", { className: "setting-title" }, item.device.name),
        h("span", { className: "setting-description" }, [item.committedAt ? shortDate(item.committedAt) : "", parts.length ? joined(parts) : ""].filter(Boolean).join(" · ")),
        state ? h("span", { className: "setting-description combined-state", "data-testid": `combined-state-${item.import}` }, state) : null),
      item.canUndo && item.undoUntil ? h("button", { type: "button", className: "button secondary small", "data-testid": `combined-undo-${item.import}`,
        onclick: (event: Event) => void undoCombine(item.import, item.device.name, host, event.currentTarget as HTMLButtonElement, !!item.receipt?.away) },
      t("combineUndoUntil", { date: shortDate(item.undoUntil) })) : null,
      stopped ? h("div", { className: "button-row combined-actions" },
        h("button", { type: "button", className: "button secondary small", "data-testid": `combined-retry-${item.import}`,
          onclick: (event: Event) => void finishStopped(item, "retry", host, event.currentTarget as HTMLButtonElement) }, t("combineStoppedRetry")),
        h("button", { type: "button", className: "button secondary small", "data-testid": `combined-cancel-${item.import}`,
          onclick: (event: Event) => void finishStopped(item, "cancel", host, event.currentTarget as HTMLButtonElement) }, t("combineStoppedCancel"))) : null);
  })));
}

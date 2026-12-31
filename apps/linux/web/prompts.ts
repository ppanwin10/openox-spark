import { dateTime, recurrenceText, taskScope } from "./capabilities";
import { api, failed, formDialog, privateConnection } from "./client";
import { h, icon, type IconName } from "./dom";
import { hostText, locale, spacedLatin, t } from "./i18n";

export type Field = { name: string; label: string; secret?: boolean; optional?: boolean; multiline?: boolean };
export type PromptKind = { type: string; promptKind?: string; prompt: string; options: string[]; answer?: string; resolution?: string; promptId?: string; publicWebApproval?: boolean;
  title?: string; detail?: string; translated?: Record<string, Record<string, string>>; covers?: Covers; allows?: string; persistentScope?: "site"; fields?: Field[]; page?: string; done?: string; submit?: string; login?: boolean; saveLogin?: boolean;
  /** Decision 0058: the answer is a secret (the Mac password) sent only from an HTTPS page or on the Host computer. */
  secure?: boolean;
  /** Decision 0105 (step 3, 3c): the Host lets a device answer this waiting card without it (the agent's own questions and listed approvals only; an
   * approval, with these of its options). */
  offline?: true | string[];
  /** Decision 0105 (step 3, 3c): the cards the step asked (their ids); and on this device, an answer given here that waits for the Host (`answerWaits`, the
   * Host's kind of machine), or what the Host said of one it couldn't give (`answerNote`). */
  cards?: string[]; answerWaits?: "mac" | "computer"; answerNote?: { card: string; answer?: string } };
/** Decision 0303: what the answer of a card that allows more is about, with the permission it gives: messages to an app, or to a program in one; or commands in a terminal. `allows` names any other. */
export type Covers = { action: string; app: string; place?: string };
export const messageTo = ({ app, place }: { app: string; place?: string }) => place ? t("messageToIn", { app, place }) : app;
export const whatIsAllowed = (covers: Covers) => spacedLatin(covers.action === "ox.computer.terminal" ? t("allowedCommands") : t("allowedMessages", { name: messageTo(covers) }));
/** Decision 0303: from now on it asks again, in every chat. */
export const takeBack = (action: string) => api<{ ended: number }>(`/api/approvals/allowed?${new URLSearchParams({ action })}`, { method: "DELETE" });
/** Decision 0303: a card has at most one answer that allows more than this once, and says all of them plainly. */
export const plainAnswers = () => document.documentElement.hasAttribute("data-plain-answers");
const ofMessages = (kind: PromptKind) => kind.covers?.action.startsWith("ox.computer.send:") === true;
export type PageCard = { id: string; title: string; url: string };
export interface Handoff { conversationId: number | null; promptId: string; title: string; body: string; done: string; respond?(): Promise<unknown> }
export interface PromptContext { conversationId: number | null; pending: boolean; answered(): void; openPage(id: string, handoff?: Handoff): void; isOpen(id: string): boolean;
  send?(body: Record<string, unknown>): Promise<unknown>; openDesktop?(): void; desktopLabel?: string;
  /** Decision 0059: the unlock card's buttons: type the Mac password here once, or save it for OpenOx (hidden once saved). */
  unlockHere?(): Promise<unknown>; saveUnlock?(): Promise<unknown>; unlockSaved?: boolean;
  /** Decision 0105 (step 3, 3c): whether this answer to this card would wait on this device while the Host is away (its button stays live then). */
  keeps?(kind: PromptKind, body: Record<string, unknown>): boolean }

const approvalLabels: Record<string, () => string> = { Approve: () => t("approve"), "Always approve": () => t("alwaysApprove"), Deny: () => t("deny"),
  "Approve for this task": () => t("ppApproveTask"), "Approve for this chat": () => t("ppApproveChat"), "Approve once": () => t("approveOnce"), "I'll do it myself": () => t("doItMyself"),
  "Let OpenOx try": () => t("letOpenOxTry"), "I'll do it": () => t("illDoIt"), Cancel: () => t("cancel") };
const plainLabels: Record<string, () => string> = { Approve: () => t("answerAllow"), "Approve once": () => t("answerOnce"), "Always approve": () => t("answerKind"), Deny: () => t("answerNo") };
const plainResolved: Record<string, () => string> = { Approve: () => t("answeredAllow"), "Approve once": () => t("answeredAllow"), "Always approve": () => t("answeredKind"), Deny: () => t("answeredNo") };
const resolvedLabels: Record<string, () => string> = { Approve: () => t("approved"), "Always approve": () => t("alwaysApproved"), Deny: () => t("denied"),
  "Approve for this task": () => t("ppApprovedTask"), "Approve for this chat": () => t("ppApprovedChat"), Submitted: () => t("submitted"), Cancelled: () => t("cancelled"), Closed: () => t("cancelled"), Done: () => t("done"),
  "Approve once": () => t("approved"), "I'll do it myself": () => t("tookOver"), "Hand back": () => t("handedBack"),
  "Let OpenOx try": () => t("openOxTried"), "I'll do it": () => t("tookOver"), Continue: () => t("continued"), Unlocked: () => t("unlockedDone") };
const doneLabel = (done: string | undefined) => !done || done === "Done" ? t("done") : done === "Hand back" ? t("handBack") : done === "Continue" ? t("continueTask") : hostText(done);
const desktopPage = "desktop", unlockPage = "unlock";
export const host = (url: string) => { try { return new URL(url).host; } catch { return url; } };

function detailView(detail: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(detail); } catch {}
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.keys(parsed).length) return h("pre", { className: "request-detail" }, detail);
  return h("dl", { className: "request-detail fields" }, ...Object.entries(parsed as Record<string, unknown>).flatMap(([key, value]) => [
    h("dt", {}, key), h("dd", key === "command" ? { className: "command" } : {}, typeof value === "string" ? value : JSON.stringify(value, null, 2))]));
}

async function respond(context: PromptContext, card: HTMLElement, body: Record<string, unknown>) {
  const muse = document.documentElement.hasAttribute("data-muse");
  if (!context.send && context.conversationId === null || muse && card.getAttribute("aria-busy") === "true") return false;
  if (muse) card.setAttribute("aria-busy", "true");
  let accepted = true;
  card.querySelectorAll("button, input, textarea").forEach(element => (element as HTMLButtonElement).disabled = true);
  await (context.send ? context.send(body) : api(`/api/conversations/${context.conversationId}/respond`, { method: "POST", json: body, waits: true })).catch(error => {
    accepted = false;
    card.querySelectorAll("button, input, textarea").forEach(element => (element as HTMLButtonElement).disabled = false);
    failed(error);
  });
  if (muse) card.setAttribute("aria-busy", "false");
  context.answered();
  return accepted;
}

/** An answered card in a few words: its icon, title and answer (decision 0074 lists it among a request's steps). */
export function answeredCard(kind: PromptKind) {
  const answer = kind.answer === undefined ? t(kind.resolution === "Not recorded" ? "decisionNotRecorded" : "notAnswered")
    : plainAnswers() && plainResolved[kind.answer] ? plainResolved[kind.answer]!() : kind.persistentScope === "site" && kind.answer === "Always approve" ? t("ppAllowedSite") : resolvedLabels[kind.answer]?.() ?? hostText(kind.answer);
  const symbol: IconName = kind.promptKind === "form" ? "key" : kind.page === unlockPage ? "lock" : kind.page === desktopPage ? "monitor" : kind.promptKind === "page" ? "globe" : "shield";
  return { symbol, title: commandWords(kind)?.does ?? said(kind, kind.title || kind.prompt), answer };
}

function resolved(kind: PromptKind, testID: string) {
  const { symbol, title, answer } = answeredCard(kind);
  const approvalReceipt = kind.promptKind === "approval" && (kind.answer !== undefined || (kind.publicWebApproval && kind.resolution === "Not recorded"));
  return h("div", { className: `request-card resolved${approvalReceipt ? " approval-receipt" : ""}`, "data-testid": testID },
    h("div", { className: "request-head" }, icon(symbol, 18),
      h("span", { className: "request-title" }, title), h("span", { className: "request-result" }, answer)),
    approvalReceipt && kind.publicWebApproval && document.documentElement.hasAttribute("data-muse")
      ? h("p", { className: "request-note" }, hostText(kind.prompt)) : null, answerNote(kind));
}
/** Decision 0105 (step 3, 3c): under a card answered on this device without the Host, that the answer goes once it's back; under one the Host couldn't give
 * it to, what became of the card: answered already (as its answers are said), or ended (`data-card`: the card answered here, so it's said once). */
export function answerNote(kind: PromptKind) {
  if (kind.answerWaits) return h("p", { className: "request-note answer-waits", "data-testid": "card-answer-waits" },
    spacedLatin(t("editCardWaits", { machine: t(kind.answerWaits === "computer" ? "connMachineComputer" : "connMachineMac") })));
  const note = kind.answerNote;
  if (!note) return null;
  return h("p", { className: "request-note answer-note", role: "status", "data-testid": "card-answer-note", "data-card": note.card },
    note.answer !== undefined ? spacedLatin(t("editCardAnswered", { answer: resolvedLabels[note.answer]?.() ?? hostText(note.answer) })) : t("editCardEnded"));
}

function detailObject(detail: string | undefined) {
  if (!detail) return undefined;
  try {
    const value: unknown = JSON.parse(detail);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

const weekdayNames = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const frequencies = ["once", "interval", "daily", "weekly"];
const ofType = (args: Record<string, unknown>, type: string, keys: string[]) => keys.every(key => args[key] === undefined || typeof args[key] === type);

function scheduleSummary(kind: PromptKind) {
  const args = kind.title === "Create a schedule" ? detailObject(kind.detail) : undefined;
  if (!args || typeof args.name !== "string" || typeof args.frequency !== "string" || !frequencies.includes(args.frequency)
    || !ofType(args, "number", ["hour", "minute", "intervalSeconds"]) || !ofType(args, "string", ["fireAt", "timeZone", "weekday", "prompt"])) return null;
  const weekday = typeof args.weekday === "string" ? weekdayNames.indexOf(args.weekday.toLowerCase()) + 1 : undefined;
  let when: string;
  try {
    when = recurrenceText({ kind: args.frequency, seconds: args.intervalSeconds, hour: args.hour, minute: args.minute, weekday, fireAt: args.fireAt, timeZone: args.timeZone });
  } catch { return null; }
  return h("div", { className: "request-summary", "data-testid": "approval-summary" }, icon("clock", 18),
    h("div", { className: "request-summary-text" },
      h("div", { className: "request-summary-title" }, args.name),
      h("div", { className: "request-summary-when" }, when),
      typeof args.prompt === "string" && args.prompt.trim() ? h("div", { className: "request-summary-body" }, args.prompt) : null));
}

const watchApprovals = new Set(["List page watches", "Create a page watch", "Update a page watch", "Delete a page watch"]);
function watchSummary(kind: PromptKind) {
  if (kind.title === "List page watches") return null;
  const args = detailObject(kind.detail);
  if (!args) return null;
  const current = args.current && typeof args.current === "object" && !Array.isArray(args.current) ? args.current as Record<string, unknown> : {};
  const draft = { ...current, ...args };
  if (typeof draft.name !== "string" || typeof draft.url !== "string" || typeof draft.enabled !== "boolean"
    || typeof draft.intervalMinutes !== "number" || !Number.isInteger(draft.intervalMinutes) || draft.intervalMinutes < 5 || draft.intervalMinutes > 1_440
    || draft.selector !== undefined && draft.selector !== null && typeof draft.selector !== "string") return null;
  return h("div", { className: "request-summary", "data-testid": "watch-approval-summary" }, icon("globe", 18),
    h("div", { className: "request-summary-text" },
      h("div", { className: "request-summary-title" }, draft.name),
      h("div", { className: "request-summary-when watch-approval-target", "data-testid": "watch-approval-target" }, draft.url),
      h("div", { className: "request-summary-when" }, `${t("watchEveryMinutes", { count: draft.intervalMinutes })} · ${t(draft.enabled ? "watchEnabled" : "watchPaused")}`),
      h("div", { className: "request-summary-body" }, `${t("watchSelector")}: ${typeof draft.selector === "string" && draft.selector ? draft.selector : t("watchWholePage")}`)));
}

function publicationSummary(kind: PromptKind) {
  const ideas = kind.title === "Save actionable Ideas";
  const detail = detailObject(kind.detail);
  if (ideas && (!document.documentElement.hasAttribute("data-rich-pages") || typeof detail?.generationId !== "string")) return null;
  const items = detail?.items;
  if (!Array.isArray(items) || items.length > 10) return null;
  const names: string[] = [];
  for (const item of items) {
    if (!item || typeof item.name !== "string" || !item.name.trim()) return null;
    names.push(item.name.trim());
  }
  const heading = names.length ? t(ideas ? "ideasProposedCount" : "feedProposedCount", { count: names.length }) :
    t(ideas ? "ideasProposedEmpty" : "feedProposedEmpty");
  return h("div", { className: "request-summary publication-summary", "data-testid": ideas ? "ideas-publication-summary" : "feed-publication-summary" }, icon(ideas ? "bulb" : "feed", 18),
    h("div", { className: "request-summary-text" },
      h("div", { className: "request-summary-title" }, heading),
      names.length ? h("ul", { className: "feed-proposed-titles" }, ...names.slice(0, 2).map(name => h("li", {}, name))) : null,
      names.length > 2 ? h("div", { className: "request-summary-when" }, t("feedProposedMore", { count: names.length - 2 })) : null));
}

/** A line of the card's in this language: the Host's own words for this one card, where it gave them. */
const said = (kind: PromptKind, line: string) => kind.translated?.[locale]?.[line] ?? hostText(line);
/** Decision 0298: the Host's own words for one command: what it does, what follows from it, and what else the card says. */
function commandWords(kind: PromptKind) {
  const own = kind.translated, lines = (kind.prompt ?? "").split("\n"), at = lines.findIndex(line => Object.hasOwn(own?.["zh-Hans"] ?? {}, line));
  if (!own || !kind.detail || ofMessages(kind) || at < 0 || at + 1 >= lines.length) return undefined;
  const said = (line: string) => own[locale]?.[line] ?? hostText(line);
  return { before: lines.slice(0, at).map(said), does: said(lines[at]!), then: said(lines[at + 1]!), notes: lines.slice(at + 2).map(said) };
}
/** The commands opened on a card, by its prompt: the chat is drawn again as it goes on, and what someone is reading stays open. */
const openCommands = new Set<string>();
function commandView(kind: PromptKind, { before, does, then, notes }: NonNullable<ReturnType<typeof commandWords>>) {
  const id = kind.promptId!, fold: HTMLDetailsElement = h("details", { className: "request-fold", "data-testid": "approval-command-fold", open: openCommands.has(id), ontoggle: () => { if (fold.open) openCommands.add(id); else openCommands.delete(id); } },
    h("summary", {}, t("viewCommand"), icon("chevron", 12)), h("pre", { className: "request-detail" }, kind.detail!));
  return [...before.map(line => h("p", { className: "request-prompt" }, line)), h("p", { className: "request-prompt request-does" }, does), h("p", { className: "request-prompt request-then" }, then), fold, ...notes.map(line => h("p", { className: "request-note" }, line))];
}

const sourceLine = (title: string) => title.includes(" - ") ? title.replace(" - ", " · ") : `Ox · ${title}`;

/** Decision 0303: a card for a message: what is sent, all of it one press away. */
function messageView(kind: PromptKind) {
  const id = kind.promptId!, lines = kind.prompt.split("\n"), fold: HTMLDetailsElement | null = kind.detail ? h("details", { className: "request-fold", "data-testid": "approval-message-fold", open: openCommands.has(id), ontoggle: () => { if (fold!.open) openCommands.add(id); else openCommands.delete(id); } },
    h("summary", {}, t("wholeMessage"), icon("chevron", 12)), h("pre", { className: "request-detail" }, kind.detail)) : null;
  return [...lines.map((line, index) => h("p", { className: `request-prompt${fold && !index ? " request-said" : ""}` }, said(kind, line))), fold];
}

const commandCards = new Set(["Run a command", "Use the internet for a command"]);
const commandMore = /^… \+\d+ lines?$/;

function spaceRead(kind: PromptKind) {
  if (kind.promptKind !== "approval" || kind.title !== "Check Spaces and updates" || kind.secure || kind.persistentScope) return;
  const args = kind.detail === undefined ? {} : detailObject(kind.detail);
  if (!args || !ofType(args, "string", ["q", "sort", "cursor"]) ||
    args.sort !== undefined && args.sort !== "modified" && args.sort !== "name" ||
    args.limit !== undefined && (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 30)) return;
  const filter = typeof args.q === "string" && args.q.trim() ? args.q : t("libraryAllSpaces");
  const fields: [string, string][] = [];
  if (args.q !== undefined) fields.push([t("spaceReadFilter"), filter]);
  if (args.sort !== undefined) fields.push([t("spaceReadOrder"), t(args.sort === "name" ? "librarySortName" : "librarySortModified")]);
  if (args.limit !== undefined) fields.push([t("spaceReadLimit"), String(args.limit)]);
  if (typeof args.cursor === "string") fields.push([t("spaceReadCursor"), args.cursor]);
  if (fields.length !== Object.keys(args).length) return;
  return { filter, fields };
}
/** The Host writes a command into these cards' words as "$ first line", "> the next lines" and "… +N lines", and ends with one sentence of its own. Found there, counting
 * back from that last line (so that nothing before it, a purpose or a name, can pass for the command), it is drawn as code between the words around it; not found, the words stay as they are. */
function promptView(kind: PromptKind) {
  const words = (lines: string[]) => lines.length ? [h("p", { className: "request-prompt" }, kind.translated ? lines.map(line => said(kind, line)).join("\n") : hostText(lines.join("\n")))] : [];
  // An end the Host gives in UTC is said on this device's clock.
  const lines: string[] = [], source = (kind.prompt ?? "").split("\n");
  for (let index = 0; index < source.length; index++) {
    const line = source[index]!, end = line === "Ends (UTC):" || line === "Access ends (UTC):" ? dateTime(source[index + 1]) : "";
    if (end) { lines.push(`${t("taskScopeUntil")}${locale === "zh-Hans" ? "：" : ": "}${end}`); index++; }
    else lines.push(line);
  }
  const sentence = lines.length - 1;
  // Decision 0297: what "Always approve" would cover is a note under what is asked.
  if (kind.options.includes("Always approve") && /^Always approve (?:covers|lets) /.test(lines[sentence]!)) return [...words(lines.slice(0, sentence)), h("p", { className: "request-note" }, hostText(lines[sentence]!))];
  if (!commandCards.has(kind.title ?? "") || sentence < 1) return words(lines);
  const moreAt = commandMore.test(lines[sentence - 1]!) ? sentence - 1 : sentence;
  let first = moreAt - 1;
  while (first >= 0 && lines[first]!.startsWith("> ")) first--;
  if (first < 0 || !lines[first]!.startsWith("$ ")) return words(lines);
  const code = lines.slice(first, moreAt).map(line => line.slice(2)).join("\n");
  return [...words(lines.slice(0, first)),
    h("div", { className: "request-command", "data-testid": "approval-command" }, h("pre", {}, code), moreAt < sentence ? h("div", { className: "request-command-more" }, hostText(lines[moreAt]!)) : null),
    ...words(lines.slice(sentence))];
}

/** Decision 0303: beside the answer that allows more: what it allows, and where to take it back. */
const allowsMore = (kind: PromptKind) => kind.persistentScope === "site" ? t("allowsOnSite", { site: kind.allows ?? kind.title?.split(" - ").at(-1) ?? "" }) : t("allowsKind", { what: hostText(kind.allows ?? kind.title ?? "") });

export function approvalCard(card: PromptKind, context: PromptContext) {
  if (!card.promptId || !context.pending) return resolved(card, "resolved-approval");
  // The Host's own words for that are the last two lines: the second says what goes on asking.
  const plain = plainAnswers(), more = plain && card.options.includes("Always approve"), told = more && card.covers ? card.prompt.split("\n").slice(-2) : undefined;
  return drawnApproval(told ? { ...card, prompt: card.prompt.split("\n").slice(0, -2).join("\n") } : card, context, plain, more ? told ? said(card, told[0]!) : allowsMore(card) : undefined, told && said(card, told[1]!));
}
function drawnApproval(kind: PromptKind, context: PromptContext, plain: boolean, more: string | undefined, still: string | undefined) {
  const command = commandWords(kind), message = ofMessages(kind), detail = command || message ? undefined : kind.detail, watch = watchApprovals.has(kind.title ?? ""), spaces = spaceRead(kind);
  const inspect = t(spaces ? "spaceViewRequest" : "viewArguments");
  const info = detail ? h("button", { type: "button", className: "icon-button request-info", "aria-haspopup": "dialog", "aria-label": inspect, title: inspect,
    "data-testid": "approval-details", onclick: () => void formDialog({ title: t(spaces ? "spaceRequestDetails" : "arguments"),
      content: spaces ? h("dl", { className: "request-detail fields space-read-fields" }, ...spaces.fields.flatMap(([label, value]) =>
        [h("dt", {}, label), h("dd", { dir: "auto" }, value)])) : watch ? h("div", { className: "watch-approval-arguments" }, detailView(detail)) : detailView(detail),
      confirm: t("done"), cancel: false, testID: "arguments-dialog" }) },
    icon("info", 18)) : null;
  const keeps = (option: string) => context.keeps?.(kind, { answer: option }) === true;
  const terminal = kind.title === "Allow one Terminal step?";
  const recurring = kind.title === "Allow this background task?";
  const scopedRead = recurring || terminal || kind.title === "Read a folder for this request" || kind.title === "Check Spaces and updates" || kind.title === "Share one window?";
  const card = h("div", { className: `request-card${watch ? " watch-approval" : scopedRead ? " roomy scoped-read" : ""}${recurring ? " task-review" : ""}`, "data-testid": "pending-approval", "data-keeps": kind.options.some(keeps) ? "" : null,
    "data-chat": kind.options.includes("Approve for this chat") ? "" : null },
    h("div", { className: "request-head" }, icon("shield", 16), h("span", { className: "request-source", "data-testid": "approval-source" },
      sourceLine(said(kind, kind.title ?? "") || t("approve")), spaces ? h("span", { className: "space-read-filter", "data-testid": "space-read-filter" },
        t("spaceReadFilter"), ": ", h("bdi", {}, spaces.filter)) : null), info),
    ...command ? commandView(kind, command) : message ? messageView(kind) : recurring && kind.prompt.startsWith('"') ? [taskScope(kind.prompt)] : promptView(kind),
    watch ? watchSummary(kind) : kind.title === "Publish Feed updates" || kind.title === "Save actionable Ideas" ? publicationSummary(kind) : scheduleSummary(kind));
  const label = (option: string) => recurring && option === "Approve" ? t("taskGrantAllow")
    : plain && plainLabels[option] ? option === "Approve" && (more || spaces || terminal) ? t("answerOnce") : plainLabels[option]!()
    : kind.persistentScope === "site" && option === "Always approve" ? t("ppAllowSite") : spaces && option === "Always approve" ? t("spaceReadAlways") : (spaces || terminal) && option === "Approve" ? t("approveOnce") : approvalLabels[option]!();
  const beside = `allows-${kind.promptId}`;
  card.append(h("div", { className: `request-options${more ? " request-answers" : ""}` }, ...kind.options.filter(option => option in approvalLabels).map(option => h("button", { type: "button",
    className: `button ${option === "Approve" || option === "Approve once" || option === "Let OpenOx try" ? "primary" : "secondary"}`, "data-testid": `approval-${option.toLowerCase().replaceAll("'", "").replaceAll(" ", "-")}`,
    "data-keeps": keeps(option) ? "" : null, onclick: () => void respond(context, card, { promptId: kind.promptId, answer: option }),
    ...more && option === "Always approve" ? { "aria-label": label(option), "aria-describedby": beside } : {} },
    ...more && option === "Always approve" ? [h("strong", {}, label(option)), h("small", { id: beside }, more)] : [label(option)]))));
  if (still) card.append(h("p", { className: "request-note" }, still));
  return card;
}

export function formCard(kind: PromptKind, context: PromptContext) {
  if (!kind.promptId || !context.pending) return resolved(kind, "resolved-form");
  const muse = document.documentElement.hasAttribute("data-muse"), blocked = kind.secure === true && !privateConnection();
  const keeps = context.keeps?.(kind, { cancel: true }) === true ? "" : null;
  const inputs = (blocked ? [] : kind.fields ?? []).map(field => {
    const props = { className: "field", name: field.name, required: !field.optional, autocomplete: field.secret ? "new-password" : "off", autocapitalize: "off",
      spellcheck: "false", "aria-label": hostText(field.label), "data-testid": `form-field-${field.name}` };
    const input = field.multiline ? h("textarea", { ...props, rows: 4 }) : h("input", { ...props, type: field.secret ? "password" : "text" });
    return { field, input };
  });
  const card = h("form", { className: "request-card", "data-testid": "pending-form", "data-keeps": keeps, onsubmit: async (event: Event) => {
    event.preventDefault();
    const values = Object.fromEntries(inputs.map(({ field, input }) => [field.name, input.value]));
    if (!muse) for (const { input } of inputs) input.value = "";
    if (await respond(context, card, { promptId: kind.promptId, values }) && muse) for (const { input } of inputs) input.value = "";
  } },
    h("div", { className: "request-head" }, icon("key", 18), h("h3", { className: "request-title" }, hostText(kind.title || kind.prompt))),
    kind.title ? h("p", { className: "request-prompt" }, hostText(kind.prompt)) : null,
    blocked ? h("p", { className: "request-prompt request-insecure", role: "note", "data-testid": "form-insecure" }, t("secureFormInsecure")) : null,
    ...inputs.map(({ field, input }) => h("label", { className: "stack" },
      h("span", { className: "label" }, hostText(field.label), field.optional ? h("span", { className: "tag" }, t("optional")) : null), input)),
    h("div", { className: "button-row" },
      blocked ? null : h("button", { type: "submit", className: "button primary", "data-testid": "form-submit", "data-keeps": keeps }, hostText(kind.submit) || t("save")),
      h("button", { type: "button", className: "button secondary", "data-testid": "form-cancel", "data-keeps": keeps, onclick: async () => {
        if (!muse) for (const { input } of inputs) input.value = "";
        if (await respond(context, card, { promptId: kind.promptId, cancel: true }) && muse) for (const { input } of inputs) input.value = "";
      } }, t("cancel"))));
  return card;
}

export function pageHandoffCard(kind: PromptKind, context: PromptContext) {
  if (kind.page === desktopPage) return desktopHandoffCard(kind, context);
  if (kind.page === unlockPage) return unlockCard(kind, context);
  if (!kind.promptId || !context.pending || !kind.page) return resolved(kind, "resolved-page");
  const done = kind.done || "Done", send = context.send;
  const handoff: Handoff = { conversationId: context.conversationId, promptId: kind.promptId, title: hostText(kind.title) || t("livePage"), body: hostText(kind.prompt), done,
    ...(send ? { respond: () => send({ promptId: kind.promptId, answer: done }) } : {}) };
  const preview = h("img", { className: "page-thumb", alt: "", src: `/api/pages/${encodeURIComponent(kind.page)}/snapshot?t=${Date.now()}`, loading: "lazy" });
  preview.addEventListener("error", () => preview.remove(), { once: true });
  const jobs = document.documentElement.hasAttribute("data-browser-jobs");
  const card = h("div", { className: `request-card${jobs ? " computer-turn" : ""}`, "data-testid": "pending-page" },
    h("div", { className: "request-head" }, icon(jobs ? "monitor" : "globe", 18), h("h3", { className: "request-title" }, jobs && !kind.login ? t("computerYourTurn") : handoff.title)),
    h("p", { className: "request-prompt" }, handoff.body),
    kind.login ? signInForm(kind.page, kind.saveLogin === true, status => { if (jobs && status === "submitted") void respond(context, card, { promptId: kind.promptId, answer: handoff.done }); }) : null,
    h("button", { type: "button", className: "page-preview", "data-testid": "open-handoff-page", onclick: () => context.openPage(kind.page!, handoff) },
      preview, h("span", { className: "page-preview-label" }, icon("globe", 16), t("openPage"))));
  card.append(h("div", { className: "button-row" },
    jobs ? h("button", { type: "button", className: "button primary", "data-testid": "page-takeover", onclick: () => context.openPage(kind.page!, handoff) }, t(kind.login ? "signInMyself" : "takeOverShort")) : null,
    jobs && kind.login ? h("button", { type: "button", className: "button secondary", "data-testid": "signin-for-me", onclick: () => {
      const details = card.querySelector<HTMLDetailsElement>("details.signin-details");
      if (!details) return;
      details.open = true;
      card.querySelector('[data-testid="page-takeover"]')?.classList.replace("primary", "secondary");
      card.querySelector<HTMLElement>('[data-testid="signin-for-me"]')?.setAttribute("hidden", "");
      details.querySelector<HTMLInputElement>('[data-testid="signin-username"]')?.focus();
    } }, t("signInForMe")) : null,
    h("button", { type: "button", className: kind.login || jobs ? "button secondary" : "button primary", "data-testid": "page-done",
      onclick: () => void respond(context, card, { promptId: kind.promptId, answer: handoff.done }) }, doneLabel(kind.done)),
    h("button", { type: "button", className: "button secondary", "data-testid": "page-cancel", onclick: () => void respond(context, card, { promptId: kind.promptId, cancel: true }) }, t("cancel"))));
  return card;
}

const signIns = new Set<() => void>();
export function refreshSignIns() { for (const refresh of [...signIns]) refresh(); }

/** Decision 0059: the card to unlock the Mac. Its buttons act on this device: the password goes to the Mac app once, or is saved for OpenOx.
 * The Host closes the card as "Unlocked" once the Mac reports it's unlocked, however that happened; Stop ends the step. */
function unlockCard(kind: PromptKind, context: PromptContext) {
  if (!kind.promptId || !context.pending) return resolved(kind, "resolved-unlock");
  const card = h("div", { className: "request-card computer-turn unlock-card", "data-testid": "pending-unlock" },
    h("div", { className: "request-head" }, icon("lock", 18), h("h3", { className: "request-title" }, hostText(kind.title))),
    h("p", { className: "request-prompt" }, hostText(kind.prompt)));
  const action = (label: string, testID: string, primary: boolean, run: () => Promise<unknown>) => {
    const button: HTMLButtonElement = h("button", { type: "button", className: `button ${primary ? "primary" : "secondary"}`, "data-testid": testID, onclick: async () => {
      button.disabled = true;
      try { await run(); } finally { button.disabled = false; }
    } }, label);
    return button;
  };
  card.append(h("div", { className: "button-row" },
    context.unlockHere ? action(t("unlockFromHere"), "unlock-here", true, context.unlockHere) : null,
    context.saveUnlock && !context.unlockSaved ? action(t("unlockChoiceSave"), "unlock-save", false, context.saveUnlock) : null,
    h("button", { type: "button", className: "button secondary", "data-testid": "unlock-stop", onclick: () => void respond(context, card, { promptId: kind.promptId, cancel: true }) }, t("stop"))));
  return card;
}

function desktopHandoffCard(kind: PromptKind, context: PromptContext) {
  if (!kind.promptId || !context.pending) return resolved(kind, "resolved-desktop");
  const card = h("div", { className: "request-card computer-turn", "data-testid": "pending-desktop" },
    h("div", { className: "request-head" }, icon("monitor", 18), h("h3", { className: "request-title" }, hostText(kind.title))),
    h("p", { className: "request-prompt" }, hostText(kind.prompt)));
  card.append(h("div", { className: "button-row" },
    context.openDesktop ? h("button", { type: "button", className: "button secondary", "data-testid": "desktop-open", onclick: () => context.openDesktop?.() }, context.desktopLabel ?? t("desktopOpen")) : null,
    h("button", { type: "button", className: "button primary", "data-testid": "desktop-done",
      onclick: () => void respond(context, card, { promptId: kind.promptId, answer: kind.done || "Done" }) }, doneLabel(kind.done)),
    h("button", { type: "button", className: "button secondary", "data-testid": "desktop-cancel", onclick: () => void respond(context, card, { promptId: kind.promptId, cancel: true }) }, t("cancel"))));
  return card;
}

function signInForm(page: string, offerSave = false, filled?: (status: string) => void) {
  const field = (name: string, label: string, attributes: Record<string, string>) => {
    const input = h("input", { className: "field", name, "data-testid": `signin-${name}`, ...attributes }) as HTMLInputElement;
    return { input, row: h("label", { className: "stack" }, h("span", { className: "label" }, label), input) };
  };
  const unsaved = { autocomplete: "off", "data-1p-ignore": "true", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" };
  const user = field("username", t("signInUser"), { ...unsaved, autocapitalize: "off", spellcheck: "false" });
  const password = field("password", t("signInPassword"), { ...unsaved, type: "password", autocomplete: "new-password" });
  const code = field("code", t("signInCode"), { autocomplete: "one-time-code", inputmode: "numeric" });
  const save = h("input", { type: "checkbox", "data-testid": "signin-save" }) as HTMLInputElement;
  const saveRow = offerSave ? h("label", { className: "checkbox-row" }, save, h("span", {}, t("signInSave"))) : null;
  code.row.hidden = true;
  const status = h("p", { className: "request-note", role: "status", "data-testid": "signin-status", hidden: true });
  const destination = h("p", { className: "request-note signin-host", "data-testid": "signin-host", hidden: true });
  let shown: string | undefined;
  const where = async () => {
    try {
      const { page: state } = await api<{ page: { url: string } }>(`/api/pages/${encodeURIComponent(page)}`);
      shown = /^https?:/.test(state.url) ? host(state.url) : undefined;
      destination.textContent = t("signInDestination", { host: shown ?? "" });
      destination.hidden = !shown;
    } catch { shown = undefined; destination.hidden = true; }
  };
  const submit = h("button", { type: "submit", className: "button primary", "data-testid": "signin-submit" }, t("signIn")) as HTMLButtonElement;
  const jobs = document.documentElement.hasAttribute("data-browser-jobs");
  const messages: Record<string, string> = { submitted: t(jobs ? "signInSubmittedJobs" : "signInSubmitted"), form: t("signInForm"), code: t("signInNeedsCode"),
    none: t(jobs ? "signInNoneJobs" : "signInNone"), moved: t("signInMoved") };
  const form = h("form", { className: "signin-form", "data-testid": "handoff-signin", onsubmit: async (event: Event) => {
    event.preventDefault();
    const asking = !code.row.hidden;
    const values = asking ? { code: code.input.value } : { username: user.input.value, password: password.input.value, ...(offerSave && save.checked ? { save: true } : {}) };
    if (!Object.values(values).some(Boolean) || submit.disabled) return;
    submit.disabled = true;
    try {
      const result = await api<{ status: string }>(`/api/pages/${encodeURIComponent(page)}/sign-in`, { method: "POST", json: { ...values, ...(shown ? { site: shown } : {}) } });
      password.input.value = "";
      code.input.value = "";
      const needsCode = result.status === "code" || (asking && result.status !== "submitted" && result.status !== "none" && result.status !== "moved");
      code.row.hidden = !needsCode;
      user.row.hidden = password.row.hidden = needsCode;
      if (saveRow) saveRow.hidden = needsCode;
      submit.textContent = needsCode ? t("signInVerify") : t("signIn");
      status.textContent = messages[result.status] ?? t("signInForm");
      status.hidden = false;
      filled?.(result.status);
      (needsCode ? code.input : result.status === "form" ? password.input : null)?.focus();
    } catch (error) { failed(error); }
    finally { submit.disabled = false; void where(); }
  } }, destination, user.row, password.row, saveRow, code.row, h("div", { className: "button-row" }, submit), status);
  const refresh = () => { if (form.isConnected) void where(); else signIns.delete(refresh); };
  signIns.add(refresh);
  void where();
  return jobs ? h("details", { className: "signin-details" }, h("summary", { hidden: true }, t(offerSave ? "signInTypeToSave" : "signInTypeHere")), form) : form;
}

export function pageItem(page: PageCard, context: PromptContext) {
  const open = context.isOpen(page.id);
  return h("button", { type: "button", className: `page-card${open ? "" : " closed"}`, "data-testid": "page-card", disabled: !open,
    onclick: () => context.openPage(page.id) },
    h("span", { className: "page-icon" }, icon("globe", 18)),
    h("span", { className: "page-text" }, h("span", { className: "page-title" }, page.title || host(page.url)), h("span", { className: "page-host" }, host(page.url))),
    h("span", { className: "chip" }, open ? t("open") : t("pageClosed")));
}
